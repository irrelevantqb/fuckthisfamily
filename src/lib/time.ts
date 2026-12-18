// All timestamps are stored in UTC. Everything shown to people uses the household's time zone,
// including across daylight-saving changes (TZDate does the zone math).
import { TZDate } from '@date-fns/tz'
import { addDays, differenceInMinutes, isSameDay, startOfDay } from 'date-fns'
import { format } from './dates'
import { getLang, tr } from './i18n'

export function inTz(iso: string | Date | number, tz: string) {
  return new TZDate(typeof iso === 'string' ? new Date(iso).getTime() : +iso, tz)
}
export function nowIn(tz: string) {
  return TZDate.tz(tz)
}
export function fmt(iso: string | Date | null | undefined, tz: string, pattern = 'h:mm a') {
  if (!iso) return ''
  return format(inTz(iso, tz), pattern)
}
export function fmtTime(iso: string | null | undefined, tz: string) {
  return fmt(iso, tz, 'h:mm a')
}
/** "Today 3:00 PM", "Tomorrow 9:00 AM", "Thu, Dec 18 2:00 PM" */
export function fmtWhen(iso: string | null | undefined, tz: string) {
  if (!iso) return tr("Any time")
  const d = inTz(iso, tz)
  const now = nowIn(tz)
  const t = format(d, 'h:mm a')
  if (isSameDay(d, now)) return tr('Today {t}', { t })
  if (isSameDay(d, addDays(now, 1))) return tr('Tomorrow {t}', { t })
  if (isSameDay(d, addDays(now, -1))) return tr('Yesterday {t}', { t })
  return format(d, 'EEE, MMM d') + ' ' + t
}
export function fmtDay(d: Date, tz: string) {
  const now = nowIn(tz)
  if (isSameDay(d, now)) return tr("Today")
  if (isSameDay(d, addDays(now, 1))) return tr("Tomorrow")
  return format(d, 'EEEE, MMM d')
}
/** Local wall-clock (yyyy-MM-dd, HH:mm) in the household zone → ISO UTC string. */
export function localToIso(date: string, time: string, tz: string) {
  const [y, m, d] = date.split('-').map(Number)
  const [hh, mm] = (time || '00:00').split(':').map(Number)
  return new TZDate(y, m - 1, d, hh, mm, 0, 0, tz).toISOString()
}
export function isoToLocalParts(iso: string | null | undefined, tz: string) {
  if (!iso) return { date: '', time: '' }
  const d = inTz(iso, tz)
  return { date: format(d, 'yyyy-MM-dd'), time: format(d, 'HH:mm') }
}
export function dayBounds(day: Date, tz: string) {
  const s = startOfDay(new TZDate(day.getTime(), tz))
  return { from: s.toISOString(), to: addDays(s, 1).toISOString() }
}
export function todayStr(tz: string) {
  return format(nowIn(tz), 'yyyy-MM-dd')
}
export function relative(iso: string | null | undefined, now = new Date()) {
  if (!iso) return ''
  const mins = differenceInMinutes(new Date(iso), now)
  const abs = Math.abs(mins)
  const h = Math.floor(abs / 60), m = abs % 60
  const span = h > 0 ? `${h}h ${m}m` : `${m}m`
  if (abs < 1) return tr('now')
  return mins > 0 ? tr('in {span}', { span }) : tr('{span} ago', { span })
}
export function durationLabel(mins: number) {
  if (mins < 60) return tr('{n} min', { n: mins })
  const h = Math.floor(mins / 60), m = mins % 60
  return m ? `${h}h ${m}m` : `${h}h`
}
export function timeLabel(t: string | null | undefined) {
  if (!t) return ''
  const [h, m] = t.split(':').map(Number)
  if (getLang() === 'vi') return `${h}:${String(m).padStart(2, '0')}`
  const ampm = h >= 12 ? 'PM' : 'AM'
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${ampm}`
}
export const DAY_NAMES = [tr("Sun"), tr("Mon"), tr("Tue"), tr("Wed"), tr("Thu"), tr("Fri"), tr("Sat")]
export function browserTimezone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Los_Angeles' } catch { return 'America/Los_Angeles' }
}
export function allTimezones(): string[] {
  try {
    const fn = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf
    if (fn) return fn('timeZone')
  } catch { /* older browsers */ }
  return ['America/Los_Angeles', 'America/Denver', 'America/Chicago', 'America/New_York', 'Europe/London', 'Asia/Ho_Chi_Minh', 'Australia/Sydney']
}
