# Setup

## Local development
1. `npm install`
2. Start Docker, then `npx supabase start`. It prints a local API URL and publishable key.
3. `npx supabase db reset --local` — applies everything in `supabase/migrations/`.
4. `cp .env.example .env.local` and fill in the local URL/key (and a VAPID public key if testing push).
5. Optional push: `cp supabase/functions/.env.example supabase/functions/.env`, fill it in,
   `npx supabase functions serve send-push`, and point the Vault secrets (docs/ENV.md) at it.
6. `npm run dev` → http://127.0.0.1:5173

Tests:
- `npm test` — unit tests (potty timer maths incl. DST).
- `npm run test:db` — `supabase/tests/homebase_scenarios.sql`, runs inside a transaction and
  rolls back. Covers availability-aware suggestions, request/decline/re-offer, escalations and
  de-duplication, the potty timer rules, recurring schedule history, optimistic-concurrency
  conflicts, cross-household isolation (tables + storage), briefings and the cron runner.

## Deploying Supabase
```bash
npx supabase link --project-ref <ref>
npx supabase db push --dry-run   # review
npx supabase db push
npx supabase config push         # auth site URL / redirect URLs from supabase/config.jsonc
npx supabase secrets set CRON_SECRET=... VAPID_PUBLIC_KEY=... VAPID_PRIVATE_KEY=... VAPID_SUBJECT=mailto:...
npx supabase functions deploy send-push --use-api
```
Then create the two Vault secrets from docs/ENV.md.

In `supabase/config.jsonc`, set `auth.site_url` and `auth.additional_redirect_urls` to your
deployed URL before `config push` — sign-up confirmation and password-reset emails link there.
The auth settings in `config.jsonc` mirror the hosted project's, so `config push` only
changes what you edited.

**Email confirmation is off.** Supabase's built-in mailer only delivers to members of your
Supabase organization (and a few messages per hour), so sign-ups work without confirming an
email. Nobody can see a household without an invite link. To turn confirmation back on, add
SMTP (Supabase → Authentication → Emails → SMTP; e.g. Resend, Postmark), set
`auth.email.enable_confirmations` to `true` in `config.jsonc`, and run `supabase config push`.
Password reset and "Email link" sign-in also need SMTP to reach family members.

## Google Calendar and Ask AI
One Google Cloud project covers both. Until the secrets are added, the app shows "Not set up yet".
1. https://console.cloud.google.com/projectcreate → new project "Homebase".
2. https://console.cloud.google.com/apis/library/calendar-json.googleapis.com → Enable.
3. https://console.cloud.google.com/auth/overview → Get started: app name Homebase, your email,
   Audience **External**. Then **Data access → Add scopes**: `.../auth/calendar.readonly` and
   `.../auth/calendar.app.created` (plus `openid`, `email`). Then **Audience → Publish app**
   ("In production"); in Testing mode Google signs people out after 7 days. The family will see
   Google's "unverified app" screen once: Advanced → Go to Homebase.
4. https://console.cloud.google.com/auth/clients → Create client → Web application. Authorized
   redirect URI: `https://<project-ref>.supabase.co/functions/v1/google-calendar`.
5. https://aistudio.google.com/apikey → Create API key in the same project (free tier, no billing).
6. Supabase → Edge Functions → Secrets: add `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`,
   `GEMINI_API_KEY`. No redeploy needed.

## Deploying the frontend (Vercel)
Framework preset: Vite. Build `npm run build`, output `dist`. Add the three `VITE_*` variables.
`vercel.json` sends all app routes (e.g. `/join/<token>`) to `index.html` and keeps the
service worker uncached.

## Demo data
On the first screen after sign-up, "Try with demo data" makes a separate household named
"Demo Family (sample data)" with fake members, tasks and dog logs. It's clearly labelled
DEMO in the app and can be deleted from its settings. Real households never get sample data.
