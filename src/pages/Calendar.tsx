import clsx from 'clsx'
import { addDays, format, isSameDay, startOfWeek } from 'date-fns'
import { CalendarPlus, ChevronLeft, ChevronRight, Lock, Palmtree, Plus, Repeat, Trash2 } from 'lucide-react'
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
import type { CalendarEvent, RecurringSchedule } from '../lib/types'
import { repeatLabel, upcomingOccurrences } from '../lib/recurrence'
import { dateRangeLabel, shiftTimes, weekdaysLabel } from '../lib/schedule'

type Item = { key: string; start: string; end?: string; title: string; memberId?: string | null; kind: 'event' | 'task' | 'schedule' | 'block' | 'busy'; event?: CalendarEvent; taskId?: string; state?: string; allDay?: boolean; status?: string; repeat?: string | null; upcoming?: boolean }

export default function CalendarPage() {
  const { hid, tz, me, members, memberById } = useHH()
  const [tab, setTab] = useState<'agenda' | 'availability'>('agenda')
  const [memberFilter, setMemberFilter] = useState<string | null>(null)
  const [day, setDay] = useState(() => nowIn(tz))
  const [sheet, setSheet] = useState<null | { kind: 'event'; event?: CalendarEvent | null } | { kind: 'block' } | { kind: 'schedule'; schedule?: RecurringSchedule | null; memberId?: string }>(null)

  const weekStart = startOfWeek(day, { weekStartsOn: 1 })
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i))
  const range = { from: dayBounds(weekStart, tz).from, to: dayBounds(addDays(weekStart, 6), tz).to }
  const eventsQ = useEvents(hid, range.from, range.to)
  const busyQ = useBusy(hid, range.from, range.to)
  const tasksQ = useTasks(hid)
  const breaks = useBreaks(hid).data ?? []

  const focus = memberFilter

  const items = useMemo(() => {
    const out: Item[] = []
    const visible = new Set((eventsQ.data ?? []).map((e) => e.id))
    for (const e of eventsQ.data ?? []) out.push({ key: 'e' + e.id, start: e.starts_at, end: e.ends_at, title: e.title, memberId: e.related_member_id ?? e.owner_member_id, kind: 'event', event: e, allDay: e.all_day })
    for (const b of busyQ.data ?? []) {
      if (b.source === 'task') continue
      if (b.source === 'event') { if (visible.has(b.source_id)) continue; out.push({ key: 'p' + b.source_id, start: b.starts_at, end: b.ends_at, title: b.title, memberId: b.member_id, kind: 'busy', state: 'busy' }); continue }
      out.push({ key: b.source + b.source_id + b.starts_at, start: b.starts_at, end: b.ends_at, title: b.title, memberId: b.member_id, kind: b.source === 'schedule' ? 'schedule' : 'block', state: b.state })
    }
    for (const t of tasksQ.data ?? []) {
      if (!t.due_at || t.status === 'cancelled' || t.due_at < range.from || t.due_at >= range.to) continue
      out.push({ key: 't' + t.id, start: t.due_at, end: new Date(+new Date(t.due_at) + t.duration_min * 60000).toISOString(), title: t.title, memberId: t.assignee_member_id ?? t.related_member_id, kind: 'task', taskId: t.id, status: t.status, repeat: repeatLabel(t.recurrence) })
    }
    for (const o of upcomingOccurrences(tasksQ.data ?? [], range.from, range.to, tz)) {
      out.push({ key: 'u' + o.key, start: o.at, end: new Date(+new Date(o.at) + o.task.duration_min * 60000).toISOString(), title: o.task.title, memberId: o.task.assignee_member_id ?? o.task.related_member_id, kind: 'task', taskId: o.task.id, repeat: repeatLabel(o.task.recurrence), upcoming: true })
    }
    return out
      .filter((i) => !focus || i.memberId === focus || (i.kind === 'event' && i.event?.owner_member_id === focus))
      .sort((a, b) => (!!a.allDay === !!b.allDay ? (a.start > b.start ? 1 : -1) : a.allDay ? -1 : 1))
  }, [eventsQ.data, busyQ.data, tasksQ.data, focus, range.from, range.to, tz])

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

  const dayItems = items.filter((i) => isSameDay(inTz(i.start, tz), day) || (i.allDay && i.end && inTz(i.start, tz) <= day && inTz(i.end, tz) >= day))

  return (
    <div>
      <PageHeader title="Calendar" subtitle={format(day, 'MMMM yyyy')} action={<IconButton label="Add event" onClick={() => setSheet({ kind: 'event' })}><Plus /></IconButton>} />
      <div className="mb-4"><Segmented value={tab} onChange={setTab} options={[{ value: 'agenda', label: 'Schedule' }, { value: 'availability', label: 'Availability' }]} /></div>

      {tab === 'agenda' ? (
        <>
          <div className="card mb-4 p-3">
            <div className="mb-2 flex items-center justify-between">
              <button aria-label="Previous week" onClick={() => setDay(addDays(day, -7))} className="rounded-full p-2 hover:bg-soft"><ChevronLeft className="h-5 w-5" /></button>
              <button onClick={() => setDay(nowIn(tz))} className="rounded-full px-3 py-1 text-sm font-medium hover:bg-soft">Today</button>
              <button aria-label="Next week" onClick={() => setDay(addDays(day, 7))} className="rounded-full p-2 hover:bg-soft"><ChevronRight className="h-5 w-5" /></button>
            </div>
            <div className="grid grid-cols-7 gap-1">
              {days.map((d) => {
                const count = items.filter((i) => isSameDay(inTz(i.start, tz), d) && (i.kind === 'event' || i.kind === 'task')).length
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

          <div className="no-scrollbar -mx-5 mb-4 flex gap-2 overflow-x-auto px-5 pb-1">
            <Chip active={!memberFilter} onClick={() => setMemberFilter(null)}>Everyone</Chip>
            {me && <Chip active={memberFilter === me.id} onClick={() => setMemberFilter(me.id)}>Me</Chip>}
            {members.filter((m) => m.id !== me?.id).map((m) => <Chip key={m.id} color={m.color} active={memberFilter === m.id} onClick={() => setMemberFilter(m.id)}>{m.display_name}</Chip>)}
          </div>

          <h2 className="mb-3 px-1 text-[17px] font-semibold tracking-tight">{format(day, 'EEEE, MMMM d')}</h2>
          {breaks.filter((b) => format(day, 'yyyy-MM-dd') >= b.starts_on && format(day, 'yyyy-MM-dd') <= b.ends_on).map((b) => (
            <div key={b.id} className="mb-3 flex items-center gap-2.5 rounded-[20px] bg-soft px-4 py-2.5 text-sm">
              <Palmtree className="h-4 w-4 shrink-0" /><span className="font-medium">{b.title}</span>
              <span className="text-muted">· {b.series_ids.length} routine{b.series_ids.length === 1 ? '' : 's'} off</span>
            </div>
          ))}
          {dayItems.length === 0 ? (
            <div className="card"><Empty title="Nothing scheduled" action={<Button variant="secondary" onClick={() => setSheet({ kind: 'event' })}><CalendarPlus className="h-4 w-4" />Add event</Button>} /></div>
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
                        {i.event && !['homebase', 'demo'].includes(i.event.source) && (i.event.source === 'google' ? ' · Google Calendar' : ` · from ${i.event.source}`)}
                      </div>
                    </div>
                    {conflicts.has(i.key) && <Badge tone="red">Conflict</Badge>}
                    {i.kind === 'task' && i.status && ['unassigned', 'declined'].includes(i.status) && <Badge tone="amber">Open</Badge>}
                  </div>
                )
                if (i.kind === 'task') return <Link key={i.key} to={`/tasks/${i.taskId}`} className="block active:bg-soft">{body}</Link>
                if (i.kind === 'event' && i.event?.source !== 'google') return <button key={i.key} className="block w-full text-left active:bg-soft" onClick={() => setSheet({ kind: 'event', event: i.event })}>{body}</button>
                if (i.kind === 'schedule' && i.memberId) return <Link key={i.key} to={`/schedule/${i.memberId}`} className="block active:bg-soft">{body}</Link>
                return <div key={i.key}>{body}</div>
              })}
            </List>
          )}
        </>
      ) : (
        <AvailabilityTab onAddBlock={() => setSheet({ kind: 'block' })} onEditSchedule={(s, memberId) => setSheet({ kind: 'schedule', schedule: s, memberId })} />
      )}

      <EventSheet open={sheet?.kind === 'event'} event={sheet?.kind === 'event' ? sheet.event : null} defaultDate={format(day, 'yyyy-MM-dd')} onClose={() => setSheet(null)} />
      <BlockSheet open={sheet?.kind === 'block'} defaultDate={format(day, 'yyyy-MM-dd')} onClose={() => setSheet(null)} />
      <ScheduleSheet open={sheet?.kind === 'schedule'} schedule={sheet?.kind === 'schedule' ? sheet.schedule : null} memberId={sheet?.kind === 'schedule' ? sheet.memberId : undefined} onClose={() => setSheet(null)} />
    </div>
  )
}

function AvailabilityTab({ onAddBlock, onEditSchedule }: { onAddBlock: () => void; onEditSchedule: (s: RecurringSchedule | null, memberId?: string) => void }) {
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
                  <span className="min-w-0 flex-1 text-sm">{format(inTz(b.starts_at, tz), 'EEE MMM d, h:mm a')} – {format(inTz(b.ends_at, tz), 'h:mm a')}{b.note && <span className="muted"> · {b.note}</span>}</span>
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
