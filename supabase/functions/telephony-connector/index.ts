import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { getSecret } from "../_shared/secrets.ts";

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
type Dial = (cfg: Row, sec: Row, ext: string, number: string) => Promise<{ ok: boolean; msg: string; call_id?: string | null }>;
interface Provider { kind: "dialer" | "sip"; secrets: string[]; config: string[]; test?: Test; dial?: Dial; fallback: "api_access_required" | "development_required" | "configured" }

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

/* ── click-to-call implementations (documented provider APIs only) ── */

// 3CX V20 Call Control API: OAuth client_credentials on the PBX, then makecall on the agent's device.
async function threeCxToken(cfg: Row, sec: Row): Promise<string> {
  const base = httpsBase(cfg.pbx_url);
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15_000);
  try {
    const r = await fetch(`${base}/connect/token`, { method: "POST", signal: ctl.signal, headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: String(sec.client_id || ""), client_secret: String(sec.client_secret || ""), grant_type: "client_credentials" }) });
    const j = await r.json().catch(() => ({})) as Row;
    if (r.status !== 200 || !j.access_token) throw new Error(`3CX a refusé l’application API (${r.status}).`);
    return String(j.access_token);
  } finally { clearTimeout(t); }
}
const threeCxTest: Test = async (cfg, sec) => {
  const tok = await threeCxToken(cfg, sec);
  const r = await get(`${httpsBase(cfg.pbx_url)}/callcontrol`, { Authorization: `Bearer ${tok}` });
  if (r.status === 200) return { ok: true, msg: "3CX : jeton obtenu et Call Control accessible." };
  if (r.status === 401 || r.status === 403) return { ok: false, msg: "3CX : jeton valide mais Call Control refusé. Cochez « Call Control API » sur l’application (licence 8SC+ Enterprise requise)." };
  return { ok: false, msg: `3CX a répondu ${r.status}.` };
};
const threeCxDial: Dial = async (cfg, sec, ext, number) => {
  const base = httpsBase(cfg.pbx_url);
  const tok = await threeCxToken(cfg, sec);
  const dv = await get(`${base}/callcontrol/${encodeURIComponent(ext)}/devices`, { Authorization: `Bearer ${tok}` });
  let devices: Row[] = []; try { devices = JSON.parse(dv.text); } catch { /* */ }
  const device = (Array.isArray(devices) ? devices : []).find((d) => d.device_id) as Row | undefined;
  if (!device) return { ok: false, msg: `3CX : aucun téléphone connecté pour le poste ${ext} (ouvrez l’application 3CX ou le softphone).` };
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15_000);
  try {
    const r = await fetch(`${base}/callcontrol/${encodeURIComponent(ext)}/devices/${encodeURIComponent(String(device.device_id))}/makecall`, {
      method: "POST", signal: ctl.signal, headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" }, body: JSON.stringify({ destination: number, timeout: 30 }),
    });
    const j = await r.json().catch(() => ({})) as Row;
    if (r.status === 200 || r.status === 202) return { ok: true, msg: "Appel lancé sur votre téléphone 3CX.", call_id: str(((j.result || {}) as Row).callid ?? j.callid) };
    return { ok: false, msg: `3CX a refusé l’appel (${r.status}) ${String(j.reasontext || "")}`.trim() };
  } finally { clearTimeout(t); }
};

// Voiso: POST https://{cluster}.voiso.com/api/v1/{contact center api key}/click2call {agent, number}
const voisoDial: Dial = async (cfg, sec, ext, number) => {
  const cluster = String(cfg.cluster || "").trim().toLowerCase();
  if (!/^[a-z0-9-]{2,40}$/.test(cluster)) return { ok: false, msg: "Voiso : indiquez votre cluster (ex. cluster1)." };
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15_000);
  try {
    const r = await fetch(`https://${cluster}.voiso.com/api/v1/${encodeURIComponent(String(sec.api_key || ""))}/click2call`, {
      method: "POST", signal: ctl.signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ agent: ext, number: number.replace(/^\+/, "") }),
    });
    const j = await r.json().catch(() => ({})) as Row;
    if (r.status >= 200 && r.status < 300) return { ok: true, msg: "Appel lancé dans votre panneau agent Voiso.", call_id: str(j.call_id) };
    return { ok: false, msg: `Voiso a refusé l’appel (${r.status}) ${String(j.message || j.error || "")}`.trim() };
  } finally { clearTimeout(t); }
};

