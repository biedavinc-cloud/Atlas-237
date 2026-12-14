// Trading platform adapters. Each one only calls endpoints that the
// platform documents for brokers, and says so in `capabilities` — the UI
// shows exactly these flags, nothing is claimed beyond them.
//
// - Match-Trader Broker API (REST, `Authorization: <API key>`):
//   https://app.theneo.io/match-trade/broker-api — offers, accounts,
//   trading-account (financeInfo), trading-data ledgers / open & closed
//   positions, POST /v1/accounts (+ /trading-accounts).
// - cTrader WebServices API (REST, `?token=`), base https://HOST:PORT/v2
//   given by Spotware: /webserv/managers/token, /webserv/traders,
//   /webserv/openPositions, /webserv/closedPositions (≤ 2 days per call),
//   POST /webserv/traders. Money in 10^moneyDigits units.
// - MetaTrader 5 Web API (manager): challenge auth (/api/auth/start →
//   /api/auth/answer) bound to ONE keep-alive TCP connection, then
//   /api/user/logins, /api/user/account/get_batch, /api/user/get_batch,
//   /api/position/get_batch, /api/deal/get_batch, /api/user/add.
// - MT4 (Manager API is a Windows DLL), DXtrade (broker spec under NDA),
//   TradingView (a broker implements TradingView's spec; it is not a CRM
//   data source) and custom platforms: signed webhook feed (events-ingest).
import { crypto as stdCrypto } from "jsr:@std/crypto@1";
import {
  type Ctx, num, str, isoOrNull, normStatus, upsertAccount, upsertTransaction, upsertPosition, closeMissingPositions,
  type TxKind,
} from "./trading_store.ts";
import { fintexTest, fintexSync, fintexFetch, fintexError, fintexClientIdByEmail, FINTEX_REF } from "./fintex.ts";

type Row = Record<string, unknown>;
export interface ConnRow { id: string; org_id: string; platform: string; base_url: string | null; config: Row; sync_cursor: Row; environment: string }
export interface Stats { accounts: number; transactions: number; positions: number; closed: number; errors: string[]; notes: string[] }
export interface CreateInput { contact: { email: string | null; first_name: string; last_name: string; phone: string | null; country: string | null; external_source?: string | null; external_id?: string | null }; offer?: string; group?: string; currency?: string; leverage?: number; account_type?: "live" | "demo" }
export interface Adapter {
  capabilities: { test: boolean; syncAccounts: boolean; syncTransactions: boolean; syncPositions: boolean; createAccount: boolean; presence: boolean };
  test(conn: ConnRow, secret: Row): Promise<{ ok: boolean; msg: string; info?: Row }>;
  sync?(ctx: Ctx, conn: ConnRow, secret: Row): Promise<{ stats: Stats; cursor: Row }>;
  createAccount?(ctx: Ctx, conn: ConnRow, secret: Row, input: CreateInput): Promise<{ login: string; external_id?: string | null; info: Row }>;
}

const newStats = (): Stats => ({ accounts: 0, transactions: 0, positions: 0, closed: 0, errors: [], notes: [] });
const cleanBase = (u: string | null) => (u || "").trim().replace(/\/+$/, "");
const DAY = 86_400_000;

function assertHttps(base: string) {
  let u: URL;
  try { u = new URL(base); } catch { throw new Error("Adresse de l’API invalide"); }
  if (u.protocol !== "https:") throw new Error("L’adresse de l’API doit commencer par https://");
  if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(u.hostname) || u.hostname.endsWith(".internal")) throw new Error("Adresse privée refusée");
  return u;
}

/** Strong random password: never stored, never shown; the trader sets theirs through the platform's reset. */
function randomPassword(len = 16) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  let p = Array.from(bytes, (b) => chars[b % chars.length]).join("");
  p = p.slice(0, len - 3) + "#" + "7" + "q"; // platforms require a digit, a lower case letter and a symbol
  return p;
}

async function md5(data: Uint8Array | string): Promise<Uint8Array> {
  const src = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const buf = new Uint8Array(src.length); buf.set(src);
  return new Uint8Array(await stdCrypto.subtle.digest("MD5", buf.buffer as ArrayBuffer));
}
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (h: string) => new Uint8Array((h.match(/.{2}/g) || []).map((x) => parseInt(x, 16)));
const concat = (...parts: Uint8Array[]) => { const o = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let i = 0; for (const p of parts) { o.set(p, i); i += p.length; } return o; };

async function fetchJson(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<{ status: number; body: unknown; text: string }> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), init.timeoutMs ?? 20_000);
  try {
    const r = await fetch(url, { ...init, signal: ctl.signal });
    const text = await r.text();
    let body: unknown = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = null; }
    return { status: r.status, body, text: text.slice(0, 500) };
  } finally { clearTimeout(t); }
}

