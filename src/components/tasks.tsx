import clsx from 'clsx'
import { AlertTriangle, Bus, Car, Check, CheckCircle2, Dog, Repeat, ShoppingBag, Sparkles, Stethoscope, Wrench } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import { supabase } from '../lib/supabase'
import { errorMessage, must } from '../lib/errors'
import { useSuggestions } from '../lib/queries'
import { DAY_NAMES, durationLabel, fmtWhen, isoToLocalParts, localToIso, nowIn, todayStr } from '../lib/time'
import type { Priority, Suggestion, Task, TaskKind, TaskRequest } from '../lib/types'
import { useHH } from '../app/household'
import { repeatLabel } from '../lib/recurrence'
import { Avatar, Badge, Button, Chip, Field, Sheet, StatusDot } from './ui'
import { format } from '../lib/dates'
import { TZDate } from '@date-fns/tz'
import { useQueryClient } from '@tanstack/react-query'
import { tr } from '../lib/i18n'

export const KIND_META: Record<TaskKind, { label: string; icon: typeof Car }> = {
  general: { label: tr("Task"), icon: CheckCircle2 },
  pickup: { label: tr("Pickup"), icon: Car },
  dropoff: { label: tr("Drop-off"), icon: Bus },
  errand: { label: tr("Errand"), icon: ShoppingBag },
  appointment: { label: tr("Appointment"), icon: Stethoscope },
  chore: { label: tr("Chore"), icon: Wrench },
  dog_potty: { label: tr("Dog potty"), icon: Dog },
  dog_care: { label: tr("Dog care"), icon: Dog },
}

/** Past its time and still open: someone can tick it off (for the person responsible, too). */
export function isLate(task: Task) {
  if (['completed', 'cancelled'].includes(task.status) || task.deleted_at) return false
  return task.status === 'overdue' || (!!task.due_at && !!task.assignee_member_id && Date.parse(task.due_at) <= Date.now())
}

