import ICAL from 'ical.js'
import { describe, expect, it } from 'vitest'
import { appleUrl, buildFeed, fold, icsText, parseIcs } from './ics.ts'

const TZ = 'America/Los_Angeles'
const ics = (body: string) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Apple Inc.//iCloud//EN', body.trim(), 'END:VCALENDAR'].join('\r\n')
const VTZ = `BEGIN:VTIMEZONE
TZID:America/Los_Angeles
BEGIN:DAYLIGHT
TZOFFSETFROM:-0800
TZOFFSETTO:-0700
DTSTART:20070311T020000
RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU
TZNAME:PDT
END:DAYLIGHT
BEGIN:STANDARD
TZOFFSETFROM:-0700
TZOFFSETTO:-0800
DTSTART:20071104T020000
RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU
TZNAME:PST
END:STANDARD
END:VTIMEZONE`.replace(/\n/g, '\r\n')

describe('appleUrl', () => {
  it('accepts iCloud links and turns webcal into https', () => {
    expect(appleUrl(' webcal://p42-caldav.icloud.com/published/2/ABC ')).toBe('https://p42-caldav.icloud.com/published/2/ABC')
    expect(appleUrl('https://icloud.com/x')).toBe('https://icloud.com/x')
  })
  it('refuses anything else', () => {
    for (const u of ['http://p42-caldav.icloud.com/x', 'https://icloud.com.evil.test/x', 'https://evilicloud.com/x',
      'https://user:pw@p1.icloud.com/x', 'https://p1.icloud.com:8443/x', 'file:///etc/passwd', 'https://169.254.169.254/', 'nonsense'])
      expect(appleUrl(u)).toBeNull()
  })
})

describe('buildFeed', () => {
  const feed = {
    name: 'Homebase · QB', timezone: TZ, alert_minutes: 15,
    items: [
      { uid: 'task-1', title: 'Take dog to vet, then; groceries', starts_at: '2026-12-24T20:00:00Z', ends_at: '2026-12-24T20:30:00Z', all_day: false, location: 'Vet', kind: 'task', alert: true },
      { uid: 'event-2', title: 'Christmas', starts_at: '2026-12-25T08:00:00Z', ends_at: '2026-12-26T08:00:00Z', all_day: true, location: null, kind: 'family', alert: false },
    ],
  }
  const out = buildFeed(feed, 'https://app.test', new Date('2026-12-18T00:00:00Z'))
  it('is a valid calendar that ical.js reads back', () => {
    expect(out.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true)
    expect(out).toContain('REFRESH-INTERVAL;VALUE=DURATION:PT15M')
    const back = parseIcs(ICAL, out, new Date('2026-12-01'), new Date('2027-01-31'), TZ)
    expect(back).toHaveLength(2)
    expect(back[0]).toMatchObject({ title: 'Take dog to vet, then; groceries', starts_at: '2026-12-24T20:00:00.000Z', ends_at: '2026-12-24T20:30:00.000Z', location: 'Vet' })
  })
  it('writes all-day items as local dates and only tasks get the reminder', () => {
    expect(out).toContain('DTSTART;VALUE=DATE:20261225')
    expect(out).toContain('DTEND;VALUE=DATE:20261226')
    expect(out.match(/BEGIN:VALARM/g)).toHaveLength(1)
    expect(out).toContain('TRIGGER:-PT15M')
    expect(out).toContain('URL:https://app.test/tasks/1')
  })
  it('no reminder when turned off', () => {
    expect(buildFeed({ ...feed, alert_minutes: null }, 'https://app.test')).not.toContain('VALARM')
  })
  it('escapes and folds text', () => {
    expect(icsText('a,b;c\\d\ne')).toBe('a\\,b\\;c\\\\d\\ne')
    const long = 'SUMMARY:' + 'Nhà Nguyễn '.repeat(20)
    const f = fold(long)
    for (const line of f.split('\r\n')) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75)
    expect(f.replace(/\r\n /g, '')).toBe(long)
  })
})

