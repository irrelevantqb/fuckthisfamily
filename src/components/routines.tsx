import clsx from 'clsx'
import { Users } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { useQueryClient } from '@tanstack/react-query'
import { useHH } from '../app/household'
import { supabase } from '../lib/supabase'
import { errorMessage, must } from '../lib/errors'
import { repeatLabel } from '../lib/recurrence'
import { DAY_NAMES, timeLabel } from '../lib/time'
import type { Member, Task, TaskSeries } from '../lib/types'
import { Avatar, Button, Chip, Field, Segmented, Sheet } from './ui'
import { AskWhoPicker, type AskWho } from './tasks'
import { tr } from '../lib/i18n'

export const SERIES_KEYS = ['tasks', 'task', 'requests', 'activity', 'series', 'series-requests', 'busy', 'suggest']
const ORDER = [0, 1, 2, 3, 4, 5, 6] // Sunday first

export function routineLabel(s: Pick<TaskSeries, 'recurrence' | 'start_time'>) {
  return `${repeatLabel(s.recurrence)} · ${timeLabel(s.start_time)}`
}

/** The weekdays a routine happens on, Monday first. Empty for monthly or every-N-days routines. */
export function scheduleDays(s: Pick<TaskSeries, 'recurrence'>): number[] {
  const r = s.recurrence
  if (r.freq === 'daily' && (r.interval ?? 1) === 1) return ORDER
  if (r.freq === 'weekly') return ORDER.filter((d) => (r.days ?? []).includes(d))
  return []
}

/** Who does a given weekday: that day's owner, else the main owner once they've accepted. */
export function ownerForDay(s: TaskSeries, dow: number): string | null {
  return s.day_owners?.[String(dow)] ?? (s.owner_status === 'accepted' ? s.owner_member_id : null)
}

export function daysLabel(days: number[]) {
  const sorted = ORDER.filter((d) => days.includes(d))
  if (sorted.length === 1) return tr('Every {d}', { d: DAY_NAMES[sorted[0]] })
  // collapse runs like Tue–Fri
  const parts: string[] = []
  let i = 0
  while (i < sorted.length) {
    let j = i
    while (j + 1 < sorted.length && ORDER.indexOf(sorted[j + 1]) === ORDER.indexOf(sorted[j]) + 1) j++
    parts.push(j - i >= 2 ? `${DAY_NAMES[sorted[i]]}–${DAY_NAMES[sorted[j]]}` : sorted.slice(i, j + 1).map((d) => DAY_NAMES[d]).join(', '))
    i = j + 1
  }
  return parts.join(', ')
}

/** "Mon: Mom · Tue–Fri: Dad", or null when one person does every day. */
export function whoLabel(s: TaskSeries, memberById: (id: string | null | undefined) => Member | undefined): string | null {
  const days = scheduleDays(s)
  if (!days.length || !Object.keys(s.day_owners ?? {}).length) return null
  const groups = new Map<string, number[]>()
  for (const d of days) {
    const who = ownerForDay(s, d) ?? ''
    groups.set(who, [...(groups.get(who) ?? []), d])
  }
  if (groups.size < 2) return null
  return [...groups.entries()].map(([id, ds]) => `${daysLabel(ds)}: ${memberById(id)?.display_name ?? 'open'}`).join(' · ')
}

/** Weekday chips limited to the days a routine happens on. */
export function WeekdayPicker({ series, value, onChange, disabled = [] }: { series: TaskSeries; value: number[]; onChange: (v: number[]) => void; disabled?: number[] }) {
  return (
    <div className="flex flex-wrap gap-2">
      {scheduleDays(series).map((d) => {
        const off = disabled.includes(d)
        return (
          <Chip key={d} active={value.includes(d)} onClick={() => !off && onChange(value.includes(d) ? value.filter((x) => x !== d) : [...value, d])}>
            <span className={clsx(off && 'opacity-40')}>{DAY_NAMES[d]}</span>
          </Chip>
        )
      })}
    </div>
  )
}

/** Pick one person who has their own login. `anyone` adds an "Anyone" choice (value null). */
export function PersonPicker({ value, onChange, exclude = [], anyone }: {
  value: string | null | undefined; onChange: (id: string | null) => void; exclude?: (string | null | undefined)[]; anyone?: boolean
}) {
  const { members } = useHH()
  const people = members.filter((m) => m.user_id && !exclude.includes(m.id))
  const row = (active: boolean) => clsx('flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left transition', active ? 'bg-accent text-accent-fg' : 'active:bg-soft')
  return (
    <div className="glass divide-y divide-line overflow-hidden rounded-[24px]">
      {anyone && (
        <button type="button" className={row(value === null)} onClick={() => onChange(null)}>
          <span className={clsx('flex h-8 w-8 items-center justify-center rounded-full', value === null ? 'bg-accent-fg/20' : 'bg-soft text-ink')}><Users className="h-4 w-4" /></span>
          <span className="flex-1"><span className="block font-medium">{tr("Anyone")}</span><span className={clsx('block text-sm', value === null ? 'opacity-70' : 'text-muted')}>{tr("First yes takes it")}</span></span>
        </button>
      )}
      {people.map((m) => (
        <button key={m.id} type="button" className={row(value === m.id)} onClick={() => onChange(m.id)}>
          <Avatar member={m} size={32} />
          <span className="flex-1 font-medium">{m.display_name}</span>
        </button>
      ))}
      {people.length === 0 && !anyone && <p className="p-4 text-sm text-muted">{tr("Nobody else has a login yet. Invite them from Settings → Family.")}</p>}
    </div>
  )
}

