-- Routines: repeating tasks with one fixed responsible person.
-- A routine (task_series) owns its schedule and its owner. Real tasks are created for the next
-- 14 days and given to the owner automatically once they have accepted the responsibility.
-- The owner can ask for help for a single day (one person or anyone), or hand the routine over.

-- ---------------------------------------------------------------- tables
create type public.series_owner_status as enum ('pending', 'accepted', 'none');

create table public.task_series (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  description text check (char_length(description) <= 4000),
  kind public.task_kind not null default 'general',
  location text check (char_length(location) <= 300),
  related_member_id uuid references public.household_members (id) on delete set null,
  related_pet_id uuid references public.pets (id) on delete set null,
  priority public.task_priority not null default 'normal',
  notes text check (char_length(notes) <= 4000),
  duration_min int not null default 30 check (duration_min between 1 and 1440),
  reminder_minutes int[] not null default '{5}',
  checklist jsonb not null default '[]'::jsonb check (jsonb_typeof(checklist) = 'array'),
  -- {"freq":"daily"|"weekly"|"monthly","interval":1,"days":[0-6]}
  recurrence jsonb not null check (recurrence ? 'freq'),
  start_time time not null,
  starts_on date not null,
  ends_on date,
  owner_member_id uuid references public.household_members (id) on delete set null,
  owner_status public.series_owner_status not null default 'none',
  created_by_member_id uuid references public.household_members (id) on delete set null,
  active boolean not null default true,
  version int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint series_owner_consistent check (owner_status = 'none' or owner_member_id is not null)
);
create index task_series_household_idx on public.task_series (household_id) where active;

create table public.series_requests (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  series_id uuid not null references public.task_series (id) on delete cascade,
  requested_member_id uuid not null references public.household_members (id) on delete cascade,
  requested_by_member_id uuid references public.household_members (id) on delete set null,
  kind text not null check (kind in ('own', 'handover')),
  status public.request_status not null default 'pending',
  message text check (char_length(message) <= 1000),
  response_message text check (char_length(response_message) <= 1000),
  created_at timestamptz not null default now(),
  responded_at timestamptz
);
create index series_requests_series_idx on public.series_requests (series_id);
create index series_requests_member_idx on public.series_requests (requested_member_id, status);
create unique index series_requests_open_uidx on public.series_requests (series_id, requested_member_id)
  where status = 'pending';

alter table public.task_series enable row level security;
alter table public.series_requests enable row level security;
create policy task_series_select on public.task_series for select to authenticated
  using (public.is_member(household_id));
create policy series_requests_select on public.series_requests for select to authenticated
  using (public.is_member(household_id));
grant select on public.task_series, public.series_requests to authenticated;

alter table public.tasks add column help_wanted boolean not null default false;
alter table public.task_requests drop constraint task_requests_kind_check;
alter table public.task_requests add constraint task_requests_kind_check
  check (kind in ('request', 'transfer', 'cover'));

-- ---------------------------------------------------------------- backfill existing repeating tasks
-- Each existing series keeps its id; the latest instance decides time and owner.
insert into public.task_series (id, household_id, title, description, kind, location, related_member_id,
  related_pet_id, priority, notes, duration_min, reminder_minutes, checklist, recurrence, start_time,
  starts_on, owner_member_id, owner_status, created_by_member_id, active, ends_on)
select distinct on (coalesce(t.series_id, t.id))
       coalesce(t.series_id, t.id), t.household_id, t.title, t.description, t.kind, t.location,
       t.related_member_id, t.related_pet_id, t.priority, t.notes, t.duration_min, t.reminder_minutes,
       coalesce((select jsonb_agg(item - 'done') from jsonb_array_elements(t.checklist) item), '[]'),
       t.recurrence, (t.due_at at time zone h.timezone)::time, (t.due_at at time zone h.timezone)::date,
       coalesce(t.assignee_member_id, pr.requested_member_id),
       case when t.assignee_member_id is not null then 'accepted'
            when pr.id is not null then 'pending' else 'none' end::public.series_owner_status,
       t.created_by_member_id,
       -- a cancelled repeating task stays stopped
       t.status <> 'cancelled',
       case when t.status = 'cancelled' then (t.due_at at time zone h.timezone)::date end
from public.tasks t join public.households h on h.id = t.household_id
left join lateral (select r.id, r.requested_member_id from public.task_requests r
                   where r.task_id = t.id and r.status = 'pending' and r.kind = 'request'
                     and t.status = 'requested' and t.assignee_member_id is null
                   order by r.created_at desc limit 1) pr on true
