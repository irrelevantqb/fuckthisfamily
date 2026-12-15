import { useQuery } from '@tanstack/react-query'
import { supabase } from './supabase'
import { resizeImage } from './images'

export type PhotoBucket = 'avatars' | 'chat-photos'

/** A short-lived link to a private photo. Cached so lists don't re-ask for every avatar. */
export function usePhotoUrl(bucket: PhotoBucket, path: string | null | undefined) {
  return useQuery({
    queryKey: ['photo', bucket, path],
    enabled: !!path,
    staleTime: 50 * 60000,
    gcTime: 55 * 60000,
    queryFn: async () => {
      const { data, error } = await supabase.storage.from(bucket).createSignedUrl(path!, 3600)
      if (error) throw error
      return data.signedUrl
    },
  }).data ?? null
}

/** Upload a profile photo for a person or pet; returns the stored path. */
export async function uploadAvatar(householdId: string, subjectId: string, file: Blob) {
  const blob = await resizeImage(file, 512, true)
  const path = `${householdId}/${subjectId}/${crypto.randomUUID()}.jpg`
  const { error } = await supabase.storage.from('avatars').upload(path, blob, { contentType: 'image/jpeg' })
  if (error) throw error
  return path
}

/** Remove an old profile photo file (ignore failures: the link is already gone). */
export async function removeAvatarFile(path: string | null | undefined) {
  if (!path || path.startsWith('http')) return
  await supabase.storage.from('avatars').remove([path])
}

export async function uploadChatPhoto(householdId: string, threadId: string, file: Blob) {
  const blob = await resizeImage(file, 1600)
  const path = `${householdId}/${threadId}/${crypto.randomUUID()}.jpg`
  const { error } = await supabase.storage.from('chat-photos').upload(path, blob, { contentType: 'image/jpeg' })
  if (error) throw error
  return path
}
