import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "jsr:@supabase/supabase-js@2";
import { ADAPTERS, type ConnRow } from "../_shared/trading_adapters.ts";
import { sha256Hex, safeEqual } from "../_shared/sign.ts";
import { upsertAccount } from "../_shared/trading_store.ts";
import { fintexFetch, fintexError, fintexClientIdByEmail, FINTEX_ACTIONS, FINTEX_REF } from "../_shared/fintex.ts";

// Trading platform connections for brokerages.
//  - Signed-in callers (JWT): list | save | test | sync | create_account | webhook_key | delete
//    owner/admin/manager manage connections; everyone in the org can list.
//  - pg_cron (Bearer = atlas_cron_secret): { action: "sync_due" } syncs every
//    connected API connection whose last sync is older than 10 minutes.
// Secrets live only in connector_secrets (never returned). Every write is
// pinned to the caller's org. A trading account is shown as created only
// when the platform returned its login.

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, x-client-info, apikey",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });
type Row = Record<string, unknown>;

const PLATFORMS = ["fintex", "mt4", "mt5", "ctrader", "dxtrade", "matchtrader", "tradingview", "custom"];
const SECRET_FIELDS: Record<string, string[]> = {
  matchtrader: ["api_key"],
  // Fintex: REST key (fxc_…) + the webhook signing secret (whsec_…) Atlas uses to verify X-Fintex-Signature
  fintex: ["api_key", "signing_secret"],
  ctrader: ["manager_login", "manager_password", "token"],
  mt5: ["manager_login", "manager_password"],
};

