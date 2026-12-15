// Fintex Capital (fintexcapital.vip) — two-way connector, built on Fintex's own CRM contract
// (repo biedavinc-cloud/fintex: src/lib/crm/adapters.server.js, api.server.js, commands.server.js).
//
// Fintex → Atlas: signed webhook envelopes
//   { id: "evt_…", type: "deposit.completed", api_version: "2026-12", source: "fintex-capital",
//     occurred_at, company, data: { client: { id, email, name, phone, country, kyc_status, online, … }, payment|trade|account|… } }
//   headers X-Fintex-Timestamp (unix s), X-Fintex-Signature: sha256=<hex HMAC-SHA256(whsec, "<ts>.<raw body>")>,
//   X-Fintex-Event, X-Fintex-Delivery (stable across retries).
// Atlas → Fintex: REST /api/crm/v1 with `Authorization: Bearer fxc_…` (role agent / manager / admin),
//   `X-CRM-Agent` (who acts, kept in Fintex's audit trail), `Idempotency-Key` on POST.
// Money: Atlas never moves funds; payment review / credit / KYC decisions stay in Fintex's back-office.
import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";
import { hmacHex, safeEqual } from "./sign.ts";
import {
  type Ctx, num, str, isoOrNull, upsertAccount, upsertTransaction, upsertPosition, resolveContact, setPresence,
  type TxStatus,
} from "./trading_store.ts";

type Row = Record<string, unknown>;
export const FINTEX_REF = "fintex";
const ref = (id: unknown) => (id ? { source: FINTEX_REF, id: String(id) } : null);

export function fintexBase(url: string | null | undefined) {
  const s = String(url || "https://fintexcapital.vip").trim().replace(/\/+$/, "").replace(/\/api\/crm\/v1$/, "");
  const u = new URL(s);
  if (u.protocol !== "https:") throw new Error("L’adresse Fintex doit commencer par https://");
  return s;
}

export async function fintexFetch(base: string, apiKey: string, method: "GET" | "POST" | "PATCH", path: string, body?: unknown, agent?: string | null, idem?: string): Promise<{ status: number; json: Row; text: string }> {
  // A read that times out or hits a network blip is retried once (GET only: writes carry an
  // Idempotency-Key but are never replayed blindly here).
  try {
    return await fintexFetchOnce(base, apiKey, method, path, body, agent, idem);
  } catch (e) {
    if (method !== "GET") throw e;
    await new Promise((r) => setTimeout(r, 1500));
    return await fintexFetchOnce(base, apiKey, method, path, body, agent, idem);
  }
}

