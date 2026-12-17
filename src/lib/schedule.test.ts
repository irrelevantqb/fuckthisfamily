import { describe, expect, it } from 'vitest'
import { dateRangeLabel, endAfter, lastDay, nextShift, shiftTimes, weekdaysLabel, weekSegments, weeksBetween } from './schedule'
import type { RecurringSchedule } from './types'

const base: RecurringSchedule = {
  id: 's1', household_id: 'h', member_id: 'dad', title: 'Work', days_of_week: [1, 2, 3, 4, 5],
  start_time: '09:00:00', end_time: '17:00:00', state: 'unavailable', location: null,
  effective_from: '2020-01-01', effective_to: null, replaces_id: null,
}

describe('weekdaysLabel', () => {
  it('names common patterns', () => {
    expect(weekdaysLabel([1, 2, 3, 4, 5])).toBe('Mon–Fri')
    expect(weekdaysLabel([0, 6])).toBe('Weekends')
    expect(weekdaysLabel([0, 1, 2, 3, 4, 5, 6])).toBe('Every day')
    expect(weekdaysLabel([5, 6, 0])).toBe('Fri–Sun')
    expect(weekdaysLabel([1, 3, 5])).toBe('Mon, Wed, Fri')
  })
})

describe('overnight shifts', () => {
  it('labels the next-day end', () => {
    expect(shiftTimes({ start_time: '22:00', end_time: '06:00' })).toBe('10:00 PM–6:00 AM (next day)')
    expect(shiftTimes({ start_time: '09:00', end_time: '17:00' })).toBe('9:00 AM–5:00 PM')
  })
  it('splits across midnight on the Sunday-first week grid; Saturday night wraps to Sunday', () => {
    expect(weekSegments({ days_of_week: [0], start_time: '22:00', end_time: '06:00' }))
      .toEqual([{ col: 0, from: 1320, to: 1440 }, { col: 1, from: 0, to: 360 }])
    expect(weekSegments({ days_of_week: [6], start_time: '22:00', end_time: '06:00' }))
      .toEqual([{ col: 6, from: 1320, to: 1440 }, { col: 0, from: 0, to: 360 }])
  })
})

describe('nextShift', () => {
  it('finds a shift in progress', () => {
    // Wednesday 2026-12-16 12:00 in Los Angeles
    const now = new Date('2026-12-16T20:00:00Z')
    const n = nextShift([base], [], 'dad', 'America/Los_Angeles', now)
    expect(n?.now).toBe(true)
  })
  it('skips a day off and finds the next one', () => {
    const now = new Date('2026-12-16T20:00:00Z')
    const n = nextShift([base], [{ id: 'x', schedule_id: 's1', on_date: '2026-12-16', note: null }], 'dad', 'America/Los_Angeles', now)
    expect(n?.now).toBe(false)
    expect(n?.start).toBe('2026-12-17T17:00:00.000Z')
  })
})

describe('schedule dates', () => {
  it('labels a future range with the last day included', () => {
    expect(dateRangeLabel({ effective_from: '2027-01-05', effective_to: '2027-03-21' }, '2026-12-16')).toBe('Starts Tue, Jan 5 · until Sat, Mar 20')
    expect(dateRangeLabel({ effective_from: '2026-12-01', effective_to: '2027-03-21' }, '2026-12-16')).toBe('until Sat, Mar 20')
    expect(dateRangeLabel({ effective_from: '2026-12-01', effective_to: null }, '2026-12-16')).toBe('')
  })
  it('converts between the last day and the stored end', () => {
    expect(endAfter('2027-03-20')).toBe('2027-03-21')
    expect(lastDay('2027-03-21')).toBe('2027-03-20')
    expect(lastDay(null)).toBeNull()
    expect(weeksBetween('2027-01-04', '2027-03-19')).toBe(11)
  })
})