async function runSync(db: SupabaseClient, conn: ConnRow & Row, userId: string | null) {
  const adapter = ADAPTERS[conn.platform];
  if (!adapter?.sync) return { ok: false, msg: "Synchronisation par API non disponible pour cette plateforme : les données arrivent par le flux d’événements." };
  const { data: sec } = await db.from("connector_secrets").select("secret").eq("kind", "trading").eq("connection_id", conn.id).eq("org_id", conn.org_id).maybeSingle();
  const { data: run } = await db.from("connector_sync_runs").insert({ org_id: conn.org_id, kind: "trading", connection_id: conn.id, action: "sync", status: "running", triggered_by: userId }).select("id").single();
  const started = Date.now();
  try {
    const { stats, cursor } = await adapter.sync({ db, org: conn.org_id, platform: conn.platform, connectionId: conn.id, autoCreate: conn.config?.auto_create_contacts !== false }, conn, (sec?.secret || {}) as Row);
    const now = new Date().toISOString();
    await db.from("trading_connections").update({ status: "connected", last_sync_at: now, last_success_at: now, last_error: null, sync_cursor: cursor, updated_at: now }).eq("id", conn.id).eq("org_id", conn.org_id);
    await db.from("connector_sync_runs").update({ status: stats.errors.length ? "partial" : "success", stats: { ...stats, ms: Date.now() - started }, finished_at: now }).eq("id", run?.id);
    return { ok: true, stats };
  } catch (e) {
    const msg = (e as Error).message.slice(0, 500);
    const now = new Date().toISOString();
    await db.from("trading_connections").update({ status: "error", last_sync_at: now, last_error: msg, updated_at: now }).eq("id", conn.id).eq("org_id", conn.org_id);
    await db.from("connector_sync_runs").update({ status: "error", error: msg, stats: { ms: Date.now() - started }, finished_at: now }).eq("id", run?.id);
    return { ok: false, msg };
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ ok: false, msg: "POST only" }, 405);
  const url = Deno.env.get("SUPABASE_URL")!;
  const db = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  let body: Row = {};
  try { body = await req.json(); } catch { /* */ }
  const action = String(body.action || "");
  const bearer = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");

  // ── scheduled sync (pg_cron) ──
  if (action === "sync_due") {
    const { data: cronSecret } = await db.rpc("get_cron_secret");
    if (!cronSecret || !safeEqual(String(cronSecret), bearer)) return json({ ok: false, msg: "Forbidden" }, 403);
    const cutoff = new Date(Date.now() - 10 * 60_000).toISOString();
    // A connection in error is retried too (every 30 min): a single timeout of the broker's
    // server must not stop the sync for good. A good run puts it back to "connected".
    const retryCutoff = Date.now() - 30 * 60_000;
    const { data: candidates } = await db.from("trading_connections").select("*").in("status", ["connected", "error"]).eq("mode", "api").eq("sync_enabled", true)
      .or(`last_sync_at.is.null,last_sync_at.lt.${cutoff}`).order("last_sync_at", { ascending: true, nullsFirst: true }).limit(20);
    const due = (candidates || []).filter((c) => c.status === "connected" || !c.last_sync_at || Date.parse(String(c.last_sync_at)) < retryCutoff).slice(0, 5);
    const results: Row[] = [];
    for (const c of due || []) {
      const { data: allowed } = await db.rpc("org_plan_has_feature", { target_org_id: c.org_id, feature: "brokerage" });
      if (allowed === false) continue;
      const r = await runSync(db, c as ConnRow & Row, null);
      results.push({ id: c.id, ok: r.ok });
    }
    return json({ ok: true, synced: results.length });
  }

  // ── signed-in user ──
  const userClient = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: `Bearer ${bearer}` } }, auth: { persistSession: false } });
  const { data: u } = await userClient.auth.getUser();
  if (!u?.user) return json({ ok: false, msg: "Not signed in" }, 401);
  const { data: me } = await db.from("profiles").select("org_id, role").eq("id", u.user.id).maybeSingle();
  if (!me?.org_id) return json({ ok: false, msg: "No organization" }, 403);
  const org = me.org_id as string;
  const manage = ["owner", "admin", "manager"].includes(me.role);
  const { data: allowed } = await db.rpc("org_plan_has_feature", { target_org_id: org, feature: "brokerage" });
  const { data: exempt } = await db.rpc("is_platform_exempt", { check_user_id: u.user.id }).then((r) => r, () => ({ data: false }));
  if (allowed === false && !exempt) return json({ ok: false, msg: "La suite courtage demande le plan Pro ou Enterprise." }, 402);

  const loadConn = async (id: unknown) => {
    const { data } = await db.from("trading_connections").select("*").eq("id", String(id || "")).eq("org_id", org).maybeSingle();
    return data as (ConnRow & Row) | null;
  };

  if (action === "list") {
    const { data: conns0 } = await db.from("trading_connections").select("*").eq("org_id", org).order("created_at");
    const srcIds = (conns0 || []).map((c: Row) => c.event_source_id).filter(Boolean) as string[];
    const { data: srcs } = srcIds.length ? await db.from("event_sources").select("id, last_event_at, key_prefix").in("id", srcIds).eq("org_id", org) : { data: [] };
    const conns = (conns0 || []).map((c: Row) => { const s = (srcs || []).find((x: Row) => x.id === c.event_source_id) as Row | undefined; return { ...c, last_event_at: s?.last_event_at ?? null, event_key_prefix: s?.key_prefix ?? null }; });
    const { data: runs } = await db.from("connector_sync_runs").select("id, connection_id, action, status, stats, error, started_at, finished_at").eq("org_id", org).eq("kind", "trading").order("started_at", { ascending: false }).limit(30);
    const caps = Object.fromEntries(Object.entries(ADAPTERS).map(([k, a]) => [k, a.capabilities]));
    const { data: secs } = await db.from("connector_secrets").select("connection_id, secret").eq("org_id", org).eq("kind", "trading");
    const hasSecret = Object.fromEntries((secs || []).map((s: Row) => [s.connection_id, Object.keys((s.secret || {}) as Row).filter((k) => (s.secret as Row)[k])]));
    // Managers see the last 4 characters of each stored whsec_, to compare with Fintex without revealing the secret.
    const fingerprints = manage ? Object.fromEntries((secs || []).map((s: Row) => [s.connection_id, String(((s.secret || {}) as Row).signing_secret || "").split(/[\s,;]+/).filter(Boolean).map((v) => `${v.slice(0, 6)}…${v.slice(-4)}`)])) : {};
    return json({ ok: true, connections: conns || [], runs: runs || [], capabilities: caps, secrets_set: hasSecret, signing_fingerprints: fingerprints, can_manage: manage });
  }

  if (action === "fintex_action") {
    // An agent acts on Fintex (note, task, message, call log, account opening) for a trader they can see.
    const kind = String(body.kind || "");
    const spec = FINTEX_ACTIONS[kind];
    if (!spec) return json({ ok: false, msg: "Action inconnue" }, 400);
    const contactId = String(body.contact_id || "");
    const { data: visible } = await userClient.from("contacts_v").select("id").eq("id", contactId).maybeSingle();
    if (!visible) return json({ ok: false, msg: "Trader introuvable ou hors de votre portefeuille." }, 404);
    const { data: c } = await db.from("contacts").select("id, email, external_source, external_id").eq("id", contactId).eq("org_id", org).maybeSingle();
    const { data: fc } = await db.from("trading_connections").select("id, base_url, status").eq("org_id", org).eq("platform", "fintex").order("created_at").limit(1).maybeSingle();
    if (!fc) return json({ ok: false, msg: "Aucune connexion Fintex." });
    const { data: fs } = await db.from("connector_secrets").select("secret").eq("kind", "trading").eq("connection_id", fc.id).eq("org_id", org).maybeSingle();
    const apiKey = String(((fs?.secret || {}) as Row).api_key || "");
    if (!apiKey || !String(apiKey).startsWith("fxc_")) return json({ ok: false, msg: "Ajoutez la clé API Fintex (fxc_…) dans Plateformes de trading > Fintex." });
    let clientRef = c?.external_source === FINTEX_REF ? (c.external_id as string | null) : null;
    if (!clientRef) {
      clientRef = await fintexClientIdByEmail(fc.base_url || "", apiKey, c?.email);
      if (!clientRef) return json({ ok: false, msg: "Ce trader n’existe pas côté Fintex (aucun client avec cet e-mail)." });
      if (!c?.external_source) await db.from("contacts").update({ external_source: FINTEX_REF, external_id: clientRef }).eq("id", contactId).eq("org_id", org);
    }
    const input = (body.input && typeof body.input === "object" ? body.input : {}) as Row;
    const clean: Row = {};
    for (const [k, v] of Object.entries(input)) if (typeof v === "string" ? v.trim() : v !== undefined && v !== null) clean[k] = typeof v === "string" ? v.trim().slice(0, 4000) : v;
    const { data: me2 } = await db.from("profiles").select("email, first_name, last_name").eq("id", u.user.id).maybeSingle();
    const agentName = `${me2?.first_name || ""} ${me2?.last_name || ""}`.trim() || me2?.email || u.user.email || "Atlas";
    const r = await fintexFetch(fc.base_url || "", apiKey, "POST", `/clients/${encodeURIComponent(clientRef)}/${spec.path}`, clean, `${agentName} <${me2?.email || u.user.email}>`, String(body.idempotency_key || crypto.randomUUID()));
    if (r.status !== 200 && r.status !== 201 && r.status !== 202) {
      const msg = r.status === 403 ? `Votre clé Fintex n’a pas le droit ${spec.scope} (rôle de la clé).` : `Fintex : ${fintexError(r)}`;
      return json({ ok: false, msg });
    }
    const d = (r.json.data || {}) as Row;
    const label = kind === "note" ? "Note" : kind === "task" ? "Tâche" : kind === "message" ? `Message ${String(clean.channel || "")}` : kind === "call" ? "Appel" : "Compte";
    const actType = kind === "call" ? "call" : kind === "message" ? (clean.channel === "whatsapp" ? "whatsapp" : clean.channel === "email" ? "email" : "note") : "note";
    if (kind !== "account") {
      await db.from("activities").insert({
        org_id: org, contact_id: contactId, user_id: u.user.id, type: actType, title: `${label} envoyé(e) à Fintex`.slice(0, 200),
        description: String(clean.text || clean.body || clean.summary || clean.title || "").slice(0, 4000) || null, status: "completed", completed_at: new Date().toISOString(),
        performed_by: "user", metadata: { provider: "fintex", fintex_id: d.id ?? null, action: kind, channel: clean.channel ?? null, duration: clean.duration_seconds ?? null, recording_url: clean.recording_url ?? null },
      });
    }
    const pending = r.status === 202 || d.request_id;
    return json({ ok: true, msg: pending ? "Demande envoyée : elle attend la confirmation du desk Fintex." : `${label} enregistré(e) dans Fintex.`, data: d });
  }

  if (!manage && action !== "create_account") return json({ ok: false, msg: "Réservé au propriétaire, aux administrateurs et aux managers." }, 403);

  if (action === "save") {
    const platform = String(body.platform || "");
    if (!PLATFORMS.includes(platform)) return json({ ok: false, msg: "Plateforme inconnue" }, 400);
    const adapter = ADAPTERS[platform];
    const label = String(body.label || "").trim().slice(0, 80) || platform.toUpperCase();
    const base_url = body.base_url ? String(body.base_url).trim().slice(0, 300) : platform === "fintex" ? "https://fintexcapital.vip" : null;
    if (base_url && !/^https:\/\//i.test(base_url)) return json({ ok: false, msg: "L’adresse de l’API doit commencer par https://" }, 400);
    const config = (body.config && typeof body.config === "object" ? body.config : {}) as Row;
    const cleanCfg: Row = {};
    for (const k of ["group_mask", "default_group", "default_currency", "default_leverage", "broker_name", "auto_create_contacts", "offers"]) if (config[k] !== undefined) cleanCfg[k] = config[k];
    const mode = adapter.capabilities.test ? "api" : "webhook";
    const row = { org_id: org, platform, label, environment: ["live", "demo", "sandbox"].includes(String(body.environment)) ? String(body.environment) : "live", mode, base_url, config: cleanCfg, sync_enabled: body.sync_enabled !== false, updated_at: new Date().toISOString() };
    let id = body.id ? String(body.id) : "";
    if (id) {
      const existing = await loadConn(id);
      if (!existing) return json({ ok: false, msg: "Connexion introuvable" }, 404);
      await db.from("trading_connections").update(row).eq("id", id).eq("org_id", org);
    } else {
      const { data, error } = await db.from("trading_connections").insert({ ...row, created_by: u.user.id, status: mode === "api" ? "configuration_required" : "not_connected" }).select("id").single();
      if (error) return json({ ok: false, msg: error.message }, 400);
      id = data.id;
    }
    const incoming = (body.secret && typeof body.secret === "object" ? body.secret : {}) as Row;
    const allowedKeys = SECRET_FIELDS[platform] || [];
    const patch: Row = {};
    for (const k of allowedKeys) if (typeof incoming[k] === "string" && (incoming[k] as string).trim()) patch[k] = (incoming[k] as string).trim();
    let notice = "";
    if (platform === "fintex") {
      // Fintex shows three secrets; only whsec_ (webhook signature) and fxc_ (REST key) belong in Atlas.
      // Put a pasted whsec_ where it belongs and drop whin_ (Fintex's own inbound-command secret).
      // Each pasted value may hold several tokens (two Fintex connections, or old + new whsec_ during a rotation).
      const tokens = [patch.api_key, patch.signing_secret].flatMap((v) => String(v || "").split(/[\s,;]+/)).map((t) => t.trim()).filter(Boolean);
      if (tokens.length) {
        delete patch.api_key; delete patch.signing_secret;
        const whsec = [...new Set(tokens.filter((t) => t.startsWith("whsec_")))];
        const fxc = tokens.find((t) => t.startsWith("fxc_"));
        const other = tokens.filter((t) => !t.startsWith("whsec_") && !t.startsWith("fxc_") && !t.startsWith("whin_"));
        if (whsec.length) patch.signing_secret = whsec.slice(0, 4).join(" ");
        if (fxc) patch.api_key = fxc;
        else if (other.length && incoming.api_key) patch.api_key = other[0]; // let the test say what is wrong with it
        if (tokens.some((t) => t.startsWith("whin_"))) notice = "Le secret whin_ n’est pas utilisé par Atlas (il sert aux commandes signées vers Fintex) : il a été ignoré.";
      }
    }
    if (Object.keys(patch).length) {
      const { data: cur } = await db.from("connector_secrets").select("secret").eq("kind", "trading").eq("connection_id", id).maybeSingle();
      await db.from("connector_secrets").upsert({ kind: "trading", connection_id: id, org_id: org, secret: { ...((cur?.secret || {}) as Row), ...patch }, updated_at: new Date().toISOString() });
    }
    await db.from("audit_logs").insert({ org_id: org, actor_type: "user", actor_id: u.user.id, action: body.id ? "update" : "create", entity_type: "trading_connection", entity_id: id, entity_name: label, changes: { platform, base_url, secret_fields_changed: Object.keys(patch) }, source: "trading-connector" });
    return json({ ok: true, id, notice: notice || undefined });
  }

  const conn = await loadConn(body.id);
  if (!conn) return json({ ok: false, msg: "Connexion introuvable" }, 404);
  const adapter = ADAPTERS[conn.platform];
  const { data: sec } = await db.from("connector_secrets").select("secret").eq("kind", "trading").eq("connection_id", conn.id).eq("org_id", org).maybeSingle();
  const secret = (sec?.secret || {}) as Row;

  if (action === "test") {
    if (!adapter.capabilities.test) return json({ ok: false, msg: (await adapter.test(conn, secret)).msg });
    if (!conn.base_url) return json({ ok: false, msg: "Renseignez l’adresse de l’API fournie par la plateforme." });
    let r: { ok: boolean; msg: string; info?: Row };
    try { r = await adapter.test(conn, secret); } catch (e) { r = { ok: false, msg: (e as Error).message }; }
    const now = new Date().toISOString();
    const cfg = r.info?.offers ? { ...conn.config, offers: r.info.offers } : conn.config;
    await db.from("trading_connections").update({ status: r.ok ? "connected" : "error", last_test_at: now, last_error: r.ok ? null : r.msg.slice(0, 500), config: cfg, updated_at: now }).eq("id", conn.id).eq("org_id", org);
    await db.from("connector_sync_runs").insert({ org_id: org, kind: "trading", connection_id: conn.id, action: "test", status: r.ok ? "success" : "error", error: r.ok ? null : r.msg.slice(0, 500), triggered_by: u.user.id, finished_at: now });
    return json({ ok: r.ok, msg: r.msg, info: r.info ?? null });
  }

  if (action === "sync") {
    if (conn.status !== "connected") return json({ ok: false, msg: "Testez d’abord la connexion." });
    return json(await runSync(db, conn, u.user.id));
  }

  if (action === "create_account") {
    if (!adapter.createAccount) return json({ ok: false, msg: "Cette plateforme ne permet pas d’ouvrir un compte depuis un CRM." });
    if (conn.status !== "connected") return json({ ok: false, msg: "La connexion n’est pas active." });
    const contactId = String(body.contact_id || "");
    // the caller must be able to see the trader (portfolio rules): read through their own RLS
    const { data: visible } = await userClient.from("contacts_v").select("id").eq("id", contactId).maybeSingle();
    if (!visible) return json({ ok: false, msg: "Trader introuvable ou hors de votre portefeuille." }, 404);
    const { data: c } = await db.from("contacts").select("id, first_name, last_name, email, phone, country, external_source, external_id").eq("id", contactId).eq("org_id", org).maybeSingle();
    if (!c) return json({ ok: false, msg: "Trader introuvable" }, 404);
    const { data: run } = await db.from("connector_sync_runs").insert({ org_id: org, kind: "trading", connection_id: conn.id, action: "create_account", status: "running", triggered_by: u.user.id }).select("id").single();
    try {
      const out = await adapter.createAccount({ db, org, platform: conn.platform, connectionId: conn.id }, conn, secret, {
        contact: { email: c.email, first_name: c.first_name || "", last_name: c.last_name || "", phone: c.phone, country: c.country, external_source: c.external_source, external_id: c.external_id },
        offer: body.offer ? String(body.offer) : undefined, group: body.group ? String(body.group) : undefined,
        currency: body.currency ? String(body.currency) : undefined, leverage: body.leverage ? Number(body.leverage) : undefined,
        account_type: body.account_type === "demo" ? "demo" : "live",
      });
      const acc = await upsertAccount({ db, org, platform: conn.platform, connectionId: conn.id }, { login: out.login, external_id: out.external_id, email: c.email, source: "crm", raw: out.info });
      if (acc && !acc.contact_id) await db.from("trading_accounts").update({ contact_id: c.id }).eq("id", acc.id).eq("org_id", org);
      await db.from("trader_profiles").upsert({ contact_id: c.id, org_id: org }, { onConflict: "contact_id", ignoreDuplicates: true });
      const now = new Date().toISOString();
      await db.from("connector_sync_runs").update({ status: "success", stats: { login: out.login }, finished_at: now }).eq("id", run?.id);
      await db.from("customer_events").insert({ org_id: org, contact_id: c.id, event_type: "account_opened", title: `Compte ${conn.platform.toUpperCase()} ouvert depuis Atlas`, external_id: `${conn.platform}-account-${out.login}`, payload: { platform: conn.platform, login: out.login, by: u.user.id }, occurred_at: now });
      await db.from("audit_logs").insert({ org_id: org, actor_type: "user", actor_id: u.user.id, action: "create", entity_type: "trading_account", entity_id: acc?.id ?? null, entity_name: `${conn.platform} ${out.login}`, changes: { contact_id: c.id }, source: "trading-connector" });
      return json({ ok: true, login: out.login, msg: "Compte créé et confirmé par la plateforme. Le trader définit son mot de passe via la plateforme (aucun mot de passe n’est stocké ni affiché par Atlas)." });
    } catch (e) {
      const msg = (e as Error).message.slice(0, 500);
      await db.from("connector_sync_runs").update({ status: "error", error: msg, finished_at: new Date().toISOString() }).eq("id", run?.id);
      return json({ ok: false, msg });
    }
  }

  if (action === "webhook_key") {
    // one event key per connection (only its hash is kept); shown once
    const bytes = crypto.getRandomValues(new Uint8Array(24));
    const key = `atlas_ek_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
    if (conn.event_source_id) await db.from("event_sources").delete().eq("id", conn.event_source_id).eq("org_id", org);
    const { data: src, error } = await db.from("event_sources").insert({
      org_id: org, name: `${conn.label} (${conn.platform.toUpperCase()})`, kind: "trading", key_prefix: key.slice(0, 14), key_hash: await sha256Hex(key),
      active: true, auto_create_contacts: conn.config?.auto_create_contacts !== false, created_by: u.user.id,
    }).select("id").single();
    if (error) return json({ ok: false, msg: error.message }, 400);
    await db.from("trading_connections").update({ event_source_id: src.id, status: conn.mode === "webhook" ? "connected" : conn.status, updated_at: new Date().toISOString() }).eq("id", conn.id).eq("org_id", org);
    return json({ ok: true, key, endpoint: `${url}/functions/v1/events-ingest?platform=${conn.platform}` });
  }

  if (action === "delete") {
    if (conn.event_source_id) await db.from("event_sources").delete().eq("id", conn.event_source_id).eq("org_id", org);
    await db.from("connector_secrets").delete().eq("kind", "trading").eq("connection_id", conn.id).eq("org_id", org);
    await db.from("trading_connections").delete().eq("id", conn.id).eq("org_id", org);
    await db.from("audit_logs").insert({ org_id: org, actor_type: "user", actor_id: u.user.id, action: "delete", entity_type: "trading_connection", entity_id: conn.id, entity_name: conn.label as string, source: "trading-connector" });
    return json({ ok: true });
  }

  return json({ ok: false, msg: "Unknown action" }, 400);
});
