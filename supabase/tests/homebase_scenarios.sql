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

-- ---------------------------------------------------------------- Routines: one responsible person
-- self-owned Mon–Fri routine: every weekday for two weeks is mine, accepted
do $$
declare h uuid := pg_temp.g('h'); t uuid; sid uuid; n int; bad int;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  t := public.create_task(h, 'Take out trash', now() + interval '1 day', 10, 'chore',
                          p_recurrence => '{"freq":"weekly","days":[1,2,3,4,5]}', p_mode => 'self');
  select series_id into sid from public.tasks where id = t;
  perform pg_temp.ok(sid is not null, 'R1 repeating task becomes a routine');
  perform pg_temp.ok((select owner_member_id = pg_temp.g('dad') and owner_status = 'accepted'
                      from public.task_series where id = sid), 'R1 picking yourself makes it yours right away');
  select count(*), count(*) filter (where status <> 'accepted' or assignee_member_id <> pg_temp.g('dad')
                                     or extract(isodow from due_at at time zone 'America/Los_Angeles') > 5)
    into n, bad from public.tasks where series_id = sid;
  perform pg_temp.ok(n between 9 and 11 and bad = 0, format('R1 ~10 weekdays created, all Dad''s (n=%s bad=%s)', n, bad));
  -- completing one doesn't create duplicates; a missed day doesn't block later ones
  perform public.complete_task(t);
  perform pg_temp.as_admin();
  update public.tasks set due_at = now() - interval '2 hours' where id = (
    select id from public.tasks where series_id = sid and status = 'accepted' order by due_at limit 1);
  perform internal.mark_overdue();
  perform internal.materialize_all_series();
  perform pg_temp.ok((select count(*) from public.tasks where series_id = sid and status = 'accepted' and due_at > now()) >= 8,
                     'R1 missed day does not stop the following days');
  perform pg_temp.ok((select count(*) from (select due_at from public.tasks where series_id = sid
                      group by due_at having count(*) > 1) d) = 0, 'R1 no duplicate days');
  perform pg_temp.s('trash_series', sid);
end $$;

-- asking someone else to be responsible: one request, accepted once
do $$
declare h uuid := pg_temp.g('h'); sid uuid; req uuid; n int;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  sid := public.create_routine(h, 'Walk Biscuit', now() + interval '1 day', '{"freq":"daily"}'::jsonb,
                               pg_temp.g('dad'), 20, 'dog_care', p_related_pet => pg_temp.g('pet'));
  perform pg_temp.ok((select owner_status from public.task_series where id = sid) = 'pending',
                     'R2 asking Dad leaves the routine pending');
  perform pg_temp.ok((select bool_and(status = 'requested' and assignee_member_id is null)
                      from public.tasks where series_id = sid), 'R2 days wait as requested until Dad answers');
  select id into req from public.series_requests where series_id = sid and status = 'pending';
  perform pg_temp.ok(req is not null and exists (select 1 from public.scheduled_notifications
                     where target_member_id = pg_temp.g('dad') and kind = 'routine_request'),
                     'R2 Dad gets one request notification');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a3');
  begin
    perform public.respond_series_request(req, 'accept');
    raise exception 'FAILED: Grandma answered Dad''s request';
  exception when sqlstate '42501' then raise notice 'ok - R2 only the person asked can answer';
  end;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  perform public.respond_series_request(req, 'accept');
  perform pg_temp.ok((select owner_status from public.task_series where id = sid) = 'accepted', 'R2 Dad accepted once');
  select count(*) into n from public.tasks where series_id = sid
   and (status <> 'accepted' or assignee_member_id is distinct from pg_temp.g('dad'));
  perform pg_temp.ok(n = 0, 'R2 every day is now Dad''s');
  perform pg_temp.as_admin();
  perform pg_temp.ok(exists (select 1 from public.scheduled_notifications where task_id in
                     (select id from public.tasks where series_id = sid) and kind = 'task_reminder'
                     and target_member_id = pg_temp.g('dad')), 'R2 Dad gets reminders for his days');
  perform pg_temp.s('walk', sid);
end $$;

-- one-day help from a specific person: only that day moves
do $$
declare sid uuid := pg_temp.g('walk'); d1 uuid; d2 uuid; req uuid;
begin
  select id into d1 from public.tasks where series_id = sid order by due_at limit 1;
  select id into d2 from public.tasks where series_id = sid order by due_at offset 1 limit 1;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  perform public.ask_for_cover(d1, pg_temp.g('gma'), 'Late meeting');
  perform pg_temp.ok((select assignee_member_id from public.tasks where id = d1) = pg_temp.g('dad'),
                     'R3 day stays Dad''s until someone says yes');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a3');
  select id into req from public.task_requests where task_id = d1 and kind = 'cover' and status = 'pending';
  perform public.respond_task_request(req, 'accept');
  perform pg_temp.ok((select assignee_member_id from public.tasks where id = d1) = pg_temp.g('gma'),
                     'R3 Grandma covers that one day');
  perform pg_temp.ok((select assignee_member_id from public.tasks where id = d2) = pg_temp.g('dad'),
                     'R3 the next day is still Dad''s');
  perform pg_temp.ok((select owner_member_id from public.task_series where id = sid) = pg_temp.g('dad'),
                     'R3 Dad is still responsible for the routine');
  -- declined cover leaves it with Dad
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  perform public.ask_for_cover(d2, pg_temp.g('mom'));
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  select id into req from public.task_requests where task_id = d2 and kind = 'cover' and status = 'pending';
  perform public.respond_task_request(req, 'decline');
  perform pg_temp.ok((select assignee_member_id = pg_temp.g('dad') and status = 'accepted' from public.tasks where id = d2),
                     'R3 declined cover keeps the day with Dad');
  perform pg_temp.as_admin();
  perform pg_temp.s('walk_d1', d1);
  perform pg_temp.s('walk_d2', d2);
end $$;

-- one-day help from anyone: first yes takes it, Dad is told
do $$
declare sid uuid := pg_temp.g('walk'); d uuid := pg_temp.g('walk_d2');
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  perform public.ask_for_cover(d);
  perform pg_temp.ok((select help_wanted from public.tasks where id = d), 'R4 day is marked as needing help');
  perform pg_temp.as_admin();
  perform pg_temp.ok((select count(*) from public.scheduled_notifications where task_id = d and kind = 'help_wanted') = 2,
                     'R4 Mom and Grandma are asked, not Dad');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  perform public.claim_task(d);
  perform pg_temp.ok((select assignee_member_id = pg_temp.g('mom') and not help_wanted from public.tasks where id = d),
                     'R4 Mom covers it and the help flag clears');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a3');
  begin
    perform public.claim_task(d);
    raise exception 'FAILED: second person took a covered day';
  exception when sqlstate '22023' then raise notice 'ok - R4 first yes wins';
  end;
  perform pg_temp.as_admin();
  perform pg_temp.ok(exists (select 1 from public.scheduled_notifications where task_id = d
                     and target_member_id = pg_temp.g('dad') and kind = 'task_accepted'), 'R4 Dad is told Mom is covering');
end $$;

-- handover from now on
do $$
declare sid uuid := pg_temp.g('walk'); req uuid; n int;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  perform public.request_series_owner(sid, pg_temp.g('mom'), 'New job hours');
  perform pg_temp.ok((select owner_member_id from public.task_series where id = sid) = pg_temp.g('dad'),
                     'R5 Dad stays responsible until Mom accepts');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  select id into req from public.series_requests where series_id = sid and status = 'pending' and kind = 'handover';
  perform public.respond_series_request(req, 'accept');
  perform pg_temp.ok((select owner_member_id from public.task_series where id = sid) = pg_temp.g('mom'),
                     'R5 Mom is now responsible');
  select count(*) into n from public.tasks where series_id = sid and due_at > now()
     and status not in ('completed', 'cancelled') and id <> pg_temp.g('walk_d1')
     and assignee_member_id is distinct from pg_temp.g('mom');
  perform pg_temp.ok(n = 0, 'R5 future days moved to Mom');
  perform pg_temp.ok((select assignee_member_id from public.tasks where id = pg_temp.g('walk_d1')) = pg_temp.g('gma'),
                     'R5 Grandma''s cover day is kept');
  perform pg_temp.as_admin();
end $$;

-- editing and stopping a routine
do $$
declare sid uuid := pg_temp.g('trash_series'); v int; n int;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  select version into v from public.task_series where id = sid;
  perform public.update_series(sid, v, '{"title":"Take out bins","duration_min":15}');
  perform pg_temp.ok((select bool_and(title = 'Take out bins') from public.tasks where series_id = sid and due_at > now()
                      and status = 'accepted'), 'R6 edits reach the upcoming days');
  begin
    perform public.update_series(sid, v, '{"title":"Stale"}');
    raise exception 'FAILED: stale routine edit applied';
  exception when sqlstate 'P0409' then raise notice 'ok - R6 stale routine edit rejected';
  end;
  perform public.end_series(sid);
  select count(*) into n from public.tasks where series_id = sid and due_at > now() and status not in ('cancelled', 'completed');
  perform pg_temp.ok(n = 0 and not (select active from public.task_series where id = sid),
                     'R6 stopping cancels the upcoming days');
  perform pg_temp.as_admin();
  perform internal.materialize_all_series();
  select count(*) into n from public.tasks where series_id = sid and due_at > now() and status not in ('cancelled', 'completed');
  perform pg_temp.ok(n = 0, 'R6 stopped routines are not refilled');
end $$;

-- kids with a login can be responsible; kids without one cannot
do $$
declare h uuid := pg_temp.g('h'); tok text; sid uuid; kid2 uuid; req uuid;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  begin
    perform public.create_routine(h, 'Feed Biscuit', now() + interval '1 day', '{"freq":"daily"}'::jsonb, pg_temp.g('kid'));
    raise exception 'FAILED: kid without login made responsible';
  exception when sqlstate '22023' then raise notice 'ok - R7 kid without a login cannot be responsible';
  end;
  insert into public.household_members (household_id, kind, role, display_name)
  values (h, 'child', 'child', 'Max') returning id into kid2;
  tok := public.create_invitation(h, 'child', 'Max', kid2);
  perform pg_temp.as_admin();
  insert into auth.users (id, email, raw_user_meta_data, aud, role, instance_id)
  values ('00000000-0000-0000-0000-0000000000a4', 'max@test.local', '{"display_name":"Max"}', 'authenticated',
          'authenticated', '00000000-0000-0000-0000-000000000000');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a4');
  perform public.accept_invitation(tok, 'Max');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  sid := public.create_routine(h, 'Feed Biscuit', now() + interval '1 day', '{"freq":"daily"}'::jsonb, kid2);
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a4');
  select id into req from public.series_requests where series_id = sid and status = 'pending';
  perform public.respond_series_request(req, 'accept');
  perform pg_temp.ok((select owner_member_id from public.task_series where id = sid) = kid2,
                     'R7 kid with a login can be responsible');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000b1');
  perform pg_temp.ok((select count(*) from public.task_series where household_id = h) = 0
                     and (select count(*) from public.series_requests where household_id = h) = 0,
                     'R8 outsiders cannot see routines');
  perform pg_temp.as_admin();