where t.recurrence is not null and t.due_at is not null
order by coalesce(t.series_id, t.id), t.due_at desc;
update public.tasks set series_id = id where recurrence is not null and series_id is null;
update public.tasks t set series_id = null
 where series_id is not null and not exists (select 1 from public.task_series s where s.id = t.series_id);
alter table public.tasks add constraint tasks_series_fk
  foreign key (series_id) references public.task_series (id) on delete set null;
create unique index tasks_series_due_uidx on public.tasks (series_id, due_at) where series_id is not null;

-- someone who was asked to do a repeating task is now asked once to be responsible for it
with moved as (
  update public.task_requests r set status = 'superseded', responded_at = now()
  from public.tasks t join public.task_series s on s.id = t.series_id
  where r.task_id = t.id and r.status = 'pending' and r.kind = 'request'
    and s.owner_status = 'pending' and s.owner_member_id = r.requested_member_id
  returning r.*, s.id as sid)
insert into public.series_requests (household_id, series_id, requested_member_id, requested_by_member_id, kind, message, created_at)
select household_id, sid, requested_member_id, requested_by_member_id, 'own', message, created_at from moved
on conflict do nothing;

-- ---------------------------------------------------------------- helpers
-- Who can take on tasks: anyone in the household with their own login (adults, kids with accounts).
create or replace function internal.can_take_tasks(p_member uuid, p_household uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.household_members
                 where id = p_member and household_id = p_household and user_id is not null)
$$;

create or replace function internal.series_for_update(p_series uuid)
returns public.task_series language plpgsql security definer set search_path = '' as $$
declare s public.task_series;
begin
  select * into s from public.task_series where id = p_series for update;
  if s.id is null then raise exception 'routine not found' using errcode = 'P0002'; end if;
  return s;
end $$;

create or replace function internal.series_label(s public.task_series)
returns text language sql stable security definer set search_path = '' as $$
  select case
    when s.recurrence ->> 'freq' = 'daily' then 'every day'
    when s.recurrence ->> 'freq' = 'monthly' then 'monthly'
    when (select array_agg(x::int order by x::int) from jsonb_array_elements_text(s.recurrence -> 'days') x) = '{1,2,3,4,5}' then 'Mon–Fri'
    when jsonb_array_length(coalesce(s.recurrence -> 'days', '[]')) = 7 then 'every day'
    else coalesce((select string_agg(to_char(date '2023-01-01' + x::int, 'Dy'), ', ' order by x::int)
                   from jsonb_array_elements_text(s.recurrence -> 'days') x), 'weekly')
  end || ' · ' || to_char(s.start_time, 'FMHH12:MI AM')
$$;

-- Matching moments for a routine between two local dates (inclusive), in the household time zone.
create or replace function internal.series_occurrences(p_series uuid, p_from date, p_to date)
returns setof timestamptz language plpgsql stable security definer set search_path = '' as $$
declare s public.task_series; tz text; v_int int; v_days int[]; d date; v_week0 date; ok boolean;
begin
  select * into s from public.task_series where id = p_series;
  if s.id is null then return; end if;
  tz := internal.household_tz(s.household_id);
  v_int := greatest(coalesce((s.recurrence ->> 'interval')::int, 1), 1);
  v_days := coalesce(array(select jsonb_array_elements_text(s.recurrence -> 'days')::int), '{}');
  if cardinality(v_days) = 0 then v_days := array[extract(dow from s.starts_on)::int]; end if;
  v_week0 := s.starts_on - extract(dow from s.starts_on)::int;
  for d in select g::date from generate_series(greatest(p_from, s.starts_on),
                                               least(p_to, coalesce(s.ends_on, p_to)), interval '1 day') g loop
    ok := case s.recurrence ->> 'freq'
      when 'daily' then (d - s.starts_on) % v_int = 0
      when 'weekly' then extract(dow from d)::int = any (v_days)
                         and ((d - extract(dow from d)::int - v_week0) / 7) % v_int = 0
      when 'monthly' then extract(day from d) = extract(day from s.starts_on)
                          and ((extract(year from d) * 12 + extract(month from d))
                               - (extract(year from s.starts_on) * 12 + extract(month from s.starts_on)))::int % v_int = 0
      else false end;
    if ok then return next (d + s.start_time) at time zone tz; end if;
  end loop;
end $$;

-- Create the real tasks for the next 14 days. Idempotent.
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
            case s.owner_status when 'accepted' then 'accepted' when 'pending' then 'requested'
                 else 'unassigned' end::public.task_status,
            case when s.owner_status = 'accepted' then s.owner_member_id end)
    on conflict (series_id, due_at) where series_id is not null do nothing
    returning id into v_id;
    if v_id is not null then
      insert into public.task_activity (household_id, task_id, actor_member_id, action, details)
      values (s.household_id, v_id, null, 'created',
              jsonb_build_object('mode', 'routine', 'owner_member_id', s.owner_member_id));
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

