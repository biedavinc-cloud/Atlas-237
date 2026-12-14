import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "jsr:@supabase/supabase-js@2";
import { hmacHex, safeEqual, sha256Hex } from "../_shared/sign.ts";
import { checkFintexSignature, handleFintexEnvelope, splitSecrets } from "../_shared/fintex.ts";
import { type Ctx as TradeCtx, normStatus, upsertAccount, upsertTransaction, upsertPosition, setPresence, num as tnum, str as tstr, isoOrNull } from "../_shared/trading_store.ts";

// Live customer events from any outside platform (trading back office,
// Zanldo or any shop, Aircall / Ringover call logs, a custom app), plus the
// Twilio recording callback for calls started from Atlas.
//
// Auth: an event-source key (atlas_ek_…) as `Authorization: Bearer` or
// `?key=` (for tools that only let you paste a URL). Only its SHA-256 is
// stored. Every write is pinned to the source's own org_id (service role).
//
// Generic body (one event or {"events": [...]}, max 100):
// { "type": "deposit", "id": "ext-123", "title": "Dépôt", "amount": 500,
//   "currency": "USD", "occurred_at": "2026-11-16T10:00:00Z",
//   "customer": { "email": "...", "phone": "...", "first_name": "...", "last_name": "...", "external_id": "..." },
//   "data": { ...anything } }

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, x-client-info, apikey",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });

type Customer = { email?: string; phone?: string; first_name?: string; last_name?: string; name?: string; external_id?: string };
type Ev = {
  type: string; id?: string; title?: string; amount?: number; currency?: string; occurred_at?: string;
  customer?: Customer; data?: Record<string, unknown>;
  call?: { direction?: string; duration?: number; recording_url?: string; agent_email?: string };
};

const str = (v: unknown) => (v === null || v === undefined ? undefined : String(v));
const digits = (v?: string) => (v || "").replace(/\D/g, "");

/** Provider adapters → the generic shape. */
function adapt(kind: string, body: Record<string, unknown>): Ev[] {
  if (kind === "aircall") {
    // https://developer.aircall.io/api-references/#call-events : { event, resource, data: Call }
    const ev = str(body.event) || "";
    if (!ev.startsWith("call.")) return [];
    if (!["call.ended", "call.answered", "call.missed", "call.voicemail_left"].includes(ev)) return [];
    const d = (body.data || {}) as Record<string, unknown>;
    const user = (d.user || {}) as Record<string, unknown>;
    return [{
      type: ev === "call.ended" ? "call" : ev.replace(".", "_"),
      id: `${str(d.id)}:${ev}`,
      title: `${d.direction === "inbound" ? "Appel entrant" : "Appel sortant"} (Aircall)`,
      occurred_at: d.ended_at ? new Date(Number(d.ended_at) * 1000).toISOString() : undefined,
      customer: { phone: str(d.raw_digits) },
      call: { direction: str(d.direction), duration: Number(d.duration) || undefined, recording_url: str(d.recording) || str(d.asset), agent_email: str(user.email) },
      data: { provider: "aircall", event: ev, call_id: d.id },
    }];
  }
  if (kind === "ringover") {
    // Ringover webhooks post the call object; field names differ between
    // event types, so read the common ones defensively.
    const d = ((body.data as Record<string, unknown>) || body) as Record<string, unknown>;
    const dir = str(d.direction) || "";
    const customerNumber = dir === "in" || dir === "inbound" ? str(d.from_number) : str(d.to_number);
    const user = (d.user || {}) as Record<string, unknown>;
    return [{
      type: "call",
      id: str(d.call_id) || str(d.cdr_id) || str(d.id),
      title: `${dir.startsWith("in") ? "Appel entrant" : "Appel sortant"} (Ringover)`,
      customer: { phone: customerNumber || str(d.contact_number) },
      call: { direction: dir, duration: Number(d.total_duration ?? d.duration) || undefined, recording_url: str(d.record) || str(d.record_url) || str(d.recording_url), agent_email: str(user.email) },
      data: { provider: "ringover", event: body.event ?? null, call_id: d.call_id ?? d.id ?? null },
    }];
  }
  if (kind === "trading") {
    const mt = mt5Adapt(body);
    if (mt) return mt;
  }
  if (kind === "zanldo") {
    const z = zanldoAdapt(body);
    if (z) return z;
  }
  const list = Array.isArray(body.events) ? body.events : [body];
  return (list as Record<string, unknown>[]).slice(0, 100).map((e) => ({
    type: str(e.type) || "event",
    id: str(e.id) || str(e.external_id),
    title: str(e.title),
    amount: e.amount === undefined ? undefined : Number(e.amount),
    currency: str(e.currency)?.toUpperCase(),
    occurred_at: str(e.occurred_at),
    customer: (e.customer || {}) as Customer,
    data: (e.data || {}) as Record<string, unknown>,
    call: e.call as Ev["call"],
  }));
}


