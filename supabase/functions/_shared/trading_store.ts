// Writes trading data into Atlas, always pinned to one org_id, always
// idempotent (unique (org_id, platform, external_id|login) + upsert), and
// never inventing a value: a field the platform did not send stays null.
// Used by trading-connector (API pulls) and events-ingest (webhooks/bridges).
//
// Totals (FTD, deposits, withdrawals, net) are NOT computed here: the
// trading_transactions trigger calls recompute_trader_totals() in SQL, so a
// replayed or re-synced event can never count twice.
import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";

type Row = Record<string, unknown>;
export type TxKind = "deposit" | "withdrawal" | "credit" | "bonus" | "adjustment" | "transfer";
export type TxStatus = "pending" | "processing" | "approved" | "completed" | "rejected" | "cancelled";

export const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
export const str = (v: unknown): string | null => (v === null || v === undefined || v === "" ? null : String(v));
export const isoOrNull = (v: unknown): string | null => {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return new Date(v > 1e11 ? v : v * 1000).toISOString();
  const t = Date.parse(String(v));
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};

/** Case-insensitive status mapping from any platform vocabulary. */
export function normStatus(v: unknown, fallback: TxStatus): TxStatus {
  const s = String(v ?? "").toLowerCase();
  if (!s) return fallback;
  if (/(complete|done|success|executed|finished|paid)/.test(s)) return "completed";
  if (/(approv|accept|confirm)/.test(s)) return "approved";
  if (/(process|progress|review)/.test(s)) return "processing";
  if (/(reject|declin|fail|denied)/.test(s)) return "rejected";
  if (/(cancel|void|revers)/.test(s)) return "cancelled";
  if (/(pend|new|request|wait|open|created)/.test(s)) return "pending";
  return fallback;
}

export interface Ctx {
  db: SupabaseClient;
  org: string;
  platform: string;
  connectionId?: string | null;
  /** auto-create a contact for an unknown login/e-mail (sync and event sources decide) */
  autoCreate?: boolean;
}

const contactCache = new Map<string, string | null>();

/** Finds (or creates when allowed) the contact behind a trading login / e-mail. */
export async function resolveContact(ctx: Ctx, who: { login?: string | null; email?: string | null; phone?: string | null; first_name?: string | null; last_name?: string | null; name?: string | null; country?: string | null; ref?: { source: string; id: string } | null }): Promise<string | null> {
  const { db, org, platform } = ctx;
  const login = who.login?.trim() || null;
  const email = who.email?.trim().toLowerCase() || null;
  const ref = who.ref?.id ? who.ref : null;
  const key = `${org}|${platform}|${login}|${email}|${ref?.id ?? ""}`;
  if (contactCache.has(key)) return contactCache.get(key)!;
  let id: string | null = null;
  // the platform's own client id (e.g. Fintex client.id) is the most stable key
  if (ref) {
    const { data } = await db.from("contacts").select("id").eq("org_id", org).eq("external_source", ref.source).eq("external_id", ref.id).limit(1).maybeSingle();
    id = (data?.id as string) || null;
  }
  if (login) {
    const { data: acc } = await db.from("trading_accounts").select("contact_id").eq("org_id", org).eq("platform", platform).eq("login", login).not("contact_id", "is", null).maybeSingle();
    id = (acc?.contact_id as string) || null;
    if (!id) {
      const { data } = await db.from("contacts").select("id").eq("org_id", org).eq("external_source", "trading").eq("external_id", login).limit(1).maybeSingle();
      id = (data?.id as string) || null;
    }
    if (!id) {
      const { data } = await db.from("contacts").select("id").eq("org_id", org).eq("custom_fields->>trading_login", login).limit(1).maybeSingle();
      id = (data?.id as string) || null;
    }
  }
  if (!id && email) {
    const { data } = await db.from("contacts").select("id, external_source").eq("org_id", org).ilike("email", email).is("deleted_at", null).limit(1).maybeSingle();
    id = (data?.id as string) || null;
    // link the existing contact to the platform's client id for next time
    if (id && ref && !data?.external_source) await db.from("contacts").update({ external_source: ref.source, external_id: ref.id }).eq("id", id).eq("org_id", org);
  }
  if (!id && ctx.autoCreate && (email || login || ref)) {
    const full = (who.name || "").trim().split(/\s+/);
    const first = who.first_name || full[0] || email?.split("@")[0] || `Trader ${login}`;
    const last = who.last_name || full.slice(1).join(" ") || "";
    const { data } = await db.from("contacts").insert({
      org_id: org, first_name: first.slice(0, 100), last_name: last.slice(0, 100), email, phone: who.phone || null,
      country: who.country && /^[A-Za-z]{2}$/.test(who.country) ? who.country.toUpperCase() : null,
      tags: [`platform:${platform}`], lead_source: platform,
      ...(ref ? { external_source: ref.source, external_id: ref.id } : login ? { external_source: "trading", external_id: login } : {}),
    }).select("id").single();
    id = (data?.id as string) || null;
  }
  if (id) await db.from("trader_profiles").upsert({ contact_id: id, org_id: org }, { onConflict: "contact_id", ignoreDuplicates: true });
  contactCache.set(key, id);
  return id;
}

