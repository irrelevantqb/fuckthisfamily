import clsx from 'clsx'
import { Check, Palmtree, Plus } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { useQueryClient } from '@tanstack/react-query'
import { parseISO } from 'date-fns'
import { format } from '../lib/dates'
import { useHH } from '../app/household'
import { supabase } from '../lib/supabase'
import { errorMessage, must } from '../lib/errors'
import { useBreaks, useSchedules, useSeries } from '../lib/queries'
import { breakSummary, routinesFor, schedulesFor } from '../lib/breaks'
import { shiftTimes, weekdaysLabel } from '../lib/schedule'
import { canManage } from '../pages/Schedule'
import { todayStr } from '../lib/time'
import type { RoutineBreak } from '../lib/types'
import { Avatar, Button, Chip, Field, List, ListRow, SectionTitle, Sheet } from './ui'
import { tr } from '../lib/i18n'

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

const KEYS = ['breaks', 'tasks', 'task', 'series', 'requests', 'busy', 'chat-tasks', 'schedules', 'suggest']

const overlaps = (b: Pick<RoutineBreak, 'starts_on' | 'ends_on'>, from: string, to: string) => !!from && !!to && b.starts_on <= to && b.ends_on >= from
const toggle = (list: string[], id: string, on: boolean) => on ? (list.includes(id) ? list : [...list, id]) : list.filter((x) => x !== id)

/**
 * Add or change a break: a name, dates, who's off, and which routines and weekly schedules are off.
 * Picking a person ticks their weekly schedules and the routines about them; anything can be unticked.
 * A new break can instead be added to one that's already planned.
 */