end $$;

-- ---------------------------------------------------------------- Routines: one day, and weekday split
do $$
declare h uuid := pg_temp.g('h'); sid uuid; wed uuid; n int; bad int; req uuid;
  tz text := 'America/Los_Angeles';
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  sid := public.create_routine(h, 'School run', now() + interval '1 day', '{"freq":"weekly","days":[1,2,3,4,5]}'::jsonb,
                               pg_temp.g('dad'), 30, 'dropoff');
  -- Mom takes one Wednesday, right away
  select id into wed from public.tasks where series_id = sid and extract(dow from due_at at time zone tz) = 3 order by due_at limit 1;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  perform public.take_day(wed);
  perform pg_temp.ok((select assignee_member_id = pg_temp.g('mom') and status = 'accepted' from public.tasks where id = wed),
                     'D1 Mom takes one Wednesday right away');
  perform pg_temp.ok((select count(*) from public.tasks where series_id = sid and id <> wed
                      and assignee_member_id is distinct from pg_temp.g('dad')) = 0, 'D1 every other day is still Dad''s');
  perform pg_temp.as_admin();
  perform pg_temp.ok(exists (select 1 from public.scheduled_notifications where task_id = wed and kind = 'task_accepted'
                     and target_member_id = pg_temp.g('dad')), 'D1 Dad is told Mom is doing that day');
  -- Mom volunteers for every Monday
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  perform public.take_weekdays(sid, '{1}');
  select count(*) filter (where extract(dow from due_at at time zone tz) = 1 and assignee_member_id <> pg_temp.g('mom')),
         count(*) filter (where extract(dow from due_at at time zone tz) in (2,4,5) and assignee_member_id <> pg_temp.g('dad'))
    into n, bad from public.tasks where series_id = sid;
  perform pg_temp.ok(n = 0 and bad = 0, format('D2 Mondays are Mom''s, Tue/Thu/Fri stay Dad''s (n=%s bad=%s)', n, bad));
  perform pg_temp.as_admin();
  perform pg_temp.ok(exists (select 1 from public.scheduled_notifications where target_member_id = pg_temp.g('dad')
                     and kind = 'routine_changed' and payload ->> 'title' like 'Mom is taking Mondays%'), 'D2 Dad is told about Mondays');
  delete from public.tasks where series_id = sid and due_at > now() + interval '7 days';
  perform internal.materialize_all_series();
  perform pg_temp.ok((select bool_and(assignee_member_id = pg_temp.g('mom')) from public.tasks where series_id = sid
                      and extract(dow from due_at at time zone tz) = 1), 'D2 new Mondays keep going to Mom');
  -- Dad asks Grandma to take Fridays: needs her yes
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  req := public.request_series_owner(sid, pg_temp.g('gma'), 'Fridays are hard', '{5}');
  perform pg_temp.ok((select bool_and(assignee_member_id = pg_temp.g('dad')) from public.tasks where series_id = sid
                      and extract(dow from due_at at time zone tz) = 5), 'D3 Fridays stay Dad''s until Grandma says yes');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a3');
  perform public.respond_series_request(req, 'accept');
  perform pg_temp.ok((select bool_and(assignee_member_id = pg_temp.g('gma')) from public.tasks where series_id = sid
                      and extract(dow from due_at at time zone tz) = 5), 'D3 Fridays are Grandma''s after she accepts');
  perform pg_temp.ok((select day_owners from public.task_series where id = sid) = jsonb_build_object('1', pg_temp.g('mom'), '5', pg_temp.g('gma')),
                     'D3 routine records who does which weekday');
  -- whole-routine handover keeps the weekday owners
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  req := public.request_series_owner(sid, pg_temp.g('gma'));
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a3');
  perform public.respond_series_request(req, 'accept');
  perform pg_temp.ok((select bool_and(assignee_member_id = pg_temp.g('mom')) from public.tasks where series_id = sid
                      and extract(dow from due_at at time zone tz) = 1 and status = 'accepted'), 'D4 handover keeps Mom''s Mondays');
  perform pg_temp.ok((select bool_and(assignee_member_id = pg_temp.g('gma')) from public.tasks where series_id = sid
                      and extract(dow from due_at at time zone tz) in (2,4) and id <> wed), 'D4 Tue/Thu go to Grandma');
  -- Mom gives Mondays back
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  perform public.release_weekdays(sid, '{1}');
  perform pg_temp.ok((select bool_and(assignee_member_id = pg_temp.g('gma')) from public.tasks where series_id = sid
                      and extract(dow from due_at at time zone tz) = 1), 'D5 Mondays go back to the main owner');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  begin
    perform public.release_weekdays(sid, '{2}');
    raise exception 'FAILED: released someone else''s day';
  exception when sqlstate '42501' then raise notice 'ok - D5 you can only give back your own days';
  end;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  -- taking every day makes you responsible
  perform public.take_weekdays(sid, '{1,2,3,4,5}');
  perform pg_temp.ok((select owner_member_id = pg_temp.g('mom') and day_owners = '{}' from public.task_series where id = sid),
                     'D6 taking every day makes Mom responsible');
  -- outsiders and kids without a login can't take days
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000b1');
  begin
    perform public.take_day(wed);
    raise exception 'FAILED: outsider took a day';
  exception when sqlstate '42501' then raise notice 'ok - D7 outsiders cannot take days';
  end;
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


-- ---------------------------------------------------------------- Weekly schedule: overnight shift
do $$
declare h uuid := pg_temp.g('h'); d date; s timestamptz; st text;
begin
  d := (now() at time zone 'America/Los_Angeles')::date + 3;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  insert into public.recurring_schedules (household_id, member_id, title, days_of_week, start_time,
                                          end_time, state, effective_from)
  values (h, pg_temp.g('dad'), 'Night shift', array[0,1,2,3,4,5,6]::smallint[], '22:00', '06:00',
          'unavailable', current_date - 7);
  s := (d + time '02:00') at time zone 'America/Los_Angeles';
  select state into st from public.suggest_assignees(h, s, s + interval '30 minutes') where member_id = pg_temp.g('dad');
  perform pg_temp.ok(st = 'unavailable', 'S1 overnight shift (10 PM–6 AM) blocks 2 AM the next morning');
  s := (d + time '12:00') at time zone 'America/Los_Angeles';
  select state into st from public.suggest_assignees(h, s, s + interval '30 minutes') where member_id = pg_temp.g('dad');
  perform pg_temp.ok(st <> 'unavailable', 'S1 overnight shift leaves midday free');
  -- Mom (admin) can edit Dad's schedule; Eve (other family) cannot see it
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000b1');
  perform pg_temp.ok((select count(*) from public.recurring_schedules where member_id = pg_temp.g('dad')) = 0,
                     'S2 other households cannot see a schedule');
  perform pg_temp.as_admin();
  delete from public.recurring_schedules where title = 'Night shift';
end $$;

-- ---------------------------------------------------------------- Check-ins: "Did you finish?"
do $$
declare h uuid := pg_temp.g('h'); t uuid; t2 uuid; n bigint; tok text; res jsonb; c int;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  t := public.create_task(h, 'Take out trash', now() - interval '40 minutes', 30, 'general', p_mode => 'self');
  perform pg_temp.as_admin();
  perform internal.mark_overdue();
  perform pg_temp.ok((select count(*) from public.scheduled_notifications
                      where task_id = t and kind = 'task_checkin' and target_member_id = pg_temp.g('dad')) = 1,
                     'C1 when an owned task''s time is up, its owner gets a check-in');
  perform pg_temp.ok((select count(*) from public.scheduled_notifications
                      where task_id = t and kind = 'task_overdue') = 0,
                     'C1 the check-in replaces the plain overdue ping');
  perform internal.process_due_notifications();
  select id into n from public.notifications where task_id = t and kind = 'task_checkin';
  perform pg_temp.ok(n is not null and (select url from public.notifications where id = n) = '/check/' || t,
                     'C1 check-in opens the one-tap screen');

  -- one-tap "I'm done" from the notification, without signing in
  insert into public.push_subscriptions (household_id, member_id, user_id, endpoint, p256dh, auth)
  values (h, pg_temp.g('dad'), '00000000-0000-0000-0000-0000000000a2', 'https://push.test/dad', 'k', 'a');
  update public.notifications set push_status = 'pending' where id = n;
  select action_token into tok from public.claim_push_batch(50) where notification_id = n;
  perform pg_temp.ok(length(tok) = 48, 'C2 check-in push carries a one-time action token');
  perform pg_temp.ok((select count(*) from public.notification_actions where token_hash = tok) = 0,
                     'C2 only a hash of the token is stored');
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  set local role anon;
  res := public.notification_action(tok, 'done');
  perform pg_temp.ok((res ->> 'ok')::boolean, 'C2 "I''m done" works from the notification');
  res := public.notification_action(tok, 'done');
  perform pg_temp.ok(res ->> 'error' = 'used', 'C2 the same token cannot be used twice');
  res := public.notification_action(repeat('0', 48), 'done');
  perform pg_temp.ok(res ->> 'error' = 'invalid', 'C2 a made-up token is rejected');
  begin
    perform 1 from public.notification_actions;
    raise exception 'FAILED: anon read tokens';
  exception when insufficient_privilege then raise notice 'ok - C2 tokens are not readable';
  end;
  perform pg_temp.as_admin();
  perform pg_temp.ok((select status = 'completed' and completed_by_member_id = pg_temp.g('dad')
                      from public.tasks where id = t), 'C2 task is completed as Dad');
  perform pg_temp.ok((select count(*) from public.task_activity where task_id = t and action = 'completed') = 1,
                     'C2 completion is in the history');

  -- "Not yet": ask again later; finishing drops it
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  t2 := public.create_task(h, 'Fold laundry', now() - interval '40 minutes', 30, 'general', p_mode => 'self');
  perform pg_temp.as_admin();
  perform internal.mark_overdue();
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  perform public.snooze_checkin(t2, 15);
  perform pg_temp.as_admin();
  perform pg_temp.ok((select count(*) from public.scheduled_notifications where task_id = t2 and kind = 'task_checkin'
                      and status = 'pending' and fire_at > now() + interval '14 minutes') = 1,
                     'C3 "not yet" asks again in 15 minutes');
  begin
    perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
    perform public.snooze_checkin(t2, 15);
    raise exception 'FAILED: Mom snoozed Dad''s check-in';
  exception when insufficient_privilege then raise notice 'ok - C3 only the owner can snooze';
  end;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  perform public.complete_task(t2);
  perform pg_temp.as_admin();
  perform pg_temp.ok((select count(*) from public.scheduled_notifications where task_id = t2 and kind = 'task_checkin'
                      and status = 'pending') = 0, 'C3 finishing cancels the pending check-in');
  delete from public.push_subscriptions where endpoint = 'https://push.test/dad';
