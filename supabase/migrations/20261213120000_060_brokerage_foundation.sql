-- 060 — Brokerage suite foundation (additive only: no existing column, table
-- or policy is changed or dropped).
--
-- * organizations.business_type ('company' | 'brokerage'): switches the
--   brokerage navigation on. Changed only through set_business_type().
-- * Trading data (accounts, transactions, positions, sync runs) is written
--   ONLY by edge functions with the service role (trading-connector,
--   events-ingest). Members can read it; nobody can edit a deposit or a
--   withdrawal from the CRM: Atlas never holds or moves client funds.
-- * Reads follow the contact's visibility: a row tied to a contact is only
--   visible when the caller can see that contact (portfolio mode, migration
--   052, through the contacts RLS), exactly like activities.
-- * Credentials for trading platforms, dialers, SIP carriers and WhatsApp
--   numbers live in connector_secrets: RLS on, no policy, no grant.

alter table public.organizations
  add column if not exists business_type text not null default 'company';
do $$ begin
  alter table public.organizations add constraint organizations_business_type_chk check (business_type in ('company', 'brokerage'));
exception when duplicate_object then null; end $$;

/* ───────────── helpers ───────────── */

create or replace function public.org_role_in(p_roles text[])
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles p where p.id = (select auth.uid()) and coalesce(p.role, 'member') = any (p_roles));
$$;
revoke all on function public.org_role_in(text[]) from public, anon;
grant execute on function public.org_role_in(text[]) to authenticated;

/* ───────────── secrets (server only) ───────────── */

create table if not exists public.connector_secrets (
  kind text not null check (kind in ('trading', 'telephony', 'whatsapp')),
  connection_id uuid not null,
  org_id uuid not null references public.organizations(id) on delete cascade,
  secret jsonb not null default '{}'::jsonb,
  session jsonb,
  session_expires_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (kind, connection_id)
);
alter table public.connector_secrets enable row level security;
revoke all on public.connector_secrets from anon, authenticated;
create index if not exists connector_secrets_org_idx on public.connector_secrets(org_id);

/* ───────────── trading platform connections ───────────── */