// Click-to-call URL copied from the provider's portal (Squaretalk Axiom C2C, CommPeak…):
// {extension} {number} {token} are replaced (URL-encoded). GET or POST as configured.
const templateDial: Dial = async (cfg, sec, ext, number) => {
  const tpl = String(cfg.c2c_url || "");
  if (!/^https:\/\//i.test(tpl) || !tpl.includes("{number}")) return { ok: false, msg: "Collez l’URL de click-to-call de votre portail (https://…, avec {number} et {extension})." };
  const url = tpl.replaceAll("{extension}", encodeURIComponent(ext)).replaceAll("{number}", encodeURIComponent(number.replace(/^\+/, ""))).replaceAll("{token}", encodeURIComponent(String(sec.api_token || "")));
  httpsBase(url.split("?")[0]);
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15_000);
  try {
    const r = await fetch(url, { method: String(cfg.c2c_method || "GET").toUpperCase() === "POST" ? "POST" : "GET", signal: ctl.signal, headers: sec.api_token ? { Authorization: `Bearer ${sec.api_token}` } : {} });
    const text = (await r.text()).slice(0, 200);
    return r.status >= 200 && r.status < 300 ? { ok: true, msg: "Appel lancé sur votre poste." } : { ok: false, msg: `Le fournisseur a répondu ${r.status} ${text}`.trim() };
  } finally { clearTimeout(t); }
};

// VICIdial / GoAutoDial agent API: external_dial on the agent's logged-in session.
const vicidialDial: Dial = async (cfg, sec, ext, number) => {
  const base = httpsBase(cfg.server_url);
  const q = new URLSearchParams({ source: "atlas", user: String(sec.api_user || ""), pass: String(sec.api_pass || ""), agent_user: ext, function: "external_dial",
    value: number.replace(/\D/g, ""), phone_code: String(cfg.phone_code || "1"), search: "YES", preview: "NO", focus: "YES" });
  const r = await get(`${base}/agc/api.php?${q}`, {});
  return /SUCCESS/i.test(r.text) ? { ok: true, msg: "Appel lancé dans la session VICIdial de l’agent." } : { ok: false, msg: `VICIdial : ${r.text.trim().slice(0, 160) || r.status}` };
};
const str = (v: unknown) => (v === null || v === undefined || v === "" ? null : String(v));

