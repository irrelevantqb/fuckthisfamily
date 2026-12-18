import { useQuery, useQueryClient } from '@tanstack/react-query'
import { parseISO } from 'date-fns'
import { format } from '../lib/dates'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { useHH } from '../app/household'
import { supabase } from '../lib/supabase'
import { errorMessage, must } from '../lib/errors'
import { nextLunarDates, toLunar } from '../lib/lunar'
import { todayStr } from '../lib/time'
import { Button, Field, Sheet } from './ui'
import { tr } from '../lib/i18n'

export type LunarAnniversary = {
  id: string; household_id: string; title: string; lunar_month: number; lunar_day: number; note: string | null
  remind_days: number; dates: string[]; created_by_member_id: string | null
}

/** A yes/no setting kept on this phone, shared by every screen that uses it. On by default. */
function usePhoneToggle(key: string): [boolean, (v: boolean) => void] {
  const [on, setOn] = useState(() => localStorage.getItem(key) !== '0')
  useEffect(() => {
    const f = (e: StorageEvent) => { if (e.key === key) setOn(e.newValue !== '0') }
    const g = (e: Event) => { if ((e as CustomEvent).detail === key) setOn(localStorage.getItem(key) !== '0') }
    window.addEventListener('storage', f); window.addEventListener('homebase:toggle', g)
    return () => { window.removeEventListener('storage', f); window.removeEventListener('homebase:toggle', g) }
  }, [key])
  return [on, (v) => { localStorage.setItem(key, v ? '1' : '0'); setOn(v); window.dispatchEvent(new CustomEvent('homebase:toggle', { detail: key })) }]
}
/** Show small lunar dates on the calendar (this phone). */
export const useLunarDisplay = () => usePhoneToggle('homebase:lunar')
/** Show Tết, Trung Thu and the other lunar holidays on the calendar (this phone). */
export const useTetDisplay = () => usePhoneToggle('homebase:tet')

export function useLunarAnniversaries(hid: string | undefined) {
  const { tz } = useHH()
  const qc = useQueryClient()
  const q = useQuery({
    queryKey: ['lunar', hid],
    enabled: !!hid,
    queryFn: async () => must(await supabase.from('lunar_anniversaries').select('*').eq('household_id', hid!).order('lunar_month').order('lunar_day')) as LunarAnniversary[],
  })
  // keep the stored solar dates (used for reminders) a few years ahead
  useEffect(() => {
    const today = todayStr(tz)
    const stale = (q.data ?? []).filter((a) => a.dates.filter((d) => d >= today).length < 3)
    if (!stale.length) return
    Promise.all(stale.map((a) => supabase.from('lunar_anniversaries').update({ dates: nextLunarDates(a.lunar_day, a.lunar_month, today, 10) }).eq('id', a.id)))
      .then(() => qc.invalidateQueries({ queryKey: ['lunar'] }))
  }, [q.data, tz, qc])
  return q
}

export const MONTHS = [tr("Giêng"), tr("Hai"), tr("Ba"), 'Tư', 'Năm', 'Sáu', 'Bảy', 'Tám', tr("Chín"), 'Mười', 'Mười một', tr("Chạp")]

