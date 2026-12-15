-- Reminder scheduling, escalation, briefings and delivery bookkeeping.
-- Everything here is deterministic backend logic: no AI requests.

create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;

alter table public.notifications drop constraint if exists notifications_push_status_check;
alter table public.notifications add constraint notifications_push_status_check
  check (push_status in ('pending', 'sending', 'sent', 'failed', 'quiet', 'disabled', 'no_subscription'));

-- ---------------------------------------------------------------- helpers
create or replace function internal.fmt_time(p_at timestamptz, p_tz text)
returns text language sql stable as $$
  select to_char(p_at at time zone p_tz, 'FMHH12:MI AM')
$$;

create or replace function internal.in_quiet_hours(p_member uuid, p_at timestamptz default now())
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((
    select case
      when p.quiet_start is null or p.quiet_end is null or p.quiet_start = p.quiet_end then false
      when p.quiet_start < p.quiet_end
        then (p_at at time zone h.timezone)::time >= p.quiet_start
             and (p_at at time zone h.timezone)::time < p.quiet_end
      else (p_at at time zone h.timezone)::time >= p.quiet_start
           or (p_at at time zone h.timezone)::time < p.quiet_end
    end
    from public.notification_preferences p
    join public.households h on h.id = p.household_id
    where p.member_id = p_member), false)
$$;

-- Insert or re-activate a scheduled row. Rows already sent are never re-sent.
create or replace function internal.schedule(
  p_household uuid, p_target uuid, p_kind text, p_task uuid, p_pet uuid,
  p_fire_at timestamptz, p_payload jsonb, p_dedupe text)
returns void language sql security definer set search_path = '' as $$
  insert into public.scheduled_notifications
    (household_id, target_member_id, kind, task_id, pet_id, fire_at, payload, dedupe_key)
  values (p_household, p_target, p_kind, p_task, p_pet, p_fire_at, p_payload, p_dedupe)
  on conflict (dedupe_key) do update
    set status = 'pending', payload = excluded.payload, fire_at = excluded.fire_at, error = null
    where public.scheduled_notifications.status = 'cancelled'
$$;

-- ---------------------------------------------------------------- task reminders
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
  if v.status in ('completed', 'cancelled') then
    update public.scheduled_notifications set status = 'cancelled'
     where task_id = p_task and status = 'pending'
       and kind in ('task_request', 'task_open', 'schedule_change', 'task_overdue');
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

create or replace function internal.tasks_after_change()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform internal.reschedule_task(new.id);
  return null;
end $$;
create trigger tasks_reschedule
  after insert or update of status, due_at, assignee_member_id, duration_min, reminder_minutes
  on public.tasks for each row execute function internal.tasks_after_change();

