import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { hmacHex, safeEqual } from "../_shared/sign.ts";

// Meta WhatsApp Cloud API webhook (verify_jwt = false: Meta calls it).
//  GET  ?hub.mode=subscribe&hub.verify_token=…&hub.challenge=… → challenge when the
//       token belongs to one of the org numbers (whatsapp_numbers.verify_token).
//  POST X-Hub-Signature-256 = sha256=HMAC(app secret, raw body). Messages are only
//       stored for numbers whose app secret validates the signature: nothing is
//       accepted unsigned. Inbound messages open/refresh a conversation (24 h window
//       starts at last_inbound_at), statuses update the outbound messages.
type Row = Record<string, unknown>;
const txt = (s: string, status = 200) => new Response(s, { status, headers: { "Content-Type": "text/plain" } });

function preview(m: Row): { type: string; body: string; media: Row | null } {
  const type = String(m.type || "text");
  const pick = (k: string) => (m[k] || {}) as Row;
  if (type === "text") return { type, body: String(pick("text").body || ""), media: null };
  if (["image", "video", "document", "audio", "sticker"].includes(type)) {
    const o = pick(type);
    return { type, body: String(o.caption || o.filename || ""), media: { id: o.id ?? null, mime_type: o.mime_type ?? null, filename: o.filename ?? null } };
  }
  if (type === "button") return { type, body: String(pick("button").text || ""), media: null };
  if (type === "interactive") {
    const i = pick("interactive"); const r = (i.button_reply || i.list_reply || {}) as Row;
    return { type, body: String(r.title || ""), media: null };
  }
  if (type === "location") { const l = pick("location"); return { type, body: `${l.name || ""} ${l.latitude},${l.longitude}`.trim(), media: null }; }
  if (type === "reaction") return { type, body: String(pick("reaction").emoji || ""), media: null };
  return { type, body: "", media: null };
}