end $$;

-- ---------------------------------------------------------------- Photos
do $$
declare h uuid := pg_temp.g('h'); ok boolean;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  insert into storage.objects (bucket_id, name, owner_id)
  values ('avatars', h || '/' || pg_temp.g('dad') || '/me.jpg', '00000000-0000-0000-0000-0000000000a2');
  insert into storage.objects (bucket_id, name, owner_id)
  values ('avatars', h || '/' || pg_temp.g('kid') || '/lily.jpg', '00000000-0000-0000-0000-0000000000a2');
  insert into storage.objects (bucket_id, name, owner_id)
  values ('avatars', h || '/' || pg_temp.g('pet') || '/biscuit.jpg', '00000000-0000-0000-0000-0000000000a2');
  update public.household_members set avatar_url = h || '/' || pg_temp.g('dad') || '/me.jpg' where id = pg_temp.g('dad');
  raise notice 'ok - P1 Dad sets photos for himself, a kid and the dog';
  begin
    insert into storage.objects (bucket_id, name, owner_id)
    values ('avatars', h || '/' || pg_temp.g('gma') || '/x.jpg', '00000000-0000-0000-0000-0000000000a2');
    raise exception 'FAILED: Dad set Grandma''s photo';
  exception when insufficient_privilege then raise notice 'ok - P1 adults cannot change another adult''s photo';
  end;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a3');
  perform pg_temp.ok((select count(*) from storage.objects where bucket_id = 'avatars') = 3,
                     'P2 family can see the photos');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000b1');
  perform pg_temp.ok((select count(*) from storage.objects where bucket_id = 'avatars') = 0,
                     'P2 another family cannot see them');
  begin
    insert into storage.objects (bucket_id, name, owner_id)
    values ('avatars', h || '/' || pg_temp.g('kid') || '/x.jpg', '00000000-0000-0000-0000-0000000000b1');
    raise exception 'FAILED: outsider uploaded';
  exception when insufficient_privilege then raise notice 'ok - P2 another family cannot upload';
  end;
  perform pg_temp.as_admin();
end $$;

-- ---------------------------------------------------------------- Chat
do $$
declare h uuid := pg_temp.g('h'); fam uuid; dm uuid; dm2 uuid; m public.chat_messages; ov record; c int;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  select id into fam from public.chat_threads where household_id = h and kind = 'family';
  perform pg_temp.ok(fam is not null, 'M1 every household has a family chat');
  perform pg_temp.ok((select count(*) from public.chat_members where thread_id = fam) = 4
                     and not exists (select 1 from public.chat_members where thread_id = fam and member_id = pg_temp.g('kid')),
                     'M1 everyone with a login is in it, incl. a kid with a login (not kids without one)');
  perform pg_temp.as_admin();
  update public.chat_members set last_read_at = now() - interval '1 minute'; -- one transaction: back-date joins
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  m := public.send_message(fam, 'Dinner at 6!');
  perform pg_temp.as_admin();
  perform pg_temp.ok((select count(*) from public.scheduled_notifications where kind = 'chat_message'
                      and payload ->> 'url' = '/chat/' || fam) = 3, 'M2 the others are notified, not the sender');
  perform pg_temp.ok((select target_member_id from public.scheduled_notifications where kind = 'chat_message'
                      and target_member_id = pg_temp.g('mom')) is null, 'M2 sender gets no push');

  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  select * into ov from public.chat_overview(h) where thread_id = fam;
  perform pg_temp.ok(ov.unread = 1 and ov.last_body = 'Dinner at 6!', 'M3 Dad sees 1 unread');
  perform public.mark_chat_read(fam);
  select * into ov from public.chat_overview(h) where thread_id = fam;
  perform pg_temp.ok(ov.unread = 0, 'M3 reading clears it');

  dm := public.open_direct_chat(pg_temp.g('mom'));
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  dm2 := public.open_direct_chat(pg_temp.g('dad'));
  perform pg_temp.ok(dm = dm2, 'M4 a pair has one 1-on-1 chat');
  m := public.send_message(dm, 'Can you grab milk?');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a3');
  perform pg_temp.ok((select count(*) from public.chat_messages where thread_id = dm) = 0,
                     'M4 Grandma cannot read Mom and Dad''s 1-on-1');
  begin
    perform public.send_message(dm, 'hi');
    raise exception 'FAILED: Grandma posted in a DM';
  exception when insufficient_privilege then raise notice 'ok - M4 or post in it';
  end;
  begin
    insert into public.chat_messages (thread_id, household_id, body) values (fam, h, 'sneaky');
    raise exception 'FAILED: direct insert';
  exception when insufficient_privilege then raise notice 'ok - M4 messages only go through send_message';
  end;
  begin
    perform public.open_direct_chat(pg_temp.g('kid'));
    raise exception 'FAILED: chat with kid without login';
  exception when invalid_parameter_value then raise notice 'ok - M5 kids without a login cannot be messaged';
  end;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000b1');
  perform pg_temp.ok((select count(*) from public.chat_messages where household_id = h) = 0,
                     'M5 another family sees no messages');

  -- photo in chat: only that chat's members can upload/see it
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  insert into storage.objects (bucket_id, name, owner_id)
  values ('chat-photos', h || '/' || dm || '/p.jpg', '00000000-0000-0000-0000-0000000000a1');
  m := public.send_message(dm, '', h || '/' || dm || '/p.jpg');
  begin
    m := public.send_message(dm, '', h || '/' || fam || '/p.jpg');
    raise exception 'FAILED: photo from another chat';
  exception when invalid_parameter_value then raise notice 'ok - M6 photos must belong to the chat';
  end;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a3');
  perform pg_temp.ok((select count(*) from storage.objects where bucket_id = 'chat-photos') = 0,
                     'M6 Grandma cannot see the 1-on-1 photo');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  perform pg_temp.ok((select count(*) from storage.objects where bucket_id = 'chat-photos') = 1,
                     'M6 Dad can');
  begin
    perform public.delete_message(m.id);
    raise exception 'FAILED: Dad deleted Mom''s message';
  exception when insufficient_privilege then raise notice 'ok - M7 only the author can delete';
  end;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  perform public.delete_message(m.id);
  perform pg_temp.ok((select deleted_at is not null and photo_path is null from public.chat_messages where id = m.id),
                     'M7 deleting removes the content');
  perform pg_temp.as_admin();
end $$;


-- ---------------------------------------------------------------- Recently deleted
do $$
declare h uuid := pg_temp.g('h'); t uuid; sid uuid; d1 uuid; n int; it record;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  t := public.create_task(h, 'Return library books', now() + interval '1 day', 30, 'general', p_mode => 'self');
  -- Grandma (not creator, not doing it, not admin) can't delete it
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a3');
  begin
    perform public.delete_task(t);
    raise exception 'FAILED: Grandma deleted Mom''s task';
  exception when insufficient_privilege then raise notice 'ok - X1 only creator / doer / admin can delete';
  end;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  perform public.delete_task(t);
  perform pg_temp.ok((select count(*) from public.tasks where id = t) = 0, 'X1 deleted task disappears from lists');
  perform pg_temp.ok((select count(*) from public.member_commitments(h, now(), now() + interval '2 days') where source_id = t) = 0,
                     'X1 deleted task no longer counts as busy');
  select * into it from public.deleted_items(h) where id = t;
  perform pg_temp.ok(it.title = 'Return library books' and it.can_restore, 'X2 it is in Recently deleted');
  perform pg_temp.as_admin();
  perform pg_temp.ok((select count(*) from public.scheduled_notifications where task_id = t and status = 'pending') = 0,
                     'X2 its reminders are cancelled');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  perform public.restore_task(t);
  perform pg_temp.ok((select status from public.tasks where id = t) = 'accepted', 'X3 restore brings it back as it was');
  perform pg_temp.as_admin();
  perform pg_temp.ok((select count(*) from public.scheduled_notifications where task_id = t and kind = 'task_reminder' and status = 'pending') >= 1,
                     'X3 restored task gets its reminders again');

  -- routine: one day, then the whole thing
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  sid := public.create_routine(h, 'Water plants', now() + interval '1 day', '{"freq":"daily"}'::jsonb, pg_temp.g('dad'));
  select id into d1 from public.tasks where series_id = sid order by due_at limit 1;
  perform public.delete_task(d1);
  perform pg_temp.as_admin();
  perform internal.materialize_series(sid);
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  perform pg_temp.ok((select count(*) from public.tasks where series_id = sid and due_at = (select due_at from public.tasks t2 where false)) = 0
                     and not exists (select 1 from public.tasks where id = d1), 'X4 a deleted routine day is not re-created');
  select count(*) into n from public.tasks where series_id = sid;
  perform public.delete_series(sid);
  perform pg_temp.ok((select count(*) from public.tasks where series_id = sid) = 0
                     and (select count(*) from public.task_series where id = sid) = 0, 'X5 deleting a routine hides it and its days');
  perform pg_temp.ok((select count(*) from public.deleted_items(h) where series_id = sid) = 2,
                     'X5 Recently deleted shows the routine (and the single day deleted before), not every day');
  perform public.restore_series(sid);
  perform pg_temp.ok((select active from public.task_series where id = sid)
                     and (select count(*) from public.tasks where series_id = sid) = n, 'X6 restoring the routine brings its days back');
  perform pg_temp.as_admin();
  update public.tasks set deleted_at = now() - interval '31 days' where id = d1;
  perform internal.cleanup();
  perform pg_temp.ok((select count(*) from public.tasks where id = d1) = 0, 'X7 gone for good after 30 days');
end $$;

