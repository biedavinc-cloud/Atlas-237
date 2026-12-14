-- 073: RLS speed (Supabase advisor "auth_rls_initplan").
-- Policies that call auth.uid() / user_org_id() / is_super_admin(auth.uid()) directly are re-evaluated
-- for EVERY row. Wrapped in a scalar sub-select they are evaluated once per query (an InitPlan).
-- Same conditions, same results: only the evaluation strategy changes. Idempotent: an already
-- wrapped call is left as it is. Row-dependent calls (can_see_record(owner_id)…) are not touched.
do $$
declare
  p record;
  v_qual text; v_check text; v_sql text;
  n_done int := 0; n_skip int := 0;
  function_re constant text := '(?<![Ss][Ee][Ll][Ee][Cc][Tt] )';
begin
  for p in
    select schemaname, tablename, policyname, qual, with_check
      from pg_policies
     where schemaname in ('public', 'storage')
       and (coalesce(qual, '') || ' ' || coalesce(with_check, '')) ~* '(auth\.uid\(\)|user_org_id\(\))'
  loop
    v_qual := p.qual; v_check := p.with_check;
    -- is_super_admin(auth.uid()) → (select is_super_admin((select auth.uid())))
    v_qual  := regexp_replace(v_qual,  function_re || '(public\.)?is_super_admin\(auth\.uid\(\)\)', '(select public.is_super_admin((select auth.uid())))', 'g');
    v_check := regexp_replace(v_check, function_re || '(public\.)?is_super_admin\(auth\.uid\(\)\)', '(select public.is_super_admin((select auth.uid())))', 'g');
    -- bare auth.uid() / user_org_id()
    v_qual  := regexp_replace(v_qual,  function_re || '(?<!\(select )auth\.uid\(\)', '(select auth.uid())', 'g');
    v_check := regexp_replace(v_check, function_re || '(?<!\(select )auth\.uid\(\)', '(select auth.uid())', 'g');
    v_qual  := regexp_replace(v_qual,  function_re || '(public\.)?user_org_id\(\)', '(select public.user_org_id())', 'g');
    v_check := regexp_replace(v_check, function_re || '(public\.)?user_org_id\(\)', '(select public.user_org_id())', 'g');
    if v_qual is not distinct from p.qual and v_check is not distinct from p.with_check then continue; end if;
    v_sql := format('alter policy %I on %I.%I', p.policyname, p.schemaname, p.tablename);
    if v_qual is not null then v_sql := v_sql || format(' using (%s)', v_qual); end if;
    if v_check is not null then v_sql := v_sql || format(' with check (%s)', v_check); end if;
    begin
      execute v_sql;
      n_done := n_done + 1;
    exception when others then
      n_skip := n_skip + 1;
      raise notice 'skipped %.%.%: %', p.schemaname, p.tablename, p.policyname, sqlerrm;
    end;
  end loop;
  raise notice 'rls initplan: % policies rewritten, % skipped', n_done, n_skip;
end $$;
