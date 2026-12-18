import clsx from 'clsx'
import { addDays, addMonths, format, isSameDay, isSameMonth, startOfWeek } from 'date-fns'
import { CalendarPlus, ChevronLeft, ChevronRight, ChevronsDownUp, ChevronsUpDown, Lock, Palmtree, Plus, Repeat, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { useQueryClient } from '@tanstack/react-query'
import { useHH } from '../app/household'
import { Avatar, Badge, Button, Card, Chip, Empty, IconButton, List, PageHeader, SectionTitle, Segmented } from '../components/ui'
import { BlockSheet, EventSheet, ScheduleSheet } from '../components/calendar'
import { useBlocks, useBreaks, useBusy, useEvents, useSchedules, useTasks } from '../lib/queries'
import { supabase } from '../lib/supabase'
import { must, showError } from '../lib/errors'
import { dayBounds, fmtTime, inTz, nowIn } from '../lib/time'
import type { AvailabilityBlock, CalendarEvent, RecurringSchedule } from '../lib/types'
import { canManage } from './Schedule'
import { repeatLabel, upcomingOccurrences } from '../lib/recurrence'
import { dateRangeLabel, shiftTimes, weekdaysLabel } from '../lib/schedule'
import { inScope, involves, SCOPE_OPTIONS, useScope } from '../lib/scope'

type Item = { key: string; start: string; end?: string; title: string; memberId?: string | null; kind: 'event' | 'task' | 'schedule' | 'block' | 'busy'; event?: CalendarEvent; taskId?: string; state?: string; allDay?: boolean; status?: string; repeat?: string | null; upcoming?: boolean; routine?: boolean; blockId?: string }

export default function CalendarPage() {
  const { hid, tz, me, members, memberById, isAdmin } = useHH()
  const [tab, setTab] = useState<'agenda' | 'availability'>('agenda')
  // whose things are drawn on the calendar: 'everyone', or a member (default: me). Remembered on this phone.
  const [whoPick, setWhoPick] = useState(() => localStorage.getItem('homebase:cal-who') ?? 'me')
  const memberFilter = whoPick === 'everyone' ? null : whoPick === 'me' ? me?.id ?? null : members.some((m) => m.id === whoPick) ? whoPick : me?.id ?? null
  const setMemberFilter = (id: string | null) => { const v = id === null ? 'everyone' : id === me?.id ? 'me' : id; setWhoPick(v); localStorage.setItem('homebase:cal-who', v) }
  const [day, setDay] = useState(() => nowIn(tz))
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
  const breaks = useBreaks(hid).data ?? []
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
    for (const o of upcomingOccurrences(tasksQ.data ?? [], range.from, range.to, tz)) {
      out.push({ key: 'u' + o.key, start: o.at, end: new Date(+new Date(o.at) + o.task.duration_min * 60000).toISOString(), title: o.task.title, memberId: o.task.assignee_member_id ?? o.task.related_member_id, kind: 'task', taskId: o.task.id, repeat: repeatLabel(o.task.recurrence), upcoming: true, routine: true })
    }
    return out.sort((a, b) => (!!a.allDay === !!b.allDay ? (a.start > b.start ? 1 : -1) : a.allDay ? -1 : 1))
  }, [eventsQ.data, busyQ.data, tasksQ.data, range.from, range.to, tz])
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
    <div className="mb-2 flex justify-center gap-2" role="group" aria-label="What the calendar shows">
      <button aria-pressed={showTasks} onClick={() => setShowTasks(!showTasks)}
        className={clsx('rounded-full px-3 py-1 text-[13px] font-medium ring-1 ring-line', showTasks ? 'bg-accent text-accent-fg ring-accent' : 'text-muted')}>Tasks</button>
      {scope === 'all' && <button aria-pressed={showRoutines} onClick={() => setShowRoutines(!showRoutines)}
        className={clsx('rounded-full px-3 py-1 text-[13px] font-medium ring-1 ring-line', showRoutines ? 'bg-accent text-accent-fg ring-accent' : 'text-muted')}>Routines</button>}
    </div>
  )

  const dayItems = items.filter((i) => isSameDay(inTz(i.start, tz), day) || (i.allDay && i.end && inTz(i.start, tz) <= day && inTz(i.end, tz) >= day))

  return (
    <div>
      <PageHeader title="Calendar" subtitle={format(day, 'MMMM yyyy')} action={<IconButton label="Add event" onClick={() => setSheet({ kind: 'event' })}><Plus /></IconButton>} />
      <div className="mb-4"><Segmented value={tab} onChange={setTab} options={[{ value: 'agenda', label: 'Schedule' }, { value: 'availability', label: 'Availability' }]} /></div>

      {tab === 'agenda' ? (
        <>
          <div className="mb-3" data-testid="cal-scope"><Segmented value={scope} onChange={setScope} options={SCOPE_OPTIONS} /></div>
          {month ? (
            <div className="card mb-4 !px-2 !py-3" data-testid="month-view">
              <div className="mb-1 flex items-center justify-between px-1">
                <button aria-label="Previous month" onClick={() => setDay(addMonths(addDays(day, 1 - day.getDate()), -1))} className="rounded-full p-2 hover:bg-soft"><ChevronLeft className="h-5 w-5" /></button>
                <span className="font-display text-[22px]">{format(day, 'MMMM')} <span className="text-muted">{format(day, 'yyyy')}</span></span>
                <button aria-label="Next month" onClick={() => setDay(addMonths(addDays(day, 1 - day.getDate()), 1))} className="rounded-full p-2 hover:bg-soft"><ChevronRight className="h-5 w-5" /></button>
              </div>
              <div className="mb-2 flex justify-center gap-1">
                <button onClick={() => setDay(nowIn(tz))} className="rounded-full px-3 py-1 text-sm font-medium hover:bg-soft">Today</button>
                <button onClick={() => setMonth(false)} className="inline-flex items-center gap-1 rounded-full px-3 py-1 text-sm font-medium text-accent hover:bg-soft" aria-label="Show one week"><ChevronsDownUp className="h-4 w-4" />Week</button>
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
                      {list.slice(0, 3).map((i) => {
                        const c = memberById(i.memberId)?.color ?? 'var(--accent)'
                        return (
                          <span key={i.key} className="truncate rounded-[6px] px-1 py-px text-[10.5px] font-medium leading-tight"
                            style={{ background: `color-mix(in srgb, ${c} 18%, transparent)`, color: `color-mix(in srgb, ${c} 75%, var(--ink))` }}>{i.title}</span>
                        )
                      })}
                      {list.length > 3 && <span className="px-1 text-[10px] text-muted">+{list.length - 3} more</span>}
                    </button>
                  )
                })}
              </div>
            </div>
          ) : (
          <div className="card mb-4 p-3">
            <div className="mb-2 flex items-center justify-between">
              <button aria-label="Previous week" onClick={() => setDay(addDays(day, -7))} className="rounded-full p-2 hover:bg-soft"><ChevronLeft className="h-5 w-5" /></button>
              <div className="flex items-center gap-1">
                <button onClick={() => setDay(nowIn(tz))} className="rounded-full px-3 py-1 text-sm font-medium hover:bg-soft">Today</button>
                <button onClick={() => setMonth(true)} className="inline-flex items-center gap-1 rounded-full px-3 py-1 text-sm font-medium text-accent hover:bg-soft" aria-label="Show the whole month"><ChevronsUpDown className="h-4 w-4" />Month</button>
              </div>
              <button aria-label="Next week" onClick={() => setDay(addDays(day, 7))} className="rounded-full p-2 hover:bg-soft"><ChevronRight className="h-5 w-5" /></button>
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
                    <span className={clsx('flex h-1 gap-0.5', breaks.some((b) => format(d, 'yyyy-MM-dd') >= b.starts_on && format(d, 'yyyy-MM-dd') <= b.ends_on) && 'opacity-40')}>{Array.from({ length: Math.min(count, 3) }).map((_, i) => <span key={i} className={clsx('h-1 w-1 rounded-full', sel ? 'bg-accent-fg' : 'bg-accent')} />)}</span>
                  </button>
                )
              })}
            </div>
          </div>

          )}

          {scope === 'all' && <div className="no-scrollbar -mx-5 mb-4 flex gap-2 overflow-x-auto px-5 pb-1">
            <Chip active={!memberFilter} onClick={() => setMemberFilter(null)}>Everyone</Chip>
            {me && <Chip active={memberFilter === me.id} onClick={() => setMemberFilter(me.id)}>Me</Chip>}
            {members.filter((m) => m.id !== me?.id).map((m) => <Chip key={m.id} color={m.color} active={memberFilter === m.id} onClick={() => setMemberFilter(m.id)}>{m.display_name}</Chip>)}
          </div>}

          <h2 className="font-display mb-3 px-1 text-[20px] font-normal">{format(day, 'EEEE, MMMM d')}</h2>
          {breaks.filter((b) => format(day, 'yyyy-MM-dd') >= b.starts_on && format(day, 'yyyy-MM-dd') <= b.ends_on).map((b) => (
            <div key={b.id} className="mb-3 flex items-center gap-2.5 rounded-[20px] bg-soft px-4 py-2.5 text-sm">
              <Palmtree className="h-4 w-4 shrink-0" /><span className="font-medium">{b.title}</span>
              <span className="text-muted">· {b.series_ids.length} routine{b.series_ids.length === 1 ? '' : 's'} off</span>
            </div>
          ))}
          {dayItems.length === 0 ? (
            <div className="card"><Empty title={scope === 'mine' ? 'Nothing on your schedule' : scope === 'family' ? 'No family plans or routines' : 'Nothing scheduled'} action={<Button variant="secondary" onClick={() => setSheet({ kind: 'event' })}><CalendarPlus className="h-4 w-4" />Add event</Button>} /></div>
          ) : (
            <List>
              {dayItems.map((i) => {
                const m = memberById(i.memberId)
                const faint = i.kind === 'schedule' || i.kind === 'block' || i.kind === 'busy'
                const body = (
                  <div className="flex min-h-16 items-center gap-3 px-4 py-3">
                    <div className="w-[62px] shrink-0 text-sm tabular-nums"><div className="font-medium">{i.allDay ? 'All day' : fmtTime(i.start, tz)}</div>{!i.allDay && i.end && <div className="text-xs text-muted">{fmtTime(i.end, tz)}</div>}</div>
                    <span className="h-10 w-1 shrink-0 rounded-full" style={{ background: m?.color ?? 'var(--line-strong)', opacity: faint || i.upcoming ? 0.4 : 1 }} />
                    <div className="min-w-0 flex-1">
                      <div className={clsx('flex items-center gap-1.5 truncate font-medium', faint && 'text-muted')}>{i.kind === 'busy' && <Lock className="h-3.5 w-3.5" />}{i.repeat && <Repeat className="h-3.5 w-3.5 shrink-0" />}{i.title}</div>
                      <div className="truncate text-[13px] text-muted">
                        {i.upcoming ? `Repeats ${i.repeat}` : m?.display_name ?? 'Family'}
                        {i.kind === 'task' && !i.upcoming && (i.repeat ? ` · ${i.repeat}` : ' · task')}
                        {i.kind === 'schedule' && ` · weekly · ${i.state}`}
                        {i.kind === 'block' && ` · ${i.state}`}
                        {i.event?.location && ` · ${i.event.location}`}
                        {i.event && !['homebase', 'demo'].includes(i.event.source) && (i.event.source === 'google' ? ' · Google Calendar' : i.event.source === 'apple' ? ' · Apple Calendar' : ` · from ${i.event.source}`)}
                      </div>
                    </div>
                    {conflicts.has(i.key) && <Badge tone="red">Conflict</Badge>}
                    {i.kind === 'task' && i.status && ['unassigned', 'declined'].includes(i.status) && <Badge tone="amber">Open</Badge>}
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
        <AvailabilityTab onAddBlock={() => setSheet({ kind: 'block' })} onEditBlock={(b) => setSheet({ kind: 'block', block: b })} onEditSchedule={(s, memberId) => setSheet({ kind: 'schedule', schedule: s, memberId })} />
      )}

      <EventSheet open={sheet?.kind === 'event'} event={sheet?.kind === 'event' ? sheet.event : null} defaultDate={format(day, 'yyyy-MM-dd')} onClose={() => setSheet(null)} />
      <BlockSheet open={sheet?.kind === 'block'} block={sheet?.kind === 'block' ? sheet.block : null} defaultDate={format(day, 'yyyy-MM-dd')} onClose={() => setSheet(null)} />
      <ScheduleSheet open={sheet?.kind === 'schedule'} schedule={sheet?.kind === 'schedule' ? sheet.schedule : null} memberId={sheet?.kind === 'schedule' ? sheet.memberId : undefined} onClose={() => setSheet(null)} />
    </div>
  )
}

function AvailabilityTab({ onAddBlock, onEditBlock, onEditSchedule }: { onAddBlock: () => void; onEditBlock: (b: AvailabilityBlock) => void; onEditSchedule: (s: RecurringSchedule | null, memberId?: string) => void }) {
  const { hid, tz, members, me, isAdmin } = useHH()
  const qc = useQueryClient()
  const sched = useSchedules(hid)
  const blocks = useBlocks(hid)
  const today = format(nowIn(tz), 'yyyy-MM-dd')
  const canManage = (memberId: string) => {
    const m = members.find((x) => x.id === memberId)
    return !!m && (m.id === me?.id || isAdmin || (me?.kind === 'adult' && (m.kind === 'child' || !m.user_id)))
  }
  async function delBlock(id: string) {
    try { must(await supabase.from('availability_blocks').delete().eq('id', id).select()); ['blocks', 'busy', 'suggest'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); toast.success('Removed') } catch (e) { showError(e) }
  }
  async function skipDate(s: RecurringSchedule) {
    const date = prompt(`Skip “${s.title}” on which date? (YYYY-MM-DD)`, today)
    if (!date) return
    try { must(await supabase.from('schedule_exceptions').insert({ household_id: hid, schedule_id: s.id, on_date: date }).select()); ['schedules', 'busy', 'suggest'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); toast.success(`Skipped on ${date}`) } catch (e) { showError(e) }
  }
  async function unskip(id: string) {
    try { must(await supabase.from('schedule_exceptions').delete().eq('id', id).select()); ['schedules', 'busy', 'suggest'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })) } catch (e) { showError(e) }
  }
  const active = (sched.data?.schedules ?? []).filter((s) => !s.effective_to || s.effective_to > today)
  const upcomingBlocks = (blocks.data ?? []).filter((b) => b.ends_at > new Date().toISOString())

  return (
    <div>
      <div className="flex gap-2">
        <Button variant="secondary" className="flex-1" onClick={onAddBlock}>Block out time</Button>
        <Link to="/schedule" className="glass inline-flex min-h-11 flex-1 items-center justify-center rounded-full px-5 text-[15px] font-semibold">Weekly schedules</Link>
      </div>
      <p className="muted mt-2 text-xs">Availability means someone <i>might</i> be able to help. Homebase always asks before assigning anything.</p>
      {members.map((m) => {
        const mine = active.filter((s) => s.member_id === m.id)
        const mb = upcomingBlocks.filter((b) => b.member_id === m.id)
        return (
          <div key={m.id}>
            <SectionTitle action={canManage(m.id) ? <button className="text-sm font-semibold text-ink" onClick={() => onEditSchedule(null, m.id)}>+ Weekly</button> : undefined}>
              <span className="inline-flex items-center gap-2"><Avatar member={m} size={20} />{m.display_name}</span>
            </SectionTitle>
            <Card className="space-y-2">
              {mine.length === 0 && mb.length === 0 && <p className="muted text-sm">No schedule or blocked time. They’ll show as available — but they’ll still be asked first.</p>}
              {mine.map((s) => {
                const ex = (sched.data?.exceptions ?? []).filter((e) => e.schedule_id === s.id && e.on_date >= today)
                return (
                  <div key={s.id} className="rounded-2xl bg-soft p-3">
                    <div className="flex items-center gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold">{s.title} <Badge tone={s.state === 'available' ? 'green' : s.state === 'busy' ? 'amber' : 'red'}>{s.state}</Badge></div>
                        <div className="muted text-sm">{weekdaysLabel(s.days_of_week)} · {shiftTimes(s)}{dateRangeLabel(s, today) && ` · ${dateRangeLabel(s, today)}`}</div>
                      </div>
                      {canManage(m.id) && <>
                        <Button size="sm" variant="ghost" onClick={() => skipDate(s)}>Skip a day</Button>
                        <Button size="sm" variant="ghost" onClick={() => onEditSchedule(s)}>Edit</Button>
                      </>}
                    </div>
                    {ex.length > 0 && <div className="mt-1 flex flex-wrap gap-1">{ex.map((e) => <Badge key={e.id}>Skipped {e.on_date}{canManage(m.id) && <button aria-label="Undo skip" onClick={() => unskip(e.id)}>×</button>}</Badge>)}</div>}
                  </div>
                )
              })}
              {mb.map((b) => (
                <div key={b.id} className="flex items-center gap-2 rounded-2xl p-2 ring-1 ring-line">
                  <Badge tone={b.state === 'available' ? 'green' : b.state === 'busy' ? 'amber' : 'red'}>{b.state === 'available' ? 'Available (override)' : b.state}</Badge>
                  <span role={canManage(m.id) ? 'button' : undefined} onClick={canManage(m.id) ? () => onEditBlock(b) : undefined} className={clsx('min-w-0 flex-1 text-sm', canManage(m.id) && 'cursor-pointer')}>{format(inTz(b.starts_at, tz), 'EEE MMM d, h:mm a')} – {format(inTz(b.ends_at, tz), 'h:mm a')}{b.note && <span className="muted"> · {b.note}</span>}</span>
                  {canManage(m.id) && <button aria-label="Remove block" className="p-2 text-muted hover:text-red-600" onClick={() => delBlock(b.id)}><Trash2 className="h-4 w-4" /></button>}
                </div>
              ))}
            </Card>
          </div>
        )
      })}
    </div>
  )
}
