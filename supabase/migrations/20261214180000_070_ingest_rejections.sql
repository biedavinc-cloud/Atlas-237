-- 070: keep a trace of deliveries a trading platform sent but Atlas refused (bad signature, stale timestamp…),
-- so the connection card can say exactly why instead of a generic error. No secret, no payload body is stored.
alter table public.trading_connections
  add column if not exists rejected_count integer not null default 0,
  add column if not exists last_rejected_at timestamptz,
  add column if not exists last_rejection jsonb;

comment on column public.trading_connections.last_rejection is
  'Last refused inbound delivery: {reason, event_type, delivery_id, endpoint, timestamp_age_s}. Written by events-ingest only.';