/* ─────────────── Trading platforms (MetaTrader 5 / 4, cTrader, back offices) ───────────────
 * Accepts, besides the generic shape:
 *  - MT5 Web/Manager API deal records, as sent by a bridge or copied from
 *    /api/deal/get or get_batch answers: { Deal, Login, Action, Entry, Symbol,
 *    Volume, Price, Profit, Time|TimeMsc, Comment } (one, an array, or {answer:[…]}).
 *    Action 0/1 = buy/sell, 2 = balance (deposit if Profit > 0, else withdrawal),
 *    3 = credit, 6 = bonus. Entry 0 = in (trade opened), 1/2/3 = out (closed).
 *  - MT5/MT4 account records { Login, Group, Email, Name|FirstName/LastName, Phone }
 *    without a Deal → account_opened.
 *  - cTrader-style deals { dealId, traderId|login, tradeSide, symbolName, volume,
 *    executionPrice, closePositionDetail: { grossProfit }, executionTimestamp }.
 * Volume is in MT5 units (10 000 = 1 lot); cTrader volume is in cents of units.
 */
type Row = Record<string, unknown>;
const num = (v: unknown) => (v === null || v === undefined || v === "" ? undefined : Number(v));
const tsIso = (sec?: unknown, ms?: unknown) => {
  const m = num(ms); if (m && m > 1e11) return new Date(m).toISOString();
  const s = num(sec); if (s) return new Date((s > 1e11 ? s : s * 1000)).toISOString();
  return undefined;
};