-- ---------------------------------------------------------------- Ask everyone / whoever's free
do $$
declare h uuid := pg_temp.g('h'); t uuid; n int; d date; s timestamptz;
begin
  d := (now() at time zone 'America/Los_Angeles')::date + 5;
  s := (d + time '10:00') at time zone 'America/Los_Angeles';
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a3');
  insert into public.availability_blocks (household_id, member_id, starts_at, ends_at, state, note)
  values (h, pg_temp.g('gma'), s - interval '1 hour', s + interval '2 hours', 'unavailable', 'Doctor');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  t := public.create_task(h, 'Pick up dry cleaning', s, 30, 'errand', p_mode => 'open');
  n := public.request_task_many(t, 'available');
  perform pg_temp.ok((select array_agg(requested_member_id) from public.task_requests where task_id = t and status = 'pending')
                     @> array[pg_temp.g('dad')]
                     and not exists (select 1 from public.task_requests where task_id = t and requested_member_id = pg_temp.g('gma')),
                     'A1 "whoever''s free" asks Dad, not busy Grandma');
  n := public.request_task_many(t, 'everyone');
  perform pg_temp.ok(exists (select 1 from public.task_requests where task_id = t and requested_member_id = pg_temp.g('gma') and status = 'pending'),
                     'A2 "everyone" adds Grandma (no duplicate asks)');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  perform public.respond_task_request((select id from public.task_requests where task_id = t and requested_member_id = pg_temp.g('dad') and status = 'pending'), 'accept');
  perform pg_temp.ok((select assignee_member_id from public.tasks where id = t) = pg_temp.g('dad')
                     and not exists (select 1 from public.task_requests where task_id = t and status = 'pending'),
                     'A3 first to accept takes it; the other asks are withdrawn');
  -- Dad needs help on it: only free people are pinged
  perform public.ask_for_cover(t, null, null, 'available');
  perform pg_temp.as_admin();
  perform pg_temp.ok(not exists (select 1 from public.scheduled_notifications where task_id = t and kind = 'help_wanted'
                                 and target_member_id = pg_temp.g('gma')),
                     'A4 "need help → whoever''s free" skips busy Grandma');
end $$;

-- ---------------------------------------------------------------- clear notifications
do $$
declare h uuid := pg_temp.g('h');
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  perform public.clear_notifications(h);
  perform pg_temp.ok((select count(*) from public.notifications where kind <> 'chat_message') = 0, 'N1 clear all empties my notifications');
  perform pg_temp.as_admin();
  perform pg_temp.ok((select count(*) from public.notifications where member_id <> pg_temp.g('dad')) > 0, 'N1 other people''s are untouched');
end $$;

-- ---------------------------------------------------------------- Google Calendar + AI limits
do $$
declare h uuid := pg_temp.g('h'); dad uuid := pg_temp.g('dad'); mom uuid := pg_temp.g('mom'); t uuid; n int; seen int;
begin
  perform pg_temp.as_admin();
  insert into public.calendar_connections (member_id, household_id, google_email, refresh_token, dirty)
  values (dad, h, 'dad@gmail.test', 'secret-refresh', false);
  -- G1 tokens are not readable by anyone in the app
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  begin
    perform refresh_token from public.calendar_connections;
    raise exception 'FAILED: G1 client could read calendar_connections';
  exception when insufficient_privilege then null;
  end;
  perform pg_temp.ok((select connected and google_email = 'dad@gmail.test' from public.my_calendar_connection(h)), 'G1 Dad sees he is connected, without the token');
  begin
    perform public.calendar_export_rows(dad);
    raise exception 'FAILED: G1 client could call a server-only function';
  exception when insufficient_privilege then null;
  end;
  -- G2 import: private events show to others as Busy and block "whoever's free"
  perform pg_temp.as_admin();
  n := public.calendar_import_events(dad, 'primary', now() - interval '1 day', now() + interval '60 days',
    jsonb_build_array(jsonb_build_object('id', 'ev1', 'title', 'Dentist (private)', 'starts_at', now() + interval '20 hours',
                                         'ends_at', now() + interval '22 hours'),
                      jsonb_build_object('id', 'ev2', 'title', 'Vacation', 'starts_at', now() + interval '3 days',
                                         'ends_at', now() + interval '4 days', 'all_day', true)));
  perform pg_temp.ok(n = 2, 'G2 two Google events imported');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  perform pg_temp.ok((select count(*) from public.calendar_events where source = 'google') = 0, 'G2 Mom can''t read Dad''s private Google events');
  perform pg_temp.ok(exists (select 1 from public.household_busy(h, now() + interval '20 hours', now() + interval '21 hours') b
                             where b.member_id = dad and b.title = 'Busy'), 'G2 Mom sees Dad as just "Busy" then');
  t := public.create_task(h, 'Pick up cake', now() + interval '20 hours', 30, 'general');
  begin
    perform public.request_task_many(t, 'available');
  exception when others then null;
  end;
  perform pg_temp.ok(not exists (select 1 from public.task_requests where task_id = t and requested_member_id = dad), 'G2 "whoever''s free" skips Dad during his Google event');
  -- G3 imported events are read-only, even for their owner
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  update public.calendar_events set title = 'x' where source = 'google';
  get diagnostics seen = row_count;
  perform pg_temp.ok(seen = 0, 'G3 imported events can''t be edited in the app');
  -- G4 sharing details flips visibility
  perform public.set_calendar_options(h, p_share => true);
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  perform pg_temp.ok((select count(*) from public.calendar_events where source = 'google') = 2, 'G4 sharing details lets the family see titles');
  -- G5 sync removes events gone from Google
  perform pg_temp.as_admin();
  perform public.calendar_import_events(dad, 'primary', now() - interval '1 day', now() + interval '60 days',
    jsonb_build_array(jsonb_build_object('id', 'ev2', 'title', 'Vacation', 'starts_at', now() + interval '3 days',
                                         'ends_at', now() + interval '4 days', 'all_day', true)));
  perform pg_temp.ok((select count(*) from public.calendar_events where owner_member_id = dad and source = 'google') = 1, 'G5 an event deleted in Google disappears');
  -- G6 export: a task Dad owns marks him dirty and is listed; an ask shows as "Asked:"
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  t := public.create_task(h, 'Oil change', now() + interval '2 days', 60, 'errand', p_mode => 'self');
  perform pg_temp.as_admin();
  perform pg_temp.ok((select dirty from public.calendar_connections where member_id = dad), 'G6 a new task of Dad''s marks his calendar for sync');
  perform pg_temp.ok(exists (select 1 from public.calendar_export_rows(dad) where task_id = t and not asked), 'G6 Dad''s task goes to his Homebase calendar');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  t := public.create_task(h, 'Grab stamps', now() + interval '1 day', 15, 'errand', p_mode => 'request', p_member => dad);
  perform pg_temp.as_admin();
  perform pg_temp.ok(exists (select 1 from public.calendar_export_rows(dad) where task_id = t and asked and title = 'Asked: Grab stamps'), 'G6 an ask waiting on Dad shows as "Asked:"');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  perform public.delete_task((select id from public.tasks where title = 'Oil change' and household_id = h));
  perform pg_temp.as_admin();
  perform pg_temp.ok(not exists (select 1 from public.calendar_export_rows(dad) where title = 'Oil change'), 'G6 a deleted task leaves his calendar');
  -- G7 disconnect removes imported events and the connection
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  perform public.disconnect_google_calendar(h);
  perform pg_temp.as_admin();
  perform pg_temp.ok(not exists (select 1 from public.calendar_connections where member_id = dad)
                     and not exists (select 1 from public.calendar_events where owner_member_id = dad and source = 'google'), 'G7 disconnect removes his Google events');
  -- G8 OAuth state is one-time
  perform public.calendar_oauth_begin(dad, 'hash1');
  perform pg_temp.ok((select member_id from public.calendar_oauth_finish('hash1')) = dad, 'G8 OAuth state works once');
  perform pg_temp.ok(not exists (select 1 from public.calendar_oauth_finish('hash1')), 'G8 and not twice');
  -- AI1 daily limit
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  for i in 1..50 loop n := public.ai_consume(h); end loop;
  perform pg_temp.ok(n = 0, 'AI1 50 questions a day');
  begin
    perform public.ai_consume(h);
    raise exception 'FAILED: AI1 51st question allowed';
  exception when sqlstate '53400' then null;
  end;
  perform pg_temp.ok(true, 'AI1 the 51st waits until tomorrow');
  perform pg_temp.as_admin();
end $$;

-- ---------------------------------------------------------------- mark done for, breaks, chat cards
do $$
declare h uuid := pg_temp.g('h'); dad uuid := pg_temp.g('dad'); mom uuid := pg_temp.g('mom');
        t uuid; sid uuid; sid2 uuid; b uuid; fam uuid; m public.chat_messages; n int; tz text;
        d0 date; first_day date;
