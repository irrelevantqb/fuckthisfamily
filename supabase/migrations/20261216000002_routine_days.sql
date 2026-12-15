-- Routines can be split by weekday ("Mom does Mondays, Dad does Tue–Fri"), and anyone can take a
-- single day. Additions only: existing routines keep one owner for every day until someone splits them.

alter table public.task_series add column day_owners jsonb not null default '{}'::jsonb;
alter table public.series_requests add column days int[];
alter table public.series_requests add constraint series_requests_days_check
  check (days is null or (cardinality(days) between 1 and 7 and days <@ array[0,1,2,3,4,5,6]));

-- ---------------------------------------------------------------- helpers
-- Who is responsible for the day starting at p_at: that weekday's owner, else the main owner once accepted.
create or replace function internal.series_owner_for(s public.task_series, p_at timestamptz)
returns uuid language sql stable security definer set search_path = '' as $$
  select coalesce(
    (s.day_owners ->> extract(dow from p_at at time zone internal.household_tz(s.household_id))::int::text)::uuid,
    case when s.owner_status = 'accepted' then s.owner_member_id end)
$$;

-- "Mondays", "Mondays and Fridays", "Mon, Wed, Fri"
create or replace function internal.days_label(p_days int[])
returns text language sql immutable set search_path = '' as $$
  select case when cardinality(p_days) <= 2
    then (select string_agg(to_char(date '2023-01-01' + d, 'FMDay') || 's', ' and ' order by d) from unnest(p_days) d)
    else (select string_agg(to_char(date '2023-01-01' + d, 'Dy'), ', ' order by d) from unnest(p_days) d) end
$$;