export interface AccountIn {
  login: string; external_id?: string | null; account_type?: "live" | "demo"; group_name?: string | null; server?: string | null;
  currency?: string | null; leverage?: number | null; status?: string | null;
  balance?: number | null; equity?: number | null; credit?: number | null; margin?: number | null; free_margin?: number | null;
  margin_level?: number | null; floating_pnl?: number | null; open_positions?: number | null; opened_at?: string | null;
  email?: string | null; phone?: string | null; name?: string | null; first_name?: string | null; last_name?: string | null;
  raw?: Row; source?: "api" | "webhook" | "crm";
  /** the platform's own client id, when it has one (Fintex) */
  ref?: { source: string; id: string } | null;
}

export async function upsertAccount(ctx: Ctx, a: AccountIn): Promise<{ id: string; contact_id: string | null } | null> {
  if (!a.login) return null;
  const contactId = await resolveContact(ctx, { login: a.login, email: a.email, phone: a.phone, name: a.name, first_name: a.first_name, last_name: a.last_name, ref: a.ref });
  const row: Row = {
    org_id: ctx.org, platform: ctx.platform, login: a.login, connection_id: ctx.connectionId ?? null,
    last_synced_at: new Date().toISOString(), updated_at: new Date().toISOString(), source: a.source || "api",
  };
  // only overwrite what the platform actually sent
  const opt: [string, unknown][] = [
    ["external_id", a.external_id], ["account_type", a.account_type], ["group_name", a.group_name], ["server", a.server],
    ["currency", a.currency?.toUpperCase()], ["leverage", a.leverage], ["balance", a.balance], ["equity", a.equity], ["credit", a.credit],
    ["margin", a.margin], ["free_margin", a.free_margin], ["margin_level", a.margin_level], ["floating_pnl", a.floating_pnl],
    ["open_positions", a.open_positions], ["opened_at", a.opened_at], ["raw", a.raw],
  ];
  for (const [k, v] of opt) if (v !== undefined && v !== null) row[k] = v;
  if (a.status && ["active", "disabled", "closed", "read_only", "unknown"].includes(a.status)) row.status = a.status;
  if (contactId) row.contact_id = contactId;
  const { data, error } = await ctx.db.from("trading_accounts").upsert(row, { onConflict: "org_id,platform,login" }).select("id, contact_id").single();
  if (error) throw new Error(`account ${a.login}: ${error.message}`);
  return data as { id: string; contact_id: string | null };
}

export interface TxIn {
  external_id: string; login?: string | null; kind: TxKind; status: TxStatus; amount: number; currency?: string | null;
  method?: string | null; requested_at?: string | null; processed_at?: string | null; comment?: string | null; raw?: Row;
  email?: string | null;
  ref?: { source: string; id: string } | null;
}

