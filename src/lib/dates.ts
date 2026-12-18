// date-fns format, adjusted for Vietnamese: day before month ("18/12", "thứ Sáu, 18 tháng 12") and a 24-hour clock.
import { format as fnsFormat } from 'date-fns'
import { getLang } from './i18n'

const VI_RULES: [RegExp, string][] = [
  [/MMMM d/g, 'd MMMM'],
  [/MMM d, yyyy/g, 'd/M/yyyy'],
  [/MMM d/g, 'd/M'],
  [/h:mm a/g, 'HH:mm'],
  [/h:mm/g, 'H:mm'],
  [/h a/g, "H'h'"],
]

export function viPattern(p: string): string {
  return VI_RULES.reduce((s, [re, to]) => s.replace(re, to), p)
}

export function format(date: Date | number | string, pattern: string): string {
  return fnsFormat(date, getLang() === 'vi' ? viPattern(pattern) : pattern)
}
