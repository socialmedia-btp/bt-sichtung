// App-Hülle offline verfügbar machen. Footage liegt in IndexedDB, nicht im Cache.
// Bei jeder App-Änderung VERSION hochzählen, damit Geräte die neue Fassung laden.
const VERSION = 'framepoint-v59e';
const FILES = ['./', 'index.html', 'styles.css', 'app.js', 'vertrag.js', 'slip.js', 'sequenz.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'hero.jpg', 'logo.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// Push vom Briefkasten (ohne Inhalt): Benachrichtigung zeigen; Tippen öffnet Framepoint (Robert 13.11.)
// Der Push hat keinen Inhalt – den Text (neue Version / Musikvorschläge) holt der Service Worker zu seinem Abo beim Briefkasten.
const BK_URL = 'https://framepoint-briefkasten.bluetacit.workers.dev';
async function pushText() {
  try {
    const abo = await self.registration.pushManager.getSubscription();
    if (!abo) return null;
    const h = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(abo.endpoint)))].map((b) => b.toString(16).padStart(2, '0')).join('');
    const r = await fetch(`${BK_URL}/v1/push/nachricht?e=${h}`, { cache: 'no-store' });
    const j = await r.json();
    return j && j.nachricht;
  } catch { return null; }
}
self.addEventListener('push', (e) => {
  e.waitUntil((async () => {
    let d = null;
    try { d = e.data ? e.data.json() : null; } catch { d = null; }
    d = d || (await pushText()) || {};
    await self.registration.showNotification(d.titel || 'Framepoint', {
      body: d.text || 'Neues von Blue Tacit – tippen zum Öffnen.',
      icon: 'icon-192.png', badge: 'icon-192.png', tag: 'framepoint', renotify: true, data: { url: './' },
    });
  })());
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => {
    const c = cs.find((x) => 'focus' in x);
    return c ? c.focus() : self.clients.openWindow('./');
  }));
});
// v5.9e: Videos aus IndexedDB wie ein Webserver ausliefern (Range → 206), weil iOS große blob:-Videos beim Springen hängen lässt
let dbP = null;
const dbOffen = () => dbP || (dbP = new Promise((ok, nein) => { const r = indexedDB.open('bt-sichtung'); r.onsuccess = () => { const db = r.result; db.onclose = () => { dbP = null; }; db.onversionchange = () => { db.close(); dbP = null; }; ok(db); }; r.onerror = () => { dbP = null; nein(r.error); }; }));
async function videoBlob(key) {
  const db = await dbOffen();
  return new Promise((ok, nein) => { const q = db.transaction('files').objectStore('files').get(key); q.onsuccess = () => ok(q.result); q.onerror = () => nein(q.error); });
}
async function videoAntwort(req, key) {
  let b;
  try { b = await videoBlob(key); } catch { dbP = null; b = await videoBlob(key); }
  if (!b) return new Response('nicht gefunden', { status: 404 });
  const typ = b.type || 'video/mp4', n = b.size;
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.get('range') || '');
  if (!m) return new Response(b, { status: 200, headers: { 'Content-Type': typ, 'Content-Length': String(n), 'Accept-Ranges': 'bytes' } });
  let a, z;
  if (m[1] === '') { a = Math.max(0, n - +m[2]); z = n - 1; } else { a = +m[1]; z = m[2] === '' ? n - 1 : Math.min(+m[2], n - 1); }
  if (a >= n || a > z) return new Response('', { status: 416, headers: { 'Content-Range': `bytes */${n}` } });
  return new Response(b.slice(a, z + 1, typ), { status: 206, headers: { 'Content-Type': typ, 'Content-Length': String(z - a + 1),
    'Content-Range': `bytes ${a}-${z}/${n}`, 'Accept-Ranges': 'bytes' } });
}
// Netz zuerst (neue Fassung sofort), Cache als Rückfall ohne Netz
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (u.origin === location.origin && u.pathname.includes('/fpvideo/')) {
    e.respondWith(videoAntwort(e.request, decodeURIComponent(u.pathname.split('/fpvideo/')[1])));
    return;
  }
  // nur die App-Hülle cachen, nie Footage (das liegt schon in IndexedDB)
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.includes('/projekt/')) return;
  // no-cache: immer beim Server nachfragen (GitHub Pages cacht sonst 10 min) – neue Fassungen kommen sofort an
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then((r) => {
    const copy = r.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
