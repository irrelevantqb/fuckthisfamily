-- Homebase backend scenario tests. Runs in one transaction and rolls back.
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/homebase_scenarios.sql
-- Each block raises an exception (failing the run) if an expectation is not met.
\set QUIET on
begin;

create or replace function pg_temp.as_user(p_uid uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
end $$;
create or replace function pg_temp.as_admin() returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
end $$;
create or replace function pg_temp.ok(p_cond boolean, p_msg text) returns void language plpgsql as $$
begin
  if p_cond is distinct from true then raise exception 'FAILED: %', p_msg; end if;
  raise notice 'ok - %', p_msg;
end $$;
create or replace function pg_temp.g(k text) returns uuid language sql as $$
  select current_setting('t.' || k)::uuid
$$;
create or replace function pg_temp.s(k text, v uuid) returns void language sql as $$
  select set_config('t.' || k, v::text, false)
$$;
grant execute on all functions in schema pg_temp to authenticated;

-- users: Mom (admin), Dad, Grandma (household A), Eve (household B)
insert into auth.users (id, email, raw_user_meta_data, aud, role, instance_id)
values ('00000000-0000-0000-0000-0000000000a1', 'mom@test.local', '{"display_name":"Mom"}', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000'),
       ('00000000-0000-0000-0000-0000000000a2', 'dad@test.local', '{"display_name":"Dad"}', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000'),
       ('00000000-0000-0000-0000-0000000000a3', 'gma@test.local', '{"display_name":"Grandma"}', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000'),
       ('00000000-0000-0000-0000-0000000000b1', 'eve@test.local', '{"display_name":"Eve"}', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000');

-- ---------------------------------------------------------------- household + invites
do $$
declare h uuid; tok text; tok2 text; x uuid;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  h := public.create_household('Test Family', 'America/Los_Angeles', 'Mom');
  perform pg_temp.s('h', h);
  perform pg_temp.s('mom', public.my_member_id(h));
  tok := public.create_invitation(h, 'adult', 'Dad');
  tok2 := public.create_invitation(h, 'adult', 'Grandma');
  insert into public.household_members (household_id, kind, role, display_name, school, dismissal_time)
  values (h, 'child', 'child', 'Lily', 'Oak Elementary', '15:00') returning id into x;
  perform pg_temp.s('kid', x);
  insert into public.pets (household_id, name, breed) values (h, 'Biscuit', 'Corgi') returning id into x;
  perform pg_temp.s('pet', x);

  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  perform pg_temp.ok((select valid from public.preview_invitation(tok)), 'invite preview is valid');
  perform public.accept_invitation(tok, 'Dad', '#3B82F6');
  perform pg_temp.s('dad', public.my_member_id(h));
  begin
    perform pg_temp.as_user('00000000-0000-0000-0000-0000000000b1');
    perform public.accept_invitation(tok, 'Eve');
    raise exception 'FAILED: reused invite accepted';
  exception when sqlstate '22023' then
    raise notice 'ok - used invitation cannot be reused';
  end;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a3');
  perform public.accept_invitation(tok2, 'Grandma', '#10B981');
  perform pg_temp.s('gma', public.my_member_id(h));

  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000b1');
  perform pg_temp.s('hb', public.create_household('Other Family', 'America/New_York', 'Eve'));
  perform pg_temp.as_admin();
end $$;

-- ---------------------------------------------------------------- Test 1: blocked 2–5 PM
do $$
declare h uuid := pg_temp.g('h'); d date; s timestamptz; dad_state text; first_pick uuid;
begin
  d := (now() at time zone 'America/Los_Angeles')::date + 1;
  s := (d + time '15:00') at time zone 'America/Los_Angeles';
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  insert into public.availability_blocks (household_id, member_id, starts_at, ends_at, state, note)
  values (h, pg_temp.g('dad'), (d + time '14:00') at time zone 'America/Los_Angeles',
          (d + time '17:00') at time zone 'America/Los_Angeles', 'unavailable', 'Work');
  select state into dad_state from public.suggest_assignees(h, s, s + interval '30 minutes')
   where member_id = pg_temp.g('dad');
  select member_id into first_pick from public.suggest_assignees(h, s, s + interval '30 minutes')
   where rank = 1;
  perform pg_temp.ok(dad_state = 'unavailable', 'T1 member blocked 2–5 PM is unavailable for 3 PM pickup');
  perform pg_temp.ok(first_pick <> pg_temp.g('dad'), 'T1 blocked member is not the top suggestion');
  perform pg_temp.ok((select count(*) from public.suggest_assignees(h, s, s + interval '30 minutes')
                      where state = 'available') = 2, 'T1 the two free adults are available');
  perform pg_temp.as_admin();
end $$;

-- ---------------------------------------------------------------- Test 1b: recurring schedule + override
do $$
declare h uuid := pg_temp.g('h'); d date; s timestamptz; st text;
begin
  d := (now() at time zone 'America/Los_Angeles')::date + 2;
  s := (d + time '09:00') at time zone 'America/Los_Angeles';
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a3');
  insert into public.recurring_schedules (household_id, member_id, title, days_of_week, start_time,
                                          end_time, state, effective_from)
  values (h, pg_temp.g('gma'), 'Volunteering', array[0,1,2,3,4,5,6]::smallint[], '08:00', '15:00',
          'unavailable', current_date - 30);
  select state into st from public.suggest_assignees(h, s, s + interval '1 hour') where member_id = pg_temp.g('gma');
  perform pg_temp.ok(st = 'unavailable', 'T1b weekly schedule blocks availability');
  insert into public.availability_blocks (household_id, member_id, starts_at, ends_at, state, note)
  values (h, pg_temp.g('gma'), s - interval '1 hour', s + interval '3 hours', 'available', 'Day off');
  select state into st from public.suggest_assignees(h, s, s + interval '1 hour') where member_id = pg_temp.g('gma');
  perform pg_temp.ok(st = 'available', 'T1b temporary override frees time without editing weekly schedule');
  perform pg_temp.ok((select count(*) from public.recurring_schedules where member_id = pg_temp.g('gma')) = 1,
                     'T1b weekly schedule untouched by override');
  perform pg_temp.as_admin();
end $$;

-- ---------------------------------------------------------------- Tests 2 & 3: request, decline, re-offer, accept
do $$
declare h uuid := pg_temp.g('h'); t uuid; r uuid; r2 uuid; v public.tasks; d date;
begin
  d := (now() at time zone 'America/Los_Angeles')::date + 1;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  t := public.create_task(h, 'Pick up Lily from school', (d + time '15:00') at time zone 'America/Los_Angeles',
                          30, 'pickup', null, 'Oak Elementary', pg_temp.g('kid'), null, 'high',
                          p_mode => 'request', p_member => pg_temp.g('dad'), p_message => 'Can you?');
  perform pg_temp.s('pickup', t);
  perform pg_temp.ok((select status from public.tasks where id = t) = 'requested', 'T2 task is requested');
  r := (select id from public.task_requests where task_id = t);

  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  perform pg_temp.ok((select count(*) from public.notifications where kind = 'task_request') = 1,
                     'T2 Dad got the request notification immediately');
  v := public.respond_task_request(r, 'decline', 'Stuck at work');
  perform pg_temp.ok(v.status = 'declined' and v.assignee_member_id is null, 'T3 declined task has no owner');

  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  perform pg_temp.ok((select count(*) from public.notifications where kind = 'task_declined') = 1,
                     'T3 creator notified of decline');
  r2 := public.request_task(t, pg_temp.g('gma'), 'Could you grab her?');

  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a3');
  v := public.respond_task_request(r2, 'accept');
  perform pg_temp.ok(v.status = 'accepted' and v.assignee_member_id = pg_temp.g('gma'),
                     'T3 re-offered task accepted by Grandma');

  -- everyone in the household sees who is responsible
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  perform pg_temp.ok((select assignee_member_id from public.tasks where id = t) = pg_temp.g('gma'),
                     'T2 other members see the assignment');
  perform pg_temp.ok((select count(*) from public.task_activity where task_id = t
                      and action in ('created', 'requested', 'declined', 'accepted')) = 5,
                     'T2 history records requested/declined/accepted');
  perform pg_temp.as_admin();
end $$;

-- ---------------------------------------------------------------- Tests 4 & 5: escalation, then stop on accept
do $$
declare h uuid := pg_temp.g('h'); t uuid; d date; fires text[];
begin
  d := (now() at time zone 'America/Los_Angeles')::date + 1;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  t := public.create_task(h, 'Pick up dry cleaning', (d + time '15:00') at time zone 'America/Los_Angeles',
                          30, 'errand');
  perform pg_temp.s('open', t);
  perform pg_temp.as_admin();
  select array_agg(to_char(fire_at at time zone 'America/Los_Angeles', 'HH24:MI') order by fire_at) into fires
  from public.scheduled_notifications where task_id = t and kind = 'escalation' and status = 'pending';
  perform pg_temp.ok(fires = array['11:00', '13:00', '14:00', '14:30'],
                     'T4 unassigned 3 PM task escalates at 11:00, 13:00, 14:00, 14:30 (got ' || fires::text || ')');

  -- a member is asked, then accepts → escalation stops
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a3');
  perform public.claim_task(t);
  perform pg_temp.as_admin();
  perform pg_temp.ok((select count(*) from public.scheduled_notifications where task_id = t
                      and kind = 'escalation' and status = 'pending') = 0,
                     'T5 accepting cancels all pending escalations');
  perform pg_temp.ok((select count(*) from public.scheduled_notifications where task_id = t
                      and kind = 'task_reminder' and status = 'pending') = 1,
                     'T5 owner gets a 5-minute reminder instead');
end $$;

-- ---------------------------------------------------------------- escalation delivery (fire now)
do $$
declare h uuid := pg_temp.g('h'); t uuid; n1 int; n2 int;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  t := public.create_task(h, 'Return library books', now() + interval '20 minutes', 15, 'errand');
  perform pg_temp.as_admin();
  -- offsets 240/120/60 are past; only the 30-minute tier... is also past (20 min away) → none scheduled
  perform pg_temp.ok((select count(*) from public.scheduled_notifications where task_id = t
                      and kind = 'escalation') = 0, 'escalations in the past are not created');
  -- Dad is busy right now
  insert into public.availability_blocks (household_id, member_id, starts_at, ends_at, state)
  values (h, pg_temp.g('dad'), now() - interval '1 hour', now() + interval '2 hours', 'unavailable');
  -- simulate a tier that is due right now
  update public.households set escalation_offsets = '{19}' where id = h;
  update public.scheduled_notifications set fire_at = now() - interval '1 second'
   where task_id = t and kind = 'escalation' and status = 'pending';
  perform internal.process_due_notifications();
  select count(*) into n1 from public.notifications where task_id = t and kind = 'escalation';
  perform internal.process_due_notifications();
  select count(*) into n2 from public.notifications where task_id = t and kind = 'escalation';
  perform pg_temp.ok(n1 >= 1, 'escalation delivered to at least one member (' || n1 || ')');
  perform pg_temp.ok(n1 = n2, 'processing twice does not duplicate notifications');
  perform pg_temp.ok(not exists (select 1 from public.notifications n where task_id = t and kind = 'escalation'
                     and member_id = pg_temp.g('dad')), 'unavailable Dad is not pinged (only available/relevant)');
  update public.households set escalation_offsets = '{240,120,60,30}' where id = h;
end $$;

-- ---------------------------------------------------------------- Tests 6 & 7: potty timer
do $$
declare p uuid := pg_temp.g('pet'); base timestamp; st record; tz text := 'America/Los_Angeles';
begin
  base := ((now() at time zone tz)::date - 1)::timestamp;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  perform public.log_dog_care(p, 'potty', 'pee', (base + time '12:15') at time zone tz);
  select * into st from public.pet_status(p);
  perform pg_temp.ok(to_char(st.potty_due_at at time zone tz, 'HH24:MI') = '15:15',
                     'T6 outing at 12:15 → next potty 3:15 PM');
  perform public.log_dog_care(p, 'potty', 'none', (base + time '15:20') at time zone tz);
  select * into st from public.pet_status(p);
  perform pg_temp.ok(to_char(st.potty_due_at at time zone tz, 'HH24:MI') = '15:15',
                     'T7 unsuccessful outing does not reset the success timer');
  perform pg_temp.ok(to_char(st.retry_due_at at time zone tz, 'HH24:MI') = '16:05',
                     'T7 unsuccessful outing schedules a shorter retry (45 min)');
  perform public.log_dog_care(p, 'potty', 'both', (base + time '15:45') at time zone tz);
  select * into st from public.pet_status(p);
  perform pg_temp.ok(to_char(st.potty_due_at at time zone tz, 'HH24:MI') = '18:45'
                     and st.retry_due_at is null, 'T6 outing at 3:45 PM moves next reminder to 6:45 PM');
  perform pg_temp.as_admin();
  perform pg_temp.ok((select count(*) from public.scheduled_notifications where pet_id = p
                      and status = 'pending') = 1
                     and not exists (select 1 from public.notifications where pet_id = p),
                     'back-logged outings leave exactly one pending reminder and no instant alerts');
  update public.households set potty_interval_min = 120 where id = pg_temp.g('h');
  select * into st from public.pet_status(p);
  perform pg_temp.ok(to_char(st.potty_due_at at time zone tz, 'HH24:MI') = '17:45',
                     'changing the interval recalculates from the last success');
  update public.households set potty_interval_min = 180 where id = pg_temp.g('h');
end $$;

-- potty task auto-completes when a success is logged
do $$
declare p uuid := pg_temp.g('pet'); t uuid;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  t := public.request_next_potty(p, pg_temp.g('dad'), 'Your turn');
  perform pg_temp.ok((select status from public.tasks where id = t) = 'requested', 'next potty break requested');
  perform public.log_dog_care(p, 'potty', 'pee');
  perform pg_temp.ok((select status from public.tasks where id = t) = 'completed',
                     'logging a successful potty completes the open potty task');
  perform pg_temp.as_admin();
end $$;

-- ---------------------------------------------------------------- Test 8: recurring history
do $$
declare h uuid := pg_temp.g('h'); s0 uuid; s1 uuid; old public.recurring_schedules;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  insert into public.recurring_schedules (household_id, member_id, title, days_of_week, start_time,
                                          end_time, state, effective_from)
  values (h, pg_temp.g('dad'), 'Gym', '{1,3}', '17:00', '18:00', 'busy', current_date - 60)
  returning id into s0;
  s1 := public.update_recurring_schedule(s0, 'Gym', '{2,4}', '18:00', '19:00', 'busy');
  select * into old from public.recurring_schedules where id = s0;
  perform pg_temp.ok(old.days_of_week = '{1,3}' and old.start_time = '17:00' and old.effective_to is not null,
                     'T8 old schedule row kept unchanged, just closed');
  perform pg_temp.ok((select replaces_id from public.recurring_schedules where id = s1) = s0,
                     'T8 new row links to the version it replaced');
  -- a past Monday still shows the old gym time
  perform pg_temp.ok(exists (select 1 from public.schedule_occurrences(h,
      now() - interval '14 days', now() - interval '7 days', pg_temp.g('dad'))
      where title = 'Gym' and to_char(starts_at at time zone 'America/Los_Angeles', 'HH24:MI') = '17:00'),
    'T8 past weeks still expand with the old schedule');
  begin
    update public.recurring_schedules set start_time = '06:00' where id = s0;
    if found then raise exception 'FAILED: in-place edit allowed'; end if;
    raise notice 'ok - T8 in-place edits are blocked by RLS';
  end;
  perform pg_temp.as_admin();
end $$;

-- ---------------------------------------------------------------- Test 13: concurrent edits
do $$
declare t uuid := pg_temp.g('pickup'); v0 int; a public.tasks;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  select version into v0 from public.tasks where id = t;
  a := public.update_task(t, v0, '{"notes":"Bring snacks"}');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  begin
    perform public.update_task(t, v0, '{"location":"Side gate"}');
    raise exception 'FAILED: stale write accepted';
  exception when sqlstate 'P0409' then
    raise notice 'ok - T13 second writer with a stale version gets a conflict instead of overwriting';
  end;
  perform public.update_task(t, a.version, '{"location":"Side gate"}');
  perform pg_temp.ok((select notes = 'Bring snacks' and location = 'Side gate' from public.tasks where id = t),
                     'T13 both edits are kept after reloading');
  perform pg_temp.as_admin();
end $$;

-- ---------------------------------------------------------------- Test 15: completion cancels reminders
do $$
declare t uuid := pg_temp.g('pickup');
begin
  perform pg_temp.ok((select count(*) from public.scheduled_notifications where task_id = t and status = 'pending'
                      and kind in ('task_reminder', 'escalation')) > 0, 'T15 accepted task has pending reminders');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a3');
  perform public.complete_task(t);
  perform pg_temp.as_admin();
  perform pg_temp.ok((select count(*) from public.scheduled_notifications where task_id = t and status = 'pending'
                      and kind in ('task_reminder', 'escalation')) = 0, 'T15 completing cancels future reminders');
end $$;

-- recurring task spawns the next instance as a request (never a silent assignment)
do $$
declare h uuid := pg_temp.g('h'); t uuid; nxt public.tasks;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  t := public.create_task(h, 'Take out trash', now() + interval '1 day', 10, 'chore',
                          p_recurrence => '{"freq":"weekly","days":[2]}', p_mode => 'self');
  perform public.complete_task(t);
  select * into nxt from public.tasks where series_id = t and id <> t;
  perform pg_temp.ok(nxt.id is not null and nxt.status = 'requested' and nxt.assignee_member_id is null
                     and extract(dow from nxt.due_at at time zone 'America/Los_Angeles') = 2,
                     'recurring task: next Tuesday instance created and requested, not assigned');
  perform pg_temp.as_admin();
end $$;

-- ---------------------------------------------------------------- Test 16: household isolation
insert into storage.objects (bucket_id, name, owner_id)
values ('household-files', current_setting('t.h') || '/tasks/slip.pdf', '00000000-0000-0000-0000-0000000000a1');
do $$
declare h uuid := pg_temp.g('h'); n int;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  select count(*) into n from storage.objects where bucket_id = 'household-files';
  perform pg_temp.ok(n = 1, 'T16 household member can see household file');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000b1');
  select count(*) into n from storage.objects where bucket_id = 'household-files';
  perform pg_temp.ok(n = 0, 'T16 outsider cannot see household files');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000b1');
  select count(*) into n from public.tasks where household_id = h;
  perform pg_temp.ok(n = 0, 'T16 outsider sees no tasks');
  select count(*) into n from public.household_members where household_id = h;
  perform pg_temp.ok(n = 0, 'T16 outsider sees no members');
  select count(*) into n from public.dog_care_logs where household_id = h;
  perform pg_temp.ok(n = 0, 'T16 outsider sees no dog logs');
  select count(*) into n from public.availability_blocks where household_id = h;
  perform pg_temp.ok(n = 0, 'T16 outsider sees no availability');
  select count(*) into n from public.suggest_assignees(pg_temp.g('hb'), now(), now() + interval '1 hour');
  perform pg_temp.ok(n = 1, 'T16 outsider only sees own household in suggestions');
  begin
    perform public.suggest_assignees(h, now(), now() + interval '1 hour');
    raise exception 'FAILED: outsider read availability';
  exception when sqlstate '42501' then raise notice 'ok - T16 outsider cannot query availability';
  end;
  select count(*) into n from public.household_busy(h, now() - interval '30 days', now() + interval '30 days');
  perform pg_temp.ok(n = 0, 'T16 outsider gets no busy times');
  begin
    perform public.complete_task(pg_temp.g('open'));
    raise exception 'FAILED: outsider completed a task';
  exception when sqlstate '42501' then raise notice 'ok - T16 outsider cannot change tasks';
  end;
  begin
    insert into public.availability_blocks (household_id, member_id, starts_at, ends_at)
    values (h, pg_temp.g('dad'), now(), now() + interval '1 hour');
    raise exception 'FAILED: outsider inserted a block';
  exception when insufficient_privilege then raise notice 'ok - T16 outsider cannot write';
  end;
  perform pg_temp.as_admin();
end $$;

-- private events show only as busy to others
do $$
declare h uuid := pg_temp.g('h'); e uuid;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  insert into public.calendar_events (household_id, owner_member_id, title, starts_at, ends_at, visibility)
  values (h, pg_temp.g('dad'), 'Therapy', now() + interval '3 days', now() + interval '3 days 1 hour', 'private')
  returning id into e;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  perform pg_temp.ok(not exists (select 1 from public.calendar_events where id = e),
                     'private event details hidden from other members');
  perform pg_temp.ok(exists (select 1 from public.household_busy(h, now() + interval '3 days',
                     now() + interval '4 days') where source_id = e and title = 'Busy'),
                     'private event still shows as Busy for availability');
  perform pg_temp.as_admin();
end $$;

-- non-admins cannot escalate their role
do $$
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  begin
    update public.household_members set role = 'admin' where id = pg_temp.g('dad');
    raise exception 'FAILED: self-promotion allowed';
  exception when raise_exception then
    if sqlerrm like 'FAILED%' then raise; end if;
    raise notice 'ok - adults cannot make themselves admin';
  end;
  perform pg_temp.as_admin();
end $$;

-- demo household is labelled and separate
do $$
declare d uuid;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000b1');
  d := public.create_demo_household('America/New_York');
  perform pg_temp.ok((select is_demo from public.households where id = d), 'demo household flagged is_demo');
  perform pg_temp.ok((select count(*) from public.household_members where household_id = d) = 5,
                     'demo household has 2 adults + 3 kids');
  perform pg_temp.as_admin();
end $$;

-- overdue + briefings run without AI and without errors
do $$
declare h uuid := pg_temp.g('h'); t uuid; b record;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  t := public.create_task(h, 'Sign permission slip', now() - interval '10 minutes', 5, 'general', p_mode => 'self');
  perform pg_temp.as_admin();
  perform internal.mark_overdue();
  perform pg_temp.ok((select status from public.tasks where id = t) = 'overdue', 'past-due accepted task becomes overdue');
  select * into b from internal.briefing_text(pg_temp.g('mom'), 'briefing_morning');
  perform pg_temp.ok(b.body is not null and b.title like 'Good morning%', 'morning briefing text builds');
  select * into b from internal.briefing_text(pg_temp.g('mom'), 'briefing_evening');
  perform pg_temp.ok(b.body like '%Tomorrow%', 'evening summary text builds');
  perform internal.run_minutely();
  raise notice 'ok - minutely job runs';
end $$;

rollback;
\echo 'ALL SCENARIOS PASSED'