function mt5Adapt(body: Row): Ev[] | null {
  const list: Row[] = Array.isArray(body) ? body as Row[] : Array.isArray(body.answer) ? body.answer as Row[] : Array.isArray(body.deals) ? body.deals as Row[] : [body];
  const first = list[0] || {};
  if ("Deal" in first || "deal" in first) {
    return list.slice(0, 100).map((d) => {
      const login = str(d.Login ?? d.login);
      const action = Number(d.Action ?? d.action);
      const entry = Number(d.Entry ?? d.entry ?? 0);
      const profit = num(d.Profit ?? d.profit) ?? 0;
      const symbol = str(d.Symbol ?? d.symbol) || "";
      const lots = (num(d.Volume ?? d.volume) ?? 0) / 10000;
      let type = "trade", title = "";
      if (action === 2) { type = profit >= 0 ? "deposit" : "withdrawal"; title = profit >= 0 ? "Dépôt" : "Retrait"; }
      else if (action === 3) { type = "credit"; title = "Crédit"; }
      else if (action === 6) { type = "bonus"; title = "Bonus"; }
      else if (action === 0 || action === 1) {
        type = entry === 0 ? "trade_opened" : "trade_closed";
        title = `${action === 0 ? "Achat" : "Vente"} ${symbol} ${lots ? `${lots.toFixed(2)} lot` : ""}`.trim() + (entry === 0 ? "" : " (clôture)");
      } else { type = "trade_other"; title = `Opération MT5 (${action})`; }
      return {
        type, id: `mt5-deal-${str(d.Deal ?? d.deal)}`, title,
        amount: type === "trade_opened" ? undefined : Math.abs(profit),
        currency: str(d.Currency ?? d.currency)?.toUpperCase(),
        occurred_at: tsIso(d.Time ?? d.time, d.TimeMsc ?? d.timeMsc),
        customer: { external_id: login, email: str(d.Email ?? d.email) },
        data: { platform: "mt5", login, symbol: symbol || null, lots: lots || null, price: num(d.Price ?? d.price) ?? null, profit, signed_amount: type === "withdrawal" ? -Math.abs(profit) : profit, comment: str(d.Comment ?? d.comment) ?? null },
      } as Ev;
    });
  }
  if (("Login" in first || "login" in first) && ("Group" in first || "group" in first)) {
    return list.slice(0, 100).map((a) => {
      const login = str(a.Login ?? a.login);
      const name = str(a.Name ?? a.name) || "";
      const [fn, ...rest] = name.split(/\s+/);
      return {
        type: "account_opened", id: `mt-account-${login}`, title: "Compte de trading ouvert",
        occurred_at: tsIso(a.Registration ?? a.registration),
        customer: { external_id: login, email: str(a.Email ?? a.email), phone: str(a.Phone ?? a.phone), first_name: str(a.FirstName ?? a.firstName) || fn, last_name: str(a.LastName ?? a.lastName) || rest.join(" ") },
        data: { platform: "mt", login, group: str(a.Group ?? a.group) ?? null, leverage: num(a.Leverage ?? a.leverage) ?? null },
      } as Ev;
    });
  }
  if ("dealId" in first && ("traderId" in first || "login" in first)) {
    return list.slice(0, 100).map((d) => {
      const login = str(d.login ?? d.traderId);
      const close = (d.closePositionDetail || null) as Row | null;
      const lots = (num(d.volume) ?? 0) / 100 / 100000;
      const side = str(d.tradeSide) === "SELL" || Number(d.tradeSide) === 2 ? "Vente" : "Achat";
      return {
        type: close ? "trade_closed" : "trade_opened", id: `ctrader-deal-${str(d.dealId)}`,
        title: `${side} ${str(d.symbolName) || ""} ${lots ? `${lots.toFixed(2)} lot` : ""}`.trim() + (close ? " (clôture)" : ""),
        amount: close ? Math.abs((num(close.grossProfit) ?? 0) / Math.pow(10, num(close.moneyDigits) ?? 2)) : undefined,
        occurred_at: tsIso(undefined, d.executionTimestamp),
        customer: { external_id: login },
        data: { platform: "ctrader", login, symbol: str(d.symbolName) ?? null, lots: lots || null, price: num(d.executionPrice) ?? null },
      } as Ev;
    });
  }
  return null;
}

/* ─────────────── Zanldo (zanldo.com) ───────────────
 * Zanldo publishes no public API reference yet, so Atlas defines the format
 * (shown on the Live activity page): { event: "order.created" | "order.paid" |
 * "order.shipped" | "order.delivered" | "order.cancelled" | "review.created",
 * data: { order: { id, number, status, total, currency, items: [{ name,
 * quantity, price, sku }], customer: { email, phone, first_name, last_name, id } },
 * review: { id, rating, comment, product, customer } } }.
 * Orders are also written to Atlas Orders (one row per Zanldo order).
 */
