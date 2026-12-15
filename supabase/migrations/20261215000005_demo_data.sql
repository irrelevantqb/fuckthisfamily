-- Optional sample household, clearly labelled as demo data (households.is_demo = true).
-- Created only when a signed-in user asks for it; never mixed into a real household.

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
  t := public.create_task(h, 'Take out recycling (demo)', (d + 2 + time '19:00') at time zone tz, 10, 'chore',
                          p_recurrence => ('{"freq":"weekly","days":[' || extract(dow from d + 2)::int || ']}')::jsonb);

  insert into public.dog_care_logs (household_id, pet_id, care_type, potty_result, done_by_member_id, occurred_at, created_by)
  values (h, dog, 'potty', 'both', me, now() - interval '2 hours', auth.uid()),
         (h, dog, 'feed', null, partner, now() - interval '5 hours', auth.uid()),
         (h, dog, 'walk', null, me, now() - interval '2 hours', auth.uid());
  return h;
end $$;

revoke execute on function public.create_demo_household(text) from anon, public;
grant execute on function public.create_demo_household(text) to authenticated;
