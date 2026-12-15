import clsx from 'clsx'
import { Bell, CalendarDays, CheckSquare, Dog, Home, MessageCircle, Settings, Sparkles } from 'lucide-react'
import { NavLink, Outlet, useNavigate } from 'react-router'
import { useHH } from './household'
import { useNotifications } from '../lib/queries'

const NAV = [
  { to: '/', label: 'Home', icon: Home, end: true },
  { to: '/calendar', label: 'Calendar', icon: CalendarDays },
  { to: '/tasks', label: 'Tasks', icon: CheckSquare },
  { to: '/dog', label: 'Dog', icon: Dog },
  { to: '/ai', label: 'Ask AI', icon: Sparkles },
  { to: '/chat', label: 'Chat', icon: MessageCircle },
  { to: '/settings', label: 'Settings', icon: Settings },
]

export default function Layout() {
  const { household, me } = useHH()
  const nav = useNavigate()
  const { data: notes } = useNotifications(me?.id)
  const unread = (notes ?? []).filter((n) => !n.read_at).length

  return (
    <div className="mx-auto flex min-h-dvh max-w-6xl">
      {/* desktop side nav */}
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col gap-1 border-r border-stone-200/70 px-3 py-5 md:flex dark:border-stone-800">
        <div className="mb-4 flex items-center gap-2 px-3">
          <img src="/icon.svg" alt="" className="h-8 w-8" />
          <div className="min-w-0">
            <div className="font-extrabold leading-tight">Homebase</div>
            <div className="muted truncate text-xs">{household.name}</div>
          </div>
        </div>
        {NAV.map(({ to, label, icon: Icon, end }) => (
          <NavLink key={to} to={to} end={end} className={({ isActive }) => clsx(
            'flex min-h-11 items-center gap-3 rounded-xl px-3 font-semibold',
            isActive ? 'bg-brand-100 text-brand-700 dark:bg-brand-700/20 dark:text-brand-200' : 'text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800')}>
            <Icon className="h-5 w-5" />{label}
          </NavLink>
        ))}
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="safe-top sticky top-0 z-30 flex items-center justify-between bg-cream/85 px-4 py-2 backdrop-blur md:bg-transparent dark:bg-stone-950/85">
          <div className="flex items-center gap-2 md:invisible">
            <img src="/icon.svg" alt="" className="h-7 w-7" />
            <span className="font-extrabold">Homebase</span>
          </div>
          <div className="flex items-center gap-2">
            {household.is_demo && <span className="rounded-full bg-violet-100 px-2 py-0.5 text-xs font-bold text-violet-800">DEMO DATA</span>}
            <button onClick={() => nav('/notifications')} aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`}
              className="relative rounded-full p-2.5 hover:bg-stone-200/60 dark:hover:bg-stone-800">
              <Bell className="h-5 w-5" />
              {unread > 0 && <span className="absolute right-1 top-1 min-w-4 rounded-full bg-red-500 px-1 text-center text-[10px] font-bold leading-4 text-white">{unread > 9 ? '9+' : unread}</span>}
            </button>
          </div>
        </header>
        <main className="flex-1 px-4 pb-28 md:pb-10">
          <Outlet />
        </main>
      </div>

      {/* mobile bottom nav */}
      <nav className="safe-bottom fixed inset-x-0 bottom-0 z-40 border-t border-stone-200/70 bg-cream/95 backdrop-blur md:hidden dark:border-stone-800 dark:bg-stone-950/95">
        <div className="mx-auto grid max-w-lg grid-cols-7">
          {NAV.map(({ to, label, icon: Icon, end }) => (
            <NavLink key={to} to={to} end={end} className={({ isActive }) => clsx(
              'flex min-h-14 flex-col items-center justify-center gap-0.5 text-[10.5px] font-semibold',
              isActive ? 'text-brand-600 dark:text-brand-400' : 'text-stone-500 dark:text-stone-400')}>
              <Icon className="h-[22px] w-[22px]" />{label}
            </NavLink>
          ))}
        </div>
      </nav>
    </div>
  )
}
