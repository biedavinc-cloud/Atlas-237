-- 071: call results (dispositions) for the contact center.
-- The list is per workspace (workspace_settings.call_dispositions), with a sensible default for brokerages.
-- An agent records the result of a call (placed from Atlas or by hand): it is stored on the call activity,
-- can schedule a call-back task, can flag "do not call", and puts the agent back to "available".

create or replace function public.default_call_dispositions()
returns jsonb language sql immutable as $$
  select '[
    {"key":"interested","fr":"Intéressé","en":"Interested","kind":"positive"},
    {"key":"deposit_promised","fr":"Dépôt promis","en":"Deposit promised","kind":"positive","callback":true},
    {"key":"callback","fr":"À rappeler","en":"Call back","kind":"neutral","callback":true},
    {"key":"no_answer","fr":"Pas de réponse","en":"No answer","kind":"neutral"},
    {"key":"voicemail","fr":"Messagerie","en":"Voicemail","kind":"neutral"},
    {"key":"busy","fr":"Occupé","en":"Busy","kind":"neutral"},
    {"key":"not_interested","fr":"Pas intéressé","en":"Not interested","kind":"negative"},
    {"key":"wrong_number","fr":"Mauvais numéro","en":"Wrong number","kind":"negative"},
    {"key":"do_not_call","fr":"Ne plus appeler","en":"Do not call","kind":"negative","dnc":true}
  ]'::jsonb
$$;

create or replace function public.org_call_dispositions(p_org uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(
    (select case when jsonb_typeof(o.workspace_settings->'call_dispositions') = 'array'
                  and jsonb_array_length(o.workspace_settings->'call_dispositions') > 0
             then o.workspace_settings->'call_dispositions' end
       from public.organizations o where o.id = p_org),
    public.default_call_dispositions())
$$;
revoke all on function public.org_call_dispositions(uuid) from public, anon;
grant execute on function public.org_call_dispositions(uuid) to authenticated;

create or replace function public.log_call_outcome(
  p_disposition text,
  p_activity_id uuid default null,
  p_contact_id uuid default null,
  p_lead_id uuid default null,
  p_note text default null,
  p_callback_at timestamptz default null,
  p_duration_s integer default null
) returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_org uuid := public.user_org_id();
  v_role text;
  v_disp jsonb;
  v_act public.activities%rowtype;
  v_id uuid;
  v_name text;
  v_label text;
begin
  if v_uid is null or v_org is null then raise exception 'Not signed in'; end if;
  select role into v_role from public.profiles where id = v_uid;
  select d into v_disp from jsonb_array_elements(public.org_call_dispositions(v_org)) d where d->>'key' = p_disposition;
  if v_disp is null then raise exception 'Unknown call result'; end if;
  v_label := coalesce(v_disp->>'fr', p_disposition);

  if p_activity_id is not null then
    select * into v_act from public.activities where id = p_activity_id and org_id = v_org and type = 'call';
    if not found then raise exception 'Call not found'; end if;
    if v_act.user_id is distinct from v_uid and coalesce(v_role, '') not in ('owner', 'admin', 'manager', 'qc') then
      raise exception 'Only the agent of this call or a manager can record its result';
    end if;
    update public.activities
       set metadata = coalesce(metadata, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
             'disposition', p_disposition, 'disposition_kind', v_disp->>'kind', 'disposition_by', v_uid,
             'disposition_at', now(), 'note', nullif(btrim(coalesce(p_note, '')), ''),
             'duration', case when p_duration_s is not null and coalesce((metadata->>'duration')::numeric, 0) = 0 then p_duration_s end)),
           description = coalesce(nullif(btrim(coalesce(p_note, '')), ''), description),
           title = left(coalesce(title, 'Appel') || ' · ' || v_label, 200)
     where id = p_activity_id
     returning * into v_act;
    v_id := v_act.id;
  else
    -- A call made outside Atlas (desk phone, mobile): the record must be visible to the agent.
    if p_contact_id is not null then
      if not exists (select 1 from public.contacts_v where id = p_contact_id) then raise exception 'Record not found'; end if;
    elsif p_lead_id is not null then
      if not exists (select 1 from public.leads_v where id = p_lead_id) then raise exception 'Record not found'; end if;
    else
      raise exception 'Choose a contact or a lead';
    end if;
    insert into public.activities (org_id, contact_id, lead_id, user_id, type, title, description, status, completed_at, performed_by, metadata)
    values (v_org, p_contact_id, p_lead_id, v_uid, 'call', left('Appel · ' || v_label, 200), nullif(btrim(coalesce(p_note, '')), ''),
            'completed', now(), 'user',
            jsonb_strip_nulls(jsonb_build_object('direction', 'outbound', 'source', 'manual', 'disposition', p_disposition,
              'disposition_kind', v_disp->>'kind', 'disposition_by', v_uid, 'disposition_at', now(), 'duration', p_duration_s)))
    returning * into v_act;
    v_id := v_act.id;
  end if;

  if p_callback_at is not null then
    if p_callback_at < now() - interval '5 minutes' then raise exception 'The call-back time is in the past'; end if;
    select coalesce(nullif(btrim(coalesce(c.first_name, '') || ' ' || coalesce(c.last_name, '')), ''), 'le client') into v_name
      from public.contacts c where c.id = v_act.contact_id;
    insert into public.tasks (org_id, title, description, priority, status, assignee_id, due_date, related_type, related_id, tags, created_by)
    values (v_org, left('Rappeler ' || coalesce(v_name, 'la piste') || ' (' || v_label || ')', 200),
            nullif(btrim(coalesce(p_note, '')), ''), 'high', 'pending', v_uid, p_callback_at,
            case when v_act.contact_id is not null then 'contact' else 'lead' end, coalesce(v_act.contact_id, v_act.lead_id),
            array['callback', 'call_result'], v_uid);
  end if;

  if coalesce((v_disp->>'dnc')::boolean, false) and v_act.contact_id is not null then
    update public.contacts set custom_fields = coalesce(custom_fields, '{}'::jsonb) || jsonb_build_object('do_not_call', true, 'do_not_call_at', now())
     where id = v_act.contact_id and org_id = v_org;
  end if;

  -- Wrap-up done: the agent is free again (only if the CRM, not a dialer, set the current state).
  insert into public.agent_status (user_id, org_id, status, source, updated_at) values (v_uid, v_org, 'available', 'crm', now())
  on conflict (user_id) do update set status = 'available', source = 'crm', updated_at = now()
   where public.agent_status.status in ('on_call', 'wrap_up');
  return v_id;
