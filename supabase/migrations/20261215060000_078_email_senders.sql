-- 078: a workspace's own sending addresses (support@company.com, team@company.com…).
-- Chosen when sending; the chosen address is the From and the reply-to of the e-mail.
-- An address belongs to one workspace only (unique across the platform). Written only
-- by the telephony-connector edge function (owner/admin); members can read their org's list.
create table if not exists public.email_senders (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  address text not null check (address = lower(address) and length(address) <= 200),
  display_name text check (length(display_name) <= 120),
  is_default boolean not null default false,
  inbound_routed boolean not null default false,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create unique index if not exists email_senders_address_key on public.email_senders (address);
create unique index if not exists email_senders_one_default on public.email_senders (org_id) where is_default;
create index if not exists email_senders_org_idx on public.email_senders (org_id);
create index if not exists email_senders_created_by_idx on public.email_senders (created_by);

alter table public.email_senders enable row level security;
drop policy if exists email_senders_select on public.email_senders;
create policy email_senders_select on public.email_senders for select to authenticated
  using (org_id = (select public.user_org_id()));
revoke all on public.email_senders from anon, authenticated;
grant select on public.email_senders to authenticated;
