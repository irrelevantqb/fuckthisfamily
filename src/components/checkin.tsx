import { useQueryClient } from '@tanstack/react-query'
import { Check, Clock, HandHelping, MapPin } from 'lucide-react'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { useHH } from '../app/household'
import { supabase } from '../lib/supabase'
import { errorMessage, must } from '../lib/errors'
import { useSeries, useTasks } from '../lib/queries'
import { durationLabel, fmtTime, fmtWhen } from '../lib/time'
import type { Task } from '../lib/types'
import { KIND_META } from './tasks'
import { NeedHelpSheet, SERIES_KEYS } from './routines'
import { Button } from './ui'
import { tr } from '../lib/i18n'

/** My tasks whose time is up but that aren't marked done: "Did you finish?" */
export function useMyCheckins(): Task[] {
  const { hid, me } = useHH()
  const tasks = useTasks(hid).data
  return useMemo(() => {
    if (!me) return []
    const now = Date.now()
    return (tasks ?? []).filter((t) => t.assignee_member_id === me.id && t.due_at && !t.help_wanted
      && (t.status === 'overdue' || (['accepted', 'in_progress'].includes(t.status) && +new Date(t.due_at) + t.duration_min * 60000 < now))
      // only recent ones: older than 2 days isn't worth a pop-up
      && +new Date(t.due_at) > now - 2 * 86400000)
      .sort((a, b) => (a.due_at! > b.due_at! ? 1 : -1))
  }, [tasks, me])
}

/** Big one-tap answers: done / not yet / need help. */
export function CheckInCard({ task, onAnswered, startWithHelp }: { task: Task; onAnswered?: (a: 'done' | 'later' | 'help') => void; startWithHelp?: boolean }) {
  const { hid, tz } = useHH()
  const qc = useQueryClient()
  const series = useSeries(hid).data?.find((s) => s.id === task.series_id)
  const [busy, setBusy] = useState<null | 'done' | 'later'>(null)
  const [help, setHelp] = useState(!!startWithHelp)
  const Icon = KIND_META[task.kind].icon
  const end = task.due_at ? new Date(+new Date(task.due_at) + task.duration_min * 60000).toISOString() : null

  async function act(kind: 'done' | 'later') {
    setBusy(kind)
    try {
      if (kind === 'done') must(await supabase.rpc('complete_task', { p_task: task.id, p_note: null }))
      else must(await supabase.rpc('snooze_checkin', { p_task: task.id, p_minutes: 15 }))
      SERIES_KEYS.forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
      qc.invalidateQueries({ queryKey: ['notifications'] })
      toast.success(kind === 'done' ? tr("Nice — marked done") : 'OK — we’ll ask again in 15 minutes')
      onAnswered?.(kind)
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(null) }
  }

  return (
    <div className="flex flex-col">
      <div className="flex justify-center">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-soft px-3 py-1 text-[13px] font-semibold">
          <Clock className="h-3.5 w-3.5" />{end ? tr("Was until {tz}", { tz: fmtTime(end, tz) }) : tr("Check-in")}
        </span>
      </div>
      <div className="mt-6 flex flex-col items-center text-center">
        <span className="flex h-20 w-20 items-center justify-center rounded-full bg-accent text-accent-fg"><Icon className="h-9 w-9" /></span>
        <p className="mt-5 text-[15px] text-muted">{tr("Did you finish")}</p>
        <h2 className="mt-1 font-display text-[30px] font-normal leading-tight">{task.title}?</h2>
        <p className="mt-2 text-sm text-muted">{fmtWhen(task.due_at, tz)} · {durationLabel(task.duration_min)}</p>
        {task.location && <p className="mt-1 inline-flex items-center gap-1 text-sm text-muted"><MapPin className="h-3.5 w-3.5" />{task.location}</p>}
      </div>
      <div className="mt-7 space-y-2.5">
        <Button size="lg" className="w-full" loading={busy === 'done'} disabled={!!busy} onClick={() => act('done')}><Check className="h-5 w-5" />{tr("Yes, I’m done")}</Button>
        <div className="grid grid-cols-2 gap-2.5">
          <Button size="lg" variant="secondary" loading={busy === 'later'} disabled={!!busy} onClick={() => act('later')}>{tr("Not yet")}</Button>
          <Button size="lg" variant="secondary" disabled={!!busy} onClick={() => setHelp(true)}><HandHelping className="h-4 w-4" />{tr("Need help")}</Button>
        </div>
        <p className="pt-1 text-center text-xs text-muted">{tr("“Not yet” asks again in 15 minutes.")}</p>
      </div>
      <NeedHelpSheet open={help} onClose={() => { setHelp(false); }} task={task} series={series} onSent={() => onAnswered?.('help')} />
    </div>
  )
}