export function BreakSheet({ open, onClose, initial, preselect, people }: {
  open: boolean; onClose: () => void; initial?: RoutineBreak | null; preselect?: string[]; people?: string[]
}) {
  const { hid, tz, members, me, isAdmin } = useHH()
  const qc = useQueryClient()
  const allSeries = useSeries(hid).data ?? []
  const allSchedules = useSchedules(hid).data?.schedules ?? []
  const upcoming = useUpcomingBreaks()
  const [target, setTarget] = useState<RoutineBreak | null>(null) // the break being changed (or added to)
  const [title, setTitle] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [scheds, setScheds] = useState<string[]>([])
  const [who, setWho] = useState<string[]>([])
  const [busy, setBusy] = useState(false)

  function load(b: RoutineBreak | null, addPeople: string[] = [], addSeries: string[] = []) {
    setTarget(b)
    const f = b?.starts_on ?? todayStr(tz), t = b?.ends_on ?? todayStr(tz)
    setTitle(b?.title ?? ''); setFrom(f); setTo(t)
    let ser = [...(b?.series_ids ?? []), ...addSeries], sch = [...(b?.schedule_ids ?? [])], ppl = [...(b?.member_ids ?? [])]
    for (const id of addPeople) {
      const m = members.find((x) => x.id === id); if (!m || ppl.includes(id)) continue
      ppl = [...ppl, id]
      ser = [...ser, ...routinesFor(m, allSeries)]
      if (canManage(me, isAdmin, m)) sch = [...sch, ...schedulesFor(m, allSchedules, f, t)]
    }
    setPicked([...new Set(ser)]); setScheds([...new Set(sch)]); setWho(ppl)
  }
  useEffect(() => { if (open) load(initial ?? null, people ?? [], initial ? [] : preselect ?? []) }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  function pickPerson(id: string) {
    const m = members.find((x) => x.id === id); if (!m) return
    const on = !who.includes(id)
    setWho(toggle(who, id, on))
    setPicked(routinesFor(m, allSeries).reduce((l, x) => toggle(l, x, on), picked))
    if (canManage(me, isAdmin, m)) setScheds(schedulesFor(m, allSchedules, from, to).reduce((l, x) => toggle(l, x, on), scheds))
  }

  const series = allSeries.filter((s) => s.active || picked.includes(s.id))
  const schedList = allSchedules.filter((s) => scheds.includes(s.id) || (who.includes(s.member_id) && schedulesFor({ id: s.member_id, display_name: '' }, [s], from, to).length > 0))
  const all = series.length > 0 && series.every((s) => picked.includes(s.id))
  const clash = !target ? upcoming.find((b) => overlaps(b, from, to)) : undefined
  const nothing = picked.length + scheds.length + who.length === 0
  const refresh = () => KEYS.forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
  async function save() {
    setBusy(true)
    try {
      must(await supabase.rpc('save_routine_break', { p_household: hid, p_title: title.trim() || tr("Break"), p_from: from, p_to: to, p_series: picked, p_id: target?.id ?? null, p_schedules: scheds, p_members: who }))
      refresh(); toast.success(tr("{v} saved — those days are off", { v: title.trim() || tr("Break") })); onClose()
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  async function remove() {
    if (!target || !confirm(tr("Delete “{target}”? Routines and schedules go back to normal on those days.", { target: target.title }))) return
    setBusy(true)
    try { must(await supabase.rpc('delete_routine_break', { p_break: target.id })); refresh(); toast.success(tr("Break removed — days are back on")); onClose() }
    catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  const check = (on: boolean) => <span className={clsx('flex h-6 w-6 shrink-0 items-center justify-center rounded-md ring-1 transition', on ? 'bg-accent text-accent-fg ring-accent' : 'ring-line-strong')}>{on && <Check className="h-4 w-4" strokeWidth={3} />}</span>
  const editingExisting = !!initial

  return (
    <Sheet open={open} onClose={onClose} title={editingExisting ? tr("Edit break") : target ? tr("Add to {target}", { target: target.title }) : tr("Add a break")} footer={
      <div className="space-y-2">
        <Button size="lg" className="w-full" onClick={save} loading={busy} disabled={!from || !to || to < from || nothing}>{target ? tr("Save") : tr("Turn these days off")}</Button>
        {editingExisting && <Button size="lg" variant="ghost" className="w-full text-danger" onClick={remove} disabled={busy}>{tr("Delete break")}</Button>}
      </div>}>
      {!editingExisting && upcoming.length > 0 && (
        <div className="mb-4" data-testid="break-target">
          <span className="label">{tr("Add to")}</span>
          <div className="no-scrollbar -mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
            <Chip active={!target} onClick={() => load(null, who)}>{tr("New break")}</Chip>
            {upcoming.map((b) => <Chip key={b.id} active={target?.id === b.id} onClick={() => load(b, who, picked)}><Palmtree className="h-4 w-4" />{b.title} · {breakDates(b)}</Chip>)}
          </div>
        </div>
      )}
      {!editingExisting && !target && <p className="mb-4 px-1 text-sm text-muted">{tr("For school holidays, trips or sick days. Pick who’s off — their weekly times and routines skip these days, then carry on as usual.")}</p>}
      <Field label={tr("Name")}><input className="input" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} placeholder={tr("Winter break")} /></Field>
      <div className="mt-3 grid grid-cols-2 gap-2.5">
        <Field label={tr("First day off")}><input type="date" className="input" value={from} onChange={(e) => { setFrom(e.target.value); if (!to || to < e.target.value) setTo(e.target.value) }} /></Field>
        <Field label={tr("Last day off")}><input type="date" className="input" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></Field>
      </div>
      {clash && (
        <button type="button" onClick={() => load(clash, who, picked)} className="mt-3 flex w-full items-center gap-2.5 rounded-2xl bg-soft px-3.5 py-2.5 text-left text-sm" data-testid="break-clash">
          <Palmtree className="h-4 w-4 shrink-0" /><span className="min-w-0 flex-1"><b>{clash.title}</b> {tr("is already on these days (")}{breakDates(clash)}).</span><span className="shrink-0 font-semibold text-accent">{tr("Add to it")}</span>
        </button>
      )}

      <span className="label mt-5 block">{tr("Who’s on break?")}</span>
      <div className="flex flex-wrap gap-2" data-testid="break-people">
        {members.map((m) => (
          <Chip key={m.id} color={m.color} active={who.includes(m.id)} onClick={() => pickPerson(m.id)}><Avatar member={m} size={20} />{m.id === me?.id ? tr("Me") : m.display_name}</Chip>
        ))}
      </div>

      {schedList.length > 0 && <>
        <span className="mt-5 block px-1 text-sm font-medium text-muted">{tr("Weekly times that are off")}</span>
        <List className="mt-2">
          {schedList.map((s) => {
            const on = scheds.includes(s.id), m = members.find((x) => x.id === s.member_id), ok = canManage(me, isAdmin, m)
            return (
              <button key={s.id} type="button" role="checkbox" aria-checked={on} disabled={!ok} onClick={() => setScheds(toggle(scheds, s.id, !on))}
                className="flex min-h-13 w-full items-center gap-3 px-4 py-2.5 text-left active:bg-soft disabled:opacity-60">
                {check(on)}
                <span className="min-w-0 flex-1"><span className="block truncate">{s.title}</span><span className="block truncate text-xs text-muted">{m?.display_name} · {weekdaysLabel(s.days_of_week)} · {shiftTimes(s)}</span></span>
              </button>
            )
          })}
        </List>
      </>}

      <div className="mt-5 flex items-center justify-between px-1">
        <span className="text-sm font-medium text-muted">{tr("Routines that are off")}</span>
        {series.length > 0 && <button type="button" className="text-sm font-semibold" onClick={() => setPicked(all ? [] : series.map((s) => s.id))}>{all ? tr("Clear all") : tr("Select all")}</button>}
      </div>
      {series.length === 0 ? <p className="mt-2 px-1 text-sm text-muted">{tr("No routines yet.")}</p> : (
        <List className="mt-2">
          {series.map((s) => {
            const on = picked.includes(s.id)
            return (
              <button key={s.id} type="button" role="checkbox" aria-checked={on} onClick={() => setPicked(toggle(picked, s.id, !on))}
                className="flex min-h-13 w-full items-center gap-3 px-4 py-2.5 text-left active:bg-soft">
                {check(on)}
                <span className="min-w-0 flex-1 truncate">{s.title}</span>
              </button>
            )
          })}
        </List>
      )}
    </Sheet>
  )
}

/** "Breaks" section for the routines list. */
export function BreaksSection() {
  const { me, members } = useHH()
  const nameOf = (id: string) => members.find((m) => m.id === id)?.display_name
  const list = useUpcomingBreaks()
  const [editing, setEditing] = useState<RoutineBreak | null | 'new'>(null)
  if (me?.kind !== 'adult') return null
  return (
    <>
      <SectionTitle action={<button type="button" className="inline-flex items-center gap-1 text-sm font-semibold" onClick={() => setEditing('new')}><Plus className="h-4 w-4" />{tr("Add a break")}</button>}>{tr("Breaks")}</SectionTitle>
      {list.length === 0 ? <p className="px-1 text-sm text-muted">{tr("No school or holiday breaks coming up. Add one to turn routine days off (like winter break).")}</p> : (
        <List>
          {list.map((b) => (
            <ListRow key={b.id} icon={<Palmtree />} label={b.title} sub={`${breakDates(b)} · ${breakSummary(b, nameOf)}`} onClick={() => setEditing(b)} />
          ))}
        </List>
      )}
      <BreakSheet open={editing !== null} onClose={() => setEditing(null)} initial={editing === 'new' ? null : editing} />
    </>
  )
}
