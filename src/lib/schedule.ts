// Weekly schedule helpers (work, school…). Times are wall-clock in the household's time zone.
// A shift whose end is at or before its start runs overnight and ends the next day.
import { addDays } from 'date-fns'
import { format } from './dates'
import { DAY_NAMES, inTz, localToIso, timeLabel } from './time'
import type { RecurringSchedule, ScheduleException } from './types'

export const toMin = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + (m || 0) }
export const isOvernight = (s: Pick<RecurringSchedule, 'start_time' | 'end_time'>) => toMin(s.end_time) <= toMin(s.start_time)

/** "Mon–Fri", "Mon, Wed, Fri", "Every day", "Weekends" */
export function weekdaysLabel(days: number[]) {
  const d = [...new Set(days)].sort((a, b) => a - b)
  const key = d.join(',')
  if (key === '0,1,2,3,4,5,6') return 'Every day'
  if (key === '1,2,3,4,5') return 'Mon–Fri'
  if (key === '0,6') return 'Weekends'
  // a run of 3+ consecutive days (Monday-first week)
  const mf = d.map((x) => (x + 6) % 7).sort((a, b) => a - b)
  if (mf.length >= 3 && mf[mf.length - 1] - mf[0] === mf.length - 1) {
    return `${DAY_NAMES[(mf[0] + 1) % 7]}–${DAY_NAMES[(mf[mf.length - 1] + 1) % 7]}`
  }
  return mf.map((x) => DAY_NAMES[(x + 1) % 7]).join(', ')
}

/** "9:00 AM–5:00 PM", with "(next day)" for overnight shifts. */
export function shiftTimes(s: Pick<RecurringSchedule, 'start_time' | 'end_time'>) {
  return `${timeLabel(s.start_time)}–${timeLabel(s.end_time)}${isOvernight(s) ? ' (next day)' : ''}`
}

const day = (d: string) => new Date(d + 'T12:00:00')
/** Last day included, from the stored exclusive end ("2027-03-21" → "2027-03-20"). */
export const lastDay = (effectiveTo: string | null) => effectiveTo ? format(addDays(day(effectiveTo), -1), 'yyyy-MM-dd') : null
/** The end column is exclusive: the day after the chosen last day. */
export const endAfter = (last: string) => format(addDays(day(last), 1), 'yyyy-MM-dd')

/** "Starts Mon, Jan 5 · until Fri, Mar 20", "until Fri, Mar 20", or "" for an item running now with no end. */
export function dateRangeLabel(s: Pick<RecurringSchedule, 'effective_from' | 'effective_to'>, today: string) {
  const parts: string[] = []
  if (s.effective_from > today) parts.push(`Starts ${format(day(s.effective_from), 'EEE, MMM d')}`)
  const last = lastDay(s.effective_to)
  if (last) parts.push(`until ${format(day(last), 'EEE, MMM d')}`)
  return parts.join(' · ')
}

/** Whole weeks between two dates (inclusive), at least 1. */
export function weeksBetween(from: string, last: string) {
  return Math.max(1, Math.round((+day(last) - +day(from)) / 86400000 / 7))
}

export function activeOn(s: RecurringSchedule, date: string) {
  return s.effective_from <= date && (!s.effective_to || s.effective_to > date)
}

/**
 * Pieces of a schedule to draw on a Sun–Sat week grid: column 0 = Sunday.
 * Overnight shifts become two pieces: the evening and the next morning.
 */
export function weekSegments(s: Pick<RecurringSchedule, 'days_of_week' | 'start_time' | 'end_time'>) {
  const out: { col: number; from: number; to: number }[] = []
  const a = toMin(s.start_time), b = toMin(s.end_time)
  for (const dow of s.days_of_week) {
    const col = dow
    if (b > a) out.push({ col, from: a, to: b })
    else {
      out.push({ col, from: a, to: 1440 })
      if (b > 0) out.push({ col: (col + 1) % 7, from: 0, to: b })
    }
  }
  return out
}

/** The current or next shift for a person in the coming week, if any. */
export function nextShift(schedules: RecurringSchedule[], exceptions: ScheduleException[], memberId: string, tz: string, now = new Date()) {
  const today = inTz(now, tz)
  let best: { schedule: RecurringSchedule; start: string; end: string; now: boolean } | null = null
  // start one day back so an overnight shift that began yesterday still counts
  for (let i = -1; i <= 7; i++) {
    const day = addDays(today, i)
    const date = format(day, 'yyyy-MM-dd')
    const dow = day.getDay()
    for (const s of schedules) {
      if (s.member_id !== memberId || s.state === 'available' || !s.days_of_week.includes(dow) || !activeOn(s, date)) continue
      if (exceptions.some((e) => e.schedule_id === s.id && e.on_date === date)) continue
      const start = new Date(localToIso(date, s.start_time.slice(0, 5), tz)).toISOString()
      const end = new Date(localToIso(isOvernight(s) ? format(addDays(day, 1), 'yyyy-MM-dd') : date, s.end_time.slice(0, 5), tz)).toISOString()
      if (end <= now.toISOString()) continue
      if (!best || start < best.start) best = { schedule: s, start, end, now: start <= now.toISOString() }
    }
  }
  return best
}

export type WeekSeg = {
  col: number; from: number; to: number; title: string; state: string
  kind: 'weekly' | 'oneoff'; replaced?: boolean; id: string
}
type Block = { id: string; starts_at: string; ends_at: string; state: string; note: string | null }

const plusDays = (date: string, n: number) => {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}