create table if not exists public.trading_connections (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  platform text not null check (platform in ('mt4', 'mt5', 'ctrader', 'dxtrade', 'matchtrader', 'tradingview', 'custom')),
  label text not null,
  environment text not null default 'live' check (environment in ('live', 'demo', 'sandbox')),
  mode text not null default 'api' check (mode in ('api', 'webhook')),
  base_url text,
  config jsonb not null default '{}'::jsonb,
  status text not null default 'not_connected' check (status in ('not_connected', 'configuration_required', 'connected', 'error', 'disabled')),
  sync_enabled boolean not null default true,
  sync_cursor jsonb not null default '{}'::jsonb,
  event_source_id uuid references public.event_sources(id) on delete set null,
  last_test_at timestamptz,
  last_sync_at timestamptz,
  last_success_at timestamptz,
  last_error text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists trading_connections_org_idx on public.trading_connections(org_id);
alter table public.trading_connections enable row level security;
create policy trading_connections_select on public.trading_connections for select to authenticated
  using (org_id = (select public.user_org_id()));

create table if not exists public.connector_sync_runs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  kind text not null default 'trading',
  connection_id uuid not null,
  action text not null,
  status text not null check (status in ('running', 'success', 'partial', 'error')),
  stats jsonb not null default '{}'::jsonb,
  error text,
  triggered_by uuid references auth.users(id) on delete set null,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists connector_sync_runs_conn_idx on public.connector_sync_runs(connection_id, started_at desc);
create index if not exists connector_sync_runs_org_idx on public.connector_sync_runs(org_id);
alter table public.connector_sync_runs enable row level security;
create policy connector_sync_runs_select on public.connector_sync_runs for select to authenticated
  using (org_id = (select public.user_org_id()));

/* ───────────── trader profile (one per contact) ───────────── */

create table if not exists public.trader_profiles (
  contact_id uuid primary key references public.contacts(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  lifecycle_status text not null default 'registered'
    check (lifecycle_status in ('lead', 'registered', 'ftd', 'active', 'inactive', 'dormant', 'closed')),
  kyc_status text not null default 'not_started'
    check (kyc_status in ('not_started', 'pending', 'approved', 'rejected', 'expired')),
  risk_level text check (risk_level in ('low', 'medium', 'high')),
  sales_agent_id uuid references auth.users(id) on delete set null,
  retention_agent_id uuid references auth.users(id) on delete set null,
  team_id uuid references public.teams(id) on delete set null,
  campaign text,
  affiliate text,
  -- figures computed by recompute_trader_totals() from trading_transactions
  ftd_at timestamptz,
  ftd_amount numeric,
  ftd_agent_id uuid references auth.users(id) on delete set null,
  deposits_count integer not null default 0,
  total_deposits numeric not null default 0,
  total_withdrawals numeric not null default 0,
  pending_withdrawals numeric not null default 0,
  net_deposits numeric not null default 0,
  currency text,
  last_deposit_at timestamptz,
  last_withdrawal_at timestamptz,
  last_trade_at timestamptz,
  -- presence on the trading platform (separate from trading activity)
  online_status text not null default 'unknown' check (online_status in ('online', 'offline', 'unknown')),
  last_seen_at timestamptz,
  last_login_at timestamptz,
  presence_source text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists trader_profiles_org_idx on public.trader_profiles(org_id);
create index if not exists trader_profiles_sales_idx on public.trader_profiles(sales_agent_id);
create index if not exists trader_profiles_ret_idx on public.trader_profiles(retention_agent_id);
alter table public.trader_profiles enable row level security;
create policy trader_profiles_select on public.trader_profiles for select to authenticated
  using (org_id = (select public.user_org_id()) and exists (select 1 from public.contacts c where c.id = trader_profiles.contact_id));
-- CRM-owned fields only (assignment, KYC, campaign); financial figures and
-- presence are protected by the guard trigger below.
create policy trader_profiles_insert on public.trader_profiles for insert to authenticated
  with check (org_id = (select public.user_org_id()) and public.org_role_in(array['owner', 'admin', 'manager', 'qc', 'finance', 'sales', 'support', 'agent'])
              and exists (select 1 from public.contacts c where c.id = trader_profiles.contact_id));
create policy trader_profiles_update on public.trader_profiles for update to authenticated
  using (org_id = (select public.user_org_id()) and exists (select 1 from public.contacts c where c.id = trader_profiles.contact_id))
  with check (org_id = (select public.user_org_id()));

create or replace function public.guard_trader_profile()
returns trigger language plpgsql set search_path = public as $$
begin
  if coalesce(auth.role(), '') = 'service_role' or current_user in ('postgres', 'supabase_admin') then return new; end if;
  if tg_op = 'INSERT' then
    new.ftd_at := null; new.ftd_amount := null; new.ftd_agent_id := null; new.deposits_count := 0;
    new.total_deposits := 0; new.total_withdrawals := 0; new.pending_withdrawals := 0; new.net_deposits := 0;
    new.last_deposit_at := null; new.last_withdrawal_at := null; new.last_trade_at := null;
    new.online_status := 'unknown'; new.last_seen_at := null; new.last_login_at := null; new.presence_source := null;
    return new;
  end if;
  new.org_id := old.org_id; new.contact_id := old.contact_id;
  new.ftd_at := old.ftd_at; new.ftd_amount := old.ftd_amount; new.ftd_agent_id := old.ftd_agent_id;
  new.deposits_count := old.deposits_count; new.total_deposits := old.total_deposits;
  new.total_withdrawals := old.total_withdrawals; new.pending_withdrawals := old.pending_withdrawals;
  new.net_deposits := old.net_deposits; new.currency := old.currency;
  new.last_deposit_at := old.last_deposit_at; new.last_withdrawal_at := old.last_withdrawal_at; new.last_trade_at := old.last_trade_at;
  new.online_status := old.online_status; new.last_seen_at := old.last_seen_at; new.last_login_at := old.last_login_at;
  new.presence_source := old.presence_source;
  -- only managers reassign agents / teams
  if (new.sales_agent_id is distinct from old.sales_agent_id or new.retention_agent_id is distinct from old.retention_agent_id
      or new.team_id is distinct from old.team_id)
     and not public.org_role_in(array['owner', 'admin', 'manager']) then
    raise exception 'Only owners, admins and managers can reassign traders';
  end if;
  -- KYC decisions belong to compliance
  if new.kyc_status is distinct from old.kyc_status and not public.org_role_in(array['owner', 'admin', 'manager', 'qc']) then
    raise exception 'Only compliance (owner, admin, manager, QC) can change the KYC status';
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists trader_profiles_guard on public.trader_profiles;
create trigger trader_profiles_guard before insert or update on public.trader_profiles
  for each row execute function public.guard_trader_profile();

/* ───────────── trading accounts ───────────── */

create table if not exists public.trading_accounts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  connection_id uuid references public.trading_connections(id) on delete set null,
  contact_id uuid references public.contacts(id) on delete set null,
  platform text not null,
  login text not null,
  external_id text,
  account_type text not null default 'live' check (account_type in ('live', 'demo')),
  group_name text,
  server text,
  currency text,
  leverage numeric,
  status text not null default 'active' check (status in ('active', 'disabled', 'closed', 'read_only', 'unknown')),
  balance numeric,
  equity numeric,
  credit numeric,
  margin numeric,
  free_margin numeric,
  margin_level numeric,
  floating_pnl numeric,
  open_positions integer,
  opened_at timestamptz,
  last_synced_at timestamptz,
  source text not null default 'api' check (source in ('api', 'webhook', 'crm')),
  raw jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, platform, login)
);
create index if not exists trading_accounts_contact_idx on public.trading_accounts(contact_id);
create index if not exists trading_accounts_conn_idx on public.trading_accounts(connection_id);
alter table public.trading_accounts enable row level security;
create policy trading_accounts_select on public.trading_accounts for select to authenticated
  using (org_id = (select public.user_org_id()) and (contact_id is null and public.org_role_in(array['owner', 'admin', 'manager', 'qc', 'finance'])
         or exists (select 1 from public.contacts c where c.id = trading_accounts.contact_id)));

/* ───────────── deposits / withdrawals / credits ───────────── */

create table if not exists public.trading_transactions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  connection_id uuid references public.trading_connections(id) on delete set null,
  trading_account_id uuid references public.trading_accounts(id) on delete set null,
  contact_id uuid references public.contacts(id) on delete set null,
  platform text not null,
  login text,
  kind text not null check (kind in ('deposit', 'withdrawal', 'credit', 'bonus', 'adjustment', 'transfer')),
  -- a request is never "executed" until the platform says so
  status text not null default 'pending' check (status in ('pending', 'processing', 'approved', 'completed', 'rejected', 'cancelled')),
  amount numeric not null check (amount >= 0),
  currency text,
  method text,
  external_id text not null,
  is_ftd boolean not null default false,
  agent_id uuid references auth.users(id) on delete set null,
  campaign text,
  requested_at timestamptz,
  processed_at timestamptz,
  comment text,
  raw jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, platform, external_id)
);
create index if not exists trading_tx_contact_idx on public.trading_transactions(contact_id, processed_at desc);
create index if not exists trading_tx_org_idx on public.trading_transactions(org_id, kind, status);
create index if not exists trading_tx_account_idx on public.trading_transactions(trading_account_id);
alter table public.trading_transactions enable row level security;
create policy trading_transactions_select on public.trading_transactions for select to authenticated
  using (org_id = (select public.user_org_id()) and (contact_id is null and public.org_role_in(array['owner', 'admin', 'manager', 'qc', 'finance'])
         or exists (select 1 from public.contacts c where c.id = trading_transactions.contact_id)));

