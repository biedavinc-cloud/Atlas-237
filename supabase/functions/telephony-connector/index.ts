import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

// Dialers, SIP / voice carriers and WhatsApp Cloud API numbers per org.
// Actions (JWT): list | save | test | delete | wa_save | wa_test | wa_delete.
// Credentials are stored only in connector_secrets (never returned).
// A connection is "connected" ONLY after a real authenticated call to the
// provider answered 200. Providers without a public, key-based API keep an
// honest status: api_access_required (enterprise / OAuth app needed),
// development_required (no public API to call), configured (SIP trunk
// parameters saved — SIP registration is checked from your PBX/dialer, an
// edge function cannot speak SIP).

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, x-client-info, apikey",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });
type Row = Record<string, unknown>;
const b64 = (s: string) => btoa(unescape(encodeURIComponent(s)));
const GRAPH = "https://graph.facebook.com/v26.0";

type Test = (cfg: Row, sec: Row) => Promise<{ ok: boolean; msg: string }>;
interface Provider { kind: "dialer" | "sip"; secrets: string[]; config: string[]; test?: Test; fallback: "api_access_required" | "development_required" | "configured" }

async function get(url: string, headers: Record<string, string>) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15_000);
  try { const r = await fetch(url, { headers, signal: ctl.signal }); const text = await r.text(); return { status: r.status, text }; }
  finally { clearTimeout(t); }
}
const httpsBase = (v: unknown) => {
  const s = String(v || "").trim().replace(/\/+$/, "");
  const u = new URL(s);
  if (u.protocol !== "https:") throw new Error("L’adresse du serveur doit commencer par https://");
  if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.)/.test(u.hostname)) throw new Error("Adresse privée refusée");
  return s;
};
const verdict = (status: number, name: string) => status === 200
  ? { ok: true, msg: `${name} a accepté les identifiants.` }
  : { ok: false, msg: status === 401 || status === 403 ? `${name} a refusé les identifiants (${status}).` : `${name} a répondu ${status}.` };

const vicidialTest: Test = async (cfg, sec) => {
  const base = httpsBase(cfg.server_url);
  const r = await get(`${base}/vicidial/non_agent_api.php?source=atlas&user=${encodeURIComponent(String(sec.api_user || ""))}&pass=${encodeURIComponent(String(sec.api_pass || ""))}&function=version`, {});
  if (r.status === 200 && /VERSION/i.test(r.text)) return { ok: true, msg: `Serveur VICIdial joint : ${r.text.trim().slice(0, 60)}` };
  return { ok: false, msg: r.status === 200 ? `Réponse VICIdial : ${r.text.trim().slice(0, 80)}` : `VICIdial a répondu ${r.status}.` };
};

