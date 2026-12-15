import clsx from 'clsx'
import { useQueryClient } from '@tanstack/react-query'
import { format, isSameDay, isToday, isYesterday } from 'date-fns'
import { ArrowUp, ChevronLeft, ImagePlus, Loader2, MessageCirclePlus, MessagesSquare, Trash2, Users } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { toast } from 'sonner'
import { useHH } from '../app/household'
import { Avatar, Empty, IconButton, List, PageHeader, Sheet, Spinner } from '../components/ui'
import { supabase } from '../lib/supabase'
import { errorMessage, must } from '../lib/errors'
import { useChatMessages, useChats } from '../lib/queries'
import { usePhotoUrl, uploadChatPhoto } from '../lib/photos'
import { inTz } from '../lib/time'
import type { ChatMessage, ChatOverview } from '../lib/types'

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
  if (isYesterday(d)) return 'Yesterday'
  return format(d, 'MMM d')
}

/** One chat in a list: photo, name, last message, time and unread count (or a red dot). */
export function ChatRow({ c, dot }: { c: ChatOverview; dot?: boolean }) {
  const { tz, me, memberById, household } = useHH()
  const name = c.kind === 'family' ? household.name || 'Family' : memberById(c.other_member_id)?.display_name ?? 'Chat'
  let preview: string
  if (!c.last_message_at) preview = c.kind === 'family' ? 'Say hi to everyone' : 'No messages yet'
  else {
    const who = c.last_author_member_id === me?.id ? 'You' : c.kind === 'family' ? memberById(c.last_author_member_id)?.display_name.split(' ')[0] : null
    const text = c.last_body || (c.last_has_photo ? '📷 Photo' : '')
    preview = who ? `${who}: ${text}` : text
  }
  const size = dot ? 40 : 48
  return (
    <Link to={`/chat/${c.thread_id}`} className={clsx('flex items-center gap-3 px-4 py-3 active:bg-soft', dot ? 'min-h-16' : 'min-h-[72px]')}>
      <span className="relative block shrink-0">
        {c.kind === 'family' ? <FamilyStack size={size} /> : <Avatar member={memberById(c.other_member_id)} size={size} />}
        {dot && c.unread > 0 && <span aria-label="Unread" className="absolute -right-0.5 -top-0.5 h-3.5 w-3.5 rounded-full bg-danger ring-2 ring-surface" />}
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
      <PageHeader title="Chat" back="/" action={others.length > 0 && <IconButton label="New message" onClick={() => setPicking(true)}><MessageCirclePlus /></IconButton>} />
      {chats.isLoading ? <Spinner /> : (chats.data ?? []).length === 0 ? (
        <div className="card"><Empty icon={<MessagesSquare />} title="No chats yet">Family members with their own login can chat here.</Empty></div>
      ) : (
        <List>
          {(chats.data ?? []).map((c) => (
            <ChatRow key={c.thread_id} c={c} />
          ))}
        </List>
      )}
      {others.length === 0 && <p className="mt-4 px-1 text-sm text-muted">Invite family members (Settings → Family) to chat 1-on-1. Kids need their own login to chat.</p>}

      <Sheet open={picking} onClose={() => setPicking(false)} title="New message">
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
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [selected, setSelected] = useState<number | null>(null)
  const [viewing, setViewing] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const bottom = useRef<HTMLDivElement>(null)
  const lastId = msgs[msgs.length - 1]?.id

  // keep the newest message in view, and count it as read
  useLayoutEffect(() => { bottom.current?.scrollIntoView({ block: 'end' }) }, [lastId])
  useEffect(() => {
    if (!threadId || !thread) return
    if (thread.unread > 0 || lastId) {
      supabase.rpc('mark_chat_read', { p_thread: threadId }).then(() => {
        qc.invalidateQueries({ queryKey: ['chats'] }); qc.invalidateQueries({ queryKey: ['notifications'] })
      })
    }
  }, [threadId, lastId, thread?.unread]) // eslint-disable-line react-hooks/exhaustive-deps

  if (chats.isLoading) return <Spinner />
  if (!thread) return <div className="pt-3"><IconButton label="Back" onClick={() => nav('/chat')}><ChevronLeft /></IconButton><Empty title="Chat not found">You may not be in this chat.</Empty></div>

  const other = memberById(thread.other_member_id)
  const title = thread.kind === 'family' ? household.name || 'Family' : other?.display_name ?? 'Chat'

  async function send(photoPath: string | null = null) {
    const body = text.trim()
    if (!body && !photoPath) return
    setSending(true)
    try {
      must(await supabase.rpc('send_message', { p_thread: threadId, p_body: photoPath ? '' : body, p_photo_path: photoPath }))
      if (!photoPath) setText('')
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
  async function remove(m: ChatMessage) {
    try {
      must(await supabase.rpc('delete_message', { p_message: m.id }))
      if (m.photo_path) await supabase.storage.from('chat-photos').remove([m.photo_path])
      setSelected(null); qc.invalidateQueries({ queryKey: ['chat-messages', threadId] }); qc.invalidateQueries({ queryKey: ['chats'] })
    } catch (e) { toast.error(errorMessage(e)) }
  }

  return (
    <div className="pb-24">
      <div className="safe-top sticky top-0 z-30 -mx-5 flex items-center gap-3 bg-canvas/80 px-5 pb-3 pt-3 backdrop-blur-xl">
        <IconButton label="Back" onClick={() => nav('/chat')}><ChevronLeft /></IconButton>
        {thread.kind === 'family'
          ? <FamilyStack size={40} />
          : <Avatar member={other} size={40} />}
        <div className="min-w-0">
          <div className="truncate text-[17px] font-semibold">{title}</div>
          <div className="text-xs text-muted">{thread.kind === 'family' ? 'Everyone in the family' : 'Just the two of you'}</div>
        </div>
      </div>

      {msgsQ.isLoading ? <Spinner /> : msgs.length === 0 ? (
        <Empty icon={<MessagesSquare />} title="No messages yet">{thread.kind === 'family' ? 'Everyone with a login will see what you write here.' : `Only you and ${other?.display_name ?? 'them'} can see this.`}</Empty>
      ) : (
        <div className="space-y-1 pt-2">
          {msgs.map((m, i) => {
            const prev = msgs[i - 1]
            const mine = m.author_member_id === me?.id
            const newDay = !prev || !isSameDay(inTz(prev.created_at, tz), inTz(m.created_at, tz))
            const groupStart = !mine && (newDay || prev?.author_member_id !== m.author_member_id)
            const showAuthor = groupStart && thread.kind === 'family'
            const author = memberById(m.author_member_id)
            return (
              <div key={m.id}>
                {newDay && <p className="py-3 text-center text-xs font-medium text-muted">{dayLabel(m.created_at, tz)}</p>}
                <div className={clsx('flex gap-2', showAuthor ? 'items-start' : 'items-end', mine ? 'justify-end' : 'justify-start', groupStart && 'mt-2')}>
                  {!mine && (groupStart ? <span className={clsx(showAuthor && 'mt-5')}><Avatar member={author} size={28} /></span> : <span className="w-7 shrink-0" />)}
                  <div className={clsx('max-w-[78%]', mine && 'flex flex-col items-end')}>
                    {showAuthor && <p className="mb-0.5 ml-3 text-xs text-muted">{author?.display_name ?? 'Someone'}</p>}
                    <button type="button" onClick={() => { if (m.photo_path) setViewing(m.photo_path); if (mine && !m.deleted_at) setSelected(selected === m.id ? null : m.id) }}
                      className={clsx('block text-left text-[15px] leading-snug', m.photo_path ? 'overflow-hidden rounded-[20px]' : 'rounded-[20px] px-3.5 py-2',
                        m.deleted_at ? 'italic text-muted ring-1 ring-line' : mine ? (m.photo_path ? '' : 'bg-accent text-accent-fg') : (m.photo_path ? '' : 'glass'))}>
                      {m.deleted_at ? 'Message deleted' : m.photo_path ? <ChatPhoto path={m.photo_path} /> : <span className="whitespace-pre-wrap break-words">{m.body}</span>}
                    </button>
                    {selected === m.id && (
                      <div className="mt-1 flex items-center gap-2 text-xs text-muted">
                        {format(inTz(m.created_at, tz), 'h:mm a')}
                        <button className="inline-flex items-center gap-1 font-semibold text-danger" onClick={() => remove(m)}><Trash2 className="h-3.5 w-3.5" />Delete</button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}
      <div ref={bottom} />
      {viewing && <PhotoViewer path={viewing} onClose={() => setViewing(null)} />}

      {/* composer */}
      <div className="safe-bottom fixed inset-x-0 bottom-0 z-40 bg-canvas/85 px-4 pb-3 pt-2 backdrop-blur-xl">
        <form className="mx-auto flex max-w-md items-end gap-2" onSubmit={(e) => { e.preventDefault(); send() }}>
          <button type="button" aria-label="Send a photo" disabled={sending} onClick={() => fileRef.current?.click()}
            className="glass flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-ink"><ImagePlus className="h-5 w-5" /></button>
          <textarea rows={1} value={text} onChange={(e) => setText(e.target.value)} placeholder="Message" maxLength={4000} aria-label="Message"
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !('ontouchstart' in window)) { e.preventDefault(); send() } }}
            className="input max-h-32 min-h-11 flex-1 resize-none !rounded-[22px] !py-2.5" style={{ fieldSizing: 'content' } as React.CSSProperties} />
          <button type="submit" aria-label="Send" disabled={sending || !text.trim()}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg transition disabled:opacity-30">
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
  if (isToday(d)) return 'Today'
  if (isYesterday(d)) return 'Yesterday'
  return format(d, 'EEEE, MMM d')
}

function ChatPhoto({ path }: { path: string }) {
  const url = usePhotoUrl('chat-photos', path)
  if (!url) return <span className="flex h-48 w-56 items-center justify-center bg-soft"><Loader2 className="h-5 w-5 animate-spin text-muted" /></span>
  return <img src={url} alt="Photo" className="block max-h-80 w-auto max-w-full object-cover" />
}

function PhotoViewer({ path, onClose }: { path: string; onClose: () => void }) {
  const url = usePhotoUrl('chat-photos', path)
  return (
    <div className="fade-in fixed inset-0 z-[60] flex items-center justify-center bg-black/90" role="dialog" aria-label="Photo" onClick={onClose}>
      {url && <img src={url} alt="Photo" className="max-h-full max-w-full object-contain" />}
      <button className="safe-top absolute right-4 top-4 rounded-full bg-white/15 px-4 py-2 text-sm font-semibold text-white">Close</button>
    </div>
  )
}
