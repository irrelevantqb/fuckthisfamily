-- Recently deleted (restore within 30 days), ask everyone / whoever's free, clear notifications.
-- Additive: new nullable columns and new functions; existing rows are not changed.

-- ================================================================ delete → recently deleted
-- A deleted task is also marked cancelled, so every background job (reminders, busy times,
-- briefings, overdue) already ignores it. restore_status remembers what to put back.
alter table public.tasks add column if not exists deleted_at timestamptz;
alter table public.tasks add column if not exists deleted_by_member_id uuid references public.household_members (id) on delete set null;
alter table public.tasks add column if not exists restore_status public.task_status;
alter table public.tasks add column if not exists deleted_with_series boolean;
alter table public.task_series add column if not exists deleted_at timestamptz;
alter table public.task_series add column if not exists deleted_by_member_id uuid references public.household_members (id) on delete set null;
alter table public.task_series add column if not exists restore_active boolean;
create index if not exists tasks_deleted_idx on public.tasks (household_id, deleted_at) where deleted_at is not null;

-- deleted things disappear from every list, the calendar and live updates
drop policy if exists tasks_select on public.tasks;
create policy tasks_select on public.tasks for select to authenticated
  using (public.is_member(household_id) and deleted_at is null);
drop policy if exists task_series_select on public.task_series;
create policy task_series_select on public.task_series for select to authenticated
  using (public.is_member(household_id) and deleted_at is null);

