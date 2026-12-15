import { describe, expect, it } from 'vitest'
import { pottyTimes } from './potty'
import { localToIso, fmt } from './time'

const tz = 'America/Los_Angeles'
const at = (t: string) => localToIso('2026-12-14', t, tz)

describe('potty timer', () => {
  it('12:15 outing → next break 3:15 PM', () => {
    const r = pottyTimes([{ occurred_at: at('12:15'), success: true }], 180, 45)
    expect(fmt(r.nextAt!, tz)).toBe('3:15 PM')
  })
  it('3:45 PM outing moves next reminder to 6:45 PM', () => {
    const r = pottyTimes([{ occurred_at: at('12:15'), success: true }, { occurred_at: at('15:45'), success: true }], 180, 45)
    expect(fmt(r.nextAt!, tz)).toBe('6:45 PM')
  })
  it('unsuccessful outing keeps the success baseline and adds a retry', () => {
    const r = pottyTimes([{ occurred_at: at('12:15'), success: true }, { occurred_at: at('15:20'), success: false }], 180, 45)
    expect(fmt(r.dueAt!, tz)).toBe('3:15 PM')
    expect(fmt(r.retryAt!, tz)).toBe('4:05 PM')
    expect(fmt(r.nextAt!, tz)).toBe('4:05 PM')
  })
})

describe('time zones', () => {
  it('handles daylight-saving start (2:30 AM does not exist on Mar 8 2026 in LA)', () => {
    const iso = localToIso('2026-03-08', '12:00', tz)
    expect(new Date(iso).toISOString()).toBe('2026-03-08T19:00:00.000Z') // PDT, UTC-7
    const winter = localToIso('2026-03-07', '12:00', tz)
    expect(new Date(winter).toISOString()).toBe('2026-03-07T20:00:00.000Z') // PST, UTC-8
  })
  it('formats in the household zone, not the browser zone', () => {
    expect(fmt('2026-12-14T23:00:00Z', 'Asia/Ho_Chi_Minh', 'HH:mm')).toBe('06:00')
  })
})