const listOf = (b: unknown): Row[] => {
  if (Array.isArray(b)) return b as Row[];
  const o = (b || {}) as Row;
  for (const k of ["content", "data", "items", "result", "results", "ledgers", "positions", "accounts", "tradingAccounts", "offers", "trader", "answer"]) {
    if (Array.isArray(o[k])) return o[k] as Row[];
  }
  return [];
};
const pick = (o: Row, ...keys: string[]) => { for (const k of keys) if (o[k] !== undefined && o[k] !== null && o[k] !== "") return o[k]; return undefined; };

/* ═══════════════ Match-Trader Broker API ═══════════════ */

const matchTrader: Adapter = {
  capabilities: { test: true, syncAccounts: true, syncTransactions: true, syncPositions: true, createAccount: true, presence: false },

  async test(conn, secret) {
    const base = cleanBase(conn.base_url);
    assertHttps(base);
    const r = await fetchJson(`${base}/v1/offers`, { headers: { Authorization: String(secret.api_key || ""), Accept: "application/json" } });
    if (r.status === 401 || r.status === 403) return { ok: false, msg: `Clé API refusée par Match-Trader (${r.status}).` };
    if (r.status !== 200) return { ok: false, msg: `Match-Trader a répondu ${r.status}.` };
    const offers = listOf(r.body).map((o) => ({
      uuid: str(pick(o, "uuid", "offerUuid")), name: str(pick(o, "name", "description")), currency: str(pick(o, "currency")),
      demo: Boolean(pick(o, "demo")), group: str(pick(o, "groupName", "group")), system_uuid: str(pick(o, "systemUuid")),
    }));
    return { ok: true, msg: `Connexion vérifiée : ${offers.length} offre(s) lue(s).`, info: { offers } };
  },

  async sync(ctx, conn, secret) {
    const base = cleanBase(conn.base_url);
    assertHttps(base);
    const H = { Authorization: String(secret.api_key || ""), Accept: "application/json", "Content-Type": "application/json" };
    const stats = newStats();
    const off = await fetchJson(`${base}/v1/offers`, { headers: H });
    if (off.status !== 200) throw new Error(`Offres illisibles (${off.status})`);
    const offers = listOf(off.body);
    const systems = new Map<string, Set<string>>();
    for (const o of offers) {
      const sys = str(pick(o, "systemUuid")); const g = str(pick(o, "groupName", "group"));
      if (!sys) continue;
      if (!systems.has(sys)) systems.set(sys, new Set());
      if (g) systems.get(sys)!.add(g);
    }
    const since = isoOrNull(conn.sync_cursor?.since) || new Date(Date.now() - 30 * DAY).toISOString();
    const now = new Date().toISOString();

    // 1. trading accounts created in the window (paged, ≤ 1000 per page)
    const logins = new Map<string, string>(); // login → systemUuid
    for (let page = 0; page < 20; page++) {
      const r = await fetchJson(`${base}/v1/trading-accounts?page=${page}&size=500&from=${encodeURIComponent(since)}&to=${encodeURIComponent(now)}`, { headers: H });
      if (r.status !== 200) { stats.notes.push(`Liste des comptes : ${r.status}`); break; }
      const rows = listOf(r.body);
      for (const a of rows) {
        const login = str(pick(a, "login"));
        if (!login) continue;
        const acc = (pick(a, "accountInfo") || {}) as Row;
        const pd = (pick(a, "personalDetails") || {}) as Row;
        logins.set(login, str(pick(a, "systemUuid")) || "");
        await upsertAccount(ctx, {
          login, external_id: str(pick(a, "uuid")), group_name: str(pick(a, "group", "groupName")), leverage: num(pick(a, "leverage")),
          account_type: String(pick(a, "accountType") || "").toLowerCase().includes("demo") ? "demo" : "live",
          email: str(pick(a, "email") ?? acc.email), first_name: str(pick(pd, "firstname")), last_name: str(pick(pd, "lastname")),
          opened_at: isoOrNull(pick(a, "created")), raw: a,
        });
        stats.accounts++;
      }
      const total = num(((r.body || {}) as Row).totalPages);
      if (!rows.length || (total !== null && page + 1 >= total)) break;
    }
    // accounts already known in Atlas get their figures refreshed too
    const { data: known } = await ctx.db.from("trading_accounts").select("login, raw").eq("org_id", ctx.org).eq("platform", "matchtrader").limit(2000);
    for (const k of known || []) if (!logins.has(k.login)) logins.set(k.login, str(((k.raw || {}) as Row).systemUuid) || "");

    // 2. balance / equity / margin per account (documented financeInfo)
    let refreshed = 0;
    for (const [login, sysHint] of logins) {
      if (refreshed >= 300) { stats.notes.push("300 comptes rafraîchis par passage ; la suite au prochain."); break; }
      const sysList = sysHint ? [sysHint] : [...systems.keys()];
      for (const sys of sysList) {
        const r = await fetchJson(`${base}/v1/trading-account?systemUuid=${encodeURIComponent(sys)}&login=${encodeURIComponent(login)}`, { headers: H });
        if (r.status !== 200) continue;
        const a = (r.body || {}) as Row; const f = (a.financeInfo || {}) as Row; const ai = (a.accountInfo || {}) as Row;
        await upsertAccount(ctx, {
          login, external_id: str(a.uuid), group_name: str(a.group), leverage: num(a.leverage), email: str(ai.email),
          account_type: String(a.accountType || "").toLowerCase().includes("demo") ? "demo" : "live",
          balance: num(f.balance), equity: num(f.equity), credit: num(f.credit), margin: num(f.margin), free_margin: num(f.freeMargin),
          margin_level: num(f.marginLevel), floating_pnl: num(f.profit), currency: str(f.currency), opened_at: isoOrNull(a.created),
          status: a.access === "FULL" || a.access === undefined ? "active" : a.access === "READ_ONLY" ? "read_only" : "disabled",
          raw: { ...a, systemUuid: sys },
        });
        refreshed++;
        break;
      }
    }

    // 3. deposits / withdrawals (ledgers) and positions, per trading server
    for (const [sys, groups] of systems) {
      const scope = { systemUuid: sys, groups: [...groups], logins: [] as string[] };
      const led = await fetchJson(`${base}/v1/trading-accounts/trading-data/ledgers`, {
        method: "POST", headers: H, body: JSON.stringify({ ...scope, types: ["DEPOSIT", "WITHDRAWAL", "CREDIT_IN", "CREDIT_OUT"], from: since, to: now, limit: 5000 }),
      });
      if (led.status === 200) {
        for (const l of listOf(led.body)) {
          const type = String(pick(l, "type", "operationType") || "").toUpperCase();
          const amount = num(pick(l, "amount", "profit", "value"));
          const id = str(pick(l, "uuid", "id", "operationId", "ledgerId"));
          if (amount === null || !id) continue;
          const kind: TxKind = type.includes("WITHDRAW") ? "withdrawal" : type.includes("CREDIT") ? "credit" : amount < 0 ? "withdrawal" : "deposit";
          // a ledger entry is a balance operation already booked on the trading server
          const r = await upsertTransaction(ctx, {
            external_id: `ledger:${id}`, login: str(pick(l, "login")), kind, status: "completed", amount: Math.abs(amount),
            currency: str(pick(l, "currency")), processed_at: isoOrNull(pick(l, "time", "created", "date", "timestamp")),
            comment: str(pick(l, "comment")), raw: l,
          });
          if (r === "inserted" || r === "updated") stats.transactions++;
        }
      } else stats.notes.push(`Ledgers ${sys.slice(0, 8)} : ${led.status}`);

      const op = await fetchJson(`${base}/v1/trading-accounts/trading-data/open-positions`, { method: "POST", headers: H, body: JSON.stringify({ ...scope, limit: 5000 }) });
      if (op.status === 200) {
        const open = new Set<string>(); const seenLogins = new Set<string>();
        for (const p of listOf(op.body)) {
          const id = str(pick(p, "id", "positionId", "uuid")); if (!id) continue;
          const login = str(pick(p, "login")); if (login) seenLogins.add(login);
          open.add(id);
          await upsertPosition(ctx, {
            external_id: id, login, symbol: str(pick(p, "symbol", "instrument")), side: String(pick(p, "side", "orderSide") || "").toUpperCase().startsWith("S") ? "sell" : "buy",
            volume: num(pick(p, "volume")), open_price: num(pick(p, "openPrice", "price")), stop_loss: num(pick(p, "stopLoss", "sl")), take_profit: num(pick(p, "takeProfit", "tp")),
            opened_at: isoOrNull(pick(p, "openTime", "created", "time")), profit: num(pick(p, "profit")), swap: num(pick(p, "swap")), commission: num(pick(p, "commission")),
            status: "open", raw: p,
          });
          stats.positions++;
        }
        stats.closed += await closeMissingPositions(ctx, [...seenLogins], open);
      } else stats.notes.push(`Positions ouvertes ${sys.slice(0, 8)} : ${op.status}`);

      const cp = await fetchJson(`${base}/v1/trading-accounts/trading-data/closed-positions`, {
        method: "POST", headers: H, body: JSON.stringify({ ...scope, from: since, to: now, includeLocked: true, includeBlocked: true, limit: 5000 }),
      });
      if (cp.status === 200) {
        for (const p of listOf(cp.body)) {
          const id = str(pick(p, "id", "positionId", "uuid")); if (!id) continue;
          await upsertPosition(ctx, {
            external_id: id, login: str(pick(p, "login")), symbol: str(pick(p, "symbol", "instrument")),
            side: String(pick(p, "side", "orderSide") || "").toUpperCase().startsWith("S") ? "sell" : "buy",
            volume: num(pick(p, "volume")), open_price: num(pick(p, "openPrice")), close_price: num(pick(p, "closePrice")),
            opened_at: isoOrNull(pick(p, "openTime")), closed_at: isoOrNull(pick(p, "closeTime", "time")),
            profit: num(pick(p, "profit", "netProfit")), swap: num(pick(p, "swap")), commission: num(pick(p, "commission")), status: "closed", raw: p,
          });
          stats.positions++;
        }
      }
    }
    return { stats, cursor: { since: new Date(Date.now() - 10 * 60_000).toISOString() } };
  },

  async createAccount(ctx, conn, secret, input) {
    const base = cleanBase(conn.base_url);
    assertHttps(base);
    const H = { Authorization: String(secret.api_key || ""), Accept: "application/json", "Content-Type": "application/json" };
    if (!input.offer) throw new Error("Choisissez une offre (elle fixe groupe, devise, effet de levier et type de compte).");
    if (!input.contact.email) throw new Error("Le trader doit avoir une adresse e-mail.");
    const ex = await fetchJson(`${base}/v1/accounts/by-email/${encodeURIComponent(input.contact.email)}`, { headers: H });
    let body: Row;
    if (ex.status === 200 && ex.body) {
      const acc = ex.body as Row;
      const uuid = str(pick(acc, "uuid", "accountUuid"));
      if (!uuid) throw new Error("Compte utilisateur trouvé, mais sans identifiant.");
      const r = await fetchJson(`${base}/v1/accounts/${encodeURIComponent(uuid)}/trading-accounts`, { method: "POST", headers: H, body: JSON.stringify({ offerUuid: input.offer }) });
      if (r.status < 200 || r.status >= 300) throw new Error(`Match-Trader a refusé la création (${r.status}) ${r.text}`);
      body = (r.body || {}) as Row;
    } else {
      const r = await fetchJson(`${base}/v1/accounts`, {
        method: "POST", headers: H,
        body: JSON.stringify({ email: input.contact.email, password: randomPassword(), offerUuid: input.offer, personalDetails: { firstname: input.contact.first_name, lastname: input.contact.last_name } }),
      });
      if (r.status < 200 || r.status >= 300) throw new Error(`Match-Trader a refusé la création (${r.status}) ${r.text}`);
      body = (r.body || {}) as Row;
    }
    const tas = listOf(body.tradingAccounts ?? body);
    const ta = (tas[tas.length - 1] || body.tradingAccount || body) as Row;
    const login = str(pick(ta, "login"));
    if (!login) throw new Error("La plateforme n’a pas renvoyé de numéro de compte : rien n’est affiché comme créé. Vérifiez dans Match-Trader.");
    return { login, external_id: str(pick(ta, "uuid")), info: { offer: input.offer, created: true } };
  },
};

