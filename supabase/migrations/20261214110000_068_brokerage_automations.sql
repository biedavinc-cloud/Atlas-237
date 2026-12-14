-- 068 — Brokerage automations (informative, never a pressure on the client).
-- Rules live in organizations.workspace_settings.brokerage_rules (Workspace page):
--   ftd_task (default on)        first deposit → welcome task for the retention (or sales) agent + note to managers
--   withdrawal_alert (on)        withdrawal requested → notification to owner / admin / manager / finance
--   missed_call_task (on)        missed call event → call-back task for the client's agent
--   margin_alert (on)            margin call / stop-out event → notification to the client's agent
--   inactive_days (14, 0 = off)  daily: traders with an FTD and no trade for N days → follow-up task (once per period)
create or replace function public.brokerage_rule(p_org uuid, p_key text, p_default text)
returns text language sql stable security definer set search_path = public as $$
  select coalesce((select workspace_settings -> 'brokerage_rules' ->> p_key from public.organizations where id = p_org and business_type = 'brokerage'), case when exists (select 1 from public.organizations where id = p_org and business_type = 'brokerage') then p_default else 'off' end);
$$;
revoke all on function public.brokerage_rule(uuid, text, text) from public, anon, authenticated;

create or replace function public.trader_agent(p_contact uuid)
returns uuid language sql stable security definer set search_path = public as $$
  select coalesce(case when tp.ftd_at is not null then tp.retention_agent_id end, tp.sales_agent_id, c.owner_id)
    from public.contacts c left join public.trader_profiles tp on tp.contact_id = c.id where c.id = p_contact;
$$;
revoke all on function public.trader_agent(uuid) from public, anon, authenticated;

create or replace function public.notify_org_roles(p_org uuid, p_roles text[], p_title text, p_message text, p_link text, p_type text default 'info')
returns void language sql security definer set search_path = public as $$
  insert into public.notifications (org_id, user_id, type, title, message, link)
  select p_org, p.id, p_type, left(p_title, 200), left(p_message, 500), p_link
    from public.profiles p where p.org_id = p_org and coalesce(p.role, 'member') = any (p_roles) and coalesce(p.active, true);
$$;
revoke all on function public.notify_org_roles(uuid, text[], text, text, text, text) from public, anon, authenticated;

-- FTD → welcome task + managers informed
create or replace function public.brokerage_on_ftd()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_agent uuid; v_name text;
begin
  if old.ftd_at is not null or new.ftd_at is null or public.brokerage_rule(new.org_id, 'ftd_task', 'on') <> 'on' then return null; end if;
  v_agent := coalesce(new.retention_agent_id, new.sales_agent_id);
  select trim(coalesce(first_name, '') || ' ' || coalesce(last_name, '')) into v_name from public.contacts where id = new.contact_id;
  insert into public.tasks (org_id, title, description, priority, status, assignee_id, due_date, related_type, related_id, tags)
  values (new.org_id, left('Accueillir ' || coalesce(nullif(v_name, ''), 'le nouveau client') || ' (premier dépôt)', 200),
          'Premier dépôt confirmé par la plateforme : ' || coalesce(new.ftd_amount::text, '') || ' ' || coalesce(new.currency, '') || '. Présentez-vous et vérifiez que le client sait utiliser son compte.',
          'high', 'pending', v_agent, now() + interval '1 day', 'contact', new.contact_id, array['ftd', 'automation']);
  perform public.notify_org_roles(new.org_id, array['owner', 'admin', 'manager'], 'Nouveau FTD : ' || coalesce(nullif(v_name, ''), 'trader'),
          coalesce(new.ftd_amount::text, '') || ' ' || coalesce(new.currency, ''), '/app/traders/' || new.contact_id, 'success');
  return null;
end $$;
drop trigger if exists brokerage_ftd on public.trader_profiles;
create trigger brokerage_ftd after update of ftd_at on public.trader_profiles for each row execute function public.brokerage_on_ftd();

-- Withdrawal requested → managers and finance informed (the platform executes it, never Atlas)
create or replace function public.brokerage_on_withdrawal()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_name text;
begin
  if new.kind <> 'withdrawal' or new.status not in ('pending', 'processing') or (tg_op = 'UPDATE' and old.status = new.status)
     or public.brokerage_rule(new.org_id, 'withdrawal_alert', 'on') <> 'on' then return null; end if;
  if tg_op = 'UPDATE' and old.status in ('pending', 'processing') then return null; end if;
  select trim(coalesce(first_name, '') || ' ' || coalesce(last_name, '')) into v_name from public.contacts where id = new.contact_id;
  perform public.notify_org_roles(new.org_id, array['owner', 'admin', 'manager', 'finance'],
          'Demande de retrait : ' || new.amount::text || ' ' || coalesce(new.currency, ''),
          coalesce(nullif(v_name, ''), 'Trader') || ' · ' || upper(new.platform) || ' · à traiter sur la plateforme',
          case when new.contact_id is not null then '/app/traders/' || new.contact_id else '/app/brokerage' end, 'warning');
  return null;
