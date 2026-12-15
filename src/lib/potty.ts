// Mirror of the database's potty arithmetic (public.pet_status) for instant UI feedback.
// The database remains the source of truth for reminders.
export interface PottyLog { occurred_at: string; success: boolean }

export function pottyTimes(logs: PottyLog[], intervalMin: number, retryMin: number) {
  const sorted = [...logs].sort((a, b) => +new Date(b.occurred_at) - +new Date(a.occurred_at))
  const lastSuccess = sorted.find((l) => l.success) ?? null
  const lastOuting = sorted[0] ?? null
  const dueAt = lastSuccess ? new Date(+new Date(lastSuccess.occurred_at) + intervalMin * 60000) : null
  const retryAt = lastOuting && !lastOuting.success &&
    (!lastSuccess || +new Date(lastOuting.occurred_at) > +new Date(lastSuccess.occurred_at))
    ? new Date(+new Date(lastOuting.occurred_at) + retryMin * 60000) : null
  return { lastSuccess, lastOuting, dueAt, retryAt, nextAt: retryAt ?? dueAt }
}

export function countdown(target: string | Date | null, now = new Date()) {
  if (!target) return { label: 'Not scheduled', overdue: false, fraction: 0 }
  const ms = +new Date(target) - +now
  const overdue = ms < 0
  const abs = Math.abs(ms)
  const h = Math.floor(abs / 3600000), m = Math.floor((abs % 3600000) / 60000)
  const span = h ? `${h}h ${m}m` : `${m}m`
  return { label: overdue ? `${span} overdue` : span, overdue, ms }
}
