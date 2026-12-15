-- 076: unified inbox. The WhatsApp conversations (067) become channel-agnostic:
-- WhatsApp (Cloud API number), Telegram (a bot of the workspace) and e-mail (the workspace's
-- inbound address). Same visibility rules, same assignment, same realtime.
--   wa_conversations.channel   'whatsapp' | 'telegram' | 'email'
--   wa_conversations.channel_id → messaging_channels (telegram bot / e-mail inbox); number_id stays for WhatsApp
--   wa_conversations.wa_id     the remote address: WhatsApp number, Telegram chat id, e-mail address
--   wa_conversations.subject   last e-mail subject (threads)
-- Rows are still written only by edge functions (telegram-webhook, email-inbound, telephony-connector).

create table if not exists public.messaging_channels (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  kind text not null check (kind in ('telegram', 'email')),
  label text not null,
  team_id uuid references public.teams(id) on delete set null,
  status text not null default 'not_connected' check (status in ('not_connected', 'connected', 'error')),
  config jsonb not null default '{}'::jsonb,   -- telegram: bot_id, bot_username; email: address
  last_error text,
  last_event_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists messaging_channels_org_idx on public.messaging_channels(org_id);
create index if not exists messaging_channels_team_idx on public.messaging_channels(team_id);
create index if not exists messaging_channels_created_by_idx on public.messaging_channels(created_by);
create unique index if not exists messaging_channels_one_email on public.messaging_channels(org_id) where kind = 'email';
alter table public.messaging_channels enable row level security;
drop policy if exists messaging_channels_select on public.messaging_channels;
create policy messaging_channels_select on public.messaging_channels for select to authenticated
  using (org_id = (select public.user_org_id()));
grant select on public.messaging_channels to authenticated;

alter table public.wa_conversations add column if not exists channel text not null default 'whatsapp';
do $$ begin
  alter table public.wa_conversations add constraint wa_conversations_channel_chk check (channel in ('whatsapp', 'telegram', 'email'));
exception when duplicate_object then null; end $$;
alter table public.wa_conversations add column if not exists channel_id uuid references public.messaging_channels(id) on delete cascade;
alter table public.wa_conversations add column if not exists subject text;
alter table public.wa_conversations alter column number_id drop not null;
create unique index if not exists wa_conversations_channel_remote on public.wa_conversations(channel_id, wa_id) where channel_id is not null;
create index if not exists wa_conversations_channel_idx on public.wa_conversations(org_id, channel, last_message_at desc);
do $$ begin
  alter table public.wa_conversations add constraint wa_conversations_source_chk check (
    (channel = 'whatsapp' and number_id is not null) or (channel <> 'whatsapp' and channel_id is not null));
exception when duplicate_object then null; end $$;

-- Telegram bot tokens live with the other connector secrets (service role only).
alter table public.connector_secrets drop constraint if exists connector_secrets_kind_check;
alter table public.connector_secrets add constraint connector_secrets_kind_check check (kind in ('trading', 'telephony', 'whatsapp', 'telegram'));

-- Visibility is unchanged (can_see_wa_conversation): the webhooks copy the channel's team onto
-- each new conversation, exactly like WhatsApp numbers do.