/* ═══════════════ cTrader WebServices API ═══════════════ */

async function ctraderToken(conn: ConnRow, secret: Row): Promise<string> {
  if (secret.token) return String(secret.token);
  const base = cleanBase(conn.base_url);
  const hashed = hex(await md5(String(secret.manager_password || "")));
  const r = await fetchJson(`${base}/webserv/managers/token`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ login: Number(secret.manager_login), hashedPassword: hashed }) });
  const tok = str(((r.body || {}) as Row).webservToken);
  if (r.status !== 200 || !tok) throw new Error(`Jeton cTrader refusé (${r.status}).`);
  return tok;
}

function csvRows(text: string): Row[] {
  const lines = text.trim().split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return [];
  const head = lines[0].split(",").map((h) => h.trim());
  return lines.slice(1).map((l) => { const c = l.split(","); const o: Row = {}; head.forEach((h, i) => { o[h] = c[i]?.trim(); }); return o; });
}

async function ctraderGet(base: string, path: string, token: string) {
  const sep = path.includes("?") ? "&" : "?";
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 25_000);
  try {
    const r = await fetch(`${base}${path}${sep}token=${encodeURIComponent(token)}`, { headers: { Accept: "application/json" }, signal: ctl.signal });
    return { status: r.status, text: await r.text() };
  } finally { clearTimeout(t); }
}

