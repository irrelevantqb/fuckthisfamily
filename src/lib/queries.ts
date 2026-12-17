import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { supabase } from './supabase'
import { must, showError } from './errors'
import type {
  AvailabilityBlock, CalendarEvent, ChatMessage, ChatOverview, Commitment, DogLog, NotificationRow, PetStatus, RecurringSchedule,
  ScheduleException, SeriesRequest, RoutineBreak, ChatReaction, ChatPollVote, ChatMemberRow, FocusSession, Suggestion, Task, TaskRequest, TaskSeries,
} from './types'

const OPEN = '(unassigned,requested,accepted,in_progress,declined,overdue)'

export function useTasks(hid: string | undefined) {
  return useQuery({
    queryKey: ['tasks', hid],
    enabled: !!hid,
    queryFn: async () => {
      const since = new Date(Date.now() - 14 * 86400000).toISOString()
      return must(await supabase.from('tasks').select('*').eq('household_id', hid!)
        .or(`status.in.${OPEN},due_at.gte.${since},completed_at.gte.${since}`)
        .order('due_at', { ascending: true, nullsFirst: false }).limit(1000)) as Task[]
    },
  })
}

export function useOpenRequests(hid: string | undefined) {
  return useQuery({
    queryKey: ['requests', hid],
    enabled: !!hid,
    queryFn: async () => must(await supabase.from('task_requests').select('*').eq('household_id', hid!)
      .in('status', ['pending', 'question', 'countered']).order('created_at')) as TaskRequest[],
  })
}

export function useSeries(hid: string | undefined) {
  return useQuery({
    queryKey: ['series', hid],
    enabled: !!hid,
    queryFn: async () => must(await supabase.from('task_series').select('*').eq('household_id', hid!)
      .eq('active', true).order('start_time')) as TaskSeries[],
  })
}

export function useSeriesRequests(hid: string | undefined) {
  return useQuery({
    queryKey: ['series-requests', hid],
    enabled: !!hid,
    queryFn: async () => must(await supabase.from('series_requests').select('*').eq('household_id', hid!)
      .eq('status', 'pending').order('created_at')) as SeriesRequest[],
  })
}

export function useEvents(hid: string | undefined, from: string, to: string) {
  return useQuery({
    queryKey: ['events', hid, from, to],
    enabled: !!hid,
    queryFn: async () => must(await supabase.from('calendar_events').select('*').eq('household_id', hid!)
      .lt('starts_at', to).gte('ends_at', from).order('starts_at')) as CalendarEvent[],
  })
}

export function useBusy(hid: string | undefined, from: string, to: string) {
  return useQuery({
    queryKey: ['busy', hid, from, to],
    enabled: !!hid,
    queryFn: async () => must(await supabase.rpc('household_busy', { p_household: hid, p_from: from, p_to: to })) as Commitment[],
  })
}

export function useSuggestions(hid: string | undefined, from: string | null, to: string | null, excludeTask?: string) {
  return useQuery({
    queryKey: ['suggest', hid, from, to, excludeTask],
    enabled: !!hid && !!from && !!to,
    queryFn: async () => must(await supabase.rpc('suggest_assignees', {
      p_household: hid, p_from: from, p_to: to, p_exclude_task: excludeTask ?? null,
    })) as Suggestion[],
  })
}

export function useAvailableNow(hid: string | undefined) {
  return useQuery({
    queryKey: ['available-now', hid],
    enabled: !!hid,
    refetchInterval: 5 * 60000,
    queryFn: async () => {
      const from = new Date().toISOString(), to = new Date(Date.now() + 60 * 60000).toISOString()
      return must(await supabase.rpc('suggest_assignees', { p_household: hid, p_from: from, p_to: to })) as Suggestion[]
    },
  })
}

export function usePetStatus(petId: string | undefined) {
  return useQuery({
    queryKey: ['pet-status', petId],
    enabled: !!petId,
    refetchInterval: 60000,
    queryFn: async () => {
      const rows = must(await supabase.rpc('pet_status', { p_pet: petId })) as PetStatus[]
      return rows[0] ?? null
    },
  })
}

export function useDogLogs(petId: string | undefined, limit = 50) {
  return useQuery({
    queryKey: ['dog-logs', petId, limit],
    enabled: !!petId,
    queryFn: async () => must(await supabase.from('dog_care_logs').select('*').eq('pet_id', petId!)
      .order('occurred_at', { ascending: false }).limit(limit)) as DogLog[],
  })
}

export function useNotifications(memberId: string | undefined) {
  return useQuery({
    queryKey: ['notifications', memberId],
    enabled: !!memberId,
    queryFn: async () => must(await supabase.from('notifications').select('*').eq('member_id', memberId!)
      .neq('kind', 'chat_message') // chat has its own badge
      .order('created_at', { ascending: false }).limit(100)) as NotificationRow[],
  })
}

