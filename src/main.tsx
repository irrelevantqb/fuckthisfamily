import { SW_URL } from './lib/supabase'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
import App from './app/App'
import { HouseholdProvider } from './app/household'
import { ThemedToaster } from './components/ui'
import '@fontsource-variable/fraunces/opsz.css'
import '@fontsource-variable/fraunces/opsz-italic.css'
import '@fontsource-variable/bricolage-grotesque/wght.css'
import './index.css'

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 15000, retry: 1, refetchOnWindowFocus: true } },
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <HouseholdProvider>
          <App />
        </HouseholdProvider>
      </BrowserRouter>
      <ThemedToaster />
    </QueryClientProvider>
  </StrictMode>,
)

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(SW_URL).catch((e) => console.warn('Service worker registration failed', e))
  })
}

// An installed app can sit in the background for days on the old version. When it comes back
// after a couple of minutes away, check whether a newer version is out and reload into it.
if (import.meta.env.PROD) {
  let hiddenAt = 0
  const current = () => document.querySelector<HTMLScriptElement>('script[type=module][src*="/assets/index-"]')?.getAttribute('src')
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return }
    if (!hiddenAt || Date.now() - hiddenAt < 2 * 60000) return
    try {
      const html = await (await fetch('/', { cache: 'no-store' })).text()
      const latest = html.match(/\/assets\/index-[^"']+\.js/)?.[0]
      const mine = current()
      if (latest && mine && !mine.endsWith(latest)) location.reload()
    } catch { /* offline: keep going on this version */ }
  })
}
