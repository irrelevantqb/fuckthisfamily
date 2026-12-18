import { describe, expect, it } from 'vitest'
import { inScope, involves, isPersonal } from './scope'

const ME = 'me', NM = 'nm'
describe('isPersonal', () => {
  it('my weekly schedule, busy times, own events and one-off tasks are mine', () => {
    expect(isPersonal({ kind: 'schedule', memberId: ME }, ME)).toBe(true)
    expect(isPersonal({ kind: 'block', memberId: ME }, ME)).toBe(true)
    expect(isPersonal({ kind: 'event', ownerId: ME }, ME)).toBe(true)
    expect(isPersonal({ kind: 'task', memberId: ME }, ME)).toBe(true)
  })
  it('routines, family events, events about someone else, and other people are not', () => {
    expect(isPersonal({ kind: 'task', memberId: ME, routine: true }, ME)).toBe(false)
    expect(isPersonal({ kind: 'event', ownerId: null }, ME)).toBe(false)
    expect(isPersonal({ kind: 'event', ownerId: ME, relatedId: NM }, ME)).toBe(false)
    expect(isPersonal({ kind: 'schedule', memberId: NM }, ME)).toBe(false)
    expect(isPersonal({ kind: 'busy', memberId: ME }, ME)).toBe(false)
  })
  it('scopes split everything in two', () => {
    const items = [{ kind: 'schedule' as const, memberId: ME }, { kind: 'task' as const, memberId: ME, routine: true }]
    expect(items.filter((i) => inScope(i, 'mine', ME))).toHaveLength(1)
    expect(items.filter((i) => inScope(i, 'family', ME))).toHaveLength(1)
    expect(items.filter((i) => inScope(i, 'all', ME))).toHaveLength(2)
  })
  it('Family & routines leaves out other people\'s schedules and busy times', () => {
    expect(inScope({ kind: 'schedule', memberId: NM }, 'family', ME)).toBe(false)
    expect(inScope({ kind: 'busy', memberId: NM }, 'family', ME)).toBe(false)
    expect(inScope({ kind: 'event', ownerId: NM }, 'family', ME)).toBe(true)
  })
  it('involves: owner, assignee or the person it is about', () => {
    expect(involves({ kind: 'event', ownerId: ME, relatedId: NM }, NM)).toBe(true)
    expect(involves({ kind: 'task', memberId: ME }, NM)).toBe(false)
  })
})
