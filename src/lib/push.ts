import { tr } from './i18n'
import { supabase, SW_URL, VAPID_PUBLIC_KEY } from './supabase'

export type PushSupport =
  | { ok: true }
  | { ok: false; reason: 'no-sw' | 'no-push' | 'ios-not-installed' | 'denied' | 'no-key' }

export function isIos() {
  return /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
}
export function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true
}

export function pushSupport(): PushSupport {
  if (!VAPID_PUBLIC_KEY) return { ok: false, reason: 'no-key' }
  if (!('serviceWorker' in navigator)) return { ok: false, reason: 'no-sw' }
  if (isIos() && !isStandalone()) return { ok: false, reason: 'ios-not-installed' }
  if (!('PushManager' in window) || !('Notification' in window)) return { ok: false, reason: 'no-push' }
  if (Notification.permission === 'denied') return { ok: false, reason: 'denied' }
  return { ok: true }
}

export const PUSH_HELP: Record<string, string> = {
  'no-sw': 'This browser can’t run background notifications. You’ll still see reminders inside Homebase.',
  'no-push': 'This browser doesn’t support push notifications. Reminders will appear inside Homebase.',
  'ios-not-installed': 'On iPhone and iPad, notifications work after you add Homebase to your Home Screen: tap Share → “Add to Home Screen”, then open Homebase from the icon and turn notifications on here.',
  denied: 'Notifications are blocked for Homebase. Allow them in your browser or phone settings, then come back.',
  'no-key': 'Push notifications aren’t configured on this server yet (missing VAPID key). In-app reminders still work.',
}

function urlBase64ToUint8Array(base64: string) {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4)
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)))
}

export async function currentSubscription() {
  if (!('serviceWorker' in navigator)) return null
  const reg = await navigator.serviceWorker.getRegistration()
  return (await reg?.pushManager.getSubscription()) ?? null
}

/** Ask permission (must be called from a tap) and register this device. */
export async function enablePush(householdId: string, memberId: string, userId: string) {
  const s = pushSupport()
  if (!s.ok) throw new Error(tr(PUSH_HELP[s.reason]))
  const perm = await Notification.requestPermission()
  if (perm !== 'granted') throw new Error(tr(PUSH_HELP.denied))
  const reg = (await navigator.serviceWorker.getRegistration()) ?? (await navigator.serviceWorker.register(SW_URL))
  await navigator.serviceWorker.ready
  const sub = (await reg.pushManager.getSubscription()) ?? await reg.pushManager.subscribe({
    userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY!),
  })
  const json = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } }
  // replace any old row for this endpoint that belongs to us (e.g. another household)
  await supabase.from('push_subscriptions').delete().eq('endpoint', json.endpoint)
  const { error } = await supabase.from('push_subscriptions').insert({
    household_id: householdId, member_id: memberId, user_id: userId,
    endpoint: json.endpoint, p256dh: json.keys.p256dh, auth: json.keys.auth, user_agent: navigator.userAgent.slice(0, 200),
  })
  if (error) throw error
}

export async function disablePush() {
  const sub = await currentSubscription()
  if (!sub) return
  const { error } = await supabase.from('push_subscriptions').delete().eq('endpoint', sub.endpoint)
  if (error) throw error
  await sub.unsubscribe()
}