/** Add or edit a giỗ (or any yearly lunar date). */
export function LunarSheet({ open, onClose, initial }: { open: boolean; onClose: () => void; initial?: LunarAnniversary | null }) {
  const { hid, tz, me } = useHH()
  const qc = useQueryClient()
  const [title, setTitle] = useState('')
  const [month, setMonth] = useState(1)
  const [day, setDay] = useState(1)
  const [remind, setRemind] = useState(3)
  const [note, setNote] = useState('')
  const [solar, setSolar] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!open) return
    setTitle(initial?.title ?? tr("Giỗ ")); setMonth(initial?.lunar_month ?? 1); setDay(initial?.lunar_day ?? 1)
    setRemind(initial?.remind_days ?? 3); setNote(initial?.note ?? ''); setSolar('')
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const today = todayStr(tz)
  const next = nextLunarDates(day, month, today, 2)
  function fromSolar(v: string) {
    setSolar(v)
    if (!v) return
    const l = toLunar(v)
    setMonth(l.month); setDay(l.day)
  }
  async function save() {
    setBusy(true)
    try {
      const row = { title: title.trim(), lunar_month: month, lunar_day: day, remind_days: remind, note: note.trim() || null, dates: nextLunarDates(day, month, today, 10) }
      if (initial) must(await supabase.from('lunar_anniversaries').update({ ...row, updated_at: new Date().toISOString() }).eq('id', initial.id).select())
      else must(await supabase.from('lunar_anniversaries').insert({ ...row, household_id: hid, created_by_member_id: me?.id }).select())
      qc.invalidateQueries({ queryKey: ['lunar'] }); toast.success(tr("Saved")); onClose()
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  async function remove() {
    if (!initial || !confirm(tr("Delete “{initial}”?", { initial: initial.title }))) return
    setBusy(true)
    try { must(await supabase.from('lunar_anniversaries').delete().eq('id', initial.id).select()); qc.invalidateQueries({ queryKey: ['lunar'] }); toast.success(tr("Deleted")); onClose() }
    catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  return (
    <Sheet open={open} onClose={onClose} title={initial ? tr("Edit lunar date") : tr("Add a giỗ or lunar date")} footer={
      <div className="space-y-2">
        <Button size="lg" className="w-full" onClick={save} loading={busy} disabled={!title.trim()}>{tr("Save")}</Button>
        {initial && <Button size="lg" variant="ghost" className="w-full text-danger" onClick={remove} disabled={busy}>{tr("Delete")}</Button>}
      </div>}>
      <p className="mb-4 px-1 text-sm text-muted">{tr("Repeats every year on the lunar date (âm lịch), so the solar date moves. Everyone in the family is reminded.")}</p>
      <Field label={tr("Name")}><input className="input" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} placeholder={tr("Giỗ ông nội")} /></Field>
      <div className="mt-3 grid grid-cols-2 gap-2.5">
        <Field label={tr("Lunar day (ngày)")}>
          <select className="input" value={day} onChange={(e) => setDay(Number(e.target.value))} aria-label={tr("Lunar day")}>
            {Array.from({ length: 30 }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}</option>)}
          </select>
        </Field>
        <Field label={tr("Lunar month (tháng)")}>
          <select className="input" value={month} onChange={(e) => setMonth(Number(e.target.value))} aria-label={tr("Lunar month")}>
            {MONTHS.map((m, i) => <option key={i} value={i + 1}>{i + 1} · {m}</option>)}
          </select>
        </Field>
      </div>
      <Field label={tr("Or pick a solar date and I’ll convert it")} ><input type="date" className="input" value={solar} onChange={(e) => fromSolar(e.target.value)} aria-label={tr("Solar date to convert")} /></Field>
      {next.length > 0 && <p className="mb-3 rounded-2xl bg-soft px-3 py-2 text-sm" data-testid="lunar-next">{tr("Next:")} <b>{format(parseISO(next[0]), 'EEE, MMM d, yyyy')}</b>{next[1] && <span className="text-muted"> {tr("· then")} {format(parseISO(next[1]), 'MMM d, yyyy')}</span>}</p>}
      <Field label={tr("Remind everyone")}>
        <select className="input" value={remind} onChange={(e) => setRemind(Number(e.target.value))} aria-label={tr("Remind")}>
          {[0, 1, 3, 7, 14].map((n) => <option key={n} value={n}>{n === 0 ? tr("Only on the day") : tr("{n} day{v} before, and on the day", { n: n, v: n === 1 ? '' : 's' })}</option>)}
        </select>
      </Field>
      <Field label={tr("Note (optional)")}><input className="input" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder={tr("At Bà Ngoại’s house")} /></Field>
    </Sheet>
  )
}
