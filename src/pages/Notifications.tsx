import { useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Bell, CheckCheck, Trash2 } from 'lucide-react'
import { useEffect } from 'react'
import { useNavigate } from 'react-router'
import { useHH } from '../app/household'
import { Button, Empty, PageHeader, Spinner } from '../components/ui'
import { useNotifications } from '../lib/queries'
import { supabase } from '../lib/supabase'
import { fmtWhen } from '../lib/time'
import { showError } from '../lib/errors'
import { getLang, tr } from '../lib/i18n'
import { viNotify } from '../../supabase/functions/_shared/vi_notify.ts'

const note = (s: string | null) => (getLang() === 'vi' ? viNotify(s) : s ?? '')

export default function NotificationsPage() {
  const { hid, me, tz } = useHH()
  const nav = useNavigate()
  const qc = useQueryClient()
  const { data, isLoading } = useNotifications(me?.id)
  const unread = (data ?? []).filter((n) => !n.read_at)
  async function markAll() {
    await supabase.rpc('mark_notifications_read', { p_household: hid, p_ids: null })
    qc.invalidateQueries({ queryKey: ['notifications'] })
  }
  async function clearAll() {
    if (!confirm(tr("Clear all notifications? Chats are not affected."))) return
    const { error } = await supabase.rpc('clear_notifications', { p_household: hid })
    if (error) return showError(error)
    qc.invalidateQueries({ queryKey: ['notifications'] })
  }
  // opening the inbox marks everything as seen after a moment
  useEffect(() => {
    if (!unread.length) return
    const t = setTimeout(markAll, 2500)
    return () => clearTimeout(t)
  }, [unread.length]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div>
      <PageHeader title={tr("Notifications")} subtitle={tr("Reminders and updates for you")} action={unread.length > 0 ? <Button variant="ghost" size="sm" onClick={markAll}><CheckCheck className="h-4 w-4" />{tr("Mark read")}</Button>
        : (data ?? []).length > 0 && <Button variant="ghost" size="sm" onClick={clearAll}><Trash2 className="h-4 w-4" />{tr("Clear all")}</Button>} />
      {isLoading ? <Spinner /> : !data?.length ? (
        <Empty icon={<Bell className="h-8 w-8" />} title={tr("No notifications yet")}>{tr("Requests, reminders and daily briefings will appear here.")}</Empty>
      ) : (
        <div className="card divide-y divide-line p-0">
          {data.map((n) => (
            <button key={n.id} onClick={() => n.url && nav(n.url)} className={clsx('flex w-full items-start gap-3 px-4 py-3 text-left', !n.read_at && 'bg-soft')}>
              <span className={clsx('mt-1.5 h-2 w-2 shrink-0 rounded-full', n.read_at ? 'bg-transparent' : 'bg-accent')} />
              <span className="min-w-0 flex-1">
                <span className="block font-semibold">{note(n.title)}</span>
                {n.body && <span className="muted block whitespace-pre-line text-sm">{note(n.body)}</span>}
                <span className="muted mt-0.5 block text-xs">{fmtWhen(n.created_at, tz)}{n.push_status === 'quiet' && ' · held while you focused'}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
