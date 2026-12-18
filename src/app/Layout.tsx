import clsx from 'clsx'
import { Ban, Briefcase, CalendarDays, CalendarPlus, CheckSquare, Dog, HandHelping, Home, ListPlus, Palmtree, Plus, Sparkles, ScanText, Timer } from 'lucide-react'
import { useState } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router'
import { useHH } from './household'
import { IconTile, Sheet } from '../components/ui'
import { TaskFormSheet } from '../components/tasks'
import { BlockSheet, EventSheet } from '../components/calendar'
import { PottyButtons } from '../components/dog'
import { BreakSheet } from '../components/breaks'

const TABS = [
  { to: '/', label: 'Home', icon: Home, end: true },
  { to: '/calendar', label: 'Calendar', icon: CalendarDays },
  null,
  { to: '/dog', label: 'Dog', icon: Dog },
  { to: '/tasks', label: 'Tasks', icon: CheckSquare },
] as const

type SheetKind = null | 'menu' | 'task' | 'help' | 'block' | 'event' | 'potty' | 'break'

export default function Layout() {
  const { pets, me } = useHH()
  const pet = pets[0]
  const [sheet, setSheet] = useState<SheetKind>(null)
  const close = () => setSheet(null)
  const nav = useNavigate()
  // an open chat uses the bottom of the screen for typing
  const hideNav = /^\/chat\/./.test(useLocation().pathname)

  return (
    <div className="mx-auto min-h-dvh max-w-md">
      <main className={clsx('safe-top px-5', hideNav ? 'pb-4' : 'pb-32')}>
        <Outlet />
      </main>

      {/* floating tab bar */}
      {!hideNav && <nav className="safe-bottom fixed inset-x-0 bottom-0 z-40 px-4 pb-3" aria-label="Main">
        <div className="glass mx-auto flex h-[68px] max-w-sm items-center justify-around rounded-full px-2 shadow-[0_8px_30px_rgb(0_0_0/0.08)]">
          {TABS.map((t, i) => t === null ? (
            <button key={i} onClick={() => setSheet('menu')} aria-label="Add"
              className="-mt-1 flex h-14 w-14 items-center justify-center rounded-full bg-accent text-accent-fg shadow-lg transition active:scale-90">
              <Plus className="h-6 w-6" strokeWidth={2.4} />
            </button>
          ) : (
            <NavLink key={t.to} to={t.to} end={'end' in t ? t.end : undefined} className={({ isActive }) => clsx(
              'flex h-14 w-14 flex-col items-center justify-center gap-1 rounded-full text-[10.5px] font-medium transition',
              isActive ? 'text-ink' : 'text-muted')}>
              {({ isActive }) => (<><t.icon className="h-[22px] w-[22px]" strokeWidth={isActive ? 2.3 : 1.8} />{t.label}</>)}
            </NavLink>
          ))}
        </div>
      </nav>}

      <Sheet open={sheet === 'menu'} onClose={close} title="Add">
        <div className="grid grid-cols-3 gap-2.5">
          <IconTile icon={<ListPlus />} label="New task" onClick={() => setSheet('task')} />
          <IconTile icon={<Sparkles />} label="Ask AI" sub="Type, photo, voice" onClick={() => { close(); nav('/ai') }} />
          <IconTile icon={<Timer />} label="Focus" sub="Timer or stopwatch" onClick={() => { close(); nav('/focus') }} />
          <IconTile icon={<ScanText />} label="Import my day" sub="Photo or text" onClick={() => { close(); nav('/ai?import=1') }} />
          <IconTile icon={<HandHelping />} label="Ask for help" onClick={() => setSheet('help')} />
          {pet && <IconTile icon={<Dog />} label="Potty break" onClick={() => setSheet('potty')} />}
          <IconTile icon={<CalendarPlus />} label="Event" onClick={() => setSheet('event')} />
          <IconTile icon={<Briefcase />} label="Work schedule" sub="Every week" onClick={() => { close(); nav('/schedule') }} />
          <IconTile icon={<Ban />} label="Time off" sub="One time" onClick={() => setSheet('block')} />
          {me?.kind === 'adult' && <IconTile icon={<Palmtree />} label="Break / day off" sub="School holidays" onClick={() => setSheet('break')} />}
        </div>
      </Sheet>
      <TaskFormSheet open={sheet === 'task'} onClose={close} />
      <TaskFormSheet open={sheet === 'help'} onClose={close} initial={{ mode: 'request' }} />
      <BlockSheet open={sheet === 'block'} onClose={close} />
      <EventSheet open={sheet === 'event'} onClose={close} />
      <BreakSheet open={sheet === 'break'} onClose={close} />
      {pet && (
        <Sheet open={sheet === 'potty'} onClose={close} title={`${pet.name} went outside`}>
          <p className="mb-4 text-sm text-muted">Tap what happened. The next reminder counts from now.</p>
          <PottyButtons pet={pet} big onDone={close} />
        </Sheet>
      )}
    </div>
  )
}
