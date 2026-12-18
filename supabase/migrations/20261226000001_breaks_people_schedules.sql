-- Breaks v2: a break can say who is off and pause their weekly schedules (School, etc.), not only routines.
-- Existing breaks keep working unchanged (no schedules, no people).

alter table public.routine_breaks add column if not exists schedule_ids uuid[] not null default '{}';
alter table public.routine_breaks add column if not exists member_ids uuid[] not null default '{}';
alter table public.routine_breaks drop constraint if exists routine_breaks_series_ids_check;
alter table public.routine_breaks drop constraint if exists routine_break_lists;
alter table public.routine_breaks add constraint routine_break_lists check (
  cardinality(series_ids) <= 100 and cardinality(schedule_ids) <= 100 and cardinality(member_ids) <= 100
  and cardinality(series_ids) + cardinality(schedule_ids) + cardinality(member_ids) >= 1);

-- weekly schedules skip days a break pauses them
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
    and not exists (select 1 from public.routine_breaks rb
                    where rb.household_id = p_household and s.id = any (rb.schedule_ids)
                      and days.day between rb.starts_on and rb.ends_on)
    and (days.day + s.start_time) at time zone tz.z < p_to
    and (case when s.end_time > s.start_time then days.day + s.end_time
              else days.day + 1 + s.end_time end) at time zone tz.z > p_from
$$;

drop function if exists public.save_routine_break(uuid, text, date, date, uuid[], uuid);
create or replace function public.save_routine_break(
  p_household uuid, p_title text, p_from date, p_to date, p_series uuid[], p_id uuid default null,
  p_schedules uuid[] default null, p_members uuid[] default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_me uuid; v_id uuid := p_id; v_old uuid[]; r record; v_sched uuid[]; v_people uuid[]; v_title text := trim(coalesce(p_title, ''));
begin
  v_me := internal.require_member(p_household);
  if not public.is_adult(p_household) then raise exception 'only grown-ups can add breaks' using errcode = '42501'; end if;
  if v_title = '' then v_title := 'Break'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'pick a start and end date' using errcode = '22023'; end if;
  if p_to - p_from > 366 then raise exception 'a break can be at most a year' using errcode = '22023'; end if;
  -- null = keep what the break has (older app versions don't send these)
  if v_id is not null then
    select schedule_ids, member_ids into v_sched, v_people from public.routine_breaks where id = v_id and household_id = p_household;
  end if;
  v_sched := coalesce((select array_agg(distinct x) from unnest(p_schedules) x), case when p_schedules is null then v_sched end, '{}');
  v_people := coalesce((select array_agg(distinct x) from unnest(p_members) x), case when p_members is null then v_people end, '{}');
  if coalesce(cardinality(p_series), 0) + cardinality(v_sched) + cardinality(v_people) = 0 then
    raise exception 'pick who is off, or at least one routine or schedule' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(v_people) x where not exists
             (select 1 from public.household_members m where m.id = x and m.household_id = p_household)) then
    raise exception 'person not found' using errcode = 'P0002';
  end if;
  -- a weekly schedule can be paused by whoever can manage that person (themselves, parents for kids, admins)
  if exists (select 1 from unnest(v_sched) x where not exists
             (select 1 from public.recurring_schedules s where s.id = x and s.household_id = p_household)) then
    raise exception 'schedule not found' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.recurring_schedules s where s.id = any (v_sched)
             and not (s.id = any (coalesce((select b.schedule_ids from public.routine_breaks b where b.id = v_id), '{}')))
             and not public.can_manage_member(s.member_id)) then
    raise exception 'you can only pause schedules of people you manage' using errcode = '42501';
  end if;
  if exists (select 1 from unnest(p_series) x where not exists
             (select 1 from public.task_series s where s.id = x and s.household_id = p_household)) then
    raise exception 'routine not found' using errcode = 'P0002';
  end if;
  if v_id is null then
    insert into public.routine_breaks (household_id, title, starts_on, ends_on, series_ids, schedule_ids, member_ids, created_by_member_id)
    values (p_household, v_title, p_from, p_to, coalesce((select array_agg(distinct x) from unnest(p_series) x), '{}'), v_sched, v_people, v_me)
    returning id into v_id;
  else
    select series_ids into v_old from public.routine_breaks where id = v_id and household_id = p_household for update;
    if v_old is null then raise exception 'break not found' using errcode = 'P0002'; end if;
    update public.routine_breaks set title = v_title, starts_on = p_from, ends_on = p_to,
           series_ids = coalesce((select array_agg(distinct x) from unnest(p_series) x), '{}'),
           schedule_ids = v_sched, member_ids = v_people, updated_at = now()
     where id = v_id;
  end if;
  perform internal.apply_break(v_id, p_household, v_me, v_old);
  -- one heads-up per person responsible for an affected routine
  for r in select s.owner_member_id m, count(*) n, min(s.title) t
           from public.task_series s join public.household_members hm on hm.id = s.owner_member_id
           where s.id = any (p_series) and s.active and s.owner_status = 'accepted'
             and s.owner_member_id <> v_me and hm.user_id is not null
           group by s.owner_member_id loop
    perform internal.enqueue(p_household, r.m, 'task_cancelled',
      v_title || ' · ' || internal.break_dates(p_from, p_to),
      case when r.n = 1 then 'No ' || r.t || ' on those days.' else r.n || ' of your routines are off on those days.' end,
      null, null, '/tasks', 'break:' || v_id || ':' || r.m || ':' || p_from || ':' || p_to);
  end loop;
  -- one heads-up per person (with an account, not me) whose weekly schedule is paused
  for r in select s.member_id m, count(*) n, min(s.title) t
           from public.recurring_schedules s join public.household_members hm on hm.id = s.member_id
           where s.id = any (v_sched) and s.member_id <> v_me and hm.user_id is not null
           group by s.member_id loop
    perform internal.enqueue(p_household, r.m, 'task_cancelled',
      v_title || ' · ' || internal.break_dates(p_from, p_to),
      case when r.n = 1 then r.t || ' is off on those days.' else r.n || ' of your weekly times are off on those days.' end,
      null, null, '/schedule', 'break-sched:' || v_id || ':' || r.m || ':' || p_from || ':' || p_to);
  end loop;
  return v_id;
end $$;
grant execute on function public.save_routine_break(uuid, text, date, date, uuid[], uuid, uuid[], uuid[]) to authenticated;
