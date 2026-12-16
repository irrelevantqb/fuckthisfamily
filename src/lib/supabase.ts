import { createClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const key = (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? import.meta.env.VITE_SUPABASE_ANON_KEY) as string | undefined

export const configError = !url || !key
  ? 'Homebase is missing its Supabase settings (VITE_SUPABASE_URL / VITE_SUPABASE_PUBLISHABLE_KEY).'
  : null

// Only the public (publishable) key is ever shipped to the browser. Row Level Security
// in the database decides what each signed-in person can see.
export const supabase = createClient(url ?? 'http://localhost', key ?? 'missing', {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  realtime: { params: { eventsPerSecond: 10 } },
})

export const VAPID_PUBLIC_KEY = import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined
export const IS_DEMO_BUILD = import.meta.env.MODE !== 'production'

/** Service worker URL. It carries the public API address and publishable key so the worker can
 *  send a notification's "I'm done" tap without opening the app (both are public values). */
export const SW_URL = url && key
  ? `/sw.js?api=${encodeURIComponent(url)}&key=${encodeURIComponent(key)}`
  : '/sw.js'

/** Edge Functions address (VITE_FUNCTIONS_URL overrides it for local testing). */
export const FUNCTIONS_URL = (import.meta.env.VITE_FUNCTIONS_URL as string | undefined) ?? `${url}/functions/v1`

/** Call one of our Edge Functions as the signed-in person. Throws with the function's message on failure. */
export async function callFunction<T = unknown>(name: string, body: Record<string, unknown>): Promise<T> {
  const { data } = await supabase.auth.getSession()
  const r = await fetch(`${FUNCTIONS_URL}/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: key ?? '', ...(data.session ? { Authorization: `Bearer ${data.session.access_token}` } : {}) },
    body: JSON.stringify(body),
  })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error((j as { error?: string }).error ?? `Something went wrong (${r.status}).`)
  return j as T
}
