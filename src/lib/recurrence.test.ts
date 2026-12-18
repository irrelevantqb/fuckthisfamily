import { describe, expect, it } from 'vitest'
import { collapseSeries, upcomingOccurrences, repeatLabel } from './recurrence'
import type { Task } from './types'

const tz = 'America/Los_Angeles'
const base = { id: 't1', series_id: 't1', status: 'requested', duration_min: 30, recurrence: { freq: 'weekly', interval: 1, days: [1, 2, 3, 4, 5] } } as unknown as Task

describe('upcomingOccurrences', () => {
  it('shows every weekday after the current instance, at the same local time', () => {
    // Mon 2026-12-14 07:30 PST
    const t = { ...base, due_at: '2026-12-14T15:30:00Z' }
    const occ = upcomingOccurrences([t], '2026-12-13T08:00:00Z', '2026-12-20T08:00:00Z', tz)
    expect(occ.map((o) => o.at)).toEqual([
      '2026-12-15T15:30:00.000Z', '2026-12-16T15:30:00.000Z', '2026-12-17T15:30:00.000Z', '2026-12-18T15:30:00.000Z',
    ])
  })
  it('keeps the local time across DST', () => {
    const t = { ...base, due_at: '2026-03-06T15:30:00Z', recurrence: { freq: 'daily', interval: 1 } } // Fri 07:30 PST
    const occ = upcomingOccurrences([t], '2026-03-07T00:00:00Z', '2026-03-10T00:00:00Z', tz)
    expect(occ.map((o) => o.at)).toEqual(['2026-03-07T15:30:00.000Z', '2026-03-08T14:30:00.000Z', '2026-03-09T14:30:00.000Z'])
  })
  it('uses only the latest instance of a series', () => {
    const a = { ...base, id: 'a', due_at: '2026-12-14T15:30:00Z', status: 'completed' }
    const b = { ...base, id: 'b', due_at: '2026-12-15T15:30:00Z' }
    const occ = upcomingOccurrences([a, b] as Task[], '2026-12-14T08:00:00Z', '2026-12-17T08:00:00Z', tz)
    expect(occ.map((o) => o.task.id + o.at)).toEqual(['b2026-12-16T15:30:00.000Z'])
  })
  it('skips days a break turns off for that routine', () => {
    const t = { ...base, id: 'x', series_id: 's1', due_at: '2026-12-14T15:30:00Z' } as Task
    const brk = [{ starts_on: '2026-12-16', ends_on: '2026-12-17', series_ids: ['s1'] }, { starts_on: '2026-12-18', ends_on: '2026-12-18', series_ids: ['other'] }]
    const occ = upcomingOccurrences([t], '2026-12-14T08:00:00Z', '2026-12-20T08:00:00Z', tz, brk)
    expect(occ.map((o) => o.at.slice(0, 10))).toEqual(['2026-12-15', '2026-12-18'])
  })
  it('labels', () => {
    expect(repeatLabel({ freq: 'weekly', days: [5, 1, 2, 3, 4] })).toBe('Mon–Fri')
    expect(repeatLabel({ freq: 'daily' })).toBe('Every day')
  })
})

describe('collapseSeries', () => {
  it('keeps one upcoming day per routine plus days that need attention', () => {
    const mk = (id: string, series: string | null, day: number, extra: Record<string, unknown> = {}) =>
      ({ id, series_id: series, due_at: `2026-12-${String(day).padStart(2, '0')}T15:00:00Z`, status: 'accepted', help_wanted: false, ...extra })
    const out = collapseSeries([mk('a', 's1', 18), mk('b', 's1', 17), mk('c', 's1', 19, { help_wanted: true }), mk('d', null, 17), mk('e', 's2', 20)])
    expect(out.map((t) => t.id).sort()).toEqual(['b', 'c', 'd', 'e'])
  })
})