-- Give weekdays p_days to p_to (null = back to the main owner). Moves the upcoming days that
-- still belong to the previous person; days someone is covering one time stay as they are.
-- Returns the previous person for each weekday, as {"1": member_id}.
create or replace function internal.assign_weekdays(p_series uuid, p_days int[], p_to uuid, p_actor uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare s public.task_series; v_sched int[]; v_prev jsonb := '{}'; d int; v_owners jsonb; tz text;
begin
  select * into s from public.task_series where id = p_series for update;
  tz := internal.household_tz(s.household_id);
  if s.recurrence ->> 'freq' = 'daily' and coalesce((s.recurrence ->> 'interval')::int, 1) = 1 then
    -- every day is the same as weekly on all seven days
    update public.task_series set recurrence = jsonb_build_object('freq', 'weekly', 'interval', 1, 'days', jsonb_build_array(0,1,2,3,4,5,6))
     where id = s.id returning * into s;
  end if;
  if s.recurrence ->> 'freq' <> 'weekly' then
    raise exception 'only weekly routines can be split by day' using errcode = '22023';
  end if;
  v_sched := array(select jsonb_array_elements_text(s.recurrence -> 'days')::int);
  if cardinality(v_sched) = 0 then v_sched := array[extract(dow from s.starts_on)::int]; end if;
  if p_days is null or cardinality(p_days) = 0 or not (p_days <@ v_sched) then
    raise exception 'pick days this routine happens on' using errcode = '22023';
  end if;

  v_owners := s.day_owners;
  foreach d in array p_days loop
    v_prev := v_prev || jsonb_build_object(d::text, coalesce(v_owners ->> d::text,
                case when s.owner_status = 'accepted' then s.owner_member_id::text end));
    if p_to is null or (s.owner_status = 'accepted' and p_to = s.owner_member_id) then
      v_owners := v_owners - d::text;
    else
      v_owners := v_owners || jsonb_build_object(d::text, p_to);
    end if;
  end loop;

  -- one person on every day: they are simply responsible for the routine
  if p_to is not null and (select bool_and(coalesce(v_owners ->> x::text,
        case when s.owner_status = 'accepted' then s.owner_member_id::text end) = p_to::text) from unnest(v_sched) x) then
    update public.series_requests set status = 'superseded', responded_at = now()
     where series_id = s.id and status = 'pending' and kind = 'own';
    update public.task_series set owner_member_id = p_to, owner_status = 'accepted', day_owners = '{}',
           version = version + 1, updated_at = now() where id = s.id returning * into s;
  else
    update public.task_series set day_owners = v_owners, version = version + 1, updated_at = now()
     where id = s.id returning * into s;
  end if;

  -- move the upcoming days on those weekdays
  update public.task_requests r set status = 'superseded', responded_at = now()
    from public.tasks t
   where r.task_id = t.id and t.series_id = s.id and t.due_at > now()
     and r.kind = 'cover' and r.status in ('pending', 'question', 'countered')
     and extract(dow from t.due_at at time zone tz)::int = any (p_days)
     and t.assignee_member_id is not distinct from (v_prev ->> extract(dow from t.due_at at time zone tz)::int::text)::uuid;
  with changed as (
    update public.tasks t set
        assignee_member_id = internal.series_owner_for(s, t.due_at),
        status = case when internal.series_owner_for(s, t.due_at) is not null then 'accepted'
                      when s.owner_status = 'pending' then 'requested' else 'unassigned' end::public.task_status,
        help_wanted = false, version = version + 1, updated_at = now()
     where t.series_id = s.id and t.due_at > now()
       and t.status in ('unassigned', 'requested', 'declined', 'accepted')
       and extract(dow from t.due_at at time zone tz)::int = any (p_days)
       and (t.assignee_member_id is null
            or t.assignee_member_id is not distinct from (v_prev ->> extract(dow from t.due_at at time zone tz)::int::text)::uuid)
       and t.assignee_member_id is distinct from internal.series_owner_for(s, t.due_at)
    returning t.id, t.household_id, t.assignee_member_id)
  insert into public.task_activity (household_id, task_id, actor_member_id, action, details)
  select household_id, id, p_actor, 'owner_changed',
         jsonb_build_object('member_id', assignee_member_id, 'member', internal.member_name(assignee_member_id),
                            'days', to_jsonb(p_days)) from changed;
  perform internal.materialize_series(s.id);
  perform internal.audit(s.household_id, 'assign_days', 'routine', s.id::text,
                         jsonb_build_object('days', to_jsonb(p_days), 'member_id', p_to));
  return v_prev;
end $$;

-- Tell everyone who lost or gained weekdays (except the person acting).
create or replace function internal.notify_weekday_change(s public.task_series, p_prev jsonb, p_to uuid,
                                                         p_also uuid default null, p_message text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare r record; v_actor_days int[];
begin
  for r in select (value #>> '{}')::uuid as member, array_agg(key::int order by key::int) as days
             from jsonb_each(p_prev) where value <> 'null'::jsonb group by 1 loop
    continue when r.member is not distinct from p_to;
    perform internal.enqueue(s.household_id, r.member, 'routine_changed',
      coalesce(internal.member_name(p_to), 'Someone') || ' is taking ' || internal.days_label(r.days) || ' for: ' || s.title,
      coalesce(p_message, 'You no longer do those days. The rest stay yours.'), p_url => '/routines/' || s.id);
  end loop;
  if p_also is not null and p_also is distinct from p_to
     and not exists (select 1 from jsonb_each_text(p_prev) e where e.value = p_also::text) then
    select array_agg(key::int order by key::int) into v_actor_days from jsonb_object_keys(p_prev) key;
    perform internal.enqueue(s.household_id, p_also, 'routine_accepted',
      coalesce(internal.member_name(p_to), 'Someone') || ' will do ' || internal.days_label(v_actor_days) || ': ' || s.title,
      coalesce(p_message, initcap(internal.series_label(s))), p_url => '/routines/' || s.id);
  end if;
end $$;

-- ---------------------------------------------------------------- take one day, right away
create or replace function public.take_day(p_task uuid)
returns public.tasks language plpgsql security definer set search_path = '' as $$
declare v public.tasks; v_me uuid; v_prev uuid; v_when text;
begin
  v := internal.task_for_update(p_task);
  v_me := internal.require_member(v.household_id);
  if not internal.can_take_tasks(v_me, v.household_id) then
    raise exception 'you need your own Homebase login to take days' using errcode = '42501';
  end if;
  if v.series_id is null then
    raise exception 'only days of a routine can be taken this way' using errcode = '22023';
  end if;
  if v.assignee_member_id = v_me then
    raise exception 'this day is already yours' using errcode = '22023';
  end if;
  if v.status not in ('unassigned', 'requested', 'declined', 'accepted', 'overdue') then
    raise exception 'this day is already %', replace(v.status::text, '_', ' ') using errcode = '22023';
  end if;
  v_prev := v.assignee_member_id;
  update public.task_requests set status = 'superseded', responded_at = now()
   where task_id = p_task and status in ('pending', 'question', 'countered');
  update public.scheduled_notifications set status = 'cancelled'
   where task_id = p_task and kind = 'help_wanted' and status = 'pending';
  update public.tasks set assignee_member_id = v_me, status = 'accepted', help_wanted = false,
                          version = version + 1, updated_at = now()
   where id = p_task returning * into v;
  perform internal.log_task(v, v_me, 'took_day',
    jsonb_build_object('from_member_id', v_prev, 'member', internal.member_name(v_prev)));
  if v_prev is not null then
    v_when := to_char(v.due_at at time zone internal.household_tz(v.household_id), 'FMDy FMHH12:MI AM');
    perform internal.enqueue(v.household_id, v_prev, 'task_accepted',
      internal.member_name(v_me) || ' is doing ' || v.title || ', ' || v_when,
      'Just this once. You don''t need to do this day.', v.id);
  end if;
  return v;
end $$;

-- ---------------------------------------------------------------- weekdays
-- "I'll do Mondays": immediate, the people who had those days are told.
create or replace function public.take_weekdays(p_series uuid, p_days int[])
returns public.task_series language plpgsql security definer set search_path = '' as $$
declare s public.task_series; v_me uuid; v_prev jsonb;
begin
  s := internal.series_for_update(p_series);
  v_me := internal.require_member(s.household_id);
  if not s.active then raise exception 'this routine has ended' using errcode = '22023'; end if;
  if not internal.can_take_tasks(v_me, s.household_id) then
    raise exception 'you need your own Homebase login to take days' using errcode = '42501';
  end if;
  v_prev := internal.assign_weekdays(s.id, p_days, v_me, v_me);
  s := internal.series_for_update(s.id);
  perform internal.notify_weekday_change(s, v_prev, v_me);
  return s;
end $$;

-- "I can't do Mondays anymore": back to the main owner (or open if there is none).
create or replace function public.release_weekdays(p_series uuid, p_days int[])
returns public.task_series language plpgsql security definer set search_path = '' as $$
declare s public.task_series; v_me uuid; d int;
begin
  s := internal.series_for_update(p_series);
  v_me := internal.require_member(s.household_id);
  if p_days is null or cardinality(p_days) = 0 then raise exception 'pick the days to give back' using errcode = '22023'; end if;
  foreach d in array p_days loop
    if (s.day_owners ->> d::text) is distinct from v_me::text and not public.is_admin(s.household_id) then
      raise exception 'you can only give back days that are yours' using errcode = '42501';
    end if;
  end loop;
  perform internal.assign_weekdays(s.id, p_days, null, v_me);
  s := internal.series_for_update(s.id);
  if s.owner_status = 'accepted' and s.owner_member_id <> v_me then
    perform internal.enqueue(s.household_id, s.owner_member_id, 'routine_changed',
      internal.member_name(v_me) || ' gave ' || internal.days_label(p_days) || ' back: ' || s.title,
      'Those days are yours again.', p_url => '/routines/' || s.id);
  end if;
  return s;
end $$;

-- Ask someone to be responsible for the whole routine, or (p_days) for some weekdays.
drop function public.request_series_owner(uuid, uuid, text);
create or replace function public.request_series_owner(p_series uuid, p_member uuid, p_message text default null,
                                                       p_days int[] default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare s public.task_series; v_me uuid; v_req uuid; v_kind text; d int;
begin
  s := internal.series_for_update(p_series);
  v_me := internal.require_member(s.household_id);
  if not s.active then raise exception 'this routine has ended' using errcode = '22023'; end if;
  if not internal.can_take_tasks(p_member, s.household_id) then
    raise exception 'that person needs their own Homebase login to be responsible' using errcode = '22023';
  end if;

  if p_days is not null then
    if p_member = v_me then
      perform public.take_weekdays(s.id, p_days);
      return null;
    end if;
    foreach d in array p_days loop
      if internal.series_owner_for(s, (s.starts_on + ((d - extract(dow from s.starts_on)::int + 7) % 7) + s.start_time)
                                       at time zone internal.household_tz(s.household_id)) is not distinct from p_member then
        raise exception '% already does %', internal.member_name(p_member), internal.days_label(array[d]) using errcode = '22023';
      end if;
      if s.owner_member_id is distinct from v_me and (s.day_owners ->> d::text) is distinct from v_me::text
         and s.created_by_member_id is distinct from v_me and not public.is_admin(s.household_id) then
        raise exception 'only the person who does those days, the creator or an admin can hand them over' using errcode = '42501';
      end if;
    end loop;
    if not (p_days <@ coalesce(array(select jsonb_array_elements_text(s.recurrence -> 'days')::int),
                              case when s.recurrence ->> 'freq' = 'daily' then array[0,1,2,3,4,5,6] end)) then
      raise exception 'pick days this routine happens on' using errcode = '22023';
    end if;
    insert into public.series_requests (household_id, series_id, requested_member_id, requested_by_member_id, kind, message, days)
    values (s.household_id, s.id, p_member, v_me, 'handover', p_message, p_days)
    on conflict (series_id, requested_member_id) where status = 'pending'
      do update set message = excluded.message, days = excluded.days, kind = excluded.kind
    returning id into v_req;
    perform internal.enqueue(s.household_id, p_member, 'routine_request',
      internal.member_name(v_me) || ' asked you to take ' || internal.days_label(p_days) || ': ' || s.title,
      coalesce(p_message, initcap(internal.series_label(s)) || '. Accept once and those days are yours.'),
      p_url => '/routines/' || s.id, p_dedupe => 'routine-req:' || v_req || ':' || array_to_string(p_days, ''));
    return v_req;
  end if;

  if s.owner_status = 'accepted' and s.owner_member_id = p_member then
    raise exception 'they are already responsible' using errcode = '22023';
  end if;
  if s.owner_status = 'accepted' and s.owner_member_id <> v_me and s.created_by_member_id is distinct from v_me
     and not public.is_admin(s.household_id) then
    raise exception 'only the responsible person, the creator or an admin can hand this over' using errcode = '42501';
  end if;
  -- taking it yourself when nobody owns it
  if p_member = v_me and s.owner_status <> 'accepted' then
    update public.series_requests set status = 'superseded', responded_at = now()
     where series_id = s.id and status = 'pending' and days is null;
    update public.task_series set owner_member_id = v_me, owner_status = 'accepted',
           version = version + 1, updated_at = now() where id = s.id;
    perform internal.series_assign_future(s.id, null, v_me, v_me);
    perform internal.materialize_series(s.id);
    return null;
  end if;
  v_kind := case when s.owner_status = 'accepted' then 'handover' else 'own' end;
  if v_kind = 'own' then
    update public.series_requests set status = 'superseded', responded_at = now()
     where series_id = s.id and status = 'pending' and requested_member_id <> p_member and days is null;
    update public.task_series set owner_member_id = p_member, owner_status = 'pending',
           version = version + 1, updated_at = now() where id = s.id;
    update public.tasks set status = 'requested', version = version + 1, updated_at = now()
     where series_id = s.id and status in ('unassigned', 'declined') and assignee_member_id is null and due_at > now();
  end if;
  insert into public.series_requests (household_id, series_id, requested_member_id, requested_by_member_id, kind, message)
  values (s.household_id, s.id, p_member, v_me, v_kind, p_message)
  on conflict (series_id, requested_member_id) where status = 'pending'
    do update set message = excluded.message, days = null, kind = excluded.kind
  returning id into v_req;
  perform internal.enqueue(s.household_id, p_member, 'routine_request',
    internal.member_name(v_me) || case when v_kind = 'handover' then ' asked you to take over: '
                                       else ' asked you to be responsible for: ' end || s.title,
    coalesce(p_message, initcap(internal.series_label(s)) || '. Accept once and every day is yours.'),
    p_url => '/routines/' || s.id, p_dedupe => 'routine-req:' || v_req);
  return v_req;
end $$;

-- ---------------------------------------------------------------- updated for weekday owners
create or replace function internal.materialize_series(p_series uuid, p_days int default 14)
returns int language plpgsql security definer set search_path = '' as $$
declare s public.task_series; tz text; v_today date; v_at timestamptz; v_id uuid; n int := 0;
begin
  select * into s from public.task_series where id = p_series;
  if s.id is null or not s.active then return 0; end if;
  tz := internal.household_tz(s.household_id);
  v_today := (now() at time zone tz)::date;
  for v_at in select * from internal.series_occurrences(s.id, v_today, v_today + p_days) loop
    continue when v_at < now();
    insert into public.tasks (household_id, title, description, kind, due_at, duration_min, location,
                              related_member_id, related_pet_id, priority, notes, checklist,
                              reminder_minutes, recurrence, series_id, created_by_member_id,
                              status, assignee_member_id)
    values (s.household_id, s.title, s.description, s.kind, v_at, s.duration_min, s.location,
            s.related_member_id, s.related_pet_id, s.priority, s.notes, s.checklist,
            s.reminder_minutes, s.recurrence, s.id, s.created_by_member_id,
            case when internal.series_owner_for(s, v_at) is not null then 'accepted'
                 when s.owner_status = 'pending' then 'requested' else 'unassigned' end::public.task_status,
            internal.series_owner_for(s, v_at))
    on conflict (series_id, due_at) where series_id is not null do nothing
    returning id into v_id;
    if v_id is not null then
      insert into public.task_activity (household_id, task_id, actor_member_id, action, details)
      values (s.household_id, v_id, null, 'created',
              jsonb_build_object('mode', 'routine', 'owner_member_id', internal.series_owner_for(s, v_at)));
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

create or replace function public.update_series(p_series uuid, p_expected_version int, p_patch jsonb)
returns public.task_series language plpgsql security definer set search_path = '' as $$
declare s public.task_series; v_me uuid;
begin
  s := internal.series_for_update(p_series);
  v_me := internal.require_member(s.household_id);
  if s.owner_member_id is distinct from v_me and s.created_by_member_id is distinct from v_me
     and not public.is_admin(s.household_id) then
    raise exception 'only the responsible person, the creator or an admin can edit this routine' using errcode = '42501';
  end if;
  if s.version <> p_expected_version then
    raise exception 'conflict: someone else changed this routine' using errcode = 'P0409';
  end if;
  if p_patch ? 'recurrence' and (p_patch -> 'recurrence' = 'null'::jsonb
     or (p_patch -> 'recurrence' ->> 'freq') not in ('daily', 'weekly', 'monthly')) then
    raise exception 'choose how it repeats' using errcode = '22023';
  end if;
  update public.task_series set
    title = coalesce(trim(p_patch ->> 'title'), title),
    description = case when p_patch ? 'description' then p_patch ->> 'description' else description end,
    location = case when p_patch ? 'location' then p_patch ->> 'location' else location end,
    notes = case when p_patch ? 'notes' then p_patch ->> 'notes' else notes end,
    duration_min = coalesce((p_patch ->> 'duration_min')::int, duration_min),
    start_time = coalesce((p_patch ->> 'start_time')::time, start_time),
    recurrence = coalesce(p_patch -> 'recurrence', recurrence),
    ends_on = case when p_patch ? 'ends_on' then (p_patch ->> 'ends_on')::date else ends_on end,
    version = version + 1, updated_at = now()
  where id = s.id returning * into s;
  if p_patch ? 'reminder_minutes' then
    update public.task_series set reminder_minutes =
      array(select jsonb_array_elements_text(p_patch -> 'reminder_minutes')::int) where id = s.id
    returning * into s;
  end if;
  -- weekday owners only for days still on the schedule
  if s.recurrence ->> 'freq' = 'weekly' then
    update public.task_series set day_owners = coalesce((select jsonb_object_agg(k, v) from jsonb_each(day_owners) e(k, v)
             where k::int in (select jsonb_array_elements_text(s.recurrence -> 'days')::int)), '{}')
     where id = s.id returning * into s;
  elsif s.recurrence ->> 'freq' <> 'daily' or coalesce((s.recurrence ->> 'interval')::int, 1) <> 1 then
    update public.task_series set day_owners = '{}' where id = s.id returning * into s;
  end if;
  -- rebuild the upcoming days that nobody has started or been handed
  delete from public.tasks
   where series_id = s.id and due_at > now() and status in ('unassigned', 'requested', 'accepted')
     and (assignee_member_id is null or assignee_member_id is not distinct from internal.series_owner_for(s, due_at))
     and not help_wanted
     and not exists (select 1 from public.task_comments c where c.task_id = tasks.id)
     and not exists (select 1 from public.attachments a where a.task_id = tasks.id);
  perform internal.materialize_series(s.id);
  perform internal.audit(s.household_id, 'update', 'routine', s.id::text, p_patch);
  return s;
end $$;

create or replace function public.respond_series_request(p_request uuid, p_action text, p_message text default null)
returns public.task_series language plpgsql security definer set search_path = '' as $$
declare r public.series_requests; s public.task_series; v_me uuid; v_old uuid; v_prev jsonb;
begin
  select * into r from public.series_requests where id = p_request for update;
  if r.id is null then raise exception 'request not found' using errcode = 'P0002'; end if;
  s := internal.series_for_update(r.series_id);
  v_me := internal.require_member(r.household_id);
  if r.requested_member_id <> v_me then
    raise exception 'only the person who was asked can answer' using errcode = '42501';
  end if;
  if r.status <> 'pending' then raise exception 'this request was already answered' using errcode = '22023'; end if;
  if not s.active then
    update public.series_requests set status = 'superseded', responded_at = now() where id = r.id;
    raise exception 'this routine has ended' using errcode = '22023';
  end if;

  if p_action = 'accept' and r.days is not null then
    -- taking some weekdays
    update public.series_requests set status = 'accepted', response_message = p_message, responded_at = now()
     where id = r.id;
    v_prev := internal.assign_weekdays(s.id, r.days, v_me, v_me);
    s := internal.series_for_update(s.id);
    perform internal.notify_weekday_change(s, v_prev, v_me, r.requested_by_member_id, p_message);
  elsif p_action = 'accept' then
    v_old := case when s.owner_status = 'accepted' then s.owner_member_id end;
    update public.series_requests set status = 'accepted', response_message = p_message, responded_at = now()
     where id = r.id;
    update public.series_requests set status = 'superseded', responded_at = now()
     where series_id = s.id and id <> r.id and status = 'pending';
    update public.task_series set owner_member_id = v_me, owner_status = 'accepted',
           version = version + 1, updated_at = now() where id = s.id returning * into s;
    perform internal.series_assign_future(s.id, v_old, v_me, v_me);
    perform internal.materialize_series(s.id);
    if r.requested_by_member_id is not null and r.requested_by_member_id <> v_me then
      perform internal.enqueue(s.household_id, r.requested_by_member_id, 'routine_accepted',
        internal.member_name(v_me) || ' is now responsible for: ' || s.title,
        coalesce(p_message, initcap(internal.series_label(s))), p_url => '/routines/' || s.id);
    end if;
    if v_old is not null and v_old <> v_me and v_old is distinct from r.requested_by_member_id then
      perform internal.enqueue(s.household_id, v_old, 'routine_accepted',
        internal.member_name(v_me) || ' took over: ' || s.title, 'You are no longer responsible.',
        p_url => '/routines/' || s.id);
    end if;
  elsif p_action = 'decline' then
    update public.series_requests set status = 'declined', response_message = p_message, responded_at = now()
     where id = r.id;
    if r.kind = 'own' and s.owner_status = 'pending' and s.owner_member_id = v_me then
      update public.task_series set owner_member_id = null, owner_status = 'none',
             version = version + 1, updated_at = now() where id = s.id returning * into s;
      update public.tasks set status = 'unassigned', version = version + 1, updated_at = now()
       where series_id = s.id and status = 'requested' and assignee_member_id is null and due_at > now();
    end if;
    if r.requested_by_member_id is not null then
      perform internal.enqueue(s.household_id, r.requested_by_member_id, 'routine_declined',
        internal.member_name(v_me) || ' can''t take on: ' || s.title,
        coalesce(p_message, case when r.kind = 'own' then 'Ask someone else from the routine page.'
                                 else 'You are still responsible.' end),
        p_url => '/routines/' || s.id);
    end if;
  else
    raise exception 'unknown action %', p_action using errcode = '22023';
  end if;
  return s;
end $$;

-- ---------------------------------------------------------------- grants
revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated, service_role;
revoke execute on all functions in schema internal from public, anon, authenticated;
grant execute on function internal.is_valid_timezone(text), internal.member_household(uuid)
  to authenticated;
grant execute on function internal.safe_uuid(text) to authenticated;
grant execute on all functions in schema internal to service_role;