function zanldoAdapt(body: Row): Ev[] | null {
  const ev = str(body.event ?? body.type) || "";
  if (!/^(order|review)\./.test(ev)) return null;
  const data = ((body.data as Row) || body) as Row;
  if (ev.startsWith("order.")) {
    const o = ((data.order as Row) || data) as Row;
    const c = (o.customer || {}) as Row;
    const labels: Record<string, string> = { "order.created": "Nouvelle commande", "order.paid": "Commande payée", "order.shipped": "Commande expédiée", "order.delivered": "Commande livrée", "order.cancelled": "Commande annulée" };
    return [{
      type: ev.replace(".", "_"), id: `${str(o.id)}:${ev}`, title: `${labels[ev] || "Commande"} ${str(o.number) ? `#${str(o.number)}` : ""}`.trim() + " (Zanldo)",
      amount: num(o.total), currency: str(o.currency)?.toUpperCase(), occurred_at: str(body.occurred_at ?? o.updated_at ?? o.created_at),
      customer: { email: str(c.email), phone: str(c.phone), first_name: str(c.first_name), last_name: str(c.last_name), name: str(c.name), external_id: str(c.id) },
      data: { provider: "zanldo", event: ev, order: o },
    }];
  }
  const r = ((data.review as Row) || data) as Row;
  const c = (r.customer || {}) as Row;
  return [{
    type: "review", id: `${str(r.id)}:review`, title: `Avis ${num(r.rating) ? `${num(r.rating)}/5 ` : ""}sur ${str(r.product) || "un produit"} (Zanldo)`,
    occurred_at: str(body.occurred_at ?? r.created_at),
    customer: { email: str(c.email), phone: str(c.phone), name: str(c.name), external_id: str(c.id) },
    data: { provider: "zanldo", event: ev, rating: num(r.rating) ?? null, comment: str(r.comment) ?? null, product: str(r.product) ?? null },
  }];
}

const ORDER_STATUS: Record<string, string> = { order_created: "pending", order_paid: "processing", order_shipped: "shipped", order_delivered: "delivered", order_cancelled: "cancelled" };

async function upsertZanldoOrder(db: SupabaseClient, org: string, e: Ev, contactId: string | null) {
  const o = (e.data?.order || {}) as Row;
  const extId = str(o.id);
  if (!extId) return;
  const status = ORDER_STATUS[e.type] || str(o.status) || "pending";
  const row: Row = {
    order_number: `Zanldo ${str(o.number) || extId}`.slice(0, 60), status,
    payment_status: e.type === "order_paid" || ["shipped", "delivered"].includes(status) ? "paid" : status === "cancelled" ? "unpaid" : "unpaid",
    total: num(o.total) ?? 0, subtotal: num(o.subtotal) ?? num(o.total) ?? 0, currency: str(o.currency)?.toUpperCase() || "XOF",
    contact_id: contactId, external_source: "zanldo", external_id: extId,
  };
  const { data: existing } = await db.from("orders").select("id, payment_status").eq("org_id", org).eq("external_source", "zanldo").eq("external_id", extId).maybeSingle();
  let orderId = existing?.id as string | undefined;
  if (existing) {
    if (existing.payment_status === "paid") row.payment_status = "paid"; // a later event never "unpays" an order
    await db.from("orders").update(row).eq("id", existing.id).eq("org_id", org);
  } else {
    const { data } = await db.from("orders").insert({ ...row, org_id: org }).select("id").single();
    orderId = data?.id;
  }
  const items = Array.isArray(o.items) ? (o.items as Row[]).slice(0, 100) : [];
  if (orderId && items.length) {
    await db.from("order_items").delete().eq("order_id", orderId).eq("org_id", org);
    await db.from("order_items").insert(items.map((i) => ({
      org_id: org, order_id: orderId, name: (str(i.name) || "Article").slice(0, 200),
      quantity: num(i.quantity) ?? 1, unit_price: num(i.price) ?? 0, total: (num(i.price) ?? 0) * (num(i.quantity) ?? 1),
    })));
  }
}

/** Trading summary on the contact: login, first deposit (FTD), net deposits, last trade. */
async function updateTradingSummary(db: SupabaseClient, org: string, contactId: string, e: Ev): Promise<boolean> {
  const { data: c } = await db.from("contacts").select("custom_fields").eq("id", contactId).eq("org_id", org).maybeSingle();
  const cf = { ...((c?.custom_fields as Row) || {}) };
  let ftd = false;
  const login = str(e.customer?.external_id);
  if (login) cf.trading_login = login;
  const amount = Number.isFinite(e.amount) ? Number(e.amount) : 0;
  if (e.type === "deposit") {
    if (!cf.first_deposit_at) { cf.first_deposit_at = e.occurred_at || new Date().toISOString(); cf.first_deposit_amount = amount; ftd = true; }
    cf.net_deposits = Math.round(((Number(cf.net_deposits) || 0) + amount) * 100) / 100;
    cf.last_deposit_at = e.occurred_at || new Date().toISOString();
  } else if (e.type === "withdrawal") {
    cf.net_deposits = Math.round(((Number(cf.net_deposits) || 0) - amount) * 100) / 100;
  } else if (e.type.startsWith("trade_")) {
    cf.last_trade_at = e.occurred_at || new Date().toISOString();
    if (e.type === "trade_closed") cf.closed_trades = (Number(cf.closed_trades) || 0) + 1;
  }
  if (e.currency) cf.trading_currency = e.currency;
  await db.from("contacts").update({ custom_fields: cf }).eq("id", contactId).eq("org_id", org);
  return ftd;
}