create or replace function internal.can_delete_task(v public.tasks, p_me uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select v.created_by_member_id = p_me or v.assignee_member_id = p_me or public.is_admin(v.household_id)
$$;

create or replace function public.delete_task(p_task uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v public.tasks; v_me uuid;
begin
  v := internal.task_for_update(p_task);
  v_me := internal.require_member(v.household_id);
  if v.deleted_at is not null then return; end if;
  if not internal.can_delete_task(v, v_me) then
    raise exception 'only the person who made it, the person doing it or an admin can delete this' using errcode = '42501';
  end if;
  update public.task_requests set status = 'cancelled', responded_at = now()
   where task_id = p_task and status in ('pending', 'question', 'countered');
  update public.tasks set deleted_at = now(), deleted_by_member_id = v_me, restore_status = status,
         deleted_with_series = null, status = 'cancelled', help_wanted = false,
         version = version + 1, updated_at = now()
   where id = p_task;
  update public.notifications set read_at = coalesce(read_at, now()) where task_id = p_task;
  perform internal.log_task(v, v_me, 'deleted', '{}');
  if v.assignee_member_id is not null and v.assignee_member_id <> v_me
     and v.status not in ('completed', 'cancelled') then
    perform internal.enqueue(v.household_id, v.assignee_member_id, 'task_cancelled',
      'Deleted: ' || v.title, internal.member_name(v_me) || ' deleted this. You don''t need to do it.', null,
      p_url => '/tasks');
  end if;
  perform internal.audit(v.household_id, 'delete', 'task', v.id::text);
end $$;

create or replace function public.restore_task(p_task uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v public.tasks; v_me uuid;
begin
  select * into v from public.tasks where id = p_task for update;
  if v.id is null then raise exception 'not found (it may have been removed for good)' using errcode = 'P0002'; end if;
  v_me := internal.require_member(v.household_id);
  if v.deleted_at is null then return; end if;
  if not internal.can_delete_task(v, v_me) and v.deleted_by_member_id is distinct from v_me then
    raise exception 'only the person who deleted it, made it or an admin can restore this' using errcode = '42501';
  end if;
  update public.tasks set deleted_at = null, deleted_by_member_id = null, deleted_with_series = null,
         status = case when restore_status in ('requested', 'declined') or restore_status is null
                         then case when assignee_member_id is null then 'unassigned'::public.task_status
                                   else 'accepted'::public.task_status end
                       else restore_status end,
         restore_status = null, version = version + 1, updated_at = now()
   where id = p_task returning * into v;
  perform internal.log_task(v, v_me, 'restored', '{}');
  perform internal.audit(v.household_id, 'restore', 'task', v.id::text);
end $$;

create or replace function public.delete_series(p_series uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare s public.task_series; v_me uuid; v_now timestamptz := now();
begin
  s := internal.series_for_update(p_series);
  v_me := internal.require_member(s.household_id);
  if s.deleted_at is not null then return; end if;
  if s.owner_member_id is distinct from v_me and s.created_by_member_id is distinct from v_me
     and not public.is_admin(s.household_id) then
    raise exception 'only the responsible person, the creator or an admin can delete this routine' using errcode = '42501';
  end if;
  update public.series_requests set status = 'cancelled', responded_at = v_now
   where series_id = s.id and status = 'pending';
  update public.task_requests set status = 'cancelled', responded_at = v_now
   where status in ('pending', 'question', 'countered')
     and task_id in (select id from public.tasks where series_id = s.id and due_at > v_now and deleted_at is null
                     and status not in ('completed', 'cancelled'));
  -- upcoming days go with it; past days stay in history
  update public.tasks set deleted_at = v_now, deleted_by_member_id = v_me, restore_status = status,
         deleted_with_series = true, status = 'cancelled', help_wanted = false,
         version = version + 1, updated_at = v_now
   where series_id = s.id and due_at > v_now and deleted_at is null and status not in ('completed', 'cancelled');
  update public.notifications set read_at = coalesce(read_at, v_now)
   where task_id in (select id from public.tasks where series_id = s.id and deleted_at = v_now);
  update public.task_series set deleted_at = v_now, deleted_by_member_id = v_me, restore_active = active,
         active = false, version = version + 1, updated_at = v_now
   where id = s.id;
  perform internal.audit(s.household_id, 'delete', 'routine', s.id::text);
end $$;

create or replace function public.restore_series(p_series uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare s public.task_series; v_me uuid;
begin
  select * into s from public.task_series where id = p_series for update;
  if s.id is null then raise exception 'not found (it may have been removed for good)' using errcode = 'P0002'; end if;
  v_me := internal.require_member(s.household_id);
  if s.deleted_at is null then return; end if;
  if s.owner_member_id is distinct from v_me and s.created_by_member_id is distinct from v_me
     and s.deleted_by_member_id is distinct from v_me and not public.is_admin(s.household_id) then
    raise exception 'only the responsible person, the creator or an admin can restore this routine' using errcode = '42501';
  end if;
  -- upcoming days come back as they were; ones whose time passed meanwhile stay deleted
  update public.tasks set deleted_at = null, deleted_by_member_id = null, deleted_with_series = null,
         status = case when restore_status in ('requested', 'declined') or restore_status is null
                         then case when assignee_member_id is null then 'unassigned'::public.task_status
                                   else 'accepted'::public.task_status end
                       else restore_status end,
         restore_status = null, version = version + 1, updated_at = now()
   where series_id = s.id and deleted_with_series and deleted_at = s.deleted_at and due_at > now();
  update public.task_series set deleted_at = null, deleted_by_member_id = null,
         active = coalesce(restore_active, true), restore_active = null,
         version = version + 1, updated_at = now()
   where id = s.id returning * into s;
  if s.active then perform internal.materialize_series(s.id); end if;
  perform internal.audit(s.household_id, 'restore', 'routine', s.id::text);
end $$;

-- What's in "Recently deleted" (the last 30 days).
create or replace function public.deleted_items(p_household uuid)
returns table (kind text, id uuid, title text, due_at timestamptz, deleted_at timestamptz,
               deleted_by_member_id uuid, series_id uuid, recurrence jsonb, can_restore boolean)
language plpgsql stable security definer set search_path = '' as $$
declare v_me uuid;
begin
  v_me := internal.require_member(p_household);
  return query
  select 'task'::text, t.id, t.title, t.due_at, t.deleted_at, t.deleted_by_member_id, t.series_id, null::jsonb,
         internal.can_delete_task(t, v_me) or t.deleted_by_member_id = v_me
  from public.tasks t
  where t.household_id = p_household and t.deleted_at > now() - interval '30 days'
    and not coalesce(t.deleted_with_series, false)
  union all
  select 'routine', s.id, s.title, null, s.deleted_at, s.deleted_by_member_id, s.id, s.recurrence,
         s.owner_member_id = v_me or s.created_by_member_id = v_me or s.deleted_by_member_id = v_me
           or public.is_admin(p_household)
  from public.task_series s
  where s.household_id = p_household and s.deleted_at > now() - interval '30 days'
  order by 5 desc;
end $$;

-- Gone for good after 30 days.
create or replace function internal.cleanup()
returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from public.scheduled_notifications
   where status in ('sent', 'cancelled', 'skipped', 'failed') and created_at < now() - interval '90 days';
  delete from public.notifications where created_at < now() - interval '180 days';
  delete from public.tasks where deleted_at < now() - interval '30 days';
  delete from public.task_series where deleted_at < now() - interval '30 days';
end $$;

-- ================================================================ ask everyone / whoever's free
-- People who are free for a task's time (same rules as the suggestions list).
create or replace function internal.free_members(v public.tasks)
returns setof uuid language sql stable security definer set search_path = '' as $$
  select x.member_id from public.suggest_assignees(v.household_id, v.due_at,
    v.due_at + make_interval(mins => v.duration_min), v.id) x
  where v.due_at is not null and x.state = 'available'
$$;

-- Ask several people at once; the first to accept takes it and the other requests are withdrawn.
create or replace function public.request_task_many(p_task uuid, p_scope text default 'everyone', p_message text default null)
returns int language plpgsql security definer set search_path = '' as $$
declare v public.tasks; v_me uuid; r record; v_req uuid; n int := 0;
begin
  v := internal.task_for_update(p_task);
  v_me := internal.require_member(v.household_id);
  if p_scope not in ('everyone', 'available') then raise exception 'unknown scope' using errcode = '22023'; end if;
  if v.status in ('completed', 'cancelled') then
    raise exception 'this task is already %', v.status using errcode = '22023';
  end if;
  if v.assignee_member_id is not null and v.status in ('accepted', 'in_progress') then
    raise exception 'this task already has someone responsible; ask for help instead' using errcode = '22023';
  end if;
  for r in
    select m.id from public.household_members m
    where m.household_id = v.household_id and m.user_id is not null and m.id <> v_me
      and (p_scope = 'everyone' or m.id in (select internal.free_members(v)))
      and not exists (select 1 from public.task_requests q where q.task_id = v.id and q.requested_member_id = m.id
                      and q.status in ('pending', 'question', 'countered'))
  loop
    insert into public.task_requests (household_id, task_id, requested_member_id, requested_by_member_id, message)
    values (v.household_id, v.id, r.id, v_me, p_message) returning id into v_req;
    perform internal.enqueue(v.household_id, r.id, 'task_request',
      internal.member_name(v_me) || ' asked: ' || v.title,
      coalesce(p_message, case when p_scope = 'available' then 'You''re free then. ' else '' end
                          || 'First to accept takes it.'), v.id, p_dedupe => 'request:' || v_req);
    n := n + 1;
  end loop;
  if n = 0 then
    raise exception '%', case when p_scope = 'available' then 'Nobody else is free then. Try Everyone.'
                              else 'There’s nobody else with a login to ask.' end using errcode = '22023';
  end if;
  -- the asks replace a not-yet-sent "open task" ping, so nobody is pinged twice
  update public.scheduled_notifications set status = 'cancelled'
   where task_id = v.id and kind = 'task_open' and status = 'pending';
  update public.tasks set status = 'requested', version = version + 1, updated_at = now()
   where id = v.id and status in ('unassigned', 'declined', 'requested', 'overdue') returning * into v;
  v := coalesce(v, internal.task_for_update(p_task));
  perform internal.log_task(v, v_me, 'requested',
    jsonb_build_object('scope', p_scope, 'count', n, 'message', p_message,
                       'member', case when p_scope = 'available' then 'whoever is free' else 'everyone' end));
  return n;
end $$;

-- One-day help, now also "whoever's free".
drop function if exists public.ask_for_cover(uuid, uuid, text);
create or replace function public.ask_for_cover(p_task uuid, p_member uuid default null, p_message text default null,
                                                p_scope text default 'everyone')
returns void language plpgsql security definer set search_path = '' as $$
declare v public.tasks; v_me uuid; v_req uuid; v_when text; v_free uuid[];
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
    if p_scope = 'available' then
      select array_agg(x) into v_free from internal.free_members(v) x where x <> v.assignee_member_id;
      if coalesce(cardinality(v_free), 0) = 0 then
        raise exception 'Nobody else is free then. Try Everyone.' using errcode = '22023';
      end if;
    end if;
    update public.tasks set help_wanted = true, version = version + 1, updated_at = now()
     where id = p_task returning * into v;
    perform internal.log_task(v, v_me, 'help_requested', jsonb_build_object('message', p_message, 'scope', p_scope));
    insert into public.scheduled_notifications (household_id, target_member_id, kind, task_id, fire_at, payload, dedupe_key)
    select v.household_id, m.id, 'help_wanted', v.id, now(),
           jsonb_build_object('title', internal.member_name(v_me) || ' needs help: ' || v.title || ', ' || v_when,
                              'body', coalesce(p_message, 'Tap if you can cover it.'), 'url', '/tasks/' || v.id),
           'help:' || v.id || ':' || m.id || ':' || v.version
    from public.household_members m
    where m.household_id = v.household_id and m.user_id is not null and m.id <> v.assignee_member_id
      and (p_scope <> 'available' or m.id = any (v_free))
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

-- ================================================================ notifications: clear all
create or replace function public.clear_notifications(p_household uuid)
returns int language plpgsql security definer set search_path = '' as $$
declare v_me uuid; n int;
begin
  v_me := internal.require_member(p_household);
  delete from public.notifications where member_id = v_me and kind <> 'chat_message';
  get diagnostics n = row_count;
  return n;
end $$;

-- ---------------------------------------------------------------- grants
revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated, service_role;
revoke execute on function public.claim_push_batch(int), public.finish_push(bigint, text) from authenticated;
grant execute on function public.notification_action(text, text) to anon;
revoke execute on all functions in schema internal from public, anon, authenticated;
grant execute on function internal.is_valid_timezone(text), internal.member_household(uuid)
  to authenticated;
grant execute on function internal.safe_uuid(text) to authenticated;
grant execute on function internal.can_set_photo(uuid, uuid) to authenticated;
grant execute on all functions in schema internal to service_role;
