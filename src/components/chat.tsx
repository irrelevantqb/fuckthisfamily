import clsx from 'clsx'
import { BarChart3, Check, CheckCircle2, HandHeart, Plus, Reply, Trash2, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { useHH } from '../app/household'
import { supabase } from '../lib/supabase'
import { errorMessage, must } from '../lib/errors'
import { fmtWhen } from '../lib/time'
import type { ChatMessage, ChatPollVote, ChatReaction, Member, Task, TaskRequest } from '../lib/types'
import { Avatar, Button, Sheet } from './ui'
import { tr } from '../lib/i18n'

export const REACTIONS = ['❤️', '😂', '👍', '😮', '😢', '🙏'] as const

/** 1–3 emoji and nothing else: shown big, without a bubble. */
export function isEmojiOnly(s: string) {
  const t = s.replace(/\s/g, '')
  if (!t || /[0-9#*]/.test(t)) return false
  if (!/^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|‍|️)+$/u.test(t)) return false
  const count = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(t)].length
  return count <= 3
}

export function names(list: (Member | undefined)[], meId?: string) {
  const n = list.filter(Boolean).map((m) => (m!.id === meId ? 'you' : m!.display_name.split(' ')[0]))
  if (n.length <= 2) return n.join(' and ')
  return tr("{v} and {v2}", { v: n.slice(0, -1).join(', '), v2: n[n.length - 1] })
}

/** The row of emoji shown when you hold a message, plus Reply / Delete. */
export function MessageMenu({ mine, myEmoji, onReact, onReply, onDelete, canDelete, time }: {
  mine: boolean; myEmoji?: string; onReact: (e: string | null) => void; onReply: () => void; onDelete: () => void; canDelete: boolean; time: string
}) {
  return (
    <div className={clsx('pop-in mt-1 flex flex-col gap-1.5', mine ? 'items-end' : 'items-start')}>
      <div className="glass flex gap-0.5 rounded-full p-1 shadow-lg" role="group" aria-label={tr("React")}>
        {REACTIONS.map((e) => (
          <button key={e} type="button" aria-label={tr("React {e}", { e: e })} onClick={() => onReact(myEmoji === e ? null : e)}
            className={clsx('flex h-10 w-10 items-center justify-center rounded-full text-[22px] transition active:scale-125', myEmoji === e && 'bg-soft ring-1 ring-line')}>{e}</button>
        ))}
      </div>
      <div className="flex items-center gap-3 px-2 text-xs text-muted">
        {time}
        <button type="button" className="inline-flex items-center gap-1 font-semibold text-ink" onClick={onReply}><Reply className="h-3.5 w-3.5" />{tr("Reply")}</button>
        {canDelete && <button type="button" className="inline-flex items-center gap-1 font-semibold text-danger" onClick={onDelete}><Trash2 className="h-3.5 w-3.5" />{tr("Delete")}</button>}
      </div>
    </div>
  )
}

/** Reaction counts under a bubble. Tap to see who. */
export function ReactionChips({ list, meId, mine, onToggle }: { list: ChatReaction[]; meId?: string; mine: boolean; onToggle: (e: string | null) => void }) {
  const { memberById } = useHH()
  const [who, setWho] = useState(false)
  if (!list.length) return null
  const groups = REACTIONS.map((e) => ({ e, people: list.filter((r) => r.emoji === e) })).filter((g) => g.people.length)
  const mineR = list.find((r) => r.member_id === meId)
  return (
    <div className={clsx('-mt-1.5 flex flex-col', mine ? 'items-end' : 'items-start')}>
      <div className="flex gap-1">
        {groups.map((g) => (
          <button key={g.e} type="button" onClick={() => setWho(!who)} onDoubleClick={() => onToggle(mineR?.emoji === g.e ? null : g.e)}
            aria-label={`${g.e} ${g.people.length}`}
            className={clsx('pop-in flex h-6 items-center gap-0.5 rounded-full px-1.5 text-[13px] shadow-sm ring-1',
              mineR?.emoji === g.e ? 'bg-accent text-accent-fg ring-accent' : 'bg-surface-solid ring-line')}>
            {g.e}{g.people.length > 1 && <span className="text-[11px] font-semibold">{g.people.length}</span>}
          </button>
        ))}
      </div>
      {who && <p className="mt-1 px-1 text-xs text-muted">{groups.map((g) => `${g.e} ${names(g.people.map((p) => memberById(p.member_id)), meId)}`).join(' · ')}</p>}
    </div>
  )
}

/** The quoted message shown above a reply. */
export function ReplyQuote({ msg, mine, onJump }: { msg: ChatMessage | undefined; mine: boolean; onJump: () => void }) {
  const { memberById } = useHH()
  if (!msg) return null
  const who = memberById(msg.author_member_id)?.display_name.split(' ')[0] ?? tr("Someone")
  const text = msg.deleted_at ? tr("Message deleted") : msg.photo_path ? '📷 Photo' : msg.kind === 'poll' ? `📊 ${msg.body}` : msg.body
  return (
    <button type="button" onClick={onJump}
      className={clsx('mb-0.5 block max-w-full truncate rounded-2xl border-l-[3px] px-3 py-1.5 text-left text-[13px]',
        mine ? 'border-accent/40 bg-soft text-muted' : 'border-line-strong bg-soft text-muted')}>
      <span className="font-semibold text-ink">{who}</span> {text}
    </button>
  )
}

const seenConfetti = () => new Set<string>(JSON.parse(localStorage.getItem('homebase.confetti') || '[]'))
function Confetti({ id, createdAt }: { id: number; createdAt: string }) {
  const [show] = useState(() => {
    const seen = seenConfetti()
    const fresh = Date.now() - new Date(createdAt).getTime() < 15 * 60000
    if (!fresh || seen.has(String(id))) return false
    seen.add(String(id))
    localStorage.setItem('homebase.confetti', JSON.stringify([...seen].slice(-100)))
    return true
  })
  const bits = useMemo(() => Array.from({ length: 22 }, (_, i) => ({
    left: 8 + Math.random() * 84, dx: (Math.random() - 0.5) * 120, rot: (Math.random() - 0.5) * 720,
    delay: Math.random() * 0.25, color: ['#F59E0B', '#EF4444', '#10B981', '#3B82F6', '#A855F7', '#EC4899'][i % 6],
  })), [])
  if (!show) return null
  return (
    <span aria-hidden className="pointer-events-none absolute inset-0 overflow-visible">
      {bits.map((b, i) => (
        <span key={i} className="confetti-bit" style={{ left: `${b.left}%`, background: b.color, animationDelay: `${b.delay}s`, '--dx': `${b.dx}px`, '--rot': `${b.rot}deg` } as React.CSSProperties} />
      ))}
    </span>
  )
}

type CardData = { tasks: Task[]; requests: TaskRequest[] } | undefined

/** "Mom asked Dad: Pick up Khang · Tue 3 PM", with a live status and Accept / Decline for the person asked. */
export function AskCard({ m, data, onChange }: { m: ChatMessage; data: CardData; onChange: () => void }) {
  const { tz, me, memberById } = useHH()
  const [busy, setBusy] = useState(false)
  const task = data?.tasks.find((t) => t.id === m.task_id)
  const at = new Date(m.created_at).getTime()
  const batch = (data?.requests ?? []).filter((r) => r.task_id === m.task_id && Math.abs(new Date(r.created_at).getTime() - at) < 5000)
  const author = memberById(m.author_member_id)
  const myReq = batch.find((r) => r.requested_member_id === me?.id && ['pending', 'question', 'countered'].includes(r.status))
  const gone = !task || task.deleted_at
  const assignee = memberById(task?.assignee_member_id)

  let chip: { label: string; tone: string }
  if (gone) chip = { label: tr("Deleted"), tone: 'bg-soft text-muted' }
  else if (task.status === 'completed') chip = { label: tr("Done 🎉"), tone: 'bg-ok/15 text-ok' }
  else if (task.status === 'cancelled') chip = { label: task.skipped_break_id ? tr("Skipped") : tr("Cancelled"), tone: 'bg-soft text-muted' }
  else if (assignee && ['accepted', 'in_progress', 'overdue'].includes(task.status)) chip = { label: `${assignee.id === me?.id ? tr("You have") : assignee.display_name.split(' ')[0] + ' has'} it ✓`, tone: 'bg-ok/15 text-ok' }
  else if (batch.some((r) => ['pending', 'question', 'countered'].includes(r.status))) chip = { label: tr("Waiting"), tone: 'bg-warn/15 text-warn' }
  else if (batch.length && batch.every((r) => r.status === 'declined')) chip = { label: tr("Declined"), tone: 'bg-danger/10 text-danger' }
  else chip = { label: tr("Open"), tone: 'bg-soft text-muted' }

  async function respond(action: 'accept' | 'decline') {
    if (!myReq) return
    setBusy(true)
    try { must(await supabase.rpc('respond_task_request', { p_request: myReq.id, p_action: action })); toast.success(action === 'accept' ? tr("Accepted — it’s yours") : tr("Declined")); onChange() }
    catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }

  const asked = batch.map((r) => memberById(r.requested_member_id))
  return (
    <div className="card w-full !p-4">
      <p className="text-xs font-medium text-muted">
        {m.kind === 'help'
          ? <>{author?.id === me?.id ? tr("You") : author?.display_name.split(' ')[0] ?? tr("Someone")} {tr("could use a hand")}</>
          : <>{author?.id === me?.id ? tr("You") : author?.display_name.split(' ')[0] ?? tr("Someone")} {tr("asked")} {asked.length ? names(asked, me?.id) : tr("for help")}</>}
      </p>
      <Link to={gone ? '#' : `/tasks/${m.task_id}`} className="mt-1.5 flex items-start gap-3">
        <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-soft">{m.kind === 'help' ? <HandHeart className="h-4.5 w-4.5" /> : <CheckCircle2 className="h-4.5 w-4.5" />}</span>
        <span className="min-w-0 flex-1">
          <span className={clsx('block font-semibold leading-snug', gone && 'line-through opacity-60')}>{task?.title ?? m.body}</span>
          {task?.due_at && <span className="block text-sm text-muted">{fmtWhen(task.due_at, tz)}</span>}
        </span>
        <span className={clsx('shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold', chip.tone)}>{chip.label}</span>
      </Link>
      {myReq && !gone && (
        <div className="mt-3 grid grid-cols-2 gap-2">
          <Button variant="secondary" onClick={() => respond('decline')} disabled={busy}>{tr("Decline")}</Button>
          <Button onClick={() => respond('accept')} loading={busy}><Check className="h-4 w-4" />{tr("Accept")}</Button>
        </div>
      )}
      {m.kind === 'help' && !gone && task.help_wanted && task.assignee_member_id !== me?.id && me?.user_id && (
        <Link to={`/tasks/${m.task_id}`} className="mt-3 block"><Button variant="secondary" className="w-full"><HandHeart className="h-4 w-4" />{tr("I’ll cover it")}</Button></Link>
      )}
    </div>
  )
}

/** "Thuy finished Take NM to school ✅" with a confetti burst the first time. */
export function DoneCard({ m, task }: { m: ChatMessage; task?: Task }) {
  const { me, memberById } = useHH()
  const who = memberById(m.author_member_id)
  const forWho = task?.assignee_member_id && task.assignee_member_id !== m.author_member_id ? memberById(task.assignee_member_id) : undefined
  return (
    <div className="relative mx-auto flex max-w-[88%] items-center gap-2.5 rounded-full bg-ok/10 px-3 py-2 text-sm ring-1 ring-ok/20">
      <Confetti id={m.id} createdAt={m.created_at} />
      <Avatar member={who} size={24} />
      <Link to={m.task_id ? `/tasks/${m.task_id}` : '#'} className="min-w-0 flex-1 truncate">
        <span className="font-semibold">{who?.id === me?.id ? tr("You") : who?.display_name.split(' ')[0] ?? tr("Someone")}</span> {forWho ? tr("checked off") : 'finished'} <span className="font-semibold">{m.body}</span>{forWho && <> {tr("for")} {forWho.id === me?.id ? 'you' : forWho.display_name.split(' ')[0]}</>}
      </Link>
      <span aria-hidden>✅</span>
    </div>
  )
}

export function PollCard({ m, votes, onVote }: { m: ChatMessage; votes: ChatPollVote[]; onVote: (i: number | null) => void }) {
  const { me, memberById } = useHH()
  const mine = votes.find((v) => v.member_id === me?.id)
  const total = votes.length
  if (!m.poll) return null
  return (
    <div className="card w-full !p-4">
      <p className="flex items-center gap-1.5 text-xs font-medium text-muted"><BarChart3 className="h-3.5 w-3.5" />{tr("Poll ·")} {total} {tr("vote")}{total === 1 ? '' : 's'}</p>
      <p className="mt-1 font-semibold leading-snug">{m.poll.question}</p>
      <div className="mt-3 space-y-2">
        {m.poll.options.map((o, i) => {
          const vs = votes.filter((v) => v.option === i)
          const pct = total ? Math.round((vs.length / total) * 100) : 0
          const picked = mine?.option === i
          return (
            <button key={i} type="button" onClick={() => onVote(picked ? null : i)} aria-pressed={picked}
              className={clsx('relative flex min-h-11 w-full items-center gap-2 overflow-hidden rounded-2xl px-3 text-left ring-1 transition active:scale-[.98]', picked ? 'ring-2 ring-accent' : 'ring-line')}>
              <span className="absolute inset-y-0 left-0 bg-soft transition-[width] duration-500" style={{ width: `${pct}%` }} />
              <span className="relative flex h-5 w-5 shrink-0 items-center justify-center rounded-full ring-1 ring-line-strong">{picked && <Check className="h-3.5 w-3.5" strokeWidth={3} />}</span>
              <span className="relative min-w-0 flex-1 truncate text-[15px]">{o}</span>
              <span className="relative flex -space-x-1.5">{vs.slice(0, 3).map((v) => <Avatar key={v.member_id} member={memberById(v.member_id)} size={20} ring />)}</span>
              {total > 0 && <span className="relative w-9 text-right text-xs font-semibold tabular-nums text-muted">{pct}%</span>}
            </button>
          )
        })}
      </div>
    </div>
  )
}

export function PollSheet({ open, onClose, onSend }: { open: boolean; onClose: () => void; onSend: (q: string, opts: string[]) => Promise<void> }) {
  const [q, setQ] = useState('')
  const [opts, setOpts] = useState(['', ''])
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (open) { setQ(''); setOpts(['', '']) } }, [open])
  const ready = q.trim() && opts.filter((o) => o.trim()).length >= 2
  return (
    <Sheet open={open} onClose={onClose} title={tr("New poll")}
      footer={<Button size="lg" className="w-full" disabled={!ready} loading={busy} onClick={async () => { setBusy(true); try { await onSend(q, opts) ; onClose() } finally { setBusy(false) } }}>{tr("Send poll")}</Button>}>
      <label className="label" htmlFor="poll-q">{tr("Question")}</label>
      <input id="poll-q" className="input" value={q} maxLength={200} onChange={(e) => setQ(e.target.value)} placeholder={tr("Pho or pizza tonight?")} />
      <p className="label mt-4">{tr("Choices")}</p>
      <div className="space-y-2">
        {opts.map((o, i) => (
          <div key={i} className="flex items-center gap-2">
            <input aria-label={tr("Choice {v}", { v: i + 1 })} className="input" value={o} maxLength={80} placeholder={tr("Choice {v}", { v: i + 1 })}
              onChange={(e) => setOpts(opts.map((x, j) => (j === i ? e.target.value : x)))} />
            {opts.length > 2 && <button type="button" aria-label={tr("Remove choice")} onClick={() => setOpts(opts.filter((_, j) => j !== i))} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-muted"><X className="h-4 w-4" /></button>}
          </div>
        ))}
      </div>
      {opts.length < 6 && <button type="button" onClick={() => setOpts([...opts, ''])} className="mt-3 inline-flex items-center gap-1.5 px-2 text-sm font-semibold"><Plus className="h-4 w-4" />{tr("Add a choice")}</button>}
    </Sheet>
  )
}
