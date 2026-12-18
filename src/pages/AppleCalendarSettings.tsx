import { useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { CalendarSync, ChevronDown, Copy, Loader2, Plus, RefreshCw, Smartphone, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { useHH } from '../app/household'
import { Button, Card, Field, PageHeader, SectionTitle, Segmented, Spinner, Toggle } from '../components/ui'
import { callFunction, FUNCTIONS_URL, supabase } from '../lib/supabase'
import { must, showError } from '../lib/errors'
import { relative } from '../lib/time'
import { tr } from '../lib/i18n'

export interface FeedOptions {
  my_tasks: boolean; asked: boolean; routines: boolean; my_events: boolean; family_events: boolean
  others_events: boolean; schedule: boolean; busy: boolean; alert_minutes: number | null; days_ahead: number
}
export interface AppleLink {
  id: string; label: string; url_hint: string; enabled: boolean; share_details: boolean; blocks_availability: boolean
  include_all_day: boolean; include_location: boolean; days_ahead: number
  last_synced_at: string | null; last_error: string | null; event_count: number
}
interface AppleState { feed: { token: string; options: FeedOptions; last_fetched_at: string | null } | null; links: AppleLink[] }
interface SyncResult { synced: number; results: { id: string; ok: boolean; events?: number; error?: string }[] }

const FEED_TOGGLES: { key: keyof FeedOptions; label: string; description: string }[] = [
  { key: 'my_tasks', label: tr("My tasks"), description: tr("Tasks you’re doing, at their due time") },
  { key: 'routines', label: tr("Routines"), description: tr("Your repeating tasks (walk the dog, trash night…)") },
  { key: 'asked', label: tr("Tasks I’m asked to do"), description: tr("Asks waiting on your answer, marked “Asked:”") },
  { key: 'my_events', label: tr("My events"), description: tr("Events you made in Homebase, or that are about you") },
  { key: 'family_events', label: tr("Family events"), description: tr("Events for the whole family") },
  { key: 'others_events', label: tr("Other people’s events"), description: tr("What family members share, with their name in front. Never their private ones.") },
  { key: 'schedule', label: tr("My weekly schedule"), description: tr("Work, school and classes from My schedule") },
  { key: 'busy', label: tr("My busy times"), description: tr("One-off busy and unavailable times you’ve added") },
]
const ALERTS = [
  { v: '', label: tr("No alert") }, { v: '0', label: tr("At the time") }, { v: '5', label: '5 minutes before' }, { v: '10', label: '10 minutes before' },
  { v: '15', label: '15 minutes before' }, { v: '30', label: '30 minutes before' }, { v: '60', label: '1 hour before' }, { v: '120', label: '2 hours before' },
  { v: '1440', label: '1 day before' },
]
const AHEAD = [7, 30, 60, 90, 180, 365]
const aheadLabel = (d: number) => d === 7 ? '1 week' : d === 365 ? '1 year' : d >= 90 ? tr("{v} months", { v: Math.round(d / 30) }) : tr("{d} days", { d: d })

export function useAppleCalendar(hid: string | undefined) {
  return useQuery({
    queryKey: ['apple', hid], enabled: !!hid,
    queryFn: async () => must(await supabase.rpc('my_apple_calendar', { p_household: hid })) as AppleState,
  })
}

export default function AppleCalendarSettings() {
  const { hid } = useHH()
  const qc = useQueryClient()
  const q = useAppleCalendar(hid)
  const [busy, setBusy] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [label, setLabel] = useState('')
  const [url, setUrl] = useState('')
  const [shareNew, setShareNew] = useState(false)

  const refresh = () => { ['apple', 'events', 'busy', 'suggest', 'blocks'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })) }
  async function run(key: string, f: () => Promise<unknown>, done?: string) {
    setBusy(key)
    try { await f(); if (done) toast.success(done) } catch (e) { showError(e) } finally { setBusy(null); refresh() }
  }
  const syncNow = async (link?: string) => {
    const r = await callFunction<SyncResult>('apple-calendar', { action: 'sync', household: hid, ...(link ? { link } : {}) })
    const bad = r.results.filter((x) => !x.ok)
    if (bad.length) toast.error(bad[0].error ?? tr("Sync failed"))
    return r
  }

  if (q.isLoading || !q.data) return <><PageHeader title={tr("Apple Calendar")} back="/settings" /><Spinner /></>
  const { feed, links } = q.data

  const https = feed ? `${FUNCTIONS_URL}/calendar-feed?t=${feed.token}` : ''
  const webcal = https.replace(/^https?:\/\//, 'webcal://')
  const setFeed = (opts: Partial<FeedOptions>) => run('feed-opt', async () => {
    const next = must(await supabase.rpc('set_calendar_feed_options', { p_household: hid, p_options: opts })) as FeedOptions
    qc.setQueryData(['apple', hid], (old: AppleState | undefined) => old && old.feed ? { ...old, feed: { ...old.feed, options: next } } : old)
  })
  const setLink = (l: AppleLink, opts: Record<string, unknown>, done?: string, newLabel?: string) => run(`link-${l.id}`, async () => {
    must(await supabase.rpc('update_apple_calendar', { p_household: hid, p_id: l.id, p_label: newLabel ?? null, p_options: opts }))
    if (opts.enabled !== false) await syncNow(l.id)
  }, done)
  const copy = async () => {
    try { await navigator.clipboard.writeText(webcal); toast.success(tr("Link copied")) } catch { window.prompt(tr("Copy this link"), webcal) }
  }

  return (
    <div className="pb-8">
      <PageHeader title={tr("Apple Calendar")} subtitle={tr("Homebase on your iPhone, and your iPhone calendars here")} back="/settings" />

      {/* ------------------------------------------------ Homebase → Apple */}
      <SectionTitle>{tr("Homebase → Apple Calendar")}</SectionTitle>
      {!feed ? (
        <Card className="text-center">
          <Smartphone className="mx-auto mb-2 h-10 w-10" />
          <p className="text-[15px]">{tr("Get a private calendar link for your iPhone, iPad or Mac.")}</p>
          <p className="mt-1 text-sm text-muted">{tr("Your tasks and family events show up in Apple Calendar, and stay up to date. You choose what goes in it.")}</p>
          <Button size="lg" className="mt-5 w-full" loading={busy === 'feed'} onClick={() => run('feed', async () => must(await supabase.rpc('enable_calendar_feed', { p_household: hid })), 'Your calendar link is ready')}>
            {tr("Make my calendar link")}
          </Button>
        </Card>
      ) : (
        <>
          <Card>
            <div className="grid grid-cols-2 gap-2.5">
              <a href={webcal} className="inline-flex min-h-11 items-center justify-center gap-2 whitespace-nowrap rounded-[14px] bg-accent px-3 text-[15px] font-semibold text-accent-fg shadow-[0_3px_0_var(--accent-lip)]" data-testid="add-to-apple">
                <CalendarSync className="h-4 w-4" />{tr("Add to iPhone")}
              </a>
              <Button variant="secondary" onClick={copy}><Copy className="h-4 w-4" />{tr("Copy link")}</Button>
            </div>
            <div className="mt-3 text-sm text-muted" data-testid="feed-status">
              {feed.last_fetched_at ? tr("Apple Calendar last checked {last_fetched_at}", { last_fetched_at: relative(feed.last_fetched_at) }) : tr("Not added to a calendar yet")}
            </div>
            <details className="mt-3 text-sm">
              <summary className="cursor-pointer font-medium text-accent">{tr("How to add it")}</summary>
              <ol className="mt-2 list-decimal space-y-1 pl-5 text-muted">
                <li>{tr("On your iPhone, tap")} <b>{tr("Add to iPhone")}</b>{tr(", then")} <b>{tr("Subscribe")}</b>.</li>
                <li>{tr("Or:")} <b>{tr("Settings → Apps → Calendar → Calendar Accounts → Add Account → Other → Add Subscribed Calendar")}</b>{tr(", and paste the link.")}</li>
                <li>{tr("Want alerts? On the subscribe screen, turn")} <b>{tr("off “Remove Alerts”")}</b>.</li>
                <li>{tr("Apple checks for changes on its own schedule (usually every 15 min–1 hour).")}</li>
              </ol>
            </details>
          </Card>

          <SectionTitle>{tr("What goes in it")}</SectionTitle>
          <Card className="py-1">
            <div className="divide-y divide-line">
              {FEED_TOGGLES.map((t) => (
                <Toggle key={t.key} checked={!!feed.options[t.key]} label={t.label} description={t.description}
                  onChange={(v) => setFeed({ [t.key]: v })} />
              ))}
            </div>
          </Card>

          <SectionTitle>{tr("Options")}</SectionTitle>
          <Card>
            <Field label={tr("Alert for tasks")} hint={tr("Apple adds this alert to each task and ask.")}>
              <select className="input" aria-label={tr("Alert for tasks")} value={feed.options.alert_minutes === null ? '' : String(feed.options.alert_minutes)}
                onChange={(e) => setFeed({ alert_minutes: e.target.value === '' ? null : Number(e.target.value) })}>
                {ALERTS.map((a) => <option key={a.v} value={a.v}>{a.label}</option>)}
              </select>
            </Field>
            <Field label={tr("How far ahead")}>
              <select className="input" aria-label={tr("How far ahead to share")} value={feed.options.days_ahead} onChange={(e) => setFeed({ days_ahead: Number(e.target.value) })}>
                {AHEAD.map((d) => <option key={d} value={d}>{aheadLabel(d)}</option>)}
              </select>
            </Field>
            <div className="grid grid-cols-2 gap-2.5">
              <Button variant="secondary" loading={busy === 'reset'} onClick={() => {
                if (confirm(tr("Make a new link? The old link stops working, so you’ll need to add the new one to Apple Calendar again.")))
                  run('reset', async () => must(await supabase.rpc('enable_calendar_feed', { p_household: hid, p_reset: true })), 'New link made. Add it to Apple Calendar again.')
              }}>{tr("New link")}</Button>
              <Button variant="secondary" className="text-danger" loading={busy === 'off'} onClick={() => {
                if (confirm(tr("Turn off your calendar link? Apple Calendar stops getting updates (you can remove the calendar there too).")))
                  run('off', async () => must(await supabase.rpc('disable_calendar_feed', { p_household: hid })), 'Calendar link turned off')
              }}>{tr("Turn off")}</Button>
            </div>
            <p className="mt-3 text-xs text-muted">{tr("Keep this link to yourself: anyone who has it can see what’s in it. “New link” makes the old one stop working.")}</p>
          </Card>
        </>
      )}

      {/* ------------------------------------------------ Apple → Homebase */}
      <SectionTitle>{tr("Apple Calendar → Homebase")}</SectionTitle>
      {links.length > 0 && (
        <div className="space-y-2.5">
          {links.map((l) => {
            const expanded = open === l.id
            const working = busy === `link-${l.id}`
            return (
              <Card key={l.id} className="py-3">
                <button className="flex w-full items-center gap-3 text-left" onClick={() => setOpen(expanded ? null : l.id)} aria-expanded={expanded} data-testid="apple-link">
                  <span className={clsx('h-2.5 w-2.5 shrink-0 rounded-full', !l.enabled ? 'bg-line-strong' : l.last_error ? 'bg-danger' : 'bg-accent')} />
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold">{l.label}</span>
                    <span className={clsx('block truncate text-sm', l.last_error && l.enabled ? 'text-danger' : 'text-muted')}>
                      {!l.enabled ? tr("Off") : l.last_error ?? (l.last_synced_at ? tr("{event_count} event{v} · synced {last_synced_at}", { event_count: l.event_count, v: l.event_count === 1 ? '' : 's', last_synced_at: relative(l.last_synced_at) }) : tr("Syncing…"))}
                    </span>
                  </span>
                  {working ? <Loader2 className="h-5 w-5 animate-spin text-muted" /> : <ChevronDown className={clsx('h-5 w-5 text-muted transition', expanded && 'rotate-180')} />}
                </button>
                {expanded && (
                  <div className="mt-3 border-t border-line pt-2">
                    <div className="divide-y divide-line">
                      <Toggle checked={l.enabled} label={tr("On")} description={tr("Off hides this calendar’s events in Homebase")} onChange={(v) => setLink(l, { enabled: v }, v ? tr("{l} turned on", { l: l.label }) : tr("{l} turned off", { l: l.label }))} />
                      <div className="py-3">
                        <div className="mb-2 font-medium">{tr("What the family sees")}</div>
                        <Segmented value={l.share_details ? 'details' : 'busy'} onChange={(v) => setLink(l, { share_details: v === 'details' }, v === 'details' ? tr("The family now sees event names") : tr("The family now sees just “Busy”"))}
                          options={[{ value: 'busy', label: tr("Just “Busy”") }, { value: 'details', label: tr("Event names") }]} />
                      </div>
                      <Toggle checked={l.blocks_availability} label={tr("Counts as busy")} description={tr("“Whoever’s free” skips you during these events")} onChange={(v) => setLink(l, { blocks_availability: v })} />
                      <Toggle checked={l.include_all_day} label={tr("All-day events")} description={tr("Birthdays, holidays, trips. They never count as busy.")} onChange={(v) => setLink(l, { include_all_day: v })} />
                      <Toggle checked={l.include_location} label={tr("Locations")} description={tr("Bring in where each event is")} onChange={(v) => setLink(l, { include_location: v })} />
                      <label className="flex min-h-12 items-center justify-between gap-4 py-2">
                        <span className="font-medium">{tr("Read ahead")}</span>
                        <select className="input w-40" aria-label={tr("Read ahead for {l}", { l: l.label })} value={l.days_ahead} onChange={(e) => setLink(l, { days_ahead: Number(e.target.value) })}>
                          {AHEAD.map((d) => <option key={d} value={d}>{aheadLabel(d)}</option>)}
                        </select>
                      </label>
                    </div>
                    <div className="mt-1 text-xs text-muted">{l.url_hint}</div>
                    <div className="mt-3 grid grid-cols-3 gap-2">
                      <Button variant="secondary" size="sm" onClick={() => run(`link-${l.id}`, () => syncNow(l.id), 'Synced')} disabled={!l.enabled}><RefreshCw className="h-4 w-4" />{tr("Sync")}</Button>
                      <Button variant="secondary" size="sm" onClick={() => { const n = prompt(tr("Calendar name"), l.label); if (n && n.trim()) setLink(l, {}, 'Renamed', n.trim()) }}>{tr("Rename")}</Button>
                      <Button variant="secondary" size="sm" className="text-danger" onClick={() => {
                        if (confirm(tr("Remove “{l}”? Its events leave Homebase. Nothing changes in Apple Calendar.", { l: l.label })))
                          run(`link-${l.id}`, async () => must(await supabase.rpc('remove_apple_calendar', { p_household: hid, p_id: l.id })), tr("{l} removed", { l: l.label }))
                      }}><Trash2 className="h-4 w-4" />{tr("Remove")}</Button>
                    </div>
                  </div>
                )}
              </Card>
            )
          })}
        </div>
      )}

      {links.length < 5 ? (
        <Card className={clsx(links.length > 0 && 'mt-2.5')}>
          <div className="mb-3 font-semibold">{links.length ? tr("Add another Apple calendar") : tr("Bring in an Apple calendar")}</div>
          <Field label={tr("Name")}>
            <input className="input" value={label} onChange={(e) => setLabel(e.target.value)} placeholder={tr("Work, School, Personal…")} maxLength={60} />
          </Field>
          <Field label={tr("Public Calendar link")} hint={tr("Starts with webcal:// and has icloud.com in it")}>
            <input className="input" value={url} onChange={(e) => setUrl(e.target.value)} placeholder={tr("webcal://p…-caldav.icloud.com/published/2/…")} inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
          </Field>
          <div className="mb-4">
            <div className="label">{tr("What the family sees")}</div>
            <Segmented value={shareNew ? 'details' : 'busy'} onChange={(v) => setShareNew(v === 'details')}
              options={[{ value: 'busy', label: tr("Just “Busy”") }, { value: 'details', label: tr("Event names") }]} />
          </div>
          <Button className="w-full" loading={busy === 'add'} disabled={!url.trim()} onClick={() => run('add', async () => {
            const id = must(await supabase.rpc('add_apple_calendar', { p_household: hid, p_label: label.trim() || tr("Apple Calendar"), p_url: url, p_options: { share_details: shareNew } })) as string
            setLabel(''); setUrl(''); setShareNew(false); setOpen(id)
            const r = await syncNow(id)
            const res = r.results[0]
            if (res?.ok) toast.success(tr("Added · {events} event{v}", { events: res.events, v: res.events === 1 ? '' : 's' }))
          })}><Plus className="h-4 w-4" />{tr("Add calendar")}</Button>
          <details className="mt-3 text-sm">
            <summary className="cursor-pointer font-medium text-accent">{tr("Where do I find the link?")}</summary>
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-muted">
              <li>{tr("Open the")} <b>{tr("Calendar")}</b> {tr("app and tap")} <b>{tr("Calendars")}</b> {tr("at the bottom.")}</li>
              <li>{tr("Tap the")} <b>ⓘ</b> {tr("next to an iCloud calendar.")}</li>
              <li>{tr("Turn on")} <b>{tr("Public Calendar")}</b>{tr(", tap")} <b>{tr("Share Link…")}</b>{tr(", then")} <b>{tr("Copy")}</b>.</li>
              <li>{tr("Paste it above. On a Mac: right-click the calendar →")} <b>{tr("Sharing Settings")}</b> → <b>{tr("Public Calendar")}</b>.</li>
            </ol>
            <p className="mt-2 text-xs text-muted">{tr("Apple makes a public calendar readable by anyone with its link. Homebase keeps the link to itself and only shows a hint of it.")}</p>
          </details>
        </Card>
      ) : <p className="mt-2 px-1 text-sm text-muted">{tr("You’ve added 5 calendars, the most you can add.")}</p>}

      {links.some((l) => l.enabled) && (
        <Button variant="secondary" className="mt-3 w-full" loading={busy === 'sync-all'} onClick={() => run('sync-all', () => syncNow(), 'Synced')}>
          <RefreshCw className="h-4 w-4" />{tr("Sync all now")}
        </Button>
      )}
      <p className="mt-3 px-1 text-xs text-muted">{tr("Homebase reads your Apple calendars every 15 minutes. Their events are read-only here; change them in Apple Calendar.")}</p>
    </div>
  )
}