/** Returns "inserted" | "updated" | "unchanged". Status only moves forward from a final state when the platform says so. */
export async function upsertTransaction(ctx: Ctx, t: TxIn): Promise<"inserted" | "updated" | "unchanged" | "skipped"> {
  if (!t.external_id || !(t.amount >= 0)) return "skipped";
  const { db, org, platform } = ctx;
  let accountId: string | null = null;
  let contactId: string | null = null;
  if (t.login) {
    const { data: acc } = await db.from("trading_accounts").select("id, contact_id").eq("org_id", org).eq("platform", platform).eq("login", t.login).maybeSingle();
    if (acc) { accountId = acc.id as string; contactId = (acc.contact_id as string) || null; }
    else {
      const created = await upsertAccount(ctx, { login: t.login, email: t.email, source: "webhook", ref: t.ref });
      accountId = created?.id ?? null; contactId = created?.contact_id ?? null;
    }
  }
  if (!contactId) contactId = await resolveContact(ctx, { login: t.login, email: t.email, ref: t.ref });
  const { data: existing } = await db.from("trading_transactions").select("id, status, amount, contact_id").eq("org_id", org).eq("platform", platform).eq("external_id", t.external_id).maybeSingle();
  if (existing) {
    if (existing.status === t.status && Number(existing.amount) === t.amount && (existing.contact_id || null) === contactId) return "unchanged";
    await db.from("trading_transactions").update({
      status: t.status, amount: t.amount, processed_at: t.processed_at ?? undefined, contact_id: contactId, trading_account_id: accountId,
      updated_at: new Date().toISOString(), raw: t.raw ?? {},
    }).eq("id", existing.id).eq("org_id", org);
    return "updated";
  }
  // agent attribution at the time of the event (audited: stored on the row, never recomputed)
  let agent: string | null = null;
  let campaign: string | null = null;
  if (contactId) {
    const { data: tp } = await db.from("trader_profiles").select("sales_agent_id, retention_agent_id, ftd_at, campaign").eq("contact_id", contactId).maybeSingle();
    agent = (tp?.ftd_at ? tp?.retention_agent_id || tp?.sales_agent_id : tp?.sales_agent_id) as string | null ?? null;
    campaign = (tp?.campaign as string) ?? null;
  }
  const { error } = await db.from("trading_transactions").insert({
    org_id: org, platform, connection_id: ctx.connectionId ?? null, trading_account_id: accountId, contact_id: contactId,
    login: t.login ?? null, kind: t.kind, status: t.status, amount: t.amount, currency: t.currency?.toUpperCase() ?? null,
    method: t.method ?? null, external_id: t.external_id, agent_id: agent, campaign,
    requested_at: t.requested_at ?? null, processed_at: t.processed_at ?? null, comment: t.comment?.slice(0, 500) ?? null, raw: t.raw ?? {},
  });
  if (error) { if (error.code === "23505") return "unchanged"; throw new Error(`transaction ${t.external_id}: ${error.message}`); }
  if (contactId && t.kind === "deposit" && (t.status === "completed" || t.status === "approved")) await notifyAgents(ctx, contactId, t);
  if (contactId && t.kind === "withdrawal" && t.status === "pending") await notifyAgents(ctx, contactId, t);
  return "inserted";
}

async function notifyAgents(ctx: Ctx, contactId: string, t: TxIn) {
  const { data: tp } = await ctx.db.from("trader_profiles").select("sales_agent_id, retention_agent_id").eq("contact_id", contactId).maybeSingle();
  const users = [tp?.sales_agent_id, tp?.retention_agent_id].filter(Boolean) as string[];
  if (!users.length) return;
  const amount = `${t.amount.toLocaleString("fr-FR")} ${t.currency || ""}`.trim();
  const title = t.kind === "deposit" ? `Dépôt confirmé par la plateforme : ${amount}` : `Demande de retrait : ${amount}`;
  await ctx.db.from("notifications").insert([...new Set(users)].map((uid) => ({
    org_id: ctx.org, user_id: uid, type: t.kind === "deposit" ? "success" : "warning", link: `/app/traders/${contactId}`,
    title, message: `${ctx.platform.toUpperCase()} ${t.login ? `#${t.login}` : ""}`.trim(),
  })));
}

