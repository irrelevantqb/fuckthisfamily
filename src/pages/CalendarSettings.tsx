import { useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { CalendarDays, Check, RefreshCw } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { useHH } from '../app/household'
import { Button, Card, List, PageHeader, SectionTitle, Segmented, Spinner, Toggle } from '../components/ui'
import { callFunction, supabase } from '../lib/supabase'
import { must, showError } from '../lib/errors'
import { relative } from '../lib/time'

interface Conn { connected: boolean; google_email: string | null; calendar_ids: string[]; share_details: boolean; export_tasks: boolean; last_synced_at: string | null; last_error: string | null }
interface GCal { id: string; name: string; primary: boolean }

const ERRORS: Record<string, string> = {
  cancelled: 'Google connection was cancelled.',
  expired: 'That took too long. Please try again.',
  google: 'Google didn’t finish connecting. Please try again.',
  scopes: 'Please allow Homebase to see your calendar, then try again.',
  setup: 'Google Calendar isn’t set up yet.',
}

export function useFnConfigured(name: 'google-calendar' | 'ai') {
  return useQuery({
    queryKey: ['fn-config', name], staleTime: 10 * 60000, retry: false,
    queryFn: async () => (await callFunction<{ configured: boolean }>(name, { action: 'config' })).configured,
  })
}

export function useCalendarConnection(hid: string | undefined) {
  return useQuery({
    queryKey: ['gcal', hid], enabled: !!hid,
    queryFn: async () => ((must(await supabase.rpc('my_calendar_connection', { p_household: hid })) as Conn[])[0] ?? null),
  })
}

export default function CalendarSettings() {
  const { hid } = useHH()
  const qc = useQueryClient()
  const [params, setParams] = useSearchParams()
  const configured = useFnConfigured('google-calendar')
  const connQ = useCalendarConnection(hid)
  const c = connQ.data
  const [busy, setBusy] = useState<string | null>(null)
  const calsQ = useQuery({
    queryKey: ['gcal-list', hid, !!c], enabled: !!c, retry: false,
    queryFn: async () => (await callFunction<{ calendars: GCal[] }>('google-calendar', { action: 'calendars', household: hid })).calendars,
  })

  useEffect(() => {
    if (params.get('connected')) toast.success(params.get('sync') === 'failed' ? 'Connected. The first sync had a problem; tap Sync now.' : 'Google Calendar connected', { id: 'gcal-result' })
    const e = params.get('error')
    if (e) toast.error(ERRORS[e] ?? 'Couldn’t connect Google Calendar.', { id: 'gcal-result' })
    if (params.size) setParams({}, { replace: true })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = () => { ['gcal', 'events', 'busy', 'suggest'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })) }
  async function run(label: string, f: () => Promise<unknown>, done?: string) {
    setBusy(label)
    try { await f(); refresh(); if (done) toast.success(done) } catch (e) { showError(e) } finally { setBusy(null) }
  }
  const connect = () => run('connect', async () => {
    const { url } = await callFunction<{ url: string }>('google-calendar', { action: 'start', household: hid })
    window.location.href = url
  })
  const sync = (done = 'Synced') => run('sync', async () => {
    const r = await callFunction<{ ok: boolean; error?: string }>('google-calendar', { action: 'sync', household: hid })
    if (!r.ok) throw new Error(r.error ?? 'Sync failed')
  }, done)
  const setOpt = (opts: Record<string, unknown>, done: string) => run('opt', async () => {
    must(await supabase.rpc('set_calendar_options', { p_household: hid, ...opts }))
    const r = await callFunction<{ ok: boolean; error?: string }>('google-calendar', { action: 'sync', household: hid })
    if (!r.ok) throw new Error(r.error ?? 'Sync failed')
  }, done)
  const disconnect = () => { if (confirm('Disconnect Google Calendar? Your Google events leave Homebase and the Homebase calendar is removed from your Google account.')) run('disconnect', () => callFunction('google-calendar', { action: 'disconnect', household: hid }), 'Disconnected') }

  if (connQ.isLoading || configured.isLoading) return <><PageHeader title="Google Calendar" back="/settings" /><Spinner /></>

  return (
    <div className="pb-8">
      <PageHeader title="Google Calendar" subtitle="See your Google events here, and your tasks in Google" back="/settings" />
      {!c ? (
        <>
          <Card className="text-center">
            <CalendarDays className="mx-auto mb-2 h-10 w-10" />
            <p className="text-[15px]">Connect your Google Calendar so:</p>
            <ul className="mx-auto mt-2 max-w-xs space-y-1 text-left text-sm text-muted">
              <li>• the family sees when you’re busy (just “Busy”, not what it is)</li>
              <li>• “Whoever’s free” skips you when you have plans</li>
              <li>• your Homebase tasks show up in Google, in their own “Homebase” calendar</li>
            </ul>
            <Button size="lg" className="mt-5 w-full" onClick={connect} loading={busy === 'connect'} disabled={configured.data === false}>Connect Google Calendar</Button>
            {configured.data === false && <p className="mt-3 text-sm text-muted">Not set up yet. The person who runs Homebase needs to add the Google keys first.</p>}
          </Card>
          <p className="mt-4 px-1 text-xs text-muted">Google will show a “Google hasn’t verified this app” screen. Tap <b>Advanced</b>, then <b>Go to Homebase</b>. Homebase only reads your calendar and only edits the “Homebase” calendar it creates.</p>
        </>
      ) : (
        <>
          <Card>
            <div className="text-sm text-muted">Connected as</div>
            <div className="text-[17px] font-semibold">{c.google_email ?? 'Google account'}</div>
            <div className={clsx('mt-1 text-sm', c.last_error ? 'text-danger' : 'text-muted')}>
              {c.last_error ?? (c.last_synced_at ? `Synced ${relative(c.last_synced_at)}` : 'Not synced yet')}
            </div>
            <div className="mt-4 grid grid-cols-2 gap-2.5">
              <Button variant="secondary" onClick={() => sync()} loading={busy === 'sync'}><RefreshCw className="h-4 w-4" />Sync now</Button>
              <Button variant="secondary" className="text-danger" onClick={disconnect} loading={busy === 'disconnect'}>Disconnect</Button>
            </div>
          </Card>

          <SectionTitle>What the family sees</SectionTitle>
          <Segmented value={c.share_details ? 'details' : 'busy'} onChange={(v) => setOpt({ p_share: v === 'details' }, v === 'details' ? 'The family now sees event names' : 'The family now sees just “Busy”')}
            options={[{ value: 'busy', label: 'Just “Busy”' }, { value: 'details', label: 'Event names' }]} />

          <SectionTitle>Homebase → Google</SectionTitle>
          <Card className="py-1">
            <Toggle checked={c.export_tasks} onChange={(v) => setOpt({ p_export: v }, v ? 'Your tasks will show in Google Calendar' : 'Homebase calendar removed from Google')}
              label="Put my tasks in Google Calendar" description="Tasks you’re doing and asks waiting on you, in a “Homebase” calendar. Updates within a minute." />
          </Card>

          <SectionTitle>Google → Homebase</SectionTitle>
          {calsQ.isLoading ? <Spinner /> : calsQ.error ? <p className="px-1 text-sm text-danger">{(calsQ.error as Error).message}</p> : (
            <List>
              {(calsQ.data ?? []).map((g) => {
                const on = c.calendar_ids.includes(g.id)
                return (
                  <button key={g.id} disabled={busy === 'opt'} onClick={() => {
                    const next = on ? c.calendar_ids.filter((x) => x !== g.id) : [...c.calendar_ids, g.id]
                    if (!next.length) { toast.error('Keep at least one calendar'); return }
                    setOpt({ p_calendar_ids: next }, on ? `${g.name} removed` : `${g.name} added`)
                  }} className="flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left active:bg-soft">
                    <span className={clsx('flex h-6 w-6 shrink-0 items-center justify-center rounded-md border', on ? 'border-accent bg-accent text-accent-fg' : 'border-line-strong')}>{on && <Check className="h-4 w-4" />}</span>
                    <span className="flex-1"><span className="font-medium">{g.name}</span>{g.primary && <span className="ml-2 text-xs text-muted">main</span>}</span>
                  </button>
                )
              })}
            </List>
          )}
          <p className="mt-2 px-1 text-xs text-muted">Checked calendars count as busy time. Events marked “Free” in Google and all-day events don’t block you.</p>
        </>
      )}
    </div>
  )
}
