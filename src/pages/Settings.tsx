import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bell, Briefcase, CalendarClock, CalendarSync, Check, ChevronRight, Copy, Home, Link2, Languages, LogOut, Merge, MessageCircle, Moon, Shield, Smartphone, Trash2, UserPlus, UserRound, Users } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link, Route, Routes, useNavigate } from 'react-router'
import { toast } from 'sonner'
import { useHH } from '../app/household'
import { Avatar, Badge, Button, Card, Field, List, ListRow, PageHeader, SectionTitle, Segmented, Sheet, ThemePicker, Toggle } from '../components/ui'
import { PetSheet } from './Dog'
import CalendarSettings from './CalendarSettings'
import AppleCalendarSettings from './AppleCalendarSettings'
import LunarSettings from './LunarSettings'
import { PhotoPicker } from '../components/photo'
import { useOpenChat } from './Chat'
import { supabase } from '../lib/supabase'
import { errorMessage, must, showError } from '../lib/errors'
import { COLORS } from '../lib/colors'
import { allTimezones, fmtWhen } from '../lib/time'
import { currentSubscription, disablePush, enablePush, isIos, isStandalone, PUSH_HELP, pushSupport } from '../lib/push'
import type { Invitation, Member, NotificationPrefs, Pet } from '../lib/types'
import { applyLang, getLang, tr, type Lang } from '../lib/i18n'

export default function SettingsPage() {
  return (
    <Routes>
      <Route index element={<Menu />} />
      <Route path="profile" element={<Profile />} />
      <Route path="family" element={<Family />} />
      <Route path="household" element={<HouseholdSettings />} />
      <Route path="notifications" element={<Notifications />} />
      <Route path="privacy" element={<Privacy />} />
      <Route path="install" element={<Install />} />
      <Route path="calendar" element={<CalendarSettings />} />
      <Route path="apple" element={<AppleCalendarSettings />} />
      <Route path="lunar" element={<LunarSettings />} />
    </Routes>
  )
}

function Back({ title, subtitle }: { title: string; subtitle?: string }) {
  return <PageHeader title={title} subtitle={subtitle} back="/settings" />
}

function Menu() {
  const { household, me, households, setHouseholdId, isAdmin, session } = useHH()
  const nav = useNavigate()
  return (
    <div>
      <PageHeader title={tr("Settings")} back="/" />
      <div className="flex items-center gap-4 pb-2">
        <Avatar member={me} size={60} />
        <div className="min-w-0"><div className="text-[20px] font-semibold tracking-tight">{me?.display_name}</div><div className="truncate text-sm text-muted">{session?.user.email}</div></div>
      </div>
      <SectionTitle>{tr("Family")}</SectionTitle>
      <List>
        <ListRow to="/settings/profile" icon={<UserRound />} label={tr("My profile")} sub={tr("Photo, name and color")} />
        <ListRow to="/schedule" icon={<Briefcase />} label={tr("My schedule")} sub={tr("Work, school — your weekly hours")} />
        <ListRow to="/settings/calendar" icon={<CalendarClock />} label={tr("Google Calendar")} sub={tr("Show when you’re busy; your tasks in Google")} />
        <ListRow to="/settings/apple" icon={<CalendarSync />} label={tr("Apple Calendar")} sub={tr("Homebase on your iPhone; your iCloud calendars here")} />
        <ListRow to="/settings/lunar" icon={<Moon />} label={tr("Lunar calendar")} sub={tr("Âm lịch dates, Tết, giỗ reminders")} />
        <ListRow to="/settings/family" icon={<Users />} label={tr("Family")} sub={tr("Members, kids, invites, pets")} />
        <ListRow to="/settings/household" icon={<Home />} label={tr("Household")} sub={isAdmin ? tr("Time zone, potty timer, reminders") : tr("View household settings")} />
        <ListRow to="/deleted" icon={<Trash2 />} label={tr("Recently deleted")} sub={tr("Bring back deleted tasks and routines")} />
      </List>
      <SectionTitle>{tr("App")}</SectionTitle>
      <List>
        <ListRow to="/settings/notifications" icon={<Bell />} label={tr("Notifications")} sub={tr("Push, briefings")} />
        <div className="flex min-h-14 items-center gap-3 px-4 py-2.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-soft"><Moon className="h-[18px] w-[18px]" /></span>
          <span className="flex-1 font-medium">{tr("Appearance")}</span>
          <div className="w-44"><ThemePicker /></div>
        </div>
        <LanguageRow />
        <ListRow to="/settings/install" icon={<Smartphone />} label={tr("Install on your phone")} />
        <ListRow to="/settings/privacy" icon={<Shield />} label={tr("Privacy & data")} />
      </List>
      {households.length > 1 && (
        <>
          <SectionTitle>{tr("Switch household")}</SectionTitle>
          <List>
            {households.map((h) => (
              <ListRow key={h.id} chevron={false} onClick={() => { setHouseholdId(h.id); nav('/') }} label={h.name}
                right={<>{h.is_demo && <Badge tone="violet">{tr("Demo")}</Badge>}{h.id === household.id && <Check className="h-4 w-4" />}</>} />
            ))}
          </List>
        </>
      )}
      <div className="mt-8 flex flex-col gap-2.5">
        <Button variant="secondary" size="lg" onClick={() => nav('/onboarding')}>{tr("Create or try another household")}</Button>
        <Button variant="ghost" size="lg" onClick={() => supabase.auth.signOut()}><LogOut className="h-4 w-4" />{tr("Sign out")}</Button>
      </div>
      <p className="mt-6 text-center text-xs text-muted">{tr("Homebase ·")} {household.name}{household.is_demo ? ' · demo data' : ''}</p>
    </div>
  )
}

