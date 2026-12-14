-- 072: dialer webhooks (edge function telephony-webhook). The token lives in connector_secrets
-- (kind telephony, key webhook_token); the connection only records when the last event arrived.
alter table public.telephony_connections add column if not exists last_event_at timestamptz;
-- call activities are looked up by the provider's call id (click-to-call + webhook = one activity)
create index if not exists activities_call_id_idx on public.activities (org_id, (metadata->>'call_id')) where type = 'call';
create index if not exists customer_events_org_external_idx on public.customer_events (org_id, external_id) where external_id is not null;
