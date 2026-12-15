# Setup

## Local development
1. `npm install`
2. Start Docker, then `npx supabase start`. It prints a local API URL and publishable key.
3. `npx supabase db reset --local` — applies everything in `supabase/migrations/`.
4. `cp .env.example .env.local` and fill in the local URL/key (and a VAPID public key if testing push).
5. Optional push: `cp supabase/functions/.env.example supabase/functions/.env`, fill it in,
   `npx supabase functions serve send-push`, and point the Vault secrets (docs/ENV.md) at it.
6. `npm run dev` → http://127.0.0.1:5173
   Email confirmation is on (same as production): confirmation emails land in the local
   mail viewer at http://127.0.0.1:54324.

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
The auth settings in `config.jsonc` mirror the hosted project's (email confirmation on,
authenticator MFA allowed), so `config push` only changes what you edited.

**Email sending:** Supabase's built-in mailer only delivers to members of your Supabase
organization and a few messages per hour. Before inviting family, add SMTP
(Supabase → Authentication → Emails → SMTP; e.g. Resend, Postmark) — or turn off
"Confirm email" if you're fine with accounts working without email verification
(nobody can see a household without an invite link either way).

## Deploying the frontend (Vercel)
Framework preset: Vite. Build `npm run build`, output `dist`. Add the three `VITE_*` variables.
`vercel.json` sends all app routes (e.g. `/join/<token>`) to `index.html` and keeps the
service worker uncached.

## Demo data
On the first screen after sign-up, "Try with demo data" makes a separate household named
"Demo Family (sample data)" with fake members, tasks and dog logs. It's clearly labelled
DEMO in the app and can be deleted from its settings. Real households never get sample data.