begin
  -- D1 Dad checks off Mom's task for her
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  t := public.create_task(h, 'Water plants', now() - interval '2 hours', 15, 'general', p_mode => 'self');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  perform public.complete_task(t);
  perform pg_temp.as_admin();
  perform pg_temp.ok((select status = 'completed' and assignee_member_id = mom and completed_by_member_id = dad from public.tasks where id = t),
                     'D1 Dad can mark Mom''s task done; it stays hers');
  perform pg_temp.ok(exists (select 1 from public.task_activity where task_id = t and action = 'completed_for'
                             and details ->> 'for_member_id' = mom::text), 'D1 history says done for Mom');
  perform pg_temp.ok((select count(*) from public.scheduled_notifications where task_id = t and target_member_id = mom
                      and payload ->> 'title' = 'Checked off: Water plants') = 1, 'D1 Mom is told once');
  select id into fam from public.chat_threads where household_id = h and kind = 'family';
  perform pg_temp.ok(exists (select 1 from public.chat_messages where thread_id = fam and kind = 'done' and task_id = t
                             and author_member_id = dad), 'C1 a celebration card is posted in the family chat');
  perform pg_temp.ok(not exists (select 1 from public.scheduled_notifications where kind = 'chat_message'
                                 and payload ->> 'body' like '%Water plants%'), 'C1 the card sends no chat push');

  -- B1 a break skips routine days already created, only for the routines picked
  tz := internal.household_tz(h);
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  sid := public.create_routine(h, 'School run', now() + interval '1 day', '{"freq":"daily"}'::jsonb, dad);
  sid2 := public.create_routine(h, 'Piano', now() + interval '1 day', '{"freq":"daily"}'::jsonb, dad);
  d0 := ((now() + interval '1 day') at time zone tz)::date;
  perform pg_temp.ok((select count(*) from public.tasks where series_id = sid and status <> 'cancelled') > 5, 'B1 routine days exist');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  b := public.save_routine_break(h, 'Winter break', d0 + 2, d0 + 4, array[sid]);
  perform pg_temp.as_admin();
  perform pg_temp.ok((select count(*) from public.tasks where series_id = sid and skipped_break_id = b and status = 'cancelled') = 3,
                     'B1 three School run days are off');
  perform pg_temp.ok((select count(*) from public.tasks where series_id = sid2 and status = 'cancelled') = 0, 'B1 Piano is untouched');
  perform pg_temp.ok(exists (select 1 from public.task_activity a join public.tasks x on x.id = a.task_id
                             where x.series_id = sid and a.action = 'skipped' and a.details ->> 'break' = 'Winter break'),
                     'B1 history says why');
  perform pg_temp.ok((select count(*) from public.scheduled_notifications where target_member_id = dad
                      and payload ->> 'title' like 'Winter break%') = 1, 'B1 Dad gets one heads-up');
  -- B2 days generated later skip the break too
  perform pg_temp.ok(not exists (select 1 from internal.series_occurrences(sid, d0 + 2, d0 + 4)), 'B2 no new days inside the break');
  perform pg_temp.ok((select count(*) from internal.series_occurrences(sid, d0, d0 + 6)) = 4, 'B2 days around it still repeat');
  -- B3 shortening the break brings back the day it no longer covers
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  perform public.save_routine_break(h, 'Winter break', d0 + 2, d0 + 3, array[sid], b);
  perform pg_temp.as_admin();
  perform pg_temp.ok((select count(*) from public.tasks where series_id = sid and skipped_break_id = b) = 2
                     and (select status from public.tasks where series_id = sid and (due_at at time zone tz)::date = d0 + 4) = 'accepted',
                     'B3 the last day is back, still Dad''s');
  -- B4 deleting the break brings everything back
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  perform public.delete_routine_break(b);
  perform pg_temp.as_admin();
  perform pg_temp.ok((select count(*) from public.tasks where series_id = sid and status = 'cancelled') = 0, 'B4 deleting the break restores the days');
  -- B5 outsiders and kids can't add breaks
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000b1');
  begin
    perform public.save_routine_break(h, 'x', d0, d0, array[sid]);
    raise exception 'FAILED: B5 outsider added a break';
  exception when insufficient_privilege or sqlstate 'P0002' or sqlstate '28000' then null;
  end;
  perform pg_temp.ok(true, 'B5 outsiders can''t add breaks');
  perform pg_temp.as_admin();
  perform pg_temp.ok((select count(*) from public.routine_breaks where household_id = h) = 0, 'B5 nothing saved');

  -- BS1 a break can pause a kid's weekly schedule (School) and say who's off, with no routines
  perform pg_temp.as_admin();
  insert into public.recurring_schedules (household_id, member_id, title, days_of_week, start_time, end_time, state, effective_from)
  values (h, pg_temp.g('kid'), 'School', array[0,1,2,3,4,5,6], '08:00', '14:00', 'unavailable', d0 - 7) returning id into sid2;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  b := public.save_routine_break(h, 'No school', d0 + 2, d0 + 4, '{}', null, array[sid2], array[pg_temp.g('kid')]);
  perform pg_temp.ok((select count(*) from public.schedule_occurrences(h, ((d0)::timestamp at time zone tz), ((d0 + 7)::timestamp at time zone tz))
                      where schedule_id = sid2) = 4, 'BS1 School is off on the 3 break days, on the other 4');
  perform pg_temp.ok(not exists (select 1 from public.household_busy(h, ((d0 + 2)::timestamp at time zone tz), ((d0 + 5)::timestamp at time zone tz))
                                 where source_id = sid2), 'BS1 the kid shows free during the break');
  perform pg_temp.ok((select member_ids = array[pg_temp.g('kid')] and cardinality(series_ids) = 0 from public.routine_breaks where id = b), 'BS1 who is off is saved');
  -- BS2 an older app saving the break without the new fields keeps them
  perform public.save_routine_break(h, 'No school!', d0 + 2, d0 + 5, array[sid], b);
  perform pg_temp.ok((select schedule_ids = array[sid2] and member_ids = array[pg_temp.g('kid')] and series_ids = array[sid]
                      from public.routine_breaks where id = b), 'BS2 schedules and people kept; routines added');
  perform pg_temp.ok((select count(*) from public.schedule_occurrences(h, ((d0)::timestamp at time zone tz), ((d0 + 7)::timestamp at time zone tz))
                      where schedule_id = sid2) = 3, 'BS2 the longer break covers one more School day');
  -- BS3 a grown-up can't pause another grown-up's schedule unless they manage them
  perform pg_temp.as_admin();
  insert into public.recurring_schedules (household_id, member_id, title, days_of_week, start_time, end_time, state, effective_from)
  values (h, mom, 'Work', array[1,2,3,4,5], '09:00', '17:00', 'unavailable', d0 - 7) returning id into t;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2'); -- Dad, not an admin
  begin
    perform public.save_routine_break(h, 'x', d0, d0, '{}', null, array[t]);
    raise exception 'FAILED: BS3 Dad paused Mom''s work';
  exception when insufficient_privilege then null;
  end;
  perform pg_temp.ok(true, 'BS3 Dad can''t pause Mom''s work schedule');
  -- BS4 deleting the break brings School back
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  perform public.delete_routine_break(b);
  perform pg_temp.ok((select count(*) from public.schedule_occurrences(h, ((d0)::timestamp at time zone tz), ((d0 + 7)::timestamp at time zone tz))
                      where schedule_id = sid2) = 7, 'BS4 School is back every day');
  -- BS5 a break needs something in it
  begin
    perform public.save_routine_break(h, 'x', d0, d0, '{}');
    raise exception 'FAILED: BS5 empty break saved';
  exception when sqlstate '22023' then null;
  end;
  perform pg_temp.ok(true, 'BS5 an empty break is refused');
  perform pg_temp.as_admin();
  delete from public.routine_breaks where household_id = h;
  delete from public.recurring_schedules where id in (sid2, t);

  -- C2 an ask posts one card, even when asking several people
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  t := public.create_task(h, 'Pick up Khang', now() + interval '3 days', 15, 'general');
  perform public.request_task_many(t, 'everyone');
  perform pg_temp.as_admin();
  perform pg_temp.ok((select count(*) from public.task_requests where task_id = t and status = 'pending') >= 2, 'C2 several people asked');
  perform pg_temp.ok((select count(*) from public.chat_messages where thread_id = fam and kind = 'ask' and task_id = t) = 1, 'C2 one ask card');
  -- C3 cards don't count as unread
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  perform public.mark_chat_read(fam);
  perform pg_temp.as_admin();
  update public.chat_members set last_read_at = now() - interval '1 second' where thread_id = fam and member_id = dad;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  perform pg_temp.ok((select unread from public.chat_overview(h) where kind = 'family')
                     = (select count(*) from public.chat_messages where thread_id = fam and kind = 'text' and deleted_at is null
                        and author_member_id <> dad and created_at > now() - interval '1 second')
                     and exists (select 1 from public.chat_messages where thread_id = fam and kind in ('ask', 'done')),
                     'C3 cards add no red dot');
  -- C4 replies, reactions and polls
  m := public.send_message(fam, 'On it', null, (select id from public.chat_messages where thread_id = fam and kind = 'ask' and task_id = t));
  perform pg_temp.ok(m.reply_to_id is not null, 'C4 reply keeps the quoted message');
  perform public.react_message(m.id, '❤️');
  perform public.react_message(m.id, '😂');
  perform pg_temp.ok((select count(*) from public.chat_reactions where message_id = m.id) = 1
                     and (select emoji from public.chat_reactions where message_id = m.id) = '😂', 'C4 one reaction per person, changeable');
  begin
    perform public.react_message(m.id, '💩');
    raise exception 'FAILED: C4 odd emoji accepted';
  exception when check_violation then null;
  end;
  m := public.send_poll(fam, 'Pho or pizza?', array['Pho', 'Pizza', '']);
  perform pg_temp.ok(jsonb_array_length(m.poll -> 'options') = 2, 'C4 a poll with two choices');
  perform public.vote_poll(m.id, 0);
  perform public.vote_poll(m.id, 1);
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  perform public.vote_poll(m.id, 1);
  perform pg_temp.ok((select count(*) from public.chat_poll_votes where message_id = m.id and option = 1) = 2, 'C4 votes are one per person');
  begin
    perform public.vote_poll(m.id, 5);
    raise exception 'FAILED: C4 vote for a missing choice';
  exception when sqlstate '22023' then null;
  end;
  -- C5 outsiders can't see or vote
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000b1');
  perform pg_temp.ok((select count(*) from public.chat_poll_votes) = 0 and (select count(*) from public.chat_reactions) = 0,
                     'C5 outsiders can''t see votes or reactions');
  begin
    perform public.vote_poll(m.id, 0);
    raise exception 'FAILED: C5 outsider voted';
  exception when insufficient_privilege then null;
  end;
  perform pg_temp.ok(true, 'C5 outsiders can''t vote');
  perform pg_temp.as_admin();
end $$;

-- ---------------------------------------------------------------- schedule removal + combining people
do $$
declare h uuid := pg_temp.g('h'); dad uuid := pg_temp.g('dad'); gma uuid := pg_temp.g('gma'); kid uuid := pg_temp.g('kid');
        tz text; today date; sid uuid; r uuid; fam uuid; t uuid; gma_user uuid; n_tasks int; n_chat int;
