import clsx from 'clsx'
import { useQueryClient } from '@tanstack/react-query'
import { format } from 'date-fns'
import { Briefcase, CalendarOff, Clock, Dumbbell, GraduationCap, Plus, Trash2, Trophy, Undo2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { toast } from 'sonner'
import { useHH } from '../app/household'
import { Avatar, Button, Chip, Empty, Field, List, ListRow, PageHeader, SectionTitle, Segmented, Sheet } from '../components/ui'
import { BlockSheet } from '../components/calendar'
import { useBlocks, useSchedules } from '../lib/queries'
import { supabase } from '../lib/supabase'
import { errorMessage, must } from '../lib/errors'
import { DAY_NAMES, fmtWhen, inTz, localToIso, nowIn, timeLabel, todayStr } from '../lib/time'
import { dateRangeLabel, endAfter, isOvernight, lastDay, shiftTimes, toMin, weekdaysLabel, weeksBetween, weekSegments } from '../lib/schedule'
import type { AvailabilityState, Member, RecurringSchedule } from '../lib/types'

/** Same rule as the database: yourself; adults for kids and people without a login; admins for anyone. */
export function canManage(me: Member | null, isAdmin: boolean, m: Member | undefined) {
  return !!m && !!me && (m.id === me.id || isAdmin || (me.kind === 'adult' && (m.kind === 'child' || !m.user_id)))
}

const PRESETS = [
  { title: 'Work', icon: Briefcase },
  { title: 'School', icon: GraduationCap },
  { title: 'Practice', icon: Trophy },
  { title: 'Gym', icon: Dumbbell },
]
const MON_FIRST = [1, 2, 3, 4, 5, 6, 0]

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
  const [sheet, setSheet] = useState<null | { kind: 'shift'; schedule?: RecurringSchedule | null } | { kind: 'day'; schedule: RecurringSchedule } | { kind: 'block' }>(null)

  if (!person) return null
  const all = (sched.data?.schedules ?? []).filter((s) => s.member_id === person.id && (!s.effective_to || (s.effective_to > today && s.effective_to > s.effective_from)))
    .sort((a, b) => a.start_time.localeCompare(b.start_time))
  // running now vs starting later (e.g. classes from January)
  const mine = all.filter((s) => s.effective_from <= today)
  const later = all.filter((s) => s.effective_from > today).sort((a, b) => a.effective_from.localeCompare(b.effective_from))
  const exceptions = (sched.data?.exceptions ?? []).filter((e) => e.on_date >= today && all.some((s) => s.id === e.schedule_id))
  const oneOffs = (blocks.data ?? []).filter((b) => b.member_id === person.id && b.ends_at > new Date().toISOString())
  const people = members.filter((m) => canManage(me, isAdmin, m) || m.id === person.id)
  const isMe = person.id === me?.id

  async function unskip(id: string) {
    try { must(await supabase.from('schedule_exceptions').delete().eq('id', id).select()); invalidate(); toast.success('Back on the schedule') }
    catch (e) { toast.error(errorMessage(e)) }
  }
  async function delBlock(id: string) {
    try { must(await supabase.from('availability_blocks').delete().eq('id', id).select()); invalidate(); toast.success('Removed') }
    catch (e) { toast.error(errorMessage(e)) }
  }

  return (
    <div className="pb-8">
      <PageHeader back title={isMe ? 'My schedule' : `${person.display_name}’s schedule`}
        subtitle="Weekly times you can’t help. The family sees you as busy then." />

      {people.length > 1 && (
        <div className="no-scrollbar -mx-5 mb-4 flex gap-2 overflow-x-auto px-5 pb-1">
          {people.map((m) => (
            <Chip key={m.id} active={m.id === person.id} onClick={() => nav(m.id === me?.id ? '/schedule' : `/schedule/${m.id}`, { replace: true })}>
              <Avatar member={m} size={20} />{m.id === me?.id ? 'Me' : m.display_name}
            </Chip>
          ))}
        </div>
      )}

      <WeekGrid schedules={mine} color={person.color} />

      <SectionTitle action={editable && all.length > 0 && <button className="font-semibold text-ink" onClick={() => setSheet({ kind: 'shift' })}>+ Add</button>}>Every week</SectionTitle>
      {all.length === 0 ? (
        <div className="card">
          <Empty icon={<Briefcase />} title={isMe ? 'Add your work or school hours' : 'No weekly schedule yet'}
            action={editable && <Button onClick={() => setSheet({ kind: 'shift' })}><Plus className="h-4 w-4" />Add weekly schedule</Button>}>
            e.g. Work, Mon–Fri, 9 AM–5 PM. Homebase won’t suggest {isMe ? 'you' : 'them'} for tasks during it.
          </Empty>
        </div>
      ) : mine.length === 0 ? (
        <p className="card px-4 py-3 text-sm text-muted">Nothing this week.</p>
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
          <SectionTitle>Coming up</SectionTitle>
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
      {editable && all.length > 0 && (
        <div className="mt-3 grid grid-cols-2 gap-2.5">
          <Button variant="secondary" onClick={() => setSheet({ kind: 'day', schedule: mine[0] ?? all[0] })}>
            Change a day
          </Button>
          <Button variant="secondary" onClick={() => setSheet({ kind: 'block' })}>Time off</Button>
        </div>
      )}

      {(exceptions.length > 0 || oneOffs.length > 0) && (
        <>
          <SectionTitle>Changes coming up</SectionTitle>
          <List>
            {exceptions.map((e) => {
              const s = all.find((x) => x.id === e.schedule_id)!
              return (
                <ListRow key={e.id} chevron={false} icon={<CalendarOff />}
                  label={`No ${s.title.toLowerCase()} · ${format(new Date(e.on_date + 'T12:00:00'), 'EEE, MMM d')}`}
                  sub={e.note ?? 'Day off'}
                  right={editable && <button aria-label="Undo" onClick={() => unskip(e.id)} className="rounded-full p-2 text-muted"><Undo2 className="h-4 w-4" /></button>} />
              )
            })}
            {oneOffs.map((b) => (
              <ListRow key={b.id} chevron={false} icon={<Clock />}
                label={b.note || (b.state === 'available' ? 'Free' : 'Busy')}
                sub={`${fmtWhen(b.starts_at, tz)} – ${format(inTz(b.ends_at, tz), 'h:mm a')}${b.state === 'available' ? ' · free (override)' : ''}`}
                right={editable && <button aria-label="Remove" onClick={() => delBlock(b.id)} className="rounded-full p-2 text-muted"><Trash2 className="h-4 w-4" /></button>} />
            ))}
          </List>
        </>
      )}

      <ShiftSheet open={sheet?.kind === 'shift'} schedule={sheet?.kind === 'shift' ? sheet.schedule : null} memberId={person.id} onClose={() => setSheet(null)} />
      {sheet?.kind === 'day' && <OneDaySheet schedules={all} initial={sheet.schedule} memberId={person.id} onClose={() => setSheet(null)} />}
      <BlockSheet open={sheet?.kind === 'block'} memberId={person.id} onClose={() => setSheet(null)} />
    </div>
  )
}

function rowSub(s: RecurringSchedule, today: string) {
  const range = dateRangeLabel(s, today)
  // for items starting later the dates matter most, so they go first (the row truncates)
  if (s.effective_from > today) return `${range} · ${weekdaysLabel(s.days_of_week)} · ${shiftTimes(s)}`
  return `${weekdaysLabel(s.days_of_week)} · ${shiftTimes(s)}${s.state === 'busy' ? ' · reachable' : ''}${s.location ? ` · ${s.location}` : ''}${range ? ` · ${range}` : ''}`
}

/** Mon–Sun columns with the shifts drawn as blocks. */
function WeekGrid({ schedules, color }: { schedules: RecurringSchedule[]; color: string }) {
  const segs = schedules.flatMap((s) => weekSegments(s).map((g) => ({ ...g, s })))
  let lo = 7 * 60, hi = 19 * 60
  for (const g of segs) { lo = Math.min(lo, g.from); hi = Math.max(hi, g.to) }
  lo = Math.floor(lo / 60) * 60; hi = Math.ceil(hi / 60) * 60
  const span = hi - lo
  const H = 220
  const hours = Array.from({ length: span / 60 + 1 }, (_, i) => lo + i * 60).filter((_, i, a) => a.length <= 10 || i % 3 === 0)
  return (
    <div className="glass rounded-[24px] p-3 pr-2" aria-label="Week view">
      <div className="ml-9 grid grid-cols-7 gap-1 pb-1.5 text-center text-[11px] font-semibold uppercase text-muted">
        {MON_FIRST.map((d) => <span key={d}>{DAY_NAMES[d].slice(0, 2)}</span>)}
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
          {MON_FIRST.map((_, col) => (
            <div key={col} className="relative rounded-lg bg-soft">
              {segs.filter((g) => g.col === col).map((g, i) => (
                <div key={i} title={`${g.s.title} ${shiftTimes(g.s)}`}
                  className={clsx('absolute inset-x-0.5 overflow-hidden rounded-md px-0.5 pt-0.5 text-[9px] font-semibold leading-tight text-white', g.s.state === 'busy' && 'opacity-60')}
                  style={{ top: ((g.from - lo) / span) * H, height: Math.max(10, ((g.to - g.from) / span) * H), background: color }}>
                  {g.to - g.from >= 90 ? g.s.title : ''}
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

export function ShiftSheet({ open, onClose, schedule, memberId }: { open: boolean; onClose: () => void; schedule?: RecurringSchedule | null; memberId: string }) {
  const { hid, tz } = useHH()
  const invalidate = useInvalidate()
  const today = todayStr(tz)
  const blank = { title: 'Work', days: [1, 2, 3, 4, 5], start: '09:00', end: '17:00', state: 'unavailable' as AvailabilityState, location: '', from: today, until: '', noEnd: true }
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
    if (!f.days.length) { toast.error('Pick at least one day.'); return }
    if (same) { toast.error('Start and end can’t be the same time.'); return }
    if (badDates) { toast.error('Check the dates: the last day can’t be before the first.'); return }
    const until = f.noEnd ? null : f.until
    setBusy(true)
    try {
      if (schedule) {
        must(await supabase.rpc('update_recurring_schedule', { p_schedule: schedule.id, p_title: f.title.trim(), p_days: f.days, p_start: f.start, p_end: f.end, p_state: f.state, p_location: f.location || null, p_from: started ? null : f.from, p_until: until, p_dates: true }))
        toast.success(started ? 'Saved — applies from today' : 'Saved')
      } else {
        must(await supabase.from('recurring_schedules').insert({ household_id: hid, member_id: memberId, title: f.title.trim(), days_of_week: f.days, start_time: f.start, end_time: f.end, state: f.state, location: f.location || null, effective_from: f.from, effective_to: until ? endAfter(until) : null }).select())
        toast.success(f.from > today ? `Added — starts ${format(new Date(f.from + 'T12:00:00'), 'MMM d')}` : 'Added to the weekly schedule')
      }
      invalidate(); onClose()
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  async function end() {
    if (!schedule || !confirm(`Remove “${schedule.title}” from the weekly schedule? Past weeks stay in history.`)) return
    setBusy(true)
    try { must(await supabase.rpc('end_recurring_schedule', { p_schedule: schedule.id })); invalidate(); toast.success('Removed'); onClose() }
    catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }

  return (
    <Sheet open={open} onClose={onClose} title={schedule ? 'Edit weekly schedule' : 'Add weekly schedule'} footer={
      <div className="flex gap-2">
        {schedule && <Button variant="danger" onClick={end} disabled={busy}>Remove</Button>}
        <Button className="flex-1" size="lg" onClick={save} loading={busy} disabled={!f.title.trim() || !f.days.length || same || badDates}>Save</Button>
      </div>
    }>
      <div className="-mx-1 mb-3 flex gap-2 overflow-x-auto px-1 pb-1">
        {PRESETS.map((p) => <Chip key={p.title} active={f.title === p.title} onClick={() => setF({ ...f, title: p.title })}><p.icon className="h-4 w-4" />{p.title}</Chip>)}
      </div>
      <Field label="Name"><input className="input" value={f.title} maxLength={120} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="Work" /></Field>
      <span className="label">Days</span>
      <div className="mb-2 flex justify-between gap-1">
        {MON_FIRST.map((d) => (
          <button key={d} type="button" onClick={() => toggleDay(d)} aria-pressed={f.days.includes(d)}
            className={clsx('h-10 w-10 rounded-full text-sm font-semibold transition', f.days.includes(d) ? 'bg-accent text-accent-fg' : 'glass text-ink')}>
            {DAY_NAMES[d].slice(0, 2)}
          </button>
        ))}
      </div>
      <div className="mb-4 flex gap-2 text-sm">
        {([['Mon–Fri', [1, 2, 3, 4, 5]], ['Weekends', [0, 6]], ['Every day', [0, 1, 2, 3, 4, 5, 6]]] as const).map(([l, d]) => (
          <button key={l} type="button" className="rounded-full bg-soft px-3 py-1.5 font-medium" onClick={() => setF({ ...f, days: [...d] })}>{l}</button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Start time"><input type="time" className="input" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} /></Field>
        <Field label="End time"><input type="time" className="input" value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} /></Field>
      </div>
      {!same && <p className="-mt-2 mb-4 px-1 text-sm text-muted">{overnight ? `Overnight · ends the next morning · ${hours}h` : `${hours}h`}</p>}
      <span className="label">When</span>
      <div className="grid grid-cols-2 gap-3">
        <Field label="First day">
          {started
            ? <div className="input flex items-center text-muted">Started {format(new Date(f.from + 'T12:00:00'), 'MMM d')}</div>
            : <input type="date" className="input" min={today} value={f.from}
                onChange={(e) => setF({ ...f, from: e.target.value, until: f.until && f.until < e.target.value ? e.target.value : f.until })} />}
        </Field>
        <Field label="Last day">
          {f.noEnd
            ? <button type="button" className="input text-left text-muted" onClick={() => setF({ ...f, noEnd: false, until: f.until || f.from })}>No end date</button>
            : <input type="date" className="input" min={started ? today : f.from} value={f.until} onChange={(e) => setF({ ...f, until: e.target.value })} />}
        </Field>
      </div>
      <label className="-mt-2 mb-2 flex items-center gap-2 px-1 text-sm">
        <input type="checkbox" checked={f.noEnd} onChange={(e) => setF({ ...f, noEnd: e.target.checked, until: e.target.checked ? '' : (f.until || f.from) })} />
        Keeps going (no end date)
      </label>
      {!badDates && (
        <p className="mb-4 px-1 text-sm text-muted">
          {weekdaysLabel(f.days.length ? f.days : [1])}
          {f.noEnd
            ? (f.from > today ? ` · from ${format(new Date(f.from + 'T12:00:00'), 'EEE, MMM d')}` : ' · every week from now on')
            : ` · ${format(new Date((started ? today : f.from) + 'T12:00:00'), 'MMM d')} – ${format(new Date(f.until + 'T12:00:00'), 'MMM d')} (${weeksBetween(started ? today : f.from, f.until)} week${weeksBetween(started ? today : f.from, f.until) === 1 ? '' : 's'})`}
        </p>
      )}
      <Field label="During this I’m">
        <Segmented value={f.state} onChange={(v) => setF({ ...f, state: v })}
          options={[{ value: 'unavailable', label: 'Can’t help' }, { value: 'busy', label: 'Busy, reachable' }]} />
      </Field>
      <Field label="Where (optional)"><input className="input" value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} placeholder="Office, school…" /></Field>
      {started && <p className="text-xs text-muted">Changes to days or hours apply from today. Earlier weeks keep the old times.</p>}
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
        const r = await supabase.from('schedule_exceptions').insert({ household_id: hid, schedule_id: s.id, on_date: date, note: mode === 'off' ? 'Day off' : 'Different hours' }).select()
        if (r.error && r.error.code !== '23505') throw r.error
      }
      if (mode === 'hours') {
        const from = localToIso(date, start, tz)
        const nextDay = toMin(end) <= toMin(start)
        const toDate = nextDay ? format(new Date(+new Date(date + 'T12:00:00') + 86400000), 'yyyy-MM-dd') : date
        must(await supabase.from('availability_blocks').insert({ household_id: hid, member_id: memberId, starts_at: from, ends_at: localToIso(toDate, end, tz), state: s.state, note: s.title }).select())
      }
      invalidate()
      toast.success(mode === 'off' ? `Off on ${format(new Date(date + 'T12:00:00'), 'EEE, MMM d')}` : 'Hours changed for that day')
      onClose()
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }

  return (
    <Sheet open onClose={onClose} title="Change a day" footer={<Button className="w-full" size="lg" onClick={save} loading={busy} disabled={!date || (mode === 'off' && !scheduled)}>Save</Button>}>
      {schedules.length > 1 && (
        <div className="-mx-1 mb-3 flex gap-2 overflow-x-auto px-1 pb-1">
          {schedules.map((x) => <Chip key={x.id} active={x.id === sid} onClick={() => setSid(x.id)}>{x.title}</Chip>)}
        </div>
      )}
      <div className="mb-4"><Segmented value={mode} onChange={setMode} options={[{ value: 'off', label: 'Day off' }, { value: 'hours', label: 'Different hours' }]} /></div>
      <Field label="Date" hint={scheduled ? `Usually ${s.title} ${shiftTimes(s)}` : `No ${s.title.toLowerCase()} on ${DAY_NAMES[dow]}s`}>
        <input type="date" className="input" min={todayStr(tz)} value={date} onChange={(e) => setDate(e.target.value)} />
      </Field>
      {mode === 'hours' && (
        <div className="grid grid-cols-2 gap-3">
          <Field label="Starts"><input type="time" className="input" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
          <Field label="Ends"><input type="time" className="input" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
        </div>
      )}
      <p className="px-1 text-sm text-muted">Only this date changes. Every other week stays the same.</p>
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
