import clsx from 'clsx'
import { Check, Palmtree, Plus } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { useQueryClient } from '@tanstack/react-query'
import { format, parseISO } from 'date-fns'
import { useHH } from '../app/household'
import { supabase } from '../lib/supabase'
import { errorMessage, must } from '../lib/errors'
import { useBreaks, useSeries } from '../lib/queries'
import { todayStr } from '../lib/time'
import type { RoutineBreak } from '../lib/types'
import { Button, Field, List, ListRow, SectionTitle, Sheet } from './ui'

export function breakDates(b: Pick<RoutineBreak, 'starts_on' | 'ends_on'>) {
  const a = parseISO(b.starts_on), z = parseISO(b.ends_on)
  if (b.starts_on === b.ends_on) return format(a, 'EEE, MMM d')
  return a.getFullYear() === z.getFullYear() && a.getMonth() === z.getMonth()
    ? `${format(a, 'MMM d')} – ${format(z, 'd')}` : `${format(a, 'MMM d')} – ${format(z, 'MMM d')}`
}

/** Breaks that aren't over yet (today or later). */
export function useUpcomingBreaks() {
  const { hid, tz } = useHH()
  const today = todayStr(tz)
  return (useBreaks(hid).data ?? []).filter((b) => b.ends_on >= today)
}

const KEYS = ['breaks', 'tasks', 'task', 'series', 'requests', 'busy', 'chat-tasks']

/** Add or change a break: a name, dates, and which routines are off. */
export function BreakSheet({ open, onClose, initial, preselect }: { open: boolean; onClose: () => void; initial?: RoutineBreak | null; preselect?: string[] }) {
  const { hid, tz } = useHH()
  const qc = useQueryClient()
  const series = useSeries(hid).data ?? []
  const [title, setTitle] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!open) return
    setTitle(initial?.title ?? 'Winter break')
    setFrom(initial?.starts_on ?? todayStr(tz))
    setTo(initial?.ends_on ?? todayStr(tz))
    setPicked(initial?.series_ids ?? preselect ?? series.map((s) => s.id))
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  const all = series.length > 0 && series.every((s) => picked.includes(s.id))
  const refresh = () => KEYS.forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
  async function save() {
    setBusy(true)
    try {
      must(await supabase.rpc('save_routine_break', { p_household: hid, p_title: title, p_from: from, p_to: to, p_series: picked, p_id: initial?.id ?? null }))
      refresh(); toast.success(`${title.trim() || 'Break'} saved — those days are off`); onClose()
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  async function remove() {
    if (!initial || !confirm(`Delete “${initial.title}”? The routines go back to normal on those days.`)) return
    setBusy(true)
    try { must(await supabase.rpc('delete_routine_break', { p_break: initial.id })); refresh(); toast.success('Break removed — days are back on'); onClose() }
    catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }

  return (
    <Sheet open={open} onClose={onClose} title={initial ? 'Edit break' : 'Add a break'} footer={
      <div className="space-y-2">
        <Button size="lg" className="w-full" onClick={save} loading={busy} disabled={!from || !to || to < from || picked.length === 0}>{initial ? 'Save' : 'Turn these days off'}</Button>
        {initial && <Button size="lg" variant="ghost" className="w-full text-danger" onClick={remove} disabled={busy}>Delete break</Button>}
      </div>}>
      <p className="mb-4 px-1 text-sm text-muted">For school holidays, trips or sick weeks. The routines skip these days for everyone, then carry on as usual.</p>
      <Field label="Name"><input className="input" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} placeholder="Winter break" /></Field>
      <div className="mt-3 grid grid-cols-2 gap-2.5">
        <Field label="First day off"><input type="date" className="input" value={from} onChange={(e) => { setFrom(e.target.value); if (!to || to < e.target.value) setTo(e.target.value) }} /></Field>
        <Field label="Last day off"><input type="date" className="input" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></Field>
      </div>
      <div className="mt-5 flex items-center justify-between px-1">
        <span className="text-sm font-medium text-muted">Routines that are off</span>
        <button type="button" className="text-sm font-semibold" onClick={() => setPicked(all ? [] : series.map((s) => s.id))}>{all ? 'Clear all' : 'Select all'}</button>
      </div>
      <List className="mt-2">
        {series.map((s) => {
          const on = picked.includes(s.id)
          return (
            <button key={s.id} type="button" role="checkbox" aria-checked={on} onClick={() => setPicked(on ? picked.filter((x) => x !== s.id) : [...picked, s.id])}
              className="flex min-h-13 w-full items-center gap-3 px-4 py-2.5 text-left active:bg-soft">
              <span className={clsx('flex h-6 w-6 shrink-0 items-center justify-center rounded-md ring-1 transition', on ? 'bg-accent text-accent-fg ring-accent' : 'ring-line-strong')}>{on && <Check className="h-4 w-4" strokeWidth={3} />}</span>
              <span className="min-w-0 flex-1 truncate">{s.title}</span>
            </button>
          )
        })}
      </List>
    </Sheet>
  )
}

/** "Breaks" section for the routines list. */
export function BreaksSection() {
  const { me } = useHH()
  const list = useUpcomingBreaks()
  const [editing, setEditing] = useState<RoutineBreak | null | 'new'>(null)
  if (me?.kind !== 'adult') return null
  return (
    <>
      <SectionTitle action={<button type="button" className="inline-flex items-center gap-1 text-sm font-semibold" onClick={() => setEditing('new')}><Plus className="h-4 w-4" />Add a break</button>}>Breaks</SectionTitle>
      {list.length === 0 ? <p className="px-1 text-sm text-muted">No school or holiday breaks coming up. Add one to turn routine days off (like winter break).</p> : (
        <List>
          {list.map((b) => (
            <ListRow key={b.id} icon={<Palmtree />} label={b.title} sub={`${breakDates(b)} · ${b.series_ids.length} routine${b.series_ids.length === 1 ? '' : 's'} off`} onClick={() => setEditing(b)} />
          ))}
        </List>
      )}
      <BreakSheet open={editing !== null} onClose={() => setEditing(null)} initial={editing === 'new' ? null : editing} />
    </>
  )
}
