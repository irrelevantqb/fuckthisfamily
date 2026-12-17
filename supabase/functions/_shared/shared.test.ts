import { describe, expect, it } from 'vitest'
import { eventHash, planExport, toGoogleEvent, toImportRow, zonedTime } from './gcal.ts'
import { cleanProposals, matchWho, parseModelJson } from './ai.ts'

const TZ = 'America/Los_Angeles'

describe('zonedTime', () => {
  it('converts local time to UTC, also across daylight saving', () => {
    expect(zonedTime('2026-12-16', '15:00', TZ)).toBe('2026-12-16T23:00:00.000Z')
    expect(zonedTime('2026-07-01', '15:00', TZ)).toBe('2026-07-01T22:00:00.000Z')
    expect(zonedTime('2026-03-08', '12:00', TZ)).toBe('2026-03-08T19:00:00.000Z')
  })
})

describe('Google event import', () => {
  it('maps timed and all-day events', () => {
    expect(toImportRow({ id: 'a', summary: 'Dentist', start: { dateTime: '2026-12-17T09:00:00-08:00' }, end: { dateTime: '2026-12-17T10:00:00-08:00' } }, TZ))
      .toEqual({ id: 'a', title: 'Dentist', starts_at: '2026-12-17T17:00:00.000Z', ends_at: '2026-12-17T18:00:00.000Z', all_day: false, location: null })
    const d = toImportRow({ id: 'b', summary: 'Trip', start: { date: '2026-12-20' }, end: { date: '2026-12-22' } }, TZ)!
    expect(d.all_day).toBe(true)
    expect(d.starts_at).toBe('2026-12-20T08:00:00.000Z')
    expect(d.ends_at).toBe('2026-12-22T08:00:00.000Z')
  })
  it('skips cancelled, free and working-location events; untitled becomes Busy', () => {
    expect(toImportRow({ id: 'c', status: 'cancelled', start: { dateTime: '2026-12-17T09:00:00Z' } }, TZ)).toBeNull()
    expect(toImportRow({ id: 'd', transparency: 'transparent', start: { dateTime: '2026-12-17T09:00:00Z' } }, TZ)).toBeNull()
    expect(toImportRow({ id: 'e', eventType: 'workingLocation', start: { date: '2026-12-17' } }, TZ)).toBeNull()
    expect(toImportRow({ id: 'f', start: { dateTime: '2026-12-17T09:00:00Z' }, end: { dateTime: '2026-12-17T09:30:00Z' } }, TZ)!.title).toBe('Busy')
  })
})

describe('Homebase task export', () => {
  const row = { task_id: 't1', title: 'Pick up Khang', starts_at: '2026-12-17T23:00:00Z', duration_min: 15, location: null, asked: false }
  it('builds an event with a link back and no Google reminders', () => {
    const e = toGoogleEvent(row, 'https://x.app/')
    expect(e.end.dateTime).toBe('2026-12-17T23:15:00.000Z')
    expect(e.description).toContain('https://x.app/tasks/t1')
    expect(e.reminders.useDefault).toBe(false)
  })
  it('plans only the needed writes', () => {
    const h1 = eventHash(toGoogleEvent(row, 'a')), h2 = eventHash(toGoogleEvent({ ...row, title: 'New' }, 'a'))
    expect(h1).not.toBe(h2)
    const plan = planExport([{ task_id: 't1', hash: h2 }, { task_id: 't2', hash: 'x' }],
      [{ task_id: 't1', hash: h1, google_event_id: 'g1' }, { task_id: 't3', hash: 'y', google_event_id: 'g3' }])
    expect(plan).toEqual({ create: ['t2'], update: ['t1'], remove: [{ task_id: 't3', hash: 'y', google_event_id: 'g3' }] })
  })
})

