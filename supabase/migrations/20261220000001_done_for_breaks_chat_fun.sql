-- Mark done for someone else, routine breaks (e.g. winter break), and a livelier family chat:
-- ask cards, celebration cards, replies, reactions and polls. Additive: new tables and columns only.

-- ---------------------------------------------------------------- mark done for someone else
create or replace function public.complete_task(p_task uuid, p_note text default null)
returns public.tasks language plpgsql security definer set search_path = '' as $$
declare v public.tasks; v_me uuid; v_for uuid;
begin
  v := internal.task_for_update(p_task);
  v_me := internal.require_member(v.household_id);
  if v.status = 'completed' then return v; end if; -- idempotent
  if v.status = 'cancelled' then
    raise exception 'this task was cancelled' using errcode = '22023';
  end if;
  v_for := case when v.assignee_member_id is not null and v.assignee_member_id <> v_me then v.assignee_member_id end;
  update public.task_requests set status = 'superseded', responded_at = now()
   where task_id = p_task and status in ('pending', 'question', 'countered');
  update public.tasks set status = 'completed', completed_at = now(), completed_by_member_id = v_me,
         assignee_member_id = coalesce(assignee_member_id, v_me), help_wanted = false,
         version = version + 1, updated_at = now()
   where id = p_task returning * into v;
  perform internal.log_task(v, v_me, case when v_for is null then 'completed' else 'completed_for' end,
    jsonb_build_object('note', p_note, 'for_member_id', v_for));
  update public.scheduled_notifications set status = 'cancelled'
   where task_id = p_task and status = 'pending' and fire_at > now();
  if v_for is not null and exists (select 1 from public.household_members where id = v_for and user_id is not null) then
    perform internal.enqueue(v.household_id, v_for, 'task_completed',
      'Checked off: ' || v.title, internal.member_name(v_me) || ' marked this done for you.', v.id);
  end if;
  if v.created_by_member_id is not null and v.created_by_member_id <> v_me
     and v.created_by_member_id is distinct from v_for then
    perform internal.enqueue(v.household_id, v.created_by_member_id, 'task_completed',
      'Done: ' || v.title, internal.member_name(v_me) || ' finished this.', v.id);
  end if;
  perform internal.spawn_next_occurrence(v, v_me);
  return v;
end $$;

-- ---------------------------------------------------------------- routine breaks
create table if not exists public.routine_breaks (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  title text not null check (char_length(trim(title)) between 1 and 80),
  starts_on date not null,
  ends_on date not null, -- inclusive
  series_ids uuid[] not null check (cardinality(series_ids) between 1 and 100),
  created_by_member_id uuid references public.household_members (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint routine_break_order check (ends_on >= starts_on and ends_on - starts_on <= 366)
);
create index if not exists routine_breaks_household_idx on public.routine_breaks (household_id, ends_on);
alter table public.routine_breaks enable row level security;
drop policy if exists routine_breaks_select on public.routine_breaks;
create policy routine_breaks_select on public.routine_breaks for select to authenticated
  using (public.is_member(household_id));
grant select on public.routine_breaks to authenticated;
revoke insert, update, delete on public.routine_breaks from authenticated, anon;

-- the break that cancelled this routine day, so removing the break brings it back
alter table public.tasks add column if not exists skipped_break_id uuid;
create index if not exists tasks_skipped_break_idx on public.tasks (skipped_break_id) where skipped_break_id is not null;

create or replace function internal.in_break(p_series uuid, p_household uuid, p_day date)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.routine_breaks b
                 where b.household_id = p_household and p_series = any (b.series_ids)
                   and p_day between b.starts_on and b.ends_on)
$$;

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
    if ok and not internal.in_break(s.id, s.household_id, d) then
      return next (d + s.start_time) at time zone tz;
    end if;
  end loop;
end $$;

