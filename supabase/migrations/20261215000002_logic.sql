-- Homebase business logic: households, invites, availability, suggestions, task workflow,
-- dog care. Ordinary SQL — no AI calls anywhere in here.

-- ---------------------------------------------------------------- internal helpers
create or replace function internal.require_member(p_household uuid)
returns uuid language plpgsql stable security definer set search_path = '' as $$
declare v uuid;
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '28000';
  end if;
  select id into v from public.household_members
  where household_id = p_household and user_id = auth.uid();
  if v is null then
    raise exception 'not a member of this household' using errcode = '42501';
  end if;
  return v;
end $$;

create or replace function internal.require_adult(p_household uuid)
returns uuid language plpgsql stable security definer set search_path = '' as $$
declare v uuid;
begin
  v := internal.require_member(p_household);
  if not exists (select 1 from public.household_members where id = v and kind = 'adult') then
    raise exception 'only adults can do this' using errcode = '42501';
  end if;
  return v;
end $$;

create or replace function internal.require_admin(p_household uuid)
returns uuid language plpgsql stable security definer set search_path = '' as $$
declare v uuid;
begin
  v := internal.require_member(p_household);
  if not exists (select 1 from public.household_members where id = v and role = 'admin') then
    raise exception 'only a household administrator can do this' using errcode = '42501';
  end if;
  return v;
end $$;

create or replace function internal.household_tz(p_household uuid)
returns text language sql stable security definer set search_path = '' as $$
  select timezone from public.households where id = p_household
$$;

create or replace function internal.audit(p_household uuid, p_action text, p_entity text,
                                          p_entity_id text, p_details jsonb default '{}')
returns void language sql security definer set search_path = '' as $$
  insert into public.audit_log (household_id, actor_user_id, action, entity, entity_id, details)
  values (p_household, auth.uid(), p_action, p_entity, p_entity_id, coalesce(p_details, '{}'))
$$;

create or replace function internal.log_task(p_task public.tasks, p_actor uuid, p_action text,
                                             p_details jsonb default '{}')
returns void language sql security definer set search_path = '' as $$
  insert into public.task_activity (household_id, task_id, actor_member_id, action, details)
  values (p_task.household_id, p_task.id, p_actor, p_action, coalesce(p_details, '{}'))
$$;

create or replace function internal.member_name(p_member uuid)
returns text language sql stable security definer set search_path = '' as $$
  select display_name from public.household_members where id = p_member
$$;

-- Put a notification on the queue to be delivered right away (or at p_fire_at).
create or replace function internal.enqueue(
  p_household uuid, p_target uuid, p_kind text, p_title text, p_body text,
  p_task uuid default null, p_pet uuid default null, p_url text default null,
  p_dedupe text default null, p_fire_at timestamptz default now(), p_extra jsonb default '{}')
returns void language plpgsql security definer set search_path = '' as $$
begin
  insert into public.scheduled_notifications
    (household_id, target_member_id, kind, task_id, pet_id, fire_at, payload, dedupe_key)
  values (p_household, p_target, p_kind, p_task, p_pet, p_fire_at,
          jsonb_build_object('title', p_title, 'body', p_body,
                             'url', coalesce(p_url, case when p_task is not null
                                                         then '/tasks/' || p_task end))
            || coalesce(p_extra, '{}'),
          coalesce(p_dedupe, p_kind || ':' || coalesce(p_target::text, '*') || ':'
                   || coalesce(p_task::text, p_pet::text, '') || ':' || gen_random_uuid()))
  on conflict (dedupe_key) do nothing;
end $$;

-- ---------------------------------------------------------------- households
create or replace function public.create_household(
  p_name text, p_timezone text, p_display_name text, p_color text default '#F59E0B')
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_household uuid; v_member uuid;
begin
  if auth.uid() is null then raise exception 'not signed in' using errcode = '28000'; end if;
  if not internal.is_valid_timezone(p_timezone) then
    raise exception 'unknown time zone %', p_timezone using errcode = '22023';
  end if;
  insert into public.households (name, timezone, created_by)
  values (trim(p_name), p_timezone, auth.uid()) returning id into v_household;
  insert into public.household_members (household_id, user_id, kind, role, display_name, color)
  values (v_household, auth.uid(), 'adult', 'admin', trim(p_display_name), p_color)
  returning id into v_member;
  insert into public.notification_preferences (member_id, household_id) values (v_member, v_household);
  perform internal.audit(v_household, 'create', 'household', v_household::text);
  return v_household;
end $$;

