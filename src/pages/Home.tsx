import clsx from 'clsx'
import { format } from '../lib/dates'
import { Bell, Briefcase, ChevronRight, MessageCircle, Sparkles, Timer } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { useHH, useNow } from '../app/household'
import { Avatar, Badge, Button, Empty, IconButton, List, SectionTitle, Segmented, Sheet } from '../components/ui'
import { TaskCard } from '../components/tasks'
import { PottyButtons } from '../components/dog'
import { AskPopup } from '../components/requests'
import { RoutineAttentionCard } from '../components/attention'
import { ChatRow, useChatUnread } from './Chat'
import { nextShift, shiftTimes } from '../lib/schedule'
import { useBusy, useChats, useFocus, useEvents, useNotifications, useSchedules, useOpenRequests, usePetStatus, useSeries, useSeriesRequests, useTasks } from '../lib/queries'
import { collapseSeries } from '../lib/recurrence'
import { routineLabel } from '../components/routines'
import { Repeat } from 'lucide-react'
import { countdown } from '../lib/potty'
import { dayBounds, fmtTime, inTz, nowIn, relative } from '../lib/time'
import { inScope, SCOPE_OPTIONS, useScope, type ScopeItem } from '../lib/scope'
import { tr } from '../lib/i18n'

const isSameDayTz = (iso: string, tz: string) => format(inTz(iso, tz), 'yyyy-MM-dd') === format(nowIn(tz), 'yyyy-MM-dd')

const OPEN = ['unassigned', 'requested', 'accepted', 'in_progress', 'declined', 'overdue']

