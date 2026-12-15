# Architecture

## Data
All tables carry `household_id`; RLS uses SECURITY DEFINER helpers (`is_member`, `is_adult`,
`is_admin`). Writes to tasks and dog care go through RPC functions in
`20261215000002_logic.sql`, which validate roles and state transitions and write the
`task_activity` history. All times are stored as UTC `timestamptz`; the household's IANA
timezone is used for display and for expanding weekly schedules.

## Task workflow
`unassigned → requested → accepted → in_progress → completed` (plus `declined`, `overdue`,
`cancelled`). A request is a row in `task_requests`; the task is only assigned when the person
accepts. Declining returns the task to unassigned and the creator is told, with fresh
suggestions. `update_task` takes the expected `version`; a mismatch raises `P0409` and the app
shows "someone else changed this".

`suggest_assignees(window)` expands each adult's recurring schedules, exceptions, blocks,
events and already-accepted tasks for the window and ranks them. It never assigns.

## Notifications
1. Triggers on tasks / requests / dog logs / households maintain `scheduled_notifications`
   (one row per future reminder, unique `dedupe_key`; rows are cancelled when no longer relevant).
2. `pg_cron` runs `internal.run_minutely()` every minute: processes due rows with
   `FOR UPDATE SKIP LOCKED`, re-checks relevance, picks recipients (available adults first),
   applies quiet hours and preferences, writes `notifications` (in-app), marks overdue tasks and
   queues briefings. Urgent rows are processed immediately on insert.
3. If any push is pending, the database calls the `send-push` Edge Function via `pg_net`
   (URL + shared secret from Vault). The function claims a batch, sends Web Push with VAPID, and
   removes dead subscriptions.

## Frontend
`src/app/household.tsx` holds session + current household and one Realtime channel per
household that invalidates TanStack Query caches. Pages live in `src/pages`, shared UI in
`src/components`. The service worker (`public/sw.js`) caches the app shell and handles push.