/** All days or just some weekdays; returns null for all. */
function DaysScope({ series, all, setAll, days, setDays, mineOnly }: { series: TaskSeries; all: boolean; setAll: (v: boolean) => void; days: number[]; setDays: (d: number[]) => void; mineOnly?: number[] }) {
  if (scheduleDays(series).length < 2) return null
  return (
    <div className="mb-4">
      <Segmented value={all ? 'all' : 'some'} onChange={(v) => setAll(v === 'all')}
        options={[{ value: 'all', label: tr("Every day") }, { value: 'some', label: tr("Some days") }]} />
      {!all && <div className="mt-3"><WeekdayPicker series={series} value={days} onChange={setDays}
        disabled={mineOnly ? scheduleDays(series).filter((d) => !mineOnly.includes(d)) : []} /></div>}
    </div>
  )
}

/** Ask someone to be responsible from now on, for every day or some weekdays. */
export function HandoverSheet({ open, onClose, series, title = 'Ask for a change' }: { open: boolean; onClose: () => void; series: TaskSeries; title?: string }) {
  const qc = useQueryClient()
  const { me, isAdmin } = useHH()
  const [member, setMember] = useState<string | null | undefined>(undefined)
  const [msg, setMsg] = useState('')
  const [all, setAll] = useState(true)
  const [days, setDays] = useState<number[]>([])
  const [busy, setBusy] = useState(false)
  const manager = series.owner_member_id === me?.id || series.created_by_member_id === me?.id || isAdmin
  // a weekday owner who isn't the main owner can only hand over their own days
  const myDays = scheduleDays(series).filter((d) => series.day_owners?.[String(d)] === me?.id)
  const someOnly = !manager && myDays.length > 0
  const useAll = all && !someOnly
  async function send() {
    if (!member || (!useAll && !days.length)) return
    setBusy(true)
    try {
      must(await supabase.rpc('request_series_owner', { p_series: series.id, p_member: member, p_message: msg || null, p_days: useAll ? null : days }))
      SERIES_KEYS.forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
      toast.success(series.owner_status === 'accepted' || !useAll ? tr("Asked — nothing changes until they accept") : tr("Request sent"))
      setMember(undefined); setMsg(''); setDays([]); setAll(true); onClose()
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  return (
    <Sheet open={open} onClose={onClose} title={title} footer={<Button className="w-full" size="lg" onClick={send} loading={busy} disabled={!member || (!useAll && !days.length)}>{tr("Send request")}</Button>}>
      {someOnly ? (
        <div className="mb-4"><p className="mb-2 px-1 text-sm text-muted">{tr("Which of your days?")}</p>
          <WeekdayPicker series={series} value={days} onChange={setDays} disabled={scheduleDays(series).filter((d) => !myDays.includes(d))} /></div>
      ) : <DaysScope series={series} all={all} setAll={setAll} days={days} setDays={setDays} />}
      <p className="mb-3 px-1 text-sm text-muted">{useAll ? tr("Who should be responsible from now on? They get one request to accept.") : tr("Who should do {days} from now on? They accept once.", { days: days.length ? daysLabel(days) : tr("those days") })}</p>
      <PersonPicker value={member} onChange={setMember} exclude={[useAll && series.owner_status === 'accepted' ? series.owner_member_id : null]} />
      <div className="mt-4"><Field label={tr("Message (optional)")}><input className="input" placeholder={tr("My hours changed")} value={msg} onChange={(e) => setMsg(e.target.value)} /></Field></div>
    </Sheet>
  )
}

/** "I'll do Mondays": takes effect right away. */
export function TakeDaysSheet({ open, onClose, series }: { open: boolean; onClose: () => void; series: TaskSeries }) {
  const qc = useQueryClient()
  const { me } = useHH()
  const [days, setDays] = useState<number[]>([])
  const [busy, setBusy] = useState(false)
  const mine = scheduleDays(series).filter((d) => ownerForDay(series, d) === me?.id)
  async function save() {
    setBusy(true)
    try {
      must(await supabase.rpc('take_weekdays', { p_series: series.id, p_days: days }))
      SERIES_KEYS.forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
      toast.success(tr("{days} {v} yours — everyone’s been told", { days: daysLabel(days), v: days.length === 1 ? 'is' : 'are' }))
      setDays([]); onClose()
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  return (
    <Sheet open={open} onClose={onClose} title={tr("Which days will you do?")} footer={<Button className="w-full" size="lg" onClick={save} loading={busy} disabled={!days.length}>{days.length ? tr("I’ll do {days}", { days: daysLabel(days) }) : tr("Pick days")}</Button>}>
      <p className="mb-3 px-1 text-sm text-muted">{tr("Every week from now on. The person who had those days is told; the rest stay theirs.")}</p>
      <WeekdayPicker series={series} value={days} onChange={setDays} disabled={mine} />
    </Sheet>
  )
}

/** The person responsible for one day asks for help: just this day, or from now on. */
export function NeedHelpSheet({ open, onClose, task, series, onSent }: { open: boolean; onClose: () => void; task: Task; series?: TaskSeries; onSent?: () => void }) {
  const { me, tz } = useHH()
  const qc = useQueryClient()
  const myDays = series ? scheduleDays(series).filter((d) => ownerForDay(series, d) === me?.id) : []
  const isOwner = !!series && series.owner_member_id === me?.id && series.owner_status === 'accepted'
  const canHandOver = isOwner || myDays.length > 0
  const [scope, setScope] = useState<'once' | 'always'>('once')
  const [member, setMember] = useState<string | null | undefined>(null)
  const [msg, setMsg] = useState('')
  const thisDow = task.due_at ? new Date(new Date(task.due_at).toLocaleString('en-US', { timeZone: tz })).getDay() : null
  const [all, setAll] = useState(isOwner)
  const [days, setDays] = useState<number[]>(thisDow !== null && myDays.includes(thisDow) ? [thisDow] : [])
  const [busy, setBusy] = useState(false)
  const [who, setWho] = useState<AskWho>('everyone')
  const always = scope === 'always' && canHandOver
  const end = task.due_at ? new Date(+new Date(task.due_at) + task.duration_min * 60000).toISOString() : null
  const useAll = always && isOwner && all
  async function send() {
    if (always && (!member || (!useAll && !days.length))) return
    setBusy(true)
    try {
      if (always) must(await supabase.rpc('request_series_owner', { p_series: series!.id, p_member: member, p_message: msg || null, p_days: useAll ? null : days }))
      else must(await supabase.rpc('ask_for_cover', {
        p_task: task.id, p_member: who === 'everyone' || who === 'available' ? null : who, p_message: msg || null,
        p_scope: who === 'available' ? 'available' : 'everyone',
      }))
      SERIES_KEYS.forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
      toast.success(always ? tr("Asked — nothing changes until they accept")
        : who === 'available' ? tr("Asked whoever’s free — it stays yours until someone says yes")
        : who === 'everyone' ? tr("Asked everyone — it stays yours until someone says yes") : tr("Asked — it stays yours until they say yes"))
      setMsg(''); onClose(); onSent?.()
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  return (
    <Sheet open={open} onClose={onClose} title={tr("Need help?")} footer={
      <Button className="w-full" size="lg" onClick={send} loading={busy} disabled={always ? (!member || (!useAll && !days.length)) : !who}>
        {always ? (useAll ? tr("Ask to take over") : tr("Ask to take {days}", { days: days.length ? daysLabel(days) : tr("those days") }))
          : who === 'everyone' ? tr("Ask everyone") : who === 'available' ? tr("Ask whoever’s free") : tr("Ask them")}
      </Button>
    }>
      {canHandOver && (
        <div className="mb-4">
          <Segmented value={scope} onChange={(v) => { setScope(v); setMember(v === 'once' ? null : undefined) }}
            options={[{ value: 'once', label: tr("Just this time") }, { value: 'always', label: tr("From now on") }]} />
        </div>
      )}
      {always && series && (isOwner
        ? <DaysScope series={series} all={all} setAll={setAll} days={days} setDays={setDays} />
        : <div className="mb-4"><WeekdayPicker series={series} value={days} onChange={setDays} disabled={scheduleDays(series).filter((d) => !myDays.includes(d))} /></div>)}
      <p className="mb-3 px-1 text-sm text-muted">
        {always ? (useAll ? tr("They’ll be responsible for every day once they accept. Until then it’s still yours.")
          : tr("They’ll do those weekdays every week once they accept. Until then they’re still yours."))
          : tr("Only this day. It stays yours, with reminders, until someone says yes.")}
      </p>
      {always ? <PersonPicker value={member} onChange={setMember} exclude={[me?.id]} />
        : <AskWhoPicker from={task.due_at} to={end} excludeTask={task.id} value={who} onChange={setWho} exclude={[task.assignee_member_id]} />}
      <div className="mt-4"><Field label={tr("Message (optional)")}><input className="input" placeholder={tr("Stuck at work late")} value={msg} onChange={(e) => setMsg(e.target.value)} /></Field></div>
    </Sheet>
  )
}