-- Give every upcoming day of a routine to a new person (days already covered by someone else stay).
create or replace function internal.series_assign_future(p_series uuid, p_from uuid, p_to uuid, p_actor uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.task_requests r set status = 'superseded', responded_at = now()
    from public.tasks t
   where r.task_id = t.id and t.series_id = p_series and t.due_at > now()
     and r.kind = 'cover' and r.status in ('pending', 'question', 'countered')
     and t.status in ('unassigned', 'requested', 'declined', 'accepted', 'overdue')
     and (t.assignee_member_id is null or t.assignee_member_id is not distinct from p_from);
  with changed as (
    update public.tasks set assignee_member_id = p_to, status = 'accepted', help_wanted = false,
                            version = version + 1, updated_at = now()
     where series_id = p_series and due_at > now()
       and status in ('unassigned', 'requested', 'declined', 'accepted')
       and (assignee_member_id is null or assignee_member_id is not distinct from p_from)
    returning id, household_id)
  insert into public.task_activity (household_id, task_id, actor_member_id, action, details)
  select household_id, id, p_actor, 'owner_changed',
         jsonb_build_object('member_id', p_to, 'member', internal.member_name(p_to)) from changed;
end $$;

-- ---------------------------------------------------------------- routines: create / respond / edit / end
create or replace function public.create_routine(
  p_household uuid, p_title text, p_first_at timestamptz, p_recurrence jsonb,
  p_owner uuid default null, p_duration_min int default 30,
  p_kind public.task_kind default 'general', p_description text default null,
  p_location text default null, p_related_member uuid default null, p_related_pet uuid default null,
  p_priority public.task_priority default 'normal', p_notes text default null,
  p_checklist jsonb default '[]', p_reminder_minutes int[] default '{5}', p_message text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_me uuid; tz text; s public.task_series; v_status public.series_owner_status;
begin
  v_me := internal.require_member(p_household);
  if p_first_at is null then raise exception 'choose when it starts' using errcode = '22023'; end if;
  if p_recurrence is null or not (p_recurrence ? 'freq')
     or p_recurrence ->> 'freq' not in ('daily', 'weekly', 'monthly') then
    raise exception 'choose how it repeats' using errcode = '22023';
  end if;
  if p_owner is not null and not internal.can_take_tasks(p_owner, p_household) then
    raise exception 'that person needs their own Homebase login to be responsible' using errcode = '22023';
  end if;
  if p_related_member is not null and internal.member_household(p_related_member) <> p_household then
    raise exception 'related person is not in this household' using errcode = '22023';
  end if;
  if p_related_pet is not null and not exists (
      select 1 from public.pets where id = p_related_pet and household_id = p_household) then
    raise exception 'pet is not in this household' using errcode = '22023';
  end if;
  tz := internal.household_tz(p_household);
  v_status := case when p_owner is null then 'none' when p_owner = v_me then 'accepted' else 'pending' end;
  insert into public.task_series (household_id, title, description, kind, location, related_member_id,
    related_pet_id, priority, notes, duration_min, reminder_minutes, checklist, recurrence, start_time,
    starts_on, owner_member_id, owner_status, created_by_member_id)
  values (p_household, trim(p_title), p_description, p_kind, p_location, p_related_member, p_related_pet,
          p_priority, p_notes, coalesce(p_duration_min, 30), coalesce(p_reminder_minutes, '{5}'),
          coalesce(p_checklist, '[]'), p_recurrence, (p_first_at at time zone tz)::time,
          (p_first_at at time zone tz)::date, p_owner, v_status, v_me)
  returning * into s;
  if v_status = 'pending' then
    insert into public.series_requests (household_id, series_id, requested_member_id, requested_by_member_id, kind, message)
    values (p_household, s.id, p_owner, v_me, 'own', p_message);
    perform internal.enqueue(p_household, p_owner, 'routine_request',
      internal.member_name(v_me) || ' asked you to be responsible for: ' || s.title,
      initcap(internal.series_label(s)) || '. Accept once and every day is yours.',
      p_url => '/routines/' || s.id, p_dedupe => 'routine-own:' || s.id || ':' || p_owner);
  elsif v_status = 'none' then
    insert into public.scheduled_notifications (household_id, target_member_id, kind, fire_at, payload, dedupe_key)
    select p_household, m.id, 'task_open', now(),
           jsonb_build_object('title', 'New routine needs someone: ' || s.title,
                              'body', initcap(internal.series_label(s)), 'url', '/routines/' || s.id),
           'routine-open:' || s.id || ':' || m.id
    from public.household_members m
    where m.household_id = p_household and m.user_id is not null and m.id <> v_me
    on conflict do nothing;
  end if;
  perform internal.materialize_series(s.id);
  perform internal.audit(p_household, 'create', 'routine', s.id::text);
  return s.id;
end $$;

create or replace function public.respond_series_request(p_request uuid, p_action text, p_message text default null)
returns public.task_series language plpgsql security definer set search_path = '' as $$
declare r public.series_requests; s public.task_series; v_me uuid; v_old uuid;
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

  if p_action = 'accept' then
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

-- Ask someone to be responsible (no owner yet, or replacing a declined one) or to take it over for good.
create or replace function public.request_series_owner(p_series uuid, p_member uuid, p_message text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare s public.task_series; v_me uuid; v_req uuid; v_kind text;
begin
  s := internal.series_for_update(p_series);
  v_me := internal.require_member(s.household_id);
  if not s.active then raise exception 'this routine has ended' using errcode = '22023'; end if;
  if not internal.can_take_tasks(p_member, s.household_id) then
    raise exception 'that person needs their own Homebase login to be responsible' using errcode = '22023';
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
     where series_id = s.id and status = 'pending';
    update public.task_series set owner_member_id = v_me, owner_status = 'accepted',
           version = version + 1, updated_at = now() where id = s.id;
    perform internal.series_assign_future(s.id, null, v_me, v_me);
    perform internal.materialize_series(s.id);
    return null;
  end if;
  v_kind := case when s.owner_status = 'accepted' then 'handover' else 'own' end;
  if v_kind = 'own' then
    update public.series_requests set status = 'superseded', responded_at = now()
     where series_id = s.id and status = 'pending' and requested_member_id <> p_member;
    update public.task_series set owner_member_id = p_member, owner_status = 'pending',
           version = version + 1, updated_at = now() where id = s.id;
    update public.tasks set status = 'requested', version = version + 1, updated_at = now()
     where series_id = s.id and status in ('unassigned', 'declined') and assignee_member_id is null and due_at > now();
  end if;
  insert into public.series_requests (household_id, series_id, requested_member_id, requested_by_member_id, kind, message)
  values (s.household_id, s.id, p_member, v_me, v_kind, p_message)
  on conflict (series_id, requested_member_id) where status = 'pending' do update set message = excluded.message
  returning id into v_req;
  perform internal.enqueue(s.household_id, p_member, 'routine_request',
    internal.member_name(v_me) || case when v_kind = 'handover' then ' asked you to take over: '
                                       else ' asked you to be responsible for: ' end || s.title,
    coalesce(p_message, initcap(internal.series_label(s)) || '. Accept once and every day is yours.'),
    p_url => '/routines/' || s.id, p_dedupe => 'routine-req:' || v_req);
  return v_req;
end $$;

create or replace function public.cancel_series_request(p_request uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.series_requests; s public.task_series; v_me uuid;
begin
  select * into r from public.series_requests where id = p_request for update;
  if r.id is null or r.status <> 'pending' then return; end if;
  s := internal.series_for_update(r.series_id);
  v_me := internal.require_member(r.household_id);
  if r.requested_by_member_id is distinct from v_me and not public.is_admin(r.household_id) then
    raise exception 'only the person who asked can withdraw this' using errcode = '42501';
  end if;
  update public.series_requests set status = 'cancelled', responded_at = now() where id = r.id;
  if r.kind = 'own' and s.owner_status = 'pending' and s.owner_member_id = r.requested_member_id then
    update public.task_series set owner_member_id = null, owner_status = 'none',
           version = version + 1, updated_at = now() where id = s.id;
    update public.tasks set status = 'unassigned', version = version + 1, updated_at = now()
     where series_id = s.id and status = 'requested' and assignee_member_id is null and due_at > now();
  end if;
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
  -- rebuild the upcoming days that nobody has started or been handed
  delete from public.tasks
   where series_id = s.id and due_at > now() and status in ('unassigned', 'requested', 'accepted')
     and (assignee_member_id is null or assignee_member_id is not distinct from s.owner_member_id)
     and not help_wanted
     and not exists (select 1 from public.task_comments c where c.task_id = tasks.id)
     and not exists (select 1 from public.attachments a where a.task_id = tasks.id);
  perform internal.materialize_series(s.id);
  perform internal.audit(s.household_id, 'update', 'routine', s.id::text, p_patch);
  return s;
end $$;

create or replace function public.end_series(p_series uuid)
returns public.task_series language plpgsql security definer set search_path = '' as $$
declare s public.task_series; v_me uuid;
begin
  s := internal.series_for_update(p_series);
  v_me := internal.require_member(s.household_id);
  if s.owner_member_id is distinct from v_me and s.created_by_member_id is distinct from v_me
     and not public.is_admin(s.household_id) then
    raise exception 'only the responsible person, the creator or an admin can stop this routine' using errcode = '42501';
  end if;
  update public.series_requests set status = 'cancelled', responded_at = now()
   where series_id = s.id and status = 'pending';
  update public.task_series set active = false,
         ends_on = (now() at time zone internal.household_tz(household_id))::date,
         version = version + 1, updated_at = now() where id = s.id returning * into s;
  update public.task_requests set status = 'cancelled', responded_at = now()
   where status in ('pending', 'question', 'countered')
     and task_id in (select id from public.tasks where series_id = s.id and due_at > now()
                     and status in ('unassigned', 'requested', 'accepted', 'declined'));
  update public.tasks set status = 'cancelled', cancelled_at = now(), help_wanted = false,
         version = version + 1, updated_at = now()
   where series_id = s.id and due_at > now() and status in ('unassigned', 'requested', 'accepted', 'declined');
  perform internal.audit(s.household_id, 'end', 'routine', s.id::text);
  return s;
end $$;

-- ---------------------------------------------------------------- one-day help
-- Ask one person (p_member) or everyone (null) to cover this one day. You stay responsible until
-- someone says yes.
create or replace function public.ask_for_cover(p_task uuid, p_member uuid default null, p_message text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v public.tasks; v_me uuid; v_req uuid; v_when text;
begin
  v := internal.task_for_update(p_task);
  v_me := internal.require_member(v.household_id);
  if v.assignee_member_id is distinct from v_me and not public.is_admin(v.household_id) then
    raise exception 'only the person responsible can ask for help' using errcode = '42501';
  end if;
  if v.status not in ('accepted', 'in_progress', 'overdue') then
    raise exception 'only active tasks can be covered' using errcode = '22023';
  end if;
  v_when := to_char(v.due_at at time zone internal.household_tz(v.household_id), 'FMDy FMHH12:MI AM');
  if p_member is null then
    update public.tasks set help_wanted = true, version = version + 1, updated_at = now()
     where id = p_task returning * into v;
    perform internal.log_task(v, v_me, 'help_requested', jsonb_build_object('message', p_message));
    insert into public.scheduled_notifications (household_id, target_member_id, kind, task_id, fire_at, payload, dedupe_key)
    select v.household_id, m.id, 'help_wanted', v.id, now(),
           jsonb_build_object('title', internal.member_name(v_me) || ' needs help: ' || v.title || ', ' || v_when,
                              'body', coalesce(p_message, 'Tap if you can cover it.'), 'url', '/tasks/' || v.id),
           'help:' || v.id || ':' || m.id || ':' || v.version
    from public.household_members m
    where m.household_id = v.household_id and m.user_id is not null and m.id <> v.assignee_member_id
    on conflict do nothing;
  else
    if not internal.can_take_tasks(p_member, v.household_id) or p_member = v.assignee_member_id then
      raise exception 'choose someone else in your household with a Homebase login' using errcode = '22023';
    end if;
    insert into public.task_requests (household_id, task_id, requested_member_id, requested_by_member_id, kind, message)
    values (v.household_id, p_task, p_member, v_me, 'cover', p_message) returning id into v_req;
    update public.tasks set version = version + 1, updated_at = now() where id = p_task returning * into v;
    perform internal.log_task(v, v_me, 'cover_requested',
      jsonb_build_object('member_id', p_member, 'member', internal.member_name(p_member), 'message', p_message));
    perform internal.enqueue(v.household_id, p_member, 'task_request',
      internal.member_name(v_me) || ' asked you to cover: ' || v.title || ', ' || v_when,
      coalesce(p_message, 'Just this once. Tap to accept or decline.'), v.id, p_dedupe => 'request:' || v_req);
  end if;
end $$;

create or replace function public.cancel_help_request(p_task uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v public.tasks; v_me uuid;
begin
  v := internal.task_for_update(p_task);
  v_me := internal.require_member(v.household_id);
  if v.assignee_member_id is distinct from v_me and not public.is_admin(v.household_id) then
    raise exception 'only the person responsible can do this' using errcode = '42501';
  end if;
  update public.tasks set help_wanted = false, version = version + 1, updated_at = now() where id = p_task returning * into v;
  update public.scheduled_notifications set status = 'cancelled'
   where task_id = p_task and kind = 'help_wanted' and status = 'pending';
  perform internal.log_task(v, v_me, 'help_withdrawn', '{}');
end $$;

-- claim: open tasks (adults), or a day someone asked everyone for help with (anyone with a login)
create or replace function public.claim_task(p_task uuid)
returns public.tasks language plpgsql security definer set search_path = '' as $$
declare v public.tasks; v_me uuid; v_prev uuid; v_cover boolean;
begin
  v := internal.task_for_update(p_task);
  v_me := internal.require_member(v.household_id);
  v_cover := v.help_wanted and v.assignee_member_id is not null;
  if v_cover then
    if v.assignee_member_id = v_me then
      raise exception 'this is already yours' using errcode = '22023';
    end if;
    if not internal.can_take_tasks(v_me, v.household_id) then
      raise exception 'you need your own Homebase login to take tasks' using errcode = '42501';
    end if;
  else
    perform internal.require_adult(v.household_id);
    if v.assignee_member_id is not null and v.status in ('accepted', 'in_progress', 'overdue') then
      raise exception '% already took this task', internal.member_name(v.assignee_member_id)
        using errcode = '22023';
    end if;
  end if;
  if v.status in ('completed', 'cancelled') then
    raise exception 'this task is already %', v.status using errcode = '22023';
  end if;
  v_prev := v.assignee_member_id;
  update public.task_requests set status = case when requested_member_id = v_me
           then 'accepted'::public.request_status else 'superseded'::public.request_status end,
         responded_at = now()
   where task_id = p_task and status in ('pending', 'question', 'countered');
  update public.tasks set status = 'accepted', assignee_member_id = v_me, help_wanted = false,
         version = version + 1, updated_at = now()
   where id = p_task returning * into v;
  update public.scheduled_notifications set status = 'cancelled'
   where task_id = p_task and kind = 'help_wanted' and status = 'pending';
  perform internal.log_task(v, v_me, case when v_cover then 'covered' else 'claimed' end,
    jsonb_build_object('from_member_id', v_prev));
  if v_cover then
    perform internal.enqueue(v.household_id, v_prev, 'task_accepted',
      internal.member_name(v_me) || ' is covering: ' || v.title,
      to_char(v.due_at at time zone internal.household_tz(v.household_id), 'FMDy FMHH12:MI AM') || ' — you''re off the hook for this one.', v.id);
  elsif v.created_by_member_id is not null and v.created_by_member_id <> v_me then
    perform internal.enqueue(v.household_id, v.created_by_member_id, 'task_accepted',
      internal.member_name(v_me) || ' is taking care of: ' || v.title, 'All set.', v.id);
  end if;
  return v;
end $$;

-- recurring tasks that belong to a routine are created ahead by the routine, not on completion
create or replace function internal.spawn_next_occurrence(p_task public.tasks, p_actor uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_task.series_id is not null and exists (select 1 from public.task_series where id = p_task.series_id) then
    perform internal.materialize_series(p_task.series_id);
  end if;
end $$;

create or replace function internal.materialize_all_series()
returns int language plpgsql security definer set search_path = '' as $$
declare s uuid; n int := 0;
begin
  for s in select id from public.task_series where active loop
    n := n + internal.materialize_series(s);
  end loop;
  -- routines whose end date has passed stop
  update public.task_series set active = false
   where active and ends_on is not null
     and ends_on < (now() at time zone internal.household_tz(household_id))::date;
  return n;
end $$;

create or replace function internal.run_minutely()
returns void language plpgsql security definer set search_path = '' as $$
begin
  if extract(minute from now())::int = 5 then perform internal.materialize_all_series(); end if;
  perform internal.mark_overdue();
  perform internal.enqueue_briefings();
  perform internal.process_due_notifications(500);
  perform internal.kick_push_sender();
end $$;

-- ---------------------------------------------------------------- existing functions, updated for routines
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
    if v.assignee_member_id is not null and r.kind not in ('transfer', 'cover')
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
    update public.tasks set status = 'accepted', assignee_member_id = v_me, help_wanted = false,
                            version = version + 1, updated_at = now()
     where id = r.task_id returning * into v;
    perform internal.log_task(v, v_me, case r.kind when 'transfer' then 'transfer_accepted' when 'cover' then 'covered' else 'accepted' end,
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
    if r.kind not in ('transfer', 'cover') and not exists (
        select 1 from public.task_requests where task_id = r.task_id
        and status in ('pending', 'question', 'countered')) then
      update public.tasks set status = case when assignee_member_id is null
                                            then 'declined'::public.task_status else status end,
                              version = version + 1, updated_at = now()
       where id = r.task_id returning * into v;
    end if;
    perform internal.log_task(v, v_me, case r.kind when 'transfer' then 'transfer_declined' when 'cover' then 'cover_declined' else 'declined' end,
      jsonb_build_object('message', p_message));
    if r.requested_by_member_id is not null then
      perform internal.enqueue(v.household_id, r.requested_by_member_id, 'task_declined',
        internal.member_name(v_me) || ' can''t do: ' || v.title,
        coalesce(p_message, case when r.kind = 'cover' then 'It''s still yours. Ask someone else or ask everyone.' else 'Ask someone else or make it an open task.' end), v.id);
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
declare v_me uuid; v_task public.tasks; v_series uuid;
begin
  v_me := internal.require_member(p_household);
  if p_mode not in ('open', 'request', 'self') then
    raise exception 'unknown assignment mode' using errcode = '22023';
  end if;
  if p_recurrence is not null then
    v_series := public.create_routine(p_household, p_title, p_due_at, p_recurrence,
      case p_mode when 'self' then v_me when 'request' then p_member end, p_duration_min, p_kind,
      p_description, p_location, p_related_member, p_related_pet, p_priority, p_notes, p_checklist,
      p_reminder_minutes, p_message);
    return (select id from public.tasks where series_id = v_series order by due_at limit 1);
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

create or replace function public.create_demo_household(p_timezone text default 'America/Los_Angeles')
returns uuid language plpgsql security definer set search_path = '' as $$
declare h uuid; me uuid; partner uuid; k1 uuid; k2 uuid; k3 uuid; dog uuid; d date; tz text;
        t uuid; nm text;
begin
  if auth.uid() is null then raise exception 'not signed in' using errcode = '28000'; end if;
  tz := case when internal.is_valid_timezone(p_timezone) then p_timezone else 'America/Los_Angeles' end;
  select coalesce(display_name, 'You') into nm from public.profiles where id = auth.uid();
  h := public.create_household('Demo Family (sample data)', tz, coalesce(nm, 'You'), '#F59E0B');
  update public.households set is_demo = true where id = h;
  me := public.my_member_id(h);
  d := (now() at time zone tz)::date;

  insert into public.household_members (household_id, kind, role, display_name, color)
  values (h, 'adult', 'adult', 'Alex (demo)', '#3B82F6') returning id into partner;
  insert into public.household_members (household_id, kind, role, display_name, color, school, grade, dismissal_time)
  values (h, 'child', 'child', 'Mia (demo)', '#EC4899', 'Maple Elementary', '4th', '15:00') returning id into k1;
  insert into public.household_members (household_id, kind, role, display_name, color, school, grade, dismissal_time)
  values (h, 'child', 'child', 'Leo (demo)', '#10B981', 'Maple Elementary', '2nd', '15:00') returning id into k2;
  insert into public.household_members (household_id, kind, role, display_name, color, school, grade, dismissal_time)
  values (h, 'child', 'child', 'Ava (demo)', '#8B5CF6', 'Cedar Middle School', '7th', '15:30') returning id into k3;
  insert into public.pets (household_id, name, breed, feeding_notes)
  values (h, 'Biscuit (demo)', 'Corgi', '1 cup kibble at 7 AM and 6 PM') returning id into dog;

  insert into public.recurring_schedules (household_id, member_id, title, days_of_week, start_time, end_time, state, effective_from)
  values (h, me, 'Work', '{1,2,3,4,5}', '09:00', '13:00', 'unavailable', d - 14),
         (h, partner, 'Work', '{1,2,3,4,5}', '08:00', '16:30', 'unavailable', d - 14),
         (h, partner, 'Gym', '{1,3}', '17:00', '18:00', 'busy', d - 14),
         (h, k1, 'School', '{1,2,3,4,5}', '08:00', '15:00', 'unavailable', d - 14),
         (h, k2, 'School', '{1,2,3,4,5}', '08:00', '15:00', 'unavailable', d - 14),
         (h, k3, 'School', '{1,2,3,4,5}', '08:15', '15:30', 'unavailable', d - 14),
         (h, k3, 'Soccer practice', '{2,4}', '16:00', '17:30', 'unavailable', d - 14);

  insert into public.calendar_events (household_id, owner_member_id, related_member_id, title, event_type,
                                      starts_at, ends_at, location, source)
  values (h, null, k2, 'Leo dentist (demo)', 'appointment',
          (d + 1 + time '14:00') at time zone tz, (d + 1 + time '15:00') at time zone tz, 'Bright Smiles Dental', 'demo'),
         (h, null, k1, 'Mia piano recital (demo)', 'event',
          (d + 3 + time '18:00') at time zone tz, (d + 3 + time '19:30') at time zone tz, 'Community Hall', 'demo'),
         (h, null, null, 'Family dinner at Grandma''s (demo)', 'event',
          (d + 5 + time '17:30') at time zone tz, (d + 5 + time '20:00') at time zone tz, null, 'demo');

  t := public.create_task(h, 'Pick up Mia & Leo from school (demo)', (d + time '15:00') at time zone tz, 30,
                          'pickup', null, 'Maple Elementary', k1, null, 'high');
  t := public.create_task(h, 'Pick up Ava from soccer (demo)', (d + 1 + time '17:30') at time zone tz, 20,
                          'pickup', null, 'Cedar Middle field', k3, null, 'normal', p_mode => 'self');
  t := public.create_task(h, 'Buy groceries (demo)', (d + time '18:00') at time zone tz, 45, 'errand',
                          'Milk, eggs, apples, dog treats', 'Trader Joe''s', null, null, 'normal',
                          p_checklist => '[{"text":"Milk","done":false},{"text":"Eggs","done":false},{"text":"Apples","done":false},{"text":"Dog treats","done":false}]',
                          p_mode => 'request', p_member => partner, p_message => 'Can you grab these on the way home?');
  t := public.create_routine(h, 'Take out recycling (demo)', (d + 2 + time '19:00') at time zone tz,
                             ('{"freq":"weekly","days":[' || extract(dow from d + 2)::int || ']}')::jsonb,
                             me, 10, 'chore');
  t := public.create_routine(h, 'Morning walk for Biscuit (demo)', (d + 1 + time '07:00') at time zone tz,
                             '{"freq":"weekly","days":[1,2,3,4,5]}'::jsonb, me, 20, 'dog_care',
                             p_related_pet => dog);

  insert into public.dog_care_logs (household_id, pet_id, care_type, potty_result, done_by_member_id, occurred_at, created_by)
  values (h, dog, 'potty', 'both', me, now() - interval '2 hours', auth.uid()),
         (h, dog, 'feed', null, partner, now() - interval '5 hours', auth.uid()),
         (h, dog, 'walk', null, me, now() - interval '2 hours', auth.uid());
  return h;
end $$;

-- kids can get their own login by claiming their child profile
alter table public.invitations drop constraint invitations_role_check;
alter table public.invitations add constraint invitations_role_check check (role in ('admin', 'adult', 'child'));
create or replace function public.create_invitation(
  p_household uuid, p_role public.member_role default 'adult', p_invited_name text default null,
  p_member uuid default null, p_valid_days int default 7)
returns text language plpgsql security definer set search_path = '' as $$
declare v_token text;
begin
  perform internal.require_admin(p_household);
  if p_role not in ('admin', 'adult', 'child') then
    raise exception 'unknown role' using errcode = '22023';
  end if;
  if p_role = 'child' and p_member is null then
    raise exception 'choose which child this login is for' using errcode = '22023';
  end if;
  if p_valid_days not between 1 and 30 then
    raise exception 'invitations can last 1 to 30 days' using errcode = '22023';
  end if;
  if p_member is not null and not exists (
      select 1 from public.household_members
      where id = p_member and household_id = p_household and user_id is null
        and kind = case when p_role = 'child' then 'child'::public.member_kind else 'adult'::public.member_kind end) then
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

create or replace function internal.guard_member_update()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then return new; end if; -- service role / migrations
  if new.household_id <> old.household_id then
    raise exception 'household cannot change';
  end if;
  if (new.role, new.kind, new.user_id) is distinct from (old.role, old.kind, old.user_id)
     and not public.is_admin(old.household_id)
     -- accept_invitation linking the invited profile to the person accepting
     and not (current_setting('homebase.claim_member', true) = old.id::text
              and old.user_id is null and new.user_id = auth.uid() and new.kind = old.kind) then
    raise exception 'only an administrator can change roles';
  end if;
  if old.role = 'admin' and new.role <> 'admin' and not exists (
      select 1 from public.household_members
      where household_id = old.household_id and role = 'admin' and id <> old.id) then
    raise exception 'a household needs at least one administrator';
  end if;
  return new;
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
    perform set_config('homebase.claim_member', v.member_id::text, true);
    update public.household_members
       set user_id = auth.uid(), role = v.role,
           display_name = coalesce(nullif(trim(p_display_name), ''), display_name)
     where id = v.member_id and user_id is null
     returning id into v_member;
    perform set_config('homebase.claim_member', '', true);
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

-- materialize the backfilled routines now
select internal.materialize_all_series();

-- ---------------------------------------------------------------- realtime + grants
do $$
declare t text;
begin
  foreach t in array array['task_series', 'series_requests'] loop
    if not exists (select 1 from pg_publication_tables
                   where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated, service_role;
revoke execute on all functions in schema internal from public, anon, authenticated;
grant execute on function internal.is_valid_timezone(text), internal.member_household(uuid)
  to authenticated;
grant execute on function internal.safe_uuid(text) to authenticated;
grant execute on all functions in schema internal to service_role;
