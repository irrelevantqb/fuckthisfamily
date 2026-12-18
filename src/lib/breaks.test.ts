import { describe, expect, it } from 'vitest'
import { breakSummary, namesPerson, peopleLabel, routinesFor, schedulesFor } from './breaks'
import type { RecurringSchedule, TaskSeries } from './types'

const nm = { id: 'nm', display_name: 'Nhat-Minh' }, ta = { id: 'ta', display_name: 'Tam-An' }, loc = { id: 'l', display_name: 'Thiên Lộc' }, hue = { id: 'h', display_name: 'Hue' }
describe('namesPerson', () => {
  it('matches full names and initials', () => {
    expect(namesPerson('Take NM to school', nm)).toBe(true)
    expect(namesPerson('Pick Up Nhat-Minh From Choir', nm)).toBe(true)
    expect(namesPerson('Take Tam An to School', ta)).toBe(true)
    expect(namesPerson('Take TA to Bà Ngoại', ta)).toBe(true)
    expect(namesPerson('Drive Thien Loc home', loc)).toBe(true)
    expect(namesPerson('Pick up QK from the bus', nm)).toBe(false)
    expect(namesPerson('Take NMX to school', nm)).toBe(false)
    expect(namesPerson('Watch hue of sunset', hue)).toBe(true) // one-word names match as a word
    expect(namesPerson('Hues', hue)).toBe(false)
    expect(namesPerson('take ta to school', ta)).toBe(false) // initials only in capitals
  })
})
describe('routinesFor / schedulesFor', () => {
  it('picks linked or named routines, active only', () => {
    const s = [
      { id: 'a', title: 'Take NM to school', active: true, related_member_id: null },
      { id: 'b', title: 'Choir', active: true, related_member_id: 'nm' },
      { id: 'c', title: 'Pick up NM', active: false, related_member_id: null },
      { id: 'd', title: 'Take QK to the bus', active: true, related_member_id: null },
    ] as TaskSeries[]
    expect(routinesFor(nm, s)).toEqual(['a', 'b'])
  })
  it('picks weekly schedules active during the dates', () => {
    const s = [
      { id: '1', member_id: 'nm', state: 'unavailable', effective_from: '2026-01-01', effective_to: null },
      { id: '2', member_id: 'nm', state: 'unavailable', effective_from: '2027-02-01', effective_to: null },
      { id: '3', member_id: 'nm', state: 'available', effective_from: '2026-01-01', effective_to: null },
      { id: '4', member_id: 'ta', state: 'busy', effective_from: '2026-01-01', effective_to: null },
      { id: '5', member_id: 'nm', state: 'busy', effective_from: '2026-01-01', effective_to: '2026-12-21' },
    ] as RecurringSchedule[]
    expect(schedulesFor(nm, s, '2026-12-21', '2027-01-01')).toEqual(['1'])
  })
})
describe('labels', () => {
  it('summary', () => {
    expect(peopleLabel(['A', 'B', 'C'])).toBe('A, B & C')
    const name = (id: string) => ({ nm: 'Nhat-Minh', qk: 'Quoc-Khang' } as Record<string, string>)[id]
    expect(breakSummary({ member_ids: ['nm', 'qk'], series_ids: ['x', 'y'], schedule_ids: ['s'] }, name)).toBe('Nhat-Minh & Quoc-Khang off · 2 routines off')
    expect(breakSummary({ series_ids: ['x'] }, name)).toBe('1 routine off')
  })
})
