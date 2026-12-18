import type { RecurringSchedule, TaskSeries } from './types'

type Person = { id: string; display_name: string }

const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D')
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Does a routine's title name this person? Full name ("Tam-An", "Tam An", "Thiên Lộc") or, for
 *  two-part names, their initials as a capital-letter word ("Take NM to school"). */
export function namesPerson(title: string, p: Person) {
  const t = plain(title)
  const parts = plain(p.display_name).split(/[\s-]+/).filter(Boolean)
  if (!parts.length) return false
  const full = new RegExp(`(^|[^\\p{L}])${parts.map(esc).join('[\\s-]*')}($|[^\\p{L}])`, 'iu')
  if (full.test(t)) return true
  if (parts.length >= 2) {
    const ini = parts.map((x) => x[0].toUpperCase()).join('')
    if (new RegExp(`(^|[^\\p{L}])${esc(ini)}($|[^\\p{L}])`, 'u').test(t)) return true
  }
  return false
}

/** Routines about this person: linked to them, or naming them. */
export function routinesFor(p: Person, series: TaskSeries[]) {
  return series.filter((s) => s.active && (s.related_member_id === p.id || namesPerson(s.title, p))).map((s) => s.id)
}

/** This person's weekly schedules that run some day between `from` and `to` (YYYY-MM-DD, inclusive). */
export function schedulesFor(p: Person, schedules: RecurringSchedule[], from: string, to: string) {
  return schedules.filter((s) => s.member_id === p.id && s.state !== 'available' && s.effective_from <= to && (!s.effective_to || s.effective_to > from)).map((s) => s.id)
}

/** "Nhat-Minh & Quoc-Khang", "Nhat-Minh, Tam-An & Quoc-Khang" */
export function peopleLabel(names: string[]) {
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} & ${names[names.length - 1]}`
}

/** Short line about what a break turns off. */
export function breakSummary(b: { member_ids?: string[]; series_ids: string[]; schedule_ids?: string[] }, nameOf: (id: string) => string | undefined) {
  const who = (b.member_ids ?? []).map(nameOf).filter(Boolean) as string[]
  const bits = [who.length ? `${peopleLabel(who)} off` : '', b.series_ids.length ? `${b.series_ids.length} routine${b.series_ids.length === 1 ? '' : 's'} off` : '']
  if (!who.length && b.schedule_ids?.length) bits.push(`${b.schedule_ids.length} weekly time${b.schedule_ids.length === 1 ? '' : 's'} paused`)
  return bits.filter(Boolean).join(' · ')
}
