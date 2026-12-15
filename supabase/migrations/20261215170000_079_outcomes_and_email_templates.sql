-- 079: a status after every interaction + e-mail templates.
--
-- 1. Statuses (the workspace's result list, 071) now apply to any interaction: call, e-mail, WhatsApp,
--    SMS, Telegram, meeting, note. Each entry may carry a scope ('call' = calls only, 'message' =
--    written messages only; none = everything) so only relevant statuses are suggested.
--    The latest status is kept on the contact / lead (last_outcome*), shown on the record and in lists.
-- 2. email_templates: reusable subject + body per workspace, with {{variables}} filled in when writing.

create or replace function public.default_call_dispositions()
returns jsonb language sql immutable set search_path = public as $$
  select '[
    {"key":"interested","fr":"Intéressé","en":"Interested","kind":"positive"},
    {"key":"deposit_promised","fr":"Dépôt promis","en":"Deposit promised","kind":"positive","callback":true},
    {"key":"meeting_booked","fr":"Rendez-vous fixé","en":"Meeting booked","kind":"positive","callback":true},
    {"key":"callback","fr":"À rappeler","en":"Call back","kind":"neutral","callback":true},
    {"key":"awaiting_reply","fr":"En attente de réponse","en":"Awaiting reply","kind":"neutral","scope":"message"},
    {"key":"no_answer","fr":"Pas de réponse","en":"No answer","kind":"neutral","scope":"call"},
    {"key":"voicemail","fr":"Messagerie","en":"Voicemail","kind":"neutral","scope":"call"},
    {"key":"busy","fr":"Occupé","en":"Busy","kind":"neutral","scope":"call"},
    {"key":"not_interested","fr":"Pas intéressé","en":"Not interested","kind":"negative"},
    {"key":"wrong_number","fr":"Mauvais numéro","en":"Wrong number","kind":"negative","scope":"call"},
    {"key":"do_not_call","fr":"Ne plus contacter","en":"Do not contact","kind":"negative","dnc":true}
  ]'::jsonb
$$;

-- The editor keeps the scope.
create or replace function public.set_call_dispositions(p_list jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_org uuid := public.user_org_id(); v_role text; v_clean jsonb := '[]'::jsonb; e jsonb; k text;
begin
  select role into v_role from public.profiles where id = auth.uid();
  if v_org is null or coalesce(v_role, '') not in ('owner', 'admin') then raise exception 'Only an owner or admin can change statuses'; end if;
  if p_list is null or jsonb_typeof(p_list) <> 'array' then raise exception 'Expected a list'; end if;
  if jsonb_array_length(p_list) > 30 then raise exception 'At most 30 statuses'; end if;
  for e in select * from jsonb_array_elements(p_list) loop
    k := lower(regexp_replace(coalesce(e->>'key', ''), '[^a-zA-Z0-9_]+', '_', 'g'));
    if k = '' or coalesce(btrim(e->>'fr'), '') = '' then raise exception 'Each status needs a key and a French label'; end if;
    if exists (select 1 from jsonb_array_elements(v_clean) x where x->>'key' = k) then raise exception 'Duplicate status: %', k; end if;
    v_clean := v_clean || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'key', left(k, 40), 'fr', left(btrim(e->>'fr'), 60), 'en', left(coalesce(nullif(btrim(e->>'en'), ''), btrim(e->>'fr')), 60),
      'kind', case when e->>'kind' in ('positive', 'neutral', 'negative') then e->>'kind' else 'neutral' end,
      'scope', case when e->>'scope' in ('call', 'message') then e->>'scope' end,
      'callback', case when coalesce((e->>'callback')::boolean, false) then true end,
      'dnc', case when coalesce((e->>'dnc')::boolean, false) then true end)));
  end loop;
  if jsonb_array_length(v_clean) = 0 then v_clean := null; end if;
  update public.organizations
     set workspace_settings = case when v_clean is null then coalesce(workspace_settings, '{}'::jsonb) - 'call_dispositions'
                                   else coalesce(workspace_settings, '{}'::jsonb) || jsonb_build_object('call_dispositions', v_clean) end,
         updated_at = now()
   where id = v_org;
  return public.org_call_dispositions(v_org);
