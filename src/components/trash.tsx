import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { supabase } from '../lib/supabase'
import { must, showError } from '../lib/errors'
import type { Task, TaskSeries } from '../lib/types'
import { tr } from '../lib/i18n'

const KEYS = ['tasks', 'task', 'requests', 'activity', 'busy', 'suggest', 'series', 'series-requests', 'deleted', 'notifications', 'my-asks']

/** Delete (to Recently deleted) with an Undo button on the toast. */
export function useDeleteTask() {
  const qc = useQueryClient()
  const refresh = () => KEYS.forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
  async function run(del: string, restore: string, arg: Record<string, string>, label: string, after?: () => void) {
    try {
      must(await supabase.rpc(del, arg))
      refresh(); after?.()
      toast.success(label, {
        description: tr("In Recently deleted for 30 days"),
        action: { label: tr("Undo"), onClick: async () => {
          try { must(await supabase.rpc(restore, arg)); refresh(); toast.success(tr("Brought back")) } catch (e) { showError(e) }
        } },
        duration: 8000,
      })
    } catch (e) { showError(e) }
  }
  return {
    task: (t: Pick<Task, 'id'>, after?: () => void) => run('delete_task', 'restore_task', { p_task: t.id }, 'Task deleted', after),
    series: (s: Pick<TaskSeries, 'id'>, after?: () => void) => run('delete_series', 'restore_series', { p_series: s.id }, 'Routine deleted', after),
  }
}
