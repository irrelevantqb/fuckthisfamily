import clsx from 'clsx'
import { Check, Palmtree } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { useQueryClient } from '@tanstack/react-query'
import { useHH } from '../app/household'
import { supabase } from '../lib/supabase'
import { errorMessage, must } from '../lib/errors'
import { useSchedules, useSeries } from '../lib/queries'
import { routinesFor, schedulesFor } from '../lib/breaks'
import { canManage } from '../pages/Schedule'
import { breakDates, useUpcomingBreaks } from './breaks'
import { Avatar, Button, Chip } from './ui'
import { tr } from '../lib/i18n'

type BreakProposal = { kind: string; title: string; date: string; until?: string | null }
type Turn = { kids?: string[]; proposals?: BreakProposal[]; saved?: number; declined?: Record<number, boolean> }
type Item = { title: string; from: string; to: string; on: boolean }

const uniq = (a: string[]) => [...new Set(a)]

/**
 * Days off the AI found on a school calendar. Each becomes a break for the picked kids (their weekly
 * times and the routines about them pause); one that overlaps a planned break is added to it instead.
 */
export function BreakImportReview({ turn, onSaved, onDecline }: { turn: Turn; onSaved: (n: number) => void; onDecline: (v: boolean) => void }) {
  const { hid, members, me, isAdmin } = useHH()
  const qc = useQueryClient()
  const series = useSeries(hid).data ?? []
  const schedules = useSchedules(hid).data?.schedules ?? []
  const upcoming = useUpcomingBreaks()
  const [items, setItems] = useState<Item[]>(() => (turn.proposals ?? []).filter((p) => p.kind === 'break').map((p) => ({ title: p.title, from: p.date, to: p.until ?? p.date, on: true })))
  const [kids, setKids] = useState<string[]>(turn.kids ?? [])
  const [edit, setEdit] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState<number | null>(turn.saved ?? null)
  const declined = !!turn.declined?.[-1]
  const set = (k: number, patch: Partial<Item>) => setItems((x) => x.map((it, i) => i === k ? { ...it, ...patch } : it))
  const chosen = items.filter((i) => i.on && i.title.trim() && i.from && i.to >= i.from)
  const existing = (it: Item) => upcoming.find((b) => b.starts_on <= it.to && b.ends_on >= it.from)
  const isAdult = me?.kind === 'adult'

  async function save() {
    setSaving(true)
    let n = 0
    try {
      for (const it of chosen) {
        const people = members.filter((m) => kids.includes(m.id))
        const ser = people.flatMap((m) => routinesFor(m, series))
        const sch = people.filter((m) => canManage(me, isAdmin, m)).flatMap((m) => schedulesFor(m, schedules, it.from, it.to))
        const b = existing(it)
        const args = b
          ? { p_title: b.title, p_from: b.starts_on, p_to: b.ends_on, p_id: b.id, p_series: uniq([...b.series_ids, ...ser]), p_schedules: uniq([...(b.schedule_ids ?? []), ...sch]), p_members: uniq([...(b.member_ids ?? []), ...kids]) }
          : { p_title: it.title.trim(), p_from: it.from, p_to: it.to, p_id: null, p_series: uniq(ser), p_schedules: uniq(sch), p_members: kids }
        if (!args.p_series.length && !args.p_schedules.length && !args.p_members.length) continue
        must(await supabase.rpc('save_routine_break', { p_household: hid, ...args }))
        n++
      }
      ;['breaks', 'tasks', 'series', 'busy', 'schedules', 'suggest'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
      setSaved(n); onSaved(n)
      toast.success(tr("Added {n} break{v}", { n: n, v: n === 1 ? '' : 's' }))
    } catch (e) { toast.error(errorMessage(e)) } finally { setSaving(false) }
  }

  return (
    <div className="card space-y-3 py-4" data-testid="break-review">
      <p className="font-semibold">{tr("Days off found")}</p>
      <div>
        <span className="label">{tr("Whose school?")}</span>
        <div className="flex flex-wrap gap-2">
          {members.filter((m) => m.id !== me?.id).map((m) => (
            <Chip key={m.id} color={m.color} active={kids.includes(m.id)} onClick={() => saved === null && setKids(kids.includes(m.id) ? kids.filter((x) => x !== m.id) : [...kids, m.id])}><Avatar member={m} size={18} />{m.display_name}</Chip>
          ))}
        </div>
        {!kids.length && <p className="mt-1.5 text-xs text-muted">{tr("Pick at least one person: their weekly times and routines pause on these days.")}</p>}
      </div>
      <ul className="space-y-2">
        {items.map((it, k) => {
          const b = existing(it)
          return (
            <li key={k} className={clsx('rounded-2xl bg-soft p-3', !it.on && 'opacity-50')}>
              <div className="flex items-center gap-2">
                {edit && <input type="checkbox" checked={it.on} onChange={(e) => set(k, { on: e.target.checked })} aria-label={tr("Include {it}", { it: it.title })} className="h-5 w-5 accent-[var(--accent)]" />}
                <Palmtree className="h-4 w-4 shrink-0 text-muted" />
                {edit ? <input className="input !min-h-9 min-w-0 flex-1 !rounded-xl !px-2.5 !py-1 font-semibold" value={it.title} maxLength={80} onChange={(e) => set(k, { title: e.target.value })} aria-label={tr("Name")} />
                  : <span className={clsx('min-w-0 flex-1 font-semibold', (!it.on || declined) && 'line-through')}>{it.title}</span>}
              </div>
              {edit ? (
                <div className="mt-2 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 pl-7 text-sm">
                  <input type="date" className="input !min-h-9 min-w-0 !rounded-xl !px-1.5 !py-1 !text-[13px]" value={it.from} onChange={(e) => set(k, { from: e.target.value, to: it.to < e.target.value ? e.target.value : it.to })} aria-label={tr("{it} first day", { it: it.title })} />
                  <span className="text-muted">{tr("to")}</span>
                  <input type="date" className="input !min-h-9 min-w-0 !rounded-xl !px-1.5 !py-1 !text-[13px]" value={it.to} min={it.from} onChange={(e) => set(k, { to: e.target.value })} aria-label={tr("{it} last day", { it: it.title })} />
                </div>
              ) : <p className="mt-0.5 pl-6 text-sm">{breakDates({ starts_on: it.from, ends_on: it.to })}</p>}
              {b && <p className="mt-1 pl-6 text-xs text-muted">{tr("Overlaps")} {b.title} ({breakDates(b)}{tr(") — will be added to it")}</p>}
            </li>
          )
        })}
      </ul>
      {saved !== null ? (
        <Link to="/tasks?tab=routines" className="inline-flex items-center gap-1.5 text-sm font-semibold"><Check className="h-4 w-4" />{tr("Added")} {saved} {tr("· See breaks")}</Link>
      ) : declined ? (
        <div className="flex items-center gap-3 text-sm text-muted">{tr("Declined")}<button className="font-semibold text-accent" onClick={() => onDecline(false)}>{tr("Undo")}</button></div>
      ) : !isAdult ? <p className="text-sm text-muted">{tr("Ask a grown-up to add these breaks.")}</p> : (
        <div className="flex gap-2">
          <Button className="flex-1 whitespace-nowrap" onClick={save} loading={saving} disabled={!chosen.length || !kids.length}>{tr("Add")} {chosen.length} {tr("break")}{chosen.length === 1 ? '' : 's'}</Button>
          <Button variant="secondary" onClick={() => setEdit(!edit)}>{edit ? tr("Done") : tr("Adjust")}</Button>
          <Button variant="ghost" onClick={() => onDecline(true)}>{tr("Decline")}</Button>
        </div>
      )}
    </div>
  )
}
