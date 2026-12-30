// App-Hülle offline verfügbar machen. Footage liegt in IndexedDB, nicht im Cache.
// Bei jeder App-Änderung VERSION hochzählen, damit Geräte die neue Fassung laden.
const VERSION = 'framepoint-v511';
const FILES = ['./', 'index.html', 'styles.css', 'app.js', 'vertrag.js', 'slip.js', 'sequenz.js', 'voiceover.js', 'sprechtext.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'hero.jpg', 'logo.png'];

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
// v5.9e/f: Videos aus IndexedDB wie ein Webserver ausliefern (Range → 206), weil iOS große blob:-Videos beim Springen hängen lässt
self.addEventListener('message', (e) => { if (e.data && e.data.frage === 'fpvideo' && e.ports[0]) e.ports[0].postMessage({ fpvideo: 1 }); });
let dbP = null;
const frist = (p, ms, was) => Promise.race([p, new Promise((_, nein) => setTimeout(() => nein(new Error(was + ' dauert zu lange')), ms))]);
function dbOffen() {
  if (dbP) return dbP;
  let w = null, abgelaufen = false;
  const p = new Promise((ok, nein) => {
    const r = indexedDB.open('bt-sichtung');
    r.onupgradeneeded = () => { r.transaction.abort(); };            // die App legt die Datenbank an, nicht der Service Worker
    r.onblocked = () => nein(new Error('Datenbank blockiert'));
    r.onerror = () => nein(r.error || new Error('Datenbank nicht offen'));
    r.onsuccess = () => {
      const db = r.result;
      if (abgelaufen) { db.close(); return; }                             // Frist schon vorbei: Verbindung nicht liegen lassen
      if (!db.objectStoreNames.contains('files')) { db.close(); return nein(new Error('kein Speicher files')); }
      db.onclose = () => { if (dbP === w) dbP = null; };
      db.onversionchange = () => { db.close(); if (dbP === w) dbP = null; };
      ok(db);
    };
  });
  w = frist(p, 5000, 'Datenbank öffnen');
  w.catch(() => { abgelaufen = true; if (dbP === w) dbP = null; });
  dbP = w;
  return w;
}
async function videoBlob(key) {
  const db = await dbOffen();
  return frist(new Promise((ok, nein) => {
    const tx = db.transaction('files'), q = tx.objectStore('files').get(key);
    let wert; q.onsuccess = () => { wert = q.result; };
    tx.oncomplete = () => ok(wert); tx.onerror = () => nein(tx.error); tx.onabort = () => nein(tx.error || new Error('abgebrochen'));
  }), 10000, 'Video lesen');
}
async function videoAntwort(req, roh) {
  const H = { 'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes' };
  if (req.method !== 'GET' && req.method !== 'HEAD') return new Response(null, { status: 405, headers: H });
  let b;
  try { const key = decodeURIComponent(roh); try { b = await videoBlob(key); } catch { b = await videoBlob(key); } }
  catch (e) { return new Response('Video nicht lesbar: ' + (e && e.message), { status: 503, headers: H }); }
  if (!b) return new Response('nicht gefunden', { status: 404, headers: H });
  const typ = b.type || 'video/mp4', n = b.size;
  const voll = () => new Response(req.method === 'HEAD' ? null : b, { status: 200, headers: { ...H, 'Content-Type': typ, 'Content-Length': String(n) } });
  const rh = req.headers.get('range');
  if (!rh || req.method === 'HEAD') return voll();
  const m = /^bytes=(\d*)-(\d*)$/i.exec(rh.trim());
  if (!m || (m[1] === '' && m[2] === '')) return voll();                 // Mehrfach-/unbekannte Bereiche: ganze Datei
  let a, z;
  if (m[1] === '') { a = Math.max(0, n - Number(m[2])); z = n - 1; } else { a = Number(m[1]); z = m[2] === '' ? n - 1 : Math.min(Number(m[2]), n - 1); }
  if (!Number.isFinite(a) || !Number.isFinite(z) || a >= n || a > z) return new Response(null, { status: 416, headers: { ...H, 'Content-Range': `bytes */${n}`, 'Content-Length': '0' } });
  return new Response(b.slice(a, z + 1, typ), { status: 206, headers: { ...H, 'Content-Type': typ, 'Content-Length': String(z - a + 1), 'Content-Range': `bytes ${a}-${z}/${n}` } });
}
// Netz zuerst (neue Fassung sofort), Cache als Rückfall ohne Netz
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  const vp = new URL('fpvideo/', self.registration.scope).pathname;
  if (u.origin === location.origin && u.pathname.startsWith(vp)) { e.respondWith(videoAntwort(e.request, u.pathname.slice(vp.length))); return; }
  // nur die App-Hülle cachen, nie Footage (das liegt schon in IndexedDB)
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.includes('/projekt/')) return;
  // no-cache: immer beim Server nachfragen (GitHub Pages cacht sonst 10 min) – neue Fassungen kommen sofort an.
  // In den Cache nur die App-Hülle (FILES) und nur vollständige 200-Antworten (Astra 18.12.)
  const rel = u.pathname.slice(new URL('./', self.registration.scope).pathname.length) || './';
  const shell = FILES.includes(rel) || rel === './';
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then((r) => {
    if (shell && r.ok && r.status === 200 && r.type === 'basic') { const copy = r.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)).catch(() => {}); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
