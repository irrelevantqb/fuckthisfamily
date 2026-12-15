import clsx from 'clsx'
import { format } from 'date-fns'
import { Clock, HandHelping, Plus, Settings2, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { useQueryClient } from '@tanstack/react-query'
import { useHH, useNow } from '../app/household'
import { Avatar, Button, Card, Chip, Empty, Field, PageHeader, SectionTitle, Sheet, Spinner } from '../components/ui'
import { AvailabilityPanel } from '../components/tasks'
import { CareIcon, POTTY_OPTIONS, PottyButtons, PottyStatusLine, useLogCare } from '../components/dog'
import { useDogLogs, usePetStatus } from '../lib/queries'
import { supabase } from '../lib/supabase'
import { errorMessage, must, showError } from '../lib/errors'
import { countdown } from '../lib/potty'
import { fmtDay, fmtTime, inTz, localToIso, nowIn, relative, todayStr } from '../lib/time'
import type { CareType, Pet } from '../lib/types'

const CARE: { type: CareType; label: string }[] = [
  { type: 'walk', label: 'Walk' }, { type: 'feed', label: 'Fed' }, { type: 'water', label: 'Water' },
  { type: 'medication', label: 'Medicine' }, { type: 'grooming', label: 'Grooming' }, { type: 'custom', label: 'Other' },
]

export default function DogPage() {
  const { pets, isAdmin, me } = useHH()
  const [petId, setPetId] = useState<string | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const pet = pets.find((p) => p.id === petId) ?? pets[0]

  if (!pet) {
    return (
      <div>
        <PageHeader title="Dog" />
        <Empty title="No pets yet" action={me?.kind === 'adult' && <Button onClick={() => setAddOpen(true)}><Plus className="h-4 w-4" />Add your dog</Button>}>
          Add your dog to track potty breaks, walks, meals and medicine — with reminders based on the last real potty break.
        </Empty>
        <PetSheet open={addOpen} onClose={() => setAddOpen(false)} />
      </div>
    )
  }
  return (
    <div>
      <PageHeader title={pet.name} subtitle={[pet.breed, 'Dog care'].filter(Boolean).join(' · ')}
        action={isAdmin && <Link to="/settings/household" className="rounded-full p-2.5 hover:bg-stone-200/60" aria-label="Potty interval settings"><Settings2 className="h-5 w-5" /></Link>} />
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
    if (!confirm('Remove this entry? The potty timer will recalculate.')) return
    try { must(await supabase.rpc('delete_dog_log', { p_log: id })); ['pet-status', 'dog-logs'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); toast.success('Entry removed') } catch (e) { showError(e) }
  }

  const logs = logsQ.data ?? []
  const groups = new Map<string, typeof logs>()
  for (const l of logs) { const k = fmtDay(inTz(l.occurred_at, tz), tz); groups.set(k, [...(groups.get(k) ?? []), l]) }

  return (
    <>
      <Card className={clsx('flex flex-col items-center gap-3 py-6', st?.is_overdue && 'ring-2 ring-red-300 dark:ring-red-800')}>
        <Ring fraction={fraction} overdue={c.overdue}>
          <div className="text-center">
            <div className={clsx('text-3xl font-extrabold tabular-nums', c.overdue && 'text-red-600')}>{st?.next_reminder_at ? c.label.replace(' overdue', '') : '—'}</div>
            <div className="muted text-xs font-semibold uppercase">{!st?.next_reminder_at ? 'no breaks yet' : c.overdue ? 'overdue' : st.retry_due_at ? 'until retry' : 'until next potty'}</div>
          </div>
        </Ring>
        <div className="w-full"><PottyStatusLine status={st} pet={pet} /></div>
      </Card>

      <SectionTitle>Potty break — just now</SectionTitle>
      <PottyButtons pet={pet} big />
      <div className="mt-2 flex gap-2">
        <Button variant="ghost" size="sm" onClick={() => setSheet('earlier')}><Clock className="h-4 w-4" />It was earlier…</Button>
        <Button variant="ghost" size="sm" onClick={() => setSheet('assign')}><HandHelping className="h-4 w-4" />Ask someone to take the next one</Button>
      </div>

      <SectionTitle>Other care</SectionTitle>
      <div className="grid grid-cols-3 gap-2">
        {CARE.map(({ type, label }) => {
          const last = type === 'walk' ? st?.last_walk_at : type === 'feed' ? st?.last_feed_at : type === 'water' ? st?.last_water_at : type === 'medication' ? st?.last_medication_at : null
          return (
            <button key={type} disabled={!!busy} onClick={() => type === 'custom' ? setSheet('custom') : log(pet, type)}
              className={clsx('flex min-h-20 flex-col items-center justify-center rounded-2xl bg-white text-sm font-semibold ring-1 ring-stone-200 active:scale-95 disabled:opacity-50 dark:bg-stone-900 dark:ring-stone-800', busy === type && 'pulse-soft')}>
              <span className="text-2xl"><CareIcon type={type} /></span>{label}
              {last && <span className="muted text-[11px] font-normal">{relative(last, now)}</span>}
            </button>
          )
        })}
      </div>
      {(pet.feeding_notes || pet.medication_notes) && (
        <Card className="mt-3 text-sm">
          {pet.feeding_notes && <p><b>Feeding:</b> {pet.feeding_notes}</p>}
          {pet.medication_notes && <p className="mt-1"><b>Medicine:</b> {pet.medication_notes}</p>}
        </Card>
      )}

      <SectionTitle>History</SectionTitle>
      {logsQ.isLoading ? <Spinner /> : logs.length === 0 ? <Empty title="Nothing logged yet">Tap a button above each time {pet.name} goes out, eats or gets a walk.</Empty> : (
        [...groups.entries()].map(([day, items]) => (
          <div key={day} className="mb-3">
            <div className="muted mb-1 px-1 text-xs font-bold uppercase">{day}</div>
            <div className="card divide-y divide-stone-100 p-0 dark:divide-stone-800">
              {items.map((l) => {
                const who = memberById(l.done_by_member_id)
                const potty = POTTY_OPTIONS.find((o) => o.value === l.potty_result)
                return (
                  <div key={l.id} className="flex min-h-12 items-center gap-3 px-4 py-2">
                    <span className="w-16 text-sm font-semibold tabular-nums">{fmtTime(l.occurred_at, tz)}</span>
                    <span className="text-lg">{potty ? potty.emoji : <CareIcon type={l.care_type} />}</span>
                    <span className="min-w-0 flex-1 text-sm">
                      <b>{l.care_type === 'potty' ? (l.success ? `Potty — ${potty?.label}` : 'Went out, didn’t go') : l.custom_label ?? l.care_type[0].toUpperCase() + l.care_type.slice(1)}</b>
                      {l.notes && <span className="muted"> · {l.notes}</span>}
                    </span>
                    {who && <Avatar member={who} size={24} />}
                    {(l.created_by === me?.user_id || isAdmin) && <button aria-label="Remove entry" onClick={() => undo(l.id)} className="p-1.5 text-stone-300 hover:text-red-600"><Trash2 className="h-4 w-4" /></button>}
                  </div>
                )
              })}
            </div>
          </div>
        ))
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
    <div className="relative h-44 w-44">
      <svg viewBox="0 0 160 160" className="h-full w-full -rotate-90">
        <circle cx="80" cy="80" r={r} fill="none" strokeWidth="12" className="stroke-stone-100 dark:stroke-stone-800" />
        <circle cx="80" cy="80" r={r} fill="none" strokeWidth="12" strokeLinecap="round"
          className={overdue ? 'stroke-red-500' : fraction < 0.2 ? 'stroke-amber-500' : 'stroke-emerald-500'}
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
    <Sheet open={open} onClose={onClose} title="Log an earlier potty break">
      <div className="grid grid-cols-2 gap-3">
        <Field label="Date"><input type="date" className="input" value={date} max={todayStr(tz)} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="Time"><input type="time" className="input" value={time} onChange={(e) => setTime(e.target.value)} /></Field>
      </div>
      <Field label="Who took them out">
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
      toast.success(open ? 'Posted as an open task' : 'Request sent'); onClose()
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  return (
    <Sheet open={open} onClose={onClose} title={`Next break for ${pet.name}`} footer={
      <div className="flex gap-2">
        <Button variant="secondary" className="flex-1" onClick={() => send(true)} loading={busy}>Anyone can take it</Button>
        <Button className="flex-1" onClick={() => send(false)} loading={busy} disabled={!member}>Ask</Button>
      </div>
    }>
      <p className="muted mb-3 text-sm">Who’s around at {fmtTime(from, tz)}?</p>
      <AvailabilityPanel from={from} to={to} meId={me?.id} selected={member} onSelect={(id) => setMember(id)} />
    </Sheet>
  )
}

function CustomSheet({ open, onClose, pet }: { open: boolean; onClose: () => void; pet: Pet }) {
  const { log, busy } = useLogCare()
  const [label, setLabel] = useState('')
  const [notes, setNotes] = useState('')
  return (
    <Sheet open={open} onClose={onClose} title="Log other care" footer={
      <Button className="w-full" loading={!!busy} disabled={!label.trim()} onClick={async () => { if (await log(pet, 'custom', { label, notes: notes || undefined })) { setLabel(''); setNotes(''); onClose() } }}>Log it</Button>
    }>
      <Field label="What"><input className="input" value={label} placeholder="Brushed teeth, flea treatment…" onChange={(e) => setLabel(e.target.value)} /></Field>
      <Field label="Notes"><input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
    </Sheet>
  )
}

export function PetSheet({ open, onClose, pet }: { open: boolean; onClose: () => void; pet?: Pet | null }) {
  const { hid } = useHH()
  const qc = useQueryClient()
  const [f, setF] = useState({ name: pet?.name ?? '', breed: pet?.breed ?? '', birthday: pet?.birthday ?? '', feeding_notes: pet?.feeding_notes ?? '', medication_notes: pet?.medication_notes ?? '', vet_info: pet?.vet_info ?? '', notes: pet?.notes ?? '' })
  const [busy, setBusy] = useState(false)
  async function save() {
    setBusy(true)
    const row = { name: f.name.trim(), breed: f.breed || null, birthday: f.birthday || null, feeding_notes: f.feeding_notes || null, medication_notes: f.medication_notes || null, vet_info: f.vet_info || null, notes: f.notes || null }
    try {
      if (pet) must(await supabase.from('pets').update(row).eq('id', pet.id).select())
      else must(await supabase.from('pets').insert({ ...row, household_id: hid }).select())
      qc.invalidateQueries({ queryKey: ['pets'] }); toast.success(pet ? 'Saved' : `${row.name} added`); onClose()
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  return (
    <Sheet open={open} onClose={onClose} title={pet ? `Edit ${pet.name}` : 'Add your dog'} footer={<Button className="w-full" onClick={save} loading={busy} disabled={!f.name.trim()}>Save</Button>}>
      <Field label="Name"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Breed"><input className="input" value={f.breed} onChange={(e) => setF({ ...f, breed: e.target.value })} /></Field>
        <Field label="Birthday"><input type="date" className="input" value={f.birthday} onChange={(e) => setF({ ...f, birthday: e.target.value })} /></Field>
      </div>
      <Field label="Feeding"><input className="input" placeholder="1 cup at 7 AM and 6 PM" value={f.feeding_notes} onChange={(e) => setF({ ...f, feeding_notes: e.target.value })} /></Field>
      <Field label="Medicine"><input className="input" value={f.medication_notes} onChange={(e) => setF({ ...f, medication_notes: e.target.value })} /></Field>
      <Field label="Vet"><input className="input" value={f.vet_info} onChange={(e) => setF({ ...f, vet_info: e.target.value })} /></Field>
      <Field label="Notes"><textarea className="input min-h-16" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
    </Sheet>
  )
}
