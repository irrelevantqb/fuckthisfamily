-- Small user-facing helpers.

-- "Send me a test notification" from Settings: goes through the normal queue and push path.
create or replace function public.send_test_notification(p_household uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_me uuid;
begin
  v_me := internal.require_member(p_household);
  if exists (select 1 from public.notifications where member_id = v_me and kind = 'test'
             and created_at > now() - interval '30 seconds') then
    raise exception 'please wait a moment before sending another test' using errcode = '22023';
  end if;
  perform internal.enqueue(p_household, v_me, 'test', 'Homebase test notification',
                           'Notifications are working on this device.', null, null, '/settings');
end $$;

-- Undo a dog-care entry logged by mistake (the potty timer recalculates automatically).
create or replace function public.delete_dog_log(p_log uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare l public.dog_care_logs;
begin
  select * into l from public.dog_care_logs where id = p_log;
  if l.id is null then raise exception 'entry not found' using errcode = 'P0002'; end if;
  perform internal.require_member(l.household_id);
  if l.created_by is distinct from auth.uid() and not public.is_admin(l.household_id) then
    raise exception 'only the person who logged it or an admin can remove it' using errcode = '42501';
  end if;
  delete from public.dog_care_logs where id = p_log;
end $$;

revoke execute on function public.send_test_notification(uuid), public.delete_dog_log(uuid) from anon, public;
grant execute on function public.send_test_notification(uuid), public.delete_dog_log(uuid) to authenticated;