const ctrader: Adapter = {
  capabilities: { test: true, syncAccounts: true, syncTransactions: false, syncPositions: true, createAccount: true, presence: false },

  async test(conn, secret) {
    const base = cleanBase(conn.base_url); assertHttps(base);
    const token = await ctraderToken(conn, secret);
    const to = new Date(); const from = new Date(Date.now() - 60_000);
    const r = await ctraderGet(base, `/webserv/traders/?from=${from.toISOString().slice(0, 19)}.000&to=${to.toISOString().slice(0, 19)}.000`, token);
    if (r.status === 401 || r.status === 403) return { ok: false, msg: `Jeton refusé par cTrader (${r.status}).` };
    if (r.status !== 200) return { ok: false, msg: `cTrader a répondu ${r.status}.` };
    return { ok: true, msg: "Connexion vérifiée avec le serveur cTrader." };
  },

  async sync(ctx, conn, secret) {
    const base = cleanBase(conn.base_url); assertHttps(base);
    const token = await ctraderToken(conn, secret);
    const stats = newStats();
    stats.notes.push("Dépôts et retraits cTrader : par le flux d’événements (l’API WebServices ne publie pas d’historique de solde).");
    const sinceMs = Date.parse(String(conn.sync_cursor?.since || "")) || Date.now() - 2 * DAY;
    const fmt = (ms: number) => new Date(ms).toISOString().slice(0, 23);
    const r = await ctraderGet(base, `/webserv/traders/?from=${fmt(sinceMs)}&to=${fmt(Date.now())}`, token);
    if (r.status !== 200) throw new Error(`Comptes cTrader : ${r.status}`);
    let body: Row = {}; try { body = JSON.parse(r.text); } catch { /* xml not requested */ }
    for (const t of listOf(body.trader ?? body)) {
      const login = str(t.login); if (!login) continue;
      const d = Math.pow(10, num(t.moneyDigits) ?? 2);
      const money = (v: unknown) => (num(v) === null ? null : (num(v) as number) / d);
      await upsertAccount(ctx, {
        login, group_name: str(t.groupName), currency: str(t.depositCurrency), leverage: num(t.leverageInCents) !== null ? (num(t.leverageInCents) as number) / 100 : null,
        balance: money(t.balance), equity: money(t.equity), free_margin: money(t.freeMargin), margin: money(t.usedMargin), credit: money(t.bonus),
        account_type: String(t.accountType || "").toUpperCase().includes("DEMO") ? "demo" : "live",
        status: String(t.accessRights || "").toUpperCase() === "FULL_ACCESS" ? "active" : t.accessRights ? "read_only" : undefined,
        opened_at: isoOrNull(num(t.registrationTimestamp)), name: [str(t.name), str(t.lastName)].filter(Boolean).join(" ") || null,
        email: str(((t.contactDetails || {}) as Row).email), raw: t,
      });
      stats.accounts++;
    }
    const op = await ctraderGet(base, "/webserv/openPositions", token);
    if (op.status === 200) {
      const open = new Set<string>(); const seen = new Set<string>();
      for (const p of csvRows(op.text)) {
        const id = str(p.positionId); if (!id) continue;
        open.add(id); if (p.login) seen.add(String(p.login));
        await upsertPosition(ctx, {
          external_id: id, login: str(p.login), symbol: str(p.symbol), side: String(p.direction).toUpperCase() === "SELL" ? "sell" : "buy",
          volume: num(p.volume) !== null ? (num(p.volume) as number) / 100 : null, open_price: num(p.entryPrice),
          opened_at: isoOrNull(p.openTimestamp), swap: num(p.swap), commission: num(p.commission), status: "open", raw: p,
        });
        stats.positions++;
      }
      stats.closed += await closeMissingPositions(ctx, [...seen], open);
    } else stats.notes.push(`Positions ouvertes : ${op.status}`);
    // closed positions: windows of at most 2 days
    for (let from = Math.max(sinceMs, Date.now() - 14 * DAY); from < Date.now(); from += 2 * DAY - 1000) {
      const to = Math.min(from + 2 * DAY - 1000, Date.now());
      const cp = await ctraderGet(base, `/webserv/closedPositions?from=${fmt(from)}&to=${fmt(to)}`, token);
      if (cp.status !== 200) { stats.notes.push(`Positions clôturées : ${cp.status}`); break; }
      for (const p of csvRows(cp.text)) {
        const id = str(p.positionId); if (!id) continue;
        await upsertPosition(ctx, {
          external_id: `${id}:${str(p.dealId) || "c"}`, login: str(p.login), symbol: str(p.symbol), side: String(p.direction).toUpperCase() === "SELL" ? "sell" : "buy",
          volume: num(p.volume) !== null ? (num(p.volume) as number) / 100 : null, open_price: num(p.entryPrice), close_price: num(p.closePrice),
          opened_at: isoOrNull(p.openTimestamp), closed_at: isoOrNull(p.closeTimestamp), profit: num(p.pnl), swap: num(p.swap), commission: num(p.commission),
          status: "closed", raw: p,
        });
        stats.positions++;
      }
    }
    return { stats, cursor: { since: new Date(Date.now() - 10 * 60_000).toISOString() } };
  },

  async createAccount(_ctx, conn, secret, input) {
    const base = cleanBase(conn.base_url); assertHttps(base);
    const token = await ctraderToken(conn, secret);
    const cfg = conn.config || {};
    const group = input.group || str(cfg.default_group);
    const currency = input.currency || str(cfg.default_currency);
    const broker = str(cfg.broker_name);
    if (!group || !currency || !broker) throw new Error("Renseignez le nom du courtier, le groupe et la devise (réglages de la connexion).");
    const leverage = input.leverage || num(cfg.default_leverage) || 100;
    const body = {
      accessRights: "FULL_ACCESS", accountType: "HEDGED", balance: 0, brokerName: broker, depositCurrency: currency, groupName: group,
      hashedPassword: hex(await md5(randomPassword())), leverageInCents: Math.round(leverage * 100), totalMarginCalculationType: "MAX",
      name: input.contact.first_name, lastName: input.contact.last_name,
      contactDetails: { email: input.contact.email || undefined, phone: input.contact.phone || undefined, countryId: undefined },
    };
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 25_000);
    let r: Response;
    try { r = await fetch(`${base}/webserv/traders?token=${encodeURIComponent(token)}`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body), signal: ctl.signal }); }
    finally { clearTimeout(t); }
    const text = await r.text();
    if (r.status !== 201 && r.status !== 200) throw new Error(`cTrader a refusé la création (${r.status}) ${text.slice(0, 300)}`);
    let out: Row = {}; try { out = JSON.parse(text); } catch { /* */ }
    const login = str(out.login);
    if (!login) throw new Error("cTrader n’a pas renvoyé de numéro de compte : rien n’est affiché comme créé.");
    return { login, info: { group, currency, leverage } };
  },
};