/**
 * One real week (Sunday `weekStart`, YYYY-MM-DD) for one person: weekly items active that day (skipped
 * days left out, overnight ones carried into the next morning) plus one-off times. A weekly item that a
 * one-off time overlaps on that day is marked `replaced` — the one-off is what happens that day.
 * Days a break pauses a weekly item are left out.
 */
export function weekLayout(schedules: RecurringSchedule[], exceptions: ScheduleException[], blocks: Block[], weekStart: string, tz: string, breaks: { starts_on: string; ends_on: string; schedule_ids?: string[] }[] = []): WeekSeg[] {
  const out: WeekSeg[] = []
  const skipped = (sid: string, date: string) => exceptions.some((e) => e.schedule_id === sid && e.on_date === date)
  const runs = (s: RecurringSchedule, date: string) =>
    activeOn(s, date) && s.days_of_week.includes(new Date(date + 'T12:00:00Z').getUTCDay()) && !skipped(s.id, date)
    && !breaks.some((k) => (k.schedule_ids ?? []).includes(s.id) && date >= k.starts_on && date <= k.ends_on)
  for (let col = 0; col < 7; col++) {
    const date = plusDays(weekStart, col), prev = plusDays(weekStart, col - 1)
    for (const s of schedules) {
      const a = toMin(s.start_time), b = toMin(s.end_time), night = b <= a
      if (runs(s, date)) out.push({ col, from: a, to: night ? 1440 : b, title: s.title, state: s.state, kind: 'weekly', id: s.id })
      if (night && b > 0 && runs(s, prev)) out.push({ col, from: 0, to: b, title: s.title, state: s.state, kind: 'weekly', id: s.id })
    }
    const dayFrom = +new Date(localToIso(date, '00:00', tz)), dayTo = +new Date(localToIso(plusDays(date, 1), '00:00', tz))
    const len = (dayTo - dayFrom) / 60000
    for (const k of blocks) {
      const s = Math.max(+new Date(k.starts_at), dayFrom), e = Math.min(+new Date(k.ends_at), dayTo)
      if (e <= s) continue
      out.push({ col, from: Math.round(((s - dayFrom) / 60000) * 1440 / len), to: Math.round(((e - dayFrom) / 60000) * 1440 / len),
        title: k.note || (k.state === 'available' ? 'Free' : 'Busy'), state: k.state, kind: 'oneoff', id: k.id })
    }
  }
  for (const w of out) {
    if (w.kind !== 'weekly') continue
    w.replaced = out.some((o) => o.kind === 'oneoff' && o.col === w.col && o.from < w.to && w.from < o.to)
  }
  return out
}

/** Join pieces that touch or nearly touch (gap ≤ `gap` minutes) into calm blocks. */
export function mergeSegs(segs: { from: number; to: number }[], gap = 15) {
  const out: { from: number; to: number }[] = []
  for (const s of [...segs].sort((a, b) => a.from - b.from)) {
    const last = out[out.length - 1]
    if (last && s.from - last.to <= gap) last.to = Math.max(last.to, s.to)
    else out.push({ from: s.from, to: s.to })
  }
  return out
}

export type DayLoad = { mins: number; items: { from: number; to: number; title: string; source: string; sourceId: string }[]; free: [number, number][] }
type BusyLike = { member_id: string; source: string; source_id: string; title: string; starts_at: string; ends_at: string; state: string }

/**
 * Per person, per day of the week starting `weekStart` (Sunday, YYYY-MM-DD): busy minutes (overlaps counted
 * once), what they are, and free windows of an hour or more between 7 AM and 10 PM.
 */
export function weekLoads(rows: BusyLike[], weekStart: string, tz: string): Record<string, DayLoad[]> {
  const out: Record<string, DayLoad[]> = {}
  for (let col = 0; col < 7; col++) {
    const date = plusDays(weekStart, col)
    const dayFrom = +new Date(localToIso(date, '00:00', tz)), dayTo = +new Date(localToIso(plusDays(date, 1), '00:00', tz))
    const scale = 1440 / ((dayTo - dayFrom) / 60000)
    for (const r of rows) {
      if (r.state === 'available') continue
      const s = Math.max(+new Date(r.starts_at), dayFrom), e = Math.min(+new Date(r.ends_at), dayTo)
      if (e <= s) continue
      const days = (out[r.member_id] ??= Array.from({ length: 7 }, () => ({ mins: 0, items: [], free: [] })))
      days[col].items.push({ from: Math.round((s - dayFrom) / 60000 * scale), to: Math.round((e - dayFrom) / 60000 * scale), title: r.title, source: r.source, sourceId: r.source_id })
    }
  }
  for (const days of Object.values(out)) for (const d of days) {
    d.items.sort((a, b) => a.from - b.from)
    const merged = mergeSegs(d.items, 0)
    d.mins = merged.reduce((t, m) => t + m.to - m.from, 0)
    let t = 7 * 60
    for (const m of merged) { if (m.from - t >= 60 && m.from <= 22 * 60) d.free.push([t, Math.min(m.from, 22 * 60)]); t = Math.max(t, m.to) }
    if (22 * 60 - t >= 60) d.free.push([t, 22 * 60])
  }
  return out
}

/** "2:30 – 4:30 PM", "11 AM – 1:30 PM" from minutes after midnight (1440 = midnight). */
export function minRange(from: number, to: number) {
  const part = (m: number) => { m = m % 1440; const h = Math.floor(m / 60), mm = m % 60; return { t: `${h % 12 || 12}${mm ? ':' + String(mm).padStart(2, '0') : ''}`, ap: h < 12 ? 'AM' : 'PM' } }
  const a = part(from), b = part(to)
  return a.ap === b.ap ? `${a.t} – ${b.t} ${b.ap}` : `${a.t} ${a.ap} – ${b.t} ${b.ap}`
}