describe('AI proposals', () => {
  const members = [
    { id: 'm1', display_name: 'QB', kind: 'adult', has_login: true },
    { id: 'm2', display_name: 'Hue', kind: 'adult', has_login: true },
    { id: 'm3', display_name: 'Thiên Lộc', kind: 'adult', has_login: true },
    { id: 'k1', display_name: 'Quoc-Khang', kind: 'child', has_login: false },
  ]
  it('matches people, including Vietnamese names without accents', () => {
    expect(matchWho('Hue', members, 'm1').who).toBe('m2')
    expect(matchWho('thien loc', members, 'm1').who).toBe('m3')
    expect(matchWho('mọi người', members, 'm1').who).toBe('everyone')
    expect(matchWho('free', members, 'm1').who).toBe('available')
    expect(matchWho('QB', members, 'm1').who).toBe('me')
    expect(matchWho('Quoc-Khang', members, 'm1').who).toBe('open') // no login: can't be asked
  })
  it('keeps valid proposals and drops broken ones', () => {
    const now = new Date('2026-12-16T20:00:00Z')
    const out = cleanProposals([
      { kind: 'task', title: 'Pick up Khang', date: '2026-12-17', time: '15:00', who: 'everyone' },
      { kind: 'event', title: 'Winter concert', date: '2026-12-18', time: '' },
      { kind: 'task', title: '', date: '2026-12-17' },
      { kind: 'task', title: 'Way back', date: '2020-01-01' },
      { kind: 'meeting', title: 'x', date: '2026-12-17' },
    ], { members, meId: 'm1', tz: TZ, now })
    expect(out.map((p) => p.title)).toEqual(['Pick up Khang', 'Winter concert'])
    expect(out[0].starts_at).toBe('2026-12-17T23:00:00.000Z')
    expect(out[0].who).toBe('everyone')
    expect(out[1].all_day).toBe(true)
    expect(out[1].who_label).toBe('Family calendar')
  })
  it('parses model JSON, even in a code fence', () => {
    expect(parseModelJson('```json\n{"answer":"Hi","proposals":[]}\n```').answer).toBe('Hi')
    expect(parseModelJson('not json').answer).toBe('not json')
  })
  it('reads my own schedule: a day plan (no dates) and a weekly club with dates', () => {
    const now = new Date('2026-12-16T20:00:00Z')
    const out = cleanProposals([
      // from a photo of tomorrow's handwritten plan: no date, so it's for the chosen day
      { kind: 'busy', title: 'Study bio', time: '9:00', end_time: '11:30' },
      { kind: 'busy', title: 'Work', time: '13:00' },                               // no end: 1 hour
      { kind: 'busy', title: 'Late shift', time: '22:00', end_time: '02:00' },        // overnight
      // "after Jan 4th mondays and wednesdays viet club 2:45-4:30"
      { kind: 'busy', title: 'Viet Club', from: '2027-01-04', time: '14:45', end_time: '16:30', repeat_days: [3, 1, 1, 9] },
      { kind: 'busy', title: 'No time' },
    ], { members, meId: 'm1', tz: TZ, now, forDate: '2026-12-17' })
    expect(out.map((p) => p.title)).toEqual(['Study bio', 'Work', 'Late shift', 'Viet Club'])
    expect(out[0]).toMatchObject({ date: '2026-12-17', time: '09:00', end_time: '11:30', duration_min: 150, who: 'me', repeat_days: null })
    expect(out[1].end_time).toBe('14:00')
    expect(out[2].duration_min).toBe(240)
    expect(out[3]).toMatchObject({ date: '2027-01-04', from: '2027-01-04', repeat_days: [1, 3], until: null, who_label: 'Your weekly schedule' })
  })
  it('moves an existing task or event by its code; ignores unknown codes', () => {
    const now = new Date('2026-12-16T20:00:00Z')
    const refs = {
      T1: { type: 'task' as const, id: 'task-vet', title: 'Take dog to vet', starts_at: '2026-12-17T20:00:00.000Z' }, // Thu 12:00 PM
      E1: { type: 'event' as const, id: 'ev-1', title: 'Recital', starts_at: '2026-12-19T00:00:00.000Z', all_day: true },
    }
    const out = cleanProposals([
      { kind: 'change', ref: 'T1', title: 'whatever', date: '2026-12-18' },                 // only the day: keep 12:00
      { kind: 'change', ref: '[E1]', title: 'Recital', date: '2026-12-20', time: '18:00' }, // all-day stays all-day
      { kind: 'change', ref: 'T9', title: 'Made up', date: '2026-12-18' },
      { kind: 'change', ref: 'T1', title: 'dupe', date: '2026-12-19' },
    ], { members, meId: 'm1', tz: TZ, now, refs })
    expect(out).toHaveLength(2)
    expect(out[0]).toMatchObject({ kind: 'change', title: 'Take dog to vet', date: '2026-12-18', time: '12:00', starts_at: '2026-12-18T20:00:00.000Z',
      target: { type: 'task', id: 'task-vet', old_starts_at: '2026-12-17T20:00:00.000Z' } })
    expect(out[1]).toMatchObject({ time: null, all_day: true, target: { type: 'event', id: 'ev-1' } })
  })
})
