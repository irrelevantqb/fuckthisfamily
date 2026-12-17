-- Focus sessions (stopwatch or timer), with:
--   * a busy block on your availability while it runs (so nobody suggests you for tasks),
--   * phone notifications held (urgent ones still come through) and one summary at the end,
--   * a one-time auto-reply in 1-on-1 chats.
-- And import_my_schedule: save busy times read from a photo or text (one day, or weekly with dates).

-- ---------------------------------------------------------------- focus sessions
create table if not exists public.focus_sessions (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  member_id uuid not null references public.household_members (id) on delete cascade,
  label text check (char_length(label) <= 80),
  mode text not null check (mode in ('stopwatch', 'timer')),
  started_at timestamptz not null default now(),
  planned_end timestamptz,          -- timer only; moves later while paused or extended
  paused_at timestamptz,
  paused_secs int not null default 0,
  ended_at timestamptz,
  held_count int not null default 0,
  replied_threads uuid[] not null default '{}',
  block_id uuid references public.availability_blocks (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint focus_timer_end check ((mode = 'timer') = (planned_end is not null))
);
create unique index if not exists focus_one_open_idx on public.focus_sessions (member_id) where ended_at is null;
create index if not exists focus_member_started_idx on public.focus_sessions (member_id, started_at desc);
create index if not exists focus_household_open_idx on public.focus_sessions (household_id) where ended_at is null;
alter table public.focus_sessions enable row level security;
drop policy if exists focus_select on public.focus_sessions;
create policy focus_select on public.focus_sessions for select to authenticated using (public.is_member(household_id));
grant select on public.focus_sessions to authenticated;
revoke insert, update, delete on public.focus_sessions from authenticated, anon;

create or replace function internal.open_focus(p_member uuid)
returns public.focus_sessions language sql stable security definer set search_path = '' as $$
  select * from public.focus_sessions where member_id = p_member and ended_at is null
$$;

create or replace function public.start_focus(p_household uuid, p_label text default null, p_minutes int default null)
returns public.focus_sessions language plpgsql security definer set search_path = '' as $$
declare v_me uuid := internal.require_member(p_household); f public.focus_sessions; v_block uuid;
        v_label text := nullif(left(trim(coalesce(p_label, '')), 80), '');
begin
  if p_minutes is not null and (p_minutes < 1 or p_minutes > 600) then
    raise exception 'pick between 1 minute and 10 hours' using errcode = '22023';
  end if;
  if exists (select 1 from public.focus_sessions where member_id = v_me and ended_at is null) then
    raise exception 'you are already focusing' using errcode = '22023';
  end if;
  -- busy on the family's availability; a stopwatch holds 3 hours and is trimmed when it ends
  insert into public.availability_blocks (household_id, member_id, starts_at, ends_at, state, note, created_by)
  values (p_household, v_me, now(), now() + make_interval(mins => coalesce(p_minutes, 180)), 'unavailable',
          'Focusing' || coalesce(': ' || v_label, ''), auth.uid())
  returning id into v_block;
  insert into public.focus_sessions (household_id, member_id, label, mode, planned_end, block_id)
  values (p_household, v_me, v_label, case when p_minutes is null then 'stopwatch' else 'timer' end,
          case when p_minutes is not null then now() + make_interval(mins => p_minutes) end, v_block)
  returning * into f;
  return f;
end $$;

-- end a session (by the person, or the minutely job when a timer runs out) and send the summary
create or replace function internal.finish_focus(p_session uuid, p_times_up boolean)
returns public.focus_sessions language plpgsql security definer set search_path = '' as $$
declare f public.focus_sessions; v_summary text; v_mins int; v_title text;
begin
  update public.focus_sessions
     set ended_at = case when p_times_up then least(now(), coalesce(planned_end, now())) else now() end,
         paused_secs = paused_secs + coalesce(extract(epoch from now() - paused_at)::int, 0),
         paused_at = null
   where id = p_session and ended_at is null
  returning * into f;
  if f.id is null then return null; end if;
  -- give the time back on the family's availability
  if f.block_id is not null then
    delete from public.availability_blocks where id = f.block_id and f.ended_at - starts_at < interval '1 minute';
    update public.availability_blocks set ends_at = f.ended_at
     where id = f.block_id and ends_at > f.ended_at and ends_at - starts_at >= interval '1 minute';
  end if;
  v_mins := greatest(0, round((extract(epoch from f.ended_at - f.started_at) - f.paused_secs) / 60.0)::int);
  select string_agg(n || ' ' || case k when 'chat' then case when n = 1 then 'message' else 'messages' end
                                       when 'reminder' then case when n = 1 then 'reminder' else 'reminders' end
                                       else case when n = 1 then 'update' else 'updates' end end, ', ' order by k)
    into v_summary
  from (select case when kind = 'chat_message' then 'chat'
                    when kind in ('task_reminder', 'task_checkin', 'task_overdue', 'potty_due', 'potty_overdue') then 'reminder'
                    else 'other' end k, count(*) n
        from public.notifications
        where member_id = f.member_id and push_status = 'quiet' and created_at >= f.started_at
        group by 1) x;
  if p_times_up or v_summary is not null then
    v_title := case when p_times_up then 'Time’s up' || coalesce(' · ' || f.label, '') || ' (' || v_mins || ' min)'
                    else 'Focus done · ' || v_mins || ' min' end;
    perform internal.enqueue(f.household_id, f.member_id, case when p_times_up then 'focus_done' else 'focus_summary' end,
      v_title, case when v_summary is null then 'Nice work. Nothing came in while you focused.'
                    else 'While you focused: ' || v_summary || '.' end,
      null, null, '/focus', 'focus:' || f.id);
  end if;
  return f;
end $$;

create or replace function public.end_focus(p_household uuid)
returns public.focus_sessions language plpgsql security definer set search_path = '' as $$
declare v_me uuid := internal.require_member(p_household); f public.focus_sessions;
begin
  f := internal.open_focus(v_me);
  if f.id is null then raise exception 'you are not focusing' using errcode = '22023'; end if;
  return internal.finish_focus(f.id, false);
end $$;

create or replace function public.pause_focus(p_household uuid, p_pause boolean)
returns public.focus_sessions language plpgsql security definer set search_path = '' as $$
declare v_me uuid := internal.require_member(p_household); f public.focus_sessions; v_secs int;
begin
  f := internal.open_focus(v_me);
  if f.id is null then raise exception 'you are not focusing' using errcode = '22023'; end if;
  if p_pause and f.paused_at is null then
    update public.focus_sessions set paused_at = now() where id = f.id returning * into f;
  elsif not p_pause and f.paused_at is not null then
    v_secs := extract(epoch from now() - f.paused_at)::int;
    update public.focus_sessions
       set paused_at = null, paused_secs = paused_secs + v_secs,
           planned_end = planned_end + make_interval(secs => v_secs)
     where id = f.id returning * into f;
    if f.planned_end is not null then
      update public.availability_blocks set ends_at = f.planned_end where id = f.block_id;
    end if;
  end if;
  return f;
end $$;

create or replace function public.extend_focus(p_household uuid, p_minutes int)
returns public.focus_sessions language plpgsql security definer set search_path = '' as $$
declare v_me uuid := internal.require_member(p_household); f public.focus_sessions;
begin
  if p_minutes is null or p_minutes < 1 or p_minutes > 240 then
    raise exception 'add between 1 and 240 minutes' using errcode = '22023';
  end if;
  f := internal.open_focus(v_me);
  if f.id is null then raise exception 'you are not focusing' using errcode = '22023'; end if;
  if f.mode <> 'timer' then raise exception 'a stopwatch has no end to extend' using errcode = '22023'; end if;
  update public.focus_sessions set planned_end = greatest(planned_end, now()) + make_interval(mins => p_minutes)
   where id = f.id returning * into f;
  update public.availability_blocks set ends_at = greatest(ends_at, f.planned_end) where id = f.block_id;
  return f;
end $$;

-- minutely: timers that ran out end themselves; long stopwatches keep their busy block ahead
create or replace function internal.tick_focus()
returns void language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  for r in select id from public.focus_sessions
           where ended_at is null and mode = 'timer' and paused_at is null and planned_end <= now() loop
    perform internal.finish_focus(r.id, true);
  end loop;
  update public.availability_blocks b set ends_at = now() + interval '1 hour'
    from public.focus_sessions f
   where f.block_id = b.id and f.ended_at is null and f.mode = 'stopwatch' and b.ends_at < now() + interval '15 minutes';
  -- a stopwatch nobody stopped for 12 hours was forgotten
  for r in select id from public.focus_sessions where ended_at is null and started_at < now() - interval '12 hours' loop
    perform internal.finish_focus(r.id, false);
  end loop;
end $$;

-- ---------------------------------------------------------------- hold phone notifications while focusing
create or replace function internal.hold_for_focus()
returns trigger language plpgsql security definer set search_path = '' as $$
declare t public.tasks;
begin
  if new.push_status <> 'pending' then return new; end if;
  if not exists (select 1 from public.focus_sessions where member_id = new.member_id and ended_at is null) then return new; end if;
  -- these always come through
  if new.kind in ('escalation', 'focus_done', 'focus_summary', 'test') then return new; end if;
  if new.task_id is not null then
    select * into t from public.tasks where id = new.task_id;
    if t.priority = 'urgent' or (t.due_at is not null and t.due_at <= now() + interval '30 minutes' and t.due_at > now() - interval '1 hour') then
      return new;
    end if;
  end if;
  new.push_status := 'quiet';
  update public.focus_sessions set held_count = held_count + 1 where member_id = new.member_id and ended_at is null;
  return new;
end $$;
drop trigger if exists notifications_hold_for_focus on public.notifications;
create trigger notifications_hold_for_focus before insert on public.notifications
  for each row execute function internal.hold_for_focus();

-- ---------------------------------------------------------------- 1-on-1 auto-reply
alter table public.chat_messages drop constraint if exists chat_message_kind;
alter table public.chat_messages add constraint chat_message_kind check (kind in ('text', 'ask', 'help', 'done', 'poll', 'focus'));

create or replace function internal.focus_auto_reply()
returns trigger language plpgsql security definer set search_path = '' as $$
declare t public.chat_threads; v_other uuid; f public.focus_sessions; tz text; v_until text;
begin
  if new.kind = 'focus' or new.deleted_at is not null then return new; end if;
  select * into t from public.chat_threads where id = new.thread_id;
  if t.direct_key is null then return new; end if;
  select cm.member_id into v_other from public.chat_members cm
   where cm.thread_id = t.id and cm.member_id <> new.author_member_id limit 1;
  if v_other is null then return new; end if;
  select * into f from public.focus_sessions where member_id = v_other and ended_at is null;
  if f.id is null or t.id = any (f.replied_threads) then return new; end if;
  select timezone into tz from public.households where id = t.household_id;
  v_until := case when f.mode = 'timer' and f.paused_at is null then ' until ' || internal.fmt_time(f.planned_end, tz) else '' end;
  update public.focus_sessions set replied_threads = replied_threads || t.id where id = f.id;
  insert into public.chat_messages (thread_id, household_id, author_member_id, body, kind)
  values (t.id, t.household_id, v_other,
          internal.member_name(v_other) || ' is focusing' || v_until || ' and will see this after.', 'focus');
  return new;
end $$;
drop trigger if exists chat_messages_focus_reply on public.chat_messages;
create trigger chat_messages_focus_reply after insert on public.chat_messages
  for each row execute function internal.focus_auto_reply();

-- ---------------------------------------------------------------- import my schedule (photo or text, via Ask AI)
-- p_items: [{title, start "HH:MM", end "HH:MM", date? "YYYY-MM-DD", days? [0-6], from? date, until? date (last day)}]
-- Items with days become weekly schedule items; the rest are one-off busy times on their date (or p_date).
-- p_replace: first clear my other one-off busy times on p_date (weekly items stay; a running focus stays).
create or replace function public.import_my_schedule(p_household uuid, p_date date, p_replace boolean, p_items jsonb)
returns int language plpgsql security definer set search_path = '' as $$
declare v_me uuid := internal.require_member(p_household); tz text; it jsonb; n int := 0;
        v_title text; v_start time; v_end time; v_day date; v_days smallint[]; v_from date; v_until date;
        v_today date; v_s timestamptz; v_e timestamptz;
begin
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'nothing to add' using errcode = '22023';
  end if;
  if jsonb_array_length(p_items) > 40 then raise exception 'too many items at once' using errcode = '22023'; end if;
  select timezone into tz from public.households where id = p_household;
  v_today := (now() at time zone tz)::date;
  if p_date is null then raise exception 'pick a day' using errcode = '22023'; end if;

  if p_replace then
    delete from public.availability_blocks b
     where b.member_id = v_me
       and b.starts_at >= (p_date::timestamp at time zone tz)
       and b.starts_at < ((p_date + 1)::timestamp at time zone tz)
       and not exists (select 1 from public.focus_sessions f where f.block_id = b.id and f.ended_at is null);
  end if;

  for it in select * from jsonb_array_elements(p_items) loop
    v_title := nullif(left(trim(coalesce(it ->> 'title', '')), 120), '');
    begin
      v_start := (it ->> 'start')::time; v_end := (it ->> 'end')::time;
    exception when others then
      raise exception 'check the times for "%"', coalesce(v_title, 'an item') using errcode = '22023';
    end;
    if v_title is null or v_start is null or v_end is null or v_start = v_end then
      raise exception 'each item needs a name, a start and an end' using errcode = '22023';
    end if;
    if jsonb_typeof(it -> 'days') = 'array' and jsonb_array_length(it -> 'days') > 0 then
      v_days := array(select distinct d::smallint from jsonb_array_elements_text(it -> 'days') d where d ~ '^[0-6]$' order by 1);
      if cardinality(v_days) = 0 then raise exception 'pick the days for "%"', v_title using errcode = '22023'; end if;
      v_from := greatest(coalesce(nullif(it ->> 'from', '')::date, v_today), v_today);
      v_until := nullif(it ->> 'until', '')::date;
      if v_until is not null and v_until < v_from then
        raise exception 'the last day of "%" is before its first day', v_title using errcode = '22023';
      end if;
      insert into public.recurring_schedules (household_id, member_id, title, days_of_week, start_time, end_time,
                                              state, effective_from, effective_to, created_by)
      values (p_household, v_me, v_title, v_days, v_start, v_end, 'unavailable', v_from, v_until + 1, auth.uid());
    else
      v_day := coalesce(nullif(it ->> 'date', '')::date, p_date);
      v_s := (v_day + v_start) at time zone tz;
      v_e := (case when v_end > v_start then v_day else v_day + 1 end + v_end) at time zone tz;
      insert into public.availability_blocks (household_id, member_id, starts_at, ends_at, state, note, created_by)
      values (p_household, v_me, v_s, v_e, 'unavailable', v_title, auth.uid());
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;

-- ---------------------------------------------------------------- minutely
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
end $$;

-- ---------------------------------------------------------------- realtime
do $$
begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'focus_sessions') then
    alter publication supabase_realtime add table public.focus_sessions;
  end if;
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
