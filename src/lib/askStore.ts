import { useSyncExternalStore } from 'react'

/**
 * Ask AI conversation, kept outside the screen so it survives leaving the page (and, via
 * localStorage, closing the app). A reply that arrives after you've left still lands here.
 */
type Listener = () => void
const MAX_TURNS = 40
const cache = new Map<string, unknown[]>()
const listeners = new Set<Listener>()

/** Photos and voice notes sent this session, kept in memory only so Redo can resend them. */
export const askMedia = new Map<number, { mime: string; data: string }>()

const storageKey = (key: string) => `homebase:ask:${key}`

function load<T>(key: string): T[] {
  if (cache.has(key)) return cache.get(key) as T[]
  let v: T[] = []
  try {
    const raw = localStorage.getItem(storageKey(key))
    // a question that was still waiting when the app closed can't finish now
    if (raw) v = (JSON.parse(raw) as (T & { pending?: boolean; error?: string })[])
      .map((t) => t.pending ? { ...t, pending: false, error: 'This was interrupted. Tap Redo to ask again.' } : t)
  } catch { /* corrupt or blocked storage: start fresh */ }
  cache.set(key, v)
  return v
}

export function setAskTurns<T>(key: string, fn: (prev: T[]) => T[]) {
  const next = fn(load<T>(key)).slice(-MAX_TURNS)
  cache.set(key, next)
  try {
    if (next.length) localStorage.setItem(storageKey(key), JSON.stringify(next))
    else localStorage.removeItem(storageKey(key))
  } catch { /* storage full: still kept for this session */ }
  listeners.forEach((l) => l())
}

export function useAskTurns<T>(key: string): T[] {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => { listeners.delete(l) } },
    () => load<T>(key),
  )
}
