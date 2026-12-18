-- Apple Calendar, both directions.
--   Out: a private subscription link (an .ics feed) per person, with toggles for what goes in it.
--   In:  up to 5 iCloud "Public Calendar" links per person, each with its own options; synced every 15 minutes.

-- ---------------------------------------------------------------- imported events can come from Apple too
alter table public.calendar_events drop constraint if exists calendar_events_source_check;
alter table public.calendar_events add constraint calendar_events_source_check
  check (source in ('homebase', 'google', 'ai', 'demo', 'apple'));

-- imported events are read-only in the app (the sync owns them)
drop policy if exists events_not_imported_update on public.calendar_events;
create policy events_not_imported_update on public.calendar_events as restrictive for update to authenticated
  using (source not in ('google', 'apple'));
drop policy if exists events_not_imported_delete on public.calendar_events;
create policy events_not_imported_delete on public.calendar_events as restrictive for delete to authenticated
  using (source not in ('google', 'apple'));

-- ---------------------------------------------------------------- tables (no policies: reached only through the functions below)
create table if not exists public.calendar_feeds (
  member_id uuid primary key references public.household_members (id) on delete cascade,
  household_id uuid not null references public.households (id) on delete cascade,
  token text not null unique,
  options jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  last_fetched_at timestamptz
);
alter table public.calendar_feeds enable row level security;

create table if not exists public.apple_calendar_links (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.household_members (id) on delete cascade,
  household_id uuid not null references public.households (id) on delete cascade,
  label text not null check (char_length(label) between 1 and 60),
  url text not null check (char_length(url) <= 500),
  enabled boolean not null default true,
  share_details boolean not null default false,
  blocks_availability boolean not null default true,
  include_all_day boolean not null default true,
  include_location boolean not null default true,
  days_ahead int not null default 60 check (days_ahead between 7 and 365),
  last_synced_at timestamptz,
  last_error text,
  event_count int not null default 0,
  created_at timestamptz not null default now(),
  unique (member_id, url)
);
alter table public.apple_calendar_links enable row level security;
create index if not exists apple_calendar_links_due on public.apple_calendar_links (last_synced_at) where enabled;