export interface PositionIn {
  external_id: string; login?: string | null; symbol?: string | null; side?: "buy" | "sell" | null; volume?: number | null;
  open_price?: number | null; close_price?: number | null; stop_loss?: number | null; take_profit?: number | null;
  opened_at?: string | null; closed_at?: string | null; profit?: number | null; swap?: number | null; commission?: number | null;
  status: "open" | "closed"; raw?: Row;
}

export async function upsertPosition(ctx: Ctx, p: PositionIn): Promise<boolean> {
  if (!p.external_id) return false;
  let accountId: string | null = null;
  let contactId: string | null = null;
  if (p.login) {
    const { data: acc } = await ctx.db.from("trading_accounts").select("id, contact_id").eq("org_id", ctx.org).eq("platform", ctx.platform).eq("login", p.login).maybeSingle();
    accountId = (acc?.id as string) ?? null; contactId = (acc?.contact_id as string) ?? null;
  }
  const row: Row = { org_id: ctx.org, platform: ctx.platform, external_id: p.external_id, connection_id: ctx.connectionId ?? null, status: p.status, updated_at: new Date().toISOString() };
  const opt: [string, unknown][] = [
    ["login", p.login], ["symbol", p.symbol], ["side", p.side], ["volume", p.volume], ["open_price", p.open_price], ["close_price", p.close_price],
    ["stop_loss", p.stop_loss], ["take_profit", p.take_profit], ["opened_at", p.opened_at], ["closed_at", p.closed_at], ["profit", p.profit],
    ["swap", p.swap], ["commission", p.commission], ["raw", p.raw], ["trading_account_id", accountId], ["contact_id", contactId],
  ];
  for (const [k, v] of opt) if (v !== undefined && v !== null) row[k] = v;
  const { error } = await ctx.db.from("trading_positions").upsert(row, { onConflict: "org_id,platform,external_id" });
  if (error) throw new Error(`position ${p.external_id}: ${error.message}`);
  if (contactId && (p.opened_at || p.closed_at)) {
    const at = p.closed_at || p.opened_at;
    await ctx.db.from("trader_profiles").update({ last_trade_at: at }).eq("contact_id", contactId).or(`last_trade_at.is.null,last_trade_at.lt.${at}`);
  }
  return true;
}

/** Marks positions of the given logins that the platform no longer reports as open. */
export async function closeMissingPositions(ctx: Ctx, logins: string[], stillOpen: Set<string>) {
  if (!logins.length) return 0;
  const { data } = await ctx.db.from("trading_positions").select("id, external_id").eq("org_id", ctx.org).eq("platform", ctx.platform).eq("status", "open").in("login", logins.slice(0, 500));
  const gone = (data || []).filter((r: Row) => !stillOpen.has(String(r.external_id))).map((r: Row) => r.id as string);
  if (gone.length) await ctx.db.from("trading_positions").update({ status: "closed", updated_at: new Date().toISOString() }).in("id", gone).eq("org_id", ctx.org);
  return gone.length;
}

/** Presence on the platform (login/logout), kept apart from trading activity. */
export async function setPresence(ctx: Ctx, who: { login?: string | null; email?: string | null }, online: boolean, at?: string | null) {
  const contactId = await resolveContact({ ...ctx, autoCreate: false }, who);
  if (!contactId) return false;
  const when = at || new Date().toISOString();
  await ctx.db.from("trader_profiles").update({
    online_status: online ? "online" : "offline", last_seen_at: when, presence_source: ctx.platform,
    ...(online ? { last_login_at: when } : {}),
  }).eq("contact_id", contactId).eq("org_id", ctx.org);
  return true;
}
