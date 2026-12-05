import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "jsr:@supabase/supabase-js@2";
import {
  normalizeShop, requestClientCredentialsToken, shopifyGraphql, logShopify, hasScope, SCOPE_NEEDS,
  SHOPIFY_API_VERSION, type ShopifyIntegration, type GqlResult,
} from "../_shared/shopify.ts";

// Shopify connection for an organization (owner/admin only), server side:
//   connect  { mode: "client_credentials", shop, client_id, client_secret }
//            { mode: "static", shop, access_token }          (older custom apps)
//   status   → connection, token expiry, granted scopes, what can sync, recent log
//   test     → renews the token if needed and reads the shop
//   sync     { resources?: ["customers","orders","products","inventory"] }
//   disconnect
// Secrets go to integration_secrets (no browser access); integrations.config
// only keeps non-secret facts (store, mode, client id, scopes, expiry).

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, x-client-info, apikey",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });

const SHOP_QUERY = `query AtlasShop { shop { name myshopifyDomain currencyCode } currentAppInstallation { accessScopes { handle } } }`;
type ShopInfo = { shop: { name: string; myshopifyDomain: string; currencyCode: string }; currentAppInstallation: { accessScopes: { handle: string }[] } | null };

const PAGE = 100;
const MAX_PAGES = 10; // up to 1 000 records per resource per run; the next run continues from updated_at

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ ok: false, msg: "POST only" }, 405);
  const url = Deno.env.get("SUPABASE_URL")!;
  const user = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: req.headers.get("Authorization") || "" } } });
  const { data: u } = await user.auth.getUser();
  if (!u.user) return json({ ok: false, msg: "Not signed in" }, 401);
  const db = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const { data: me } = await db.from("profiles").select("org_id, role").eq("id", u.user.id).maybeSingle();
  if (!me?.org_id) return json({ ok: false, msg: "No organization" }, 403);
  const orgId = me.org_id as string;
  const isAdmin = ["owner", "admin"].includes(me.role);

  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  const action = String(body.action || "status");

  const { data: integRow } = await db.from("integrations").select("id, org_id, config, status, error, last_sync_at, connected_at").eq("org_id", orgId).eq("provider", "shopify").maybeSingle();
  const integ = integRow as (ShopifyIntegration & { status: string; error: string | null; last_sync_at: string | null; connected_at: string | null }) | null;

  if (action === "status") {
    const { data: logs } = await db.from("integration_logs").select("event, ok, message, created_at").eq("org_id", orgId).eq("provider", "shopify").order("created_at", { ascending: false }).limit(10);
    if (!integ) return json({ ok: true, connected: false, logs: logs || [] });
    const scopes = (integ.config.scopes as string[]) || [];
    return json({
      ok: true, connected: integ.status === "connected", shop: integ.config.shop_domain, shop_name: integ.config.shop_name ?? null,
      mode: integ.config.auth_mode || "static", client_id: integ.config.client_id ?? null,
      token_expires_at: integ.config.token_expires_at ?? null, scopes, error: integ.error, last_sync_at: integ.last_sync_at,
      sync_counts: integ.config.sync_counts ?? null, api_version: SHOPIFY_API_VERSION,
      capabilities: Object.fromEntries(Object.entries(SCOPE_NEEDS).map(([k, need]) => [k, need.every((s) => hasScope(scopes, s))])),
      logs: logs || [],
    });
  }

  if (!isAdmin) return json({ ok: false, msg: "Only an owner or admin can manage the Shopify connection." }, 403);

  if (action === "connect") {
    const shop = normalizeShop(String(body.shop || ""));
    if (!shop) return json({ ok: false, msg: "Enter the store's address, for example mystore.myshopify.com." }, 400);
    const mode = body.mode === "static" ? "static" : "client_credentials";
    let token = "";
    let expiresAt: string | null = null;
    let scopeList: string[] = [];
    const secret: Record<string, string> = {};
    let clientId: string | null = null;

    if (mode === "client_credentials") {
      clientId = String(body.client_id || "").trim();
      const clientSecret = String(body.client_secret || "").trim();
      if (!/^[A-Za-z0-9_-]{16,128}$/.test(clientId)) return json({ ok: false, msg: "The Client ID looks wrong. Copy it from your app's Settings in the Shopify Dev Dashboard." }, 400);
      if (clientSecret.length < 16 || clientSecret.length > 256) return json({ ok: false, msg: "The Client secret looks wrong. Copy it from your app's Settings in the Shopify Dev Dashboard." }, 400);
      const r = await requestClientCredentialsToken(shop, clientId, clientSecret);
      if (!r.ok) { await logShopify(db, orgId, "connect", false, r.msg); return json({ ok: false, msg: r.msg }, 400); }
      token = r.token;
      expiresAt = new Date(Date.now() + r.expiresIn * 1000).toISOString();
      scopeList = r.scope.split(",").map((s) => s.trim()).filter(Boolean);
      secret.client_secret = clientSecret;
    } else {
      token = String(body.access_token || "").trim();
      if (!/^shp(at|ca|ss)_[A-Za-z0-9]{20,}$/.test(token)) return json({ ok: false, msg: "This doesn't look like a Shopify Admin API token (it starts with shpat_)." }, 400);
    }

    // Prove the token works and read the scopes the store really granted.
    const probe = await fetch(`https://${shop}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, {
      method: "POST", headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token }, body: JSON.stringify({ query: SHOP_QUERY }),
    }).catch(() => null);
    const pj = probe ? await probe.json().catch(() => null) as { data?: ShopInfo; errors?: unknown } | null : null;
    if (!probe || !probe.ok || !pj?.data?.shop) {
      const msg = probe?.status === 401 ? "Shopify rejected this access token for that store." : `Could not read the store (HTTP ${probe?.status ?? "—"}).`;
      await logShopify(db, orgId, "connect", false, msg);
      return json({ ok: false, msg }, 400);
    }
    const granted = (pj.data.currentAppInstallation?.accessScopes || []).map((s) => s.handle);
    if (granted.length) scopeList = granted;

    const config = {
      shop_domain: shop, shop_name: pj.data.shop.name, shop_currency: pj.data.shop.currencyCode,
      auth_mode: mode, client_id: clientId, scopes: scopeList, token_expires_at: expiresAt,
      api_version: SHOPIFY_API_VERSION, verified: true, key_prefix: mode === "static" ? token.slice(0, 6) : null,
    };
    let integrationId = integ?.id;
    if (integrationId) {
      const { error } = await db.from("integrations").update({ config, status: "connected", error: null, connected_at: new Date().toISOString(), category: "E-commerce" }).eq("id", integrationId).eq("org_id", orgId);
      if (error) return json({ ok: false, msg: error.message }, 400);
    } else {
      const { data: ins, error } = await db.from("integrations").insert({ org_id: orgId, provider: "shopify", category: "E-commerce", status: "connected", connected_at: new Date().toISOString(), config }).select("id").single();
      if (error) return json({ ok: false, msg: error.message }, 400);
      integrationId = ins.id;
    }
    const { error: se } = await db.from("integration_secrets").upsert({
      integration_id: integrationId, org_id: orgId, provider: "shopify", secret, access_token: token, token_expires_at: expiresAt, updated_at: new Date().toISOString(),
    });
    if (se) return json({ ok: false, msg: se.message }, 400);
    await logShopify(db, orgId, "connect", true, `${mode === "client_credentials" ? "Client credentials" : "Static token"} · ${shop} · scopes: ${scopeList.join(", ") || "none reported"}`);
    const missing = ["read_customers", "read_orders", "read_products", "read_inventory"].filter((s) => !hasScope(scopeList, s));
    return json({ ok: true, shop, shop_name: pj.data.shop.name, scopes: scopeList, missing_scopes: missing, token_expires_at: expiresAt });
  }

  if (!integ) return json({ ok: false, msg: "Shopify is not connected." }, 400);

  if (action === "disconnect") {
    await db.from("integrations").delete().eq("id", integ.id).eq("org_id", orgId); // integration_secrets cascades
    await logShopify(db, orgId, "disconnect", true);
    return json({ ok: true });
  }

  if (action === "test") {
    const r = await shopifyGraphql<ShopInfo>(db, integ, SHOP_QUERY);
    if (!r.ok) { await logShopify(db, orgId, "test", false, r.msg); return json({ ok: false, msg: r.msg }); }
    const scopes = (r.data.currentAppInstallation?.accessScopes || []).map((s) => s.handle);
    const { data: cur } = await db.from("integrations").select("config").eq("id", integ.id).single();
    await db.from("integrations").update({ error: null, config: { ...(cur?.config || {}), scopes, shop_name: r.data.shop.name } }).eq("id", integ.id).eq("org_id", orgId);
    await logShopify(db, orgId, "test", true, `${r.data.shop.name} reachable`);
    return json({ ok: true, shop_name: r.data.shop.name, scopes });
  }

  if (action === "sync") {
    const { data: fresh } = await db.from("integrations").select("id, org_id, config, last_sync_at").eq("id", integ.id).single();
    const current = fresh as ShopifyIntegration & { last_sync_at: string | null };
    const scopes = (current.config.scopes as string[]) || [];
    const wanted = (Array.isArray(body.resources) ? body.resources : ["customers", "products", "inventory", "orders"]).map(String);
    const since = body.full ? null : current.last_sync_at;
    const counts: Record<string, number | string> = {};
    const started = new Date().toISOString();
    try {
      if (wanted.includes("customers")) counts.customers = hasScope(scopes, "read_customers") ? await syncCustomers(db, current, since) : "missing read_customers";
      if (wanted.includes("products") || wanted.includes("inventory")) {
        counts.products = hasScope(scopes, "read_products") ? await syncProducts(db, current, since, hasScope(scopes, "read_inventory")) : "missing read_products";
        if (wanted.includes("inventory")) counts.inventory = hasScope(scopes, "read_inventory") ? "updated with products" : "missing read_inventory";
      }
      if (wanted.includes("orders")) counts.orders = hasScope(scopes, "read_orders") ? await syncOrders(db, current, since) : "missing read_orders";
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await logShopify(db, orgId, "sync", false, msg);
      await db.from("integrations").update({ error: msg }).eq("id", integ.id).eq("org_id", orgId);
      return json({ ok: false, msg, counts });
    }
    const { data: cur } = await db.from("integrations").select("config").eq("id", integ.id).single();
    await db.from("integrations").update({ last_sync_at: started, error: null, config: { ...(cur?.config || {}), sync_counts: counts } }).eq("id", integ.id).eq("org_id", orgId);
    await logShopify(db, orgId, "sync", true, Object.entries(counts).map(([k, v]) => `${k}: ${v}`).join(" · "));
    return json({ ok: true, counts });
  }

  return json({ ok: false, msg: `Unknown action: ${action}` }, 400);
});

/* ───────────────────────── sync helpers ───────────────────────── */

const sinceFilter = (since: string | null) => (since ? `updated_at:>'${new Date(new Date(since).getTime() - 60_000).toISOString()}'` : null);

async function paginate<N>(db: SupabaseClient, integ: ShopifyIntegration, query: string, root: string, filter: string | null, onPage: (nodes: N[]) => Promise<void>): Promise<number> {
  let after: string | null = null;
  let total = 0;
  for (let i = 0; i < MAX_PAGES; i++) {
    type Conn = { nodes: N[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
    const r: GqlResult<Record<string, Conn>> = await shopifyGraphql<Record<string, Conn>>(db, integ, query, { first: PAGE, after, query: filter });
    if (!r.ok) throw new Error(r.msg);
    const conn: Conn = r.data[root];
    await onPage(conn.nodes);
    total += conn.nodes.length;
    if (!conn.pageInfo.hasNextPage) break;
    after = conn.pageInfo.endCursor;
  }
  return total;
}

async function existingByExternal(db: SupabaseClient, table: string, orgId: string, ids: string[]): Promise<Map<string, string>> {
  const m = new Map<string, string>();
  if (!ids.length) return m;
  const { data } = await db.from(table).select("id, external_id").eq("org_id", orgId).eq("external_source", "shopify").in("external_id", ids);
  for (const r of data || []) m.set(r.external_id as string, r.id as string);
  return m;
}

type ShopCustomer = {
  id: string; firstName: string | null; lastName: string | null; numberOfOrders: string;
  defaultEmailAddress: { emailAddress: string } | null; defaultPhoneNumber: { phoneNumber: string } | null;
  amountSpent: { amount: string; currencyCode: string } | null; tags: string[];
  defaultAddress: { city: string | null; country: string | null } | null;
};

async function syncCustomers(db: SupabaseClient, integ: ShopifyIntegration, since: string | null): Promise<number> {
  const q = `query AtlasCustomers($first: Int!, $after: String, $query: String) {
    customers(first: $first, after: $after, query: $query, sortKey: UPDATED_AT) {
      pageInfo { hasNextPage endCursor }
      nodes { id firstName lastName numberOfOrders tags
        defaultEmailAddress { emailAddress } defaultPhoneNumber { phoneNumber }
        amountSpent { amount currencyCode } defaultAddress { city country } }
    }
  }`;
  return await paginate<ShopCustomer>(db, integ, q, "customers", sinceFilter(since), async (nodes) => {
    const known = await existingByExternal(db, "contacts", integ.org_id, nodes.map((n) => n.id));
    // Link to an existing contact with the same e-mail instead of duplicating it.
    const emails = nodes.filter((n) => !known.has(n.id) && n.defaultEmailAddress?.emailAddress).map((n) => n.defaultEmailAddress!.emailAddress.toLowerCase());
    const byEmail = new Map<string, string>();
    if (emails.length) {
      const { data } = await db.from("contacts").select("id, email").eq("org_id", integ.org_id).is("external_id", null).in("email", emails);
      for (const r of data || []) if (r.email) byEmail.set(String(r.email).toLowerCase(), r.id as string);
    }
    for (const n of nodes) {
      const email = n.defaultEmailAddress?.emailAddress?.toLowerCase() || null;
      const row = {
        first_name: n.firstName || email?.split("@")[0] || "Client", last_name: n.lastName || "",
        email, phone: n.defaultPhoneNumber?.phoneNumber || null,
        city: n.defaultAddress?.city || null, country: n.defaultAddress?.country || null,
        customer_value: n.amountSpent ? Number(n.amountSpent.amount) : null,
        external_source: "shopify", external_id: n.id,
      };
      const id = known.get(n.id) || (email ? byEmail.get(email) : undefined);
      if (id) await db.from("contacts").update(row).eq("id", id).eq("org_id", integ.org_id);
      else await db.from("contacts").insert({ ...row, org_id: integ.org_id, lead_source: "shopify", status: "active", tags: ["shopify", ...n.tags.slice(0, 5)] });
    }
  });
}

type ShopProduct = {
  id: string; title: string; status: string; productType: string; description: string; totalInventory?: number | null;
  variants: { nodes: { sku: string | null; price: string }[] };
};

async function syncProducts(db: SupabaseClient, integ: ShopifyIntegration, since: string | null, withInventory: boolean): Promise<number> {
  const q = `query AtlasProducts($first: Int!, $after: String, $query: String) {
    products(first: $first, after: $after, query: $query, sortKey: UPDATED_AT) {
      pageInfo { hasNextPage endCursor }
      nodes { id title status productType description(truncateAt: 1000)${withInventory ? " totalInventory" : ""}
        variants(first: 1) { nodes { sku price } } }
    }
  }`;
  const currency = String(integ.config.shop_currency || "USD");
  return await paginate<ShopProduct>(db, integ, q, "products", sinceFilter(since), async (nodes) => {
    const known = await existingByExternal(db, "products", integ.org_id, nodes.map((n) => n.id));
    for (const n of nodes) {
      const v = n.variants.nodes[0];
      const row: Record<string, unknown> = {
        name: n.title.slice(0, 200), sku: v?.sku || null, category: n.productType || null, type: "physical",
        description: n.description || null, price: v ? Number(v.price) : 0, currency,
        status: n.status === "ACTIVE" ? "active" : "inactive", external_source: "shopify", external_id: n.id,
      };
      if (withInventory && typeof n.totalInventory === "number") row.stock = n.totalInventory;
      const id = known.get(n.id);
      if (id) await db.from("products").update(row).eq("id", id).eq("org_id", integ.org_id);
      else await db.from("products").insert({ ...row, org_id: integ.org_id });
    }
  });
}

type Money = { shopMoney: { amount: string; currencyCode?: string } } | null;
type ShopOrder = {
  id: string; name: string; cancelledAt: string | null; displayFinancialStatus: string | null; displayFulfillmentStatus: string;
  currencyCode: string; subtotalPriceSet: Money; totalDiscountsSet: Money; totalTaxSet: Money; totalPriceSet: Money;
  customer: { id: string } | null; note: string | null;
  lineItems: { nodes: { name: string; quantity: number; originalUnitPriceSet: Money; product: { id: string } | null }[] };
};

const orderStatus = (o: ShopOrder) => o.cancelledAt ? "cancelled"
  : o.displayFulfillmentStatus === "FULFILLED" ? "delivered"
  : ["PARTIALLY_FULFILLED", "IN_PROGRESS"].includes(o.displayFulfillmentStatus) ? "processing"
  : o.displayFulfillmentStatus === "ON_HOLD" ? "pending" : "pending";
const paymentStatus = (s: string | null) => s === "PAID" ? "paid" : s === "PARTIALLY_PAID" || s === "PARTIALLY_REFUNDED" ? "partial" : s === "REFUNDED" ? "refunded" : "unpaid";
const amt = (m: Money) => (m ? Number(m.shopMoney.amount) : 0);

async function syncOrders(db: SupabaseClient, integ: ShopifyIntegration, since: string | null): Promise<number> {
  const q = `query AtlasOrders($first: Int!, $after: String, $query: String) {
    orders(first: $first, after: $after, query: $query, sortKey: UPDATED_AT) {
      pageInfo { hasNextPage endCursor }
      nodes { id name cancelledAt displayFinancialStatus displayFulfillmentStatus currencyCode note
        subtotalPriceSet { shopMoney { amount } } totalDiscountsSet { shopMoney { amount } }
        totalTaxSet { shopMoney { amount } } totalPriceSet { shopMoney { amount currencyCode } }
        customer { id }
        lineItems(first: 50) { nodes { name quantity originalUnitPriceSet { shopMoney { amount } } product { id } } } }
    }
  }`;
  return await paginate<ShopOrder>(db, integ, q, "orders", sinceFilter(since), async (nodes) => {
    const known = await existingByExternal(db, "orders", integ.org_id, nodes.map((n) => n.id));
    const contacts = await existingByExternal(db, "contacts", integ.org_id, nodes.map((n) => n.customer?.id).filter(Boolean) as string[]);
    const products = await existingByExternal(db, "products", integ.org_id, nodes.flatMap((n) => n.lineItems.nodes.map((l) => l.product?.id)).filter(Boolean) as string[]);
    for (const n of nodes) {
      const row = {
        order_number: `Shopify ${n.name}`.slice(0, 60), status: orderStatus(n), payment_status: paymentStatus(n.displayFinancialStatus),
        fulfillment_status: n.displayFulfillmentStatus?.toLowerCase() || null,
        subtotal: amt(n.subtotalPriceSet), discount: amt(n.totalDiscountsSet), tax: amt(n.totalTaxSet), total: amt(n.totalPriceSet),
        currency: n.totalPriceSet?.shopMoney.currencyCode || n.currencyCode, notes: n.note || null,
        contact_id: n.customer ? contacts.get(n.customer.id) ?? null : null,
        external_source: "shopify", external_id: n.id,
      };
      let orderId = known.get(n.id);
      if (orderId) await db.from("orders").update(row).eq("id", orderId).eq("org_id", integ.org_id);
      else {
        const { data, error } = await db.from("orders").insert({ ...row, org_id: integ.org_id }).select("id").single();
        if (error) throw new Error(`orders: ${error.message}`);
        orderId = data.id;
      }
      await db.from("order_items").delete().eq("order_id", orderId).eq("org_id", integ.org_id);
      const items = n.lineItems.nodes.map((l) => ({
        org_id: integ.org_id, order_id: orderId, product_id: l.product ? products.get(l.product.id) ?? null : null,
        name: l.name.slice(0, 200), quantity: l.quantity, unit_price: amt(l.originalUnitPriceSet), total: amt(l.originalUnitPriceSet) * l.quantity,
      }));
      if (items.length) await db.from("order_items").insert(items);
    }
  });
}
