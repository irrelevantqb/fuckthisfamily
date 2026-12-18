import { useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { ArrowRight, ArrowUp, CalendarClock, CalendarSync, MessageSquarePlus, RotateCcw, CalendarPlus, Camera, Check, CheckSquare, Loader2, Mic, Pencil, ScanText, Sparkles, Square, Timer, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { useHH } from '../app/household'
import { Button, Card, Chip, PageHeader, Segmented, Toggle } from '../components/ui'
import { BreakImportReview } from '../components/breakImport'
import { sendAsk } from '../components/tasks'
import { useFnConfigured } from './CalendarSettings'
import { callFunction, supabase } from '../lib/supabase'
import { errorMessage, must } from '../lib/errors'
import { resizeImage } from '../lib/images'
import { askMedia, setAskTurns, useAskTurns } from '../lib/askStore'
import { DAY_NAMES, fmtWhen, localToIso, nowIn, timeLabel, todayStr } from '../lib/time'
import { addDays, parseISO } from 'date-fns'
import { format } from '../lib/dates'
import { tr } from '../lib/i18n'

type Who = string // 'me' | 'open' | 'everyone' | 'available' | member id
interface Proposal { kind: 'task' | 'event' | 'busy' | 'change' | 'break'; target?: { type: 'task' | 'event'; id: string; old_starts_at: string; old_title: string; all_day: boolean }; end_time?: string | null; repeat_days?: number[] | null; from?: string | null; until?: string | null; title: string; date: string; time: string | null; duration_min: number; starts_at: string; all_day: boolean; who: Who; who_label: string; location: string | null; notes: string | null }
type Mode = 'ask' | 'import' | 'plan' | 'classes' | 'school'
type ImportKind = 'import' | 'classes' | 'school'
interface Turn { id: number; mode: Mode; forDate?: string; replace?: boolean; kids?: string[]; you: string; photo?: string; voice?: boolean; answer?: string; proposals?: Proposal[]; error?: string; pending?: boolean; done?: Record<number, string>; saved?: number; declined?: Record<number, boolean>
  /** what was sent, so Redo can ask again */ req?: { text?: string; hasMedia?: boolean } }

const EXAMPLES = [tr("What’s happening tomorrow?"), tr("Who’s free Friday at 3pm?"), tr("Pick up Khang tomorrow at 3pm, ask everyone"), tr("Ngày mai có gì?")]

const toBase64 = (b: Blob) => new Promise<string>((res, rej) => {
  const r = new FileReader()
  r.onload = () => res(String(r.result).split(',')[1] ?? '')
  r.onerror = () => rej(r.error)
  r.readAsDataURL(b)
})

/** One line about what was suggested, so the AI can fix it when you correct it. */
function describe(ps: Proposal[]) {
  return ps.map((p) => p.kind === 'break' ? `break "${p.title}" ${p.date} to ${p.until}` : p.kind === 'busy'
    ? `busy "${p.title}" ${p.time}-${p.end_time}${p.repeat_days?.length ? ` weekly days ${p.repeat_days.join(',')} from ${p.from}${p.until ? ` until ${p.until}` : ''}` : ` on ${p.date}`}`
    : p.kind === 'change' ? `move "${p.title}" to ${p.date} ${p.time ?? ''}` : `${p.kind} "${p.title}" ${p.date} ${p.time ?? ''} (${p.who_label})`).join('; ')
}

const tomorrow = (tz: string) => format(addDays(nowIn(tz), 1), 'yyyy-MM-dd')
/** Plan today, or tomorrow once it's evening. */
const planDay = (tz: string) => nowIn(tz).getHours() >= 18 ? tomorrow(tz) : todayStr(tz)
const dayName = (d: string, tz: string) => d === todayStr(tz) ? 'today' : d === tomorrow(tz) ? 'tomorrow' : format(parseISO(d), 'EEE, MMM d')

export default function AskPage() {
  const { hid, tz, me, members } = useHH()
  const storeKey = `${hid}:${me?.id ?? 'anon'}`
  const turns = useAskTurns<Turn>(storeKey)
  const setTurns = (fn: (x: Turn[]) => Turn[]) => setAskTurns<Turn>(storeKey, fn)
  const [params, setParams] = useSearchParams()
  const startKind = params.get('import')
  const [mode, setMode] = useState<'ask' | ImportKind>(startKind === 'classes' || startKind === 'school' ? startKind : startKind ? 'import' : 'ask')
  const [termStart, setTermStart] = useState('')
  const [kids, setKids] = useState<string[]>([])
  const importing = mode !== 'ask'
  const [forDate, setForDate] = useState(() => tomorrow(tz))
  const [replace, setReplace] = useState(false)
  const configured = useFnConfigured('ai')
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

  /** The last few answered questions, so follow-ups ("what about Saturday?") make sense. */
  function history(before: number) {
    return turns.filter((t) => t.id < before && t.answer && !t.error).slice(-6)
      .map((t) => ({ you: (t.req?.text ?? t.you).slice(0, 500), answer: t.answer!.slice(0, 800), proposed: describe(t.proposals ?? []) }))
  }
  async function run(id: number, m: Mode, day: string | undefined, reqText: string | undefined, media: { mime: string; data: string } | undefined, redoOf?: string) {
    try {
      const note = redoOf ? `\n\n(Your earlier answer didn't work for me: "${redoOf.slice(0, 400)}". Please try again, differently.)` : ''
      const base = reqText ?? (m === 'plan' ? tr("Plan my day for {day}.", { day: day ?? 'today' }) : media ? (media.mime.startsWith('audio') ? tr("Here is my voice note.") : tr("Here is a photo.")) : '')
      const r = await callFunction<{ answer: string; proposals: Proposal[] }>('ai', {
        household: hid, text: redoOf ? (base + note).slice(0, 2000) : reqText, media, redo: !!redoOf,
        history: history(id), ...(m === 'ask' ? {} : { mode: m, for_date: day }),
      })
      setTurns((x) => x.map((t) => t.id === id ? { ...t, pending: false, error: undefined, answer: r.answer, proposals: r.proposals, done: {}, saved: undefined, declined: {} } : t))
    } catch (e) {
      setTurns((x) => x.map((t) => t.id === id ? { ...t, pending: false, error: errorMessage(e) } : t))
    }
  }
  async function ask(you: string, extra: { photo?: string; voice?: boolean; media?: { mime: string; data: string }; mode?: Mode; forDate?: string } = {}) {
    const id = Date.now()
    const m: Mode = extra.mode ?? mode
    const day = extra.forDate ?? (m === 'import' ? forDate : m === 'classes' ? termStart || undefined : undefined)
    const reqText = m === 'plan' ? undefined : extra.media ? text.trim() || undefined : you
    if (extra.media) askMedia.set(id, extra.media)
    setTurns((x) => [...x, { id, mode: m, forDate: day, replace: m === 'import' ? replace : false, kids: m === 'school' ? kids : undefined, you, photo: extra.photo, voice: extra.voice, pending: true, req: { text: reqText, hasMedia: !!extra.media } }])
    await run(id, m, day, reqText, extra.media)
  }
  function redo(t: Turn) {
    if (busy) return
    const media = askMedia.get(t.id)
    if (t.req?.hasMedia && !media) { toast.error(tr("The photo or voice note isn’t on this phone anymore. Send it again.")); return }
    const prev = t.answer
    setTurns((x) => x.map((y) => y.id === t.id ? { ...y, pending: true, error: undefined } : y))
    run(t.id, t.mode, t.forDate, t.req?.text ?? (t.mode === 'plan' ? undefined : t.you), media, prev || tr("no answer"))
  }
  function sendText(v = text) {
    if (!v.trim() || busy) return
    setText('')
    ask(v.trim())
  }
  async function sendPhoto(file: File) {
    try {
      if (file.type === 'application/pdf') {
        if (file.size > 4 * 1024 * 1024) { toast.error(tr("That PDF is too big (over 4 MB). Send a photo or screenshot of the page instead.")); return }
        await ask(text.trim() || tr("{v} (PDF)", { v: file.name || tr("Calendar") }), { media: { mime: 'application/pdf', data: await toBase64(file) } })
        setText(''); return
      }
      const small = await resizeImage(file, 1600)
      const data = await toBase64(small)
      const thumb = await resizeImage(file, 480)
      const url = `data:${thumb.type || 'image/jpeg'};base64,${await toBase64(thumb)}`
      const caption = text.trim()
      await ask(caption || (mode === 'import' ? tr("My schedule for {tz}", { tz: dayName(forDate, tz) }) : mode === 'classes' ? tr("My class schedule") : mode === 'school' ? tr("School calendar") : tr("What’s on this?")), { photo: url, media: { mime: small.type || 'image/jpeg', data } })
      setText('')
    } catch (e) { toast.error(errorMessage(e)) }
  }
  async function toggleVoice() {
    if (rec) { rec.r.stop(); return }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') { toast.error(tr("Voice notes don’t work in this browser. Try your keyboard’s microphone instead.")); return }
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
        if (blob.size < 1000) { toast.error(tr("That was too short. Hold on a bit longer.")); return }
        await ask('🎤 Voice note', { voice: true, media: { mime: blob.type, data: await toBase64(blob) } })
      }
      r.start()
      setRec({ r, started: Date.now() })
    } catch { toast.error(tr("Allow the microphone to record a voice note.")) }
  }

  if (configured.data === false) {
    return (
      <div>
        <PageHeader title={tr("Ask AI")} back="/" />
        <Card className="text-center">
          <Sparkles className="mx-auto mb-2 h-10 w-10" />
          <p className="text-[15px]">{tr("Ask AI isn’t set up yet.")}</p>
          <p className="mt-2 text-sm text-muted">{tr("The person who runs Homebase needs to add a free Google Gemini key. Then you can ask questions, snap flyers and send voice notes.")}</p>
        </Card>
      </div>
    )
  }

  return (
    <div className="flex min-h-[calc(100dvh-8rem)] flex-col">
      <PageHeader title={tr("Ask AI")} subtitle={tr("Questions, flyers, voice notes")} back="/"
        action={turns.length > 0 && <Button size="sm" variant="secondary" disabled={busy} onClick={() => { if (confirm(tr("Start a new chat? This one will be cleared."))) { turns.forEach((t) => askMedia.delete(t.id)); setTurns(() => []) } }}><MessageSquarePlus className="h-4 w-4" />{tr("New chat")}</Button>} />
      <div className="flex-1 space-y-4">
        {importing && (
          <Card className="space-y-3">
            <div className="flex items-center gap-2">
              <ScanText className="h-5 w-5 text-accent" /><p className="flex-1 font-semibold">{tr("Import")}</p>
              <button aria-label={tr("Close import")} onClick={() => { setMode('ask'); if (params.get('import')) setParams({}, { replace: true }) }} className="rounded-full p-1 text-muted"><X className="h-4 w-4" /></button>
            </div>
            <Segmented value={mode} onChange={(v) => setMode(v as ImportKind)} options={[{ value: 'import', label: tr("Day plan") }, { value: 'classes', label: tr("Classes") }, { value: 'school', label: tr("School calendar") }]} />
            {mode === 'import' && <>
              <p className="text-sm text-muted">{tr("Snap your written plan with the camera button, or type it below — like “after Jan 4 Mondays and Wednesdays Viet Club 2:45–4:30”. You’ll check everything before it’s saved.")}</p>
              <label className="block"><span className="label">{tr("Which day?")}</span>
                <input type="date" className="input" value={forDate} min={todayStr(tz)} onChange={(e) => setForDate(e.target.value || tomorrow(tz))} aria-label={tr("Which day")} />
              </label>
              <Toggle checked={replace} onChange={setReplace} label={tr("Clear my other busy times that day first")} description={tr("Removes your one-time busy times on that day. Weekly schedules stay.")} />
            </>}
            {mode === 'classes' && <>
              <p className="text-sm text-muted">{tr("Screenshot your class schedule from the registration site (or type it). Each class becomes a weekly time from the first day of the term to the last.")}</p>
              <label className="block"><span className="label">{tr("First day of the term (if the screenshot doesn’t say)")}</span>
                <input type="date" className="input" value={termStart} onChange={(e) => setTermStart(e.target.value)} aria-label={tr("First day of the term")} />
              </label>
            </>}
            {mode === 'school' && <>
              <p className="text-sm text-muted">{tr("Snap or upload (photo or PDF) the school-year calendar. Every day off becomes a break; pick whose school it is and their weekly times and routines pause on those days.")}</p>
              <div><span className="label">{tr("Whose school calendar?")}</span>
                <div className="flex flex-wrap gap-2" data-testid="school-kids">
                  {members.filter((m) => m.id !== me?.id).map((m) => <Chip key={m.id} color={m.color} active={kids.includes(m.id)} onClick={() => setKids(kids.includes(m.id) ? kids.filter((x) => x !== m.id) : [...kids, m.id])}>{m.display_name}</Chip>)}
                </div>
              </div>
            </>}
          </Card>
        )}
        {turns.length === 0 && mode === 'ask' && (
          <div className="pt-2">
            <p className="px-1 text-[15px] text-muted">{tr("Ask about your family’s week, or tell me what needs doing. Snap a school flyer and I’ll find the dates. Nothing is added until you approve it.")}</p>
            <div className="mt-4 grid grid-cols-2 gap-2">
              <button onClick={() => setMode('import')} className="card flex flex-col items-start gap-1 !p-4 text-left active:scale-[.98]">
                <ScanText className="h-5 w-5 text-accent" /><span className="font-semibold">{tr("Import my schedule")}</span><span className="text-xs text-muted">{tr("Day plan, classes, or a school calendar")}</span>
              </button>
              <button disabled={busy} onClick={() => { const d = planDay(tz); ask(tr("Plan my day ({tz})", { tz: dayName(d, tz) }), { mode: 'plan', forDate: d }) }} className="card flex flex-col items-start gap-1 !p-4 text-left active:scale-[.98]">
                <CalendarClock className="h-5 w-5 text-accent" /><span className="font-semibold">{tr("Plan my day")}</span><span className="text-xs text-muted">{tr("Focus blocks around what’s already on")}</span>
              </button>
            </div>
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
              <div className="glass inline-flex items-center gap-2 rounded-[20px] px-3.5 py-2 text-sm text-muted"><Loader2 className="h-4 w-4 animate-spin" />{tr("Thinking…")}</div>
            ) : t.error ? (
              <div className="glass inline-block rounded-[20px] px-3.5 py-2 text-[15px] text-danger">{t.error}</div>
            ) : (
              <>
                {t.answer && <div className="glass max-w-[85%] whitespace-pre-line rounded-[20px] px-3.5 py-2 text-[15px]">{t.answer}</div>}
                {!!t.proposals?.some((p) => p.kind === 'break') && <BreakImportReview key={`${t.id}-${t.answer}`} turn={t} onSaved={(n) => setTurns((x) => x.map((y) => y.id === t.id ? { ...y, saved: n } : y))}
                  onDecline={(v) => setTurns((x) => x.map((y) => y.id === t.id ? { ...y, declined: { ...y.declined, [-1]: v } } : y))} />}
                {!!t.proposals?.some((p) => p.kind === 'busy') && <ImportReview key={`${t.id}-${t.answer}`} turn={t} onSaved={(n) => setTurns((x) => x.map((y) => y.id === t.id ? { ...y, saved: n } : y))}
                  onDecline={(v) => setTurns((x) => x.map((y) => y.id === t.id ? { ...y, declined: { ...y.declined, [-1]: v } } : y))} />}
                {!!t.proposals?.some((p) => p.kind !== 'busy' && p.kind !== 'break') && <Proposals key={`${t.id}-${t.answer}`} turn={t} onDone={(i, id) => setTurns((x) => x.map((y) => y.id === t.id ? { ...y, done: { ...y.done, [i]: id } } : y))}
                  onDecline={(i, v) => setTurns((x) => x.map((y) => y.id === t.id ? { ...y, declined: { ...y.declined, [i]: v } } : y))} />}
              </>
            )}
            {!t.pending && (
              <button onClick={() => redo(t)} disabled={busy} className="inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-sm font-medium text-muted active:bg-soft disabled:opacity-40" aria-label={tr("Redo: {you}", { you: t.you })}>
                <RotateCcw className="h-3.5 w-3.5" />{t.error ? tr("Try again") : tr("Redo")}
              </button>
            )}
          </div>
        ))}
        <div ref={bottom} />
      </div>

      <div className="sticky bottom-24 z-30 -mx-5 mt-4 rounded-b-[28px] bg-canvas/85 px-5 pb-2 pt-3 backdrop-blur-xl">
        {turns.length > 0 && !importing && !rec && (
          <div className="no-scrollbar mb-2 flex gap-2 overflow-x-auto">
            <button onClick={() => setMode('import')} className="glass inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-medium"><ScanText className="h-3.5 w-3.5 text-accent" />{tr("Import my schedule")}</button>
            <button disabled={busy} onClick={() => { const d = planDay(tz); ask(tr("Plan my day ({tz})", { tz: dayName(d, tz) }), { mode: 'plan', forDate: d }) }} className="glass inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-medium disabled:opacity-40"><CalendarClock className="h-3.5 w-3.5 text-accent" />{tr("Plan my day")}</button>
          </div>
        )}
        <div className="flex items-end gap-2">
          <input ref={fileRef} type="file" accept={mode === 'school' ? 'image/*,application/pdf' : 'image/*'} hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) sendPhoto(f); e.target.value = '' }} />
          <button aria-label={tr("Snap a flyer")} disabled={busy || !!rec} onClick={() => fileRef.current?.click()} className="glass flex h-11 w-11 shrink-0 items-center justify-center rounded-full disabled:opacity-40"><Camera className="h-5 w-5" /></button>
          {rec ? (
            <div className="input flex min-h-11 flex-1 items-center gap-2 !rounded-[22px] text-danger"><span className="h-2.5 w-2.5 animate-pulse rounded-full bg-danger" />{tr("Recording…")} {secs}s <span className="text-xs text-muted">{tr("(tap ■ to send)")}</span></div>
          ) : (
            <textarea rows={1} value={text} onChange={(e) => setText(e.target.value)} placeholder={mode === 'import' ? tr("Type your schedule for {tz}…", { tz: dayName(forDate, tz) }) : mode === 'classes' ? tr("Or paste your classes…") : mode === 'school' ? tr("Or type the days off…") : tr("Ask or tell me something…")} aria-label={tr("Ask AI")} maxLength={2000}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !('ontouchstart' in window)) { e.preventDefault(); sendText() } }}
              className="input max-h-32 min-h-11 flex-1 resize-none !rounded-[22px] !py-2.5" style={{ fieldSizing: 'content' } as React.CSSProperties} />
          )}
          {text.trim() && !rec ? (
            <button aria-label={tr("Send")} disabled={busy} onClick={() => sendText()} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg disabled:opacity-30"><ArrowUp className="h-5 w-5" strokeWidth={2.5} /></button>
          ) : (
            <button aria-label={rec ? tr("Stop and send voice note") : tr("Record a voice note")} disabled={busy} onClick={toggleVoice}
              className={clsx('flex h-11 w-11 shrink-0 items-center justify-center rounded-full disabled:opacity-30', rec ? 'bg-danger text-white' : 'bg-accent text-accent-fg')}>
              {rec ? <Square className="h-4 w-4" fill="currentColor" /> : <Mic className="h-5 w-5" />}
            </button>
          )}
        </div>
        <p className="mt-2 px-2 text-center text-[11px] text-muted">{tr("AI requests go to Google Gemini (free tier), which may use them to improve its products. Don’t include passwords or private details.")}</p>
      </div>
    </div>
  )
}

