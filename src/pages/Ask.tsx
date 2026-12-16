import { useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { ArrowUp, CalendarPlus, Camera, Check, CheckSquare, Loader2, Mic, Pencil, Sparkles, Square } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { useHH } from '../app/household'
import { Button, Card, PageHeader } from '../components/ui'
import { sendAsk } from '../components/tasks'
import { useFnConfigured } from './CalendarSettings'
import { callFunction, supabase } from '../lib/supabase'
import { errorMessage, must } from '../lib/errors'
import { resizeImage } from '../lib/images'
import { fmtWhen, localToIso } from '../lib/time'

type Who = string // 'me' | 'open' | 'everyone' | 'available' | member id
interface Proposal { kind: 'task' | 'event'; title: string; date: string; time: string | null; duration_min: number; starts_at: string; all_day: boolean; who: Who; who_label: string; location: string | null; notes: string | null }
interface Turn { id: number; you: string; photo?: string; voice?: boolean; answer?: string; proposals?: Proposal[]; error?: string; pending?: boolean; done?: Record<number, string> }

const EXAMPLES = ['What’s happening tomorrow?', 'Who’s free Friday at 3pm?', 'Pick up Khang tomorrow at 3pm, ask everyone', 'Ngày mai có gì?']

const toBase64 = (b: Blob) => new Promise<string>((res, rej) => {
  const r = new FileReader()
  r.onload = () => res(String(r.result).split(',')[1] ?? '')
  r.onerror = () => rej(r.error)
  r.readAsDataURL(b)
})

export default function AskPage() {
  const { hid } = useHH()
  const configured = useFnConfigured('ai')
  const [turns, setTurns] = useState<Turn[]>([])
  const [text, setText] = useState('')
  const [rec, setRec] = useState<{ r: MediaRecorder; started: number } | null>(null)
  const [secs, setSecs] = useState(0)
  const fileRef = useRef<HTMLInputElement>(null)
  const bottom = useRef<HTMLDivElement>(null)
  const busy = turns.some((t) => t.pending)
  useEffect(() => { bottom.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }) }, [turns.length, turns[turns.length - 1]?.pending])
  useEffect(() => {
    if (!rec) return
    const t = setInterval(() => { const s = Math.round((Date.now() - rec.started) / 1000); setSecs(s); if (s >= 60) rec.r.stop() }, 250)
    return () => clearInterval(t)
  }, [rec])

  async function ask(you: string, extra: { photo?: string; voice?: boolean; media?: { mime: string; data: string } } = {}) {
    const id = Date.now()
    setTurns((x) => [...x, { id, you, photo: extra.photo, voice: extra.voice, pending: true }])
    try {
      const r = await callFunction<{ answer: string; proposals: Proposal[] }>('ai', { household: hid, text: extra.media ? text.trim() || undefined : you, media: extra.media })
      setTurns((x) => x.map((t) => t.id === id ? { ...t, pending: false, answer: r.answer, proposals: r.proposals, done: {} } : t))
    } catch (e) {
      setTurns((x) => x.map((t) => t.id === id ? { ...t, pending: false, error: errorMessage(e) } : t))
    }
  }
  function sendText(v = text) {
    if (!v.trim() || busy) return
    setText('')
    ask(v.trim())
  }
  async function sendPhoto(file: File) {
    try {
      const small = await resizeImage(file, 1600)
      const data = await toBase64(small)
      const url = URL.createObjectURL(small)
      const caption = text.trim()
      await ask(caption || 'What’s on this?', { photo: url, media: { mime: small.type || 'image/jpeg', data } })
      setText('')
    } catch (e) { toast.error(errorMessage(e)) }
  }
  async function toggleVoice() {
    if (rec) { rec.r.stop(); return }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') { toast.error('Voice notes don’t work in this browser. Try your keyboard’s microphone instead.'); return }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const type = ['audio/mp4', 'audio/webm', 'audio/ogg'].find((t) => MediaRecorder.isTypeSupported?.(t))
      const r = new MediaRecorder(stream, type ? { mimeType: type } : undefined)
      const chunks: Blob[] = []
      r.ondataavailable = (e) => e.data.size && chunks.push(e.data)
      r.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop())
        setRec(null); setSecs(0)
        const blob = new Blob(chunks, { type: (r.mimeType || type || 'audio/mp4').split(';')[0] })
        if (blob.size < 1000) { toast.error('That was too short. Hold on a bit longer.'); return }
        await ask('🎤 Voice note', { voice: true, media: { mime: blob.type, data: await toBase64(blob) } })
      }
      r.start()
      setRec({ r, started: Date.now() })
    } catch { toast.error('Allow the microphone to record a voice note.') }
  }

  if (configured.data === false) {
    return (
      <div>
        <PageHeader title="Ask AI" back="/" />
        <Card className="text-center">
          <Sparkles className="mx-auto mb-2 h-10 w-10" />
          <p className="text-[15px]">Ask AI isn’t set up yet.</p>
          <p className="mt-2 text-sm text-muted">The person who runs Homebase needs to add a free Google Gemini key. Then you can ask questions, snap flyers and send voice notes.</p>
        </Card>
      </div>
    )
  }

  return (
    <div className="flex min-h-[calc(100dvh-8rem)] flex-col">
      <PageHeader title="Ask AI" subtitle="Questions, flyers, voice notes" back="/" />
      <div className="flex-1 space-y-4">
        {turns.length === 0 && (
          <div className="pt-2">
            <p className="px-1 text-[15px] text-muted">Ask about your family’s week, or tell me what needs doing. Snap a school flyer and I’ll find the dates. Nothing is added until you approve it.</p>
            <div className="mt-4 flex flex-wrap gap-2">
              {EXAMPLES.map((e) => <button key={e} onClick={() => sendText(e)} className="glass rounded-full px-4 py-2 text-sm font-medium active:scale-95">{e}</button>)}
            </div>
          </div>
        )}
        {turns.map((t) => (
          <div key={t.id} className="space-y-2">
            <div className="flex justify-end">
              <div className="max-w-[80%] overflow-hidden rounded-[20px] bg-accent text-accent-fg">
                {t.photo && <img src={t.photo} alt="" className="max-h-56 w-full object-cover" />}
                <div className="px-3.5 py-2 text-[15px]">{t.you}</div>
              </div>
            </div>
            {t.pending ? (
              <div className="glass inline-flex items-center gap-2 rounded-[20px] px-3.5 py-2 text-sm text-muted"><Loader2 className="h-4 w-4 animate-spin" />Thinking…</div>
            ) : t.error ? (
              <div className="glass inline-block rounded-[20px] px-3.5 py-2 text-[15px] text-danger">{t.error}</div>
            ) : (
              <>
                {t.answer && <div className="glass max-w-[85%] whitespace-pre-line rounded-[20px] px-3.5 py-2 text-[15px]">{t.answer}</div>}
                {!!t.proposals?.length && <Proposals turn={t} onDone={(i, id) => setTurns((x) => x.map((y) => y.id === t.id ? { ...y, done: { ...y.done, [i]: id } } : y))} />}
              </>
            )}
          </div>
        ))}
        <div ref={bottom} />
      </div>

      <div className="sticky bottom-24 z-30 -mx-5 mt-4 rounded-b-[28px] bg-canvas/85 px-5 pb-2 pt-3 backdrop-blur-xl">
        <div className="flex items-end gap-2">
          <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) sendPhoto(f); e.target.value = '' }} />
          <button aria-label="Snap a flyer" disabled={busy || !!rec} onClick={() => fileRef.current?.click()} className="glass flex h-11 w-11 shrink-0 items-center justify-center rounded-full disabled:opacity-40"><Camera className="h-5 w-5" /></button>
          {rec ? (
            <div className="input flex min-h-11 flex-1 items-center gap-2 !rounded-[22px] text-danger"><span className="h-2.5 w-2.5 animate-pulse rounded-full bg-danger" />Recording… {secs}s <span className="text-xs text-muted">(tap ■ to send)</span></div>
          ) : (
            <textarea rows={1} value={text} onChange={(e) => setText(e.target.value)} placeholder="Ask or tell me something…" aria-label="Ask AI" maxLength={2000}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !('ontouchstart' in window)) { e.preventDefault(); sendText() } }}
              className="input max-h-32 min-h-11 flex-1 resize-none !rounded-[22px] !py-2.5" style={{ fieldSizing: 'content' } as React.CSSProperties} />
          )}
          {text.trim() && !rec ? (
            <button aria-label="Send" disabled={busy} onClick={() => sendText()} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg disabled:opacity-30"><ArrowUp className="h-5 w-5" strokeWidth={2.5} /></button>
          ) : (
            <button aria-label={rec ? 'Stop and send voice note' : 'Record a voice note'} disabled={busy} onClick={toggleVoice}
              className={clsx('flex h-11 w-11 shrink-0 items-center justify-center rounded-full disabled:opacity-30', rec ? 'bg-danger text-white' : 'bg-accent text-accent-fg')}>
              {rec ? <Square className="h-4 w-4" fill="currentColor" /> : <Mic className="h-5 w-5" />}
            </button>
          )}
        </div>
        <p className="mt-2 px-2 text-center text-[11px] text-muted">AI requests go to Google Gemini (free tier), which may use them to improve its products. Don’t include passwords or private details.</p>
      </div>
    </div>
  )
}