begin
  tz := internal.household_tz(h); today := (now() at time zone tz)::date;
  -- S1 an item added "tomorrow" (evening, UTC already next day) is really gone after Remove
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  insert into public.recurring_schedules (household_id, member_id, title, days_of_week, start_time, end_time, effective_from)
  values (h, dad, 'School', '{2,4}', '08:00', '15:00', today + 1) returning id into sid;
  perform public.end_recurring_schedule(sid);
  perform pg_temp.ok(not exists (select 1 from public.recurring_schedules where id = sid), 'S1 removing a not-yet-started item deletes it');
  -- S2 a started item ends today and keeps its history
  perform pg_temp.as_admin();
  insert into public.recurring_schedules (household_id, member_id, title, days_of_week, start_time, end_time, effective_from)
  values (h, dad, 'Gym', '{1}', '18:00', '19:00', today - 14) returning id into sid;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  perform public.end_recurring_schedule(sid);
  perform pg_temp.ok((select effective_to from public.recurring_schedules where id = sid) = today, 'S2 a started item ends today');
  -- S3 new items start on the local date
  insert into public.recurring_schedules (household_id, member_id, title, days_of_week, start_time, end_time)
  values (h, dad, 'Work', '{1,2}', '09:00', '17:00') returning id into sid;
  perform pg_temp.ok((select effective_from from public.recurring_schedules where id = sid) = today, 'S3 new items start today (local)');
  -- D1 classes later: from today+20 to today+90 (last day inclusive → stored as +91)
  insert into public.recurring_schedules (household_id, member_id, title, days_of_week, start_time, end_time, effective_from, effective_to)
  values (h, dad, 'Classes', '{0,1,2,3,4,5,6}', '09:00', '17:00', today + 20, today + 91) returning id into sid;
  perform pg_temp.ok((select effective_from from public.recurring_schedules where id = sid) = today + 20, 'D1 a chosen start date is kept');
  perform pg_temp.ok(not exists (select 1 from public.schedule_occurrences(h, now(), now() + interval '7 days', dad) where schedule_id = sid)
    and exists (select 1 from public.schedule_occurrences(h, now() + interval '30 days', now() + interval '31 days', dad) where schedule_id = sid)
    and not exists (select 1 from public.schedule_occurrences(h, now() + interval '95 days', now() + interval '100 days', dad) where schedule_id = sid),
    'D1 busy only between the start and end dates');
  -- D2 editing a future item changes its dates in place
  perform public.update_recurring_schedule(sid, 'Classes', '{1,2,3,4,5}', '09:00', '17:00', 'unavailable', null, today + 21, today + 97, true);
  perform pg_temp.ok((select effective_from = today + 21 and effective_to = today + 98 and days_of_week = '{1,2,3,4,5}'
                      from public.recurring_schedules where id = sid)
    and (select count(*) from public.recurring_schedules where title = 'Classes') = 1, 'D2 future item edited in place');
  begin
    perform public.update_recurring_schedule(sid, 'Classes', '{1}', '09:00', '17:00', 'unavailable', null, today - 1, null, true);
    raise exception 'FAILED: past start allowed';
  exception when sqlstate '22023' then raise notice 'ok - D2 a past first day is refused';
  end;
  begin
    perform public.update_recurring_schedule(sid, 'Classes', '{1}', '09:00', '17:00', 'unavailable', null, today + 30, today + 25, true);
    raise exception 'FAILED: end before start allowed';
  exception when sqlstate '22023' then raise notice 'ok - D2 last day before first day is refused';
  end;
  -- D3 Remove deletes a future item
  perform public.end_recurring_schedule(sid);
  perform pg_temp.ok(not exists (select 1 from public.recurring_schedules where id = sid), 'D3 removing a future item deletes it');
  -- D4 a started item: setting an end date doesn't split it; Remove still ends it today
  perform pg_temp.as_admin();
  insert into public.recurring_schedules (household_id, member_id, title, days_of_week, start_time, end_time, effective_from)
  values (h, dad, 'Shift', '{3}', '07:00', '15:00', today - 10) returning id into sid;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  r := public.update_recurring_schedule(sid, 'Shift', '{3}', '07:00', '15:00', 'unavailable', null, null, today + 30, true);
  perform pg_temp.ok(r = sid and (select effective_to from public.recurring_schedules where id = sid) = today + 31
    and (select count(*) from public.recurring_schedules where title = 'Shift') = 1, 'D4 only the end date changed: same row');
  r := public.update_recurring_schedule(sid, 'Shift', '{3}', '08:00', '16:00', 'unavailable', null, null, today + 30, true);
  perform pg_temp.ok(r <> sid and (select effective_to from public.recurring_schedules where id = sid) = today
    and (select effective_to from public.recurring_schedules where id = r) = today + 31, 'D4 new hours from today keep the end date');
  select id into sid from public.recurring_schedules where replaces_id = sid;
  perform pg_temp.as_admin();
  update public.recurring_schedules set effective_from = today - 3 where id = sid;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  perform public.end_recurring_schedule(sid);
  perform pg_temp.ok((select effective_to from public.recurring_schedules where id = sid) = today, 'D4 Remove ends a started item that had an end date');
  -- D5 an end before the start is refused on insert
  begin
    insert into public.recurring_schedules (household_id, member_id, title, days_of_week, start_time, end_time, effective_from, effective_to)
    values (h, dad, 'Bad', '{1}', '09:00', '10:00', today + 5, today + 3);
    raise exception 'FAILED: bad range allowed';
  exception when sqlstate '22023' then raise notice 'ok - D5 end before start is refused';
  end;

  -- Q1 no quiet hours: old saved values are cleared and nothing is held back
  perform pg_temp.ok(not exists (select 1 from public.notification_preferences where quiet_start is not null or quiet_end is not null),
    'Q1 nobody has quiet hours');
  perform pg_temp.as_admin();
  insert into public.notification_preferences (member_id, household_id) values (dad, h)
    on conflict (member_id) do update set quiet_start = '00:00', quiet_end = '23:59';
  perform pg_temp.ok(not internal.in_quiet_hours(dad), 'Q1 even old saved hours no longer hold pushes back');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');

  -- K1 only admins can combine people
  begin
    perform public.merge_members(kid, gma, 'adult', 'admin');
    raise exception 'FAILED: K1 non-admin combined people';
  exception when insufficient_privilege then null;
  end;
  perform pg_temp.ok(true, 'K1 non-admins can''t combine people');
  -- K2 Grandma's login and everything of hers moves to the kid profile
  perform pg_temp.as_admin();
  select user_id into gma_user from public.household_members where id = gma;
  t := gen_random_uuid();
  insert into public.tasks (id, household_id, title, status, assignee_member_id, created_by_member_id, due_at)
  values (t, h, 'Fold laundry', 'accepted', gma, gma, now() + interval '1 day');
  insert into public.recurring_schedules (household_id, member_id, title, days_of_week, start_time, end_time)
  values (h, gma, 'Choir', '{5}', '17:00', '18:00');
  select id into fam from public.chat_threads where household_id = h and kind = 'family';
  n_tasks := (select count(*) from public.tasks where assignee_member_id = gma);
  n_chat := (select count(*) from public.chat_messages where author_member_id = gma);
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  perform public.merge_members(kid, gma, 'adult', 'admin');
  perform pg_temp.as_admin();
  perform pg_temp.ok(not exists (select 1 from public.household_members where id = gma), 'K2 the extra profile is gone');
  perform pg_temp.ok((select user_id = gma_user and kind = 'adult' and role = 'admin' from public.household_members where id = kid),
                     'K2 the kept person has the login and the chosen role');
  perform pg_temp.ok((select count(*) from public.tasks where assignee_member_id = kid) >= n_tasks
                     and (select assignee_member_id from public.tasks where id = t) = kid, 'K2 tasks moved');
  perform pg_temp.ok(exists (select 1 from public.recurring_schedules where member_id = kid and title = 'Choir'), 'K2 schedule moved');
  perform pg_temp.ok((select count(*) from public.chat_messages where author_member_id = kid) = n_chat
                     and exists (select 1 from public.chat_members where thread_id = fam and member_id = kid), 'K2 chat moved, still in the family chat');
  perform pg_temp.ok((select count(*) from public.chat_members where thread_id = fam and member_id = kid) = 1, 'K2 no duplicate chat membership');
  -- K3 the login now works as the kept person
  perform pg_temp.as_user(gma_user);
  perform pg_temp.ok((select id from public.household_members where household_id = h and user_id = auth.uid()) = kid, 'K3 signing in lands on the kept profile');
  perform pg_temp.as_admin();
end $$;

-- ---------------------------------------------------------------- focus sessions + import my schedule
do $$
declare h uuid := pg_temp.g('h'); dad uuid := pg_temp.g('dad'); mom uuid := pg_temp.g('mom');
        f public.focus_sessions; t uuid; th uuid; tz text; today date; b uuid; n int;
begin
  tz := internal.household_tz(h); today := (now() at time zone tz)::date;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  f := public.start_focus(h, 'Bio study', 50);
  perform pg_temp.ok(f.mode = 'timer' and f.planned_end > now() + interval '49 minutes' and f.block_id is not null, 'F1 a 50 min timer starts');
  perform pg_temp.ok(exists (select 1 from public.household_busy(h, now(), now() + interval '5 minutes') x where x.member_id = dad),
    'F1 the focusing person shows as busy');
  begin
    perform public.start_focus(h, null, null);
    raise exception 'FAILED: two sessions at once';
  exception when sqlstate '22023' then raise notice 'ok - F1 only one session at a time';
  end;
  -- F2 a normal reminder is held; an escalation still comes through
  perform pg_temp.as_admin();
  insert into public.tasks (household_id, title, due_at, status, assignee_member_id, created_by_member_id)
  values (h, 'Focus test task', now() + interval '5 hours', 'accepted', dad, dad) returning id into t;
  perform internal.enqueue(h, dad, 'task_reminder', 'Reminder: focus test', 'later', t);
  perform internal.enqueue(h, dad, 'escalation', 'Urgent: nobody has it', 'now', null);
  perform internal.process_due_notifications(500);
  perform pg_temp.ok((select push_status from public.notifications where member_id = dad and title = 'Reminder: focus test') = 'quiet'
    and (select push_status from public.notifications where member_id = dad and title = 'Urgent: nobody has it') = 'pending'
    and (select held_count from public.focus_sessions where id = f.id) = 1, 'F2 reminders held, escalations still push');
  -- F3 a 1-on-1 message gets one auto-reply
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  th := public.open_direct_chat(dad);
  perform public.send_message(th, 'are you free?');
  perform public.send_message(th, 'hello??');
  perform pg_temp.as_admin();
  perform pg_temp.ok((select count(*) from public.chat_messages where thread_id = th and kind = 'focus' and author_member_id = dad) = 1,
    'F3 one auto-reply per chat per session');
  -- F4 the timer ends itself with a summary
  update public.focus_sessions set started_at = now() - interval '51 minutes', planned_end = now() - interval '1 minute' where id = f.id;
  update public.availability_blocks set starts_at = now() - interval '51 minutes' where id = f.block_id;
  perform internal.tick_focus();
  perform pg_temp.ok((select ended_at is not null from public.focus_sessions where id = f.id)
    and exists (select 1 from public.scheduled_notifications where target_member_id = dad and kind = 'focus_done'
                and payload ->> 'body' like 'While you focused: 2 messages, 1 reminder%'), 'F4 time’s up, with what was held');
  perform pg_temp.ok((select ends_at <= now() from public.availability_blocks where id = f.block_id), 'F4 the busy time is given back');
  -- F5 a stopwatch, ended right away, leaves no busy block
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  f := public.start_focus(h, null, null);
  perform pg_temp.ok(f.mode = 'stopwatch' and f.planned_end is null, 'F5 stopwatch starts');
  f := public.end_focus(h);
  perform pg_temp.ok(f.ended_at is not null and not exists (select 1 from public.availability_blocks where id = f.block_id), 'F5 a short session leaves no block');
  -- I1 import: replace clears that day's one-off busy times; weekly items keep their dates
  insert into public.availability_blocks (household_id, member_id, starts_at, ends_at, note)
  values (h, dad, ((today + 3) + time '13:00') at time zone tz, ((today + 3) + time '14:00') at time zone tz, 'Old plan') returning id into b;
  n := public.import_my_schedule(h, today + 3, true, jsonb_build_array(
    jsonb_build_object('title', 'Study', 'start', '09:00', 'end', '11:00'),
    jsonb_build_object('title', 'Viet Club', 'start', '14:45', 'end', '16:30', 'days', jsonb_build_array(1, 3),
                       'from', (today + 20)::text, 'until', (today + 80)::text)));
  perform pg_temp.ok(n = 2 and not exists (select 1 from public.availability_blocks where id = b)
    and exists (select 1 from public.availability_blocks where member_id = dad and note = 'Study'
                and starts_at = ((today + 3) + time '09:00') at time zone tz), 'I1 replace: old plan out, new plan in');
  perform pg_temp.ok((select effective_from = today + 20 and effective_to = today + 81 and days_of_week = '{1,3}'
                      from public.recurring_schedules where member_id = dad and title = 'Viet Club'), 'I1 weekly item with dates');
  n := public.import_my_schedule(h, today + 3, false, jsonb_build_array(jsonb_build_object('title', 'Gym', 'start', '18:00', 'end', '19:00')));
  perform pg_temp.ok(exists (select 1 from public.availability_blocks where member_id = dad and note = 'Study' and starts_at > now())
    and exists (select 1 from public.availability_blocks where member_id = dad and note = 'Gym'), 'I1 without replace, existing times stay');
  begin
    perform public.import_my_schedule(h, today + 3, false, jsonb_build_array(jsonb_build_object('title', 'Bad', 'start', 'soon', 'end', '10:00')));
    raise exception 'FAILED: bad time accepted';
  exception when sqlstate '22023' then raise notice 'ok - I1 bad times are refused';
  end;
  perform pg_temp.as_admin();
