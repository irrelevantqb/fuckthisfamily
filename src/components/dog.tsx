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

export const POTTY_OPTIONS: { value: PottyResult; label: string; emoji: string }[] = [
  { value: 'pee', label: 'Pee', emoji: '💧' },
  { value: 'poop', label: 'Poop', emoji: '💩' },
  { value: 'both', label: 'Both', emoji: '✅' },
  { value: 'none', label: 'Didn’t go', emoji: '🚫' },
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
      const what = type === 'potty' ? (opts.result === 'none' ? 'Outing logged — we’ll remind you to try again soon' : 'Potty break logged — timer reset') : `${type[0].toUpperCase() + type.slice(1)} logged`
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
          className={clsx('flex flex-col items-center justify-center rounded-2xl font-semibold ring-1 transition active:scale-95 disabled:opacity-50',
            big ? 'min-h-20 text-sm' : 'min-h-16 text-xs',
            o.value === 'none' ? 'bg-stone-50 ring-stone-200 dark:bg-stone-800 dark:ring-stone-700' : 'bg-white ring-stone-200 hover:bg-brand-50 dark:bg-stone-800 dark:ring-stone-700',
            busy === 'potty' + o.value && 'pulse-soft')}>
          <span className={big ? 'text-2xl' : 'text-xl'} aria-hidden>{o.emoji}</span>{o.label}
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
      <div className={clsx('flex items-center gap-2 text-lg font-bold', c.overdue ? 'text-red-600' : 'text-stone-900 dark:text-stone-100')}>
        {status.retry_due_at ? <Droplet className="h-5 w-5" /> : <Droplets className="h-5 w-5" />}
        {status.next_reminder_at
          ? c.overdue ? `${pet.name} is ${c.label}` : `Next potty in ${c.label}`
          : 'No potty break logged yet'}
      </div>
      {status.next_reminder_at && (
        <div className="muted">{status.retry_due_at ? 'Retry' : 'Due'} at {fmtTime(status.next_reminder_at, tz)}
          {status.retry_due_at && ` · last try at ${fmtTime(status.last_outing_at, tz)} didn’t go`}</div>
      )}
      {status.last_success_at && (
        <div className="muted flex items-center gap-1.5">Last success {fmtTime(status.last_success_at, tz)} ({relative(status.last_success_at, now)})
          {by && <> by <Avatar member={by} size={18} /> {by.display_name}</>}</div>
      )}
      {status.next_task_id && (
        <div className="muted">Next break: {nextBy ? <b className="text-stone-700 dark:text-stone-200">{nextBy.display_name}</b> : status.next_task_status === 'requested' ? 'request sent, waiting for an answer' : 'open — anyone can take it'}</div>
      )}
    </div>
  )
}

export function CareIcon({ type }: { type: CareType }) {
  const map: Record<CareType, string> = { potty: '🚽', walk: '🦮', feed: '🍖', water: '💧', medication: '💊', grooming: '🛁', custom: '⭐' }
  return <span aria-hidden>{map[type]}</span>
}

export function CloseX({ onClick }: { onClick: () => void }) {
  return <button onClick={onClick} className="rounded-full p-1 hover:bg-stone-200/60" aria-label="Remove"><X className="h-4 w-4" /></button>
}
