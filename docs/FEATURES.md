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

## Routines (repeating tasks with one responsible person)
- Any repeating task (every day, Mon–Fri, picked days) is a **routine** with one responsible person: you, anyone in the family with their own login (adults and kids), or no one yet.
- Picking yourself makes it yours right away. Picking someone else sends them **one** request. Once they accept, every day is theirs, with reminders, for the next two weeks and onward.
- **Need help?** on any day:
  - *Just this time*: ask one person, or **Anyone** (the first yes takes it). The day stays yours, and reminders keep coming to you, until someone says yes.
  - *From now on*: ask someone to take over the routine. You stay responsible until they accept.
- **One day, right away:** anyone with a login can open any routine day (or tap **I’ll do it** in the routine’s *Coming up* list) and take just that day. The person who had it is told.
- **Split by weekday:** on a routine page, **I’ll do some days** lets you take, say, every Monday right away; the routine then shows *Who does which day* (Mon: Mom · Tue–Fri: Dad). You can also ask someone to take some weekdays (**Ask for a change → Some days**); that waits for their one-time yes. **Stop doing Mondays** gives them back to the main person.
- A missed day never blocks the next ones. Editing a routine updates the upcoming days but keeps days someone is covering. **Stop repeating** removes the upcoming days.
- Kids can get their own login: Settings → Family → invite, linked to the kid's profile.

## Answering requests
- Tapping a request notification opens a focused screen with the task, who asked, their message, and big **Accept** / **Decline** buttons. Decline takes an optional reason.
- On Home, anything waiting for your answer pops up front, soonest first, with a red "Starts in …" badge when it's under 3 hours away. **Later** hides it until the app is reopened; it still shows under *Needs you*.
