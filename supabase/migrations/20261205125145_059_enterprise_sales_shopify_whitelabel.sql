-- 059: Enterprise sold through sales, Shopify client-credentials auth,
-- external ids for synced records, white label (own domain + own e-mail
-- domain + branding) for the Enterprise plan.

-- ───────────── Enterprise "Contact sales" inquiries ─────────────
create table if not exists public.sales_inquiries (
  id uuid primary key default gen_random_uuid(),
  full_name text not null check (length(full_name) between 2 and 120),
  company text not null check (length(company) between 2 and 160),
  email text not null check (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' and length(email) <= 200),
  phone text check (phone is null or length(phone) <= 40),
  country text check (country is null or length(country) <= 80),
  team_size text check (team_size is null or length(team_size) <= 40),
  message text check (message is null or length(message) <= 4000),
  language text not null default 'fr' check (language in ('fr', 'en')),
  org_id uuid references public.organizations(id) on delete set null,
  source text not null default 'pricing' check (length(source) <= 40),
  status text not null default 'new' check (status in ('new', 'contacted', 'negotiating', 'won', 'lost')),
  agreed_price_usd numeric(12,2) check (agreed_price_usd is null or agreed_price_usd >= 0),
  agreed_cycle text check (agreed_cycle is null or agreed_cycle in ('monthly', 'annual', 'custom')),
  admin_notes text,
  ip_hash text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists sales_inquiries_created_idx on public.sales_inquiries (created_at desc);
create index if not exists sales_inquiries_org_idx on public.sales_inquiries (org_id);
create index if not exists sales_inquiries_iphash_idx on public.sales_inquiries (ip_hash, created_at desc);
alter table public.sales_inquiries enable row level security;
revoke all on public.sales_inquiries from anon;
drop policy if exists sales_inquiries_super_admin_select on public.sales_inquiries;
create policy sales_inquiries_super_admin_select on public.sales_inquiries for select to authenticated using (public.is_super_admin((select auth.uid())));
drop policy if exists sales_inquiries_super_admin_update on public.sales_inquiries;
create policy sales_inquiries_super_admin_update on public.sales_inquiries for update to authenticated using (public.is_super_admin((select auth.uid()))) with check (public.is_super_admin((select auth.uid())));
drop trigger if exists set_updated_at on public.sales_inquiries;
create trigger set_updated_at before update on public.sales_inquiries for each row execute function public.update_updated_at();

-- ───────────── Server-only integration secrets ─────────────
-- Client secrets and access tokens live here, never in integrations.config
-- (which org members can read). No policy and no grant: only the service
-- role (edge functions) reaches this table.
create table if not exists public.integration_secrets (
  integration_id uuid primary key references public.integrations(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  provider text not null,
  secret jsonb not null default '{}'::jsonb,
  access_token text,
  token_expires_at timestamptz,
  updated_at timestamptz not null default now()
);
create index if not exists integration_secrets_org_idx on public.integration_secrets (org_id, provider);
alter table public.integration_secrets enable row level security;
revoke all on public.integration_secrets from anon, authenticated;

-- Connection / renewal log (never contains secrets).
create table if not exists public.integration_logs (
  id bigint generated always as identity primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  provider text not null,
  event text not null,
  ok boolean not null,
  message text,
  created_at timestamptz not null default now()
);
create index if not exists integration_logs_org_idx on public.integration_logs (org_id, provider, created_at desc);
alter table public.integration_logs enable row level security;
revoke insert, update, delete on public.integration_logs from anon, authenticated;
drop policy if exists integration_logs_select_own on public.integration_logs;
create policy integration_logs_select_own on public.integration_logs for select to authenticated using (org_id = public.user_org_id());

-- ───────────── External ids for synced records ─────────────
alter table public.contacts add column if not exists external_source text, add column if not exists external_id text;
alter table public.orders add column if not exists external_source text, add column if not exists external_id text;
alter table public.products add column if not exists external_source text, add column if not exists external_id text;
create unique index if not exists contacts_external_uidx on public.contacts (org_id, external_source, external_id) where external_id is not null;
create unique index if not exists orders_external_uidx on public.orders (org_id, external_source, external_id) where external_id is not null;
create unique index if not exists products_external_uidx on public.products (org_id, external_source, external_id) where external_id is not null;

-- ───────────── White label (Enterprise) ─────────────
create table if not exists public.org_white_label (
  org_id uuid primary key references public.organizations(id) on delete cascade,
  -- Workspace served on the customer's own hostname (e.g. crm.theircompany.com)
  custom_domain text unique check (custom_domain is null or custom_domain ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'),
  domain_status text not null default 'none' check (domain_status in ('none', 'pending', 'active', 'error')),
  domain_records jsonb not null default '[]'::jsonb,
  domain_checked_at timestamptz,
  -- E-mails sent from the customer's own domain
  email_domain text check (email_domain is null or email_domain ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'),
  email_provider_id text,
  email_status text not null default 'none' check (email_status in ('none', 'pending', 'verified', 'failed')),
  email_records jsonb not null default '[]'::jsonb,
  email_checked_at timestamptz,
  from_name text check (from_name is null or length(from_name) <= 80),
  from_local text not null default 'hello' check (from_local ~ '^[a-z0-9][a-z0-9._-]{0,40}$'),
  reply_to text check (reply_to is null or reply_to ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  -- Branding
  brand_name text check (brand_name is null or length(brand_name) <= 60),
  brand_color text check (brand_color is null or brand_color ~ '^#[0-9a-fA-F]{6}$'),
  favicon_url text check (favicon_url is null or length(favicon_url) <= 500),
  support_email text check (support_email is null or support_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  hide_platform_branding boolean not null default true,
  updated_at timestamptz not null default now()
);
alter table public.org_white_label enable row level security;
revoke all on public.org_white_label from anon;
drop policy if exists org_white_label_select_own on public.org_white_label;
create policy org_white_label_select_own on public.org_white_label for select to authenticated using (org_id = public.user_org_id() or public.is_super_admin((select auth.uid())));
-- Writes go through the white-label edge function (plan + role checks,
-- DNS provisioning), never straight from the browser.
revoke insert, update, delete on public.org_white_label from authenticated;
drop trigger if exists set_updated_at on public.org_white_label;
create trigger set_updated_at before update on public.org_white_label for each row execute function public.update_updated_at();

-- Public branding for a sign-in page served on a custom domain or on
-- <slug>.liafrik.com. Only Enterprise custom domains that are active.
create or replace function public.get_org_public_profile_by_host(p_host text)
returns jsonb language sql stable security definer set search_path to 'public' as $$
  select jsonb_build_object(
    'name', coalesce(w.brand_name, o.name),
    'logo_url', o.logo_url,
    'slug', o.slug,
    'brand_color', w.brand_color,
    'favicon_url', w.favicon_url,
    'hide_platform_branding', w.hide_platform_branding,
    'support_email', w.support_email)
  from public.org_white_label w
  join public.organizations o on o.id = w.org_id
  where w.custom_domain = lower(p_host) and w.domain_status = 'active' and o.plan = 'enterprise';
$$;
grant execute on function public.get_org_public_profile_by_host(text) to anon, authenticated;

create or replace function public.get_org_public_profile(p_slug text)
returns jsonb language sql stable security definer set search_path to 'public' as $$
  select jsonb_build_object(
    'name', coalesce(case when o.plan = 'enterprise' then w.brand_name end, o.name),
    'logo_url', case when o.branding_enabled or o.plan = 'enterprise' then o.logo_url end,
    'slug', o.slug,
    'brand_color', case when o.plan = 'enterprise' then w.brand_color end,
    'favicon_url', case when o.plan = 'enterprise' then w.favicon_url end,
    'hide_platform_branding', coalesce(o.plan = 'enterprise' and w.hide_platform_branding, false),
    'support_email', case when o.plan = 'enterprise' then w.support_email end)
  from public.organizations o
  left join public.org_white_label w on w.org_id = o.id
  where o.slug = lower(p_slug) and o.plan in ('pro', 'enterprise');
$$;
