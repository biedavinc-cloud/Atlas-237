// Shopify Admin API access for an org's connected store, server side only.
//
// Two ways a store can be connected (integrations.config.auth_mode):
//  - "client_credentials": the org's own Dev Dashboard app (Client ID +
//    Client secret). We exchange them for an Admin API token at
//    POST https://{shop}/admin/oauth/access_token (grant_type=client_credentials).
//    The token lasts ~24 h (expires_in 86399); we cache it in
//    integration_secrets and ask for a new one shortly before it expires,
//    or right away if Shopify answers 401.
//  - "static": an older admin-created custom app token (shpat_…).
//    Stored in integration_secrets; rows connected before this change kept
//    it in integrations.config.access_token and still work (legacy fallback).
//
// Secrets (client secret, access tokens) never leave the server and are
// never written to logs. Docs:
// https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens
import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";

export const SHOPIFY_API_VERSION = "2026-10";
const RENEW_MARGIN_MS = 10 * 60 * 1000;

export type ShopifyIntegration = { id: string; org_id: string; config: Record<string, unknown> };

export function normalizeShop(input: string): string | null {
  let s = String(input || "").trim().toLowerCase();
  s = s.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (/^[a-z0-9][a-z0-9-]*$/.test(s)) s = `${s}.myshopify.com`;
  return /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(s) ? s : null;
}

export async function logShopify(db: SupabaseClient, orgId: string, event: string, ok: boolean, message?: string) {
  await db.from("integration_logs").insert({ org_id: orgId, provider: "shopify", event, ok, message: message?.slice(0, 500) ?? null });
}

/** Exchanges the app's Client ID + secret for an Admin API token. */
export async function requestClientCredentialsToken(shop: string, clientId: string, clientSecret: string): Promise<
  { ok: true; token: string; scope: string; expiresIn: number } | { ok: false; status: number; msg: string }
