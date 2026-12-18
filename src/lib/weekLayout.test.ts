import { describe, expect, it } from 'vitest'
import { weekLayout } from './schedule'
import type { RecurringSchedule } from './types'

const TZ = 'America/Los_Angeles'
const sch = (o: Partial<RecurringSchedule>): RecurringSchedule => ({
  id: 's1', household_id: 'h', member_id: 'm', title: 'Viet Club', days_of_week: [1, 3], start_time: '14:30:00', end_time: '16:30:00',
  state: 'unavailable', location: null, effective_from: '2026-01-01', effective_to: null, replaces_id: null, created_by: null, created_at: '', ...o,
} as RecurringSchedule)

describe('weekLayout', () => {
  // week of Sun Dec 20 2026
  it('puts weekly items on their days, respecting start dates and skipped days', () => {
    const segs = weekLayout([sch({}), sch({ id: 's2', title: 'Later', effective_from: '2027-01-03' })],
      [{ id: 'x', schedule_id: 's1', on_date: '2026-12-23' } as never], [], '2026-12-20', TZ)
    expect(segs.map((s) => [s.col, s.title])).toEqual([[1, 'Viet Club']]) // Mon only: Wed skipped, "Later" not started
  })
  it('adds one-off times on their day and marks the weekly item they overlap as replaced', () => {
    const segs = weekLayout([sch({})], [], [
      { id: 'b1', starts_at: '2026-12-21T23:00:00Z', ends_at: '2026-12-22T01:00:00Z', state: 'unavailable', note: 'Dentist' }, // Mon 3–5 PM
      { id: 'b2', starts_at: '2026-12-24T01:00:00Z', ends_at: '2026-12-24T07:00:00Z', state: 'unavailable', note: 'Bellevue' }, // Wed 5–11 PM
    ], '2026-12-20', TZ)
    const mon = segs.filter((s) => s.col === 1)
    expect(mon.find((s) => s.kind === 'oneoff')).toMatchObject({ title: 'Dentist', from: 15 * 60, to: 17 * 60 })
    expect(mon.find((s) => s.kind === 'weekly')?.replaced).toBe(true)
    expect(segs.find((s) => s.col === 3 && s.kind === 'weekly')?.replaced).toBe(false) // 2:30–4:30 vs 5–11 PM
  })
  it('splits overnight items and one-offs across midnight', () => {
    const segs = weekLayout([sch({ days_of_week: [6], start_time: '22:00:00', end_time: '06:00:00' })], [], [
      { id: 'b', starts_at: '2026-12-22T06:00:00Z', ends_at: '2026-12-22T10:00:00Z', state: 'busy', note: null }, // Mon 10 PM – Tue 2 AM
    ], '2026-12-20', TZ)
    expect(segs.filter((s) => s.kind === 'weekly').map((s) => [s.col, s.from, s.to])).toEqual([[0, 0, 360], [6, 1320, 1440]]) // Sat night carried from previous Sat
    expect(segs.filter((s) => s.kind === 'oneoff').map((s) => [s.col, s.from, s.to, s.title])).toEqual([[1, 1320, 1440, 'Busy'], [2, 0, 120, 'Busy']])
  })
})

import { mergeSegs, weekLoads } from './schedule'
describe('mergeSegs', () => {
  it('joins back-to-back pieces', () => {
    expect(mergeSegs([{ from: 495, to: 510 }, { from: 510, to: 540 }, { from: 540, to: 660 }, { from: 1020, to: 1380 }, { from: 1005, to: 1010 }]))
      .toEqual([{ from: 495, to: 660 }, { from: 1005, to: 1380 }])
  })
})
describe('weekLoads', () => {
  const row = (m: string, s: string, e: string, title = 'x', state = 'busy') => ({ member_id: m, source: 'block', source_id: title, title, starts_at: s, ends_at: e, state })
  it('busy hours per day count overlaps once, skip "available", and list free windows', () => {
    const w = weekLoads([
      row('qb', '2026-12-18T16:15:00Z', '2026-12-18T19:00:00Z', 'Gym'), // Fri 8:15–11 AM
      row('qb', '2026-12-18T18:00:00Z', '2026-12-18T22:00:00Z', 'Lights'), // Fri 10 AM–2 PM (overlaps)
      row('qb', '2026-12-17T20:00:00Z', '2026-12-17T21:00:00Z', 'Off', 'available'),
    ], '2026-12-13', TZ)
    expect(w.qb[5].mins).toBe(345) // 8:15 AM – 2 PM
    expect(w.qb[5].items.map((i) => i.title)).toEqual(['Gym', 'Lights'])
    expect(w.qb[5].free).toEqual([[420, 495], [840, 1320]])
    expect(w.qb[4].mins).toBe(0)
  })
})
import { minRange } from './schedule'
describe('minRange', () => {
  it('short labels', () => {
    expect(minRange(870, 990)).toBe('2:30 – 4:30 PM')
    expect(minRange(660, 810)).toBe('11 AM – 1:30 PM')
    expect(minRange(1020, 1440)).toBe('5 PM – 12 AM')
  })
})

describe('weekLayout with breaks', () => {
  it('leaves out weekly items a break pauses', () => {
    const sch = [{ id: 's', member_id: 'm', title: 'School', days_of_week: [1, 2, 3, 4, 5], start_time: '08:00:00', end_time: '14:00:00', state: 'unavailable', effective_from: '2026-01-01', effective_to: null }] as unknown as RecurringSchedule[]
    const segs = weekLayout(sch, [], [], '2026-12-20', TZ, [{ starts_on: '2026-12-21', ends_on: '2026-12-23', schedule_ids: ['s'] }])
    expect(segs.map((g) => g.col)).toEqual([4, 5])
  })
})
