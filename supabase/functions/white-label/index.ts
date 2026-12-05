import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { getSecrets } from "../_shared/secrets.ts";
import { cf, cfError } from "../_shared/cloudflare.ts";

// White label for Enterprise workspaces (owner/admin):
//  - branding: name, colour, favicon, support e-mail, hide platform mentions
//  - own domain (crm.theircompany.com): added as a custom domain of the
//    Cloudflare Pages project; the customer creates one CNAME at their DNS
//    host, Cloudflare validates it and issues the certificate.
//  - own e-mail domain: created in Resend (platform account); the customer
//    adds the SPF/DKIM records Resend returns, then e-mails sent from Atlas
//    go out as <from_local>@<their domain>, with no Liafrik mention.
// Actions: get, save_branding, set_domain, check_domain, remove_domain,
// set_email_domain, verify_email_domain, remove_email_domain.

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, x-client-info, apikey",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });
const HOST_RE = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

type Rec = { type: string; name: string; value: string; priority?: number | null; status?: string; purpose?: string };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  const fr = body.lang !== "en";
  const t = (f: string, e: string) => (fr ? f : e);
  const url = Deno.env.get("SUPABASE_URL")!;
  const user = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: req.headers.get("Authorization") || "" } } });
  const { data: u } = await user.auth.getUser();
  if (!u.user) return json({ ok: false, msg: t("Non connecté", "Not signed in") }, 401);
  const db = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const { data: me } = await db.from("profiles").select("org_id, role").eq("id", u.user.id).maybeSingle();
  if (!me?.org_id) return json({ ok: false, msg: t("Aucune organisation", "No organization") }, 403);
  const orgId = me.org_id as string;
  const action = String(body.action || "get");

  const { data: org } = await db.from("organizations").select("plan, name").eq("id", orgId).maybeSingle();
  const { data: wlRow } = await db.from("org_white_label").select("*").eq("org_id", orgId).maybeSingle();
  const wl = (wlRow || null) as Record<string, unknown> | null;
  // Platform staff (super admins, billing-exempt staff) get every feature in the
  // app, so the white-label actions must accept them too, like the UI does.
  const [{ data: sa }, { data: ex }] = await Promise.all([
    db.rpc("is_super_admin", { check_user_id: u.user.id }),
    db.rpc("is_platform_exempt", { check_user_id: u.user.id }),
  ]);
  const staff = sa === true || ex === true;
  if (action === "get") return json({ ok: true, enterprise: org?.plan === "enterprise" || staff, settings: wl });

  if (!["owner", "admin"].includes(me.role) && !staff) return json({ ok: false, msg: t("Réservé au propriétaire et aux admins.", "Only an owner or admin can do this.") }, 403);
  if (org?.plan !== "enterprise" && !staff) return json({ ok: false, msg: t("La marque blanche fait partie du plan Enterprise. Contactez notre équipe commerciale.", "White label is part of the Enterprise plan. Contact our sales team.") }, 402);

  const save = async (patch: Record<string, unknown>) => {
    const { data, error } = await db.from("org_white_label").upsert({ org_id: orgId, ...(wl || {}), ...patch, updated_at: new Date().toISOString() }).select("*").single();
    if (error) throw new Error(error.message);
    return data;
  };

  try {
    if (action === "save_branding") {
      const s = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
      const color = s(body.brand_color, 7);
      if (color && !/^#[0-9a-fA-F]{6}$/.test(color)) return json({ ok: false, msg: t("Couleur invalide (format #RRGGBB).", "Invalid colour (#RRGGBB).") }, 400);
      const local = (s(body.from_local, 41) || "hello").toLowerCase();
      if (!/^[a-z0-9][a-z0-9._-]{0,40}$/.test(local)) return json({ ok: false, msg: t("Adresse d’expédition invalide (lettres, chiffres, . _ -).", "Invalid sender name (letters, digits, . _ -).") }, 400);
      const fav = s(body.favicon_url, 500);
      if (fav && !/^https:\/\//.test(fav)) return json({ ok: false, msg: t("L’icône doit être une adresse https://.", "The icon must be an https:// address.") }, 400);
      const data = await save({
        brand_name: s(body.brand_name, 60), brand_color: color, favicon_url: fav,
        support_email: s(body.support_email, 200), reply_to: s(body.reply_to, 200),
        from_name: s(body.from_name, 80), from_local: local,
        hide_platform_branding: body.hide_platform_branding !== false,
      });
      return json({ ok: true, settings: data, msg: t("Personnalisation enregistrée.", "Branding saved.") });
    }

    if (action === "set_domain" || action === "check_domain" || action === "remove_domain") {
      const k = await getSecrets(["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_PAGES_PROJECT", "TENANT_ROOT_DOMAIN"]);
      const ready = k.CLOUDFLARE_API_TOKEN && k.CLOUDFLARE_ACCOUNT_ID && k.CLOUDFLARE_PAGES_PROJECT;
      const base = `/accounts/${k.CLOUDFLARE_ACCOUNT_ID}/pages/projects/${k.CLOUDFLARE_PAGES_PROJECT}/domains`;
      const target = `${k.CLOUDFLARE_PAGES_PROJECT || "atlas-237"}.pages.dev`;

      if (action === "remove_domain") {
        const host = wl?.custom_domain as string | undefined;
        if (host && ready) await cf(k.CLOUDFLARE_API_TOKEN!, `${base}/${host}`, { method: "DELETE" });
        const data = await save({ custom_domain: null, domain_status: "none", domain_records: [], domain_checked_at: null });
        return json({ ok: true, settings: data, msg: t("Domaine retiré.", "Domain removed.") });
      }

      let host = action === "set_domain" ? String(body.domain || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/\.$/, "") : String(wl?.custom_domain || "");
      if (!host) return json({ ok: false, msg: t("Indiquez un domaine.", "Enter a domain.") }, 400);
      if (!HOST_RE.test(host)) return json({ ok: false, msg: t("Domaine invalide. Exemple : crm.votreentreprise.com", "Invalid domain. Example: crm.yourcompany.com") }, 400);
      const root = (k.TENANT_ROOT_DOMAIN || "liafrik.com").toLowerCase();
      if (host === root || host.endsWith(`.${root}`) || host.endsWith(".pages.dev") || host.endsWith(".supabase.co")) {
        return json({ ok: false, msg: t("Utilisez un domaine qui vous appartient.", "Use a domain you own.") }, 400);
      }
      if (host.split(".").length < 3) {
        return json({ ok: false, msg: t("Utilisez un sous-domaine, par exemple crm.votreentreprise.com (un domaine racine ne peut pas pointer en CNAME chez la plupart des hébergeurs DNS).", "Use a subdomain, e.g. crm.yourcompany.com (most DNS hosts can't point a root domain with a CNAME).") }, 400);
      }
      const { data: taken } = await db.from("org_white_label").select("org_id").eq("custom_domain", host).neq("org_id", orgId).maybeSingle();
      if (taken) return json({ ok: false, msg: t("Ce domaine est déjà utilisé par un autre espace.", "This domain is already used by another workspace.") }, 409);

      const records: Rec[] = [{ type: "CNAME", name: host, value: target, purpose: "app" }];
      if (!ready) {
        const data = await save({ custom_domain: host, domain_status: "pending", domain_records: records, domain_checked_at: new Date().toISOString() });
        return json({ ok: true, settings: data, msg: t("Domaine enregistré. Ajoutez l’enregistrement CNAME ci-dessous ; l’activation se termine dès que la plateforme a finalisé sa configuration Cloudflare.", "Domain saved. Add the CNAME record below; activation completes once the platform has finished its Cloudflare setup.") });
      }
      if (action === "set_domain" && wl?.custom_domain && wl.custom_domain !== host) {
        await cf(k.CLOUDFLARE_API_TOKEN!, `${base}/${wl.custom_domain}`, { method: "DELETE" });
      }
      let dom = await cf(k.CLOUDFLARE_API_TOKEN!, `${base}/${host}`);
      if (!dom.success) {
        const add = await cf(k.CLOUDFLARE_API_TOKEN!, base, { method: "POST", body: JSON.stringify({ name: host }) });
        if (!add.success) return json({ ok: false, msg: `Cloudflare: ${cfError(add)}` }, 400);
        dom = add;
      }
      const r = dom.result || {};
      const v = r.validation_data || {};
      if (v.method === "txt" && v.txt_name && v.txt_value) records.push({ type: "TXT", name: v.txt_name, value: v.txt_value, purpose: "validation" });
      const status = r.status === "active" ? "active" : ["error", "blocked", "deactivated"].includes(r.status) ? "error" : "pending";
      const data = await save({ custom_domain: host, domain_status: status, domain_records: records, domain_checked_at: new Date().toISOString() });
      const err = v.error_message || r.verification_data?.error_message;
      return json({
        ok: true, settings: data,
        msg: status === "active" ? t(`https://${host} est en ligne avec votre marque.`, `https://${host} is live with your brand.`)
          : status === "error" ? t(`Cloudflare signale un problème : ${err || r.status}`, `Cloudflare reports a problem: ${err || r.status}`)
          : t("En attente : ajoutez l’enregistrement DNS ci-dessous chez votre hébergeur, puis revérifiez (quelques minutes à quelques heures).", "Waiting: add the DNS record below at your DNS host, then check again (minutes to a few hours)."),
      });
    }

    if (action === "set_email_domain" || action === "verify_email_domain" || action === "remove_email_domain") {
      const { RESEND_API_KEY: key } = await getSecrets(["RESEND_API_KEY"]);
      if (!key) return json({ ok: false, msg: t("L’envoi d’e-mails de la plateforme n’est pas encore configuré (clé Resend). Réessayez plus tard.", "Platform e-mail sending isn't configured yet (Resend key). Try again later.") }, 503);
      const resend = async (path: string, init: RequestInit = {}) => {
        const r = await fetch(`https://api.resend.com${path}`, { ...init, headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" } });
        return { ok: r.ok, status: r.status, body: await r.json().catch(() => ({})) as Record<string, unknown> };
      };
      const mapRecords = (recs: unknown): Rec[] => (Array.isArray(recs) ? recs : []).map((x: Record<string, unknown>) => ({
        type: String(x.type), name: String(x.name), value: String(x.value), priority: (x.priority as number) ?? null, status: String(x.status || ""), purpose: String(x.record || ""),
      }));
      const mapStatus = (s: unknown) => s === "verified" ? "verified" : s === "failed" ? "failed" : "pending";

      if (action === "remove_email_domain") {
        if (wl?.email_provider_id) await resend(`/domains/${wl.email_provider_id}`, { method: "DELETE" });
        const data = await save({ email_domain: null, email_provider_id: null, email_status: "none", email_records: [], email_checked_at: null });
        return json({ ok: true, settings: data, msg: t("Domaine d’envoi retiré. Les e-mails repartent depuis l’adresse par défaut.", "Sending domain removed. E-mails use the default address again.") });
      }

      if (action === "set_email_domain") {
        const host = String(body.domain || "").trim().toLowerCase().replace(/^@/, "").replace(/\.$/, "");
        if (!HOST_RE.test(host)) return json({ ok: false, msg: t("Domaine invalide. Exemple : votreentreprise.com ou mail.votreentreprise.com", "Invalid domain. Example: yourcompany.com or mail.yourcompany.com") }, 400);
        if (/(^|\.)liafrik\.com$/.test(host)) return json({ ok: false, msg: t("Utilisez un domaine qui vous appartient.", "Use a domain you own.") }, 400);
        const { data: taken } = await db.from("org_white_label").select("org_id").eq("email_domain", host).neq("org_id", orgId).maybeSingle();
        if (taken) return json({ ok: false, msg: t("Ce domaine d’envoi est déjà utilisé par un autre espace.", "This sending domain is already used by another workspace.") }, 409);
        if (wl?.email_provider_id && wl.email_domain !== host) await resend(`/domains/${wl.email_provider_id}`, { method: "DELETE" });
        let created = await resend("/domains", { method: "POST", body: JSON.stringify({ name: host }) });
        if (!created.ok && created.status === 409 || (!created.ok && /already/i.test(String(created.body.message || "")))) {
          // Already in the platform account (e.g. re-added): find it.
          const list = await resend("/domains");
          const found = ((list.body.data as Record<string, unknown>[]) || []).find((d) => d.name === host);
          if (found) created = await resend(`/domains/${found.id}`);
        }
        if (!created.ok || !created.body.id) return json({ ok: false, msg: `Resend: ${String(created.body.message || created.status)}` }, 400);
        const data = await save({
          email_domain: host, email_provider_id: String(created.body.id), email_status: mapStatus(created.body.status),
          email_records: mapRecords(created.body.records), email_checked_at: new Date().toISOString(),
        });
        return json({ ok: true, settings: data, msg: t("Ajoutez ces enregistrements DNS chez votre hébergeur, puis cliquez sur « Vérifier ».", "Add these DNS records at your DNS host, then click “Verify”.") });
      }

      // verify
      if (!wl?.email_provider_id) return json({ ok: false, msg: t("Ajoutez d’abord un domaine d’envoi.", "Add a sending domain first.") }, 400);
      await resend(`/domains/${wl.email_provider_id}/verify`, { method: "POST" });
      const got = await resend(`/domains/${wl.email_provider_id}`);
      if (!got.ok) return json({ ok: false, msg: `Resend: ${String(got.body.message || got.status)}` }, 400);
      const status = mapStatus(got.body.status);
      const data = await save({ email_status: status, email_records: mapRecords(got.body.records), email_checked_at: new Date().toISOString() });
      return json({
        ok: true, settings: data,
        msg: status === "verified" ? t(`Domaine vérifié : vos e-mails partent désormais de @${wl.email_domain}.`, `Domain verified: your e-mails now go out from @${wl.email_domain}.`)
          : status === "failed" ? t("La vérification a échoué : vérifiez chaque enregistrement (valeur exacte, pas d’espace, pas de guillemets en trop).", "Verification failed: check each record (exact value, no spaces, no extra quotes).")
          : t("Vérification en cours. Les DNS peuvent mettre jusqu’à quelques heures à se propager ; revenez vérifier.", "Verification in progress. DNS can take up to a few hours to propagate; check again later."),
      });
    }
  } catch (e) {
    return json({ ok: false, msg: e instanceof Error ? e.message : String(e) }, 500);
  }

  return json({ ok: false, msg: `Unknown action: ${action}` }, 400);
});
