/* Homebase service worker: offline app shell + web push. */
const VERSION = 'hb-v2';
// Public API address + publishable key, passed in the registration URL (see src/lib/supabase.ts).
const params = new URL(self.location.href).searchParams;
const API = params.get('api');
const KEY = params.get('key');
const SHELL = ['/', '/index.html', '/manifest.webmanifest', '/icon.svg', '/icons/icon-192.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // never cache API/Supabase traffic
  if (req.mode === 'navigate') {
    // network first so new deploys show up; fall back to the cached shell offline
    event.respondWith(fetch(req).catch(() => caches.match('/index.html')));
    return;
  }
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/')) {
    event.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put(req, copy));
        }
        return res;
      })),
    );
  }
});

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { title: 'Homebase', body: event.data && event.data.text() }; }
  const title = data.title || 'Homebase';
  const options = {
    body: data.body || '',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: data.tag,
    renotify: !!data.renotify,
    data: { url: data.url || '/', token: data.token || null, kind: data.kind || null },
  };
  // Buttons on the notification itself (Android / computers; iPhone ignores them).
  if (Array.isArray(data.actions) && data.token && API && KEY) options.actions = data.actions.slice(0, 2);
  if (data.kind === 'task_checkin') options.requireInteraction = true;
  event.waitUntil(self.registration.showNotification(title, options));
});

function openApp(path) {
  const target = new URL(path || '/', self.location.origin).href;
  return self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
    for (const w of wins) {
      if ('focus' in w) { w.navigate(target); return w.focus(); }
    }
    return self.clients.openWindow(target);
  });
}

// "I'm done" straight from the notification: one-time token, no app needed.
async function markDone(n) {
  const d = n.data || {};
  try {
    const res = await fetch(API + '/rest/v1/rpc/notification_action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: KEY },
      body: JSON.stringify({ p_token: d.token, p_action: 'done' }),
    });
    const out = res.ok ? await res.json() : null;
    if (out && out.ok) {
      await self.registration.showNotification('Marked done ✓', {
        body: out.title || '', icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', tag: 'done-' + Date.now(),
      });
      return;
    }
  } catch (e) { /* offline: fall through and open the app */ }
  return openApp(d.url);
}

self.addEventListener('notificationclick', (event) => {
  const n = event.notification;
  const url = (n.data && n.data.url) || '/';
  n.close();
  if (event.action === 'done' && n.data && n.data.token && API && KEY) {
    event.waitUntil(markDone(n));
  } else if (event.action === 'help') {
    event.waitUntil(openApp(url + (url.includes('?') ? '&' : '?') + 'help=1'));
  } else {
    event.waitUntil(openApp(url));
  }
});
