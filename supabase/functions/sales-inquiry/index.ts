import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { getSecret } from "../_shared/secrets.ts";
import { sha256Hex } from "../_shared/sign.ts";

// Public "Contact sales" form (Enterprise plan, custom price). Called from
// the pricing page without an account, or from Billing by a signed-in user
// (the org is then attached). verify_jwt = false: anti-spam is a honeypot
// field, strict validation and at most 5 requests per IP per hour.
// The sales inbox is notified through Resend when the platform key is set.

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, x-client-info, apikey",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });
const SALES_INBOX = "sales@liafrik.com";
const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) : "");
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ ok: false }, 405);
  const b = await req.json().catch(() => ({})) as Record<string, unknown>;
  const lang = b.language === "en" ? "en" : "fr";
  const t = (f: string, e: string) => (lang === "fr" ? f : e);
  if (clean(b.website, 200)) return json({ ok: true }); // honeypot: bots fill every field

  const row = {
    full_name: clean(b.full_name, 120), company: clean(b.company, 160), email: clean(b.email, 200).toLowerCase(),
    phone: clean(b.phone, 40) || null, country: clean(b.country, 80) || null, team_size: clean(b.team_size, 40) || null,
    message: clean(b.message, 4000) || null, language: lang, source: clean(b.source, 40) || "pricing",
  };
  if (row.full_name.length < 2 || row.company.length < 2) return json({ ok: false, msg: t("Indiquez votre nom et votre entreprise.", "Enter your name and company.") }, 400);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(row.email)) return json({ ok: false, msg: t("Adresse e-mail invalide.", "Invalid e-mail address.") }, 400);

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const ip = (req.headers.get("cf-connecting-ip") || req.headers.get("x-forwarded-for") || "").split(",")[0].trim();
  const ipHash = ip ? await sha256Hex(`sales|${ip}`) : null;
  if (ipHash) {
    const { count } = await db.from("sales_inquiries").select("id", { count: "exact", head: true }).eq("ip_hash", ipHash).gte("created_at", new Date(Date.now() - 3600_000).toISOString());
    if ((count || 0) >= 5) return json({ ok: false, msg: t("Trop de demandes. Réessayez dans une heure ou écrivez à sales@liafrik.com.", "Too many requests. Try again in an hour or write to sales@liafrik.com.") }, 429);
  }

  // A signed-in caller: attach their organization.
  let orgId: string | null = null;
  let orgName = "";
  const auth = req.headers.get("Authorization") || "";
  if (auth.startsWith("Bearer ") && auth.split(".").length === 3) {
    const user = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } } });
    const { data: u } = await user.auth.getUser();
    if (u.user) {
      const { data: p } = await db.from("profiles").select("org_id, organizations(name)").eq("id", u.user.id).maybeSingle();
      orgId = (p?.org_id as string) || null;
      orgName = ((p as { organizations?: { name?: string } } | null)?.organizations?.name) || "";
    }
  }

  const { data: ins, error } = await db.from("sales_inquiries").insert({ ...row, org_id: orgId, ip_hash: ipHash }).select("id").single();
  if (error) return json({ ok: false, msg: t("Impossible d’enregistrer votre demande. Écrivez-nous à sales@liafrik.com.", "We couldn't save your request. Write to us at sales@liafrik.com.") }, 500);

  const key = await getSecret("RESEND_API_KEY");
  if (key) {
    const lines = [
      `Nom : ${row.full_name}`, `Entreprise : ${row.company}${orgName ? ` (espace Atlas : ${orgName})` : ""}`, `E-mail : ${row.email}`,
      row.phone ? `Téléphone : ${row.phone}` : "", row.country ? `Pays : ${row.country}` : "", row.team_size ? `Taille de l’équipe : ${row.team_size}` : "",
      `Langue : ${lang}`, "", row.message || "(pas de message)", "", `Gérer : https://atlas.liafrik.com/super-admin/sales`,
    ].filter((l) => l !== "").join("\n");
    await fetch("https://api.resend.com/emails", {
      method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: "Atlas CRM <notifications@liafrik.com>", to: [SALES_INBOX], reply_to: row.email, subject: `Demande Enterprise : ${row.company}`, text: lines }),
    }).catch(() => null);
    await fetch("https://api.resend.com/emails", {
      method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: "Atlas CRM <notifications@liafrik.com>", to: [row.email], reply_to: SALES_INBOX,
        subject: t("Votre demande Atlas Enterprise", "Your Atlas Enterprise request"),
        html: t(
          `<p>Bonjour ${esc(row.full_name)},</p><p>Merci pour votre intérêt pour Atlas Enterprise. Notre équipe commerciale revient vers vous sous un jour ouvré pour comprendre vos besoins et vous proposer un tarif adapté à ${esc(row.company)}.</p><p>L’équipe Atlas</p>`,
          `<p>Hello ${esc(row.full_name)},</p><p>Thank you for your interest in Atlas Enterprise. Our sales team will get back to you within one business day to understand your needs and offer pricing tailored to ${esc(row.company)}.</p><p>The Atlas team</p>`,
        ),
      }),
    }).catch(() => null);
  }
  return json({ ok: true, id: ins.id });
});
