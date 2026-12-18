import { useQueryClient } from '@tanstack/react-query'
import { format } from '../lib/dates'
import { AlertTriangle } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { supabase } from '../lib/supabase'
import { errorMessage, isConflict, must } from '../lib/errors'
import { DAY_NAMES, fmtTime, inTz, isoToLocalParts, localToIso, nowIn, todayStr } from '../lib/time'
import type { AvailabilityBlock, AvailabilityState, CalendarEvent, Commitment, RecurringSchedule } from '../lib/types'
import { useHH } from '../app/household'
import { Button, Chip, Field, Sheet, Toggle } from './ui'
import { tr } from '../lib/i18n'

const EVENT_TYPES = ['event', 'school', 'pickup', 'appointment', 'activity', 'errand', 'holiday', 'other']

function useInvalidateCalendar() {
  const qc = useQueryClient()
  return () => ['events', 'busy', 'blocks', 'schedules', 'suggest', 'available-now'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
}

/** Warn about overlapping commitments for the chosen member. */
function ConflictWarning({ memberId, from, to, ignoreId }: { memberId: string | null; from: string | null; to: string | null; ignoreId?: string }) {
  const { hid, tz } = useHH()
  const [items, setItems] = useState<Commitment[]>([])
  useEffect(() => {
    let live = true
    if (!memberId || !from || !to || to <= from) { setItems([]); return }
    supabase.rpc('household_busy', { p_household: hid, p_from: from, p_to: to }).then(({ data }) => {
      if (live) setItems(((data ?? []) as Commitment[]).filter((c) => c.member_id === memberId && c.source_id !== ignoreId))
    })
    return () => { live = false }
  }, [hid, memberId, from, to, ignoreId])
  if (!items.length) return null
  return (
    <div className="mb-3 flex gap-2 rounded-2xl bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-900/30 dark:text-amber-200">
      <AlertTriangle className="h-4 w-4 shrink-0" />
      <div><b>{tr("Conflicts:")}</b> {items.map((c) => `${c.title} (${fmtTime(c.starts_at, tz)}–${fmtTime(c.ends_at, tz)})`).join(', ')}</div>
    </div>
  )
}

export function EventSheet({ open, onClose, event, defaultDate }: { open: boolean; onClose: () => void; event?: CalendarEvent | null; defaultDate?: string }) {
  const { hid, tz, members, me } = useHH()
  const invalidate = useInvalidateCalendar()
  const [f, setF] = useState(() => init())
  const [busy, setBusy] = useState(false)
  function init() {
    const s = isoToLocalParts(event?.starts_at, tz), e = isoToLocalParts(event?.ends_at, tz)
    const date = s.date || defaultDate || todayStr(tz)
    return {
      title: event?.title ?? '', type: event?.event_type ?? 'event', date, start: s.time || format(new Date(nowIn(tz).getTime() + 3600000), 'HH:00'),
      endDate: e.date || date, end: e.time || '', allDay: event?.all_day ?? false, location: event?.location ?? '',
      owner: event ? (event.owner_member_id ?? '') : (me?.id ?? ''), related: event?.related_member_id ?? '',
      visibility: event?.visibility ?? 'household', blocks: event?.blocks_availability ?? true, description: event?.description ?? '',
    }
  }
  useEffect(() => { if (open) setF(init()) }, [open, event?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k: string, v: unknown) => setF((x) => ({ ...x, [k]: v }))
  const startIso = f.date ? localToIso(f.date, f.allDay ? '00:00' : f.start, tz) : null
  const endIso = f.allDay ? localToIso(f.endDate || f.date, '23:59', tz)
    : f.end ? localToIso(f.endDate || f.date, f.end, tz) : startIso ? new Date(+new Date(startIso) + 3600000).toISOString() : null

  async function save() {
    if (endIso && startIso && endIso < startIso) { toast.error(tr("The end must be after the start.")); return }
    setBusy(true)
    const row = {
      household_id: hid, title: f.title.trim(), event_type: f.type, starts_at: startIso, ends_at: endIso, all_day: f.allDay,
      location: f.location || null, owner_member_id: f.owner || null, related_member_id: f.related || null,
      visibility: f.owner ? f.visibility : 'household', blocks_availability: f.blocks, description: f.description || null,
    }
    try {
      if (event) {
        // only save if nobody changed it meanwhile
        const res = await supabase.from('calendar_events').update(row).eq('id', event.id).eq('version', event.version).select()
        const rows = must(res) as CalendarEvent[]
        if (!rows.length) throw { code: 'P0409' }
      } else {
        must(await supabase.from('calendar_events').insert({ ...row, source: 'homebase' }).select())
      }
      invalidate()
      toast.success(event ? tr("Event updated") : tr("Event added"))
      onClose()
    } catch (e) {
      toast.error(errorMessage(e))
      if (isConflict(e)) { invalidate(); onClose() }
    } finally { setBusy(false) }
  }
  async function remove() {
    if (!event || !confirm(tr("Delete “{event}”?", { event: event.title }))) return
    setBusy(true)
    try {
      must(await supabase.from('calendar_events').delete().eq('id', event.id).select())
      invalidate(); toast.success(tr("Event deleted")); onClose()
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }

  return (
    <Sheet open={open} onClose={onClose} title={event ? tr("Edit event") : tr("Add to calendar")} footer={
      <div className="flex gap-2">
        {event && <Button variant="ghost" className="text-red-600" onClick={remove} disabled={busy}>{tr("Delete")}</Button>}
        <Button className="flex-1" onClick={save} loading={busy} disabled={!f.title.trim()}>{tr("Save")}</Button>
      </div>
    }>
      <Field label={tr("Title")}><input className="input" autoFocus value={f.title} onChange={(e) => set('title', e.target.value)} placeholder={tr("Dentist appointment")} /></Field>
      <div className="-mx-1 mb-3 flex gap-2 overflow-x-auto px-1 pb-1">
        {EVENT_TYPES.map((t) => <Chip key={t} active={f.type === t} onClick={() => set('type', t)}>{t[0].toUpperCase() + t.slice(1)}</Chip>)}
      </div>
      <Toggle checked={f.allDay} onChange={(v) => set('allDay', v)} label={tr("All day")} />
      <div className="grid grid-cols-2 gap-3">
        <Field label={tr("Starts")}><input type="date" className="input" value={f.date} onChange={(e) => { set('date', e.target.value); if (!f.endDate || f.endDate < e.target.value) set('endDate', e.target.value) }} /></Field>
        {!f.allDay && <Field label={tr("Time")}><input type="time" className="input" value={f.start} onChange={(e) => set('start', e.target.value)} /></Field>}
        <Field label={tr("Ends")}><input type="date" className="input" value={f.endDate} onChange={(e) => set('endDate', e.target.value)} /></Field>
        {!f.allDay && <Field label={tr("Time")}><input type="time" className="input" value={f.end} placeholder="+1h" onChange={(e) => set('end', e.target.value)} /></Field>}
      </div>
      <Field label={tr("Location")}><input className="input" value={f.location} onChange={(e) => set('location', e.target.value)} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label={tr("Whose calendar")}>
          <select className="input" value={f.owner} onChange={(e) => set('owner', e.target.value)}>
            <option value="">{tr("Whole family")}</option>
            {members.map((m) => <option key={m.id} value={m.id}>{m.display_name}</option>)}
          </select>
        </Field>
        <Field label={tr("About")}>
          <select className="input" value={f.related} onChange={(e) => set('related', e.target.value)}>
            <option value="">—</option>
            {members.filter((m) => m.kind === 'child').map((m) => <option key={m.id} value={m.id}>{m.display_name}</option>)}
          </select>
        </Field>
      </div>
      <ConflictWarning memberId={f.owner || null} from={startIso} to={endIso} ignoreId={event?.id} />
      {f.owner && (
        <>
          <Toggle checked={f.blocks} onChange={(v) => set('blocks', v)} label={tr("Counts as busy")} description={tr("Used when suggesting who can help.")} />
          <Toggle checked={f.visibility === 'private'} onChange={(v) => set('visibility', v ? 'private' : 'household')} label={tr("Private details")} description={tr("Others only see that this time is busy.")} />
        </>
      )}
      <Field label={tr("Notes")}><textarea className="input min-h-16" value={f.description} onChange={(e) => set('description', e.target.value)} /></Field>
    </Sheet>
  )
}

export function BlockSheet({ open, onClose, memberId, defaultDate, block }: { open: boolean; onClose: () => void; memberId?: string; defaultDate?: string; block?: AvailabilityBlock | null }) {
  const { hid, tz, members, me } = useHH()
  const invalidate = useInvalidateCalendar()
  const [f, setF] = useState({ member: '', date: '', start: '13:00', endDate: '', end: '17:00', state: 'unavailable' as AvailabilityState, note: '' })
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!open) return
    if (block) {
      const s = inTz(block.starts_at, tz), e = inTz(block.ends_at, tz)
      setF({ member: block.member_id, date: format(s, 'yyyy-MM-dd'), start: format(s, 'HH:mm'), endDate: format(e, 'yyyy-MM-dd'), end: format(e, 'HH:mm'), state: block.state, note: block.note ?? '' })
      return
    }
    const d = defaultDate || todayStr(tz); setF({ member: memberId ?? me?.id ?? '', date: d, start: '13:00', endDate: d, end: '17:00', state: 'unavailable', note: '' })
  }, [open, block?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const from = f.date ? localToIso(f.date, f.start, tz) : null
  const to = f.endDate ? localToIso(f.endDate, f.end, tz) : null
  async function save() {
    if (!from || !to || to <= from) { toast.error(tr("The end must be after the start.")); return }
    setBusy(true)
    try {
      if (block) {
        must(await supabase.from('availability_blocks').update({ member_id: f.member, starts_at: from, ends_at: to, state: f.state, note: f.note || null }).eq('id', block.id).select())
        invalidate(); toast.success(tr("Saved")); onClose()
      } else {
        must(await supabase.from('availability_blocks').insert({ household_id: hid, member_id: f.member, starts_at: from, ends_at: to, state: f.state, note: f.note || null }).select())
        invalidate(); toast.success(f.state === 'available' ? tr("Marked as available") : tr("Time blocked")); onClose()
      }
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  async function remove() {
    if (!block || !confirm(tr("Remove this time?"))) return
    setBusy(true)
    try { must(await supabase.from('availability_blocks').delete().eq('id', block.id).select()); invalidate(); toast.success(tr("Removed")); onClose() }
    catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  return (
    <Sheet open={open} onClose={onClose} title={block ? tr("Edit time") : tr("Block out time")} footer={
      <div className="flex gap-2">
        {block && <Button variant="danger" onClick={remove} disabled={busy}>{tr("Remove")}</Button>}
        <Button className="flex-1" onClick={save} loading={busy}>{tr("Save")}</Button>
      </div>
    }>
      <Field label={tr("Who")}>
        <select className="input" value={f.member} onChange={(e) => setF({ ...f, member: e.target.value })}>
          {members.map((m) => <option key={m.id} value={m.id}>{m.display_name}</option>)}
        </select>
      </Field>
      <div className="mb-3 grid grid-cols-3 gap-2">
        {([['unavailable', tr("Unavailable")], ['busy', tr("Busy")], ['available', tr("Available (override)")]] as const).map(([s, l]) => (
          <button key={s} type="button" onClick={() => setF({ ...f, state: s })}
            className={`min-h-11 rounded-2xl px-2 text-sm font-semibold ring-1 ${f.state === s ? 'bg-accent text-accent-fg ring-accent' : 'bg-surface ring-line'}`}>{l}</button>
        ))}
      </div>
      {f.state === 'available' && <p className="muted -mt-1 mb-3 text-xs">{tr("Use this for a one-off change (e.g. a day off) — it overrides your weekly schedule for this window without editing it.")}</p>}
      <div className="grid grid-cols-2 gap-3">
        <Field label={tr("From")}><input type="date" className="input" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value, endDate: f.endDate < e.target.value ? e.target.value : f.endDate })} /></Field>
        <Field label={tr("Time")}><input type="time" className="input" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} /></Field>
        <Field label={tr("Until")}><input type="date" className="input" value={f.endDate} onChange={(e) => setF({ ...f, endDate: e.target.value })} /></Field>
        <Field label={tr("Time")}><input type="time" className="input" value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} /></Field>
      </div>
      <Field label={tr("What is it? (optional)")}><input className="input" value={f.note} placeholder={tr("Work, doctor, gym…")} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
    </Sheet>
  )
}

