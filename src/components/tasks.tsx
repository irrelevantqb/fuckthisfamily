import clsx from 'clsx'
import { AlertTriangle, Bus, Car, CheckCircle2, Clock, Dog, MapPin, Repeat, ShoppingBag, Sparkles, Stethoscope, UserRound, Wrench } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import { supabase } from '../lib/supabase'
import { errorMessage, must } from '../lib/errors'
import { useSuggestions } from '../lib/queries'
import { DAY_NAMES, durationLabel, fmtWhen, isoToLocalParts, localToIso, nowIn, todayStr } from '../lib/time'
import type { Priority, Suggestion, Task, TaskKind, TaskRequest } from '../lib/types'
import { useHH } from '../app/household'
import { Avatar, Badge, Button, Chip, Field, Sheet, StatusBadge } from './ui'
import { format } from 'date-fns'
import { useQueryClient } from '@tanstack/react-query'

export const KIND_META: Record<TaskKind, { label: string; icon: typeof Car }> = {
  general: { label: 'Task', icon: CheckCircle2 },
  pickup: { label: 'Pickup', icon: Car },
  dropoff: { label: 'Drop-off', icon: Bus },
  errand: { label: 'Errand', icon: ShoppingBag },
  appointment: { label: 'Appointment', icon: Stethoscope },
  chore: { label: 'Chore', icon: Wrench },
  dog_potty: { label: 'Dog potty', icon: Dog },
  dog_care: { label: 'Dog care', icon: Dog },
}

export function TaskCard({ task, request, compact }: { task: Task; request?: TaskRequest; compact?: boolean }) {
  const { memberById, tz, pets } = useHH()
  const nav = useNavigate()
  const assignee = memberById(task.assignee_member_id)
  const related = memberById(task.related_member_id)
  const pet = pets.find((p) => p.id === task.related_pet_id)
  const Icon = KIND_META[task.kind].icon
  const asked = request ? memberById(request.requested_member_id) : undefined
  return (
    <button onClick={() => nav(`/tasks/${task.id}`)}
      className={clsx('card flex w-full items-start gap-3 text-left transition active:scale-[.995]',
        task.status === 'overdue' && 'ring-2 ring-red-300 dark:ring-red-800',
        (task.status === 'unassigned' || task.status === 'declined') && 'ring-2 ring-amber-200 dark:ring-amber-800')}>
      <span className="mt-0.5 rounded-xl bg-brand-50 p-2 text-brand-600 dark:bg-brand-700/20 dark:text-brand-300"><Icon className="h-5 w-5" /></span>
      <span className="min-w-0 flex-1">
        <span className={clsx('block font-semibold leading-snug', task.status === 'completed' && 'text-stone-400 line-through')}>{task.title}</span>
        <span className="muted mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm">
          <span className="inline-flex items-center gap-1"><Clock className="h-3.5 w-3.5" />{fmtWhen(task.due_at, tz)}</span>
          {!compact && task.location && <span className="inline-flex items-center gap-1"><MapPin className="h-3.5 w-3.5" />{task.location}</span>}
          {(related || pet) && <span className="inline-flex items-center gap-1"><UserRound className="h-3.5 w-3.5" />{related?.display_name ?? pet?.name}</span>}
          {task.recurrence && <Repeat className="h-3.5 w-3.5" />}
        </span>
        <span className="mt-2 flex flex-wrap items-center gap-2">
          <StatusBadge status={task.status} />
          {task.priority === 'urgent' && <Badge tone="red">Urgent</Badge>}
          {task.priority === 'high' && <Badge tone="amber">High</Badge>}
          {task.status === 'requested' && asked && <span className="muted text-xs">Asked {asked.display_name}</span>}
        </span>
      </span>
      {assignee ? <Avatar member={assignee} size={34} /> : <span className="flex h-[34px] w-[34px] items-center justify-center rounded-full border-2 border-dashed border-amber-400 text-amber-500">?</span>}
    </button>
  )
}

