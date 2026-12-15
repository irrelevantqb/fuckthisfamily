import clsx from 'clsx'
import { format } from 'date-fns'
import { AlertTriangle, Ban, Bell, CalendarPlus, CheckCircle2, ChevronRight, Dog as DogIcon, HandHelping, MessageCircle, PartyPopper, Plus, Sparkles } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useHH, useNow } from '../app/household'
import { Avatar, Badge, Button, Card, Chip, Empty, SectionTitle, Sheet } from '../components/ui'
import { TaskCard, TaskFormSheet } from '../components/tasks'
import { BlockSheet, EventSheet } from '../components/calendar'
import { PottyButtons, PottyStatusLine } from '../components/dog'
import { useAvailableNow, useBusy, useEvents, useNotifications, useOpenRequests, usePetStatus, useTasks } from '../lib/queries'
import { dayBounds, fmtTime, fmtWhen, nowIn } from '../lib/time'
import type { Task } from '../lib/types'

type Filter = { kind: 'all' } | { kind: 'member'; id: string } | { kind: 'dog' } | { kind: 'unassigned' } | { kind: 'overdue' }

const OPEN = ['unassigned', 'requested', 'accepted', 'in_progress', 'declined', 'overdue']

export default function HomePage() {
  const { hid, tz, me, members, pets, memberById } = useHH()
  const nav = useNavigate()
  const now = useNow(60000)
  const today = nowIn(tz)
  const { from, to } = dayBounds(today, tz)
  const [filter, setFilter] = useState<Filter>({ kind: 'all' })
  const [sheet, setSheet] = useState<null | 'task' | 'help' | 'block' | 'event' | 'potty' | 'actions'>(null)

  const tasksQ = useTasks(hid)
  const requestsQ = useOpenRequests(hid)
  const eventsQ = useEvents(hid, from, to)
  const busyQ = useBusy(hid, from, to)
  const availQ = useAvailableNow(hid)
  const notesQ = useNotifications(me?.id)
  const pet = pets[0]
  const petQ = usePetStatus(pet?.id)

  const tasks = tasksQ.data ?? []
  const requests = requestsQ.data ?? []
  const myRequests = requests.filter((r) => r.requested_member_id === me?.id)
  const reqByTask = new Map(requests.map((r) => [r.task_id, r]))

  const matches = (t: Task) => {
    if (filter.kind === 'member') return t.assignee_member_id === filter.id || t.related_member_id === filter.id
    if (filter.kind === 'dog') return t.kind === 'dog_potty' || t.kind === 'dog_care' || !!t.related_pet_id
    if (filter.kind === 'unassigned') return !t.assignee_member_id && OPEN.includes(t.status)
    if (filter.kind === 'overdue') return t.status === 'overdue'
    return true
  }
  const todayTasks = tasks.filter((t) => t.due_at && t.due_at >= from && t.due_at < to && t.status !== 'cancelled').filter(matches)
  const overdue = tasks.filter((t) => t.status === 'overdue').filter(matches)
  const needsSomeone = tasks.filter((t) => !t.assignee_member_id && ['unassigned', 'declined', 'requested'].includes(t.status)).filter(matches)
  const pickups = tasks.filter((t) => (t.kind === 'pickup' || t.kind === 'dropoff') && t.due_at && t.due_at >= from && t.due_at < new Date(+new Date(to) + 86400000).toISOString() && OPEN.includes(t.status))
  const recentlyDone = tasks.filter((t) => t.status === 'completed' && t.completed_at).sort((a, b) => (b.completed_at! > a.completed_at! ? 1 : -1)).slice(0, 4)
  const unreadImportant = (notesQ.data ?? []).filter((n) => !n.read_at).slice(0, 3)

  // Timeline: tasks, visible events and schedule/busy blocks for today
  const timeline = useMemo(() => {
    type Item = { id: string; at: string; end?: string; title: string; who?: string; kind: 'task' | 'event' | 'busy'; link?: string; sub?: string }
    const items: Item[] = []
    const visibleEventIds = new Set((eventsQ.data ?? []).map((e) => e.id))
    for (const e of eventsQ.data ?? []) {
      if (filter.kind === 'member' && e.owner_member_id !== filter.id && e.related_member_id !== filter.id) continue
      if (filter.kind === 'dog' || filter.kind === 'unassigned' || filter.kind === 'overdue') continue
      items.push({ id: e.id, at: e.starts_at, end: e.ends_at, title: e.title, who: e.related_member_id ?? e.owner_member_id ?? undefined, kind: 'event', sub: e.all_day ? 'All day' : undefined })
    }
    for (const b of busyQ.data ?? []) {
      if (b.source === 'task' || (b.source === 'event' && visibleEventIds.has(b.source_id))) continue
      if (filter.kind === 'member' && b.member_id !== filter.id) continue
      if (filter.kind === 'dog' || filter.kind === 'unassigned' || filter.kind === 'overdue') continue
      items.push({ id: b.source + b.source_id + b.starts_at, at: b.starts_at, end: b.ends_at, title: b.title, who: b.member_id, kind: 'busy', sub: b.state })
    }
    for (const t of todayTasks) items.push({ id: t.id, at: t.due_at!, title: t.title, who: t.assignee_member_id ?? undefined, kind: 'task', link: `/tasks/${t.id}`, sub: t.assignee_member_id ? undefined : 'Needs someone' })
    return items.sort((a, b) => (a.at > b.at ? 1 : -1))
  }, [eventsQ.data, busyQ.data, todayTasks, filter])

  const greeting = today.getHours() < 12 ? 'Good morning' : today.getHours() < 18 ? 'Good afternoon' : 'Good evening'
  const problems = overdue.length + needsSomeone.length + (petQ.data?.is_overdue ? 1 : 0)
  const available = (availQ.data ?? []).filter((s) => s.state === 'available')
  const unavailable = (availQ.data ?? []).filter((s) => s.state !== 'available')

  return (
    <div className="pb-6">
      <div className="pt-2">
        <p className="muted text-sm font-semibold">{format(today, 'EEEE, MMMM d')}</p>
        <h1 className="text-[28px] font-extrabold leading-tight tracking-tight">{greeting}{me ? `, ${me.display_name.replace(/\s*\(.*\)/, '')}` : ''}</h1>
      </div>

      {/* household status */}
      <Card className={clsx('mt-3', problems ? 'bg-amber-50 ring-amber-200 dark:bg-amber-900/20 dark:ring-amber-800' : 'bg-emerald-50 ring-emerald-200 dark:bg-emerald-900/20 dark:ring-emerald-800')}>
        <div className="flex items-start gap-3">
          {problems ? <AlertTriangle className="mt-0.5 h-6 w-6 text-amber-600" /> : <PartyPopper className="mt-0.5 h-6 w-6 text-emerald-600" />}
          <div className="text-[15px]">
            {problems === 0 ? <b>Everything today is covered.</b> : <b>{problems} thing{problems === 1 ? '' : 's'} need{problems === 1 ? 's' : ''} attention</b>}
            <p className="muted text-sm">
              {[
                todayTasks.length && `${todayTasks.length} task${todayTasks.length === 1 ? '' : 's'} today`,
                needsSomeone.length && `${needsSomeone.length} without an owner`,
                overdue.length && `${overdue.length} overdue`,
                myRequests.length && `${myRequests.length} request${myRequests.length === 1 ? '' : 's'} waiting for you`,
                petQ.data?.is_overdue && `${pet?.name} needs to go out`,
              ].filter(Boolean).join(' · ') || 'Nothing scheduled yet — add something below.'}
            </p>
          </div>
        </div>
      </Card>

      {/* quick actions */}
      <div className="-mx-4 mt-4 flex gap-2 overflow-x-auto px-4 pb-1">
        <QuickAction icon={<Plus />} label="Task" onClick={() => setSheet('task')} primary />
        <QuickAction icon={<HandHelping />} label="Ask for help" onClick={() => setSheet('help')} />
        {pet && <QuickAction icon={<DogIcon />} label="Potty break" onClick={() => setSheet('potty')} />}
        <QuickAction icon={<Ban />} label="Block time" onClick={() => setSheet('block')} />
        <QuickAction icon={<CalendarPlus />} label="Event" onClick={() => setSheet('event')} />
        <QuickAction icon={<Sparkles />} label="Ask AI" onClick={() => nav('/ai')} />
        <QuickAction icon={<MessageCircle />} label="Chat" onClick={() => nav('/chat')} />
      </div>

      {/* filters */}
      <div className="-mx-4 mt-3 flex gap-2 overflow-x-auto px-4 pb-1">
        <Chip active={filter.kind === 'all'} onClick={() => setFilter({ kind: 'all' })}>Everyone</Chip>
        {members.map((m) => <Chip key={m.id} color={m.color} active={filter.kind === 'member' && filter.id === m.id} onClick={() => setFilter({ kind: 'member', id: m.id })}>{m.display_name}</Chip>)}
        {pet && <Chip active={filter.kind === 'dog'} onClick={() => setFilter({ kind: 'dog' })}>🐾 {pet.name}</Chip>}
        <Chip active={filter.kind === 'unassigned'} onClick={() => setFilter({ kind: 'unassigned' })}>Unassigned</Chip>
        <Chip active={filter.kind === 'overdue'} onClick={() => setFilter({ kind: 'overdue' })}>Overdue</Chip>
      </div>

      {myRequests.length > 0 && (
        <>
          <SectionTitle>Waiting for your answer</SectionTitle>
          <div className="space-y-2">
            {myRequests.map((r) => { const t = tasks.find((x) => x.id === r.task_id); return t ? <TaskCard key={r.id} task={t} request={r} /> : null })}
          </div>
        </>
      )}

      {(overdue.length > 0 || needsSomeone.length > 0) && (
        <>
          <SectionTitle action={<Link to="/tasks" className="text-sm font-semibold text-brand-600">All tasks</Link>}>Needs attention</SectionTitle>
          <div className="space-y-2">
            {[...overdue, ...needsSomeone.filter((t) => t.status !== 'overdue')].slice(0, 6).map((t) => <TaskCard key={t.id} task={t} request={reqByTask.get(t.id)} />)}
          </div>
        </>
      )}

      {(filter.kind === 'all' || filter.kind === 'dog') && pet && (
        <>
          <SectionTitle action={<Link to="/dog" className="text-sm font-semibold text-brand-600">Dog care</Link>}>{pet.name}</SectionTitle>
          <Card className={clsx(petQ.data?.is_overdue && 'ring-2 ring-red-300')}>
            <PottyStatusLine status={petQ.data} pet={pet} />
            <div className="mt-3"><PottyButtons pet={pet} /></div>
          </Card>
        </>
      )}

      <SectionTitle action={<button onClick={() => nav('/calendar')} className="text-sm font-semibold text-brand-600">Calendar</button>}>Today</SectionTitle>
      {timeline.length === 0 ? (
        <Empty title="Nothing on today’s schedule" action={<Button variant="soft" onClick={() => setSheet('event')}>Add an event</Button>}>Add events, school schedules or tasks and they’ll show up here.</Empty>
      ) : (
        <div className="card divide-y divide-stone-100 p-0 dark:divide-stone-800">
          {timeline.map((i) => {
            const m = memberById(i.who)
            const past = (i.end ?? i.at) < now.toISOString()
            const row = (
              <div className={clsx('flex min-h-14 items-center gap-3 px-4 py-2.5', past && 'opacity-55')}>
                <div className="w-16 shrink-0 text-sm font-semibold tabular-nums">{i.sub === 'All day' ? 'All day' : fmtTime(i.at, tz)}</div>
                <span className="h-9 w-1 shrink-0 rounded-full" style={{ background: m?.color ?? '#D6D3D1' }} />
                <div className="min-w-0 flex-1">
                  <div className={clsx('truncate font-semibold', i.kind === 'busy' && 'font-medium text-stone-600 dark:text-stone-300')}>{i.title}</div>
                  <div className="muted truncate text-xs">
                    {m?.display_name ?? (i.kind === 'event' ? 'Family' : '')}
                    {i.end && i.kind !== 'task' && ` · until ${fmtTime(i.end, tz)}`}
                    {i.kind === 'busy' && ` · ${i.sub}`}
                  </div>
                </div>
                {i.kind === 'task' && (i.sub ? <Badge tone="amber">Needs someone</Badge> : <ChevronRight className="h-4 w-4 text-stone-400" />)}
              </div>
            )
            return i.link ? <Link key={i.id} to={i.link} className="block">{row}</Link> : <div key={i.id}>{row}</div>
          })}
        </div>
      )}

      <SectionTitle>Right now</SectionTitle>
      <Card>
        <div className="mb-2 text-sm font-semibold">Free for the next hour</div>
        <div className="flex flex-wrap gap-2">
          {available.length === 0 && <span className="muted text-sm">Nobody is marked free right now.</span>}
          {available.map((s) => <span key={s.member_id} className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 py-1 pl-1 pr-3 text-sm font-semibold text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-200"><Avatar member={s} size={24} />{s.display_name}</span>)}
        </div>
        {unavailable.length > 0 && (
          <div className="muted mt-3 space-y-1 text-sm">
            {unavailable.map((s) => <div key={s.member_id} className="flex items-center gap-2"><Avatar member={s} size={20} /><b className="text-stone-700 dark:text-stone-200">{s.display_name}</b> {s.state === 'assigned_elsewhere' ? 'on a task' : s.state}{s.reasons[0] ? ` — ${s.reasons[0]}` : ''}</div>)}
          </div>
        )}
        <p className="muted mt-2 text-xs">Based on calendars and blocked time — not a promise they can help.</p>
      </Card>

      {pickups.length > 0 && (
        <>
          <SectionTitle>Upcoming pickups</SectionTitle>
          <div className="space-y-2">{pickups.map((t) => <TaskCard key={t.id} task={t} compact request={reqByTask.get(t.id)} />)}</div>
        </>
      )}

      {unreadImportant.length > 0 && (
        <>
          <SectionTitle action={<Link to="/notifications" className="text-sm font-semibold text-brand-600">See all</Link>}>Messages for you</SectionTitle>
          <div className="space-y-2">
            {unreadImportant.map((n) => (
              <Card key={n.id} onClick={() => nav(n.url ?? '/notifications')} className="flex items-start gap-3">
                <Bell className="mt-0.5 h-5 w-5 text-brand-500" />
                <div className="min-w-0"><div className="font-semibold">{n.title}</div>{n.body && <div className="muted whitespace-pre-line text-sm">{n.body}</div>}</div>
              </Card>
            ))}
          </div>
        </>
      )}

      {recentlyDone.length > 0 && (
        <>
          <SectionTitle>Recently done</SectionTitle>
          <div className="card divide-y divide-stone-100 p-0 dark:divide-stone-800">
            {recentlyDone.map((t) => {
              const who = memberById(t.completed_by_member_id)
              return (
                <Link key={t.id} to={`/tasks/${t.id}`} className="flex items-center gap-3 px-4 py-3">
                  <CheckCircle2 className="h-5 w-5 text-emerald-500" />
                  <div className="min-w-0 flex-1"><div className="truncate font-medium">{t.title}</div><div className="muted text-xs">{who?.display_name ?? 'Someone'} · {fmtWhen(t.completed_at, tz)}</div></div>
                </Link>
              )
            })}
          </div>
        </>
      )}

      <TaskFormSheet open={sheet === 'task'} onClose={() => setSheet(null)} />
      <TaskFormSheet open={sheet === 'help'} onClose={() => setSheet(null)} initial={{ mode: 'request' }} />
      <BlockSheet open={sheet === 'block'} onClose={() => setSheet(null)} />
      <EventSheet open={sheet === 'event'} onClose={() => setSheet(null)} />
      {pet && (
        <Sheet open={sheet === 'potty'} onClose={() => setSheet(null)} title={`${pet.name} went outside`}>
          <p className="muted mb-3 text-sm">Tap what happened. The next reminder is calculated from now.</p>
          <PottyButtons pet={pet} big onDone={() => setSheet(null)} />
        </Sheet>
      )}
    </div>
  )
}

function QuickAction({ icon, label, onClick, primary }: { icon: React.ReactNode; label: string; onClick: () => void; primary?: boolean }) {
  return (
    <button onClick={onClick} className={clsx('flex min-h-[72px] min-w-[84px] shrink-0 flex-col items-center justify-center gap-1 rounded-2xl px-3 text-xs font-semibold shadow-sm ring-1 transition active:scale-95 [&_svg]:h-5 [&_svg]:w-5',
      primary ? 'bg-brand-500 text-white ring-brand-500' : 'bg-white text-stone-700 ring-stone-200 dark:bg-stone-900 dark:text-stone-200 dark:ring-stone-800')}>
      {icon}{label}
    </button>
  )
}
