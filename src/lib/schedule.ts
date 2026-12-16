// Weekly schedule helpers (work, school…). Times are wall-clock in the household's time zone.
// A shift whose end is at or before its start runs overnight and ends the next day.
import { addDays, format } from 'date-fns'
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
 * Pieces of a schedule to draw on a Mon–Sun week grid: column 0 = Monday.
 * Overnight shifts become two pieces: the evening and the next morning.
 */
export function weekSegments(s: Pick<RecurringSchedule, 'days_of_week' | 'start_time' | 'end_time'>) {
  const out: { col: number; from: number; to: number }[] = []
  const a = toMin(s.start_time), b = toMin(s.end_time)
  for (const dow of s.days_of_week) {
    const col = (dow + 6) % 7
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