const STATE_LABEL: Record<Suggestion['state'], [string, 'green' | 'amber' | 'red' | 'blue']> = {
  available: ['Available', 'green'],
  assigned_elsewhere: ['Has another task', 'blue'],
  busy: ['Busy', 'amber'],
  unavailable: ['Unavailable', 'red'],
}

/** Availability panel: never assigns, only informs the choice. */
export function AvailabilityPanel({ from, to, excludeTask, selected, onSelect, meId }: {
  from: string | null; to: string | null; excludeTask?: string; selected?: string | null; onSelect?: (id: string) => void; meId?: string
}) {
  const { hid } = useHH()
  const { data, isLoading, error } = useSuggestions(hid, from, to, excludeTask)
  if (!from) return <p className="muted text-sm">Pick a date and time to see who’s free.</p>
  if (isLoading) return <p className="muted text-sm">Checking everyone’s schedules…</p>
  if (error) return <p className="text-sm text-red-600">{errorMessage(error)}</p>
  const list = data ?? []
  const best = list.find((s) => s.state === 'available' && !s.overloaded && s.has_account && s.member_id !== meId)
  return (
    <div className="space-y-2">
      {list.map((s) => {
        const [label, tone] = STATE_LABEL[s.state]
        return (
          <button type="button" key={s.member_id} onClick={() => onSelect?.(s.member_id)} disabled={!onSelect}
            className={clsx('flex w-full items-center gap-3 rounded-xl bg-white p-2.5 text-left ring-1 dark:bg-stone-800',
              selected === s.member_id ? 'ring-2 ring-brand-500' : 'ring-stone-200 dark:ring-stone-700')}>
            <Avatar member={s} size={32} />
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-2 font-semibold">
                {s.display_name}{s.member_id === meId && <span className="muted text-xs">(you)</span>}
                {best?.member_id === s.member_id && <Badge tone="brand"><Sparkles className="h-3 w-3" />Suggested</Badge>}
              </span>
              <span className="muted block truncate text-xs">
                {s.reasons.length ? s.reasons.join(' · ') : 'Nothing on the calendar — still ask first'}
                {` · ${s.tasks_that_day} task${s.tasks_that_day === 1 ? '' : 's'} that day`}
                {!s.has_account && ' · hasn’t joined yet'}
              </span>
            </span>
            <span className="flex flex-col items-end gap-1">
              <Badge tone={tone}>{label}</Badge>
              {s.overloaded && <Badge tone="amber"><AlertTriangle className="h-3 w-3" />Busy day</Badge>}
            </span>
          </button>
        )
      })}
      <p className="muted text-xs">Free time on the calendar doesn’t mean someone agreed — they’ll get a request to accept or decline.</p>
    </div>
  )
}

interface Draft {
  title: string; kind: TaskKind; date: string; time: string; duration: number; location: string
  related: string; priority: Priority; description: string; notes: string; checklist: string
  reminders: number[]; repeat: 'none' | 'daily' | 'weekly'; repeatDays: number[]
  mode: 'open' | 'request' | 'self'; member: string | null; message: string
}

