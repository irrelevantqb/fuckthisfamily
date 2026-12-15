import { useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { ArrowLeft, Check, CheckCircle2, Clock, FileText, HelpCircle, MapPin, Paperclip, Pencil, Repeat, Send, Trash2, UserRound, X } from 'lucide-react'
import { useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { toast } from 'sonner'
import { useHH } from '../app/household'
import { Avatar, Badge, Button, Card, Empty, Field, SectionTitle, Sheet, Spinner, StatusBadge } from '../components/ui'
import { AvailabilityPanel, KIND_META, TimePickerSheet } from '../components/tasks'
import { supabase } from '../lib/supabase'
import { errorMessage, isConflict, must, showError } from '../lib/errors'
import { useRpc } from '../lib/queries'
import { durationLabel, fmtWhen, isoToLocalParts, localToIso } from '../lib/time'
import type { Attachment, Priority, Task, TaskActivity, TaskComment, TaskRequest } from '../lib/types'

const ACTION_TEXT: Record<string, string> = {
  created: 'created the task', requested: 'asked', declined: 'declined', accepted: 'accepted', claimed: 'took the task',
  transfer_requested: 'asked to hand it over to', transfer_accepted: 'took over the task', transfer_declined: 'declined the handover',
  completed: 'marked it done', cancelled: 'cancelled the task', reopened: 'reopened the task', edited: 'edited',
  started: 'started', unassigned: 'put it back up for grabs', asked_question: 'asked a question', suggested_time: 'suggested another time',
  request_cancelled: 'withdrew the request', overdue: 'Task became overdue', time_changed_and_accepted: 'accepted the suggested time',
}

export default function TaskDetailPage() {
  const { id = '' } = useParams()
  const { hid, tz, me, memberById, isAdmin, pets } = useHH()
  const nav = useNavigate()
  const qc = useQueryClient()
  const [sheet, setSheet] = useState<null | 'ask' | 'transfer' | 'edit' | 'decline' | 'question' | 'counter'>(null)
  const [comment, setComment] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)

  const taskQ = useQuery({ queryKey: ['task', id], queryFn: async () => must(await supabase.from('tasks').select('*').eq('id', id).maybeSingle()) as Task | null })
  const reqQ = useQuery({ queryKey: ['task', id, 'requests'], queryFn: async () => must(await supabase.from('task_requests').select('*').eq('task_id', id).order('created_at')) as TaskRequest[] })
  const actQ = useQuery({ queryKey: ['activity', id], queryFn: async () => must(await supabase.from('task_activity').select('*').eq('task_id', id).order('created_at')) as TaskActivity[] })
  const comQ = useQuery({ queryKey: ['comments', id], queryFn: async () => must(await supabase.from('task_comments').select('*').eq('task_id', id).order('created_at')) as TaskComment[] })
  const attQ = useQuery({ queryKey: ['attachments', id], queryFn: async () => must(await supabase.from('attachments').select('*').eq('task_id', id).order('created_at')) as Attachment[] })

  const inv = ['tasks', 'task', 'requests', 'activity', 'busy', 'suggest', 'comments']
  const claim = useRpc('claim_task', { success: 'It’s yours — everyone can see you’ve got it', invalidate: inv })
  const respond = useRpc<Record<string, unknown>, Task>('respond_task_request', { invalidate: inv })
  const complete = useRpc('complete_task', { success: 'Marked done 🎉', invalidate: inv })
  const cancel = useRpc('cancel_task', { success: 'Task cancelled', invalidate: inv })
  const reopen = useRpc('reopen_task', { success: 'Task reopened', invalidate: inv })
  const start = useRpc('start_task', { success: 'Marked in progress', invalidate: inv })
  const unassign = useRpc('unassign_task', { success: 'Back in the open pool — the family can see it needs someone', invalidate: inv })
  const cancelReq = useRpc('cancel_task_request', { success: 'Request withdrawn', invalidate: inv })
  const acceptCounter = useRpc('accept_counter_proposal', { success: 'New time confirmed', invalidate: inv })

  if (taskQ.isLoading) return <Spinner />
  const t = taskQ.data
  if (!t) return <Empty title="Task not found">It may have been deleted, or it belongs to another household.</Empty>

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
  const Icon = KIND_META[t.kind].icon
  const end = t.due_at ? new Date(+new Date(t.due_at) + t.duration_min * 60000).toISOString() : null

  async function sendComment() {
    if (!comment.trim()) return
    try {
      must(await supabase.from('task_comments').insert({ household_id: hid, task_id: id, author_member_id: me?.id, body: comment.trim() }).select())
      setComment(''); qc.invalidateQueries({ queryKey: ['comments', id] })
    } catch (e) { showError(e) }
  }
  async function upload(file: File) {
    if (file.size > 10 * 1024 * 1024) { toast.error('Files can be up to 10 MB.'); return }
    setUploading(true)
    const path = `${hid}/tasks/${id}/${crypto.randomUUID()}-${file.name.replace(/[^\w.\-]+/g, '_')}`
    try {
      const up = await supabase.storage.from('household-files').upload(path, file, { contentType: file.type })
      if (up.error) throw up.error
      const ins = await supabase.from('attachments').insert({ household_id: hid, task_id: id, storage_path: path, file_name: file.name, mime_type: file.type, size_bytes: file.size, uploaded_by_member_id: me?.id }).select()
      if (ins.error) { await supabase.storage.from('household-files').remove([path]); throw ins.error }
      qc.invalidateQueries({ queryKey: ['attachments', id] }); toast.success('File attached')
    } catch (e) { showError(e) } finally { setUploading(false) }
  }
  async function openFile(a: Attachment) {
    const { data, error } = await supabase.storage.from('household-files').createSignedUrl(a.storage_path, 300)
    if (error) return showError(error)
    window.open(data.signedUrl, '_blank', 'noopener')
  }
  async function removeFile(a: Attachment) {
    if (!confirm(`Remove ${a.file_name}?`)) return
    try {
      const rm = await supabase.storage.from('household-files').remove([a.storage_path])
      if (rm.error) throw rm.error
      must(await supabase.from('attachments').delete().eq('id', a.id).select())
      qc.invalidateQueries({ queryKey: ['attachments', id] }); toast.success('File removed')
    } catch (e) { showError(e) }
  }
  async function toggleItem(i: number, done: boolean) {
    try { must(await supabase.rpc('toggle_checklist_item', { p_task: id, p_index: i, p_done: done })); qc.invalidateQueries({ queryKey: ['task', id] }) }
    catch (e) { showError(e) }
  }

  return (
    <div className="pb-8">
      <button onClick={() => nav(-1)} className="-ml-2 mb-1 flex min-h-10 items-center gap-1 rounded-lg px-2 text-sm font-semibold text-stone-600 dark:text-stone-300"><ArrowLeft className="h-4 w-4" />Back</button>

      <div className="flex items-start gap-3">
        <span className="rounded-2xl bg-brand-50 p-3 text-brand-600 dark:bg-brand-700/20"><Icon className="h-6 w-6" /></span>
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-extrabold leading-tight">{t.title}</h1>
          <div className="mt-1 flex flex-wrap gap-2"><StatusBadge status={t.status} />{t.priority !== 'normal' && <Badge tone={t.priority === 'urgent' ? 'red' : t.priority === 'high' ? 'amber' : 'stone'}>{t.priority}</Badge>}{t.recurrence && <Badge><Repeat className="h-3 w-3" />Repeats {t.recurrence.freq}</Badge>}</div>
        </div>
        {active && <button aria-label="Edit task" onClick={() => setSheet('edit')} className="rounded-full p-2.5 hover:bg-stone-200/60"><Pencil className="h-5 w-5" /></button>}
      </div>

      {/* who's responsible */}
      <Card className="mt-4">
        <div className="flex items-center gap-3">
          {assignee ? <Avatar member={assignee} size={44} /> : <span className="flex h-11 w-11 items-center justify-center rounded-full border-2 border-dashed border-amber-400 text-lg text-amber-500">?</span>}
          <div className="min-w-0 flex-1">
            <div className="muted text-xs font-semibold uppercase">Responsible</div>
            <div className="text-lg font-bold">{assignee ? (mine ? 'You' : assignee.display_name) : 'Nobody yet'}</div>
          </div>
        </div>
        {openReqs.length > 0 && (
          <div className="mt-3 space-y-2">
            {openReqs.map((r) => {
              const who = memberById(r.requested_member_id)
              return (
                <div key={r.id} className="rounded-xl bg-sky-50 p-3 text-sm dark:bg-sky-900/20">
                  <div className="flex items-center gap-2">
                    <Avatar member={who} size={22} />
                    <span className="flex-1"><b>{who?.display_name}</b> {r.kind === 'transfer' ? 'was asked to take over' : 'was asked'}{r.status === 'question' ? ' — has a question' : r.status === 'countered' ? ' — suggested another time' : ' — waiting for answer'}</span>
                    {r.requested_member_id !== me?.id && <button onClick={() => cancelReq.mutate({ p_request: r.id })} className="text-xs font-semibold text-stone-500 underline">Withdraw</button>}
                  </div>
                  {r.message && <p className="muted mt-1">“{r.message}”</p>}
                  {r.response_message && <p className="mt-1">↳ {r.response_message}</p>}
                  {r.status === 'countered' && r.suggested_due_at && (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <span>Suggested: <b>{fmtWhen(r.suggested_due_at, tz)}</b></span>
                      {r.requested_member_id !== me?.id && <Button size="sm" onClick={() => acceptCounter.mutate({ p_request: r.id })} loading={acceptCounter.isPending}>Use this time</Button>}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}

        {/* my answer */}
        {myReq && (
          <div className="mt-4 rounded-2xl bg-brand-50 p-3 dark:bg-brand-700/15">
            <div className="mb-2 font-semibold">{memberById(myReq.requested_by_member_id)?.display_name ?? 'Someone'} asked you {myReq.kind === 'transfer' ? 'to take this over' : 'to do this'}.</div>
            <div className="grid grid-cols-2 gap-2">
              <Button size="lg" onClick={() => respond.mutate({ p_request: myReq.id, p_action: 'accept' }, { onSuccess: () => toast.success('Accepted — everyone can see you’ve got it') })} loading={respond.isPending}><Check className="h-5 w-5" />Accept</Button>
              <Button size="lg" variant="secondary" onClick={() => setSheet('decline')}><X className="h-5 w-5" />Decline</Button>
              <Button variant="ghost" onClick={() => setSheet('question')}><HelpCircle className="h-4 w-4" />Ask a question</Button>
              <Button variant="ghost" onClick={() => setSheet('counter')}><Clock className="h-4 w-4" />Suggest a time</Button>
            </div>
          </div>
        )}

        {active && (
          <div className="mt-4 flex flex-wrap gap-2">
            {!t.assignee_member_id && !myReq && me?.kind === 'adult' && <Button onClick={() => claim.mutate({ p_task: id })} loading={claim.isPending}>I’ll take it</Button>}
            {!t.assignee_member_id && <Button variant="secondary" onClick={() => setSheet('ask')}>Ask someone</Button>}
            {mine && t.status === 'accepted' && <Button variant="secondary" onClick={() => start.mutate({ p_task: id })}>Start</Button>}
            {(mine || t.assignee_member_id) && <Button onClick={() => complete.mutate({ p_task: id })} loading={complete.isPending}><CheckCircle2 className="h-5 w-5" />Mark done</Button>}
            {!t.assignee_member_id && !mine && <Button variant="ghost" onClick={() => complete.mutate({ p_task: id })}>Already done</Button>}
            {t.assignee_member_id && <Button variant="secondary" onClick={() => setSheet('transfer')}>Hand over</Button>}
            {mine && <Button variant="ghost" onClick={() => confirm('Give this task back? The family will see it needs someone.') && unassign.mutate({ p_task: id })}>Give back</Button>}
            {canCancel && <Button variant="ghost" className="text-red-600" onClick={() => { const r = prompt('Cancel this task? Optional reason:'); if (r !== null) cancel.mutate({ p_task: id, p_reason: r || null }) }}>Cancel task</Button>}
          </div>
        )}
        {!active && <div className="mt-3"><Button variant="secondary" onClick={() => reopen.mutate({ p_task: id })}>Reopen</Button></div>}
      </Card>

      {/* details */}
      <Card className="mt-3 space-y-2 text-[15px]">
        <div className="flex items-center gap-2"><Clock className="h-4 w-4 text-stone-400" />{fmtWhen(t.due_at, tz)}{t.due_at && ` · ${durationLabel(t.duration_min)}`}</div>
        {t.location && <div className="flex items-center gap-2"><MapPin className="h-4 w-4 text-stone-400" /><a className="underline" target="_blank" rel="noopener" href={`https://maps.google.com/?q=${encodeURIComponent(t.location)}`}>{t.location}</a></div>}
        {(related || pet) && <div className="flex items-center gap-2"><UserRound className="h-4 w-4 text-stone-400" />For {related?.display_name ?? pet?.name}</div>}
        {t.description && <p className="whitespace-pre-line">{t.description}</p>}
        {t.notes && <p className="muted whitespace-pre-line text-sm">Note: {t.notes}</p>}
        <div className="muted text-xs">Created by {creator?.display_name ?? 'someone'} · reminders {t.reminder_minutes.length ? t.reminder_minutes.map((m) => m === 0 ? 'at start' : `${m} min before`).join(', ') : 'off'}</div>
      </Card>

      {t.checklist.length > 0 && (
        <>
          <SectionTitle>Checklist</SectionTitle>
          <Card className="space-y-1 p-2">
            {t.checklist.map((c, i) => (
              <button key={i} onClick={() => toggleItem(i, !c.done)} className="flex min-h-11 w-full items-center gap-3 rounded-xl px-2 text-left hover:bg-stone-50 dark:hover:bg-stone-800">
                <span className={clsx('flex h-6 w-6 items-center justify-center rounded-md border-2', c.done ? 'border-emerald-500 bg-emerald-500 text-white' : 'border-stone-300')}>{c.done && <Check className="h-4 w-4" />}</span>
                <span className={clsx(c.done && 'text-stone-400 line-through')}>{c.text}</span>
              </button>
            ))}
          </Card>
        </>
      )}

      <SectionTitle action={<Button size="sm" variant="ghost" onClick={() => fileRef.current?.click()} loading={uploading}><Paperclip className="h-4 w-4" />Attach</Button>}>Files</SectionTitle>
      <input ref={fileRef} type="file" hidden accept="image/*,application/pdf,text/plain" onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = '' }} />
      {(attQ.data ?? []).length === 0 ? <p className="muted px-1 text-sm">No files. Attach a permission slip, photo or PDF.</p> : (
        <div className="space-y-2">{(attQ.data ?? []).map((a) => (
          <Card key={a.id} className="flex items-center gap-3 py-3">
            <FileText className="h-5 w-5 text-stone-400" />
            <button className="min-w-0 flex-1 truncate text-left font-medium underline" onClick={() => openFile(a)}>{a.file_name}</button>
            {(a.uploaded_by_member_id === me?.id || isAdmin) && <button aria-label="Remove file" onClick={() => removeFile(a)} className="p-2 text-stone-400 hover:text-red-600"><Trash2 className="h-4 w-4" /></button>}
          </Card>
        ))}</div>
      )}

      <SectionTitle>Discussion</SectionTitle>
      <div className="space-y-2">
        {(comQ.data ?? []).map((c) => {
          const who = memberById(c.author_member_id)
          const own = c.author_member_id === me?.id
          return (
            <div key={c.id} className={clsx('flex gap-2', own && 'flex-row-reverse')}>
              <Avatar member={who} size={28} />
              <div className={clsx('max-w-[80%] rounded-2xl px-3 py-2', own ? 'bg-brand-500 text-white' : 'bg-white ring-1 ring-stone-200 dark:bg-stone-800 dark:ring-stone-700')}>
                <div className="whitespace-pre-line text-[15px]">{c.body}</div>
                <div className={clsx('mt-0.5 text-[11px]', own ? 'text-white/80' : 'muted')}>{who?.display_name} · {fmtWhen(c.created_at, tz)}</div>
              </div>
            </div>
          )
        })}
        <div className="flex gap-2 pt-1">
          <input className="input" placeholder="Write a message about this task…" value={comment} onChange={(e) => setComment(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && sendComment()} />
          <Button aria-label="Send" onClick={sendComment} disabled={!comment.trim()}><Send className="h-4 w-4" /></Button>
        </div>
      </div>

      <SectionTitle>History</SectionTitle>
      <ol className="relative ml-3 border-l-2 border-stone-200 pl-4 dark:border-stone-800">
        {(actQ.data ?? []).map((a) => {
          const who = memberById(a.actor_member_id)
          const target = a.details?.member as string | undefined
          return (
            <li key={a.id} className="mb-3">
              <span className="absolute -left-[7px] mt-1.5 h-3 w-3 rounded-full bg-stone-300 dark:bg-stone-600" />
              <div className="text-sm"><b>{who?.display_name ?? ''}</b> {ACTION_TEXT[a.action] ?? a.action}{target ? ` ${target}` : ''}
                {typeof a.details?.message === 'string' && a.details.message && <span className="muted"> — “{a.details.message as string}”</span>}</div>
              <div className="muted text-xs">{fmtWhen(a.created_at, tz)}</div>
            </li>
          )
        })}
      </ol>

      <AskSheet open={sheet === 'ask' || sheet === 'transfer'} transfer={sheet === 'transfer'} task={t} end={end} onClose={() => setSheet(null)} />
      <MessageSheet open={sheet === 'decline'} title="Decline request" placeholder="Sorry, I’m stuck at work" button="Decline" onClose={() => setSheet(null)}
        onSend={async (m) => { await respond.mutateAsync({ p_request: myReq!.id, p_action: 'decline', p_message: m || null }); toast.success('Declined — they’ve been told') }} />
      <MessageSheet open={sheet === 'question'} title="Ask a question" placeholder="Which gate should I wait at?" button="Send question" required onClose={() => setSheet(null)}
        onSend={async (m) => { await respond.mutateAsync({ p_request: myReq!.id, p_action: 'question', p_message: m }); toast.success('Question sent') }} />
      {myReq && <TimePickerSheet open={sheet === 'counter'} onClose={() => setSheet(null)} initialIso={t.due_at} title="Suggest a different time"
        onPick={async (iso, m) => { await respond.mutateAsync({ p_request: myReq.id, p_action: 'counter', p_message: m || null, p_suggested_due_at: iso }); toast.success('Suggestion sent') }} />}
      {active && <EditSheet open={sheet === 'edit'} task={t} onClose={() => setSheet(null)} />}
    </div>
  )
}

function AskSheet({ open, onClose, task, end, transfer }: { open: boolean; onClose: () => void; task: Task; end: string | null; transfer: boolean }) {
  const { me } = useHH()
  const [member, setMember] = useState<string | null>(null)
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const qc = useQueryClient()
  async function send() {
    if (!member) return
    setBusy(true)
    try {
      must(await supabase.rpc(transfer ? 'transfer_task' : 'request_task', { p_task: task.id, p_member: member, p_message: msg || null }))
      ;['tasks', 'task', 'requests', 'activity'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
      toast.success(transfer ? 'Handover requested — you stay responsible until they accept' : 'Request sent')
      setMember(null); setMsg(''); onClose()
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  return (
    <Sheet open={open} onClose={onClose} title={transfer ? 'Hand over to…' : 'Ask someone'} footer={<Button className="w-full" onClick={send} loading={busy} disabled={!member}>Send request</Button>}>
      <AvailabilityPanel from={task.due_at} to={end} excludeTask={task.id} meId={me?.id} selected={member}
        onSelect={(id) => id !== me?.id && id !== task.assignee_member_id && setMember(id)} />
      <Field label="Message (optional)"><input className="input" value={msg} onChange={(e) => setMsg(e.target.value)} /></Field>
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
  const [f, setF] = useState({ title: task.title, description: task.description ?? '', date: p.date, time: p.time, duration: task.duration_min, location: task.location ?? '', priority: task.priority, notes: task.notes ?? '' })
  const [busy, setBusy] = useState(false)
  async function save() {
    setBusy(true)
    const patch: Record<string, unknown> = {}
    if (f.title !== task.title) patch.title = f.title
    if (f.description !== (task.description ?? '')) patch.description = f.description || null
    const due = f.date && f.time ? localToIso(f.date, f.time, tz) : null
    if ((due ?? null) !== (task.due_at ? new Date(task.due_at).toISOString() : null)) patch.due_at = due
    if (f.duration !== task.duration_min) patch.duration_min = f.duration
    if (f.location !== (task.location ?? '')) patch.location = f.location || null
    if (f.priority !== task.priority) patch.priority = f.priority
    if (f.notes !== (task.notes ?? '')) patch.notes = f.notes || null
    try {
      if (Object.keys(patch).length) must(await supabase.rpc('update_task', { p_task: task.id, p_expected_version: task.version, p_patch: patch }))
      ;['task', 'tasks', 'activity', 'busy'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
      toast.success('Saved'); onClose()
    } catch (e) {
      toast.error(errorMessage(e))
      if (isConflict(e)) { qc.invalidateQueries({ queryKey: ['task', task.id] }); onClose() }
    } finally { setBusy(false) }
  }
  return (
    <Sheet open={open} onClose={onClose} title="Edit task" footer={<Button className="w-full" onClick={save} loading={busy} disabled={!f.title.trim()}>Save changes</Button>}>
      <Field label="Title"><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Date"><input type="date" className="input" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        <Field label="Time"><input type="time" className="input" value={f.time} onChange={(e) => setF({ ...f, time: e.target.value })} /></Field>
        <Field label="Duration (min)"><input type="number" min={1} max={1440} className="input" value={f.duration} onChange={(e) => setF({ ...f, duration: Number(e.target.value) || 30 })} /></Field>
        <Field label="Priority">
          <select className="input" value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value as Priority })}>
            {['low', 'normal', 'high', 'urgent'].map((x) => <option key={x}>{x}</option>)}
          </select>
        </Field>
      </div>
      <Field label="Location"><input className="input" value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} /></Field>
      <Field label="Details"><textarea className="input min-h-20" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
      <Field label="Notes"><input className="input" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      <p className="muted text-xs">If someone else saves first, you’ll be asked to reload so nobody’s changes are lost.</p>
    </Sheet>
  )
}
