import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { safeEqual } from "../_shared/sign.ts";

// Call and agent events pushed by a dialer (verify_jwt = false: the dialer calls it).
//   POST /telephony-webhook?c=<telephony connection id>&t=<webhook token>
// The token is generated per connection (telephony-connector action "webhook") and kept in
// connector_secrets; Voiso may also carry it in its own "secret" field instead of the URL.
// Adapters:
//   voiso   — documented webhooks: {outbound|inbound|dialer}.call.{answered|hangup|ended}, agent.status.update
//             https://developers.voiso.com/reference/webhooks-overview
//   threecx — 3CX CRM template "call journaling" (ReportCall scenario, a REST POST built by the template):
//             CallType, Number, Agent (extension), Duration, CallStartTimeUTC, CallEndTimeUTC… (see UI help)
//             3CX has no agent-state webhook: states stay manual or come from the click-to-call.
//   generic — Atlas format for any other dialer (Squaretalk, CommPeak, in-house…):
//             { event: "call.ended" | "call.missed" | "call.answered" | "agent.status", call: {...}, agent: {...} }
// Effects: one call activity per provider call id (the click-to-call activity is completed, never doubled),
// missed inbound calls → customer_events "call_missed" (call-back automation), agent states → agent_status.
type Row = Record<string, unknown>;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const s = (v: unknown) => (v === null || v === undefined || v === "" ? null : String(v));
const n = (v: unknown) => { const x = Number(v); return Number.isFinite(x) ? x : null; };

type AgentState = "available" | "on_call" | "wrap_up" | "break" | "offline";
interface CallEv {
  kind: "call";
  phase: "answered" | "ended" | "missed";
  id: string;
  direction: "inbound" | "outbound";
  number: string | null;      // the customer's number
  duration: number | null;    // talk time in seconds when known
  recording_url: string | null;
  provider_disposition: string | null;
  wrap_up: string | null;
  notes: string | null;
  campaign: string | null;
  agent: { email?: string | null; extension?: string | null; name?: string | null };
  at: string;
}
interface AgentEv { kind: "agent"; state: AgentState; agent: { email?: string | null; extension?: string | null }; at: string }
type Ev = CallEv | AgentEv;

function agentState(v: unknown): AgentState | null {
  const t = String(v || "").toLowerCase().replace(/[\s_-]+/g, " ").trim();
  if (!t) return null;
  if (/^(available|ready|online|idle|waiting)/.test(t)) return "available";
  if (/(on call|talking|in call|busy|ringing|dialing)/.test(t)) return "on_call";
  if (/(wrap|after call|acw|post call)/.test(t)) return "wrap_up";
  if (/(break|lunch|pause|meeting|training|away|not ready|unavailable|dnd)/.test(t)) return "break";
  if (/(offline|logged out|logout|log off|signed out)/.test(t)) return "offline";
  return null;
}

/** "00:01:35", "95", "1:35" → seconds. */
function seconds(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Math.max(0, Math.round(v));
  const t = String(v).trim();
  if (/^\d+(\.\d+)?$/.test(t)) return Math.round(Number(t));
  const p = t.split(":").map(Number);
  if (p.some((x) => !Number.isFinite(x))) return null;
  return p.reduce((acc, x) => acc * 60 + x, 0);
}