-- ---------------------------------------------------------------- dog reminders
create or replace function internal.reschedule_pet(p_pet uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare st record; p public.pets;
begin
  update public.scheduled_notifications set status = 'cancelled'
   where pet_id = p_pet and status = 'pending' and kind in ('potty_due', 'potty_overdue');
  select * into p from public.pets where id = p_pet;
  if p.id is null then return; end if;
  select * into st from public.pet_status(p_pet);
  if st.next_reminder_at is null then return; end if;
  -- A reminder time already in the past (e.g. an outing logged after the fact) is shown as
  -- overdue on screen; the family gets one overdue nudge later instead of an instant alert.
  if st.next_reminder_at >= now() - interval '1 minute' then
    perform internal.schedule(p.household_id, null, 'potty_due', null, p_pet, st.next_reminder_at,
      jsonb_build_object('due_at', st.next_reminder_at, 'retry', st.retry_due_at is not null,
                         'url', '/dog'),
      'potty:' || p_pet || ':' || extract(epoch from st.next_reminder_at)::bigint);
  end if;
  perform internal.schedule(p.household_id, null, 'potty_overdue', null, p_pet,
    greatest(st.next_reminder_at + interval '30 minutes', now() + interval '15 minutes'),
    jsonb_build_object('due_at', st.next_reminder_at, 'url', '/dog'),
    'pottyover:' || p_pet || ':' || extract(epoch from st.next_reminder_at)::bigint);
end $$;

create or replace function internal.dog_logs_after_change()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_pet uuid := coalesce(new.pet_id, old.pet_id);
begin
  if coalesce(new.care_type, old.care_type) = 'potty' then
    perform internal.reschedule_pet(v_pet);
  end if;
  return null;
end $$;
create trigger dog_logs_reschedule after insert or update or delete on public.dog_care_logs
  for each row execute function internal.dog_logs_after_change();

create or replace function internal.households_after_change()
returns trigger language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  if (new.potty_interval_min, new.potty_retry_min) is distinct from (old.potty_interval_min, old.potty_retry_min) then
    for r in select id from public.pets where household_id = new.id loop
      perform internal.reschedule_pet(r.id);
    end loop;
  end if;
  if new.escalation_offsets is distinct from old.escalation_offsets then
    for r in select id from public.tasks where household_id = new.id and assignee_member_id is null
             and status not in ('completed', 'cancelled') and due_at > now() loop
      perform internal.reschedule_task(r.id);
    end loop;
  end if;
  return null;
end $$;
create trigger households_reschedule after update on public.households
  for each row execute function internal.households_after_change();

-- ---------------------------------------------------------------- recipients
create or replace function internal.resolve_recipients(r public.scheduled_notifications)
returns table (member_id uuid, title text, body text)
language plpgsql security definer set search_path = '' as $$
declare t public.tasks; p public.pets; tz text; v_tier int; v_tiers int; v_when text;
        v_title text; v_body text; v_targets uuid[]; v_end timestamptz; st record;
begin
  select timezone into tz from public.households where id = r.household_id;

  if r.target_member_id is not null then
    return query select m.id, coalesce(r.payload ->> 'title', 'Homebase'), r.payload ->> 'body'
      from public.household_members m where m.id = r.target_member_id and m.user_id is not null;
    return;
  end if;

  if r.kind = 'escalation' then
    select * into t from public.tasks where id = r.task_id;
    v_tier := (r.payload ->> 'tier')::int; v_tiers := (r.payload ->> 'tiers')::int;
    v_when := internal.fmt_time(t.due_at, tz);
    v_end := t.due_at + make_interval(mins => t.duration_min);
    v_title := case when v_tier = v_tiers then 'Final reminder: nobody has "' || t.title || '"'
                    when v_tier = v_tiers - 1 and v_tiers > 2 then 'Urgent: "' || t.title || '" still needs someone'
                    else 'Still needs someone: ' || t.title end;
    v_body := 'Due at ' || v_when || '. Tap to take it or ask someone.';
    -- people already asked
    select array_agg(distinct q.requested_member_id) into v_targets
    from public.task_requests q where q.task_id = t.id and q.status in ('pending', 'question', 'countered');
    -- after the first tier (or if nobody was asked) widen to adults who are actually free
    if v_targets is null or v_tier >= 2 then
      v_targets := coalesce(v_targets, '{}') || coalesce((
        select array_agg(s.member_id) from public.suggest_assignees(t.household_id, t.due_at, v_end, t.id) s
        where s.has_account and s.state = 'available'), '{}');
    end if;
    -- final tier: the creator and admins must know it's uncovered
    if v_tier = v_tiers then
      v_targets := v_targets || coalesce((select array_agg(m.id) from public.household_members m
        where m.household_id = t.household_id and m.user_id is not null
          and (m.role = 'admin' or m.id = t.created_by_member_id)), '{}');
    end if;
    -- nobody is free and nobody was asked: tell every adult once rather than nobody
    if cardinality(v_targets) = 0 then
      v_targets := coalesce((select array_agg(m.id) from public.household_members m
        where m.household_id = t.household_id and m.user_id is not null and m.kind = 'adult'), '{}');
    end if;
    return query select m.id, v_title, v_body from public.household_members m
      where m.id = any (v_targets) and m.user_id is not null;
    return;
  end if;

  if r.kind in ('potty_due', 'potty_overdue') then
    select * into p from public.pets where id = r.pet_id;
    select * into st from public.pet_status(r.pet_id);
    if r.kind = 'potty_due' then
      v_title := case when st.retry_due_at is not null then 'Try again: take ' || p.name || ' outside'
                      else p.name || ' needs a potty break' end;
      v_body := case when st.last_success_at is not null
                     then 'Last successful break at ' || internal.fmt_time(st.last_success_at, tz) || '.'
                     else 'No successful break logged yet.' end;
      if st.next_task_assignee is not null then
        v_targets := array[st.next_task_assignee];
      elsif st.next_task_id is not null then
        select array_agg(q.requested_member_id) into v_targets from public.task_requests q
        where q.task_id = st.next_task_id and q.status in ('pending', 'question', 'countered');
      end if;
      if v_targets is null then
        select array_agg(s.member_id) into v_targets
        from public.suggest_assignees(r.household_id, now(), now() + interval '15 minutes') s
        where s.has_account and s.state = 'available';
      end if;
    else
      v_title := p.name || '''s potty break is overdue';
      v_body := 'It was due at ' || internal.fmt_time(st.next_reminder_at, tz) || '. Log it when done.';
    end if;
    if v_targets is null or cardinality(v_targets) = 0 then
      select array_agg(m.id) into v_targets from public.household_members m
      where m.household_id = r.household_id and m.user_id is not null and m.kind = 'adult';
    end if;
    return query select m.id, v_title, v_body from public.household_members m
      where m.id = any (v_targets) and m.user_id is not null;
    return;
  end if;
end $$;

create or replace function internal.pref_allows(p_member uuid, p_kind text)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((
    select case
      when p_kind = 'escalation' then p.escalations
      when p_kind in ('task_reminder', 'task_overdue') then p.task_reminders
      when p_kind in ('potty_due', 'potty_overdue') then p.dog_reminders
      when p_kind = 'briefing_morning' then p.morning_enabled
      when p_kind = 'briefing_evening' then p.evening_enabled
      else true end
    from public.notification_preferences p where p.member_id = p_member), true)
$$;

-- ---------------------------------------------------------------- processor
-- Claims due rows (SKIP LOCKED, so overlapping runs never double-send), re-checks that each is
-- still relevant, and writes one in-app notification per recipient. Push is sent separately.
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
      elsif r.kind = 'task_open' and t.assignee_member_id is not null then
        v_skip := 'already taken';
      end if;
    end if;
    if r.fire_at < now() - interval '6 hours' and r.kind in ('escalation', 'task_reminder', 'potty_due') then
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

-- Deliver event notifications (accepted, declined, requests…) as soon as they're queued.
create or replace function internal.scheduled_after_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from new_rows where fire_at <= now() and status = 'pending') then
    begin
      perform internal.process_due_notifications(50);
      perform internal.kick_push_sender();
    exception when others then
      raise warning 'immediate notification processing failed: %', sqlerrm;
    end;
  end if;
  return null;
end $$;

-- ---------------------------------------------------------------- overdue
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
    perform internal.enqueue(t.household_id, coalesce(t.assignee_member_id, t.created_by_member_id),
      'task_overdue', 'Overdue: ' || t.title,
      case when t.assignee_member_id is null then 'Nobody took this task.'
           else 'Mark it done or let the family know.' end,
      t.id, p_dedupe => 'overdue:' || t.id || ':' || extract(epoch from t.due_at)::bigint);
    n := n + 1;
  end loop;
  return n;
end $$;

-- ---------------------------------------------------------------- briefings
create or replace function internal.briefing_text(p_member uuid, p_kind text)
returns table (title text, body text)
language plpgsql stable security definer set search_path = '' as $$
declare m public.household_members; tz text; d date; s timestamptz; e timestamptz;
        n_events int; n_tasks int; n_mine int; n_unassigned int; n_done int; n_open int;
        pickups text; mine text; dog text; tomorrow_s timestamptz; tomorrow_e timestamptz;
        n_tomorrow int;
begin
  select * into m from public.household_members where id = p_member;
  select timezone into tz from public.households where id = m.household_id;
  d := (now() at time zone tz)::date;
  s := d::timestamp at time zone tz; e := (d + 1)::timestamp at time zone tz;
  tomorrow_s := e; tomorrow_e := (d + 2)::timestamp at time zone tz;

  if p_kind = 'briefing_morning' then
    select count(*) into n_events from public.calendar_events
     where household_id = m.household_id and starts_at < e and ends_at >= s
       and (visibility = 'household' or owner_member_id = p_member);
    select count(*), count(*) filter (where assignee_member_id = p_member),
           count(*) filter (where assignee_member_id is null)
      into n_tasks, n_mine, n_unassigned
      from public.tasks where household_id = m.household_id and due_at >= s and due_at < e
       and status not in ('completed', 'cancelled');
    select string_agg(coalesce(internal.member_name(assignee_member_id), 'NOBODY YET') || ' → ' ||
                      t.title || ' ' || internal.fmt_time(due_at, tz), '; ' order by due_at)
      into pickups from public.tasks t
     where household_id = m.household_id and kind in ('pickup', 'dropoff')
       and due_at >= s and due_at < e and status not in ('completed', 'cancelled');
    select string_agg(p.name || ' next potty ' ||
             coalesce(internal.fmt_time((select ps.next_reminder_at from public.pet_status(p.id) ps), tz), 'not set'), '; ')
      into dog from public.pets p where p.household_id = m.household_id;
    return query select
      'Good morning, ' || m.display_name || ' — today at a glance',
      concat_ws(E'\n',
        n_events || ' event(s), ' || n_tasks || ' task(s) today; ' || n_mine || ' for you.',
        case when pickups is not null then 'Pickups: ' || pickups end,
        case when n_unassigned > 0 then '⚠ ' || n_unassigned || ' task(s) still need someone.' end,
        dog);
  else
    select count(*) into n_done from public.tasks
     where household_id = m.household_id and completed_at >= s and completed_at < e;
    select count(*) into n_open from public.tasks
     where household_id = m.household_id and due_at < e and status in ('accepted', 'in_progress', 'overdue', 'unassigned', 'requested', 'declined');
    select count(*), string_agg(t.title || ' ' || internal.fmt_time(due_at, tz), '; ' order by due_at)
             filter (where assignee_member_id = p_member)
      into n_tomorrow, mine from public.tasks t
     where household_id = m.household_id and due_at >= tomorrow_s and due_at < tomorrow_e
       and status not in ('completed', 'cancelled');
    select count(*) into n_unassigned from public.tasks
     where household_id = m.household_id and assignee_member_id is null and due_at >= now()
       and due_at < tomorrow_e and status not in ('completed', 'cancelled');
    return query select
      'Evening summary',
      concat_ws(E'\n',
        n_done || ' task(s) done today. ' || n_open || ' still open.',
        'Tomorrow: ' || n_tomorrow || ' task(s).' || coalesce(' You: ' || mine, ''),
        case when n_unassigned > 0 then '⚠ ' || n_unassigned || ' upcoming task(s) need someone.' end);
  end if;
end $$;

create or replace function internal.enqueue_briefings()
returns int language plpgsql security definer set search_path = '' as $$
declare r record; n int := 0; b record; v_kind text; v_local timestamp;
begin
  for r in select m.id, m.household_id, h.timezone, p.morning_enabled, p.morning_time,
                  p.evening_enabled, p.evening_time
           from public.household_members m
           join public.households h on h.id = m.household_id
           join public.notification_preferences p on p.member_id = m.id
           where m.user_id is not null loop
    v_local := now() at time zone r.timezone;
    v_kind := null;
    if r.morning_enabled and v_local::time >= r.morning_time
       and v_local::time < r.morning_time + interval '30 minutes' then
      v_kind := 'briefing_morning';
    elsif r.evening_enabled and v_local::time >= r.evening_time
       and v_local::time < r.evening_time + interval '30 minutes' then
      v_kind := 'briefing_evening';
    end if;
    continue when v_kind is null;
    continue when exists (select 1 from public.scheduled_notifications
                          where dedupe_key = v_kind || ':' || r.id || ':' || v_local::date);
    select * into b from internal.briefing_text(r.id, v_kind);
    insert into public.scheduled_notifications
      (household_id, target_member_id, kind, fire_at, payload, dedupe_key)
    values (r.household_id, r.id, v_kind, now(),
            jsonb_build_object('title', b.title, 'body', b.body, 'url', '/'),
            v_kind || ':' || r.id || ':' || v_local::date)
    on conflict (dedupe_key) do nothing;
    n := n + 1;
  end loop;
  return n;
end $$;

-- ---------------------------------------------------------------- push sender hand-off
-- The cron job pokes the send-push Edge Function when there's something to send.
-- URL and shared secret live in Vault (set once per project; see docs/SETUP.md).
create or replace function internal.kick_push_sender()
returns void language plpgsql security definer set search_path = '' as $$
declare v_url text; v_secret text;
begin
  if not exists (select 1 from public.notifications where push_status = 'pending') then return; end if;
  begin
    select decrypted_secret into v_url from vault.decrypted_secrets where name = 'homebase_functions_url';
    select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'homebase_cron_secret';
  exception when others then
    return;
  end;
  if v_url is null or v_secret is null then return; end if;
  perform net.http_post(
    url := v_url || '/send-push',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', v_secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 15000);
end $$;

create trigger scheduled_notifications_deliver_now
  after insert on public.scheduled_notifications
  referencing new table as new_rows
  for each statement execute function internal.scheduled_after_insert();

-- Called by the send-push function (service role only).
create or replace function public.claim_push_batch(p_limit int default 100)
returns table (notification_id bigint, member_id uuid, title text, body text, url text, kind text,
               endpoint text, p256dh text, auth text, subscription_id uuid)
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
  )
  select c.id, c.member_id, c.title, c.body, c.url, c.kind, s.endpoint, s.p256dh, s.auth, s.id
  from claimed c join public.push_subscriptions s on s.member_id = c.member_id;
end $$;

create or replace function public.finish_push(p_notification bigint, p_status text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.role() <> 'service_role' and current_user not in ('postgres', 'service_role') then
    raise exception 'service role only' using errcode = '42501';
  end if;
  update public.notifications set push_status = p_status
   where id = p_notification and push_status = 'sending';
end $$;

-- ---------------------------------------------------------------- user-facing helpers
create or replace function public.mark_notifications_read(p_household uuid, p_ids bigint[] default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_me uuid;
begin
  v_me := internal.require_member(p_household);
  update public.notifications set read_at = now()
   where member_id = v_me and read_at is null and (p_ids is null or id = any (p_ids));
end $$;

create or replace function public.preview_briefing(p_household uuid, p_kind text default 'briefing_morning')
returns table (title text, body text)
language plpgsql stable security definer set search_path = '' as $$
declare v_me uuid;
begin
  v_me := internal.require_member(p_household);
  return query select * from internal.briefing_text(v_me, p_kind);
end $$;

-- ---------------------------------------------------------------- grants
revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated, service_role;
revoke execute on function public.claim_push_batch(int), public.finish_push(bigint, text) from authenticated;
revoke execute on all functions in schema internal from public, anon, authenticated;
grant execute on function internal.is_valid_timezone(text), internal.member_household(uuid)
  to authenticated;
grant execute on all functions in schema internal to service_role;
