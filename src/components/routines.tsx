import clsx from 'clsx'
import { Users } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { useQueryClient } from '@tanstack/react-query'
import { useHH } from '../app/household'
import { supabase } from '../lib/supabase'
import { errorMessage, must } from '../lib/errors'
import { repeatLabel } from '../lib/recurrence'
import { timeLabel } from '../lib/time'
import type { Task, TaskSeries } from '../lib/types'
import { Avatar, Button, Field, Segmented, Sheet } from './ui'

export const SERIES_KEYS = ['tasks', 'task', 'requests', 'activity', 'series', 'series-requests', 'busy', 'suggest']

export function routineLabel(s: Pick<TaskSeries, 'recurrence' | 'start_time'>) {
  return `${repeatLabel(s.recurrence)} · ${timeLabel(s.start_time)}`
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
          <span className="flex-1"><span className="block font-medium">Anyone</span><span className={clsx('block text-sm', value === null ? 'opacity-70' : 'text-muted')}>First yes takes it</span></span>
        </button>
      )}
      {people.map((m) => (
        <button key={m.id} type="button" className={row(value === m.id)} onClick={() => onChange(m.id)}>
          <Avatar member={m} size={32} />
          <span className="flex-1 font-medium">{m.display_name}</span>
        </button>
      ))}
      {people.length === 0 && !anyone && <p className="p-4 text-sm text-muted">Nobody else has a login yet. Invite them from Settings → Family.</p>}
    </div>
  )
}

/** Ask someone to become responsible for a routine from now on. */
export function HandoverSheet({ open, onClose, series, title = 'Ask for a change' }: { open: boolean; onClose: () => void; series: TaskSeries; title?: string }) {
  const qc = useQueryClient()
  const [member, setMember] = useState<string | null | undefined>(undefined)
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  async function send() {
    if (!member) return
    setBusy(true)
    try {
      must(await supabase.rpc('request_series_owner', { p_series: series.id, p_member: member, p_message: msg || null }))
      SERIES_KEYS.forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
      toast.success(series.owner_status === 'accepted' ? 'Asked — you stay responsible until they accept' : 'Request sent')
      setMember(undefined); setMsg(''); onClose()
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  return (
    <Sheet open={open} onClose={onClose} title={title} footer={<Button className="w-full" size="lg" onClick={send} loading={busy} disabled={!member}>Send request</Button>}>
      <p className="mb-3 px-1 text-sm text-muted">Who should be responsible from now on? They get one request to accept.</p>
      <PersonPicker value={member} onChange={setMember} exclude={[series.owner_status === 'accepted' ? series.owner_member_id : null]} />
      <div className="mt-4"><Field label="Message (optional)"><input className="input" placeholder="My hours changed" value={msg} onChange={(e) => setMsg(e.target.value)} /></Field></div>
    </Sheet>
  )
}

/** The person responsible for one day asks for help: just this day, or from now on. */
export function NeedHelpSheet({ open, onClose, task, series }: { open: boolean; onClose: () => void; task: Task; series?: TaskSeries }) {
  const { me } = useHH()
  const qc = useQueryClient()
  const canHandOver = !!series && series.owner_member_id === me?.id
  const [scope, setScope] = useState<'once' | 'always'>('once')
  const [member, setMember] = useState<string | null | undefined>(null)
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const always = scope === 'always' && canHandOver
  async function send() {
    if (always && !member) return
    setBusy(true)
    try {
      if (always) must(await supabase.rpc('request_series_owner', { p_series: series!.id, p_member: member, p_message: msg || null }))
      else must(await supabase.rpc('ask_for_cover', { p_task: task.id, p_member: member ?? null, p_message: msg || null }))
      SERIES_KEYS.forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
      toast.success(always ? 'Asked — you stay responsible until they accept'
        : member ? 'Asked — it stays yours until they say yes' : 'Asked everyone — it stays yours until someone says yes')
      setMsg(''); onClose()
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  return (
    <Sheet open={open} onClose={onClose} title="Need help?" footer={
      <Button className="w-full" size="lg" onClick={send} loading={busy} disabled={always && !member}>{always ? 'Ask to take over' : member ? 'Ask them' : 'Ask everyone'}</Button>
    }>
      {canHandOver && (
        <div className="mb-4">
          <Segmented value={scope} onChange={(v) => { setScope(v); setMember(v === 'once' ? null : undefined) }}
            options={[{ value: 'once', label: 'Just this time' }, { value: 'always', label: 'From now on' }]} />
        </div>
      )}
      <p className="mb-3 px-1 text-sm text-muted">
        {always ? 'They’ll be responsible for every day once they accept. Until then it’s still yours.'
          : 'Only this day. It stays yours, with reminders, until someone says yes.'}
      </p>
      <PersonPicker value={member} onChange={setMember} exclude={[me?.id]} anyone={!always} />
      <div className="mt-4"><Field label="Message (optional)"><input className="input" placeholder="Stuck at work late" value={msg} onChange={(e) => setMsg(e.target.value)} /></Field></div>
    </Sheet>
  )
}
