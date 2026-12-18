import clsx from 'clsx'
import { addDays, addMonths, isSameDay, isSameMonth, startOfWeek } from 'date-fns'
import { format } from '../lib/dates'
import { CalendarPlus, ChevronLeft, ChevronRight, ChevronsDownUp, ChevronsUpDown, Lock, Palmtree, Plus, Repeat } from 'lucide-react'
import { Fragment, useMemo, useState } from 'react'
import { Link } from 'react-router'
import { useHH } from '../app/household'
import { Avatar, Badge, Button, Chip, Empty, IconButton, List, PageHeader, Segmented } from '../components/ui'
import { BlockSheet, EventSheet, ScheduleSheet } from '../components/calendar'
import { useBlocks, useBreaks, useBusy, useEvents, useTasks } from '../lib/queries'
import { DAY_NAMES, dayBounds, fmtTime, inTz, localToIso, nowIn, timeLabel } from '../lib/time'
import type { AvailabilityBlock, CalendarEvent, RecurringSchedule, RoutineBreak } from '../lib/types'
import { breakSummary } from '../lib/breaks'
import { BreakSheet } from '../components/breaks'
import { LunarSheet, useLunarAnniversaries, useLunarDisplay, useTetDisplay, type LunarAnniversary } from '../components/lunar'
import { lunarHolidays, lunarLabel, lunarShort, lunarYearly, toLunar } from '../lib/lunar'
import { canManage } from './Schedule'
import { repeatLabel, upcomingOccurrences } from '../lib/recurrence'
import { minRange, weekLoads } from '../lib/schedule'
import { inScope, involves, SCOPE_OPTIONS, useScope } from '../lib/scope'
import { tr } from '../lib/i18n'

type Item = { key: string; start: string; end?: string; title: string; memberId?: string | null; kind: 'event' | 'task' | 'schedule' | 'block' | 'busy'; event?: CalendarEvent; taskId?: string; state?: string; allDay?: boolean; status?: string; repeat?: string | null; upcoming?: boolean; routine?: boolean; blockId?: string }