/* ───────────── positions ───────────── */

create table if not exists public.trading_positions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  connection_id uuid references public.trading_connections(id) on delete set null,
  trading_account_id uuid references public.trading_accounts(id) on delete set null,
  contact_id uuid references public.contacts(id) on delete set null,
  platform text not null,
  login text,
  external_id text not null,
  symbol text,
  side text check (side in ('buy', 'sell')),
  volume numeric,
  open_price numeric,
  close_price numeric,
  stop_loss numeric,
  take_profit numeric,
  opened_at timestamptz,
  closed_at timestamptz,
  profit numeric,
  swap numeric,
  commission numeric,
  status text not null default 'open' check (status in ('open', 'closed')),
  raw jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, platform, external_id)
);
create index if not exists trading_positions_contact_idx on public.trading_positions(contact_id, status);
create index if not exists trading_positions_account_idx on public.trading_positions(trading_account_id);
alter table public.trading_positions enable row level security;
create policy trading_positions_select on public.trading_positions for select to authenticated
  using (org_id = (select public.user_org_id()) and (contact_id is null and public.org_role_in(array['owner', 'admin', 'manager', 'qc', 'finance'])
         or exists (select 1 from public.contacts c where c.id = trading_positions.contact_id)));

/* ───────────── totals (FTD, deposits, net) ───────────── */

