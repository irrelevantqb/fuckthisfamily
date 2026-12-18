import { useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Check, CheckCircle2, ChevronLeft, Clock, FileText, HandHeart, HelpCircle, MapPin, MoreHorizontal, Paperclip, Pencil, Play, Repeat, Send, Trash2, Undo2, UserRound, X } from 'lucide-react'
import { useRef, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { useHH } from '../app/household'
import { Avatar, Badge, Button, Empty, Field, IconButton, List, ListRow, SectionTitle, Sheet, Spinner, StatusBadge, Tabs } from '../components/ui'
import { AskWhoPicker, KIND_META, TimePickerSheet, isLate, sendAsk, useMarkDone, type AskWho } from '../components/tasks'
import { useOpenChat } from './Chat'
import { useDeleteTask } from '../components/trash'
import { supabase } from '../lib/supabase'
import { errorMessage, isConflict, must, showError } from '../lib/errors'
import { useRpc, useSeries } from '../lib/queries'
import { NeedHelpSheet, ownerForDay, routineLabel, whoLabel } from '../components/routines'
import { AskCard } from '../components/requests'
import { repeatLabel } from '../lib/recurrence'
import { durationLabel, fmt, fmtWhen, isoToLocalParts, localToIso } from '../lib/time'
import type { Attachment, Priority, Task, TaskActivity, TaskComment, TaskRequest } from '../lib/types'
import { tr } from '../lib/i18n'

const ACTION_TEXT: Record<string, string> = {
  created: 'created the task', requested: 'asked', declined: 'declined', accepted: 'accepted', claimed: 'took the task',
  transfer_requested: 'asked to hand it over to', transfer_accepted: 'took over the task', transfer_declined: 'declined the handover',
  completed: 'marked it done', cancelled: 'cancelled the task', reopened: 'reopened the task', edited: 'edited',
  started: 'started', unassigned: 'put it back up for grabs', asked_question: 'asked a question', suggested_time: 'suggested another time',
  request_cancelled: 'withdrew the request', help_requested: 'asked everyone for help', help_withdrawn: 'no longer needs help',
  cover_requested: 'asked for cover from', covered: 'is covering this day', cover_declined: 'can’t cover this day',
  owner_changed: 'moved this day to', deleted: 'deleted the task', restored: 'restored the task', took_day: 'is doing this day instead of', overdue: 'Task became overdue', time_changed_and_accepted: 'accepted the suggested time',
  completed_for: 'marked it done for', skipped: 'turned this day off for', unskipped: 'turned this day back on',
}

export default function TaskDetailPage() {
  const { id = '' } = useParams()
  const { hid, tz, me, memberById, isAdmin, pets } = useHH()
  const nav = useNavigate()
  const qc = useQueryClient()
  const [sheet, setSheet] = useState<null | 'ask' | 'transfer' | 'edit' | 'decline' | 'question' | 'counter' | 'more' | 'help' | 'delete'>(null)
  const [tab, setTab] = useState<'details' | 'chat' | 'history'>('details')
  const [params] = useSearchParams()
  const [showDetails, setShowDetails] = useState(params.get('details') === '1')
  const [comment, setComment] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)

  const taskQ = useQuery({ queryKey: ['task', id], queryFn: async () => must(await supabase.from('tasks').select('*').eq('id', id).maybeSingle()) as Task | null })
  const reqQ = useQuery({ queryKey: ['task', id, 'requests'], queryFn: async () => must(await supabase.from('task_requests').select('*').eq('task_id', id).order('created_at')) as TaskRequest[] })
  const actQ = useQuery({ queryKey: ['activity', id], queryFn: async () => must(await supabase.from('task_activity').select('*').eq('task_id', id).order('created_at')) as TaskActivity[] })
  const comQ = useQuery({ queryKey: ['comments', id], queryFn: async () => must(await supabase.from('task_comments').select('*').eq('task_id', id).order('created_at')) as TaskComment[] })
  const attQ = useQuery({ queryKey: ['attachments', id], queryFn: async () => must(await supabase.from('attachments').select('*').eq('task_id', id).order('created_at')) as Attachment[] })

  const inv = ['tasks', 'task', 'requests', 'activity', 'busy', 'suggest', 'comments']
  const claim = useRpc('claim_task', { success: tr("It’s yours — everyone can see you’ve got it"), invalidate: inv })
  const respond = useRpc<Record<string, unknown>, Task>('respond_task_request', { invalidate: inv })
  const complete = useRpc('complete_task', { success: tr("Marked done 🎉"), invalidate: inv })
  const cancel = useRpc('cancel_task', { success: tr("Task cancelled"), invalidate: inv })
  const reopen = useRpc('reopen_task', { success: tr("Task reopened"), invalidate: inv })
  const start = useRpc('start_task', { success: tr("Marked in progress"), invalidate: inv })
  const unassign = useRpc('unassign_task', { success: tr("Back in the open pool — the family can see it needs someone"), invalidate: inv })
  const cancelReq = useRpc('cancel_task_request', { success: tr("Request withdrawn"), invalidate: inv })
  const acceptCounter = useRpc('accept_counter_proposal', { success: tr("New time confirmed"), invalidate: inv })
  const cover = useRpc('take_day', { success: tr("Thanks — this day is yours"), invalidate: [...inv, 'series'] })
  const noHelp = useRpc('cancel_help_request', { success: tr("Okay — no longer asking for help"), invalidate: inv })
  const { data: seriesList } = useSeries(hid)
  const openChat = useOpenChat()
  const del = useDeleteTask()
  const markDoneFor = useMarkDone()

  if (taskQ.isLoading) return <Spinner />
  const t = taskQ.data
  if (!t) return <Empty title={tr("Task not found")} action={<Button variant="secondary" onClick={() => nav('/deleted')}>{tr("Recently deleted")}</Button>}>{tr("It may have been deleted, or it belongs to another household.")}</Empty>

  const reqs = reqQ.data ?? []
  const openReqs = reqs.filter((r) => ['pending', 'question', 'countered'].includes(r.status))
  const myReq = openReqs.find((r) => r.requested_member_id === me?.id)
  const assignee = memberById(t.assignee_member_id)
  const creator = memberById(t.created_by_member_id)
  const related = memberById(t.related_member_id)
  const pet = pets.find((p) => p.id === t.related_pet_id)
  const active = !['completed', 'cancelled'].includes(t.status)
  const mine = t.assignee_member_id === me?.id
  const canCancel = t.created_by_member_id === me?.id || isAdmin || mine
  const canDelete = canCancel
  const Icon = KIND_META[t.kind].icon
  const series = t.series_id ? seriesList?.find((x) => x.id === t.series_id) : undefined
  const dayOwnerId = series && t.due_at ? ownerForDay(series, Number(fmt(t.due_at, tz, 'i')) % 7) : null
  const seriesOwner = memberById(dayOwnerId ?? series?.owner_member_id)
  const covering = !!series && !!t.assignee_member_id && !!dayOwnerId && t.assignee_member_id !== dayOwnerId
  const canTakeDay = !!series && active && !mine && !!me?.user_id && ['unassigned', 'requested', 'declined', 'accepted', 'overdue'].includes(t.status)
  const split = series ? whoLabel(series, memberById) : null
  const openTask = active && !t.assignee_member_id && !myReq
  const markDone = () => { if (confirm(tr("Mark this as already done?"))) complete.mutate({ p_task: id }) }
  // their task, its time has passed: tick it off for them (parents don't always open the app)
  const canDoneFor = active && !mine && !!assignee?.user_id && !!me?.user_id && isLate(t)
  const end = t.due_at ? new Date(+new Date(t.due_at) + t.duration_min * 60000).toISOString() : null

  async function sendComment() {
    if (!comment.trim()) return
    try {
      must(await supabase.from('task_comments').insert({ household_id: hid, task_id: id, author_member_id: me?.id, body: comment.trim() }).select())
      setComment(''); qc.invalidateQueries({ queryKey: ['comments', id] })
    } catch (e) { showError(e) }
  }
  async function removeComment(c: TaskComment) {
    if (!confirm(tr("Delete this message?"))) return
    try { must(await supabase.from('task_comments').delete().eq('id', c.id).select()); qc.invalidateQueries({ queryKey: ['comments', id] }) }
    catch (e) { showError(e) }
  }
  async function upload(file: File) {
    if (file.size > 10 * 1024 * 1024) { toast.error(tr("Files can be up to 10 MB.")); return }
    setUploading(true)
    const path = `${hid}/tasks/${id}/${crypto.randomUUID()}-${file.name.replace(/[^\w.\-]+/g, '_')}`
    try {
      const up = await supabase.storage.from('household-files').upload(path, file, { contentType: file.type })
      if (up.error) throw up.error
      const ins = await supabase.from('attachments').insert({ household_id: hid, task_id: id, storage_path: path, file_name: file.name, mime_type: file.type, size_bytes: file.size, uploaded_by_member_id: me?.id }).select()
      if (ins.error) { await supabase.storage.from('household-files').remove([path]); throw ins.error }
      qc.invalidateQueries({ queryKey: ['attachments', id] }); toast.success(tr("File attached"))
    } catch (e) { showError(e) } finally { setUploading(false) }
  }
  async function openFile(a: Attachment) {
    const { data, error } = await supabase.storage.from('household-files').createSignedUrl(a.storage_path, 300)
    if (error) return showError(error)
    window.open(data.signedUrl, '_blank', 'noopener')
  }
  async function removeFile(a: Attachment) {
    if (!confirm(tr("Remove {file_name}?", { file_name: a.file_name }))) return
    try {
      const rm = await supabase.storage.from('household-files').remove([a.storage_path])
      if (rm.error) throw rm.error
      must(await supabase.from('attachments').delete().eq('id', a.id).select())
      qc.invalidateQueries({ queryKey: ['attachments', id] }); toast.success(tr("File removed"))
    } catch (e) { showError(e) }
  }
  async function toggleItem(i: number, done: boolean) {
    try { must(await supabase.rpc('toggle_checklist_item', { p_task: id, p_index: i, p_done: done })); qc.invalidateQueries({ queryKey: ['task', id] }) }
    catch (e) { showError(e) }
  }

  // opened from a request (notification, Home): just the question, big Accept / Decline
  if (myReq?.status === 'pending' && !showDetails) {
    return (
      <div className="pb-8">
        <div className="flex items-center pb-2 pt-3"><IconButton label={tr("Back")} onClick={() => nav(-1)}><ChevronLeft /></IconButton></div>
        <AskCard ask={{ type: 'task', id: myReq.id, req: myReq, task: t, at: t.due_at }}
          onAnswered={() => setShowDetails(true)} onDetails={() => setShowDetails(true)} />
      </div>
    )
  }

  const more: { label: string; icon: React.ReactNode; run: () => void; danger?: boolean }[] = []
  if (myReq) {
    more.push({ label: tr("Ask a question"), icon: <HelpCircle />, run: () => setSheet('question') })
    more.push({ label: tr("Suggest another time"), icon: <Clock />, run: () => setSheet('counter') })
  }
  if (active) {
    more.push({ label: tr("Edit task"), icon: <Pencil />, run: () => setSheet('edit') })
    if (mine && t.status === 'accepted') more.push({ label: tr("Start now"), icon: <Play />, run: () => start.mutate({ p_task: id }) })
    if (series && mine) more.push({ label: tr("Need help?"), icon: <HelpCircle />, run: () => setSheet('help') })
    else if (t.assignee_member_id) more.push({ label: tr("Hand over"), icon: <Repeat />, run: () => setSheet('transfer') })
    if (mine) more.push({ label: tr("Give back"), icon: <Undo2 />, run: () => { if (confirm(tr("Give this task back? The family will see it needs someone."))) unassign.mutate({ p_task: id }) } })
    if (canCancel) more.push({ label: tr("Cancel task"), icon: <X />, danger: true, run: () => { const r = prompt(tr("Cancel this task? Optional reason:")); if (r !== null) cancel.mutate({ p_task: id, p_reason: r || null }) } })
  }
  if (canDelete) more.push({ label: series ? tr("Delete…") : tr("Delete task"), icon: <Trash2 />, danger: true, run: () => {
    if (series) setSheet('delete')
    else if (confirm(tr("Delete this task? You can bring it back from Recently deleted for 30 days."))) del.task(t, () => nav('/tasks'))
  } })

  return (
    <div className="pb-8">
      <div className="flex items-center justify-between pb-2 pt-3">
        <IconButton label={tr("Back")} onClick={() => nav(-1)}><ChevronLeft /></IconButton>
        {more.length > 0 && <IconButton label={tr("More actions")} onClick={() => setSheet('more')}><MoreHorizontal /></IconButton>}
      </div>

      <div className="flex flex-col items-center pb-2 pt-4 text-center">
        <span className="flex h-16 w-16 items-center justify-center rounded-full bg-accent text-accent-fg"><Icon className="h-7 w-7" /></span>
        <h1 className="mt-4 font-display text-[30px] font-normal leading-tight">{t.title}</h1>
        <p className="mt-1.5 text-[15px] text-muted">{fmtWhen(t.due_at, tz)}{t.due_at && ` · ${durationLabel(t.duration_min)}`}</p>
        <div className="mt-3 flex flex-wrap justify-center gap-1.5">
          <StatusBadge status={t.status} />
          {t.priority !== 'normal' && <Badge tone={t.priority === 'urgent' ? 'red' : t.priority === 'high' ? 'amber' : 'stone'}>{t.priority}</Badge>}
          {t.recurrence && !series && <Badge><Repeat className="h-3 w-3" />{tr("Repeats")} {repeatLabel(t.recurrence)}</Badge>}
        </div>
      </div>

      {/* who */}
      <div className="card mt-5 flex items-center gap-3 py-4">
        {assignee ? <Avatar member={assignee} size={44} /> : <span className="flex h-11 w-11 items-center justify-center rounded-full border border-dashed border-line-strong text-lg text-muted">?</span>}
        <div className="min-w-0 flex-1">
          <div className="text-sm text-muted">{tr("Responsible")}</div>
          <div className="text-[17px] font-semibold">{assignee ? (mine ? tr("You") : assignee.display_name) : tr("Nobody yet")}</div>
          {covering && <div className="text-sm text-muted">{tr("Covering for")} {seriesOwner?.display_name ?? 'someone'} {tr("this day")}</div>}
        </div>
      </div>
      {series && (
        <List className="mt-2.5">
          <ListRow to={`/routines/${series.id}`} icon={<Repeat />} label={tr("Part of a routine")}
            sub={split ? `${routineLabel(series)} · ${split}`
              : `${routineLabel(series)}${seriesOwner && series.owner_status === 'accepted' ? ` · ${series.owner_member_id === me?.id ? 'you’re' : seriesOwner.display_name + ' is'} responsible` : ''}`} />
        </List>
      )}
      {t.help_wanted && active && (
        <div className="card mt-2.5 flex items-center gap-3 py-4 text-sm">
          <HelpCircle className="h-5 w-5 shrink-0" />
          <span className="flex-1">{mine ? tr("You asked everyone for help with this day. It’s still yours until someone says yes.") : tr("{assignee} needs help with this day.", { assignee: assignee?.display_name ?? tr("Someone") })}</span>
          {mine && <button onClick={() => noHelp.mutate({ p_task: id })} className="text-xs font-medium text-muted">{tr("Withdraw")}</button>}
        </div>
      )}

      {openReqs.length > 0 && (
        <div className="mt-2.5 space-y-2.5">
          {openReqs.map((r) => {
            const who = memberById(r.requested_member_id)
            return (
              <div key={r.id} className="card py-4 text-sm">
                <div className="flex items-center gap-2.5">
                  <Avatar member={who} size={26} />
                  <span className="flex-1"><span className="font-medium">{who?.display_name}</span> <span className="text-muted">{r.kind === 'transfer' ? tr("was asked to take over") : r.kind === 'cover' ? tr("was asked to cover this day") : tr("was asked")}{r.status === 'question' ? ' · has a question' : r.status === 'countered' ? ' · suggested another time' : ' · waiting'}</span></span>
                  {r.requested_member_id !== me?.id && <button onClick={() => cancelReq.mutate({ p_request: r.id })} className="text-xs font-medium text-muted">{tr("Withdraw")}</button>}
                </div>
                {r.message && <p className="mt-2 text-muted">“{r.message}”</p>}
                {r.response_message && <p className="mt-1">↳ {r.response_message}</p>}
                {r.status === 'countered' && r.suggested_due_at && (
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <span>{tr("Suggested")} <b>{fmtWhen(r.suggested_due_at, tz)}</b></span>
                    {r.requested_member_id !== me?.id && <Button size="sm" onClick={() => acceptCounter.mutate({ p_request: r.id })} loading={acceptCounter.isPending}>{tr("Use this time")}</Button>}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* main action */}
      <div className="mt-5">
        {myReq ? (
          <>
            <p className="mb-3 text-center text-sm text-muted">{memberById(myReq.requested_by_member_id)?.display_name ?? tr("Someone")} {tr("asked you")} {myReq.kind === 'transfer' ? tr("to take this over") : myReq.kind === 'cover' ? tr("to cover this day — just this once") : tr("to do this")}</p>
            <div className="grid grid-cols-2 gap-2.5">
              <Button size="lg" variant="secondary" onClick={() => setSheet('decline')}>{tr("Decline")}</Button>
              <Button size="lg" onClick={() => respond.mutate({ p_request: myReq.id, p_action: 'accept' }, { onSuccess: () => toast.success(tr("Accepted — everyone can see you’ve got it")) })} loading={respond.isPending}>{tr("Accept")}</Button>
            </div>
          </>
        ) : !active ? (
          <Button size="lg" variant="secondary" className="w-full" onClick={() => reopen.mutate({ p_task: id })}>{tr("Reopen")}</Button>
        ) : t.help_wanted && !mine && me?.user_id ? (
          <Button size="lg" className="w-full" onClick={() => cover.mutate({ p_task: id })} loading={cover.isPending}>{tr("I’ll cover it")}</Button>
        ) : canTakeDay ? (
          <>
            <Button size="lg" className="w-full" onClick={() => cover.mutate({ p_task: id })} loading={cover.isPending}>{tr("I’ll do this one")}</Button>
            {openTask ? (
              <div className="mt-2.5 grid grid-cols-2 gap-2.5">
                <Button variant="secondary" onClick={() => setSheet('ask')}><UserRound className="h-4 w-4" />{tr("Ask someone")}</Button>
                <Button variant="secondary" onClick={markDone} loading={complete.isPending}><CheckCircle2 className="h-4 w-4" />{tr("Already done")}</Button>
              </div>
            ) : <p className="mt-2 text-center text-xs text-muted">{tr("Just this day.")} {assignee ? tr("{assignee} will be told.", { assignee: assignee.display_name }) : ''}</p>}
          </>
        ) : mine && series && !t.help_wanted ? (
          <div className="grid grid-cols-2 gap-2.5">
            <Button size="lg" variant="secondary" onClick={() => setSheet('help')}>{tr("Need help?")}</Button>
            <Button size="lg" onClick={() => complete.mutate({ p_task: id })} loading={complete.isPending}>{tr("Mark done")}</Button>
          </div>
        ) : mine && !t.help_wanted ? (
          <div className="grid grid-cols-2 gap-2.5">
            <Button size="lg" variant="secondary" onClick={() => setSheet('help')}>{tr("Need help?")}</Button>
            <Button size="lg" onClick={() => complete.mutate({ p_task: id })} loading={complete.isPending}>{tr("Mark done")}</Button>
          </div>
        ) : mine ? (
          <Button size="lg" className="w-full" onClick={() => complete.mutate({ p_task: id })} loading={complete.isPending}>{tr("Mark done")}</Button>
        ) : t.assignee_member_id && assignee?.user_id && me?.user_id ? (
          <>
            <Button size="lg" variant="secondary" className="w-full" onClick={() => openChat(assignee.id)}><HandHeart className="h-5 w-5" />{tr("Offer to help")}</Button>
            <p className="mt-2 text-center text-xs text-muted">{tr("Opens a chat with")} {assignee.display_name}{tr(". It stays theirs.")}</p>
          </>
        ) : t.assignee_member_id ? (
          <Button size="lg" className="w-full" onClick={() => complete.mutate({ p_task: id })} loading={complete.isPending}>{tr("Mark done")}</Button>
        ) : (
          me?.kind === 'adult' ? (
            <>
              <Button size="lg" className="w-full" onClick={() => claim.mutate({ p_task: id })} loading={claim.isPending}>{tr("I’ll take it")}</Button>
              <div className="mt-2.5 grid grid-cols-2 gap-2.5">
                <Button variant="secondary" onClick={() => setSheet('ask')}><UserRound className="h-4 w-4" />{tr("Ask someone")}</Button>
                <Button variant="secondary" onClick={markDone} loading={complete.isPending}><CheckCircle2 className="h-4 w-4" />{tr("Already done")}</Button>
              </div>
            </>
          ) : (
            <div className="grid grid-cols-2 gap-2.5">
              <Button size="lg" variant="secondary" onClick={() => setSheet('ask')}>{tr("Ask someone")}</Button>
              <Button size="lg" onClick={markDone}>{tr("Already done")}</Button>
            </div>
          )
        )}
        {canDoneFor && (
          <>
            <Button size="lg" variant="secondary" className="mt-2.5 w-full" onClick={() => markDoneFor(t)}><CheckCircle2 className="h-5 w-5" />{tr("Mark done for")} {assignee!.display_name.split(' ')[0]}</Button>
            <p className="mt-2 text-center text-xs text-muted">{tr("If")} {assignee!.display_name.split(' ')[0]} {tr("already did it. They’ll be told.")}</p>
          </>
        )}
      </div>

      <div className="mt-8"><Tabs value={tab} onChange={setTab} options={[
        { value: 'details', label: tr("Details") },
        { value: 'chat', label: `${tr("Discussion")}${(comQ.data ?? []).length ? ` ${(comQ.data ?? []).length}` : ''}` },
        { value: 'history', label: tr("History") },
      ]} /></div>

      {tab === 'details' && (
        <div className="pt-4">
          <List>
            {t.location && <ListRow icon={<MapPin />} label={<a className="underline decoration-line-strong underline-offset-2" target="_blank" rel="noopener" href={`https://maps.google.com/?q=${encodeURIComponent(t.location)}`}>{t.location}</a>} sub={tr("Location")} />}
            {(related || pet) && <ListRow icon={<UserRound />} label={related?.display_name ?? pet?.name} sub={tr("For")} />}
            <ListRow icon={<Clock />} label={t.reminder_minutes.length ? t.reminder_minutes.map((m) => m === 0 ? tr("at start") : tr("{m} min before", { m: m })).join(', ') : tr("Off")} sub={tr("Reminders")} />
            <ListRow icon={<Pencil />} label={creator?.display_name ?? tr("Someone")} sub={tr("Created by")} />
          </List>
          {(t.description || t.notes) && (
            <div className="mt-4 px-1 text-[15px] leading-relaxed">
              <p className="mb-1 text-sm font-medium text-muted">{tr("Notes")}</p>
              <p className="whitespace-pre-line">{[t.notes, t.description].filter(Boolean).join('\n\n')}</p>
            </div>
          )}
          {t.checklist.length > 0 && (
            <>
              <SectionTitle>{tr("Checklist")}</SectionTitle>
              <List>
                {t.checklist.map((c, i) => (
                  <button key={i} onClick={() => toggleItem(i, !c.done)} className="flex min-h-13 w-full items-center gap-3 px-4 py-3 text-left active:bg-soft">
                    <span className={clsx('flex h-6 w-6 shrink-0 items-center justify-center rounded-full border', c.done ? 'border-accent bg-accent text-accent-fg' : 'border-line-strong')}>{c.done && <Check className="h-3.5 w-3.5" />}</span>
                    <span className={clsx(c.done && 'text-muted line-through')}>{c.text}</span>
                  </button>
                ))}
              </List>
            </>
          )}
          <SectionTitle action={<button className="inline-flex items-center gap-1" onClick={() => fileRef.current?.click()} disabled={uploading}><Paperclip className="h-4 w-4" />{uploading ? tr("Uploading…") : tr("Attach")}</button>}>{tr("Files")}</SectionTitle>
          <input ref={fileRef} type="file" hidden accept="image/*,application/pdf,text/plain" onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = '' }} />
          {(attQ.data ?? []).length === 0 ? <p className="px-1 text-sm text-muted">{tr("No files yet. Attach a permission slip, photo or PDF.")}</p> : (
            <List>{(attQ.data ?? []).map((a) => (
              <div key={a.id} className="flex min-h-14 items-center gap-3 px-4">
                <FileText className="h-5 w-5 text-muted" />
                <button className="min-w-0 flex-1 truncate text-left font-medium" onClick={() => openFile(a)}>{a.file_name}</button>
                {(a.uploaded_by_member_id === me?.id || isAdmin) && <button aria-label={tr("Remove file")} onClick={() => removeFile(a)} className="p-2 text-muted hover:text-danger"><Trash2 className="h-4 w-4" /></button>}
              </div>
            ))}</List>
          )}
        </div>
      )}

      {tab === 'chat' && (
        <div className="space-y-2.5 pt-4">
          {(comQ.data ?? []).length === 0 && <p className="py-4 text-center text-sm text-muted">{tr("No messages yet.")}</p>}
          {(comQ.data ?? []).map((c) => {
            const who = memberById(c.author_member_id)
            const own = c.author_member_id === me?.id
            return (
              <div key={c.id} className={clsx('flex items-end gap-2', own && 'flex-row-reverse')}>
                <Avatar member={who} size={26} />
                <div className={clsx('max-w-[78%] rounded-[22px] px-4 py-2.5', own ? 'bg-accent text-accent-fg' : 'glass')}>
                  <div className="whitespace-pre-line text-[15px]">{c.body}</div>
                  <div className="mt-0.5 flex items-center gap-2 text-[11px] opacity-60">{who?.display_name} · {fmtWhen(c.created_at, tz)}
                    {(own || isAdmin) && <button aria-label={tr("Delete message")} onClick={() => removeComment(c)} className="-m-1 p-1"><Trash2 className="h-3 w-3" /></button>}</div>
                </div>
              </div>
            )
          })}
          <div className="flex gap-2 pt-2">
            <input className="input" placeholder={tr("Message…")} value={comment} onChange={(e) => setComment(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && sendComment()} />
            <button aria-label={tr("Send")} onClick={sendComment} disabled={!comment.trim()} className="flex h-13 w-13 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg disabled:opacity-40"><Send className="h-5 w-5" /></button>
          </div>
        </div>
      )}

      {tab === 'history' && (
        <ol className="relative ml-2 mt-5 border-l border-line pl-5">
          {(actQ.data ?? []).map((a) => {
            const who = memberById(a.actor_member_id)
            const target = (a.details?.member as string | undefined) ?? memberById(a.details?.for_member_id as string | undefined)?.display_name ?? (a.details?.break as string | undefined)
            return (
              <li key={a.id} className="mb-4">
                <span className="absolute -left-[5px] mt-1.5 h-2.5 w-2.5 rounded-full bg-accent" />
                <div className="text-[15px]"><span className="font-medium">{who?.display_name ?? ''}</span> {ACTION_TEXT[a.action] ?? a.action}{target ? ` ${target}` : ''}
                  {typeof a.details?.message === 'string' && a.details.message && <span className="text-muted"> — “{a.details.message as string}”</span>}</div>
                <div className="text-xs text-muted">{fmtWhen(a.created_at, tz)}</div>
              </li>
            )
          })}
        </ol>
      )}

      <Sheet open={sheet === 'more'} onClose={() => setSheet(null)} title={tr("Actions")}>
        <List>
          {more.map((m) => (
            <ListRow key={m.label} icon={m.icon} chevron={false} label={<span className={clsx(m.danger && 'text-danger')}>{m.label}</span>} onClick={() => { setSheet(null); m.run() }} />
          ))}
        </List>
      </Sheet>
      <Sheet open={sheet === 'delete'} onClose={() => setSheet(null)} title={tr("Delete")}>
        <p className="mb-3 px-1 text-sm text-muted">{tr("You can bring it back from Recently deleted for 30 days.")}</p>
        <List>
          <ListRow icon={<Trash2 />} chevron={false} label={tr("Just this day")} sub={tr("The routine keeps going")} onClick={() => { setSheet(null); del.task(t, () => nav('/tasks')) }} />
          {series && <ListRow icon={<Repeat />} chevron={false} label={<span className="text-danger">{tr("The whole routine")}</span>} sub={tr("Removes it and its upcoming days")} onClick={() => { setSheet(null); del.series(series, () => nav('/tasks')) }} />}
        </List>
      </Sheet>
      <AskSheet open={sheet === 'ask' || sheet === 'transfer'} transfer={sheet === 'transfer'} task={t} end={end} onClose={() => setSheet(null)} />
      <MessageSheet open={sheet === 'decline'} title={tr("Decline request")} placeholder={tr("Sorry, I’m stuck at work")} button={tr("Decline")} onClose={() => setSheet(null)}
        onSend={async (m) => { await respond.mutateAsync({ p_request: myReq!.id, p_action: 'decline', p_message: m || null }); toast.success(tr("Declined — they’ve been told")) }} />
      <MessageSheet open={sheet === 'question'} title={tr("Ask a question")} placeholder={tr("Which gate should I wait at?")} button={tr("Send question")} required onClose={() => setSheet(null)}
        onSend={async (m) => { await respond.mutateAsync({ p_request: myReq!.id, p_action: 'question', p_message: m }); toast.success(tr("Question sent")) }} />
      {myReq && <TimePickerSheet open={sheet === 'counter'} onClose={() => setSheet(null)} initialIso={t.due_at} title={tr("Suggest a different time")}
        onPick={async (iso, m) => { await respond.mutateAsync({ p_request: myReq.id, p_action: 'counter', p_message: m || null, p_suggested_due_at: iso }); toast.success(tr("Suggestion sent")) }} />}
      {active && <NeedHelpSheet key={t.id} open={sheet === 'help'} onClose={() => setSheet(null)} task={t} series={series} />}
      {active && <EditSheet open={sheet === 'edit'} task={t} onClose={() => setSheet(null)} />}
    </div>
  )
}

function AskSheet({ open, onClose, task, end, transfer }: { open: boolean; onClose: () => void; task: Task; end: string | null; transfer: boolean }) {
  const { me } = useHH()
  const [member, setMember] = useState<AskWho>(null)
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const qc = useQueryClient()
  async function send() {
    if (!member) return
    setBusy(true)
    try {
      const n = transfer
        ? (must(await supabase.rpc('transfer_task', { p_task: task.id, p_member: member, p_message: msg || null })), 1)
        : await sendAsk(task.id, member, msg || null)
      ;['tasks', 'task', 'requests', 'activity'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
      toast.success(transfer ? tr("Handover requested — you stay responsible until they accept")
        : member === 'everyone' || member === 'available' ? tr("Asked {n} {v} — first yes takes it", { n: n, v: n === 1 ? 'person' : 'people' }) : tr("Request sent"))
      setMember(null); setMsg(''); onClose()
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  return (
    <Sheet open={open} onClose={onClose} title={transfer ? tr("Hand over to…") : tr("Ask someone")} footer={<Button className="w-full" onClick={send} loading={busy} disabled={!member}>
      {member === 'everyone' ? tr("Ask everyone") : member === 'available' ? tr("Ask whoever’s free") : tr("Send request")}</Button>}>
      <AskWhoPicker from={task.due_at} to={end} excludeTask={task.id} value={member} onChange={setMember}
        groups={!transfer} exclude={[task.assignee_member_id, me?.id]} />
      <Field label={tr("Message (optional)")}><input className="input" value={msg} onChange={(e) => setMsg(e.target.value)} /></Field>
    </Sheet>
  )
}

function MessageSheet({ open, onClose, title, placeholder, button, required, onSend }: { open: boolean; onClose: () => void; title: string; placeholder: string; button: string; required?: boolean; onSend: (m: string) => Promise<void> }) {
  const [m, setM] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <Sheet open={open} onClose={onClose} title={title} footer={
      <Button className="w-full" loading={busy} disabled={required && !m.trim()} onClick={async () => { setBusy(true); try { await onSend(m.trim()); setM(''); onClose() } catch { /* toast shown */ } finally { setBusy(false) } }}>{button}</Button>
    }>
      <textarea className="input min-h-24" autoFocus placeholder={placeholder} value={m} onChange={(e) => setM(e.target.value)} />
    </Sheet>
  )
}

function EditSheet({ open, onClose, task }: { open: boolean; onClose: () => void; task: Task }) {
  const { tz } = useHH()
  const qc = useQueryClient()
  const p = isoToLocalParts(task.due_at, tz)
  const oldNotes = [task.notes, task.description].filter(Boolean).join('\n\n')
  const [f, setF] = useState({ title: task.title, description: task.description ?? '', date: p.date, time: p.time, duration: task.duration_min, location: task.location ?? '', priority: task.priority, notes: oldNotes })
  const [busy, setBusy] = useState(false)
  async function save() {
    setBusy(true)
    const patch: Record<string, unknown> = {}
    if (f.title !== task.title) patch.title = f.title
    // one Notes box: older tasks may have had a separate "Details"; saving folds it into notes
    const due = f.date && f.time ? localToIso(f.date, f.time, tz) : null
    if ((due ?? null) !== (task.due_at ? new Date(task.due_at).toISOString() : null)) patch.due_at = due
    if (f.duration !== task.duration_min) patch.duration_min = f.duration
    if (f.location !== (task.location ?? '')) patch.location = f.location || null
    if (f.priority !== task.priority) patch.priority = f.priority
    if (f.notes !== oldNotes) { patch.notes = f.notes || null; if (task.description) patch.description = null }
    try {
      if (Object.keys(patch).length) must(await supabase.rpc('update_task', { p_task: task.id, p_expected_version: task.version, p_patch: patch }))
      ;['task', 'tasks', 'activity', 'busy'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
      toast.success(tr("Saved")); onClose()
    } catch (e) {
      toast.error(errorMessage(e))
      if (isConflict(e)) { qc.invalidateQueries({ queryKey: ['task', task.id] }); onClose() }
    } finally { setBusy(false) }
  }
  return (
    <Sheet open={open} onClose={onClose} title={tr("Edit task")} footer={<Button className="w-full" onClick={save} loading={busy} disabled={!f.title.trim()}>{tr("Save changes")}</Button>}>
      <Field label={tr("Title")}><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label={tr("Date")}><input type="date" className="input" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        <Field label={tr("Time")}><input type="time" className="input" value={f.time} onChange={(e) => setF({ ...f, time: e.target.value })} /></Field>
        <Field label={tr("Duration (min)")}><input type="number" min={1} max={1440} className="input" value={f.duration} onChange={(e) => setF({ ...f, duration: Number(e.target.value) || 30 })} /></Field>
        <Field label={tr("Priority")}>
          <select className="input" value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value as Priority })}>
            {['low', 'normal', 'high', 'urgent'].map((x) => <option key={x}>{x}</option>)}
          </select>
        </Field>
      </div>
      <Field label={tr("Location")}><input className="input" value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} /></Field>
      <Field label={tr("Notes")}><textarea className="input min-h-20" placeholder={tr("Anything the person doing it should know")} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      <p className="muted text-xs">{tr("If someone else saves first, you’ll be asked to reload so nobody’s changes are lost.")}</p>
    </Sheet>
  )
}
