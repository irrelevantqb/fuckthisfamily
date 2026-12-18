import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { toast } from 'sonner'
import { supabase } from '../lib/supabase'
import { errorMessage, must } from '../lib/errors'
import { Button, Card, Field, Spinner } from '../components/ui'
import { useHousehold } from '../app/household'
import { COLORS } from '../lib/colors'
import { tr } from '../lib/i18n'

export default function JoinPage() {
  const { token = '' } = useParams()
  const { session, setHouseholdId, refreshHouseholds } = useHousehold()
  const nav = useNavigate()
  const [name, setName] = useState((session?.user.user_metadata?.display_name as string) ?? '')
  const [color, setColor] = useState(COLORS[1])
  const [busy, setBusy] = useState(false)
  const [touched, setTouched] = useState(false)
  const preview = useQuery({
    queryKey: ['invite', token],
    queryFn: async () => (must(await supabase.rpc('preview_invitation', { p_token: token })) as {
      household_name: string | null; invited_name: string | null; valid: boolean; reason: string | null }[])[0],
  })
  if (preview.isLoading) return <Spinner label={tr("Checking your invitation…")} />
  const p = preview.data
  if (p?.invited_name && !name && !touched) { setTouched(true); setName(p.invited_name) }

  async function accept() {
    setBusy(true)
    try {
      const hid = must(await supabase.rpc('accept_invitation', { p_token: token, p_display_name: name, p_color: color })) as string
      setHouseholdId(hid)
      await refreshHouseholds()
      toast.success(tr("Welcome to {household_name}!", { household_name: p?.household_name }))
      nav('/', { replace: true })
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }

  return (
    <div className="safe-top mx-auto max-w-md px-5 py-12">
      <img src="/icon.svg" alt="" className="mb-3 h-12 w-12" />
      {!p?.valid ? (
        <Card>
          <h1 className="font-display text-2xl font-normal">{tr("Invitation unavailable")}</h1>
          <p className="muted mt-1">{p?.reason ?? (preview.error ? errorMessage(preview.error) : tr("This link is not valid."))}</p>
          <p className="muted mt-2 text-sm">{tr("Ask your household administrator for a new link.")}</p>
          <Button className="mt-4 w-full" variant="secondary" onClick={() => nav('/', { replace: true })}>{tr("Go to Homebase")}</Button>
        </Card>
      ) : (
        <Card>
          <h1 className="font-display text-[30px] font-normal">{tr("Join")} {p.household_name}</h1>
          <p className="muted mb-4 mt-1">{tr("You’ll see the family schedule, tasks and dog care, and can accept requests for help.")}</p>
          <Field label={tr("Your name")}><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label={tr("Your color")}>
            <div className="flex flex-wrap gap-2">
              {COLORS.map((c) => (
                <button key={c} type="button" aria-label={tr("Color {c}", { c: c })} onClick={() => setColor(c)}
                  className={`h-9 w-9 rounded-full ring-offset-2 ring-offset-canvas ${color === c ? 'ring-2 ring-accent' : ''}`} style={{ background: c }} />
              ))}
            </div>
          </Field>
          <Button size="lg" className="w-full" onClick={accept} loading={busy}>{tr("Join household")}</Button>
        </Card>
      )}
    </div>
  )
}