create or replace function public.recompute_trader_totals(p_org uuid, p_contact uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_ftd record;
begin
  if p_contact is null then return; end if;
  insert into public.trader_profiles (contact_id, org_id) values (p_contact, p_org) on conflict (contact_id) do nothing;
  select t.id, t.amount, coalesce(t.processed_at, t.requested_at, t.created_at) as at, t.agent_id into v_ftd
    from public.trading_transactions t
   where t.org_id = p_org and t.contact_id = p_contact and t.kind = 'deposit' and t.status in ('approved', 'completed')
   order by coalesce(t.processed_at, t.requested_at, t.created_at) asc, t.created_at asc limit 1;
  update public.trading_transactions set is_ftd = coalesce(id = v_ftd.id, false)
   where org_id = p_org and contact_id = p_contact and kind = 'deposit' and is_ftd is distinct from coalesce(id = v_ftd.id, false);
  update public.trader_profiles tp set
    ftd_at = v_ftd.at, ftd_amount = v_ftd.amount, ftd_agent_id = v_ftd.agent_id,
    deposits_count = s.dep_n, total_deposits = s.dep, total_withdrawals = s.wd, pending_withdrawals = s.wd_pending,
    net_deposits = s.dep - s.wd, currency = coalesce(s.cur, tp.currency),
    last_deposit_at = s.last_dep, last_withdrawal_at = s.last_wd,
    last_trade_at = greatest(tp.last_trade_at, (select max(coalesce(p.closed_at, p.opened_at)) from public.trading_positions p where p.org_id = p_org and p.contact_id = p_contact)),
    lifecycle_status = case
      when tp.lifecycle_status in ('closed') then tp.lifecycle_status
      when v_ftd.id is null then tp.lifecycle_status
      when tp.lifecycle_status in ('lead', 'registered') then 'ftd'
      else tp.lifecycle_status end,
    updated_at = now()
  from (
    select
      count(*) filter (where kind = 'deposit' and status in ('approved', 'completed')) as dep_n,
      coalesce(sum(amount) filter (where kind = 'deposit' and status in ('approved', 'completed')), 0) as dep,
      coalesce(sum(amount) filter (where kind = 'withdrawal' and status in ('approved', 'completed')), 0) as wd,
      coalesce(sum(amount) filter (where kind = 'withdrawal' and status in ('pending', 'processing')), 0) as wd_pending,
      max(coalesce(processed_at, requested_at)) filter (where kind = 'deposit' and status in ('approved', 'completed')) as last_dep,
      max(coalesce(processed_at, requested_at)) filter (where kind = 'withdrawal' and status in ('approved', 'completed')) as last_wd,
      (array_agg(currency order by created_at desc) filter (where currency is not null))[1] as cur
    from public.trading_transactions where org_id = p_org and contact_id = p_contact
  ) s
  where tp.contact_id = p_contact and tp.org_id = p_org;
end $$;
revoke all on function public.recompute_trader_totals(uuid, uuid) from public, anon, authenticated;
grant execute on function public.recompute_trader_totals(uuid, uuid) to service_role;

create or replace function public.trading_tx_after_change()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if pg_trigger_depth() > 1 then return null; end if;
  perform public.recompute_trader_totals(new.org_id, new.contact_id);
  if tg_op = 'UPDATE' and old.contact_id is distinct from new.contact_id then
    perform public.recompute_trader_totals(old.org_id, old.contact_id);
  end if;
  return null;
end $$;
drop trigger if exists trading_tx_totals on public.trading_transactions;
create trigger trading_tx_totals after insert or update on public.trading_transactions
  for each row execute function public.trading_tx_after_change();

/* ───────────── telephony: dialers and SIP / voice carriers ───────────── */

create table if not exists public.telephony_connections (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  kind text not null check (kind in ('dialer', 'sip')),
  provider text not null,
  label text not null,
  status text not null default 'configuration_required'
    check (status in ('connected', 'configuration_required', 'api_access_required', 'development_required', 'error', 'disabled')),
  route_priority text not null default 'primary' check (route_priority in ('primary', 'secondary', 'backup')),
  countries text[] not null default '{}',
  config jsonb not null default '{}'::jsonb,
  cost_per_minute numeric,
  cost_currency text,
  last_test_at timestamptz,
  last_error text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists telephony_connections_org_idx on public.telephony_connections(org_id);
alter table public.telephony_connections enable row level security;
create policy telephony_connections_select on public.telephony_connections for select to authenticated
  using (org_id = (select public.user_org_id()));

/* ───────────── WhatsApp numbers (official Cloud API) ───────────── */

create table if not exists public.whatsapp_numbers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  label text not null,
  phone_number_id text not null,
  waba_id text,
  display_number text,
  verified_name text,
  quality_rating text,
  team_id uuid references public.teams(id) on delete set null,
  status text not null default 'configuration_required' check (status in ('connected', 'configuration_required', 'error', 'disabled')),
  last_test_at timestamptz,
  last_error text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, phone_number_id)
);
create index if not exists whatsapp_numbers_org_idx on public.whatsapp_numbers(org_id);
alter table public.whatsapp_numbers enable row level security;
create policy whatsapp_numbers_select on public.whatsapp_numbers for select to authenticated
  using (org_id = (select public.user_org_id()));

