# Homebase

A mobile-first family coordination app (PWA) for a household of parents, kids and a dog:
shared calendar and availability, tasks you **ask** someone to do (they accept or decline —
nothing is ever silently assigned), dog care with a dynamic potty timer, and reminders that
escalate until someone takes the job.

**Live:** https://homebase-liard-eta.vercel.app

**Status: Phase 1.** AI assistant and family chat tabs are placeholders (Phase 2/3).

| | |
|---|---|
| Frontend | React 19 + TypeScript, Vite, Tailwind v4, TanStack Query, installable PWA |
| Backend | Supabase — Postgres + Row Level Security, Auth, Realtime, Storage, pg_cron, one Edge Function (`send-push`) |
| Hosting | Vercel (static SPA) |

## Docs
- [docs/SETUP.md](docs/SETUP.md) — run locally, deploy Supabase + Vercel
- [docs/ENV.md](docs/ENV.md) — every environment variable and secret, and where it lives
- [docs/INVITE_FAMILY.md](docs/INVITE_FAMILY.md) — getting the family in, installing on phones, turning on notifications
- [docs/FEATURES.md](docs/FEATURES.md) — what works, what needs configuration, what's planned
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — data model, task workflow, notification pipeline

## Quick start (local)
```bash
npm install
npx supabase start            # needs Docker
npx supabase db reset --local # applies supabase/migrations
cp .env.example .env.local    # fill in values printed by `supabase start`
npm run dev
```

Tests: `npm test` (unit), `npm run test:db` (SQL scenario suite against the local database).