/* ─────────────── Brokerage tables (migration 060) ───────────────
 * Every trading event is also written to trading_accounts / trading_transactions /
 * trading_positions / trader_profiles (idempotent on platform + external id).
 * Status: `data.status` when sent (pending, processing, approved, completed,
 * rejected, cancelled…); MT/cTrader deal records are balance operations already
 * booked on the server → completed. `deposit_request` / `withdrawal_request`
 * are always pending. login/logout/online/offline update presence only. */
const TRADE_PLATFORMS = ["mt4", "mt5", "ctrader", "dxtrade", "matchtrader", "tradingview", "custom"];
async function writeTrading(db: SupabaseClient, org: string, platformHint: string, connectionId: string | null, e: Ev, autoCreate: boolean) {
  const d = (e.data || {}) as Row;
  let platform = String(platformHint || d.platform || "custom").toLowerCase();
  if (platform === "mt") platform = "mt5";
  if (!TRADE_PLATFORMS.includes(platform)) platform = "custom";
  const ctx: TradeCtx = { db, org, platform, connectionId, autoCreate };
  const login = tstr(d.login) || tstr(e.customer?.external_id);
  const at = e.occurred_at && !Number.isNaN(Date.parse(e.occurred_at)) ? new Date(e.occurred_at).toISOString() : new Date().toISOString();
  const type = e.type.toLowerCase();
  try {
    if (["deposit", "withdrawal", "credit", "bonus", "deposit_request", "withdrawal_request"].includes(type)) {
      if (!e.id || e.amount === undefined || !Number.isFinite(e.amount)) return;
      const kind = type.startsWith("deposit") ? "deposit" : type.startsWith("withdrawal") ? "withdrawal" : (type as "credit" | "bonus");
      const status = type.endsWith("_request") ? "pending" : normStatus(d.status, "completed");
      await upsertTransaction(ctx, {
        external_id: e.id, login, kind, status, amount: Math.abs(Number(e.amount)), currency: e.currency || tstr(d.currency),
        method: tstr(d.method), requested_at: isoOrNull(d.requested_at) || at, processed_at: ["completed", "approved"].includes(status) ? (isoOrNull(d.processed_at) || at) : null,
        comment: tstr(d.comment), email: e.customer?.email || null, raw: d,
      });
    } else if (type === "trade_opened" || type === "trade_closed") {
      const pid = tstr(d.position_id) || tstr(d.position) || e.id;
      if (!pid) return;
      const side = String(d.side || "").toLowerCase().startsWith("s") ? "sell" : String(d.side || "").toLowerCase().startsWith("b") ? "buy" : null;
      await upsertPosition(ctx, {
        external_id: pid, login, symbol: tstr(d.symbol), side, volume: tnum(d.lots ?? d.volume), status: type === "trade_closed" ? "closed" : "open",
        ...(type === "trade_closed" ? { close_price: tnum(d.price ?? d.close_price), closed_at: at, profit: tnum(d.profit) } : { open_price: tnum(d.price ?? d.open_price), opened_at: at }),
        raw: d,
      });
    } else if (type === "account_opened" || type === "account_updated") {
      if (!login) return;
      await upsertAccount(ctx, {
        login, group_name: tstr(d.group), leverage: tnum(d.leverage), currency: tstr(d.currency) || e.currency || null,
        balance: tnum(d.balance), equity: tnum(d.equity), credit: tnum(d.credit), margin: tnum(d.margin), free_margin: tnum(d.free_margin),
        margin_level: tnum(d.margin_level), account_type: String(d.account_type || "").toLowerCase() === "demo" ? "demo" : undefined,
        opened_at: type === "account_opened" ? at : null, email: e.customer?.email || null, phone: e.customer?.phone || null,
        first_name: e.customer?.first_name || null, last_name: e.customer?.last_name || null, source: "webhook", raw: d,
      });
    } else if (["login", "logout", "online", "offline"].includes(type)) {
      await setPresence(ctx, { login, email: e.customer?.email || null }, type === "login" || type === "online", at);
    }
  } catch (err) {
    console.error("trading write", (err as Error).message);
  }
}