-- ---------------------------------------------------------------- helpers
-- The feed's options, with defaults filled in.
create or replace function internal.feed_options(p jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select jsonb_build_object(
    'my_tasks',      coalesce((p->>'my_tasks')::boolean, true),
    'asked',         coalesce((p->>'asked')::boolean, true),
    'routines',      coalesce((p->>'routines')::boolean, false),
    'my_events',     coalesce((p->>'my_events')::boolean, true),
    'family_events', coalesce((p->>'family_events')::boolean, true),
    'others_events', coalesce((p->>'others_events')::boolean, false),
    'schedule',      coalesce((p->>'schedule')::boolean, false),
    'busy',          coalesce((p->>'busy')::boolean, false),
    'alert_minutes', case when jsonb_typeof(p->'alert_minutes') = 'number'
                          then least(greatest((p->>'alert_minutes')::int, 0), 1440) end,
    'days_ahead',    least(greatest(coalesce((p->>'days_ahead')::int, 60), 7), 365))
$$;

-- webcal:// → https://, and only Apple's own iCloud hosts (the sync fetches this URL from our server).
create or replace function internal.apple_url(p text)
returns text language plpgsql immutable set search_path = '' as $$
declare v text := btrim(coalesce(p, ''));
begin
  v := regexp_replace(v, '^webcals?://', 'https://', 'i');
  if v !~* '^https://([a-z0-9-]+\.)*icloud\.com(:443)?/[^\s]*$' or v ~ '[\s@\\]' then
    raise exception 'Paste the link from Apple Calendar: it starts with webcal:// and has icloud.com in it'
      using errcode = '22023';
  end if;
  return v;
end $$;

-- ---------------------------------------------------------------- app-facing RPCs
create or replace function public.my_apple_calendar(p_household uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare me uuid := internal.require_member(p_household);
begin
  return jsonb_build_object(
    'feed', (select jsonb_build_object('token', f.token, 'options', internal.feed_options(f.options),
                                       'last_fetched_at', f.last_fetched_at, 'created_at', f.created_at)
             from public.calendar_feeds f where f.member_id = me),
    'links', coalesce((select jsonb_agg(jsonb_build_object(
               'id', l.id, 'label', l.label,
               'url_hint', regexp_replace(l.url, '^https://([^/]+)/.*(.{6})$', '\1/…\2'),
               'enabled', l.enabled, 'share_details', l.share_details,
               'blocks_availability', l.blocks_availability, 'include_all_day', l.include_all_day,
               'include_location', l.include_location, 'days_ahead', l.days_ahead,
               'last_synced_at', l.last_synced_at, 'last_error', l.last_error, 'event_count', l.event_count)
               order by l.created_at)
             from public.apple_calendar_links l where l.member_id = me), '[]'::jsonb));
end $$;

-- Turn the subscription link on (or make a new one, which stops the old link working).
create or replace function public.enable_calendar_feed(p_household uuid, p_reset boolean default false)
returns text language plpgsql security definer set search_path = '' as $$
declare me uuid := internal.require_member(p_household); v text;
begin
  v := encode(extensions.gen_random_bytes(24), 'hex');
  insert into public.calendar_feeds (member_id, household_id, token) values (me, p_household, v)
  on conflict (member_id) do update set token = case when p_reset then excluded.token else public.calendar_feeds.token end
  returning token into v;
  return v;
end $$;

create or replace function public.set_calendar_feed_options(p_household uuid, p_options jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare me uuid := internal.require_member(p_household); v jsonb;
begin
  if jsonb_typeof(p_options) is distinct from 'object' then
    raise exception 'options must be an object' using errcode = '22023';
  end if;
  update public.calendar_feeds
     set options = internal.feed_options(internal.feed_options(options) || p_options)
   where member_id = me
  returning options into v;
  if v is null then raise exception 'Turn on the subscription link first' using errcode = 'P0002'; end if;
  return v;
end $$;

create or replace function public.disable_calendar_feed(p_household uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := internal.require_member(p_household);
begin
  delete from public.calendar_feeds where member_id = me;
end $$;

create or replace function public.add_apple_calendar(p_household uuid, p_label text, p_url text, p_options jsonb default '{}'::jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare me uuid := internal.require_member(p_household); v uuid; o jsonb := coalesce(p_options, '{}'::jsonb);
begin
  if (select count(*) from public.apple_calendar_links where member_id = me) >= 5 then
    raise exception 'You can add up to 5 Apple calendars' using errcode = '54000';
  end if;
  insert into public.apple_calendar_links (member_id, household_id, label, url, share_details, blocks_availability,
                                           include_all_day, include_location, days_ahead)
  values (me, p_household, coalesce(nullif(btrim(p_label), ''), 'Apple Calendar'), internal.apple_url(p_url),
          coalesce((o->>'share_details')::boolean, false), coalesce((o->>'blocks_availability')::boolean, true),
          coalesce((o->>'include_all_day')::boolean, true), coalesce((o->>'include_location')::boolean, true),
          coalesce((o->>'days_ahead')::int, 60))
  returning id into v;
  return v;
exception when unique_violation then
  raise exception 'That calendar is already added' using errcode = '23505';
end $$;

-- Change a calendar's options. What can be applied right away is; the rest on the next sync (started now).
create or replace function public.update_apple_calendar(p_household uuid, p_id uuid, p_label text default null,
                                                        p_options jsonb default '{}'::jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := internal.require_member(p_household); l public.apple_calendar_links; o jsonb := coalesce(p_options, '{}'::jsonb);
begin
  update public.apple_calendar_links set
    label = coalesce(nullif(btrim(p_label), ''), label),
    enabled = coalesce((o->>'enabled')::boolean, enabled),
    share_details = coalesce((o->>'share_details')::boolean, share_details),
    blocks_availability = coalesce((o->>'blocks_availability')::boolean, blocks_availability),
    include_all_day = coalesce((o->>'include_all_day')::boolean, include_all_day),
    include_location = coalesce((o->>'include_location')::boolean, include_location),
    days_ahead = coalesce((o->>'days_ahead')::int, days_ahead),
    last_synced_at = null, last_error = null
  where id = p_id and member_id = me
  returning * into l;
  if l.id is null then raise exception 'calendar not found' using errcode = 'P0002'; end if;
  if not l.enabled then
    delete from public.calendar_events where source = 'apple' and external_calendar_id = me::text || ':apple:' || l.id::text;
    update public.apple_calendar_links set event_count = 0 where id = l.id;
  else
    update public.calendar_events
       set visibility = case when l.share_details then 'household' else 'private' end,
           blocks_availability = l.blocks_availability and not all_day
     where source = 'apple' and external_calendar_id = me::text || ':apple:' || l.id::text
       and (visibility, blocks_availability) is distinct from
           (case when l.share_details then 'household' else 'private' end, l.blocks_availability and not all_day);
  end if;
end $$;

create or replace function public.remove_apple_calendar(p_household uuid, p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := internal.require_member(p_household);
begin
  delete from public.calendar_events where source = 'apple' and external_calendar_id = me::text || ':apple:' || p_id::text;
  delete from public.apple_calendar_links where id = p_id and member_id = me;
end $$;

-- Ask for a sync of all my Apple calendars within a minute.
create or replace function public.sync_apple_calendars(p_household uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := internal.require_member(p_household);
begin
  update public.apple_calendar_links set last_synced_at = null where member_id = me and enabled;
end $$;

-- ---------------------------------------------------------------- service-only (edge functions)
-- Everything a subscription link should show, as JSON. Null when the link is unknown.
create or replace function public.calendar_feed(p_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare f public.calendar_feeds; m public.household_members; o jsonb; v_from timestamptz; v_to timestamptz;
        v_tz text; items jsonb;
begin
  if p_token is null or length(p_token) < 32 then return null; end if;
  select * into f from public.calendar_feeds where token = p_token;
  if f.member_id is null then return null; end if;
  select * into m from public.household_members where id = f.member_id;
  select timezone into v_tz from public.households where id = f.household_id;
  o := internal.feed_options(f.options);
  v_from := now() - interval '14 days';
  v_to := now() + make_interval(days => (o->>'days_ahead')::int);
  update public.calendar_feeds set last_fetched_at = now() where member_id = f.member_id;

  with t as (
    -- my tasks (routines only when asked for)
    select 'task-' || t.id::text as uid, t.title, t.due_at as starts_at,
           t.due_at + make_interval(mins => coalesce(t.duration_min, 30)) as ends_at, false as all_day,
           t.location, case when t.series_id is not null or t.recurrence is not null then 'routine' else 'task' end as kind,
           true as alert
    from public.tasks t
    where (o->>'my_tasks')::boolean and t.assignee_member_id = m.id and t.deleted_at is null and t.due_at is not null
      and t.status in ('accepted', 'in_progress', 'overdue', 'requested', 'unassigned')
      and t.due_at between v_from and v_to
      and ((o->>'routines')::boolean or (t.series_id is null and t.recurrence is null))
    union all
    -- tasks someone asked me to do
    select distinct on (t.id) 'ask-' || t.id::text, 'Asked: ' || t.title, t.due_at,
           t.due_at + make_interval(mins => coalesce(t.duration_min, 30)), false, t.location, 'asked', true
    from public.task_requests r join public.tasks t on t.id = r.task_id
    where (o->>'asked')::boolean and r.requested_member_id = m.id and r.status in ('pending', 'question', 'countered')
      and t.deleted_at is null and t.due_at is not null and t.assignee_member_id is distinct from m.id
      and t.status not in ('completed', 'cancelled') and t.due_at between v_from and v_to
    union all
    -- events: mine, the family's, and (if wanted) other people's shared ones; never echo my own imported events back
    select 'event-' || e.id::text,
           case when e.owner_member_id is not null and e.owner_member_id <> m.id
                then coalesce((select x.display_name from public.household_members x where x.id = e.owner_member_id), 'Family') || ': ' || e.title
                else e.title end,
           e.starts_at, e.ends_at, e.all_day, e.location,
           case when e.owner_member_id is null then 'family' when e.owner_member_id = m.id then 'event' else 'other' end,
           false
    from public.calendar_events e
    where e.household_id = f.household_id and e.ends_at >= v_from and e.starts_at <= v_to
      and (   ((o->>'my_events')::boolean and (e.owner_member_id = m.id or (e.owner_member_id is null and e.related_member_id = m.id))
               and e.source not in ('google', 'apple'))
           or ((o->>'family_events')::boolean and e.owner_member_id is null and e.related_member_id is distinct from m.id)
           or ((o->>'others_events')::boolean and e.owner_member_id <> m.id and e.visibility = 'household'))
    union all
    -- my weekly schedule
    select 'sched-' || s.schedule_id::text || '-' || extract(epoch from s.starts_at)::bigint::text,
           s.title, s.starts_at, s.ends_at, false, s.location, 'schedule', false
    from public.schedule_occurrences(f.household_id, v_from, v_to, m.id) s
    where (o->>'schedule')::boolean
    union all
    -- my one-off busy times
    select 'busy-' || b.id::text, coalesce(nullif(b.note, ''), case when b.state = 'unavailable' then 'Unavailable' else 'Busy' end),
           b.starts_at, b.ends_at, false, null, 'busy', false
    from public.availability_blocks b
    where (o->>'busy')::boolean and b.member_id = m.id and b.state <> 'available'
      and b.ends_at >= v_from and b.starts_at <= v_to
  )
  select coalesce(jsonb_agg(jsonb_build_object('uid', uid, 'title', title, 'starts_at', starts_at, 'ends_at', ends_at,
                                               'all_day', all_day, 'location', location, 'kind', kind,
                                               'alert', alert) order by starts_at), '[]'::jsonb)
    into items from t;

  return jsonb_build_object('name', 'Homebase · ' || m.display_name, 'timezone', v_tz,
                            'alert_minutes', o->'alert_minutes', 'items', items);
end $$;

-- Apple links that are due for a sync (or one person's, or one link).
create or replace function public.apple_links_due(p_member uuid default null, p_link uuid default null)
returns table (id uuid, member_id uuid, url text, days_ahead int, include_all_day boolean, include_location boolean)
language sql stable security definer set search_path = '' as $$
  select l.id, l.member_id, l.url, l.days_ahead, l.include_all_day, l.include_location
  from public.apple_calendar_links l
  where l.enabled
    and (p_link is null or l.id = p_link)
    and (p_member is null or l.member_id = p_member)
    and (p_member is not null or p_link is not null
         or l.last_synced_at is null or l.last_synced_at < now() - interval '14 minutes')
  order by l.last_synced_at nulls first
  limit 50
$$;

-- Store what one Apple calendar has between p_from and p_to; events gone from Apple in that window are removed.
create or replace function public.apple_import_events(p_link uuid, p_from timestamptz, p_to timestamptz, p_events jsonb)
returns int language plpgsql security definer set search_path = '' as $$
declare l public.apple_calendar_links; v_cal text; n int;
begin
  select * into l from public.apple_calendar_links where id = p_link;
  if l.id is null or not l.enabled then return 0; end if;
  v_cal := l.member_id::text || ':apple:' || l.id::text;
  insert into public.calendar_events (household_id, owner_member_id, title, starts_at, ends_at, all_day, location,
                                      visibility, blocks_availability, source, external_id, external_calendar_id)
  select l.household_id, l.member_id, left(coalesce(nullif(btrim(e->>'title'), ''), 'Busy'), 200),
         (e->>'starts_at')::timestamptz, greatest((e->>'ends_at')::timestamptz, (e->>'starts_at')::timestamptz),
         coalesce((e->>'all_day')::boolean, false),
         case when l.include_location then left(nullif(btrim(e->>'location'), ''), 300) end,
         case when l.share_details then 'household' else 'private' end,
         l.blocks_availability and not coalesce((e->>'all_day')::boolean, false), 'apple', left(e->>'id', 300), v_cal
  from jsonb_array_elements(coalesce(p_events, '[]'::jsonb)) e
  where e->>'id' is not null and e->>'starts_at' is not null
    and (l.include_all_day or not coalesce((e->>'all_day')::boolean, false))
  on conflict (household_id, source, external_calendar_id, external_id) where external_id is not null
  do update set title = excluded.title, starts_at = excluded.starts_at, ends_at = excluded.ends_at,
                all_day = excluded.all_day, location = excluded.location, visibility = excluded.visibility,
                blocks_availability = excluded.blocks_availability
  where (public.calendar_events.title, public.calendar_events.starts_at, public.calendar_events.ends_at,
         public.calendar_events.all_day, public.calendar_events.location, public.calendar_events.visibility,
         public.calendar_events.blocks_availability)
        is distinct from (excluded.title, excluded.starts_at, excluded.ends_at, excluded.all_day,
                          excluded.location, excluded.visibility, excluded.blocks_availability);
  -- gone from Apple (or now filtered out) inside the window; and anything beyond the window
  delete from public.calendar_events ev
   where ev.source = 'apple' and ev.external_calendar_id = v_cal
     and ((ev.ends_at >= p_from and ev.starts_at <= p_to
           and not exists (select 1 from jsonb_array_elements(coalesce(p_events, '[]'::jsonb)) e
                           where e->>'id' = ev.external_id
                             and (l.include_all_day or not coalesce((e->>'all_day')::boolean, false))))
          or ev.starts_at > p_to);
  select count(*) into n from public.calendar_events where source = 'apple' and external_calendar_id = v_cal;
  update public.apple_calendar_links set last_synced_at = now(), last_error = null, event_count = n where id = l.id;
  return n;
end $$;

create or replace function public.apple_sync_failed(p_link uuid, p_error text)
returns void language sql security definer set search_path = '' as $$
  update public.apple_calendar_links set last_synced_at = now(), last_error = left(p_error, 300) where id = p_link;
$$;

-- ---------------------------------------------------------------- cron: wake the sync when a link is due
create or replace function internal.kick_apple_sync()
returns void language plpgsql security definer set search_path = '' as $$
declare v_url text; v_secret text;
begin
  if not exists (select 1 from public.apple_calendar_links
                 where enabled and (last_synced_at is null or last_synced_at < now() - interval '14 minutes')) then
    return;
  end if;
  begin
    select decrypted_secret into v_url from vault.decrypted_secrets where name = 'homebase_functions_url';
    select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'homebase_cron_secret';
  exception when others then
    return;
  end;
  if v_url is null or v_secret is null then return; end if;
  perform net.http_post(
    url := v_url || '/apple-calendar',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', v_secret),
    body := jsonb_build_object('action', 'sync'),
    timeout_milliseconds := 30000);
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
end $$;

-- ---------------------------------------------------------------- grants
revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated, service_role;
revoke execute on function public.claim_push_batch(int), public.finish_push(bigint, text) from authenticated;
grant execute on function public.notification_action(text, text) to anon;
revoke execute on function public.calendar_import_events(uuid, text, timestamptz, timestamptz, jsonb),
  public.calendar_export_rows(uuid), public.calendar_oauth_begin(uuid, text), public.calendar_oauth_finish(text),
  public.calendar_feed(text), public.apple_links_due(uuid, uuid),
  public.apple_import_events(uuid, timestamptz, timestamptz, jsonb), public.apple_sync_failed(uuid, text)
  from authenticated;
revoke execute on all functions in schema internal from public, anon, authenticated;
grant execute on function internal.is_valid_timezone(text), internal.member_household(uuid),
  internal.safe_uuid(text), internal.can_set_photo(uuid, uuid) to authenticated;
grant execute on all functions in schema internal to service_role;
revoke all on public.calendar_feeds, public.apple_calendar_links from anon, authenticated;
grant select, insert, update, delete on public.calendar_feeds, public.apple_calendar_links to service_role;