end $$;
revoke all on function public.set_call_dispositions(jsonb) from public, anon;
grant execute on function public.set_call_dispositions(jsonb) to authenticated;

-- ── Latest status on the record ─────────────────────────────────────────────
alter table public.contacts add column if not exists last_outcome text,
  add column if not exists last_outcome_at timestamptz,
  add column if not exists last_outcome_by uuid references auth.users(id) on delete set null;
alter table public.leads add column if not exists last_outcome text,
  add column if not exists last_outcome_at timestamptz,
  add column if not exists last_outcome_by uuid references auth.users(id) on delete set null;
create index if not exists contacts_last_outcome_idx on public.contacts (org_id, last_outcome);
create index if not exists leads_last_outcome_idx on public.leads (org_id, last_outcome);
create index if not exists contacts_last_outcome_by_idx on public.contacts (last_outcome_by);
create index if not exists leads_last_outcome_by_idx on public.leads (last_outcome_by);

-- Only the outcome functions write these columns (an edit form cannot fake a status).
create or replace function public.guard_last_outcome()
returns trigger language plpgsql set search_path = public as $$
begin
  if coalesce(current_setting('atlas.outcome_write', true), '') <> '1' then
    new.last_outcome := old.last_outcome; new.last_outcome_at := old.last_outcome_at; new.last_outcome_by := old.last_outcome_by;
  end if;
  return new;
end $$;
revoke all on function public.guard_last_outcome() from public, anon, authenticated;
drop trigger if exists contacts_guard_last_outcome on public.contacts;
create trigger contacts_guard_last_outcome before update of last_outcome, last_outcome_at, last_outcome_by on public.contacts
  for each row execute function public.guard_last_outcome();
drop trigger if exists leads_guard_last_outcome on public.leads;
create trigger leads_guard_last_outcome before update of last_outcome, last_outcome_at, last_outcome_by on public.leads
  for each row execute function public.guard_last_outcome();