export default function CalendarPage() {
  const { hid, tz, me, members, memberById, isAdmin } = useHH()
  const [tab, setTab] = useState<'agenda' | 'availability'>('agenda')
  // whose things are drawn on the calendar: 'everyone', or a member (default: me). Remembered on this phone.
  const [whoPick, setWhoPick] = useState(() => localStorage.getItem('homebase:cal-who') ?? 'me')
  const memberFilter = whoPick === 'everyone' ? null : whoPick === 'me' ? me?.id ?? null : members.some((m) => m.id === whoPick) ? whoPick : me?.id ?? null
  const setMemberFilter = (id: string | null) => { const v = id === null ? 'everyone' : id === me?.id ? 'me' : id; setWhoPick(v); localStorage.setItem('homebase:cal-who', v) }
  const [day, setDay] = useState(() => nowIn(tz))
  const [breakSheet, setBreakSheet] = useState<RoutineBreak | null>(null)
  const [lunarSheet, setLunarSheet] = useState<LunarAnniversary | null>(null)
  const [showLunar, setShowLunar] = useLunarDisplay()
  const [showTet, setShowTet] = useTetDisplay()
  const lunarList = useLunarAnniversaries(hid).data
  const yr = day.getFullYear()
  /** giỗ by solar date, for the years around the one shown */
  const gioByDate = useMemo(() => {
    const m = new Map<string, LunarAnniversary[]>()
    for (const a of lunarList ?? []) for (const y of [yr - 1, yr, yr + 1]) for (const d of lunarYearly(a.lunar_day, a.lunar_month, y)) m.set(d, [...(m.get(d) ?? []), a])
    return m
  }, [lunarList, yr])
  const lunarMark = (d: Date) => {
    const k = format(d, 'yyyy-MM-dd'), l = toLunar(k)
    const hol = showTet && lunarHolidays(k, l).length > 0
    return { l, hol, show: showLunar || hol, text: showLunar ? lunarShort(l) : '🏮', special: gioByDate.has(k) || hol }
  }
  const [sheet, setSheet] = useState<null | { kind: 'event'; event?: CalendarEvent | null } | { kind: 'block'; block?: AvailabilityBlock | null } | { kind: 'schedule'; schedule?: RecurringSchedule | null; memberId?: string }>(null)

  // week strip, or the whole month (remembered on this phone)
  const [month, setMonthState] = useState(() => localStorage.getItem('homebase:calendar-month') === '1')
  const setMonth = (v: boolean) => { setMonthState(v); localStorage.setItem('homebase:calendar-month', v ? '1' : '0') }
  const weekStart = startOfWeek(day, { weekStartsOn: 0 })
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i))
  // built with addDays so the days stay in the family's time zone
  const first = addDays(day, 1 - day.getDate())
  const last = addDays(addMonths(first, 1), -1)
  const gridStart = addDays(first, -first.getDay())
  const weeks = Math.ceil((first.getDay() + last.getDate()) / 7)
  const gridDays = Array.from({ length: weeks * 7 }, (_, i) => addDays(gridStart, i))
  const range = month
    ? { from: dayBounds(gridStart, tz).from, to: dayBounds(gridDays[gridDays.length - 1], tz).to }
    : { from: dayBounds(weekStart, tz).from, to: dayBounds(addDays(weekStart, 6), tz).to }
  const eventsQ = useEvents(hid, range.from, range.to)
  const busyQ = useBusy(hid, range.from, range.to)
  const tasksQ = useTasks(hid)
  const breaksQ = useBreaks(hid)
  const breaks = useMemo(() => breaksQ.data ?? [], [breaksQ.data])
  const blocksQ = useBlocks(hid)

  const focus = memberFilter
  // All / My schedule / Family & routines: for both the calendar and the day list (remembered on this phone)
  const [scope, setScope] = useScope('homebase:cal-view')
  const meId = me?.id
  const sc = (i: Item) => inScope({ kind: i.kind, memberId: i.memberId, routine: i.routine, ownerId: i.event?.owner_member_id, relatedId: i.event?.related_member_id }, scope, meId)

  const allItems = useMemo(() => {
    const out: Item[] = []
    const visible = new Set((eventsQ.data ?? []).map((e) => e.id))
    for (const e of eventsQ.data ?? []) out.push({ key: 'e' + e.id, start: e.starts_at, end: e.ends_at, title: e.title, memberId: e.related_member_id ?? e.owner_member_id, kind: 'event', event: e, allDay: e.all_day })
    for (const b of busyQ.data ?? []) {
      if (b.source === 'task') continue
      if (b.source === 'event') { if (visible.has(b.source_id)) continue; out.push({ key: 'p' + b.source_id, start: b.starts_at, end: b.ends_at, title: b.title, memberId: b.member_id, kind: 'busy', state: 'busy' }); continue }
      out.push({ key: b.source + b.source_id + b.starts_at, start: b.starts_at, end: b.ends_at, title: b.title, memberId: b.member_id, kind: b.source === 'schedule' ? 'schedule' : 'block', state: b.state, blockId: b.source === 'block' ? b.source_id : undefined })
    }
    for (const t of tasksQ.data ?? []) {
      if (!t.due_at || t.status === 'cancelled' || t.due_at < range.from || t.due_at >= range.to) continue
      out.push({ key: 't' + t.id, start: t.due_at, end: new Date(+new Date(t.due_at) + t.duration_min * 60000).toISOString(), title: t.title, memberId: t.assignee_member_id ?? t.related_member_id, kind: 'task', taskId: t.id, status: t.status, repeat: repeatLabel(t.recurrence), routine: !!(t.series_id || t.recurrence) })
    }
    for (const o of upcomingOccurrences(tasksQ.data ?? [], range.from, range.to, tz, breaks)) {
      out.push({ key: 'u' + o.key, start: o.at, end: new Date(+new Date(o.at) + o.task.duration_min * 60000).toISOString(), title: o.task.title, memberId: o.task.assignee_member_id ?? o.task.related_member_id, kind: 'task', taskId: o.task.id, repeat: repeatLabel(o.task.recurrence), upcoming: true, routine: true })
    }
    return out.sort((a, b) => (!!a.allDay === !!b.allDay ? (a.start > b.start ? 1 : -1) : a.allDay ? -1 : 1))
  }, [eventsQ.data, busyQ.data, tasksQ.data, range.from, range.to, tz, breaks])
  // the list under the calendar shows everyone's things for the day you tap
  // the list under the calendar: in All, a picked person shows only what involves them
  const items = useMemo(() => allItems.filter((i) => sc(i) && (scope !== 'all' || !focus
    || involves({ kind: i.kind, memberId: i.memberId, ownerId: i.event?.owner_member_id, relatedId: i.event?.related_member_id }, focus))),
  [allItems, scope, meId, focus]) // eslint-disable-line react-hooks/exhaustive-deps

  // what's drawn ON the calendar (month names, week dots): the picked person's things (default me) plus
  // family-wide events, and no routines unless turned on. Tap a day to see everyone's things in the list.
  const [showRoutines, setShowRoutinesState] = useState(() => localStorage.getItem('homebase:cal-routines') === '1')
  const setShowRoutines = (v: boolean) => { setShowRoutinesState(v); localStorage.setItem('homebase:cal-routines', v ? '1' : '0') }
  const [showTasks, setShowTasksState] = useState(() => localStorage.getItem('homebase:cal-tasks') !== '0')
  const setShowTasks = (v: boolean) => { setShowTasksState(v); localStorage.setItem('homebase:cal-tasks', v ? '1' : '0') }
  const gridItems = useMemo(() => allItems.filter((i) => {
    if (scope === 'mine') return sc(i) && (i.kind !== 'task' || showTasks)
    if (scope === 'family') return sc(i) && (i.kind === 'event' || i.kind === 'task') && (i.kind !== 'task' || i.routine || showTasks)
    if (i.routine && !showRoutines) return false
    if (i.kind === 'task' && !i.routine && !showTasks) return false
    if (!focus) return i.kind === 'event' || i.kind === 'task'
    if (i.kind === 'event') return (!i.event?.owner_member_id && !i.event?.related_member_id) || i.event?.owner_member_id === focus || i.event?.related_member_id === focus
    if (i.kind === 'task' || i.kind === 'block') return i.memberId === focus          // one-time busy times too (practice, time off)
    if (i.kind === 'schedule') return showRoutines && i.memberId === focus             // weekly schedule shows with routines
    return false
  }), [allItems, showRoutines, showTasks, focus, scope, meId]) // eslint-disable-line react-hooks/exhaustive-deps

  // conflicts: same member, overlapping, at least one is a task or event
  const conflicts = useMemo(() => {
    const c = new Set<string>()
    const byMember = new Map<string, Item[]>()
    for (const i of items) if (i.memberId && !i.allDay && !i.upcoming) byMember.set(i.memberId, [...(byMember.get(i.memberId) ?? []), i])
    for (const list of byMember.values()) for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) {
      const x = list[a], y = list[b]
      if ((x.kind === 'task' || x.kind === 'event' || y.kind === 'task' || y.kind === 'event') && x.start < (y.end ?? y.start) && y.start < (x.end ?? x.start) && x.state !== 'available' && y.state !== 'available') { c.add(x.key); c.add(y.key) }
    }
    return c
  }, [items])

  const gridToggles = (
    <div className="mb-2 flex justify-center gap-2" role="group" aria-label={tr("What the calendar shows")}>
      <button aria-pressed={showTasks} onClick={() => setShowTasks(!showTasks)}
        className={clsx('rounded-full px-3 py-1 text-[13px] font-medium ring-1 ring-line', showTasks ? 'bg-accent text-accent-fg ring-accent' : 'text-muted')}>{tr("Tasks")}</button>
      {scope === 'all' && <button aria-pressed={showRoutines} onClick={() => setShowRoutines(!showRoutines)}
        className={clsx('rounded-full px-3 py-1 text-[13px] font-medium ring-1 ring-line', showRoutines ? 'bg-accent text-accent-fg ring-accent' : 'text-muted')}>{tr("Routines")}</button>}
    </div>
  )

  const dayItems = items.filter((i) => isSameDay(inTz(i.start, tz), day) || (i.allDay && i.end && inTz(i.start, tz) <= day && inTz(i.end, tz) >= day))

  const lunarToggles = <>
    <button onClick={() => setShowLunar(!showLunar)} aria-pressed={showLunar} data-testid="lunar-toggle"
      className={clsx('rounded-full px-2.5 py-1 text-sm font-medium', showLunar ? 'bg-soft text-ink' : 'text-muted hover:bg-soft')}>{tr("Âm lịch")}</button>
    <button onClick={() => setShowTet(!showTet)} aria-pressed={showTet} data-testid="tet-toggle" aria-label={tr("Show Tết and lunar holidays")}
      className={clsx('rounded-full px-2.5 py-1 text-sm font-medium', showTet ? 'bg-red-500/10 text-red-600' : 'text-muted hover:bg-soft')}>🏮 Tết</button>
  </>
  return (
    <div>
      <PageHeader title={tr("Calendar")} subtitle={format(day, 'MMMM yyyy')} action={<IconButton label={tr("Add event")} onClick={() => setSheet({ kind: 'event' })}><Plus /></IconButton>} />
      <div className="mb-4"><Segmented value={tab} onChange={setTab} options={[{ value: 'agenda', label: tr("Schedule") }, { value: 'availability', label: tr("Availability") }]} /></div>

      {tab === 'agenda' ? (
        <>
          <div className="mb-3" data-testid="cal-scope"><Segmented value={scope} onChange={setScope} options={SCOPE_OPTIONS} /></div>
          {month ? (
            <div className="card mb-4 !px-2 !py-3" data-testid="month-view">
              <div className="mb-1 flex items-center justify-between px-1">
                <button aria-label={tr("Previous month")} onClick={() => setDay(addMonths(addDays(day, 1 - day.getDate()), -1))} className="rounded-full p-2 hover:bg-soft"><ChevronLeft className="h-5 w-5" /></button>
                <span className="font-display text-[22px]">{format(day, 'MMMM')} <span className="text-muted">{format(day, 'yyyy')}</span></span>
                <button aria-label={tr("Next month")} onClick={() => setDay(addMonths(addDays(day, 1 - day.getDate()), 1))} className="rounded-full p-2 hover:bg-soft"><ChevronRight className="h-5 w-5" /></button>
              </div>
              <div className="mb-2 flex justify-center gap-1">
                <button onClick={() => setDay(nowIn(tz))} className="rounded-full px-3 py-1 text-sm font-medium hover:bg-soft">{tr("Today")}</button>
                <button onClick={() => setMonth(false)} className="inline-flex items-center gap-1 rounded-full px-3 py-1 text-sm font-medium text-accent hover:bg-soft" aria-label={tr("Show one week")}><ChevronsDownUp className="h-4 w-4" />{tr("Week")}</button>
                {lunarToggles}
              </div>
              {gridToggles}
              <div className="grid grid-cols-7 text-center text-[11px] font-medium text-muted">
                {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d, k) => <span key={k} className="pb-1">{d}</span>)}
              </div>
              <div className="grid grid-cols-7 border-t border-line">
                {gridDays.map((d) => {
                  const list = gridItems.filter((i) => (isSameDay(inTz(i.start, tz), d) || (i.allDay && i.end && inTz(i.start, tz) <= d && inTz(i.end, tz) > d)))
                  const sel = isSameDay(d, day), today = isSameDay(d, nowIn(tz)), inMonth = isSameMonth(d, day)
                  const off = breaks.some((b) => format(d, 'yyyy-MM-dd') >= b.starts_on && format(d, 'yyyy-MM-dd') <= b.ends_on)
                  return (
                    <button key={d.toISOString()} onClick={() => setDay(d)} aria-label={format(d, 'EEEE, MMMM d')} aria-pressed={sel}
                      className={clsx('flex min-h-[86px] min-w-0 flex-col items-stretch gap-0.5 border-b border-line px-0.5 pb-1 pt-1 text-left', !inMonth && 'opacity-40', sel && 'bg-soft')}>
                      <span className={clsx('mx-auto flex h-7 w-7 items-center justify-center rounded-full text-[15px] font-semibold tabular-nums',
                        today ? 'bg-accent text-accent-fg' : sel ? 'ring-2 ring-accent' : '', off && !today && 'text-muted')}>{format(d, 'd')}</span>
                      {(() => { const lm = lunarMark(d); return lm.show && <span data-testid="lunar-cell" className={clsx('-mt-0.5 text-center text-[9.5px] leading-none tabular-nums', lm.special ? 'font-semibold text-red-500' : 'text-muted')}>{lm.text}</span> })()}
                      {list.slice(0, 3).map((i) => {
                        const c = memberById(i.memberId)?.color ?? 'var(--accent)'
                        return (
                          <span key={i.key} className="truncate rounded-[6px] px-1 py-px text-[10.5px] font-medium leading-tight"
                            style={{ background: `color-mix(in srgb, ${c} 18%, transparent)`, color: `color-mix(in srgb, ${c} 75%, var(--ink))` }}>{i.title}</span>
                        )
                      })}
                      {list.length > 3 && <span className="px-1 text-[10px] text-muted">+{list.length - 3} {tr("more")}</span>}
                    </button>
                  )
                })}
              </div>
            </div>
          ) : (
          <div className="card mb-4 p-3">
            <div className="mb-2 flex items-center justify-between">
              <button aria-label={tr("Previous week")} onClick={() => setDay(addDays(day, -7))} className="rounded-full p-2 hover:bg-soft"><ChevronLeft className="h-5 w-5" /></button>
              <div className="flex items-center gap-1">
                <button onClick={() => setDay(nowIn(tz))} className="rounded-full px-3 py-1 text-sm font-medium hover:bg-soft">{tr("Today")}</button>
                <button onClick={() => setMonth(true)} className="inline-flex items-center gap-1 rounded-full px-3 py-1 text-sm font-medium text-accent hover:bg-soft" aria-label={tr("Show the whole month")}><ChevronsUpDown className="h-4 w-4" />{tr("Month")}</button>
                {lunarToggles}
              </div>
              <button aria-label={tr("Next week")} onClick={() => setDay(addDays(day, 7))} className="rounded-full p-2 hover:bg-soft"><ChevronRight className="h-5 w-5" /></button>
            </div>
            {gridToggles}
              <div className="grid grid-cols-7 gap-1">
              {days.map((d) => {
                const count = gridItems.filter((i) => isSameDay(inTz(i.start, tz), d)).length
                const sel = isSameDay(d, day), today = isSameDay(d, nowIn(tz))
                return (
                  <button key={d.toISOString()} onClick={() => setDay(d)} className={clsx('flex min-h-[68px] flex-col items-center justify-center gap-1 rounded-full transition', sel ? 'bg-accent text-accent-fg' : 'hover:bg-soft')}>
                    <span className={clsx('text-[11px] font-medium', !sel && 'text-muted')}>{format(d, 'EEEEE')}</span>
                    <span className={clsx('text-[17px] font-semibold', today && !sel && 'underline decoration-2 underline-offset-4')}>{format(d, 'd')}</span>
                    {(() => { const lm = lunarMark(d); return lm.show && <span className={clsx('-mt-1 text-[10px] leading-none tabular-nums', lm.special ? 'font-semibold' : 'opacity-60', lm.special && !sel && 'text-red-500')}>{lm.text}</span> })()}
                    <span className={clsx('flex h-1 gap-0.5', breaks.some((b) => format(d, 'yyyy-MM-dd') >= b.starts_on && format(d, 'yyyy-MM-dd') <= b.ends_on) && 'opacity-40')}>{Array.from({ length: Math.min(count, 3) }).map((_, i) => <span key={i} className={clsx('h-1 w-1 rounded-full', sel ? 'bg-accent-fg' : 'bg-accent')} />)}</span>
                  </button>
                )
              })}
            </div>
          </div>

          )}

          {scope === 'all' && <div className="no-scrollbar -mx-5 mb-4 flex gap-2 overflow-x-auto px-5 pb-1">
            <Chip active={!memberFilter} onClick={() => setMemberFilter(null)}>{tr("Everyone")}</Chip>
            {me && <Chip active={memberFilter === me.id} onClick={() => setMemberFilter(me.id)}>{tr("Me")}</Chip>}
            {members.filter((m) => m.id !== me?.id).map((m) => <Chip key={m.id} color={m.color} active={memberFilter === m.id} onClick={() => setMemberFilter(m.id)}>{m.display_name}</Chip>)}
          </div>}

          <h2 className="font-display mb-3 px-1 text-[20px] font-normal">{format(day, 'EEEE, MMMM d')}{showLunar && <span className="ml-2 align-middle font-sans text-[13px] text-muted" data-testid="lunar-day">{lunarLabel(toLunar(format(day, 'yyyy-MM-dd')))}</span>}</h2>
          {showTet && lunarHolidays(format(day, 'yyyy-MM-dd')).map((h) => (
            <div key={h.name} className={clsx('mb-3 flex items-center gap-2.5 rounded-[20px] px-4 py-2.5 text-sm', h.big ? 'bg-red-500/10 text-red-600' : 'bg-soft')} data-testid="lunar-holiday">
              <span aria-hidden>🏮</span><span className="font-medium">{h.name}</span>
            </div>
          ))}
          {(gioByDate.get(format(day, 'yyyy-MM-dd')) ?? []).map((a) => (
            <button key={a.id} type="button" onClick={() => setLunarSheet(a)} data-testid="gio-banner"
              className="mb-3 flex w-full items-center gap-2.5 rounded-[20px] bg-soft px-4 py-2.5 text-left text-sm active:scale-[.99]">
              <span aria-hidden>🕯️</span><span className="font-medium">{a.title}</span>
              <span className="min-w-0 flex-1 truncate text-muted">· {a.lunar_day}/{a.lunar_month} {tr("âm lịch")}{a.note ? ` · ${a.note}` : ''}</span>
              <ChevronRight className="h-4 w-4 shrink-0 text-muted" />
            </button>
          ))}
          {breaks.filter((b) => format(day, 'yyyy-MM-dd') >= b.starts_on && format(day, 'yyyy-MM-dd') <= b.ends_on).map((b) => (
            <button key={b.id} type="button" disabled={me?.kind !== 'adult'} onClick={() => setBreakSheet(b)} data-testid="break-banner"
              className="mb-3 flex w-full items-center gap-2.5 rounded-[20px] bg-soft px-4 py-2.5 text-left text-sm enabled:active:scale-[.99] disabled:cursor-default">
              <Palmtree className="h-4 w-4 shrink-0" /><span className="shrink-0 font-medium">{b.title}</span>
              <span className="min-w-0 flex-1 text-muted">· {breakSummary(b, (id) => memberById(id)?.display_name)}</span>
              {me?.kind === 'adult' && <ChevronRight className="h-4 w-4 shrink-0 text-muted" />}
            </button>
          ))}
          {dayItems.length === 0 ? (
            <div className="card"><Empty title={scope === 'mine' ? tr("Nothing on your schedule") : scope === 'family' ? tr("No family plans or routines") : tr("Nothing scheduled")} action={<Button variant="secondary" onClick={() => setSheet({ kind: 'event' })}><CalendarPlus className="h-4 w-4" />{tr("Add event")}</Button>} /></div>
          ) : (
            <List>
              {dayItems.map((i) => {
                const m = memberById(i.memberId)
                const faint = i.kind === 'schedule' || i.kind === 'block' || i.kind === 'busy'
                const body = (
                  <div className="flex min-h-16 items-center gap-3 px-4 py-3">
                    <div className="w-[62px] shrink-0 text-sm tabular-nums"><div className="font-medium">{i.allDay ? tr("All day") : fmtTime(i.start, tz)}</div>{!i.allDay && i.end && <div className="text-xs text-muted">{fmtTime(i.end, tz)}</div>}</div>
                    <span className="h-10 w-1 shrink-0 rounded-full" style={{ background: m?.color ?? 'var(--line-strong)', opacity: faint || i.upcoming ? 0.4 : 1 }} />
                    <div className="min-w-0 flex-1">
                      <div className={clsx('flex items-center gap-1.5 truncate font-medium', faint && 'text-muted')}>{i.kind === 'busy' && <Lock className="h-3.5 w-3.5" />}{i.repeat && <Repeat className="h-3.5 w-3.5 shrink-0" />}{i.title}</div>
                      <div className="truncate text-[13px] text-muted">
                        {i.upcoming ? tr("Repeats {repeat}", { repeat: i.repeat }) : m?.display_name ?? tr("Family")}
                        {i.kind === 'task' && !i.upcoming && (i.repeat ? ` · ${i.repeat}` : ` · ${tr('task')}`)}
                        {i.kind === 'schedule' && tr(" · weekly · {state}", { state: i.state })}
                        {i.kind === 'block' && ` · ${i.state}`}
                        {i.event?.location && ` · ${i.event.location}`}
                        {i.event && !['homebase', 'demo'].includes(i.event.source) && (i.event.source === 'google' ? ' · Google Calendar' : i.event.source === 'apple' ? ' · Apple Calendar' : tr(" · from {source}", { source: i.event.source }))}
                      </div>
                    </div>
                    {conflicts.has(i.key) && <Badge tone="red">{tr("Conflict")}</Badge>}
                    {i.kind === 'task' && i.status && ['unassigned', 'declined'].includes(i.status) && <Badge tone="amber">{tr("Open")}</Badge>}
                  </div>
                )
                if (i.kind === 'task') return <Link key={i.key} to={`/tasks/${i.taskId}`} className="block active:bg-soft">{body}</Link>
                if (i.kind === 'event' && !['google', 'apple'].includes(i.event?.source ?? '')) return <button key={i.key} className="block w-full text-left active:bg-soft" onClick={() => setSheet({ kind: 'event', event: i.event })}>{body}</button>
                const blk = i.kind === 'block' ? blocksQ.data?.find((b) => b.id === i.blockId) : undefined
                if (blk && canManage(me, isAdmin, memberById(blk.member_id))) return <button key={i.key} className="block w-full text-left active:bg-soft" onClick={() => setSheet({ kind: 'block', block: blk })}>{body}</button>
                if (i.kind === 'schedule' && i.memberId) return <Link key={i.key} to={`/schedule/${i.memberId}`} className="block active:bg-soft">{body}</Link>
                return <div key={i.key}>{body}</div>
              })}
            </List>
          )}
        </>
      ) : (
        <AvailabilityTab onAddBlock={() => setSheet({ kind: 'block' })} onEditBlock={(b) => setSheet({ kind: 'block', block: b })} />
      )}

      <EventSheet open={sheet?.kind === 'event'} event={sheet?.kind === 'event' ? sheet.event : null} defaultDate={format(day, 'yyyy-MM-dd')} onClose={() => setSheet(null)} />
      <BlockSheet open={sheet?.kind === 'block'} block={sheet?.kind === 'block' ? sheet.block : null} defaultDate={format(day, 'yyyy-MM-dd')} onClose={() => setSheet(null)} />
      <ScheduleSheet open={sheet?.kind === 'schedule'} schedule={sheet?.kind === 'schedule' ? sheet.schedule : null} memberId={sheet?.kind === 'schedule' ? sheet.memberId : undefined} onClose={() => setSheet(null)} />
      <BreakSheet open={!!breakSheet} initial={breakSheet} onClose={() => setBreakSheet(null)} />
      <LunarSheet open={!!lunarSheet} initial={lunarSheet} onClose={() => setLunarSheet(null)} />
    </div>
  )
}