const P: Record<string, Provider> = {
  /* ── dialers ── */
  vicidial: { kind: "dialer", secrets: ["api_user", "api_pass"], config: ["server_url"], test: vicidialTest, fallback: "configured" },
  goautodial: { kind: "dialer", secrets: ["api_user", "api_pass"], config: ["server_url"], test: vicidialTest, fallback: "configured" },
  osdial: { kind: "dialer", secrets: ["api_user", "api_pass"], config: ["server_url"], fallback: "development_required" },
  convoso: { kind: "dialer", secrets: ["auth_token"], config: [], fallback: "api_access_required" },
  five9: { kind: "dialer", secrets: ["username", "password"], config: ["domain"], fallback: "api_access_required" },
  genesys: { kind: "dialer", secrets: ["client_id", "client_secret"], config: ["region"], fallback: "api_access_required" },
  nice_cxone: { kind: "dialer", secrets: ["client_id", "client_secret", "access_key_id", "access_key_secret"], config: [], fallback: "api_access_required" },
  talkdesk: { kind: "dialer", secrets: ["client_id", "client_secret"], config: ["account_name"], fallback: "api_access_required" },
  ringcx: { kind: "dialer", secrets: ["client_id", "client_secret", "jwt"], config: [], fallback: "api_access_required" },
  cloudtalk: {
    kind: "dialer", secrets: ["api_key_id", "api_key_secret"], config: [], fallback: "configured",
    test: async (_c, s) => verdict((await get("https://my.cloudtalk.io/api/agents/index.json?limit=1", { Authorization: `Basic ${b64(`${s.api_key_id}:${s.api_key_secret}`)}` })).status, "CloudTalk"),
  },
  justcall: {
    kind: "dialer", secrets: ["api_key", "api_secret"], config: [], fallback: "configured",
    test: async (_c, s) => verdict((await get("https://api.justcall.io/v2.1/users?per_page=1", { Authorization: `${s.api_key}:${s.api_secret}`, Accept: "application/json" })).status, "JustCall"),
  },
  aircall: {
    kind: "dialer", secrets: ["api_id", "api_token"], config: [], fallback: "configured",
    test: async (_c, s) => verdict((await get("https://api.aircall.io/v1/ping", { Authorization: `Basic ${b64(`${s.api_id}:${s.api_token}`)}` })).status, "Aircall"),
  },
  dialpad: {
    kind: "dialer", secrets: ["api_key"], config: [], fallback: "configured",
    test: async (_c, s) => verdict((await get("https://dialpad.com/api/v2/users?limit=1", { Authorization: `Bearer ${s.api_key}`, Accept: "application/json" })).status, "Dialpad"),
  },
  kixie: { kind: "dialer", secrets: ["api_key"], config: ["business_id"], fallback: "development_required" },
  phoneburner: { kind: "dialer", secrets: ["client_id", "client_secret"], config: [], fallback: "api_access_required" },
  alvaria: { kind: "dialer", secrets: ["client_id", "client_secret"], config: ["tenant"], fallback: "api_access_required" },
  vocalcom: { kind: "dialer", secrets: ["username", "password"], config: ["server_url"], fallback: "api_access_required" },
  eightxeight: { kind: "dialer", secrets: ["api_key"], config: [], fallback: "api_access_required" },
  ictbroadcast: { kind: "dialer", secrets: ["api_user", "api_pass"], config: ["server_url"], fallback: "development_required" },
  aavaz: { kind: "dialer", secrets: ["api_key"], config: [], fallback: "development_required" },

  /* ── SIP / voice carriers ── */
  twilio: {
    kind: "sip", secrets: ["account_sid", "auth_token"], config: ["sip_domain", "caller_id"], fallback: "configured",
    test: async (_c, s) => verdict((await get(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(String(s.account_sid || ""))}.json`, { Authorization: `Basic ${b64(`${s.account_sid}:${s.auth_token}`)}` })).status, "Twilio"),
  },
  telnyx: {
    kind: "sip", secrets: ["api_key"], config: ["connection_id", "caller_id"], fallback: "configured",
    test: async (_c, s) => verdict((await get("https://api.telnyx.com/v2/balance", { Authorization: `Bearer ${s.api_key}` })).status, "Telnyx"),
  },
  plivo: {
    kind: "sip", secrets: ["auth_id", "auth_token"], config: ["caller_id"], fallback: "configured",
    test: async (_c, s) => verdict((await get(`https://api.plivo.com/v1/Account/${encodeURIComponent(String(s.auth_id || ""))}/`, { Authorization: `Basic ${b64(`${s.auth_id}:${s.auth_token}`)}` })).status, "Plivo"),
  },
  didww: {
    kind: "sip", secrets: ["api_key"], config: ["sip_host", "caller_id"], fallback: "configured",
    test: async (_c, s) => verdict((await get("https://api.didww.com/v3/balance", { "Api-Key": String(s.api_key || ""), Accept: "application/vnd.api+json" })).status, "DIDWW"),
  },
  bandwidth: {
    kind: "sip", secrets: ["username", "password"], config: ["account_id", "caller_id"], fallback: "configured",
    test: async (c, s) => verdict((await get(`https://dashboard.bandwidth.com/api/accounts/${encodeURIComponent(String(c.account_id || ""))}`, { Authorization: `Basic ${b64(`${s.username}:${s.password}`)}` })).status, "Bandwidth"),
  },
  sinch: { kind: "sip", secrets: ["key_id", "key_secret"], config: ["project_id", "sip_host", "caller_id"], fallback: "configured" },
  ...Object.fromEntries(["idt_express", "didlogic", "bics", "ibasis", "tata", "orange_wholesale", "avoxi", "mycountrymobile", "commio", "voip_innovations", "ajoxi", "commpeak", "acepeak", "colt"]
    .map((k) => [k, { kind: "sip", secrets: ["sip_username", "sip_password"], config: ["sip_host", "sip_port", "transport", "caller_id", "tech_prefix"], fallback: "configured" } as Provider])),
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ ok: false, msg: "POST only" }, 405);
  const url = Deno.env.get("SUPABASE_URL")!;
  const db = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const bearer = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  const userClient = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: `Bearer ${bearer}` } }, auth: { persistSession: false } });
  const { data: u } = await userClient.auth.getUser();
  if (!u?.user) return json({ ok: false, msg: "Not signed in" }, 401);
  const { data: me } = await db.from("profiles").select("org_id, role").eq("id", u.user.id).maybeSingle();
  if (!me?.org_id) return json({ ok: false, msg: "No organization" }, 403);
  const org = me.org_id as string;
  const manage = ["owner", "admin"].includes(me.role);
  let body: Row = {};
  try { body = await req.json(); } catch { /* */ }
  const action = String(body.action || "");
  const { data: allowed } = await db.rpc("org_plan_has_feature", { target_org_id: org, feature: "liveEvents" });
  const { data: exempt } = await db.rpc("is_platform_exempt", { check_user_id: u.user.id });
  if (allowed === false && !exempt) return json({ ok: false, msg: "La téléphonie du centre de contact demande le plan Pro ou Enterprise." }, 402);

  const audit = (act: string, type: string, id: string | null, name: string, changes: Row = {}) =>
    db.from("audit_logs").insert({ org_id: org, actor_type: "user", actor_id: u.user!.id, action: act, entity_type: type, entity_id: id, entity_name: name, changes, source: "telephony-connector" });

  if (action === "list") {
    const [{ data: conns }, { data: wa }, { data: secs }] = await Promise.all([
      db.from("telephony_connections").select("*").eq("org_id", org).order("created_at"),
      db.from("whatsapp_numbers").select("*").eq("org_id", org).order("created_at"),
      db.from("connector_secrets").select("kind, connection_id, secret").eq("org_id", org).in("kind", ["telephony", "whatsapp"]),
    ]);
    const set = Object.fromEntries((secs || []).map((s: Row) => [s.connection_id, Object.keys((s.secret || {}) as Row).filter((k) => (s.secret as Row)[k])]));
    const testable = Object.fromEntries(Object.entries(P).map(([k, p]) => [k, { testable: Boolean(p.test), fallback: p.fallback, secrets: p.secrets, config: p.config }]));
    return json({ ok: true, connections: conns || [], whatsapp: wa || [], secrets_set: set, providers: testable, can_manage: manage });
  }
  if (!manage) return json({ ok: false, msg: "Réservé au propriétaire et aux administrateurs." }, 403);

  const saveSecret = async (kind: "telephony" | "whatsapp", id: string, keys: string[]) => {
    const incoming = (body.secret && typeof body.secret === "object" ? body.secret : {}) as Row;
    const patch: Row = {};
    for (const k of keys) if (typeof incoming[k] === "string" && (incoming[k] as string).trim()) patch[k] = (incoming[k] as string).trim();
    if (!Object.keys(patch).length) return [];
    const { data: cur } = await db.from("connector_secrets").select("secret").eq("kind", kind).eq("connection_id", id).maybeSingle();
    await db.from("connector_secrets").upsert({ kind, connection_id: id, org_id: org, secret: { ...((cur?.secret || {}) as Row), ...patch }, updated_at: new Date().toISOString() });
    return Object.keys(patch);
  };

  if (action === "save") {
    const provider = String(body.provider || "");
    const p = P[provider];
    if (!p) return json({ ok: false, msg: "Fournisseur inconnu" }, 400);
    const cfgIn = (body.config && typeof body.config === "object" ? body.config : {}) as Row;
    const config: Row = {};
    for (const k of p.config) if (cfgIn[k] !== undefined && cfgIn[k] !== "") config[k] = String(cfgIn[k]).slice(0, 200);
    const countries = Array.isArray(body.countries) ? (body.countries as unknown[]).map((c) => String(c).toUpperCase().slice(0, 2)).filter((c) => /^[A-Z]{2}$/.test(c)).slice(0, 250) : [];
    const row = {
      org_id: org, kind: p.kind, provider, label: String(body.label || provider).slice(0, 80),
      route_priority: ["primary", "secondary", "backup"].includes(String(body.route_priority)) ? String(body.route_priority) : "primary",
      countries, config, cost_per_minute: body.cost_per_minute === "" || body.cost_per_minute == null ? null : Number(body.cost_per_minute),
      cost_currency: body.cost_currency ? String(body.cost_currency).toUpperCase().slice(0, 3) : null, updated_at: new Date().toISOString(),
    };
    let id = body.id ? String(body.id) : "";
    if (id) {
      const { data: ex } = await db.from("telephony_connections").select("id").eq("id", id).eq("org_id", org).maybeSingle();
      if (!ex) return json({ ok: false, msg: "Connexion introuvable" }, 404);
      await db.from("telephony_connections").update(row).eq("id", id).eq("org_id", org);
    } else {
      const { data, error } = await db.from("telephony_connections").insert({ ...row, created_by: u.user.id, status: p.test ? "configuration_required" : p.fallback }).select("id").single();
      if (error) return json({ ok: false, msg: error.message }, 400);
      id = data.id;
    }
    const changed = await saveSecret("telephony", id, p.secrets);
    if (!p.test && changed.length && p.fallback === "configured") await db.from("telephony_connections").update({ status: "configured" }).eq("id", id).eq("org_id", org);
    await audit(body.id ? "update" : "create", "telephony_connection", id, row.label, { provider, secret_fields_changed: changed });
    return json({ ok: true, id });
  }

  if (action === "test") {
    const { data: c } = await db.from("telephony_connections").select("*").eq("id", String(body.id || "")).eq("org_id", org).maybeSingle();
    if (!c) return json({ ok: false, msg: "Connexion introuvable" }, 404);
    const p = P[c.provider];
    if (!p?.test) return json({ ok: false, msg: p?.fallback === "configured" ? "Paramètres enregistrés. Ce fournisseur n’a pas d’API de vérification utilisable par clé : l’enregistrement SIP se vérifie depuis votre PBX ou dialer." : p?.fallback === "api_access_required" ? "Ce fournisseur demande un accès API entreprise (application OAuth ou contrat) avant tout appel. Les identifiants sont gardés pour ce moment." : "Aucune API publique n’est documentée pour ce fournisseur : intégration à développer avec lui." });
    const { data: s } = await db.from("connector_secrets").select("secret").eq("kind", "telephony").eq("connection_id", c.id).maybeSingle();
    let r: { ok: boolean; msg: string };
    try { r = await p.test(c.config || {}, (s?.secret || {}) as Row); } catch (e) { r = { ok: false, msg: (e as Error).message }; }
    await db.from("telephony_connections").update({ status: r.ok ? "connected" : "error", last_test_at: new Date().toISOString(), last_error: r.ok ? null : r.msg.slice(0, 300) }).eq("id", c.id).eq("org_id", org);
    return json(r);
  }

  if (action === "delete") {
    const id = String(body.id || "");
    await db.from("connector_secrets").delete().eq("kind", "telephony").eq("connection_id", id).eq("org_id", org);
    await db.from("telephony_connections").delete().eq("id", id).eq("org_id", org);
    await audit("delete", "telephony_connection", id, "telephony");
    return json({ ok: true });
  }

  /* ── WhatsApp Cloud API numbers ── */
  if (action === "wa_save") {
    const phoneNumberId = String(body.phone_number_id || "").trim();
    if (!/^\d{5,25}$/.test(phoneNumberId)) return json({ ok: false, msg: "Phone number ID invalide (chiffres, visible dans Meta > WhatsApp > Configuration de l’API)." }, 400);
    const row = { org_id: org, label: String(body.label || "WhatsApp").slice(0, 80), phone_number_id: phoneNumberId, waba_id: body.waba_id ? String(body.waba_id).slice(0, 40) : null, team_id: body.team_id ? String(body.team_id) : null, updated_at: new Date().toISOString() };
    let id = body.id ? String(body.id) : "";
    if (id) await db.from("whatsapp_numbers").update(row).eq("id", id).eq("org_id", org);
    else {
      const { data, error } = await db.from("whatsapp_numbers").insert({ ...row, created_by: u.user.id }).select("id").single();
      if (error) return json({ ok: false, msg: error.code === "23505" ? "Ce numéro est déjà enregistré." : error.message }, 400);
      id = data.id;
    }
    const changed = await saveSecret("whatsapp", id, ["access_token", "app_secret"]);
    await audit(body.id ? "update" : "create", "whatsapp_number", id, row.label, { secret_fields_changed: changed });
    return json({ ok: true, id });
  }
  if (action === "wa_test") {
    const { data: n } = await db.from("whatsapp_numbers").select("*").eq("id", String(body.id || "")).eq("org_id", org).maybeSingle();
    if (!n) return json({ ok: false, msg: "Numéro introuvable" }, 404);
    const { data: s } = await db.from("connector_secrets").select("secret").eq("kind", "whatsapp").eq("connection_id", n.id).maybeSingle();
    const token = String(((s?.secret || {}) as Row).access_token || "");
    if (!token) return json({ ok: false, msg: "Ajoutez le jeton d’accès (System User) de l’application Meta." });
    const r = await get(`${GRAPH}/${encodeURIComponent(n.phone_number_id)}?fields=display_phone_number,verified_name,quality_rating`, { Authorization: `Bearer ${token}` });
    let j: Row = {}; try { j = JSON.parse(r.text); } catch { /* */ }
    const ok = r.status === 200 && Boolean(j.display_phone_number);
    const msg = ok ? `Numéro vérifié par Meta : ${j.display_phone_number} (${j.verified_name || "nom non vérifié"}).` : `Meta a répondu ${r.status} : ${String(((j.error || {}) as Row).message || "").slice(0, 160)}`;
    await db.from("whatsapp_numbers").update({
      status: ok ? "connected" : "error", last_test_at: new Date().toISOString(), last_error: ok ? null : msg,
      ...(ok ? { display_number: String(j.display_phone_number), verified_name: j.verified_name ? String(j.verified_name) : null, quality_rating: j.quality_rating ? String(j.quality_rating) : null } : {}),
    }).eq("id", n.id).eq("org_id", org);
    return json({ ok, msg });
  }
  if (action === "wa_delete") {
    const id = String(body.id || "");
    await db.from("connector_secrets").delete().eq("kind", "whatsapp").eq("connection_id", id).eq("org_id", org);
    await db.from("whatsapp_numbers").delete().eq("id", id).eq("org_id", org);
    await audit("delete", "whatsapp_number", id, "whatsapp");
    return json({ ok: true });
  }
  return json({ ok: false, msg: "Unknown action" }, 400);
});
