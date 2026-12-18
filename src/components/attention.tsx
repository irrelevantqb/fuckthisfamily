import { useQuery } from '@tanstack/react-query'
import { addDays } from 'date-fns'
import { format } from '../lib/dates'
import { AlertTriangle, ChevronRight, UserRoundSearch } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { useHH } from '../app/household'
import { supabase } from '../lib/supabase'
import { must } from '../lib/errors'
import { inTz, nowIn } from '../lib/time'
import { SectionTitle } from './ui'
import { tr } from '../lib/i18n'

export type Attention = {
  task_id: string; series_id: string; title: string; due_at: string; ends_at: string; problem: 'uncovered' | 'clash'
  member_id: string | null; waiting_for: string | null; clash_title: string | null; clash_starts: string | null; clash_ends: string | null
}

export function useRoutineAttention(hid: string | undefined, days = 7) {
  return useQuery({
    queryKey: ['attention', hid, days],
    enabled: !!hid,
    staleTime: 60_000,
    queryFn: async () => {
      const from = new Date().toISOString(), to = addDays(new Date(), days).toISOString()
      return must(await supabase.rpc('routine_attention', { p_household: hid, p_from: from, p_to: to })) as Attention[]
    },
  })
}

/** Home: routines this week with days that have no one yet, or whose owner has something else then.
 *  One row per routine and problem ("Tomorrow 8:40 AM + 4 more days"); tapping opens the routine. */
export function RoutineAttentionCard() {
  const { hid, tz, me, memberById } = useHH()
  const q = useRoutineAttention(hid)
  const [all, setAll] = useState(false)
  const groups = new Map<string, Attention[]>()
  for (const r of q.data ?? []) {
    const k = `${r.series_id}|${r.problem}|${r.member_id ?? ''}|${r.clash_title ?? ''}|${r.waiting_for ?? ''}`
    groups.set(k, [...(groups.get(k) ?? []), r])
  }
  const rows = [...groups.values()].map((g) => g.sort((a, b) => a.due_at.localeCompare(b.due_at)))
    .sort((a, b) => rank(a[0], me?.id) - rank(b[0], me?.id) || a[0].due_at.localeCompare(b[0].due_at))
  if (!rows.length) return null
  const shown = all ? rows : rows.slice(0, 3)
  const when = (iso: string) => {
    const d = inTz(iso, tz), today = nowIn(tz)
    const day = format(d, 'yyyy-MM-dd') === format(today, 'yyyy-MM-dd') ? tr("Today") : format(d, 'yyyy-MM-dd') === format(addDays(today, 1), 'yyyy-MM-dd') ? tr("Tomorrow") : format(d, 'EEE')
    return `${day} ${format(d, 'h:mm a')}`
  }
  return (
    <div data-testid="attention">
      <SectionTitle action={rows.length > 3 && <button className="font-semibold" onClick={() => setAll(!all)}>{all ? tr("Less") : tr("All {rows}", { rows: rows.length })}</button>}>{tr("This week’s routines")}</SectionTitle>
      <div className="glass divide-y divide-line overflow-hidden rounded-[24px]">
        {shown.map((g) => {
          const r = g[0], clash = r.problem === 'clash'
          const who = clash ? (r.member_id === me?.id ? 'your' : `${memberById(r.member_id)?.display_name ?? 'their'}’s`) : ''
          const sub = clash
            ? tr("overlaps {who} {clash_title} ({tz}–{tz2})", { who: who, clash_title: r.clash_title, tz: format(inTz(r.clash_starts!, tz), 'h:mm'), tz2: format(inTz(r.clash_ends!, tz), 'h:mm a') })
            : r.waiting_for ? tr("waiting for {waiting_for}", { waiting_for: memberById(r.waiting_for)?.display_name ?? tr("an answer") }) : tr("no one yet")
          return (
            <Link key={r.task_id + r.problem} to={`/routines/${r.series_id}`} className="flex items-center gap-3 p-3.5 pr-3 active:bg-soft">
              <span className={clashColor(clash)}>{clash ? <AlertTriangle className="h-5 w-5" /> : <UserRoundSearch className="h-5 w-5" />}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{r.title}</span>
                <span className="block text-[13px] leading-snug text-muted">{when(r.due_at)}{g.length > 1 ? tr(" + {v} more day{v2}", { v: g.length - 1, v2: g.length > 2 ? 's' : '' }) : ''} · {sub}</span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-muted" />
            </Link>
          )
        })}
      </div>
    </div>
  )
}

const rank = (r: Attention, me?: string) => r.problem === 'clash' && r.member_id === me ? 0 : r.problem === 'uncovered' ? 1 : 2
const clashColor = (clash: boolean) => `flex h-11 w-11 shrink-0 items-center justify-center rounded-full ${clash ? 'bg-amber-500/15 text-amber-600' : 'bg-soft text-ink'}`
