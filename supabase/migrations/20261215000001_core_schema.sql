-- Homebase core schema: households, members, calendar, availability, tasks, dog care,
-- notifications. All timestamps are timestamptz (UTC); households.timezone drives display.

create extension if not exists pgcrypto with schema extensions;

create schema if not exists internal;
revoke all on schema internal from public, anon, authenticated;

-- ---------------------------------------------------------------- enums
create type public.member_kind as enum ('adult', 'child');
create type public.member_role as enum ('admin', 'adult', 'child');
create type public.availability_state as enum ('available', 'busy', 'unavailable');
create type public.task_status as enum
  ('unassigned', 'requested', 'accepted', 'in_progress', 'completed', 'declined', 'overdue', 'cancelled');
create type public.task_priority as enum ('low', 'normal', 'high', 'urgent');
create type public.task_kind as enum
  ('general', 'pickup', 'dropoff', 'errand', 'appointment', 'chore', 'dog_potty', 'dog_care');
create type public.request_status as enum
  ('pending', 'accepted', 'declined', 'question', 'countered', 'superseded', 'cancelled');
create type public.care_type as enum
  ('potty', 'walk', 'feed', 'water', 'medication', 'grooming', 'custom');
create type public.potty_result as enum ('pee', 'poop', 'both', 'none');
create type public.notification_status as enum ('pending', 'sent', 'cancelled', 'failed', 'skipped');

-- ---------------------------------------------------------------- helpers
create or replace function internal.is_valid_timezone(tz text)
returns boolean language sql immutable as $$
  select exists (select 1 from pg_catalog.pg_timezone_names where name = tz)
$$;

create or replace function internal.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- ---------------------------------------------------------------- households
create table public.households (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 80),
  timezone text not null default 'America/Los_Angeles',
  potty_interval_min int not null default 180 check (potty_interval_min between 30 and 720),
  potty_retry_min int not null default 45 check (potty_retry_min between 5 and 240),
  -- minutes before a task's due time at which "nobody has accepted" escalations fire
  escalation_offsets int[] not null default '{240,120,60,30}',
  overload_threshold int not null default 4 check (overload_threshold between 1 and 20),
  is_demo boolean not null default false,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint households_timezone_valid check (internal.is_valid_timezone(timezone)),
  constraint households_offsets_valid check (
    cardinality(escalation_offsets) between 0 and 8
    and 0 < all (escalation_offsets) and 10080 >= all (escalation_offsets))
);
create trigger households_touch before update on public.households
  for each row execute function internal.touch_updated_at();

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text check (char_length(display_name) <= 60),
  avatar_url text,
  created_at timestamptz not null default now()
);

create table public.household_members (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  -- null for children and for adults who have not joined yet (placeholders)
  user_id uuid references auth.users (id) on delete set null,
  kind public.member_kind not null,
  role public.member_role not null,
  display_name text not null check (char_length(display_name) between 1 and 60),
  color text not null default '#F59E0B' check (color ~ '^#[0-9A-Fa-f]{6}$'),
  avatar_url text,
  school text,
  grade text,
  dismissal_time time,
  notes text check (char_length(notes) <= 2000),
  -- false: others see only free/busy for this member's events marked private
  share_calendar_details boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (household_id, user_id),
  constraint member_role_matches_kind check ((kind = 'child') = (role = 'child'))
);
create index household_members_user_idx on public.household_members (user_id);
create trigger household_members_touch before update on public.household_members
  for each row execute function internal.touch_updated_at();