export default function HomePage() {
  const { hid, tz, me, pets, memberById, household } = useHH()
  const now = useNow(30000)
  const today = nowIn(tz)
  const { from, to } = dayBounds(today, tz)
  const [potty, setPotty] = useState(false)

  const tasks = useTasks(hid).data ?? []
  const requests = useOpenRequests(hid).data ?? []
  const series = useSeries(hid).data ?? []
  const seriesReqs = useSeriesRequests(hid).data ?? []
  const events = useEvents(hid, from, to).data
  const busy = useBusy(hid, from, to).data
  const notes = useNotifications(me?.id).data ?? []
  const pet = pets[0]
  const st = usePetStatus(pet?.id).data

  const unread = notes.filter((n) => !n.read_at).length
  const chatUnread = useChatUnread()
  const chats = useChats(hid)
  const sched = useSchedules(hid).data
  const focus = useFocus(hid, me?.id).data
  const myFocus = focus?.open.find((f) => f.member_id === me?.id)
  const othersFocus = (focus?.open ?? []).filter((f) => f.member_id !== me?.id)
  const shift = me && sched ? nextShift(sched.schedules, sched.exceptions, me.id, tz, now) : null
  const myRequests = requests.filter((r) => r.requested_member_id === me?.id)
  const reqByTask = new Map(requests.map((r) => [r.task_id, r]))
  const overdue = tasks.filter((t) => t.status === 'overdue')
  const pendingSeries = new Set(series.filter((x) => x.owner_status === 'pending').map((x) => x.id))
  const needsSomeone = collapseSeries(tasks.filter((t) => !t.assignee_member_id && ['unassigned', 'declined', 'requested'].includes(t.status)
    && !(t.series_id && pendingSeries.has(t.series_id))))
  const helpWanted = me?.user_id ? tasks.filter((t) => t.help_wanted && t.assignee_member_id !== me.id && OPEN.includes(t.status)) : []
  const myRoutineAsks = seriesReqs.filter((r) => r.requested_member_id === me?.id)
    .map((r) => ({ r, s: series.find((x) => x.id === r.series_id) })).filter((x) => !!x.s)
  const todayTasks = tasks.filter((t) => t.due_at && t.due_at >= from && t.due_at < to && OPEN.concat('completed').includes(t.status))

  const needsYou = [
    ...myRequests.map((r) => tasks.find((t) => t.id === r.task_id)).filter((t) => !!t),
    ...helpWanted, ...overdue, ...needsSomeone,
  ].filter((t, i, a) => a.findIndex((x) => x.id === t.id) === i)

  const timeline = useMemo(() => {
    type Item = { id: string; at: string; end?: string; title: string; who?: string; link?: string; open?: boolean; allDay?: boolean; s: ScopeItem }
    const items: Item[] = []
    const visible = new Set((events ?? []).map((e) => e.id))
    for (const e of events ?? []) items.push({ id: e.id, at: e.starts_at, end: e.ends_at, title: e.title, who: e.related_member_id ?? e.owner_member_id ?? undefined, allDay: e.all_day, s: { kind: 'event', ownerId: e.owner_member_id, relatedId: e.related_member_id } })
    for (const b of busy ?? []) {
      if (b.source === 'task' || (b.source === 'event' && visible.has(b.source_id))) continue
      items.push({ id: b.source + b.source_id + b.starts_at, at: b.starts_at, end: b.ends_at, title: b.title, who: b.member_id, s: { kind: b.source === 'schedule' ? 'schedule' : b.source === 'block' ? 'block' : 'busy', memberId: b.member_id } })
    }
    for (const t of todayTasks) items.push({ id: t.id, at: t.due_at!, title: t.title, who: t.assignee_member_id ?? undefined, link: `/tasks/${t.id}`, open: !t.assignee_member_id, s: { kind: 'task', memberId: t.assignee_member_id, routine: !!(t.series_id || t.recurrence) } })
    return items.sort((a, b) => (a.at > b.at ? 1 : -1))
  }, [events, busy, todayTasks])
  const [scope, setScope] = useScope('homebase:home-view')
  const upcoming = timeline.filter((i) => (i.end ?? i.at) >= now.toISOString() && inScope(i.s, scope, me?.id)).slice(0, 5)

  const problems = needsYou.length + myRoutineAsks.length + (st?.is_overdue ? 1 : 0)
  const firstName = me?.display_name.replace(/\s*\(.*\)/, '').split(' ')[0]
  const c = countdown(st?.next_reminder_at ?? null, now)

  return (
    <div>
      {/* header */}
      <div className="flex items-center justify-between pb-2 pt-4">
        <div className="min-w-0">
          <p className="text-[15px] text-muted">{format(today, 'EEEE, MMM d')}</p>
          <h1 className="font-display truncate text-[36px] font-normal leading-tight">{tr("Hi,")} <em>{firstName}</em></h1>
        </div>
        <div className="flex items-center gap-2">
          <IconButton to="/chat" label={`${tr("Chat")}${chatUnread ? `, ${chatUnread} unread` : ''}`}>
            <MessageCircle />{chatUnread > 0 && <span className="absolute -right-0.5 -top-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-danger px-1 text-[11px] font-bold text-white ring-2 ring-canvas">{chatUnread > 9 ? '9+' : chatUnread}</span>}
          </IconButton>
          <IconButton to="/notifications" label={`${tr("Notifications")}${unread ? `, ${unread} unread` : ''}`}>
            <Bell />{unread > 0 && <span className="absolute right-2.5 top-2.5 h-2 w-2 rounded-full bg-danger ring-2 ring-canvas" />}
          </IconButton>
          <Link to="/settings" aria-label={tr("Settings")}><Avatar member={me} size={44} /></Link>
        </div>
      </div>
      {household.is_demo && <Badge tone="violet" className="mb-1">{tr("Demo data")}</Badge>}

      {/* hero */}
      <div className="hero mt-4 rounded-[28px] p-6 text-accent-fg">
        <p className="text-sm opacity-75">{tr("Today")}</p>
        <p className="font-display mt-1 text-[28px] leading-tight">
          {problems === 0 ? tr("Everything’s covered") : tr(problems === 1 ? '{n} thing needs you' : '{n} things need you', { n: problems })}
        </p>
        <p className="mt-2 text-sm opacity-75">
          {todayTasks.length === 0 && timeline.length === 0 ? tr("Nothing scheduled yet. Tap + to add something.")
            : tr(todayTasks.length === 1 ? '{n} task · {c} on the calendar' : '{n} tasks · {c} on the calendar', { n: todayTasks.length, c: timeline.length - todayTasks.length })}
        </p>
      </div>

      {myFocus ? (
        <Link to="/focus" className="card mt-3 flex items-center gap-3 !py-4" data-testid="home-focus">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg"><Timer className="h-5 w-5" /></span>
          <span className="min-w-0 flex-1">
            <span className="block font-semibold">{tr("Focusing")}{myFocus.label ? ` · ${myFocus.label}` : ''}</span>
            <span className="block text-sm text-muted">{myFocus.paused_at ? tr("Paused") : myFocus.planned_end ? tr("until {tz}", { tz: fmtTime(myFocus.planned_end, tz) }) : tr("since {tz}", { tz: fmtTime(myFocus.started_at, tz) })} {tr("· notifications held")}</span>
          </span>
          <ChevronRight className="h-5 w-5 text-muted" />
        </Link>
      ) : (
        <Link to="/focus" className="glass mt-3 flex items-center gap-3 rounded-full px-4 py-2.5 text-[15px] text-muted">
          <Timer className="h-4.5 w-4.5 text-accent" />{tr("Start a focus session")}
        </Link>
      )}
      {othersFocus.length > 0 && (
        <div className="mt-2 space-y-1 px-2 text-sm text-muted" data-testid="others-focus">
          {othersFocus.map((f) => (
            <p key={f.id} className="flex items-center gap-2"><Avatar member={memberById(f.member_id)} size={20} />
              <span><b className="font-semibold text-ink">{memberById(f.member_id)?.display_name ?? tr("Someone")}</b> {tr("· Focusing")}{f.planned_end && !f.paused_at ? tr(" until {tz}", { tz: fmtTime(f.planned_end, tz) }) : ''}</span></p>
          ))}
        </div>
      )}

      {shift && (
        <Link to="/schedule" className="glass mt-3 flex items-center gap-3 rounded-[22px] px-4 py-3">
          <Briefcase className="h-5 w-5 shrink-0" />
          <span className="min-w-0 flex-1 truncate text-[15px]">
            <span className="font-semibold">{shift.now ? `At ${shift.schedule.title.toLowerCase()}` : tr("Next: {schedule}", { schedule: shift.schedule.title })}</span>
            <span className="text-muted"> · {shift.now ? tr("until {tz}", { tz: fmtTime(shift.end, tz) }) : `${isSameDayTz(shift.start, tz) ? 'today' : format(inTz(shift.start, tz), 'EEE')} ${shiftTimes(shift.schedule)}`}</span>
          </span>
          <ChevronRight className="h-4 w-4 text-muted" />
        </Link>
      )}

      <AskPopup />
      {(needsYou.length > 0 || myRoutineAsks.length > 0) && (
        <>
          <SectionTitle action={needsYou.length > 3 && <Link to="/tasks">{tr("See all")}</Link>}>{tr("Needs you")}</SectionTitle>
          <div className="space-y-2.5">
            {myRoutineAsks.map(({ r, s: x }) => (
              <Link key={r.id} to={`/routines/${x!.id}`} className="glass flex items-center gap-3.5 rounded-[24px] p-3.5 pr-4">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg"><Repeat className="h-5 w-5" /></span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{x!.title}</span>
                  <span className="block truncate text-[13px] text-muted">{memberById(r.requested_by_member_id)?.display_name ?? tr("Someone")} {tr("asked you to be responsible ·")} {routineLabel(x!)}</span>
                </span>
                <ChevronRight className="h-4 w-4 text-muted" />
              </Link>
            ))}
            {needsYou.slice(0, 3).map((t) => <TaskCard key={t.id} task={t} request={reqByTask.get(t.id)} />)}
          </div>
        </>
      )}

      <RoutineAttentionCard />

      {pet && (
        <>
          <SectionTitle action={<Link to="/dog">{tr("Details")}</Link>}>{pet.name}</SectionTitle>
          <div className={clsx('card flex items-center gap-4', st?.is_overdue && 'ring-2 ring-danger/50')}>
            <div className="min-w-0 flex-1">
              <p className="text-sm text-muted">{c.overdue ? tr("Potty break") : tr("Next potty in")}</p>
              <p className={clsx('text-[24px] font-semibold leading-tight tracking-tight tabular-nums', c.overdue && 'text-danger')}>
                {st?.next_reminder_at ? c.label : tr("No breaks yet")}
              </p>
              {st?.last_success_at && <p className="text-[13px] text-muted">{tr("Last went")} {relative(st.last_success_at, now)}</p>}
            </div>
            <Button onClick={() => setPotty(true)}>{tr("Log potty")}</Button>
          </div>
        </>
      )}

      <Link to="/ai" className="glass mt-6 flex items-center gap-3 rounded-full py-2.5 pl-3 pr-4 active:scale-[.99]">
        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-accent text-accent-fg"><Sparkles className="h-4 w-4" /></span>
        <span className="flex-1 text-[15px] text-muted">{tr("Ask AI — “what’s happening tomorrow?”")}</span>
      </Link>

      <SectionTitle action={<Link to="/calendar">{tr("Calendar")}</Link>}>{tr("Coming up")}</SectionTitle>
      <div className="mb-3" data-testid="home-scope"><Segmented value={scope} onChange={setScope} options={SCOPE_OPTIONS} /></div>
      {upcoming.length === 0 ? (
        <div className="card"><Empty title={scope === 'mine' ? tr("Nothing else on your schedule today") : scope === 'family' ? tr("No more family plans or routines today") : tr("Nothing else today")}>{tr("Tap + to add a task or event.")}</Empty></div>
      ) : (
        <List>
          {upcoming.map((i) => {
            const m = memberById(i.who)
            const row = (
              <div className="flex min-h-16 items-center gap-3 px-4 py-3">
                <span className="h-10 w-1 shrink-0 rounded-full" style={{ background: m?.color ?? 'var(--line-strong)' }} />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{i.title}</div>
                  <div className="truncate text-sm text-muted">
                    {i.allDay ? tr("All day") : fmtTime(i.at, tz)}{m ? ` · ${m.display_name}` : i.open ? ` · ${tr('needs someone')}` : ''}
                  </div>
                </div>
                {i.link && <ChevronRight className="h-4 w-4 text-muted" />}
              </div>
            )
            return i.link ? <Link key={i.id} to={i.link} className="block active:bg-soft">{row}</Link> : <div key={i.id}>{row}</div>
          })}
        </List>
      )}

      <SectionTitle action={<Link to="/chat" className="inline-flex items-center gap-1.5">{chatUnread > 0 && <span className="h-2 w-2 rounded-full bg-danger" />}{tr("See all")}</Link>}>{tr("Chat")}</SectionTitle>
      {(chats.data ?? []).length === 0 ? (
        <div className="card"><Empty title={tr("No chats yet")}>{tr("Invite family from Settings → Family to chat here.")}</Empty></div>
      ) : (
        <List>{(chats.data ?? []).slice(0, 3).map((c) => <ChatRow key={c.thread_id} c={c} dot />)}</List>
      )}

      {pet && (
        <Sheet open={potty} onClose={() => setPotty(false)} title={tr("{pet} went outside", { pet: pet.name })}>
          <p className="mb-4 text-sm text-muted">{tr("Tap what happened. The next reminder counts from now.")}</p>
          <PottyButtons pet={pet} big onDone={() => setPotty(false)} />
        </Sheet>
      )}
    </div>
  )
}