function AvailabilityTab({ onAddBlock, onEditBlock }: { onAddBlock: () => void; onEditBlock: (b: AvailabilityBlock) => void }) {
  const { hid, tz, members, me, isAdmin } = useHH()
  const blocks = useBlocks(hid)
  const today = format(nowIn(tz), 'yyyy-MM-dd')
  const thisSunday = plusDay(today, -new Date(today + 'T12:00:00Z').getUTCDay())
  const [week, setWeek] = useState(thisSunday)
  const [pick, setPick] = useState<{ member: string; col: number } | null>(null)
  const from = localToIso(week, '00:00', tz), to = localToIso(plusDay(week, 7), '00:00', tz)
  const busy = useBusy(hid, from, to)
  const loads = useMemo(() => weekLoads(busy.data ?? [], week, tz), [busy.data, week, tz])
  const days = Array.from({ length: 7 }, (_, i) => plusDay(week, i))
  const todayCol = days.indexOf(today)
  const sel = pick ?? (me ? { member: me.id, col: todayCol >= 0 ? todayCol : 0 } : null)
  const selMember = members.find((m) => m.id === sel?.member)
  const selDay = sel && (loads[sel.member]?.[sel.col] ?? { mins: 0, items: [], free: [[420, 1320]] as [number, number][] })
  const d = (s: string) => new Date(s + 'T12:00:00Z')
  const label = `${format(d(days[0]), 'MMM d')} – ${format(d(days[6]), d(days[0]).getUTCMonth() === d(days[6]).getUTCMonth() ? 'd' : 'MMM d')}`
  const manage = (id: string) => canManage(me, isAdmin, members.find((m) => m.id === id))
  const shiftWeek = (n: number) => { setWeek(plusDay(week, n * 7)); setPick(null) }

  return (
    <div>
      <div className="flex gap-2">
        <Button variant="secondary" className="flex-1" onClick={onAddBlock}>{tr("Block out time")}</Button>
        <Link to="/schedule" className="glass inline-flex min-h-11 flex-1 items-center justify-center rounded-full px-5 text-[15px] font-semibold">{tr("Weekly schedules")}</Link>
      </div>
      <p className="muted mt-2 text-xs">{tr("Availability means someone")} <i>{tr("might")}</i> {tr("be able to help. Homebase always asks before assigning anything.")}</p>

      <div className="glass mt-4 rounded-[24px] p-3" data-testid="avail-week">
        <div className="mb-2 flex items-center justify-between">
          <button aria-label={tr("Previous week")} onClick={() => shiftWeek(-1)} className="rounded-full p-1.5 hover:bg-soft"><ChevronLeft className="h-5 w-5" /></button>
          <div className="flex items-center gap-2 text-sm font-semibold">
            <span data-testid="avail-week-label">{label}</span>
            {week !== thisSunday && <button onClick={() => { setWeek(thisSunday); setPick(null) }} className="rounded-full bg-soft px-2.5 py-0.5 text-xs font-medium">{tr("This week")}</button>}
          </div>
          <button aria-label={tr("Next week")} onClick={() => shiftWeek(1)} className="rounded-full p-1.5 hover:bg-soft"><ChevronRight className="h-5 w-5" /></button>
        </div>
        <div className="grid grid-cols-[64px_repeat(7,1fr)] gap-1 text-center">
          <span />
          {days.map((x, i) => (
            <span key={x} className="text-[11px] font-semibold uppercase leading-tight text-muted">{DAY_NAMES[i].slice(0, 2)}
              <span className={clsx('mx-auto mt-0.5 flex h-5 w-5 items-center justify-center rounded-full text-[11px] normal-case', i === todayCol ? 'bg-accent text-accent-fg' : 'text-ink')}>{d(x).getUTCDate()}</span>
            </span>
          ))}
          {members.map((m) => (
            <Fragment key={m.id}>
              <span className="flex min-w-0 items-center gap-1 text-left text-xs font-semibold"><Avatar member={m} size={18} /><span className="truncate">{m.id === me?.id ? tr("Me") : m.display_name}</span></span>
              {days.map((x, i) => {
                const mins = loads[m.id]?.[i]?.mins ?? 0
                const h = Math.round(mins / 30) / 2
                const on = sel?.member === m.id && sel.col === i
                return (
                  <button key={x} type="button" onClick={() => setPick({ member: m.id, col: i })} aria-pressed={on}
                    aria-label={`${m.display_name} ${DAY_NAMES[i]}: ${mins ? `${h}h busy` : 'free'}`}
                    className={clsx('h-9 rounded-lg text-[11px] font-semibold transition', on && 'ring-2 ring-accent ring-offset-1 ring-offset-transparent')}
                    style={{ background: mins ? `color-mix(in srgb, ${m.color} ${Math.round(15 + Math.min(1, mins / 720) * 75)}%, transparent)` : 'var(--soft, rgba(0,0,0,.04))', color: mins >= 360 ? '#fff' : undefined }}>
                    {mins ? `${h}h` : <span className="text-muted">–</span>}
                  </button>
                )
              })}
            </Fragment>
          ))}
        </div>
        <p className="muted mt-2 px-1 text-[11px]">{tr("Hours busy each day · darker = busier. Tap a day for details.")}</p>
      </div>

      {sel && selMember && selDay && (
        <div className="card mt-3" data-testid="avail-detail">
          <div className="mb-2 flex items-center gap-2">
            <Avatar member={selMember} size={24} />
            <div className="min-w-0 flex-1 font-semibold">{selMember.id === me?.id ? tr("Me") : selMember.display_name} · {format(d(days[sel.col]), 'EEE MMM d')}</div>
            <Link to={selMember.id === me?.id ? '/schedule' : `/schedule/${selMember.id}`} className="text-sm font-semibold text-accent">{tr("Open schedule")}</Link>
          </div>
          {busy.isLoading ? <p className="muted text-sm">{tr("Loading…")}</p> : selDay.items.length === 0 ? (
            <p className="muted text-sm">{tr("Nothing planned — free all day. They’ll still be asked first.")}</p>
          ) : (
            <ul className="space-y-1">
              {selDay.items.map((it, i) => {
                const blk = it.source === 'block' ? (blocks.data ?? []).find((b) => b.id === it.sourceId) : undefined
                const click = blk && manage(selMember.id) ? () => onEditBlock(blk) : undefined
                return (
                  <li key={i}>
                    <button type="button" disabled={!click} onClick={click} className="flex w-full items-baseline gap-2 rounded-xl px-2 py-1.5 text-left text-sm enabled:hover:bg-soft disabled:cursor-default">
                      <span className="w-[6.5rem] shrink-0 tabular-nums text-muted">{minRange(it.from, it.to)}</span>
                      <span className="min-w-0 flex-1 truncate font-medium">{it.title}</span>
                      <span className="shrink-0 text-[11px] text-muted">{SOURCE_LABEL[it.source] ?? ''}</span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
          {selDay.items.length > 0 && (
            <p className="mt-2 rounded-xl bg-soft px-3 py-2 text-sm" data-testid="avail-free">
              {selDay.free.length ? <>{tr("Free")} {selDay.free.map(([a, b]) => b >= 1320 ? tr("after {a}", { a: minLabel(a) }) : `${minLabel(a)} – ${minLabel(b)}`).join(', ')}</> : tr("No free hour between 7 AM and 10 PM")}
            </p>
          )}
        </div>
      )}
    </div>
  )
}

const SOURCE_LABEL: Record<string, string> = { schedule: 'weekly', block: 'one-off', event: 'event', task: 'task' }
const plusDay = (date: string, n: number) => { const [y, m, dd] = date.split('-').map(Number); return new Date(Date.UTC(y, m - 1, dd + n)).toISOString().slice(0, 10) }
const minLabel = (m: number) => m >= 1440 ? '12 AM' : timeLabel(`${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`)