Deno.serve(async (req) => {
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const url = new URL(req.url);

  if (req.method === "GET") {
    const token = url.searchParams.get("hub.verify_token") || "";
    if (url.searchParams.get("hub.mode") !== "subscribe" || token.length < 16) return txt("Forbidden", 403);
    const { data } = await db.from("whatsapp_numbers").select("id").eq("verify_token", token).limit(1).maybeSingle();
    return data ? txt(url.searchParams.get("hub.challenge") || "") : txt("Forbidden", 403);
  }
  if (req.method !== "POST") return txt("Method not allowed", 405);

  const raw = await req.text();
  const sig = (req.headers.get("x-hub-signature-256") || "").replace(/^sha256=/, "");
  let body: Row = {};
  try { body = JSON.parse(raw); } catch { return txt("Bad JSON", 400); }
  if (!sig) return txt("Missing signature", 401);

  let handled = 0;
  for (const entry of (body.entry as Row[]) || []) {
    for (const change of (entry.changes as Row[]) || []) {
      const value = (change.value || {}) as Row;
      const phoneNumberId = String(((value.metadata || {}) as Row).phone_number_id || "");
      if (!phoneNumberId) continue;
      const { data: numbers } = await db.from("whatsapp_numbers").select("id, org_id, team_id, label").eq("phone_number_id", phoneNumberId);
      for (const n of numbers || []) {
        const { data: s } = await db.from("connector_secrets").select("secret").eq("kind", "whatsapp").eq("connection_id", n.id).eq("org_id", n.org_id).maybeSingle();
        const appSecret = String(((s?.secret || {}) as Row).app_secret || "");
        if (!appSecret || !safeEqual(sig, await hmacHex(appSecret, raw))) continue; // not this org's app
        const { data: allowed } = await db.rpc("org_plan_has_feature", { target_org_id: n.org_id, feature: "brokerage" });
        if (allowed === false) continue;
        const names = new Map<string, string>();
        for (const c of (value.contacts as Row[]) || []) names.set(String(c.wa_id), String(((c.profile || {}) as Row).name || ""));

        for (const m of (value.messages as Row[]) || []) {
          const waId = String(m.from || "");
          if (!waId) continue;
          const at = m.timestamp ? new Date(Number(m.timestamp) * 1000).toISOString() : new Date().toISOString();
          const p = preview(m);
          // conversation (created once per number + client), auto-assigned to the client's owner / agent
          let { data: conv } = await db.from("wa_conversations").select("id, contact_id, assigned_to, unread").eq("number_id", n.id).eq("wa_id", waId).maybeSingle();
          if (!conv) {
            const { data: contactId } = await db.rpc("match_contact_by_phone", { p_org: n.org_id, p_digits: waId });
            let assigned: string | null = null;
            if (contactId) {
              const { data: tp } = await db.from("trader_profiles").select("retention_agent_id, sales_agent_id, ftd_at").eq("contact_id", contactId).maybeSingle();
              const { data: ct } = await db.from("contacts").select("owner_id").eq("id", contactId).maybeSingle();
              assigned = ((tp?.ftd_at ? tp?.retention_agent_id : null) || tp?.sales_agent_id || ct?.owner_id || null) as string | null;
            }
            const ins = await db.from("wa_conversations").insert({ org_id: n.org_id, number_id: n.id, wa_id: waId, contact_id: contactId || null, profile_name: names.get(waId) || null, assigned_to: assigned, team_id: n.team_id }).select("id, contact_id, assigned_to, unread").single();
            conv = ins.data;
            if (!conv) { const again = await db.from("wa_conversations").select("id, contact_id, assigned_to, unread").eq("number_id", n.id).eq("wa_id", waId).maybeSingle(); conv = again.data; }
          }
          if (!conv) continue;
          const { error } = await db.from("wa_messages").insert({ org_id: n.org_id, conversation_id: conv.id, direction: "inbound", type: p.type, body: p.body.slice(0, 4096), media: p.media, wa_message_id: String(m.id || ""), status: "received", created_at: at });
          if (error) continue; // replayed delivery
          await db.from("wa_conversations").update({ last_inbound_at: at, last_message_at: at, last_preview: (p.body || `[${p.type}]`).slice(0, 140), unread: (conv.unread || 0) + 1, status: "open", profile_name: names.get(waId) || undefined, updated_at: new Date().toISOString() }).eq("id", conv.id);
          if (conv.contact_id) {
            await db.from("activities").insert({ org_id: n.org_id, contact_id: conv.contact_id, type: "whatsapp", title: `WhatsApp reçu (${n.label})`.slice(0, 200), description: (p.body || `[${p.type}]`).slice(0, 4000), status: "completed", completed_at: at, performed_by: "user", metadata: { provider: "whatsapp_cloud", direction: "inbound", wa_message_id: m.id ?? null, conversation_id: conv.id } });
          }
          if (conv.assigned_to) {
            await db.from("notifications").insert({ org_id: n.org_id, user_id: conv.assigned_to, type: "info", title: `WhatsApp de ${names.get(waId) || `+${waId}`}`.slice(0, 200), message: (p.body || `[${p.type}]`).slice(0, 200), link: `/app/whatsapp?c=${conv.id}` });
          }
          handled++;
        }

        for (const st of (value.statuses as Row[]) || []) {
          const status = String(st.status || "");
          if (!["sent", "delivered", "read", "failed"].includes(status)) continue;
          const err = ((st.errors as Row[]) || [])[0] as Row | undefined;
          const order = ["queued", "sent", "delivered", "read"];
          const { data: msg } = await db.from("wa_messages").select("id, status").eq("org_id", n.org_id).eq("wa_message_id", String(st.id || "")).maybeSingle();
          if (!msg) continue;
          // never go backwards (Meta can deliver "delivered" after "read")
          if (status !== "failed" && order.indexOf(status) <= order.indexOf(String(msg.status))) continue;
          await db.from("wa_messages").update({ status, error: err ? `${err.code ?? ""} ${err.title ?? err.message ?? ""}`.trim().slice(0, 300) : null }).eq("id", msg.id);
          handled++;
        }
      }
    }
  }
  return new Response(JSON.stringify({ ok: true, handled }), { headers: { "Content-Type": "application/json" } });
});
