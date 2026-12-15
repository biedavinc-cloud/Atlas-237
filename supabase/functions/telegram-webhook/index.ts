import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { safeEqual } from "../_shared/sign.ts";

// Telegram Bot API webhook (verify_jwt = false: Telegram calls it).
//   POST /telegram-webhook?c=<messaging_channels id>
//   Header X-Telegram-Bot-Api-Secret-Token = the secret Atlas gave to setWebhook (stored with the bot token).
// Only private chats are kept (a CRM conversation is one person). Each chat becomes one conversation in
// the unified inbox (wa_conversations, channel 'telegram'); the client is linked to a contact when they
// share their phone number with the bot, or when an agent links the conversation by hand.
// https://core.telegram.org/bots/api#update  https://core.telegram.org/bots/api#setwebhook
type Row = Record<string, unknown>;
const ok = (b: Row = { ok: true }) => new Response(JSON.stringify(b), { headers: { "Content-Type": "application/json" } });

function preview(m: Row): { type: string; body: string; media: Row | null } {
  if (typeof m.text === "string") return { type: "text", body: m.text, media: null };
  const cap = String(m.caption || "");
  if (Array.isArray(m.photo)) { const p = (m.photo as Row[]).at(-1) || {}; return { type: "image", body: cap, media: { file_id: p.file_id ?? null } }; }
  for (const k of ["document", "video", "audio", "voice", "sticker", "animation"]) {
    if (m[k]) { const o = m[k] as Row; return { type: k === "voice" ? "audio" : k, body: cap || String(o.file_name || o.emoji || ""), media: { file_id: o.file_id ?? null, mime_type: o.mime_type ?? null, filename: o.file_name ?? null } }; }
  }
  if (m.contact) { const c = m.contact as Row; return { type: "contact", body: `${c.first_name || ""} ${c.phone_number || ""}`.trim(), media: null }; }
  if (m.location) { const l = m.location as Row; return { type: "location", body: `${l.latitude},${l.longitude}`, media: null }; }
  return { type: "text", body: "", media: null };
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("POST only", { status: 405 });
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const url = new URL(req.url);
  const channelId = url.searchParams.get("c") || "";
  if (!/^[0-9a-f-]{36}$/i.test(channelId)) return new Response("Missing channel", { status: 400 });
  const { data: ch } = await db.from("messaging_channels").select("id, org_id, kind, label, team_id").eq("id", channelId).eq("kind", "telegram").maybeSingle();
  if (!ch) return new Response("Unknown channel", { status: 404 });
  const { data: sec } = await db.from("connector_secrets").select("secret").eq("kind", "telegram").eq("connection_id", ch.id).maybeSingle();
  const expected = String(((sec?.secret || {}) as Row).webhook_secret || "");
  const given = req.headers.get("x-telegram-bot-api-secret-token") || "";
  if (!expected || !safeEqual(given, expected)) return new Response("Forbidden", { status: 403 });
  const { data: allowed } = await db.rpc("org_plan_has_feature", { target_org_id: ch.org_id, feature: "brokerage" });
  if (allowed === false) return ok({ ok: true, ignored: "plan" }); // 200: Telegram would otherwise retry for hours

  let upd: Row = {};
  try { upd = await req.json(); } catch { return ok({ ok: true, ignored: "body" }); }
  const m = (upd.message || upd.edited_message) as Row | undefined;
  const now = new Date().toISOString();
  await db.from("messaging_channels").update({ last_event_at: now, status: "connected", last_error: null }).eq("id", ch.id);
  if (!m) return ok({ ok: true, ignored: "not a message" });
  const chat = (m.chat || {}) as Row;
  if (chat.type !== "private") return ok({ ok: true, ignored: "group" });
  const from = (m.from || {}) as Row;
  const chatId = String(chat.id || "");
  if (!chatId) return ok();
  const name = [from.first_name, from.last_name].filter(Boolean).join(" ") || (from.username ? `@${from.username}` : chatId);
  const at = m.date ? new Date(Number(m.date) * 1000).toISOString() : now;
  const p = preview(m);
  const org = String(ch.org_id);

  // a phone number shared with the bot (button "share contact") identifies the client
  let sharedContact: string | null = null;
  const c = m.contact as Row | undefined;
  if (c?.phone_number && String(c.user_id || "") === String(from.id || "")) {
    const { data } = await db.rpc("match_contact_by_phone", { p_org: org, p_digits: String(c.phone_number).replace(/\D/g, "") });
    sharedContact = typeof data === "string" ? data : null;
  }

  let { data: conv } = await db.from("wa_conversations").select("id, contact_id, assigned_to, unread").eq("channel_id", ch.id).eq("wa_id", chatId).maybeSingle();
  if (!conv) {
    const contactId = sharedContact;
    let assigned: string | null = null;
    if (contactId) {
      const { data: tp } = await db.from("trader_profiles").select("retention_agent_id, sales_agent_id, ftd_at").eq("contact_id", contactId).maybeSingle();
      const { data: ct } = await db.from("contacts").select("owner_id").eq("id", contactId).maybeSingle();
      assigned = ((tp?.ftd_at ? tp?.retention_agent_id : null) || tp?.sales_agent_id || ct?.owner_id || null) as string | null;
    }
    const ins = await db.from("wa_conversations").insert({ org_id: org, channel: "telegram", channel_id: ch.id, wa_id: chatId, contact_id: contactId, profile_name: name, assigned_to: assigned, team_id: ch.team_id }).select("id, contact_id, assigned_to, unread").single();
    conv = ins.data;
    if (!conv) { const again = await db.from("wa_conversations").select("id, contact_id, assigned_to, unread").eq("channel_id", ch.id).eq("wa_id", chatId).maybeSingle(); conv = again.data; }
  } else if (sharedContact && !conv.contact_id) {
    await db.from("wa_conversations").update({ contact_id: sharedContact }).eq("id", conv.id);
    conv.contact_id = sharedContact;
  }
  if (!conv) return ok();

  const msgKey = `tg:${chatId}:${m.message_id}${upd.edited_message ? ":edit" : ""}`;
  const { error } = await db.from("wa_messages").insert({ org_id: org, conversation_id: conv.id, direction: "inbound", type: p.type, body: p.body.slice(0, 4096), media: p.media, wa_message_id: msgKey, status: "received", created_at: at });
  if (error) return ok({ ok: true, ignored: "replay" });
  await db.from("wa_conversations").update({ last_inbound_at: at, last_message_at: at, last_preview: (p.body || `[${p.type}]`).slice(0, 140), unread: (conv.unread || 0) + 1, status: "open", profile_name: name, updated_at: now }).eq("id", conv.id);
  if (conv.contact_id) {
    await db.from("activities").insert({ org_id: org, contact_id: conv.contact_id, type: "telegram", title: `Telegram reçu (${ch.label})`.slice(0, 200), description: (p.body || `[${p.type}]`).slice(0, 4000), status: "completed", completed_at: at, performed_by: "user", metadata: { provider: "telegram", direction: "inbound", conversation_id: conv.id } });
  }
  if (conv.assigned_to) {
    await db.from("notifications").insert({ org_id: org, user_id: conv.assigned_to, type: "info", title: `Telegram de ${name}`.slice(0, 200), message: (p.body || `[${p.type}]`).slice(0, 200), link: `/app/whatsapp?c=${conv.id}` });
  }
  return ok({ ok: true, handled: 1 });
});