export function TaskFormSheet({ open, onClose, initial }: { open: boolean; onClose: () => void; initial?: Partial<Draft> }) {
  const { hid, tz, children, pets, me } = useHH()
  const nav = useNavigate()
  const qc = useQueryClient()
  const blank = (): Draft => ({
    title: '', kind: 'general', date: todayStr(tz), time: format(new Date(nowIn(tz).getTime() + 3600000), 'HH:00'), duration: 30,
    location: '', related: '', priority: 'normal', description: '', notes: '', checklist: '', reminders: [5],
    repeat: 'none', repeatDays: [], mode: 'open', member: null, message: '', ...initial,
  })
  const [d, setD] = useState<Draft>(blank)
  const [busy, setBusy] = useState(false)
  const [more, setMore] = useState(false)
  useEffect(() => { if (open) { setD(blank()); setMore(false) } }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }))

  const from = d.date && d.time ? localToIso(d.date, d.time, tz) : null
  const to = from ? new Date(+new Date(from) + d.duration * 60000).toISOString() : null

  const relatedOptions = useMemo(() => [
    ...children.map((c) => ({ value: `m:${c.id}`, label: c.display_name })),
    ...pets.map((p) => ({ value: `p:${p.id}`, label: `🐾 ${p.name}` })),
  ], [children, pets])

  async function save() {
    if (d.mode === 'request' && !d.member) { toast.error('Choose who to ask, or make it an open task.'); return }
    setBusy(true)
    try {
      const checklist = d.checklist.split('\n').map((t) => t.trim()).filter(Boolean).map((text) => ({ text, done: false }))
      const recurrence = d.repeat === 'none' ? null : d.repeat === 'daily' ? { freq: 'daily', interval: 1 } : { freq: 'weekly', interval: 1, days: d.repeatDays.length ? d.repeatDays : [new Date(from!).getDay()] }
      const id = must(await supabase.rpc('create_task', {
        p_household: hid, p_title: d.title, p_due_at: from, p_duration_min: d.duration, p_kind: d.kind,
        p_description: d.description || null, p_location: d.location || null,
        p_related_member: d.related.startsWith('m:') ? d.related.slice(2) : null,
        p_related_pet: d.related.startsWith('p:') ? d.related.slice(2) : null,
        p_priority: d.priority, p_notes: d.notes || null, p_checklist: checklist, p_reminder_minutes: d.reminders,
        p_recurrence: recurrence, p_mode: d.mode, p_member: d.mode === 'request' ? d.member : null, p_message: d.message || null,
      })) as string
      qc.invalidateQueries({ queryKey: ['tasks'] })
      toast.success(d.mode === 'request' ? 'Request sent' : d.mode === 'self' ? 'Task added — it’s yours' : 'Open task created — the family was notified')
      onClose()
      nav(`/tasks/${id}`)
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }

  return (
    <Sheet open={open} onClose={onClose} title="New task" footer={
      <Button size="lg" className="w-full" onClick={save} loading={busy} disabled={!d.title.trim()}>
        {d.mode === 'request' ? 'Send request' : d.mode === 'self' ? 'Add & take it' : 'Create open task'}
      </Button>
    }>
      <Field label="What needs to get done?">
        <input className="input" autoFocus placeholder="Pick up Mia from school" value={d.title} onChange={(e) => set('title', e.target.value)} />
      </Field>
      <div className="-mx-1 mb-3 flex gap-2 overflow-x-auto px-1 pb-1">
        {(['general', 'pickup', 'dropoff', 'errand', 'appointment', 'chore', 'dog_care'] as TaskKind[]).map((k) => (
          <Chip key={k} active={d.kind === k} onClick={() => set('kind', k)}>{KIND_META[k].label}</Chip>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Date"><input type="date" className="input" value={d.date} onChange={(e) => set('date', e.target.value)} /></Field>
        <Field label="Start time"><input type="time" className="input" value={d.time} onChange={(e) => set('time', e.target.value)} /></Field>
        <Field label="Takes about">
          <select className="input" value={d.duration} onChange={(e) => set('duration', Number(e.target.value))}>
            {[5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240].map((m) => <option key={m} value={m}>{durationLabel(m)}</option>)}
          </select>
        </Field>
        <Field label="For">
          <select className="input" value={d.related} onChange={(e) => set('related', e.target.value)}>
            <option value="">—</option>
            {relatedOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </Field>
      </div>
      <Field label="Location"><input className="input" placeholder="Maple Elementary, front gate" value={d.location} onChange={(e) => set('location', e.target.value)} /></Field>

      <div className="mb-2 mt-1 text-sm font-semibold text-stone-600 dark:text-stone-300">Who should do it?</div>
      <div className="mb-3 grid grid-cols-3 gap-2">
        {([['request', 'Ask someone'], ['open', 'Anyone can take it'], ['self', 'I’ll do it']] as const).map(([m, l]) => (
          <button key={m} type="button" onClick={() => set('mode', m)}
            className={clsx('min-h-12 rounded-xl px-2 text-sm font-semibold ring-1', d.mode === m ? 'bg-brand-500 text-white ring-brand-500' : 'bg-white ring-stone-200 dark:bg-stone-800 dark:ring-stone-700')}>{l}</button>
        ))}
      </div>
      <AvailabilityPanel from={from} to={to} meId={me?.id} selected={d.mode === 'request' ? d.member : null}
        onSelect={(id) => { if (id === me?.id) { set('mode', 'self') } else { setD((x) => ({ ...x, mode: 'request', member: id })) } }} />
      {d.mode === 'request' && (
        <Field label="Message (optional)"><input className="input" placeholder="Can you grab her today?" value={d.message} onChange={(e) => set('message', e.target.value)} /></Field>
      )}

      <button type="button" className="mt-3 text-sm font-semibold text-brand-600" onClick={() => setMore(!more)}>{more ? 'Fewer options' : 'More options (priority, checklist, reminders, repeat)'}</button>
      {more && (
        <div className="mt-3">
          <Field label="Priority">
            <div className="flex gap-2">{(['low', 'normal', 'high', 'urgent'] as Priority[]).map((p) => <Chip key={p} active={d.priority === p} onClick={() => set('priority', p)}>{p[0].toUpperCase() + p.slice(1)}</Chip>)}</div>
          </Field>
          <Field label="Details"><textarea className="input min-h-20" value={d.description} onChange={(e) => set('description', e.target.value)} /></Field>
          <Field label="Checklist" hint="One item per line"><textarea className="input min-h-20" placeholder={'Milk\nEggs'} value={d.checklist} onChange={(e) => set('checklist', e.target.value)} /></Field>
          <Field label="Notes"><input className="input" value={d.notes} onChange={(e) => set('notes', e.target.value)} /></Field>
          <Field label="Remind the person responsible">
            <div className="flex flex-wrap gap-2">{[0, 5, 15, 30, 60, 1440].map((m) => (
              <Chip key={m} active={d.reminders.includes(m)} onClick={() => set('reminders', d.reminders.includes(m) ? d.reminders.filter((x) => x !== m) : [...d.reminders, m])}>
                {m === 0 ? 'At start' : m === 1440 ? '1 day before' : `${m} min before`}
              </Chip>))}</div>
          </Field>
          <Field label="Repeat">
            <div className="flex gap-2">{(['none', 'daily', 'weekly'] as const).map((r) => <Chip key={r} active={d.repeat === r} onClick={() => set('repeat', r)}>{r === 'none' ? 'Never' : r[0].toUpperCase() + r.slice(1)}</Chip>)}</div>
            {d.repeat === 'weekly' && (
              <div className="mt-2 flex gap-1.5">{DAY_NAMES.map((n, i) => (
                <Chip key={n} active={d.repeatDays.includes(i)} onClick={() => set('repeatDays', d.repeatDays.includes(i) ? d.repeatDays.filter((x) => x !== i) : [...d.repeatDays, i])}>{n[0]}</Chip>
              ))}</div>
            )}
            {d.repeat !== 'none' && <p className="muted mt-1 text-xs">Each new occurrence asks the last person again — nobody is assigned automatically.</p>}
          </Field>
        </div>
      )}
    </Sheet>
  )
}

/** Reusable "pick a time" sheet for counter-proposals. */
export function TimePickerSheet({ open, onClose, initialIso, title, onPick }: { open: boolean; onClose: () => void; initialIso: string | null; title: string; onPick: (iso: string, message: string) => Promise<void> }) {
  const { tz } = useHH()
  const parts = isoToLocalParts(initialIso, tz)
  const [date, setDate] = useState(parts.date || todayStr(tz))
  const [time, setTime] = useState(parts.time || '15:00')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <Sheet open={open} onClose={onClose} title={title} footer={
      <Button className="w-full" loading={busy} onClick={async () => { setBusy(true); try { await onPick(localToIso(date, time, tz), msg); onClose() } finally { setBusy(false) } }}>Send</Button>
    }>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Date"><input type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="Time"><input type="time" className="input" value={time} onChange={(e) => setTime(e.target.value)} /></Field>
      </div>
      <Field label="Message (optional)"><input className="input" value={msg} onChange={(e) => setMsg(e.target.value)} /></Field>
    </Sheet>
  )
}