/* ═══════════════ MetaTrader 5 Web API (manager) ═══════════════ */

/** Minimal HTTP/1.1 client on one TLS connection: MT5 binds the auth session to the socket. */
class Mt5Session {
  private conn!: Deno.TlsConn;
  private buf = new Uint8Array(0);
  constructor(private host: string, private port: number) {}
  async open() { this.conn = await Deno.connectTls({ hostname: this.host, port: this.port }); }
  close() { try { this.conn.close(); } catch { /* */ } }
  private async readMore() {
    const chunk = new Uint8Array(65536);
    const n = await this.conn.read(chunk);
    if (n === null) throw new Error("Connexion MT5 fermée par le serveur");
    this.buf = concat(this.buf, chunk.subarray(0, n));
  }
  async request(method: "GET" | "POST", path: string, body?: unknown): Promise<{ status: number; json: Row }> {
    const payload = body === undefined ? "" : JSON.stringify(body);
    const req = `${method} ${path} HTTP/1.1\r\nHost: ${this.host}\r\nConnection: keep-alive\r\nAccept: application/json\r\nUser-Agent: MetaTrader 5 Web API/5.2005 (Atlas CRM)\r\n` +
      (payload ? `Content-Type: application/json\r\nContent-Length: ${new TextEncoder().encode(payload).length}\r\n` : "") + "\r\n" + payload;
    await this.conn.write(new TextEncoder().encode(req));
    const deadline = Date.now() + 25_000;
    let headEnd = -1;
    while ((headEnd = indexOf(this.buf, "\r\n\r\n")) < 0) { if (Date.now() > deadline) throw new Error("MT5 : délai dépassé"); await this.readMore(); }
    const head = new TextDecoder().decode(this.buf.subarray(0, headEnd));
    this.buf = this.buf.subarray(headEnd + 4);
    const status = Number(head.split(" ")[1]);
    const len = Number(/content-length:\s*(\d+)/i.exec(head)?.[1] ?? "-1");
    let raw: Uint8Array;
    if (len >= 0) {
      while (this.buf.length < len) await this.readMore();
      raw = this.buf.subarray(0, len); this.buf = this.buf.subarray(len);
    } else if (/transfer-encoding:\s*chunked/i.test(head)) {
      const parts: Uint8Array[] = [];
      for (;;) {
        let lineEnd: number;
        while ((lineEnd = indexOf(this.buf, "\r\n")) < 0) await this.readMore();
        const size = parseInt(new TextDecoder().decode(this.buf.subarray(0, lineEnd)), 16);
        this.buf = this.buf.subarray(lineEnd + 2);
        while (this.buf.length < size + 2) await this.readMore();
        if (size === 0) { this.buf = this.buf.subarray(2); break; }
        parts.push(this.buf.subarray(0, size)); this.buf = this.buf.subarray(size + 2);
      }
      raw = concat(...parts);
    } else throw new Error("Réponse MT5 sans longueur");
    let json: Row = {};
    try { json = JSON.parse(new TextDecoder().decode(raw)); } catch { /* */ }
    return { status, json };
  }
}
function indexOf(buf: Uint8Array, s: string) {
  const n = new TextEncoder().encode(s);
  outer: for (let i = 0; i <= buf.length - n.length; i++) { for (let j = 0; j < n.length; j++) if (buf[i + j] !== n[j]) continue outer; return i; }
  return -1;
}
const retOk = (j: Row) => String(j.retcode || "").startsWith("0");

