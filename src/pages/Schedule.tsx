import clsx from 'clsx'
import { useQueryClient } from '@tanstack/react-query'
import { addDays } from 'date-fns'
import { format } from '../lib/dates'
import { Briefcase, CalendarOff, ChevronLeft, ChevronRight, Clock, Dumbbell, GraduationCap, Palmtree, Plus, Trophy, Undo2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { toast } from 'sonner'
import { useHH } from '../app/household'
import { Avatar, Button, Chip, Empty, Field, List, ListRow, PageHeader, SectionTitle, Segmented, Sheet } from '../components/ui'
import { BlockSheet } from '../components/calendar'
import { BreakSheet, breakDates, useUpcomingBreaks } from '../components/breaks'
import { useBlocks, useSchedules } from '../lib/queries'
import { supabase } from '../lib/supabase'
import { errorMessage, must } from '../lib/errors'
import { DAY_NAMES, fmtWhen, inTz, localToIso, nowIn, timeLabel, todayStr } from '../lib/time'
import { dateRangeLabel, endAfter, isOvernight, lastDay, shiftTimes, toMin, weekdaysLabel, weeksBetween, weekLayout, mergeSegs, minRange } from '../lib/schedule'
import type { AvailabilityBlock, AvailabilityState, Member, RecurringSchedule, RoutineBreak, ScheduleException } from '../lib/types'
import { tr } from '../lib/i18n'

/** Same rule as the database: yourself; adults for kids and people without a login; admins for anyone. */
export function canManage(me: Member | null, isAdmin: boolean, m: Member | undefined) {
  return !!m && !!me && (m.id === me.id || isAdmin || (me.kind === 'adult' && (m.kind === 'child' || !m.user_id)))
}

const PRESETS = [
  { title: tr("Work"), icon: Briefcase },
  { title: tr("School"), icon: GraduationCap },
  { title: tr("Practice"), icon: Trophy },
  { title: tr("Gym"), icon: Dumbbell },
]
const WEEK = [0, 1, 2, 3, 4, 5, 6] // Sunday first

function useInvalidate() {
  const qc = useQueryClient()
  return () => ['schedules', 'busy', 'blocks', 'suggest', 'available-now'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
}

export default function SchedulePage() {
  const { memberId } = useParams()
  const { hid, tz, me, isAdmin, members, memberById } = useHH()
  const nav = useNavigate()
  const person = memberById(memberId ?? me?.id) ?? me
  const editable = canManage(me, isAdmin, person ?? undefined)
  const sched = useSchedules(hid)
  const blocks = useBlocks(hid)
  const invalidate = useInvalidate()
  const today = todayStr(tz)
  const [breakSheet, setBreakSheet] = useState<RoutineBreak | 'new' | null>(null)
  const upcomingBreaks = useUpcomingBreaks()
  const [sheet, setSheet] = useState<null | { kind: 'shift'; schedule?: RecurringSchedule | null } | { kind: 'day'; schedule: RecurringSchedule } | { kind: 'block'; block?: AvailabilityBlock | null }>(null)

  if (!person) return null
  const all = (sched.data?.schedules ?? []).filter((s) => s.member_id === person.id && (!s.effective_to || (s.effective_to > today && s.effective_to > s.effective_from)))
    .sort((a, b) => a.start_time.localeCompare(b.start_time))
  const myBreaks = upcomingBreaks.filter((b) => (b.member_ids ?? []).includes(person.id) || (b.schedule_ids ?? []).some((id) => all.some((x) => x.id === id)))
  // running now vs starting later (e.g. classes from January)
  const mine = all.filter((s) => s.effective_from <= today)
  const later = all.filter((s) => s.effective_from > today).sort((a, b) => a.effective_from.localeCompare(b.effective_from))
  const exceptions = (sched.data?.exceptions ?? []).filter((e) => e.on_date >= today && all.some((s) => s.id === e.schedule_id))
  const oneOffs = (blocks.data ?? []).filter((b) => b.member_id === person.id && b.ends_at > new Date().toISOString())
  const people = members.filter((m) => canManage(me, isAdmin, m) || m.id === person.id)
  const isMe = person.id === me?.id

  async function unskip(id: string) {
    try { must(await supabase.from('schedule_exceptions').delete().eq('id', id).select()); invalidate(); toast.success(tr("Back on the schedule")) }
    catch (e) { toast.error(errorMessage(e)) }
  }

  return (
    <div className="pb-8">
      <PageHeader back title={isMe ? tr("My schedule") : tr("{person}’s schedule", { person: person.display_name })}
        subtitle={tr("Your weekly times and one-off plans. The family sees you as busy then.")} />

      {people.length > 1 && (
        <div className="no-scrollbar -mx-5 mb-4 flex gap-2 overflow-x-auto px-5 pb-1">
          {people.map((m) => (
            <Chip key={m.id} active={m.id === person.id} onClick={() => nav(m.id === me?.id ? '/schedule' : `/schedule/${m.id}`, { replace: true })}>
              <Avatar member={m} size={20} />{m.id === me?.id ? tr("Me") : m.display_name}
            </Chip>
          ))}
        </div>
      )}

      <WeekGrid breaks={upcomingBreaks} schedules={all} exceptions={sched.data?.exceptions ?? []} blocks={(blocks.data ?? []).filter((b) => b.member_id === person.id)} color={person.color}
        onBlock={editable ? (b) => setSheet({ kind: 'block', block: b }) : undefined} onWeekly={editable ? (s) => setSheet({ kind: 'shift', schedule: s }) : undefined} />

      <SectionTitle action={editable && all.length > 0 && <button className="font-semibold text-ink" onClick={() => setSheet({ kind: 'shift' })}>{tr("+ Add")}</button>}>{tr("Every week")}</SectionTitle>
      {all.length === 0 ? (
        <div className="card">
          <Empty icon={<Briefcase />} title={isMe ? tr("Add your work or school hours") : tr("No weekly schedule yet")}
            action={editable && <Button onClick={() => setSheet({ kind: 'shift' })}><Plus className="h-4 w-4" />{tr("Add weekly schedule")}</Button>}>
            {tr("e.g. Work, Mon–Fri, 9 AM–5 PM. Homebase won’t suggest")} {isMe ? tr('you') : tr('them')} {tr("for tasks during it.")}
          </Empty>
        </div>
      ) : mine.length === 0 ? (
        <p className="card px-4 py-3 text-sm text-muted">{tr("Nothing this week.")}</p>
      ) : (
        <List>
          {mine.map((s) => (
            <ListRow key={s.id}
              icon={<span className="h-3 w-3 rounded-full" style={{ background: person.color }} />}
              label={s.title}
              sub={rowSub(s, today)}
              onClick={editable ? () => setSheet({ kind: 'shift', schedule: s }) : undefined} />
          ))}
        </List>
      )}
      {later.length > 0 && (
        <>
          <SectionTitle>{tr("Coming up")}</SectionTitle>
          <List>
            {later.map((s) => (
              <ListRow key={s.id}
                icon={<span className="h-3 w-3 rounded-full opacity-50" style={{ background: person.color }} />}
                label={s.title}
                sub={rowSub(s, today)}
                onClick={editable ? () => setSheet({ kind: 'shift', schedule: s }) : undefined} />
            ))}
          </List>
        </>
      )}
      {editable && (
        <div className={clsx('mt-3 grid gap-2.5', all.length > 0 || me?.kind === 'adult' ? 'grid-cols-2' : 'grid-cols-1')}>
          {all.length > 0 && <Button variant="secondary" onClick={() => setSheet({ kind: 'day', schedule: mine[0] ?? all[0] })}>
            {tr("Change a day")}
          </Button>}
          <Button variant="secondary" onClick={() => setSheet({ kind: 'block' })}><Plus className="h-4 w-4" />{tr("One-off time")}</Button>
          {me?.kind === 'adult' && <Button variant="secondary" className={clsx(all.length > 0 && 'col-span-2')} onClick={() => setBreakSheet('new')}><Palmtree className="h-4 w-4" />{tr("Days off (break)")}</Button>}
        </div>
      )}

      {myBreaks.length > 0 && (
        <>
          <SectionTitle>{tr("Breaks")}</SectionTitle>
          <List>
            {myBreaks.map((b) => (
              <ListRow key={b.id} icon={<Palmtree />} chevron={me?.kind === 'adult'} onClick={me?.kind === 'adult' ? () => setBreakSheet(b) : undefined}
                label={b.title} sub={`${breakDates(b)} · ${b.schedule_ids.some((id) => all.some((x) => x.id === id)) ? tr("weekly times off") : tr("on break")}`} />
            ))}
          </List>
        </>
      )}

      {(exceptions.length > 0 || oneOffs.length > 0) && (
        <>
          <SectionTitle>{tr("One-off times & changes")}</SectionTitle>
          <List>
            {exceptions.map((e) => {
              const s = all.find((x) => x.id === e.schedule_id)!
              return (
                <ListRow key={e.id} chevron={false} icon={<CalendarOff />}
                  label={`No ${s.title.toLowerCase()} · ${format(new Date(e.on_date + 'T12:00:00'), 'EEE, MMM d')}`}
                  sub={e.note ?? tr("Day off")}
                  right={editable && <button aria-label={tr("Undo")} onClick={() => unskip(e.id)} className="rounded-full p-2 text-muted"><Undo2 className="h-4 w-4" /></button>} />
              )
            })}
            {oneOffs.map((b) => (
              <ListRow key={b.id} chevron={editable} icon={<Clock />} onClick={editable ? () => setSheet({ kind: 'block', block: b }) : undefined}
                label={b.note || (b.state === 'available' ? tr("Free") : tr("Busy"))}
                sub={`${fmtWhen(b.starts_at, tz)} – ${format(inTz(b.ends_at, tz), 'h:mm a')}${b.state === 'available' ? ' · free (override)' : ''}`}
 />
            ))}
          </List>
        </>
      )}

      <ShiftSheet open={sheet?.kind === 'shift'} schedule={sheet?.kind === 'shift' ? sheet.schedule : null} memberId={person.id} onClose={() => setSheet(null)} />
      {sheet?.kind === 'day' && <OneDaySheet schedules={all} initial={sheet.schedule} memberId={person.id} onClose={() => setSheet(null)} />}
      <BreakSheet open={!!breakSheet} initial={breakSheet === 'new' ? null : breakSheet} people={breakSheet === 'new' ? [person.id] : undefined} onClose={() => setBreakSheet(null)} />
      <BlockSheet open={sheet?.kind === 'block'} memberId={person.id} block={sheet?.kind === 'block' ? sheet.block : null} onClose={() => setSheet(null)} />
    </div>
  )
}

function rowSub(s: RecurringSchedule, today: string) {
  const range = dateRangeLabel(s, today)
  // for items starting later the dates matter most, so they go first (the row truncates)
  if (s.effective_from > today) return `${range} · ${weekdaysLabel(s.days_of_week)} · ${shiftTimes(s)}`
  return `${weekdaysLabel(s.days_of_week)} · ${shiftTimes(s)}${s.state === 'busy' ? ' · reachable' : ''}${s.location ? ` · ${s.location}` : ''}${range ? ` · ${range}` : ''}`
}

/** One real week (Sun–Sat) drawn calmly: each day's plans merge into plain blocks with no words
 *  (back-to-back items become one). Tap a day to list its plans below; a weekly item that a one-off
 *  time overlaps that day is listed faded as "replaced" and left out of the blocks. */
function WeekGrid({ schedules, exceptions, blocks, color, onBlock, onWeekly, breaks }: {
  schedules: RecurringSchedule[]; exceptions: ScheduleException[]; blocks: AvailabilityBlock[]; color: string; breaks: RoutineBreak[]
  onBlock?: (b: AvailabilityBlock) => void; onWeekly?: (s: RecurringSchedule) => void
}) {
  const { tz } = useHH()
  const today = todayStr(tz)
  const thisSunday = format(addDays(new Date(today + 'T12:00:00'), -new Date(today + 'T12:00:00').getDay()), 'yyyy-MM-dd')
  const [week, setWeek] = useState(thisSunday)
  const shift = (n: number) => { setWeek(format(addDays(new Date(week + 'T12:00:00'), n * 7), 'yyyy-MM-dd')); setSel(null) }
  const segs = weekLayout(schedules, exceptions, blocks, week, tz, breaks)
  const [picked, setSel] = useState<number | null>(null)
  const todayCol = WEEK.find((c) => format(addDays(new Date(week + 'T12:00:00'), c), 'yyyy-MM-dd') === today)
  const selCol = picked ?? todayCol ?? (segs.length ? Math.min(...segs.map((g) => g.col)) : 0)
  const daySegs = segs.filter((g) => g.col === selCol).sort((a, b) => a.from - b.from || (a.kind === 'oneoff' ? -1 : 1))
  const dayCalm = mergeSegs(daySegs.filter((g) => !g.replaced))
  let lo = 7 * 60, hi = 19 * 60
  for (const g of segs) { lo = Math.min(lo, g.from); hi = Math.max(hi, g.to) }
  lo = Math.floor(lo / 60) * 60; hi = Math.ceil(hi / 60) * 60
  const span = hi - lo
  const H = Math.min(420, Math.max(240, (span / 60) * 20))
  const hours = Array.from({ length: span / 60 + 1 }, (_, i) => lo + i * 60).filter((_, i, a) => a.length <= 10 || i % 3 === 0)
  const dates = WEEK.map((c) => addDays(new Date(week + 'T12:00:00'), c))
  const label = `${format(dates[0], 'MMM d')} – ${format(dates[6], isSameMonthStr(dates[0], dates[6]) ? 'd' : 'MMM d')}`
  return (
    <div className="glass rounded-[24px] p-3 pr-2" aria-label={tr("Week view")} data-testid="week-grid">
      <div className="mb-2 flex items-center justify-between">
        <button aria-label={tr("Previous week")} onClick={() => shift(-1)} className="rounded-full p-1.5 hover:bg-soft"><ChevronLeft className="h-5 w-5" /></button>
        <div className="flex items-center gap-2 text-sm font-semibold">
          <span data-testid="week-label">{label}</span>
          {week !== thisSunday && <button onClick={() => { setWeek(thisSunday); setSel(null) }} className="rounded-full bg-soft px-2.5 py-0.5 text-xs font-medium">{tr("This week")}</button>}
        </div>
        <button aria-label={tr("Next week")} onClick={() => shift(1)} className="rounded-full p-1.5 hover:bg-soft"><ChevronRight className="h-5 w-5" /></button>
      </div>
      <div className="ml-9 grid grid-cols-7 gap-1 pb-1.5 text-center text-[11px] font-semibold uppercase text-muted">
        {dates.map((d) => {
          const isToday = format(d, 'yyyy-MM-dd') === today
          return <span key={d.toISOString()} className="leading-tight">{DAY_NAMES[d.getDay()].slice(0, 2)}<span className={clsx('mx-auto mt-0.5 flex h-5 w-5 items-center justify-center rounded-full text-[11px] normal-case', isToday ? 'bg-accent text-accent-fg' : 'text-ink')}>{d.getDate()}</span></span>
        })}
      </div>
      <div className="relative flex" style={{ height: H }}>
        <div className="relative w-9 shrink-0 text-[10px] text-muted">
          {hours.map((m) => (
            <span key={m} className="absolute -translate-y-1/2" style={{ top: ((m - lo) / span) * H }}>
              {timeLabel(`${Math.floor(m / 60) % 24}:00`).replace(':00 ', '')}
            </span>
          ))}
        </div>
        <div className="relative grid flex-1 grid-cols-7 gap-1">
          {WEEK.map((col) => {
            const calm = mergeSegs(segs.filter((g) => g.col === col && !g.replaced))
            const on = col === selCol
            return (
              <button key={col} type="button" onClick={() => setSel(col)} aria-pressed={on} data-testid={`week-col-${col}`}
                aria-label={`${format(dates[col], 'EEEE MMM d')}: ${calm.length ? calm.map((c) => `${minLabel(c.from)} to ${minLabel(c.to)}`).join(', ') : 'free'}`}
                className={clsx('relative rounded-lg bg-soft transition', on && 'ring-2 ring-accent')}>
                {calm.map((c, i) => (
                  <span key={i} data-testid="calm-block" className="absolute inset-x-0.5 rounded-md"
                    style={{ top: ((c.from - lo) / span) * H, height: Math.max(6, ((c.to - c.from) / span) * H), background: color, opacity: on ? 0.9 : 0.6 }} />
                ))}
              </button>
            )
          })}
        </div>
      </div>
      <div className="mt-3 border-t border-line pt-3" data-testid="day-list">
        <div className="mb-1.5 px-1 text-sm font-semibold">
          {format(dates[selCol], 'EEE, MMM d')}{dayCalm.length > 0 && <span className="font-normal text-muted"> · {minLabel(dayCalm[0].from)} – {minLabel(dayCalm[dayCalm.length - 1].to)}</span>}
        </div>
        {breaks.filter((k) => { const d = format(dates[selCol], 'yyyy-MM-dd'); return d >= k.starts_on && d <= k.ends_on }).map((k) => (
          <p key={k.id} className="mb-1 flex items-center gap-1.5 px-1 text-sm text-muted"><Palmtree className="h-3.5 w-3.5" />{k.title}</p>
        ))}
        {daySegs.length === 0 ? <p className="px-1 pb-1 text-sm text-muted">{tr("Nothing planned — free all day.")}</p> : (
          <ul>
            {daySegs.map((g, i) => {
              const one = g.kind === 'oneoff'
              const click = one ? (onBlock && (() => { const b = blocks.find((x) => x.id === g.id); if (b) onBlock(b) })) : (onWeekly && (() => { const s = schedules.find((x) => x.id === g.id); if (s) onWeekly(s) }))
              return (
                <li key={i}>
                  <button type="button" onClick={click || undefined} disabled={!click} data-kind={g.kind} data-replaced={g.replaced ? '1' : undefined}
                    className={clsx('flex w-full items-center gap-2 rounded-xl px-1 py-1.5 text-left text-sm enabled:hover:bg-soft disabled:cursor-default', g.replaced && 'opacity-45')}>
                    <span className="h-7 w-1 shrink-0 rounded-full" style={{ background: g.state === 'available' ? 'var(--success, #16a34a)' : color, opacity: one ? 1 : 0.55 }} />
                    <span className="w-[6.5rem] shrink-0 tabular-nums text-muted">{minRange(g.from, g.to)}</span>
                    <span className={clsx('min-w-0 flex-1 truncate font-medium', g.replaced && 'line-through')}>{g.title}</span>
                    <span className="shrink-0 text-[11px] text-muted">{g.replaced ? 'replaced' : one ? tr("just this day") : tr("every week")}</span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </div>
  )
}

const isSameMonthStr = (a: Date, b: Date) => a.getMonth() === b.getMonth()
const minLabel = (m: number) => timeLabel(`${Math.floor(m / 60) % 24}:${String(m % 60).padStart(2, '0')}`)

export function ShiftSheet({ open, onClose, schedule, memberId }: { open: boolean; onClose: () => void; schedule?: RecurringSchedule | null; memberId: string }) {
  const { hid, tz } = useHH()
  const invalidate = useInvalidate()
  const today = todayStr(tz)
  const blank = { title: tr("Work"), days: [1, 2, 3, 4, 5], start: '09:00', end: '17:00', state: 'unavailable' as AvailabilityState, location: '', from: today, until: '', noEnd: true }
  const [f, setF] = useState(blank)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!open) return
    setF(schedule ? {
      title: schedule.title, days: schedule.days_of_week, start: schedule.start_time.slice(0, 5), end: schedule.end_time.slice(0, 5),
      state: schedule.state === 'available' ? 'unavailable' : schedule.state, location: schedule.location ?? '',
      from: schedule.effective_from, until: lastDay(schedule.effective_to) ?? '', noEnd: !schedule.effective_to,
    } : blank)
  }, [open, schedule?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const overnight = f.start && f.end && isOvernight({ start_time: f.start, end_time: f.end })
  const same = f.start === f.end
  const hours = overnight ? (1440 - toMin(f.start) + toMin(f.end)) / 60 : (toMin(f.end) - toMin(f.start)) / 60
  // an item that has started keeps its first day; changes to it apply from today
  const started = !!schedule && schedule.effective_from < today
  const badDates = (!started && f.from < today) || (!f.noEnd && (!f.until || f.until < (started ? today : f.from)))
  const toggleDay = (d: number) => setF({ ...f, days: f.days.includes(d) ? f.days.filter((x) => x !== d) : [...f.days, d].sort() })

  async function save() {
    if (!f.days.length) { toast.error(tr("Pick at least one day.")); return }
    if (same) { toast.error(tr("Start and end can’t be the same time.")); return }
    if (badDates) { toast.error(tr("Check the dates: the last day can’t be before the first.")); return }
    const until = f.noEnd ? null : f.until
    setBusy(true)
    try {
      if (schedule) {
        must(await supabase.rpc('update_recurring_schedule', { p_schedule: schedule.id, p_title: f.title.trim(), p_days: f.days, p_start: f.start, p_end: f.end, p_state: f.state, p_location: f.location || null, p_from: started ? null : f.from, p_until: until, p_dates: true }))
        toast.success(started ? tr("Saved — applies from today") : tr("Saved"))
      } else {
        must(await supabase.from('recurring_schedules').insert({ household_id: hid, member_id: memberId, title: f.title.trim(), days_of_week: f.days, start_time: f.start, end_time: f.end, state: f.state, location: f.location || null, effective_from: f.from, effective_to: until ? endAfter(until) : null }).select())
        toast.success(f.from > today ? tr("Added — starts {v}", { v: format(new Date(f.from + 'T12:00:00'), 'MMM d') }) : tr("Added to the weekly schedule"))
      }
      invalidate(); onClose()
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  async function end() {
    if (!schedule || !confirm(tr("Remove “{schedule}” from the weekly schedule? Past weeks stay in history.", { schedule: schedule.title }))) return
    setBusy(true)
    try { must(await supabase.rpc('end_recurring_schedule', { p_schedule: schedule.id })); invalidate(); toast.success(tr("Removed")); onClose() }
    catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }

  return (
    <Sheet open={open} onClose={onClose} title={schedule ? tr("Edit weekly schedule") : tr("Add weekly schedule")} footer={
      <div className="flex gap-2">
        {schedule && <Button variant="danger" onClick={end} disabled={busy}>{tr("Remove")}</Button>}
        <Button className="flex-1" size="lg" onClick={save} loading={busy} disabled={!f.title.trim() || !f.days.length || same || badDates}>{tr("Save")}</Button>
      </div>
    }>
      <div className="-mx-1 mb-3 flex gap-2 overflow-x-auto px-1 pb-1">
        {PRESETS.map((p) => <Chip key={p.title} active={f.title === p.title} onClick={() => setF({ ...f, title: p.title })}><p.icon className="h-4 w-4" />{p.title}</Chip>)}
      </div>
      <Field label={tr("Name")}><input className="input" value={f.title} maxLength={120} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder={tr("Work")} /></Field>
      <span className="label">{tr("Days")}</span>
      <div className="mb-2 flex justify-between gap-1">
        {WEEK.map((d) => (
          <button key={d} type="button" onClick={() => toggleDay(d)} aria-pressed={f.days.includes(d)}
            className={clsx('h-10 w-10 rounded-full text-sm font-semibold transition', f.days.includes(d) ? 'bg-accent text-accent-fg' : 'glass text-ink')}>
            {DAY_NAMES[d].slice(0, 2)}
          </button>
        ))}
      </div>
      <div className="mb-4 flex gap-2 text-sm">
        {([[tr("Mon–Fri"), [1, 2, 3, 4, 5]], [tr("Weekends"), [0, 6]], [tr("Every day"), [0, 1, 2, 3, 4, 5, 6]]] as const).map(([l, d]) => (
          <button key={l} type="button" className="rounded-full bg-soft px-3 py-1.5 font-medium" onClick={() => setF({ ...f, days: [...d] })}>{l}</button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label={tr("Start time")}><input type="time" className="input" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} /></Field>
        <Field label={tr("End time")}><input type="time" className="input" value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} /></Field>
      </div>
      {!same && <p className="-mt-2 mb-4 px-1 text-sm text-muted">{overnight ? tr("Overnight · ends the next morning · {hours}h", { hours: hours }) : `${hours}h`}</p>}
      <span className="label">{tr("When")}</span>
      <div className="grid grid-cols-2 gap-3">
        <Field label={tr("First day")}>
          {started
            ? <div className="input flex items-center text-muted">{tr("Started")} {format(new Date(f.from + 'T12:00:00'), 'MMM d')}</div>
            : <input type="date" className="input" min={today} value={f.from}
                onChange={(e) => setF({ ...f, from: e.target.value, until: f.until && f.until < e.target.value ? e.target.value : f.until })} />}
        </Field>
        <Field label={tr("Last day")}>
          {f.noEnd
            ? <button type="button" className="input text-left text-muted" onClick={() => setF({ ...f, noEnd: false, until: f.until || f.from })}>{tr("No end date")}</button>
            : <input type="date" className="input" min={started ? today : f.from} value={f.until} onChange={(e) => setF({ ...f, until: e.target.value })} />}
        </Field>
      </div>
      <label className="-mt-2 mb-2 flex items-center gap-2 px-1 text-sm">
        <input type="checkbox" checked={f.noEnd} onChange={(e) => setF({ ...f, noEnd: e.target.checked, until: e.target.checked ? '' : (f.until || f.from) })} />
        {tr("Keeps going (no end date)")}
      </label>
      {!badDates && (
        <p className="mb-4 px-1 text-sm text-muted">
          {weekdaysLabel(f.days.length ? f.days : [1])}
          {f.noEnd
            ? (f.from > today ? tr(" · from {v}", { v: format(new Date(f.from + 'T12:00:00'), 'EEE, MMM d') }) : ' · every week from now on')
            : tr(" · {from} – {v} ({until} week{until2})", { from: format(new Date((started ? today : f.from) + 'T12:00:00'), 'MMM d'), v: format(new Date(f.until + 'T12:00:00'), 'MMM d'), until: weeksBetween(started ? today : f.from, f.until), until2: weeksBetween(started ? today : f.from, f.until) === 1 ? '' : 's' })}
        </p>
      )}
      <Field label={tr("During this I’m")}>
        <Segmented value={f.state} onChange={(v) => setF({ ...f, state: v })}
          options={[{ value: 'unavailable', label: tr("Can’t help") }, { value: 'busy', label: tr("Busy, reachable") }]} />
      </Field>
      <Field label={tr("Where (optional)")}><input className="input" value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} placeholder={tr("Office, school…")} /></Field>
      {started && <p className="text-xs text-muted">{tr("Changes to days or hours apply from today. Earlier weeks keep the old times.")}</p>}
    </Sheet>
  )
}

/** One date is different: day off, or different hours that day. The weekly schedule stays the same. */
function OneDaySheet({ schedules, initial, memberId, onClose }: { schedules: RecurringSchedule[]; initial: RecurringSchedule; memberId: string; onClose: () => void }) {
  const { hid, tz } = useHH()
  const invalidate = useInvalidate()
  const [sid, setSid] = useState(initial.id)
  const s = schedules.find((x) => x.id === sid) ?? initial
  const [mode, setMode] = useState<'off' | 'hours'>('off')
  const [date, setDate] = useState(() => nextDateFor(s, tz))
  const [start, setStart] = useState(s.start_time.slice(0, 5))
  const [end, setEnd] = useState(s.end_time.slice(0, 5))
  const [busy, setBusy] = useState(false)
  useEffect(() => { setDate(nextDateFor(s, tz)); setStart(s.start_time.slice(0, 5)); setEnd(s.end_time.slice(0, 5)) }, [sid]) // eslint-disable-line react-hooks/exhaustive-deps
  const dow = new Date(date + 'T12:00:00').getDay()
  const scheduled = s.days_of_week.includes(dow)

  async function save() {
    setBusy(true)
    try {
      if (scheduled) {
        const r = await supabase.from('schedule_exceptions').insert({ household_id: hid, schedule_id: s.id, on_date: date, note: mode === 'off' ? tr("Day off") : tr("Different hours") }).select()
        if (r.error && r.error.code !== '23505') throw r.error
      }
      if (mode === 'hours') {
        const from = localToIso(date, start, tz)
        const nextDay = toMin(end) <= toMin(start)
        const toDate = nextDay ? format(new Date(+new Date(date + 'T12:00:00') + 86400000), 'yyyy-MM-dd') : date
        must(await supabase.from('availability_blocks').insert({ household_id: hid, member_id: memberId, starts_at: from, ends_at: localToIso(toDate, end, tz), state: s.state, note: s.title }).select())
      }
      invalidate()
      toast.success(mode === 'off' ? tr("Off on {v}", { v: format(new Date(date + 'T12:00:00'), 'EEE, MMM d') }) : tr("Hours changed for that day"))
      onClose()
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }

  return (
    <Sheet open onClose={onClose} title={tr("Change a day")} footer={<Button className="w-full" size="lg" onClick={save} loading={busy} disabled={!date || (mode === 'off' && !scheduled)}>{tr("Save")}</Button>}>
      {schedules.length > 1 && (
        <div className="-mx-1 mb-3 flex gap-2 overflow-x-auto px-1 pb-1">
          {schedules.map((x) => <Chip key={x.id} active={x.id === sid} onClick={() => setSid(x.id)}>{x.title}</Chip>)}
        </div>
      )}
      <div className="mb-4"><Segmented value={mode} onChange={setMode} options={[{ value: 'off', label: tr("Day off") }, { value: 'hours', label: tr("Different hours") }]} /></div>
      <Field label={tr("Date")} hint={scheduled ? tr("Usually {s} {s2}", { s: s.title, s2: shiftTimes(s) }) : `No ${s.title.toLowerCase()} on ${DAY_NAMES[dow]}s`}>
        <input type="date" className="input" min={todayStr(tz)} value={date} onChange={(e) => setDate(e.target.value)} />
      </Field>
      {mode === 'hours' && (
        <div className="grid grid-cols-2 gap-3">
          <Field label={tr("Starts")}><input type="time" className="input" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
          <Field label={tr("Ends")}><input type="time" className="input" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
        </div>
      )}
      <p className="px-1 text-sm text-muted">{tr("Only this date changes. Every other week stays the same.")}</p>
    </Sheet>
  )
}

function nextDateFor(s: RecurringSchedule, tz: string) {
  const now = nowIn(tz)
  for (let i = 0; i < 7; i++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i, 12)
    if (s.days_of_week.includes(d.getDay())) return format(d, 'yyyy-MM-dd')
  }
  return todayStr(tz)
}
