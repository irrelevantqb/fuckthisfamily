import { useState } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import { Home, Sparkles } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { errorMessage, must } from '../lib/errors'
import { allTimezones, browserTimezone } from '../lib/time'
import { Button, Card, Field } from '../components/ui'
import { useHousehold } from '../app/household'
import { COLORS } from '../lib/colors'
import { tr } from '../lib/i18n'

export default function Onboarding() {
  const { session, setHouseholdId, refreshHouseholds, households } = useHousehold()
  const nav = useNavigate()
  const [name, setName] = useState('')
  const [displayName, setDisplayName] = useState((session?.user.user_metadata?.display_name as string) ?? '')
  const [tz, setTz] = useState(browserTimezone())
  const [color, setColor] = useState(COLORS[0])
  const [busy, setBusy] = useState<'create' | 'demo' | null>(null)

  async function create() {
    setBusy('create')
    try {
      const id = must(await supabase.rpc('create_household', { p_name: name, p_timezone: tz, p_display_name: displayName, p_color: color })) as string
      setHouseholdId(id)
      await refreshHouseholds()
      toast.success(tr("Your household is ready. Invite your family from Settings."))
      nav('/settings/family')
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(null) }
  }
  async function demo() {
    setBusy('demo')
    try {
      const id = must(await supabase.rpc('create_demo_household', { p_timezone: tz })) as string
      setHouseholdId(id)
      await refreshHouseholds()
      toast.success(tr("Demo household created. Everything in it is sample data."))
      nav('/')
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(null) }
  }

  return (
    <div className="safe-top mx-auto max-w-md px-5 py-10">
      <img src="/icon.svg" alt="" className="mb-3 h-12 w-12" />
      <h1 className="font-display text-[34px] font-normal">{tr("Welcome to Homebase")}</h1>
      <p className="muted mt-1">{tr("Set up your household. Family members join with an invite link — no app store needed.")}</p>
      <Card className="mt-6">
        <div className="mb-3 flex items-center gap-2 font-semibold"><Home className="h-5 w-5 text-ink" />{tr("Create your household")}</div>
        <Field label={tr("Household name")}><input className="input" placeholder={tr("The Nguyen Family")} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label={tr("Your name")}><input className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} /></Field>
        <Field label={tr("Your color")}>
          <div className="flex flex-wrap gap-2">
            {COLORS.map((c) => (
              <button key={c} type="button" aria-label={tr("Color {c}", { c: c })} onClick={() => setColor(c)}
                className={`h-9 w-9 rounded-full ring-offset-2 ring-offset-canvas ${color === c ? 'ring-2 ring-accent' : ''}`} style={{ background: c }} />
            ))}
          </div>
        </Field>
        <Field label={tr("Time zone")} hint={tr("Reminders and schedules use this time zone, including daylight-saving changes.")}>
          <select className="input" value={tz} onChange={(e) => setTz(e.target.value)}>
            {allTimezones().map((z) => <option key={z}>{z}</option>)}
          </select>
        </Field>
        <Button size="lg" className="w-full" onClick={create} loading={busy === 'create'} disabled={!name.trim() || !displayName.trim()}>{tr("Create household")}</Button>
      </Card>
      <Card className="mt-4">
        <div className="mb-1 flex items-center gap-2 font-semibold"><Sparkles className="h-5 w-5 text-violet-500" />{tr("Just looking?")}</div>
        <p className="muted mb-3 text-sm">{tr("Explore a sample family (2 parents, 3 kids, a corgi). It’s clearly labelled as demo data and kept separate from any real household.")}</p>
        <Button variant="secondary" className="w-full" onClick={demo} loading={busy === 'demo'}>{tr("Try with demo data")}</Button>
      </Card>
      {households.length > 0 && <Button variant="ghost" className="mt-4 w-full" onClick={() => nav('/')}>{tr("Back")}</Button>}
      <Button variant="ghost" className="mt-2 w-full" onClick={() => supabase.auth.signOut()}>{tr("Sign out")}</Button>
    </div>
  )
}