-- Bring back days this break skipped (still in the future), then skip the days it covers now.
create or replace function internal.apply_break(p_break uuid, p_household uuid, p_actor uuid, p_old_series uuid[])
returns int language plpgsql security definer set search_path = '' as $$
declare b public.routine_breaks; tz text; r record; n int := 0; v_series uuid;
begin
  tz := internal.household_tz(p_household);
  -- restore
  for r in select t.* from public.tasks t where t.skipped_break_id = p_break and t.household_id = p_household loop
    if r.due_at > now() and r.status = 'cancelled' and r.deleted_at is null then
      update public.tasks set status = case when assignee_member_id is null then 'unassigned'::public.task_status
                                            else 'accepted'::public.task_status end,
             cancelled_at = null, skipped_break_id = null, version = version + 1, updated_at = now()
       where id = r.id;
      insert into public.task_activity (household_id, task_id, actor_member_id, action, details)
      values (p_household, r.id, p_actor, 'unskipped', '{}');
    else
      update public.tasks set skipped_break_id = null where id = r.id;
    end if;
  end loop;
  select * into b from public.routine_breaks where id = p_break;
  if b.id is not null then
    for r in select t.* from public.tasks t
             where t.household_id = p_household and t.series_id = any (b.series_ids)
               and t.deleted_at is null and t.status not in ('completed', 'cancelled') and t.due_at > now()
               and (t.due_at at time zone tz)::date between b.starts_on and b.ends_on
             for update loop
      update public.task_requests set status = 'cancelled', responded_at = now()
       where task_id = r.id and status in ('pending', 'question', 'countered');
      update public.scheduled_notifications set status = 'cancelled' where task_id = r.id and status = 'pending';
      update public.tasks set status = 'cancelled', cancelled_at = now(), help_wanted = false,
             skipped_break_id = b.id, version = version + 1, updated_at = now()
       where id = r.id;
      insert into public.task_activity (household_id, task_id, actor_member_id, action, details)
      values (p_household, r.id, p_actor, 'skipped', jsonb_build_object('break', b.title));
      n := n + 1;
    end loop;
  end if;
  -- days outside the break that were never created get created now
  foreach v_series in array coalesce(p_old_series, '{}') || coalesce(b.series_ids, '{}') loop
    perform internal.materialize_series(v_series);
  end loop;
  return n;
end $$;

create or replace function internal.break_dates(p_from date, p_to date)
returns text language sql immutable set search_path = '' as $$
  select case when p_from = p_to then to_char(p_from, 'Mon FMDD')
              else to_char(p_from, 'Mon FMDD') || ' – ' || to_char(p_to, 'Mon FMDD') end
$$;

