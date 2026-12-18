import { useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Droplet, Droplets, X } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { supabase } from '../lib/supabase'
import { errorMessage, must } from '../lib/errors'
import { countdown } from '../lib/potty'
import { fmtTime, relative } from '../lib/time'
import type { CareType, Pet, PetStatus, PottyResult } from '../lib/types'
import { useHH, useNow } from '../app/household'
import { Avatar } from './ui'
import { tr } from '../lib/i18n'

export const POTTY_OPTIONS: { value: PottyResult; label: string; emoji: string }[] = [
  { value: 'pee', label: tr("Pee"), emoji: '💧' },
  { value: 'poop', label: tr("Poop"), emoji: '💩' },
  { value: 'both', label: tr("Both"), emoji: '✅' },
  { value: 'none', label: tr("Didn’t go"), emoji: '🚫' },
]

export function useLogCare() {
  const qc = useQueryClient()
  const [busy, setBusy] = useState<string | null>(null)
  async function log(pet: Pet, type: CareType, opts: { result?: PottyResult; at?: string; notes?: string; label?: string; doneBy?: string } = {}) {
    const key = type + (opts.result ?? '')
    setBusy(key)
    try {
      must(await supabase.rpc('log_dog_care', {
        p_pet: pet.id, p_type: type, p_potty_result: opts.result ?? null, p_occurred_at: opts.at ?? null,
        p_notes: opts.notes ?? null, p_custom_label: opts.label ?? null, p_done_by: opts.doneBy ?? null,
      }))
      ;['pet-status', 'dog-logs', 'tasks'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
      const what = type === 'potty' ? (opts.result === 'none' ? tr("Outing logged — we’ll remind you to try again soon") : tr("Potty break logged — timer reset")) : tr("{v} logged", { v: type[0].toUpperCase() + type.slice(1) })
      toast.success(what)
      return true
    } catch (e) { toast.error(errorMessage(e)); return false } finally { setBusy(null) }
  }
  return { log, busy }
}

export function PottyButtons({ pet, big, at, doneBy, onDone }: { pet: Pet; big?: boolean; at?: string; doneBy?: string; onDone?: () => void }) {
  const { log, busy } = useLogCare()
  return (
    <div className="grid grid-cols-4 gap-2">
      {POTTY_OPTIONS.map((o) => (
        <button key={o.value} disabled={!!busy}
          onClick={async () => { if (await log(pet, 'potty', { result: o.value, at, doneBy })) onDone?.() }}
          className={clsx('glass flex flex-col items-center justify-center gap-1 rounded-[22px] font-medium transition active:scale-95 disabled:opacity-40',
            big ? 'min-h-[88px] text-[13px]' : 'min-h-[72px] text-xs',
            busy === 'potty' + o.value && 'pulse-soft')}>
          <span className={big ? 'text-[26px] leading-none' : 'text-xl leading-none'} aria-hidden>{o.emoji}</span>{o.label}
        </button>
      ))}
    </div>
  )
}

export function PottyStatusLine({ status, pet }: { status: PetStatus | null | undefined; pet: Pet }) {
  const { tz, memberById } = useHH()
  const now = useNow(15000)
  if (!status) return null
  const c = countdown(status.next_reminder_at, now)
  const by = memberById(status.last_success_by)
  const nextBy = memberById(status.next_task_assignee)
  return (
    <div className="space-y-1 text-sm">
      <div className={clsx('flex items-center gap-2 text-[17px] font-semibold', c.overdue ? 'text-danger' : 'text-ink')}>
        {status.retry_due_at ? <Droplet className="h-5 w-5" /> : <Droplets className="h-5 w-5" />}
        {status.next_reminder_at
          ? c.overdue ? `${pet.name} is ${c.label}` : tr("Next potty in {c}", { c: c.label })
          : tr("No potty break logged yet")}
      </div>
      {status.next_reminder_at && (
        <div className="muted">{status.retry_due_at ? tr("Retry") : tr("Due")} {tr("at")} {fmtTime(status.next_reminder_at, tz)}
          {status.retry_due_at && tr(" · last try at {tz} didn’t go", { tz: fmtTime(status.last_outing_at, tz) })}</div>
      )}
      {status.last_success_at && (
        <div className="muted flex items-center gap-1.5">{tr("Last success")} {fmtTime(status.last_success_at, tz)} ({relative(status.last_success_at, now)})
          {by && <> {tr("by")} <Avatar member={by} size={18} /> {by.display_name}</>}</div>
      )}
      {status.next_task_id && (
        <div className="muted">{tr("Next break:")} {nextBy ? <b className="text-ink">{nextBy.display_name}</b> : status.next_task_status === 'requested' ? tr("request sent, waiting for an answer") : tr("open — anyone can take it")}</div>
      )}
    </div>
  )
}

export function CareIcon({ type }: { type: CareType }) {
  const map: Record<CareType, string> = { potty: '🚽', walk: '🦮', feed: '🍖', water: '💧', medication: '💊', grooming: '🛁', custom: '⭐' }
  return <span aria-hidden>{map[type]}</span>
}

export function CloseX({ onClick }: { onClick: () => void }) {
  return <button onClick={onClick} className="rounded-full p-1 hover:bg-soft" aria-label={tr("Remove")}><X className="h-4 w-4" /></button>
}
