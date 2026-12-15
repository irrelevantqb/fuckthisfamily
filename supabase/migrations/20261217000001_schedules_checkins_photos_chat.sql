-- Weekly schedules (overnight shifts), "Did you finish?" check-ins with one-tap actions,
-- profile photos for people and pets, and family / 1-on-1 chat.
-- Additive only: nothing here deletes or rewrites existing rows.

-- ================================================================ schedules
-- Overnight shifts (e.g. 22:00–06:00) are stored with end_time < start_time.
-- public.schedule_occurrences already ends those on the next day, so no schema change is needed.

-- ================================================================ check-ins
alter table public.notification_preferences add column if not exists chat boolean not null default true;

-- When an accepted task's time is up, the app already marks it overdue. For a task someone owns,
-- that moment now asks them "Did you finish?" (done / not yet / need help) instead of a plain
-- "Overdue" ping. Tasks nobody took still get the overdue notice.
create or replace function internal.mark_overdue()
returns int language plpgsql security definer set search_path = '' as $$
declare t public.tasks; n int := 0;
begin
  for t in update public.tasks set status = 'overdue', version = version + 1, updated_at = now()
           where due_at is not null and (
             (status in ('accepted', 'in_progress') and due_at + make_interval(mins => duration_min) < now())
             or (status in ('unassigned', 'requested', 'declined') and due_at < now()))
           returning * loop
    perform internal.log_task(t, null, 'overdue', '{}');
    if t.assignee_member_id is not null then
      perform internal.enqueue(t.household_id, t.assignee_member_id, 'task_checkin',
        'Did you finish ' || t.title || '?', 'Tap to answer: done, not yet, or get help.',
        t.id, p_url => '/check/' || t.id,
        p_dedupe => 'chk:' || t.id || ':' || extract(epoch from t.due_at)::bigint);
    else
      perform internal.enqueue(t.household_id, t.created_by_member_id,
        'task_overdue', 'Overdue: ' || t.title, 'Nobody took this task.',
        t.id, p_dedupe => 'overdue:' || t.id || ':' || extract(epoch from t.due_at)::bigint);
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;

