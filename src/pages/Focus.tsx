import clsx from 'clsx'
import { BellOff, MessageCircleOff, Pause, Play, Plus, Square, Timer, Watch } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useHH, useNow } from '../app/household'
import { Button, Card, Field, PageHeader, Segmented, Spinner } from '../components/ui'
import { useFocus, useRpc } from '../lib/queries'
import type { FocusSession } from '../lib/types'
import { durationLabel, fmtTime, isoToLocalParts, todayStr } from '../lib/time'
import { tr } from '../lib/i18n'

/** Seconds of real focus so far (pauses taken out). */
export function focusElapsed(s: FocusSession, now: Date) {
  const end = s.ended_at ? new Date(s.ended_at) : s.paused_at ? new Date(s.paused_at) : now
  return Math.max(0, Math.round((+end - +new Date(s.started_at)) / 1000) - s.paused_secs)
}
/** Seconds left on a timer (frozen while paused). */
export function focusLeft(s: FocusSession, now: Date) {
  if (!s.planned_end) return null
  const at = s.paused_at ? new Date(s.paused_at) : now
  return Math.max(0, Math.round((+new Date(s.planned_end) - +at) / 1000))
}
const clock = (secs: number) => {
  const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), s = secs % 60
  return `${h ? `${h}:` : ''}${String(m).padStart(h ? 2 : 1, '0')}:${String(s).padStart(2, '0')}`
}
const PRESETS = [25, 50, 90]