function Proposals({ turn, onDone, onDecline }: { turn: Turn; onDone: (i: number, id: string) => void; onDecline: (i: number, v: boolean) => void }) {
  const ps = turn.proposals ?? []
  const left = ps.map((_, i) => i).filter((i) => ps[i].kind !== 'busy' && !turn.done?.[i] && !turn.declined?.[i])
  const approvers = useRef<Record<number, () => Promise<void>>>({})
  const [all, setAll] = useState(false)
  return (
    <div className="space-y-2">
      {ps.map((p, i) => p.kind === 'busy' || p.kind === 'break' ? null : <ProposalCard key={i} p={p} doneId={turn.done?.[i]} declined={!!turn.declined?.[i]} onDecline={(v) => onDecline(i, v)} register={(f) => { approvers.current[i] = f }} onDone={(id) => onDone(i, id)} />)}
      {left.length > 1 && (
        <Button className="w-full" variant="secondary" loading={all} onClick={async () => {
          setAll(true)
          for (const i of left) { try { await approvers.current[i]?.() } catch { /* card shows its own error */ } }
          setAll(false)
        }}>{tr("Accept all")} {left.length}</Button>
      )}
    </div>
  )
}

function ProposalCard({ p: initial, doneId, declined, onDecline, register, onDone }: { p: Proposal; doneId?: string; declined: boolean; onDecline: (v: boolean) => void; register: (f: () => Promise<void>) => void; onDone: (id: string) => void }) {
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
      if (p.kind === 'change' && p.target) {
        const tg = p.target
        if (tg.type === 'task') {
          const cur = must(await supabase.from('tasks').select('version').eq('id', tg.id).single()) as { version: number }
          must(await supabase.rpc('update_task', { p_task: tg.id, p_expected_version: cur.version, p_patch: p.end_time && p.time ? { due_at: starts, duration_min: Math.min(span(p.time, p.end_time), 720) } : { due_at: starts } }))
          onDone(`/tasks/${tg.id}`)
        } else {
          const cur = must(await supabase.from('calendar_events').select('version, starts_at, ends_at').eq('id', tg.id).single()) as { version: number; starts_at: string; ends_at: string }
          const len = p.end_time && p.time && !tg.all_day ? span(p.time, p.end_time) * 60000 : +new Date(cur.ends_at) - +new Date(cur.starts_at)
          const startIso = tg.all_day ? localToIso(p.date, '00:00', tz) : starts
          const rows = must(await supabase.from('calendar_events').update({ starts_at: startIso, ends_at: new Date(+new Date(startIso) + len).toISOString() })
            .eq('id', tg.id).eq('version', cur.version).select()) as unknown[]
          if (!rows.length) throw new Error('Someone just changed this event. Ask again to see the latest.')
          onDone('/calendar')
        }
      } else if (p.kind === 'task') {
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
  const Icon = p.kind === 'change' ? CalendarSync : p.kind === 'task' ? CheckSquare : CalendarPlus
  const endLabel = p.time && (p.kind === 'event' || p.kind === 'task' || (p.kind === 'change' && p.end_time)) && (p.end_time || p.duration_min)
    ? ` – ${timeLabel(p.end_time ?? plus(p.time, p.duration_min))}` : ''
  const when = p.time ? fmtWhen(localToIso(p.date, p.time, tz), tz) + endLabel : `${fmtWhen(localToIso(p.date, '12:00', tz), tz).replace(/,?\s*\d{1,2}:\d{2}\s*[AP]M/i, '')} · ${p.kind === 'task' ? tr("any time") : tr("all day")}`
  const whoLabel = p.kind === 'event' ? (p.who === 'me' ? tr("Your calendar") : tr("Family calendar"))
    : p.who === 'me' ? tr("You") : p.who === 'open' ? tr("Anyone can take it") : p.who === 'everyone' ? tr("Ask everyone") : p.who === 'available' ? tr("Ask whoever’s free")
    : tr("Ask {m}", { m: members.find((m) => m.id === p.who)?.display_name ?? 'them' })

  return (
    <div className={clsx('card py-3.5', (doneId || declined) && 'opacity-70')} data-testid="proposal">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-soft"><Icon className="h-4 w-4" /></span>
        <div className="min-w-0 flex-1">
          {edit ? (
            <div className="space-y-2">
              <input className="input" value={p.title} onChange={(e) => setP({ ...p, title: e.target.value })} aria-label={tr("Title")} />
              <div className="grid grid-cols-2 gap-2">
                <input type="date" className="input" value={p.date} onChange={(e) => setP({ ...p, date: e.target.value })} aria-label={tr("Date")} />
                <input type="time" className="input" value={p.time ?? ''} onChange={(e) => {
                  const t = e.target.value || null
                  setP({ ...p, time: t, all_day: !t, end_time: t && p.duration_min ? plus(t, p.duration_min) : p.end_time })
                }} aria-label={tr("Start time")} />
              </div>
              {p.time && p.kind !== 'change' && (
                <label className="flex items-center gap-2 text-sm"><span className="w-10 text-muted">{tr("Ends")}</span>
                  <input type="time" className="input flex-1" value={p.end_time ?? plus(p.time, p.duration_min)} aria-label={tr("End time")}
                    onChange={(e) => e.target.value && setP({ ...p, end_time: e.target.value, duration_min: Math.min(span(p.time!, e.target.value), 720) })} />
                </label>
              )}
              {p.kind === 'change' ? null : p.kind === 'task' ? (
                <select className="input" value={p.who} onChange={(e) => setP({ ...p, who: e.target.value })} aria-label={tr("Who")}>
                  <option value="me">{tr("I’ll do it")}</option><option value="open">{tr("Anyone can take it")}</option>
                  <option value="everyone">{tr("Ask everyone")}</option><option value="available">{tr("Ask whoever’s free")}</option>
                  {people.map((m) => <option key={m.id} value={m.id}>{tr("Ask")} {m.display_name}</option>)}
                </select>
              ) : (
                <select className="input" value={p.who === 'me' ? 'me' : 'open'} onChange={(e) => setP({ ...p, who: e.target.value })} aria-label={tr("Whose calendar")}>
                  <option value="open">{tr("Family calendar")}</option><option value="me">{tr("My calendar")}</option>
                </select>
              )}
            </div>
          ) : (
            <>
              <div className={clsx('font-semibold', declined && 'line-through')}>{p.title}</div>
              {p.kind === 'change' && p.target ? (
                <div className="text-sm text-muted">
                  <span className="line-through">{p.target.all_day ? fmtWhen(p.target.old_starts_at, tz).replace(/,?\s*\d{1,2}:\d{2}\s*[AP]M/i, '') : fmtWhen(p.target.old_starts_at, tz)}</span>
                  <ArrowRight className="mx-1 inline h-3.5 w-3.5" /><b className="font-semibold text-ink">{p.target.all_day ? when.replace(/ · all day$/, '') : when}</b>
                  <div>{tr("Move")} {p.target.type === 'task' ? 'task' : 'event'}</div>
                </div>
              ) : (
                <>
                  <div className="text-sm text-muted">{when}{p.location ? ` · ${p.location}` : ''}</div>
                  <div className="text-sm text-muted">{p.kind === 'task' ? tr("Task") : tr("Event")} · {whoLabel}</div>
                </>
              )}
            </>
          )}
        </div>
      </div>
      {doneId ? (
        <Link to={doneId} className="mt-3 inline-flex items-center gap-1.5 text-sm font-semibold"><Check className="h-4 w-4" />{p.kind === 'change' ? tr("Moved") : tr("Added")} {tr("· Open")}</Link>
      ) : declined ? (
        <div className="mt-3 flex items-center gap-3 text-sm text-muted">{tr("Declined")}<button className="font-semibold text-accent" onClick={() => onDecline(false)}>{tr("Undo")}</button></div>
      ) : (
        <AcceptBar busy={busy} disabled={!p.title.trim() || !p.date} editing={edit}
          onAccept={() => approve().catch(() => {})} onAdjust={() => setEdit(!edit)} onDecline={() => { setEdit(false); onDecline(true) }} />
      )}
    </div>
  )
}

type Item = Proposal & { on: boolean }
const toHHMM = (t: string | null | undefined) => (t ?? '').slice(0, 5)
const mins = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + m }
/** minutes from start to end; an end at or before the start is the next day */
const span = (a: string, b: string) => { const d = mins(b) - mins(a); return d > 0 ? d : d + 1440 }
const plus = (t: string, n: number) => { const x = (mins(t) + n) % 1440; return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}` }

/** Busy times the AI read from a photo, text or day plan: check, edit, untick, then save them to my schedule in one go. */
function ImportReview({ turn, onSaved, onDecline }: { turn: Turn; onSaved: (n: number) => void; onDecline: (v: boolean) => void }) {
  const { hid, tz } = useHH()
  const qc = useQueryClient()
  const [items, setItems] = useState<Item[]>(() => (turn.proposals ?? []).filter((p) => p.kind === 'busy').map((p) => ({ ...p, on: true })))
  const [date, setDate] = useState(turn.forDate ?? todayStr(tz))
  const [replace, setReplace] = useState(!!turn.replace)
  const [saving, setSaving] = useState(false)
  const [adjust, setAdjust] = useState(false)
  const declined = !!turn.declined?.[-1]
  const [saved, setSaved] = useState<number | null>(turn.saved ?? null)
  const chosen = items.filter((i) => i.on && i.title.trim() && i.time && i.end_time)
  const set = (k: number, patch: Partial<Item>) => setItems((x) => x.map((it, i) => i === k ? { ...it, ...patch } : it))

  async function save() {
    setSaving(true)
    try {
      const n = must(await supabase.rpc('import_my_schedule', {
        p_household: hid, p_date: date, p_replace: replace,
        p_items: chosen.map((i) => i.repeat_days?.length
          ? { title: i.title.trim(), start: toHHMM(i.time), end: toHHMM(i.end_time), days: i.repeat_days, from: i.from ?? null, until: i.until ?? null }
          : { title: i.title.trim(), start: toHHMM(i.time), end: toHHMM(i.end_time), date: turn.mode === 'plan' ? date : (i.date && i.date !== turn.forDate ? i.date : date) }),
      })) as number
      ;['blocks', 'schedules', 'busy', 'suggest', 'available-now'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
      setSaved(n)
      onSaved(n)
      toast.success(tr("Added {n} to your schedule", { n: n }))
    } catch (e) { toast.error(errorMessage(e)) } finally { setSaving(false) }
  }

  const isPlan = turn.mode === 'plan', isClasses = turn.mode === 'classes'
  return (
    <div className="card space-y-3 py-4" data-testid="import-review">
      <p className="font-semibold">{isPlan ? tr("Suggested focus blocks") : isClasses ? tr("Your classes") : tr("Your schedule")}</p>
      {!isPlan && !isClasses && (
        <label className="block"><span className="label">{tr("For which day?")}</span>
          <input type="date" className="input" value={date} disabled={saved !== null || declined} onChange={(e) => e.target.value && setDate(e.target.value)} aria-label={tr("For which day")} />
        </label>
      )}
      <ul className="space-y-2">
        {items.map((it, k) => {
          const weekly = !!it.repeat_days?.length
          return (
            <li key={k} className={clsx('rounded-2xl bg-soft p-3', !it.on && 'opacity-50')}>
              <div className="flex items-center gap-2">
                {adjust && <input type="checkbox" checked={it.on} onChange={(e) => set(k, { on: e.target.checked })} aria-label={tr("Include {it}", { it: it.title })} className="h-5 w-5 accent-[var(--accent)]" />}
                {adjust ? <input className="input !min-h-9 min-w-0 flex-1 !rounded-xl !px-2.5 !py-1 font-semibold" value={it.title} maxLength={120} onChange={(e) => set(k, { title: e.target.value })} aria-label={tr("Title")} />
                  : <span className={clsx('min-w-0 flex-1 font-semibold', (!it.on || declined) && 'line-through')}>{it.title}</span>}
              </div>
              {adjust ? <div className="mt-2 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 pl-7 text-sm">
                <input type="time" className="input !min-h-9 min-w-0 !rounded-xl !px-1.5 !py-1 !text-[13px] tabular-nums" value={toHHMM(it.time)} onChange={(e) => set(k, { time: e.target.value })} aria-label={tr("{it} start", { it: it.title })} />
                <span className="text-muted">{tr("to")}</span>
                <input type="time" className="input !min-h-9 min-w-0 !rounded-xl !px-1.5 !py-1 !text-[13px] tabular-nums" value={toHHMM(it.end_time)} onChange={(e) => set(k, { end_time: e.target.value })} aria-label={tr("{it} end", { it: it.title })} />
              </div> : <p className="mt-0.5 text-sm">{timeLabel(toHHMM(it.time))} – {timeLabel(toHHMM(it.end_time))}</p>}
              <p className={clsx('mt-1 text-xs text-muted', adjust && 'pl-7')}>
                {weekly
                  ? `Weekly · ${it.repeat_days!.map((d) => DAY_NAMES[d]).join(', ')}${it.from ? ` · from ${format(parseISO(it.from), 'MMM d')}` : ''}${it.until ? ` · until ${format(parseISO(it.until), 'MMM d')}` : ''}`
                  : tr("One time · {tz}", { tz: isPlan || !it.date || it.date === turn.forDate ? dayName(date, tz) : dayName(it.date, tz) })}
              </p>
              {isPlan && saved !== null && it.on && /focus/i.test(it.title) && (
                <Link to="/focus" className="mt-2 inline-flex items-center gap-1.5 text-sm font-semibold text-accent"><Timer className="h-4 w-4" />{tr("Start focus")}</Link>
              )}
            </li>
          )
        })}
      </ul>
      {!isPlan && !isClasses && saved === null && !declined && <Toggle checked={replace} onChange={setReplace} label={tr("Clear my other busy times {tz} first", { tz: dayName(date, tz) === 'today' || dayName(date, tz) === 'tomorrow' ? dayName(date, tz) : tr("that day") })} description={tr("Only one-time busy times on that day. Weekly schedules stay.")} />}
      {saved !== null ? (
        <Link to="/schedule" className="inline-flex items-center gap-1.5 text-sm font-semibold"><Check className="h-4 w-4" />{tr("Added")} {saved} {tr("· See my schedule")}</Link>
      ) : declined ? (
        <div className="flex items-center gap-3 text-sm text-muted">{tr("Declined")}<button className="font-semibold text-accent" onClick={() => onDecline(false)}>{tr("Undo")}</button></div>
      ) : (
        <AcceptBar busy={saving} disabled={!chosen.length} editing={adjust} acceptLabel={chosen.length > 1 ? tr("Accept {chosen}", { chosen: chosen.length }) : tr("Accept")}
          onAccept={save} onAdjust={() => setAdjust(!adjust)} onDecline={() => { setAdjust(false); onDecline(true) }} />
      )}
      <p className="text-xs text-muted">{tr("Your family sees these as busy times. Nothing is saved until you tap Accept.")}</p>
    </div>
  )
}

/** "Is this correct?" with Accept / Adjust / Decline, under every suggestion. */
function AcceptBar({ busy, disabled, editing, onAccept, onAdjust, onDecline, acceptLabel = 'Accept' }:
  { busy?: boolean; disabled?: boolean; editing: boolean; onAccept: () => void; onAdjust: () => void; onDecline: () => void; acceptLabel?: string }) {
  return (
    <div className="mt-3 border-t border-line pt-3">
      <p className="mb-2 text-sm font-medium">{editing ? tr("Change anything above, then accept.") : tr("Is this correct?")}</p>
      <div className="grid grid-cols-[1.3fr_1fr_1fr] gap-2">
        <Button size="sm" onClick={onAccept} loading={busy} disabled={disabled}><Check className="h-4 w-4" />{acceptLabel}</Button>
        <Button size="sm" variant="secondary" onClick={onAdjust} aria-pressed={editing}><Pencil className="h-3.5 w-3.5" />{editing ? tr("Done") : tr("Adjust")}</Button>
        <Button size="sm" variant="ghost" onClick={onDecline}><X className="h-4 w-4" />{tr("Decline")}</Button>
      </div>
    </div>
  )
}