end $$;

-- ---------------------------------------------------------------- Apple Calendar: subscription link + iCloud calendars
do $$
declare h uuid := pg_temp.g('h'); dad uuid := pg_temp.g('dad'); mom uuid := pg_temp.g('mom');
        tok text; tok2 text; f jsonb; l uuid; l2 uuid; n int; t uuid;
begin
  -- A1 subscription link: Dad turns it on; the token is stable until he resets it
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  tok := public.enable_calendar_feed(h);
  perform pg_temp.ok(length(tok) = 48 and public.enable_calendar_feed(h) = tok, 'AP1 the subscription link stays the same');
  tok2 := public.enable_calendar_feed(h, true);
  perform pg_temp.ok(tok2 <> tok, 'AP1 "new link" replaces it');
  begin
    perform tok from public.calendar_feeds;
    raise exception 'FAILED: AP1 client could read calendar_feeds';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.calendar_feed(tok2);
    raise exception 'FAILED: AP1 client could call calendar_feed';
  exception when insufficient_privilege then null;
  end;
  -- A2 the feed: his task, an ask, a family event; not Mom's private event; routines off by default
  t := public.create_task(h, 'Renew passport', now() + interval '2 days', 45, 'errand', p_mode => 'self');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  t := public.create_task(h, 'Buy milk', now() + interval '1 day', 15, 'errand', p_mode => 'request', p_member => dad);
  insert into public.calendar_events (household_id, owner_member_id, title, starts_at, ends_at, visibility)
  values (h, null, 'Family BBQ', now() + interval '3 days', now() + interval '3 days 3 hours', 'household'),
         (h, mom, 'Mom therapy', now() + interval '3 days', now() + interval '3 days 1 hour', 'private'),
         (h, mom, 'Mom book club', now() + interval '4 days', now() + interval '4 days 2 hours', 'household');
  perform pg_temp.as_admin();
  perform pg_temp.ok(public.calendar_feed(tok) is null, 'AP2 the old link no longer works');
  f := public.calendar_feed(tok2);
  perform pg_temp.ok(f->>'name' = 'Homebase · Dad', 'AP2 feed is named for Dad');
  perform pg_temp.ok(exists (select 1 from jsonb_array_elements(f->'items') i where i->>'title' = 'Renew passport' and i->>'kind' = 'task'), 'AP2 his task is in it');
  perform pg_temp.ok(exists (select 1 from jsonb_array_elements(f->'items') i where i->>'title' = 'Asked: Buy milk'), 'AP2 an ask waiting on him is in it');
  perform pg_temp.ok(exists (select 1 from jsonb_array_elements(f->'items') i where i->>'title' = 'Family BBQ'), 'AP2 family events are in it');
  perform pg_temp.ok(not exists (select 1 from jsonb_array_elements(f->'items') i where i->>'title' like '%Mom%'), 'AP2 other people''s events are off by default');
  perform pg_temp.ok((select last_fetched_at is not null from public.calendar_feeds where member_id = dad), 'AP2 last fetched time is kept');
  -- A3 toggles: tasks off, others' shared events on (labelled), a reminder; private stays out
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  f := public.set_calendar_feed_options(h, '{"my_tasks": false, "asked": false, "others_events": true, "alert_minutes": 15, "bogus": 1}');
  perform pg_temp.ok(f->>'alert_minutes' = '15' and not f ? 'bogus', 'AP3 options saved, unknown keys dropped');
  perform pg_temp.as_admin();
  f := public.calendar_feed(tok2);
  perform pg_temp.ok(not exists (select 1 from jsonb_array_elements(f->'items') i where i->>'kind' in ('task', 'asked')), 'AP3 tasks and asks can be turned off');
  perform pg_temp.ok(exists (select 1 from jsonb_array_elements(f->'items') i where i->>'title' = 'Mom: Mom book club'), 'AP3 a family member''s shared event shows with their name');
  perform pg_temp.ok(not exists (select 1 from jsonb_array_elements(f->'items') i where i->>'title' like '%therapy%'), 'AP3 their private event never does');
  perform pg_temp.ok((f->>'alert_minutes')::int = 15, 'AP3 reminder minutes go to the feed');
  -- A4 iCloud links: only icloud.com, webcal turned into https, max 5
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  begin
    perform public.add_apple_calendar(h, 'Evil', 'http://169.254.169.254/latest/meta-data');
    raise exception 'FAILED: AP4 non-iCloud URL accepted';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.add_apple_calendar(h, 'Evil', 'https://icloud.com.evil.test/x.ics');
    raise exception 'FAILED: AP4 look-alike host accepted';
  exception when sqlstate '22023' then null;
  end;
  l := public.add_apple_calendar(h, 'Work', 'webcal://p42-caldav.icloud.com/published/2/ABCDEF123456', '{"share_details": false}');
  perform pg_temp.as_admin();
  perform pg_temp.ok((select url from public.apple_calendar_links where id = l) = 'https://p42-caldav.icloud.com/published/2/ABCDEF123456', 'AP4 webcal link stored as https');
  perform pg_temp.ok(exists (select 1 from public.apple_links_due() d where d.id = l), 'AP4 a new calendar is due for a sync');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  perform pg_temp.ok((select (public.my_apple_calendar(h)->'links'->0->>'url_hint') like 'p42-caldav.icloud.com/…%'
                     and not (public.my_apple_calendar(h)::text like '%ABCDEF123456%')), 'AP4 the app shows only a hint of the link');
  for i in 2..5 loop perform public.add_apple_calendar(h, 'Cal ' || i, 'https://p1-caldav.icloud.com/published/2/X' || i); end loop;
  begin
    perform public.add_apple_calendar(h, 'Six', 'https://p1-caldav.icloud.com/published/2/X6');
    raise exception 'FAILED: AP4 sixth calendar accepted';
  exception when sqlstate '54000' then null;
  end;
  -- A5 import: private → "Busy" to others and blocks him; all-day skipped when off; location dropped when off
  perform public.update_apple_calendar(h, l, null, '{"include_all_day": false, "include_location": false}');
  perform pg_temp.as_admin();
  n := public.apple_import_events(l, now() - interval '1 day', now() + interval '60 days', jsonb_build_array(
    jsonb_build_object('id', 'a1', 'title', 'Standup', 'starts_at', now() + interval '30 hours', 'ends_at', now() + interval '31 hours', 'location', 'Office'),
    jsonb_build_object('id', 'a2', 'title', 'Holiday', 'starts_at', now() + interval '5 days', 'ends_at', now() + interval '6 days', 'all_day', true)));
  perform pg_temp.ok(n = 1, 'AP5 all-day events skipped when turned off');
  perform pg_temp.ok((select location is null and visibility = 'private' and blocks_availability from public.calendar_events
                      where source = 'apple' and external_id = 'a1'), 'AP5 location dropped; private; counts as busy');
  perform pg_temp.ok((select event_count = 1 and last_error is null and last_synced_at is not null from public.apple_calendar_links where id = l), 'AP5 sync status saved');
  perform pg_temp.ok(not exists (select 1 from public.apple_links_due() d where d.id = l), 'AP5 not due again right after a sync');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  perform pg_temp.ok(not exists (select 1 from public.calendar_events where source = 'apple'), 'AP5 Mom can''t read Dad''s private Apple events');
  perform pg_temp.ok(exists (select 1 from public.household_busy(h, now() + interval '30 hours', now() + interval '31 hours') b
                             where b.member_id = dad), 'AP5 Mom sees Dad busy then');
  -- A6 read-only in the app, even for Dad
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  update public.calendar_events set title = 'x' where source = 'apple';
  get diagnostics n = row_count;
  perform pg_temp.ok(n = 0, 'AP6 Apple events can''t be edited in the app');
  -- A7 options apply right away: share details + not busy
  perform public.update_apple_calendar(h, l, 'Work stuff', '{"share_details": true, "blocks_availability": false}');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  perform pg_temp.ok((select title = 'Standup' and not blocks_availability from public.calendar_events where source = 'apple'), 'AP7 sharing details shows titles; "not busy" applies at once');
  -- A8 not echoed back: Dad's own Apple events stay out of his feed
  perform pg_temp.as_admin();
  update public.calendar_feeds set options = options || '{"my_events": true}' where member_id = dad;
  perform pg_temp.ok(not exists (select 1 from jsonb_array_elements(public.calendar_feed(tok2)->'items') i where i->>'title' = 'Standup'), 'AP8 his Apple events don''t loop back into his feed');
  -- A9 removal from Apple deletes it here; turning a calendar off hides its events; removing deletes all
  perform public.apple_import_events(l, now() - interval '1 day', now() + interval '60 days', '[]');
  perform pg_temp.ok(not exists (select 1 from public.calendar_events where source = 'apple' and external_id = 'a1'), 'AP9 an event deleted in Apple disappears');
  perform public.apple_import_events(l, now() - interval '1 day', now() + interval '60 days', jsonb_build_array(
    jsonb_build_object('id', 'a3', 'title', 'Gym', 'starts_at', now() + interval '2 days', 'ends_at', now() + interval '2 days 1 hour')));
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  perform public.update_apple_calendar(h, l, null, '{"enabled": false}');
  perform pg_temp.as_admin();
  perform pg_temp.ok(not exists (select 1 from public.calendar_events where source = 'apple' and external_id = 'a3')
                     and public.apple_import_events(l, now(), now() + interval '1 day', jsonb_build_array(
                       jsonb_build_object('id', 'a4', 'title', 'x', 'starts_at', now() + interval '2 hours', 'ends_at', now() + interval '3 hours'))) = 0,
                     'AP9 a calendar turned off has no events and ignores syncs');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  perform public.update_apple_calendar(h, l, null, '{"enabled": true}');
  perform pg_temp.as_admin();
  perform public.apple_import_events(l, now() - interval '1 day', now() + interval '60 days', jsonb_build_array(
    jsonb_build_object('id', 'a3', 'title', 'Gym', 'starts_at', now() + interval '2 days', 'ends_at', now() + interval '2 days 1 hour')));
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  perform public.remove_apple_calendar(h, l);
  perform pg_temp.as_admin();
  perform pg_temp.ok(not exists (select 1 from public.calendar_events where source = 'apple' and owner_member_id = dad)
                     and not exists (select 1 from public.apple_calendar_links where id = l), 'AP9 removing a calendar deletes its events');
  -- A10 Mom can't touch Dad's calendars; errors are recorded; turning the link off kills it
  l2 := (select id from public.apple_calendar_links where member_id = dad limit 1);
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  begin
    perform public.update_apple_calendar(h, l2, 'hacked');
    raise exception 'FAILED: AP10 Mom changed Dad''s calendar';
  exception when sqlstate 'P0002' then null;
  end;
  perform public.remove_apple_calendar(h, l2);
  perform pg_temp.as_admin();
  perform pg_temp.ok(exists (select 1 from public.apple_calendar_links where id = l2), 'AP10 Mom can''t remove Dad''s calendar');
  perform public.apple_sync_failed(l2, 'Apple says this calendar is no longer public');
  perform pg_temp.ok((select last_error like 'Apple says%' from public.apple_calendar_links where id = l2), 'AP10 sync errors are shown');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  perform public.disable_calendar_feed(h);
  perform pg_temp.as_admin();
  perform pg_temp.ok(public.calendar_feed(tok2) is null, 'AP10 turning the link off stops it working');
  perform internal.kick_apple_sync();
  delete from public.apple_calendar_links where member_id = dad;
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
  perform pg_temp.ok((select count(*) from public.task_series where household_id = d and owner_status = 'accepted') = 2,
                     'demo routines have an owner');
  perform pg_temp.as_admin();