async function mt5Login(conn: ConnRow, secret: Row): Promise<Mt5Session> {
  const u = assertHttps(cleanBase(conn.base_url));
  const s = new Mt5Session(u.hostname, Number(u.port || 443));
  await s.open();
  const login = encodeURIComponent(String(secret.manager_login || ""));
  const start = await s.request("GET", `/api/auth/start?version=484&agent=AtlasCRM&login=${login}&type=manager`);
  if (!retOk(start.json) || !start.json.srv_rand) { s.close(); throw new Error(`MT5 a refusé l’ouverture de session (${start.json.retcode ?? start.status}).`); }
  const pwd = String(secret.manager_password || "");
  const utf16 = new Uint8Array(pwd.length * 2);
  for (let i = 0; i < pwd.length; i++) { const c = pwd.charCodeAt(i); utf16[i * 2] = c & 0xff; utf16[i * 2 + 1] = c >> 8; }
  const passHash = await md5(concat(await md5(utf16), new TextEncoder().encode("WebAPI")));
  const answer = hex(await md5(concat(passHash, unhex(String(start.json.srv_rand)))));
  const cliRand = crypto.getRandomValues(new Uint8Array(16));
  const ans = await s.request("GET", `/api/auth/answer?srv_rand_answer=${answer}&cli_rand=${hex(cliRand)}`);
  if (!retOk(ans.json)) { s.close(); throw new Error(`Identifiants manager MT5 refusés (${ans.json.retcode ?? ans.status}).`); }
  // the server proves it knows the password too
  const expected = hex(await md5(concat(passHash, cliRand)));
  if (String(ans.json.cli_rand_answer || "").toLowerCase() !== expected) { s.close(); throw new Error("Le serveur MT5 n’a pas prouvé son identité (cli_rand_answer)."); }
  return s;
}

