import { PhotoPicker } from '../components/photo'
import clsx from 'clsx'
import { format } from '../lib/dates'
import { Clock, HandHelping, Plus, Settings2, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { useQueryClient } from '@tanstack/react-query'
import { useHH, useNow } from '../app/household'
import { Avatar, Button, Chip, Empty, Field, IconButton, IconTile, List, PageHeader, SectionTitle, Sheet, Spinner } from '../components/ui'
import { AvailabilityPanel } from '../components/tasks'
import { CareIcon, POTTY_OPTIONS, PottyButtons, useLogCare } from '../components/dog'
import { useDogLogs, usePetStatus } from '../lib/queries'
import { supabase } from '../lib/supabase'
import { errorMessage, must, showError } from '../lib/errors'
import { removeAvatarFile } from '../lib/photos'
import { countdown } from '../lib/potty'
import { fmtDay, fmtTime, inTz, localToIso, nowIn, relative, todayStr } from '../lib/time'
import type { CareType, Pet } from '../lib/types'
import { tr } from '../lib/i18n'

const CARE: { type: CareType; label: string }[] = [
  { type: 'walk', label: tr("Walk") }, { type: 'feed', label: tr("Fed") }, { type: 'water', label: tr("Water") },
  { type: 'medication', label: tr("Medicine") }, { type: 'grooming', label: tr("Grooming") }, { type: 'custom', label: tr("Other") },
]

export default function DogPage() {
  const { pets, isAdmin, me } = useHH()
  const [petId, setPetId] = useState<string | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const pet = pets.find((p) => p.id === petId) ?? pets[0]

  if (!pet) {
    return (
      <div>
        <PageHeader title={tr("Dog")} />
        <Empty title={tr("No pets yet")} action={me?.kind === 'adult' && <Button onClick={() => setAddOpen(true)}><Plus className="h-4 w-4" />{tr("Add your dog")}</Button>}>
          {tr("Add your dog to track potty breaks, walks, meals and medicine — with reminders based on the last real potty break.")}
        </Empty>
        <PetSheet open={addOpen} onClose={() => setAddOpen(false)} />
      </div>
    )
  }
  return (
    <div>
      <PageHeader title={pet.name} subtitle={[pet.breed, tr("Dog care")].filter(Boolean).join(' · ')}
        action={<div className="flex items-center gap-2">
          {isAdmin && <IconButton to="/settings/household" label={tr("Potty interval settings")}><Settings2 /></IconButton>}
          {pet.photo_url && <Avatar member={{ display_name: pet.name, color: '#71717A' }} photo={pet.photo_url} size={52} />}
        </div>} />
      {pets.length > 1 && <div className="mb-3 flex gap-2">{pets.map((p) => <Chip key={p.id} active={p.id === pet.id} onClick={() => setPetId(p.id)}>{p.name}</Chip>)}</div>}
      <PetView pet={pet} />
    </div>
  )
}

function PetView({ pet }: { pet: Pet }) {
  const { tz, memberById, me, isAdmin, members } = useHH()
  const now = useNow(15000)
  const statusQ = usePetStatus(pet.id)
  const logsQ = useDogLogs(pet.id, 60)
  const { log, busy } = useLogCare()
  const qc = useQueryClient()
  const [sheet, setSheet] = useState<null | 'earlier' | 'assign' | 'custom'>(null)
  const st = statusQ.data
  const c = countdown(st?.next_reminder_at ?? null, now)
  const total = (st?.retry_due_at ? st.retry_min : st?.interval_min ?? 180) * 60000
  const fraction = st?.next_reminder_at ? Math.max(0, Math.min(1, (c.ms ?? 0) / total)) : 0

  async function undo(id: string) {
    if (!confirm(tr("Remove this entry? The potty timer will recalculate."))) return
    try { must(await supabase.rpc('delete_dog_log', { p_log: id })); ['pet-status', 'dog-logs'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); toast.success(tr("Entry removed")) } catch (e) { showError(e) }
  }

  const logs = logsQ.data ?? []

  const [showAll, setShowAll] = useState(false)
  const shown = showAll ? logs : logs.slice(0, 5)
  return (
    <>
      <div className="flex flex-col items-center pb-2 pt-4">
        <Ring fraction={fraction} overdue={c.overdue}>
          <div className="text-center">
            <div className={clsx('text-[40px] font-semibold leading-none tracking-tight tabular-nums', c.overdue && 'text-danger')}>{st?.next_reminder_at ? c.label.replace(' overdue', '') : '—'}</div>
            <div className="mt-2 text-sm text-muted">{!st?.next_reminder_at ? tr("no breaks yet") : c.overdue ? 'overdue' : st.retry_due_at ? tr("until retry") : tr("until next potty")}</div>
          </div>
        </Ring>
        <p className="mt-5 text-center text-sm text-muted">
          {st?.last_success_at ? <>{tr("Last potty")} {fmtTime(st.last_success_at, tz)} · {relative(st.last_success_at, now)}{memberById(st.last_success_by) && <> {tr("by")} {memberById(st.last_success_by)!.display_name}</>}</> : tr("Log {pet}’s first potty break below", { pet: pet.name })}
          {st?.next_reminder_at && <><br />{st.retry_due_at ? tr("Retry") : tr("Due")} {tr("at")} {fmtTime(st.next_reminder_at, tz)}</>}
        </p>
      </div>

      <SectionTitle>{tr("Potty break")}</SectionTitle>
      <PottyButtons pet={pet} big />
      <div className="mt-3 flex justify-center gap-5 text-sm font-medium text-muted">
        <button onClick={() => setSheet('earlier')} className="inline-flex items-center gap-1.5 py-1"><Clock className="h-4 w-4" />{tr("It was earlier")}</button>
        <button onClick={() => setSheet('assign')} className="inline-flex items-center gap-1.5 py-1"><HandHelping className="h-4 w-4" />{tr("Ask someone")}</button>
      </div>

      <SectionTitle>{tr("Care")}</SectionTitle>
      <div className="no-scrollbar -mx-5 flex gap-2.5 overflow-x-auto px-5 pb-1">
        {CARE.map(({ type, label }) => {
          const last = type === 'walk' ? st?.last_walk_at : type === 'feed' ? st?.last_feed_at : type === 'water' ? st?.last_water_at : type === 'medication' ? st?.last_medication_at : null
          return (
            <div key={type} className={clsx('w-[88px] shrink-0', busy === type && 'pulse-soft')}>
              <IconTile icon={<CareIcon type={type} />} label={label} sub={last ? relative(last, now) : undefined} disabled={!!busy}
                onClick={() => type === 'custom' ? setSheet('custom') : log(pet, type)} />
            </div>
          )
        })}
      </div>
      {(pet.feeding_notes || pet.medication_notes) && (
        <div className="mt-3 px-1 text-sm text-muted">
          {pet.feeding_notes && <p><span className="text-ink">{tr("Feeding:")}</span> {pet.feeding_notes}</p>}
          {pet.medication_notes && <p className="mt-1"><span className="text-ink">{tr("Medicine:")}</span> {pet.medication_notes}</p>}
        </div>
      )}

      <SectionTitle action={logs.length > 5 && <button onClick={() => setShowAll(!showAll)}>{showAll ? tr("Show less") : tr("Show all")}</button>}>{tr("History")}</SectionTitle>
      {logsQ.isLoading ? <Spinner /> : logs.length === 0 ? <div className="card"><Empty title={tr("Nothing logged yet")}>{tr("Tap a button above each time")} {pet.name} {tr("goes out, eats or gets a walk.")}</Empty></div> : (
        <List>
          {shown.map((l) => {
            const who = memberById(l.done_by_member_id)
            const potty = POTTY_OPTIONS.find((o) => o.value === l.potty_result)
            return (
              <div key={l.id} className="flex min-h-14 items-center gap-3 px-4 py-2.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-soft text-lg">{potty ? potty.emoji : <CareIcon type={l.care_type} />}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{l.care_type === 'potty' ? (l.success ? tr("Potty · {potty}", { potty: potty?.label }) : tr("Went out, didn’t go")) : l.custom_label ?? l.care_type[0].toUpperCase() + l.care_type.slice(1)}</span>
                  <span className="block truncate text-[13px] text-muted">{fmtDay(inTz(l.occurred_at, tz), tz)} · {fmtTime(l.occurred_at, tz)}{l.notes && ` · ${l.notes}`}</span>
                </span>
                {who && <Avatar member={who} size={26} />}
                {(l.created_by === me?.user_id || isAdmin) && <button aria-label={tr("Remove entry")} onClick={() => undo(l.id)} className="p-1.5 text-muted hover:text-danger"><Trash2 className="h-4 w-4" /></button>}
              </div>
            )
          })}
        </List>
      )}

      <EarlierSheet open={sheet === 'earlier'} pet={pet} onClose={() => setSheet(null)} members={members.map((m) => ({ id: m.id, name: m.display_name }))} />
      <AssignSheet open={sheet === 'assign'} pet={pet} nextAt={st?.next_reminder_at ?? null} onClose={() => setSheet(null)} />
      <CustomSheet open={sheet === 'custom'} pet={pet} onClose={() => setSheet(null)} />
    </>
  )
}

function Ring({ fraction, overdue, children }: { fraction: number; overdue: boolean; children: React.ReactNode }) {
  const r = 70, circ = 2 * Math.PI * r
  return (
    <div className="relative h-60 w-60">
      <svg viewBox="0 0 160 160" className="h-full w-full -rotate-90">
        <circle cx="80" cy="80" r={r} fill="none" strokeWidth="6" className="stroke-line" />
        <circle cx="80" cy="80" r={r} fill="none" strokeWidth="6" strokeLinecap="round"
          className={overdue ? 'stroke-danger' : 'stroke-accent'}
          strokeDasharray={circ} strokeDashoffset={overdue ? 0 : circ * (1 - fraction)} style={{ transition: 'stroke-dashoffset .6s' }} />
      </svg>
      <div className="absolute inset-0 flex items-center justify-center">{children}</div>
    </div>
  )
}

function EarlierSheet({ open, onClose, pet, members }: { open: boolean; onClose: () => void; pet: Pet; members: { id: string; name: string }[] }) {
  const { tz, me } = useHH()
  const [date, setDate] = useState(todayStr(tz))
  const [time, setTime] = useState(format(nowIn(tz), 'HH:mm'))
  const [by, setBy] = useState(me?.id ?? '')
  return (
    <Sheet open={open} onClose={onClose} title={tr("Log an earlier potty break")}>
      <div className="grid grid-cols-2 gap-3">
        <Field label={tr("Date")}><input type="date" className="input" value={date} max={todayStr(tz)} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label={tr("Time")}><input type="time" className="input" value={time} onChange={(e) => setTime(e.target.value)} /></Field>
      </div>
      <Field label={tr("Who took them out")}>
        <select className="input" value={by} onChange={(e) => setBy(e.target.value)}>{members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select>
      </Field>
      <PottyButtons pet={pet} big at={localToIso(date, time, tz)} doneBy={by} onDone={onClose} />
    </Sheet>
  )
}

function AssignSheet({ open, onClose, pet, nextAt }: { open: boolean; onClose: () => void; pet: Pet; nextAt: string | null }) {
  const { me, tz } = useHH()
  const qc = useQueryClient()
  const [member, setMember] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const from = nextAt && nextAt > new Date().toISOString() ? nextAt : new Date().toISOString()
  const to = new Date(+new Date(from) + 15 * 60000).toISOString()
  async function send(open: boolean) {
    setBusy(true)
    try {
      must(await supabase.rpc('request_next_potty', { p_pet: pet.id, p_member: open ? null : member }))
      ;['tasks', 'pet-status', 'requests'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
      toast.success(open ? tr("Posted as an open task") : tr("Request sent")); onClose()
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  return (
    <Sheet open={open} onClose={onClose} title={tr("Next break for {pet}", { pet: pet.name })} footer={
      <div className="flex gap-2">
        <Button variant="secondary" className="flex-1" onClick={() => send(true)} loading={busy}>{tr("Anyone can take it")}</Button>
        <Button className="flex-1" onClick={() => send(false)} loading={busy} disabled={!member}>{tr("Ask")}</Button>
      </div>
    }>
      <p className="muted mb-3 text-sm">{tr("Who’s around at")} {fmtTime(from, tz)}?</p>
      <AvailabilityPanel from={from} to={to} meId={me?.id} selected={member} onSelect={(id) => setMember(id)} />
    </Sheet>
  )
}

function CustomSheet({ open, onClose, pet }: { open: boolean; onClose: () => void; pet: Pet }) {
  const { log, busy } = useLogCare()
  const [label, setLabel] = useState('')
  const [notes, setNotes] = useState('')
  return (
    <Sheet open={open} onClose={onClose} title={tr("Log other care")} footer={
      <Button className="w-full" loading={!!busy} disabled={!label.trim()} onClick={async () => { if (await log(pet, 'custom', { label, notes: notes || undefined })) { setLabel(''); setNotes(''); onClose() } }}>{tr("Log it")}</Button>
    }>
      <Field label={tr("What")}><input className="input" value={label} placeholder={tr("Brushed teeth, flea treatment…")} onChange={(e) => setLabel(e.target.value)} /></Field>
      <Field label={tr("Notes")}><input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
    </Sheet>
  )
}

export function PetSheet({ open, onClose, pet }: { open: boolean; onClose: () => void; pet?: Pet | null }) {
  const { hid, isAdmin } = useHH()
  const qc = useQueryClient()
  const [f, setF] = useState({ name: pet?.name ?? '', breed: pet?.breed ?? '', birthday: pet?.birthday ?? '', feeding_notes: pet?.feeding_notes ?? '', medication_notes: pet?.medication_notes ?? '', vet_info: pet?.vet_info ?? '', notes: pet?.notes ?? '' })
  const [busy, setBusy] = useState(false)
  async function save() {
    setBusy(true)
    const row = { name: f.name.trim(), breed: f.breed || null, birthday: f.birthday || null, feeding_notes: f.feeding_notes || null, medication_notes: f.medication_notes || null, vet_info: f.vet_info || null, notes: f.notes || null }
    try {
      if (pet) must(await supabase.from('pets').update(row).eq('id', pet.id).select())
      else must(await supabase.from('pets').insert({ ...row, household_id: hid }).select())
      qc.invalidateQueries({ queryKey: ['pets'] }); toast.success(pet ? tr("Saved") : tr("{row} added", { row: row.name })); onClose()
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  async function remove() {
    if (!pet || !confirm(tr("Remove {pet}? Their potty log and reminders are deleted too. This can’t be undone.", { pet: pet.name }))) return
    setBusy(true)
    try {
      must(await supabase.from('pets').delete().eq('id', pet.id).select())
      await removeAvatarFile(pet.photo_url).catch(() => {})
      ;['pets', 'pet-status', 'potty', 'tasks'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
      toast.success(tr("{pet} removed", { pet: pet.name })); onClose()
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  return (
    <Sheet open={open} onClose={onClose} title={pet ? tr("Edit {pet}", { pet: pet.name }) : tr("Add your dog")} footer={<Button className="w-full" onClick={save} loading={busy} disabled={!f.name.trim()}>{tr("Save")}</Button>}>
      {pet && <PhotoPicker pet={pet} />}
      <Field label={tr("Name")}><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label={tr("Breed")}><input className="input" value={f.breed} onChange={(e) => setF({ ...f, breed: e.target.value })} /></Field>
        <Field label={tr("Birthday")}><input type="date" className="input" value={f.birthday} onChange={(e) => setF({ ...f, birthday: e.target.value })} /></Field>
      </div>
      <Field label={tr("Feeding")}><input className="input" placeholder={tr("1 cup at 7 AM and 6 PM")} value={f.feeding_notes} onChange={(e) => setF({ ...f, feeding_notes: e.target.value })} /></Field>
      <Field label={tr("Medicine")}><input className="input" value={f.medication_notes} onChange={(e) => setF({ ...f, medication_notes: e.target.value })} /></Field>
      <Field label={tr("Vet")}><input className="input" value={f.vet_info} onChange={(e) => setF({ ...f, vet_info: e.target.value })} /></Field>
      <Field label={tr("Notes")}><textarea className="input min-h-16" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      {pet && isAdmin && <button type="button" onClick={remove} disabled={busy} className="mt-2 w-full py-3 text-sm font-semibold text-danger">{tr("Remove")} {pet.name}</button>}
    </Sheet>
  )
}
