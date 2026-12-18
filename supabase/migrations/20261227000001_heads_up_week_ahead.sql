-- Heads-ups about routines: days with no one responsible yet, and days whose owner is busy then (a clash).
-- A Home card lists them for the week; the evening before, the owner of a clash and whoever set up an
-- uncovered routine get one push. On Sunday evening everyone gets a short "week ahead".

alter table public.notification_preferences add column if not exists heads_up boolean not null default true;
alter table public.notification_preferences add column if not exists week_ahead boolean not null default true;

create or replace function internal.pref_allows(p_member uuid, p_kind text)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((
    select case
      when p_kind = 'escalation' then p.escalations
      when p_kind in ('task_reminder', 'task_overdue', 'task_checkin') then p.task_reminders
      when p_kind in ('potty_due', 'potty_overdue') then p.dog_reminders
      when p_kind = 'briefing_morning' then p.morning_enabled
      when p_kind = 'briefing_evening' then p.evening_enabled
      when p_kind = 'chat_message' then p.chat
      when p_kind = 'heads_up' then p.heads_up
      when p_kind = 'week_ahead' then p.week_ahead
      else true end
    from public.notification_preferences p where p.member_id = p_member), true)
$$;

-- Routine days from now to p_to that need attention.
--   uncovered: nobody has said yes yet (waiting_for = who was asked, if anyone)
--   clash: the person responsible has something else then (their schedule, a one-off time or an event)
create or replace function public.routine_attention(p_household uuid, p_from timestamptz, p_to timestamptz)
returns table (task_id uuid, series_id uuid, title text, due_at timestamptz, ends_at timestamptz, problem text,
               member_id uuid, waiting_for uuid, clash_title text, clash_starts timestamptz, clash_ends timestamptz)
language sql stable security definer set search_path = '' as $$
  with ok as (select (public.is_member(p_household) or auth.role() = 'service_role' or auth.uid() is null) as v),
  t as (
    select x.* from public.tasks x, ok
    where ok.v and x.household_id = p_household and x.series_id is not null and x.deleted_at is null
      and x.due_at >= greatest(p_from, now()) and x.due_at < p_to
  ),
  busy as (
    select c.* from public.member_commitments(p_household, greatest(p_from, now()), p_to + interval '12 hours') c
    where c.source <> 'task' and c.state <> 'available'
  )
  select t.id, t.series_id, t.title, t.due_at, t.due_at + make_interval(mins => t.duration_min), 'uncovered',
         null::uuid,
         (select r.requested_member_id from public.task_requests r
          where r.task_id = t.id and r.status in ('pending', 'question', 'countered') order by r.created_at limit 1),
         null, null::timestamptz, null::timestamptz
  from t where t.status in ('unassigned', 'requested') and t.assignee_member_id is null
  union all
  select t.id, t.series_id, t.title, t.due_at, t.due_at + make_interval(mins => t.duration_min), 'clash',
         t.assignee_member_id, null, b.title, b.starts_at, b.ends_at
  from t
  cross join lateral (
    select busy.title, busy.starts_at, busy.ends_at from busy
    where busy.member_id = t.assignee_member_id
      and busy.starts_at < t.due_at + make_interval(mins => t.duration_min) and busy.ends_at > t.due_at
      -- an "available" override at that time cancels the clash
      and not exists (select 1 from public.availability_blocks o where o.member_id = t.assignee_member_id
                      and o.state = 'available' and o.starts_at <= t.due_at
                      and o.ends_at >= t.due_at + make_interval(mins => t.duration_min))
    order by busy.starts_at limit 1
  ) b
  where t.assignee_member_id is not null and t.status in ('accepted', 'in_progress') and not t.help_wanted
  order by 4
$$;

create or replace function internal.hm(p timestamptz, tz text)
returns text language sql stable set search_path = '' as $$
  select ltrim(to_char(p at time zone tz, 'FMHH12:MI AM'), '0')
$$;