async function findContact(db: SupabaseClient, org: string, c: Customer | undefined, autoCreate: boolean, tag: string, sourceKind = ""): Promise<string | null> {
  if (!c) return null;
  const ext = c.external_id?.trim();
  if (ext && sourceKind) {
    const { data } = await db.from("contacts").select("id").eq("org_id", org).eq("external_source", sourceKind).eq("external_id", ext).limit(1).maybeSingle();
    if (data) return data.id;
    const { data: byLogin } = await db.from("contacts").select("id").eq("org_id", org).eq("custom_fields->>trading_login", ext).limit(1).maybeSingle();
    if (byLogin) return byLogin.id;
  }
  const email = c.email?.trim().toLowerCase();
  if (email) {
    const { data } = await db.from("contacts").select("id").eq("org_id", org).ilike("email", email).limit(1).maybeSingle();
    if (data) return data.id;
  }
  const d = digits(c.phone);
  if (d.length >= 6) {
    const tail = d.slice(-9);
    const { data } = await db.from("contacts").select("id, phone, whatsapp").eq("org_id", org).or(`phone.ilike.%${tail.slice(-4)}%,whatsapp.ilike.%${tail.slice(-4)}%`).limit(50);
    const hit = (data || []).find((r: { phone?: string; whatsapp?: string }) => digits(r.phone).endsWith(tail) || digits(r.whatsapp).endsWith(tail));
    if (hit) return hit.id;
  }
  if (!autoCreate || (!email && d.length < 6 && !(ext && sourceKind))) return null;
  const [first, ...rest] = (c.first_name || c.name || email?.split("@")[0] || c.phone || (ext ? `Compte ${ext}` : "Client")).trim().split(/\s+/);
  const { data, error } = await db.from("contacts").insert({
    org_id: org, first_name: first, last_name: c.last_name || rest.join(" ") || "",
    email: email || null, phone: c.phone || null, tags: [tag],
    ...(ext && sourceKind ? { external_source: sourceKind, external_id: ext } : {}),
  }).select("id").single();
  return error ? null : data.id;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ ok: false, error: "POST only" }, 405);
  const url = new URL(req.url);
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const db = createClient(Deno.env.get("SUPABASE_URL")!, serviceKey, { auth: { persistSession: false } });
  const raw = await req.text();
  if (raw.length > 512_000) return json({ ok: false, error: "Body too large" }, 413);

  // ── Twilio recording callback for a call started from Atlas (signed URL) ──
  if (url.searchParams.get("provider") === "twilio") {
    const org = url.searchParams.get("org") || "";
    const user = url.searchParams.get("user") || "";
    const contact = url.searchParams.get("contact");
    const lead = url.searchParams.get("lead");
    const kind = contact ? "contact" : "lead";
    const expected = await hmacHex(serviceKey, `twilio|${org}|${user}|${kind}|${contact || lead}`);
    if (!safeEqual(expected, url.searchParams.get("sig") || "")) return json({ ok: false, error: "Bad signature" }, 401);
    const f = new URLSearchParams(raw);
    if (f.get("RecordingStatus") && f.get("RecordingStatus") !== "completed") return json({ ok: true, ignored: true });
    const rec = f.get("RecordingUrl");
    await db.from("activities").insert({
      org_id: org, type: "call", user_id: user || null,
      contact_id: contact || null, lead_id: lead || null,
      title: "Enregistrement d’appel (Twilio)", status: "completed", completed_at: new Date().toISOString(),
      description: rec ? `${rec}.mp3` : null,
      metadata: { provider: "twilio", call_sid: f.get("CallSid"), recording_sid: f.get("RecordingSid"), duration: Number(f.get("RecordingDuration")) || null, recording_url: rec ? `${rec}.mp3` : null },
    });
    return json({ ok: true });
  }

  // ── Event-source key ──
  const bearer = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  const key = bearer.startsWith("atlas_ek_") ? bearer : url.searchParams.get("key") || "";
  if (!key.startsWith("atlas_ek_")) return json({ ok: false, error: "Missing event key (atlas_ek_…)" }, 401);
  const { data: source } = await db.from("event_sources").select("id, org_id, kind, active, auto_create_contacts").eq("key_hash", await sha256Hex(key)).maybeSingle();
  if (!source || !source.active) return json({ ok: false, error: "Unknown or disabled event key" }, 401);
  const { data: allowed } = await db.rpc("org_plan_has_feature", { target_org_id: source.org_id, feature: "liveEvents" });
  if (allowed === false) return json({ ok: false, error: "Live events need the Pro or Enterprise plan" }, 402);

  let body: Record<string, unknown>;
  try { body = raw ? JSON.parse(raw) : {}; } catch { body = Object.fromEntries(new URLSearchParams(raw)); }

  // ── Fintex Capital: signed envelope { id, type, source: "fintex-capital", data } ──
  if (source.kind === "trading" && (body.source === "fintex-capital" || req.headers.get("x-fintex-signature"))) {
    const { data: fc } = await db.from("trading_connections").select("id, platform").eq("org_id", source.org_id).eq("event_source_id", source.id).maybeSingle();
    const { data: fs } = fc ? await db.from("connector_secrets").select("secret").eq("kind", "trading").eq("connection_id", fc.id).eq("org_id", source.org_id).maybeSingle() : { data: null };
    const secrets = splitSecrets(((fs?.secret || {}) as Record<string, unknown>).signing_secret);
    const signing = secrets.length > 0;
    if (signing) {
      const chk = await checkFintexSignature(raw, req.headers, secrets);
      if (!chk.ok) {
        const why = chk.reason === "missing_signature"
          ? "Fintex n’a pas signé l’envoi (en-têtes X-Fintex-Timestamp / X-Fintex-Signature absents)."
          : chk.reason === "stale_timestamp"
            ? `Envoi trop ancien ou horloge décalée (${chk.age ?? "?"} s, maximum 300 s).`
            : "Le secret whsec_ enregistré dans Atlas ne correspond pas à celui de cette connexion Fintex : recopiez le secret actuel de Fintex dans Atlas.";
        if (fc) {
          const { data: cur } = await db.from("trading_connections").select("rejected_count").eq("id", fc.id).maybeSingle();
          await db.from("trading_connections").update({
            last_error: why, last_rejected_at: new Date().toISOString(), rejected_count: Number(cur?.rejected_count || 0) + 1,
            last_rejection: { reason: chk.reason, event_type: req.headers.get("x-fintex-event") || (body.type as string) || null, delivery_id: req.headers.get("x-fintex-delivery") || (body.id as string) || null, endpoint: url.searchParams.get("platform") || null, timestamp_age_s: chk.age },
            updated_at: new Date().toISOString(),
          }).eq("id", fc.id);
        }
        return json({ ok: false, error: chk.reason === "mismatch" ? "X-Fintex-Signature does not match the signing secret stored in Atlas" : chk.reason === "stale_timestamp" ? "X-Fintex-Timestamp older than 5 minutes" : "Missing X-Fintex-Signature" }, 401);
      }
    }
    const r = await handleFintexEnvelope(db, source.org_id, source.id, fc?.id ?? null, body, source.auto_create_contacts);
    const now = new Date().toISOString();
    await db.from("event_sources").update({ last_event_at: now }).eq("id", source.id);
    if (fc) await db.from("trading_connections").update({ last_success_at: now, last_error: signing ? null : "Événements acceptés sans vérification de signature : collez le secret whsec_ de Fintex dans Atlas.", status: "connected", updated_at: now }).eq("id", fc.id);
    return json({ ok: true, stored: r.stored ? 1 : 0, type: r.type, signature: signing ? "verified" : "not_configured" });
  }

  const events = adapt(source.kind, body);
  if (!events.length) return json({ ok: true, stored: 0 });

  const org = source.org_id as string;
  let stored = 0;
  type TradeConn = { id: string; platform: string };
  let tradeConn: TradeConn | null = null;
  if (source.kind === "trading") {
    const { data: tc } = await db.from("trading_connections").select("id, platform").eq("org_id", org).eq("event_source_id", source.id).maybeSingle();
    tradeConn = (tc as TradeConn | null) ?? null;
  }
  const platformHint = tradeConn?.platform || url.searchParams.get("platform") || "";
  const agentCache = new Map<string, string | null>();
  for (const e of events) {
    if (!e.type || e.type.length > 60) continue;
    const contactId = await findContact(db, org, e.customer, source.auto_create_contacts, `source:${source.kind}`, source.kind);
    const { error } = await db.from("customer_events").insert({
      org_id: org, source_id: source.id, contact_id: contactId,
      event_type: e.type.toLowerCase(), title: e.title?.slice(0, 200) || null,
      amount: Number.isFinite(e.amount) ? e.amount : null, currency: e.currency?.slice(0, 3) || null,
      external_id: e.id?.slice(0, 200) || null,
      payload: { ...(e.data || {}), ...(e.call ? { call: e.call } : {}), customer_external_id: e.customer?.external_id ?? null },
      occurred_at: e.occurred_at && !Number.isNaN(Date.parse(e.occurred_at)) ? new Date(e.occurred_at).toISOString() : new Date().toISOString(),
    });
    if (source.kind === "trading") await writeTrading(db, org, platformHint, tradeConn?.id ?? null, e, source.auto_create_contacts);
    if (error) { if (error.code === "23505") continue; return json({ ok: false, error: error.message, stored }, 400); }
    stored++;
    if (source.kind === "zanldo" && e.type.startsWith("order_")) await upsertZanldoOrder(db, org, e, contactId);
    if (source.kind === "trading" && contactId && ["deposit", "withdrawal", "trade_opened", "trade_closed", "account_opened"].includes(e.type)) {
      const ftd = await updateTradingSummary(db, org, contactId, e);
      if (ftd) {
        await db.from("customer_events").insert({
          org_id: org, source_id: source.id, contact_id: contactId, event_type: "ftd", title: "Premier dépôt (FTD)",
          amount: Number.isFinite(e.amount) ? e.amount : null, currency: e.currency?.slice(0, 3) || null,
          external_id: e.id ? `${e.id}:ftd`.slice(0, 200) : null, payload: { from_event: e.id ?? null },
          occurred_at: e.occurred_at && !Number.isNaN(Date.parse(e.occurred_at)) ? new Date(e.occurred_at).toISOString() : new Date().toISOString(),
        });
      }
    }
    if (e.type === "call" && contactId) {
      let agent: string | null = null;
      const ae = e.call?.agent_email?.toLowerCase();
      if (ae) {
        if (!agentCache.has(ae)) {
          const { data: p } = await db.from("profiles").select("id").eq("org_id", org).ilike("email", ae).maybeSingle();
          agentCache.set(ae, p?.id ?? null);
        }
        agent = agentCache.get(ae) ?? null;
      }
      await db.from("activities").insert({
        org_id: org, type: "call", contact_id: contactId, user_id: agent,
        title: e.title || "Appel", status: "completed", completed_at: new Date().toISOString(),
        description: e.call?.recording_url || null,
        metadata: { provider: e.data?.provider ?? source.kind, direction: e.call?.direction ?? null, duration: e.call?.duration ?? null, recording_url: e.call?.recording_url ?? null, external_id: e.id ?? null },
      });
    }
  }
  await db.from("event_sources").update({ last_event_at: new Date().toISOString() }).eq("id", source.id);
  return json({ ok: true, stored });
});
