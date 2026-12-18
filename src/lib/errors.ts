import { toast } from 'sonner'
import { tr } from './i18n'

type PgError = { message?: string; code?: string; details?: string; hint?: string }

export function errorMessage(e: unknown): string {
  if (!e) return tr("Something went wrong.")
  if (typeof e === 'string') return e
  const err = e as PgError
  if (err.code === 'P0409') return tr("Someone else just changed this. We loaded the latest version — please try again.")
  if (err.code === '42501' && err.message) return err.message.charAt(0).toUpperCase() + err.message.slice(1)
  if (err.message?.includes('Failed to fetch')) return tr("You seem to be offline. Nothing was saved — try again when connected.")
  if (err.message) return err.message.charAt(0).toUpperCase() + err.message.slice(1)
  return tr("Something went wrong.")
}

export function isConflict(e: unknown) {
  return (e as PgError)?.code === 'P0409'
}

export function showError(e: unknown) {
  toast.error(errorMessage(e))
}

/** Throws the Supabase error so callers never report success for a failed write. */
export function must<T>(res: { data: T; error: unknown }): T {
  if (res.error) throw res.error
  return res.data
}