create or replace function public.set_record_outcome(p_org uuid, p_contact uuid, p_lead uuid, p_key text, p_uid uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform set_config('atlas.outcome_write', '1', true);
  if p_contact is not null then
    update public.contacts set last_outcome = p_key, last_outcome_at = now(), last_outcome_by = p_uid where id = p_contact and org_id = p_org;
  end if;
  if p_lead is not null then
    update public.leads set last_outcome = p_key, last_outcome_at = now(), last_outcome_by = p_uid where id = p_lead and org_id = p_org;
  end if;
  perform set_config('atlas.outcome_write', '', true);
end $$;
revoke all on function public.set_record_outcome(uuid, uuid, uuid, text, uuid) from public, anon, authenticated;

-- Views (masking / portfolios) expose the status; new columns are appended.
create or replace view public.contacts_v with (security_barrier = true) as
 select c.id, c.org_id, c.first_name, c.last_name,
        case when me.pii then c.email else public.mask_email(c.email) end as email,
        case when me.pii then c.phone else public.mask_phone(c.phone) end as phone,
        case when me.pii then c.whatsapp else public.mask_phone(c.whatsapp) end as whatsapp,
        c.job_title, c.company_id, c.role, c.address, c.country, c.city, c.language, c.timezone, c.lead_source,
        c.status, c.lead_score, c.customer_value, c.tags, c.notes, c.custom_fields, c.owner_id, c.deleted_at,
        c.created_at, c.updated_at, c.company, (not me.pii) as pii_masked,
        c.last_outcome, c.last_outcome_at, c.last_outcome_by
   from public.contacts c
  cross join lateral (select my_workspace.org_id, my_workspace.role, my_workspace.pii, my_workspace.see_all
                        from public.my_workspace() my_workspace(org_id, role, pii, see_all)) me
  where c.org_id = me.org_id and (me.see_all or c.owner_id = auth.uid());

create or replace view public.leads_v with (security_barrier = true) as
 select l.id, l.org_id, l.first_name, l.last_name,
        case when me.pii then l.email else public.mask_email(l.email) end as email,
        case when me.pii then l.phone else public.mask_phone(l.phone) end as phone,
        l.company_name, l.title, l.source, l.status, l.temperature, l.qualification, l.lead_score, l.potential_value,
        l.conversion_probability, l.assigned_to, l.ai_agent_id, l.last_activity_at, l.next_activity_at, l.notes, l.tags,
        l.custom_fields, l.converted_contact_id, l.converted_at, l.deleted_at, l.created_at, l.updated_at,
        (not me.pii) as pii_masked,
        l.last_outcome, l.last_outcome_at, l.last_outcome_by
   from public.leads l
  cross join lateral (select my_workspace.org_id, my_workspace.role, my_workspace.pii, my_workspace.see_all
                        from public.my_workspace() my_workspace(org_id, role, pii, see_all)) me
  where l.org_id = me.org_id and (me.see_all or l.assigned_to = auth.uid());

-- ── Status of any interaction ───────────────────────────────────────────────
create or replace function public.log_interaction_outcome(
  p_disposition text,
  p_kind text default 'call',
  p_activity_id uuid default null,
  p_contact_id uuid default null,
  p_lead_id uuid default null,
  p_note text default null,
  p_callback_at timestamptz default null
) returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_org uuid := public.user_org_id();
  v_role text;
  v_disp jsonb;
  v_act public.activities%rowtype;
  v_kind text := lower(coalesce(p_kind, 'call'));
  v_label text;
  v_name text;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_kind_fr text;
begin
  if v_uid is null or v_org is null then raise exception 'Not signed in'; end if;
  if v_kind not in ('call', 'email', 'whatsapp', 'sms', 'telegram', 'meeting', 'note') then raise exception 'Unknown interaction'; end if;
  select role into v_role from public.profiles where id = v_uid;
  select d into v_disp from jsonb_array_elements(public.org_call_dispositions(v_org)) d where d->>'key' = p_disposition;
  if v_disp is null then raise exception 'Unknown status'; end if;
  if v_disp->>'scope' = 'call' and v_kind <> 'call' then raise exception 'This status only applies to calls'; end if;
  if v_disp->>'scope' = 'message' and v_kind not in ('email', 'whatsapp', 'sms', 'telegram') then raise exception 'This status only applies to written messages'; end if;
  v_label := coalesce(v_disp->>'fr', p_disposition);
  v_kind_fr := case v_kind when 'call' then 'Appel' when 'email' then 'E-mail' when 'whatsapp' then 'WhatsApp' when 'sms' then 'SMS'
                           when 'telegram' then 'Telegram' when 'meeting' then 'Rendez-vous' else 'Note' end;

  if p_activity_id is not null then
    select * into v_act from public.activities where id = p_activity_id and org_id = v_org;
    if not found then raise exception 'Interaction not found'; end if;
    if v_act.user_id is distinct from v_uid and coalesce(v_role, '') not in ('owner', 'admin', 'manager', 'qc') then
      raise exception 'Only the author of this interaction or a manager can set its status';
    end if;
    update public.activities
       set metadata = coalesce(metadata, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
             'disposition', p_disposition, 'disposition_kind', v_disp->>'kind', 'disposition_by', v_uid,
             'disposition_at', now(), 'disposition_note', v_note)),
           title = case when coalesce(metadata->>'disposition', '') = '' then left(coalesce(title, v_kind_fr) || ' · ' || v_label, 200) else title end
     where id = p_activity_id
     returning * into v_act;
  else
    if p_contact_id is not null then
      if not exists (select 1 from public.contacts_v where id = p_contact_id) then raise exception 'Record not found'; end if;
    elsif p_lead_id is not null then
      if not exists (select 1 from public.leads_v where id = p_lead_id) then raise exception 'Record not found'; end if;
    else
      raise exception 'Choose a contact or a lead';
    end if;
    insert into public.activities (org_id, contact_id, lead_id, user_id, type, title, description, status, completed_at, performed_by, metadata)
    values (v_org, p_contact_id, case when p_contact_id is null then p_lead_id end, v_uid, v_kind, left(v_kind_fr || ' · ' || v_label, 200), v_note,
            'completed', now(), 'user',
            jsonb_build_object('direction', 'outbound', 'source', 'manual', 'disposition', p_disposition,
              'disposition_kind', v_disp->>'kind', 'disposition_by', v_uid, 'disposition_at', now()))
    returning * into v_act;
  end if;

  if p_callback_at is not null then
    if p_callback_at < now() - interval '5 minutes' then raise exception 'The follow-up time is in the past'; end if;
    select coalesce(nullif(btrim(coalesce(c.first_name, '') || ' ' || coalesce(c.last_name, '')), ''), 'le client') into v_name
      from public.contacts c where c.id = v_act.contact_id;
    if v_name is null then
      select coalesce(nullif(btrim(coalesce(l.first_name, '') || ' ' || coalesce(l.last_name, '')), ''), 'la piste') into v_name
        from public.leads l where l.id = v_act.lead_id;
    end if;
    insert into public.tasks (org_id, title, description, priority, status, assignee_id, due_date, related_type, related_id, tags, created_by)
    values (v_org, left('Relancer ' || coalesce(v_name, 'le client') || ' (' || v_label || ')', 200), v_note, 'high', 'pending', v_uid, p_callback_at,
            case when v_act.contact_id is not null then 'contact' else 'lead' end, coalesce(v_act.contact_id, v_act.lead_id),
            array['callback', 'follow_up'], v_uid);
  end if;

  if coalesce((v_disp->>'dnc')::boolean, false) and v_act.contact_id is not null then
    update public.contacts set custom_fields = coalesce(custom_fields, '{}'::jsonb) || jsonb_build_object('do_not_call', true, 'do_not_call_at', now())
     where id = v_act.contact_id and org_id = v_org;
  end if;

  perform public.set_record_outcome(v_org, v_act.contact_id, v_act.lead_id, p_disposition, v_uid);

  if v_kind = 'call' then
    insert into public.agent_status (user_id, org_id, status, source, updated_at) values (v_uid, v_org, 'available', 'crm', now())
    on conflict (user_id) do update set status = 'available', source = 'crm', updated_at = now()
     where public.agent_status.status in ('on_call', 'wrap_up');
  end if;
  return v_act.id;
