import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { Session } from '@supabase/supabase-js'
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { supabase } from '../lib/supabase'
import { must } from '../lib/errors'
import type { Household, Member, Pet } from '../lib/types'
import { applyLang } from '../lib/i18n'

interface Ctx {
  session: Session | null
  authLoading: boolean
  households: Household[]
  householdsLoading: boolean
  household: Household | null
  setHouseholdId: (id: string) => void
  members: Member[]
  adults: Member[]
  children: Member[]
  pets: Pet[]
  me: Member | null
  isAdmin: boolean
  tz: string
  memberById: (id: string | null | undefined) => Member | undefined
  refreshHouseholds: () => Promise<unknown>
}

const HouseholdContext = createContext<Ctx | null>(null)
const STORAGE_KEY = 'homebase.household'

// Tables whose changes should refresh cached data. Realtime respects RLS, so people only
// receive changes for households they belong to.
const LIVE_TABLES: Record<string, string[]> = {
  households: ['households'],
  household_members: ['members'],
  pets: ['pets', 'pet-status'],
  calendar_events: ['events', 'busy'],
  availability_blocks: ['blocks', 'busy', 'suggest', 'available-now'],
  recurring_schedules: ['schedules', 'busy', 'suggest', 'available-now'],
  schedule_exceptions: ['schedules', 'busy', 'suggest'],
  tasks: ['tasks', 'task', 'busy', 'suggest', 'pet-status', 'available-now', 'chat-tasks'],
  task_requests: ['requests', 'tasks', 'task', 'chat-tasks'],
  routine_breaks: ['breaks', 'tasks', 'series'],
  task_series: ['series'],
  series_requests: ['series-requests', 'series'],
  // a delete hides the row from others (RLS), so the activity log is what tells their lists to refresh
  task_activity: ['activity', 'tasks', 'deleted'],
  task_comments: ['comments'],
  attachments: ['attachments'],
  dog_care_logs: ['dog-logs', 'pet-status'],
  notifications: ['notifications'],
  chat_threads: ['chats'],
  chat_members: ['chats', 'chat-members'],
  chat_messages: ['chats', 'chat-messages'],
  chat_reactions: ['chat-reactions'],
  chat_poll_votes: ['chat-votes'],
  focus_sessions: ['focus', 'busy', 'blocks', 'available-now'],
}

export function HouseholdProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient()
  const [session, setSession] = useState<Session | null>(null)
  const [authLoading, setAuthLoading] = useState(true)
  const [householdId, setHouseholdIdState] = useState<string | null>(() => localStorage.getItem(STORAGE_KEY))

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => { setSession(data.session); setAuthLoading(false) })
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => {
      setSession(s)
      if (!s) qc.clear()
    })
    return () => sub.subscription.unsubscribe()
  }, [qc])

  const uid = session?.user.id
  const householdsQ = useQuery({
    queryKey: ['households', uid],
    enabled: !!uid,
    queryFn: async () => must(await supabase.from('households').select('*').order('created_at')) as Household[],
  })
  const households = householdsQ.data ?? []
  const household = households.find((h) => h.id === householdId) ?? households.find((h) => !h.is_demo) ?? households[0] ?? null
  const hid = household?.id

  const membersQ = useQuery({
    queryKey: ['members', hid],
    enabled: !!hid,
    queryFn: async () => must(await supabase.from('household_members').select('*').eq('household_id', hid!).order('created_at')) as Member[],
  })
  const petsQ = useQuery({
    queryKey: ['pets', hid],
    enabled: !!hid,
    queryFn: async () => must(await supabase.from('pets').select('*').eq('household_id', hid!).order('created_at')) as Pet[],
  })

  // Live updates for everything in this household.
  useEffect(() => {
    if (!hid) return
    const channel = supabase.channel(`household:${hid}`)
    for (const table of Object.keys(LIVE_TABLES)) {
      channel.on('postgres_changes',
        { event: '*', schema: 'public', table, filter: table === 'households' ? `id=eq.${hid}` : `household_id=eq.${hid}` },
        () => { for (const key of LIVE_TABLES[table]) qc.invalidateQueries({ queryKey: [key] }) })
    }
    channel.subscribe()
    // catch up after the phone wakes up or the tab comes back
    const onVisible = () => { if (document.visibilityState === 'visible') qc.invalidateQueries() }
    document.addEventListener('visibilitychange', onVisible)
    return () => { supabase.removeChannel(channel); document.removeEventListener('visibilitychange', onVisible) }
  }, [hid, qc])

  // speak each person's language: follow the one saved on their member row (reloads once if it changed)
  const myLang = (membersQ.data ?? []).find((m) => m.user_id === uid)?.language
  useEffect(() => { if (myLang) applyLang(myLang) }, [myLang])

  const value = useMemo<Ctx>(() => {
    const members = membersQ.data ?? []
    const me = members.find((m) => m.user_id === uid) ?? null
    return {
      session, authLoading,
      households, householdsLoading: householdsQ.isLoading,
      household,
      setHouseholdId: (id) => { localStorage.setItem(STORAGE_KEY, id); setHouseholdIdState(id) },
      members,
      adults: members.filter((m) => m.kind === 'adult'),
      children: members.filter((m) => m.kind === 'child'),
      pets: petsQ.data ?? [],
      me,
      isAdmin: me?.role === 'admin',
      tz: household?.timezone ?? 'America/Los_Angeles',
      memberById: (id) => members.find((m) => m.id === id),
      refreshHouseholds: () => householdsQ.refetch(),
    }
  }, [session, authLoading, households, householdsQ, household, membersQ.data, petsQ.data, uid])

  return <HouseholdContext.Provider value={value}>{children}</HouseholdContext.Provider>
}

export function useHousehold() {
  const ctx = useContext(HouseholdContext)
  if (!ctx) throw new Error('useHousehold outside provider')
  return ctx
}

/** Like useHousehold, but for screens that only render once a household is loaded. */
export function useHH() {
  const ctx = useHousehold()
  if (!ctx.household) throw new Error('no household')
  return { ...ctx, household: ctx.household, hid: ctx.household.id }
}

/** Re-render every `ms` so countdowns stay fresh. */
export function useNow(ms = 30000) {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), ms)
    return () => clearInterval(t)
  }, [ms])
  return now
}
