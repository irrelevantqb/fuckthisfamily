import clsx from 'clsx'
import { Clock, MapPin, Repeat, UserRound, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import { useQueryClient } from '@tanstack/react-query'
import { useHH, useNow } from '../app/household'
import { supabase } from '../lib/supabase'
import { errorMessage, must } from '../lib/errors'
import { useOpenRequests, useSeries, useSeriesRequests, useTasks } from '../lib/queries'
import { durationLabel, fmt, fmtWhen, relative } from '../lib/time'
import type { SeriesRequest, Task, TaskRequest, TaskSeries } from '../lib/types'
import { KIND_META } from './tasks'
import { daysLabel, routineLabel, SERIES_KEYS } from './routines'
import { Avatar, Button } from './ui'
import { CheckInCard, useMyCheckins } from './checkin'
import { tr } from '../lib/i18n'

/** Something someone asked me to do that is waiting for my yes or no. */
export type Ask =
  | { type: 'task'; id: string; req: TaskRequest; task: Task; at: string | null }
  | { type: 'routine'; id: string; req: SeriesRequest; series: TaskSeries; at: string | null }

/** The next upcoming day of a routine, optionally only on the given weekdays. */
export function firstDay(tasks: Task[], seriesId: string, days: number[] | null, tz?: string): string | null {
  const now = new Date().toISOString()
  return tasks.filter((t) => t.series_id === seriesId && t.due_at && t.due_at > now
    && (!days || days.includes(Number(fmt(t.due_at, tz ?? 'UTC', 'i')) % 7)))
    .map((t) => t.due_at!).sort()[0] ?? null
}

/** Everything waiting for my answer, soonest first. */
export function useMyAsks(): Ask[] {
  const { hid, me, tz } = useHH()
  const tasks = useTasks(hid).data
  const reqs = useOpenRequests(hid).data
  const series = useSeries(hid).data
  const sreqs = useSeriesRequests(hid).data
  return useMemo(() => {
    if (!me) return []
    const out: Ask[] = []
    for (const r of reqs ?? []) {
      if (r.requested_member_id !== me.id || r.status !== 'pending') continue
      const t = (tasks ?? []).find((x) => x.id === r.task_id)
      if (t && !['completed', 'cancelled'].includes(t.status)) out.push({ type: 'task', id: r.id, req: r, task: t, at: t.due_at })
    }
    for (const r of sreqs ?? []) {
      if (r.requested_member_id !== me.id) continue
      const s = (series ?? []).find((x) => x.id === r.series_id)
      const first = firstDay(tasks ?? [], r.series_id, r.days, tz)
      if (s) out.push({ type: 'routine', id: r.id, req: r, series: s, at: first })
    }
    return out.sort((a, b) => ((a.at ?? '9') > (b.at ?? '9') ? 1 : -1))
  }, [me, tasks, reqs, series, sreqs, tz])
}

function askVerb(a: Ask) {
  if (a.type === 'routine') return a.req.days ? tr("asked you to take {days}", { days: daysLabel(a.req.days) }) : a.req.kind === 'handover' ? tr("wants you to take this over") : tr("asked you to be responsible")
  return a.req.kind === 'cover' ? tr("needs you to cover this") : a.req.kind === 'transfer' ? tr("wants you to take this over") : tr("is asking you")
}

/** How pressing it is: how soon it starts, and a tone for the pill. */
function urgency(at: string | null, now: Date, tz: string): { label: string; hot: boolean } {
  if (!at) return { label: tr("Needs your answer"), hot: false }
  const mins = (+new Date(at) - +now) / 60000
  if (mins < 0) return { label: tr("Started {now}", { now: relative(at, now) }), hot: true }
  if (mins <= 180) return { label: tr("Starts {now}", { now: relative(at, now) }), hot: true }
  if (mins > 20 * 60) return { label: tr("Starts {tz}", { tz: fmtWhen(at, tz) }), hot: false }
  return { label: tr("Starts {now}", { now: relative(at, now) }), hot: false }
}

/**
 * The request itself: who asked, what, when, and big Accept / Decline buttons.
 * Used full-screen (from a notification) and in the Home pop-up.
 */
export function AskCard({ ask, onAnswered, onDetails, footer }: { ask: Ask; onAnswered?: (accepted: boolean) => void; onDetails?: () => void; footer?: React.ReactNode }) {
  const { tz, memberById, pets } = useHH()
  const qc = useQueryClient()
  const now = useNow(30000)
  const [declining, setDeclining] = useState(false)
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState<null | 'accept' | 'decline'>(null)

  const from = memberById(ask.req.requested_by_member_id)
  const kind = ask.type === 'task' ? ask.task.kind : ask.series.kind
  const Icon = KIND_META[kind].icon
  const title = ask.type === 'task' ? ask.task.title : ask.series.title
  const src = ask.type === 'task' ? ask.task : ask.series
  const related = memberById(src.related_member_id)
  const pet = pets.find((p) => p.id === src.related_pet_id)
  const u = urgency(ask.at, now, tz)

  async function answer(action: 'accept' | 'decline') {
    setBusy(action)
    try {
      const fn = ask.type === 'task' ? 'respond_task_request' : 'respond_series_request'
      must(await supabase.rpc(fn, { p_request: ask.req.id, p_action: action, p_message: action === 'decline' ? msg.trim() || null : null }))
      SERIES_KEYS.forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
      toast.success(action === 'accept'
        ? ask.type === 'routine' ? (ask.req.days ? tr("Accepted — {days} are yours", { days: daysLabel(ask.req.days) }) : tr("Accepted — every day is yours")) : tr("Accepted — everyone can see you’ve got it")
        : tr("Declined — {from} has been told", { from: from?.display_name ?? 'they' }))
      onAnswered?.(action === 'accept')
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(null) }
  }

  return (
    <div className="flex flex-col">
      <div className="flex justify-center">
        <span className={clsx('inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[13px] font-semibold',
          u.hot ? 'bg-danger text-white' : 'bg-soft text-ink')}>
          {u.hot && <span className="relative flex h-2 w-2"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-white opacity-75" /><span className="relative inline-flex h-2 w-2 rounded-full bg-white" /></span>}
          {!u.hot && <Clock className="h-3.5 w-3.5" />}
          {u.label}
        </span>
      </div>

      <div className="mt-6 flex flex-col items-center text-center">
        <div className="relative">
          <span className="flex h-20 w-20 items-center justify-center rounded-full bg-accent text-accent-fg"><Icon className="h-9 w-9" /></span>
          {from && <span className="absolute -bottom-1 -right-1 rounded-full ring-4 ring-surface-solid"><Avatar member={from} size={34} /></span>}
        </div>
        <p className="mt-5 text-[15px] text-muted"><span className="font-semibold text-ink">{from?.display_name ?? tr("Someone")}</span> {askVerb(ask)}</p>
        <h2 className="mt-1 font-display text-[30px] font-normal leading-tight">{title}</h2>
        {ask.req.message && <p className="mt-3 max-w-xs rounded-[20px] bg-soft px-4 py-2.5 text-[15px]">“{ask.req.message}”</p>}
      </div>

      <div className="mt-5 space-y-2.5 text-[15px]">
        {ask.type === 'task' ? (
          <Row icon={<Clock />}>{fmtWhen(ask.task.due_at, tz)} · {durationLabel(ask.task.duration_min)}{ask.req.kind === 'cover' && <span className="text-muted"> {tr("· just this once")}</span>}</Row>
        ) : (
          <Row icon={<Repeat />}>{routineLabel(ask.series)} · {durationLabel(ask.series.duration_min)}
            {ask.at && <span className="block text-sm text-muted">{ask.req.days ? tr("Starting") : tr("First one")} {fmtWhen(ask.at, tz)}</span>}</Row>
        )}
        {src.location && <Row icon={<MapPin />}>{src.location}</Row>}
        {(related || pet) && <Row icon={<UserRound />}>{tr("For")} {related?.display_name ?? pet?.name}</Row>}
      </div>
      {ask.type === 'routine' && <p className="mt-3 text-center text-sm text-muted">{ask.req.days ? tr("Accept once and {days} are yours every week.", { days: daysLabel(ask.req.days) }) : tr("Accept once and every day is yours.")} {tr("You can ask for help on any day.")}</p>}

      <div className="mt-6">
        {declining ? (
          <div className="fade-in">
            <textarea className="input min-h-20" autoFocus placeholder={tr("Optional: why not? e.g. Stuck at work")} value={msg} onChange={(e) => setMsg(e.target.value)} />
            <div className="mt-2.5 grid grid-cols-2 gap-2.5">
              <Button size="lg" variant="secondary" onClick={() => setDeclining(false)}>{tr("Back")}</Button>
              <Button size="lg" variant="danger" loading={busy === 'decline'} onClick={() => answer('decline')}>{tr("Decline")}</Button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2.5">
            <Button size="lg" variant="secondary" onClick={() => setDeclining(true)} disabled={!!busy}><X className="h-4 w-4" />{tr("Decline")}</Button>
            <Button size="lg" loading={busy === 'accept'} onClick={() => answer('accept')}>{tr("Accept")}</Button>
          </div>
        )}
        {onDetails && !declining && <button onClick={onDetails} className="mt-3 w-full py-2 text-sm font-medium text-muted">{ask.type === 'task' ? tr("See details, ask a question or suggest a time") : tr("See details")}</button>}
        {footer}
      </div>
    </div>
  )
}

function Row({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="glass flex items-center gap-3 rounded-[20px] px-4 py-3">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-soft [&_svg]:h-4 [&_svg]:w-4">{icon}</span>
      <span className="min-w-0 flex-1">{children}</span>
    </div>
  )
}

const LATER_KEY = 'homebase.asks.later'

/**
 * Home pop-up: anything waiting for my answer comes up front, one at a time.
 * "Later" hides one until the app is reopened; it still shows in Needs you.
 */
export function AskPopup() {
  const asks = useMyAsks()
  const checkins = useMyCheckins()
  const [later, setLater] = useState<string[]>(() => JSON.parse(sessionStorage.getItem(LATER_KEY) ?? '[]'))
  const nav = useNavigate()
  // requests first (someone is waiting on you), then "Did you finish?"
  const items = [
    ...asks.map((a) => ({ id: a.id, ask: a as Ask | null, task: null as Task | null })),
    ...checkins.map((t) => ({ id: 'chk:' + t.id, ask: null, task: t })),
  ]
  const queue = items.filter((i) => !later.includes(i.id))
  const item = queue[0]
  if (!item) return null
  const snooze = () => {
    const next = [...later, item.id]
    sessionStorage.setItem(LATER_KEY, JSON.stringify(next)); setLater(next)
  }
  const ask = item.ask
  const link = ask ? (ask.type === 'task' ? `/tasks/${ask.task.id}?details=1` : `/routines/${ask.series.id}?details=1`) : ''
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center" role="dialog" aria-modal="true" aria-label={ask ? tr("Request waiting for you") : tr("Did you finish?")}>
      <div className="fade-in absolute inset-0 bg-black/45 backdrop-blur-[4px]" />
      <div className="sheet-in relative max-h-[94dvh] w-full max-w-md overflow-y-auto rounded-t-[32px] bg-surface-solid px-6 pb-6 pt-4 ring-1 ring-line">
        <div className="mb-3 flex items-center justify-between text-sm">
          <span className="font-medium text-muted">{queue.length > 1 ? tr("1 of {queue} waiting for you", { queue: queue.length }) : tr("Waiting for you")}</span>
          <button onClick={snooze} className="rounded-full px-3 py-1.5 font-medium text-muted hover:bg-soft">{tr("Later")}</button>
        </div>
        {ask ? <AskCard key={ask.id} ask={ask} onDetails={() => { snooze(); nav(link) }} />
          : <CheckInCard key={item.id} task={item.task!} onAnswered={(a) => { if (a !== 'done') snooze() }} />}
      </div>
    </div>
  )
}