const P: Record<string, Provider> = {
  /* ── dialers ── */
  threecx: { kind: "dialer", secrets: ["client_id", "client_secret"], config: ["pbx_url"], test: threeCxTest, dial: threeCxDial, fallback: "configured" },
  voiso: { kind: "dialer", secrets: ["api_key"], config: ["cluster"], dial: voisoDial, fallback: "configured" },
  squaretalk: { kind: "dialer", secrets: ["api_token"], config: ["c2c_url", "c2c_method"], dial: templateDial, fallback: "configured" },
  vicidial: { kind: "dialer", secrets: ["api_user", "api_pass"], config: ["server_url", "phone_code"], test: vicidialTest, dial: vicidialDial, fallback: "configured" },
  goautodial: { kind: "dialer", secrets: ["api_user", "api_pass"], config: ["server_url", "phone_code"], test: vicidialTest, dial: vicidialDial, fallback: "configured" },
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
  const { data: allowed } = await db.rpc("org_plan_has_feature", { target_org_id: org, feature: "brokerage" });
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
    const testable = Object.fromEntries(Object.entries(P).map(([k, p]) => [k, { testable: Boolean(p.test), dial: Boolean(p.dial), fallback: p.fallback, secrets: p.secrets, config: p.config }]));
    // what the caller needs to dial: connections able to call, and whether they have an extension there
    const dialers = (conns || []).filter((c: Row) => P[String(c.provider)]?.dial && ["connected", "configured"].includes(String(c.status)))
      .map((c: Row) => ({ id: c.id, label: c.label, provider: c.provider, my_extension: (((c.config || {}) as Row).agent_map as Row | undefined)?.[u.user!.id] ?? null }));
    const safeConns = manage ? conns || [] : (conns || []).map((c: Row) => ({ ...c, config: { ...((c.config || {}) as Row), agent_map: undefined } }));
    const safeWa = manage ? wa || [] : (wa || []).map((n: Row) => ({ ...n, verify_token: undefined }));
    return json({ ok: true, connections: safeConns, whatsapp: safeWa, secrets_set: manage ? set : {}, providers: testable, dialers, can_manage: manage });
  }
  /* ── WhatsApp inbox (members; visibility = can_see_wa_conversation through the caller's RLS) ── */
  if (action.startsWith("wa_") && !["wa_save", "wa_test", "wa_delete"].includes(action)) {
    const loadConv = async (id: unknown) => {
      const { data: seen } = await userClient.from("wa_conversations").select("id").eq("id", String(id || "")).maybeSingle();
      if (!seen) return null;
      const { data } = await db.from("wa_conversations").select("*").eq("id", seen.id).eq("org_id", org).maybeSingle();
      return data as Row | null;
    };
    const numberCreds = async (numberId: unknown) => {
      const { data: n } = await db.from("whatsapp_numbers").select("id, phone_number_id, waba_id, status, label").eq("id", String(numberId || "")).eq("org_id", org).maybeSingle();
      const { data: s } = n ? await db.from("connector_secrets").select("secret").eq("kind", "whatsapp").eq("connection_id", n.id).maybeSingle() : { data: null };
      return { n, token: String(((s?.secret || {}) as Row).access_token || "") };
    };
    const graphSend = async (phoneNumberId: string, token: string, payload: Row) => {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15_000);
      try {
        const r = await fetch(`${GRAPH}/${encodeURIComponent(phoneNumberId)}/messages`, { method: "POST", signal: ctl.signal, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", ...payload }) });
        const j = await r.json().catch(() => ({})) as Row;
        const id = String((((j.messages as Row[]) || [])[0] || {}).id || "");
        return r.ok && id ? { ok: true, id } : { ok: false, msg: String(((j.error || {}) as Row).message || `HTTP ${r.status}`).slice(0, 300) };
      } finally { clearTimeout(t); }
    };
    const record = async (conv: Row, out: Row, channel: "whatsapp" | "telegram" | "email" = "whatsapp"): Promise<string | null> => {
      const now = new Date().toISOString();
      await db.from("wa_messages").insert({ org_id: org, conversation_id: conv.id, direction: "outbound", sent_by: u.user!.id, created_at: now, ...out });
      await db.from("wa_conversations").update({ last_message_at: now, last_preview: String(out.body || out.template || "").slice(0, 140), assigned_to: conv.assigned_to ?? u.user!.id, status: "open", updated_at: now }).eq("id", conv.id).eq("org_id", org);
      if (conv.contact_id && out.status !== "failed") {
        const title = channel === "telegram" ? "Telegram envoyé" : channel === "email" ? String(((out.media || {}) as Row).subject || "E-mail envoyé") : out.template ? `Modèle WhatsApp « ${out.template} »` : "WhatsApp envoyé";
        const { data: act } = await db.from("activities").insert({ org_id: org, contact_id: conv.contact_id, user_id: u.user!.id, type: channel, title: title.slice(0, 200), description: String(out.body || "").slice(0, 4000) || null, status: "completed", completed_at: now, performed_by: "user", metadata: { provider: channel === "whatsapp" ? "whatsapp_cloud" : channel, direction: "outbound", wa_message_id: out.wa_message_id ?? null, conversation_id: conv.id } }).select("id").maybeSingle();
        return act?.id ? String(act.id) : null;
      }
      return null;
    };

    if (action === "wa_send") {
      const conv = await loadConv(body.conversation_id);
      if (!conv) return json({ ok: false, msg: "Conversation introuvable." }, 404);
      const text = String(body.text || "").trim().slice(0, conv.channel === "email" ? 20000 : 4096);
      if (!text) return json({ ok: false, msg: "Message vide." }, 400);
      if (conv.channel === "telegram") {
        const { data: s2 } = await db.from("connector_secrets").select("secret").eq("kind", "telegram").eq("connection_id", String(conv.channel_id)).eq("org_id", org).maybeSingle();
        const token = String(((s2?.secret || {}) as Row).bot_token || "");
        if (!token) return json({ ok: false, msg: "Bot Telegram non configuré." });
        const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15_000);
        let r: { ok: boolean; id?: string; msg?: string };
        try {
          const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, { method: "POST", signal: ctl.signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: conv.wa_id, text }) });
          const j = await res.json().catch(() => ({})) as Row;
          r = j.ok ? { ok: true, id: `tg:${conv.wa_id}:${((j.result || {}) as Row).message_id}` } : { ok: false, msg: String(j.description || `HTTP ${res.status}`).slice(0, 300) };
        } catch (e) { r = { ok: false, msg: (e as Error).message }; } finally { clearTimeout(t); }
        const activityId = await record(conv, { type: "text", body: text, wa_message_id: r.ok ? r.id : null, status: r.ok ? "sent" : "failed", error: r.ok ? null : r.msg }, "telegram");
        return json({ ok: r.ok, msg: r.ok ? "Envoyé." : `Telegram a refusé : ${r.msg}`, activity_id: activityId });
      }
      if (conv.channel === "email") {
        // Through integration-action, as the caller: the chosen workspace sender (email_senders, 078) is
        // the From and the reply-to; without one, the workspace's default sender. Never a platform address.
        const senderId = body.sender_id ? String(body.sender_id) : "";
        const subj = String(body.subject || "").trim() || (conv.subject ? (/^re:/i.test(String(conv.subject)) ? String(conv.subject) : `Re: ${conv.subject}`) : "Message");
        let r: { ok: boolean; msg: string };
        try {
          const res = await fetch(`${url}/functions/v1/integration-action`, { method: "POST", headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
            body: JSON.stringify({ action: "send_email", params: { to: conv.wa_id, subject: subj.slice(0, 300), message: text, ...(senderId ? { sender_id: senderId } : {}) } }) });
          const j = await res.json().catch(() => ({})) as Row;
          r = { ok: Boolean(j.ok), msg: String(j.msg || `HTTP ${res.status}`) };
        } catch (e) { r = { ok: false, msg: (e as Error).message }; }
        const activityId = await record(conv, { type: "email", body: text, media: { subject: subj }, wa_message_id: null, status: r.ok ? "sent" : "failed", error: r.ok ? null : r.msg.slice(0, 300) }, "email");
        if (r.ok) await db.from("wa_conversations").update({ subject: subj }).eq("id", conv.id);
        return json({ ok: r.ok, msg: r.ok ? "E-mail envoyé." : `E-mail non envoyé : ${r.msg}`, activity_id: activityId });
      }
      const open = conv.last_inbound_at && Date.now() - Date.parse(String(conv.last_inbound_at)) < 24 * 3600_000;
      if (!open) return json({ ok: false, window_closed: true, msg: "Plus de 24 h depuis le dernier message du client : WhatsApp n’autorise qu’un modèle approuvé." });
      const { n, token } = await numberCreds(conv.number_id);
      if (!n || !token) return json({ ok: false, msg: "Numéro WhatsApp sans jeton d’accès." });
      const r = await graphSend(String(n.phone_number_id), token, { to: conv.wa_id, type: "text", text: { preview_url: true, body: text } });
      const activityId = await record(conv, { type: "text", body: text, wa_message_id: r.ok ? r.id : null, status: r.ok ? "sent" : "failed", error: r.ok ? null : r.msg });
      return json({ ok: r.ok, msg: r.ok ? "Envoyé." : `Meta a refusé : ${r.msg}`, activity_id: activityId });
    }

    if (action === "wa_templates") {
      const { n, token } = await numberCreds(body.number_id);
      if (!n?.waba_id || !token) return json({ ok: false, msg: "Renseignez le WABA ID et le jeton du numéro.", templates: [] });
      const r = await get(`${GRAPH}/${encodeURIComponent(String(n.waba_id))}/message_templates?status=APPROVED&limit=200&fields=name,language,category,components`, { Authorization: `Bearer ${token}` });
      let j: Row = {}; try { j = JSON.parse(r.text); } catch { /* */ }
      if (r.status !== 200) return json({ ok: false, msg: `Meta : ${String(((j.error || {}) as Row).message || r.status)}`, templates: [] });
      const templates = ((j.data as Row[]) || []).map((t) => {
        const bodyC = ((t.components as Row[]) || []).find((c) => c.type === "BODY") as Row | undefined;
        const text = String(bodyC?.text || "");
        const params = new Set((text.match(/\{\{\d+\}\}/g) || [])).size;
        return { name: t.name, language: t.language, category: t.category, text, params };
      });
      return json({ ok: true, templates });
    }

    if (action === "wa_send_template") {
      const conv = await loadConv(body.conversation_id);
      if (!conv) return json({ ok: false, msg: "Conversation introuvable." }, 404);
      if (conv.channel !== "whatsapp") return json({ ok: false, msg: "Les modèles ne concernent que WhatsApp." }, 400);
      const name = String(body.template || ""); const lang = String(body.language || "");
      if (!/^[a-z0-9_]{1,512}$/.test(name) || !/^[a-zA-Z_]{2,10}$/.test(lang)) return json({ ok: false, msg: "Modèle invalide." }, 400);
      const params = (Array.isArray(body.params) ? body.params : []).map((x) => String(x).slice(0, 1000)).slice(0, 20);
      const { n, token } = await numberCreds(conv.number_id);
      if (!n || !token) return json({ ok: false, msg: "Numéro WhatsApp sans jeton d’accès." });
      const tpl: Row = { name, language: { code: lang } };
      if (params.length) tpl.components = [{ type: "body", parameters: params.map((text) => ({ type: "text", text })) }];
      const r = await graphSend(String(n.phone_number_id), token, { to: conv.wa_id, type: "template", template: tpl });
      const shown = String(body.preview || "").slice(0, 4096) || null;
      const activityId = await record(conv, { type: "template", template: name, body: shown, wa_message_id: r.ok ? r.id : null, status: r.ok ? "sent" : "failed", error: r.ok ? null : r.msg });
      return json({ ok: r.ok, msg: r.ok ? "Modèle envoyé." : `Meta a refusé : ${r.msg}`, activity_id: activityId });
    }

    if (action === "wa_start") {
      // open (or reuse) a conversation with a contact the caller can see; the first message must be a template
      const { data: visible } = await userClient.from("contacts_v").select("id").eq("id", String(body.contact_id || "")).maybeSingle();
      if (!visible) return json({ ok: false, msg: "Fiche introuvable ou hors de votre portefeuille." }, 404);
      const { data: c } = await db.from("contacts").select("id, phone, whatsapp, first_name, last_name").eq("id", visible.id).eq("org_id", org).maybeSingle();
      const digits = String(c?.whatsapp || c?.phone || "").replace(/\D/g, "");
      if (digits.length < 8) return json({ ok: false, msg: "Numéro international complet requis sur la fiche (indicatif pays inclus)." });
      const { n } = await numberCreds(body.number_id);
      if (!n) return json({ ok: false, msg: "Choisissez un numéro WhatsApp." }, 400);
      const { data: ex } = await db.from("wa_conversations").select("id").eq("number_id", n.id).eq("wa_id", digits).maybeSingle();
      if (ex) return json({ ok: true, conversation_id: ex.id });
      const { data: created, error } = await db.from("wa_conversations").insert({ org_id: org, number_id: n.id, wa_id: digits, contact_id: c!.id, profile_name: `${c?.first_name || ""} ${c?.last_name || ""}`.trim() || null, assigned_to: u.user.id }).select("id").single();
      if (error) return json({ ok: false, msg: error.message }, 400);
      return json({ ok: true, conversation_id: created.id });
    }

    const conv = await loadConv(body.conversation_id);
    if (!conv) return json({ ok: false, msg: "Conversation introuvable." }, 404);
    const isLead = ["owner", "admin", "manager", "qc"].includes(me.role);
    if (action === "wa_read") { await db.from("wa_conversations").update({ unread: 0 }).eq("id", conv.id); return json({ ok: true }); }
    if (action === "wa_status") {
      const st = body.status === "closed" ? "closed" : "open";
      await db.from("wa_conversations").update({ status: st, updated_at: new Date().toISOString() }).eq("id", conv.id);
      return json({ ok: true });
    }
    if (action === "wa_link_contact") {
      // link (or unlink) the conversation to a contact the caller can see — needed for Telegram / unknown senders
      const cid = body.contact_id ? String(body.contact_id) : null;
      if (cid) { const { data: v } = await userClient.from("contacts_v").select("id").eq("id", cid).maybeSingle(); if (!v) return json({ ok: false, msg: "Fiche introuvable ou hors de votre portefeuille." }, 404); }
      await db.from("wa_conversations").update({ contact_id: cid, updated_at: new Date().toISOString() }).eq("id", conv.id).eq("org_id", org);
      await audit("update", "wa_conversation", String(conv.id), String(conv.wa_id), { contact_id: cid });
      return json({ ok: true });
    }
    if (action === "wa_assign") {
      const to = body.user_id ? String(body.user_id) : null;
      // an agent can take an unassigned conversation for themselves; reassigning is for leads
      if (!isLead && !(to === u.user.id && !conv.assigned_to)) return json({ ok: false, msg: "Seuls les managers réaffectent une conversation." }, 403);
      if (to) { const { data: m } = await db.from("profiles").select("id").eq("id", to).eq("org_id", org).maybeSingle(); if (!m) return json({ ok: false, msg: "Membre inconnu." }, 400); }
      await db.from("wa_conversations").update({ assigned_to: to, updated_at: new Date().toISOString() }).eq("id", conv.id);
      await audit("update", "wa_conversation", String(conv.id), String(conv.wa_id), { assigned_to: to });
      if (to && to !== u.user.id) await db.from("notifications").insert({ org_id: org, user_id: to, type: "info", title: `Conversation ${conv.channel === "telegram" ? "Telegram" : conv.channel === "email" ? "e-mail" : "WhatsApp"} assignée`, message: String(conv.profile_name || conv.wa_id), link: `/app/whatsapp?c=${conv.id}` });
      return json({ ok: true });
    }
    return json({ ok: false, msg: "Unknown action" }, 400);
  }

  if (action === "dial") {
    // Any member can call a contact or lead they can see, from their own extension.
    const table = body.lead_id ? "leads" : "contacts";
    const rid = String(body.lead_id || body.contact_id || "");
    const view = table === "leads" ? "leads_v" : "contacts_v";
    const { data: visible } = await userClient.from(view).select("id").eq("id", rid).maybeSingle();
    if (!visible) return json({ ok: false, msg: "Fiche introuvable ou hors de votre portefeuille." }, 404);
    const { data: rec } = await db.from(table).select("id, phone").eq("id", rid).eq("org_id", org).maybeSingle();
    const number = String(rec?.phone || "").replace(/[^\d+]/g, "");
    if (number.replace(/\D/g, "").length < 6) return json({ ok: false, msg: "Aucun numéro de téléphone valide sur la fiche." });
    const { data: c } = await db.from("telephony_connections").select("*").eq("id", String(body.connection_id || "")).eq("org_id", org).maybeSingle();
    const p = c ? P[String(c.provider)] : undefined;
    if (!c || !p?.dial) return json({ ok: false, msg: "Choisissez un dialer configuré pour l’appel." });
    const ext = String((((c.config || {}) as Row).agent_map as Row | undefined)?.[u.user.id] || "");
    if (!ext) return json({ ok: false, msg: "Aucun poste ne vous est attribué sur ce dialer : un administrateur l’ajoute dans Dialers & SIP > Réglages." });
    const { data: s2 } = await db.from("connector_secrets").select("secret").eq("kind", "telephony").eq("connection_id", c.id).maybeSingle();
    let r: { ok: boolean; msg: string; call_id?: string | null };
    try { r = await p.dial((c.config || {}) as Row, (s2?.secret || {}) as Row, ext, number); } catch (e) { r = { ok: false, msg: (e as Error).message }; }
    let activityId: string | null = null;
    if (r.ok) {
      const { data: act } = await db.from("activities").insert({
        org_id: org, [table === "leads" ? "lead_id" : "contact_id"]: rid, user_id: u.user.id, type: "call", title: `Appel sortant via ${c.label}`.slice(0, 200),
        status: "completed", completed_at: new Date().toISOString(), performed_by: "user", metadata: { provider: c.provider, direction: "outbound", extension: ext, call_id: r.call_id ?? null },
      }).select("id").single();
      activityId = (act?.id as string | undefined) ?? null;
      await db.from("agent_status").upsert({ user_id: u.user.id, org_id: org, status: "on_call", source: String(c.provider), updated_at: new Date().toISOString() }, { onConflict: "user_id" });
    } else if (c.status === "configured") {
      await db.from("telephony_connections").update({ last_error: r.msg.slice(0, 300) }).eq("id", c.id).eq("org_id", org);
    }
    return json({ ok: r.ok, msg: r.msg, activity_id: activityId });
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

  if (action === "webhook") {
    // Address the dialer posts call / agent events to (edge function telephony-webhook). The token is
    // created once and kept server side; "rotate: true" replaces it (the old address stops working).
    const { data: c } = await db.from("telephony_connections").select("id, provider, kind").eq("id", String(body.id || "")).eq("org_id", org).maybeSingle();
    if (!c || c.kind !== "dialer") return json({ ok: false, msg: "Dialer introuvable." }, 404);
    const { data: cur } = await db.from("connector_secrets").select("secret").eq("kind", "telephony").eq("connection_id", c.id).maybeSingle();
    const curSecret = (cur?.secret || {}) as Row;
    let token = String(curSecret.webhook_token || "");
    if (!token || body.rotate === true) {
      token = `atlas_tw_${Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => b.toString(16).padStart(2, "0")).join("")}`;
      await db.from("connector_secrets").upsert({ kind: "telephony", connection_id: c.id, org_id: org, secret: { ...curSecret, webhook_token: token }, updated_at: new Date().toISOString() });
      await db.from("audit_logs").insert({ org_id: org, actor_type: "user", actor_id: u.user.id, action: body.rotate ? "rotate" : "create", entity_type: "telephony_webhook", entity_id: c.id, entity_name: String(c.provider), source: "telephony-connector" });
    }
    const base = `${Deno.env.get("SUPABASE_URL")}/functions/v1/telephony-webhook`;
    return json({ ok: true, url: `${base}?c=${c.id}&t=${token}`, url_without_token: `${base}?c=${c.id}`, token });
  }

  if (action === "save") {
    const provider = String(body.provider || "");
    const p = P[provider];
    if (!p) return json({ ok: false, msg: "Fournisseur inconnu" }, 400);
    const cfgIn = (body.config && typeof body.config === "object" ? body.config : {}) as Row;
    const config: Row = {};
    for (const k of p.config) if (cfgIn[k] !== undefined && cfgIn[k] !== "") config[k] = String(cfgIn[k]).slice(0, 500);
    if (p.dial && cfgIn.agent_map && typeof cfgIn.agent_map === "object") {
      const { data: members } = await db.from("profiles").select("id").eq("org_id", org);
      const ids = new Set((members || []).map((m: Row) => String(m.id)));
      const map: Row = {};
      for (const [uid, ext] of Object.entries(cfgIn.agent_map as Row)) if (ids.has(uid) && /^[\w@.+-]{1,40}$/.test(String(ext || "").trim())) map[uid] = String(ext).trim();
      config.agent_map = map;
    }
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
  if (action === "sender_save") {
    // A sending address of the workspace (support@company.com…). Unique across the platform.
    const id = body.id ? String(body.id) : "";
    const addr = String(body.address || "").trim().toLowerCase();
    const name = String(body.display_name || "").replace(/[<>"\r\n]/g, "").trim().slice(0, 120);
    if (addr.length > 200 || !/^[^\s@<>"]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(addr)) return json({ ok: false, msg: "Adresse e-mail invalide." }, 400);
    const inbound = String(await getSecret("INBOUND_EMAIL_DOMAIN") || "").toLowerCase();
    const dom = addr.split("@")[1];
    if (inbound && (dom === inbound || dom.endsWith(`.${inbound}`))) return json({ ok: false, msg: "Indiquez une adresse de votre entreprise, pas l’adresse technique de réception." }, 400);
    const makeDefault = Boolean(body.is_default);
    const { count } = await db.from("email_senders").select("id", { count: "exact", head: true }).eq("org_id", org);
    if (!id && (count || 0) >= 20) return json({ ok: false, msg: "20 adresses au maximum." }, 400);
    const isDefault = makeDefault || (!id && !count);
    if (isDefault) await db.from("email_senders").update({ is_default: false }).eq("org_id", org).eq("is_default", true);
    const row = { address: addr, display_name: name || null, is_default: isDefault };
    const res = id
      ? await db.from("email_senders").update(row).eq("id", id).eq("org_id", org).select("id").maybeSingle()
      : await db.from("email_senders").insert({ ...row, org_id: org, created_by: u.user.id }).select("id").single();
    if (res.error) return json({ ok: false, msg: /duplicate|unique/i.test(res.error.message) ? "Cette adresse est déjà utilisée par un autre espace." : res.error.message }, 400);
    if (!res.data) return json({ ok: false, msg: "Adresse introuvable." }, 404);
    await audit(id ? "update" : "create", "email_sender", String(res.data.id), addr);
    return json({ ok: true, id: res.data.id, msg: `${addr} enregistrée.` });
  }

  if (action === "sender_delete") {
    const id = String(body.id || "");
    const { data: snd } = await db.from("email_senders").select("id, address, is_default").eq("id", id).eq("org_id", org).maybeSingle();
    if (!snd) return json({ ok: false, msg: "Adresse introuvable." }, 404);
    await db.from("email_senders").delete().eq("id", id).eq("org_id", org);
    if (snd.is_default) {
      const { data: next } = await db.from("email_senders").select("id").eq("org_id", org).order("created_at").limit(1).maybeSingle();
      if (next) await db.from("email_senders").update({ is_default: true }).eq("id", next.id);
    }
    await audit("delete", "email_sender", id, String(snd.address));
    return json({ ok: true, msg: "Adresse retirée." });
  }

  if (action === "tg_save") {
    // Connect a Telegram bot (token from @BotFather): checked with getMe, webhook set with a secret token.
    const label = String(body.label || "Telegram").trim().slice(0, 80) || "Telegram";
    const teamId = body.team_id ? String(body.team_id) : null;
    if (teamId) { const { data: tm } = await db.from("teams").select("id").eq("id", teamId).eq("org_id", org).maybeSingle(); if (!tm) return json({ ok: false, msg: "Équipe inconnue." }, 400); }
    let id = body.id ? String(body.id) : "";
    const { data: cur } = id ? await db.from("connector_secrets").select("secret").eq("kind", "telegram").eq("connection_id", id).eq("org_id", org).maybeSingle() : { data: null };
    const token = String(body.bot_token || "").trim() || String(((cur?.secret || {}) as Row).bot_token || "");
    if (!/^\d{5,15}:[A-Za-z0-9_-]{30,60}$/.test(token)) return json({ ok: false, msg: "Jeton de bot invalide (format 123456789:AA…, donné par @BotFather)." }, 400);
    const me2 = await fetch(`https://api.telegram.org/bot${token}/getMe`).then((r) => r.json()).catch(() => ({})) as Row;
    if (!me2.ok) return json({ ok: false, msg: `Telegram refuse ce jeton : ${String(me2.description || "inconnu")}` });
    const bot = (me2.result || {}) as Row;
    const row = { org_id: org, kind: "telegram", label, team_id: teamId, config: { bot_id: bot.id, bot_username: bot.username }, updated_at: new Date().toISOString() };
    if (id) {
      const { data: ex } = await db.from("messaging_channels").select("id").eq("id", id).eq("org_id", org).eq("kind", "telegram").maybeSingle();
      if (!ex) return json({ ok: false, msg: "Canal introuvable." }, 404);
      await db.from("messaging_channels").update(row).eq("id", id);
    } else {
      const { data: created, error } = await db.from("messaging_channels").insert({ ...row, created_by: u.user.id }).select("id").single();
      if (error) return json({ ok: false, msg: error.message }, 400);
      id = created.id;
    }
    const secret = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, "0")).join("");
    const hook = `${url}/functions/v1/telegram-webhook?c=${id}`;
    const sw = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: hook, secret_token: secret, allowed_updates: ["message", "edited_message"], drop_pending_updates: false }) }).then((r) => r.json()).catch(() => ({})) as Row;
    await db.from("connector_secrets").upsert({ kind: "telegram", connection_id: id, org_id: org, secret: { bot_token: token, webhook_secret: secret }, updated_at: new Date().toISOString() });
    await db.from("messaging_channels").update({ status: sw.ok ? "connected" : "error", last_error: sw.ok ? null : String(sw.description || "setWebhook refusé").slice(0, 300) }).eq("id", id);
    await audit(body.id ? "update" : "create", "telegram_bot", id, `@${bot.username}`);
    return json({ ok: Boolean(sw.ok), id, msg: sw.ok ? `Bot @${bot.username} connecté : ses messages privés arrivent dans la boîte de réception.` : `Webhook refusé : ${String(sw.description || "")}` });
  }

  if (action === "tg_delete") {
    const id = String(body.id || "");
    const { data: ch } = await db.from("messaging_channels").select("id, label").eq("id", id).eq("org_id", org).eq("kind", "telegram").maybeSingle();
    if (!ch) return json({ ok: false, msg: "Canal introuvable." }, 404);
    const { data: s2 } = await db.from("connector_secrets").select("secret").eq("kind", "telegram").eq("connection_id", id).maybeSingle();
    const token = String(((s2?.secret || {}) as Row).bot_token || "");
    if (token) await fetch(`https://api.telegram.org/bot${token}/deleteWebhook`, { method: "POST" }).catch(() => undefined);
    await db.from("connector_secrets").delete().eq("kind", "telegram").eq("connection_id", id);
    await db.from("messaging_channels").delete().eq("id", id).eq("org_id", org);
    await audit("delete", "telegram_bot", id, String(ch.label));
    return json({ ok: true });
  }

  if (action === "wa_save") {
    const phoneNumberId = String(body.phone_number_id || "").trim();
    if (!/^\d{5,25}$/.test(phoneNumberId)) return json({ ok: false, msg: "Phone number ID invalide (chiffres, visible dans Meta > WhatsApp > Configuration de l’API)." }, 400);
    const row: Row = { org_id: org, label: String(body.label || "WhatsApp").slice(0, 80), phone_number_id: phoneNumberId, waba_id: body.waba_id ? String(body.waba_id).slice(0, 40) : null, team_id: body.team_id ? String(body.team_id) : null, updated_at: new Date().toISOString() };
    if (!body.id) row.verify_token = `atlas_wv_${Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => b.toString(16).padStart(2, "0")).join("")}`;
    let id = body.id ? String(body.id) : "";
    if (id) await db.from("whatsapp_numbers").update(row).eq("id", id).eq("org_id", org);
    else {
      const { data, error } = await db.from("whatsapp_numbers").insert({ ...row, created_by: u.user.id }).select("id").single();
      if (error) return json({ ok: false, msg: error.code === "23505" ? "Ce numéro est déjà enregistré." : error.message }, 400);
      id = data.id;
    }
    const changed = await saveSecret("whatsapp", id, ["access_token", "app_secret"]);
    const { data: vt } = await db.from("whatsapp_numbers").select("verify_token").eq("id", id).maybeSingle();
    if (!vt?.verify_token) await db.from("whatsapp_numbers").update({ verify_token: `atlas_wv_${Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => b.toString(16).padStart(2, "0")).join("")}` }).eq("id", id).eq("org_id", org);
    await audit(body.id ? "update" : "create", "whatsapp_number", id, String(row.label), { secret_fields_changed: changed });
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
