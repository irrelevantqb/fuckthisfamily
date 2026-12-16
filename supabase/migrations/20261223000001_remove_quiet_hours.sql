-- Quiet hours are gone: phone notifications go out at any hour. The columns stay (nothing deleted),
-- but are cleared and no longer used.
create or replace function internal.in_quiet_hours(p_member uuid, p_at timestamptz default now())
returns boolean language sql stable security definer set search_path = '' as $$
  select false
$$;

alter table public.notification_preferences alter column quiet_start drop default;
alter table public.notification_preferences alter column quiet_end drop default;
update public.notification_preferences set quiet_start = null, quiet_end = null
 where quiet_start is not null or quiet_end is not null;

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
