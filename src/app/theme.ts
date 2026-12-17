import { useEffect, useState } from 'react'

export type ThemePref = 'system' | 'light' | 'dark'
const KEY = 'homebase.theme'
const media = () => window.matchMedia('(prefers-color-scheme: dark)')

function apply(pref: ThemePref) {
  const dark = pref === 'dark' || (pref === 'system' && media().matches)
  document.documentElement.classList.toggle('dark', dark)
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute('content', dark ? '#0A0F1A' : '#EEF3FD'))
}

export function getTheme(): ThemePref {
  const v = localStorage.getItem(KEY)
  return v === 'light' || v === 'dark' ? v : 'system'
}

/** Call once at the app root: keeps the page in sync with the system setting. */
export function useThemeSync() {
  useEffect(() => {
    apply(getTheme())
    const m = media()
    const onChange = () => getTheme() === 'system' && apply('system')
    m.addEventListener('change', onChange)
    return () => m.removeEventListener('change', onChange)
  }, [])
}

export function useTheme(): [ThemePref, (t: ThemePref) => void] {
  const [pref, setPref] = useState<ThemePref>(getTheme)
  return [pref, (t) => { localStorage.setItem(KEY, t); setPref(t); apply(t) }]
}