function voiso(b: Row): Ev[] {
  const ev = String(b.event || "");
  const d = (b.data || b.payload || {}) as Row;
  const at = s(b.timestamp) || new Date().toISOString();
  if (ev === "agent.status.update") {
    const st = agentState(((d.status || {}) as Row).current ?? d.status);
    return st ? [{ kind: "agent", state: st, agent: { email: s(d.email), extension: s(d.extension) }, at }] : [];
  }
  const m = ev.match(/^(outbound|inbound|dialer)\.call\.(answered|hangup|ended)$/);
  if (!m) return [];
  const type = m[1];
  const dur = (d.duration || {}) as Row;
  const agent = (d.agent || {}) as Row;
  const inbound = type === "inbound";
  const talk = n(dur.talk_time);
  const disposition = s(d.disposition);
  const answered = m[2] === "answered" || (talk !== null ? talk > 0 : !/no answer|missed|abandon|busy|fail|machine|voicemail/i.test(disposition || ""));
  const wrap = (d.wrap_up_code || {}) as Row;
  const campaign = (d.campaign || {}) as Row;
  const phase: CallEv["phase"] = m[2] === "answered" ? "answered" : inbound && !answered ? "missed" : "ended";
  return [{
    kind: "call", phase, id: String(d.id || ""), direction: inbound ? "inbound" : "outbound",
    // talk time only: "total" includes ringing, so without talk_time use total − dialing_time; a missed call lasted 0 s
    number: s(inbound ? d.calling_number : d.called_number),
    duration: phase === "missed" ? 0 : talk ?? (m[2] === "answered" ? null : (n(dur.total) !== null && n(dur.dialing_time) !== null ? Math.max(0, n(dur.total)! - n(dur.dialing_time)!) : null)),
    recording_url: s(d.recording_url ?? d.recording), provider_disposition: disposition,
    wrap_up: s(wrap.description ?? wrap.code), notes: s(d.notes), campaign: s(campaign.name),
    agent: { email: s(agent.email), extension: s(agent.extension), name: s(agent.name) }, at,
  }];
}

function threecx(b: Row): Ev[] {
  // Keys as named in the template; accept the usual spellings.
  const g = (...k: string[]) => { for (const x of k) { const v = b[x] ?? b[x.toLowerCase()]; if (v !== undefined && v !== "") return v; } return undefined; };
  const type = String(g("CallType", "call_type", "type") || "").toLowerCase();
  const number = s(g("Number", "number", "phone"));
  if (!type || !number) return [];
  const inbound = type.startsWith("inbound") || type === "missed";
  const missed = type === "missed";
  const notAnswered = type === "notanswered" || type === "not_answered";
  const start = s(g("CallStartTimeUTC", "call_start_utc", "start"));
  const end = s(g("CallEndTimeUTC", "call_end_utc", "end"));
  const id = s(g("CallId", "call_id", "id")) || `3cx:${number.replace(/\D/g, "")}:${start || end || Date.now()}`;
  return [{
    kind: "call", phase: missed ? "missed" : "ended", id, direction: inbound ? "inbound" : "outbound",
    number, duration: missed || notAnswered ? 0 : seconds(g("Duration", "duration")),
    recording_url: s(g("RecordingUrl", "recording_url")), provider_disposition: notAnswered ? "Not answered" : missed ? "Missed" : "Answered",
    wrap_up: null, notes: null, campaign: s(g("QueueExtension", "queue")),
    agent: { extension: s(g("Agent", "agent_extension", "extension")), email: s(g("AgentEmail", "agent_email")), name: [s(g("AgentFirstName")), s(g("AgentLastName"))].filter(Boolean).join(" ") || null },
    at: end || start || new Date().toISOString(),
  }];
}