-- Finishing, cancelling or handing over a task drops any pending check-in.
create or replace function internal.reschedule_task(p_task uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v public.tasks; h public.households; v_offsets int[]; v_fire timestamptz; i int; m int;
begin
  select * into v from public.tasks where id = p_task;
  -- stop every pending reminder/escalation for this task; re-create the ones still relevant
  update public.scheduled_notifications set status = 'cancelled'
   where task_id = p_task and status = 'pending'
     and kind in ('escalation', 'task_reminder');
  if v.id is null then return; end if;
  update public.scheduled_notifications set status = 'cancelled'
   where task_id = p_task and status = 'pending' and kind = 'task_checkin'
     and target_member_id is distinct from v.assignee_member_id;
  if v.status in ('completed', 'cancelled') then
    update public.scheduled_notifications set status = 'cancelled'
     where task_id = p_task and status = 'pending'
       and kind in ('task_request', 'task_open', 'schedule_change', 'task_overdue', 'task_checkin');
    return;
  end if;
  if v.due_at is null then return; end if;
  select * into h from public.households where id = v.household_id;

  if v.assignee_member_id is null then
    -- nobody responsible yet: escalate at the household's offsets (largest first)
    select array_agg(x order by x desc) into v_offsets from unnest(h.escalation_offsets) x;
    for i in 1 .. coalesce(cardinality(v_offsets), 0) loop
      v_fire := v.due_at - make_interval(mins => v_offsets[i]);
      if v_fire > now() - interval '1 minute' then
        perform internal.schedule(v.household_id, null, 'escalation', v.id, null, v_fire,
          jsonb_build_object('tier', i, 'tiers', cardinality(v_offsets), 'offset_min', v_offsets[i],
                             'url', '/tasks/' || v.id),
          'esc:' || v.id || ':' || extract(epoch from v_fire)::bigint);
      end if;
    end loop;
  elsif v.status in ('accepted', 'in_progress') then
    foreach m in array coalesce(v.reminder_minutes, '{}') loop
      v_fire := v.due_at - make_interval(mins => m);
      if v_fire > now() - interval '1 minute' then
        perform internal.schedule(v.household_id, v.assignee_member_id, 'task_reminder', v.id, null,
          v_fire,
          jsonb_build_object('title', case when m = 0 then 'Now: ' else 'In ' || m || ' min: ' end || v.title,
                             'body', coalesce(v.location, 'Tap for details.'),
                             'url', '/tasks/' || v.id, 'minutes', m),
          'rem:' || v.id || ':' || v.assignee_member_id || ':' || extract(epoch from v_fire)::bigint);
      end if;
    end loop;
  end if;
end $$;

-- "Not yet": ask again in a little while.
create or replace function public.snooze_checkin(p_task uuid, p_minutes int default 15)
returns void language plpgsql security definer set search_path = '' as $$
declare v public.tasks; v_me uuid; v_fire timestamptz;
begin
  select * into v from public.tasks where id = p_task;
  if v.id is null then raise exception 'task not found' using errcode = 'P0002'; end if;
  v_me := internal.require_member(v.household_id);
  if v.assignee_member_id is distinct from v_me then
    raise exception 'only the person doing this can snooze it' using errcode = '42501';
  end if;
  if v.status not in ('accepted', 'in_progress', 'overdue') then return; end if;
  if p_minutes is null or p_minutes < 5 or p_minutes > 240 then
    raise exception 'pick between 5 and 240 minutes' using errcode = '22023';
  end if;
  update public.scheduled_notifications set status = 'cancelled'
   where task_id = p_task and status = 'pending' and kind = 'task_checkin';
  update public.notifications set read_at = now()
   where task_id = p_task and member_id = v_me and kind = 'task_checkin' and read_at is null;
  v_fire := now() + make_interval(mins => p_minutes);
  perform internal.schedule(v.household_id, v_me, 'task_checkin', v.id, null, v_fire,
    jsonb_build_object('title', 'Did you finish ' || v.title || '?',
                       'body', 'You said not yet. Done now?',
                       'url', '/check/' || v.id, 'snoozed', true),
    'chk:' || v.id || ':' || v_me || ':' || extract(epoch from v_fire)::bigint);
end $$;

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
      else true end
    from public.notification_preferences p where p.member_id = p_member), true)
$$;

-- Same as before, plus: check-ins are skipped once someone else has the task or it's no longer active.
create or replace function internal.process_due_notifications(p_limit int default 200)
returns int language plpgsql security definer set search_path = '' as $$
declare r public.scheduled_notifications; t public.tasks; rec record; n int := 0;
        v_skip text; v_push boolean; v_count int;
