import { Navigate, Route, Routes, useLocation } from 'react-router'
import { configError } from '../lib/supabase'
import { Spinner } from '../components/ui'
import { useHousehold } from './household'
import Layout from './Layout'
import { useThemeSync } from './theme'
import AuthPage from '../pages/Auth'
import Onboarding from '../pages/Onboarding'
import JoinPage from '../pages/Join'
import HomePage from '../pages/Home'
import CalendarPage from '../pages/Calendar'
import TasksPage from '../pages/Tasks'
import TaskDetailPage from '../pages/TaskDetail'
import RoutinePage from '../pages/Routine'
import DogPage from '../pages/Dog'
import SettingsPage from '../pages/Settings'
import NotificationsPage from '../pages/Notifications'
import SchedulePage from '../pages/Schedule'
import CheckInPage from '../pages/CheckIn'
import ChatListPage, { ChatThreadPage } from '../pages/Chat'
import TrashPage from '../pages/Trash'
import AskPage from '../pages/Ask'
import FocusPage from '../pages/Focus'
import { tr } from '../lib/i18n'

export default function App() {
  const { session, authLoading, households, householdsLoading, household } = useHousehold()
  const loc = useLocation()
  useThemeSync()

  if (configError) return <div className="p-6 text-center">{configError}</div>
  if (authLoading) return <Spinner label={tr("Opening Homebase…")} />

  if (!session) {
    return (
      <Routes>
        <Route path="/join/:token" element={<AuthPage inviteMode />} />
        <Route path="*" element={<AuthPage />} />
      </Routes>
    )
  }
  if (loc.pathname.startsWith('/join/')) {
    return <Routes><Route path="/join/:token" element={<JoinPage />} /></Routes>
  }
  if (householdsLoading) return <Spinner label={tr("Loading your household…")} />
  if (households.length === 0 || !household) return <Onboarding />

  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<HomePage />} />
        <Route path="calendar" element={<CalendarPage />} />
        <Route path="tasks" element={<TasksPage />} />
        <Route path="tasks/:id" element={<TaskDetailPage />} />
        <Route path="routines/:id" element={<RoutinePage />} />
        <Route path="dog" element={<DogPage />} />
        <Route path="ai" element={<AskPage />} />
        <Route path="focus" element={<FocusPage />} />
        <Route path="chat" element={<ChatListPage />} />
        <Route path="chat/:threadId" element={<ChatThreadPage />} />
        <Route path="schedule" element={<SchedulePage />} />
        <Route path="schedule/:memberId" element={<SchedulePage />} />
        <Route path="check/:taskId" element={<CheckInPage />} />
        <Route path="deleted" element={<TrashPage />} />
        <Route path="settings/*" element={<SettingsPage />} />
        <Route path="notifications" element={<NotificationsPage />} />
        <Route path="onboarding" element={<Onboarding />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  )
}
