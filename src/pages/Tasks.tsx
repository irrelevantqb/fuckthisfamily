import { CheckSquare, Plus, Repeat, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { useHH } from '../app/household'
import { Avatar, Button, Empty, IconButton, List, ListRow, PageHeader, Segmented, Spinner } from '../components/ui'
import { TaskCard, TaskFormSheet } from '../components/tasks'
import { useDeleteTask } from '../components/trash'
import { useOpenRequests, useSeries, useSeriesRequests, useTasks } from '../lib/queries'
import { collapseSeries } from '../lib/recurrence'
import { routineLabel, whoLabel } from '../components/routines'
import { BreaksSection } from '../components/breaks'
import { fmtDay, inTz } from '../lib/time'
import type { Task } from '../lib/types'
import { tr } from '../lib/i18n'

type Tab = 'needs' | 'mine' | 'all' | 'routines' | 'done'
const ACTIVE = ['unassigned', 'requested', 'accepted', 'in_progress', 'declined', 'overdue']

export default function TasksPage() {
  const { hid, me, tz, memberById, isAdmin } = useHH()
  const nav = useNavigate()
  const del = useDeleteTask()
  const [params, setParams] = useSearchParams()
  const [tab, setTab] = useState<Tab>(() => (params.get('tab') === 'routines' ? 'routines' : 'needs') as Tab)
  const [open, setOpen] = useState(false)
  const { data: tasks, isLoading } = useTasks(hid)
  const { data: requests } = useOpenRequests(hid)
  const { data: series } = useSeries(hid)
  const { data: seriesReqs } = useSeriesRequests(hid)
  const pendingSeries = new Set((series ?? []).filter((x) => x.owner_status === 'pending').map((x) => x.id))
  useEffect(() => { if (params.get('new')) { setOpen(true); setParams({}, { replace: true }) } }, [params, setParams])

  const reqByTask = new Map((requests ?? []).map((r) => [r.task_id, r]))
  const askedMe = new Set((requests ?? []).filter((r) => r.requested_member_id === me?.id).map((r) => r.task_id))
  // routine days waiting on the owner's one-time answer are shown as the routine, not day by day
  const all = collapseSeries((tasks ?? []).filter((t) => !(t.series_id && pendingSeries.has(t.series_id) && t.status === 'requested')))
  const lists: Record<Exclude<Tab, 'routines'>, Task[]> = {
    needs: all.filter((t) => (!t.assignee_member_id && ['unassigned', 'declined', 'requested', 'overdue'].includes(t.status)) || (t.help_wanted && ACTIVE.includes(t.status))),
    mine: all.filter((t) => ACTIVE.includes(t.status) && (t.assignee_member_id === me?.id || askedMe.has(t.id))),
    all: all.filter((t) => ACTIVE.includes(t.status)),
    done: all.filter((t) => t.status === 'completed' || t.status === 'cancelled').sort((a, b) => ((b.completed_at ?? b.updated_at) > (a.completed_at ?? a.updated_at) ? 1 : -1)),
  }
  const list = tab === 'routines' ? [] : lists[tab]
  // group by day for scanning
  const groups = new Map<string, Task[]>()
  for (const t of list) {
    const key = t.due_at ? fmtDay(inTz(t.due_at, tz), tz) : tr("Any time")
    groups.set(key, [...(groups.get(key) ?? []), t])
  }

  return (
    <div>
      <PageHeader title={tr("Tasks")} action={<div className="flex gap-2">
        <IconButton label={tr("Recently deleted")} onClick={() => nav('/deleted')}><Trash2 /></IconButton>
        <IconButton label={tr("New task")} onClick={() => setOpen(true)}><Plus /></IconButton>
      </div>} />
      <div className="sticky top-0 z-20 -mx-5 bg-canvas/80 px-5 py-2 backdrop-blur-xl">
        <Segmented value={tab} onChange={setTab} options={[
          { value: 'needs', label: `${tr('Open')}${lists.needs.length ? ` ${lists.needs.length}` : ''}` },
          { value: 'mine', label: `${tr('Mine')}${lists.mine.length ? ` ${lists.mine.length}` : ''}` },
          { value: 'all', label: tr("All") }, { value: 'routines', label: tr("Routines") }, { value: 'done', label: tr("Done") },
        ]} />
      </div>
      {tab === 'routines' && (series ?? []).length > 0 && <div className="mt-2"><BreaksSection /></div>}
      {tab === 'routines' ? (
        (series ?? []).length === 0 ? (
          <div className="mt-6"><Empty icon={<Repeat className="h-8 w-8" />} title={tr("No routines yet")} action={<Button onClick={() => setOpen(true)}>{tr("Create a task")}</Button>}>
            {tr("Make a task repeat (like Mon–Fri) and pick one person to be responsible for it.")}
          </Empty></div>
        ) : (
          <List className="mt-4">
            {(series ?? []).map((x) => {
              const owner = memberById(x.owner_member_id)
              const waiting = (seriesReqs ?? []).find((r) => r.series_id === x.id)
              const sub = x.owner_status === 'pending' || waiting
                ? tr("{x} · Waiting for {waiting}", { x: routineLabel(x), waiting: memberById((waiting ?? { requested_member_id: x.owner_member_id }).requested_member_id)?.display_name ?? tr("an answer") })
                : whoLabel(x, memberById) ?? (x.owner_status === 'none' ? tr("{x} · No one responsible", { x: routineLabel(x) }) : routineLabel(x))
              return (
                <ListRow key={x.id} to={`/routines/${x.id}`} label={x.title} sub={sub}
                  icon={owner && x.owner_status === 'accepted' ? <Avatar member={owner} size={36} /> : <Repeat />} />
              )
            })}
          </List>
        )
      ) : isLoading ? <Spinner /> : list.length === 0 ? (
        <div className="mt-6">
          <Empty icon={<CheckSquare className="h-8 w-8" />} title={tab === 'needs' ? tr("Every task has an owner 🎉") : tab === 'mine' ? tr("Nothing on your plate") : tr("No tasks here yet")}
            action={<Button onClick={() => setOpen(true)}>{tr("Create a task")}</Button>}>
            {tab === 'needs' ? tr("Open tasks and declined requests show up here.") : tr("Create a task, ask someone for help, or make it open for anyone to claim.")}
          </Empty>
        </div>
      ) : (
        [...groups.entries()].map(([day, items]) => (
          <div key={day}>
            <h3 className="font-display mb-2 mt-6 px-1 text-[18px] font-normal italic text-ink/80">{day}</h3>
            <div className="space-y-2.5">{items.map((t) => t.status === 'cancelled' && (isAdmin || t.created_by_member_id === me?.id || t.assignee_member_id === me?.id) ? (
              <div key={t.id} className="flex items-center gap-2">
                <div className="min-w-0 flex-1"><TaskCard task={t} /></div>
                <IconButton label={tr("Delete {t}", { t: t.title })} onClick={() => del.task(t)}><Trash2 /></IconButton>
              </div>
            ) : <TaskCard key={t.id} task={t} request={reqByTask.get(t.id)} />)}</div>
          </div>
        ))
      )}
      {tab === 'done' && <button onClick={() => nav('/deleted')} className="mx-auto mt-6 flex items-center gap-1.5 text-sm text-muted"><Trash2 className="h-4 w-4" />{tr("Recently deleted")}</button>}
      <TaskFormSheet open={open} onClose={() => setOpen(false)} />
    </div>
  )
}