end $$;
revoke all on function public.log_interaction_outcome(text, text, uuid, uuid, uuid, text, timestamptz) from public, anon;
grant execute on function public.log_interaction_outcome(text, text, uuid, uuid, uuid, text, timestamptz) to authenticated;

-- log_call_outcome (071) also updates the record's status.
create or replace function public.log_call_outcome(
  p_disposition text, p_activity_id uuid default null, p_contact_id uuid default null, p_lead_id uuid default null,
  p_note text default null, p_callback_at timestamptz default null, p_duration_s integer default null
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_org uuid := public.user_org_id();
begin
  v_id := public.log_interaction_outcome(p_disposition, 'call', p_activity_id, p_contact_id, p_lead_id, p_note, p_callback_at);
  if p_duration_s is not null and p_duration_s > 0 then
    update public.activities set metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('duration', p_duration_s)
     where id = v_id and org_id = v_org and coalesce((metadata->>'duration')::numeric, 0) = 0;
  end if;
  return v_id;
end $$;
revoke all on function public.log_call_outcome(text, uuid, uuid, uuid, text, timestamptz, integer) from public, anon;
grant execute on function public.log_call_outcome(text, uuid, uuid, uuid, text, timestamptz, integer) to authenticated;

-- ── E-mail templates ────────────────────────────────────────────────────────
create table if not exists public.email_templates (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null default public.user_org_id() references public.organizations(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 120),
  subject text not null default '' check (length(subject) <= 300),
  body text not null check (length(body) between 1 and 20000),
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists email_templates_org_idx on public.email_templates (org_id, name);
create index if not exists email_templates_created_by_idx on public.email_templates (created_by);
alter table public.email_templates enable row level security;
drop policy if exists email_templates_select on public.email_templates;
create policy email_templates_select on public.email_templates for select to authenticated
  using (org_id = (select public.user_org_id()));
drop policy if exists email_templates_write on public.email_templates;
create policy email_templates_write on public.email_templates for all to authenticated
  using (org_id = (select public.user_org_id())
         and exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.role in ('owner', 'admin', 'manager')))
  with check (org_id = (select public.user_org_id())
         and exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.role in ('owner', 'admin', 'manager')));
revoke all on public.email_templates from anon;
grant select, insert, update, delete on public.email_templates to authenticated;
