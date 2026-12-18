// Vietnamese lunar calendar (âm lịch), computed for Vietnam's time zone (UTC+7), after Hồ Ngọc Đức's
// public algorithm. Dates are plain calendar dates (no time zone) as YYYY-MM-DD strings.

const PI = Math.PI
const TZ = 7

function jdFromDate(dd: number, mm: number, yy: number) {
  const a = Math.floor((14 - mm) / 12), y = yy + 4800 - a, m = mm + 12 * a - 3
  let jd = dd + Math.floor((153 * m + 2) / 5) + 365 * y + Math.floor(y / 4) - Math.floor(y / 100) + Math.floor(y / 400) - 32045
  if (jd < 2299161) jd = dd + Math.floor((153 * m + 2) / 5) + 365 * y + Math.floor(y / 4) - 32083
  return jd
}
function jdToDate(jd: number): [number, number, number] {
  let b: number, c: number
  if (jd > 2299160) { const a = jd + 32044; b = Math.floor((4 * a + 3) / 146097); c = a - Math.floor((b * 146097) / 4) }
  else { b = 0; c = jd + 32082 }
  const d = Math.floor((4 * c + 3) / 1461), e = c - Math.floor((1461 * d) / 4), m = Math.floor((5 * e + 2) / 153)
  return [e - Math.floor((153 * m + 2) / 5) + 1, m + 3 - 12 * Math.floor(m / 10), b * 100 + d - 4800 + Math.floor(m / 10)]
}
function newMoon(k: number) {
  const T = k / 1236.85, T2 = T * T, T3 = T2 * T, dr = PI / 180
  let jd1 = 2415020.75933 + 29.53058868 * k + 0.0001178 * T2 - 0.000000155 * T3
  jd1 += 0.00033 * Math.sin((166.56 + 132.87 * T - 0.009173 * T2) * dr)
  const M = 359.2242 + 29.10535608 * k - 0.0000333 * T2 - 0.00000347 * T3
  const Mpr = 306.0253 + 385.81691806 * k + 0.0107306 * T2 + 0.00001236 * T3
  const F = 21.2964 + 390.67050646 * k - 0.0016528 * T2 - 0.00000239 * T3
  let C1 = (0.1734 - 0.000393 * T) * Math.sin(M * dr) + 0.0021 * Math.sin(2 * dr * M)
  C1 = C1 - 0.4068 * Math.sin(Mpr * dr) + 0.0161 * Math.sin(dr * 2 * Mpr) - 0.0004 * Math.sin(dr * 3 * Mpr)
  C1 = C1 + 0.0104 * Math.sin(dr * 2 * F) - 0.0051 * Math.sin(dr * (M + Mpr))
  C1 = C1 - 0.0074 * Math.sin(dr * (M - Mpr)) + 0.0004 * Math.sin(dr * (2 * F + M))
  C1 = C1 - 0.0004 * Math.sin(dr * (2 * F - M)) - 0.0006 * Math.sin(dr * (2 * F + Mpr))
  C1 = C1 + 0.001 * Math.sin(dr * (2 * F - Mpr)) + 0.0005 * Math.sin(dr * (2 * Mpr + M))
  const deltat = T < -11 ? 0.001 + 0.000839 * T + 0.0002261 * T2 - 0.00000845 * T3 - 0.000000081 * T * T3
    : -0.000278 + 0.000265 * T + 0.000262 * T2
  return jd1 + C1 - deltat
}
function sunLongitude(jdn: number) {
  const T = (jdn - 2451545.0) / 36525, T2 = T * T, dr = PI / 180
  const M = 357.5291 + 35999.0503 * T - 0.0001559 * T2 - 0.00000048 * T * T2
  const L0 = 280.46645 + 36000.76983 * T + 0.0003032 * T2
  const DL = (1.9146 - 0.004817 * T - 0.000014 * T2) * Math.sin(dr * M) + (0.019993 - 0.000101 * T) * Math.sin(dr * 2 * M) + 0.00029 * Math.sin(dr * 3 * M)
  let L = (L0 + DL) * dr
  L = L - PI * 2 * Math.floor(L / (PI * 2))
  return L
}
const sunSector = (day: number) => Math.floor((sunLongitude(day - 0.5 - TZ / 24) / PI) * 6)
const newMoonDay = (k: number) => Math.floor(newMoon(k) + 0.5 + TZ / 24)
function lunarMonth11(yy: number) {
  const k = Math.floor((jdFromDate(31, 12, yy) - 2415021) / 29.530588853)
  const nm = newMoonDay(k)
  return sunSector(nm) >= 9 ? newMoonDay(k - 1) : nm
}
function leapMonthOffset(a11: number) {
  const k = Math.floor((a11 - 2415021.076998695) / 29.530588853 + 0.5)
  let i = 1, arc = sunSector(newMoonDay(k + i)), last: number
  do { last = arc; i++; arc = sunSector(newMoonDay(k + i)) } while (arc !== last && i < 14)
  return i - 1
}