export function ScheduleSheet({ open, onClose, schedule, memberId }: { open: boolean; onClose: () => void; schedule?: RecurringSchedule | null; memberId?: string }) {
  const { hid, members, me } = useHH()
  const invalidate = useInvalidateCalendar()
  const [f, setF] = useState({ member: '', title: '', days: [1, 2, 3, 4, 5] as number[], start: '08:00', end: '15:00', state: 'unavailable' as AvailabilityState, location: '' })
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!open) return
    setF(schedule
      ? { member: schedule.member_id, title: schedule.title, days: schedule.days_of_week, start: schedule.start_time.slice(0, 5), end: schedule.end_time.slice(0, 5), state: schedule.state, location: schedule.location ?? '' }
      : { member: memberId ?? me?.id ?? '', title: '', days: [1, 2, 3, 4, 5], start: '08:00', end: '15:00', state: 'unavailable', location: '' })
  }, [open, schedule?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  async function save() {
    if (!f.days.length) { toast.error(tr("Pick at least one day.")); return }
    setBusy(true)
    try {
      if (schedule) {
        must(await supabase.rpc('update_recurring_schedule', { p_schedule: schedule.id, p_title: f.title, p_days: f.days, p_start: f.start, p_end: f.end, p_state: f.state, p_location: f.location || null }))
        toast.success(tr("Schedule updated from today on — past weeks keep the old times"))
      } else {
        must(await supabase.from('recurring_schedules').insert({ household_id: hid, member_id: f.member, title: f.title, days_of_week: f.days, start_time: f.start, end_time: f.end, state: f.state, location: f.location || null }).select())
        toast.success(tr("Weekly schedule added"))
      }
      invalidate(); onClose()
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  async function end() {
    if (!schedule || !confirm(tr("Stop this weekly schedule from today? Past weeks stay in history."))) return
    setBusy(true)
    try { must(await supabase.rpc('end_recurring_schedule', { p_schedule: schedule.id })); invalidate(); toast.success(tr("Schedule ended")); onClose() }
    catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  return (
    <Sheet open={open} onClose={onClose} title={schedule ? tr("Edit weekly schedule") : tr("Add weekly schedule")} footer={
      <div className="flex gap-2">
        {schedule && <Button variant="ghost" className="text-red-600" onClick={end} disabled={busy}>{tr("End")}</Button>}
        <Button className="flex-1" onClick={save} loading={busy} disabled={!f.title.trim()}>{tr("Save")}</Button>
      </div>
    }>
      {!schedule && (
        <Field label={tr("Who")}>
          <select className="input" value={f.member} onChange={(e) => setF({ ...f, member: e.target.value })}>
            {members.map((m) => <option key={m.id} value={m.id}>{m.display_name}</option>)}
          </select>
        </Field>
      )}
      <Field label={tr("What")}><input className="input" value={f.title} placeholder={tr("School, Work, Gym")} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
      <Field label={tr("Days")}>
        <div className="flex gap-1.5">{DAY_NAMES.map((n, i) => (
          <Chip key={n} active={f.days.includes(i)} onClick={() => setF({ ...f, days: f.days.includes(i) ? f.days.filter((x) => x !== i) : [...f.days, i].sort() })}>{n.slice(0, 2)}</Chip>
        ))}</div>
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label={tr("From")}><input type="time" className="input" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} /></Field>
        <Field label={tr("To")}><input type="time" className="input" value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} /></Field>
      </div>
      <Field label={tr("During this time they are")}>
        <div className="flex gap-2">{(['unavailable', 'busy', 'available'] as AvailabilityState[]).map((s) => <Chip key={s} active={f.state === s} onClick={() => setF({ ...f, state: s })}>{s[0].toUpperCase() + s.slice(1)}</Chip>)}</div>
      </Field>
      <Field label={tr("Location (optional)")}><input className="input" value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} /></Field>
      {schedule && <p className="muted text-xs">{tr("Changes apply from today. Earlier weeks keep the previous schedule for history.")}</p>}
    </Sheet>
  )
}