end $$;
revoke all on function public.log_call_outcome(text, uuid, uuid, uuid, text, timestamptz, integer) from public, anon;
grant execute on function public.log_call_outcome(text, uuid, uuid, uuid, text, timestamptz, integer) to authenticated;

-- Admins edit the list from Workspace: validate its shape so the contact center never breaks.
create or replace function public.set_call_dispositions(p_list jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_org uuid := public.user_org_id(); v_role text; v_clean jsonb := '[]'::jsonb; e jsonb; k text;
begin
  select role into v_role from public.profiles where id = auth.uid();
  if v_org is null or coalesce(v_role, '') not in ('owner', 'admin') then raise exception 'Only an owner or admin can change call results'; end if;
  if p_list is null or jsonb_typeof(p_list) <> 'array' then raise exception 'Expected a list'; end if;
  if jsonb_array_length(p_list) > 30 then raise exception 'At most 30 call results'; end if;
  for e in select * from jsonb_array_elements(p_list) loop
    k := lower(regexp_replace(coalesce(e->>'key', ''), '[^a-zA-Z0-9_]+', '_', 'g'));
    if k = '' or coalesce(btrim(e->>'fr'), '') = '' then raise exception 'Each call result needs a key and a French label'; end if;
    if exists (select 1 from jsonb_array_elements(v_clean) x where x->>'key' = k) then raise exception 'Duplicate call result: %', k; end if;
    v_clean := v_clean || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'key', left(k, 40), 'fr', left(btrim(e->>'fr'), 60), 'en', left(coalesce(nullif(btrim(e->>'en'), ''), btrim(e->>'fr')), 60),
      'kind', case when e->>'kind' in ('positive', 'neutral', 'negative') then e->>'kind' else 'neutral' end,
      'callback', case when coalesce((e->>'callback')::boolean, false) then true end,
      'dnc', case when coalesce((e->>'dnc')::boolean, false) then true end)));
  end loop;
  if jsonb_array_length(v_clean) = 0 then v_clean := null; end if; -- empty = back to the default list
  update public.organizations
     set workspace_settings = case when v_clean is null then coalesce(workspace_settings, '{}'::jsonb) - 'call_dispositions'
                                   else coalesce(workspace_settings, '{}'::jsonb) || jsonb_build_object('call_dispositions', v_clean) end,
         updated_at = now()
   where id = v_org;
  return public.org_call_dispositions(v_org);
end $$;
revoke all on function public.set_call_dispositions(jsonb) from public, anon;
grant execute on function public.set_call_dispositions(jsonb) to authenticated;

create index if not exists activities_call_disposition_idx on public.activities (org_id, created_at desc) where type = 'call';
