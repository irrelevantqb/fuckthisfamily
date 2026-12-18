import { describe, expect, it } from 'vitest'
import { fromLunar, lunarHolidays, lunarMonthLength, lunarShort, lunarYearly, nextLunarDates, toLunar } from './lunar'

describe('lunar calendar', () => {
  it('Tết dates', () => {
    expect(fromLunar(1, 1, 2024)).toBe('2024-02-10')
    expect(fromLunar(1, 1, 2025)).toBe('2025-01-29')
    expect(fromLunar(1, 1, 2026)).toBe('2026-02-17')
    expect(fromLunar(1, 1, 2027)).toBe('2027-02-06')
  })
  it('converts both ways', () => {
    expect(toLunar('2027-02-06')).toEqual({ day: 1, month: 1, year: 2027, leap: false })
    expect(toLunar('2026-09-25')).toEqual({ day: 15, month: 8, year: 2026, leap: false }) // Trung Thu 2026
    expect(toLunar('2026-12-18').month).toBe(11)
    for (const d of ['2025-03-01', '2026-06-15', '2026-12-31', '2027-01-20', '2028-07-04']) {
      const l = toLunar(d)
      expect(fromLunar(l.day, l.month, l.year, l.leap)).toBe(d)
    }
  })
  it('leap month 6 in 2025', () => {
    expect(toLunar('2025-07-25')).toEqual({ day: 1, month: 6, year: 2025, leap: true })
    expect(fromLunar(1, 6, 2025, true)).toBe('2025-07-25')
    expect(fromLunar(1, 5, 2025, true)).toBeNull()
  })
  it('holidays', () => {
    expect(lunarHolidays('2027-02-06').map((h) => h.name)).toEqual(['Tết Nguyên Đán · Mùng 1'])
    expect(lunarHolidays('2027-02-05').map((h) => h.name)).toEqual(['Giao thừa (Tết Eve)'])
    expect(lunarHolidays('2026-09-25').map((h) => h.name)).toEqual(['Tết Trung Thu'])
    expect(lunarHolidays('2026-12-18')).toEqual([])
  })
  it('yearly lunar dates (giỗ)', () => {
    expect(lunarYearly(10, 3, 2027)).toEqual([fromLunar(10, 3, 2027)])
    expect(nextLunarDates(15, 8, '2026-09-26', 2)).toEqual([fromLunar(15, 8, 2027), fromLunar(15, 8, 2028)])
    // day 30 in a 29-day month is kept on day 29
    const len = lunarMonthLength(11, 2026)
    expect([29, 30]).toContain(len)
    const thirty = lunarYearly(30, 11, 2026).concat(lunarYearly(30, 11, 2027))
    expect(thirty.length).toBeGreaterThan(0)
  })
  it('short label', () => {
    expect(lunarShort({ day: 1, month: 12, year: 2026, leap: false })).toBe('1/12')
    expect(lunarShort({ day: 16, month: 11, year: 2026, leap: false })).toBe('16')
  })
})