-- Heads-ups for one household's day: clashes to their owners, uncovered days to whoever set the routine up.
create or replace function internal.heads_up_for(p_household uuid, d date)
returns int language plpgsql security definer set search_path = '' as $$
declare r record; n int := 0; tz text; v_from timestamptz; v_to timestamptz;
begin
  tz := internal.household_tz(p_household);
  v_from := d::timestamp at time zone tz; v_to := (d + 1)::timestamp at time zone tz;
  for r in select a.* from public.routine_attention(p_household, v_from, v_to) a
           join public.household_members m on m.id = a.member_id
           where a.problem = 'clash' and m.user_id is not null loop
    perform internal.enqueue(p_household, r.member_id, 'heads_up', 'Heads up for tomorrow',
      r.title || ' (' || internal.hm(r.due_at, tz) || ') overlaps your ' || r.clash_title || ' ('
        || internal.hm(r.clash_starts, tz) || '–' || internal.hm(r.clash_ends, tz) || '). Ask someone to cover?',
      r.task_id, null, '/tasks/' || r.task_id, 'heads_up:' || r.task_id || ':' || d);
    n := n + 1;
  end loop;
  for r in select s.created_by_member_id target, count(*) c,
                  string_agg(a.title || ' (' || internal.hm(a.due_at, tz) || ')', ', ' order by a.due_at) list
           from public.routine_attention(p_household, v_from, v_to) a
           join public.task_series s on s.id = a.series_id
           join public.household_members m on m.id = s.created_by_member_id and m.user_id is not null
           where a.problem = 'uncovered'
           group by 1 loop
    perform internal.enqueue(p_household, r.target, 'heads_up',
      case when r.c = 1 then 'No one has this tomorrow' else r.c || ' routines tomorrow have no one yet' end,
      r.list || '.', null, null, '/', 'uncovered:' || r.target || ':' || d);
    n := n + 1;
  end loop;
  return n;
end $$;

-- Around 7 PM household time (runs each minute in the window; dedupe keys keep it to one push per task / person per day).
create or replace function internal.enqueue_heads_up()
returns int language plpgsql security definer set search_path = '' as $$
declare h record; n int := 0;
begin
  for h in select id, timezone from public.households
           where (now() at time zone timezone)::time >= '19:00' and (now() at time zone timezone)::time < '19:30' loop
    n := n + internal.heads_up_for(h.id, (now() at time zone h.timezone)::date + 1);
  end loop;
  return n;
end $$;

-- Sunday around 6 PM (household time): one short summary of the coming week (Mon–Sun) per person.
create or replace function internal.week_ahead_text(p_member uuid, p_from date)
returns table (title text, body text) language plpgsql stable security definer set search_path = '' as $$
declare m public.household_members; tz text; v_from timestamptz; v_to timestamptz; lines text[] := '{}';
        b record; v_n int; v_clash int; v_unc int; v_day record;
begin
  select * into m from public.household_members where id = p_member;
  tz := internal.household_tz(m.household_id);
  v_from := p_from::timestamp at time zone tz; v_to := (p_from + 7)::timestamp at time zone tz;
  for b in select rb.title, rb.starts_on, rb.ends_on,
                  (select string_agg(x.display_name, ', ' order by x.display_name) from public.household_members x
                   where x.id = any (rb.member_ids)) who
           from public.routine_breaks rb
           where rb.household_id = m.household_id and rb.starts_on < p_from + 7 and rb.ends_on >= p_from
           order by rb.starts_on loop
    lines := lines || ('🌴 ' || b.title || ' (' || internal.break_dates(b.starts_on, b.ends_on) || ')'
                       || coalesce(': ' || b.who || ' off', ''));
  end loop;
  select count(*) into v_n from public.tasks t
  where t.assignee_member_id = p_member and t.deleted_at is null and t.status in ('accepted', 'in_progress', 'requested')
    and t.due_at >= v_from and t.due_at < v_to;
  if v_n > 0 then lines := lines || ('✅ You have ' || v_n || ' task' || case when v_n = 1 then '' else 's' end || ' and routine days'); end if;
  select d, sum(mins) mins into v_day from (
    select ((c.starts_at at time zone tz)::date) d,
           extract(epoch from (least(c.ends_at, v_to) - greatest(c.starts_at, v_from))) / 60 mins
    from public.member_commitments(m.household_id, v_from, v_to) c
    where c.member_id = p_member and c.state <> 'available') x
  group by d order by 2 desc limit 1;
  if v_day.mins >= 240 then
    lines := lines || ('📅 Busiest day: ' || to_char(v_day.d, 'FMDay') || ' (' || round(v_day.mins / 60.0) || 'h)');
  end if;
  select count(*) filter (where problem = 'clash' and member_id = p_member), count(*) filter (where problem = 'uncovered')
    into v_clash, v_unc
  from public.routine_attention(m.household_id, v_from, v_to);
  if v_clash > 0 then lines := lines || ('⚠️ ' || v_clash || ' of your routine days clash with something else'); end if;
  if v_unc > 0 then lines := lines || ('🙋 ' || v_unc || ' routine day' || case when v_unc = 1 then ' has' else 's have' end || ' no one yet'); end if;
  if cardinality(lines) = 0 then lines := array['A quiet week — nothing special planned.']; end if;
  return query select 'Your week ahead · ' || to_char(p_from, 'Mon FMDD') || '–' || to_char(p_from + 6, 'FMDD'),
                      array_to_string(lines, E'\n');
