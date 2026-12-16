# Environment variables & secrets

Rule of thumb: **only public values go in the frontend.** Anything secret lives in Supabase
(function secrets or Vault) and never in this repo, Vercel, or the browser.

## Frontend (`.env.local` locally, Vercel → Project → Settings → Environment Variables in production)
| Name | Public? | Where to find it |
|---|---|---|
| `VITE_SUPABASE_URL` | yes | Supabase dashboard → Project Settings → API → Project URL |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | yes | Same page → Publishable key (`sb_publishable_…`). Data is protected by Row Level Security, not by hiding this key. |
| `VITE_VAPID_PUBLIC_KEY` | yes | Public half of your Web Push key pair (see below). Without it the app works but phone push is off (in-app bell still works). |

## Edge function secrets (`supabase secrets set NAME=value`; locally `supabase/functions/.env`)
| Name | Purpose |
|---|---|
| `CRON_SECRET` | Shared secret the database sends in `x-cron-secret` when it pokes `send-push`. Any long random string. |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | Web Push key pair. Generate with `npx web-push generate-vapid-keys`. |
| `VAPID_SUBJECT` | `mailto:` address push services can contact (e.g. `mailto:you@example.com`). |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google OAuth client (Web application) for Connect Google Calendar. See docs/SETUP.md. |
| `GEMINI_API_KEY` | Google AI Studio key for Ask AI (free tier). Optional `GEMINI_MODEL` overrides the model (default `gemini-flash-lite-latest`). |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Provided automatically by Supabase to every function — do not set. |

## Database Vault secrets (SQL editor, once per project)
The minutely cron job reads these to call the function:
```sql
select vault.create_secret('https://<project-ref>.supabase.co/functions/v1', 'homebase_functions_url');
select vault.create_secret('<same value as CRON_SECRET>', 'homebase_cron_secret');
```
If they're missing, in-app notifications still work; only phone push is skipped.

## Never needed
The project's `sb_secret_…` / service-role key is **not** used by the frontend or by Vercel.