function Profile() {
  const { me } = useHH()
  const qc = useQueryClient()
  const [name, setName] = useState(me?.display_name ?? '')
  const [color, setColor] = useState(me?.color ?? COLORS[0])
  const [busy, setBusy] = useState(false)
  // the family list may load after this page opens
  useEffect(() => { if (me) { setName((n) => n || me.display_name); setColor(me.color) } }, [me?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  async function save() {
    setBusy(true)
    try {
      must(await supabase.from('household_members').update({ display_name: name.trim(), color }).eq('id', me!.id).select())
      must(await supabase.from('profiles').update({ display_name: name.trim() }).eq('id', me!.user_id!).select())
      qc.invalidateQueries({ queryKey: ['members'] }); toast.success(tr("Profile saved"))
    } catch (e) { showError(e) } finally { setBusy(false) }
  }
  return (
    <div>
      <Back title={tr("My profile")} />
      <Card>
        {me && <PhotoPicker member={me} />}
        <Field label={tr("Name")}><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label={tr("Your color")} hint={tr("Used for your events and tasks everywhere in Homebase.")}>
          <div className="flex flex-wrap gap-2">{COLORS.map((c) => <button key={c} type="button" aria-label={tr("Color {c}", { c: c })} onClick={() => setColor(c)} className={`h-10 w-10 rounded-full ring-offset-2 ring-offset-canvas ${color === c ? 'ring-2 ring-accent' : ''}`} style={{ background: c }} />)}</div>
        </Field>
        <Button className="w-full" onClick={save} loading={busy} disabled={!name.trim()}>{tr("Save")}</Button>
      </Card>
    </div>
  )
}

function Family() {
  const { hid, members, pets, isAdmin, me, tz } = useHH()
  const qc = useQueryClient()
  const [sheet, setSheet] = useState<null | { kind: 'member'; member?: Member | null; childOnly?: boolean } | { kind: 'invite'; member?: Member } | { kind: 'pet'; pet?: Pet | null }>(null)
  const invites = useQuery({
    queryKey: ['invites', hid], enabled: isAdmin,
    queryFn: async () => must(await supabase.from('invitations').select('*').eq('household_id', hid).order('created_at', { ascending: false })) as Invitation[],
  })
  async function revoke(id: string) {
    try { must(await supabase.from('invitations').update({ revoked_at: new Date().toISOString() }).eq('id', id).select()); qc.invalidateQueries({ queryKey: ['invites'] }); toast.success(tr("Invitation cancelled — the link no longer works")) } catch (e) { showError(e) }
  }
  async function remove(m: Member) {
    if (!confirm(tr("Remove {m} from the household? Their open tasks go back to “needs someone”.", { m: m.display_name }))) return
    try { must(await supabase.rpc('remove_member', { p_member: m.id })); qc.invalidateQueries({ queryKey: ['members'] }); toast.success(tr("{m} removed", { m: m.display_name })) } catch (e) { showError(e) }
  }
  async function setRole(m: Member, role: 'admin' | 'adult') {
    try { must(await supabase.from('household_members').update({ role }).eq('id', m.id).select()); qc.invalidateQueries({ queryKey: ['members'] }); toast.success(tr("Role updated")) } catch (e) { showError(e) }
  }
  const openChat = useOpenChat()
  const [combining, setCombining] = useState(false)
  const openInvites = (invites.data ?? []).filter((i) => !i.revoked_at && !i.accepted_at && i.expires_at > new Date().toISOString())

  return (
    <div>
      <Back title={tr("Family")} subtitle={tr("Everyone in your household")} />
      {isAdmin && <Button className="mb-3 w-full" size="lg" onClick={() => setSheet({ kind: 'invite' })}><UserPlus className="h-5 w-5" />{tr("Invite a family member")}</Button>}
      <SectionTitle>{tr("Adults")}</SectionTitle>
      <div className="card divide-y divide-line p-0">
        {members.filter((m) => m.kind === 'adult').map((m) => (
          <div key={m.id} className="flex min-h-14 items-center gap-3 px-4 py-2">
            <Avatar member={m} size={36} />
            <div className="min-w-0 flex-1">
              <div className="font-semibold">{m.display_name}{m.id === me?.id && <span className="muted"> {tr("(you)")}</span>}</div>
              <div className="muted text-xs">{m.role === 'admin' ? tr("Administrator") : tr("Adult")}{!m.user_id && ' · hasn’t joined yet'}</div>
            </div>
            <Link to={m.id === me?.id ? '/schedule' : `/schedule/${m.id}`} aria-label={tr("{m}’s schedule", { m: m.display_name })} className="rounded-full p-2 text-muted"><CalendarClock className="h-[18px] w-[18px]" /></Link>
            {m.user_id && m.id !== me?.id && me?.user_id && <button aria-label={tr("Message {m}", { m: m.display_name })} onClick={() => openChat(m.id)} className="rounded-full p-2 text-muted"><MessageCircle className="h-[18px] w-[18px]" /></button>}
            {isAdmin && m.id !== me?.id && (
              <div className="flex gap-1">
                {!m.user_id && <Button size="sm" variant="soft" onClick={() => setSheet({ kind: 'invite', member: m })}>{tr("Invite")}</Button>}
                {m.user_id && <Button size="sm" variant="ghost" onClick={() => setRole(m, m.role === 'admin' ? 'adult' : 'admin')}>{m.role === 'admin' ? tr("Make adult") : tr("Make admin")}</Button>}
                <Button size="sm" variant="ghost" className="text-red-600" onClick={() => remove(m)}>{tr("Remove")}</Button>
              </div>
            )}
          </div>
        ))}
      </div>
      {isAdmin && <Button variant="ghost" size="sm" className="mt-1" onClick={() => setSheet({ kind: 'member' })}>{tr("+ Add an adult who hasn’t joined yet")}</Button>}

      <SectionTitle action={me?.kind === 'adult' && <button className="text-sm font-semibold text-ink" onClick={() => setSheet({ kind: 'member', childOnly: true })}>{tr("+ Add child")}</button>}>{tr("Children")}</SectionTitle>
      <div className="card divide-y divide-line p-0">
        {members.filter((m) => m.kind === 'child').length === 0 && <p className="muted p-4 text-sm">{tr("Add your kids so pickups, schools and activities can be linked to them.")}</p>}
        {members.filter((m) => m.kind === 'child').map((m) => (
          <div key={m.id} className="flex min-h-14 items-center gap-2 pr-3">
            <button onClick={() => setSheet({ kind: 'member', member: m, childOnly: true })} className="flex min-w-0 flex-1 items-center gap-3 py-2 pl-4 text-left">
              <Avatar member={m} size={36} />
              <div className="min-w-0 flex-1"><div className="font-semibold">{m.display_name}</div><div className="muted truncate text-xs">{[m.user_id && tr("Has a login"), m.school, m.grade, m.dismissal_time && tr('out at {t}', { t: m.dismissal_time.slice(0, 5) })].filter(Boolean).join(' · ') || tr("Tap to add school details")}</div></div>
            </button>
            <Link to={`/schedule/${m.id}`} aria-label={tr("{m}’s schedule", { m: m.display_name })} className="rounded-full p-2 text-muted"><CalendarClock className="h-[18px] w-[18px]" /></Link>
            {m.user_id && me?.user_id && <button aria-label={tr("Message {m}", { m: m.display_name })} onClick={() => openChat(m.id)} className="rounded-full p-2 text-muted"><MessageCircle className="h-[18px] w-[18px]" /></button>}
            {isAdmin && !m.user_id
              ? <Button size="sm" variant="soft" onClick={() => setSheet({ kind: 'invite', member: m })}>{tr("Give login")}</Button>
              : <ChevronRight className="h-4 w-4 text-muted" />}
          </div>
        ))}
      </div>

      <SectionTitle action={me?.kind === 'adult' && <button className="text-sm font-semibold text-ink" onClick={() => setSheet({ kind: 'pet' })}>{tr("+ Add pet")}</button>}>{tr("Pets")}</SectionTitle>
      <div className="card divide-y divide-line p-0">
        {pets.length === 0 && <p className="muted p-4 text-sm">{tr("No pets yet.")}</p>}
        {pets.map((p) => (
          <button key={p.id} onClick={() => setSheet({ kind: 'pet', pet: p })} className="flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left">
            <Avatar member={{ display_name: p.name, color: '#71717A' }} photo={p.photo_url} size={36} /><div className="flex-1"><div className="font-semibold">{p.name}</div><div className="muted text-xs">{p.breed}</div></div><ChevronRight className="h-4 w-4 text-muted" />
          </button>
        ))}
      </div>

      {isAdmin && openInvites.length > 0 && (
        <>
          <SectionTitle>{tr("Open invitations")}</SectionTitle>
          <div className="card divide-y divide-line p-0">
            {openInvites.map((i) => (
              <div key={i.id} className="flex min-h-12 items-center gap-3 px-4 py-2 text-sm">
                <Link2 className="h-4 w-4 text-muted" />
                <div className="flex-1"><b>{i.invited_name ?? tr("Invite link")}</b> · {i.role}<div className="muted text-xs">{tr("Expires")} {fmtWhen(i.expires_at, tz)}</div></div>
                <Button size="sm" variant="ghost" className="text-red-600" onClick={() => revoke(i.id)}>{tr("Cancel")}</Button>
              </div>
            ))}
          </div>
        </>
      )}

      {isAdmin && members.length > 1 && (
        <>
          <SectionTitle>{tr("Same person twice?")}</SectionTitle>
          <button type="button" onClick={() => setCombining(true)} className="card flex w-full items-center gap-3 !p-4 text-left">
            <Merge className="h-5 w-5 shrink-0" />
            <span className="min-w-0 flex-1"><span className="block font-semibold">{tr("Combine two people")}</span>
              <span className="block text-sm text-muted">{tr("E.g. a kid you added before they had their own login. Their tasks, schedule and chats move to one person.")}</span></span>
            <ChevronRight className="h-4 w-4 text-muted" />
          </button>
        </>
      )}
      <CombineSheet open={combining} onClose={() => setCombining(false)} />
      <MemberSheet open={sheet?.kind === 'member'} member={sheet?.kind === 'member' ? sheet.member : null} childOnly={sheet?.kind === 'member' && sheet.childOnly} onClose={() => setSheet(null)} />
      <InviteSheet open={sheet?.kind === 'invite'} member={sheet?.kind === 'invite' ? sheet.member : undefined} onClose={() => { setSheet(null); qc.invalidateQueries({ queryKey: ['invites'] }) }} />
      {sheet?.kind === 'pet' && <PetSheet open pet={sheet.pet} onClose={() => setSheet(null)} />}
    </div>
  )
}

/** Combine two people: one keeps their name; the login, tasks, schedule and chats of the other move to them. */
function CombineSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { members, me } = useHH()
  const qc = useQueryClient()
  const [keep, setKeep] = useState('')
  const [other, setOther] = useState('')
  const [kind, setKind] = useState<'admin' | 'adult' | 'child'>('adult')
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (open) { setKeep(''); setOther('') } }, [open])
  const k = members.find((m) => m.id === keep), o = members.find((m) => m.id === other)
  useEffect(() => {
    if (!k || !o) return
    setKind(k.role === 'admin' || o.role === 'admin' ? 'admin' : (o.user_id ? o : k).kind === 'child' && k.kind === 'child' ? 'child' : 'adult')
  }, [keep, other]) // eslint-disable-line react-hooks/exhaustive-deps
  const bothLogins = !!k?.user_id && !!o?.user_id
  const removingMe = o?.id === me?.id
  async function go() {
    if (!k || !o) return
    if (!confirm(tr("{k} keeps their name. {o}{v} tasks, schedule and messages move to {k2}, and {o2} is removed. This can’t be undone.", { k: k.display_name, o: o.display_name, v: o.user_id ? '’s login,' : '’s', k2: k.display_name, o2: o.display_name }))) return
    setBusy(true)
    try {
      must(await supabase.rpc('merge_members', { p_keep: k.id, p_remove: o.id, p_kind: kind === 'child' ? 'child' : 'adult', p_role: kind }))
      qc.invalidateQueries(); toast.success(tr("Combined — everything is now under {k}", { k: k.display_name })); onClose()
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  const pick = (value: string, set: (v: string) => void, exclude: string, label: string) => (
    <Field label={label}>
      <select className="input" value={value} onChange={(e) => set(e.target.value)} aria-label={label}>
        <option value="">{tr("Choose…")}</option>
        {members.filter((m) => m.id !== exclude).map((m) => <option key={m.id} value={m.id}>{m.display_name}{m.user_id ? ' (has a login)' : ''}</option>)}
      </select>
    </Field>
  )
  return (
    <Sheet open={open} onClose={onClose} title={tr("Combine two people")} footer={
      <Button size="lg" className="w-full" onClick={go} loading={busy} disabled={!k || !o || bothLogins || removingMe}>{tr("Combine")}</Button>}>
      {pick(keep, setKeep, other, 'Keep this person (and their name)')}
      {pick(other, setOther, keep, 'Fold this one into them')}
      {bothLogins && <p className="mb-3 px-1 text-sm text-danger">{tr("Both have their own login. Only one login can stay, so remove one person instead.")}</p>}
      {removingMe && <p className="mb-3 px-1 text-sm text-danger">{tr("You can’t fold yourself away — pick yourself on top instead.")}</p>}
      {k && o && !bothLogins && !removingMe && (
        <>
          <div className="mb-4" role="group" aria-label={tr("They are")}>
            <span className="label">{tr("They are")}</span>
            <div className="flex flex-wrap gap-2">
              {([['admin', tr("Grown-up, admin")], ['adult', tr("Grown-up")], ['child', tr("Kid")]] as const).map(([v, l]) => (
                <button key={v} type="button" aria-pressed={kind === v} onClick={() => setKind(v)} className={`rounded-full px-4 py-2 text-sm font-semibold ring-1 ${kind === v ? 'bg-accent text-accent-fg ring-accent' : 'ring-line'}`}>{l}</button>
              ))}
            </div>
          </div>
          <p className="px-1 text-sm text-muted">{o.display_name}{o.user_id ? ' signs in as ' + k.display_name + ' from now on' : ' disappears from the list'}{tr("; everything for, by or assigned to")} {o.display_name} {tr("moves to")} {k.display_name}.</p>
        </>
      )}
    </Sheet>
  )
}

function MemberSheet({ open, onClose, member, childOnly }: { open: boolean; onClose: () => void; member?: Member | null; childOnly?: boolean }) {
  const { hid, isAdmin } = useHH()
  const qc = useQueryClient()
  const [f, setF] = useState({ name: '', color: COLORS[2], school: '', grade: '', dismissal: '', notes: '', language: 'en' as Lang })
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (open) setF({ name: member?.display_name ?? '', color: member?.color ?? COLORS[2], school: member?.school ?? '', grade: member?.grade ?? '', dismissal: member?.dismissal_time?.slice(0, 5) ?? '', notes: member?.notes ?? '', language: member?.language ?? 'en' })
  }, [open, member?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  async function save() {
    setBusy(true)
    const row = { display_name: f.name.trim(), color: f.color, school: f.school || null, grade: f.grade || null, dismissal_time: f.dismissal || null, notes: f.notes || null, language: f.language }
    try {
      if (member) must(await supabase.from('household_members').update(row).eq('id', member.id).select())
      else must(await supabase.from('household_members').insert({ ...row, household_id: hid, kind: childOnly ? 'child' : 'adult', role: childOnly ? 'child' : 'adult' }).select())
      qc.invalidateQueries({ queryKey: ['members'] }); toast.success(tr("Saved")); onClose()
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  async function remove() {
    if (!member || !confirm(tr("Remove {member}?", { member: member.display_name }))) return
    try { must(await supabase.rpc('remove_member', { p_member: member.id })); qc.invalidateQueries({ queryKey: ['members'] }); toast.success(tr("Removed")); onClose() } catch (e) { showError(e) }
  }
  return (
    <Sheet open={open} onClose={onClose} title={member ? tr("Edit {member}", { member: member.display_name }) : childOnly ? tr("Add a child") : tr("Add an adult")} footer={
      <div className="flex gap-2">{member && isAdmin && <Button variant="ghost" className="text-red-600" onClick={remove}>{tr("Remove")}</Button>}<Button className="flex-1" onClick={save} loading={busy} disabled={!f.name.trim()}>{tr("Save")}</Button></div>
    }>
      {member && <PhotoPicker member={member} />}
      <Field label={tr("Name")}><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <Field label={tr("Color")}><div className="flex flex-wrap gap-2">{COLORS.map((c) => <button key={c} type="button" aria-label={tr("Color {c}", { c: c })} onClick={() => setF({ ...f, color: c })} className={`h-9 w-9 rounded-full ring-offset-2 ${f.color === c ? 'ring-2 ring-line' : ''}`} style={{ background: c }} />)}</div></Field>
      {(childOnly || member?.kind === 'child') && (
        <>
          <div className="grid grid-cols-2 gap-3">
            <Field label={tr("School")}><input className="input" value={f.school} onChange={(e) => setF({ ...f, school: e.target.value })} /></Field>
            <Field label={tr("Grade")}><input className="input" value={f.grade} onChange={(e) => setF({ ...f, grade: e.target.value })} /></Field>
          </div>
          <Field label={tr("Usual dismissal time")}><input type="time" className="input" value={f.dismissal} onChange={(e) => setF({ ...f, dismissal: e.target.value })} /></Field>
          {member && <Link to={`/schedule/${member.id}`} className="-mt-1 mb-3 block text-sm font-semibold">{tr("Set school hours and activities →")}</Link>}
        </>
      )}
      <Field label={tr("Language")} hint={tr("The app and their notifications")}>
        <Segmented<Lang> value={f.language} onChange={(v) => setF({ ...f, language: v })} options={LANG_OPTIONS} />
      </Field>
      <Field label={tr("Notes (allergies, pickup instructions…)")}><textarea className="input min-h-16" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
    </Sheet>
  )
}

function InviteSheet({ open, onClose, member }: { open: boolean; onClose: () => void; member?: Member }) {
  const { hid } = useHH()
  const [name, setName] = useState('')
  const [role, setRole] = useState<'adult' | 'admin'>('adult')
  const child = member?.kind === 'child'
  const [link, setLink] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (open) { setName(member?.display_name ?? ''); setRole('adult'); setLink(null) } }, [open, member?.id])
  async function create() {
    setBusy(true)
    try {
      const token = must(await supabase.rpc('create_invitation', { p_household: hid, p_role: child ? 'child' : role, p_invited_name: name || null, p_member: member?.id ?? null })) as string
      setLink(`${window.location.origin}/join/${token}`)
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  async function share() {
    if (!link) return
    const text = tr("Join our family on Homebase: {link}", { link: link })
    if (navigator.share) { try { await navigator.share({ title: tr("Homebase invitation"), text, url: link }); return } catch { /* cancelled */ } }
    await navigator.clipboard.writeText(link); toast.success(tr("Link copied"))
  }
  return (
    <Sheet open={open} onClose={onClose} title={child ? tr("A login for {member}", { member: member?.display_name }) : tr("Invite a family member")}>
      {!link ? (
        <>
          <Field label={tr("Their name")}><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={tr("Dad")} /></Field>
          {child ? <p className="muted mb-3 text-sm">{tr("With their own login,")} {member?.display_name} {tr("can see family tasks, take on routines and get reminders on their phone.")}</p> : <Field label={tr("Role")}>
            <div className="grid grid-cols-2 gap-2">
              {(['adult', 'admin'] as const).map((r) => <button key={r} type="button" onClick={() => setRole(r)} className={`min-h-12 rounded-2xl text-sm font-semibold ring-1 ${role === r ? 'bg-accent text-accent-fg ring-accent' : 'bg-surface ring-line'}`}>{r === 'admin' ? tr("Administrator") : tr("Adult")}</button>)}
            </div>
          </Field>}
          <p className="muted mb-3 text-xs">{tr("The link works once and expires in 7 days. You can cancel it at any time.")}</p>
          <Button className="w-full" size="lg" onClick={create} loading={busy}>{tr("Create invite link")}</Button>
        </>
      ) : (
        <>
          <p className="mb-2 text-sm">{tr("Send this private link to")} {name || 'them'} {tr("by text or email. They’ll create an account and join your household.")}</p>
          <div className="mb-3 break-all rounded-2xl bg-surface p-3 font-mono text-xs ring-1 ring-line">{link}</div>
          <div className="flex gap-2">
            <Button className="flex-1" onClick={share}>{tr("Share link")}</Button>
            <Button variant="secondary" onClick={async () => { await navigator.clipboard.writeText(link); toast.success(tr("Copied")) }}><Copy className="h-4 w-4" />{tr("Copy")}</Button>
          </div>
          <p className="muted mt-3 text-xs">{tr("For your privacy we only show this link once.")}</p>
        </>
      )}
    </Sheet>
  )
}

function HouseholdSettings() {
  const { household, isAdmin } = useHH()
  const qc = useQueryClient()
  const [f, setF] = useState({ name: household.name, timezone: household.timezone, potty: household.potty_interval_min, retry: household.potty_retry_min, offsets: household.escalation_offsets.join(', '), overload: household.overload_threshold })
  const [busy, setBusy] = useState(false)
  async function save() {
    const offsets = f.offsets.split(/[,\s]+/).filter(Boolean).map(Number)
    if (offsets.some((n) => !Number.isInteger(n) || n <= 0 || n > 10080)) { toast.error(tr("Escalation times must be whole minutes, e.g. 240, 120, 60, 30.")); return }
    setBusy(true)
    try {
      must(await supabase.from('households').update({ name: f.name.trim(), timezone: f.timezone, potty_interval_min: f.potty, potty_retry_min: f.retry, escalation_offsets: offsets, overload_threshold: f.overload }).eq('id', household.id).select())
      qc.invalidateQueries({ queryKey: ['households'] }); qc.invalidateQueries({ queryKey: ['pet-status'] }); toast.success(tr("Household settings saved"))
    } catch (e) { showError(e) } finally { setBusy(false) }
  }
  const dis = !isAdmin
  return (
    <div>
      <Back title={tr("Household rules")} subtitle={dis ? tr("Only administrators can change these") : undefined} />
      <Card>
        <Field label={tr("Household name")}><input className="input" disabled={dis} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label={tr("Time zone")} hint={tr("All times are shown in this zone. Daylight saving is handled automatically.")}>
          <select className="input" disabled={dis} value={f.timezone} onChange={(e) => setF({ ...f, timezone: e.target.value })}>{allTimezones().map((z) => <option key={z}>{z}</option>)}</select>
        </Field>
      </Card>
      <SectionTitle>{tr("Dog potty timer")}</SectionTitle>
      <Card>
        <Field label={tr('Potty break every {d}', { d: `${Math.floor(f.potty / 60)}h${f.potty % 60 ? ` ${f.potty % 60}m` : ''}` })} hint={tr("Next reminder = last successful potty break + this interval.")}>
          <input type="range" min={60} max={480} step={15} disabled={dis} value={f.potty} onChange={(e) => setF({ ...f, potty: Number(e.target.value) })} className="w-full accent-orange-500" />
        </Field>
        <Field label={tr('Retry after an unsuccessful outing: {n} min', { n: f.retry })} hint={tr("Doesn’t reset the normal timer.")}>
          <input type="range" min={10} max={120} step={5} disabled={dis} value={f.retry} onChange={(e) => setF({ ...f, retry: Number(e.target.value) })} className="w-full accent-orange-500" />
        </Field>
      </Card>
      <SectionTitle>{tr("When nobody takes a task")}</SectionTitle>
      <Card>
        <Field label={tr("Remind this many minutes before it’s due")} hint={tr("Default 240, 120, 60, 30 → for a 3 PM task: 11 AM, 1 PM, 2 PM (urgent), 2:30 PM (final). Stops as soon as someone accepts.")}>
          <input className="input" disabled={dis} value={f.offsets} onChange={(e) => setF({ ...f, offsets: e.target.value })} />
        </Field>
        <Field label={tr("Flag someone as having a busy day at this many tasks")}><input type="number" min={1} max={20} className="input" disabled={dis} value={f.overload} onChange={(e) => setF({ ...f, overload: Number(e.target.value) || 4 })} /></Field>
      </Card>
      {isAdmin && <Button className="mt-4 w-full" size="lg" onClick={save} loading={busy}>{tr("Save")}</Button>}
    </div>
  )
}

function Notifications() {
  const { hid, me, session } = useHH()
  const qc = useQueryClient()
  const prefsQ = useQuery({
    queryKey: ['prefs', me?.id], enabled: !!me,
    queryFn: async () => must(await supabase.from('notification_preferences').select('*').eq('member_id', me!.id).maybeSingle()) as NotificationPrefs | null,
  })
  const [p, setP] = useState<NotificationPrefs | null>(null)
  const [subscribed, setSubscribed] = useState<boolean | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [preview, setPreview] = useState<{ title: string; body: string } | null>(null)
  useEffect(() => { if (prefsQ.data) setP(prefsQ.data) }, [prefsQ.data])
  useEffect(() => { currentSubscription().then((s) => setSubscribed(!!s)).catch(() => setSubscribed(false)) }, [])
  const support = pushSupport()

  async function save(next: NotificationPrefs) {
    setP(next)
    try {
      const { member_id, household_id, ...rest } = next
      void household_id
      if (prefsQ.data) must(await supabase.from('notification_preferences').update(rest).eq('member_id', member_id).select())
      else must(await supabase.from('notification_preferences').insert({ ...next, member_id: me!.id, household_id: hid }).select())
      qc.invalidateQueries({ queryKey: ['prefs'] })
    } catch (e) { showError(e); qc.invalidateQueries({ queryKey: ['prefs'] }) }
  }
  async function togglePush() {
    setBusy('push')
    try {
      if (subscribed) { await disablePush(); setSubscribed(false); toast.success(tr("Push notifications turned off on this device")) }
      else { await enablePush(hid, me!.id, session!.user.id); setSubscribed(true); toast.success(tr("Push notifications are on for this device")) }
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(null) }
  }
  async function test() {
    setBusy('test')
    try { must(await supabase.rpc('send_test_notification', { p_household: hid })); toast.success(tr("Test sent — it should arrive within a minute")) } catch (e) { showError(e) } finally { setBusy(null) }
  }
  async function showPreview(kind: string) {
    try { const rows = must(await supabase.rpc('preview_briefing', { p_household: hid, p_kind: kind })) as { title: string; body: string }[]; setPreview(rows[0]) } catch (e) { showError(e) }
  }
  async function previewWeek() {
    try { const rows = must(await supabase.rpc('preview_week_ahead', { p_household: hid })) as { title: string; body: string }[]; setPreview(rows[0]) } catch (e) { showError(e) }
  }
  const prefs = p ?? { member_id: me?.id ?? '', household_id: hid, push_enabled: true, quiet_start: null, quiet_end: null, morning_enabled: true, morning_time: '07:00', evening_enabled: true, evening_time: '20:00', task_reminders: true, dog_reminders: true, escalations: true, chat: true, heads_up: true, week_ahead: true }

  return (
    <div>
      <Back title={tr("Notifications")} />
      <Card>
        <div className="mb-1 font-semibold">{tr("This device")}</div>
        {support.ok ? (
          <>
            <p className="muted mb-3 text-sm">{subscribed ? tr("Push notifications are on for this device.") : tr("Turn on push to get reminders even when Homebase is closed.")}</p>
            <div className="flex gap-2">
              <Button onClick={togglePush} loading={busy === 'push'} variant={subscribed ? 'secondary' : 'primary'}>{subscribed ? tr("Turn off on this device") : tr("Turn on notifications")}</Button>
              {subscribed && <Button variant="ghost" onClick={test} loading={busy === 'test'}>{tr("Send a test")}</Button>}
            </div>
          </>
        ) : (
          <>
            <p className="text-sm">{tr(PUSH_HELP[support.reason])}</p>
            {support.reason === 'ios-not-installed' && <Link to="/settings/install" className="mt-2 inline-block text-sm font-semibold text-ink">{tr("How to install →")}</Link>}
            <div className="mt-3"><Button variant="ghost" size="sm" onClick={test} loading={busy === 'test'}>{tr("Send an in-app test")}</Button></div>
          </>
        )}
        <p className="muted mt-3 text-xs">{tr("All reminders are also kept in the bell inbox inside the app.")}</p>
      </Card>

      <SectionTitle>{tr("What to send me")}</SectionTitle>
      <Card className="divide-y divide-line py-1">
        <Toggle checked={prefs.push_enabled} onChange={(v) => save({ ...prefs, push_enabled: v })} label={tr("Push notifications")} description={tr("Off = in-app only, on every device")} />
        <Toggle checked={prefs.task_reminders} onChange={(v) => save({ ...prefs, task_reminders: v })} label={tr("My task reminders")} description={tr("Before my tasks, and “Did you finish?” after")} />
        <Toggle checked={prefs.escalations} onChange={(v) => save({ ...prefs, escalations: v })} label={tr("Tasks nobody has taken")} description={tr("Only when I’m free or was asked")} />
        <Toggle checked={prefs.dog_reminders} onChange={(v) => save({ ...prefs, dog_reminders: v })} label={tr("Dog potty reminders")} />
        <Toggle checked={prefs.chat ?? true} onChange={(v) => save({ ...prefs, chat: v })} label={tr("Chat messages")} description={tr("Family chat and 1-on-1 messages")} />
      </Card>

      <SectionTitle>{tr("Daily briefings")}</SectionTitle>
      <Card className="divide-y divide-line py-1">
        <div className="flex items-center gap-3 py-2">
          <div className="flex-1"><Toggle checked={prefs.morning_enabled} onChange={(v) => save({ ...prefs, morning_enabled: v })} label={tr("Morning overview")} description={tr("Today’s plan, pickups, what still needs someone")} /></div>
          <input type="time" className="input !w-28" value={prefs.morning_time.slice(0, 5)} onChange={(e) => e.target.value && save({ ...prefs, morning_time: e.target.value })} />
        </div>
        <div className="flex items-center gap-3 py-2">
          <div className="flex-1"><Toggle checked={prefs.evening_enabled} onChange={(v) => save({ ...prefs, evening_enabled: v })} label={tr("Evening summary")} description={tr("What got done, what’s left, tomorrow")} /></div>
          <input type="time" className="input !w-28" value={prefs.evening_time.slice(0, 5)} onChange={(e) => e.target.value && save({ ...prefs, evening_time: e.target.value })} />
        </div>
        <div className="flex gap-2 py-3">
          <Button size="sm" variant="ghost" onClick={() => showPreview('briefing_morning')}>{tr("Preview morning")}</Button>
          <Button size="sm" variant="ghost" onClick={() => showPreview('briefing_evening')}>{tr("Preview evening")}</Button>
        </div>
        {preview && <div className="rounded-2xl bg-soft p-3 text-sm"><b>{preview.title}</b><p className="whitespace-pre-line">{preview.body}</p></div>}
        <div className="py-2"><Toggle checked={prefs.heads_up ?? true} onChange={(v) => save({ ...prefs, heads_up: v })} label={tr("Routine heads-ups")} description={tr("7 PM the day before: a routine clashes with your plans, or one you set up has no one yet")} /></div>
        <div className="flex items-center gap-3 py-2">
          <div className="flex-1"><Toggle checked={prefs.week_ahead ?? true} onChange={(v) => save({ ...prefs, week_ahead: v })} label={tr("Sunday week ahead")} description={tr("Sunday 6 PM: breaks, your busiest day, clashes, routines with no one")} /></div>
          <Button size="sm" variant="ghost" onClick={previewWeek}>{tr("Preview")}</Button>
        </div>
      </Card>
    </div>
  )
}

function Privacy() {
  const { me, household, isAdmin, hid, refreshHouseholds } = useHH()
  const qc = useQueryClient()
  const nav = useNavigate()
  const audit = useQuery({
    queryKey: ['audit', hid], enabled: isAdmin,
    queryFn: async () => must(await supabase.from('audit_log').select('*').eq('household_id', hid).order('created_at', { ascending: false }).limit(30)) as { id: number; action: string; entity: string; created_at: string; details: Record<string, unknown> }[],
  })
  async function share(v: boolean) {
    try { must(await supabase.from('household_members').update({ share_calendar_details: v }).eq('id', me!.id).select()); qc.invalidateQueries({ queryKey: ['members'] }); toast.success(tr("Saved")) } catch (e) { showError(e) }
  }
  async function leave() {
    if (!confirm(tr("Leave {household}? You’ll lose access to its schedule and tasks.", { household: household.name }))) return
    try { must(await supabase.rpc('leave_household', { p_household: hid })); localStorage.removeItem('homebase.household'); await refreshHouseholds(); nav('/'); toast.success(tr("You left the household")) } catch (e) { showError(e) }
  }
  async function del() {
    const name = prompt(tr("This permanently deletes {household}, including all schedules, tasks, dog logs and uploaded files. Type the household name to confirm:", { household: household.name }))
    if (name === null) return
    try { must(await supabase.rpc('delete_household', { p_household: hid, p_confirm_name: name })); localStorage.removeItem('homebase.household'); await refreshHouseholds(); nav('/'); toast.success(tr("Household deleted")) } catch (e) { showError(e) }
  }
  return (
    <div>
      <Back title={tr("Privacy & data")} />
      <Card>
        <Toggle checked={me?.share_calendar_details ?? true} onChange={share} label={tr("Share my event details by default")} description={tr("You can also mark any single event as private; others then only see “Busy”.")} />
      </Card>
      <Card className="mt-3 text-sm">
        <p><b>{tr("How your data is handled.")}</b> {tr("Everything is private to your household and protected by row-level security in the database. Files are stored privately and opened through short-lived links. Household data is never used to train public AI models. Reminders and timers are plain scheduled jobs — no AI involved.")}</p>
      </Card>
      {isAdmin && (audit.data ?? []).length > 0 && (
        <>
          <SectionTitle>{tr("Recent admin activity")}</SectionTitle>
          <div className="card divide-y divide-line p-0 text-sm">
            {(audit.data ?? []).map((a) => <div key={a.id} className="px-4 py-2"><b>{a.action}</b> {a.entity} <span className="muted">· {fmtWhen(a.created_at, household.timezone)}</span></div>)}
          </div>
        </>
      )}
      <SectionTitle>{tr("Leave or delete")}</SectionTitle>
      <div className="flex flex-col gap-2">
        <Button variant="secondary" onClick={leave}>{tr("Leave this household")}</Button>
        {isAdmin && <Button variant="danger" onClick={del}>{tr("Delete household and all its data")}</Button>}
      </div>
    </div>
  )
}

function Install() {
  const ios = isIos()
  const standalone = isStandalone()
  return (
    <div>
      <Back title={tr("Install Homebase")} subtitle={tr("Works like an app — no App Store needed")} />
      {standalone && <Card className="mb-3 bg-emerald-50 dark:bg-emerald-900/20"><b>{tr("You’re using the installed app.")}</b> 🎉</Card>}
      <Card className="space-y-3 text-[15px]">
        <div><b>{tr("iPhone / iPad (Safari, iOS 16.4+)")}</b><ol className="muted ml-5 list-decimal text-sm"><li>{tr("Open Homebase in Safari.")}</li><li>{tr("Tap the Share button.")}</li><li>{tr("Choose “Add to Home Screen”, then “Add”.")}</li><li>{tr("Open Homebase from the new icon, then go to Settings → Notifications to turn on reminders.")}</li></ol></div>
        <div><b>{tr("Android (Chrome)")}</b><ol className="muted ml-5 list-decimal text-sm"><li>{tr("Open Homebase in Chrome.")}</li><li>{tr("Tap ⋮ → “Install app” (or “Add to Home screen”).")}</li><li>{tr("Allow notifications when asked in Settings → Notifications.")}</li></ol></div>
        <div><b>{tr("Computer (Chrome, Edge)")}</b><p className="muted text-sm">{tr("Click the install icon in the address bar, or the browser menu → “Install Homebase”.")}</p></div>
      </Card>
      {ios && !standalone && <p className="muted mt-3 text-sm">{tr("Tip: on iPhone, notifications only work from the Home Screen app.")}</p>}
    </div>
  )
}

const LANG_OPTIONS: { value: Lang; label: string }[] = [{ value: 'en', label: tr("English") }, { value: 'vi', label: tr("Tiếng Việt") }]

/** My language: the app and my notifications. Saved on my member row so every phone follows it. */
function LanguageRow() {
  const { me } = useHH()
  const [busy, setBusy] = useState(false)
  async function pick(v: Lang) {
    if (!me || v === getLang()) return
    setBusy(true)
    try {
      must(await supabase.from('household_members').update({ language: v }).eq('id', me.id).select())
      applyLang(v)
    } catch (e) { showError(e); setBusy(false) }
  }
  return (
    <div className="flex min-h-14 items-center gap-3 px-4 py-2.5" data-testid="language-row">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-soft"><Languages className="h-[18px] w-[18px]" /></span>
      <span className="flex-1 font-medium">{tr("Language")}</span>
      <div className={busy ? 'w-48 opacity-60' : 'w-48'}><Segmented<Lang> value={(me?.language ?? getLang()) as Lang} onChange={pick} options={LANG_OPTIONS} /></div>
    </div>
  )
}
