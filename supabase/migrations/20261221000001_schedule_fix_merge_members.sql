-- 1. Weekly schedules start on the household's local date (not the server's UTC date), and removing
--    one that hasn't started yet deletes it. Repairs items that got stuck because of this.
-- 2. merge_members: combine two people in a family (e.g. a login account and the profile made for
--    that person before they had a login).

-- ---------------------------------------------------------------- schedules
create or replace function internal.schedule_local_start()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_today date := (now() at time zone internal.household_tz(new.household_id))::date;
begin
  -- the column default is the server's UTC date; in the evening (US) that's already tomorrow
  if new.effective_from is null or new.effective_from = current_date then
    new.effective_from := v_today;
  end if;
  return new;
end $$;
drop trigger if exists recurring_schedules_local_start on public.recurring_schedules;
create trigger recurring_schedules_local_start before insert on public.recurring_schedules
  for each row execute function internal.schedule_local_start();

create or replace function public.end_recurring_schedule(p_schedule uuid, p_on date default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v public.recurring_schedules; v_today date;
begin
  select * into v from public.recurring_schedules where id = p_schedule for update;
  if v.id is null then raise exception 'schedule not found' using errcode = 'P0002'; end if;
  perform internal.require_member(v.household_id);
  if not public.can_manage_member(v.member_id) then
    raise exception 'you cannot change this schedule' using errcode = '42501';
  end if;
  v_today := coalesce(p_on, (now() at time zone internal.household_tz(v.household_id))::date);
  if v.effective_from >= v_today or (v.effective_to is not null and v.effective_to <= v.effective_from) then
    -- never took effect: just remove it (its skipped days go with it)
    delete from public.recurring_schedules where id = v.id;
  else
    update public.recurring_schedules set effective_to = v_today where id = v.id and effective_to is null;
  end if;
end $$;

create or replace function public.update_recurring_schedule(
  p_schedule uuid, p_title text, p_days smallint[], p_start time, p_end time,
  p_state public.availability_state, p_location text default null, p_from date default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v public.recurring_schedules; v_from date; v_new uuid;
begin
  select * into v from public.recurring_schedules where id = p_schedule for update;
  if v.id is null then raise exception 'schedule not found' using errcode = 'P0002'; end if;
  perform internal.require_member(v.household_id);
  if not public.can_manage_member(v.member_id) then
    raise exception 'you cannot change this schedule' using errcode = '42501';
  end if;
  if v.effective_to is not null then
    raise exception 'this schedule already ended' using errcode = '22023';
  end if;
  v_from := coalesce(p_from, (now() at time zone internal.household_tz(v.household_id))::date);
  if v_from <= v.effective_from then
    -- hasn't started yet: change it in place, no history needed
    update public.recurring_schedules set title = p_title, days_of_week = p_days, start_time = p_start,
           end_time = p_end, state = p_state, location = p_location
     where id = v.id;
    return v.id;
  end if;
  update public.recurring_schedules set effective_to = v_from where id = v.id;
  insert into public.recurring_schedules (household_id, member_id, title, days_of_week, start_time,
                                          end_time, state, location, effective_from, replaces_id,
                                          created_by)
  values (v.household_id, v.member_id, p_title, p_days, p_start, p_end, p_state, p_location,
          v_from, v.id, auth.uid())
  returning id into v_new;
  return v_new;
end $$;

-- repair: items removed before they started (zero length) are gone for good
delete from public.recurring_schedules where effective_to is not null and effective_to <= effective_from;
-- repair: items that started "tomorrow" because they were added in the evening start the local day they were added
update public.recurring_schedules s
   set effective_from = (s.created_at at time zone internal.household_tz(s.household_id))::date
 where s.replaces_id is null
   and s.effective_from > (s.created_at at time zone internal.household_tz(s.household_id))::date
   and s.effective_from = (s.created_at at time zone 'UTC')::date
   and (s.effective_to is null or s.effective_to > (s.created_at at time zone internal.household_tz(s.household_id))::date);

-- ---------------------------------------------------------------- combine two people
-- Everything that points at p_remove moves to p_keep; p_keep takes p_remove's login if it has none.
create or replace function internal.merge_members(p_keep uuid, p_remove uuid, p_kind public.member_kind,
                                                  p_role public.member_role, p_actor uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare k public.household_members; r public.household_members; rec record; t record; v_key text;
        v_existing uuid; v_user uuid;
begin
  select * into k from public.household_members where id = p_keep for update;
  select * into r from public.household_members where id = p_remove for update;
  if k.id is null or r.id is null then raise exception 'person not found' using errcode = 'P0002'; end if;
  if k.id = r.id then raise exception 'pick two different people' using errcode = '22023'; end if;
  if k.household_id <> r.household_id then raise exception 'they are in different families' using errcode = '22023'; end if;
  if k.user_id is not null and r.user_id is not null then
    raise exception 'both have their own login; remove one login first' using errcode = '22023';
  end if;
  if (p_kind = 'child') <> (p_role = 'child') then raise exception 'kids have the kid role' using errcode = '22023'; end if;

  -- rows where one per person is allowed: keep the kept person's
  delete from public.chat_members x where x.member_id = r.id
     and exists (select 1 from public.chat_members y where y.thread_id = x.thread_id and y.member_id = k.id);
  delete from public.chat_reactions x where x.member_id = r.id
     and exists (select 1 from public.chat_reactions y where y.message_id = x.message_id and y.member_id = k.id);
  delete from public.chat_poll_votes x where x.member_id = r.id
     and exists (select 1 from public.chat_poll_votes y where y.message_id = x.message_id and y.member_id = k.id);
  delete from public.notification_preferences x where x.member_id = r.id
     and exists (select 1 from public.notification_preferences y where y.member_id = k.id);
  delete from public.notifications x where x.member_id = r.id
     and exists (select 1 from public.notifications y where y.scheduled_id = x.scheduled_id and y.member_id = k.id);
  update public.task_requests x set status = 'superseded', responded_at = now()
   where x.requested_member_id = r.id and x.status in ('pending', 'question', 'countered')
     and exists (select 1 from public.task_requests y where y.task_id = x.task_id and y.requested_member_id = k.id
                 and y.status in ('pending', 'question', 'countered'));
  update public.series_requests x set status = 'cancelled', responded_at = now()
   where x.requested_member_id = r.id and x.status = 'pending'
     and exists (select 1 from public.series_requests y where y.series_id = x.series_id and y.requested_member_id = k.id
                 and y.status = 'pending');
  if exists (select 1 from public.calendar_connections where member_id = k.id) then
    delete from public.calendar_events where owner_member_id = r.id and source = 'google';
    delete from public.google_task_events where member_id = r.id;
    delete from public.calendar_connections where member_id = r.id;
  else
    update public.calendar_events set external_calendar_id = k.id::text || substr(external_calendar_id, length(r.id::text) + 1)
     where owner_member_id = r.id and source = 'google' and external_calendar_id like r.id::text || ':%';
    update public.calendar_connections set dirty = true where member_id = r.id;
  end if;

  -- direct chats: re-key to the kept person, folding duplicates into one chat
  for t in select th.* from public.chat_threads th
           where th.kind = 'direct' and th.household_id = k.household_id
             and r.id::text = any (string_to_array(th.direct_key, ':')) loop
    select (array_remove(string_to_array(t.direct_key, ':'), r.id::text))[1] into v_key;
    if v_key = k.id::text then
      -- a chat between the two of them: nobody left to talk to
      delete from public.chat_threads where id = t.id;
      continue;
    end if;
    v_key := least(v_key, k.id::text) || ':' || greatest(v_key, k.id::text);
    select id into v_existing from public.chat_threads where direct_key = v_key;
    if v_existing is null then
      update public.chat_threads set direct_key = v_key where id = t.id;
    else
      update public.chat_messages set thread_id = v_existing where thread_id = t.id;
      update public.chat_reactions set thread_id = v_existing where thread_id = t.id;
      update public.chat_poll_votes set thread_id = v_existing where thread_id = t.id;
      update public.chat_threads set last_message_at = greatest(last_message_at, t.last_message_at) where id = v_existing;
      delete from public.chat_threads where id = t.id;
    end if;
  end loop;

  -- routines split by weekday keep the owner in jsonb
  update public.task_series
     set day_owners = (select coalesce(jsonb_object_agg(e.key, case when e.value = to_jsonb(r.id::text) then to_jsonb(k.id::text) else e.value end), '{}')
                       from jsonb_each(day_owners) e)
   where household_id = k.household_id and day_owners::text like '%' || r.id::text || '%';

  -- every other column that points at a family member
  for rec in select c.conrelid::regclass as tbl, a.attname as col
             from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
             where c.contype = 'f' and c.confrelid = 'public.household_members'::regclass loop
    execute format('update %s set %I = $1 where %I = $2', rec.tbl, rec.col, rec.col) using k.id, r.id;
  end loop;

  -- the login and the role move to the kept person; the other profile goes
  v_user := r.user_id;
  perform set_config('homebase.merging', 'on', true);
  if v_user is not null then
    update public.household_members set user_id = null where id = r.id;
  end if;
  update public.household_members
     set user_id = coalesce(k.user_id, v_user), kind = p_kind, role = p_role,
         avatar_url = coalesce(k.avatar_url, r.avatar_url)
   where id = k.id;
  delete from public.household_members where id = r.id;
  perform set_config('homebase.merging', 'off', true);
  if not exists (select 1 from public.household_members where household_id = k.household_id and role = 'admin') then
    raise exception 'a household needs at least one administrator';
  end if;
  insert into public.audit_log (household_id, actor_user_id, action, entity, entity_id, details)
  values (k.household_id, (select user_id from public.household_members where id = p_actor), 'members_merged',
          'household_member', k.id::text,
          jsonb_build_object('kept', k.id, 'removed', r.id, 'removed_name', r.display_name));
end $$;

create or replace function public.merge_members(p_keep uuid, p_remove uuid, p_kind public.member_kind,
                                                p_role public.member_role)
returns void language plpgsql security definer set search_path = '' as $$
declare v_household uuid; v_me uuid;
begin
  select household_id into v_household from public.household_members where id = p_keep;
  if v_household is null then raise exception 'person not found' using errcode = 'P0002'; end if;
  v_me := internal.require_member(v_household);
  if not public.is_admin(v_household) then
    raise exception 'only an administrator can combine people' using errcode = '42501';
  end if;
  if p_remove = v_me then
    raise exception 'you can''t remove yourself; combine the other way round' using errcode = '22023';
  end if;
  perform internal.merge_members(p_keep, p_remove, p_kind, p_role, v_me);
end $$;

-- the guard on household_members lets the merge move a login and change the role
create or replace function internal.guard_member_update()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then return new; end if; -- service role / migrations
  if new.household_id <> old.household_id then
    raise exception 'household cannot change';
  end if;
  if current_setting('homebase.merging', true) = 'on' and public.is_admin(old.household_id) then
    return new;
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

-- ---------------------------------------------------------------- grants
revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated, service_role;
revoke execute on function public.claim_push_batch(int), public.finish_push(bigint, text) from authenticated;
grant execute on function public.notification_action(text, text) to anon;
revoke execute on function public.calendar_import_events(uuid, text, timestamptz, timestamptz, jsonb),
  public.calendar_export_rows(uuid), public.calendar_oauth_begin(uuid, text), public.calendar_oauth_finish(text)
  from authenticated;
revoke execute on all functions in schema internal from public, anon, authenticated;
grant execute on function internal.is_valid_timezone(text), internal.member_household(uuid),
  internal.safe_uuid(text), internal.can_set_photo(uuid, uuid) to authenticated;
grant execute on all functions in schema internal to service_role;
