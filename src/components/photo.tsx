import { useQueryClient } from '@tanstack/react-query'
import { Camera } from 'lucide-react'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { useHH } from '../app/household'
import { supabase } from '../lib/supabase'
import { errorMessage, must } from '../lib/errors'
import { removeAvatarFile, uploadAvatar } from '../lib/photos'
import type { Member, Pet } from '../lib/types'
import { Avatar } from './ui'
import { tr } from '../lib/i18n'

/** Big avatar with "Change photo" / "Remove" for a person or a pet. */
export function PhotoPicker({ member, pet, size = 88 }: { member?: Member; pet?: Pet; size?: number }) {
  const { hid } = useHH()
  const qc = useQueryClient()
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const current = member ? member.avatar_url : pet?.photo_url ?? null
  const subjectId = member?.id ?? pet!.id

  async function save(path: string | null) {
    if (member) must(await supabase.from('household_members').update({ avatar_url: path }).eq('id', member.id).select())
    else must(await supabase.from('pets').update({ photo_url: path }).eq('id', pet!.id).select())
    qc.invalidateQueries({ queryKey: [member ? 'members' : 'pets'] })
  }
  async function pick(file: File | undefined) {
    if (!file) return
    setBusy(true)
    try {
      const path = await uploadAvatar(hid, subjectId, file)
      await save(path)
      await removeAvatarFile(current)
      toast.success(tr("Photo updated"))
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false); if (input.current) input.current.value = '' }
  }
  async function remove() {
    setBusy(true)
    try { await save(null); await removeAvatarFile(current); toast.success(tr("Photo removed")) }
    catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }

  return (
    <div className="mb-4 flex items-center gap-4">
      <button type="button" onClick={() => input.current?.click()} disabled={busy} aria-label={tr("Change photo")} className="relative rounded-full">
        <Avatar member={member ?? { display_name: pet!.name, color: '#71717A' }} photo={member ? undefined : pet!.photo_url} size={size} />
        <span className="absolute -bottom-0.5 -right-0.5 flex h-8 w-8 items-center justify-center rounded-full bg-accent text-accent-fg ring-4 ring-surface-solid">
          <Camera className="h-4 w-4" />
        </span>
      </button>
      <div className="flex flex-col items-start gap-1">
        <button type="button" className="text-[15px] font-semibold" disabled={busy} onClick={() => input.current?.click()}>
          {busy ? tr("Saving…") : current ? tr("Change photo") : tr("Add photo")}
        </button>
        {current && !busy && <button type="button" className="text-sm text-muted" onClick={remove}>{tr("Remove")}</button>}
      </div>
      <input ref={input} type="file" accept="image/*" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
    </div>
  )
}