const mt5: Adapter = {
  capabilities: { test: true, syncAccounts: true, syncTransactions: true, syncPositions: true, createAccount: true, presence: false },

  async test(conn, secret) {
    const s = await mt5Login(conn, secret);
    try {
      const r = await s.request("GET", "/api/server/time");
      return { ok: true, msg: `Session manager MT5 ouverte${r.json.answer ? ` (heure serveur ${JSON.stringify(r.json.answer).slice(0, 40)})` : ""}.` };
    } finally { s.close(); }
  },

  async sync(ctx, conn, secret) {
    const s = await mt5Login(conn, secret);
    const stats = newStats();
    try {
      const group = encodeURIComponent(String(conn.config?.group_mask || "*"));
      const sinceSec = Math.floor((Date.parse(String(conn.sync_cursor?.since || "")) || Date.now() - 30 * DAY) / 1000);
      const nowSec = Math.floor(Date.now() / 1000);
      const lg = await s.request("GET", `/api/user/logins?group=${group}`);
      const logins = Array.isArray(lg.json.answer) ? (lg.json.answer as unknown[]).map(String) : [];
      for (let i = 0; i < logins.length && i < 5000; i += 100) {
        const batch = logins.slice(i, i + 100).join(",");
        const users = await s.request("GET", `/api/user/get_batch?login=${batch}`);
        const accs = await s.request("GET", `/api/user/account/get_batch?login=${batch}`);
        const accBy = new Map<string, Row>();
        for (const a of (accs.json.answer as Row[]) || []) accBy.set(String(a.Login), a);
        for (const u of (users.json.answer as Row[]) || []) {
          const login = String(u.Login); const a = accBy.get(login) || {};
          await upsertAccount(ctx, {
            login, group_name: str(u.Group), leverage: num(u.Leverage), email: str(u.EMail ?? u.Email), phone: str(u.Phone),
            first_name: str(u.FirstName), last_name: str(u.LastName), name: str(u.Name),
            account_type: /demo/i.test(String(u.Group)) ? "demo" : "live",
            balance: num(a.Balance ?? u.Balance), equity: num(a.Equity), credit: num(a.Credit ?? u.Credit), margin: num(a.Margin),
            free_margin: num(a.MarginFree), margin_level: num(a.MarginLevel), floating_pnl: num(a.Floating ?? a.Profit),
            opened_at: isoOrNull(num(u.Registration)), raw: { user: u, account: a },
          });
          stats.accounts++;
        }
      }
      // balance deals (Action 2) = deposits/withdrawals booked on the server; 3 = credit; 6 = bonus
      const deals = await s.request("GET", `/api/deal/get_batch?group=${group}&from=${sinceSec}&to=${nowSec}`);
      for (const d of (deals.json.answer as Row[]) || []) {
        const action = Number(d.Action); const profit = num(d.Profit) ?? 0;
        if (![2, 3, 6].includes(action)) {
          if ((action === 0 || action === 1) && d.PositionID) {
            await upsertPosition(ctx, {
              external_id: `${d.PositionID}`, login: str(d.Login), symbol: str(d.Symbol), side: action === 0 ? "buy" : "sell",
              volume: num(d.Volume) !== null ? (num(d.Volume) as number) / 10000 : null,
              ...(Number(d.Entry) === 0 ? { open_price: num(d.Price), opened_at: isoOrNull(num(d.TimeMsc) ?? num(d.Time)), status: "open" as const }
                : { close_price: num(d.Price), closed_at: isoOrNull(num(d.TimeMsc) ?? num(d.Time)), profit, status: "closed" as const }),
              swap: num(d.Storage), commission: num(d.Commission), raw: d,
            });
            stats.positions++;
          }
          continue;
        }
        const kind: TxKind = action === 2 ? (profit >= 0 ? "deposit" : "withdrawal") : action === 3 ? "credit" : "bonus";
        const r = await upsertTransaction(ctx, {
          external_id: `deal:${d.Deal}`, login: str(d.Login), kind, status: "completed", amount: Math.abs(profit),
          processed_at: isoOrNull(num(d.TimeMsc) ?? num(d.Time)), comment: str(d.Comment), raw: d,
        });
        if (r === "inserted" || r === "updated") stats.transactions++;
      }
      const pos = await s.request("GET", `/api/position/get_batch?group=${group}`);
      const open = new Set<string>(); const seen = new Set<string>();
      for (const p of (pos.json.answer as Row[]) || []) {
        const id = str(p.Position); if (!id) continue;
        open.add(id); if (p.Login) seen.add(String(p.Login));
        await upsertPosition(ctx, {
          external_id: id, login: str(p.Login), symbol: str(p.Symbol), side: Number(p.Action) === 1 ? "sell" : "buy",
          volume: num(p.Volume) !== null ? (num(p.Volume) as number) / 10000 : null, open_price: num(p.PriceOpen),
          stop_loss: num(p.PriceSL), take_profit: num(p.PriceTP), opened_at: isoOrNull(num(p.TimeCreateMsc) ?? num(p.TimeCreate)),
          profit: num(p.Profit), swap: num(p.Storage), status: "open", raw: p,
        });
        stats.positions++;
      }
      stats.closed += await closeMissingPositions(ctx, [...seen], open);
    } finally { s.close(); }
    return { stats, cursor: { since: new Date(Date.now() - 10 * 60_000).toISOString() } };
  },

  async createAccount(_ctx, conn, secret, input) {
    const group = input.group || str(conn.config?.default_group);
    if (!group) throw new Error("Indiquez le groupe MT5 du compte (réglages de la connexion).");
    const leverage = input.leverage || num(conn.config?.default_leverage) || 100;
    const s = await mt5Login(conn, secret);
    try {
      const q = `pass_main=${encodeURIComponent(randomPassword())}&pass_investor=${encodeURIComponent(randomPassword())}`;
      const r = await s.request("POST", `/api/user/add?${q}`, {
        Group: group, Leverage: leverage, FirstName: input.contact.first_name, LastName: input.contact.last_name,
        Name: `${input.contact.first_name} ${input.contact.last_name}`.trim(), EMail: input.contact.email || "", Phone: input.contact.phone || "", Country: input.contact.country || "",
      });
      if (!retOk(r.json)) throw new Error(`MT5 a refusé la création (${r.json.retcode ?? r.status}).`);
      const login = str(((r.json.answer || {}) as Row).Login);
      if (!login) throw new Error("MT5 n’a pas renvoyé de numéro de compte : rien n’est affiché comme créé.");
      return { login, info: { group, leverage } };
    } finally { s.close(); }
  },
};

