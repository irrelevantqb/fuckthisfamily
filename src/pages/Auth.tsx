import { useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { supabase } from '../lib/supabase'
import { errorMessage } from '../lib/errors'
import { Button, Field, Segmented } from '../components/ui'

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

  return (
    <div className="safe-top mx-auto flex min-h-dvh max-w-md flex-col justify-center px-5 py-10">
      <div className="mb-8 text-center">
        <img src="/icon.svg" alt="" className="mx-auto mb-3 h-16 w-16" />
        <h1 className="text-3xl font-extrabold tracking-tight">Homebase</h1>
        <p className="muted mt-1">{inviteMode ? 'You’ve been invited to join your family on Homebase.' : 'Your family’s shared brain: who’s doing what, and when.'}</p>
      </div>
      {sent ? (
        <div className="card text-center">
          <p className="font-semibold">{sent}</p>
          <Button variant="ghost" className="mt-3" onClick={() => setSent(null)}>Back</Button>
        </div>
      ) : (
        <form onSubmit={submit} className="card space-y-1">
          <div className="mb-4">
            <Segmented value={mode} onChange={setMode} options={[
              { value: 'signin', label: 'Sign in' }, { value: 'signup', label: 'Create account' }, { value: 'magic', label: 'Email link' },
            ]} />
          </div>
          {mode === 'signup' && (
            <Field label="Your name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} required autoComplete="given-name" /></Field>
          )}
          <Field label="Email"><input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" /></Field>
          {mode !== 'magic' && (
            <Field label="Password" hint={mode === 'signup' ? 'At least 8 characters.' : undefined}>
              <input className="input" type="password" value={password} minLength={mode === 'signup' ? 8 : undefined}
                onChange={(e) => setPassword(e.target.value)} required autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} />
            </Field>
          )}
          <Button type="submit" size="lg" className="w-full" loading={busy}>
            {mode === 'signin' ? 'Sign in' : mode === 'signup' ? 'Create account' : 'Email me a link'}
          </Button>
        </form>
      )}
      <p className="muted mt-6 text-center text-xs">Your family’s information is private to your household and never used to train AI models.</p>
    </div>
  )
}
