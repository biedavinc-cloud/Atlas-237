-- 067 — WhatsApp inbox on the official Cloud API.
-- Conversations and messages are written ONLY by edge functions (whatsapp-webhook
-- for inbound messages and delivery statuses, telephony-connector for sending),
-- after a check of Meta's X-Hub-Signature-256 with the app secret.
-- Visibility: owner / admin / manager / QC see every conversation; an agent sees
-- the ones assigned to them and the unassigned ones of their team (or of the
-- whole org when the number has no team).

alter table public.whatsapp_numbers add column if not exists verify_token text;

create table if not exists public.wa_conversations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  number_id uuid not null references public.whatsapp_numbers(id) on delete cascade,
  wa_id text not null,
  contact_id uuid references public.contacts(id) on delete set null,
  profile_name text,
  assigned_to uuid references auth.users(id) on delete set null,
  team_id uuid references public.teams(id) on delete set null,
  status text not null default 'open' check (status in ('open', 'closed')),
  last_inbound_at timestamptz,
  last_message_at timestamptz,
  last_preview text,
  unread integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (number_id, wa_id)
);
create index if not exists wa_conversations_org_idx on public.wa_conversations(org_id, last_message_at desc);
create index if not exists wa_conversations_assigned_idx on public.wa_conversations(assigned_to);
create index if not exists wa_conversations_contact_idx on public.wa_conversations(contact_id);

create table if not exists public.wa_messages (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  conversation_id uuid not null references public.wa_conversations(id) on delete cascade,
  direction text not null check (direction in ('inbound', 'outbound')),
  type text not null default 'text',
  body text,
  media jsonb,
  template text,
  wa_message_id text,
  status text not null default 'received' check (status in ('received', 'queued', 'sent', 'delivered', 'read', 'failed')),
  error text,
  sent_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (org_id, wa_message_id)
);
create index if not exists wa_messages_conv_idx on public.wa_messages(conversation_id, created_at);

create or replace function public.can_see_wa_conversation(p_org uuid, p_assigned uuid, p_team uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select p_org = public.user_org_id() and (
    public.org_role_in(array['owner', 'admin', 'manager', 'qc'])
    or p_assigned = (select auth.uid())
    or (p_assigned is null and (p_team is null or exists (select 1 from public.team_members tm where tm.team_id = p_team and tm.user_id = (select auth.uid())))));
$$;
revoke all on function public.can_see_wa_conversation(uuid, uuid, uuid) from public, anon;
grant execute on function public.can_see_wa_conversation(uuid, uuid, uuid) to authenticated;

alter table public.wa_conversations enable row level security;
create policy wa_conversations_select on public.wa_conversations for select to authenticated
  using (public.can_see_wa_conversation(org_id, assigned_to, team_id));
alter table public.wa_messages enable row level security;
create policy wa_messages_select on public.wa_messages for select to authenticated
  using (exists (select 1 from public.wa_conversations c where c.id = wa_messages.conversation_id and public.can_see_wa_conversation(c.org_id, c.assigned_to, c.team_id)));

-- Phone match for inbound messages (digits only, last 9 digits), service role only.
create or replace function public.match_contact_by_phone(p_org uuid, p_digits text)
returns uuid language sql stable security definer set search_path = public as $$
  select c.id from public.contacts c
   where c.org_id = p_org and c.deleted_at is null and length(p_digits) >= 6
     and (right(regexp_replace(coalesce(c.whatsapp, ''), '\D', '', 'g'), 9) = right(p_digits, 9)
       or right(regexp_replace(coalesce(c.phone, ''), '\D', '', 'g'), 9) = right(p_digits, 9))
   order by c.updated_at desc limit 1;
$$;
revoke all on function public.match_contact_by_phone(uuid, text) from public, anon, authenticated;
grant execute on function public.match_contact_by_phone(uuid, text) to service_role;

do $$ begin alter publication supabase_realtime add table public.wa_conversations; exception when others then null; end $$;
do $$ begin alter publication supabase_realtime add table public.wa_messages; exception when others then null; end $$;
