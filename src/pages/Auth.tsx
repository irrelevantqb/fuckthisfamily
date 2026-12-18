import { useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { supabase } from '../lib/supabase'
import { errorMessage } from '../lib/errors'
import { Button, Field, ThemePicker } from '../components/ui'
import { tr } from '../lib/i18n'

export default function AuthPage({ inviteMode }: { inviteMode?: boolean }) {
  const [mode, setMode] = useState<'signin' | 'signup' | 'magic'>(inviteMode ? 'signup' : 'signin')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState<string | null>(null)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    try {
      const redirect = window.location.origin + window.location.pathname
      if (mode === 'signin') {
        const { error } = await supabase.auth.signInWithPassword({ email, password })
        if (error) throw error
      } else if (mode === 'signup') {
        const { data, error } = await supabase.auth.signUp({
          email, password, options: { data: { display_name: name }, emailRedirectTo: redirect },
        })
        if (error) throw error
        if (!data.session) setSent('Check your email to confirm your account, then come back here.')
      } else {
        const { error } = await supabase.auth.signInWithOtp({ email, options: { emailRedirectTo: redirect } })
        if (error) throw error
        setSent('We emailed you a sign-in link. Open it on this device.')
      }
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const title = inviteMode ? tr("You’ve been invited") : mode === 'signup' ? tr("Create your account") : mode === 'magic' ? tr("Sign in with a link") : tr("Keep your family in sync.")
  return (
    <div className="safe-top mx-auto flex min-h-dvh max-w-md flex-col px-6 pb-8">
      <div className="flex items-center justify-center gap-2.5 pt-10">
        <img src="/icon.svg" alt="" className="h-9 w-9" />
        <span className="text-xl font-semibold tracking-tight">{tr("HOMEBASE")}</span>
      </div>
      <div className="flex flex-1 flex-col justify-center py-8">
        <h1 className="mb-8 text-center font-display text-[36px] font-normal leading-[1.15]">{title}</h1>
        {sent ? (
          <div className="text-center">
            <p className="text-[17px]">{sent}</p>
            <Button variant="secondary" size="lg" className="mt-6 w-full" onClick={() => setSent(null)}>{tr("Back")}</Button>
          </div>
        ) : (
          <form onSubmit={submit}>
            {mode === 'signup' && (
              <Field label={tr("Your name")}><input className="input" value={name} onChange={(e) => setName(e.target.value)} required autoComplete="given-name" /></Field>
            )}
            <Field label={tr("Email")}><input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" placeholder={tr("you@example.com")} /></Field>
            {mode !== 'magic' && (
              <Field label={tr("Password")} hint={mode === 'signup' ? tr("At least 8 characters.") : undefined}>
                <input className="input" type="password" value={password} minLength={mode === 'signup' ? 8 : undefined}
                  onChange={(e) => setPassword(e.target.value)} required autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} />
              </Field>
            )}
            <Button type="submit" size="lg" className="mt-2 w-full" loading={busy}>
              {mode === 'signin' ? tr("Sign in") : mode === 'signup' ? tr("Create account") : tr("Email me a link")}
            </Button>
          </form>
        )}
      </div>
      <p className="text-center text-[15px] text-muted">
        {mode === 'signin'
          ? <>{tr("No account?")} <button type="button" className="font-medium text-ink" onClick={() => setMode('signup')}>{tr("Create one")}</button></>
          : <>{tr("Already have an account?")} <button type="button" className="font-medium text-ink" onClick={() => setMode('signin')}>{tr("Sign in")}</button></>}
      </p>
      <div className="mx-auto mt-5 w-56"><ThemePicker /></div>
    </div>
  )
}
