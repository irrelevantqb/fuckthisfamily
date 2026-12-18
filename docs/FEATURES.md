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
  and evening preview (plain templates), per-type preferences. Phone notifications go out at any hour (no quiet hours).
- **Realtime:** every screen updates live when another family member changes something.
- **PWA:** installable, offline app shell, icons, iOS install guidance.
- **Design:** "Blue & white glass" look (Fraunces headings, Bricolage Grotesque text), light/dark/auto theme (Settings → Appearance), bottom bar with a + button for quick adds.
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

- **Google Calendar + Ask AI:** need a Google Cloud project, an OAuth client and an AI Studio
  key, added as function secrets. Steps in docs/SETUP.md ("Google Calendar and Ask AI").

## 🗓️ Planned
- **Later:** Shopping lists, household memory/notes. (Family chat is done, without AI.)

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

## Weekly schedule (work, school)
- **My schedule** (Settings, the + button → Work schedule, or Home's "Next: Work" row) shows your week Mon–Sun with your shifts drawn in.
- Add a shift with presets (Work, School, Practice, Gym), days (Mon–Fri / Weekends / Every day shortcuts), hours, and whether you **can't help** or are **busy but reachable**.
- **Overnight shifts** work: 10 PM–6 AM ends the next morning.
- **Change a day**: a day off, or different hours for one date. Every other week stays the same. **Time off** is a one-time block.
- You edit your own; adults edit kids' (and people without a login); admins edit anyone's. Everyone can view.
- **Dates**: pick a **first day** and an optional **last day**, e.g. classes Mon–Fri 9–5 from Jan 4 until Mar 19. Items that start later show under **Coming up** and don't count as busy until then; after the last day they drop off by themselves.
- **Remove** takes an item off right away. One that hasn't started yet is deleted; one that has keeps its past weeks in history. New items start on the family's local date (not the server's).
- Home shows "At work · until 5 PM" or your next shift. "Ask for help" and suggestions treat the shift as unavailable.

## "Did you finish?" check-ins
- When a task you own reaches its end time, you get **Did you finish …?** instead of a plain "Overdue" ping.
- Tapping it opens a one-tap screen: **Yes, I'm done** · **Not yet** (asks again in 15 min) · **Need help** (ask one person or everyone to cover).
- Unanswered check-ins also wait in the Home pop-up.
- On **Android and computers**, the notification itself has **I'm done** / **Need help** buttons. "I'm done" completes the task without opening the app, using a random one-time code that expires in 24 hours.
- **iPhone**: Apple doesn't show buttons on web-app notifications, so a tap opens the one-tap screen. A lock-screen "Live Activity" (the Google Maps style) needs a native iOS app.

## Photos
- Profile photos for yourself (Settings → My profile), kids (Settings → Family → the child) and pets (the pet's sheet). Photos are shrunk on the phone and stored privately; only your family can see them.

## Chat
- One **family chat** (everyone with a login, kids included once they have one) plus **1-on-1 chats** (Settings → Family → message icon, or Chat → new message).
- Text and photos, live updates, unread badge on Home, push notifications (turn off in Settings → Notifications → Chat messages).
- Only the people in a chat can read it or its photos. You can delete your own messages. No AI.

## Delete and Recently deleted
- Delete a task (••• → Delete task) or a whole routine (routine page ••• → Delete routine). On a routine day you choose "Just this day" or "The whole routine".
- Deleted items go to **Recently deleted** (Tasks header trash icon, the Done tab, or Settings) for 30 days, then they're gone for good. The toast after deleting has **Undo**.
- Deleting withdraws open asks and stops reminders; restoring brings the task back (open again if it had no one yet). A deleted routine day isn't re-created.
- The creator, the person doing it, or an admin can delete. Cancelled tasks in Done have a delete shortcut. Stopped routines can be deleted too.

## Asking for help
- "Ask someone" (open tasks, the new-task form) and "Need help?" (your own tasks and routine days) both offer **Everyone**, **Whoever's free** (people with nothing on their calendar or schedule then), or one person. The first to say yes takes it; the other asks are withdrawn.
- On someone else's task, **Offer to help** opens a 1-on-1 chat with them.

## Smaller fixes
- Chat shows profile photos in 1-on-1 chats too; the family chat uses stacked family photos. Home has a **Chat** section with a red dot for unread messages.
- Delete your own task comments. Admins can remove a pet. Notifications has **Clear all** (chats aren't affected).

## Google Calendar (Settings → Google Calendar)
- Each adult can connect their own Google account. Events from the calendars they pick (1 day
  back to 60 days ahead) come in read-only and refresh every 15 minutes. The rest of the family
  sees them as just "Busy" unless they choose "Event names". All-day events and events marked
  "free" don't block availability.
- Their Homebase tasks (and asks waiting on them, as "Asked: …") go into a separate "Homebase"
  calendar in their Google account, within about a minute of any change, with a link back to the
  task. Homebase can only touch calendars it created. Turning it off removes that calendar.
- Disconnect removes their Google events from Homebase, removes the Homebase calendar from
  Google and revokes access.

## Ask AI (+ menu, or the "Ask AI" row on Home)
- Ask about the family schedule, type things to add ("pick up Khang tomorrow at 3, ask
  everyone"), snap a flyer, or record a voice note (up to 60 s). English or Vietnamese.
- The AI only suggests. Each suggestion is a card you can edit and approve; nothing is added or
  assigned until you tap Approve. It sees only what you can see; others' private events are sent
  as "Busy".
- Runs on Google Gemini's free tier (Flash-Lite). On the free tier Google may use requests to
  improve its products, and people may read them; the page says so. The family gets 50 AI
  requests a day.

## Mark done for someone else
- When someone's task is past its time and still open, anyone can tick it off for them: the round ✓
  on the task row (Home and Tasks), or "Mark done for Mom" on the task screen. The task stays theirs,
  the history says who checked it off, they get a notification, and the toast has Undo.

## Breaks for routines (Tasks → Routines → Breaks)
- Add a break (e.g. "Winter break, Dec 22 – Jan 2") and tick which routines are off. Those days are
  skipped for everyone, the people responsible get one heads-up, and the routines carry on after.
- "Skip days…" on a routine opens the same sheet with just that routine ticked. Editing or deleting
  a break brings back the days it no longer covers. The calendar shows the break on those days.

## Family chat
- Every ask shows up in the family chat as a card with a live status (Waiting / has it ✓ / Done 🎉);
  the person asked can Accept or Decline right on the card. "Needs help" shows as a card too.
- Finishing a task posts a small celebration with confetti (Undo takes it back). Cards don't add a
  red dot or a push.
- Tap a message to react (❤️😂👍😮😢🙏) or reply; double-tap for ❤️; swipe right to reply.
- 📊 polls with live results, "Mom is typing…", "Seen by …", and emoji-only messages show big.

## Tasks: one Notes box
- Tasks and routines have a single **Notes** box (the separate "Details" box is gone). Older
  details, if any, show inside Notes.

## Combine two people (Settings → Family → "Combine two people", admins)
- For when one person ended up in the list twice (for example a login account and a profile
  added before they joined).
- Pick who to **keep** (their name stays) and who to **fold into them**, and whether they're a
  grown-up admin, grown-up, or kid.
- Everything for, by or assigned to the folded person moves over: tasks, routines, asks, schedule,
  chats, reactions, notifications, phone notifications and Google Calendar. Their login now signs
  in as the kept person.
- Two people who both have their own login can't be combined, and you can't fold yourself away.

## Focus (+ menu → Focus, or "Start a focus session" on Home)
- **Timer** (25 / 50 / 90 min or any length up to 10 hours) or **Stopwatch** (counts up until you end it). Optional label, e.g. "Bio study".
- The clock runs from the server's start time, so closing the app doesn't lose it. **Pause / Resume**, **+10 min** (timer), **End**. A timer ends by itself and sends "Time's up".
- While you focus:
  - You show as **busy** (a busy time is added and trimmed when you finish), so nobody is suggested you for tasks. The family sees "QB · Focusing until 3:30" on Home and in your 1-on-1 chat.
  - **Notifications are held** (still in the bell). Urgent tasks, things due in the next 30 minutes and escalations still come through. When you finish, one summary: "While you focused: 2 messages, 1 reminder."
  - Someone who messages you 1-on-1 gets **one auto-reply** per session: "QB is focusing until 3:30 PM and will see this after." The family chat is unchanged.
- The done screen shows how long you focused, how many notifications were held, and **Today: Xh Ym focused**.

## Import my schedule (Ask AI → Import my schedule, or + → Import my day)
- Snap a photo of your handwritten plan, or type it ("after Jan 4 Mondays and Wednesdays Viet Club 2:45–4:30").
- Pick **which day** it's for (defaults to tomorrow) and whether to **clear your other one-time busy times that day first**. Weekly schedules are never cleared.
- Review every item (untick, rename, fix times). Weekly items show their days and first/last dates. **Add to my schedule** saves them all at once; your family sees them as busy times.

## Plan my day (Ask AI)
- Plans today (or tomorrow after 6 PM) around your classes, shifts and tasks and suggests 1–4 focus blocks. Add them to your schedule, then tap **Start focus** when it's time.

## Ask AI chat
- The chat is kept on your phone: leave the screen or close the app and it's still there. An answer that arrives after you leave lands in the chat. **New chat** clears it.
- It remembers your last few questions and what it suggested, so a follow-up like "it's only Mondays and Wednesdays" fixes the earlier suggestion.
- **Redo** under any answer asks again (and tells the AI the last answer didn't work). Photos and voice notes can be redone until you close the app.
- Every suggestion asks **Is this correct?** with **Accept**, **Adjust** (edit first) and **Decline** (with Undo). Nothing is saved until you accept.
- **Move things**: "the vet appointment got moved to Friday" suggests moving that task or calendar event (the old and new time are shown). Accept moves it, and the person doing a task is told as usual. Events from Google Calendar are changed in Google Calendar.
- **Import my schedule** and **Plan my day** stay available as buttons above the message box.

## Calendar month view
- On the Calendar, **Month** expands the week strip into the whole month, with event and task names on each day (like Apple Calendar). Tap a day to see its list below; **Week** collapses it. Your choice is remembered.

## Calendar filters (Calendar tab)
- The grid (week dots and month view) shows one person's things: **Me** by default, or tap a name, or **Everyone**. The day list below always shows everyone.
- **Tasks** and **Routines** buttons hide or show tasks and repeating routines on the grid. Choices are remembered on the device.
- **All / My schedule / Family & routines** (Calendar, and Home's "Coming up"; each remembered on the device):
  - **My schedule:** your weekly schedule (classes, work), your busy times, events that are just yours (including from Apple/Google) and your one-off tasks.
  - **Family & routines:** routines (anyone's), family events, other people's events and tasks. Nobody's weekly schedule or busy times, to keep it clean.
  - **All:** everything. The people chips and the Routines button only show here; picking a person shows only what involves them, on the calendar and in the day list ("Everyone" shows all).

## Apple Calendar (Settings → Apple Calendar)
**Homebase → Apple:** "Make my calendar link" gives a private subscription link (`calendar-feed` function).
- **Add to iPhone** opens it as `webcal://`, or **Copy link** to paste it into Calendar on any device.
- Toggles for what goes in it: my tasks, routines, tasks I'm asked to do, my events, family events, other people's shared events (never private ones), my weekly schedule, my busy times.
- Options: an alert before tasks (none to 1 day), how far ahead (1 week–1 year).
- **New link** kills the old one; **Turn off** stops it. Apple refreshes subscriptions on its own schedule. Alerts only work if "Remove Alerts" is off when subscribing.
- A person's own Apple/Google events are never sent back into their feed.

**Apple → Homebase:** up to 5 iCloud "Public Calendar" links (`apple-calendar` function). Only `icloud.com` links are accepted, including after redirects.
- Each calendar has its own settings:
  - on/off
  - what the family sees ("Busy" or event names)
  - counts as busy
  - all-day events
  - locations
  - read ahead (1 week–1 year)
- Synced every 15 minutes by the minutely cron, and right away after adding or changing it ("Sync" / "Sync all now"). Repeats, skipped days and moved meetings are expanded.
- Events marked "Free" or cancelled in Apple are skipped. Imported events are read-only in Homebase. Removing a calendar deletes its events from Homebase only.

## My schedule: calm week chart + day list
- The chart shows a real week (Sunday–Saturday, with dates and arrows; "This week" jumps back) with your weekly items and one-off times (an imported day plan, time off).
- Blocks have no words and one color; plans that are back to back (or within 15 minutes) merge into one calm block.
- Tap a day (today is picked first) to list its plans below the chart: time, name, and "every week" / "just this day". A weekly item that a one-off time overlaps that day is listed faded as "replaced" and left out of the blocks; other weeks are unchanged.
- Tap an item in the list, in "One-off times & changes", or in the Calendar's day list or Availability tab to edit it or remove it.
- "+ One-off time" adds one, even without a weekly schedule.

## Availability: week at a glance
- Calendar → Availability shows a grid: one row per person, one column per day of the week (arrows and "This week" to move). Each cell shows that person's busy hours that day ("7.5h"); darker means busier, "–" means nothing planned. Overlapping plans count once; "available" overrides don't count.
- Tap a cell to see that person's day below: each plan with its time and kind (weekly, one-off, event, task) and the free windows of an hour or more between 7 AM and 10 PM ("Free 7 AM – 2:30 PM, after 10 PM"). Tap a one-off time to edit it; "Open schedule" goes to their full schedule.

## Breaks: who's off, routines and weekly times
- Add a break from the **+ menu (Break / day off)**, Tasks → Routines → Breaks, a person's schedule (**Days off (break)**), or a routine's "Skip days…". Grown-ups only.
- **Who's on break?** Pick one or several people. Each one ticks their weekly times (School, Piano…) and the routines about them: linked to them, or naming them by full name or initials ("Take NM to school"). Untick anything that keeps going.
- If the dates overlap a break that's already planned, the sheet offers **Add to it**; or pick a break under "Add to". Otherwise it's a new, separate break.
- During a break, paused weekly times disappear from the calendar, the schedule chart and Availability (the person shows free), and paused routines don't run or show. Delete or shorten the break and everything comes back.
- Tap the palm-tree banner on the calendar (or a break in a schedule) to edit or delete it. People whose weekly times are paused get one heads-up.

## Import: day plan, classes, school calendar (Ask AI → Import my schedule)
- **Day plan:** as before (photo of a written plan or typed text, for one day).
- **Classes:** screenshot your class schedule (registration site) or paste it. Each class meeting pattern becomes a weekly time (MW 10–11:15 = one item) from the first day of the term to the last. Enter the first day of the term if the screenshot doesn't show it.
- **School calendar:** photo or PDF (up to 4 MB) of a school-year calendar. Pick whose school it is. Every day off becomes a break that pauses those kids' weekly times and the routines about them. One that overlaps a planned break (like Winter break) is added to it instead of making a duplicate. Review, untick or fix names/dates, then **Add breaks**. Grown-ups only.

## Routine heads-ups and the Sunday week ahead
- **Home → This week's routines** lists routines with days in the next 7 that need attention, one row per routine ("Tomorrow 8:40 AM + 5 more days"):
  - **clash**: the person responsible has something else then (weekly schedule, one-off time or event), like "overlaps your BIO 101 (8:30–10:00 AM)". An "available" override at that time clears it.
  - **no one yet / waiting for …**: nobody has said yes.
  Your own clashes come first. Tap a row to open the routine and change who's responsible or the days.
- **7 PM the day before**, the person with a clash tomorrow gets one push ("Ask someone to cover?"), and whoever set up a routine with no one tomorrow gets one push listing them.
- **Sunday 6 PM**, everyone with an account gets "Your week ahead": breaks (and who's off), their number of tasks and routine days, their busiest day (4+ hours), their clashes, and routine days with no one.
- Both can be turned off in Settings → Notifications (with a preview of the week ahead).

## Lunar calendar: âm lịch dates, Tết, giỗ (Settings → Lunar calendar)
- **Show lunar dates** (on by default, per phone): small âm lịch day numbers under every date on the calendar ("1/12" on the first of a lunar month), and the lunar date next to the day's title. Computed for Vietnam's time zone, like a Vietnamese calendar.
- **Show Tết & lunar holidays** (its own switch, on by default, per phone): holidays appear as a banner on their day (and in red on the calendar): Giao thừa, Tết (Mùng 1–3), Rằm tháng Giêng, Tết Hàn Thực, Giỗ Tổ Hùng Vương, Phật Đản, Tết Đoan Ngọ, Vu Lan, Trung Thu, Ông Công Ông Táo.
- Both switches are also on the calendar itself, next to Today/Week: **Âm lịch** and **🏮 Tết**. With lunar dates off and Tết on, only holiday days get a small lantern.
- **Giỗ & yearly lunar dates:** add a name and the lunar day/month, or pick a solar date and it's converted (handy if you know the date someone passed away). It shows on the right day every year (day 30 in a 29-day month is kept on day 29), and everyone with an account gets a push at 8 AM on the day and, if chosen, 1/3/7/14 days before. Tap it on the calendar to edit.

## Vietnamese (Settings → Language)
- **Per person:** each person picks **English** or **Tiếng Việt** in Settings → App → Language. It's saved on their profile, so every phone they sign in on follows it. An admin can set it for someone else from Settings → Family → (person) → Language, which is handy for grandparents.
- **The app:** menus, buttons, Home, Tasks, task details, asks, Calendar, Dog, Chat, Settings and the rest switch to Vietnamese. Dates read the Vietnamese way (Thứ Sáu, 18/12) on a 24-hour clock.
- **Notifications:** pushes and the bell list come in Vietnamese for that person, e.g. "Mom nhờ bạn làm thay: Pick up Khang". The "I'm done / Need help" buttons become "Xong rồi / Cần giúp".
- **Ask AI** answers in Vietnamese for them.
- **What stays as written:** anything people type (task titles, messages, names) is never translated. A few rare server error messages stay in English.