const webhookOnly = (why: string): Adapter => ({
  capabilities: { test: false, syncAccounts: false, syncTransactions: false, syncPositions: false, createAccount: false, presence: true },
  async test() { return { ok: false, msg: why }; },
});

/* ═══════════════ Fintex Capital (two-way: signed events + REST /api/crm/v1) ═══════════════ */

const fintex: Adapter = {
  capabilities: { test: true, syncAccounts: true, syncTransactions: true, syncPositions: true, createAccount: true, presence: true },
  async test(conn, secret) {
    return fintexTest(conn.base_url, String(secret.api_key || ""));
  },
  async sync(ctx, conn, secret) {
    const { stats, cursor } = await fintexSync(ctx, conn.base_url || "", String(secret.api_key || ""), conn.sync_cursor || {});
    return { stats, cursor };
  },
  async createAccount(_ctx, conn, secret, input) {
    const key = String(secret.api_key || "");
    const clientId = input.contact.external_source === FINTEX_REF && input.contact.external_id ? input.contact.external_id : await fintexClientIdByEmail(conn.base_url || "", key, input.contact.email);
    if (!clientId) throw new Error("Ce trader n’existe pas encore côté Fintex (aucun client avec cet e-mail).");
    const kind = input.account_type === "demo" ? "demo" : "real";
    const r = await fintexFetch(conn.base_url || "", key, "POST", `/clients/${encodeURIComponent(clientId)}/accounts`, { kind }, null, `atlas-acc-${clientId}-${kind}`);
    if (r.status !== 200 && r.status !== 201) throw new Error(`Fintex a refusé l’ouverture (${r.status}) : ${fintexError(r)}`);
    const d = (r.json.data || {}) as Row;
    if (!d.id) throw new Error("Fintex n’a pas renvoyé de compte : rien n’est affiché comme créé.");
    return { login: String(d.id), external_id: String(d.id), info: { created: d.created ?? null, type: d.type ?? kind, balance: d.balance ?? null, client_id: clientId } };
  },
};

export const ADAPTERS: Record<string, Adapter> = {
  fintex,
  matchtrader: matchTrader,
  ctrader,
  mt5,
  mt4: webhookOnly("MT4 n’a pas d’API web : son Manager API est une DLL Windows. Les données arrivent par un pont (bridge) qui envoie les événements à Atlas."),
  dxtrade: webhookOnly("L’API d’administration DXtrade est fournie par Devexperts au courtier sous contrat : Atlas reçoit les événements par webhook en attendant sa spécification."),
  tradingview: webhookOnly("TradingView n’est pas une source de comptes : c’est le courtier qui implémente l’API TradingView. Atlas reçoit les événements de votre back-office."),
  custom: webhookOnly("Plateforme maison : envoyez vos événements signés à Atlas (format documenté sur cette page)."),
};

export { normStatus };