begin
  for r in select * from public.scheduled_notifications
           where status = 'pending' and fire_at <= now()
           order by fire_at limit p_limit
           for update skip locked loop
    v_skip := null;
    if r.task_id is not null then
      select * into t from public.tasks where id = r.task_id;
      if t.id is null or t.status in ('completed', 'cancelled')
         and r.kind not in ('task_completed', 'task_cancelled') then
        v_skip := 'task finished';
      elsif r.kind = 'escalation' and t.assignee_member_id is not null then
        v_skip := 'task has an owner';
      elsif r.kind = 'task_reminder' and (t.status not in ('accepted', 'in_progress')
            or t.assignee_member_id is distinct from r.target_member_id) then
        v_skip := 'no longer responsible';
      elsif r.kind = 'task_checkin' and (t.status not in ('accepted', 'in_progress', 'overdue')
            or t.assignee_member_id is distinct from r.target_member_id) then
        v_skip := 'no longer responsible';
      elsif r.kind = 'task_open' and t.assignee_member_id is not null then
        v_skip := 'already taken';
      end if;
    end if;
    if r.fire_at < now() - interval '6 hours'
       and r.kind in ('escalation', 'task_reminder', 'potty_due', 'task_checkin') then
      v_skip := 'too late to be useful';
    end if;
    if v_skip is not null then
      update public.scheduled_notifications
         set status = 'skipped', error = v_skip, attempts = attempts + 1, last_attempt_at = now()
       where id = r.id;
      continue;
    end if;

    begin
      v_count := 0;
      for rec in select distinct on (x.member_id) x.* from internal.resolve_recipients(r) x loop
        if not internal.pref_allows(rec.member_id, r.kind) then continue; end if;
        select coalesce(p.push_enabled, true) into v_push
        from public.household_members m
        left join public.notification_preferences p on p.member_id = m.id
        where m.id = rec.member_id;
        insert into public.notifications (household_id, member_id, scheduled_id, kind, title, body,
                                          url, task_id, pet_id, push_status)
        values (r.household_id, rec.member_id, r.id, r.kind, rec.title, rec.body,
                coalesce(r.payload ->> 'url', '/'), r.task_id, r.pet_id,
                case when not coalesce(v_push, true) then 'disabled'
                     when internal.in_quiet_hours(rec.member_id) then 'quiet'
                     else 'pending' end)
        on conflict (scheduled_id, member_id) do nothing;
        v_count := v_count + 1;
      end loop;
      update public.scheduled_notifications
         set status = case when v_count > 0 then 'sent'::public.notification_status
                           else 'skipped'::public.notification_status end,
             error = case when v_count = 0 then 'no recipients' end,
             delivered_at = now(), attempts = attempts + 1, last_attempt_at = now()
       where id = r.id;
      n := n + 1;
    exception when others then
      update public.scheduled_notifications
         set status = case when attempts >= 4 then 'failed'::public.notification_status
                           else 'pending'::public.notification_status end,
             attempts = attempts + 1, last_attempt_at = now(), error = sqlerrm,
             fire_at = now() + interval '2 minutes'
       where id = r.id;
    end;
  end loop;
  return n;
end $$;

