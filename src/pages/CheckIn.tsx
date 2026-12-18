import { useQuery } from '@tanstack/react-query'
import { CheckCircle2, ChevronLeft } from 'lucide-react'
import { useEffect } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { useHH } from '../app/household'
import { CheckInCard } from '../components/checkin'
import { Button, Empty, IconButton, Spinner } from '../components/ui'
import { supabase } from '../lib/supabase'
import { must } from '../lib/errors'
import { useNotifications } from '../lib/queries'
import type { Task } from '../lib/types'
import { tr } from '../lib/i18n'

/** Opened from a "Did you finish?" notification: one tap and you're done. */
export default function CheckInPage() {
  const { taskId } = useParams()
  const [params] = useSearchParams()
  const nav = useNavigate()
  const { hid, me, memberById } = useHH()
  const q = useQuery({
    queryKey: ['task', taskId],
    enabled: !!taskId,
    queryFn: async () => must(await supabase.from('tasks').select('*').eq('id', taskId!).maybeSingle()) as Task | null,
  })
  const notes = useNotifications(me?.id).data
  const t = q.data

  // opening it counts as reading the check-in notification
  useEffect(() => {
    const ids = (notes ?? []).filter((n) => n.task_id === taskId && n.kind === 'task_checkin' && !n.read_at).map((n) => n.id)
    if (ids.length) supabase.rpc('mark_notifications_read', { p_household: hid, p_ids: ids }).then(() => {})
  }, [notes, taskId, hid])

  const back = <div className="flex items-center pb-2 pt-3"><IconButton label={tr("Back")} onClick={() => nav('/')}><ChevronLeft /></IconButton></div>
  if (q.isLoading) return <Spinner />
  if (!t) return <div>{back}<Empty title={tr("This task is gone")}>{tr("It may have been deleted.")}</Empty></div>
  if (t.status === 'completed') {
    return (
      <div>{back}
        <Empty icon={<CheckCircle2 />} title={tr("{t} is done", { t: t.title })}>
          {t.completed_by_member_id && tr("Marked done by {completed_by_member_id}.", { completed_by_member_id: t.completed_by_member_id === me?.id ? 'you' : memberById(t.completed_by_member_id)?.display_name ?? 'someone' })}
        </Empty>
        <Button className="w-full" variant="secondary" onClick={() => nav('/')}>{tr("Home")}</Button>
      </div>
    )
  }
  if (t.assignee_member_id !== me?.id || t.status === 'cancelled') {
    return (
      <div>{back}
        <Empty title={t.status === 'cancelled' ? tr("This task was cancelled") : tr("{assignee_member_id} has this one now", { assignee_member_id: memberById(t.assignee_member_id)?.display_name ?? tr("Someone else") })} />
        <Link to={`/tasks/${t.id}`} className="block text-center text-sm font-medium text-muted">{tr("See details")}</Link>
      </div>
    )
  }
  return (
    <div className="pb-8">
      {back}
      <CheckInCard task={t} startWithHelp={params.get('help') === '1'} onAnswered={() => nav('/', { replace: true })} />
      <Link to={`/tasks/${t.id}`} className="mt-3 block py-2 text-center text-sm font-medium text-muted">{tr("See details")}</Link>
    </div>
  )
}
