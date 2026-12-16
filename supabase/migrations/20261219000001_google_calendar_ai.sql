-- Connect Google Calendar (events in as "Busy", my tasks out to a "Homebase" calendar) and Ask AI usage limits.
-- Additive: new tables and functions; existing rows are not changed.

-- ---------------------------------------------------------------- tables (server-only; no client policies)
create table if not exists public.calendar_connections (
  member_id uuid primary key references public.household_members (id) on delete cascade,
  household_id uuid not null references public.households (id) on delete cascade,
  google_email text,
  refresh_token text not null,
  calendar_ids text[] not null default '{primary}',
  share_details boolean not null default false,
  export_tasks boolean not null default true,
  homebase_calendar_id text,
  dirty boolean not null default true,
  last_synced_at timestamptz,
  last_error text,
  created_at timestamptz not null default now()
);
alter table public.calendar_connections enable row level security; -- no policies: functions only

create table if not exists public.oauth_states (
  state_hash text primary key,
  member_id uuid not null references public.household_members (id) on delete cascade,
  household_id uuid not null references public.households (id) on delete cascade,
  expires_at timestamptz not null default now() + interval '10 minutes'
);
alter table public.oauth_states enable row level security;

-- what has been written to each person's Homebase calendar (no FK: rows outlive purged tasks until cleaned up)
create table if not exists public.google_task_events (
  member_id uuid not null references public.household_members (id) on delete cascade,
  task_id uuid not null,
  google_event_id text not null,
  hash text not null,
  primary key (member_id, task_id)
);
alter table public.google_task_events enable row level security;

create table if not exists public.ai_usage (
  household_id uuid not null references public.households (id) on delete cascade,
  day date not null,
  count int not null default 0,
  primary key (household_id, day)
);
alter table public.ai_usage enable row level security;

revoke all on public.calendar_connections, public.oauth_states, public.google_task_events, public.ai_usage from anon, authenticated;

-- imported events are read-only in the app (the sync owns them)
drop policy if exists events_not_imported_update on public.calendar_events;
create policy events_not_imported_update on public.calendar_events as restrictive for update to authenticated
  using (source <> 'google');
drop policy if exists events_not_imported_delete on public.calendar_events;
create policy events_not_imported_delete on public.calendar_events as restrictive for delete to authenticated
  using (source <> 'google');

-- ---------------------------------------------------------------- app-facing RPCs
create or replace function public.my_calendar_connection(p_household uuid)
returns table (connected boolean, google_email text, calendar_ids text[], share_details boolean, export_tasks boolean,
               last_synced_at timestamptz, last_error text)
language plpgsql stable security definer set search_path = '' as $$
declare v_me uuid;
begin
  v_me := internal.require_member(p_household);
  return query
  select true, c.google_email, c.calendar_ids, c.share_details, c.export_tasks, c.last_synced_at, c.last_error
  from public.calendar_connections c where c.member_id = v_me;
end $$;