-- ---------------------------------------------------------------- one-tap actions from a notification
-- A check-in push carries a random one-time token, so the phone can mark the task done
-- without opening the app. Only a hash of the token is stored.
create table if not exists public.notification_actions (
  token_hash text primary key,
  notification_id bigint not null references public.notifications (id) on delete cascade,
  task_id uuid not null references public.tasks (id) on delete cascade,
  member_id uuid not null references public.household_members (id) on delete cascade,
  expires_at timestamptz not null default now() + interval '24 hours',
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists notification_actions_notification_idx
  on public.notification_actions (notification_id);
alter table public.notification_actions enable row level security; -- no policies: RPC only

create or replace function internal.action_token(p_notification bigint, p_task uuid, p_member uuid)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare v_token text;
begin
  v_token := encode(extensions.gen_random_bytes(24), 'hex');
  insert into public.notification_actions (token_hash, notification_id, task_id, member_id)
  values (encode(extensions.digest(v_token, 'sha256'), 'hex'), p_notification, p_task, p_member);
  return v_token;
end $$;

drop function if exists public.claim_push_batch(int);
create function public.claim_push_batch(p_limit int default 100)
returns table (notification_id bigint, member_id uuid, title text, body text, url text, kind text,
               endpoint text, p256dh text, auth text, subscription_id uuid, action_token text)
language plpgsql security definer set search_path = '' as $$
begin
  if auth.role() <> 'service_role' and current_user not in ('postgres', 'service_role') then
    raise exception 'service role only' using errcode = '42501';
  end if;
  -- give up on stale ones; they're still in the in-app inbox
  update public.notifications set push_status = 'failed'
   where push_status in ('pending', 'sending') and created_at < now() - interval '2 hours';
  -- members with no device registered
  update public.notifications n set push_status = 'no_subscription'
   where n.push_status = 'pending'
     and not exists (select 1 from public.push_subscriptions s where s.member_id = n.member_id);
  return query
  with claimed as (
    update public.notifications n set push_status = 'sending', push_attempts = push_attempts + 1
     where n.id in (select id from public.notifications
                    where push_status = 'pending' order by created_at limit p_limit
                    for update skip locked)
       or (n.push_status = 'sending' and n.created_at < now() - interval '5 minutes'
           and n.push_attempts < 3)
    returning n.*
  ), tokens as (
    select c.id, case when c.kind = 'task_checkin' and c.task_id is not null
                      then internal.action_token(c.id, c.task_id, c.member_id) end as token
    from claimed c
  )
  select c.id, c.member_id, c.title, c.body, c.url, c.kind, s.endpoint, s.p256dh, s.auth, s.id, t.token
  from claimed c
  join tokens t on t.id = c.id
  join public.push_subscriptions s on s.member_id = c.member_id;
end $$;

-- Called by the service worker with the token from the push (no sign-in needed: the token is the proof).
create or replace function public.notification_action(p_token text, p_action text default 'done')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare a public.notification_actions; v public.tasks; v_user uuid;
        v_claims text; v_sub text;
begin
  if p_token is null or length(p_token) <> 48 then
    return jsonb_build_object('ok', false, 'error', 'invalid');
  end if;
  select * into a from public.notification_actions
   where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex') for update;
  if a.token_hash is null then return jsonb_build_object('ok', false, 'error', 'invalid'); end if;
  if a.used_at is not null then return jsonb_build_object('ok', false, 'error', 'used'); end if;
  if a.expires_at <= now() then return jsonb_build_object('ok', false, 'error', 'expired'); end if;
  if p_action not in ('done', 'snooze') then
    return jsonb_build_object('ok', false, 'error', 'unknown action');
  end if;

  select * into v from public.tasks where id = a.task_id;
  select user_id into v_user from public.household_members where id = a.member_id;
  if v.id is null or v_user is null then return jsonb_build_object('ok', false, 'error', 'gone'); end if;
  if v.assignee_member_id is distinct from a.member_id and v.status <> 'completed' then
    return jsonb_build_object('ok', false, 'error', 'not yours anymore', 'title', v.title);
  end if;

  -- every token for this notification is spent once any is used
  update public.notification_actions set used_at = now() where notification_id = a.notification_id;
  update public.notifications set read_at = coalesce(read_at, now()) where id = a.notification_id;

  -- act as that person so the normal rules, history and notifications apply
  v_claims := current_setting('request.jwt.claims', true);
  v_sub := current_setting('request.jwt.claim.sub', true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_user, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_user::text, true);
  if p_action = 'done' then
    perform public.complete_task(v.id, 'Marked done from a notification');
  else
    perform public.snooze_checkin(v.id, 15);
  end if;
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
  return jsonb_build_object('ok', true, 'action', p_action, 'title', v.title);
end $$;

-- ================================================================ photos
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', false, 2097152, array['image/jpeg', 'image/png', 'image/webp']),
       ('chat-photos', 'chat-photos', false, 5242880, array['image/jpeg', 'image/png', 'image/webp', 'image/gif'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- avatars/<household>/<member or pet id>/<file>: whole household can see; you change your own,
-- adults change kids' and pets', admins anyone's.
create or replace function internal.can_set_photo(p_household uuid, p_subject uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_household is not null and p_subject is not null and (
    exists (select 1 from public.household_members m
            where m.id = p_subject and m.household_id = p_household and public.can_manage_member(m.id))
    or exists (select 1 from public.pets p
               where p.id = p_subject and p.household_id = p_household and public.is_adult(p_household)))
$$;

drop policy if exists avatars_select on storage.objects;
drop policy if exists avatars_insert on storage.objects;
drop policy if exists avatars_update on storage.objects;
drop policy if exists avatars_delete on storage.objects;
create policy avatars_select on storage.objects for select to authenticated
  using (bucket_id = 'avatars'
         and public.is_member(internal.safe_uuid((storage.foldername(name))[1])));
create policy avatars_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'avatars'
              and internal.can_set_photo(internal.safe_uuid((storage.foldername(name))[1]),
                                         internal.safe_uuid((storage.foldername(name))[2])));
create policy avatars_update on storage.objects for update to authenticated
  using (bucket_id = 'avatars'
         and internal.can_set_photo(internal.safe_uuid((storage.foldername(name))[1]),
                                    internal.safe_uuid((storage.foldername(name))[2])));
create policy avatars_delete on storage.objects for delete to authenticated
  using (bucket_id = 'avatars'
         and internal.can_set_photo(internal.safe_uuid((storage.foldername(name))[1]),
                                    internal.safe_uuid((storage.foldername(name))[2])));

-- ================================================================ chat
create table if not exists public.chat_threads (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  kind text not null check (kind in ('family', 'direct')),
  -- direct chats: "<smaller member id>:<larger member id>", so each pair has one thread
  direct_key text unique,
  created_at timestamptz not null default now(),
  last_message_at timestamptz,
  constraint chat_direct_key check ((kind = 'direct') = (direct_key is not null))
);
create unique index if not exists chat_threads_one_family on public.chat_threads (household_id)
  where kind = 'family';

create table if not exists public.chat_members (
  thread_id uuid not null references public.chat_threads (id) on delete cascade,
  member_id uuid not null references public.household_members (id) on delete cascade,
  household_id uuid not null references public.households (id) on delete cascade,
  last_read_at timestamptz not null default now(),
  joined_at timestamptz not null default now(),
  primary key (thread_id, member_id)
);
create index if not exists chat_members_member_idx on public.chat_members (member_id);

create table if not exists public.chat_messages (
  id bigint generated always as identity primary key,
  thread_id uuid not null references public.chat_threads (id) on delete cascade,
  household_id uuid not null references public.households (id) on delete cascade,
  author_member_id uuid references public.household_members (id) on delete set null,
  body text not null default '' check (length(body) <= 4000),
  photo_path text,
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint chat_message_not_empty check (deleted_at is not null or length(trim(body)) > 0 or photo_path is not null)
);
create index if not exists chat_messages_thread_idx on public.chat_messages (thread_id, id desc);

create or replace function public.in_chat_thread(p_thread uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.chat_members cm
    join public.household_members m on m.id = cm.member_id
    where cm.thread_id = p_thread and m.user_id = auth.uid())
$$;

create or replace function internal.my_chat_member(p_thread uuid)
returns uuid language sql stable security definer set search_path = '' as $$
  select cm.member_id from public.chat_members cm
  join public.household_members m on m.id = cm.member_id
  where cm.thread_id = p_thread and m.user_id = auth.uid()
$$;

alter table public.chat_threads enable row level security;
alter table public.chat_members enable row level security;
alter table public.chat_messages enable row level security;
drop policy if exists chat_threads_select on public.chat_threads;
drop policy if exists chat_members_select on public.chat_members;
drop policy if exists chat_messages_select on public.chat_messages;
create policy chat_threads_select on public.chat_threads for select to authenticated
  using (public.in_chat_thread(id));
create policy chat_members_select on public.chat_members for select to authenticated
  using (public.in_chat_thread(thread_id));
create policy chat_messages_select on public.chat_messages for select to authenticated
  using (public.in_chat_thread(thread_id));
-- writes only through the functions below
grant select on public.chat_threads, public.chat_members, public.chat_messages to authenticated;
revoke insert, update, delete on public.chat_threads, public.chat_members, public.chat_messages
  from authenticated, anon;
revoke all on public.notification_actions from authenticated, anon;

-- chat-photos/<household>/<thread>/<file>: only people in that chat
drop policy if exists chat_photos_select on storage.objects;
drop policy if exists chat_photos_insert on storage.objects;
drop policy if exists chat_photos_delete on storage.objects;
create policy chat_photos_delete on storage.objects for delete to authenticated
  using (bucket_id = 'chat-photos' and owner_id = auth.uid()::text);
create policy chat_photos_select on storage.objects for select to authenticated
  using (bucket_id = 'chat-photos'
         and public.in_chat_thread(internal.safe_uuid((storage.foldername(name))[2])));
create policy chat_photos_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'chat-photos'
              and public.in_chat_thread(internal.safe_uuid((storage.foldername(name))[2]))
              and exists (select 1 from public.chat_threads t
                          where t.id = internal.safe_uuid((storage.foldername(name))[2])
                            and t.household_id = internal.safe_uuid((storage.foldername(name))[1])));

-- every household has one family chat; everyone with a login is in it
create or replace function internal.households_family_chat()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.chat_threads (household_id, kind) values (new.id, 'family')
  on conflict do nothing;
  return null;
end $$;
drop trigger if exists households_family_chat on public.households;
create trigger households_family_chat after insert on public.households
  for each row execute function internal.households_family_chat();

create or replace function internal.members_join_family_chat()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_thread uuid;
begin
  if new.user_id is null then return null; end if;
  select id into v_thread from public.chat_threads where household_id = new.household_id and kind = 'family';
  if v_thread is null then
    insert into public.chat_threads (household_id, kind) values (new.household_id, 'family')
    returning id into v_thread;
  end if;
  insert into public.chat_members (thread_id, member_id, household_id)
  values (v_thread, new.id, new.household_id) on conflict do nothing;
  return null;
end $$;
drop trigger if exists members_join_family_chat on public.household_members;
create trigger members_join_family_chat after insert or update of user_id on public.household_members
  for each row execute function internal.members_join_family_chat();

-- existing households and people
insert into public.chat_threads (household_id, kind)
select h.id, 'family' from public.households h
where not exists (select 1 from public.chat_threads t where t.household_id = h.id and t.kind = 'family');
insert into public.chat_members (thread_id, member_id, household_id)
select t.id, m.id, m.household_id
from public.household_members m
join public.chat_threads t on t.household_id = m.household_id and t.kind = 'family'
where m.user_id is not null
on conflict do nothing;

create or replace function public.open_direct_chat(p_member uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_household uuid; v_me uuid; v_key text; v_thread uuid; v_other_user uuid;
begin
  select household_id, user_id into v_household, v_other_user
  from public.household_members where id = p_member;
  if v_household is null then raise exception 'person not found' using errcode = 'P0002'; end if;
  v_me := internal.require_member(v_household);
  if v_me = p_member then raise exception 'pick someone else' using errcode = '22023'; end if;
  if v_other_user is null then
    raise exception 'they need their own login to chat' using errcode = '22023';
  end if;
  v_key := least(v_me::text, p_member::text) || ':' || greatest(v_me::text, p_member::text);
  select id into v_thread from public.chat_threads where direct_key = v_key;
  if v_thread is null then
    insert into public.chat_threads (household_id, kind, direct_key)
    values (v_household, 'direct', v_key)
    on conflict (direct_key) do nothing returning id into v_thread;
    if v_thread is null then select id into v_thread from public.chat_threads where direct_key = v_key; end if;
    insert into public.chat_members (thread_id, member_id, household_id)
    values (v_thread, v_me, v_household), (v_thread, p_member, v_household) on conflict do nothing;
  end if;
  return v_thread;
end $$;

create or replace function public.send_message(p_thread uuid, p_body text, p_photo_path text default null)
returns public.chat_messages language plpgsql security definer set search_path = '' as $$
declare t public.chat_threads; v_me uuid; msg public.chat_messages; v_name text; r record;
        v_body text := coalesce(trim(p_body), '');
begin
  select * into t from public.chat_threads where id = p_thread;
  v_me := internal.my_chat_member(p_thread);
  if t.id is null or v_me is null then raise exception 'not in this chat' using errcode = '42501'; end if;
  if length(v_body) > 4000 then raise exception 'message is too long' using errcode = '22023'; end if;
  if p_photo_path is not null and p_photo_path not like t.household_id || '/' || t.id || '/%' then
    raise exception 'photo does not belong to this chat' using errcode = '22023';
  end if;
  if v_body = '' and p_photo_path is null then raise exception 'empty message' using errcode = '22023'; end if;

  insert into public.chat_messages (thread_id, household_id, author_member_id, body, photo_path)
  values (t.id, t.household_id, v_me, v_body, p_photo_path) returning * into msg;
  update public.chat_threads set last_message_at = msg.created_at where id = t.id;
  update public.chat_members set last_read_at = msg.created_at where thread_id = t.id and member_id = v_me;

  v_name := internal.member_name(v_me);
  for r in select cm.member_id from public.chat_members cm
           join public.household_members m on m.id = cm.member_id
           where cm.thread_id = t.id and cm.member_id <> v_me and m.user_id is not null loop
    perform internal.enqueue(t.household_id, r.member_id, 'chat_message',
      case when t.kind = 'family' then v_name || ' · Family' else v_name end,
      case when v_body = '' then '📷 Photo' else left(v_body, 180) end,
      null, null, '/chat/' || t.id, 'chat:' || msg.id || ':' || r.member_id);
  end loop;
  return msg;
end $$;

create or replace function public.mark_chat_read(p_thread uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_me uuid;
begin
  v_me := internal.my_chat_member(p_thread);
  if v_me is null then raise exception 'not in this chat' using errcode = '42501'; end if;
  update public.chat_members set last_read_at = now() where thread_id = p_thread and member_id = v_me;
  update public.notifications set read_at = now()
   where member_id = v_me and kind = 'chat_message' and url = '/chat/' || p_thread and read_at is null;
end $$;

create or replace function public.delete_message(p_message bigint)
returns void language plpgsql security definer set search_path = '' as $$
declare msg public.chat_messages; v_me uuid;
begin
  select * into msg from public.chat_messages where id = p_message for update;
  if msg.id is null then raise exception 'message not found' using errcode = 'P0002'; end if;
  v_me := internal.my_chat_member(msg.thread_id);
  if v_me is null or msg.author_member_id is distinct from v_me then
    raise exception 'you can only delete your own messages' using errcode = '42501';
  end if;
  -- the app removes the photo file itself (storage files can't be deleted from SQL)
  update public.chat_messages set deleted_at = now(), body = '', photo_path = null where id = p_message;
end $$;

-- My chats, newest first, with the last message and how many I haven't read.
create or replace function public.chat_overview(p_household uuid)
returns table (thread_id uuid, kind text, other_member_id uuid, last_message_at timestamptz,
               last_body text, last_has_photo boolean, last_author_member_id uuid, unread int)
language plpgsql stable security definer set search_path = '' as $$
declare v_me uuid;
begin
  v_me := internal.require_member(p_household);
  return query
  select t.id, t.kind,
         (select o.member_id from public.chat_members o where o.thread_id = t.id and o.member_id <> v_me
           and t.kind = 'direct' limit 1),
         t.last_message_at, lm.body, lm.photo_path is not null, lm.author_member_id,
         (select count(*)::int from public.chat_messages x
           where x.thread_id = t.id and x.created_at > cm.last_read_at
             and x.author_member_id is distinct from v_me and x.deleted_at is null)
  from public.chat_members cm
  join public.chat_threads t on t.id = cm.thread_id
  left join lateral (select x.body, x.photo_path, x.author_member_id from public.chat_messages x
                     where x.thread_id = t.id and x.deleted_at is null
                     order by x.id desc limit 1) lm on true
  where cm.member_id = v_me and t.household_id = p_household
  order by (t.kind = 'family') desc, t.last_message_at desc nulls last;
end $$;

-- ---------------------------------------------------------------- realtime
do $$
declare t text;
begin
  foreach t in array array['chat_threads', 'chat_members', 'chat_messages'] loop
    if not exists (select 1 from pg_publication_tables
                   where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------- grants
revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated, service_role;
revoke execute on function public.claim_push_batch(int), public.finish_push(bigint, text) from authenticated;
-- the phone calls this without a session; the one-time token is the proof
grant execute on function public.notification_action(text, text) to anon;
revoke execute on all functions in schema internal from public, anon, authenticated;
grant execute on function internal.is_valid_timezone(text), internal.member_household(uuid)
  to authenticated;
grant execute on function internal.safe_uuid(text) to authenticated;
grant execute on function internal.can_set_photo(uuid, uuid) to authenticated;
grant execute on all functions in schema internal to service_role;