> {
  let res: Response;
  try {
    res = await fetch(`https://${shop}/admin/oauth/access_token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: clientId, client_secret: clientSecret }),
    });
  } catch {
    return { ok: false, status: 0, msg: "Shopify is unreachable right now." };
  }
  const body = await res.json().catch(() => null) as Record<string, unknown> | null;
  if (res.ok && body?.access_token) {
    return { ok: true, token: String(body.access_token), scope: String(body.scope || ""), expiresIn: Number(body.expires_in) || 86399 };
  }
  const detail = String(body?.error_description || body?.error || body?.errors || "");
  if (res.status === 400 || res.status === 401 || res.status === 403) {
    return { ok: false, status: res.status, msg: `Shopify refused these credentials${detail ? ` (${detail})` : ""}. Check the Client ID and Client secret, and that the app is installed on this store (client credentials only work for stores in the app's own organization).` };
  }
  if (res.status === 404) return { ok: false, status: 404, msg: "No Shopify store answers at this address. Use the store's myshopify.com address." };
  return { ok: false, status: res.status, msg: `Shopify returned HTTP ${res.status}${detail ? ` (${detail})` : ""}.` };
}

/** A valid Admin API token for this integration, renewing it when needed. */
export async function getShopifyToken(db: SupabaseClient, integ: ShopifyIntegration, opts: { forceRenew?: boolean } = {}): Promise<
  { ok: true; token: string; shop: string } | { ok: false; msg: string }
> {
  const shop = normalizeShop(String(integ.config.shop_domain || ""));
  if (!shop) return { ok: false, msg: "The saved Shopify store address is invalid. Reconnect Shopify." };
  const { data: sec } = await db.from("integration_secrets").select("secret, access_token, token_expires_at").eq("integration_id", integ.id).eq("org_id", integ.org_id).maybeSingle();
  const mode = String(integ.config.auth_mode || "static");

  if (mode !== "client_credentials") {
    const token = sec?.access_token || String((integ.config as Record<string, unknown>).access_token || "");
    return token ? { ok: true, token, shop } : { ok: false, msg: "No Shopify access token is stored. Reconnect Shopify." };
  }

  const fresh = sec?.access_token && sec.token_expires_at && new Date(sec.token_expires_at).getTime() - Date.now() > RENEW_MARGIN_MS;
  if (fresh && !opts.forceRenew) return { ok: true, token: sec!.access_token as string, shop };

  const secret = (sec?.secret || {}) as Record<string, string>;
  const clientId = String(integ.config.client_id || "");
  if (!clientId || !secret.client_secret) return { ok: false, msg: "The Shopify Client ID or Client secret is missing. Reconnect Shopify." };
  const r = await requestClientCredentialsToken(shop, clientId, secret.client_secret);
  if (!r.ok) {
    await logShopify(db, integ.org_id, "token_renewal", false, r.msg);
    await db.from("integrations").update({ error: r.msg }).eq("id", integ.id).eq("org_id", integ.org_id);
    return { ok: false, msg: r.msg };
  }
  const expiresAt = new Date(Date.now() + r.expiresIn * 1000).toISOString();
  await db.from("integration_secrets").update({ access_token: r.token, token_expires_at: expiresAt, updated_at: new Date().toISOString() }).eq("integration_id", integ.id).eq("org_id", integ.org_id);
  await db.from("integrations").update({
    error: null,
    config: { ...integ.config, scopes: r.scope.split(",").map((s) => s.trim()).filter(Boolean), token_expires_at: expiresAt },
  }).eq("id", integ.id).eq("org_id", integ.org_id);
  await logShopify(db, integ.org_id, "token_renewal", true, `New token, valid until ${expiresAt}`);
  return { ok: true, token: r.token, shop };
}

export type GqlResult<T> = { ok: true; data: T } | { ok: false; status: number; msg: string };

async function rawGraphql<T>(shop: string, token: string, query: string, variables: Record<string, unknown>): Promise<GqlResult<T>> {
  let res: Response;
  try {
    res = await fetch(`https://${shop}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
      body: JSON.stringify({ query, variables }),
    });
  } catch {
    return { ok: false, status: 0, msg: "Shopify is unreachable right now." };
  }
  const body = await res.json().catch(() => null) as { data?: T; errors?: unknown } | null;
  if (res.status === 401) return { ok: false, status: 401, msg: "Shopify rejected the access token." };
  if (res.status === 402) return { ok: false, status: 402, msg: "This Shopify store is frozen (unpaid Shopify plan)." };
  if (res.status === 423) return { ok: false, status: 423, msg: "This Shopify store is locked." };
  if (!res.ok) return { ok: false, status: res.status, msg: `Shopify returned HTTP ${res.status}.` };
  if (body?.errors) {
    const msg = Array.isArray(body.errors) ? body.errors.map((e: { message?: string }) => e.message).join("; ") : String(body.errors);
    return { ok: false, status: 200, msg: msg.includes("access") ? `${msg} — grant this scope to the app in Shopify, then reconnect.` : msg };
  }
  return { ok: true, data: body?.data as T };
}

/** GraphQL Admin call that renews a client-credentials token once on 401. */
export async function shopifyGraphql<T>(db: SupabaseClient, integ: ShopifyIntegration, query: string, variables: Record<string, unknown> = {}): Promise<GqlResult<T>> {
  const tok = await getShopifyToken(db, integ);
  if (!tok.ok) return { ok: false, status: 401, msg: tok.msg };
  let r = await rawGraphql<T>(tok.shop, tok.token, query, variables);
  if (!r.ok && r.status === 401 && integ.config.auth_mode === "client_credentials") {
    const again = await getShopifyToken(db, integ, { forceRenew: true });
    if (!again.ok) return { ok: false, status: 401, msg: again.msg };
    r = await rawGraphql<T>(again.shop, again.token, query, variables);
  }
  return r;
}

export const SCOPE_NEEDS: Record<string, string[]> = {
  customers: ["read_customers"],
  orders: ["read_orders"],
  products: ["read_products"],
  inventory: ["read_inventory"],
  create_customer: ["write_customers"],
};

/** write_x implies read_x in Shopify. */
export function hasScope(scopes: string[], needed: string): boolean {
  return scopes.includes(needed) || (needed.startsWith("read_") && scopes.includes(`write_${needed.slice(5)}`));
}