function generic(b: Row): Ev[] {
  const list = Array.isArray(b.events) ? (b.events as Row[]) : [b];
  const out: Ev[] = [];
  for (const e of list.slice(0, 100)) {
    const ev = String(e.event || e.type || "");
    const agent = (e.agent || {}) as Row;
    const at = s(e.occurred_at ?? e.timestamp) || new Date().toISOString();
    if (ev === "agent.status" || ev === "agent_status") {
      const st = agentState(agent.status ?? e.status);
      if (st) out.push({ kind: "agent", state: st, agent: { email: s(agent.email), extension: s(agent.extension) }, at });
      continue;
    }
    const m = ev.match(/^call[._](answered|ended|missed)$/);
    if (!m) continue;
    const c = (e.call || e) as Row;
    const dir = String(c.direction || "").toLowerCase().startsWith("in") ? "inbound" : "outbound";
    out.push({
      kind: "call", phase: m[1] as CallEv["phase"], id: String(c.id || ""), direction: dir,
      number: s(c.number ?? c.customer_number), duration: seconds(c.duration), recording_url: s(c.recording_url),
      provider_disposition: s(c.disposition), wrap_up: s(c.wrap_up ?? c.disposition_code), notes: s(c.notes), campaign: s(c.campaign),
      agent: { email: s(agent.email ?? c.agent_email), extension: s(agent.extension ?? c.agent_extension), name: s(agent.name) }, at,
    });
  }
  return out;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ ok: false, error: "POST only" }, 405);
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const url = new URL(req.url);
  const connId = url.searchParams.get("c") || "";
  if (!/^[0-9a-f-]{36}$/i.test(connId)) return json({ ok: false, error: "Missing connection id (?c=)" }, 400);

  const raw = await req.text();
  if (raw.length > 256_000) return json({ ok: false, error: "Payload too large" }, 413);
  let body: Row = {};
  const ctype = req.headers.get("content-type") || "";
  try { body = ctype.includes("application/x-www-form-urlencoded") ? Object.fromEntries(new URLSearchParams(raw)) : (raw ? JSON.parse(raw) : {}); }
  catch { body = Object.fromEntries(new URLSearchParams(raw)); }

  const { data: conn } = await db.from("telephony_connections").select("id, org_id, provider, label, config").eq("id", connId).maybeSingle();
  if (!conn) return json({ ok: false, error: "Unknown connection" }, 404);
  const { data: sec } = await db.from("connector_secrets").select("secret").eq("kind", "telephony").eq("connection_id", conn.id).eq("org_id", conn.org_id).maybeSingle();
  const expected = String(((sec?.secret || {}) as Row).webhook_token || "");
  const given = url.searchParams.get("t") || (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "") || String(body.secret || body.key || "");
  if (!expected || !given || !safeEqual(given, expected)) return json({ ok: false, error: "Bad or missing webhook token" }, 401);
  const org = String(conn.org_id);
  const { data: allowed } = await db.rpc("org_plan_has_feature", { target_org_id: org, feature: "brokerage" });
  if (allowed === false) return json({ ok: false, error: "The call center features need the Pro or Enterprise plan" }, 402);

  const provider = String(conn.provider);
  const events = provider === "voiso" ? voiso(body) : provider === "threecx" ? threecx(body) : generic(body);
  const now = new Date().toISOString();
  if (!events.length) {
    await db.from("telephony_connections").update({ last_event_at: now }).eq("id", conn.id);
    return json({ ok: true, handled: 0 });
  }

  // agent lookup: extension (connection agent_map, then profile extension) or e-mail, within the org only
  const agentMap = ((conn.config || {}) as Row).agent_map as Record<string, string> | undefined;
  const cache = new Map<string, string | null>();
  async function agentId(a: { email?: string | null; extension?: string | null }): Promise<string | null> {
    const key = `${a.extension || ""}|${(a.email || "").toLowerCase()}`;
    if (cache.has(key)) return cache.get(key)!;
    let id: string | null = null;
    if (a.extension && agentMap) id = Object.entries(agentMap).find(([, ext]) => String(ext) === String(a.extension))?.[0] ?? null;
    if (!id && a.email) {
      const { data: p } = await db.from("profiles").select("id").eq("org_id", org).ilike("email", a.email).maybeSingle();
      id = (p?.id as string | undefined) ?? null;
    }
    if (id) { const { data: ok } = await db.from("profiles").select("id").eq("id", id).eq("org_id", org).maybeSingle(); if (!ok) id = null; }
    cache.set(key, id);
    return id;
  }
  async function contactFor(num: string | null): Promise<string | null> {
    const d = (num || "").replace(/\D/g, "");
    if (d.length < 6) return null;
    const { data } = await db.rpc("match_contact_by_phone", { p_org: org, p_digits: d });
    return typeof data === "string" ? data : null;
  }

  let handled = 0;
  for (const e of events) {
    if (e.kind === "agent") {
      const uid = await agentId(e.agent);
      if (!uid) continue;
      await db.from("agent_status").upsert({ user_id: uid, org_id: org, status: e.state, source: provider, updated_at: e.at && !Number.isNaN(Date.parse(e.at)) ? new Date(e.at).toISOString() : now }, { onConflict: "user_id" });
      handled++;
      continue;
    }
    if (!e.id) continue;
    const uid = await agentId(e.agent);
    if (e.phase === "answered") {
      if (uid) await db.from("agent_status").upsert({ user_id: uid, org_id: org, status: "on_call", source: provider, updated_at: now }, { onConflict: "user_id" });
      handled++;
      continue;
    }
    const contactId = await contactFor(e.number);
    const meta: Row = {
      provider, connection_id: conn.id, call_id: e.id, direction: e.direction, duration: e.duration,
      recording_url: e.recording_url && /^https:\/\//.test(e.recording_url) ? e.recording_url : null,
      provider_disposition: e.provider_disposition, wrap_up: e.wrap_up, campaign: e.campaign,
      number_last4: (e.number || "").replace(/\D/g, "").slice(-4) || null, missed: e.phase === "missed" || null,
    };
    // A wrap-up code that matches one of the workspace's call results becomes the Atlas result.
    if (e.wrap_up) {
      const { data: list } = await db.rpc("org_call_dispositions", { p_org: org });
      const w = e.wrap_up.toLowerCase().trim();
      const hit = (Array.isArray(list) ? list as Row[] : []).find((d) => [d.key, d.fr, d.en].some((x) => String(x || "").toLowerCase().trim() === w));
      if (hit) Object.assign(meta, { disposition: hit.key, disposition_kind: hit.kind, disposition_at: now, disposition_by: uid });
    }
    // the activity Atlas created for its own click-to-call, or one this webhook already wrote
    const { data: existing } = await db.from("activities").select("id, metadata").eq("org_id", org).eq("type", "call")
      .eq("metadata->>call_id", e.id).order("created_at", { ascending: false }).limit(1).maybeSingle();
    const clean = Object.fromEntries(Object.entries(meta).filter(([, v]) => v !== null && v !== undefined));
    if (existing) {
      const prev = (existing.metadata || {}) as Row;
      // never overwrite a result the agent already chose in Atlas
      if (prev.disposition) { delete clean.disposition; delete clean.disposition_kind; delete clean.disposition_at; delete clean.disposition_by; }
      await db.from("activities").update({ metadata: { ...prev, ...clean }, ...(e.notes ? { description: e.notes } : {}) }).eq("id", existing.id).eq("org_id", org);
    } else {
      const label = e.phase === "missed" ? "Appel manqué" : e.direction === "inbound" ? "Appel entrant" : "Appel sortant";
      await db.from("activities").insert({
        org_id: org, type: "call", contact_id: contactId, user_id: uid, title: `${label} (${conn.label})`.slice(0, 200),
        description: e.notes, status: "completed", completed_at: e.at && !Number.isNaN(Date.parse(e.at)) ? new Date(e.at).toISOString() : now,
        performed_by: "user", metadata: clean,
      });
    }
    if (e.phase === "missed" && contactId) {
      // feeds the "missed call → call-back task" automation (068); deduplicated per call (retries)
      const ext = `${provider}:${conn.id}:${e.id}`.slice(0, 200);
      const { data: seen } = await db.from("customer_events").select("id").eq("org_id", org).eq("external_id", ext).limit(1).maybeSingle();
      if (!seen) await db.from("customer_events").insert({
        org_id: org, contact_id: contactId, event_type: "call_missed", title: `Appel manqué (${conn.label})`,
        external_id: ext, payload: { provider, call_id: e.id },
        occurred_at: e.at && !Number.isNaN(Date.parse(e.at)) ? new Date(e.at).toISOString() : now,
      }).then(() => undefined, () => undefined);
    }
    // call over: the agent goes to wrap-up until they record the result (or the dialer says otherwise)
    if (uid) {
      const { data: cur } = await db.from("agent_status").select("status, source").eq("user_id", uid).maybeSingle();
      if (!cur || cur.status === "on_call") await db.from("agent_status").upsert({ user_id: uid, org_id: org, status: "wrap_up", source: provider, updated_at: now }, { onConflict: "user_id" });
    }
    handled++;
  }
  await db.from("telephony_connections").update({ last_event_at: now }).eq("id", conn.id);
  return json({ ok: true, handled });
});