describe('parseIcs (iCloud)', () => {
  const from = new Date('2026-12-14T00:00:00Z'), to = new Date('2027-01-31T00:00:00Z')
  it('reads timed events in their zone, all-day events, and skips cancelled / "free" ones', () => {
    const rows = parseIcs(ICAL, ics(`${VTZ}
BEGIN:VEVENT
UID:a1
DTSTART;TZID=America/Los_Angeles:20261221T143000
DTEND;TZID=America/Los_Angeles:20261221T163000
SUMMARY:Viet Club
LOCATION:Room 204
END:VEVENT
BEGIN:VEVENT
UID:a2
DTSTART;VALUE=DATE:20261225
DTEND;VALUE=DATE:20261226
SUMMARY:Christmas
END:VEVENT
BEGIN:VEVENT
UID:a3
DTSTART:20261222T180000Z
DTEND:20261222T190000Z
STATUS:CANCELLED
SUMMARY:Cancelled
END:VEVENT
BEGIN:VEVENT
UID:a4
DTSTART:20261222T180000Z
DTEND:20261222T190000Z
TRANSP:TRANSPARENT
SUMMARY:Free time
END:VEVENT
BEGIN:VEVENT
UID:old
DTSTART:20250101T180000Z
DTEND:20250101T190000Z
SUMMARY:Long ago
END:VEVENT`), from, to, TZ)
    expect(rows.map((r) => r.id)).toEqual(['a1', 'a2'])
    expect(rows[0]).toMatchObject({ title: 'Viet Club', starts_at: '2026-12-21T22:30:00.000Z', ends_at: '2026-12-22T00:30:00.000Z', all_day: false, location: 'Room 204' })
    expect(rows[1]).toMatchObject({ all_day: true, starts_at: '2026-12-25T08:00:00.000Z', ends_at: '2026-12-26T08:00:00.000Z' })
  })
  it('expands weekly repeats with an end date, skipped days and a moved one', () => {
    const rows = parseIcs(ICAL, ics(`${VTZ}
BEGIN:VEVENT
UID:class
DTSTART;TZID=America/Los_Angeles:20270104T144500
DTEND;TZID=America/Los_Angeles:20270104T163000
RRULE:FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20270120T235959Z
EXDATE;TZID=America/Los_Angeles:20270113T144500
SUMMARY:Bio lecture
END:VEVENT
BEGIN:VEVENT
UID:class
RECURRENCE-ID;TZID=America/Los_Angeles:20270111T144500
DTSTART;TZID=America/Los_Angeles:20270111T160000
DTEND;TZID=America/Los_Angeles:20270111T170000
SUMMARY:Bio lecture (moved)
END:VEVENT`), from, to, TZ)
    // Jan 4, 6, 11 (moved), 18, 20 — Jan 13 skipped
    expect(rows).toHaveLength(5)
    expect(rows.map((r) => r.starts_at.slice(0, 10))).toEqual(['2027-01-04', '2027-01-06', '2027-01-12', '2027-01-18', '2027-01-20'])
    const moved = rows[2]
    expect(moved).toMatchObject({ title: 'Bio lecture (moved)', starts_at: '2027-01-12T00:00:00.000Z' })
    expect(new Set(rows.map((r) => r.id)).size).toBe(5)
    expect(rows[0].starts_at).toBe('2027-01-04T22:45:00.000Z')
  })
  it('handles a TZID with no VTIMEZONE block and floating times', () => {
    const rows = parseIcs(ICAL, ics(`BEGIN:VEVENT
UID:n1
DTSTART;TZID=America/New_York:20261222T090000
DTEND;TZID=America/New_York:20261222T100000
SUMMARY:East coast call
END:VEVENT
BEGIN:VEVENT
UID:n2
DTSTART:20261223T090000
DTEND:20261223T100000
SUMMARY:Floating
END:VEVENT`), from, to, TZ)
    expect(rows[0].starts_at).toBe('2026-12-22T14:00:00.000Z')
    expect(rows[1].starts_at).toBe('2026-12-23T17:00:00.000Z')
  })
  it('stops an endless repeat at the window', () => {
    const rows = parseIcs(ICAL, ics(`BEGIN:VEVENT
UID:daily
DTSTART:20200101T170000Z
DTEND:20200101T173000Z
RRULE:FREQ=DAILY
SUMMARY:Walk dog
END:VEVENT`), from, to, TZ)
    expect(rows.length).toBe(48)
  })
  it('rejects something that is not a calendar', () => {
    expect(() => parseIcs(ICAL, '<html>Not found</html>', from, to, TZ)).toThrow()
  })
})
