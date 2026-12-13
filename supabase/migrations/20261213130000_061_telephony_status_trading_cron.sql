-- 061 — "configured" status for SIP trunks / providers without a verification
-- API (parameters saved, not verifiable by an HTTP call), and the scheduled
-- trading sync (every 10 minutes, same Vault secret as run-scheduled-workflows).
alter table public.telephony_connections drop constraint if exists telephony_connections_status_check;
alter table public.telephony_connections add constraint telephony_connections_status_check
  check (status in ('connected', 'configured', 'configuration_required', 'api_access_required', 'development_required', 'error', 'disabled'));

select cron.unschedule('trading-sync') where exists (select 1 from cron.job where jobname = 'trading-sync');
select cron.schedule('trading-sync', '*/10 * * * *', $$
  select net.http_post(
    url := 'https://wmajotxkrbriudqrkuxr.supabase.co/functions/v1/trading-connector',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'atlas_cron_secret' limit 1)
    ),
    body := '{"action":"sync_due"}'::jsonb
  );
$$);