create or replace function public.set_calendar_options(p_household uuid, p_share boolean default null,
                                                       p_export boolean default null, p_calendar_ids text[] default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_me uuid; c public.calendar_connections;
begin
  v_me := internal.require_member(p_household);
  select * into c from public.calendar_connections where member_id = v_me for update;
  if c.member_id is null then raise exception 'Google Calendar isn''t connected' using errcode = 'P0002'; end if;
  if p_calendar_ids is not null and cardinality(p_calendar_ids) = 0 then
    raise exception 'pick at least one calendar' using errcode = '22023';
  end if;
  update public.calendar_connections set
    share_details = coalesce(p_share, share_details),
    export_tasks = coalesce(p_export, export_tasks),
    calendar_ids = coalesce(p_calendar_ids, calendar_ids),
    dirty = true
  where member_id = v_me;
  if p_share is not null and p_share is distinct from c.share_details then
    update public.calendar_events set visibility = case when p_share then 'household' else 'private' end
     where owner_member_id = v_me and source = 'google';
  end if;
  -- calendars no longer imported: drop their events now
  if p_calendar_ids is not null then
    delete from public.calendar_events
     where owner_member_id = v_me and source = 'google'
       and split_part(external_calendar_id, ':', 2) <> all (p_calendar_ids)
       and external_calendar_id like v_me::text || ':%';
  end if;
end $$;

-- local cleanup; the Edge Function also removes the Homebase calendar from Google and revokes access
create or replace function public.disconnect_google_calendar(p_household uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_me uuid;
begin
  v_me := internal.require_member(p_household);
  delete from public.calendar_events where owner_member_id = v_me and source = 'google';
  delete from public.google_task_events where member_id = v_me;
  delete from public.calendar_connections where member_id = v_me;
end $$;

-- Ask AI: at most 50 requests per household per day (Gemini free tier). Returns how many are left.
create or replace function public.ai_consume(p_household uuid)
returns int language plpgsql security definer set search_path = '' as $$
declare v_day date; n int;
begin
  perform internal.require_member(p_household);
  v_day := (now() at time zone internal.household_tz(p_household))::date;
  insert into public.ai_usage (household_id, day, count) values (p_household, v_day, 1)
  on conflict (household_id, day) do update set count = public.ai_usage.count + 1
  returning count into n;
  if n > 50 then
    update public.ai_usage set count = 50 where household_id = p_household and day = v_day;
    raise exception 'AI is resting until tomorrow — the family used today’s 50 questions.' using errcode = '53400';
  end if;
  return 50 - n;
end $$;

-- ---------------------------------------------------------------- service-only helpers (Edge Function)
-- Replace one person's imported events for one calendar inside a window.
create or replace function public.calendar_import_events(p_member uuid, p_calendar text, p_from timestamptz,
                                                         p_to timestamptz, p_events jsonb)
returns int language plpgsql security definer set search_path = '' as $$
declare m public.household_members; c public.calendar_connections; v_cal text; n int;
begin
  select * into m from public.household_members where id = p_member;
  select * into c from public.calendar_connections where member_id = p_member;
  if m.id is null or c.member_id is null then return 0; end if;
  v_cal := p_member::text || ':' || p_calendar;
  insert into public.calendar_events (household_id, owner_member_id, title, starts_at, ends_at, all_day, location,
                                      visibility, blocks_availability, source, external_id, external_calendar_id)
  select m.household_id, p_member, left(coalesce(nullif(e->>'title', ''), 'Busy'), 200),
         (e->>'starts_at')::timestamptz, greatest((e->>'ends_at')::timestamptz, (e->>'starts_at')::timestamptz),
         coalesce((e->>'all_day')::boolean, false), nullif(e->>'location', ''),
         case when c.share_details then 'household' else 'private' end,
         not coalesce((e->>'all_day')::boolean, false), 'google', e->>'id', v_cal
  from jsonb_array_elements(p_events) e
  on conflict (household_id, source, external_calendar_id, external_id) where external_id is not null
  do update set title = excluded.title, starts_at = excluded.starts_at, ends_at = excluded.ends_at,
                all_day = excluded.all_day, location = excluded.location, visibility = excluded.visibility,
                blocks_availability = excluded.blocks_availability
  where (public.calendar_events.title, public.calendar_events.starts_at, public.calendar_events.ends_at,
         public.calendar_events.all_day, public.calendar_events.location, public.calendar_events.visibility)
        is distinct from (excluded.title, excluded.starts_at, excluded.ends_at, excluded.all_day,
                          excluded.location, excluded.visibility);
  -- gone from Google (deleted or cancelled) inside the window
  delete from public.calendar_events ev
   where ev.owner_member_id = p_member and ev.source = 'google' and ev.external_calendar_id = v_cal
     and ev.ends_at >= p_from and ev.starts_at <= p_to
     and not exists (select 1 from jsonb_array_elements(p_events) e where e->>'id' = ev.external_id);
  select count(*) into n from public.calendar_events where owner_member_id = p_member and external_calendar_id = v_cal;
  return n;
end $$;

-- What should be in a person's Homebase calendar: tasks they're responsible for, and asks waiting on them.
create or replace function public.calendar_export_rows(p_member uuid)
returns table (task_id uuid, title text, starts_at timestamptz, duration_min int, location text, asked boolean)
language sql stable security definer set search_path = '' as $$
  select t.id, t.title, t.due_at, t.duration_min, t.location, false
  from public.tasks t
  where t.assignee_member_id = p_member and t.deleted_at is null and t.due_at is not null
    and t.status in ('accepted', 'in_progress', 'overdue')
    and t.due_at between now() - interval '1 day' and now() + interval '60 days'
  union all
  select distinct on (t.id) t.id, 'Asked: ' || t.title, t.due_at, t.duration_min, t.location, true
  from public.task_requests r join public.tasks t on t.id = r.task_id
  where r.requested_member_id = p_member and r.status in ('pending', 'question', 'countered')
    and t.deleted_at is null and t.due_at is not null
    and t.assignee_member_id is distinct from p_member
    and t.status not in ('completed', 'cancelled')
    and t.due_at between now() - interval '1 day' and now() + interval '60 days'
$$;

-- one-time OAuth state: the function stores only its hash
create or replace function public.calendar_oauth_begin(p_member uuid, p_state_hash text)
returns void language sql security definer set search_path = '' as $$
  delete from public.oauth_states where expires_at < now();
  insert into public.oauth_states (state_hash, member_id, household_id)
  select p_state_hash, m.id, m.household_id from public.household_members m where m.id = p_member;
$$;

create or replace function public.calendar_oauth_finish(p_state_hash text)
returns table (member_id uuid, household_id uuid) language sql security definer set search_path = '' as $$
  delete from public.oauth_states s where s.state_hash = p_state_hash and s.expires_at > now()
  returning s.member_id, s.household_id;
$$;

-- ---------------------------------------------------------------- keep Google in step with tasks
create or replace function internal.calendar_mark_dirty()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'tasks' then
    update public.calendar_connections set dirty = true
     where not dirty and export_tasks
       and member_id in (new.assignee_member_id, case when tg_op = 'UPDATE' then old.assignee_member_id end);
  else
    update public.calendar_connections set dirty = true
     where not dirty and export_tasks and member_id = new.requested_member_id;
  end if;
  return null;
end $$;

drop trigger if exists tasks_calendar_dirty on public.tasks;
create trigger tasks_calendar_dirty after insert or update of assignee_member_id, status, due_at, duration_min, title,
  location, deleted_at on public.tasks
  for each row execute function internal.calendar_mark_dirty();
drop trigger if exists task_requests_calendar_dirty on public.task_requests;
create trigger task_requests_calendar_dirty after insert or update of status on public.task_requests
  for each row execute function internal.calendar_mark_dirty();

-- poke the sync: right away when something changed, and a full check every 15 minutes
create or replace function internal.kick_calendar_sync()
returns void language plpgsql security definer set search_path = '' as $$
declare v_url text; v_secret text;
begin
  if not exists (select 1 from public.calendar_connections
                 where dirty or extract(minute from now())::int % 15 = 0) then return; end if;
  begin
    select decrypted_secret into v_url from vault.decrypted_secrets where name = 'homebase_functions_url';
    select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'homebase_cron_secret';
  exception when others then
    return;
  end;
  if v_url is null or v_secret is null then return; end if;
  perform net.http_post(
    url := v_url || '/google-calendar',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', v_secret),
    body := jsonb_build_object('action', 'sync', 'full', extract(minute from now())::int % 15 = 0),
    timeout_milliseconds := 30000);
end $$;

create or replace function internal.run_minutely()
returns void language plpgsql security definer set search_path = '' as $$
begin
  if extract(minute from now())::int = 5 then perform internal.materialize_all_series(); end if;
  perform internal.mark_overdue();
  perform internal.enqueue_briefings();
  perform internal.process_due_notifications(500);
  perform internal.kick_push_sender();
  begin
    perform internal.kick_calendar_sync();
  exception when others then
    null; -- never let calendar sync break reminders
  end;
end $$;

create or replace function internal.cleanup()
returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from public.scheduled_notifications
   where status in ('sent', 'cancelled', 'skipped', 'failed') and created_at < now() - interval '90 days';
  delete from public.notifications where created_at < now() - interval '180 days';
  delete from public.tasks where deleted_at < now() - interval '30 days';
  delete from public.task_series where deleted_at < now() - interval '30 days';
  delete from public.oauth_states where expires_at < now();
  delete from public.ai_usage where day < current_date - 30;
end $$;

-- ---------------------------------------------------------------- grants
revoke all on function public.my_calendar_connection(uuid), public.set_calendar_options(uuid, boolean, boolean, text[]),
  public.disconnect_google_calendar(uuid), public.ai_consume(uuid),
  public.calendar_import_events(uuid, text, timestamptz, timestamptz, jsonb), public.calendar_export_rows(uuid),
  public.calendar_oauth_begin(uuid, text), public.calendar_oauth_finish(text) from public, anon;
grant execute on function public.my_calendar_connection(uuid), public.set_calendar_options(uuid, boolean, boolean, text[]),
  public.disconnect_google_calendar(uuid), public.ai_consume(uuid) to authenticated;
grant execute on function public.calendar_import_events(uuid, text, timestamptz, timestamptz, jsonb),
  public.calendar_export_rows(uuid), public.calendar_oauth_begin(uuid, text), public.calendar_oauth_finish(text)
  to service_role;
revoke execute on function public.calendar_import_events(uuid, text, timestamptz, timestamptz, jsonb),
  public.calendar_export_rows(uuid), public.calendar_oauth_begin(uuid, text), public.calendar_oauth_finish(text)
  from authenticated;
grant select, insert, update, delete on public.calendar_connections, public.oauth_states, public.google_task_events,
  public.ai_usage to service_role;