create or replace function public.save_routine_break(
  p_household uuid, p_title text, p_from date, p_to date, p_series uuid[], p_id uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_me uuid; v_id uuid := p_id; v_old uuid[]; r record; v_title text := trim(coalesce(p_title, ''));
begin
  v_me := internal.require_member(p_household);
  if not public.is_adult(p_household) then raise exception 'only grown-ups can add breaks' using errcode = '42501'; end if;
  if v_title = '' then v_title := 'Break'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'pick a start and end date' using errcode = '22023'; end if;
  if p_to - p_from > 366 then raise exception 'a break can be at most a year' using errcode = '22023'; end if;
  if coalesce(cardinality(p_series), 0) = 0 then raise exception 'pick at least one routine' using errcode = '22023'; end if;
  if exists (select 1 from unnest(p_series) x where not exists
             (select 1 from public.task_series s where s.id = x and s.household_id = p_household)) then
    raise exception 'routine not found' using errcode = 'P0002';
  end if;
  if v_id is null then
    insert into public.routine_breaks (household_id, title, starts_on, ends_on, series_ids, created_by_member_id)
    values (p_household, v_title, p_from, p_to, (select array_agg(distinct x) from unnest(p_series) x), v_me)
    returning id into v_id;
  else
    select series_ids into v_old from public.routine_breaks where id = v_id and household_id = p_household for update;
    if v_old is null then raise exception 'break not found' using errcode = 'P0002'; end if;
    update public.routine_breaks set title = v_title, starts_on = p_from, ends_on = p_to,
           series_ids = (select array_agg(distinct x) from unnest(p_series) x), updated_at = now()
     where id = v_id;
  end if;
  perform internal.apply_break(v_id, p_household, v_me, v_old);
  -- one heads-up per person responsible for an affected routine
  for r in select s.owner_member_id m, count(*) n, min(s.title) t
           from public.task_series s join public.household_members hm on hm.id = s.owner_member_id
           where s.id = any (p_series) and s.active and s.owner_status = 'accepted'
             and s.owner_member_id <> v_me and hm.user_id is not null
           group by s.owner_member_id loop
    perform internal.enqueue(p_household, r.m, 'task_cancelled',
      v_title || ' · ' || internal.break_dates(p_from, p_to),
      case when r.n = 1 then 'No ' || r.t || ' on those days.' else r.n || ' of your routines are off on those days.' end,
      null, null, '/tasks', 'break:' || v_id || ':' || r.m || ':' || p_from || ':' || p_to);
  end loop;
  return v_id;
end $$;

create or replace function public.delete_routine_break(p_break uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare b public.routine_breaks; v_me uuid;
begin
  select * into b from public.routine_breaks where id = p_break for update;
  if b.id is null then raise exception 'break not found' using errcode = 'P0002'; end if;
  v_me := internal.require_member(b.household_id);
  if not public.is_adult(b.household_id) then raise exception 'only grown-ups can change breaks' using errcode = '42501'; end if;
  delete from public.routine_breaks where id = p_break;
  perform internal.apply_break(p_break, b.household_id, v_me, b.series_ids);
end $$;

-- ---------------------------------------------------------------- chat: cards, replies, reactions, polls
alter table public.chat_messages add column if not exists kind text not null default 'text';
alter table public.chat_messages add column if not exists task_id uuid references public.tasks (id) on delete set null;
alter table public.chat_messages add column if not exists reply_to_id bigint references public.chat_messages (id) on delete set null;
alter table public.chat_messages add column if not exists poll jsonb;
alter table public.chat_messages drop constraint if exists chat_message_kind;
alter table public.chat_messages add constraint chat_message_kind check (kind in ('text', 'ask', 'help', 'done', 'poll'));
alter table public.chat_messages drop constraint if exists chat_message_not_empty;
alter table public.chat_messages add constraint chat_message_not_empty
  check (deleted_at is not null or kind <> 'text' or length(trim(body)) > 0 or photo_path is not null);
create index if not exists chat_messages_task_idx on public.chat_messages (task_id) where task_id is not null;

create table if not exists public.chat_reactions (
  message_id bigint not null references public.chat_messages (id) on delete cascade,
  member_id uuid not null references public.household_members (id) on delete cascade,
  thread_id uuid not null references public.chat_threads (id) on delete cascade,
  household_id uuid not null references public.households (id) on delete cascade,
  emoji text not null check (emoji in ('❤️', '😂', '👍', '😮', '😢', '🙏')),
  created_at timestamptz not null default now(),
  primary key (message_id, member_id)
);
create index if not exists chat_reactions_thread_idx on public.chat_reactions (thread_id);
create table if not exists public.chat_poll_votes (
  message_id bigint not null references public.chat_messages (id) on delete cascade,
  member_id uuid not null references public.household_members (id) on delete cascade,
  thread_id uuid not null references public.chat_threads (id) on delete cascade,
  household_id uuid not null references public.households (id) on delete cascade,
  option smallint not null check (option between 0 and 5),
  created_at timestamptz not null default now(),
  primary key (message_id, member_id)
);
create index if not exists chat_poll_votes_thread_idx on public.chat_poll_votes (thread_id);
alter table public.chat_reactions enable row level security;
alter table public.chat_poll_votes enable row level security;
drop policy if exists chat_reactions_select on public.chat_reactions;
drop policy if exists chat_poll_votes_select on public.chat_poll_votes;
create policy chat_reactions_select on public.chat_reactions for select to authenticated
  using (public.in_chat_thread(thread_id));
create policy chat_poll_votes_select on public.chat_poll_votes for select to authenticated
  using (public.in_chat_thread(thread_id));
grant select on public.chat_reactions, public.chat_poll_votes to authenticated;
revoke insert, update, delete on public.chat_reactions, public.chat_poll_votes from authenticated, anon;

-- push to everyone else in the chat
create or replace function internal.chat_notify(t public.chat_threads, p_me uuid, p_msg bigint, p_text text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_name text := internal.member_name(p_me); r record;
begin
  for r in select cm.member_id from public.chat_members cm
           join public.household_members m on m.id = cm.member_id
           where cm.thread_id = t.id and cm.member_id <> p_me and m.user_id is not null loop
    perform internal.enqueue(t.household_id, r.member_id, 'chat_message',
      case when t.kind = 'family' then v_name || ' · Family' else v_name end,
      left(p_text, 180), null, null, '/chat/' || t.id, 'chat:' || p_msg || ':' || r.member_id);
  end loop;
end $$;

drop function if exists public.send_message(uuid, text, text);
create or replace function public.send_message(p_thread uuid, p_body text, p_photo_path text default null,
                                               p_reply_to bigint default null)
returns public.chat_messages language plpgsql security definer set search_path = '' as $$
declare t public.chat_threads; v_me uuid; msg public.chat_messages;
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
  if p_reply_to is not null and not exists (select 1 from public.chat_messages where id = p_reply_to and thread_id = t.id) then
    raise exception 'that message is not in this chat' using errcode = '22023';
  end if;

  insert into public.chat_messages (thread_id, household_id, author_member_id, body, photo_path, reply_to_id)
  values (t.id, t.household_id, v_me, v_body, p_photo_path, p_reply_to) returning * into msg;
  update public.chat_threads set last_message_at = msg.created_at where id = t.id;
  update public.chat_members set last_read_at = msg.created_at where thread_id = t.id and member_id = v_me;
  perform internal.chat_notify(t, v_me, msg.id, case when v_body = '' then '📷 Photo' else v_body end);
  return msg;
end $$;

create or replace function public.send_poll(p_thread uuid, p_question text, p_options text[])
returns public.chat_messages language plpgsql security definer set search_path = '' as $$
declare t public.chat_threads; v_me uuid; msg public.chat_messages; v_q text := trim(coalesce(p_question, ''));
        v_opts text[];
begin
  select * into t from public.chat_threads where id = p_thread;
  v_me := internal.my_chat_member(p_thread);
  if t.id is null or v_me is null then raise exception 'not in this chat' using errcode = '42501'; end if;
  v_opts := array(select left(trim(o), 80) from unnest(coalesce(p_options, '{}')) with ordinality u(o, i)
                  where trim(o) <> '' order by i);
  if v_q = '' or length(v_q) > 200 then raise exception 'write a question (up to 200 letters)' using errcode = '22023'; end if;
  if cardinality(v_opts) not between 2 and 6 then raise exception 'a poll needs 2 to 6 choices' using errcode = '22023'; end if;
  insert into public.chat_messages (thread_id, household_id, author_member_id, body, kind, poll)
  values (t.id, t.household_id, v_me, v_q, 'poll', jsonb_build_object('question', v_q, 'options', to_jsonb(v_opts)))
  returning * into msg;
  update public.chat_threads set last_message_at = msg.created_at where id = t.id;
  update public.chat_members set last_read_at = msg.created_at where thread_id = t.id and member_id = v_me;
  perform internal.chat_notify(t, v_me, msg.id, '📊 ' || v_q);
  return msg;
end $$;

create or replace function public.vote_poll(p_message bigint, p_option int)
returns void language plpgsql security definer set search_path = '' as $$
declare msg public.chat_messages; v_me uuid;
begin
  select * into msg from public.chat_messages where id = p_message;
  v_me := internal.my_chat_member(msg.thread_id);
  if msg.id is null or v_me is null then raise exception 'not in this chat' using errcode = '42501'; end if;
  if msg.kind <> 'poll' or msg.deleted_at is not null then raise exception 'not a poll' using errcode = '22023'; end if;
  if p_option is null then
    delete from public.chat_poll_votes where message_id = p_message and member_id = v_me;
    return;
  end if;
  if p_option < 0 or p_option >= jsonb_array_length(msg.poll -> 'options') then
    raise exception 'no such choice' using errcode = '22023';
  end if;
  insert into public.chat_poll_votes (message_id, member_id, thread_id, household_id, option)
  values (p_message, v_me, msg.thread_id, msg.household_id, p_option)
  on conflict (message_id, member_id) do update set option = excluded.option, created_at = now();
end $$;

create or replace function public.react_message(p_message bigint, p_emoji text)
returns void language plpgsql security definer set search_path = '' as $$
declare msg public.chat_messages; v_me uuid;
begin
  select * into msg from public.chat_messages where id = p_message;
  v_me := internal.my_chat_member(msg.thread_id);
  if msg.id is null or v_me is null then raise exception 'not in this chat' using errcode = '42501'; end if;
  if p_emoji is null or p_emoji = '' then
    delete from public.chat_reactions where message_id = p_message and member_id = v_me;
    return;
  end if;
  insert into public.chat_reactions (message_id, member_id, thread_id, household_id, emoji)
  values (p_message, v_me, msg.thread_id, msg.household_id, p_emoji)
  on conflict (message_id, member_id) do update set emoji = excluded.emoji, created_at = now();
end $$;

-- deleting a message also clears its poll and reactions
create or replace function public.delete_message(p_message bigint)
returns void language plpgsql security definer set search_path = '' as $$
declare msg public.chat_messages; v_me uuid;
begin
  select * into msg from public.chat_messages where id = p_message for update;
  if msg.id is null then raise exception 'message not found' using errcode = 'P0002'; end if;
  v_me := internal.my_chat_member(msg.thread_id);
  if v_me is null or msg.author_member_id is distinct from v_me or msg.kind not in ('text', 'poll') then
    raise exception 'you can only delete your own messages' using errcode = '42501';
  end if;
  update public.chat_messages set deleted_at = now(), body = '', photo_path = null, poll = null where id = p_message;
  delete from public.chat_reactions where message_id = p_message;
  delete from public.chat_poll_votes where message_id = p_message;
end $$;

-- Cards the app posts by itself in the family chat. They send no push and add no red dot.
create or replace function internal.post_family_card(p_household uuid, p_author uuid, p_kind text, p_task uuid, p_body text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_thread uuid; v_at timestamptz;
begin
  select id into v_thread from public.chat_threads where household_id = p_household and kind = 'family';
  if v_thread is null then return; end if;
  -- "ask everyone" makes several requests at once: one card per task per action
  if exists (select 1 from public.chat_messages where thread_id = v_thread and task_id = p_task
             and kind = p_kind and created_at = now()) then return; end if;
  insert into public.chat_messages (thread_id, household_id, author_member_id, body, kind, task_id)
  values (v_thread, p_household, p_author, left(coalesce(p_body, ''), 4000), p_kind, p_task)
  returning created_at into v_at;
  update public.chat_threads set last_message_at = v_at where id = v_thread;
  if p_author is not null then
    update public.chat_members set last_read_at = greatest(last_read_at, v_at)
     where thread_id = v_thread and member_id = p_author;
  end if;
end $$;

create or replace function internal.task_requests_chat_card()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_title text;
begin
  if new.status <> 'pending' then return null; end if;
  select title into v_title from public.tasks where id = new.task_id and deleted_at is null;
  if v_title is null then return null; end if;
  perform internal.post_family_card(new.household_id, new.requested_by_member_id, 'ask', new.task_id, v_title);
  return null;
exception when others then
  return null; -- a chat card must never block the ask itself
end $$;
drop trigger if exists task_requests_chat_card on public.task_requests;
create trigger task_requests_chat_card after insert on public.task_requests
  for each row execute function internal.task_requests_chat_card();

create or replace function internal.tasks_chat_card()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.deleted_at is not null then return null; end if;
  if old.status = 'completed' and new.status <> 'completed' then
    -- undone right away: take the celebration back
    delete from public.chat_messages where task_id = new.id and kind = 'done' and created_at > now() - interval '15 minutes';
  elsif new.status = 'completed' and old.status is distinct from 'completed' then
    perform internal.post_family_card(new.household_id, coalesce(new.completed_by_member_id, new.assignee_member_id),
                                      'done', new.id, new.title);
  elsif new.help_wanted and not old.help_wanted and new.status not in ('completed', 'cancelled') then
    perform internal.post_family_card(new.household_id, new.assignee_member_id, 'help', new.id, new.title);
  end if;
  return null;
exception when others then
  return null;
end $$;
drop trigger if exists tasks_chat_card on public.tasks;
create trigger tasks_chat_card after update of status, help_wanted on public.tasks
  for each row execute function internal.tasks_chat_card();

-- chat list: cards don't count as unread; the preview knows the message kind
drop function if exists public.chat_overview(uuid);
create or replace function public.chat_overview(p_household uuid)
returns table (thread_id uuid, kind text, other_member_id uuid, last_message_at timestamptz,
               last_body text, last_has_photo boolean, last_author_member_id uuid, unread int, last_kind text)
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
           where x.thread_id = t.id and x.created_at > cm.last_read_at and x.kind in ('text', 'poll')
             and x.author_member_id is distinct from v_me and x.deleted_at is null),
         lm.kind
  from public.chat_members cm
  join public.chat_threads t on t.id = cm.thread_id
  left join lateral (select x.body, x.photo_path, x.author_member_id, x.kind from public.chat_messages x
                     where x.thread_id = t.id and x.deleted_at is null
                     order by x.id desc limit 1) lm on true
  where cm.member_id = v_me and t.household_id = p_household
  order by (t.kind = 'family') desc, t.last_message_at desc nulls last;
end $$;

-- ---------------------------------------------------------------- realtime
do $$
declare t text;
begin
  foreach t in array array['routine_breaks', 'chat_reactions', 'chat_poll_votes'] loop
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
grant execute on function public.notification_action(text, text) to anon;
revoke execute on function public.calendar_import_events(uuid, text, timestamptz, timestamptz, jsonb),
  public.calendar_export_rows(uuid), public.calendar_oauth_begin(uuid, text), public.calendar_oauth_finish(text)
  from authenticated;
revoke execute on all functions in schema internal from public, anon, authenticated;
grant execute on function internal.is_valid_timezone(text), internal.member_household(uuid),
  internal.safe_uuid(text), internal.can_set_photo(uuid, uuid) to authenticated;
grant execute on all functions in schema internal to service_role;