export default function FocusPage() {
  const { hid, me, tz } = useHH()
  const q = useFocus(hid, me?.id)
  const now = useNow(1000)
  const inv = { invalidate: ['focus', 'busy', 'blocks', 'available-now'] }
  const start = useRpc<{ p_household: string; p_label: string | null; p_minutes: number | null }, FocusSession>('start_focus', inv)
  const end = useRpc<{ p_household: string }, FocusSession>('end_focus', inv)
  const pause = useRpc<{ p_household: string; p_pause: boolean }>('pause_focus', inv)
  const extend = useRpc<{ p_household: string; p_minutes: number }>('extend_focus', { ...inv, success: '+10 minutes' })
  const [mode, setMode] = useState<'timer' | 'stopwatch'>('timer')
  const [mins, setMins] = useState(50)
  const [custom, setCustom] = useState('')
  const [label, setLabel] = useState('')
  const [finished, setFinished] = useState<string | null>(null)

  const mine = q.data?.mine ?? []
  const open = mine.find((s) => !s.ended_at)
  const last = finished ? mine.find((s) => s.id === finished) : undefined
  // a timer that ran out on the server shows its summary here too
  const [watching, setWatching] = useState<string | null>(null)
  useEffect(() => { if (open) setWatching(open.id); else if (watching) { setFinished(watching); setWatching(null) } }, [open?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const day = todayStr(tz)
  const today = mine.filter((s) => isoToLocalParts(s.started_at, tz).date === day).reduce((t, s) => t + focusElapsed(s, now), 0)
  const todayLine = today >= 60 ? tr("Today: {v} focused", { v: durationLabel(Math.round(today / 60)) }) : null

  if (q.isLoading) return <Spinner />

  if (open) {
    const left = focusLeft(open, now)
    const elapsed = focusElapsed(open, now)
    const total = open.planned_end ? elapsed + (left ?? 0) : 0
    const frac = open.planned_end ? (total ? elapsed / total : 0) : (elapsed % 3600) / 3600
    const R = 110, C = 2 * Math.PI * R
    return (
      <div>
        <PageHeader title={tr("Focusing")} subtitle={open.label ?? (open.mode === 'timer' ? tr("Timer") : tr("Stopwatch"))} back="/" />
        <div className="relative mx-auto mt-2 flex h-[260px] w-[260px] items-center justify-center">
          <svg viewBox="0 0 260 260" className="absolute inset-0 -rotate-90" aria-hidden>
            <circle cx="130" cy="130" r={R} fill="none" stroke="var(--line-strong)" strokeWidth="12" opacity=".5" />
            <circle cx="130" cy="130" r={R} fill="none" stroke="var(--accent)" strokeWidth="12" strokeLinecap="round"
              strokeDasharray={C} strokeDashoffset={C * (1 - frac)} style={{ transition: 'stroke-dashoffset 1s linear' }} />
          </svg>
          <div className="text-center">
            <div className="font-display text-[54px] leading-none tabular-nums" aria-live="off" data-testid="focus-clock">{clock(left ?? elapsed)}</div>
            <div className="mt-2 text-sm text-muted">
              {open.paused_at ? tr("Paused") : left !== null ? tr("until {tz}", { tz: fmtTime(open.planned_end, tz) }) : tr("and counting")}
            </div>
          </div>
        </div>
        <div className="mt-6 grid grid-cols-3 gap-2">
          <Button variant="secondary" onClick={() => pause.mutate({ p_household: hid, p_pause: !open.paused_at })} loading={pause.isPending}>
            {open.paused_at ? <><Play className="h-4 w-4" />{tr("Resume")}</> : <><Pause className="h-4 w-4" />{tr("Pause")}</>}
          </Button>
          <Button variant="secondary" disabled={open.mode !== 'timer'} onClick={() => extend.mutate({ p_household: hid, p_minutes: 10 })} loading={extend.isPending}>
            <Plus className="h-4 w-4" />{tr("10 min")}
          </Button>
          <Button variant="danger" onClick={() => end.mutate({ p_household: hid }, { onSuccess: () => { setWatching(null); setFinished(open.id) } })} loading={end.isPending}>
            <Square className="h-4 w-4" />{tr("End")}
          </Button>
        </div>
        <Card className="mt-5 space-y-2.5 text-sm">
          <p className="flex items-center gap-2"><BellOff className="h-4 w-4 text-accent" />{tr("Notifications are held")}{open.held_count ? tr(" · {held_count} so far", { held_count: open.held_count }) : ''}{tr(". Urgent ones still come through.")}</p>
          <p className="flex items-center gap-2"><MessageCircleOff className="h-4 w-4 text-accent" />{tr("Your family sees you’re focusing, and 1-on-1 chats get one auto-reply.")}</p>
        </Card>
        {todayLine && <p className="mt-4 text-center text-sm text-muted">{todayLine}</p>}
      </div>
    )
  }

  return (
    <div>
      <PageHeader title={tr("Focus")} subtitle={tr("Work or study without interruptions")} back="/" />
      {last && (
        <Card className="mb-5 text-center">
          <p className="text-sm text-muted">{tr("Nice work")}</p>
          <p className="font-display mt-1 text-[28px]">{durationLabel(Math.max(1, Math.round(focusElapsed(last, now) / 60)))} {tr("focused")}</p>
          <p className="mt-1 text-sm text-muted">
            {last.held_count ? tr("{held_count} notification{v} held — check the bell.", { held_count: last.held_count, v: last.held_count === 1 ? '' : 's' }) : tr("Nothing was held.")}
            {todayLine ? ` ${todayLine}.` : ''}
          </p>
        </Card>
      )}
      <Segmented value={mode} onChange={setMode} options={[{ value: 'timer', label: tr("Timer") }, { value: 'stopwatch', label: tr("Stopwatch") }]} />
      <div className="mt-5 space-y-4">
        {mode === 'timer' ? (
          <div>
            <span className="label">{tr("How long?")}</span>
            <div className="flex flex-wrap gap-2" role="group" aria-label={tr("How long")}>
              {PRESETS.map((m) => (
                <button key={m} aria-pressed={!custom && mins === m} onClick={() => { setMins(m); setCustom('') }}
                  className={clsx('rounded-full px-4 py-2.5 text-sm font-semibold ring-1 ring-line', !custom && mins === m ? 'bg-accent text-accent-fg' : 'bg-surface')}>{m} {tr("min")}</button>
              ))}
              <input inputMode="numeric" placeholder={tr("Custom")} aria-label={tr("Custom minutes")} value={custom} onChange={(e) => setCustom(e.target.value.replace(/\D/g, '').slice(0, 3))}
                className="input !min-h-10 w-28 !rounded-full !py-2 text-sm" />
            </div>
          </div>
        ) : (
          <p className="flex items-center gap-2 px-2 text-sm text-muted"><Watch className="h-4 w-4" />{tr("Counts up until you end it.")}</p>
        )}
        <Field label={tr("What are you working on? (optional)")}>
          <input className="input" value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} placeholder={tr("Bio study")} aria-label={tr("What are you working on")} />
        </Field>
        <Button size="lg" className="w-full" loading={start.isPending}
          disabled={mode === 'timer' && !!custom && (+custom < 1 || +custom > 600)}
          onClick={() => start.mutate({ p_household: hid, p_label: label.trim() || null, p_minutes: mode === 'timer' ? (custom ? +custom : mins) : null },
            { onSuccess: () => setFinished(null) })}>
          <Timer className="h-5 w-5" />{tr("Start focusing")}
        </Button>
        <p className="px-2 text-center text-xs text-muted">{tr("While you focus: you show as busy, notifications wait (urgent ones still come), and 1-on-1 chats get one auto-reply.")}</p>
        {!last && todayLine && <p className="text-center text-sm text-muted">{todayLine}</p>}
      </div>
    </div>
  )
}