export type Lunar = { day: number; month: number; year: number; leap: boolean }
const parse = (s: string) => s.split('-').map(Number) as [number, number, number]
const ymd = ([d, m, y]: [number, number, number]) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`

export function toLunar(date: string): Lunar {
  const [yy, mm, dd] = parse(date)
  const dayNumber = jdFromDate(dd, mm, yy)
  const k = Math.floor((dayNumber - 2415021.076998695) / 29.530588853)
  let monthStart = newMoonDay(k + 1)
  if (monthStart > dayNumber) monthStart = newMoonDay(k)
  let a11 = lunarMonth11(yy), b11 = a11, year: number
  if (a11 >= monthStart) { year = yy; a11 = lunarMonth11(yy - 1) } else { year = yy + 1; b11 = lunarMonth11(yy + 1) }
  const day = dayNumber - monthStart + 1
  const diff = Math.floor((monthStart - a11) / 29)
  let leap = false, month = diff + 11
  if (b11 - a11 > 365) {
    const leapDiff = leapMonthOffset(a11)
    if (diff >= leapDiff) { month = diff + 10; if (diff === leapDiff) leap = true }
  }
  if (month > 12) month -= 12
  if (month >= 11 && diff < 4) year -= 1
  return { day, month, year, leap }
}

/** The solar date of a lunar date, or null if that leap month doesn't exist that year. */
export function fromLunar(day: number, month: number, year: number, leap = false): string | null {
  let a11: number, b11: number
  if (month < 11) { a11 = lunarMonth11(year - 1); b11 = lunarMonth11(year) } else { a11 = lunarMonth11(year); b11 = lunarMonth11(year + 1) }
  const k = Math.floor(0.5 + (a11 - 2415021.076998695) / 29.530588853)
  let off = month - 11
  if (off < 0) off += 12
  if (b11 - a11 > 365) {
    const leapOff = leapMonthOffset(a11)
    let leapMonth = leapOff - 2
    if (leapMonth < 0) leapMonth += 12
    if (leap && month !== leapMonth) return null
    if (leap || off >= leapOff) off += 1
  } else if (leap) return null
  return ymd(jdToDate(newMoonDay(k + off) + day - 1))
}

/** Days in a lunar month (29 or 30). */
export function lunarMonthLength(month: number, year: number, leap = false) {
  const a = fromLunar(1, month, year, leap)
  if (!a) return 0
  const b = toLunar(ymd(jdToDate(jdFromDate(...(parse(a).reverse() as [number, number, number])) + 29)))
  return b.day === 30 ? 30 : 29
}

/**
 * When a yearly lunar date (like a giỗ on 10/3 âm lịch) falls in solar year `solarYear` or later.
 * Day 30 in a 29-day month is kept on day 29, as families usually do.
 */
export function lunarYearly(day: number, month: number, solarYear: number): string[] {
  const out: string[] = []
  for (const ly of [solarYear - 1, solarYear, solarYear + 1]) {
    const d = Math.min(day, lunarMonthLength(month, ly))
    const s = fromLunar(d, month, ly)
    if (s && s.startsWith(String(solarYear))) out.push(s)
  }
  return out
}

/** Next `n` solar dates of a yearly lunar date, from `from` (YYYY-MM-DD) on. */
export function nextLunarDates(day: number, month: number, from: string, n: number): string[] {
  const out: string[] = []
  for (let y = Number(from.slice(0, 4)); out.length < n && y < Number(from.slice(0, 4)) + n + 2; y++) {
    for (const s of lunarYearly(day, month, y)) if (s >= from && out.length < n) out.push(s)
  }
  return out
}

/** Vietnamese holidays that follow the lunar calendar. */
const HOLIDAYS: { month: number; day: number; name: string; big?: boolean }[] = [
  { month: 1, day: 1, name: 'Tết Nguyên Đán · Mùng 1', big: true },
  { month: 1, day: 2, name: 'Tết · Mùng 2', big: true },
  { month: 1, day: 3, name: 'Tết · Mùng 3', big: true },
  { month: 1, day: 15, name: 'Rằm tháng Giêng' },
  { month: 3, day: 3, name: 'Tết Hàn Thực' },
  { month: 3, day: 10, name: 'Giỗ Tổ Hùng Vương' },
  { month: 4, day: 15, name: 'Lễ Phật Đản' },
  { month: 5, day: 5, name: 'Tết Đoan Ngọ' },
  { month: 7, day: 15, name: 'Vu Lan' },
  { month: 8, day: 15, name: 'Tết Trung Thu', big: true },
  { month: 12, day: 23, name: 'Ông Công Ông Táo' },
]

/** Lunar holidays on a solar date (including Giao thừa, the last day of the year). */
export function lunarHolidays(date: string, l: Lunar = toLunar(date)): { name: string; big: boolean }[] {
  if (l.leap) return []
  const out = HOLIDAYS.filter((h) => h.month === l.month && h.day === l.day).map((h) => ({ name: h.name, big: !!h.big }))
  if (l.month === 12) {
    const [y, m, d] = parse(date)
    const next = toLunar(ymd(jdToDate(jdFromDate(d, m, y) + 1)))
    if (next.month === 1 && next.day === 1 && !next.leap) out.push({ name: 'Giao thừa (Tết Eve)', big: true })
  }
  return out
}

/** "16" normally, "1/12" on the first of a month (and "1/4n" in a leap month). */
export function lunarShort(l: Lunar) {
  return l.day === 1 ? `1/${l.month}${l.leap ? 'n' : ''}` : String(l.day)
}
export const lunarLabel = (l: Lunar) => `${l.day}/${l.month}${l.leap ? ' nhuận' : ''} âm lịch`
