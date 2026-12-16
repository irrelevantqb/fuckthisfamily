-- Weekly schedules with dates: "School, Mon–Fri 9–5, from Jan 5 until Mar 20".
-- effective_from / effective_to (exclusive) already exist and drive busy times; this lets people set
-- them, and makes edit / remove work for items that start later or have an end date.

-- The column default was the server's UTC date, which in a US evening is already tomorrow. With no
-- default the trigger can tell "not given" (null → household's local today) from a chosen date.
alter table public.recurring_schedules alter column effective_from drop default;

create or replace function internal.schedule_local_start()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.effective_from is null then
    new.effective_from := (now() at time zone internal.household_tz(new.household_id))::date;
  end if;
  if new.effective_to is not null and new.effective_to <= new.effective_from then
    raise exception 'the last day can’t be before the first day' using errcode = '22023';
  end if;
  return new;
end $$;

-- Remove: an item that hasn't started is deleted; a started one ends today (also when it had a
-- later end date).
create or replace function public.end_recurring_schedule(p_schedule uuid, p_on date default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v public.recurring_schedules; v_today date;
begin
  select * into v from public.recurring_schedules where id = p_schedule for update;
  if v.id is null then raise exception 'schedule not found' using errcode = 'P0002'; end if;
  perform internal.require_member(v.household_id);
  if not public.can_manage_member(v.member_id) then
    raise exception 'you cannot change this schedule' using errcode = '42501';
  end if;
  v_today := coalesce(p_on, (now() at time zone internal.household_tz(v.household_id))::date);
  if v.effective_from >= v_today or (v.effective_to is not null and v.effective_to <= v.effective_from) then
    delete from public.recurring_schedules where id = v.id;
  else
    update public.recurring_schedules set effective_to = v_today
     where id = v.id and (effective_to is null or effective_to > v_today);
  end if;
end $$;

drop function if exists public.update_recurring_schedule(uuid, text, smallint[], time, time, public.availability_state, text, date);

-- p_dates = true: p_from / p_until (last day, inclusive; null = no end) are the item's dates.
-- p_dates = false (older callers): dates stay as they are; p_from is the day a change applies from.
create or replace function public.update_recurring_schedule(
  p_schedule uuid, p_title text, p_days smallint[], p_start time, p_end time,
  p_state public.availability_state, p_location text default null, p_from date default null,
  p_until date default null, p_dates boolean default false)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v public.recurring_schedules; v_today date; v_from date; v_to date; v_new uuid;
begin
  select * into v from public.recurring_schedules where id = p_schedule for update;
  if v.id is null then raise exception 'schedule not found' using errcode = 'P0002'; end if;
  perform internal.require_member(v.household_id);
  if not public.can_manage_member(v.member_id) then
    raise exception 'you cannot change this schedule' using errcode = '42501';
  end if;
  v_today := (now() at time zone internal.household_tz(v.household_id))::date;
  if v.effective_to is not null and v.effective_to <= greatest(v_today, v.effective_from) then
    raise exception 'this schedule already ended' using errcode = '22023';
  end if;
  v_to := case when p_dates then p_until + 1 else v.effective_to end;

  if v.effective_from >= v_today then
    -- hasn't started yet: change it in place, dates included
    v_from := case when p_dates then coalesce(p_from, v.effective_from) else v.effective_from end;
    if v_from < v_today then
      raise exception 'the first day can’t be in the past' using errcode = '22023';
    end if;
    if v_to is not null and v_to <= v_from then
      raise exception 'the last day can’t be before the first day' using errcode = '22023';
    end if;
    update public.recurring_schedules set title = p_title, days_of_week = p_days, start_time = p_start,
           end_time = p_end, state = p_state, location = p_location, effective_from = v_from, effective_to = v_to
     where id = v.id;
    return v.id;
  end if;

  v_from := case when p_dates then v_today else coalesce(p_from, v_today) end;
  if v_to is not null and v_to <= v_from then
    raise exception 'the last day can’t be in the past' using errcode = '22023';
  end if;
  if v.title = p_title and v.days_of_week = p_days and v.start_time = p_start and v.end_time = p_end
     and v.state = p_state and v.location is not distinct from p_location then
    -- only the end date changed: no new version needed
    update public.recurring_schedules set effective_to = v_to where id = v.id;
    return v.id;
  end if;
  update public.recurring_schedules set effective_to = v_from where id = v.id;
  insert into public.recurring_schedules (household_id, member_id, title, days_of_week, start_time,
                                          end_time, state, location, effective_from, effective_to,
                                          replaces_id, created_by)
  values (v.household_id, v.member_id, p_title, p_days, p_start, p_end, p_state, p_location,
          v_from, v_to, v.id, auth.uid())
  returning id into v_new;
  return v_new;
end $$;

-- ---------------------------------------------------------------- grants
revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated, service_role;
revoke execute on function public.claim_push_batch(int), public.finish_push(bigint, text) from authenticated;
grant execute on function public.notification_action(text, text) to anon;
revoke execute on function public.calendar_import_events(uuid, text, timestamptz, timestamptz, jsonb),
  public.calendar_export_rows(uuid), public.calendar_oauth_begin(uuid, text), public.calendar_oauth_finish(text)
  from authenticated;
revoke execute on all functions in schema internal from public, anon, authenticated;
grant execute on function internal.is_valid_timezone(text), internal.member_household(uuid),
  internal.safe_uuid(text), internal.can_set_photo(uuid, uuid) to authenticated;
grant execute on all functions in schema internal to service_role;
