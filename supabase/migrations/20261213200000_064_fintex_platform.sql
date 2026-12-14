-- 064 — Fintex Capital as a first-class trading platform (two-way connector:
-- signed webhook envelopes + REST /api/crm/v1). Existing "Fintex" connections
-- created as "custom" become "fintex" (their event key is kept).
alter table public.trading_connections drop constraint if exists trading_connections_platform_check;
alter table public.trading_connections add constraint trading_connections_platform_check
  check (platform in ('fintex', 'mt4', 'mt5', 'ctrader', 'dxtrade', 'matchtrader', 'tradingview', 'custom'));

update public.trading_connections
   set platform = 'fintex', mode = 'api', base_url = coalesce(base_url, 'https://fintexcapital.vip'),
       status = case when status = 'connected' then 'configuration_required' else status end, updated_at = now()
 where platform = 'custom' and label ilike '%fintex%';
