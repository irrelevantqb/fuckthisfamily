-- Giỗ and other yearly dates that follow the Vietnamese lunar calendar.
-- The app works out the solar dates (lunar math lives in the app) and stores the next ones here, so
-- reminders can go out without the database knowing the lunar calendar.

create table if not exists public.lunar_anniversaries (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  title text not null check (char_length(trim(title)) between 1 and 80),
  lunar_month smallint not null check (lunar_month between 1 and 12),
  lunar_day smallint not null check (lunar_day between 1 and 30),
  note text check (char_length(note) <= 500),
  remind_days smallint not null default 3 check (remind_days between 0 and 30),
  dates date[] not null default '{}' check (cardinality(dates) <= 30), -- the next solar dates, from the app
  created_by_member_id uuid references public.household_members (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists lunar_anniversaries_household_idx on public.lunar_anniversaries (household_id);
alter table public.lunar_anniversaries enable row level security;
drop policy if exists lunar_select on public.lunar_anniversaries;
create policy lunar_select on public.lunar_anniversaries for select to authenticated using (public.is_member(household_id));
drop policy if exists lunar_insert on public.lunar_anniversaries;
create policy lunar_insert on public.lunar_anniversaries for insert to authenticated
  with check (public.is_member(household_id) and created_by_member_id = public.my_member_id(household_id));
drop policy if exists lunar_update on public.lunar_anniversaries;
create policy lunar_update on public.lunar_anniversaries for update to authenticated
  using (public.is_member(household_id)) with check (public.is_member(household_id));
drop policy if exists lunar_delete on public.lunar_anniversaries;
create policy lunar_delete on public.lunar_anniversaries for delete to authenticated using (public.is_member(household_id));
grant select, insert, update, delete on public.lunar_anniversaries to authenticated;

-- Reminders at 8 AM household time: `remind_days` before, and on the day.
create or replace function internal.lunar_reminders_for(p_household uuid, p_today date)
returns int language plpgsql security definer set search_path = '' as $$
declare a record; m record; n int := 0; v_day date; v_ahead int;
begin
  for a in select * from public.lunar_anniversaries where household_id = p_household loop
    foreach v_day in array a.dates loop
      v_ahead := v_day - p_today;
      continue when not (v_ahead = 0 or (a.remind_days > 0 and v_ahead = a.remind_days));
      for m in select id from public.household_members where household_id = p_household and user_id is not null loop
        perform internal.enqueue(p_household, m.id, 'lunar_reminder',
          case when v_ahead = 0 then 'Today: ' || a.title else a.title || ' in ' || v_ahead || ' day' || case when v_ahead = 1 then '' else 's' end end,
          to_char(v_day, 'FMDay, Mon FMDD') || ' · ' || a.lunar_day || '/' || a.lunar_month || ' âm lịch' || coalesce(' · ' || a.note, ''),
          null, null, '/calendar', 'lunar:' || a.id || ':' || m.id || ':' || v_day || ':' || v_ahead);
        n := n + 1;
      end loop;
    end loop;
  end loop;
  return n;
end $$;

create or replace function internal.enqueue_lunar_reminders()
returns int language plpgsql security definer set search_path = '' as $$
declare h record; n int := 0;
begin
  for h in select distinct hh.id, hh.timezone from public.households hh join public.lunar_anniversaries a on a.household_id = hh.id
           where (now() at time zone hh.timezone)::time >= '08:00' and (now() at time zone hh.timezone)::time < '08:30' loop
    n := n + internal.lunar_reminders_for(h.id, (now() at time zone h.timezone)::date);
  end loop;
  return n;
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
  begin
    perform internal.enqueue_lunar_reminders();
  exception when others then
    null;
  end;
end $$;

do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin
      alter publication supabase_realtime add table public.lunar_anniversaries;
    exception when duplicate_object then null;
    end;
  end if;
end $$;

revoke execute on all functions in schema internal from public, anon, authenticated;
grant execute on all functions in schema internal to service_role;
grant execute on function internal.is_valid_timezone(text), internal.member_household(uuid),
  internal.safe_uuid(text), internal.can_set_photo(uuid, uuid) to authenticated;
