export type Role = 'admin' | 'adult' | 'child'
export type AvailabilityState = 'available' | 'busy' | 'unavailable'
export type TaskStatus = 'unassigned' | 'requested' | 'accepted' | 'in_progress' | 'completed' | 'declined' | 'overdue' | 'cancelled'
export type TaskKind = 'general' | 'pickup' | 'dropoff' | 'errand' | 'appointment' | 'chore' | 'dog_potty' | 'dog_care'
export type Priority = 'low' | 'normal' | 'high' | 'urgent'
export type CareType = 'potty' | 'walk' | 'feed' | 'water' | 'medication' | 'grooming' | 'custom'
export type PottyResult = 'pee' | 'poop' | 'both' | 'none'

export interface Household {
  id: string; name: string; timezone: string; potty_interval_min: number; potty_retry_min: number
  escalation_offsets: number[]; overload_threshold: number; is_demo: boolean; created_at: string
}
export interface Member {
  id: string; household_id: string; user_id: string | null; kind: 'adult' | 'child'; role: Role
  display_name: string; color: string; avatar_url: string | null; school: string | null; grade: string | null
  dismissal_time: string | null; notes: string | null; share_calendar_details: boolean; language?: 'en' | 'vi'
}
export interface Pet {
  id: string; household_id: string; name: string; species: string; breed: string | null; birthday: string | null
  weight_kg: number | null; vet_info: string | null; feeding_notes: string | null; medication_notes: string | null
  notes: string | null; photo_url: string | null
}
export interface CalendarEvent {
  id: string; household_id: string; owner_member_id: string | null; related_member_id: string | null
  title: string; description: string | null; event_type: string; starts_at: string; ends_at: string
  all_day: boolean; location: string | null; visibility: 'household' | 'private'; blocks_availability: boolean
  source: string; version: number
}
export interface RecurringSchedule {
  id: string; household_id: string; member_id: string; title: string; days_of_week: number[]
  start_time: string; end_time: string; state: AvailabilityState; location: string | null
  effective_from: string; effective_to: string | null; replaces_id: string | null
}
export interface ScheduleException { id: string; schedule_id: string; on_date: string; note: string | null }
export interface AvailabilityBlock {
  id: string; household_id: string; member_id: string; starts_at: string; ends_at: string
  state: AvailabilityState; note: string | null
}
export interface ChecklistItem { text: string; done?: boolean }
export interface Task {
  id: string; household_id: string; title: string; description: string | null; kind: TaskKind
  due_at: string | null; duration_min: number; location: string | null; related_member_id: string | null
  related_pet_id: string | null; priority: Priority; status: TaskStatus; assignee_member_id: string | null
  created_by_member_id: string | null; notes: string | null; checklist: ChecklistItem[]
  reminder_minutes: number[]; recurrence: { freq: string; interval?: number; days?: number[] } | null
  series_id: string | null; version: number; completed_at: string | null; completed_by_member_id: string | null
  created_at: string; updated_at: string; help_wanted: boolean
  deleted_at?: string | null; skipped_break_id?: string | null
}
export type Recurrence = { freq: string; interval?: number; days?: number[] }
export interface TaskSeries {
  id: string; household_id: string; title: string; description: string | null; kind: TaskKind
  location: string | null; related_member_id: string | null; related_pet_id: string | null
  duration_min: number; reminder_minutes: number[]; checklist: ChecklistItem[]; priority: Priority; notes: string | null
  recurrence: Recurrence; start_time: string; starts_on: string; ends_on: string | null
  owner_member_id: string | null; owner_status: 'pending' | 'accepted' | 'none'; day_owners: Record<string, string>
  created_by_member_id: string | null; active: boolean; version: number; created_at: string; updated_at: string
}
export interface SeriesRequest {
  id: string; household_id: string; series_id: string; requested_member_id: string; requested_by_member_id: string | null
  kind: 'own' | 'handover'; days: number[] | null; status: TaskRequest['status']; message: string | null; response_message: string | null
  created_at: string; responded_at: string | null
}
export interface TaskRequest {
  id: string; task_id: string; requested_member_id: string; requested_by_member_id: string | null
  kind: 'request' | 'transfer' | 'cover'; status: 'pending' | 'accepted' | 'declined' | 'question' | 'countered' | 'superseded' | 'cancelled'
  message: string | null; response_message: string | null; suggested_due_at: string | null
  created_at: string; responded_at: string | null
}
export interface TaskActivity { id: number; task_id: string; actor_member_id: string | null; action: string; details: Record<string, unknown>; created_at: string }
export interface TaskComment { id: string; task_id: string; author_member_id: string | null; body: string; created_at: string }
export interface Attachment { id: string; task_id: string | null; storage_path: string; file_name: string; mime_type: string | null; size_bytes: number | null; uploaded_by_member_id: string | null; created_at: string }
export interface DogLog {
  id: string; pet_id: string; care_type: CareType; potty_result: PottyResult | null; success: boolean
  custom_label: string | null; done_by_member_id: string | null; occurred_at: string; notes: string | null
  created_by: string | null
}
export interface PetStatus {
  pet_id: string; interval_min: number; retry_min: number
  last_success_at: string | null; last_success_by: string | null; last_success_result: PottyResult | null
  last_outing_at: string | null; last_outing_by: string | null; last_outing_success: boolean | null
  potty_due_at: string | null; retry_due_at: string | null; next_reminder_at: string | null; is_overdue: boolean
  next_task_id: string | null; next_task_assignee: string | null; next_task_status: TaskStatus | null
  last_walk_at: string | null; last_feed_at: string | null; last_water_at: string | null; last_medication_at: string | null
}
export interface Suggestion {
  member_id: string; display_name: string; color: string; has_account: boolean
  state: 'available' | 'busy' | 'unavailable' | 'assigned_elsewhere'; reasons: string[]
  tasks_that_day: number; overloaded: boolean; rank: number
}
export interface Commitment {
  member_id: string; source: 'schedule' | 'block' | 'event' | 'task'; source_id: string; title: string
  state: AvailabilityState; starts_at: string; ends_at: string
}
export interface NotificationRow {
  id: number; member_id: string; kind: string; title: string; body: string | null; url: string | null
  task_id: string | null; pet_id: string | null; push_status: string; read_at: string | null; created_at: string
}
export interface NotificationPrefs {
  member_id: string; household_id: string; push_enabled: boolean; quiet_start: string | null; quiet_end: string | null
  morning_enabled: boolean; morning_time: string; evening_enabled: boolean; evening_time: string
  task_reminders: boolean; dog_reminders: boolean; escalations: boolean; chat: boolean; heads_up?: boolean; week_ahead?: boolean
}
export interface Invitation {
  id: string; role: Role; invited_name: string | null; member_id: string | null; expires_at: string
  revoked_at: string | null; accepted_at: string | null; created_at: string
}
export interface ChatOverview {
  thread_id: string; kind: 'family' | 'direct'; other_member_id: string | null; last_message_at: string | null
  last_body: string | null; last_has_photo: boolean; last_author_member_id: string | null; unread: number
  last_kind?: ChatKind | null
}
export type ChatKind = 'text' | 'ask' | 'help' | 'done' | 'poll' | 'focus'
export interface ChatReaction { message_id: number; member_id: string; emoji: string; created_at: string }
export interface ChatPollVote { message_id: number; member_id: string; option: number }
export interface ChatMemberRow { thread_id: string; member_id: string; last_read_at: string }
export interface RoutineBreak {
  id: string; household_id: string; title: string; starts_on: string; ends_on: string; series_ids: string[]
  schedule_ids: string[]; member_ids: string[]
  created_by_member_id: string | null; created_at: string
}
export interface ChatMessage {
  id: number; thread_id: string; household_id: string; author_member_id: string | null; body: string
  photo_path: string | null; created_at: string; deleted_at: string | null
  kind: ChatKind; task_id: string | null; reply_to_id: number | null
  poll: { question: string; options: string[] } | null
}

export interface FocusSession {
  id: string; household_id: string; member_id: string; label: string | null; mode: 'stopwatch' | 'timer'
  started_at: string; planned_end: string | null; paused_at: string | null; paused_secs: number
  ended_at: string | null; held_count: number
}
