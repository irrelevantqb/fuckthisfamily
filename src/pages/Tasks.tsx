import { CheckSquare, Plus } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'
import { useHH } from '../app/household'
import { Button, Empty, IconButton, PageHeader, Segmented, Spinner } from '../components/ui'
import { TaskCard, TaskFormSheet } from '../components/tasks'
import { useOpenRequests, useTasks } from '../lib/queries'
import { fmtDay, inTz } from '../lib/time'
import type { Task } from '../lib/types'

type Tab = 'needs' | 'mine' | 'all' | 'done'
const ACTIVE = ['unassigned', 'requested', 'accepted', 'in_progress', 'declined', 'overdue']

export default function TasksPage() {
  const { hid, me, tz } = useHH()
  const [params, setParams] = useSearchParams()
  const [tab, setTab] = useState<Tab>('needs')
  const [open, setOpen] = useState(false)
  const { data: tasks, isLoading } = useTasks(hid)
  const { data: requests } = useOpenRequests(hid)
  useEffect(() => { if (params.get('new')) { setOpen(true); setParams({}, { replace: true }) } }, [params, setParams])

  const reqByTask = new Map((requests ?? []).map((r) => [r.task_id, r]))
  const askedMe = new Set((requests ?? []).filter((r) => r.requested_member_id === me?.id).map((r) => r.task_id))
  const all = tasks ?? []
  const lists: Record<Tab, Task[]> = {
    needs: all.filter((t) => !t.assignee_member_id && ['unassigned', 'declined', 'requested', 'overdue'].includes(t.status)),
    mine: all.filter((t) => ACTIVE.includes(t.status) && (t.assignee_member_id === me?.id || askedMe.has(t.id))),
    all: all.filter((t) => ACTIVE.includes(t.status)),
    done: all.filter((t) => t.status === 'completed' || t.status === 'cancelled').sort((a, b) => ((b.completed_at ?? b.updated_at) > (a.completed_at ?? a.updated_at) ? 1 : -1)),
  }
  const list = lists[tab]
  // group by day for scanning
  const groups = new Map<string, Task[]>()
  for (const t of list) {
    const key = t.due_at ? fmtDay(inTz(t.due_at, tz), tz) : 'Any time'
    groups.set(key, [...(groups.get(key) ?? []), t])
  }

  return (
    <div>
      <PageHeader title="Tasks" action={<IconButton label="New task" onClick={() => setOpen(true)}><Plus /></IconButton>} />
      <div className="sticky top-0 z-20 -mx-5 bg-canvas/80 px-5 py-2 backdrop-blur-xl">
        <Segmented value={tab} onChange={setTab} options={[
          { value: 'needs', label: `Open${lists.needs.length ? ` ${lists.needs.length}` : ''}` },
          { value: 'mine', label: `Mine${lists.mine.length ? ` ${lists.mine.length}` : ''}` },
          { value: 'all', label: 'All' }, { value: 'done', label: 'Done' },
        ]} />
      </div>
      {isLoading ? <Spinner /> : list.length === 0 ? (
        <div className="mt-6">
          <Empty icon={<CheckSquare className="h-8 w-8" />} title={tab === 'needs' ? 'Every task has an owner 🎉' : tab === 'mine' ? 'Nothing on your plate' : 'No tasks here yet'}
            action={<Button onClick={() => setOpen(true)}>Create a task</Button>}>
            {tab === 'needs' ? 'Open tasks and declined requests show up here.' : 'Create a task, ask someone for help, or make it open for anyone to claim.'}
          </Empty>
        </div>
      ) : (
        [...groups.entries()].map(([day, items]) => (
          <div key={day}>
            <h3 className="mb-2.5 mt-6 px-1 text-sm font-medium text-muted">{day}</h3>
            <div className="space-y-2.5">{items.map((t) => <TaskCard key={t.id} task={t} request={reqByTask.get(t.id)} />)}</div>
          </div>
        ))
      )}
      <TaskFormSheet open={open} onClose={() => setOpen(false)} />
    </div>
  )
}
