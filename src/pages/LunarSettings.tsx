import { parseISO } from 'date-fns'
import { format } from '../lib/dates'
import { Flame, Plus } from 'lucide-react'
import { useState } from 'react'
import { useHH } from '../app/household'
import { Button, Card, Empty, List, ListRow, PageHeader, SectionTitle, Toggle } from '../components/ui'
import { LunarSheet, MONTHS, useLunarAnniversaries, useLunarDisplay, useTetDisplay, type LunarAnniversary } from '../components/lunar'
import { nextLunarDates, toLunar } from '../lib/lunar'
import { todayStr } from '../lib/time'
import { tr } from '../lib/i18n'

export default function LunarSettings() {
  const { hid, tz } = useHH()
  const [show, setShow] = useLunarDisplay()
  const [tetOn, setTetOn] = useTetDisplay()
  const list = useLunarAnniversaries(hid).data ?? []
  const [edit, setEdit] = useState<LunarAnniversary | null | 'new'>(null)
  const today = todayStr(tz)
  const l = toLunar(today)
  const tet = nextLunarDates(1, 1, today, 1)[0]
  return (
    <div className="pb-8">
      <PageHeader back title={tr("Lunar calendar")} subtitle={tr("Âm lịch, Tết and giỗ")} />
      <Card>
        <Toggle checked={show} onChange={setShow} label={tr("Show lunar dates")} description={tr("Small âm lịch dates under each day on the calendar (this phone)")} />
        <div className="mt-3"><Toggle checked={tetOn} onChange={setTetOn} label={tr("Show Tết & lunar holidays")} description={tr("Tết, Giao thừa, Trung Thu and other holidays on the calendar (this phone)")} /></div>
        <p className="mt-2 text-sm text-muted">{tr("Today is")} {l.day}/{l.month}{l.leap ? ' nhuận' : ''} {tr("âm lịch")}{tet && (tet === today ? ' · Chúc mừng năm mới!' : ` · ${tr('next Tết is {d}', { d: format(parseISO(tet), 'EEE, MMM d, yyyy') })}`)}.</p>
      </Card>
      <SectionTitle action={<button className="inline-flex items-center gap-1 font-semibold" onClick={() => setEdit('new')}><Plus className="h-4 w-4" />{tr("Add")}</button>}>{tr("Giỗ & yearly lunar dates")}</SectionTitle>
      {list.length === 0 ? (
        <div className="card"><Empty icon={<Flame />} title={tr("No giỗ yet")} action={<Button onClick={() => setEdit('new')}><Plus className="h-4 w-4" />{tr("Add a giỗ")}</Button>}>{tr("Add death anniversaries or other yearly dates that follow the lunar calendar. Everyone gets a reminder.")}</Empty></div>
      ) : (
        <List>
          {list.map((a) => {
            const next = nextLunarDates(a.lunar_day, a.lunar_month, today, 1)[0]
            return <ListRow key={a.id} icon={<Flame />} label={a.title} onClick={() => setEdit(a)}
              sub={`${a.lunar_day} tháng ${MONTHS[a.lunar_month - 1]}${next ? ` · next ${format(parseISO(next), 'EEE, MMM d, yyyy')}` : ''}`} />
          })}
        </List>
      )}
      <LunarSheet open={edit !== null} initial={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />
    </div>
  )
}
