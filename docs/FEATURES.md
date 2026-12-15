# Features

## ✅ Implemented (Phase 1)
- **Accounts & household:** email/password sign-up, household creation, invite links with role
  (admin/adult/child), expiry and revoke; child profiles without accounts; pets; switch between
  households; leave/delete household; remove members.
- **Dashboard:** one status card, what needs you, dog card with one-tap potty log, what's coming up today.
- **Calendar & availability:** week strip + agenda, events with privacy (others see "Busy"),
  weekly recurring schedules (editing keeps history), one-off exceptions, blocked time,
  conflict warnings, family availability view.
- **Tasks:** create as *ask someone*, *anyone can take it*, or *I'll do it*. Availability-aware
  suggestions (available / conflict / already busy / workload) — a suggestion, never an
  assignment. Accept, decline (with reason), ask a question, suggest another time, hand over,
  claim, start, complete, cancel, reopen. Checklists, comments, file attachments, full history,
  recurring tasks, edit conflicts detected (no silent overwrites).
- **Dog care:** pee/poop/both/didn't-go, walk, food, water, medicine, grooming, custom; log
  "it was earlier"; undo. Potty timer = last *successful* potty + interval (default 3h);
  a "didn't go" schedules a short retry (default 45 min) without resetting the timer.
  Ask someone to take the next break. Pure arithmetic — no AI.
- **Notifications:** in-app inbox + Web Push. Task requests, accept/decline updates,
  escalation for uncovered tasks at 4h/2h/1h/30m before due (configurable; stops the moment
  someone accepts; never duplicated), pre-task reminders, potty due/overdue, morning briefing
  and evening preview (plain templates), quiet hours, per-type preferences.
- **Realtime:** every screen updates live when another family member changes something.
- **PWA:** installable, offline app shell, icons, iOS install guidance.
- **Design:** phone-first monochrome look, light/dark/auto theme (Settings → Appearance), bottom bar with a + button for quick adds.
- **Repeating tasks:** every day, Mon–Fri or chosen days. Every upcoming day shows in the calendar; the next real task is created when the current one is done.
- **Security:** Row Level Security on every table and on file storage — a household can only
  ever see its own data. Privileged actions run in database functions with role checks.

## ⚙️ Needs configuration
- **Phone push:** VAPID keys + function secrets + Vault secrets (docs/ENV.md). iPhone requires
  installing to the Home Screen. Verified end-to-end against a test push endpoint; real-device
  delivery should be checked on your phones.
- **Auth emails:** email confirmation is turned off because Supabase's built-in mailer only
  reaches your Supabase org's members. Password reset and "Email link" sign-in need SMTP
  (Supabase → Authentication → SMTP) to work for family members. See docs/SETUP.md.

## 🗓️ Planned
- **Phase 2:** Ask AI (Gemini Flash-Lite) for natural-language task creation and summaries;
  Google Calendar sync (the schema already has `source`/`external_id` on events).
- **Phase 3:** Family chat, shopping lists, household memory/notes.
