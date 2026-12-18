import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Repeat, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useHH } from '../app/household'
import { Button, Empty, List, PageHeader, Spinner } from '../components/ui'
import { supabase } from '../lib/supabase'
import { must, showError } from '../lib/errors'
import { repeatLabel } from '../lib/recurrence'
import { fmtWhen } from '../lib/time'
import type { Recurrence } from '../lib/types'
import { tr } from '../lib/i18n'

interface DeletedItem {
  kind: 'task' | 'routine'; id: string; title: string; due_at: string | null; deleted_at: string
  deleted_by_member_id: string | null; series_id: string | null; recurrence: Recurrence | null; can_restore: boolean
}

const DAY = 86400000

export default function TrashPage() {
  const { hid, tz, me, memberById } = useHH()
  const qc = useQueryClient()
  const { data, isLoading } = useQuery({
    queryKey: ['deleted', hid], enabled: !!hid,
    queryFn: async () => must(await supabase.rpc('deleted_items', { p_household: hid })) as DeletedItem[],
  })

  async function restore(x: DeletedItem) {
    try {
      must(await supabase.rpc(x.kind === 'task' ? 'restore_task' : 'restore_series', x.kind === 'task' ? { p_task: x.id } : { p_series: x.id }))
      ;['deleted', 'tasks', 'task', 'series', 'busy', 'activity'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
      toast.success(x.kind === 'task' ? tr("Task brought back") : tr("Routine brought back — its days are back too"))
    } catch (e) { showError(e) }
  }

  return (
    <div className="pb-8">
      <PageHeader back title={tr("Recently deleted")} subtitle={tr("Bring things back within 30 days. After that they’re gone for good.")} />
      {isLoading ? <Spinner /> : !data?.length ? (
        <div className="mt-6"><Empty icon={<Trash2 className="h-8 w-8" />} title={tr("Nothing here")}>{tr("Deleted tasks and routines show up here for 30 days.")}</Empty></div>
      ) : (
        <List>
          {data.map((x) => {
            const who = memberById(x.deleted_by_member_id)
            const left = Math.max(1, Math.ceil((+new Date(x.deleted_at) + 30 * DAY - Date.now()) / DAY))
            return (
              <div key={`${x.kind}:${x.id}`} className="flex min-h-16 items-center gap-3 px-4 py-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-soft text-muted">
                  {x.kind === 'routine' ? <Repeat className="h-4 w-4" /> : <Trash2 className="h-4 w-4" />}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{x.title}</div>
                  <div className="text-[13px] text-muted">
                    {x.kind === 'routine' ? `${tr("Routine")}${x.recurrence ? ` · ${repeatLabel(x.recurrence)}` : ''}` : fmtWhen(x.due_at, tz)}
                  </div>
                  <div className="text-xs text-muted">
                    {tr("Deleted by")} {who ? (who.id === me?.id ? 'you' : who.display_name) : 'someone'} · {fmtWhen(x.deleted_at, tz)} {tr("· gone in")} {left} {tr("day")}{left === 1 ? '' : 's'}
                  </div>
                </div>
                {x.can_restore && <Button size="sm" variant="secondary" onClick={() => restore(x)}>{tr("Restore")}</Button>}
              </div>
            )
          })}
        </List>
      )}
    </div>
  )
}
