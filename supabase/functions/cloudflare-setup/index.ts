import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { getSecrets } from "../_shared/secrets.ts";
import { cf, cfError, emailToken, ensureInboundRule, INBOUND_WORKER } from "../_shared/cloudflare.ts";
import { safeEqual } from "../_shared/sign.ts";

// Super admin only: installs inbound customer e-mail end to end with the
// Cloudflare token saved in /super-admin/keys —
//  1. uploads the Email Worker (same code as cloudflare/email-worker/worker.js)
//     with INBOUND_EMAIL_SECRET as a secret binding;
//  2. turns on Email Routing for INBOUND_EMAIL_DOMAIN (a subdomain, so the
//     apex mailboxes are untouched);
//  3. creates one routing rule per Pro/Enterprise workspace address.
// Safe to run again: every step is idempotent.

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, content-type, x-client-info, apikey", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });

const WORKER_JS = "// Atlas inbound e-mail -> Supabase edge function `email-inbound`.\n// Installed automatically by the `cloudflare-setup` edge function\n// (/super-admin/keys -> \"Install inbound e-mail\"), which uploads this code\n// with INBOUND_EMAIL_SECRET as a secret and adds one Email Routing rule\n// per workspace address (<slug>@INBOUND_EMAIL_DOMAIN -> this Worker).\nexport default {\n  async email(message, env) {\n    const raw = new Uint8Array(await new Response(message.raw).arrayBuffer());\n    if (raw.byteLength > 10 * 1024 * 1024) {\n      message.setReject(\"Message too large\");\n      return;\n    }\n    let bin = \"\";\n    for (let i = 0; i < raw.length; i += 0x8000) bin += String.fromCharCode(...raw.subarray(i, i + 0x8000));\n    const res = await fetch(env.ATLAS_INBOUND_URL, {\n      method: \"POST\",\n      headers: { \"Content-Type\": \"application/json\", \"x-atlas-inbound-secret\": env.INBOUND_EMAIL_SECRET },\n      body: JSON.stringify({ from: message.from, to: message.to, raw: btoa(bin) }),\n    });\n    if (res.status === 404) message.setReject(\"Unknown mailbox\");\n    else if (!res.ok) throw new Error(`Atlas answered ${res.status}`); // Cloudflare retries / bounces\n  },\n};\n";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const url = Deno.env.get("SUPABASE_URL")!;
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  // Super admin session, or the platform cron secret (server-side runs; it never leaves the database).
  const bearer = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const { data: cronSecret } = await admin.rpc("get_cron_secret");
  if (!(cronSecret && safeEqual(String(cronSecret), bearer))) {
    const user = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: req.headers.get("Authorization") || "" } } });
    const { data: u } = await user.auth.getUser();
    if (!u.user) return json({ ok: false, msg: "Not signed in" }, 401);
    const { data: isAdmin } = await user.rpc("is_super_admin", { check_user_id: u.user.id });
    if (!isAdmin) return json({ ok: false, msg: "Super admin only" }, 403);
  }

  const k = await getSecrets(["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_EMAIL_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_ZONE_ID", "INBOUND_EMAIL_DOMAIN", "INBOUND_EMAIL_SECRET"], { fresh: true });
  if (!k.CLOUDFLARE_API_TOKEN || !k.CLOUDFLARE_ACCOUNT_ID || !k.CLOUDFLARE_ZONE_ID || !k.INBOUND_EMAIL_DOMAIN || !k.INBOUND_EMAIL_SECRET) {
    return json({ ok: false, msg: "Missing Cloudflare keys or inbound e-mail domain/secret in /super-admin/keys." });
  }
  const steps: { step: string; ok: boolean; msg: string }[] = [];
  const t = k.CLOUDFLARE_API_TOKEN;

  // 1. Worker
  const form = new FormData();
  form.append("metadata", new Blob([JSON.stringify({
    main_module: "worker.js", compatibility_date: "2026-11-01",
    bindings: [
      { type: "plain_text", name: "ATLAS_INBOUND_URL", text: `${url}/functions/v1/email-inbound` },
      { type: "secret_text", name: "INBOUND_EMAIL_SECRET", text: k.INBOUND_EMAIL_SECRET },
    ],
  })], { type: "application/json" }));
  form.append("worker.js", new Blob([WORKER_JS], { type: "application/javascript+module" }), "worker.js");
  const workerPath = `/accounts/${k.CLOUDFLARE_ACCOUNT_ID}/workers/scripts/${INBOUND_WORKER}`;
  let up = await cf(t, workerPath, { method: "PUT", body: form });
  // Either token may carry "Workers Scripts: Edit" — try the e-mail token too.
  if (!up.success && emailToken(k) !== t) up = await cf(emailToken(k), workerPath, { method: "PUT", body: form });
  steps.push({ step: "worker", ok: Boolean(up.success), msg: up.success ? `${INBOUND_WORKER} deployed` : `${cfError(up)} (token needs Workers Scripts: Edit)` });

  // 2. Email Routing on the subdomain. Preferred: the Email Routing DNS endpoint (needs "Zone Settings:
  // Edit"). Without it, the same records Cloudflare would add are created through the DNS API — on the
  // subdomain only: the apex MX / catch-all (liafrik.com mailboxes) is never touched.
  let dns = await cf(emailToken(k), `/zones/${k.CLOUDFLARE_ZONE_ID}/email/routing/dns`, { method: "POST", body: JSON.stringify({ name: k.INBOUND_EMAIL_DOMAIN }) });
  if (!dns.success && emailToken(k) !== t) dns = await cf(t, `/zones/${k.CLOUDFLARE_ZONE_ID}/email/routing/dns`, { method: "POST", body: JSON.stringify({ name: k.INBOUND_EMAIL_DOMAIN }) });
  const already = /already|exist/i.test(cfError(dns));
  if (dns.success || already) steps.push({ step: "routing", ok: true, msg: `Email Routing on for ${k.INBOUND_EMAIL_DOMAIN}` });
  else {
    const sub = String(k.INBOUND_EMAIL_DOMAIN).toLowerCase();
    const zone = await cf(t, `/zones/${k.CLOUDFLARE_ZONE_ID}`);
    const apex = String(zone?.result?.name || "").toLowerCase();
    if (!apex || sub === apex || !sub.endsWith(`.${apex}`)) {
      steps.push({ step: "routing", ok: false, msg: `Refused: ${sub} must be a subdomain of ${apex || "the zone"} (the apex mail setup is never changed).` });
    } else {
      const wanted = [
        { type: "MX", name: sub, content: "route1.mx.cloudflare.net", priority: 13 },
        { type: "MX", name: sub, content: "route2.mx.cloudflare.net", priority: 86 },
        { type: "MX", name: sub, content: "route3.mx.cloudflare.net", priority: 24 },
        { type: "TXT", name: sub, content: "\"v=spf1 include:_spf.mx.cloudflare.net ~all\"" },
      ];
      const existing = await cf(t, `/zones/${k.CLOUDFLARE_ZONE_ID}/dns_records?name=${encodeURIComponent(sub)}&per_page=100`);
      // deno-lint-ignore no-explicit-any
      const have = (existing.result || []) as any[];
      const msgs: string[] = []; let ok = Boolean(existing.success);
      for (const w of wanted) {
        if (have.some((h) => h.type === w.type && String(h.content).replace(/"/g, "") === w.content.replace(/"/g, ""))) continue;
        const add = await cf(t, `/zones/${k.CLOUDFLARE_ZONE_ID}/dns_records`, { method: "POST", body: JSON.stringify({ ...w, ttl: 1, comment: "Atlas inbound e-mail (Cloudflare Email Routing)" }) });
        if (!add.success) { ok = false; msgs.push(`${w.type} ${w.content}: ${cfError(add)}`); }
      }
      steps.push({ step: "routing", ok, msg: ok ? `MX + SPF records for ${sub} in place (Email Routing endpoint not allowed: ${cfError(dns)})` : msgs.join("; ") });
    }
  }

  // 3. One rule per Pro/Enterprise workspace
  const { data: orgs } = await admin.from("organizations").select("slug").not("slug", "is", null).in("plan", ["pro", "enterprise"]);
  for (const o of orgs || []) {
    const r = await ensureInboundRule(k, o.slug as string);
    steps.push({ step: `rule ${o.slug}`, ok: r.ok, msg: r.ok ? r.msg : `${r.msg} (token needs Email Routing Rules: Edit)` });
  }
  if (!(orgs || []).length) steps.push({ step: "rules", ok: true, msg: "No workspace address yet: rules are created when an organization activates its address." });
  return json({ ok: steps.every((s) => s.ok), steps });
});
