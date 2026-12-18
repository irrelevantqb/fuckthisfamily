import { useState } from 'react'

/** Which slice of the family's day to show: everything, just my own schedule, or family things + routines. */
export type Scope = 'all' | 'mine' | 'family'
export const SCOPE_OPTIONS: { value: Scope; label: string }[] = [
  { value: 'all', label: 'All' }, { value: 'mine', label: 'My schedule' }, { value: 'family', label: 'Family & routines' },
]

/** A remembered (per phone) scope choice. */
export function useScope(key: string): [Scope, (s: Scope) => void] {
  const [v, setV] = useState<Scope>(() => {
    const s = localStorage.getItem(key)
    return s === 'mine' || s === 'family' ? s : 'all'
  })
  return [v, (s: Scope) => { setV(s); localStorage.setItem(key, s) }]
}

export type ScopeItem = {
  kind: 'event' | 'task' | 'schedule' | 'block' | 'busy'
  memberId?: string | null
  routine?: boolean
  ownerId?: string | null
  relatedId?: string | null
}

/** Part of my personal schedule: my weekly schedule and busy times, events that are just mine
 *  (including ones from Apple or Google), and my one-off tasks. Routines and family things are not. */
export function isPersonal(i: ScopeItem, meId: string | undefined): boolean {
  if (!meId) return false
  switch (i.kind) {
    case 'schedule': case 'block': return i.memberId === meId
    case 'event': return i.ownerId === meId && (!i.relatedId || i.relatedId === meId)
    case 'task': return !i.routine && i.memberId === meId
    default: return false
  }
}

export function inScope(i: ScopeItem, scope: Scope, meId: string | undefined): boolean {
  if (scope === 'all') return true
  return scope === 'mine' ? isPersonal(i, meId) : !isPersonal(i, meId)
}