export function useSchedules(hid: string | undefined) {
  return useQuery({
    queryKey: ['schedules', hid],
    enabled: !!hid,
    queryFn: async () => {
      const [s, e] = await Promise.all([
        supabase.from('recurring_schedules').select('*').eq('household_id', hid!).order('effective_from'),
        supabase.from('schedule_exceptions').select('*').eq('household_id', hid!).order('on_date'),
      ])
      return { schedules: must(s) as RecurringSchedule[], exceptions: must(e) as ScheduleException[] }
    },
  })
}

export function useBlocks(hid: string | undefined) {
  return useQuery({
    queryKey: ['blocks', hid],
    enabled: !!hid,
    queryFn: async () => must(await supabase.from('availability_blocks').select('*').eq('household_id', hid!)
      .gte('ends_at', new Date(Date.now() - 7 * 86400000).toISOString()).order('starts_at')) as AvailabilityBlock[],
  })
}

/** Open focus sessions in the family, plus everything I started in the last day (for "today" totals). */
export function useFocus(hid: string | undefined, meId: string | undefined) {
  return useQuery({
    queryKey: ['focus', hid, meId],
    enabled: !!hid,
    queryFn: async () => {
      const since = new Date(Date.now() - 36 * 3600000).toISOString()
      const rows = must(await supabase.from('focus_sessions').select('id,household_id,member_id,label,mode,started_at,planned_end,paused_at,paused_secs,ended_at,held_count')
        .eq('household_id', hid!).or(`ended_at.is.null,and(member_id.eq.${meId ?? '00000000-0000-0000-0000-000000000000'},started_at.gte.${since})`)
        .order('started_at', { ascending: false }).limit(200)) as FocusSession[]
      return { open: rows.filter((r) => !r.ended_at), mine: rows.filter((r) => r.member_id === meId) }
    },
  })
}

export function useChats(hid: string | undefined) {
  return useQuery({
    queryKey: ['chats', hid],
    enabled: !!hid,
    queryFn: async () => must(await supabase.rpc('chat_overview', { p_household: hid })) as ChatOverview[],
  })
}

export function useBreaks(hid: string | undefined) {
  return useQuery({
    queryKey: ['breaks', hid],
    enabled: !!hid,
    queryFn: async () => must(await supabase.from('routine_breaks').select('*').eq('household_id', hid!)
      .order('starts_on')) as RoutineBreak[],
  })
}

/** Reactions, poll votes and read markers for one chat. */
export function useChatExtras(threadId: string | undefined) {
  const reactions = useQuery({
    queryKey: ['chat-reactions', threadId], enabled: !!threadId,
    queryFn: async () => must(await supabase.from('chat_reactions').select('message_id,member_id,emoji,created_at').eq('thread_id', threadId!)) as ChatReaction[],
  })
  const votes = useQuery({
    queryKey: ['chat-votes', threadId], enabled: !!threadId,
    queryFn: async () => must(await supabase.from('chat_poll_votes').select('message_id,member_id,option').eq('thread_id', threadId!)) as ChatPollVote[],
  })
  const members = useQuery({
    queryKey: ['chat-members', threadId], enabled: !!threadId,
    queryFn: async () => must(await supabase.from('chat_members').select('thread_id,member_id,last_read_at').eq('thread_id', threadId!)) as ChatMemberRow[],
  })
  return { reactions: reactions.data ?? [], votes: votes.data ?? [], readers: members.data ?? [] }
}

/** The tasks (and their asks) that cards in a chat point to. */
export function useChatTasks(threadId: string | undefined, taskIds: string[]) {
  const key = [...new Set(taskIds)].sort()
  return useQuery({
    queryKey: ['chat-tasks', threadId, key.join(',')],
    enabled: !!threadId && key.length > 0,
    queryFn: async () => {
      const [t, r] = await Promise.all([
        supabase.from('tasks').select('*').in('id', key),
        supabase.from('task_requests').select('*').in('task_id', key),
      ])
      return { tasks: must(t) as Task[], requests: must(r) as TaskRequest[] }
    },
  })
}

export function useChatMessages(threadId: string | undefined) {
  return useQuery({
    queryKey: ['chat-messages', threadId],
    enabled: !!threadId,
    queryFn: async () => (must(await supabase.from('chat_messages').select('*').eq('thread_id', threadId!)
      .order('id', { ascending: false }).limit(200)) as ChatMessage[]).reverse(),
  })
}

/**
 * Call a database function. Shows the success toast only after the database confirms,
 * and refreshes the given caches.
 */
export function useRpc<A extends Record<string, unknown>, R = unknown>(fn: string, opts: { success?: string | ((r: R) => string); invalidate?: string[] } = {}) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (args: A) => must(await supabase.rpc(fn, args)) as R,
    onSuccess: (r) => {
      for (const k of opts.invalidate ?? ['tasks', 'task', 'requests', 'activity', 'busy', 'suggest', 'series', 'series-requests']) qc.invalidateQueries({ queryKey: [k] })
      if (opts.success) toast.success(typeof opts.success === 'function' ? opts.success(r) : opts.success)
    },
    onError: (e) => showError(e),
  })
}