create table public.pets (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  species text not null default 'dog',
  breed text,
  birthday date,
  weight_kg numeric(5,2),
  vet_info text,
  feeding_notes text,
  medication_notes text,
  notes text check (char_length(notes) <= 4000),
  photo_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index pets_household_idx on public.pets (household_id);
create trigger pets_touch before update on public.pets
  for each row execute function internal.touch_updated_at();

create table public.invitations (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  token_hash text not null unique,
  role public.member_role not null check (role in ('admin', 'adult')),
  -- optional: the placeholder member this invite lets someone claim
  member_id uuid references public.household_members (id) on delete cascade,
  invited_name text check (char_length(invited_name) <= 60),
  created_by uuid references auth.users (id) on delete set null,
  expires_at timestamptz not null default now() + interval '7 days',
  revoked_at timestamptz,
  accepted_at timestamptz,
  accepted_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index invitations_household_idx on public.invitations (household_id);

-- ---------------------------------------------------------------- schedules & availability
-- Weekly recurring schedule. Rows are never edited in place: a change closes the old
-- row (effective_to) and inserts a replacement, so past weeks keep their history.
create table public.recurring_schedules (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  member_id uuid not null references public.household_members (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 120),
  days_of_week smallint[] not null check (
    cardinality(days_of_week) between 1 and 7 and 0 <= all (days_of_week) and 6 >= all (days_of_week)),
  start_time time not null,
  end_time time not null,
  state public.availability_state not null default 'unavailable',
  location text,
  effective_from date not null default current_date,
  effective_to date, -- exclusive
  replaces_id uuid references public.recurring_schedules (id) on delete set null,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint recurring_time_order check (end_time <> start_time),
  constraint recurring_effective_order check (effective_to is null or effective_to >= effective_from)
);
create index recurring_schedules_member_idx on public.recurring_schedules (member_id, effective_from);
create index recurring_schedules_household_idx on public.recurring_schedules (household_id);

-- Skip one occurrence of a recurring schedule on a given local date.
create table public.schedule_exceptions (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  schedule_id uuid not null references public.recurring_schedules (id) on delete cascade,
  on_date date not null,
  note text,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (schedule_id, on_date)
);

-- One-off blocks. state='available' acts as a temporary override that cancels recurring
-- schedule conflicts inside its window without touching the weekly schedule.
create table public.availability_blocks (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  member_id uuid not null references public.household_members (id) on delete cascade,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  state public.availability_state not null default 'unavailable',
  note text check (char_length(note) <= 500),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint availability_block_order check (ends_at > starts_at)
);
create index availability_blocks_member_time_idx on public.availability_blocks (member_id, starts_at, ends_at);
create index availability_blocks_household_idx on public.availability_blocks (household_id, starts_at);

create table public.calendar_events (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  -- null = family-wide event
  owner_member_id uuid references public.household_members (id) on delete cascade,
  related_member_id uuid references public.household_members (id) on delete set null,
  title text not null check (char_length(title) between 1 and 200),
  description text check (char_length(description) <= 4000),
  event_type text not null default 'event'
    check (event_type in ('event', 'school', 'pickup', 'appointment', 'activity', 'errand', 'holiday', 'other')),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  all_day boolean not null default false,
  location text,
  -- 'household': everyone sees details. 'private': only the owner sees details; others get busy time.
  visibility text not null default 'household' check (visibility in ('household', 'private')),
  blocks_availability boolean not null default true,
  source text not null default 'homebase' check (source in ('homebase', 'google', 'ai', 'demo')),
  external_id text,
  external_calendar_id text,
  version int not null default 1,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint calendar_event_order check (ends_at >= starts_at)
);
create index calendar_events_household_time_idx on public.calendar_events (household_id, starts_at);
create index calendar_events_owner_time_idx on public.calendar_events (owner_member_id, starts_at);
create unique index calendar_events_external_uidx
  on public.calendar_events (household_id, source, external_calendar_id, external_id)
  where external_id is not null;
create or replace function internal.bump_version()
returns trigger language plpgsql as $$
begin
  new.version := old.version + 1;
  new.updated_at := now();
  return new;
end $$;
create trigger calendar_events_version before update on public.calendar_events
  for each row execute function internal.bump_version();

-- ---------------------------------------------------------------- tasks
create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  description text check (char_length(description) <= 4000),
  kind public.task_kind not null default 'general',
  due_at timestamptz,
  duration_min int not null default 30 check (duration_min between 1 and 1440),
  location text check (char_length(location) <= 300),
  related_member_id uuid references public.household_members (id) on delete set null,
  related_pet_id uuid references public.pets (id) on delete set null,
  priority public.task_priority not null default 'normal',
  status public.task_status not null default 'unassigned',
  assignee_member_id uuid references public.household_members (id) on delete set null,
  created_by_member_id uuid references public.household_members (id) on delete set null,
  notes text check (char_length(notes) <= 4000),
  checklist jsonb not null default '[]'::jsonb check (jsonb_typeof(checklist) = 'array'),
  reminder_minutes int[] not null default '{5}',
  -- {"freq":"daily"|"weekly","interval":1,"days":[0-6]}
  recurrence jsonb check (recurrence is null or recurrence ? 'freq'),
  series_id uuid,
  version int not null default 1,
  started_at timestamptz,
  completed_at timestamptz,
  completed_by_member_id uuid references public.household_members (id) on delete set null,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint task_assignee_status check (
    status not in ('accepted', 'in_progress') or assignee_member_id is not null)
);
create index tasks_household_due_idx on public.tasks (household_id, due_at);
create index tasks_household_status_idx on public.tasks (household_id, status);
create index tasks_assignee_idx on public.tasks (assignee_member_id, due_at);
create index tasks_pet_idx on public.tasks (related_pet_id) where related_pet_id is not null;

create table public.task_requests (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  task_id uuid not null references public.tasks (id) on delete cascade,
  requested_member_id uuid not null references public.household_members (id) on delete cascade,
  requested_by_member_id uuid references public.household_members (id) on delete set null,
  kind text not null default 'request' check (kind in ('request', 'transfer')),
  status public.request_status not null default 'pending',
  message text check (char_length(message) <= 1000),
  response_message text check (char_length(response_message) <= 1000),
  suggested_due_at timestamptz,
  created_at timestamptz not null default now(),
  responded_at timestamptz
);
create index task_requests_task_idx on public.task_requests (task_id);
create index task_requests_member_idx on public.task_requests (requested_member_id, status);
-- at most one open (pending/question/countered) request per task per member
create unique index task_requests_open_uidx on public.task_requests (task_id, requested_member_id)
  where status in ('pending', 'question', 'countered');

create table public.task_activity (
  id bigint generated always as identity primary key,
  household_id uuid not null references public.households (id) on delete cascade,
  task_id uuid not null references public.tasks (id) on delete cascade,
  actor_member_id uuid references public.household_members (id) on delete set null,
  action text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index task_activity_task_idx on public.task_activity (task_id, created_at);
create index task_activity_household_idx on public.task_activity (household_id, created_at desc);

create table public.task_comments (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  task_id uuid not null references public.tasks (id) on delete cascade,
  author_member_id uuid references public.household_members (id) on delete set null,
  body text not null check (char_length(body) between 1 and 4000),
  created_at timestamptz not null default now()
);
create index task_comments_task_idx on public.task_comments (task_id, created_at);

create table public.attachments (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  task_id uuid references public.tasks (id) on delete cascade,
  storage_path text not null unique,
  file_name text not null check (char_length(file_name) <= 255),
  mime_type text,
  size_bytes bigint check (size_bytes between 0 and 10485760),
  uploaded_by_member_id uuid references public.household_members (id) on delete set null,
  created_at timestamptz not null default now()
);
create index attachments_task_idx on public.attachments (task_id);

-- ---------------------------------------------------------------- dog care
create table public.dog_care_logs (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  pet_id uuid not null references public.pets (id) on delete cascade,
  care_type public.care_type not null,
  potty_result public.potty_result,
  success boolean not null default true,
  custom_label text check (char_length(custom_label) <= 60),
  done_by_member_id uuid references public.household_members (id) on delete set null,
  occurred_at timestamptz not null default now(),
  notes text check (char_length(notes) <= 1000),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint potty_needs_result check ((care_type = 'potty') = (potty_result is not null))
);
create index dog_care_logs_pet_time_idx on public.dog_care_logs (pet_id, occurred_at desc);
create index dog_care_logs_potty_idx on public.dog_care_logs (pet_id, occurred_at desc)
  where care_type = 'potty';

create or replace function internal.dog_log_success()
returns trigger language plpgsql as $$
begin
  if new.care_type = 'potty' then
    new.success := new.potty_result <> 'none';
  end if;
  return new;
end $$;
create trigger dog_care_logs_success before insert or update on public.dog_care_logs
  for each row execute function internal.dog_log_success();

-- ---------------------------------------------------------------- notifications
create table public.notification_preferences (
  member_id uuid primary key references public.household_members (id) on delete cascade,
  household_id uuid not null references public.households (id) on delete cascade,
  push_enabled boolean not null default true,
  quiet_start time default '22:00',
  quiet_end time default '07:00',
  morning_enabled boolean not null default true,
  morning_time time not null default '07:00',
  evening_enabled boolean not null default true,
  evening_time time not null default '20:00',
  task_reminders boolean not null default true,
  dog_reminders boolean not null default true,
  escalations boolean not null default true,
  updated_at timestamptz not null default now()
);
create trigger notification_preferences_touch before update on public.notification_preferences
  for each row execute function internal.touch_updated_at();

create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  member_id uuid not null references public.household_members (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text,
  failed_count int not null default 0,
  last_success_at timestamptz,
  created_at timestamptz not null default now()
);
create index push_subscriptions_member_idx on public.push_subscriptions (member_id);

-- Every reminder the system intends to send. Background jobs read this table; no AI involved.
create table public.scheduled_notifications (
  id bigint generated always as identity primary key,
  household_id uuid not null references public.households (id) on delete cascade,
  -- null: recipients are resolved when it fires (e.g. escalations go to whoever is relevant then)
  target_member_id uuid references public.household_members (id) on delete cascade,
  kind text not null,
  task_id uuid references public.tasks (id) on delete cascade,
  pet_id uuid references public.pets (id) on delete cascade,
  fire_at timestamptz not null,
  payload jsonb not null default '{}'::jsonb,
  status public.notification_status not null default 'pending',
  attempts int not null default 0,
  last_attempt_at timestamptz,
  delivered_at timestamptz,
  error text,
  dedupe_key text not null unique,
  created_at timestamptz not null default now()
);
create index scheduled_notifications_due_idx on public.scheduled_notifications (fire_at)
  where status = 'pending';
create index scheduled_notifications_task_idx on public.scheduled_notifications (task_id)
  where task_id is not null;
create index scheduled_notifications_pet_idx on public.scheduled_notifications (pet_id)
  where pet_id is not null;

-- Delivered notifications (in-app inbox + history). One row per recipient.
create table public.notifications (
  id bigint generated always as identity primary key,
  household_id uuid not null references public.households (id) on delete cascade,
  member_id uuid not null references public.household_members (id) on delete cascade,
  scheduled_id bigint references public.scheduled_notifications (id) on delete set null,
  kind text not null,
  title text not null,
  body text,
  url text,
  task_id uuid references public.tasks (id) on delete cascade,
  pet_id uuid references public.pets (id) on delete cascade,
  -- pending: waiting for the push sender. quiet: inside quiet hours, in-app only.
  push_status text not null default 'pending'
    check (push_status in ('pending', 'sent', 'failed', 'quiet', 'disabled', 'no_subscription')),
  push_attempts int not null default 0,
  read_at timestamptz,
  created_at timestamptz not null default now(),
  unique (scheduled_id, member_id)
);
create index notifications_member_idx on public.notifications (member_id, created_at desc);
create index notifications_push_pending_idx on public.notifications (created_at)
  where push_status = 'pending';

create table public.audit_log (
  id bigint generated always as identity primary key,
  household_id uuid references public.households (id) on delete cascade,
  actor_user_id uuid,
  action text not null,
  entity text not null,
  entity_id text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index audit_log_household_idx on public.audit_log (household_id, created_at desc);

-- ---------------------------------------------------------------- membership helpers
create or replace function public.is_member(p_household uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.household_members m
    where m.household_id = p_household and m.user_id = auth.uid())
$$;

create or replace function public.is_adult(p_household uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.household_members m
    where m.household_id = p_household and m.user_id = auth.uid() and m.kind = 'adult')
$$;

create or replace function public.is_admin(p_household uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.household_members m
    where m.household_id = p_household and m.user_id = auth.uid() and m.role = 'admin')
$$;

create or replace function public.my_member_id(p_household uuid)
returns uuid language sql stable security definer set search_path = '' as $$
  select m.id from public.household_members m
  where m.household_id = p_household and m.user_id = auth.uid()
$$;

-- Can the caller manage this member's schedule? Themselves, any child (if adult), or admin.
create or replace function public.can_manage_member(p_member uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.household_members target
    join public.household_members me
      on me.household_id = target.household_id and me.user_id = auth.uid()
    where target.id = p_member
      and (target.id = me.id
           or me.role = 'admin'
           or (target.kind = 'child' and me.kind = 'adult')
           or (target.user_id is null and me.kind = 'adult')))
$$;

create or replace function internal.member_household(p_member uuid)
returns uuid language sql stable security definer set search_path = '' as $$
  select household_id from public.household_members where id = p_member
$$;

-- ---------------------------------------------------------------- RLS
alter table public.households enable row level security;
alter table public.profiles enable row level security;
alter table public.household_members enable row level security;
alter table public.pets enable row level security;
alter table public.invitations enable row level security;
alter table public.recurring_schedules enable row level security;
alter table public.schedule_exceptions enable row level security;
alter table public.availability_blocks enable row level security;
alter table public.calendar_events enable row level security;
alter table public.tasks enable row level security;
alter table public.task_requests enable row level security;
alter table public.task_activity enable row level security;
alter table public.task_comments enable row level security;
alter table public.attachments enable row level security;
alter table public.dog_care_logs enable row level security;
alter table public.notification_preferences enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.scheduled_notifications enable row level security;
alter table public.notifications enable row level security;
alter table public.audit_log enable row level security;

-- households: read if member, update if admin. Created/deleted through RPCs.
create policy households_select on public.households for select to authenticated
  using (public.is_member(id));
create policy households_update on public.households for update to authenticated
  using (public.is_admin(id)) with check (public.is_admin(id));

-- profiles: self, plus people you share a household with
create policy profiles_select on public.profiles for select to authenticated
  using (id = auth.uid() or exists (
    select 1 from public.household_members a
    join public.household_members b on a.household_id = b.household_id
    where a.user_id = auth.uid() and b.user_id = profiles.id));
create policy profiles_insert on public.profiles for insert to authenticated
  with check (id = auth.uid());
create policy profiles_update on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- members
create policy members_select on public.household_members for select to authenticated
  using (public.is_member(household_id));
create policy members_insert on public.household_members for insert to authenticated
  with check (
    user_id is null and (
      public.is_admin(household_id) or (kind = 'child' and public.is_adult(household_id))));
create policy members_update on public.household_members for update to authenticated
  using (public.can_manage_member(id)) with check (public.can_manage_member(id));
create policy members_delete on public.household_members for delete to authenticated
  using (public.is_admin(household_id) and user_id is distinct from auth.uid());

-- Guard privileged member columns: only admins may change role/kind/user link.
create or replace function internal.guard_member_update()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then return new; end if; -- service role / migrations
  if new.household_id <> old.household_id then
    raise exception 'household cannot change';
  end if;
  if (new.role, new.kind, new.user_id) is distinct from (old.role, old.kind, old.user_id)
     and not public.is_admin(old.household_id) then
    raise exception 'only an administrator can change roles';
  end if;
  if old.role = 'admin' and new.role <> 'admin' and not exists (
      select 1 from public.household_members
      where household_id = old.household_id and role = 'admin' and id <> old.id) then
    raise exception 'a household needs at least one administrator';
  end if;
  return new;
end $$;
create trigger household_members_guard before update on public.household_members
  for each row execute function internal.guard_member_update();

-- pets: adults manage
create policy pets_select on public.pets for select to authenticated
  using (public.is_member(household_id));
create policy pets_insert on public.pets for insert to authenticated
  with check (public.is_adult(household_id));
create policy pets_update on public.pets for update to authenticated
  using (public.is_adult(household_id)) with check (public.is_adult(household_id));
create policy pets_delete on public.pets for delete to authenticated
  using (public.is_admin(household_id));

-- invitations: admins see/revoke; created/accepted through RPCs
create policy invitations_select on public.invitations for select to authenticated
  using (public.is_admin(household_id));
create policy invitations_update on public.invitations for update to authenticated
  using (public.is_admin(household_id)) with check (public.is_admin(household_id));

-- recurring schedules: no in-place updates (history), edits go through RPC
create policy recurring_select on public.recurring_schedules for select to authenticated
  using (public.is_member(household_id));
create policy recurring_insert on public.recurring_schedules for insert to authenticated
  with check (public.can_manage_member(member_id)
              and household_id = internal.member_household(member_id));

create policy exceptions_select on public.schedule_exceptions for select to authenticated
  using (public.is_member(household_id));
create policy exceptions_insert on public.schedule_exceptions for insert to authenticated
  with check (exists (select 1 from public.recurring_schedules s
                      where s.id = schedule_id and s.household_id = schedule_exceptions.household_id
                        and public.can_manage_member(s.member_id)));
create policy exceptions_delete on public.schedule_exceptions for delete to authenticated
  using (exists (select 1 from public.recurring_schedules s
                 where s.id = schedule_id and public.can_manage_member(s.member_id)));

create policy blocks_select on public.availability_blocks for select to authenticated
  using (public.is_member(household_id));
create policy blocks_insert on public.availability_blocks for insert to authenticated
  with check (public.can_manage_member(member_id)
              and household_id = internal.member_household(member_id));
create policy blocks_update on public.availability_blocks for update to authenticated
  using (public.can_manage_member(member_id))
  with check (public.can_manage_member(member_id)
              and household_id = internal.member_household(member_id));
create policy blocks_delete on public.availability_blocks for delete to authenticated
  using (public.can_manage_member(member_id));

-- calendar: private events are visible in detail only to their owner
create policy events_select on public.calendar_events for select to authenticated
  using (public.is_member(household_id) and (
    visibility = 'household'
    or owner_member_id = public.my_member_id(household_id)));
create policy events_insert on public.calendar_events for insert to authenticated
  with check (public.is_member(household_id) and (
    owner_member_id is null
    or (public.can_manage_member(owner_member_id)
        and household_id = internal.member_household(owner_member_id))));
create policy events_update on public.calendar_events for update to authenticated
  using (public.is_member(household_id) and (
    owner_member_id is null or public.can_manage_member(owner_member_id)))
  with check (public.is_member(household_id) and (
    owner_member_id is null
    or (public.can_manage_member(owner_member_id)
        and household_id = internal.member_household(owner_member_id))));
create policy events_delete on public.calendar_events for delete to authenticated
  using (public.is_member(household_id) and (
    owner_member_id is null or public.can_manage_member(owner_member_id)));

-- tasks & requests & activity: read for members; all writes go through RPCs
create policy tasks_select on public.tasks for select to authenticated
  using (public.is_member(household_id));
create policy task_requests_select on public.task_requests for select to authenticated
  using (public.is_member(household_id));
create policy task_activity_select on public.task_activity for select to authenticated
  using (public.is_member(household_id));

create policy task_comments_select on public.task_comments for select to authenticated
  using (public.is_member(household_id));
create policy task_comments_insert on public.task_comments for insert to authenticated
  with check (public.is_member(household_id)
              and author_member_id = public.my_member_id(household_id)
              and exists (select 1 from public.tasks t
                          where t.id = task_id and t.household_id = task_comments.household_id));
create policy task_comments_delete on public.task_comments for delete to authenticated
  using (author_member_id = public.my_member_id(household_id));

create policy attachments_select on public.attachments for select to authenticated
  using (public.is_member(household_id));
create policy attachments_insert on public.attachments for insert to authenticated
  with check (public.is_member(household_id)
              and uploaded_by_member_id = public.my_member_id(household_id)
              and split_part(storage_path, '/', 1) = household_id::text);
create policy attachments_delete on public.attachments for delete to authenticated
  using (public.is_member(household_id)
         and (uploaded_by_member_id = public.my_member_id(household_id)
              or public.is_admin(household_id)));

create policy dog_logs_select on public.dog_care_logs for select to authenticated
  using (public.is_member(household_id));
create policy dog_logs_delete on public.dog_care_logs for delete to authenticated
  using (public.is_member(household_id)
         and (created_by = auth.uid() or public.is_admin(household_id)));

create policy prefs_select on public.notification_preferences for select to authenticated
  using (public.is_member(household_id));
create policy prefs_insert on public.notification_preferences for insert to authenticated
  with check (member_id = public.my_member_id(household_id));
create policy prefs_update on public.notification_preferences for update to authenticated
  using (member_id = public.my_member_id(household_id))
  with check (member_id = public.my_member_id(household_id));

create policy push_select on public.push_subscriptions for select to authenticated
  using (user_id = auth.uid());
create policy push_insert on public.push_subscriptions for insert to authenticated
  with check (user_id = auth.uid() and member_id = public.my_member_id(household_id));
create policy push_delete on public.push_subscriptions for delete to authenticated
  using (user_id = auth.uid());

-- scheduled reminders: members may look (transparency); only the backend writes
create policy scheduled_select on public.scheduled_notifications for select to authenticated
  using (public.is_member(household_id));

create policy notifications_select on public.notifications for select to authenticated
  using (member_id = public.my_member_id(household_id));
create policy notifications_update on public.notifications for update to authenticated
  using (member_id = public.my_member_id(household_id))
  with check (member_id = public.my_member_id(household_id));

create policy audit_select on public.audit_log for select to authenticated
  using (public.is_admin(household_id));

-- ---------------------------------------------------------------- profiles from auth
create or replace function internal.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'display_name', split_part(new.email, '@', 1)))
  on conflict (id) do nothing;
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function internal.handle_new_user();

-- Defaults: anon gets nothing.
revoke all on all tables in schema public from anon;
revoke execute on all functions in schema public from anon, public;
grant execute on function public.is_member(uuid), public.is_adult(uuid), public.is_admin(uuid),
  public.my_member_id(uuid), public.can_manage_member(uuid) to authenticated;

-- RLS policies and check constraints call a few internal helpers as the end user.
-- The internal schema is not exposed through the Data API.
grant usage on schema internal to authenticated, service_role;
revoke execute on all functions in schema internal from public;
grant execute on function internal.is_valid_timezone(text), internal.member_household(uuid)
  to authenticated, service_role;
