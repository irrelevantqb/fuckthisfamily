import { useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { ChevronLeft, MapPin, Palmtree, MoreHorizontal, Pencil, StopCircle, Trash2, UserRound } from 'lucide-react'
import { useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { useHH } from '../app/household'
import { BreakSheet, breakDates, useUpcomingBreaks } from '../components/breaks'
import { Avatar, Button, Chip, Empty, Field, IconButton, List, ListRow, SectionTitle, Sheet, Spinner } from '../components/ui'
import { KIND_META } from '../components/tasks'
import { daysLabel, HandoverSheet, ownerForDay, routineLabel, scheduleDays, SERIES_KEYS, TakeDaysSheet, whoLabel } from '../components/routines'
import { AskCard, firstDay } from '../components/requests'
import { useDeleteTask } from '../components/trash'
import { supabase } from '../lib/supabase'
import { errorMessage, isConflict, must } from '../lib/errors'
import { useRpc, useSeriesRequests } from '../lib/queries'
import { DAY_NAMES, durationLabel, fmt, fmtDay, inTz } from '../lib/time'
import type { RoutineBreak, Task, TaskSeries } from '../lib/types'
import { tr } from '../lib/i18n'

export default function RoutinePage() {
  const { id = '' } = useParams()
  const { hid, tz, me, memberById, isAdmin, pets } = useHH()
  const nav = useNavigate()
  const [sheet, setSheet] = useState<null | 'more' | 'handover' | 'edit' | 'decline' | 'take-days' | 'break'>(null)
  const [editBreak, setEditBreak] = useState<RoutineBreak | null>(null)
  const upcomingBreaks = useUpcomingBreaks()
  const [declineMsg, setDeclineMsg] = useState('')
  const [params] = useSearchParams()
  const [showDetails, setShowDetails] = useState(params.get('details') === '1')

  const sQ = useQuery({ queryKey: ['series', hid, id], queryFn: async () => must(await supabase.from('task_series').select('*').eq('id', id).maybeSingle()) as TaskSeries | null })
  const daysQ = useQuery({
    queryKey: ['tasks', 'series', id],
    queryFn: async () => {
      const since = new Date(Date.now() - 12 * 3600000).toISOString()
      return must(await supabase.from('tasks').select('*').eq('series_id', id).gte('due_at', since)
        .neq('status', 'cancelled').order('due_at').limit(7)) as Task[]
    },
  })
  const { data: allReqs } = useSeriesRequests(hid)
  const respond = useRpc('respond_series_request', { invalidate: SERIES_KEYS })
  const take = useRpc('request_series_owner', { invalidate: SERIES_KEYS, success: tr("It’s yours — every day is now on you") })
  const withdraw = useRpc('cancel_series_request', { invalidate: SERIES_KEYS, success: tr("Request withdrawn") })
  const takeDay = useRpc('take_day', { invalidate: SERIES_KEYS, success: tr("That day is yours — they’ve been told") })
  const release = useRpc('release_weekdays', { invalidate: SERIES_KEYS, success: tr("Given back — they’ve been told") })
  const del = useDeleteTask()
  const end = useRpc('end_series', { invalidate: SERIES_KEYS, success: tr("Stopped repeating — upcoming days were removed") })

  if (sQ.isLoading) return <Spinner />
  const s = sQ.data
  if (!s) return <Empty title={tr("Routine not found")} action={<Button variant="secondary" onClick={() => nav('/deleted')}>{tr("Recently deleted")}</Button>}>{tr("It may have been deleted, or it belongs to another household.")}</Empty>

  const reqs = (allReqs ?? []).filter((r) => r.series_id === s.id)
  const myReq = reqs.find((r) => r.requested_member_id === me?.id)
  const owner = memberById(s.owner_member_id)
  const ownerIsMe = s.owner_member_id === me?.id
  const canDelete = ownerIsMe || s.created_by_member_id === me?.id || isAdmin
  const canManage = s.active && canDelete
  const Icon = KIND_META[s.kind].icon
  const pet = pets.find((p) => p.id === s.related_pet_id)
  const related = memberById(s.related_member_id)
  const myBreaks = upcomingBreaks.filter((b) => b.series_ids.includes(s.id))

  if (myReq && s.active && !showDetails) {
    const first = firstDay(daysQ.data ?? [], s.id, myReq.days, tz)
    return (
      <div className="pb-8">
        <div className="flex items-center pb-2 pt-3"><IconButton label={tr("Back")} onClick={() => nav(-1)}><ChevronLeft /></IconButton></div>
        <AskCard ask={{ type: 'routine', id: myReq.id, req: myReq, series: s, at: first }}
          onAnswered={() => setShowDetails(true)} onDetails={() => setShowDetails(true)} />
      </div>
    )
  }

  const split = whoLabel(s, memberById)
  const sched = scheduleDays(s)
  const myDays = sched.filter((d) => s.day_owners?.[String(d)] === me?.id)
  const allMine = sched.length > 0 && sched.every((d) => ownerForDay(s, d) === me?.id)
  const groups: [string | null, number[]][] = []
  for (const d of sched) {
    const who = ownerForDay(s, d)
    const g = groups.find(([w]) => w === who)
    if (g) g[1].push(d); else groups.push([who, [d]])
  }
  const dowOf = (iso: string) => Number(fmt(iso, tz, 'i')) % 7

  const ownerLine = !s.active ? tr("Stopped")
    : s.owner_status === 'accepted' ? (ownerIsMe ? tr("You") : owner?.display_name)
    : s.owner_status === 'pending' ? tr("Waiting for {owner} to accept", { owner: ownerIsMe ? 'you' : owner?.display_name ?? 'them' })
    : tr("No one yet")

  return (
    <div className="pb-8">
      <div className="flex items-center justify-between pb-2 pt-3">
        <IconButton label={tr("Back")} onClick={() => nav(-1)}><ChevronLeft /></IconButton>
        {canDelete && <IconButton label={tr("More actions")} onClick={() => setSheet('more')}><MoreHorizontal /></IconButton>}
      </div>

      <div className="flex flex-col items-center pb-2 pt-4 text-center">
        <span className="flex h-16 w-16 items-center justify-center rounded-full bg-accent text-accent-fg"><Icon className="h-7 w-7" /></span>
        <h1 className="mt-4 font-display text-[30px] font-normal leading-tight">{s.title}</h1>
        <p className="mt-1.5 text-[15px] text-muted">{routineLabel(s)} · {durationLabel(s.duration_min)}</p>
      </div>

      {split && s.active ? (
        <div className="card mt-5 py-3">
          <div className="pb-1 text-sm text-muted">{tr("Who does which day")}</div>
          {groups.map(([who, ds]) => {
            const m = memberById(who)
            return (
              <div key={who ?? 'open'} className="flex items-center gap-3 py-2">
                {m ? <Avatar member={m} size={36} /> : <span className="flex h-9 w-9 items-center justify-center rounded-full border border-dashed border-line-strong text-muted">?</span>}
                <span className="flex-1 text-[17px] font-semibold">{who === me?.id ? tr("You") : m?.display_name ?? tr("No one yet")}</span>
                <span className="text-sm text-muted">{daysLabel(ds)}</span>
              </div>
            )
          })}
        </div>
      ) : (
        <div className="card mt-5 flex items-center gap-3 py-4">
          {owner && s.owner_status !== 'none' ? <Avatar member={owner} size={44} /> : <span className="flex h-11 w-11 items-center justify-center rounded-full border border-dashed border-line-strong text-lg text-muted">?</span>}
          <div className="min-w-0 flex-1">
            <div className="text-sm text-muted">{tr("Responsible")}</div>
            <div className="text-[17px] font-semibold">{ownerLine}</div>
          </div>
        </div>
      )}

      {reqs.filter((r) => r.kind === 'handover' || r.requested_member_id !== s.owner_member_id).map((r) => (
        <div key={r.id} className="card mt-2.5 py-4 text-sm">
          <div className="flex items-center gap-2.5">
            <Avatar member={memberById(r.requested_member_id)} size={26} />
            <span className="flex-1"><span className="font-medium">{memberById(r.requested_member_id)?.display_name}</span> <span className="text-muted">{r.days ? tr("was asked to take {days}", { days: daysLabel(r.days) }) : tr("was asked to take over")} {tr("· waiting")}</span></span>
            {r.requested_by_member_id === me?.id && <button onClick={() => withdraw.mutate({ p_request: r.id })} className="text-xs font-medium text-muted">{tr("Withdraw")}</button>}
          </div>
          {r.message && <p className="mt-2 text-muted">“{r.message}”</p>}
        </div>
      ))}

      {s.active && (
        <div className="mt-5">
          {myReq ? (
            <>
              <p className="mb-3 text-center text-sm text-muted">
                {memberById(myReq.requested_by_member_id)?.display_name ?? tr("Someone")} {tr("asked you")} {myReq.days ? tr("to take {days}", { days: daysLabel(myReq.days) }) : tr("to be responsible{v}", { v: myReq.kind === 'handover' ? ' from now on' : '' })}.
                {myReq.message && <> “{myReq.message}”</>}
                <br />{tr("Accept once and every day is yours.")}
              </p>
              <div className="grid grid-cols-2 gap-2.5">
                <Button size="lg" variant="secondary" onClick={() => setSheet('decline')}>{tr("Decline")}</Button>
                <Button size="lg" loading={respond.isPending}
                  onClick={() => respond.mutate({ p_request: myReq.id, p_action: 'accept' }, { onSuccess: () => toast.success(tr("Accepted — every day is yours")) })}>{tr("Accept")}</Button>
              </div>
            </>
          ) : s.owner_status === 'none' && me?.user_id ? (
            <div className="grid grid-cols-2 gap-2.5">
              <Button size="lg" variant="secondary" onClick={() => setSheet('handover')}>{tr("Ask someone")}</Button>
              <Button size="lg" loading={take.isPending} onClick={() => take.mutate({ p_series: s.id, p_member: me.id })}>{tr("I’ll be responsible")}</Button>
            </div>
          ) : canManage || myDays.length > 0 ? (
            <Button size="lg" variant="secondary" className="w-full" onClick={() => setSheet('handover')}>{s.owner_status === 'none' && !myDays.length ? tr("Ask someone") : tr("Ask for a change")}</Button>
          ) : null}
          {me?.user_id && (sched.length > 1 && !allMine || myDays.length > 0) && (
            <div className="mt-2.5 flex flex-wrap justify-center gap-x-5 gap-y-1">
              {sched.length > 1 && !allMine && <button className="py-2 text-sm font-medium" onClick={() => setSheet('take-days')}>{tr("I’ll do some days")}</button>}
              {myDays.length > 0 && <button className="py-2 text-sm font-medium text-muted"
                onClick={() => { if (confirm(tr("Stop doing {myDays}? They go back to {v}.", { myDays: daysLabel(myDays), v: owner && s.owner_status === 'accepted' ? owner.display_name : tr("the family") }))) release.mutate({ p_series: s.id, p_days: myDays }) }}>
                {tr("Stop doing")} {daysLabel(myDays)}</button>}
            </div>
          )}
        </div>
      )}

      {myBreaks.map((b) => (
        <button key={b.id} type="button" onClick={() => { setEditBreak(b); setSheet('break') }}
          className="mt-4 flex w-full items-center gap-3 rounded-[22px] bg-soft px-4 py-3 text-left">
          <Palmtree className="h-5 w-5 shrink-0" />
          <span className="min-w-0 flex-1"><span className="block font-medium">{tr("Off")} {breakDates(b)}</span><span className="block text-sm text-muted">{b.title}</span></span>
        </button>
      ))}
      <SectionTitle action={s.active && me?.kind === 'adult' && <button type="button" className="text-sm font-semibold" onClick={() => { setEditBreak(null); setSheet('break') }}>{tr("Skip days…")}</button>}>{tr("Coming up")}</SectionTitle>
      {(daysQ.data ?? []).length === 0 ? <p className="px-1 text-sm text-muted">{s.active ? tr("No upcoming days yet.") : tr("This routine has stopped.")}</p> : (
        <List>
          {(daysQ.data ?? []).map((t) => {
            const who = memberById(t.assignee_member_id)
            const covering = who && t.due_at && t.assignee_member_id !== ownerForDay(s, dowOf(t.due_at))
            const canTake = s.active && me?.user_id && t.assignee_member_id !== me.id
              && ['unassigned', 'requested', 'declined', 'accepted', 'overdue'].includes(t.status)
            const sub = t.status === 'completed' ? tr("Done")
              : t.help_wanted ? tr("{who} asked for help", { who: who?.display_name ?? tr("Someone") })
              : covering ? tr("{who} covering", { who: who.display_name })
              : who ? who.display_name
              : t.status === 'requested' ? tr("Waiting for an answer") : tr("Open")
            return (
              <ListRow key={t.id} to={`/tasks/${t.id}`}
                icon={<span className="text-[11px] font-semibold uppercase">{fmt(t.due_at, tz, 'EEE')}</span>}
                label={<span className={clsx(t.status === 'completed' && 'text-muted line-through')}>{fmtDay(inTz(t.due_at!, tz), tz)}</span>}
                sub={<span className={clsx((t.help_wanted || covering) && 'font-medium text-ink')}>{fmt(t.due_at, tz)} · {sub}</span>}
                right={<span className="flex items-center gap-2">
                  {canTake && <button className="rounded-full bg-soft px-3 py-1.5 text-xs font-semibold"
                    onClick={(e) => { e.preventDefault(); e.stopPropagation(); takeDay.mutate({ p_task: t.id }) }}>{tr("I’ll do it")}</button>}
                  {who && <Avatar member={who} size={26} />}
                </span>} />
            )
          })}
        </List>
      )}

      {(s.location || pet || related || s.description || s.notes) && (
        <>
          <SectionTitle>{tr("Details")}</SectionTitle>
          <List>
            {s.location && <ListRow icon={<MapPin />} label={s.location} sub={tr("Location")} />}
            {(related || pet) && <ListRow icon={<UserRound />} label={related?.display_name ?? pet?.name} sub={tr("For")} />}
          </List>
          {(s.notes || s.description) && <p className="mt-4 whitespace-pre-line px-1 text-[15px] leading-relaxed">{[s.notes, s.description].filter(Boolean).join('\n\n')}</p>}
        </>
      )}

      <Sheet open={sheet === 'more'} onClose={() => setSheet(null)} title={tr("Routine")}>
        <List>
          {canManage && <>
            <ListRow icon={<UserRound />} chevron={false} label={tr("Ask for a change")} onClick={() => setSheet('handover')} />
            <ListRow icon={<Pencil />} chevron={false} label={tr("Edit routine")} onClick={() => setSheet('edit')} />
            <ListRow icon={<StopCircle />} chevron={false} label={tr("Stop repeating")} sub={tr("Keeps it in the list as stopped")}
              onClick={() => { setSheet(null); if (confirm(tr("Stop this routine? Upcoming days will be removed; past ones stay in history."))) end.mutate({ p_series: s.id }) }} />
          </>}
          <ListRow icon={<Trash2 />} chevron={false} label={<span className="text-danger">{tr("Delete routine")}</span>} sub={tr("Moves it to Recently deleted for 30 days")}
            onClick={() => { setSheet(null); if (confirm(tr("Delete this routine and its upcoming days? You can bring it back from Recently deleted for 30 days."))) del.series(s, () => nav('/tasks')) }} />
        </List>
      </Sheet>
      <BreakSheet open={sheet === 'break'} onClose={() => setSheet(null)} initial={editBreak} preselect={[s.id]} />
      <TakeDaysSheet open={sheet === 'take-days'} onClose={() => setSheet(null)} series={s} />
      <HandoverSheet open={sheet === 'handover'} onClose={() => setSheet(null)} series={s} title={s.owner_status === 'none' ? tr("Who should be responsible?") : tr("Ask for a change")} />
      {sheet === 'edit' && <EditRoutineSheet series={s} onClose={() => setSheet(null)} />}
      <Sheet open={sheet === 'decline'} onClose={() => setSheet(null)} title={tr("Decline")} footer={
        <Button className="w-full" loading={respond.isPending} onClick={() => respond.mutate({ p_request: myReq!.id, p_action: 'decline', p_message: declineMsg || null },
          { onSuccess: () => { toast.success(tr("Declined — they’ve been told")); setSheet(null); setDeclineMsg('') } })}>{tr("Decline")}</Button>
      }>
        <textarea className="input min-h-24" placeholder={tr("Sorry, my mornings are packed")} value={declineMsg} onChange={(e) => setDeclineMsg(e.target.value)} />
      </Sheet>
    </div>
  )
}

function EditRoutineSheet({ series: s, onClose }: { series: TaskSeries; onClose: () => void }) {
  const qc = useQueryClient()
  const [f, setF] = useState({
    title: s.title, time: s.start_time.slice(0, 5), duration: s.duration_min, location: s.location ?? '',
    daily: s.recurrence.freq === 'daily', days: s.recurrence.days ?? [],
  })
  const [busy, setBusy] = useState(false)
  async function save() {
    if (!f.daily && f.days.length === 0) { toast.error(tr("Pick at least one day")); return }
    setBusy(true)
    const patch: Record<string, unknown> = {}
    if (f.title !== s.title) patch.title = f.title
    if (f.time !== s.start_time.slice(0, 5)) patch.start_time = f.time
    if (f.duration !== s.duration_min) patch.duration_min = f.duration
    if (f.location !== (s.location ?? '')) patch.location = f.location || null
    const rec = f.daily ? { freq: 'daily', interval: 1 } : { freq: 'weekly', interval: 1, days: [...f.days].sort() }
    if (JSON.stringify(rec) !== JSON.stringify(s.recurrence.freq === 'daily' ? { freq: 'daily', interval: 1 } : { freq: 'weekly', interval: 1, days: [...(s.recurrence.days ?? [])].sort() })) patch.recurrence = rec
    try {
      if (Object.keys(patch).length) must(await supabase.rpc('update_series', { p_series: s.id, p_expected_version: s.version, p_patch: patch }))
      SERIES_KEYS.forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
      toast.success(tr("Saved — upcoming days updated")); onClose()
    } catch (e) {
      toast.error(errorMessage(e))
      if (isConflict(e)) { qc.invalidateQueries({ queryKey: ['series'] }); onClose() }
    } finally { setBusy(false) }
  }
  return (
    <Sheet open onClose={onClose} title={tr("Edit routine")} footer={<Button className="w-full" size="lg" onClick={save} loading={busy} disabled={!f.title.trim()}>{tr("Save changes")}</Button>}>
      <Field label={tr("Title")}><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
      <Field label={tr("Repeat")}>
        <div className="flex gap-2">
          <Chip active={f.daily} onClick={() => setF({ ...f, daily: true })}>{tr("Every day")}</Chip>
          <Chip active={!f.daily} onClick={() => setF({ ...f, daily: false, days: f.days.length ? f.days : [1, 2, 3, 4, 5] })}>{tr("Pick days")}</Chip>
        </div>
        {!f.daily && (
          <div className="mt-2 flex justify-between gap-1">{DAY_NAMES.map((n, i) => (
            <Chip key={n} active={f.days.includes(i)} onClick={() => setF({ ...f, days: f.days.includes(i) ? f.days.filter((x) => x !== i) : [...f.days, i] })}>{n[0]}</Chip>
          ))}</div>
        )}
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label={tr("Time")}><input type="time" className="input" value={f.time} onChange={(e) => setF({ ...f, time: e.target.value })} /></Field>
        <Field label={tr("Takes about")}>
          <select className="input" value={f.duration} onChange={(e) => setF({ ...f, duration: Number(e.target.value) })}>
            {[...new Set([5, 10, 15, 20, 30, 45, 60, 90, 120, s.duration_min])].sort((a, b) => a - b).map((m) => <option key={m} value={m}>{durationLabel(m)}</option>)}
          </select>
        </Field>
      </div>
      <Field label={tr("Location")}><input className="input" value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} /></Field>
      <p className="muted text-xs">{tr("Upcoming days update. Days someone is covering stay as they are.")}</p>
    </Sheet>
  )
}
