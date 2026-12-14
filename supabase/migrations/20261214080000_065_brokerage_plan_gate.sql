-- 065 — The brokerage suite is a plan feature of its own ("brokerage": Pro and
-- Enterprise), enforced in SQL like every other gated feature (migration 029).
create or replace function public.org_plan_has_feature(target_org_id uuid, feature text)
returns boolean language sql stable security definer set search_path to 'public' as $function$
  select
    public.is_super_admin(auth.uid())
    or public.is_platform_exempt(auth.uid())
    or case (select plan from public.organizations where id = target_org_id)
         when 'starter' then false
         when 'growth' then feature in ('quotesInvoicing', 'tickets', 'workflowAutomation', 'webhooks', 'apiAccess', 'reviews')
         when 'pro' then feature in ('quotesInvoicing', 'tickets', 'workflowAutomation', 'webhooks', 'apiAccess', 'knowledgeBase', 'reviews', 'workspaceControls', 'liveEvents', 'brokerage')
         when 'enterprise' then true
         else false
       end;
$function$;

-- Brokerage mode can only be switched on with the plan.
create or replace function public.set_business_type(p_type text)
returns text language plpgsql security definer set search_path = public as $$
declare v_org uuid := public.user_org_id();
begin
  if p_type not in ('company', 'brokerage') then raise exception 'Unknown business type'; end if;
  if v_org is null or not public.org_role_in(array['owner', 'admin']) then
    raise exception 'Only the owner or an admin can change the business type';
  end if;
  if p_type = 'brokerage' and not public.org_plan_has_feature(v_org, 'brokerage') then
    raise exception 'The brokerage suite needs the Pro or Enterprise plan';
  end if;
  update public.organizations set business_type = p_type, updated_at = now() where id = v_org;
  if p_type = 'brokerage' then perform public.seed_brokerage_roles(); end if;
  insert into public.audit_logs (org_id, actor_type, actor_id, action, entity_type, entity_id, changes, source)
    values (v_org, 'user', auth.uid(), 'update', 'organization', v_org, jsonb_build_object('business_type', p_type), 'workspace');
  return p_type;
end $$;

-- Writes from the browser need the plan (reads stay open so data is never lost after a downgrade).
create policy trader_profiles_plan_insert on public.trader_profiles as restrictive for insert to authenticated
  with check (public.org_plan_has_feature(org_id, 'brokerage'));
create policy trader_profiles_plan_update on public.trader_profiles as restrictive for update to authenticated
  using (public.org_plan_has_feature(org_id, 'brokerage')) with check (public.org_plan_has_feature(org_id, 'brokerage'));
create policy agent_status_plan_insert on public.agent_status as restrictive for insert to authenticated
  with check (public.org_plan_has_feature(org_id, 'brokerage'));
create policy agent_status_plan_update on public.agent_status as restrictive for update to authenticated
  using (public.org_plan_has_feature(org_id, 'brokerage'));
create policy kyc_docs_plan_insert on storage.objects as restrictive for insert to authenticated
  with check (bucket_id <> 'kyc-documents' or public.org_plan_has_feature(public.user_org_id(), 'brokerage'));