/** Mark a task done — yours, or someone else's for them — with Undo in the toast. */
export function useMarkDone() {
  const qc = useQueryClient()
  const { me, memberById } = useHH()
  const refresh = () => ['tasks', 'task', 'requests', 'activity', 'busy', 'chat-tasks'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
  return async (task: Pick<Task, 'id' | 'title' | 'assignee_member_id'>) => {
    const who = task.assignee_member_id && task.assignee_member_id !== me?.id ? memberById(task.assignee_member_id) : undefined
    if (!confirm(who ? tr("Mark “{task}” done for {who}?", { task: task.title, who: who.display_name }) : tr("Mark “{task}” done?", { task: task.title }))) return false
    try {
      must(await supabase.rpc('complete_task', { p_task: task.id }))
      refresh()
      toast.success(who ? tr("Done for {v} — they’ll be told", { v: who.display_name.split(' ')[0] }) : tr("Marked done 🎉"), {
        action: { label: tr("Undo"), onClick: async () => {
          try { must(await supabase.rpc('reopen_task', { p_task: task.id })); refresh() } catch (e) { toast.error(errorMessage(e)) }
        } },
      })
      return true
    } catch (e) { toast.error(errorMessage(e)); return false }
  }
}

export function TaskCard({ task, request }: { task: Task; request?: TaskRequest; compact?: boolean }) {
  const { memberById, tz } = useHH()
  const nav = useNavigate()
  const markDone = useMarkDone()
  const assignee = memberById(task.assignee_member_id)
  const Icon = KIND_META[task.kind].icon
  const asked = request ? memberById(request.requested_member_id) : undefined
  const done = task.status === 'completed' || task.status === 'cancelled'
  const late = isLate(task)
  return (
    <div className={clsx('glass flex w-full items-center rounded-[24px] transition', task.status === 'overdue' && 'ring-danger/40')}>
      <button onClick={() => nav(`/tasks/${task.id}`)}
        className={clsx('flex min-w-0 flex-1 items-center gap-3.5 p-3.5 text-left active:scale-[.99]', late ? 'pr-2' : 'pr-4')}>
        <span className={clsx('flex h-11 w-11 shrink-0 items-center justify-center rounded-full', done ? 'bg-soft text-muted' : 'bg-accent text-accent-fg')}><Icon className="h-5 w-5" /></span>
        <span className="min-w-0 flex-1">
          <span className={clsx('block truncate font-medium', done && 'text-muted line-through')}>{task.title}</span>
          <span className="mt-0.5 flex items-center gap-2 truncate text-[13px] text-muted">
            <span>{fmtWhen(task.due_at, tz)}</span>
            <span className="text-line-strong">·</span>
            {task.help_wanted && !done ? <span className="font-medium text-ink">{assignee?.display_name ?? tr("Someone")} {tr("needs help")}</span>
              : task.status === 'requested' && asked ? <span>{tr("Asked")} {asked.display_name}</span> : <StatusDot status={task.status} />}
            {task.recurrence && <span className="inline-flex items-center gap-1"><Repeat className="h-3 w-3" />{repeatLabel(task.recurrence)}</span>}
          </span>
        </span>
        {assignee ? <Avatar member={assignee} size={32} /> : !done && <span className="flex h-8 w-8 items-center justify-center rounded-full border border-dashed border-line-strong text-sm text-muted">?</span>}
      </button>
      {late && (
        <button type="button" aria-label={tr("Mark {task} done", { task: task.title })} onClick={() => markDone(task)}
          className="group mr-3 flex h-10 w-10 shrink-0 items-center justify-center rounded-full ring-2 ring-line-strong transition active:scale-90 active:bg-ok active:ring-ok">
          <Check className="h-5 w-5 text-muted transition group-active:text-white" strokeWidth={2.5} />
        </button>
      )}
    </div>
  )
}

const STATE_LABEL: Record<Suggestion['state'], [string, 'green' | 'amber' | 'red' | 'blue']> = {
  available: [tr("Available"), 'green'],
  assigned_elsewhere: [tr("Has another task"), 'blue'],
  busy: [tr("Busy"), 'amber'],
  unavailable: [tr("Unavailable"), 'red'],
}

/** Availability panel: never assigns, only informs the choice. */
export function AvailabilityPanel({ from, to, excludeTask, selected, onSelect, meId, hide = [] }: {
  from: string | null; to: string | null; excludeTask?: string; selected?: string | null; onSelect?: (id: string) => void; meId?: string
  hide?: (string | null | undefined)[]
}) {
  const { hid } = useHH()
  const { data, isLoading, error } = useSuggestions(hid, from, to, excludeTask)
  if (!from) return <p className="muted text-sm">{tr("Pick a date and time to see who’s free.")}</p>
  if (isLoading) return <p className="muted text-sm">{tr("Checking everyone’s schedules…")}</p>
  if (error) return <p className="text-sm text-red-600">{errorMessage(error)}</p>
  const list = (data ?? []).filter((s) => !hide.includes(s.member_id))
  const best = list.find((s) => s.state === 'available' && !s.overloaded && s.has_account && s.member_id !== meId)
  return (
    <div className="space-y-2">
      {list.map((s) => {
        const [label, tone] = STATE_LABEL[s.state]
        return (
          <button type="button" key={s.member_id} onClick={() => onSelect?.(s.member_id)} disabled={!onSelect}
            className={clsx('flex w-full items-center gap-3 rounded-2xl bg-surface p-2.5 text-left ring-1',
              selected === s.member_id ? 'ring-2 ring-accent' : 'ring-line')}>
            <Avatar member={s} size={32} />
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-2 font-semibold">
                {s.display_name}{s.member_id === meId && <span className="muted text-xs">{tr("(you)")}</span>}
                {best?.member_id === s.member_id && <Badge tone="brand"><Sparkles className="h-3 w-3" />{tr("Suggested")}</Badge>}
              </span>
              <span className="muted block truncate text-xs">
                {s.reasons.length ? s.reasons.join(' · ') : tr("Nothing on the calendar — still ask first")}
                {tr(" · {tasks_that_day} task{v} that day", { tasks_that_day: s.tasks_that_day, v: s.tasks_that_day === 1 ? '' : 's' })}
                {!s.has_account && ' · hasn’t joined yet'}
              </span>
            </span>
            <span className="flex flex-col items-end gap-1">
              <Badge tone={tone}>{label}</Badge>
              {s.overloaded && <Badge tone="amber"><AlertTriangle className="h-3 w-3" />{tr("Busy day")}</Badge>}
            </span>
          </button>
        )
      })}
      <p className="muted text-xs">{tr("Free time on the calendar doesn’t mean someone agreed — they’ll get a request to accept or decline.")}</p>
    </div>
  )
}

/** Who to ask: 'everyone', 'available' (whoever's free), or one member id. */
export type AskWho = 'everyone' | 'available' | string | null

/** "Everyone" · "Whoever's free (n)" chips, then the availability list for picking one person. */
export function AskWhoPicker({ from, to, excludeTask, value, onChange, exclude = [], groups = true }: {
  from: string | null; to: string | null; excludeTask?: string; value: AskWho; onChange: (v: AskWho) => void
  exclude?: (string | null | undefined)[]; groups?: boolean
}) {
  const { hid, me, members } = useHH()
  const { data } = useSuggestions(hid, from, to, excludeTask)
  const skip = [me?.id, ...exclude]
  const others = members.filter((m) => m.user_id && !skip.includes(m.id)).length
  const free = (data ?? []).filter((s) => s.state === 'available' && s.has_account && !skip.includes(s.member_id)).length
  const chip = (active: boolean) => clsx('flex min-h-14 flex-col items-start justify-center rounded-2xl px-4 py-2 text-left ring-1', active ? 'bg-accent text-accent-fg ring-accent' : 'bg-surface ring-line')
  return (
    <div>
      {groups && others > 0 && (
        <div className="mb-3 grid grid-cols-2 gap-2">
          <button type="button" className={chip(value === 'everyone')} onClick={() => onChange('everyone')}>
            <span className="text-sm font-semibold">{tr("Everyone")}</span>
            <span className="text-xs opacity-70">{others} {others === 1 ? 'person' : 'people'} {tr("· first yes wins")}</span>
          </button>
          <button type="button" className={chip(value === 'available')} disabled={!!from && free === 0} onClick={() => onChange('available')}>
            <span className="text-sm font-semibold">{tr("Whoever’s free")}</span>
            <span className="text-xs opacity-70">{!from ? tr("pick a time first") : free === 0 ? tr("nobody is free then") : tr("{free} free then", { free: free })}</span>
          </button>
        </div>
      )}
      {groups && others > 0 && <div className="mb-2 px-1 text-sm font-semibold text-muted">{tr("Or ask one person")}</div>}
      <AvailabilityPanel from={from} to={to} excludeTask={excludeTask} meId={me?.id} hide={skip}
        selected={value && value !== 'everyone' && value !== 'available' ? value : null}
        onSelect={(id) => !skip.includes(id) && onChange(id)} />
    </div>
  )
}

/** Send the ask chosen in AskWhoPicker for an existing task. */
export async function sendAsk(taskId: string, who: AskWho, message: string | null) {
  if (who === 'everyone' || who === 'available') {
    return must(await supabase.rpc('request_task_many', { p_task: taskId, p_scope: who, p_message: message })) as number
  }
  must(await supabase.rpc('request_task', { p_task: taskId, p_member: who, p_message: message }))
  return 1
}

interface Draft {
  title: string; kind: TaskKind; date: string; time: string; duration: number; location: string
  related: string; priority: Priority; description: string; notes: string; checklist: string
  reminders: number[]; repeat: 'none' | 'daily' | 'weekly'; repeatDays: number[]
  mode: 'open' | 'request' | 'self'; member: string | null; message: string
}

export function TaskFormSheet({ open, onClose, initial }: { open: boolean; onClose: () => void; initial?: Partial<Draft> }) {
  const { hid, tz, children, pets, me, members } = useHH()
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
  // turning repeat on: a routine needs someone responsible, so start with me
  const ownerDefault = (x: Draft): Partial<Draft> => (x.repeat === 'none' && x.mode === 'open' ? { mode: 'self' } : {})

  const from = d.date && d.time ? localToIso(d.date, d.time, tz) : null
  const to = from ? new Date(+new Date(from) + d.duration * 60000).toISOString() : null

  // anyone with their own login can be responsible for a routine (adults and kids)
  const owners = useMemo(() => [...members.filter((m) => m.id === me?.id), ...members.filter((m) => m.user_id && m.id !== me?.id)], [members, me])
  const relatedOptions = useMemo(() => [
    ...children.map((c) => ({ value: `m:${c.id}`, label: c.display_name })),
    ...pets.map((p) => ({ value: `p:${p.id}`, label: `🐾 ${p.name}` })),
  ], [children, pets])

  async function save() {
    if (d.mode === 'request' && !d.member) { toast.error(tr("Choose who to ask, or make it an open task.")); return }
    // "Everyone" / "Whoever's free" only for one-off tasks; routines ask one person to own them
    const group = d.repeat === 'none' && d.mode === 'request' && (d.member === 'everyone' || d.member === 'available')
    if (d.repeat !== 'none' && (d.member === 'everyone' || d.member === 'available')) { toast.error(tr("Choose one person to be responsible.")); return }
    setBusy(true)
    try {
      const checklist = d.checklist.split('\n').map((t) => t.trim()).filter(Boolean).map((text) => ({ text, done: false }))
      const recurrence = d.repeat === 'none' ? null : d.repeat === 'daily' ? { freq: 'daily', interval: 1 } : { freq: 'weekly', interval: 1, days: d.repeatDays.length ? d.repeatDays : [new Date(from!).getDay()] }
      // a Mon–Fri task created on a Saturday starts on the next matching day
      let due = from
      if (due && recurrence?.freq === 'weekly' && recurrence.days?.length) {
        let t = new TZDate(due, tz)
        for (let i = 0; i < 7 && !recurrence.days.includes(t.getDay()); i++) t = new TZDate(t.getFullYear(), t.getMonth(), t.getDate() + 1, t.getHours(), t.getMinutes(), 0, tz)
        due = new Date(+t).toISOString()
      }
      const id = must(await supabase.rpc('create_task', {
        p_household: hid, p_title: d.title, p_due_at: due, p_duration_min: d.duration, p_kind: d.kind,
        p_description: d.description || null, p_location: d.location || null,
        p_related_member: d.related.startsWith('m:') ? d.related.slice(2) : null,
        p_related_pet: d.related.startsWith('p:') ? d.related.slice(2) : null,
        p_priority: d.priority, p_notes: d.notes || null, p_checklist: checklist, p_reminder_minutes: d.reminders,
        p_recurrence: recurrence, p_mode: group ? 'open' : d.mode, p_member: d.mode === 'request' && !group ? d.member : null, p_message: d.message || null,
      })) as string
      if (group) await sendAsk(id, d.member, d.message || null)
      qc.invalidateQueries({ queryKey: ['tasks'] })
      qc.invalidateQueries({ queryKey: ['series'] })
      if (recurrence) {
        const t = must(await supabase.from('tasks').select('series_id').eq('id', id).single()) as { series_id: string | null }
        toast.success(d.mode === 'request' ? tr("Asked them to be responsible") : d.mode === 'self' ? tr("Routine added — it’s yours") : tr("Routine added"))
        onClose()
        nav(t.series_id ? `/routines/${t.series_id}` : `/tasks/${id}`)
        return
      }
      toast.success(group ? (d.member === 'available' ? tr("Asked whoever’s free — first yes takes it") : tr("Asked everyone — first yes takes it")) : d.mode === 'request' ? tr("Request sent") : d.mode === 'self' ? tr("Task added — it’s yours") : tr("Open task created — the family was notified"))
      onClose()
      nav(`/tasks/${id}`)
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }

  return (
    <Sheet open={open} onClose={onClose} title={tr("New task")} footer={
      <Button size="lg" className="w-full" onClick={save} loading={busy} disabled={!d.title.trim()}>
        {d.repeat !== 'none' ? (d.mode === 'request' ? tr("Create & ask") : tr("Create routine"))
          : d.mode === 'request' ? tr("Send request") : d.mode === 'self' ? tr("Add & take it") : tr("Create open task")}
      </Button>
    }>
      <Field label={tr("What needs to get done?")}>
        <input className="input" autoFocus placeholder={tr("Pick up Mia from school")} value={d.title} onChange={(e) => set('title', e.target.value)} />
      </Field>
      <div className="-mx-1 mb-3 flex gap-2 overflow-x-auto px-1 pb-1">
        {(['general', 'pickup', 'dropoff', 'errand', 'appointment', 'chore', 'dog_care'] as TaskKind[]).map((k) => (
          <Chip key={k} active={d.kind === k} onClick={() => set('kind', k)}>{KIND_META[k].label}</Chip>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label={tr("Date")}><input type="date" className="input" value={d.date} onChange={(e) => set('date', e.target.value)} /></Field>
        <Field label={tr("Start time")}><input type="time" className="input" value={d.time} onChange={(e) => set('time', e.target.value)} /></Field>
        <Field label={tr("Takes about")}>
          <select className="input" value={d.duration} onChange={(e) => set('duration', Number(e.target.value))}>
            {[5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240].map((m) => <option key={m} value={m}>{durationLabel(m)}</option>)}
          </select>
        </Field>
        <Field label={tr("For")}>
          <select className="input" value={d.related} onChange={(e) => set('related', e.target.value)}>
            <option value="">—</option>
            {relatedOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </Field>
      </div>
      <Field label={tr("Location")}><input className="input" placeholder={tr("Maple Elementary, front gate")} value={d.location} onChange={(e) => set('location', e.target.value)} /></Field>

      <Field label={tr("Repeat")}>
            <div className="no-scrollbar flex gap-2 overflow-x-auto">
              <Chip active={d.repeat === 'none'} onClick={() => set('repeat', 'none')}>{tr("Never")}</Chip>
              <Chip active={d.repeat === 'daily'} onClick={() => setD((x) => ({ ...x, repeat: 'daily', ...ownerDefault(x) }))}>{tr("Every day")}</Chip>
              <Chip active={d.repeat === 'weekly' && d.repeatDays.slice().sort().join() === '1,2,3,4,5'} onClick={() => setD((x) => ({ ...x, repeat: 'weekly', repeatDays: [1, 2, 3, 4, 5], ...ownerDefault(x) }))}>{tr("Mon–Fri")}</Chip>
              <Chip active={d.repeat === 'weekly' && d.repeatDays.slice().sort().join() !== '1,2,3,4,5'} onClick={() => setD((x) => ({ ...x, repeat: 'weekly', ...ownerDefault(x), repeatDays: x.repeatDays.length && x.repeatDays.slice().sort().join() !== '1,2,3,4,5' ? x.repeatDays : [] }))}>{tr("Pick days")}</Chip>
            </div>
            {d.repeat === 'weekly' && (
              <div className="mt-2 flex justify-between gap-1">{DAY_NAMES.map((n, i) => (
                <Chip key={n} active={d.repeatDays.includes(i)} onClick={() => set('repeatDays', d.repeatDays.includes(i) ? d.repeatDays.filter((x) => x !== i) : [...d.repeatDays, i])}>{n[0]}</Chip>
              ))}</div>
            )}
          </Field>

      {d.repeat === 'none' ? (<>
      <div className="mb-2 mt-1 text-sm font-semibold text-muted">{tr("Who should do it?")}</div>
      <div className="mb-3 grid grid-cols-3 gap-2">
        {([['request', tr("Ask someone")], ['open', tr("Anyone can take it")], ['self', tr("I’ll do it")]] as const).map(([m, l]) => (
          <button key={m} type="button" onClick={() => set('mode', m)}
            className={clsx('min-h-12 rounded-2xl px-2 text-sm font-semibold ring-1', d.mode === m ? 'bg-accent text-accent-fg ring-accent' : 'bg-surface ring-line')}>{l}</button>
        ))}
      </div>
      <AskWhoPicker from={from} to={to} value={d.mode === 'request' ? d.member : null}
        onChange={(id) => setD((x) => ({ ...x, mode: 'request', member: id }))} />
      {d.mode === 'request' && (
        <Field label={tr("Message (optional)")}><input className="input" placeholder={tr("Can you grab her today?")} value={d.message} onChange={(e) => set('message', e.target.value)} /></Field>
      )}
      </>) : (<>
        <div className="mb-2 mt-1 text-sm font-semibold text-muted">{tr("Who’s responsible?")}</div>
        <div className="no-scrollbar -mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
          {owners.map((m) => {
            const active = m.id === me?.id ? d.mode === 'self' : d.mode === 'request' && d.member === m.id
            return (
              <button key={m.id} type="button" onClick={() => m.id === me?.id ? set('mode', 'self') : setD((x) => ({ ...x, mode: 'request', member: m.id }))}
                className={clsx('flex shrink-0 items-center gap-2 rounded-full py-1.5 pl-1.5 pr-4 text-sm font-medium ring-1', active ? 'bg-accent text-accent-fg ring-accent' : 'bg-surface ring-line')}>
                <Avatar member={m} size={28} />{m.id === me?.id ? tr("Me") : m.display_name}
              </button>
            )
          })}
          <button type="button" onClick={() => set('mode', 'open')}
            className={clsx('shrink-0 rounded-full px-4 py-1.5 text-sm font-medium ring-1', d.mode === 'open' ? 'bg-accent text-accent-fg ring-accent' : 'bg-surface ring-line')}>{tr("No one yet")}</button>
        </div>
        <p className="mb-3 ml-2 mt-2 text-xs text-muted">
          {d.mode === 'self' ? tr("Every day is yours. You can ask for help on any day.")
            : d.mode === 'request' ? tr("They get one request to accept. After that, every day is theirs.")
            : tr("Each day is open for anyone to take until someone becomes responsible.")}
        </p>
        {d.mode === 'request' && (
          <Field label={tr("Message (optional)")}><input className="input" placeholder={tr("Could you own this one?")} value={d.message} onChange={(e) => set('message', e.target.value)} /></Field>
        )}
      </>)}

      <button type="button" className="mt-3 text-sm font-semibold text-ink" onClick={() => setMore(!more)}>{more ? tr("Fewer options") : tr("More options (priority, checklist, reminders)")}</button>
      {more && (
        <div className="mt-3">
          <Field label={tr("Priority")}>
            <div className="flex gap-2">{(['low', 'normal', 'high', 'urgent'] as Priority[]).map((p) => <Chip key={p} active={d.priority === p} onClick={() => set('priority', p)}>{p[0].toUpperCase() + p.slice(1)}</Chip>)}</div>
          </Field>
          <Field label={tr("Checklist")} hint={tr("One item per line")}><textarea className="input min-h-20" placeholder={'Milk\nEggs'} value={d.checklist} onChange={(e) => set('checklist', e.target.value)} /></Field>
          <Field label={tr("Notes")}><textarea className="input min-h-20" placeholder={tr("Anything the person doing it should know")} value={d.notes} onChange={(e) => set('notes', e.target.value)} /></Field>
          <Field label={tr("Remind the person responsible")}>
            <div className="flex flex-wrap gap-2">{[0, 5, 15, 30, 60, 1440].map((m) => (
              <Chip key={m} active={d.reminders.includes(m)} onClick={() => set('reminders', d.reminders.includes(m) ? d.reminders.filter((x) => x !== m) : [...d.reminders, m])}>
                {m === 0 ? tr("At start") : m === 1440 ? '1 day before' : tr("{m} min before", { m: m })}
              </Chip>))}</div>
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
      <Button className="w-full" loading={busy} onClick={async () => { setBusy(true); try { await onPick(localToIso(date, time, tz), msg); onClose() } finally { setBusy(false) } }}>{tr("Send")}</Button>
    }>
      <div className="grid grid-cols-2 gap-3">
        <Field label={tr("Date")}><input type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label={tr("Time")}><input type="time" className="input" value={time} onChange={(e) => setTime(e.target.value)} /></Field>
      </div>
      <Field label={tr("Message (optional)")}><input className="input" value={msg} onChange={(e) => setMsg(e.target.value)} /></Field>
    </Sheet>
  )
}
