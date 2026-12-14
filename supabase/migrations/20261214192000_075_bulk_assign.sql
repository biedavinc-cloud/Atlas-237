-- 075: bulk assignment from the lists (leads, contacts, deals, traders).
-- assign_records / distribute_records keep their signatures and rules (owner/admin/manager,
-- same organization only) and gain:
--   * 'traders_sales' / 'traders_retention': p_ids are contact ids, sets trader_profiles agents
--     (needs the brokerage plan; guard_trader_profile already restricts agent changes to managers);
--   * one notification per assignee ("12 leads vous ont été attribués") instead of silence.

create or replace function public.notify_assignments(p_org uuid, p_table text, p_counts jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare k text; v int; label text; link text;
begin
  label := case p_table when 'leads' then 'lead(s)' when 'contacts' then 'contact(s)' when 'deals' then 'affaire(s)'
                        when 'traders_sales' then 'trader(s) (vente)' else 'trader(s) (rétention)' end;
  link := case p_table when 'leads' then '/app/leads' when 'contacts' then '/app/contacts' when 'deals' then '/app/deals' else '/app/traders' end;
  for k, v in select key, value::int from jsonb_each_text(p_counts) loop
    if k is null or k = '' or v <= 0 or k::uuid = auth.uid() then continue; end if;
    insert into public.notifications (org_id, user_id, type, title, message, link)
    values (p_org, k::uuid, 'info', left(v || ' ' || label || ' vous ont été attribué(s)', 200),
            'Attribution faite par votre manager. Ouvrez la liste pour les traiter.', link);
  end loop;
end $$;
revoke all on function public.notify_assignments(uuid, text, jsonb) from public, anon, authenticated;

create or replace function public.assign_records(p_table text, p_ids uuid[], p_user uuid)
returns int language plpgsql security definer set search_path = public as $$
declare v_org uuid := public.user_org_id(); v_role text; n int;
begin
  select role into v_role from public.profiles where id = auth.uid();
  if v_org is null or coalesce(v_role, '') not in ('owner', 'admin', 'manager') then raise exception 'Only an owner, admin or manager can distribute records'; end if;
  if p_table in ('traders_sales', 'traders_retention') then
    if not public.org_plan_has_feature(v_org, 'brokerage') then raise exception 'Trader assignment is part of the brokerage plans'; end if;
  elsif not public.org_plan_has_feature(v_org, 'workspaceControls') then raise exception 'Distribution is part of the Pro and Enterprise plans'; end if;
  if p_user is not null and not exists (select 1 from public.profiles where id = p_user and org_id = v_org) then raise exception 'That person is not in your organization'; end if;
  if coalesce(array_length(p_ids, 1), 0) > 5000 then raise exception 'At most 5 000 records at a time'; end if;
  if p_table = 'leads' then
    update public.leads set assigned_to = p_user, updated_at = now() where org_id = v_org and id = any (p_ids);
  elsif p_table = 'contacts' then
    update public.contacts set owner_id = p_user, updated_at = now() where org_id = v_org and id = any (p_ids);
  elsif p_table = 'deals' then
    update public.deals set owner_id = p_user, updated_at = now() where org_id = v_org and id = any (p_ids);
  elsif p_table = 'traders_sales' then
    update public.trader_profiles set sales_agent_id = p_user, updated_at = now() where org_id = v_org and contact_id = any (p_ids);
  elsif p_table = 'traders_retention' then
    update public.trader_profiles set retention_agent_id = p_user, updated_at = now() where org_id = v_org and contact_id = any (p_ids);
  else raise exception 'Unknown table';
  end if;
  get diagnostics n = row_count;
  if p_user is not null and n > 0 then perform public.notify_assignments(v_org, p_table, jsonb_build_object(p_user::text, n)); end if;
  return n;
end $$;

create or replace function public.distribute_records(p_table text, p_ids uuid[], p_users uuid[])
returns int language plpgsql security definer set search_path = public as $$
declare v_org uuid := public.user_org_id(); v_role text; n int := 0; i int; k int; u uuid; counts jsonb := '{}'::jsonb;
begin
  select role into v_role from public.profiles where id = auth.uid();
  if v_org is null or coalesce(v_role, '') not in ('owner', 'admin', 'manager') then raise exception 'Only an owner, admin or manager can distribute records'; end if;
  if p_table not in ('leads', 'contacts', 'deals', 'traders_sales', 'traders_retention') then raise exception 'Unknown table'; end if;
  if p_table in ('traders_sales', 'traders_retention') then
    if not public.org_plan_has_feature(v_org, 'brokerage') then raise exception 'Trader assignment is part of the brokerage plans'; end if;
  elsif not public.org_plan_has_feature(v_org, 'workspaceControls') then raise exception 'Distribution is part of the Pro and Enterprise plans'; end if;
  if coalesce(array_length(p_users, 1), 0) = 0 then raise exception 'Pick at least one person'; end if;
  if coalesce(array_length(p_ids, 1), 0) > 5000 then raise exception 'At most 5 000 records at a time'; end if;
  if exists (select 1 from unnest(p_users) x where not exists (select 1 from public.profiles where id = x and org_id = v_org)) then
    raise exception 'Someone in the list is not in your organization';
  end if;
  k := array_length(p_users, 1);
  for i in 1 .. coalesce(array_length(p_ids, 1), 0) loop
    u := p_users[((i - 1) % k) + 1];
    if p_table = 'leads' then
      update public.leads set assigned_to = u, updated_at = now() where org_id = v_org and id = p_ids[i];
    elsif p_table = 'contacts' then
      update public.contacts set owner_id = u, updated_at = now() where org_id = v_org and id = p_ids[i];
    elsif p_table = 'deals' then
      update public.deals set owner_id = u, updated_at = now() where org_id = v_org and id = p_ids[i];
    elsif p_table = 'traders_sales' then
      update public.trader_profiles set sales_agent_id = u, updated_at = now() where org_id = v_org and contact_id = p_ids[i];
    else
      update public.trader_profiles set retention_agent_id = u, updated_at = now() where org_id = v_org and contact_id = p_ids[i];
    end if;
    if found then
      n := n + 1;
      counts := jsonb_set(counts, array[u::text], to_jsonb(coalesce((counts->>u::text)::int, 0) + 1));
    end if;
  end loop;
  perform public.notify_assignments(v_org, p_table, counts);
  return n;
end $$;
revoke all on function public.assign_records(text, uuid[], uuid), public.distribute_records(text, uuid[], uuid[]) from public, anon;
grant execute on function public.assign_records(text, uuid[], uuid), public.distribute_records(text, uuid[], uuid[]) to authenticated;
