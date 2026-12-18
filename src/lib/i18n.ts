// A small translation layer: English text is the key, Vietnamese comes from VI.
// The language is read once when the app starts (it's cached on the phone), so text built
// at module load is translated too; changing it reloads the app.
import { setDefaultOptions } from 'date-fns'
import { vi as viLocale } from 'date-fns/locale'
import { VI } from './vi'

export type Lang = 'en' | 'vi'
const KEY = 'homebase:lang'

function initial(): Lang {
  try { return localStorage.getItem(KEY) === 'vi' ? 'vi' : 'en' } catch { return 'en' }
}
let lang: Lang = initial()
if (lang === 'vi') setDefaultOptions({ locale: viLocale })
if (typeof document !== 'undefined') document.documentElement.lang = lang

export const getLang = () => lang

/** Remember a language on this phone. Reloads the app when it changes. */
export function applyLang(next: Lang | null | undefined) {
  const l: Lang = next === 'vi' ? 'vi' : 'en'
  if (l === lang) return
  localStorage.setItem(KEY, l)
  location.reload()
}

/** Translate a piece of UI text; {name} placeholders are filled from vars. Unknown text stays English. */
export function tr(s: string, vars?: Record<string, string | number | null | undefined>): string {
  let out = lang === 'vi' ? VI[s] ?? s : s
  if (vars) out = out.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k] ?? "") : m))
  return out
}

/** "1 task" / "3 tasks" in English, "3 việc" in Vietnamese (no plurals). */
export function plural(n: number, one: string, many: string): string {
  return tr(n === 1 ? one : many, { n })
}