end $$;

create or replace function internal.enqueue_week_ahead()
returns int language plpgsql security definer set search_path = '' as $$
declare r record; t record; v_local timestamp; n int := 0;
begin
  for r in select m.id, m.household_id, h.timezone from public.household_members m
           join public.households h on h.id = m.household_id
           where m.user_id is not null loop
    v_local := now() at time zone r.timezone;
    continue when extract(dow from v_local) <> 0 or v_local::time < '18:00' or v_local::time >= '18:30';
    continue when exists (select 1 from public.scheduled_notifications where dedupe_key = 'week_ahead:' || r.id || ':' || v_local::date);
    select * into t from internal.week_ahead_text(r.id, v_local::date + 1);
    perform internal.enqueue(r.household_id, r.id, 'week_ahead', t.title, t.body, null, null, '/calendar',
                             'week_ahead:' || r.id || ':' || v_local::date);
    n := n + 1;
  end loop;
  return n;
end $$;

-- preview in Settings
create or replace function public.preview_week_ahead(p_household uuid)
returns table (title text, body text) language plpgsql security definer set search_path = '' as $$
declare v_me uuid; v_local date;
begin
  v_me := internal.require_member(p_household);
  v_local := (now() at time zone internal.household_tz(p_household))::date;
  -- the coming Monday (tomorrow on a Sunday)
  return query select * from internal.week_ahead_text(v_me, v_local + (8 - extract(isodow from v_local)::int));
end $$;

create or replace function internal.run_minutely()
returns void language plpgsql security definer set search_path = '' as $$
begin
  if extract(minute from now())::int = 5 then perform internal.materialize_all_series(); end if;
  perform internal.mark_overdue();
  perform internal.enqueue_briefings();
  begin
    perform internal.tick_focus();
  exception when others then
    null; -- never let focus break reminders
  end;
  perform internal.process_due_notifications(500);
  perform internal.kick_push_sender();
  begin
    perform internal.kick_calendar_sync();
  exception when others then
    null; -- never let calendar sync break reminders
  end;
  begin
    perform internal.kick_apple_sync();
  exception when others then
    null;
  end;
  begin
    perform internal.enqueue_heads_up();
    perform internal.enqueue_week_ahead();
  exception when others then
    null; -- never let summaries break reminders
  end;
end $$;

revoke execute on all functions in schema internal from public, anon, authenticated;
grant execute on all functions in schema internal to service_role;
grant execute on function internal.is_valid_timezone(text), internal.member_household(uuid),
  internal.safe_uuid(text), internal.can_set_photo(uuid, uuid) to authenticated;
revoke execute on function public.routine_attention(uuid, timestamptz, timestamptz), public.preview_week_ahead(uuid) from anon, public;
grant execute on function public.routine_attention(uuid, timestamptz, timestamptz), public.preview_week_ahead(uuid) to authenticated;
