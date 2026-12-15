-- Private file storage, realtime publication and background jobs.

-- ---------------------------------------------------------------- storage
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('household-files', 'household-files', false, 10485760,
        array['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/heic', 'application/pdf',
              'text/plain'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create or replace function internal.safe_uuid(p text)
returns uuid language plpgsql immutable as $$
begin
  return p::uuid;
exception when others then
  return null;
end $$;
grant execute on function internal.safe_uuid(text) to authenticated;

-- Files live under "<household_id>/..." and are visible only to that household.
create policy household_files_select on storage.objects for select to authenticated
  using (bucket_id = 'household-files'
         and public.is_member(internal.safe_uuid((storage.foldername(name))[1])));
create policy household_files_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'household-files'
              and public.is_member(internal.safe_uuid((storage.foldername(name))[1])));
create policy household_files_delete on storage.objects for delete to authenticated
  using (bucket_id = 'household-files'
         and public.is_member(internal.safe_uuid((storage.foldername(name))[1]))
         and (owner_id = auth.uid()::text
              or public.is_admin(internal.safe_uuid((storage.foldername(name))[1]))));

-- ---------------------------------------------------------------- realtime
do $$
declare t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
  foreach t in array array['households', 'household_members', 'pets', 'calendar_events',
    'availability_blocks', 'recurring_schedules', 'schedule_exceptions', 'tasks', 'task_requests',
    'task_activity', 'task_comments', 'attachments', 'dog_care_logs', 'notifications'] loop
    if not exists (select 1 from pg_publication_tables
                   where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------- background jobs
create or replace function internal.run_minutely()
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform internal.mark_overdue();
  perform internal.enqueue_briefings();
  perform internal.process_due_notifications(500);
  perform internal.kick_push_sender();
end $$;

-- housekeeping: old delivered rows are not needed forever
create or replace function internal.cleanup()
returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from public.scheduled_notifications
   where status in ('sent', 'cancelled', 'skipped', 'failed') and created_at < now() - interval '90 days';
  delete from public.notifications where created_at < now() - interval '180 days';
end $$;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'homebase-minutely') then
    perform cron.unschedule('homebase-minutely');
  end if;
  if exists (select 1 from cron.job where jobname = 'homebase-cleanup') then
    perform cron.unschedule('homebase-cleanup');
  end if;
  perform cron.schedule('homebase-minutely', '* * * * *', 'select internal.run_minutely()');
  perform cron.schedule('homebase-cleanup', '17 4 * * *', 'select internal.cleanup()');
end $$;

grant execute on all functions in schema internal to service_role;
