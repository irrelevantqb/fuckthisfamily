import { MessageCircle, Sparkles } from 'lucide-react'
import { Link } from 'react-router'
import { Card, PageHeader } from '../components/ui'

const COPY = {
  ai: {
    title: 'Ask AI', icon: Sparkles, phase: 'Phase 2',
    lead: 'Homebase AI will read school flyers, emails and voice notes, then propose events and tasks for you to approve.',
    points: ['“What’s happening tomorrow?” answered from your real calendar', 'Snap a flyer → every date becomes a proposed event', 'Voice notes in English or Vietnamese', 'Nothing is assigned or changed without your approval', 'A monthly spending cap you control'],
  },
  chat: {
    title: 'Family chat', icon: MessageCircle, phase: 'Phase 3',
    lead: 'A household group chat and one-to-one conversations, with photos and read receipts.',
    points: ['Group chat for the whole family', 'Direct messages', 'Photo sharing', 'Read indicators and new-message notifications'],
  },
}

export default function ComingSoon({ kind }: { kind: 'ai' | 'chat' }) {
  const c = COPY[kind]
  const Icon = c.icon
  return (
    <div>
      <PageHeader title={c.title} />
      <Card className="text-center">
        <Icon className="mx-auto mb-2 h-10 w-10 text-brand-500" />
        <span className="inline-block rounded-full bg-violet-100 px-2.5 py-0.5 text-xs font-bold text-violet-800">Coming in {c.phase}</span>
        <p className="mt-3 text-[15px]">{c.lead}</p>
        <ul className="muted mx-auto mt-3 max-w-sm space-y-1 text-left text-sm">{c.points.map((p) => <li key={p}>• {p}</li>)}</ul>
      </Card>
      {kind === 'chat' && <p className="muted mt-4 text-center text-sm">For now, every task has its own discussion thread — open any task to talk about it. <Link to="/tasks" className="font-semibold text-brand-600">Go to tasks</Link></p>}
    </div>
  )
}