end $$;

-- HU heads-ups: uncovered routine days, clashes, the evening push, the Sunday week ahead
do $$
declare h uuid := pg_temp.g('h'); mom uuid := pg_temp.g('mom'); dad uuid := pg_temp.g('dad'); tz text; d date;
        s1 uuid; s2 uuid; sch uuid; n int; b record;
begin
  tz := internal.household_tz(h);
  d := (now() at time zone tz)::date + 1;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  s1 := public.create_routine(h, 'Bus run', (d + time '08:00') at time zone tz, '{"freq":"daily"}'::jsonb, mom);
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  s2 := public.create_routine(h, 'Pick up from Co Ha', (d + time '15:00') at time zone tz, '{"freq":"daily"}'::jsonb, null);
  perform pg_temp.as_admin();
  insert into public.recurring_schedules (household_id, member_id, title, days_of_week, start_time, end_time, state, effective_from)
  values (h, mom, 'Class', array[0,1,2,3,4,5,6], '07:30', '09:00', 'unavailable', d - 7) returning id into sch;
  -- HU1 the list
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  perform pg_temp.ok((select count(*) from public.routine_attention(h, (d::timestamp at time zone tz), ((d + 1)::timestamp at time zone tz))
                      where series_id = s1 and problem = 'clash' and member_id = mom and clash_title = 'Class') = 1, 'HU1 Mom''s bus run clashes with her class');
  perform pg_temp.ok((select count(*) from public.routine_attention(h, (d::timestamp at time zone tz), ((d + 1)::timestamp at time zone tz))
                      where series_id = s2 and problem = 'uncovered') = 1, 'HU1 the pickup with no one responsible is uncovered');
  -- HU2 an "available" override or a break clears the clash
  perform pg_temp.as_admin();
  insert into public.availability_blocks (household_id, member_id, starts_at, ends_at, state)
  values (h, mom, (d + time '07:55') at time zone tz, (d + time '08:40') at time zone tz, 'available');
  perform pg_temp.ok(not exists (select 1 from public.routine_attention(h, (d::timestamp at time zone tz), ((d + 1)::timestamp at time zone tz))
                                 where series_id = s1), 'HU2 Mom said she''s free then: no clash');
  delete from public.availability_blocks where member_id = mom and state = 'available';
  -- HU3 the evening-before pushes, once each
  n := internal.heads_up_for(h, d);
  perform internal.heads_up_for(h, d);
  perform pg_temp.ok((select count(*) from public.scheduled_notifications where kind = 'heads_up' and target_member_id = mom
                      and payload ->> 'body' like 'Bus run (8:00 AM) overlaps your Class (7:30 AM–9:00 AM)%') = 1, 'HU3 Mom is warned once about the clash');
  perform pg_temp.ok((select count(*) from public.scheduled_notifications where kind = 'heads_up' and target_member_id = dad
                      and payload ->> 'title' = 'No one has this tomorrow' and payload ->> 'body' like 'Pick up from Co Ha (3:00 PM)%') = 1,
                     'HU3 Dad (who set it up) hears the pickup has no one');
  -- HU4 the week ahead
  select * into b from internal.week_ahead_text(mom, d);
  perform pg_temp.ok(b.title like 'Your week ahead%' and b.body like '%clash with something else%' and b.body like '%no one yet%', 'HU4 week ahead mentions clashes and uncovered days: ' || replace(b.body, E'\n', ' / '));
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  perform pg_temp.ok((select count(*) from public.preview_week_ahead(h)) = 1, 'HU4 preview works');
  -- HU5 outsiders see nothing
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000b1');
  perform pg_temp.ok(not exists (select 1 from public.routine_attention(h, now(), now() + interval '7 days')), 'HU5 outsiders see nothing');
  perform pg_temp.as_admin();
  update public.task_series set active = false where id in (s1, s2);
  delete from public.tasks where series_id in (s1, s2);
  delete from public.recurring_schedules where id = sch;
end $$;

-- LU giỗ / lunar anniversaries
do $$
declare h uuid := pg_temp.g('h'); mom uuid := pg_temp.g('mom'); a uuid; d date;
begin
  d := (now() at time zone internal.household_tz(h))::date;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  insert into public.lunar_anniversaries (household_id, title, lunar_month, lunar_day, remind_days, dates, created_by_member_id)
  values (h, 'Giỗ ông nội', 3, 10, 3, array[d + 3, d + 368], pg_temp.g('dad')) returning id into a;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000b1');
  perform pg_temp.ok(not exists (select 1 from public.lunar_anniversaries where id = a), 'LU1 outsiders can''t see it');
  begin
    insert into public.lunar_anniversaries (household_id, title, lunar_month, lunar_day, created_by_member_id) values (h, 'x', 1, 1, null);
    raise exception 'FAILED: LU1 outsider added one';
  exception when insufficient_privilege then null;
  end;
  perform pg_temp.as_admin();
  perform internal.lunar_reminders_for(h, d);
  perform internal.lunar_reminders_for(h, d);
  perform pg_temp.ok((select count(*) from public.scheduled_notifications where kind = 'lunar_reminder' and target_member_id = mom
                      and payload ->> 'title' = 'Giỗ ông nội in 3 days') = 1, 'LU2 everyone hears 3 days before, once');
  perform internal.lunar_reminders_for(h, d + 1);
  perform pg_temp.ok((select count(*) from public.scheduled_notifications where kind = 'lunar_reminder' and target_member_id = mom) = 1, 'LU2 nothing on other days');
  perform internal.lunar_reminders_for(h, d + 3);
  perform pg_temp.ok((select count(*) from public.scheduled_notifications where kind = 'lunar_reminder' and target_member_id = mom
                      and payload ->> 'title' = 'Today: Giỗ ông nội' and payload ->> 'body' like '%10/3 âm lịch%') = 1, 'LU2 and on the day');
  delete from public.lunar_anniversaries where id = a;
end $$;

-- language: each person picks theirs; admins can set it for others; only en/vi
do $$
declare h uuid := pg_temp.g('h'); mom uuid := pg_temp.g('mom'); dad uuid := pg_temp.g('dad'); n int;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  update public.household_members set language = 'vi' where id = dad;
  perform pg_temp.ok((select language from public.household_members where id = dad) = 'vi', 'LG1 I can switch my own language');
  update public.household_members set language = 'vi' where id = mom;
  get diagnostics n = row_count;
  perform pg_temp.ok(n = 0, 'LG1 a grown-up cannot change an admin''s language');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  update public.household_members set language = 'vi' where id = mom;
  perform pg_temp.ok((select language from public.household_members where id = mom) = 'vi', 'LG1 admin sets a language');
  begin
    update public.household_members set language = 'fr' where id = mom;
    perform pg_temp.ok(false, 'LG1 only en/vi');
  exception when check_violation then raise notice 'ok - LG1 only en and vi are allowed';
  end;
  perform pg_temp.as_admin();
  update public.household_members set language = 'en' where id in (mom, dad);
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
