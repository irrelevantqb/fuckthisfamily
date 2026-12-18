import clsx from 'clsx'
import { useQueryClient } from '@tanstack/react-query'
import { isSameDay, isToday, isYesterday } from 'date-fns'
import { format } from '../lib/dates'
import { ArrowUp, BarChart3, ChevronLeft, ImagePlus, Loader2, MessageCirclePlus, MessagesSquare, Reply, Users, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { toast } from 'sonner'
import { useHH } from '../app/household'
import { Avatar, Empty, IconButton, List, PageHeader, Sheet, Spinner } from '../components/ui'
import { supabase } from '../lib/supabase'
import { errorMessage, must } from '../lib/errors'
import { useChatExtras, useChatMessages, useChats, useChatTasks, useFocus } from '../lib/queries'
import { AskCard, DoneCard, MessageMenu, PollCard, PollSheet, ReactionChips, ReplyQuote, isEmojiOnly, names } from '../components/chat'
import { usePhotoUrl, uploadChatPhoto } from '../lib/photos'
import { fmtTime, inTz } from '../lib/time'
import type { ChatMessage, ChatOverview } from '../lib/types'
import { tr } from '../lib/i18n'

/** Total unread messages across my chats (for badges). */
export function useChatUnread() {
  const { hid } = useHH()
  return (useChats(hid).data ?? []).reduce((n, c) => n + c.unread, 0)
}

/** Open (or start) a 1-on-1 chat with someone. */
export function useOpenChat() {
  const nav = useNavigate()
  const qc = useQueryClient()
  return async (memberId: string) => {
    try {
      const id = must(await supabase.rpc('open_direct_chat', { p_member: memberId })) as string
      qc.invalidateQueries({ queryKey: ['chats'] })
      nav(`/chat/${id}`)
    } catch (e) { toast.error(errorMessage(e)) }
  }
}

/** Up to three family photos, overlapping, for the family chat. */
export function FamilyStack({ size = 48 }: { size?: number }) {
  const { members, me } = useHH()
  const people = [...members.filter((m) => m.user_id && m.id !== me?.id), ...members.filter((m) => m.id === me?.id)].slice(0, 3)
  if (people.length < 2) return <span className="flex shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg" style={{ width: size, height: size }}><Users className="h-5 w-5" /></span>
  const small = Math.round(size * 0.62)
  return (
    <span className="relative block shrink-0" style={{ width: size, height: size }} aria-hidden>
      {people.map((m, i) => (
        <span key={m.id} className="absolute flex rounded-full ring-2 ring-surface"
          style={people.length === 2
            ? { left: i ? size - small : 0, top: i ? size - small : 0 }
            : { left: [0, size - small, (size - small) / 2][i], top: [size * 0.04, size * 0.04, size - small][i] }}>
          <Avatar member={m} size={small} />
        </span>
      ))}
    </span>
  )
}

export function shortTime(iso: string, tz: string) {
  const d = inTz(iso, tz)
  if (isToday(d)) return format(d, 'h:mm a')
  if (isYesterday(d)) return tr("Yesterday")
  return format(d, 'MMM d')
}

/** One chat in a list: photo, name, last message, time and unread count (or a red dot). */
export function ChatRow({ c, dot }: { c: ChatOverview; dot?: boolean }) {
  const { tz, me, memberById, household } = useHH()
  const name = c.kind === 'family' ? household.name || tr("Family") : memberById(c.other_member_id)?.display_name ?? tr("Chat")
  let preview: string
  if (!c.last_message_at) preview = c.kind === 'family' ? tr("Say hi to everyone") : tr("No messages yet")
  else {
    const who = c.last_author_member_id === me?.id ? tr("You") : c.kind === 'family' ? memberById(c.last_author_member_id)?.display_name.split(' ')[0] : null
    const text = c.last_kind === 'done' ? tr("✅ finished {last_body}", { last_body: c.last_body }) : c.last_kind === 'ask' ? tr("asked: {last_body}", { last_body: c.last_body })
      : c.last_kind === 'help' ? tr("needs help: {last_body}", { last_body: c.last_body }) : c.last_kind === 'poll' ? `📊 ${c.last_body}` : c.last_kind === 'focus' ? `🎧 ${c.last_body}`
      : c.last_body || (c.last_has_photo ? '📷 Photo' : '')
    preview = who ? `${who} ${c.last_kind && c.last_kind !== 'text' && c.last_kind !== 'poll' ? '' : ': '}${text}`.replace(' : ', ': ') : text
  }
  const size = dot ? 40 : 48
  return (
    <Link to={`/chat/${c.thread_id}`} className={clsx('flex items-center gap-3 px-4 py-3 active:bg-soft', dot ? 'min-h-16' : 'min-h-[72px]')}>
      <span className="relative block shrink-0">
        {c.kind === 'family' ? <FamilyStack size={size} /> : <Avatar member={memberById(c.other_member_id)} size={size} />}
        {dot && c.unread > 0 && <span aria-label={tr("Unread")} className="absolute -right-0.5 -top-0.5 h-3.5 w-3.5 rounded-full bg-danger ring-2 ring-surface" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-2">
          <span className={clsx('truncate', c.unread ? 'font-semibold' : 'font-medium')}>{name}</span>
          {c.last_message_at && <span className={clsx('shrink-0 text-xs', c.unread ? 'font-semibold text-danger' : 'text-muted')}>{shortTime(c.last_message_at, tz)}</span>}
        </span>
        <span className="flex items-center justify-between gap-2">
          <span className={clsx('truncate text-sm', c.unread ? 'text-ink' : 'text-muted')}>{preview}</span>
          {!dot && c.unread > 0 && <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-danger px-1.5 text-[11px] font-bold text-white">{c.unread}</span>}
        </span>
      </span>
    </Link>
  )
}

export default function ChatListPage() {
  const { hid, me, members } = useHH()
  const chats = useChats(hid)
  const openChat = useOpenChat()
  const [picking, setPicking] = useState(false)
  const others = members.filter((m) => m.user_id && m.id !== me?.id)


  return (
    <div>
      <PageHeader title={tr("Chat")} back="/" action={others.length > 0 && <IconButton label={tr("New message")} onClick={() => setPicking(true)}><MessageCirclePlus /></IconButton>} />
      {chats.isLoading ? <Spinner /> : (chats.data ?? []).length === 0 ? (
        <div className="card"><Empty icon={<MessagesSquare />} title={tr("No chats yet")}>{tr("Family members with their own login can chat here.")}</Empty></div>
      ) : (
        <List>
          {(chats.data ?? []).map((c) => (
            <ChatRow key={c.thread_id} c={c} />
          ))}
        </List>
      )}
      {others.length === 0 && <p className="mt-4 px-1 text-sm text-muted">{tr("Invite family members (Settings → Family) to chat 1-on-1. Kids need their own login to chat.")}</p>}

      <Sheet open={picking} onClose={() => setPicking(false)} title={tr("New message")}>
        <List>
          {others.map((m) => (
            <button key={m.id} onClick={() => { setPicking(false); openChat(m.id) }} className="flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left active:bg-soft">
              <Avatar member={m} size={36} /><span className="flex-1 font-medium">{m.display_name}</span>
            </button>
          ))}
        </List>
      </Sheet>
    </div>
  )
}

export function ChatThreadPage() {
  const { threadId } = useParams()
  const { hid, tz, me, memberById, household } = useHH()
  const qc = useQueryClient()
  const nav = useNavigate()
  const chats = useChats(hid)
  const thread = chats.data?.find((c) => c.thread_id === threadId)
  const msgsQ = useChatMessages(threadId)
  const msgs = msgsQ.data ?? []
  const { reactions, votes, readers } = useChatExtras(threadId)
  const cardTasks = useChatTasks(threadId, msgs.filter((m) => m.task_id && m.kind !== 'text' && m.kind !== 'poll').map((m) => m.task_id!))
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [menuFor, setMenuFor] = useState<number | null>(null)
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null)
  const [polling, setPolling] = useState(false)
  const [viewing, setViewing] = useState<string | null>(null)
  const [typing, setTyping] = useState<Record<string, number>>({})
  const [flashId, setFlashId] = useState<number | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const bottom = useRef<HTMLDivElement>(null)
  const lastTap = useRef<{ id: number; at: number } | null>(null)
  const swipe = useRef<{ id: number; x: number; y: number; el: HTMLElement } | null>(null)
  const channel = useRef<ReturnType<typeof supabase.channel> | null>(null)
  const lastTypingSent = useRef(0)
  const lastId = msgs[msgs.length - 1]?.id

  // keep the newest message in view, and count it as read
  useLayoutEffect(() => { bottom.current?.scrollIntoView({ block: 'end' }) }, [lastId, cardTasks.isSuccess])
  useEffect(() => {
    if (!threadId || !thread) return
    if (thread.unread > 0 || lastId) {
      supabase.rpc('mark_chat_read', { p_thread: threadId }).then(() => {
        qc.invalidateQueries({ queryKey: ['chats'] }); qc.invalidateQueries({ queryKey: ['notifications'] })
      })
    }
  }, [threadId, lastId, thread?.unread]) // eslint-disable-line react-hooks/exhaustive-deps

  // "Mom is typing…": a short-lived broadcast, nothing is stored
  useEffect(() => {
    if (!threadId || !me) return
    const ch = supabase.channel(`typing:${threadId}`, { config: { broadcast: { self: false } } })
    ch.on('broadcast', { event: 'typing' }, ({ payload }) => {
      const id = (payload as { member?: string }).member
      if (id && id !== me.id) setTyping((t) => ({ ...t, [id]: Date.now() }))
    }).subscribe()
    channel.current = ch
    const tick = setInterval(() => setTyping((t) => {
      const keep = Object.fromEntries(Object.entries(t).filter(([, at]) => Date.now() - at < 4000))
      return Object.keys(keep).length === Object.keys(t).length ? t : keep
    }), 1000)
    return () => { clearInterval(tick); supabase.removeChannel(ch); channel.current = null }
  }, [threadId, me?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  // a new message from someone means they stopped typing
  useEffect(() => {
    const last = msgs[msgs.length - 1]
    if (last?.author_member_id && typing[last.author_member_id]) setTyping(({ [last.author_member_id!]: _, ...rest }) => rest)
  }, [lastId]) // eslint-disable-line react-hooks/exhaustive-deps

  const byId = useMemo(() => new Map(msgs.map((m) => [m.id, m])), [msgs])
  const focusQ = useFocus(hid, me?.id)

  if (chats.isLoading) return <Spinner />
  if (!thread) return <div className="pt-3"><IconButton label={tr("Back")} onClick={() => nav('/chat')}><ChevronLeft /></IconButton><Empty title={tr("Chat not found")}>{tr("You may not be in this chat.")}</Empty></div>

  const other = memberById(thread.other_member_id)
  const title = thread.kind === 'family' ? household.name || tr("Family") : other?.display_name ?? tr("Chat")
  const refresh = (...keys: string[]) => keys.forEach((k) => qc.invalidateQueries({ queryKey: [k, threadId] }))

  function onType(v: string) {
    setText(v)
    if (v && channel.current && me && Date.now() - lastTypingSent.current > 2500) {
      lastTypingSent.current = Date.now()
      channel.current.send({ type: 'broadcast', event: 'typing', payload: { member: me.id } })
    }
  }
  async function send(photoPath: string | null = null) {
    const body = text.trim()
    if (!body && !photoPath) return
    setSending(true)
    try {
      must(await supabase.rpc('send_message', { p_thread: threadId, p_body: photoPath ? '' : body, p_photo_path: photoPath, p_reply_to: replyTo?.id ?? null }))
      if (!photoPath) setText('')
      setReplyTo(null)
      qc.invalidateQueries({ queryKey: ['chat-messages', threadId] }); qc.invalidateQueries({ queryKey: ['chats'] })
    } catch (e) { toast.error(errorMessage(e)) } finally { setSending(false) }
  }
  async function sendPhoto(file: File | undefined) {
    if (!file || !threadId) return
    setSending(true)
    try { await send(await uploadChatPhoto(hid, threadId, file)) }
    catch (e) { toast.error(errorMessage(e)); setSending(false) }
    finally { if (fileRef.current) fileRef.current.value = '' }
  }
  async function sendPoll(q: string, opts: string[]) {
    try {
      must(await supabase.rpc('send_poll', { p_thread: threadId, p_question: q, p_options: opts }))
      qc.invalidateQueries({ queryKey: ['chat-messages', threadId] }); qc.invalidateQueries({ queryKey: ['chats'] })
    } catch (e) { toast.error(errorMessage(e)); throw e }
  }
  async function remove(m: ChatMessage) {
    try {
      must(await supabase.rpc('delete_message', { p_message: m.id }))
      if (m.photo_path) await supabase.storage.from('chat-photos').remove([m.photo_path])
      setMenuFor(null); qc.invalidateQueries({ queryKey: ['chat-messages', threadId] }); qc.invalidateQueries({ queryKey: ['chats'] })
    } catch (e) { toast.error(errorMessage(e)) }
  }
  async function react(m: ChatMessage, emoji: string | null) {
    setMenuFor(null)
    try { must(await supabase.rpc('react_message', { p_message: m.id, p_emoji: emoji })); refresh('chat-reactions') }
    catch (e) { toast.error(errorMessage(e)) }
  }
  async function vote(m: ChatMessage, option: number | null) {
    try { must(await supabase.rpc('vote_poll', { p_message: m.id, p_option: option })); refresh('chat-votes') }
    catch (e) { toast.error(errorMessage(e)) }
  }
  function startReply(m: ChatMessage) { setReplyTo(m); setMenuFor(null); inputRef.current?.focus() }
  function jumpTo(id: number) {
    document.getElementById(`msg-${id}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    setFlashId(id); setTimeout(() => setFlashId(null), 1300)
  }
  function tap(m: ChatMessage) {
    const now = Date.now()
    if (lastTap.current?.id === m.id && now - lastTap.current.at < 320 && !m.deleted_at) {
      lastTap.current = null
      react(m, reactions.find((r) => r.message_id === m.id && r.member_id === me?.id)?.emoji === '❤️' ? null : '❤️')
      return
    }
    lastTap.current = { id: m.id, at: now }
    if (m.photo_path && menuFor !== m.id) setViewing(m.photo_path)
    else if (!m.deleted_at) setMenuFor(menuFor === m.id ? null : m.id)
  }
  // swipe a message to the right to reply
  const touch = (m: ChatMessage) => ({
    onTouchStart: (e: React.TouchEvent<HTMLDivElement>) => { swipe.current = { id: m.id, x: e.touches[0].clientX, y: e.touches[0].clientY, el: e.currentTarget } },
    onTouchMove: (e: React.TouchEvent) => {
      const s = swipe.current
      if (!s || s.id !== m.id) return
      const dx = e.touches[0].clientX - s.x, dy = Math.abs(e.touches[0].clientY - s.y)
      if (dy > 30) { s.el.style.transform = ''; swipe.current = null; return }
      s.el.style.transform = `translateX(${Math.max(0, Math.min(dx, 72))}px)`
    },
    onTouchEnd: (e: React.TouchEvent) => {
      const s = swipe.current
      swipe.current = null
      if (!s) return
      const dx = e.changedTouches[0].clientX - s.x
      s.el.style.transition = 'transform .2s'; s.el.style.transform = ''
      setTimeout(() => { s.el.style.transition = '' }, 200)
      if (dx > 56 && !m.deleted_at) { navigator.vibrate?.(10); startReply(m) }
    },
  })

  const myLast = [...msgs].reverse().find((m) => m.author_member_id === me?.id && (m.kind === 'text' || m.kind === 'poll') && !m.deleted_at)
  const seenBy = myLast ? readers.filter((r) => r.member_id !== me?.id && r.last_read_at >= myLast.created_at).map((r) => memberById(r.member_id)) : []
  const otherFocus = focusQ.data?.open.find((f) => f.member_id === other?.id)
  const typingNow = Object.keys(typing).map((id) => memberById(id)).filter(Boolean)

  return (
    <div className="pb-28" onClick={(e) => { if (menuFor && !(e.target as HTMLElement).closest('[data-msg]')) setMenuFor(null) }}>
      <div className="safe-top sticky top-0 z-30 -mx-5 flex items-center gap-3 bg-canvas/80 px-5 pb-3 pt-3 backdrop-blur-xl">
        <IconButton label={tr("Back")} onClick={() => nav('/chat')}><ChevronLeft /></IconButton>
        {thread.kind === 'family' ? <FamilyStack size={40} /> : <Avatar member={other} size={40} />}
        <div className="min-w-0">
          <div className="truncate text-[17px] font-semibold">{title}</div>
          <div className="truncate text-xs text-muted">
            {typingNow.length ? <span className="font-medium text-ink">{names(typingNow)} {typingNow.length > 1 ? 'are' : 'is'} {tr("typing…")}</span>
              : thread.kind === 'family' ? tr("Everyone in the family")
              : otherFocus ? <span className="font-medium text-accent">{tr("Focusing")}{otherFocus.planned_end && !otherFocus.paused_at ? tr(" until {tz}", { tz: fmtTime(otherFocus.planned_end, tz) }) : ''}</span>
              : tr("Just the two of you")}
          </div>
        </div>
      </div>

      {msgsQ.isLoading ? <Spinner /> : msgs.length === 0 ? (
        <Empty icon={<MessagesSquare />} title={tr("No messages yet")}>{thread.kind === 'family' ? tr("Everyone with a login will see what you write here. Asks and finished tasks show up here too.") : tr("Only you and {other} can see this.", { other: other?.display_name ?? 'them' })}</Empty>
      ) : (
        <div className="space-y-1 pt-2">
          {msgs.map((m, i) => {
            const prev = msgs[i - 1]
            const mine = m.author_member_id === me?.id
            const newDay = !prev || !isSameDay(inTz(prev.created_at, tz), inTz(m.created_at, tz))
            if (m.kind === 'focus') {
              return (
                <div key={m.id} id={`msg-${m.id}`}>
                  {newDay && <p className="py-3 text-center text-xs font-medium text-muted">{dayLabel(m.created_at, tz)}</p>}
                  <p className="mx-auto my-2 w-fit max-w-[85%] rounded-full bg-soft px-3.5 py-1.5 text-center text-xs text-muted" data-testid="focus-note">🎧 {m.body}</p>
                </div>
              )
            }
            const card = m.kind === 'ask' || m.kind === 'help' || m.kind === 'done'
            if (card) {
              return (
                <div key={m.id} id={`msg-${m.id}`} className={clsx(flashId === m.id && 'flash')}>
                  {newDay && <p className="py-3 text-center text-xs font-medium text-muted">{dayLabel(m.created_at, tz)}</p>}
                  <div className="my-2">
                    {m.kind === 'done' ? <DoneCard m={m} task={cardTasks.data?.tasks.find((t) => t.id === m.task_id)} /> : <AskCard m={m} data={cardTasks.data} onChange={() => qc.invalidateQueries({ queryKey: ['chat-tasks', threadId] })} />}
                  </div>
                </div>
              )
            }
            const prevCard = prev && (prev.kind === 'ask' || prev.kind === 'help' || prev.kind === 'done')
            const groupStart = !mine && (newDay || prevCard || prev?.author_member_id !== m.author_member_id)
            const showAuthor = groupStart && thread.kind === 'family'
            const author = memberById(m.author_member_id)
            const mr = reactions.filter((r) => r.message_id === m.id)
            const big = !m.deleted_at && !m.photo_path && m.kind === 'text' && isEmojiOnly(m.body)
            return (
              <div key={m.id} id={`msg-${m.id}`}>
                {newDay && <p className="py-3 text-center text-xs font-medium text-muted">{dayLabel(m.created_at, tz)}</p>}
                <div className={clsx('flex gap-2', showAuthor ? 'items-start' : 'items-end', mine ? 'justify-end' : 'justify-start', groupStart && 'mt-2', mr.length && 'mb-2')}>
                  {!mine && (groupStart ? <span className={clsx(showAuthor && 'mt-5')}><Avatar member={author} size={28} /></span> : <span className="w-7 shrink-0" />)}
                  <div data-msg className={clsx(m.kind === 'poll' ? 'w-[82%]' : 'max-w-[78%]', mine && 'flex flex-col items-end')} {...touch(m)}>
                    {showAuthor && <p className="mb-0.5 ml-3 text-xs text-muted">{author?.display_name ?? tr("Someone")}</p>}
                    {m.reply_to_id && !m.deleted_at && <ReplyQuote msg={byId.get(m.reply_to_id)} mine={mine} onJump={() => jumpTo(m.reply_to_id!)} />}
                    {m.kind === 'poll' && !m.deleted_at ? (
                      <div className={clsx('w-full', flashId === m.id && 'flash')} onDoubleClick={() => setMenuFor(m.id)}>
                        <PollCard m={m} votes={votes.filter((v) => v.message_id === m.id)} onVote={(o) => vote(m, o)} />
                        <button type="button" className="mt-1 px-2 text-xs text-muted" onClick={() => setMenuFor(menuFor === m.id ? null : m.id)}>{tr("React or reply")}</button>
                      </div>
                    ) : (
                      <button type="button" onClick={() => tap(m)} aria-label={m.deleted_at ? tr("Message deleted") : undefined}
                        className={clsx('block select-none text-left leading-snug transition active:scale-[.97]', flashId === m.id && 'flash',
                          big ? 'px-1 text-[44px] leading-tight' : 'text-[15px]',
                          !big && (m.photo_path ? 'overflow-hidden rounded-[20px]' : 'rounded-[20px] px-3.5 py-2'),
                          !big && (m.deleted_at ? 'italic text-muted ring-1 ring-line' : mine ? (m.photo_path ? '' : 'bg-accent text-accent-fg') : (m.photo_path ? '' : 'glass')))}>
                        {m.deleted_at ? tr("Message deleted") : m.photo_path ? <ChatPhoto path={m.photo_path} /> : <span className="whitespace-pre-wrap break-words">{m.body}</span>}
                      </button>
                    )}
                    <ReactionChips list={mr} meId={me?.id} mine={mine} onToggle={(e) => react(m, e)} />
                    {menuFor === m.id && (
                      <MessageMenu mine={mine} myEmoji={mr.find((r) => r.member_id === me?.id)?.emoji}
                        onReact={(e) => react(m, e)} onReply={() => startReply(m)} onDelete={() => remove(m)}
                        canDelete={mine && !m.deleted_at} time={format(inTz(m.created_at, tz), 'h:mm a')} />
                    )}
                    {myLast?.id === m.id && seenBy.length > 0 && (
                      <p className="mt-1 px-1 text-[11px] text-muted">{thread.kind === 'direct' ? tr("Seen") : tr("Seen by {seenBy}", { seenBy: names(seenBy) })}</p>
                    )}
                  </div>
                </div>
              </div>
            )
          })}
          {typingNow.length > 0 && (
            <div className="flex items-end gap-2 pt-1" aria-live="polite">
              <Avatar member={typingNow[0]} size={28} />
              <span className="glass flex h-9 items-center gap-1 rounded-[20px] px-3.5" aria-label={tr("{typingNow} typing", { typingNow: names(typingNow) })}>
                {[0, 1, 2].map((d) => <span key={d} className="typing-dot h-1.5 w-1.5 rounded-full bg-muted" style={{ animationDelay: `${d * 0.15}s` }} />)}
              </span>
            </div>
          )}
        </div>
      )}
      <div ref={bottom} />
      {viewing && <PhotoViewer path={viewing} onClose={() => setViewing(null)} />}
      <PollSheet open={polling} onClose={() => setPolling(false)} onSend={sendPoll} />

      {/* composer */}
      <div className="safe-bottom fixed inset-x-0 bottom-0 z-40 bg-canvas/85 px-4 pb-3 pt-2 backdrop-blur-xl">
        {replyTo && (
          <div className="pop-in mx-auto mb-2 flex max-w-md items-center gap-2 rounded-2xl bg-soft px-3 py-2 text-sm">
            <Reply className="h-4 w-4 shrink-0 text-muted" />
            <span className="min-w-0 flex-1 truncate"><span className="font-semibold">{tr("Replying to")} {replyTo.author_member_id === me?.id ? 'yourself' : memberById(replyTo.author_member_id)?.display_name.split(' ')[0]}</span>
              <span className="text-muted"> · {replyTo.photo_path ? '📷 Photo' : replyTo.kind === 'poll' ? `📊 ${replyTo.body}` : replyTo.body}</span></span>
            <button type="button" aria-label={tr("Cancel reply")} onClick={() => setReplyTo(null)} className="flex h-7 w-7 items-center justify-center rounded-full"><X className="h-4 w-4" /></button>
          </div>
        )}
        <form className="mx-auto flex max-w-md items-end gap-2" onSubmit={(e) => { e.preventDefault(); send() }}>
          <button type="button" aria-label={tr("Send a photo")} disabled={sending} onClick={() => fileRef.current?.click()}
            className="glass flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-ink transition active:scale-90"><ImagePlus className="h-5 w-5" /></button>
          <button type="button" aria-label={tr("New poll")} disabled={sending} onClick={() => setPolling(true)}
            className="glass flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-ink transition active:scale-90"><BarChart3 className="h-5 w-5" /></button>
          <textarea ref={inputRef} rows={1} value={text} onChange={(e) => onType(e.target.value)} placeholder={tr("Message")} maxLength={4000} aria-label={tr("Message")}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !('ontouchstart' in window)) { e.preventDefault(); send() } }}
            className="input max-h-32 min-h-11 flex-1 resize-none !rounded-[22px] !py-2.5" style={{ fieldSizing: 'content' } as React.CSSProperties} />
          <button type="submit" aria-label={tr("Send")} disabled={sending || !text.trim()}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg transition active:scale-90 disabled:opacity-30">
            {sending ? <Loader2 className="h-5 w-5 animate-spin" /> : <ArrowUp className="h-5 w-5" strokeWidth={2.5} />}
          </button>
          <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => sendPhoto(e.target.files?.[0])} />
        </form>
      </div>
    </div>
  )
}

function dayLabel(iso: string, tz: string) {
  const d = inTz(iso, tz)
  if (isToday(d)) return tr("Today")
  if (isYesterday(d)) return tr("Yesterday")
  return format(d, 'EEEE, MMM d')
}

function ChatPhoto({ path }: { path: string }) {
  const url = usePhotoUrl('chat-photos', path)
  if (!url) return <span className="flex h-48 w-56 items-center justify-center bg-soft"><Loader2 className="h-5 w-5 animate-spin text-muted" /></span>
  return <img src={url} alt={tr("Photo")} className="block max-h-80 w-auto max-w-full object-cover" />
}

function PhotoViewer({ path, onClose }: { path: string; onClose: () => void }) {
  const url = usePhotoUrl('chat-photos', path)
  return (
    <div className="fade-in fixed inset-0 z-[60] flex items-center justify-center bg-black/90" role="dialog" aria-label={tr("Photo")} onClick={onClose}>
      {url && <img src={url} alt={tr("Photo")} className="max-h-full max-w-full object-contain" />}
      <button className="safe-top absolute right-4 top-4 rounded-full bg-white/15 px-4 py-2 text-sm font-semibold text-white">{tr("Close")}</button>
    </div>
  )
}