async function fintexFetchOnce(base: string, apiKey: string, method: "GET" | "POST" | "PATCH", path: string, body?: unknown, agent?: string | null, idem?: string) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 25_000);
  try {
    const r = await fetch(`${fintexBase(base)}/api/crm/v1${path}`, {
      method, signal: ctl.signal,
      headers: {
        Authorization: `Bearer ${apiKey}`, Accept: "application/json", "Accept-Language": "fr",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(agent ? { "X-CRM-Agent": agent.slice(0, 120) } : {}),
        ...(idem ? { "Idempotency-Key": idem.slice(0, 120) } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    let json: Row = {};
    try { json = text ? JSON.parse(text) : {}; } catch { /* */ }
    return { status: r.status, json, text: text.slice(0, 300) };
  } finally { clearTimeout(t); }
}
export const fintexError = (r: { status: number; json: Row; text: string }) =>
  String(((r.json.error || {}) as Row).message || r.json.message || r.json.error || r.text || `HTTP ${r.status}`).slice(0, 300);

/** Same check as Fintex's own verifyInbound: HMAC of "<ts>.<raw>", 5-minute window. */
export type FintexSigCheck = { ok: boolean; reason: "ok" | "missing_signature" | "stale_timestamp" | "mismatch"; age: number | null };

/** Several whsec_ may be stored (one per Fintex connection, or old + new during a rotation), separated by spaces/commas. */
export function splitSecrets(v: unknown): string[] {
  return String(v || "").split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
}

export async function checkFintexSignature(raw: string, headers: Headers, secrets: string[]): Promise<FintexSigCheck> {
  const ts = headers.get("x-fintex-timestamp") || "";
  const sig = (headers.get("x-fintex-signature") || "").replace(/^sha256=/, "");
  if (!ts || !sig) return { ok: false, reason: "missing_signature", age: null };
  const age = Math.abs(Date.now() / 1000 - Number(ts));
  if (!Number.isFinite(age) || age > 300) return { ok: false, reason: "stale_timestamp", age: Number.isFinite(age) ? Math.round(age) : null };
  for (const secret of secrets) if (safeEqual(sig, await hmacHex(secret, `${ts}.${raw}`))) return { ok: true, reason: "ok", age: Math.round(age) };
  return { ok: false, reason: "mismatch", age: Math.round(age) };
}

export async function verifyFintexSignature(raw: string, headers: Headers, secret: string): Promise<boolean> {
  return (await checkFintexSignature(raw, headers, splitSecrets(secret))).ok;
}

export function fintexPayStatus(kind: "deposit" | "withdrawal", s: unknown): TxStatus {
  const v = String(s || "").toLowerCase();
  if (v === "completed") return "completed";
  if (v === "approved") return kind === "withdrawal" ? "processing" : "approved"; // approved withdrawal = payout in progress
  if (v === "awaiting_review" || v === "processing") return "processing";
  if (v === "rejected" || v === "failed") return "rejected";
  if (v === "cancelled") return "cancelled";
  return "pending";
}
const KYC_MAP: Record<string, string> = { not_started: "not_started", pending: "pending", submitted: "pending", approved: "approved", rejected: "rejected", expired: "expired" };

/** Client block → contact + trader profile (presence, KYC). Returns the contact id. */
async function upsertClient(ctx: Ctx, c: Row | undefined): Promise<string | null> {
  if (!c || (!c.id && !c.email)) return null;
  const contactId = await resolveContact(ctx, { email: str(c.email), name: str(c.name), phone: str(c.phone), country: str(c.country), ref: ref(c.id) });
  if (!contactId) return null;
  const patch: Row = {};
  const kyc = KYC_MAP[String(c.kyc_status || "")];
  if (kyc) patch.kyc_status = kyc;
  if (c.online !== undefined) {
    patch.online_status = c.online ? "online" : "offline";
    patch.presence_source = "fintex";
    if (c.last_seen_at) patch.last_seen_at = isoOrNull(c.last_seen_at);
  }
  if (Object.keys(patch).length) await ctx.db.from("trader_profiles").update(patch).eq("contact_id", contactId).eq("org_id", ctx.org);
  return contactId;
}

const accountLogin = (a: Row) => str(a.id);
async function upsertFintexAccount(ctx: Ctx, a: Row, client: Row | undefined, source: "api" | "webhook") {
  const login = accountLogin(a);
  if (!login) return null;
  return upsertAccount(ctx, {
    login, external_id: login, account_type: String(a.type || a.account_type || "real") === "demo" ? "demo" : "live",
    group_name: str(a.tier), currency: str(a.currency) || "USD", leverage: num(a.leverage), balance: num(a.balance),
    credit: num(a.bonus_balance), opened_at: isoOrNull(a.created_at), email: str(client?.email), ref: ref(client?.id), source, raw: a,
  });
}

/* ───────────── events (webhook) ───────────── */

const timelineTitles: Record<string, string> = {
  "client.registered": "Inscription sur Fintex", "client.profile_completed": "Profil Fintex complété", "client.updated": "Profil Fintex mis à jour",
  "client.assigned": "Client assigné (Fintex)", "kyc.submitted": "KYC soumis", "kyc.approved": "KYC validé", "kyc.rejected": "KYC refusé",
  "account.created": "Compte Fintex ouvert", "account.updated": "Compte Fintex modifié", "balance.adjusted": "Solde ajusté par le desk",
  "bonus.credited": "Bonus crédité", "deposit.requested": "Demande de dépôt", "deposit.completed": "Dépôt crédité", "deposit.rejected": "Dépôt refusé",
  "withdrawal.requested": "Demande de retrait", "withdrawal.approved": "Retrait approuvé (paiement en cours)", "withdrawal.completed": "Retrait exécuté",
  "withdrawal.rejected": "Retrait refusé", "trade.first": "Premier trade", "trade.opened": "Position ouverte", "trade.closed": "Position clôturée",
  "position.margin_call": "Appel de marge", "position.stop_out": "Stop-out", "note.created": "Note (Fintex)", "task.created": "Tâche (Fintex)",
  "task.updated": "Tâche mise à jour (Fintex)", "message.sent": "Message envoyé (Fintex)", "message.received": "Message reçu du client",
  "call.logged": "Appel enregistré (Fintex)", "crm.request.pending": "Demande en attente de confirmation du desk", "crm.request.resolved": "Demande traitée par le desk",
  "connection.test": "Test de connexion Fintex",
};

export async function handleFintexEnvelope(db: SupabaseClient, org: string, sourceId: string, connectionId: string | null, env: Row, autoCreate: boolean): Promise<{ stored: boolean; type: string }> {
  const type = String(env.type || "");
  const data = (env.data || {}) as Row;
  const client = data.client as Row | undefined;
  const ctx: Ctx = { db, org, platform: "fintex", connectionId, autoCreate };
  const at = isoOrNull(env.occurred_at) || new Date().toISOString();
  const contactId = type === "connection.test" ? null : await upsertClient(ctx, client);
  const pay = (data.payment || {}) as Row;
  const trade = (data.trade || {}) as Row;
  const account = (data.account || {}) as Row;
  let amount: number | null = null;

  if (type.startsWith("deposit.") || type.startsWith("withdrawal.")) {
    const kind = type.startsWith("deposit.") ? "deposit" : "withdrawal";
    const key = str(pay.reference) || str(pay.id);
    amount = num(pay.amount);
    if (key && amount !== null) {
      const status: TxStatus = type.endsWith(".requested") ? "pending" : type.endsWith(".completed") ? "completed" : type.endsWith(".rejected") ? "rejected" : fintexPayStatus(kind, "approved");
      await upsertTransaction(ctx, {
        external_id: `${kind}:${key}`, kind, status, amount: Math.abs(amount), currency: str(pay.currency) || "USD", method: str(pay.provider),
        requested_at: type.endsWith(".requested") ? at : null, processed_at: status === "completed" ? at : null,
        comment: str(pay.reason), email: str(client?.email), ref: ref(client?.id), raw: data,
      });
    }
  } else if (type === "bonus.credited") {
    amount = num(data.amount ?? (data.bonus as Row | undefined)?.amount);
    if (amount !== null) await upsertTransaction(ctx, { external_id: `bonus:${env.id}`, kind: "bonus", status: "completed", amount: Math.abs(amount), currency: "USD", processed_at: at, email: str(client?.email), ref: ref(client?.id), raw: data });
  } else if (type === "account.created" || type === "account.updated" || type === "balance.adjusted") {
    if (account.id) await upsertFintexAccount(ctx, account, client, "webhook");
    amount = num(data.amount);
  } else if (type === "trade.opened" || type === "trade.closed" || type === "position.stop_out") {
    const id = str(trade.id);
    if (id) {
      if (trade.account_id && contactId) await upsertFintexAccount(ctx, { id: trade.account_id, type: trade.account_type, ...(account.id ? account : {}) }, client, "webhook");
      const closed = type !== "trade.opened";
      await upsertPosition(ctx, {
        external_id: id, login: str(trade.account_id), symbol: str(trade.symbol), side: trade.side === "sell" ? "sell" : trade.side === "buy" ? "buy" : null,
        volume: num(trade.lots), status: closed ? "closed" : "open",
        ...(closed ? { open_price: num(trade.open_price), close_price: num(trade.close_price), closed_at: at, profit: num(trade.pnl) } : { open_price: num(trade.price), stop_loss: num(trade.stop_loss), take_profit: num(trade.take_profit), opened_at: at }),
        raw: trade,
      });
      amount = closed ? num(trade.pnl) : null;
    }
  } else if (type === "position.margin_call" && account.id) {
    await ctx.db.from("trading_accounts").update({ margin_level: num(account.margin_level_pct), margin: num(account.used_margin), balance: num(account.balance), last_synced_at: at })
      .eq("org_id", org).eq("platform", "fintex").eq("login", String(account.id));
  } else if (type === "client.online" || type === "client.offline") {
    await setPresence(ctx, { email: str(client?.email) }, type === "client.online", at);
  }

  // relationship events → the contact's activities (skip echoes of actions sent from Atlas)
  if (contactId && ["note.created", "task.created", "message.sent", "message.received", "call.logged"].includes(type)) {
    const obj = (data.note || data.task || data.message || data.call || {}) as Row;
    const fid = str(obj.id);
    const { data: dup } = fid ? await db.from("activities").select("id").eq("org_id", org).eq("contact_id", contactId).eq("metadata->>fintex_id", fid).limit(1).maybeSingle() : { data: null };
    if (!dup) {
      const actType = type === "note.created" ? "note" : type === "task.created" ? "note" : type === "call.logged" ? "call" : String(obj.channel) === "whatsapp" ? "whatsapp" : String(obj.channel) === "email" ? "email" : "note";
      const text = str(obj.text) || str(obj.body) || str(obj.summary) || str(obj.title) || str(obj.subject) || "";
      await db.from("activities").insert({
        org_id: org, contact_id: contactId, type: actType, title: `${timelineTitles[type]}${obj.agent ? ` · ${String(obj.agent)}` : ""}`.slice(0, 200),
        description: text.slice(0, 4000) || null, status: "completed", completed_at: at, performed_by: "user",
        metadata: { provider: "fintex", fintex_id: fid, event: type, direction: obj.direction ?? (type === "message.received" ? "inbound" : "outbound"), duration: obj.duration_seconds ?? null, recording_url: obj.recording_url ?? null },
      });
    }
  }

  const { error } = await db.from("customer_events").insert({
    org_id: org, source_id: sourceId, contact_id: contactId, event_type: type.replace(/\./g, "_").slice(0, 60),
    title: timelineTitles[type] || type, amount, currency: amount !== null ? "USD" : null,
    external_id: str(env.id)?.slice(0, 200) ?? null, payload: { fintex: data, company: env.company ?? null }, occurred_at: at,
  });
  return { stored: !error, type };
}

/** Fintex client id for an e-mail (exact match), or null. */
export async function fintexClientIdByEmail(base: string, apiKey: string, email: string | null | undefined): Promise<string | null> {
  const e = String(email || "").trim().toLowerCase();
  if (!e) return null;
  const r = await fintexFetch(base, apiKey, "GET", `/clients?limit=20&q=${encodeURIComponent(e)}`);
  if (r.status !== 200) return null;
  const hit = ((r.json.data as Row[]) || []).find((c) => String(c.email || "").toLowerCase() === e);
  return hit?.id ? String(hit.id) : null;
}

/* ───────────── REST sync (Atlas pulls) ───────────── */

export interface FintexStats { accounts: number; transactions: number; positions: number; closed: number; errors: string[]; notes: string[] }

export async function fintexTest(base: string | null, apiKey: string) {
  if (!apiKey.startsWith("fxc_")) return { ok: false, msg: apiKey.startsWith("wh") ? "Ce champ attend la clé API fxc_ (Fintex > CRM connectors > Clés API du CRM > Créer la clé). Les secrets whsec_/whin_ servent au webhook, qui fonctionne sans elle." : "La clé API Fintex commence par fxc_ (Fintex > CRM connectors > Clés API du CRM > Créer la clé)." };
  const r = await fintexFetch(base || "", apiKey, "GET", "/me");
  if (r.status !== 200) return { ok: false, msg: `Fintex a refusé la clé (${r.status}) : ${fintexError(r)}` };
  const d = (r.json.data || {}) as Row; const key = (d.key || {}) as Row; const conn = (d.connection || {}) as Row;
  const scopes = (key.scopes as string[]) || [];
  return {
    ok: true,
    msg: `Clé Fintex valide : rôle ${String(key.role)}, connexion « ${String(conn.name || "")} »${scopes.includes("finance:read") ? "" : ". Sans le droit finance:read (rôle Agent), les dépôts et retraits n’arrivent que par les événements : prenez une clé Manager pour la synchronisation complète"}.`,
    info: { role: key.role, scopes, finance_mode: conn.finance_mode ?? null },
  };
}

export async function fintexSync(ctx: Ctx, base: string, apiKey: string, cursor: Row): Promise<{ stats: FintexStats; cursor: Row }> {
  const stats: FintexStats = { accounts: 0, transactions: 0, positions: 0, closed: 0, errors: [], notes: [] };
  const started = new Date(Date.now() - 2 * 60_000).toISOString();
  const since = isoOrNull(cursor.updated_since);
  const changed: Row[] = [];
  for (let offset = 0; offset < 2000; offset += 200) {
    const r = await fintexFetch(base, apiKey, "GET", `/clients?limit=200&offset=${offset}${since ? `&updated_since=${encodeURIComponent(since)}` : ""}`);
    if (r.status !== 200) throw new Error(`Clients Fintex : ${fintexError(r)}`);
    const rows = (r.json.data as Row[]) || [];
    changed.push(...rows);
    if (rows.length < 200) break;
  }
  let finance = true;
  let detailed = 0;
  for (const c of changed) {
    const contactId = await upsertClient(ctx, c);
    if (!contactId) continue;
    if (detailed >= 60) continue; // the rest on the next run (cursor not advanced past them)
    detailed++;
    const id = encodeURIComponent(String(c.id));
    const acc = await fintexFetch(base, apiKey, "GET", `/clients/${id}/accounts`);
    for (const a of ((acc.json.data as Row[]) || [])) { await upsertFintexAccount(ctx, a, c, "api"); stats.accounts++; }
    const pos = await fintexFetch(base, apiKey, "GET", `/clients/${id}/positions?limit=200`);
    for (const p of ((pos.json.data as Row[]) || [])) {
      if (!p.id) continue;
      await upsertPosition(ctx, {
        external_id: String(p.id), login: str(p.account_id), symbol: str(p.symbol), side: p.side === "sell" ? "sell" : "buy", volume: num(p.lots),
        open_price: num(p.open_price), close_price: num(p.close_price), stop_loss: num(p.stop_loss), take_profit: num(p.take_profit),
        opened_at: isoOrNull(p.opened_at), closed_at: isoOrNull(p.closed_at), profit: num(p.pnl), status: p.status === "open" ? "open" : "closed", raw: p,
      });
      stats.positions++;
    }
    if (finance) {
      const pay = await fintexFetch(base, apiKey, "GET", `/clients/${id}/payments?limit=200`);
      if (pay.status === 403) { finance = false; stats.notes.push("Clé sans finance:read : dépôts et retraits reçus seulement par les événements."); }
      for (const p of ((pay.json.data as Row[]) || [])) {
        const kind = p.type === "withdrawal" ? "withdrawal" : p.type === "deposit" ? "deposit" : null;
        const key = str(p.reference) || str(p.id);
        if (!kind || !key) continue;
        const status = fintexPayStatus(kind, p.status);
        const amount = kind === "deposit" && status === "completed" && p.credited_amount !== null ? num(p.credited_amount) : num(p.amount);
        if (amount === null) continue;
        const res = await upsertTransaction(ctx, {
          external_id: `${kind}:${key}`, kind, status, amount: Math.abs(amount), currency: str(p.currency) || "USD", method: str(p.provider),
          requested_at: isoOrNull(p.created_at), processed_at: status === "completed" ? isoOrNull(p.reviewed_at) || isoOrNull(p.created_at) : null,
          comment: str(p.note), email: str(c.email), ref: ref(c.id), raw: p,
        });
        if (res === "inserted" || res === "updated") stats.transactions++;
      }
    }
  }
  if (detailed < changed.filter((c) => c.id).length) stats.notes.push(`${changed.length - detailed} client(s) à détailler au prochain passage.`);
  stats.notes.push(`${changed.length} client(s) lus.`);
  return { stats, cursor: detailed < changed.length && changed.length > 60 ? { updated_since: since } : { updated_since: started } };
}

/** Agent actions from Atlas, through Fintex's REST API (the key's role decides what is allowed). */
export const FINTEX_ACTIONS: Record<string, { path: string; scope: string }> = {
  note: { path: "notes", scope: "notes:write" },
  task: { path: "tasks", scope: "tasks:write" },
  message: { path: "messages", scope: "messages:write" },
  call: { path: "calls", scope: "messages:write" },
  account: { path: "accounts", scope: "accounts:write" },
};