/* ───────────── agent status (contact center) ───────────── */

create table if not exists public.agent_status (
  user_id uuid primary key references auth.users(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  status text not null default 'offline' check (status in ('available', 'on_call', 'wrap_up', 'break', 'offline')),
  source text not null default 'crm',
  updated_at timestamptz not null default now()
);
create index if not exists agent_status_org_idx on public.agent_status(org_id);
alter table public.agent_status enable row level security;
create policy agent_status_select on public.agent_status for select to authenticated
  using (org_id = (select public.user_org_id()));
create policy agent_status_upsert on public.agent_status for insert to authenticated
  with check (user_id = (select auth.uid()) and org_id = (select public.user_org_id()));
create policy agent_status_update on public.agent_status for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()) and org_id = (select public.user_org_id()));

/* ───────────── saved table views ───────────── */

create table if not exists public.table_views (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  table_key text not null,
  name text not null,
  scope text not null default 'personal' check (scope in ('personal', 'team', 'org')),
  team_id uuid references public.teams(id) on delete cascade,
  config jsonb not null default '{}'::jsonb,
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists table_views_lookup_idx on public.table_views(org_id, table_key);
alter table public.table_views enable row level security;
create policy table_views_select on public.table_views for select to authenticated
  using (org_id = (select public.user_org_id()) and (
    owner_id = (select auth.uid()) or scope = 'org'
    or (scope = 'team' and team_id in (select tm.team_id from public.team_members tm where tm.user_id = (select auth.uid())))));
create policy table_views_insert on public.table_views for insert to authenticated
  with check (org_id = (select public.user_org_id()) and owner_id = (select auth.uid())
              and (scope = 'personal' or public.org_role_in(array['owner', 'admin', 'manager'])));
create policy table_views_update on public.table_views for update to authenticated
  using (org_id = (select public.user_org_id()) and (owner_id = (select auth.uid()) or (scope <> 'personal' and public.org_role_in(array['owner', 'admin']))))
  with check (org_id = (select public.user_org_id()) and (scope = 'personal' or public.org_role_in(array['owner', 'admin', 'manager'])));
create policy table_views_delete on public.table_views for delete to authenticated
  using (org_id = (select public.user_org_id()) and (owner_id = (select auth.uid()) or (scope <> 'personal' and public.org_role_in(array['owner', 'admin']))));

/* ───────────── realtime for live dashboards ───────────── */

do $$ begin
  alter publication supabase_realtime add table public.trading_transactions;
exception when others then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.trader_profiles;
exception when others then null; end $$;

/* ───────────── business type + brokerage role templates ───────────── */

create or replace function public.seed_brokerage_roles()
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := public.user_org_id();
  v_role uuid;
  v_created integer := 0;
  r record;
  m text; a text;
begin
  if v_org is null or not public.org_role_in(array['owner', 'admin']) then
    raise exception 'Only the owner or an admin can install the brokerage roles';
  end if;
  for r in select * from (values
    ('Brokerage Owner', 'Propriétaire du courtier : tout, y compris la facturation.', 'contacts,companies,leads,deals,invoices,reports,team,settings,billing,traders,trading,finance,telephony,whatsapp,compliance,connectors', 'read,write,delete,export'),
    ('Brokerage Administrator', 'Administre l’espace, les équipes et les connecteurs.', 'contacts,companies,leads,deals,reports,team,settings,traders,trading,finance,telephony,whatsapp,compliance,connectors', 'read,write,delete,export'),
    ('Sales Manager', 'Pilote les agents de vente, les leads et les FTD.', 'contacts,leads,deals,reports,team,traders,trading,telephony,whatsapp', 'read,write,export'),
    ('Retention Manager', 'Pilote la rétention et les agents de rétention.', 'contacts,leads,reports,team,traders,trading,telephony,whatsapp', 'read,write,export'),
    ('Team Leader', 'Suit son équipe et réaffecte ses clients.', 'contacts,leads,reports,traders,trading,telephony,whatsapp', 'read,write'),
    ('Sales Agent', 'Travaille ses leads et ses traders assignés.', 'contacts,leads,traders,telephony,whatsapp', 'read,write'),
    ('Retention Agent', 'Suit ses traders assignés après le premier dépôt.', 'contacts,traders,trading,telephony,whatsapp', 'read,write'),
    ('Compliance Officer', 'KYC, documents, journal d’audit.', 'contacts,traders,trading,compliance,reports', 'read,write,export'),
    ('Finance Officer', 'Dépôts, retraits et rapports financiers (lecture des plateformes).', 'contacts,traders,trading,finance,reports', 'read,export'),
    ('Read-only Auditor', 'Lecture seule sur tout l’espace, sans export.', 'contacts,companies,leads,deals,reports,traders,trading,finance,compliance', 'read')
  ) as t(name, description, modules, actions)
  loop
    if exists (select 1 from public.rbac_roles where org_id = v_org and name = r.name) then continue; end if;
    insert into public.rbac_roles (org_id, name, description, scope, is_system)
      values (v_org, r.name, r.description, 'tenant', false) returning id into v_role;
    foreach m in array string_to_array(r.modules, ',') loop
      foreach a in array string_to_array(r.actions, ',') loop
        insert into public.rbac_permissions (role_id, module, action) values (v_role, m, a);
      end loop;
    end loop;
    v_created := v_created + 1;
  end loop;
  return v_created;
end $$;
revoke all on function public.seed_brokerage_roles() from public, anon;
grant execute on function public.seed_brokerage_roles() to authenticated;

create or replace function public.set_business_type(p_type text)
returns text language plpgsql security definer set search_path = public as $$
declare v_org uuid := public.user_org_id();
begin
  if p_type not in ('company', 'brokerage') then raise exception 'Unknown business type'; end if;
  if v_org is null or not public.org_role_in(array['owner', 'admin']) then
    raise exception 'Only the owner or an admin can change the business type';
  end if;
  update public.organizations set business_type = p_type, updated_at = now() where id = v_org;
  if p_type = 'brokerage' then perform public.seed_brokerage_roles(); end if;
  insert into public.audit_logs (org_id, actor_type, actor_id, action, entity_type, entity_id, changes, source)
    values (v_org, 'user', auth.uid(), 'update', 'organization', v_org, jsonb_build_object('business_type', p_type), 'workspace');
  return p_type;
end $$;
revoke all on function public.set_business_type(text) from public, anon;
grant execute on function public.set_business_type(text) to authenticated;