function Proposals({ turn, onDone }: { turn: Turn; onDone: (i: number, id: string) => void }) {
  const ps = turn.proposals ?? []
  const left = ps.map((_, i) => i).filter((i) => !turn.done?.[i])
  const approvers = useRef<Record<number, () => Promise<void>>>({})
  const [all, setAll] = useState(false)
  return (
    <div className="space-y-2">
      {ps.map((p, i) => <ProposalCard key={i} p={p} doneId={turn.done?.[i]} register={(f) => { approvers.current[i] = f }} onDone={(id) => onDone(i, id)} />)}
      {left.length > 1 && (
        <Button className="w-full" variant="secondary" loading={all} onClick={async () => {
          setAll(true)
          for (const i of left) { try { await approvers.current[i]?.() } catch { /* card shows its own error */ } }
          setAll(false)
        }}>Approve all {left.length}</Button>
      )}
    </div>
  )
}

function ProposalCard({ p: initial, doneId, register, onDone }: { p: Proposal; doneId?: string; register: (f: () => Promise<void>) => void; onDone: (id: string) => void }) {
  const { hid, tz, me, members } = useHH()
  const qc = useQueryClient()
  const [p, setP] = useState(initial)
  const [edit, setEdit] = useState(false)
  const [busy, setBusy] = useState(false)
  const people = members.filter((m) => m.user_id && m.id !== me?.id)

  async function approve() {
    if (doneId) return
    setBusy(true)
    try {
      const starts = p.date ? localToIso(p.date, p.time ?? '00:00', tz) : p.starts_at
      if (p.kind === 'task') {
        const group = p.who === 'everyone' || p.who === 'available'
        const mode = p.who === 'me' ? 'self' : p.who === 'open' || group ? 'open' : 'request'
        const id = must(await supabase.rpc('create_task', {
          p_household: hid, p_title: p.title, p_due_at: p.time ? starts : null, p_duration_min: p.duration_min, p_kind: 'general',
          p_location: p.location, p_notes: p.notes, p_mode: mode, p_member: mode === 'request' ? p.who : null,
        })) as string
        if (group) await sendAsk(id, p.who, null)
        onDone(`/tasks/${id}`)
      } else {
        const end = p.all_day ? localToIso(p.date, '23:59', tz) : new Date(+new Date(starts) + p.duration_min * 60000).toISOString()
        must(await supabase.from('calendar_events').insert({
          household_id: hid, title: p.title, starts_at: starts, ends_at: end, all_day: p.all_day, location: p.location, description: p.notes,
          owner_member_id: p.who === 'me' ? me?.id : null, visibility: 'household', source: 'ai',
        }).select())
        onDone('/calendar')
      }
      ;['tasks', 'events', 'busy', 'requests'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
      setEdit(false)
    } catch (e) { toast.error(errorMessage(e)); throw e } finally { setBusy(false) }
  }
  register(approve)
  const Icon = p.kind === 'task' ? CheckSquare : CalendarPlus
  const when = p.time ? fmtWhen(localToIso(p.date, p.time, tz), tz) : `${fmtWhen(localToIso(p.date, '12:00', tz), tz).replace(/,?\s*\d{1,2}:\d{2}\s*[AP]M/i, '')} · ${p.kind === 'task' ? 'any time' : 'all day'}`
  const whoLabel = p.kind === 'event' ? (p.who === 'me' ? 'Your calendar' : 'Family calendar')
    : p.who === 'me' ? 'You' : p.who === 'open' ? 'Anyone can take it' : p.who === 'everyone' ? 'Ask everyone' : p.who === 'available' ? 'Ask whoever’s free'
    : `Ask ${members.find((m) => m.id === p.who)?.display_name ?? 'them'}`

  return (
    <div className={clsx('card py-3.5', doneId && 'opacity-70')}>
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-soft"><Icon className="h-4 w-4" /></span>
        <div className="min-w-0 flex-1">
          {edit ? (
            <div className="space-y-2">
              <input className="input" value={p.title} onChange={(e) => setP({ ...p, title: e.target.value })} aria-label="Title" />
              <div className="grid grid-cols-2 gap-2">
                <input type="date" className="input" value={p.date} onChange={(e) => setP({ ...p, date: e.target.value })} aria-label="Date" />
                <input type="time" className="input" value={p.time ?? ''} onChange={(e) => setP({ ...p, time: e.target.value || null, all_day: !e.target.value })} aria-label="Time" />
              </div>
              {p.kind === 'task' ? (
                <select className="input" value={p.who} onChange={(e) => setP({ ...p, who: e.target.value })} aria-label="Who">
                  <option value="me">I’ll do it</option><option value="open">Anyone can take it</option>
                  <option value="everyone">Ask everyone</option><option value="available">Ask whoever’s free</option>
                  {people.map((m) => <option key={m.id} value={m.id}>Ask {m.display_name}</option>)}
                </select>
              ) : (
                <select className="input" value={p.who === 'me' ? 'me' : 'open'} onChange={(e) => setP({ ...p, who: e.target.value })} aria-label="Whose calendar">
                  <option value="open">Family calendar</option><option value="me">My calendar</option>
                </select>
              )}
            </div>
          ) : (
            <>
              <div className="font-semibold">{p.title}</div>
              <div className="text-sm text-muted">{when}{p.location ? ` · ${p.location}` : ''}</div>
              <div className="text-sm text-muted">{p.kind === 'task' ? 'Task' : 'Event'} · {whoLabel}</div>
            </>
          )}
        </div>
      </div>
      <div className="mt-3 flex gap-2">
        {doneId ? (
          <Link to={doneId} className="inline-flex items-center gap-1.5 text-sm font-semibold"><Check className="h-4 w-4" />Added · Open</Link>
        ) : (
          <>
            <Button size="sm" variant="secondary" onClick={() => setEdit(!edit)}><Pencil className="h-3.5 w-3.5" />{edit ? 'Done' : 'Edit'}</Button>
            <Button size="sm" onClick={() => approve().catch(() => {})} loading={busy} disabled={!p.title.trim() || !p.date}>Approve</Button>
          </>
        )}
      </div>
    </div>
  )
}
