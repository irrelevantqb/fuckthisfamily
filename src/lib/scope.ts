import { useState } from 'react'
import { tr } from './i18n'

/** Which slice of the family's day to show: everything, just my own schedule, or family things + routines. */
export type Scope = 'all' | 'mine' | 'family'
export const SCOPE_OPTIONS: { value: Scope; label: string }[] = [
  { value: 'all', label: tr("All") }, { value: 'mine', label: tr("My schedule") }, { value: 'family', label: tr("Family & routines") },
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

/** Family & routines leaves out everyone's weekly schedules and busy times, so it stays about shared plans. */
export function inScope(i: ScopeItem, scope: Scope, meId: string | undefined): boolean {
  if (scope === 'all') return true
  if (scope === 'mine') return isPersonal(i, meId)
  return i.kind !== 'schedule' && i.kind !== 'block' && i.kind !== 'busy' && !isPersonal(i, meId)
}

/** Involves this person: theirs, assigned to them, or about them. */
export function involves(i: ScopeItem, memberId: string): boolean {
  return i.memberId === memberId || i.ownerId === memberId || i.relatedId === memberId
}
