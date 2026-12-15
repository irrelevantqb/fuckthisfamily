import { TZDate } from '@date-fns/tz'
import { addDays, differenceInCalendarDays, startOfWeek } from 'date-fns'
import type { Task } from './types'

export type Occurrence = { key: string; task: Task; at: string }

/**
 * Future occurrences of repeating tasks, for display only.
 * The database creates the next real task when the current one is done, so without this a
 * Mon–Fri task only appears on its current day. These "upcoming" copies show the rest of the
 * series on the calendar; tapping one opens the live task of that series.
 */
export function upcomingOccurrences(tasks: Task[], fromIso: string, toIso: string, tz: string): Occurrence[] {
  // latest real instance per series
  const latest = new Map<string, Task>()
  for (const t of tasks) {
    if (!t.recurrence || !t.due_at || t.status === 'cancelled') continue
    const sid = t.series_id ?? t.id
    const cur = latest.get(sid)
    if (!cur || t.due_at > cur.due_at!) latest.set(sid, t)
  }
  const out: Occurrence[] = []
  const to = new Date(toIso), from = new Date(fromIso)
  for (const [sid, t] of latest) {
    const rec = t.recurrence!
    const interval = Math.max(1, rec.interval ?? 1)
    const until = (rec as { until?: string }).until ? new Date((rec as { until?: string }).until!) : null
    const base = new TZDate(t.due_at!, tz)
    const days = rec.freq === 'weekly' ? (rec.days?.length ? rec.days : [base.getDay()]) : null
    const baseWeek = startOfWeek(base, { weekStartsOn: 0 })
    for (let d = addDays(base, 1), n = 0; n < 400; d = addDays(d, 1), n++) {
      const at = new TZDate(d.getFullYear(), d.getMonth(), d.getDate(), base.getHours(), base.getMinutes(), 0, tz)
      if (at >= to || (until && at > until)) break
      if (at < from) continue
      if (rec.freq === 'daily' && differenceInCalendarDays(at, base) % interval !== 0) continue
      if (days) {
        if (!days.includes(at.getDay())) continue
        const weeks = Math.round(differenceInCalendarDays(startOfWeek(at, { weekStartsOn: 0 }), baseWeek) / 7)
        if (weeks % interval !== 0) continue
      }
      if (rec.freq !== 'daily' && !days) continue
      out.push({ key: `${sid}:${at.toISOString()}`, task: t, at: new Date(+at).toISOString() })
    }
  }
  return out
}

export function repeatLabel(rec: Task['recurrence']): string | null {
  if (!rec) return null
  if (rec.freq === 'daily') return (rec.interval ?? 1) > 1 ? `Every ${rec.interval} days` : 'Every day'
  const d = [...(rec.days ?? [])].sort()
  const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  if (d.join() === '1,2,3,4,5') return 'Mon–Fri'
  if (d.length === 7) return 'Every day'
  if (d.join() === '0,6') return 'Weekends'
  return d.length ? d.map((x) => names[x]).join(', ') : 'Weekly'
}