end $$;
drop trigger if exists brokerage_withdrawal on public.trading_transactions;
create trigger brokerage_withdrawal after insert or update of status on public.trading_transactions for each row execute function public.brokerage_on_withdrawal();

-- Missed call → call-back task; margin call / stop-out → agent informed
create or replace function public.brokerage_on_customer_event()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_agent uuid; v_name text;
begin
  if new.contact_id is null then return null; end if;
  if new.event_type = 'call_missed' and public.brokerage_rule(new.org_id, 'missed_call_task', 'on') = 'on' then
    v_agent := public.trader_agent(new.contact_id);
    select trim(coalesce(first_name, '') || ' ' || coalesce(last_name, '')) into v_name from public.contacts where id = new.contact_id;
    if not exists (select 1 from public.tasks t where t.org_id = new.org_id and t.related_id = new.contact_id and 'missed_call' = any (t.tags) and t.status <> 'completed' and t.created_at > now() - interval '1 day') then
      insert into public.tasks (org_id, title, description, priority, status, assignee_id, due_date, related_type, related_id, tags)
      values (new.org_id, left('Rappeler ' || coalesce(nullif(v_name, ''), 'le client') || ' (appel manqué)', 200), 'Appel entrant manqué. Rappelez dès que possible.',
              'high', 'pending', v_agent, now() + interval '2 hours', 'contact', new.contact_id, array['missed_call', 'automation']);
    end if;
  elsif new.event_type in ('position_margin_call', 'position_stop_out', 'margin_call') and public.brokerage_rule(new.org_id, 'margin_alert', 'on') = 'on' then
    v_agent := public.trader_agent(new.contact_id);
    if v_agent is not null then
      insert into public.notifications (org_id, user_id, type, title, message, link)
      values (new.org_id, v_agent, 'warning', left(coalesce(new.title, 'Alerte de marge'), 200), 'Information pour le suivi du client, sans pression commerciale.', '/app/traders/' || new.contact_id);
    end if;
  end if;
  return null;
end $$;
drop trigger if exists brokerage_customer_event on public.customer_events;
create trigger brokerage_customer_event after insert on public.customer_events for each row execute function public.brokerage_on_customer_event();

-- Daily: inactive traders → one follow-up task per period
create or replace function public.brokerage_daily_rules()
returns integer language plpgsql security definer set search_path = public as $$
declare v_org record; v_days int; v_n int := 0; v_add int;
begin
  for v_org in select id from public.organizations where business_type = 'brokerage' loop
    v_days := coalesce(nullif(public.brokerage_rule(v_org.id, 'inactive_days', '14'), '')::int, 14);
    if v_days <= 0 then continue; end if;
    insert into public.tasks (org_id, title, description, priority, status, assignee_id, due_date, related_type, related_id, tags)
    select tp.org_id, left('Prendre des nouvelles de ' || coalesce(nullif(trim(coalesce(c.first_name, '') || ' ' || coalesce(c.last_name, '')), ''), 'ce trader'), 200),
           'Aucun trade depuis ' || v_days || ' jours. Un simple point de suivi, sans pression.', 'medium', 'pending',
           coalesce(tp.retention_agent_id, tp.sales_agent_id, c.owner_id), now() + interval '2 days', 'contact', tp.contact_id, array['inactive', 'automation']
      from public.trader_profiles tp join public.contacts c on c.id = tp.contact_id and c.deleted_at is null
     where tp.org_id = v_org.id and tp.ftd_at is not null and tp.lifecycle_status not in ('closed')
       and coalesce(tp.last_trade_at, tp.ftd_at) < now() - make_interval(days => v_days)
       and not exists (select 1 from public.tasks t where t.org_id = tp.org_id and t.related_id = tp.contact_id and 'inactive' = any (t.tags) and t.created_at > now() - make_interval(days => v_days))
     limit 300;
    get diagnostics v_add = row_count;
    v_n := v_n + v_add;
  end loop;
  return v_n;
end $$;
revoke all on function public.brokerage_daily_rules() from public, anon, authenticated;

select cron.unschedule('brokerage-daily') where exists (select 1 from cron.job where jobname = 'brokerage-daily');
select cron.schedule('brokerage-daily', '17 6 * * *', $$ select public.brokerage_daily_rules(); $$);
