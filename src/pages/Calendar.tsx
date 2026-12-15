import clsx from 'clsx'
import { addDays, format, isSameDay, startOfWeek } from 'date-fns'
import { AlertTriangle, CalendarPlus, ChevronLeft, ChevronRight, Lock, Plus, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { useQueryClient } from '@tanstack/react-query'
import { useHH } from '../app/household'
import { Avatar, Badge, Button, Card, Chip, Empty, PageHeader, SectionTitle, Segmented } from '../components/ui'
import { BlockSheet, EventSheet, ScheduleSheet } from '../components/calendar'
import { useBlocks, useBusy, useEvents, useSchedules, useTasks } from '../lib/queries'
import { supabase } from '../lib/supabase'
import { must, showError } from '../lib/errors'
import { DAY_NAMES, dayBounds, fmtTime, inTz, nowIn, timeLabel } from '../lib/time'
import type { CalendarEvent, RecurringSchedule } from '../lib/types'

type Item = { key: string; start: string; end?: string; title: string; memberId?: string | null; kind: 'event' | 'task' | 'schedule' | 'block' | 'busy'; event?: CalendarEvent; taskId?: string; state?: string; allDay?: boolean; status?: string }

export default function CalendarPage() {
  const { hid, tz, me, members, memberById } = useHH()
  const [tab, setTab] = useState<'agenda' | 'availability'>('agenda')
  const [scope, setScope] = useState<'family' | 'mine'>('family')
  const [memberFilter, setMemberFilter] = useState<string | null>(null)
  const [day, setDay] = useState(() => nowIn(tz))
  const [sheet, setSheet] = useState<null | { kind: 'event'; event?: CalendarEvent | null } | { kind: 'block' } | { kind: 'schedule'; schedule?: RecurringSchedule | null; memberId?: string }>(null)

  const weekStart = startOfWeek(day, { weekStartsOn: 1 })
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i))
  const range = { from: dayBounds(weekStart, tz).from, to: dayBounds(addDays(weekStart, 6), tz).to }
  const eventsQ = useEvents(hid, range.from, range.to)
  const busyQ = useBusy(hid, range.from, range.to)
  const tasksQ = useTasks(hid)

  const focus = scope === 'mine' ? me?.id ?? null : memberFilter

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
      out.push({ key: 't' + t.id, start: t.due_at, end: new Date(+new Date(t.due_at) + t.duration_min * 60000).toISOString(), title: t.title, memberId: t.assignee_member_id ?? t.related_member_id, kind: 'task', taskId: t.id, status: t.status })
    }
    return out
      .filter((i) => !focus || i.memberId === focus || (i.kind === 'event' && (i.event?.owner_member_id === focus || i.event?.owner_member_id === null && scope === 'mine')))
      .sort((a, b) => (a.allDay === b.allDay ? (a.start > b.start ? 1 : -1) : a.allDay ? -1 : 1))
  }, [eventsQ.data, busyQ.data, tasksQ.data, focus, scope, range.from, range.to])

  // conflicts: same member, overlapping, at least one is a task or event
  const conflicts = useMemo(() => {
    const c = new Set<string>()
    const byMember = new Map<string, Item[]>()
    for (const i of items) if (i.memberId && !i.allDay) byMember.set(i.memberId, [...(byMember.get(i.memberId) ?? []), i])
    for (const list of byMember.values()) for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) {
      const x = list[a], y = list[b]
      if ((x.kind === 'task' || x.kind === 'event' || y.kind === 'task' || y.kind === 'event') && x.start < (y.end ?? y.start) && y.start < (x.end ?? x.start) && x.state !== 'available' && y.state !== 'available') { c.add(x.key); c.add(y.key) }
    }
    return c
  }, [items])

  const dayItems = items.filter((i) => isSameDay(inTz(i.start, tz), day) || (i.allDay && i.end && inTz(i.start, tz) <= day && inTz(i.end, tz) >= day))

  return (
    <div>
      <PageHeader title="Calendar" subtitle={format(day, 'MMMM yyyy')} action={<Button onClick={() => setSheet({ kind: 'event' })}><Plus className="h-5 w-5" />Add</Button>} />
      <div className="mb-3"><Segmented value={tab} onChange={setTab} options={[{ value: 'agenda', label: 'Schedule' }, { value: 'availability', label: 'Availability' }]} /></div>

      {tab === 'agenda' ? (
        <>
          <div className="mb-2 flex items-center gap-2">
            <Segmented value={scope} onChange={(v) => { setScope(v); setMemberFilter(null) }} options={[{ value: 'family', label: 'Family' }, { value: 'mine', label: 'Mine' }]} />
          </div>
          {scope === 'family' && (
            <div className="-mx-4 mb-2 flex gap-2 overflow-x-auto px-4 pb-1">
              <Chip active={!memberFilter} onClick={() => setMemberFilter(null)}>Everyone</Chip>
              {members.map((m) => <Chip key={m.id} color={m.color} active={memberFilter === m.id} onClick={() => setMemberFilter(m.id)}>{m.display_name}</Chip>)}
            </div>
          )}
          <div className="card mb-3 p-2">
            <div className="mb-1 flex items-center justify-between px-1">
              <button aria-label="Previous week" onClick={() => setDay(addDays(day, -7))} className="rounded-full p-2 hover:bg-stone-100 dark:hover:bg-stone-800"><ChevronLeft className="h-5 w-5" /></button>
              <button onClick={() => setDay(nowIn(tz))} className="text-sm font-semibold text-brand-600">Today</button>
              <button aria-label="Next week" onClick={() => setDay(addDays(day, 7))} className="rounded-full p-2 hover:bg-stone-100 dark:hover:bg-stone-800"><ChevronRight className="h-5 w-5" /></button>
            </div>
            <div className="grid grid-cols-7 gap-1">
              {days.map((d) => {
                const count = items.filter((i) => isSameDay(inTz(i.start, tz), d) && (i.kind === 'event' || i.kind === 'task')).length
                const sel = isSameDay(d, day), today = isSameDay(d, nowIn(tz))
                return (
                  <button key={d.toISOString()} onClick={() => setDay(d)} className={clsx('flex min-h-16 flex-col items-center justify-center rounded-xl', sel ? 'bg-brand-500 text-white' : 'hover:bg-stone-100 dark:hover:bg-stone-800')}>
                    <span className={clsx('text-[11px] font-semibold uppercase', !sel && 'muted')}>{format(d, 'EEE')}</span>
                    <span className={clsx('text-lg font-bold', today && !sel && 'text-brand-600')}>{format(d, 'd')}</span>
                    <span className="flex h-1.5 gap-0.5">{Array.from({ length: Math.min(count, 3) }).map((_, i) => <span key={i} className={clsx('h-1.5 w-1.5 rounded-full', sel ? 'bg-white' : 'bg-brand-400')} />)}</span>
                  </button>
                )
              })}
            </div>
          </div>

          <h2 className="mb-2 px-1 font-bold">{format(day, 'EEEE, MMMM d')}</h2>
          {dayItems.length === 0 ? (
            <Empty title="Nothing scheduled" action={<Button variant="soft" onClick={() => setSheet({ kind: 'event' })}><CalendarPlus className="h-4 w-4" />Add event</Button>} />
          ) : (
            <div className="card divide-y divide-stone-100 p-0 dark:divide-stone-800">
              {dayItems.map((i) => {
                const m = memberById(i.memberId)
                const body = (
                  <div className={clsx('flex min-h-14 items-center gap-3 px-4 py-2.5', (i.kind === 'schedule' || i.kind === 'block' || i.kind === 'busy') && 'bg-stone-50/60 dark:bg-stone-900/40')}>
                    <div className="w-[70px] shrink-0 text-sm tabular-nums"><div className="font-semibold">{i.allDay ? 'All day' : fmtTime(i.start, tz)}</div>{!i.allDay && i.end && <div className="muted text-xs">{fmtTime(i.end, tz)}</div>}</div>
                    <span className="h-10 w-1 shrink-0 rounded-full" style={{ background: m?.color ?? '#D6D3D1', opacity: i.kind === 'event' || i.kind === 'task' ? 1 : 0.45 }} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 truncate font-semibold">{i.kind === 'busy' && <Lock className="h-3.5 w-3.5" />}{i.title}</div>
                      <div className="muted truncate text-xs">
                        {m?.display_name ?? 'Family'}
                        {i.kind === 'task' && ' · task'}
                        {i.kind === 'schedule' && ` · weekly · ${i.state}`}
                        {i.kind === 'block' && ` · ${i.state}`}
                        {i.event?.location && ` · ${i.event.location}`}
                        {i.event && i.event.source !== 'homebase' && ` · from ${i.event.source}`}
                      </div>
                    </div>
                    {conflicts.has(i.key) && <Badge tone="red"><AlertTriangle className="h-3 w-3" />Conflict</Badge>}
                    {i.kind === 'task' && i.status && ['unassigned', 'declined'].includes(i.status) && <Badge tone="amber">Needs someone</Badge>}
                  </div>
                )
                if (i.kind === 'task') return <Link key={i.key} to={`/tasks/${i.taskId}`} className="block">{body}</Link>
                if (i.kind === 'event') return <button key={i.key} className="block w-full text-left" onClick={() => setSheet({ kind: 'event', event: i.event })}>{body}</button>
                return <div key={i.key}>{body}</div>
              })}
            </div>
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
        <Button variant="secondary" className="flex-1" onClick={() => onEditSchedule(null)}>Add weekly schedule</Button>
      </div>
      <p className="muted mt-2 text-xs">Availability means someone <i>might</i> be able to help. Homebase always asks before assigning anything.</p>
      {members.map((m) => {
        const mine = active.filter((s) => s.member_id === m.id)
        const mb = upcomingBlocks.filter((b) => b.member_id === m.id)
        return (
          <div key={m.id}>
            <SectionTitle action={canManage(m.id) ? <button className="text-sm font-semibold text-brand-600" onClick={() => onEditSchedule(null, m.id)}>+ Weekly</button> : undefined}>
              <span className="inline-flex items-center gap-2"><Avatar member={m} size={20} />{m.display_name}</span>
            </SectionTitle>
            <Card className="space-y-2">
              {mine.length === 0 && mb.length === 0 && <p className="muted text-sm">No schedule or blocked time. They’ll show as available — but they’ll still be asked first.</p>}
              {mine.map((s) => {
                const ex = (sched.data?.exceptions ?? []).filter((e) => e.schedule_id === s.id && e.on_date >= today)
                return (
                  <div key={s.id} className="rounded-xl bg-stone-50 p-3 dark:bg-stone-800/60">
                    <div className="flex items-center gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold">{s.title} <Badge tone={s.state === 'available' ? 'green' : s.state === 'busy' ? 'amber' : 'red'}>{s.state}</Badge></div>
                        <div className="muted text-sm">{s.days_of_week.map((d) => DAY_NAMES[d]).join(', ')} · {timeLabel(s.start_time)}–{timeLabel(s.end_time)}{s.effective_from > today && ` · starts ${s.effective_from}`}</div>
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
                <div key={b.id} className="flex items-center gap-2 rounded-xl p-2 ring-1 ring-stone-200 dark:ring-stone-700">
                  <Badge tone={b.state === 'available' ? 'green' : b.state === 'busy' ? 'amber' : 'red'}>{b.state === 'available' ? 'Available (override)' : b.state}</Badge>
                  <span className="min-w-0 flex-1 text-sm">{format(inTz(b.starts_at, tz), 'EEE MMM d, h:mm a')} – {format(inTz(b.ends_at, tz), 'h:mm a')}{b.note && <span className="muted"> · {b.note}</span>}</span>
                  {canManage(m.id) && <button aria-label="Remove block" className="p-2 text-stone-400 hover:text-red-600" onClick={() => delBlock(b.id)}><Trash2 className="h-4 w-4" /></button>}
                </div>
              ))}
            </Card>
          </div>
        )
      })}
    </div>
  )
}