create or replace function public.delete_household(p_household uuid, p_confirm_name text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform internal.require_admin(p_household);
  if not exists (select 1 from public.households where id = p_household and name = p_confirm_name) then
    raise exception 'household name does not match' using errcode = '22023';
  end if;
  delete from storage.objects where bucket_id = 'household-files'
    and (storage.foldername(name))[1] = p_household::text;
  delete from public.households where id = p_household;
end $$;

create or replace function public.leave_household(p_household uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_me uuid;
begin
  v_me := internal.require_member(p_household);
  if exists (select 1 from public.household_members where id = v_me and role = 'admin')
     and not exists (select 1 from public.household_members
                     where household_id = p_household and role = 'admin' and id <> v_me
                       and user_id is not null) then
    raise exception 'make someone else an administrator before leaving' using errcode = '22023';
  end if;
  delete from public.push_subscriptions where member_id = v_me;
  -- keep the member row (history) but detach the account
  update public.household_members set user_id = null where id = v_me;
  perform internal.audit(p_household, 'leave', 'member', v_me::text);
end $$;

-- ---------------------------------------------------------------- invitations
create or replace function public.create_invitation(
  p_household uuid, p_role public.member_role default 'adult', p_invited_name text default null,
  p_member uuid default null, p_valid_days int default 7)
returns text language plpgsql security definer set search_path = '' as $$
declare v_token text;
begin
  perform internal.require_admin(p_household);
  if p_role not in ('admin', 'adult') then
    raise exception 'invitations are for adults' using errcode = '22023';
  end if;
  if p_valid_days not between 1 and 30 then
    raise exception 'invitations can last 1 to 30 days' using errcode = '22023';
  end if;
  if p_member is not null and not exists (
      select 1 from public.household_members
      where id = p_member and household_id = p_household and user_id is null and kind = 'adult') then
    raise exception 'that profile cannot be claimed' using errcode = '22023';
  end if;
  v_token := translate(encode(extensions.gen_random_bytes(24), 'base64'), '+/=', '-_');
  insert into public.invitations (household_id, token_hash, role, member_id, invited_name,
                                  created_by, expires_at)
  values (p_household, encode(extensions.digest(v_token, 'sha256'), 'hex'), p_role, p_member,
          p_invited_name, auth.uid(), now() + make_interval(days => p_valid_days));
  perform internal.audit(p_household, 'create', 'invitation', null,
                         jsonb_build_object('role', p_role, 'name', p_invited_name));
  return v_token;
end $$;

create or replace function public.preview_invitation(p_token text)
returns table (household_name text, invited_name text, role public.member_role,
               expires_at timestamptz, valid boolean, reason text)
language plpgsql stable security definer set search_path = '' as $$
declare v public.invitations; v_name text;
begin
  if auth.uid() is null then raise exception 'not signed in' using errcode = '28000'; end if;
  select * into v from public.invitations
  where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex');
  if v.id is null then
    return query select null::text, null::text, null::public.member_role, null::timestamptz,
                        false, 'This invitation link is not valid.';
    return;
  end if;
  select name into v_name from public.households where id = v.household_id;
  return query select v_name, v.invited_name, v.role, v.expires_at,
    (v.revoked_at is null and v.accepted_at is null and v.expires_at > now()),
    case when v.revoked_at is not null then 'This invitation was cancelled.'
         when v.accepted_at is not null then 'This invitation was already used.'
         when v.expires_at <= now() then 'This invitation has expired.'
         else null end;
end $$;

create or replace function public.accept_invitation(
  p_token text, p_display_name text, p_color text default '#3B82F6')
returns uuid language plpgsql security definer set search_path = '' as $$
declare v public.invitations; v_member uuid;
begin
  if auth.uid() is null then raise exception 'not signed in' using errcode = '28000'; end if;
  select * into v from public.invitations
  where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
  for update;
  if v.id is null or v.revoked_at is not null or v.accepted_at is not null or v.expires_at <= now() then
    raise exception 'This invitation is no longer valid.' using errcode = '22023';
  end if;
  if exists (select 1 from public.household_members
             where household_id = v.household_id and user_id = auth.uid()) then
    raise exception 'You are already in this household.' using errcode = '23505';
  end if;
  if v.member_id is not null then
    update public.household_members
       set user_id = auth.uid(), role = v.role,
           display_name = coalesce(nullif(trim(p_display_name), ''), display_name)
     where id = v.member_id and user_id is null
     returning id into v_member;
  end if;
  if v_member is null then
    insert into public.household_members (household_id, user_id, kind, role, display_name, color)
    values (v.household_id, auth.uid(), 'adult', v.role,
            coalesce(nullif(trim(p_display_name), ''), v.invited_name, 'Family member'), p_color)
    returning id into v_member;
  end if;
  insert into public.notification_preferences (member_id, household_id)
  values (v_member, v.household_id) on conflict do nothing;
  update public.invitations set accepted_at = now(), accepted_by = auth.uid() where id = v.id;
  perform internal.audit(v.household_id, 'accept', 'invitation', v.id::text);
  -- tell the admins
  insert into public.scheduled_notifications
    (household_id, target_member_id, kind, fire_at, payload, dedupe_key)
  select v.household_id, m.id, 'member_joined', now(),
         jsonb_build_object('title', 'New family member',
                            'body', internal.member_name(v_member) || ' joined Homebase.',
                            'url', '/settings'),
         'joined:' || v_member || ':' || m.id
  from public.household_members m
  where m.household_id = v.household_id and m.role = 'admin' and m.id <> v_member
  on conflict do nothing;
  return v.household_id;
end $$;

create or replace function public.remove_member(p_member uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v public.household_members;
begin
  select * into v from public.household_members where id = p_member;
  if v.id is null then raise exception 'member not found' using errcode = 'P0002'; end if;
  perform internal.require_admin(v.household_id);
  if v.user_id = auth.uid() then
    raise exception 'use "leave household" to remove yourself' using errcode = '22023';
  end if;
  -- open responsibilities go back to the pool rather than silently disappearing
  update public.tasks set assignee_member_id = null, status = 'unassigned'
   where assignee_member_id = p_member and status in ('accepted', 'in_progress', 'overdue');
  update public.task_requests set status = 'cancelled', responded_at = now()
   where requested_member_id = p_member and status in ('pending', 'question', 'countered');
  delete from public.household_members where id = p_member;
  perform internal.audit(v.household_id, 'remove', 'member', p_member::text,
                         jsonb_build_object('name', v.display_name));
end $$;

-- ---------------------------------------------------------------- recurring schedules
-- Change a weekly schedule from a date onward, preserving the old row for history.
create or replace function public.update_recurring_schedule(
  p_schedule uuid, p_title text, p_days smallint[], p_start time, p_end time,
  p_state public.availability_state, p_location text default null, p_from date default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v public.recurring_schedules; v_from date; v_new uuid;
begin
  select * into v from public.recurring_schedules where id = p_schedule for update;
  if v.id is null then raise exception 'schedule not found' using errcode = 'P0002'; end if;
  perform internal.require_member(v.household_id);
  if not public.can_manage_member(v.member_id) then
    raise exception 'you cannot change this schedule' using errcode = '42501';
  end if;
  if v.effective_to is not null then
    raise exception 'this schedule already ended' using errcode = '22023';
  end if;
  v_from := coalesce(p_from, (now() at time zone internal.household_tz(v.household_id))::date);
  if v_from <= v.effective_from then
    -- the old version never took effect: keep it as a zero-length historical row
    v_from := greatest(v_from, v.effective_from);
  end if;
  update public.recurring_schedules set effective_to = v_from where id = v.id;
  insert into public.recurring_schedules (household_id, member_id, title, days_of_week, start_time,
                                          end_time, state, location, effective_from, replaces_id,
                                          created_by)
  values (v.household_id, v.member_id, p_title, p_days, p_start, p_end, p_state, p_location,
          v_from, v.id, auth.uid())
  returning id into v_new;
  return v_new;
end $$;

create or replace function public.end_recurring_schedule(p_schedule uuid, p_on date default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v public.recurring_schedules;
begin
  select * into v from public.recurring_schedules where id = p_schedule for update;
  if v.id is null then raise exception 'schedule not found' using errcode = 'P0002'; end if;
  perform internal.require_member(v.household_id);
  if not public.can_manage_member(v.member_id) then
    raise exception 'you cannot change this schedule' using errcode = '42501';
  end if;
  update public.recurring_schedules
     set effective_to = greatest(effective_from,
           coalesce(p_on, (now() at time zone internal.household_tz(v.household_id))::date))
   where id = v.id and effective_to is null;
end $$;

-- Expand recurring schedule occurrences that overlap [p_from, p_to).
create or replace function public.schedule_occurrences(
  p_household uuid, p_from timestamptz, p_to timestamptz, p_member uuid default null)
returns table (schedule_id uuid, member_id uuid, title text, state public.availability_state,
               starts_at timestamptz, ends_at timestamptz, location text)
language sql stable security definer set search_path = '' as $$
  with tz as (select internal.household_tz(p_household) as z),
  days as (
    select d::date as day
    from tz, generate_series(((p_from at time zone tz.z)::date - 1)::timestamp,
                             ((p_to at time zone tz.z)::date)::timestamp, interval '1 day') d
  )
  select s.id, s.member_id, s.title, s.state,
         (days.day + s.start_time) at time zone tz.z,
         (case when s.end_time > s.start_time then days.day + s.end_time
               else days.day + 1 + s.end_time end) at time zone tz.z,
         s.location
  from public.recurring_schedules s
  cross join tz
  join days on extract(dow from days.day)::smallint = any (s.days_of_week)
  where s.household_id = p_household
    and (public.is_member(p_household) or auth.role() = 'service_role' or auth.uid() is null)
    and (p_member is null or s.member_id = p_member)
    and days.day >= s.effective_from
    and (s.effective_to is null or days.day < s.effective_to)
    and not exists (select 1 from public.schedule_exceptions e
                    where e.schedule_id = s.id and e.on_date = days.day)
    and (days.day + s.start_time) at time zone tz.z < p_to
    and (case when s.end_time > s.start_time then days.day + s.end_time
              else days.day + 1 + s.end_time end) at time zone tz.z > p_from
$$;

-- ---------------------------------------------------------------- availability
-- Everything that makes a member busy in a window, with privacy applied:
-- private calendar details are replaced by "Busy" unless the caller owns them.
create or replace function public.member_commitments(
  p_household uuid, p_from timestamptz, p_to timestamptz)
returns table (member_id uuid, source text, source_id uuid, title text,
               state public.availability_state, starts_at timestamptz, ends_at timestamptz)
language sql stable security definer set search_path = '' as $$
  with me as (select public.my_member_id(p_household) as id),
  allowed as (
    select (public.is_member(p_household) or auth.role() = 'service_role' or auth.uid() is null) as ok
  )
  select o.member_id, 'schedule', o.schedule_id, o.title, o.state, o.starts_at, o.ends_at
  from public.schedule_occurrences(p_household, p_from, p_to) o, allowed
  where allowed.ok and o.state <> 'available'
  union all
  select b.member_id, 'block', b.id, coalesce(b.note, initcap(b.state::text)), b.state,
         b.starts_at, b.ends_at
  from public.availability_blocks b, allowed
  where allowed.ok and b.household_id = p_household
    and b.starts_at < p_to and b.ends_at > p_from
  union all
  select e.owner_member_id, 'event', e.id,
         case when e.visibility = 'private' and e.owner_member_id is distinct from me.id
              then 'Busy' else e.title end,
         'busy'::public.availability_state, e.starts_at, e.ends_at
  from public.calendar_events e, me, allowed
  where allowed.ok and e.household_id = p_household and e.owner_member_id is not null
    and e.blocks_availability and not e.all_day
    and e.starts_at < p_to and e.ends_at > p_from
  union all
  select t.assignee_member_id, 'task', t.id, t.title, 'busy'::public.availability_state,
         t.due_at, t.due_at + make_interval(mins => t.duration_min)
  from public.tasks t, allowed
  where allowed.ok and t.household_id = p_household and t.assignee_member_id is not null
    and t.status in ('accepted', 'in_progress', 'overdue') and t.due_at is not null
    and t.due_at < p_to and t.due_at + make_interval(mins => t.duration_min) > p_from
$$;

-- Availability of every adult for a window, ranked. Suggestions only — never assigns.
create or replace function public.suggest_assignees(
  p_household uuid, p_from timestamptz, p_to timestamptz, p_exclude_task uuid default null)
returns table (member_id uuid, display_name text, color text, has_account boolean,
               state text, reasons text[], tasks_that_day int, overloaded boolean, rank int)
language plpgsql stable security definer set search_path = '' as $$
declare v_tz text; v_day_start timestamptz; v_day_end timestamptz; v_threshold int;
begin
  if not (public.is_member(p_household) or auth.role() = 'service_role' or auth.uid() is null) then
    raise exception 'not a member of this household' using errcode = '42501';
  end if;
  select timezone, overload_threshold into v_tz, v_threshold
  from public.households where id = p_household;
  v_day_start := ((p_from at time zone v_tz)::date)::timestamp at time zone v_tz;
  v_day_end := (((p_from at time zone v_tz)::date) + 1)::timestamp at time zone v_tz;
  return query
  with c as (
    select * from public.member_commitments(p_household, p_from, p_to) x
    where x.source <> 'task' or x.source_id is distinct from p_exclude_task
  ),
  -- 'available' blocks are temporary overrides: they cancel recurring-schedule conflicts
  overrides as (
    select b.member_id from public.availability_blocks b
    where b.household_id = p_household and b.state = 'available'
      and b.starts_at <= p_from and b.ends_at >= p_to
  ),
  effective as (
    select c.* from c
    where not (c.source = 'schedule' and c.member_id in (select o.member_id from overrides o))
  ),
  per_member as (
    select m.id, m.display_name, m.color, (m.user_id is not null) as has_account,
      case
        when bool_or(e.state = 'unavailable') then 'unavailable'
        when bool_or(e.state = 'busy' and e.source <> 'task') then 'busy'
        when bool_or(e.source = 'task') then 'assigned_elsewhere'
        else 'available'
      end as st,
      coalesce(array_agg(distinct e.title || ' (' ||
        to_char(e.starts_at at time zone v_tz, 'FMHH12:MIam') || '–' ||
        to_char(e.ends_at at time zone v_tz, 'FMHH12:MIam') || ')')
        filter (where e.title is not null), '{}') as why
    from public.household_members m
    left join effective e on e.member_id = m.id
    where m.household_id = p_household and m.kind = 'adult'
    group by m.id
  ),
  load as (
    select t.assignee_member_id as mid, count(*)::int as n
    from public.tasks t
    where t.household_id = p_household
      and t.status in ('accepted', 'in_progress', 'overdue')
      and t.due_at >= v_day_start and t.due_at < v_day_end
      and t.id is distinct from p_exclude_task
    group by t.assignee_member_id
  )
  select pm.id, pm.display_name, pm.color, pm.has_account, pm.st, pm.why,
         coalesce(l.n, 0), coalesce(l.n, 0) >= v_threshold,
         (row_number() over (order by
            case pm.st when 'available' then 0 when 'assigned_elsewhere' then 1
                       when 'busy' then 2 else 3 end,
            (coalesce(l.n, 0) >= v_threshold), coalesce(l.n, 0), pm.has_account desc,
            pm.display_name))::int
  from per_member pm left join load l on l.mid = pm.id
  order by 9;
end $$;

-- Busy time for all members in a window (for the shared calendar; respects privacy).
create or replace function public.household_busy(p_household uuid, p_from timestamptz, p_to timestamptz)
returns table (member_id uuid, source text, source_id uuid, title text,
               state public.availability_state, starts_at timestamptz, ends_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select * from public.member_commitments(p_household, p_from, p_to)
  where public.is_member(p_household)
$$;

-- ---------------------------------------------------------------- tasks
create or replace function internal.task_for_update(p_task uuid)
returns public.tasks language plpgsql security definer set search_path = '' as $$
declare v public.tasks;
begin
  select * into v from public.tasks where id = p_task for update;
  if v.id is null then raise exception 'task not found' using errcode = 'P0002'; end if;
  return v;
end $$;

create or replace function public.create_task(
  p_household uuid, p_title text, p_due_at timestamptz default null, p_duration_min int default 30,
  p_kind public.task_kind default 'general', p_description text default null,
  p_location text default null, p_related_member uuid default null, p_related_pet uuid default null,
  p_priority public.task_priority default 'normal', p_notes text default null,
  p_checklist jsonb default '[]', p_reminder_minutes int[] default '{5}',
  p_recurrence jsonb default null,
  -- 'open' (anyone can claim), 'request' (ask p_member), 'self' (I'm taking it)
  p_mode text default 'open', p_member uuid default null, p_message text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_me uuid; v_task public.tasks;
begin
  v_me := internal.require_member(p_household);
  if p_mode not in ('open', 'request', 'self') then
    raise exception 'unknown assignment mode' using errcode = '22023';
  end if;
  if p_related_member is not null and internal.member_household(p_related_member) <> p_household then
    raise exception 'related person is not in this household' using errcode = '22023';
  end if;
  if p_related_pet is not null and not exists (
      select 1 from public.pets where id = p_related_pet and household_id = p_household) then
    raise exception 'pet is not in this household' using errcode = '22023';
  end if;
  insert into public.tasks (household_id, title, description, kind, due_at, duration_min, location,
                            related_member_id, related_pet_id, priority, notes, checklist,
                            reminder_minutes, recurrence, created_by_member_id, status,
                            assignee_member_id)
  values (p_household, trim(p_title), p_description, p_kind, p_due_at, coalesce(p_duration_min, 30),
          p_location, p_related_member, p_related_pet, p_priority, p_notes,
          coalesce(p_checklist, '[]'), coalesce(p_reminder_minutes, '{5}'), p_recurrence, v_me,
          case when p_mode = 'self' then 'accepted'::public.task_status else 'unassigned' end,
          case when p_mode = 'self' then v_me end)
  returning * into v_task;
  update public.tasks set series_id = id where id = v_task.id and recurrence is not null;
  perform internal.log_task(v_task, v_me, 'created', jsonb_build_object('mode', p_mode));
  if p_mode = 'self' then
    perform internal.log_task(v_task, v_me, 'accepted', '{}');
  elsif p_mode = 'request' then
    perform public.request_task(v_task.id, p_member, p_message);
  else
    -- let the other adults know there's something to pick up
    insert into public.scheduled_notifications
      (household_id, target_member_id, kind, task_id, fire_at, payload, dedupe_key)
    select p_household, m.id, 'task_open', v_task.id, now(),
           jsonb_build_object('title', 'Open task: ' || v_task.title,
                              'body', internal.member_name(v_me) || ' needs someone to take this.',
                              'url', '/tasks/' || v_task.id),
           'open:' || v_task.id || ':' || m.id
    from public.household_members m
    where m.household_id = p_household and m.kind = 'adult' and m.user_id is not null
      and m.id <> v_me
    on conflict do nothing;
  end if;
  return v_task.id;
end $$;

-- Optimistic-concurrency edit of task details. Raises 'conflict' if someone else saved first.
create or replace function public.update_task(p_task uuid, p_expected_version int, p_patch jsonb)
returns public.tasks language plpgsql security definer set search_path = '' as $$
declare v public.tasks; v_me uuid; v_changed text[];
begin
  v := internal.task_for_update(p_task);
  v_me := internal.require_member(v.household_id);
  if v.version <> p_expected_version then
    raise exception 'This task was changed by someone else. Reload to see the latest version.'
      using errcode = 'P0409', detail = json_build_object('current_version', v.version)::text;
  end if;
  if v.status in ('completed', 'cancelled') and not (p_patch ? 'notes') then
    raise exception 'finished tasks cannot be edited' using errcode = '22023';
  end if;
  select array_agg(k) into v_changed from jsonb_object_keys(p_patch) k
  where k in ('title', 'description', 'kind', 'due_at', 'duration_min', 'location',
              'related_member_id', 'related_pet_id', 'priority', 'notes', 'checklist',
              'reminder_minutes', 'recurrence');
  if p_patch ? 'related_member_id' and p_patch ->> 'related_member_id' is not null
     and internal.member_household((p_patch ->> 'related_member_id')::uuid) <> v.household_id then
    raise exception 'related person is not in this household' using errcode = '22023';
  end if;
  update public.tasks set
    title = case when p_patch ? 'title' then trim(p_patch ->> 'title') else title end,
    description = case when p_patch ? 'description' then p_patch ->> 'description' else description end,
    kind = case when p_patch ? 'kind' then (p_patch ->> 'kind')::public.task_kind else kind end,
    due_at = case when p_patch ? 'due_at' then (p_patch ->> 'due_at')::timestamptz else due_at end,
    duration_min = case when p_patch ? 'duration_min' then (p_patch ->> 'duration_min')::int else duration_min end,
    location = case when p_patch ? 'location' then p_patch ->> 'location' else location end,
    related_member_id = case when p_patch ? 'related_member_id' then (p_patch ->> 'related_member_id')::uuid else related_member_id end,
    related_pet_id = case when p_patch ? 'related_pet_id' then (p_patch ->> 'related_pet_id')::uuid else related_pet_id end,
    priority = case when p_patch ? 'priority' then (p_patch ->> 'priority')::public.task_priority else priority end,
    notes = case when p_patch ? 'notes' then p_patch ->> 'notes' else notes end,
    checklist = case when p_patch ? 'checklist' then p_patch -> 'checklist' else checklist end,
    reminder_minutes = case when p_patch ? 'reminder_minutes'
      then array(select jsonb_array_elements_text(p_patch -> 'reminder_minutes')::int) else reminder_minutes end,
    recurrence = case when p_patch ? 'recurrence' then nullif(p_patch -> 'recurrence', 'null'::jsonb) else recurrence end,
    -- moving a past-due task into the future clears its overdue flag
    status = case when status = 'overdue' and p_patch ? 'due_at'
                       and (p_patch ->> 'due_at')::timestamptz > now()
                  then case when assignee_member_id is null then 'unassigned'::public.task_status
                            else 'accepted'::public.task_status end
                  else status end,
    version = version + 1, updated_at = now()
  where id = p_task returning * into v;
  perform internal.log_task(v, v_me, 'edited', jsonb_build_object('fields', v_changed));
  if p_patch ? 'due_at' and v.assignee_member_id is not null and v.assignee_member_id <> v_me then
    perform internal.enqueue(v.household_id, v.assignee_member_id, 'schedule_change',
      'Time changed: ' || v.title, internal.member_name(v_me) || ' moved this task.', v.id);
  end if;
  return v;
end $$;

-- Tick a checklist item without needing the latest version (merges by index).
create or replace function public.toggle_checklist_item(p_task uuid, p_index int, p_done boolean)
returns public.tasks language plpgsql security definer set search_path = '' as $$
declare v public.tasks; v_me uuid;
begin
  v := internal.task_for_update(p_task);
  v_me := internal.require_member(v.household_id);
  if p_index < 0 or p_index >= jsonb_array_length(v.checklist) then
    raise exception 'checklist item not found' using errcode = '22023';
  end if;
  update public.tasks
     set checklist = jsonb_set(checklist, array[p_index::text, 'done'], to_jsonb(p_done)),
         version = version + 1, updated_at = now()
   where id = p_task returning * into v;
  return v;
end $$;

create or replace function public.request_task(p_task uuid, p_member uuid, p_message text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v public.tasks; v_me uuid; v_req uuid; v_target public.household_members;
begin
  v := internal.task_for_update(p_task);
  v_me := internal.require_member(v.household_id);
  select * into v_target from public.household_members where id = p_member;
  if v_target.id is null or v_target.household_id <> v.household_id or v_target.kind <> 'adult' then
    raise exception 'you can only ask adults in your household' using errcode = '22023';
  end if;
  if v.status in ('completed', 'cancelled') then
    raise exception 'this task is already %', v.status using errcode = '22023';
  end if;
  if v.assignee_member_id is not null and v.status in ('accepted', 'in_progress') then
    raise exception 'this task already has someone responsible; use transfer instead'
      using errcode = '22023';
  end if;
  if exists (select 1 from public.task_requests where task_id = p_task
             and requested_member_id = p_member and status in ('pending', 'question', 'countered')) then
    raise exception '% has already been asked', v_target.display_name using errcode = '23505';
  end if;
  insert into public.task_requests (household_id, task_id, requested_member_id,
                                    requested_by_member_id, message)
  values (v.household_id, p_task, p_member, v_me, p_message) returning id into v_req;
  update public.tasks set status = 'requested', version = version + 1, updated_at = now()
   where id = p_task and status in ('unassigned', 'declined', 'requested', 'overdue')
   returning * into v;
  v := coalesce(v, internal.task_for_update(p_task));
  perform internal.log_task(v, v_me, 'requested',
    jsonb_build_object('member_id', p_member, 'member', v_target.display_name, 'message', p_message));
  perform internal.enqueue(v.household_id, p_member, 'task_request',
    internal.member_name(v_me) || ' asked you: ' || v.title,
    coalesce(p_message, 'Tap to accept or decline.'), v.id,
    p_dedupe => 'request:' || v_req);
  return v_req;
end $$;

-- action: accept | decline | question | counter
create or replace function public.respond_task_request(
  p_request uuid, p_action text, p_message text default null, p_suggested_due_at timestamptz default null)
returns public.tasks language plpgsql security definer set search_path = '' as $$
declare r public.task_requests; v public.tasks; v_me uuid; v_old_assignee uuid;
begin
  select * into r from public.task_requests where id = p_request for update;
  if r.id is null then raise exception 'request not found' using errcode = 'P0002'; end if;
  v := internal.task_for_update(r.task_id);
  v_me := internal.require_member(r.household_id);
  if r.requested_member_id <> v_me then
    raise exception 'only the person who was asked can answer' using errcode = '42501';
  end if;
  if r.status not in ('pending', 'question', 'countered') then
    raise exception 'this request was already answered' using errcode = '22023';
  end if;
  if v.status in ('completed', 'cancelled') then
    update public.task_requests set status = 'superseded', responded_at = now() where id = r.id;
    raise exception 'this task is already %', v.status using errcode = '22023';
  end if;

  if p_action = 'accept' then
    if v.assignee_member_id is not null and r.kind <> 'transfer'
       and v.status in ('accepted', 'in_progress') then
      update public.task_requests set status = 'superseded', responded_at = now() where id = r.id;
      raise exception '% already took this task', internal.member_name(v.assignee_member_id)
        using errcode = '22023';
    end if;
    v_old_assignee := v.assignee_member_id;
    update public.task_requests set status = 'accepted', response_message = p_message,
                                    responded_at = now() where id = r.id;
    update public.task_requests set status = 'superseded', responded_at = now()
     where task_id = r.task_id and id <> r.id and status in ('pending', 'question', 'countered');
    update public.tasks set status = 'accepted', assignee_member_id = v_me,
                            version = version + 1, updated_at = now()
     where id = r.task_id returning * into v;
    perform internal.log_task(v, v_me, case when r.kind = 'transfer' then 'transfer_accepted' else 'accepted' end,
      jsonb_build_object('from_member_id', v_old_assignee));
    if r.requested_by_member_id is not null and r.requested_by_member_id <> v_me then
      perform internal.enqueue(v.household_id, r.requested_by_member_id, 'task_accepted',
        internal.member_name(v_me) || ' accepted: ' || v.title, coalesce(p_message, 'All set.'), v.id);
    end if;
    if v_old_assignee is not null and v_old_assignee <> v_me
       and v_old_assignee is distinct from r.requested_by_member_id then
      perform internal.enqueue(v.household_id, v_old_assignee, 'task_transferred',
        internal.member_name(v_me) || ' took over: ' || v.title, 'You are no longer responsible.', v.id);
    end if;

  elsif p_action = 'decline' then
    update public.task_requests set status = 'declined', response_message = p_message,
                                    responded_at = now() where id = r.id;
    -- a declined transfer leaves the current owner responsible
    if r.kind <> 'transfer' and not exists (
        select 1 from public.task_requests where task_id = r.task_id
        and status in ('pending', 'question', 'countered')) then
      update public.tasks set status = case when assignee_member_id is null
                                            then 'declined'::public.task_status else status end,
                              version = version + 1, updated_at = now()
       where id = r.task_id returning * into v;
    end if;
    perform internal.log_task(v, v_me, case when r.kind = 'transfer' then 'transfer_declined' else 'declined' end,
      jsonb_build_object('message', p_message));
    if r.requested_by_member_id is not null then
      perform internal.enqueue(v.household_id, r.requested_by_member_id, 'task_declined',
        internal.member_name(v_me) || ' can''t do: ' || v.title,
        coalesce(p_message, 'Ask someone else or make it an open task.'), v.id);
    end if;

  elsif p_action in ('question', 'counter') then
    if p_action = 'counter' and p_suggested_due_at is null then
      raise exception 'suggest a time' using errcode = '22023';
    end if;
    update public.task_requests
       set status = case when p_action = 'question' then 'question'::public.request_status
                         else 'countered'::public.request_status end,
           response_message = p_message, suggested_due_at = p_suggested_due_at
     where id = r.id;
    perform internal.log_task(v, v_me, case when p_action = 'question' then 'asked_question' else 'suggested_time' end,
      jsonb_build_object('message', p_message, 'suggested_due_at', p_suggested_due_at));
    if p_message is not null then
      insert into public.task_comments (household_id, task_id, author_member_id, body)
      values (v.household_id, v.id, v_me, p_message);
    end if;
    if r.requested_by_member_id is not null then
      perform internal.enqueue(v.household_id, r.requested_by_member_id,
        case when p_action = 'question' then 'task_question' else 'task_counter' end,
        internal.member_name(v_me) || case when p_action = 'question' then ' has a question about: '
                                           else ' suggested another time for: ' end || v.title,
        coalesce(p_message, ''), v.id);
    end if;
  else
    raise exception 'unknown action %', p_action using errcode = '22023';
  end if;
  return v;
end $$;

-- The creator accepts a suggested time: move the task and re-ask that person.
create or replace function public.accept_counter_proposal(p_request uuid)
returns public.tasks language plpgsql security definer set search_path = '' as $$
declare r public.task_requests; v public.tasks; v_me uuid;
begin
  select * into r from public.task_requests where id = p_request for update;
  if r.id is null or r.status <> 'countered' then
    raise exception 'no suggested time to accept' using errcode = '22023';
  end if;
  v := internal.task_for_update(r.task_id);
  v_me := internal.require_member(r.household_id);
  update public.tasks set due_at = r.suggested_due_at, status = 'accepted',
         assignee_member_id = r.requested_member_id, version = version + 1, updated_at = now()
   where id = r.task_id returning * into v;
  update public.task_requests set status = 'accepted', responded_at = now() where id = r.id;
  update public.task_requests set status = 'superseded', responded_at = now()
   where task_id = r.task_id and id <> r.id and status in ('pending', 'question', 'countered');
  perform internal.log_task(v, v_me, 'time_changed_and_accepted',
    jsonb_build_object('due_at', r.suggested_due_at, 'member_id', r.requested_member_id));
  perform internal.enqueue(v.household_id, r.requested_member_id, 'task_accepted',
    'New time confirmed: ' || v.title, 'You are responsible at the time you suggested.', v.id);
  return v;
end $$;

create or replace function public.claim_task(p_task uuid)
returns public.tasks language plpgsql security definer set search_path = '' as $$
declare v public.tasks; v_me uuid;
begin
  v := internal.task_for_update(p_task);
  v_me := internal.require_adult(v.household_id);
  if v.assignee_member_id is not null and v.status in ('accepted', 'in_progress', 'overdue') then
    raise exception '% already took this task', internal.member_name(v.assignee_member_id)
      using errcode = '22023';
  end if;
  if v.status in ('completed', 'cancelled') then
    raise exception 'this task is already %', v.status using errcode = '22023';
  end if;
  update public.task_requests set status = case when requested_member_id = v_me
           then 'accepted'::public.request_status else 'superseded'::public.request_status end,
         responded_at = now()
   where task_id = p_task and status in ('pending', 'question', 'countered');
  update public.tasks set status = 'accepted', assignee_member_id = v_me,
         version = version + 1, updated_at = now()
   where id = p_task returning * into v;
  perform internal.log_task(v, v_me, 'claimed', '{}');
  if v.created_by_member_id is not null and v.created_by_member_id <> v_me then
    perform internal.enqueue(v.household_id, v.created_by_member_id, 'task_accepted',
      internal.member_name(v_me) || ' is taking care of: ' || v.title, 'All set.', v.id);
  end if;
  return v;
end $$;

-- Ask someone to take over. The current owner stays responsible until they accept.
create or replace function public.transfer_task(p_task uuid, p_member uuid, p_message text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v public.tasks; v_me uuid; v_req uuid; v_target public.household_members;
begin
  v := internal.task_for_update(p_task);
  v_me := internal.require_member(v.household_id);
  if v.assignee_member_id is null then
    raise exception 'this task has nobody assigned; send a request instead' using errcode = '22023';
  end if;
  if v.status not in ('accepted', 'in_progress', 'overdue') then
    raise exception 'only active tasks can be transferred' using errcode = '22023';
  end if;
  select * into v_target from public.household_members where id = p_member;
  if v_target.id is null or v_target.household_id <> v.household_id or v_target.kind <> 'adult'
     or p_member = v.assignee_member_id then
    raise exception 'choose another adult in your household' using errcode = '22023';
  end if;
  insert into public.task_requests (household_id, task_id, requested_member_id,
                                    requested_by_member_id, kind, message)
  values (v.household_id, p_task, p_member, v_me, 'transfer', p_message) returning id into v_req;
  update public.tasks set version = version + 1, updated_at = now() where id = p_task;
  perform internal.log_task(v, v_me, 'transfer_requested',
    jsonb_build_object('member_id', p_member, 'member', v_target.display_name, 'message', p_message));
  perform internal.enqueue(v.household_id, p_member, 'task_request',
    internal.member_name(v_me) || ' asked you to take over: ' || v.title,
    coalesce(p_message, 'Tap to accept or decline.'), v.id, p_dedupe => 'request:' || v_req);
  return v_req;
end $$;

create or replace function public.cancel_task_request(p_request uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.task_requests; v public.tasks; v_me uuid;
begin
  select * into r from public.task_requests where id = p_request for update;
  if r.id is null then raise exception 'request not found' using errcode = 'P0002'; end if;
  v := internal.task_for_update(r.task_id);
  v_me := internal.require_member(r.household_id);
  update public.task_requests set status = 'cancelled', responded_at = now()
   where id = r.id and status in ('pending', 'question', 'countered');
  if v.assignee_member_id is null and not exists (
      select 1 from public.task_requests where task_id = v.id and status in ('pending', 'question', 'countered')) then
    update public.tasks set status = 'unassigned', version = version + 1, updated_at = now()
     where id = v.id and status = 'requested' returning * into v;
  end if;
  perform internal.log_task(coalesce(v, internal.task_for_update(r.task_id)), v_me, 'request_cancelled',
    jsonb_build_object('member_id', r.requested_member_id));
end $$;

-- Put a task back in the open pool (assignee gives it up — everyone is told).
create or replace function public.unassign_task(p_task uuid, p_message text default null)
returns public.tasks language plpgsql security definer set search_path = '' as $$
declare v public.tasks; v_me uuid; v_prev uuid;
begin
  v := internal.task_for_update(p_task);
  v_me := internal.require_member(v.household_id);
  if v.assignee_member_id is distinct from v_me and not public.is_admin(v.household_id)
     and v.created_by_member_id is distinct from v_me then
    raise exception 'only the assignee, the creator or an admin can do this' using errcode = '42501';
  end if;
  v_prev := v.assignee_member_id;
  update public.tasks set assignee_member_id = null, status = 'unassigned', started_at = null,
         version = version + 1, updated_at = now()
   where id = p_task returning * into v;
  perform internal.log_task(v, v_me, 'unassigned', jsonb_build_object('from_member_id', v_prev,
                                                                       'message', p_message));
  return v;
end $$;

create or replace function public.start_task(p_task uuid)
returns public.tasks language plpgsql security definer set search_path = '' as $$
declare v public.tasks; v_me uuid;
begin
  v := internal.task_for_update(p_task);
  v_me := internal.require_member(v.household_id);
  if v.assignee_member_id is distinct from v_me then
    raise exception 'only the person responsible can start this task' using errcode = '42501';
  end if;
  if v.status not in ('accepted', 'overdue') then
    raise exception 'this task cannot be started now' using errcode = '22023';
  end if;
  update public.tasks set status = 'in_progress', started_at = now(), version = version + 1,
         updated_at = now() where id = p_task returning * into v;
  perform internal.log_task(v, v_me, 'started', '{}');
  return v;
end $$;

create or replace function internal.next_occurrence(p_due timestamptz, p_rule jsonb, p_tz text)
returns timestamptz language plpgsql stable as $$
declare v_local timestamp; v_interval int; v_day int; v_days int[]; i int;
begin
  if p_due is null or p_rule is null then return null; end if;
  v_local := p_due at time zone p_tz;
  v_interval := greatest(coalesce((p_rule ->> 'interval')::int, 1), 1);
  if p_rule ->> 'freq' = 'daily' then
    return (v_local + make_interval(days => v_interval)) at time zone p_tz;
  elsif p_rule ->> 'freq' = 'weekly' then
    v_days := coalesce(array(select jsonb_array_elements_text(p_rule -> 'days')::int), '{}');
    if cardinality(v_days) = 0 then
      return (v_local + make_interval(days => 7 * v_interval)) at time zone p_tz;
    end if;
    for i in 1..7 loop
      v_day := extract(dow from v_local + make_interval(days => i))::int;
      if v_day = any (v_days) then
        -- crossing into a new week with interval > 1 skips the extra weeks
        if v_interval > 1 and v_day <= extract(dow from v_local)::int then
          return (v_local + make_interval(days => i + 7 * (v_interval - 1))) at time zone p_tz;
        end if;
        return (v_local + make_interval(days => i)) at time zone p_tz;
      end if;
    end loop;
  elsif p_rule ->> 'freq' = 'monthly' then
    return (v_local + make_interval(months => v_interval)) at time zone p_tz;
  end if;
  return null;
end $$;

-- Create the next instance of a recurring task. The previous person is asked again — never assumed.
create or replace function internal.spawn_next_occurrence(p_task public.tasks, p_actor uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_next timestamptz; v_new uuid;
begin
  if p_task.recurrence is null or p_task.due_at is null then return; end if;
  v_next := internal.next_occurrence(p_task.due_at, p_task.recurrence,
                                     internal.household_tz(p_task.household_id));
  if v_next is null then return; end if;
  if (p_task.recurrence ->> 'until') is not null and v_next > (p_task.recurrence ->> 'until')::timestamptz then
    return;
  end if;
  if exists (select 1 from public.tasks where series_id = coalesce(p_task.series_id, p_task.id)
             and due_at = v_next) then
    return;
  end if;
  insert into public.tasks (household_id, title, description, kind, due_at, duration_min, location,
                            related_member_id, related_pet_id, priority, notes, checklist,
                            reminder_minutes, recurrence, series_id, created_by_member_id)
  values (p_task.household_id, p_task.title, p_task.description, p_task.kind, v_next,
          p_task.duration_min, p_task.location, p_task.related_member_id, p_task.related_pet_id,
          p_task.priority, p_task.notes,
          coalesce((select jsonb_agg(item - 'done') from jsonb_array_elements(p_task.checklist) item), '[]'),
          p_task.reminder_minutes, p_task.recurrence, coalesce(p_task.series_id, p_task.id),
          p_task.created_by_member_id)
  returning id into v_new;
  insert into public.task_activity (household_id, task_id, actor_member_id, action, details)
  values (p_task.household_id, v_new, p_actor, 'created',
          jsonb_build_object('mode', 'recurring', 'previous_task_id', p_task.id));
  if p_task.assignee_member_id is not null then
    insert into public.task_requests (household_id, task_id, requested_member_id,
                                      requested_by_member_id, message)
    values (p_task.household_id, v_new, p_task.assignee_member_id, p_task.created_by_member_id,
            'Recurring: you did the last one. Can you take this one too?');
    update public.tasks set status = 'requested' where id = v_new;
  end if;
end $$;

create or replace function public.complete_task(p_task uuid, p_note text default null)
returns public.tasks language plpgsql security definer set search_path = '' as $$
declare v public.tasks; v_me uuid;
begin
  v := internal.task_for_update(p_task);
  v_me := internal.require_member(v.household_id);
  if v.status = 'completed' then return v; end if; -- idempotent
  if v.status = 'cancelled' then
    raise exception 'this task was cancelled' using errcode = '22023';
  end if;
  update public.task_requests set status = 'superseded', responded_at = now()
   where task_id = p_task and status in ('pending', 'question', 'countered');
  update public.tasks set status = 'completed', completed_at = now(), completed_by_member_id = v_me,
         assignee_member_id = coalesce(assignee_member_id, v_me),
         version = version + 1, updated_at = now()
   where id = p_task returning * into v;
  perform internal.log_task(v, v_me, 'completed', jsonb_build_object('note', p_note));
  if v.created_by_member_id is not null and v.created_by_member_id <> v_me then
    perform internal.enqueue(v.household_id, v.created_by_member_id, 'task_completed',
      'Done: ' || v.title, internal.member_name(v_me) || ' finished this.', v.id);
  end if;
  perform internal.spawn_next_occurrence(v, v_me);
  return v;
end $$;

create or replace function public.cancel_task(p_task uuid, p_reason text default null)
returns public.tasks language plpgsql security definer set search_path = '' as $$
declare v public.tasks; v_me uuid;
begin
  v := internal.task_for_update(p_task);
  v_me := internal.require_member(v.household_id);
  if v.created_by_member_id is distinct from v_me and not public.is_admin(v.household_id)
     and v.assignee_member_id is distinct from v_me then
    raise exception 'only the creator, the assignee or an admin can cancel' using errcode = '42501';
  end if;
  if v.status in ('completed', 'cancelled') then return v; end if;
  update public.task_requests set status = 'cancelled', responded_at = now()
   where task_id = p_task and status in ('pending', 'question', 'countered');
  update public.tasks set status = 'cancelled', cancelled_at = now(), version = version + 1,
         updated_at = now() where id = p_task returning * into v;
  perform internal.log_task(v, v_me, 'cancelled', jsonb_build_object('reason', p_reason));
  if v.assignee_member_id is not null and v.assignee_member_id <> v_me then
    perform internal.enqueue(v.household_id, v.assignee_member_id, 'task_cancelled',
      'Cancelled: ' || v.title, coalesce(p_reason, 'You don''t need to do this anymore.'), v.id);
  end if;
  return v;
end $$;

create or replace function public.reopen_task(p_task uuid)
returns public.tasks language plpgsql security definer set search_path = '' as $$
declare v public.tasks; v_me uuid;
begin
  v := internal.task_for_update(p_task);
  v_me := internal.require_member(v.household_id);
  if v.status not in ('completed', 'cancelled') then return v; end if;
  update public.tasks set status = case when assignee_member_id is null
           then 'unassigned'::public.task_status else 'accepted'::public.task_status end,
         completed_at = null, completed_by_member_id = null, cancelled_at = null,
         version = version + 1, updated_at = now()
   where id = p_task returning * into v;
  perform internal.log_task(v, v_me, 'reopened', '{}');
  return v;
end $$;

-- ---------------------------------------------------------------- dog care
-- Potty state is plain arithmetic on logged times:
--   next due   = last successful potty + interval
--   unsuccessful outing after that → retry reminder = outing + retry interval (baseline unchanged)
create or replace function public.pet_status(p_pet uuid)
returns table (pet_id uuid, interval_min int, retry_min int,
               last_success_at timestamptz, last_success_by uuid, last_success_result public.potty_result,
               last_outing_at timestamptz, last_outing_by uuid, last_outing_success boolean,
               potty_due_at timestamptz, retry_due_at timestamptz, next_reminder_at timestamptz,
               is_overdue boolean, next_task_id uuid, next_task_assignee uuid, next_task_status public.task_status,
               last_walk_at timestamptz, last_feed_at timestamptz, last_water_at timestamptz,
               last_medication_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare p public.pets; h public.households; s public.dog_care_logs; o public.dog_care_logs;
        v_due timestamptz; v_retry timestamptz; v_next timestamptz; t public.tasks;
begin
  select * into p from public.pets where id = p_pet;
  if p.id is null then raise exception 'pet not found' using errcode = 'P0002'; end if;
  if not (public.is_member(p.household_id) or auth.role() = 'service_role' or auth.uid() is null) then
    raise exception 'not a member of this household' using errcode = '42501';
  end if;
  select * into h from public.households where id = p.household_id;
  select * into s from public.dog_care_logs
   where dog_care_logs.pet_id = p_pet and care_type = 'potty' and success
   order by occurred_at desc limit 1;
  select * into o from public.dog_care_logs
   where dog_care_logs.pet_id = p_pet and care_type = 'potty'
   order by occurred_at desc limit 1;
  if s.id is not null then
    v_due := s.occurred_at + make_interval(mins => h.potty_interval_min);
  end if;
  if o.id is not null and not o.success and (s.id is null or o.occurred_at > s.occurred_at) then
    v_retry := o.occurred_at + make_interval(mins => h.potty_retry_min);
  end if;
  v_next := coalesce(v_retry, v_due);
  select * into t from public.tasks
   where related_pet_id = p_pet and kind = 'dog_potty'
     and status in ('unassigned', 'requested', 'accepted', 'in_progress', 'declined', 'overdue')
   order by due_at nulls last limit 1;
  return query select p.id, h.potty_interval_min, h.potty_retry_min,
    s.occurred_at, s.done_by_member_id, s.potty_result,
    o.occurred_at, o.done_by_member_id, o.success,
    v_due, v_retry, v_next, (v_next is not null and v_next < now()),
    t.id, t.assignee_member_id, t.status,
    (select max(occurred_at) from public.dog_care_logs l where l.pet_id = p_pet and l.care_type = 'walk'),
    (select max(occurred_at) from public.dog_care_logs l where l.pet_id = p_pet and l.care_type = 'feed'),
    (select max(occurred_at) from public.dog_care_logs l where l.pet_id = p_pet and l.care_type = 'water'),
    (select max(occurred_at) from public.dog_care_logs l where l.pet_id = p_pet and l.care_type = 'medication');
end $$;

create or replace function public.log_dog_care(
  p_pet uuid, p_type public.care_type, p_potty_result public.potty_result default null,
  p_occurred_at timestamptz default null, p_notes text default null, p_custom_label text default null,
  p_done_by uuid default null, p_success boolean default true)
returns public.dog_care_logs language plpgsql security definer set search_path = '' as $$
declare p public.pets; v_me uuid; v_log public.dog_care_logs; v_by uuid; t public.tasks;
begin
  select * into p from public.pets where id = p_pet;
  if p.id is null then raise exception 'pet not found' using errcode = 'P0002'; end if;
  v_me := internal.require_member(p.household_id);
  v_by := coalesce(p_done_by, v_me);
  if internal.member_household(v_by) <> p.household_id then
    raise exception 'that person is not in this household' using errcode = '22023';
  end if;
  if coalesce(p_occurred_at, now()) > now() + interval '5 minutes' then
    raise exception 'care can''t be logged in the future' using errcode = '22023';
  end if;
  if p_type = 'potty' and p_potty_result is null then
    raise exception 'choose pee, poop, both or did not go' using errcode = '22023';
  end if;
  insert into public.dog_care_logs (household_id, pet_id, care_type, potty_result, success,
                                    custom_label, done_by_member_id, occurred_at, notes, created_by)
  values (p.household_id, p_pet, p_type, case when p_type = 'potty' then p_potty_result end,
          coalesce(p_success, true), p_custom_label, v_by, coalesce(p_occurred_at, now()), p_notes,
          auth.uid())
  returning * into v_log;
  -- a successful potty break completes any open "take the dog out" task
  if p_type = 'potty' and v_log.success then
    for t in select * from public.tasks
             where related_pet_id = p_pet and kind = 'dog_potty'
               and status in ('unassigned', 'requested', 'accepted', 'in_progress', 'declined', 'overdue')
             for update loop
      update public.task_requests set status = 'superseded', responded_at = now()
       where task_id = t.id and status in ('pending', 'question', 'countered');
      update public.tasks set status = 'completed', completed_at = v_log.occurred_at,
             completed_by_member_id = v_by, assignee_member_id = coalesce(assignee_member_id, v_by),
             version = version + 1, updated_at = now()
       where id = t.id returning * into t;
      perform internal.log_task(t, v_me, 'completed', jsonb_build_object('via', 'dog_log', 'log_id', v_log.id));
    end loop;
  end if;
  return v_log;
end $$;

-- Ask someone (or make open) to take the dog out at the next reminder time.
create or replace function public.request_next_potty(p_pet uuid, p_member uuid default null,
                                                     p_message text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare p public.pets; st record; v_task uuid;
begin
  select * into p from public.pets where id = p_pet;
  if p.id is null then raise exception 'pet not found' using errcode = 'P0002'; end if;
  perform internal.require_member(p.household_id);
  select * into st from public.pet_status(p_pet);
  if st.next_task_id is not null then
    if p_member is not null then
      perform public.request_task(st.next_task_id, p_member, p_message);
    end if;
    return st.next_task_id;
  end if;
  v_task := public.create_task(
    p.household_id, 'Take ' || p.name || ' outside', greatest(coalesce(st.next_reminder_at, now()), now()),
    15, 'dog_potty', null, null, null, p_pet, 'normal', null, '[]', '{5}', null,
    case when p_member is null then 'open' else 'request' end, p_member, p_message);
  return v_task;
end $$;

-- ---------------------------------------------------------------- grants
revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated, service_role;
revoke execute on all functions in schema internal from public, anon, authenticated;
grant execute on function internal.is_valid_timezone(text), internal.member_household(uuid)
  to authenticated;
grant execute on all functions in schema internal to service_role;
