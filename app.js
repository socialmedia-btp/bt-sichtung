/* Framepoint (ehem. Burning Balls) – Footage-Auswahl und Feedback auf Tablet/PC (Blue Tacit).
 * Projekt = Ordner aus prepare.py (projekt.json + Proxies + Filmstreifen), einmal importiert → IndexedDB.
 * Zeiten: "real" = Sekunden Ortszeit (inkl. Spur-Versatz), "disp" = Timeline-Position mit gekürzten Lücken.
 * Auswahl-In/Out werden relativ zum Clip gespeichert (Sekunden im Original), damit Versatz-Änderungen sie nicht verschieben.
 */
'use strict';

const GAP = 2;                 // Lücken ohne Aufnahme werden auf max. 2 s gekürzt
const LONGPRESS_MS = 380;
const FINE_PX_PER_FRAME = 14;  // Lupe: so viele Pixel pro Bild
const MARK_LONGPRESS_MS = 450; // langes Drücken auf einen Clip = In, nochmal = Out
const APP_VERSION = 'v5.12';
let PRUEF = new Set(), frZeit = 0; const FREI = new Map();   // FREI: hier gerade freigegeben (Cloudflare-Listen hängen bis ~60 s nach)   // v5.8: Export-IDs der Prüfversionen (Kunden-Freigabe), Zeit der letzten Prüfung
const VBASE = Date.parse('2000-01-01T00:00:00.000Z') / 1000; // Zeitnullpunkt von Schnittversionen (Uhr zeigt 00:00:00)
const TRACK_COLORS = ['#4c9aff', '#3dd68c', '#c084fc', '#ff8a4c', '#f472b6', '#22d3ee'];
const $ = (id) => document.getElementById(id);

/* ---------- IndexedDB ---------- */
const DB = {
  db: null,
  offen: new Set(),
  gross: 0,           // >0 während Videos importiert werden (dann keine Sperr-Warnung)   // laufende Transaktionen – werden beim Verlassen der Seite abgebrochen (siehe pagehide)
  open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('bt-sichtung', 1);
      r.onupgradeneeded = () => {
        const db = r.result;
        db.createObjectStore('projects', { keyPath: 'id' });
        db.createObjectStore('files');
        db.createObjectStore('state');
        db.createObjectStore('notes');
      };
      r.onsuccess = () => {
        DB.db = r.result;
        DB.db.onclose = () => { DB.db = null; };                  // vom Browser geschlossen → beim nächsten Zugriff neu öffnen
        DB.db.onversionchange = () => { try { DB.db.close(); } catch { /* egal */ } DB.db = null; };
        res();
      };
      r.onerror = () => rej(r.error);
    });
  },
  // Verbindung bei Bedarf (wieder) öffnen: iPad-Chrome meldet beim Öffnen der Dateiauswahl „Seite verlassen“ (pagehide),
  // danach ist die Verbindung zu (Feedback 07.11.: Auswahl → „Öffnen“ → nichts passiert)
  bereit() { return DB.db ? Promise.resolve() : (DB.oeffnet = DB.oeffnet || DB.open().finally(() => { DB.oeffnet = null; })); },
  req(store, mode, fn) {
    const p = DB.bereit().then(() => new Promise((res, rej) => {
      const t = DB.db.transaction(store, mode);
      DB.offen.add(t);
      const r = fn(t.objectStore(store));
      t.oncomplete = () => { DB.offen.delete(t); res(r && r.result); };
      t.onerror = () => { DB.offen.delete(t); rej(t.error); };
      t.onabort = () => { DB.offen.delete(t); rej(t.error || new Error('abgebrochen')); };
    }));
    // iPad (Chrome): ein Hintergrund-Tab kann den Speicher sperren → nicht endlos warten, sondern klar melden
    // (große Dateien beim Import brauchen länger; nur kleine Lese-/Schreibvorgänge im Zustand werden überwacht)
    if (store !== 'state' || DB.gross) return p; // während großer Importe warten Zustands-Zugriffe legitim länger
    let timer;
    const wache = new Promise((_, rej) => { timer = setTimeout(() => { DB.haengt(); rej(new Error('Speicher antwortet nicht')); }, 15000); });
    return Promise.race([p.finally(() => clearTimeout(timer)), wache]);  // Warnung nur, wenn der Zugriff wirklich offen bleibt (F01)
  },
  haengt() {
    if (DB.gemeldet) return; DB.gemeldet = true;
    try { log('speicher-haengt'); } catch { /* egal */ }
    modal(`<h2>Speicher blockiert</h2><p>Der App-Speicher antwortet gerade nicht – meist hält ein anderer Framepoint-Tab ihn fest.</p>
      <p><b>Bitte alle anderen Framepoint-Tabs schließen</b> oder den Browser einmal ganz beenden (App-Übersicht → wegwischen) und neu öffnen. Deine Daten bleiben erhalten.</p>
      <div class="row"><span class="grow"></span><button class="primary" onclick="location.reload()">Neu laden</button></div>`);
  },
  get: (s, k) => DB.req(s, 'readonly', (o) => o.get(k)),
  put: (s, v, k) => DB.req(s, 'readwrite', (o) => (k === undefined ? o.put(v) : o.put(v, k))),
  del: (s, k) => DB.req(s, 'readwrite', (o) => o.delete(k)),
  all: (s) => DB.req(s, 'readonly', (o) => o.getAll()),
  keys: (s) => DB.req(s, 'readonly', (o) => o.getAllKeys()),
};

/* ---------- Hilfen ---------- */
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const pad = (n, w = 2) => String(Math.floor(n)).padStart(w, '0');
function clock(sec, fps) {
  sec = ((sec % 86400) + 86400) % 86400;
  let s = `${pad(sec / 3600)}:${pad((sec % 3600) / 60)}:${pad(sec % 60)}`;
  if (fps) s += ':' + pad((sec % 1) * fps + 1e-4);
  return s;
}
function tcClip(sec, fps) {
  const f = Math.round(sec * fps);
  const s = Math.floor(f / fps);
  return `${pad(s / 60)}:${pad(s % 60)}:${pad(f % fps)}`;
}
// v5.9h (Robert 24.12.: „immer Datum und Uhrzeit dranschreiben“): „heute, 24.12., 14:03 Uhr“ bzw. „08.11.2026, 17:38 Uhr“; ohne gültige Zeit leer
function zeitTxt(z) {
  const d = z ? new Date(z) : null; if (!d || isNaN(d)) return '';
  const g = new Date(); g.setDate(g.getDate() - 1);
  const wann = d.toDateString() === new Date().toDateString() ? 'heute, ' : d.toDateString() === g.toDateString() ? 'gestern, ' : '';
  return `${wann}${d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', ...(wann ? {} : { year: 'numeric' }) })}, ${d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}\u00a0Uhr`;
}
const zeitHtml = (z, vor = '') => (zeitTxt(z) ? `<div class="wann">${vor}${zeitTxt(z)}</div>` : '');
const HOCH = new Map();   // Export → Zeit der Bereitstellung laut Briefkasten (dieselbe Zeit wie in der „Laden“-Liste)
const verZeit = (v) => HOCH.get(v.export_id) || v.hochgeladen || (v.manifest && v.manifest.erstellt) || v.imported;
const durTxt = (s) => (s < 60 ? `${s.toFixed(1).replace('.', ',')} s` : `${Math.floor(s / 60)}:${pad(s % 60)} min`);
const fmtGB = (b) => (b / 1e9).toFixed(2).replace('.', ',') + ' GB';
const mbGb = (b) => (b < 1e9 ? Math.max(1, Math.round(b / 1e6)) + ' MB' : fmtGB(b));
function isoToSec(iso) { return Date.parse(iso + 'Z') / 1000; }
function toast(msg, ms = 2200) {
  const t = $('toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), ms);
}
const modalWartet = [];
function modal(html, onReady) {
  if (typeof VO !== 'undefined' && (VO || recStarting)) {   // v5.11: Fenster, die von selbst aufgehen (Push-Frage, Musik), warten das Ende der Aufnahme ab
    modalWartet.push([html, onReady]);
    if (modalWartet.length === 1) { const t = setInterval(() => {   // nacheinander zeigen, keins geht verloren
      if (VO || rec || recStarting || !$('modal').classList.contains('hidden')) return;
      modal(...modalWartet.shift()); if (!modalWartet.length) clearInterval(t);
    }, 400); }
    return;
  }
  $('modalBox').innerHTML = html; $('modal').classList.remove('hidden');
  if (onReady) onReady($('modalBox'));
}
function closeModal() { $('modal').classList.add('hidden'); $('modalBox').innerHTML = ''; }
async function sha1hex(data) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-1', data))].map((b) => b.toString(16).padStart(2, '0')).join('');
}
// Feste Projekt-ID wie bt_v4.project_id_of: aus projekt.json, sonst aus Name + Anlagezeit
// Projekt-ID eines importierten Projekts: beim ersten Import festgeschrieben (überlebt neu erzeugte projekt.json)
async function projPid(p) {
  if (!p.project_id) { p.project_id = await projectIdOf(p.meta); await DB.put('projects', p); }
  return p.project_id;
}
async function projectIdOf(meta) {
  if (meta.project_id) return meta.project_id;
  return 'p-' + (await sha1hex(new TextEncoder().encode(`${meta.name || ''}|${meta.created || ''}`))).slice(0, 12);
}
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/* ---------- Zustand ---------- */
const S = {
  proj: null,          // Eintrag aus 'projects' (inkl. meta = projekt.json)
  clips: [],           // {id, track, name, file, s0, s (inkl. Versatz), dur, fps, ...}
  byId: new Map(),
  tracks: [],
  ps: null,            // Projektzustand v4: {v:4, tab, activeVersion, revision, shortlist: Kontext, versions: [{…, ctx: Kontext}], wartend}
  state: null,         // aktiver Kontext {selections, offsets, takes, ereignisse?, activeTrack, T, pps} (zeigt in S.ps)
  ver: null,           // aktive Version im Edit-Tab (null = Shortlist)
  urls: new Map(),     // Clip-ID → Blob-URL
  sprites: new Map(),  // Clip-ID → Image
  axis: null,
  T: 0,                // Playhead (real)
  pps: 20,             // Pixel pro Sekunde
  activeTrack: null,
  curSel: null,
  playing: false,
  muted: false,
};
const CUT = { mode: false, rec: null, countdown: null };
const TAKE_H = 24; // Höhe einer Cut-Take-Zeile in der Timeline
const COM_H = 28;  // Kommentar-Zeile: antippen = Marker + Sprachnotiz am Abspielzeiger

/* ---------- Projekte ---------- */
async function showHome() {
  if (rec || recStarting) { toast('Erst die Sprachnotiz beenden'); return; }
  if (typeof stopAlles === 'function') stopAlles();
  stopPlay();
  if (S.proj && S.ps && (S.ps.gen || 0) > (S.ps.bkGen || 0) && !$('editor').classList.contains('hidden') && (await bkLink(await projPid(S.proj)))) await bkSend(true);
  await flushSave(); if (S.state) await save(true);
  S.logPid = null;
  $('editor').classList.add('hidden'); $('home').classList.remove('hidden');
  const projs = await DB.all('projects');
  const list = $('projList');
  list.innerHTML = projs.length ? '' : '<p class="hint">Noch kein Projekt. Importiere einen Projektordner.</p>';
  for (const p of projs.sort((a, b) => (b.opened || 0) - (a.opened || 0))) {
    const st = await DB.get('state', p.id);
    const n = st ? (st.shortlist || st).selections.length : 0;
    const nv = st && st.versions ? st.versions.length : 0;
    const jung = Math.max(0, ...((st && st.versions) || []).map((v) => +new Date(verZeit(v)) || 0));
    const el = document.createElement('div');
    el.className = 'proj';
    el.innerHTML = `<div class="info"><div class="name">${esc(p.meta.name)}</div>${jung ? zeitHtml(jung, 'neueste geladene Version: ') : ''}
      <div class="meta">${p.meta.kind === 'kunde' ? 'Video zum Prüfen' : `${p.meta.clips.length} Clips · ${fmtGB(p.bytes || 0)} · ${n} Auswahl`}${nv ? ` · ${nv} Version${nv > 1 ? 'en' : ''}` : ''}${p.missing ? ` · <span style="color:var(--red)">${p.missing} Dateien fehlen</span>` : ''}</div></div>
      <button class="primary">Öffnen</button><button class="ghost danger" title="Projekt vom Gerät löschen">✕</button>`;
    el.querySelector('.primary').onclick = () => openProject(p.id);
    el.querySelector('.danger').onclick = () => deleteProject(p);
    list.appendChild(el);
  }
  if (navigator.storage && navigator.storage.estimate) {
    const e = await navigator.storage.estimate();
    $('storageInfo').textContent = `Speicher dieser App: ${fmtGB(e.usage || 0)} belegt, ca. ${fmtGB(e.quota || 0)} verfügbar.`;
  }
  bkAngeboteZeigen();
}

/* ---------- Versionen laden statt herunterladen + importieren (Robert 07.11.) ----------
 * Robert stellt eine Version mit sichtung/version_teilen.py in den Briefkasten. Wer den Framepoint-Link des Projekts geöffnet
 * hat, sieht sie auf der Startseite (und im Versionen-Blatt) mit „Laden“: Video + version.json kommen direkt vom Briefkasten,
 * danach läuft genau der normale Import (Prüfsumme, Länge, Projektzuordnung). Keine Dateiauswahl – die stürzte am iPad ab. */
async function bkAlleLinks() {
  const ks = (await DB.keys('state')).filter((k) => String(k).startsWith('__bk__'));
  return (await Promise.all(ks.map((k) => DB.get('state', k)))).filter((l) => l && l.key && l.url);
}
async function exportsAufGeraet(pid) {
  for (const p of await DB.all('projects')) {
    if ((await projPid(p)) !== pid) continue;
    const st = await DB.get('state', p.id), da = new Set(await DB.keys('files'));   // Eintrag ohne Video zählt nicht als geladen
    return new Set(((st && st.versions) || []).filter((v) => da.has(v.file)).map((v) => v.export_id));
  }
  return new Set();
}
/* v5.9g (Robert 23.12.: „wenn Sachen zum Laden ausstehen, soll man die löschen können“): ✕ blendet ein Angebot nur auf diesem
 * Gerät aus – Briefkasten, OneDrive und andere Personen mit Link bleiben unberührt. Gemerkt je Export (neue Version = neuer
 * Export, erscheint also normal) bzw. je Footage-Link; ein eigener Schlüssel je Eintrag. Auch gelöschte Projekte/Versionen
 * werden so gemerkt, sonst stünden sie sofort wieder als „Laden“ da. */
const WEG = '__weg__';
const wegId = (x) => (x.v ? x.v.export_id : 'roh:' + x.link.key);
const wegMerken = (id) => DB.put('state', { zeit: Date.now() }, WEG + id);
const wegMenge = async () => new Set((await DB.keys('state')).filter((k) => String(k).startsWith(WEG)).map((k) => k.slice(WEG.length)));
async function angebotEntfernen(x, zurueck, zeile) {
  const pst = x.p && await DB.get('state', x.p.id), nv = ((pst && pst.versions) || []).length;
  if (x.teil && !nv) return deleteProject(x.p);   // Footage schon teilweise geladen → Projekt samt Teil-Dateien löschen
  const name = x.v ? x.v.sequenz : x.link.projekt;
  modal(`<h2>Eintrag entfernen?</h2><p>„${esc(name)}“ verschwindet nur auf diesem Gerät aus der Liste. Bei Blue Tacit und bei anderen mit Link bleibt alles erhalten.</p>
    ${x.teil ? '<p>Das schon geladene Footage wird vom Gerät gelöscht. Deine <b>Versionen, Kommentare und Markierungen bleiben</b>.</p>' : ''}
    <p class="hint">Zurückholen: „Entfernte wieder anzeigen“ unter der Liste.</p>
    <div class="row"><button id="weNo">Abbrechen</button><span class="grow"></span><button id="weJa" class="primary">Entfernen</button></div>`, (b) => {
    b.querySelector('#weNo').onclick = zurueck || closeModal;
    b.querySelector('#weJa').onclick = async () => {
      b.querySelector('#weJa').disabled = true;
      // Footage zuerst löschen, damit das Merken auch bei vollem Speicher geht
      try { if (x.p) await footageLoeschen(x.p); await wegMerken(wegId(x)); } catch { closeModal(); toast('Entfernen ging nicht – bitte noch einmal versuchen', 4000); return; }
      log('angebot-entfernt', { id: x.v ? x.v.export_id : 'footage' });
      // Reste eines früher abgebrochenen Ladens (Dateien ohne Projekteintrag)
      if (!x.v) {
        const ids = (await DB.all('projects')).map((p) => p.id + '/');
        for (const k of await DB.keys('files')) if (String(k).startsWith(x.link.projekt + '|') && !ids.some((i) => k.startsWith(i))) await DB.del('files', k).catch(() => {});
      }
      if (zeile) zeile.remove();             // sofort weg, nicht erst nach der Netzabfrage
      closeModal(); if (zurueck) zurueck(); else showHome();
    };
  });
}
// Nur das Footage eines Projekts vom Gerät nehmen; Versionen (…/versionen/…) und der ganze Stand bleiben
async function footageLoeschen(p) {
  let frei = 0;
  for (const k of await DB.keys('files')) if (String(k).startsWith(p.id + '/') && !k.startsWith(p.id + '/versionen/')) {
    const b = await DB.get('files', k).catch(() => null); frei += (b && b.size) || 0;
    await DB.del('files', k).catch(() => {});
  }
  if (nurVersionen(p)) return;
  // War das Projekt zuletzt offen: Stand ausdrücklich sichern – save() schluckt Fehler (z. B. Speicher voll). Misslingt es,
  // bleibt er im Arbeitsspeicher und der Aufrufer meldet es (Astra 23.12.)
  const offen = S.proj && S.proj.id === p.id && S.ps;
  if (offen && !S.noSave) { clearTimeout(saveTimer); pendingWrite = null; await DB.put('state', JSON.parse(JSON.stringify(S.ps)), p.id); }
  await DB.put('projects', { ...p, bytes: Math.max(0, (p.bytes || 0) - frei), missing: 0, meta: { ...p.meta, project_id: p.project_id || p.meta.project_id, kind: 'kunde', tracks: [], clips: [] } });
  if (offen) { S.proj = null; S.ps = null; S.state = null; S.ver = null; }   // beim Öffnen frisch laden
}
function wegFenster(liste, zurueck) {
  const fertig = async (xs) => { for (const x of xs) await DB.del('state', WEG + wegId(x)); log('angebot-wieder-da', { n: xs.length }); closeModal(); if (zurueck) zurueck(); else showHome(); };
  modal(`<h2>Entfernte Einträge</h2><div class="ver-list">${liste.map((x, i) => `<div class="ver"><div class="info"><div class="name">${x.v ? '📥' : '🎞'} ${esc(x.v ? x.v.sequenz : x.link.projekt)}</div>${x.v ? zeitHtml(x.v.hochgeladen) : ''}
      <div class="meta">${x.v ? esc(x.v.projekt || '') : 'Footage zum Sichten'}</div></div><button data-wieder="${i}">Wieder anzeigen</button></div>`).join('')}</div>
    <div class="row"><button id="wfNo">Schließen</button><span class="grow"></span>${liste.length > 1 ? '<button id="wfAlle" class="primary">Alle wieder anzeigen</button>' : ''}</div>`, (b) => {
    b.querySelector('#wfNo').onclick = zurueck || closeModal;
    b.querySelectorAll('[data-wieder]').forEach((x) => x.onclick = () => fertig([liste[+x.dataset.wieder]]));
    const a = b.querySelector('#wfAlle'); if (a) a.onclick = () => fertig(liste);
  });
}
const wegKnopf = (n) => (n ? `<button class="ghost weg-knopf" data-weg>↩ Entfernte wieder anzeigen (${n})</button>` : '');
// Knöpfe der Angebots-Zeilen (Startseite und Versionen-Blatt)
function angebotKnoepfe(box, liste, roh, weg, zurueck) {
  box.querySelectorAll('[data-laden]').forEach((b) => b.onclick = () => bkLaden(liste[+b.dataset.laden]));
  box.querySelectorAll('[data-roh]').forEach((b) => b.onclick = () => bkRohLaden(roh[+b.dataset.roh].link));
  box.querySelectorAll('[data-ladenweg]').forEach((b) => b.onclick = () => angebotEntfernen(liste[+b.dataset.ladenweg], zurueck, b.closest('.proj')));
  box.querySelectorAll('[data-rohweg]').forEach((b) => b.onclick = () => angebotEntfernen(roh[+b.dataset.rohweg], zurueck, b.closest('.proj')));
  const w = box.querySelector('[data-weg]'); if (w) w.onclick = () => wegFenster(weg, zurueck);
}
// Versionen im Briefkasten, die auf diesem Gerät noch fehlen: [{link, v, weg}] – entfernte nur mit mitWeg
async function bkOffen(nurPid, mitWeg) {
  const out = [], weg = await wegMenge();
  for (const link of await bkAlleLinks()) {
    if (nurPid && link.project_id !== nurPid) continue;
    if (link.abgeschlossen) continue;   // v4.9w: abgeschlossen → keine Versionen mehr anbieten
    let r;
    try { r = await (await fetch(`${link.url}/v1/versionen?k=${encodeURIComponent(link.key)}`)).json(); } catch { continue; }
    if (!r || !r.ok) continue;
    const da = await exportsAufGeraet(link.project_id);
    for (const v of r.versionen || []) if (v.hochgeladen) HOCH.set(v.export_id, v.hochgeladen);
    for (const v of r.versionen || []) if (!da.has(v.export_id)) out.push({ link, v, weg: weg.has(v.export_id) });
  }
  out.sort((a, b) => String(b.v.hochgeladen || '').localeCompare(String(a.v.hochgeladen || '')));   // v5.9h: neueste oben
  return mitWeg ? out : out.filter((x) => !x.weg);
}
const angebotHtml = ({ v }, i) => `<div class="proj neu"><div class="info"><div class="name">📥 ${esc(v.sequenz)}</div>${zeitHtml(v.hochgeladen)}
  <div class="meta">${v.pruefung ? '🔒 Prüfversion – noch nicht beim Kunden · ' : ''}${esc(v.projekt || '')} · neue Version zum Prüfen · ${durTxt(v.dauer || 0)} · ${(v.bytes / 1e6).toFixed(0)} MB</div></div>
  <button class="primary" data-laden="${i}">Laden</button><button class="ghost danger" data-ladenweg="${i}" title="Aus der Liste entfernen">✕</button></div>`;
const fertigHtml = (l, i) => `<div class="proj"><div class="info"><div class="name">🏁 ${esc(l.projekt || (l.aufgeraeumt && l.aufgeraeumt.projekt) || 'Projekt')}</div>
  <div class="meta">abgeschlossen · nichts mehr auf diesem Gerät gespeichert${l.aufgeraeumt && l.aufgeraeumt.bytes ? ` (${mbGb(l.aufgeraeumt.bytes)} freigegeben)` : ''}</div></div>
  <button class="primary" data-fin="${i}">Final-Links</button><button class="ghost danger" data-finweg="${i}" title="Eintrag entfernen">✕</button></div>`;
let angebotLauf = 0;
async function bkAngeboteZeigen() {
  const box = $('bkAngebote'); if (!box) return;
  const lauf = ++angebotLauf;
  const links = await bkAlleLinks().catch(() => []);
  const [alle, alleRoh] = await Promise.all([bkOffen(null, true).catch(() => []), bkRohOffen().catch(() => [])]);
  const liste = alle.filter((x) => !x.weg), roh = alleRoh.filter((x) => !x.weg), weg = [...alleRoh, ...alle].filter((x) => x.weg);
  if (lauf !== angebotLauf || $('home').classList.contains('hidden')) return;
  const fertigListe = [];
  for (const l of links) if (l.abgeschlossen && !(await projAufGeraet(l.project_id))) fertigListe.push(l);
  if (lauf !== angebotLauf) return;
  box.innerHTML = fertigListe.map(fertigHtml).join('') + roh.map(rohHtml).join('') + liste.map(angebotHtml).join('') + wegKnopf(weg.length)
    // Home-Bildschirm-App ohne Link (z. B. vorher ohne Link hinzugefügt): Link aus der Nachricht einfügen
    + (!links.length && standalone() ? `<div class="proj neu"><div class="info"><div class="name">🔗 Feedback-Link von Blue Tacit</div>
      <div class="meta">Link in der Nachricht lange drücken → „Kopieren“, dann hier tippen</div></div><button class="primary" id="bkPaste">Link einfügen</button></div>` : '');
  angebotKnoepfe(box, liste, roh, weg);
  box.querySelectorAll('[data-fin]').forEach((b) => b.onclick = async () => {
    const l = fertigListe[+b.dataset.fin];
    try { const j = await (await fetch(`${l.url}/v1/final?k=${encodeURIComponent(l.key)}`)).json(); if (j.final) return finFenster(j.final, l); } catch { /* offline */ }
    toast('Final-Dateien noch nicht da (oder kein Internet)', 3000);
  });
  box.querySelectorAll('[data-finweg]').forEach((b) => b.onclick = () => {
    const l = fertigListe[+b.dataset.finweg];
    modal(`<h2>Eintrag entfernen?</h2><p>„${esc(l.projekt || '')}“ verschwindet von der Startseite. Die Final-Dateien in OneDrive bleiben; den Link
      hast du auch per Mitteilung bekommen.</p><div class="row"><button onclick="closeModal()">Abbrechen</button><span class="grow"></span><button id="fwJa" class="primary">Entfernen</button></div>`, (m) => {
      m.querySelector('#fwJa').onclick = async () => { await DB.del('state', '__bk__' + l.project_id).catch(() => {}); closeModal(); showHome(); };
    });
  });
  const pb = $('bkPaste'); if (pb) pb.onclick = bkLinkEinfuegen;
  if (liste.length) log('versionen-angeboten', { n: liste.length });
}
// iOS öffnet Links nie in der Home-Bildschirm-App (Robert 08.11.) → kopierten Link mit einem Tipp übernehmen:
// erst direkt aus der Zwischenablage (iOS fragt „Einfügen erlauben“), sonst Eingabefeld
const bkKeyAus = (t) => { const m = String(t || '').match(/[?&]bk=([A-Za-z0-9_-]{20,64})/) || String(t || '').trim().match(/^([A-Za-z0-9_-]{20,64})$/); return m ? m[1] : null; };
async function bkLinkEinfuegen() {
  try {
    const key = navigator.clipboard && navigator.clipboard.readText ? bkKeyAus(await navigator.clipboard.readText()) : null;
    if (key) { log('bk-link-eingefuegt', { weg: 'zwischenablage' }); return bkSetup(key, null); }
  } catch { /* nicht erlaubt → Feld */ }
  bkLinkFeld();
}
function bkLinkFeld() {
  modal(`<h2>Feedback-Link einfügen</h2><p class="hint">In der Nachricht von Blue Tacit den Link lange drücken → „Kopieren“, dann hier ins Feld tippen → „Einfügen“.</p>
    <input id="bkIn" type="url" placeholder="https://socialmedia-btp.github.io/bt-sichtung/?bk=…" style="width:100%;min-height:44px">
    <div class="row"><button id="bkNo">Abbrechen</button><button id="bkOk" class="primary">Übernehmen</button></div>`, (b) => {
    b.querySelector('#bkNo').onclick = closeModal;
    b.querySelector('#bkOk').onclick = async () => {
      const key = bkKeyAus(b.querySelector('#bkIn').value);
      if (!key) { toast('Das ist kein Feedback-Link – bitte den ganzen Link einfügen', 4000); return; }
      log('bk-link-eingefuegt', { weg: 'feld' });
      closeModal(); await bkSetup(key, null);
    };
  });
}
async function bkLaden({ link, v }) {
  const q = (x) => `k=${encodeURIComponent(link.key)}&e=${encodeURIComponent(v.export_id)}`;
  log('version-laden-start', { export: v.export_id, mb: +(v.bytes / 1e6).toFixed(1) });
  modal(`<h2>${esc(v.sequenz)}</h2><div class="progress"><div id="ldBar" style="width:2%"></div></div><p id="ldTxt" class="hint">Version wird geladen …</p>
    <p class="hint">Bitte die App offen lassen, bis das Video da ist.</p>`);
  try {
    const mr = await fetch(`${link.url}/v1/version/manifest?${q()}`);
    if (!mr.ok) throw new Error((await mr.json().catch(() => ({}))).fehler || 'Versionsdatei nicht erreichbar');
    const man = await mr.text();
    const vr = await fetch(`${link.url}/v1/version/video?${q()}`);
    if (!vr.ok || !vr.body) throw new Error('Video nicht erreichbar');
    const total = +vr.headers.get('content-length') || v.bytes, rd = vr.body.getReader(), teile = [];
    let n = 0;
    for (;;) {
      const { done, value } = await rd.read();
      if (done) break;
      teile.push(value); n += value.length;
      const bar = $('ldBar'), txt = $('ldTxt');
      if (bar) bar.style.width = Math.max(2, Math.round(n / total * 100)) + '%';
      if (txt) txt.textContent = `Version wird geladen … ${(n / 1e6).toFixed(0)} von ${(total / 1e6).toFixed(0)} MB`;
    }
    if (n !== total) throw new Error(`Verbindung abgebrochen (${(n / 1e6).toFixed(0)} von ${(total / 1e6).toFixed(0)} MB) – bitte noch einmal „Laden“`);
    log('version-geladen', { export: v.export_id, mb: +(n / 1e6).toFixed(1) });
    setTimeout(pushFragen, 3500);   // nach dem ersten Laden einmal fragen: Mitteilung bei der nächsten Version
    const base = v.datei.replace(/\.[^.]+$/, '');
    const vfile = new File(teile, v.datei, { type: 'video/mp4' }); teile.length = 0;   // Teilstücke freigeben (Arbeitsspeicher)
    await importKundenVersion([vfile, new File([man], base + '.json', { type: 'application/json' })]);
  } catch (e) {
    log('version-laden-fehler', { export: v.export_id, msg: String(e && e.message || e) });
    modal(`<h2>Laden nicht möglich</h2><p>${esc(e && e.message || e)}</p><p class="hint">Prüfe die Internetverbindung und versuche es noch einmal.</p>
      <div class="row"><span class="grow"></span><button class="primary" onclick="closeModal()">OK</button></div>`);
  }
}

/* ---------- Rohmaterial zum Sichten direkt aus Roberts OneDrive (über den Briefkasten, Robert 10.11.) ----------
 * Nur Links, die Robert mit --rohmaterial angelegt hat (Team, keine Kunden). Der Briefkasten liest den Projektordner per
 * Microsoft Graph und reicht jede Datei durch. Danach läuft der normale Projekt-Import; schon geladene Dateien werden
 * übersprungen → nach einem Abbruch einfach noch einmal „Laden“ (setzt fort). */
async function projAufGeraet(pid) {
  for (const p of await DB.all('projects')) if ((await projPid(p)) === pid) return p;
  return null;
}
// Projekt ohne Footage, angelegt beim Laden einer Version → das Footage steht weiter aus (Robert 23.12.)
const nurVersionen = (p) => p.meta.kind === 'kunde';
// Links mit Rohmaterial, deren Footage auf diesem Gerät fehlt oder unvollständig ist: [{link, p, teil, weg}] (teil = angefangen)
async function bkRohOffen() {
  const out = [], weg = await wegMenge();
  for (const link of await bkAlleLinks()) {
    let r;
    try { r = await (await fetch(`${link.url}/v1/link?k=${encodeURIComponent(link.key)}`)).json(); } catch { continue; }
    if (r && r.ok && r.abgeschlossen && !link.abgeschlossen) { link.abgeschlossen = { zeit: null }; await DB.put('state', link, '__bk__' + link.project_id).catch(() => {}); }
    if (!r || !r.ok || !r.rohmaterial || link.abgeschlossen) continue;
    const p = await projAufGeraet(link.project_id);
    if (!p || p.missing || nurVersionen(p)) out.push({ teil: !!p && !nurVersionen(p), link: { ...link, projekt: r.projekt || link.projekt }, p, weg: weg.has('roh:' + link.key) });
  }
  return out;
}
const rohHtml = ({ link, p, teil }, i) => `<div class="proj neu"><div class="info"><div class="name">🎞 ${esc(link.projekt)}</div>
  <div class="meta">${teil ? `Footage unvollständig · ${p.missing} Dateien fehlen noch` : 'Footage zum Sichten · kommt direkt aus OneDrive'}</div></div>
  <button class="primary" data-roh="${i}">${teil ? 'Fortsetzen' : 'Laden'}</button><button class="ghost danger" data-rohweg="${i}" title="${teil ? 'Vom Gerät löschen' : 'Aus der Liste entfernen'}">✕</button></div>`;
// Eine Datei vom Briefkasten holen (3 Versuche), Fortschritt in MB an fortschritt(n)
async function bkRohDatei(link, name, fortschritt) {
  let fehler;
  for (let versuch = 0; versuch < 3; versuch++) {
    try {
      const r = await fetch(`${link.url}/v1/projekt/datei?k=${encodeURIComponent(link.key)}&n=${encodeURIComponent(name)}`, { cache: 'no-store' });
      if (!r.ok || !r.body) throw new Error((await r.json().catch(() => ({}))).fehler || `HTTP ${r.status}`);
      const soll = +r.headers.get('content-length') || 0, rd = r.body.getReader(), teile = [];
      let n = 0;
      for (;;) { const { done, value } = await rd.read(); if (done) break; teile.push(value); n += value.length; fortschritt(n); }
      if (soll && n !== soll) throw new Error(`unvollständig (${n} von ${soll} Bytes)`);
      return new Blob(teile);
    } catch (e) { fehler = e; log('roh-datei-fehler', { name, versuch, msg: String(e && e.message || e) }); await new Promise((ok) => setTimeout(ok, 1500 * (versuch + 1))); }
  }
  throw new Error(`${name}: ${fehler && fehler.message || fehler}`);
}
async function bkRohLaden(link) {
  log('roh-laden-start', { projekt: link.projekt });
  modal(`<h2>${esc(link.projekt)}</h2><p class="hint">Dateiliste wird geholt …</p>`);
  try {
    const r = await (await fetch(`${link.url}/v1/projekt/dateien?k=${encodeURIComponent(link.key)}`, { cache: 'no-store' })).json().catch(() => null);
    if (!r || !r.ok) throw new Error(r && r.fehler === 'kein_rohmaterial' ? 'Für diesen Link ist kein Footage freigegeben' : (r && r.fehler) || 'Briefkasten nicht erreichbar');
    let gesamt = 0;
    const groesse = new Map(r.dateien.map((f) => [f.name, f.bytes]));
    // „Dateien“ für importFiles: holen erst, wenn der Import sie braucht (und nur, wenn sie noch fehlen)
    const dateien = r.dateien.map((f) => ({
      name: f.name, size: f.bytes, fern: true,
      async arrayBuffer() {
        const blob = await bkRohDatei(link, f.name, (n) => {
          const t = $('impTxt'); if (t) t.textContent = `${f.name} · ${(n / 1e6).toFixed(1)} / ${(f.bytes / 1e6).toFixed(1)} MB · gesamt ${((gesamt + n) / 1e9).toFixed(2)} GB`;
        });
        gesamt += f.bytes;
        return blob.arrayBuffer();
      },
      async text() { return new TextDecoder().decode(await this.arrayBuffer()); },
    }));
    log('roh-liste', { dateien: dateien.length, gb: +(r.bytes / 1e9).toFixed(2) });
    await importFiles(dateien, null, { fern: true, groesse });
    log('roh-laden-fertig', { projekt: link.projekt });
  } catch (e) {
    log('roh-laden-fehler', { msg: String(e && e.message || e) });
    modal(`<h2>Laden unterbrochen</h2><p>${esc(e && e.message || e)}</p><p class="hint">Schon geladene Dateien bleiben auf dem Gerät. Tippe auf der Startseite noch einmal auf „Fortsetzen“.</p>
      <div class="row"><span class="grow"></span><button class="primary" onclick="closeModal();showHome()">OK</button></div>`);
  }
}

async function importFiles(fileList, dirHandle, opt = {}) {
  const files = [...fileList];
  const jsons = files.filter((f) => f.name.toLowerCase().endsWith('.json'));
  const pj = jsons.find((f) => /projekt/i.test(f.name)) || jsons[0];
  // Falscher Knopf erwischt? Schnittversion (Video + Versions-JSON) bzw. nur ein Video → als Version importieren
  if (!dirHandle && !jsons.some((f) => /projekt/i.test(f.name))) {
    for (const f of jsons) {
      try { const d = JSON.parse(await f.text()); if (d.format === 'bt-version') { toast('Das ist eine Schnittversion – wird als Version importiert', 3000); return importKundenVersion(files); } } catch { /* nächste */ }
    }
    if (!jsons.length && files.length === 1 && /\.(mp4|mov|m4v)$/i.test(files[0].name)) {
      toast('Nur ein Video gewählt – zum Prüfen von Blue Tacit bitte „Schnittversion prüfen“ und Video + .json wählen', 6000); return;
    }
  }
  if (!pj) { toast('projekt.json fehlt in der Auswahl – für eine Schnittversion „Schnittversion prüfen“ nehmen', 5000); return; }
  let meta;
  try { meta = JSON.parse(await pj.text()); } catch { toast('projekt.json ist nicht lesbar'); return; }
  if (meta.format === 'bt-sichtung-auswahl') { openSaveFileFromHome(pj); return; }
  if (meta.format !== 'bt-sichtung') { toast('Keine Framepoint-Projektdatei'); return; }
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();

  // Zuordnung über die feste Projekt-ID (F02). Ohne project_id in projekt.json (ältere prepare.py): gleicher Name = dasselbe
  // Projekt, auch wenn prepare.py es neu erzeugt hat – aber nur bei genau einem Treffer.
  const pid = await projectIdOf(meta), projs = await DB.all('projects');
  let same = projs.find((x) => x.project_id === pid || (meta.project_id && x.meta.project_id === meta.project_id));
  if (!same && !meta.project_id) {
    const byName = projs.filter((x) => x.meta.name === meta.name && !x.meta.project_id);
    if (byName.length > 1) { toast(`Mehrere Projekte heißen „${meta.name}“ – bitte das alte erst entfernen`, 5000); return; }
    same = byName[0];
  }
  const id = same ? same.id : meta.name + '|' + meta.created;
  log('import', { name: meta.name, dateien: files.length, vorhanden: !!same });
  const byName = new Map(files.map((f) => [f.name, f]));
  const needed = meta.clips.flatMap((c) => [c.file, c.sprite]);
  const have = new Set(await DB.keys('files'));
  // Laden aus OneDrive: Projekt gleich anlegen – wird die App mittendrin beendet, gibt es trotzdem „Fortsetzen“ und ✕ (v5.9g)
  if (opt.fern && !same) await DB.put('projects', { id, project_id: pid, meta, bytes: 0, missing: needed.length, opened: Date.now() });
  modal(`<h2>Importiere ${esc(meta.name)}</h2><div class="progress"><div id="impBar"></div></div><p id="impTxt" class="hint"></p>`);
  let done = 0, bytes = 0, abbruch = null;
  DB.gross++;
  try {
  for (const name of needed) {
    const f = byName.get(name);
    const key = id + '/' + name;
    if (f && !(opt.fern && have.has(key))) { // aus OneDrive: schon geladene Dateien überspringen (= Fortsetzen)
      // Inhalt kopieren statt File-Referenz speichern (iOS löscht die Picker-Kopie später)
      const blob = new Blob([await f.arrayBuffer()], { type: name.endsWith('.jpg') ? 'image/jpeg' : 'video/mp4' });
      await DB.put('files', blob, key);
      have.add(key);
      bytes += blob.size;
    }
    done++;
    $('impBar').style.width = (100 * done / needed.length) + '%';
    $('impTxt').textContent = `${done} / ${needed.length} · ${name}`;
  }
  } catch (e) { if (!opt.fern) throw e; abbruch = e; } finally { DB.gross--; }
  const missing = needed.filter((n) => !have.has(id + '/' + n)).length;
  const old = await DB.get('projects', id);
  const project_id = (old && old.project_id) || (old ? await projectIdOf(old.meta) : pid); // einmal vergeben, bleibt fest
  await DB.put('projects', { id, project_id, meta, bytes: (old ? old.bytes : 0) + bytes, missing, opened: Date.now() });
  if (dirHandle) await DB.put('state', dirHandle, '__dir__' + id);
  if (abbruch) throw abbruch; // Projekt ist angelegt (mit fehlenden Dateien) → Startseite bietet „Fortsetzen“
  closeModal();
  toast(missing ? `Importiert – ${missing} Dateien fehlen noch` : 'Projekt importiert');
  showHome();
}

async function deleteProject(p) {
  const st = await DB.get('state', p.id).catch(() => null), link = await bkLink(await projPid(p));
  const n = st ? contexts(st).reduce((a, c) => a + ((c && c.selections) || []).length, 0) : 0, nv = ((st && st.versions) || []).length;
  modal(`<h2>Projekt löschen?</h2><p>„${esc(p.meta.name)}“ wird von diesem Gerät entfernt, mit allen Videos${nv ? `, ${nv} Version${nv > 1 ? 'en' : ''}` : ''}${n ? ` und <b>${n} Markierung${n > 1 ? 'en' : ''}/Kommentar${n > 1 ? 'en' : ''}</b>. Vorher senden oder speichern, falls du sie noch brauchst` : ''}.</p>
    ${link ? '<p class="hint">Die Videos bleiben bei Blue Tacit erhalten. Neu laden: Startseite → „Entfernte wieder anzeigen“.</p>' : ''}
    <div class="row"><button id="mNo">Abbrechen</button><button id="mYes" class="primary">Löschen</button></div>`, (b) => {
    b.querySelector('#mNo').onclick = closeModal;
    b.querySelector('#mYes').onclick = async () => {
      b.querySelector('#mYes').disabled = true;
      // war es zuletzt geöffnet, würde showHome seinen Stand sonst wieder zurückschreiben
      if (S.proj && S.proj.id === p.id) { clearTimeout(saveTimer); pendingWrite = null; S.proj = null; S.ps = null; S.state = null; S.ver = null; }
      await geraetLeeren(p);
      // danach merken, damit nichts davon gleich wieder als „Laden“ erscheint – erst nach dem Freigeben: bei vollem Speicher
      // ginge das Merken nicht und darf das Löschen nicht verhindern (Astra 23.12.)
      try {
        for (const v of (st && st.versions) || []) if (v.export_id) await wegMerken(v.export_id);
        if (link && !nurVersionen(p)) await wegMerken('roh:' + link.key);   // nie geladenes Footage bleibt als „Laden“ stehen
      } catch { toast('Gelöscht – kann aber noch einmal unter „Laden“ erscheinen', 4000); }
      log('projekt-geloescht', { name: p.meta.name, versionen: nv });
      closeModal(); showHome();
    };
  });
}

/* ---------- Projekt öffnen ---------- */
async function openProject(id) {
  if (typeof stopAlles === 'function') { stopAlles(); pvReset(); }
  await flushSave();
  const p = await DB.get('projects', id);
  S.logPid = id;
  p.opened = Date.now(); DB.put('projects', p);
  S.proj = p; S.noSave = false;
  for (const u of S.urls.values()) URL.revokeObjectURL(u);
  S.urls.clear(); S.sprites.clear();
  S.footTracks = p.meta.tracks.map((t, i) => ({ ...t, color: TRACK_COLORS[i % TRACK_COLORS.length] }));
  S.footClips = p.meta.clips.map((c) => ({ ...c, s0: isoToSec(c.start) }));
  S.ps = await migrateState(await DB.get('state', id), id);
  // Notfall-Sicherung vom letzten Verlassen übernehmen, wenn sie neuer ist als der gespeicherte Stand (F02)
  try {
    const nf = JSON.parse(localStorage.getItem('fp-notfall') || 'null');
    if (nf && nf.pid === id && (nf.gen || 0) > (S.ps.gen || 0) && nf.ps && nf.ps.v === 4) {
      S.ps = nf.ps; log('notfall-uebernommen', { gen: nf.gen });
      await DB.put('state', JSON.parse(JSON.stringify(S.ps)), id);
    }
    if (nf && nf.pid === id) localStorage.removeItem('fp-notfall');
  } catch { /* egal */ }
  // Footage-Zeiten auch dann setzen, wenn das Projekt im Edit-Tab startet (Export braucht sie)
  for (const c of S.footClips) c.s = c.s0 + (S.ps.shortlist.offsets[c.track] || 0);
  S.hist = {}; S.state = null; S.ver = null;
  if (await gleichnamigeAusduennen()) await DB.put('state', JSON.parse(JSON.stringify(S.ps)), id);

  await swVideoPruefung;   // erst wissen, ob der Service Worker Videos ausliefern kann (max. 1,5 s)
  // Video-URLs + Filmstreifen
  for (const c of S.footClips) {
    c.dbKey = id + '/' + c.file;
    const v = await DB.get('files', c.dbKey);
    c.missing = !v;
    if (v) S.urls.set(c.id, vidUrl(c.dbKey, v));
    const sp = await DB.get('files', id + '/' + c.sprite);
    if (sp) { const img = new Image(); img.onload = requestDraw; img.src = URL.createObjectURL(sp); S.sprites.set(c.id, img); }
  }
  $('projTitle').textContent = p.meta.name;
  $('tabs').classList.toggle('hidden', p.meta.kind === 'version' || p.meta.kind === 'kunde');
  if (!S.footClips.length && !S.ps.versions.length) { // Kunden-Projekt, Version noch nicht (mehr) da
    S.state = S.ps.shortlist; S.clips = []; S.byId = new Map(); markSaved(true);
    versionSheet(); return;
  }
  $('home').classList.add('hidden'); $('editor').classList.remove('hidden');
  let vOk = S.ps.tab === 'edit' && S.ps.versions.some((v) => v.version_id === S.ps.activeVersion);
  if (!S.footClips.length && !vOk) { S.ps.activeVersion = S.ps.versions[S.ps.versions.length - 1].version_id; vOk = true; } // ohne Footage immer Edit
  await enterContext(vOk ? 'edit' : 'shortlist', vOk ? S.ps.activeVersion : null);
  markSaved(true); ensureStandFile(); bkRender();
  setTimeout(querAuto, 50);
  log('projekt-offen', { name: p.meta.name, clips: S.footClips.length, auswahl: S.ps.shortlist.selections.length, versionen: S.ps.versions.length, tab: S.ps.tab });
}

/* ---------- Kontexte (v4) ----------
 * Ein Projekt = ein Dreh. Kontext „Shortlist“ = Footage (Ortszeit, gekürzte Lücken); je importierter Version ein eigener
 * Kontext mit fortlaufender Sequenzzeit (Kommentare, Cut-Takes, Änderungs-Ereignisse, Position, Zoom, Undo). */
const newCtx = (extra) => ({ selections: [], offsets: {}, takes: [], activeTrack: null, T: null, pps: null, ...extra });
const contexts = (ps) => (ps.v === 4 ? [ps.shortlist, ...ps.versions.map((v) => v.ctx)] : [ps]);
async function migrateState(raw, pid) {
  if (raw && raw.v === 4) return raw;
  const ps = { v: 4, tab: 'shortlist', activeVersion: null, revision: 0, versions: [], wartend: {},
    shortlist: newCtx(raw ? { ...raw, takes: raw.takes || [] } : { pps: 20 }) };
  try {
    // v3-Stand unverändert sichern und neuen Stand schreiben – beides oder nichts
    await DB.req('state', 'readwrite', (o) => { if (raw) o.put(raw, '__v3__' + pid); return o.put(JSON.parse(JSON.stringify(ps)), pid); });
    if (raw) log('migration-v3', { auswahl: raw.selections.length, takes: (raw.takes || []).length });
  } catch (e) {
    log('migration-fehler', { msg: String(e && e.message || e) });
    S.noSave = true;
    modal(`<h2>Gerätespeicher voll</h2><p>Dein bisheriger Stand ist unverändert, konnte aber nicht ins neue Format übernommen werden. Bitte jetzt <b>Speichern</b> (Datei sichern) und Platz schaffen, z. B. ein altes Projekt entfernen.</p><div class="row"><span class="grow"></span><button class="primary" onclick="closeModal()">OK</button></div>`);
  }
  return ps;
}
const ctxKey = () => (S.ver ? S.ver.version_id : 'shortlist');
const isVersionView = () => !!S.ver || S.proj.meta.kind === 'version';
function versionClip(ver) {
  const m = ver.manifest;
  return { id: 'v:' + ver.version_id, track: 'VERSION', name: m.sequenz, file: ver.file, sprite: null, s0: VBASE, s: VBASE,
    dur: ver.dur, fps: m.fps, original: ver.datei, dbKey: ver.file };
}
async function enterContext(tab, versionId) {
  if (rec || recStarting) { toast('Erst die Sprachnotiz beenden'); return false; }
  if (typeof stopAlles === 'function') stopAlles();
  if (typeof TAUSCH !== 'undefined' && TAUSCH && !TAUSCH.intern) tauschEnde();   // Tausch-Wahl durch Tab-Wechsel abgebrochen
  if (typeof UMW !== 'undefined' && UMW) umWahlEnde();                              // Platz-Wahl ebenso
  if (tab !== 'edit' && !S.footClips.length) { // Kunden-Projekt: es gibt keine Shortlist
    const v = S.ps.versions[S.ps.versions.length - 1]; if (!v) return false;
    tab = 'edit'; versionId = versionId || v.version_id;
  }
  $('home').classList.add('hidden'); $('editor').classList.remove('hidden');
  stopPlay(); endReel(); if (CUT.mode) toggleCutMode(false);
  if (S.state) { S.state.activeTrack = S.activeTrack; S.state.T = S.T; S.state.pps = S.pps; S.hist[ctxKey()] = { U: [...UNDO], R: [...REDO], last: lastSnap }; }
  const ver = tab === 'edit' ? S.ps.versions.find((v) => v.version_id === versionId) : null;
  S.vorbereitung = !!(ver && !BEREIT.has(ver.file));   // Play gleich sperren, bis videoVorbereiten fertig ist
  S.ps.tab = ver ? 'edit' : 'shortlist';
  if (ver) {
    S.ps.activeVersion = ver.version_id; S.ver = ver; S.state = ver.ctx;
    ver.ctx.offsets = {}; // Versionen haben keinen Kamera-Versatz (F10)
    for (const x of ver.ctx.selections) if (x.clipId && x.clipId !== 'v:' + ver.version_id) x.clipId = 'v:' + ver.version_id; // v4.0a-Altlast
    S.tracks = [{ id: 'VERSION', label: 'Version', color: TRACK_COLORS[0] }];
    const c = versionClip(ver);
    if (!S.urls.has(c.id)) { const b = await DB.get('files', c.file); if (b) S.urls.set(c.id, vidUrl(c.file, b)); }
    c.missing = !S.urls.has(c.id);
    S.clips = [c];
    S.vsegs = visibleShots(ver.manifest);
    wellenHolen(ver); stHolen(ver);
  } else {
    S.ver = null; S.state = S.ps.shortlist; S.tracks = S.footTracks; S.clips = S.footClips; S.vsegs = null;
  }
  S.byId = new Map(S.clips.map((c) => [c.id, c]));
  applyOffsets();
  S.activeTrack = S.tracks.some((t) => t.id === S.state.activeTrack) ? S.state.activeTrack : S.tracks[0].id;
  // Version ohne gespeicherten Zoom: ganze Filmlänge ≈ Breite der Timeline (8–60 px/s)
  S.pps = S.state.pps || (ver ? clamp((cv.getBoundingClientRect().width - HEAD) / ver.dur, 8, 60) : 20);
  S.T = S.state.T ?? S.clips[0].s;
  S.curSel = null; S.selTake = null;
  const h = S.hist[ctxKey()];
  if (h) { UNDO.length = 0; UNDO.push(...h.U); REDO.length = 0; REDO.push(...h.R); lastSnap = h.last; updateUndoBtns(); } else resetHistory();
  renderTabs();
  document.body.classList.toggle('ist-version', isVersionView());
  $('listTitle').textContent = isVersionView() ? 'Kommentare' : 'Shortlist';
  log('kontext', { tab: S.ps.tab, version: ver ? ver.version_id : null });
  resizeCanvas(); showFrame(true); renderSide(); save(); bkRender();
  if (!ver) footAnsichtHerstellen();
  else await videoVorbereiten(S.clips[0]);
}
/* v5.9d/e (Robert 18.12.): Eine Version ist erst spielbar, wenn das erste Bild da ist – lieber kurz warten als ruckeln.
 * Timeout (8 s) gilt nicht als „bereit“: Play geht dann trotzdem, beim nächsten Öffnen wird erneut gewartet. */
const BEREIT = new Set();
async function videoVorbereiten(c) {
  const tok = S.vorbTok = (S.vorbTok || 0) + 1;
  if ($('vbBar')) closeModal();                                          // Modal eines abgelösten Vorgangs entfernen
  if (!c || c.missing || BEREIT.has(c.file)) { S.vorbereitung = false; return; }
  const t0 = performance.now();
  S.vorbereitung = true; S.vorbSeit = Date.now(); stopPlay();
  modal(`<h2>Video wird vorbereitet …</h2><div class="progress"><div id="vbBar" style="width:30%"></div></div>
    <p id="vbTxt" class="hint">Das erste Bild wird geladen.</p>`);
  let ok = false;
  try {
    video.preload = 'auto';
    ok = await new Promise((fertig) => {
      const bis = performance.now() + 8000;
      const pr = () => {
        if (tok !== S.vorbTok) return fertig(false);                       // inzwischen andere Version geöffnet
        if (video.dataset.cid === c.id && video.readyState >= 2 && !video.seeking) return fertig(true);
        if (performance.now() > bis) return fertig(false);
        setTimeout(pr, 100);
      };
      pr();
    });
    if (ok) BEREIT.add(c.file);
    log(ok ? 'vorbereitet' : 'vorbereiten-zeit', { clip: c.id, ms: Math.round(performance.now() - t0), rs: video.readyState, sw: S.urls.get(c.id) && !S.urls.get(c.id).startsWith('blob:') });
  } catch (e) {
    log('vorbereiten-fehler', { msg: String(e && e.message || e) });
  } finally {
    if (tok === S.vorbTok) { S.vorbereitung = false; if ($('vbBar')) closeModal(); }
  }
}
/* Footage-Ansicht merken (v4.9s, Robert 13.11.): Wer zwischen Version und Footage wechselt, sieht beim Footage die zuletzt benutzte
 * Ansicht wieder (Shortlist-Sequenz oder normale Spuren). Ohne gemerkte Wahl: Shortlist, sobald es eine Version gibt.
 * S.ps.footAnsicht wird nur durch den Nutzer gesetzt (Shortlist öffnen / schließen), nicht durch den Kontextwechsel. */
function footAnsichtHerstellen() {
  const soll = S.ps.footAnsicht || (S.ps.versions.length ? 'shortlist' : 'normal');
  if (soll !== 'shortlist' || reel) return;
  const list = reelListe(0); if (!list.length) return;
  const T = S.T, i = Math.max(0, list.findIndex((s) => { const [a, b] = selRange(s); return T >= a && T <= b; }));
  S.curSel = list[i]; playShortlist(true);
  const [a, b] = selRange(list[i]);
  if (T > a && T < b) { S.T = T; showFrame(true); requestDraw(); }   // genau an der letzten Stelle weiter
  log('footage-ansicht', { ansicht: 'shortlist', bei: i + 1 });
}
const GRAFIK_NAME = /Kinobalken|Bauchbinde|(^|[_\W])BB\d|Titel|Logo|Textwisch|Endcard|Untertitel|Lower.?Third|Grafik|_alpha\b/i;
// Sichtbarer Shot je Zeitpunkt = oberste Ebene; benachbarte Stücke desselben Shots zusammengefasst (Sekunden ab Versionsbeginn)
function visibleShots(m) {
  const lvl = (s) => +String(s.ebene).replace(/\D/g, '') || 0;
  // Bekannte Overlays (Kinobalken o. ä., stehen bei den Shots darunter als „overlay: <Name>“) verdecken nichts
  // Overlay = die konkrete Instanz auf höherer Ebene, die zeitlich über einem Shot mit „overlay: <Name>“ liegt (F13)
  const isOverlay = (o) => m.shots.some((t) => lvl(o) > lvl(t) && o.v_in < t.v_out && o.v_out > t.v_in
    && (t.folgen || []).includes('overlay: ' + o.name));
  // Grafik-Ebenen (Bauchbinde, Titel, Logo …) sind nur „der Shot“, wenn darunter nichts liegt (Feedback V26, B1).
  // Ältere Manifeste ohne rolle: am Namen erkennen (gleiches Muster wie bt_v4.GRAFIK_NAME)
  const isGrafik = (o) => o.rolle === 'grafik' || isOverlay(o) || (!o.clip && GRAFIK_NAME.test(o.name || ''));
  const shots = m.shots;
  const cuts = [...new Set(shots.flatMap((s) => [s.v_in, s.v_out]))].sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const a = cuts[i], b = cuts[i + 1];
    const hier = shots.filter((s) => s.v_in <= a && s.v_out >= b).sort((x, y) => lvl(y) - lvl(x));
    const top = hier.find((s) => !isGrafik(s)) || hier[0];
    if (!top) continue;
    const last = out[out.length - 1];
    if (last && last.shot === top && last.b === a / m.fps) last.b = b / m.fps;
    else out.push({ a: a / m.fps, b: b / m.fps, shot: top });
  }
  return out;
}
// +0,1 ms: Uhrzeiten um VBASE (~9,5·10⁸ s) haben Rundungsfehler, ein Sprung auf den Shot-Anfang landet sonst knapp davor
const shotAt = (sec) => { sec += 1e-4; return (S.vsegs || []).find((x) => sec >= x.a && sec < x.b) || null; };
function renderTabs() {
  document.querySelectorAll('#tabs [data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === S.ps.tab));
  const av = S.ps.versions.find((v) => v.version_id === S.ps.activeVersion);
  $('verName').textContent = (S.ver && PRUEF.has(S.ver.export_id) ? '🔒 ' : '') + (S.ver ? 'Version ' + verLabel(S.ver) : av ? 'Version ' + verLabel(av) : S.ps.versions.length ? 'Versionen' : '＋ Version');
  const fb = $('btnFreigabe'); if (fb) fb.classList.toggle('hidden', !(S.ver && PRUEF.has(S.ver.export_id)));
  if (Date.now() - frZeit > 5000) frPruefen();   // v5.8: Prüfversion? (gedrosselt)
}
const verLabel = (v) => (v.manifest.sequenz.match(/v\d+\w*$/i) || [v.manifest.sequenz])[0];

function applyOffsets() {
  for (const c of S.clips) c.s = c.s0 + (S.state.offsets[c.track] || 0);
  buildAxis();
}

let saveTimer = null, pendingWrite = null;
function save(now) {
  if (!S.proj || !S.ps || !S.state) return Promise.resolve();
  if (S.noSave) return Promise.resolve(); // Migration ohne Sicherung gescheitert → v3-Stand nicht überschreiben (F14)
  clearTimeout(saveTimer);
  const pid = S.proj.id, ps = S.ps, st = S.state; // Projekt jetzt festhalten – ein Projektwechsel darf nicht umlenken
  // Ausstehende Sicherung eines ANDEREN Projekts nie verwerfen, sondern sofort schreiben (F07)
  if (pendingWrite && pendingWrite.pid !== pid) pendingWrite();
  const write = () => {
    if (pendingWrite === write) pendingWrite = null;
    if (S.state === st) { st.activeTrack = S.activeTrack; st.T = S.T; st.pps = S.pps; }
    return DB.put('state', JSON.parse(JSON.stringify(ps)), pid)
      .catch((e) => { log('speichern-fehler', { msg: String(e && e.message || e) }); toast('Lokales Speichern fehlgeschlagen – bitte „Speichern“ (Datei) nutzen', 4000); });
  };
  write.pid = pid;
  if (now) return write();
  pendingWrite = write; saveTimer = setTimeout(write, 300);
  return Promise.resolve();
}
async function flushSave() { clearTimeout(saveTimer); if (pendingWrite) await pendingWrite(); }

/* ---------- Zeitachse mit gekürzten Lücken ---------- */
function buildAxis() {
  const iv = S.clips.map((c) => [c.s, c.s + c.dur]).sort((a, b) => a[0] - b[0]);
  const m = [];
  for (const x of iv) {
    if (m.length && x[0] <= m[m.length - 1][1]) m[m.length - 1][1] = Math.max(m[m.length - 1][1], x[1]);
    else m.push([...x]);
  }
  const segs = []; const gaps = []; let d = 0;
  m.forEach((x, i) => {
    if (i) {
      const real = x[0] - m[i - 1][1]; const dd = Math.min(real, GAP);
      if (real > GAP) gaps.push({ d0: d, d1: d + dd, real });
      d += dd;
    }
    segs.push({ r0: x[0], r1: x[1], d0: d });
    d += x[1] - x[0];
  });
  S.axis = { segs, gaps, total: d };
}
function r2d(r) {
  const g = S.axis.segs;
  if (r <= g[0].r0) return r - g[0].r0;
  let lo = 0, hi = g.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (g[mid].r0 <= r) lo = mid; else hi = mid - 1; }
  const s = g[lo];
  if (r <= s.r1 || lo === g.length - 1) return s.d0 + (r - s.r0);
  const n = g[lo + 1]; const dEnd = s.d0 + (s.r1 - s.r0);
  return dEnd + (r - s.r1) / (n.r0 - s.r1) * (n.d0 - dEnd);
}
function d2r(d) {
  const g = S.axis.segs;
  if (d <= 0) return g[0].r0 + d;
  let lo = 0, hi = g.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (g[mid].d0 <= d) lo = mid; else hi = mid - 1; }
  const s = g[lo]; const dEnd = s.d0 + (s.r1 - s.r0);
  if (d <= dEnd || lo === g.length - 1) return s.r0 + (d - s.d0);
  const n = g[lo + 1];
  return s.r1 + (d - dEnd) / (n.d0 - dEnd) * (n.r0 - s.r1);
}

/* ---------- Clips am Playhead ---------- */
const clipAt = (track, r) => S.clips.find((c) => c.track === track && r >= c.s && r < c.s + c.dur);
function shownClip(r = S.T) {
  return clipAt(S.activeTrack, r) || S.tracks.map((t) => clipAt(t.id, r)).find(Boolean) || null;
}
// Edit-Tab: Shot-Anfänge wie Clips behandeln (⏮ ⏭ springen von Shot zu Shot)
const shotStarts = () => S.vsegs.map((x) => ({ s: S.clips[0].s + x.a }));
function nextClipStart(r) {
  if (S.ver && S.vsegs) return shotStarts().find((x) => x.s > r + 1e-3) || null;
  let best = null;
  for (const c of S.clips) if (c.s > r + 1e-3 && (!best || c.s < best.s)) best = c;
  return best;
}
function prevClipStart(r) {
  if (S.ver && S.vsegs) return shotStarts().filter((x) => x.s < r - 0.25).pop() || null;
  let best = null;
  for (const c of S.clips) if (c.s < r - 0.25 && (!best || c.s > best.s)) best = c;
  return best;
}

/* ---------- Video ---------- */
const video = $('video');
let seekWanted = null;

/* ---------- Log ----------
 * Ringpuffer, alle 2 s in IndexedDB gesichert; steckt auch in jeder Speicherdatei.
 * Ansehen/teilen über Hilfe → Log, Live-Log blendet die letzten Zeilen über dem Video ein. */
const LOG = []; const LOG_MAX = 4000; let logDirty = false;
function vstate() {
  return { cid: (video.dataset.cid || '').slice(0, 40), ct: +video.currentTime.toFixed(3), rs: video.readyState, ns: video.networkState,
    paused: video.paused, seeking: video.seeking, ended: video.ended, err: video.error ? video.error.code : 0,
    playing: S.playing, switching: !!S.switching, T: S.T ? clock(S.T) + '.' + pad((S.T % 1) * 1000, 3) : '' };
}
function log(ev, data) {
  LOG.push({ ...(data || {}), ev, t: Date.now(), ...(S.logPid ? { p: S.logPid } : {}) });
  if (LOG.length > LOG_MAX) LOG.splice(0, LOG.length - LOG_MAX);
  logDirty = true;
  if (S.liveLog) renderLiveLog();
}
function logLine(e) {
  const d = new Date(e.t);
  const rest = Object.entries(e).filter(([k]) => k !== 't' && k !== 'ev' && k !== 'p').map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' ');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)} ${e.ev} ${rest}`.trimEnd();
}
function renderLiveLog() {
  const el = $('liveLog'); if (!el) return;
  el.textContent = LOG.slice(-8).map(logLine).join('\n');
}
function flushLog() {
  if (!logDirty || !DB.gestartet) return;                          // nach „Seite verlassen“ öffnet DB.put die Verbindung neu
  logDirty = false;
  DB.put('state', LOG.slice(-LOG_MAX), '__log__').catch(() => { logDirty = true; });
}
setInterval(flushLog, 2000);
window.addEventListener('error', (e) => log('js-error', { msg: e.message, at: (e.filename || '').split('/').pop() + ':' + e.lineno }));
window.addEventListener('unhandledrejection', (e) => log('promise-error', { msg: String((e.reason && e.reason.message) || e.reason) }));
// Video-Ereignisse; Seeks nur beim Abspielen/Wechseln (beim Scrubben wären es Hunderte)
['loadedmetadata', 'canplay', 'play', 'playing', 'pause', 'waiting', 'stalled', 'ended', 'error', 'emptied', 'abort', 'seeking', 'seeked'].forEach((ev) =>
  video.addEventListener(ev, () => { if ((ev === 'seeking' || ev === 'seeked') && !S.playing && !S.switching) return; log('v:' + ev, vstate()); }));
// Video-Fehler: Datei neu anbinden statt hängen zu bleiben
video.addEventListener('error', async () => {
  const cid = video.dataset.cid; if (!cid || !S.proj) return;
  S.retry = S.retry || {}; S.retry[cid] = (S.retry[cid] || 0) + 1;
  if (S.retry[cid] > 2) { log('video-defekt', { cid }); stopPlay(); toast('Clip lässt sich nicht abspielen: ' + cid, 4000); return; }
  const c = S.byId.get(cid); if (!c) return;
  const pid = S.proj.id;
  let b = null; try { b = await DB.get('files', c.dbKey || (pid + '/' + c.file)); } catch { /* unten */ }
  if (!S.proj || S.proj.id !== pid || !S.byId.has(cid) || video.dataset.cid !== cid) return;   // inzwischen gewechselt
  if (!b) { log('video-datei-fehlt', { cid }); stopPlay(); toast('Videodatei fehlt auf dem Gerät – Version neu laden', 4000); return; }
  // Rückfall: bei einem Fehler direkt als Blob anbinden (falls die Auslieferung über den Service Worker klemmt)
  const alt = S.urls.get(cid); if (alt && alt.startsWith('blob:')) URL.revokeObjectURL(alt); S.urls.set(cid, URL.createObjectURL(b));
  video.dataset.cid = ''; log('video-recover', { cid }); showFrame(true);
});
// Wiedergabe von außen pausiert (z. B. iOS-Unterbrechung) → Zustand angleichen statt „hängen“
video.addEventListener('pause', () => {
  if (S.playing && !S.switching && !voEnde && !video.ended && !video.seeking) {
    setTimeout(() => { if (S.playing && video.paused && !S.switching && !voEnde) { log('pause-extern', vstate()); stopPlay(); } }, 400);
  }
});
/* v5.9e (Robert 18.12., Log: iPhone bleibt bei jedem Sprung hängen – seeking=true, stalled, Zeit steht): iOS-Safari liest
 * große Videos über eine blob:-Adresse aus IndexedDB schlecht. Deshalb liefert der Service Worker das Video wie ein
 * Webserver aus (fpvideo/<Schlüssel>, mit Range-Anfragen = Teilstücke, wie Safari es für Video erwartet).
 * Ohne aktiven Service Worker (erster Start) bleibt es bei blob:. */
let SW_VIDEO = false, swGen = 0;
// Nur ein Service Worker, der auf die Frage antwortet, kann fpvideo/ (beim Update kann noch der alte laufen – Astra 18.12.)
function swVideoFragen() {
  const gen = ++swGen; SW_VIDEO = false;
  const ctl = navigator.serviceWorker && navigator.serviceWorker.controller;
  if (!ctl || typeof MessageChannel === 'undefined') return Promise.resolve(false);
  return new Promise((ok) => {
    const ch = new MessageChannel();
    const ende = (x) => { clearTimeout(to); ch.port1.onmessage = null; ch.port1.close(); if (gen === swGen && navigator.serviceWorker.controller === ctl) SW_VIDEO = x; ok(gen === swGen && x); };
    const to = setTimeout(() => ende(false), 1500);
    ch.port1.onmessage = (e) => ende(!!(e.data && e.data.fpvideo >= 1));
    try { ctl.postMessage({ frage: 'fpvideo' }, [ch.port2]); } catch { ende(false); }
  });
}
let swVideoPruefung = swVideoFragen().then((x) => { log('sw-video', { ok: x }); return x; });
if (navigator.serviceWorker) navigator.serviceWorker.addEventListener('controllerchange', () => {
  swVideoPruefung = swVideoFragen().then((x) => { log('sw-video', { ok: x, wechsel: true }); return x; });
});
function vidUrl(key, blob) {
  if (SW_VIDEO) return 'fpvideo/' + encodeURIComponent(key);
  return URL.createObjectURL(blob);
}
/* Hängender Sprung (Log 18.12.: seeking=true ohne Ende, auch pausiert): nach 2,5 s Quelle neu anbinden, beim zweiten Mal
 * direkt als blob: – danach Meldung. Das gewünschte Ziel bleibt S.T. */
S.seekRetten = {};
async function seekRettung() {
  if (S.rettungLaeuft) return;
  S.rettungLaeuft = true;
  try { await seekRettungSchritt(); } finally { S.rettungLaeuft = false; }
}
async function seekRettungSchritt() {
  const cid = video.dataset.cid, c = cid && S.byId.get(cid); if (!c) return;
  const n = S.seekRetten[cid] = (S.seekRetten[cid] || 0) + 1;
  log('seek-rettung', { versuch: n, ...vstate() });
  S.seekSeit = performance.now();
  if (n > 2) { if (n === 3) { stopPlay(); toast('Video hängt beim Springen – bitte App schließen und neu öffnen (steht im Log)', 5000); } return; }
  if (n === 2) {
    const pid = S.proj && S.proj.id;
    let b = null; try { b = await DB.get('files', c.dbKey); } catch { /* bleibt */ }
    if (!b || !S.proj || S.proj.id !== pid || video.dataset.cid !== cid || !video.seeking) return;   // gewechselt oder Hänger vorbei
    const alt = S.urls.get(cid); if (alt && alt.startsWith('blob:')) URL.revokeObjectURL(alt);
    S.urls.set(cid, URL.createObjectURL(b));
  }
  const lief = S.playing;
  video.dataset.cid = ''; showFrame(true);
  if (lief) video.addEventListener('seeked', () => { if (S.playing) video.play().catch(() => {}); }, { once: true });
}
// „läuft trotz seeking“ nur bei frischem, echtem Fortschritt der Videozeit (≥ 3 Änderungen, letzte < 0,5 s her)
const seekLaeuftDoch = () => (S.seekFortschritt || 0) >= 3 && performance.now() - (S.seekFortschrittT || 0) < 500;
setInterval(() => {
  if (video.seeking && S.seekSeit && performance.now() - S.seekSeit > 2500 && !seekLaeuftDoch()) seekRettung();
}, 500);
function showFrame(exact) {
  const c = shownClip();
  $('noClip').classList.toggle('hidden', !!c);
  video.classList.toggle('hidden', !c);
  if (!c) { updateHud(null); return; }
  const local = clamp(S.T - c.s, 0, c.dur - 0.001);
  if (video.dataset.cid !== c.id) {
    if (c.missing) {
      $('noClip').textContent = 'Datei fehlt: ' + c.file; $('noClip').classList.remove('hidden'); video.classList.add('hidden');
      if (S.playing) stopPlay();
      video.removeAttribute('src'); video.dataset.cid = ''; video.load();
      log('datei-fehlt', { clip: c.id }); updateHud(c); return;
    }
    $('noClip').textContent = 'Keine Aufnahme an dieser Stelle';
    video.dataset.cid = c.id;
    video.src = S.urls.get(c.id);
    seekWanted = local;
    video.addEventListener('loadedmetadata', () => { applySeek(); }, { once: true });
  } else {
    seekWanted = local;
    if (exact || !video.seeking) applySeek();
  }
  updateHud(c);
}
function applySeek() {
  if (seekWanted == null || video.readyState < 1) return;
  const c = S.byId.get(video.dataset.cid);
  // in die Mitte des Bildes springen, damit der Browser sicher das richtige Bild zeigt
  const f = Math.floor(seekWanted * c.fps + 1e-4);
  video.currentTime = Math.min((f + 0.5) / c.fps, c.dur - 0.001);
  seekWanted = null;
}
video.addEventListener('seeked', () => { S.seekSeit = 0; S.seekHaengtGemeldet = false; if (video.dataset.cid) S.seekRetten[video.dataset.cid] = 0; if (seekWanted != null && !S.playing) applySeek(); });
video.addEventListener('seeking', () => { S.seekSeit = performance.now(); S.seekFortschritt = 0; S.seekCT = video.currentTime; });
// echter Fortschritt der Videozeit (nicht vom Wächter gesetzt) – für die „seeking hängt, Video läuft“-Erkennung
video.addEventListener('timeupdate', () => {
  if (!video.seeking || video.paused || video.currentTime === S.seekCT) return;
  S.seekCT = video.currentTime; S.seekFortschritt = (S.seekFortschritt || 0) + 1; S.seekFortschrittT = performance.now();
});

function updateNoteTarget() {
  const el = $('noteTarget'); if (!el) return;
  const cs = amZeiger(S.curSel) ? S.curSel : null;   // gleiche Regel wie toggleRec (🎙 im Transport)
  const sp = stGewaehlt(); if (sp) { el.innerHTML = `🎙 Notiz zu: <b>Passage ${sp.nr}</b>`; el.classList.add('on'); return; }
  const s = cs || selAtPlayhead();
  if (!s) { el.textContent = '🎙 neue Notiz → Marker an dieser Stelle'; el.classList.remove('on'); return; }
  const L = selLabel(s);
  el.innerHTML = `🎙 Notiz zu: <b>${esc(L.l1.replace(/^.*· /, ''))}</b> ${esc(L.l2.split(' · ').slice(0, 2).join(' · '))}${s.notes.length ? ` · ${s.notes.length} Notiz${s.notes.length > 1 ? 'en' : ''}` : ''}`;
  el.classList.add('on');
}
function updateHud(c) {
  tempoVorschau();
  const fps = c ? c.fps : 25;
  const tr = c && S.tracks.find((t) => t.id === c.track);
  const sg = c && S.ver ? shotAt(S.T - c.s) : null;
  if (S.ver && (sg ? sg.shot.id : null) !== S.cardShot) {
    const cs = S.curSel && sels().includes(S.curSel) ? S.curSel : null;
    const inScene = cs && sg && (() => { const [a, b] = selRange(cs); return b >= c.s + sg.a && a < c.s + sg.b; })();
    if (cs && !cs.vo && !inScene) { S.curSel = null; renderSide(); } else if (!S.curSel) renderCurrent();
    updateNoteTarget();
  }
  $('hud').innerHTML = !c ? '' : sg
    ? `<span class="cam">Shot ${+sg.shot.nr}</span> · ${esc(shotName(sg.shot))} · <span class="${sg.shot.editierbar ? 'ok' : 'lock'}">${sg.shot.editierbar ? 'änderbar' : 'gesperrt: ' + esc(sg.shot.grund || '')}</span>${ersatzHinweis(sg.shot)}`
    : `<span class="cam" style="color:${tr.color}">${esc(tr.label)}</span> · ${esc(c.name)}`;
  $('tc').innerHTML = `<b>${clock(S.T, fps)}</b>` + (c ? ` · Clip ${tcClip(S.T - c.s, fps)} / ${tcClip(c.dur, fps)} · ${fps} fps` : '');
}

// v4.9x: Shot liegt in Premiere als Zeitlupe/Topaz-Render vor, Framepoint arbeitet aufs Original-Footage
function ersatzHinweis(sh, lang) {
  const e = sh && sh.ersatz; if (!e) return '';
  const t = sh.tempo && Math.abs(sh.tempo - 1) > 1e-3 ? `Zeitlupe ${String(Math.round(sh.tempo * 100) / 100).replace('.', ',')}×` : '';
  if (!lang) return ` · <span class="ersatz">${e.art === 'topaz' ? '✨ Topaz' + (t ? ' ' + t.slice(9) : '') : t || 'Ausschnitt'}</span>`;
  return `<p class="hint ersatz-hint">${e.art === 'topaz' ? '✨ Topaz-Zeitlupe: Nach der Änderung kommt das Original-Footage mit gleicher Zeitlupe hinein – markiert als <b>„Topaz neu rechnen“</b>.'
    : `${t || 'Ausschnitt'}: Nach der Änderung wird die Stelle aus dem Original-Footage neu erzeugt${t ? ' (gleiche Zeitlupe)' : ''}.`}</p>`;
}
function setPlayIcons(on) { document.querySelectorAll('[data-act=play]').forEach((b) => { b.textContent = on ? '⏸' : '▶'; }); }
async function play() {
  if (S.vorbereitung && Date.now() - (S.vorbSeit || 0) > 15000) { S.vorbereitung = false; log('vorbereiten-sperre-geloest'); }
  if (S.vorbereitung) { toast('Video wird noch vorbereitet …'); return; }
  let c = shownClip();
  if (!c) { const n = nextClipStart(S.T); if (!n) { log('play-ende'); return; } S.T = n.s; showFrame(true); c = shownClip(); if (!c) return; }
  if (c.missing) { toast('Datei fehlt: ' + c.file); log('play-datei-fehlt', { clip: c.id }); return; }
  if (video.dataset.cid !== c.id) showFrame(true);
  S.playing = true; setPlayIcons(true);
  video.muted = VO ? !voMithoeren : S.muted; voBereit();
  S.lastCT = -1; S.lastAdvance = performance.now();
  clearInterval(S.playTimer); S.playTimer = setInterval(playTick, 33);
  log('play', vstate());
  try { await video.play(); }
  catch (err) {
    log('play-rejected', { name: err.name, msg: err.message, ...vstate() });
    if (err.name === 'AbortError') return; // Quelle wurde gewechselt – der Wechsel startet neu
    if (err.name === 'NotAllowedError' && !video.muted) {
      video.muted = true;
      try { await video.play(); S.muted = true; updateMute(); toast('Ton wurde blockiert – 🔊 antippen'); return; }
      catch (e2) { log('play-rejected-muted', { name: e2.name }); }
    }
    stopPlay(); toast('Abspielen ging nicht – steht im Log');
  }
}
function stopPlay() {
  if (!S.playing) { if (VO) voStopp(); return; }
  S.playing = false; voEnde = null; setPlayIcons(false);
  clearInterval(S.playTimer); clearTimeout(S.switchTimer); video.removeEventListener('seeked', resumeAfterSwitch);
  S.switching = false; video.pause(); save();
  voStille(); if (VO) voStopp();
  tempoVorschau();
  log('stop', vstate());
  if (CUT.rec) setTimeout(stopCutRec, 0);
  // Shortlist-Sequenz bleibt beim Anhalten offen (eigene Ansicht mit eigenem Abspielkopf, Robert 10.11.) – schließen nur mit ✕
}
function resumeAfterSwitch() {
  clearTimeout(S.switchTimer); video.removeEventListener('seeked', resumeAfterSwitch);
  S.switching = false;
  if (S.playing) video.play().catch((e) => {
    log('play-rejected', { name: e.name, msg: e.message, nach: 'wechsel', ...vstate() });
    if (e.name !== 'AbortError') { stopPlay(); toast('Abspielen ging nicht – steht im Log'); }
  });
}
function playTick() {
  if (!S.playing) return;
  if (voEnde) { voEndeTick(); return; }   // v5.12: Film ist zu Ende, die Stimme läuft noch
  // Wächter: laut App läuft es, aber die Videozeit bewegt sich nicht (egal ob seeking/switching)
  if (video.currentTime !== S.lastCT) { S.lastCT = video.currentTime; S.lastAdvance = performance.now(); }
  else if (performance.now() - S.lastAdvance > 2500) {
    S.stuck = (S.stuck || 0) + 1; S.lastAdvance = performance.now();
    log('steht', { versuch: S.stuck, ...vstate() });
    if (S.stuck > 3) { S.stuck = 0; stopPlay(); toast('Wiedergabe hängt – bitte nochmal Play (steht im Log)'); return; }
    S.switching = false; video.removeEventListener('seeked', resumeAfterSwitch);
    video.play().catch((e) => log('play-rejected', { name: e.name, nach: 'steht' }));
  }
  const c = S.byId.get(video.dataset.cid);
  const rate = tempoAt(S.T) / 100;
  if (Math.abs(video.playbackRate - rate) > 0.001) { try { video.playbackRate = rate; video.defaultPlaybackRate = rate; } catch { /* Gerät kann das Tempo nicht */ } }
  // v5.9e (Robert 18.12.: Video läuft, Leiste steht): iOS lässt video.seeking manchmal auf true, obwohl das Video längst
  // weiterläuft. Läuft die Videozeit seit > 0,6 s weiter, gilt der Sprung als erledigt.
  const sk = video.seeking && !(S.seekSeit && performance.now() - S.seekSeit > 600 && !video.paused && seekLaeuftDoch());
  if (video.seeking && !sk && !S.seekHaengtGemeldet) { S.seekHaengtGemeldet = true; log('seeking-haengt', vstate()); }
  if (c && !sk && !S.switching) {
    S.T = c.s + video.currentTime;
    const want = shownClip(S.T + 0.001);
    const atEnd = video.ended || video.currentTime >= c.dur - 0.03;
    if (atEnd || (want && want.id !== c.id)) {
      let t = atEnd ? c.s + c.dur + 0.001 : S.T;
      if (!shownClip(t)) { const n = nextClipStart(t - 0.002); if (!n) { if (!voAmEnde()) stopPlay(); requestDraw(); return; } t = n.s + 0.001; }
      S.T = t; S.switching = true; log('wechsel', { nach: (shownClip(t) || {}).id, ...vstate() });
      showFrame(true);
      video.removeEventListener('seeked', resumeAfterSwitch);
      video.addEventListener('seeked', resumeAfterSwitch, { once: true });
      // Wächter: kommt kein 'seeked' (iOS verschluckt es manchmal), nach 1,5 s trotzdem weiter
      clearTimeout(S.switchTimer);
      S.switchTimer = setTimeout(() => { if (S.switching) { log('wechsel-haengt', vstate()); resumeAfterSwitch(); } }, 1500);
    }
    if (video.currentTime > 0.05) S.stuck = 0;
    if (reel && !reel.stepping) {
      const s = reel.list[reel.i];
      if (s && S.T >= selRange(s)[1] - 0.02) {
        if (reel.i + 1 < reel.list.length) { reelGo(reel.i + 1, 0, true); return; }
        stopPlay(); S.T = selRange(s)[1] - 0.04; showFrame(true); toast('Ende der Shortlist'); return;
      }
    }
    updateHud(shownClip());
  }
  voTick(sk);
  requestDraw();
}

function stepFrames(n) {
  stopPlay();
  const c = shownClip(); const fps = c ? c.fps : 25;
  const local = c ? S.T - c.s : 0;
  const f = (c ? frameOf(local, c) : Math.floor(local * fps)) + n;
  S.T = c ? c.s + clamp(f / fps, 0, c.dur - 1 / fps) : S.T + n / fps;
  showFrame(true); requestDraw(); save();
}
function jumpSec(sec) {
  stopPlay();
  S.T = d2r(clamp(r2d(S.T) + sec, -1, S.axis.total));
  showFrame(true); requestDraw(); save();
}

/* ---------- Auswahl ---------- */
const sels = () => S.state.selections;
// Bildindex wie in applySeek(): das gerade angezeigte Bild ist floor(t·fps) → In/Out/±1 nutzen dieselbe Rundung
const frameOf = (local, c) => Math.floor(local * c.fps + 1e-4);
function snap(local, c) { return clamp(frameOf(local, c) / c.fps, 0, c.dur); }
/* ---------- Fangzonen an Clip-/Shot-Grenzen (Robert 11.11.) ----------
 * Exakter erster/letzter Frame ohne Ranzoomen: Zwischen zwei Clips der aktiven Spur gehört die Hälfte nach dem Clip zum OUT
 * (= letztes Bild des Clips), die Hälfte vor dem nächsten Clip zum IN (= erstes Bild). Zusätzlich FANG_IN px innen am Clip-Rand.
 * In der Versionsansicht dasselbe an jeder Shot-Grenze (lückenlos: je FANG_IN px links OUT, rechts IN). Alles in Bildschirm-px,
 * damit es bei jeder Zoomstufe greift. */
const FANG_IN = 16, FANG_RAND = 60;
function fangTeile() {
  if (S.ver && S.vsegs && S.clips[0]) { const c = S.clips[0]; return S.vsegs.map((x) => ({ c, r0: c.s + x.a, r1: c.s + x.b, l0: x.a, l1: Math.min(x.b, c.dur) })); }
  return S.clips.filter((c) => c.track === S.activeTrack).sort((a, b) => a.s - b.s).map((c) => ({ c, r0: c.s, r1: c.s + c.dur, l0: 0, l1: c.dur }));
}
// Zonen in Bildschirm-x: {art:'in'|'out', x0, x1, c, t (lokale Zeit im Clip), xg (Grenze)}
function fangZonen() {
  const T = fangTeile(), z = [];
  T.forEach((p, i) => {
    const xs = xOf(p.r0), xe = xOf(p.r1), vor = T[i - 1], nach = T[i + 1];
    const xvE = vor ? xOf(vor.r1) : null, xnS = nach ? xOf(nach.r0) : null;
    const innen = Math.min(FANG_IN, Math.max(2, (xe - xs) / 2));
    z.push({ art: 'in', c: p.c, t: p.l0, xg: xs, x1: xs + innen, x0: xvE == null ? xs - FANG_RAND : xvE < xs ? (xvE + xs) / 2 : xs - innen });
    z.push({ art: 'out', c: p.c, t: p.l1, xg: xe, x0: xe - innen, x1: xnS == null ? xe + FANG_RAND : xnS > xe ? (xe + xnS) / 2 : xe + innen });
  });
  return z;
}
// Zone unter dem Abspielkopf (nur eine bestimmte Art oder beide)
function fangAm(art) {
  const px = xOf(S.T);
  return fangZonen().find((z) => (!art || z.art === art) && px >= z.x0 && px < z.x1) || null;
}
// IN/OUT-Taste: in der Lücke zwischen zwei Clips greift die ganze Lücke (IN → nächster Clip, OUT → voriger Clip)
function fang(art) {
  const z = fangAm(art); if (z) return z;
  if (S.ver || clipAt(S.activeTrack, S.T)) return null;
  const T = fangTeile();
  if (art === 'in') { const n = T.find((p) => p.r0 > S.T); return n && T.some((p) => p.r1 <= S.T) ? { art, c: n.c, t: n.l0 } : null; }
  const v = [...T].reverse().find((p) => p.r1 <= S.T); return v && T.some((p) => p.r0 > S.T) ? { art, c: v.c, t: v.l1 } : null;
}
// Abspielkopf auf das gefangene Bild stellen (IN: erstes Bild, OUT: letztes Bild), damit man sieht, was gesetzt wurde
function fangZeigen(f) { S.activeTrack = f.c.track; S.T = f.c.s + (f.art === 'in' ? f.t : Math.max(f.t - 1 / f.c.fps, 0)) + 1e-4; showFrame(true); flash(f.art === 'in' ? 'IN = erstes Bild' : 'OUT = letztes Bild'); }
function markIn() {
  const f = fang('in');
  const c = f ? f.c : clipAt(S.activeTrack, S.T) || shownClip();
  if (!c) { toast('Keine Aufnahme am Playhead'); return; }
  const t = f ? f.t : snap(S.T - c.s, c);
  if (f) fangZeigen(f);
  const cur = S.curSel && S.curSel.kind === 'range' && S.curSel.clipId === c.id && t < S.curSel.outT && S.curSel.open ? S.curSel : null;
  if (cur) { cur.inT = t; }
  else newOpenSel(c, t);
  S.activeTrack = c.track;
  log('in', { clip: c.id, pos: t });
  changed();
}
function newOpenSel(c, t) {
  for (const s of sels()) if (s.open) s.open = false; // höchstens eine offene Auswahl
  S.curSel = { id: uid(), kind: 'range', clipId: c.id, track: c.track, inT: t, outT: snap(c.dur, c), open: true, stars: 0, text: '', notes: [], created: Date.now() };
  sels().push(S.curSel);
}
function markOut() {
  const f = fang('out');
  const c = f ? f.c : clipAt(S.activeTrack, S.T) || shownClip();
  if (!c) { toast('Keine Aufnahme am Playhead'); return; }
  const t = f ? f.t : snap(S.T - c.s + 1 / c.fps, c); // Out schließt das aktuelle Bild ein
  if (f) fangZeigen(f);
  const cur = (S.curSel && S.curSel.kind === 'range' && S.curSel.clipId === c.id && t > S.curSel.inT ? S.curSel : null)
    || sels().find((x) => x.kind === 'range' && x.open && x.clipId === c.id && t > x.inT) || null;
  if (cur) { cur.outT = t; cur.open = false; S.curSel = cur; }
  else { S.curSel = { id: uid(), kind: 'range', clipId: c.id, track: c.track, inT: 0, outT: t, open: false, stars: 0, text: '', notes: [], created: Date.now() }; sels().push(S.curSel); }
  S.activeTrack = c.track;
  log('out', { clip: c.id, pos: t });
  changed();
}
function addMarker() {
  S.curSel = { id: uid(), kind: 'marker', t: S.T, stars: 0, text: '', notes: [], created: Date.now() };
  sels().push(S.curSel); changed(); return S.curSel;
}
function selRange(s) {   // real-Zeiten der Auswahl
  if (s.kind === 'marker') return [s.t, s.t];
  const c = S.byId.get(s.clipId); return [c.s + s.inT, c.s + s.outT];
}
async function deleteSel(s) {
  // Sprachnotizen bleiben gespeichert, damit „Rückgängig“ sie zurückholen kann
  log('loeschen', { id: s.id, kind: s.kind });
  S.state.selections = sels().filter((x) => x !== s);
  if (S.curSel === s) S.curSel = null;
  changed();
}
function changed() { S.rev = (S.rev || 0) + 1; if (S.ps) S.ps.gen = (S.ps.gen || 0) + 1; save(); renderSide(); requestDraw(); markSaved(false); recordHistory(); }

/* ---------- Cut-Takt ----------
 * Schnittversion abspielen und bei jedem gewünschten Schnitt ✂ tippen. Jede Aufnahme = Take.
 * Ein neuerer Take ersetzt in seinem Zeitbereich die Cuts älterer Takes. */
function toggleCutMode(on = !CUT.mode) {
  if (!on) stopCutRec();
  CUT.mode = on; $('cutbar').classList.toggle('hidden', !on);
  log('cutmodus', { an: on });
  if (on) toast('▶ = Takt-Aufnahme nach 3-2-1 · ✂ = Cut (auch einzeln ohne Aufnahme) · ■ = Stopp · 💬 = Cut kommentieren', 4500);
  requestDraw();
}
function cutNow() { const c = S.byId.get(video.dataset.cid); return c && S.playing ? c.s + video.currentTime : S.T; }
function cutTap() {
  if (CUT.countdown) return;
  if (!CUT.rec) { singleCut(cutNow()); return; }
  const tNow = cutNow(); CUT.rec.cuts.push(tNow);
  log('cut', { pos: +tNow.toFixed(3) }); updateUndoBtns();
  const b = $('btnCut'); b.classList.remove('hit'); void b.offsetWidth; b.classList.add('hit');
  requestDraw();
}
// Einzel-Cut ohne Aufnahme: landet in der Zeile „Einzel-Cuts“, zählt mit seinem eigenen Zeitpunkt beim Ersetzen
function singleCut(tc) {
  let tk = S.state.takes.find((x) => x.single);
  if (!tk) { tk = { id: uid(), single: true, start: tc, end: tc, cuts: [], cutCreated: [], created: Date.now() }; S.state.takes.push(tk); }
  tk.cuts.push(tc); tk.cutCreated.push(Date.now());
  tk.start = Math.min(...tk.cuts); tk.end = Math.max(...tk.cuts);
  log('einzel-cut', { pos: +tc.toFixed(3) }); flash('✂ Cut gesetzt');
  const b = $('btnCut'); b.classList.remove('hit'); void b.offsetWidth; b.classList.add('hit');
  changed();
}
function startCutCountdown() {
  if (CUT.rec || CUT.countdown) return;
  stopPlay();
  // Abspielkopf am Ende → play() täte nichts („play-ende“) und die Aufnahme liefe ins Leere: an den Anfang
  const ende = Math.max(...S.clips.map((c) => c.s + c.dur));
  if ((!shownClip() && !nextClipStart(S.T)) || S.T >= ende - 0.1) {
    S.T = Math.min(...S.clips.map((c) => c.s)); showFrame(true); log('cut-countdown-anfang');
  }
  // iPhone/iPad: play() erst nach dem 3-2-1 liegt außerhalb des Fingertipps → Safari blockiert es (mit Ton,
  // im Stromsparmodus sogar stumm). Darum JETZT im Tipp einmal anspielen und sofort anhalten = Video ist freigeschaltet.
  try {
    video.muted = S.muted;
    const p = video.play(); video.pause();
    if (p && p.catch) p.catch((e) => { if (e.name !== 'AbortError') log('cut-freischalten', { name: e.name }); });
  } catch (e) { log('cut-freischalten', { name: e.name }); }
  let n = 3; const el = $('countdown'); el.textContent = n; el.classList.remove('hidden');
  log('cut-countdown', { pos: +S.T.toFixed(3) });
  CUT.countdown = setInterval(() => {
    n--; if (n > 0) { el.textContent = n; return; }
    clearInterval(CUT.countdown); CUT.countdown = null; el.classList.add('hidden');
    CUT.rec = { id: uid(), start: S.T, cuts: [], created: Date.now() };
    $('cutbar').classList.add('recording'); play(); requestDraw();
  }, 800);
}
function stopCutRec() {
  if (CUT.countdown) { clearInterval(CUT.countdown); CUT.countdown = null; $('countdown').classList.add('hidden'); return; }
  if (!CUT.rec) return;
  const take = { ...CUT.rec, end: S.T }; CUT.rec = null; $('cutbar').classList.remove('recording');
  stopPlay();
  if (take.end - take.start < 0.3) { toast('Aufnahme zu kurz – verworfen'); requestDraw(); return; }
  // v4.9u (Robert 14.11.): ↶ nimmt die Cuts des Takes einzeln von hinten zurück, nicht den ganzen Take auf einmal.
  // Dafür je Cut ein Zwischenstand in der Rückgängig-Liste: Take mit den ersten k Cuts, Ende kurz nach dem k-ten Cut
  // (dahinter gelten wieder die älteren Cuts). Der letzte Stand ist der vollständige Take.
  const alle = take.cuts.slice();
  const tk = { ...take, cuts: [] }; S.state.takes.push(tk); S.selTake = take.id;
  for (let k = 1; k < alle.length; k++) {
    tk.cuts = alle.slice(0, k); tk.end = Math.min(take.end, alle[k - 1] + 0.05);
    recordHistory();
  }
  tk.cuts = alle; tk.end = take.end;
  log('cut-take', { cuts: take.cuts.length, von: +take.start.toFixed(2), bis: +take.end.toFixed(2) });
  changed(); toast(`${take.cuts.length} Cuts aufgenommen – ↶ nimmt sie einzeln zurück · Take antippen, ✕ löscht`);
}
function effectiveCuts(takes = S.state.takes) {
  const ev = [];
  for (const tk of takes || []) {
    if (tk.single) tk.cuts.forEach((ct, i) => ev.push({ id: tk.id, start: ct, end: ct, cuts: [ct], created: (tk.cutCreated || [])[i] || tk.created }));
    else ev.push(tk);
  }
  let cuts = [];
  for (const tk of ev.sort((a, b) => a.created - b.created)) {
    if (tk.end > tk.start) cuts = cuts.filter((c) => c.t < tk.start || c.t > tk.end);
    cuts.push(...tk.cuts.map((ct) => ({ t: ct, take: tk.id })));
  }
  return cuts.sort((a, b) => a.t - b.t);
}
/* Cut kommentieren (v4.9q, Robert 13.11.): 💬 in der Cut-Leiste → Kommentar am nächsten Schnitt zum Abspielzeiger. Technisch ein Marker
 * mit cut: true (Text, Sprachnotiz, ＋ Anhang wie jeder Kommentar); in der Liste und in der Auswertung zuerst und als „Vorrang“. */
function cutKommentar() {
  if (CUT.rec || CUT.countdown) { toast('Erst ■ stoppen, dann den Cut kommentieren'); return; }
  const tk = gewaehlterTake();
  if (tk) {   // gewählter Take → Kommentar zum ganzen Take (v4.9u)
    stopPlay(); const m = takeKommentar(tk, true);
    log('take-kommentar', { take: tk.id }); S.curSel = m; changed();
    setTimeout(() => { const i = $('selText'); if (i) { i.scrollIntoView({ block: 'nearest' }); i.focus(); } }, 60);
    return;
  }
  const cuts = effectiveCuts();
  if (!cuts.length) { toast('Noch kein Cut – erst ✂ tippen'); return; }
  stopPlay();
  const c = cuts.reduce((a, b) => (Math.abs(b.t - S.T) < Math.abs(a.t - S.T) ? b : a));
  let m = sels().find((x) => x.cut && !x.take && Math.abs(x.t - c.t) < 0.02);
  if (!m) { m = { id: uid(), kind: 'marker', cut: true, t: c.t, stars: 0, text: '', notes: [], created: Date.now() }; sels().push(m); }
  log('cut-kommentar', { pos: +c.t.toFixed(3), neu: !m.text && !m.notes.length });
  S.T = c.t; S.curSel = m; showFrame(true); changed();
  setTimeout(() => { const i = $('selText'); if (i) { i.scrollIntoView({ block: 'nearest' }); i.focus(); } }, 60);
}
/* Take kommentieren (v4.9u, Robert 14.11.): Take in der Zeitleiste antippen → 🎙 (oder 💬) = Kommentar zum ganzen Take.
 * Technisch ein Marker mit cut: true + take: <Take-ID> am Take-Anfang (einer je Take); Vorrang wie Cut-Kommentare. */
const gewaehlterTake = () => (S.selTake && (S.state.takes || []).find((x) => x.id === S.selTake)) || null;
function takeKommentar(tk, create) {
  let m = sels().find((x) => x.kind === 'marker' && x.take === tk.id);
  if (!m && create) { m = { id: uid(), kind: 'marker', cut: true, take: tk.id, t: tk.start, stars: 0, text: '', notes: [], created: Date.now() }; sels().push(m); }
  return m || null;
}
function takeName(id) {
  const tk = (S.state.takes || []).find((x) => x.id === id);
  if (!tk) return '✂ Take (gelöscht) · Vorrang';
  return tk.single ? `✂ Einzel-Cuts (${tk.cuts.length}) · Vorrang` : `✂ Take ${clock(tk.start)}–${clock(tk.end)} · ${tk.cuts.length} Cuts · Vorrang`;
}
function deleteTake(id) { S.state.takes = S.state.takes.filter((x) => x.id !== id); S.selTake = null; log('take-geloescht', { id }); changed(); }

/* ---------- Rückgängig / Wiederholen ----------
 * Nach jeder Änderung wird der Stand (Auswahl + Versatz) verglichen; Unterschiede kommen auf den Stapel. */
const UNDO = []; const REDO = []; let lastSnap = null;
const snapState = () => JSON.stringify({ sel: S.state.selections, off: S.state.offsets, takes: S.state.takes || [], ev: S.state.ereignisse, bew: S.state.bewertungen });
function resetHistory() { UNDO.length = 0; REDO.length = 0; lastSnap = snapState(); updateUndoBtns(); }
function recordHistory() {
  const now = snapState();
  if (lastSnap !== null && now !== lastSnap) { UNDO.push(lastSnap); if (UNDO.length > 300) UNDO.shift(); REDO.length = 0; }
  lastSnap = now; updateUndoBtns();
}
function restoreSnap(js) {
  const d = JSON.parse(js);
  S.rev = (S.rev || 0) + 1; if (S.ps) S.ps.gen = (S.ps.gen || 0) + 1;
  const keep = S.curSel && S.curSel.id;
  S.state.selections = d.sel; S.state.offsets = d.off; S.state.takes = d.takes || []; lastSnap = js;
  if (d.ev) S.state.ereignisse = d.ev;
  if (d.bew || S.state.bewertungen) S.state.bewertungen = d.bew || {};
  S.curSel = sels().find((x) => x.id === keep) || null;
  applyOffsets(); save(); renderSide(); requestDraw(); markSaved(false); showFrame(true); updateUndoBtns();
}
function undo() {
  if (CUT.rec) {   // v4.9u: während der Takt-Aufnahme den zuletzt getippten Cut wieder entfernen
    if (!CUT.rec.cuts.length) { toast('Noch kein Cut in dieser Aufnahme'); return; }
    const t = CUT.rec.cuts.pop(); log('cut-zurueck', { pos: +t.toFixed(3), rest: CUT.rec.cuts.length }); toast(`Cut ${clock(t)} zurückgenommen`, 900);
    updateUndoBtns(); requestDraw(); return;
  }
  if (rec || recStarting) { toast('Erst die Aufnahme beenden'); return; } if (!UNDO.length) { toast('Nichts rückgängig zu machen'); return; } REDO.push(lastSnap); restoreSnap(UNDO.pop()); log('undo', { rest: UNDO.length }); toast('Rückgängig', 900); }
function redo() { if (rec || recStarting || !REDO.length) return; UNDO.push(lastSnap); restoreSnap(REDO.pop()); log('redo'); toast('Wiederholt', 900); }
function updateUndoBtns() {
  document.querySelectorAll('[data-act=undo]').forEach((b) => { b.disabled = !UNDO.length && !(CUT.rec && CUT.rec.cuts.length); });
  document.querySelectorAll('[data-act=redo]').forEach((b) => { b.disabled = !REDO.length; });
}
function nudge(s, which, frames) {
  const c = S.byId.get(s.clipId);
  if (which === 'in') s.inT = clamp(snap(s.inT + frames / c.fps, c), 0, s.outT - 1 / c.fps);
  else s.outT = clamp(snap(s.outT + frames / c.fps, c), s.inT + 1 / c.fps, c.dur);
  S.T = c.s + (which === 'in' ? s.inT : s.outT - 1 / c.fps);
  showFrame(true); changed();
}
function jumpTo(s) {
  stopPlay();
  S.curSel = s; S.selTake = s.take || null;
  if (s.kind === 'range') { S.activeTrack = s.track; S.T = S.byId.get(s.clipId).s + s.inT; }
  else S.T = s.t;
  showFrame(true); changed();
}

/* ---------- Seitenleiste ---------- */
function trackOf(id) { return S.tracks.find((t) => t.id === id) || { label: id, color: '#888' }; }
function selLabel(s) {
  if (s.kind === 'marker' && s.shot && S.ver) {
    const sh = S.ver.manifest.shots.find((x) => x.id === s.shot);
    return { dot: '#4c9aff', l1: `💬 Shot ${sh ? sh.nr : '?'} · ${sh ? shotName(sh) : ''}`, l2: s.text || '' };
  }
  if (s.vo) return { dot: '#ff453a', l1: `● Voice-over ${clock(s.t)}`, l2: durTxt(s.dauer) + (s.text ? ' · ' + s.text : '') };
  if (s.passage) return { dot: '#5ac8fa', l1: `💬 Sprechtext ${clock(s.t)}${stText() && s.passage_rev === stText().rev ? '' : ' · frühere Fassung'}`, l2: s.text || '' };
  if (s.kind === 'marker' && s.take) return { dot: '#f2c14e', l1: takeName(s.take), l2: s.text || '' };
  if (s.kind === 'marker' && s.cut) return { dot: '#f2c14e', l1: `✂ Cut ${clock(s.t)} · Vorrang`, l2: s.text || '' };
  if (s.kind === 'marker') return { dot: '#fff', l1: `⚑ Marker ${clock(s.t)}`, l2: s.text || '' };
  const c = S.byId.get(s.clipId); const tr = trackOf(s.track);
  return { dot: tr.color, l1: `${tr.label} · ${c.name}`, l2: `${clock(c.s + s.inT)} · ${s.open ? 'nur IN – OUT fehlt' : durTxt(s.outT - s.inT)}${s.text ? ' · ' + s.text : ''}` };
}
function renderSide() {
  pnKnopf();   // goldener Projektnotiz-Knopf: Anzahl aktuell halten
  const list = $('selList');
  const all = [...sels()].sort((a, b) => (!!b.cut - !!a.cut) || selRange(a)[0] - selRange(b)[0]);   // Cut-Kommentare (Vorrang) zuerst
  $('selCount').textContent = `${all.filter((s) => s.kind === 'range').length} ${isVersionView() ? 'Bereiche' : 'Clips'} · ${all.filter((s) => s.kind === 'marker' && !s.vo).length} Marker${all.some((s) => s.vo) ? ` · ${all.filter((s) => s.vo).length} Voice-over` : ''}`;
  list.innerHTML = changesHtml(); stListe(list);
  list.querySelectorAll('.chg').forEach((el) => el.onclick = () => {
    const sg = S.vsegs.find((x) => x.shot.id === el.dataset.shot); if (!sg) return;
    stopPlay(); S.curSel = null; S.T = S.clips[0].s + sg.a; showFrame(true); renderSide(); requestDraw();
  });
  if (list.innerHTML && all.length) list.insertAdjacentHTML('beforeend', '<div class="list-sub">Kommentare</div>');
  for (const s of all) {
    const L = selLabel(s);
    const el = document.createElement('div');
    el.className = 'sel-item' + (s === S.curSel ? ' cur' : '');
    el.innerHTML = `<span class="dot" style="background:${L.dot}"></span><div class="t"><div class="l1">${esc(L.l1)}</div><div class="l2">${esc(L.l2)}</div></div>
      <span class="st">${s.tempo ? '⏱' + s.tempo + '% ' : ''}${'★'.repeat(s.stars)}${anzSprache(s) ? ' 🎙' + anzSprache(s) : ''}${anzAnh(s) ? ' 📎' + anzAnh(s) : ''}</span>`;
    el.onclick = () => jumpTo(s);
    list.appendChild(el);
  }
  renderCurrent();
}
function renderCurrent() {
  updateNoteTarget();
  const box = $('current'); const s = S.curSel;
  const sp = stGewaehlt(); if (sp) { stKarte(box, sp); return; }
  if ((!s || !sels().includes(s)) && S.ver) { renderShotCard(box); return; }
  if (!s || !sels().includes(s)) { box.innerHTML = ''; return; }
  if (s.vo) { voKarte(box, s); return; }
  const L = selLabel(s);
  let h = `<div class="card-title"><span class="dot" style="background:${L.dot}"></span><span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(L.l1)}</span>
    <button class="ghost danger" data-k="del" title="Auswahl löschen">🗑</button></div>`;
  if (s.kind === 'range') {
    const c = S.byId.get(s.clipId);
    h += `<div class="card-row"><span class="lbl">IN</span><span class="val">${clock(c.s + s.inT, c.fps)}</span>
        <button data-k="in-1">−1</button><button data-k="in+1">+1</button></div>
      <div class="card-row"><span class="lbl">OUT</span><span class="val">${clock(c.s + s.outT, c.fps)}</span>
        <button data-k="out-1">−1</button><button data-k="out+1">+1</button></div>
      <div class="card-row"><span class="lbl">Länge</span><span class="val">${durTxt(s.outT - s.inT)} · ${Math.round((s.outT - s.inT) * c.fps)} Bilder</span>
        <button data-k="playsel">▶ Auswahl</button></div>
      ${tempoHtml(s.tempo, c.fps)}`;
  }
  h += `<div class="card-row stars">${[1, 2, 3].map((n) => `<button data-k="star${n}" class="${s.stars >= n ? 'on' : ''}">★</button>`).join('')}</div>
    ${s.take ? '<div class="hint">Kommentar zu diesem ganzen Take – hat Vorrang vor den anderen Kommentaren in diesem Bereich.</div>'
      : s.cut ? '<div class="hint">Kommentar zu diesem Schnitt – hat Vorrang vor den anderen Kommentaren an dieser Stelle.</div>' : ''}
    <div class="txt-anh"><input type="text" id="selText" placeholder="${s.take ? 'Was soll mit diesem Take passieren?' : s.cut ? 'Was soll an diesem Schnitt passieren?' : 'Notiz (optional)'}" value="${esc(s.text)}">${anhKnopf('data-k="anh"')}</div>
    ${s.cut ? `<button data-k="cutrec" class="rec-scene">🎙 Sprachnotiz zum ${s.take ? 'Take' : 'Cut'}</button>` : ''}
    <div class="notes">${notizZeilen(s.notes, (i) => `data-k="pn${i}"`, (i) => `data-k="dn${i}"`)}</div>`;
  box.innerHTML = h;
  tempoBind(box, () => (sels().includes(s) ? s : null), () => S.byId.get(s.clipId).fps);
  box.querySelector('#selText').oninput = (e) => { s.text = e.target.value; save(); };
  box.querySelector('#selText').onchange = () => changed();
  box.querySelectorAll('button[data-k]').forEach((b) => b.onclick = async () => {
    const k = b.dataset.k;
    if (k === 'del') return deleteSel(s);
    if (k === 'in-1') return nudge(s, 'in', -1);
    if (k === 'in+1') return nudge(s, 'in', 1);
    if (k === 'out-1') return nudge(s, 'out', -1);
    if (k === 'out+1') return nudge(s, 'out', 1);
    if (k === 'playsel') return playSelection(s);
    if (k === 'anh') return anhaengen(() => (sels().includes(s) ? s : null));
    if (k === 'cutrec') { stopPlay(); S.selTake = s.take || null; S.T = s.t; showFrame(true); return toggleRec(); }
    if (k.startsWith('star')) { const n = +k.slice(4); s.stars = s.stars === n ? 0 : n; return changed(); }
    if (k.startsWith('pn')) return playNote(s.notes[+k.slice(2)]);
    if (k.startsWith('dn')) { const n = s.notes[+k.slice(2)]; s.notes = s.notes.filter((x) => x !== n); return changed(); }
  });
}
/* ---------- Shot-Bewertung (Edit-Tab) ----------
 * Jeder Shot der Version: ★ 1–3 oder Rot (= muss auf jeden Fall raus; reine Markierung, es wird nichts entfernt). Gilt für den sichtbaren Shot am Abspielzeiger.
 * Gespeichert je Version in ctx.bewertungen {Shot-ID: {wert, t}}; geht mit in die Speicherdatei. */
const shotNow = () => (S.ver ? shotAt(S.T - S.clips[0].s) : null);
// Kommentar zur Szene = Marker mit shot-ID (einer je Szene); create=true legt ihn am Abspielzeiger an
function shotComment(sh, create) {
  let m = sels().find((x) => x.kind === 'marker' && x.shot === sh.id);
  if (!m && create) { m = { id: uid(), kind: 'marker', shot: sh.id, t: S.T, stars: 0, text: '', notes: [], created: Date.now() }; sels().push(m); }
  return m || null;
}
function renderShotCard(box) {
  const sg = shotNow();
  S.cardShot = sg ? sg.shot.id : null;
  if (!sg) { box.innerHTML = ''; return; }
  const sh = sg.shot, fps = S.ver.manifest.fps, b = (S.state.bewertungen || {})[sh.id], w = b ? b.wert : 0;
  box.innerHTML = `<div class="card-title"><span class="dot" style="background:${sh.editierbar ? '#4c9aff' : '#6b6f76'}"></span>
      <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">Shot ${+sh.nr} · ${esc(shotName(sh))}</span></div>
    <div class="card-row"><span class="val">${clock(sh.v_in / fps, fps)} – ${clock(sh.v_out / fps, fps)} · ${durTxt((sh.v_out - sh.v_in) / fps)}</span></div>
    <div class="hint" style="margin:2px 0 4px">${!S.footClips.length ? 'Bewerten und kommentieren · Bild tauschen/verschieben macht Blue Tacit im Schnitt'
      : sh.editierbar ? 'Änderbar' : 'Gesperrt: ' + esc(sh.grund || '') + ' – kommentierbar'}</div>
    ${slipCardHtml(sh)}
    ${tempoHtml((shotComment(sh) || {}).tempo, sh.src_fps)}
    <div class="card-row stars">${[1, 2, 3].map((n) => `<button data-r="${n}" class="${w !== 'rot' && w >= n ? 'on' : ''}" title="${n} Stern${n > 1 ? 'e' : ''} (Taste ${n})">★</button>`).join('')}
      <button data-r="rot" class="rot${w === 'rot' ? ' on' : ''}" title="Muss auf jeden Fall raus (Taste X)">✕ Muss raus</button></div>
    <div class="hint">★ brauchbar · ★★ gut · ★★★ Favorit · <b>Muss raus</b> = darf auf keinen Fall drin bleiben (wird nur markiert). Ohne Bewertung = noch offen.</div>
    <div class="txt-anh"><input type="text" id="shotText" placeholder="Kommentar zu dieser Szene" value="${esc((shotComment(sh) || {}).text || '')}">${anhKnopf('data-anh="1"')}</div>
    <div class="notes">${notizZeilen((shotComment(sh) || {}).notes || [], (i) => `data-pn="${i}"`, (i) => `data-dn="${i}"`)}
      <button data-k="rec" class="rec-scene">🎙 Sprachnotiz zu dieser Szene</button></div>`;
  box.querySelectorAll('[data-r]').forEach((x) => x.onclick = () => rateShot(x.dataset.r === 'rot' ? 'rot' : +x.dataset.r));
  slipCardBind(box, sh);
  tempoBind(box, () => shotComment(sh, true), () => sh.src_fps);
  const ti = box.querySelector('#shotText');
  ti.oninput = (e) => { const m = shotComment(sh, true); m.text = e.target.value; save(); };
  ti.onchange = () => { const m = shotComment(sh); if (m && !m.text && !m.notes.length && !m.tempo) S.state.selections = sels().filter((x) => x !== m); changed(); };
  box.querySelector('[data-k=rec]').onclick = () => toggleRec('szene');
  box.querySelector('[data-anh]').onclick = () => anhaengen(() => shotComment(sh, true));
  box.querySelectorAll('[data-pn]').forEach((x) => x.onclick = () => playNote(shotComment(sh).notes[+x.dataset.pn]));
  box.querySelectorAll('[data-dn]').forEach((x) => x.onclick = () => { const m = shotComment(sh); m.notes = m.notes.filter((_, i) => i !== +x.dataset.dn); changed(); });
}
function rateShot(wert) {
  const sg = shotNow(); if (!sg) { toast('Kein Shot am Abspielzeiger'); return; }
  const B = S.state.bewertungen = S.state.bewertungen || {};
  const id = sg.shot.id;
  if (B[id] && B[id].wert === wert) delete B[id]; else B[id] = { wert, t: Date.now() };
  log('shot-bewertung', { shot: id, nr: sg.shot.nr, wert: B[id] ? wert : null });
  if (B[id] && navigator.vibrate) navigator.vibrate(10);
  changed(); updateReelBar();
}
const RATE_COL = { 1: '#f2c14e', 2: '#f2c14e', 3: '#f2c14e', rot: '#ff453a' };

/* ---------- Shortlist-Sequenz ----------
 * Eigene Ansicht wie ein neues Projekt: nur die fertigen IN/OUT-Bereiche lückenlos hintereinander (chronologisch, Filter ★),
 * eigene Zeitleiste mit eigenem Abspielkopf zum Durchziehen (sequenz.js). Abspielen läuft nahtlos von Bereich zu Bereich;
 * Sterne, Notizen und Kommentare gehören weiter zu den Bereichen. Intern bleibt S.T die echte Footage-Zeit. */
let reel = null;
function reelListe(min) {
  return sels().filter((s) => s.kind === 'range' && !s.open && (s.stars || 0) >= (min || 0)).sort((a, b) => selRange(a)[0] - selRange(b)[0]);
}
function playShortlist(auto) {
  const list = reelListe(0);
  if (!list.length) { toast('Noch keine fertige Auswahl (IN + OUT)'); return; }
  let i = list.indexOf(S.curSel); if (i < 0) i = 0;
  reel = { list, i, min: 0 }; log('shortlist-start', { n: list.length, ab: i + 1, auto: !!auto });
  if (!auto && S.ps) { S.ps.footAnsicht = 'shortlist'; save(); }
  document.body.classList.add('reel');
  reelGo(i, 0, false);
  if (typeof seqOeffnen === 'function') seqOeffnen();
}
// zu Bereich i an Position local (s im Bereich); weiter abspielen, wenn gewünscht
function reelGo(i, local, weiter) {
  if (!reel) return;
  const s = reel.list[i];
  if (!s) { stopPlay(); toast('Ende der Shortlist'); return; }
  reel.i = i;
  reel.stepping = true; jumpTo(s); reel.stepping = false;
  if (local > 0) { S.T = selRange(s)[0] + local; showFrame(true); }
  updateReelBar(); renderSide(); requestDraw();
  if (weiter) { lastToggle = 0; play(); }
}
function reelStep() { if (reel) reelGo(reel.i, 0, true); }
function reelMove(d) { if (!reel) return false; reelGo(clamp(reel.i + d, 0, reel.list.length - 1), 0, S.playing); return true; }
function endReel(nutzer) { if (nutzer && S.ps) { S.ps.footAnsicht = 'normal'; save(); } if (!reel) return; log('shortlist-ende', { bei: reel.i + 1 }); reel = null; document.body.classList.remove('reel'); stopPlay(); updateReelBar(); const sw = $('seqWrap'); if (sw) sw.classList.add('hidden'); resizeCanvas(); }
function updateReelBar() {
  const el = $('reelBar'); if (!el) return;
  if (!reel) { el.classList.add('hidden'); return; }
  const s = reel.list[reel.i]; el.classList.remove('hidden');
  el.querySelector('.reel-pos').textContent = `${reel.i + 1}/${reel.list.length}`;
  if (typeof seqZeichnen === 'function') seqZeichnen();
  el.querySelectorAll('[data-star]').forEach((b) => b.classList.toggle('on', !!s && s.stars >= +b.dataset.star));
}
function setStars(n) {
  if (S.ver && !reel) { rateShot(n); return; } // Edit-Tab: Tasten/Leiste bewerten die Szene am Abspielzeiger (F11)
  const s = (reel && reel.list[reel.i]) || S.curSel;
  if (!s || s.kind !== 'range') return;
  s.stars = s.stars === n ? 0 : n; log('sterne', { id: s.id, n: s.stars }); changed(); updateReelBar();
}
let selStop = null;
function playSelection(s) {
  jumpTo(s); play();
  const end = selRange(s)[1];
  clearInterval(selStop);
  selStop = setInterval(() => { if (!S.playing || S.T >= end) { clearInterval(selStop); stopPlay(); } }, 30);
}

/* ---------- Sprachnotizen ---------- */
let rec = null; let recStarting = false;
// Auswahl unter dem Abspielzeiger (aktive Spur zuerst)
function selAtPlayhead() {
  const hits = sels().filter((x) => x.kind === 'range' && (() => { const [a, b] = selRange(x); return S.T >= a && S.T <= b; })());
  return hits.find((x) => x.track === S.activeTrack) || hits[0] || null;
}
const recBtns = (on) => document.querySelectorAll('[data-act=rec], .rec-scene').forEach((b) => b.classList.toggle('on', on));
// Liegt die Auswahl am Abspielzeiger? (Bereich: zwischen IN und OUT; Marker: höchstens 0,3 s daneben)
function amZeiger(s) {
  if (!s || s.vo || !sels().includes(s)) return false;
  const [a, b] = selRange(s);
  return s.kind === 'marker' ? Math.abs(S.T - a) <= 0.3 : S.T >= a && S.T <= b;
}
// ziel 'szene' = Kommentar der Szene (Szenenkarte, Kommentar-Zeile); sonst: Auswahl am Abspielzeiger oder neuer Marker an
// genau dieser Stelle. Früher hing die Notiz an der zuletzt gewählten Auswahl, auch wenn der Zeiger längst woanders stand
// (Robert 07.11.: Notiz nach IN/OUT außerhalb gesprochen → landete beim Bereich statt als Marker an der Stelle).
async function toggleRec(ziel) {
  if (VO) { voStopp(); return; }
  if (rec) { rec.stop(); return; }
  if (recStarting) return;
  recStarting = true;
  stopPlay();
  if (!ziel && stGewaehlt()) ziel = { passage: S.curPass };   // v5.11: 🎙 bei offener Passage = Feedback zu dieser Passage
  const ctxObj = S.state; // Ziel-Kontext vor dem ersten await festhalten (F01)
  const tk = !ziel && !CUT.rec && !CUT.countdown ? gewaehlterTake() : null;   // gewählter Take hat Vorrang (v4.9u)
  let s = !tk && !ziel && amZeiger(S.curSel) ? S.curSel : null;
  const mime = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m));
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  catch (e) { recStarting = false; log('mikro-fehler', { name: e.name, msg: e.message }); toast('Kein Mikrofonzugriff – in den Einstellungen erlauben'); return; }
  if (tk) { s = takeKommentar(tk, true); toast('🎙 Kommentar zum gewählten Take', 1500); }
  if (!s && ziel === 'szene' && S.ver && shotNow()) s = shotComment(shotNow().shot, true); // Kommentar zur Szene am Abspielzeiger
  if (ziel && ziel.passage) s = stKommentar(ziel.passage, true);
  if (!s) s = selAtPlayhead();
  if (!s) { s = addMarker(); toast('Notiz als Marker an dieser Stelle'); }
  S.curSel = s.shot || s.passage ? null : s; renderSide();
  const target = { pid: S.proj.id, ctx: ctxObj, selId: s.id, t: S.T };
  const chunks = []; const t0 = Date.now();
  let r;
  try { r = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: 64000 }); }
  catch (e) { recStarting = false; stream.getTracks().forEach((x) => x.stop()); log('mikro-fehler', { name: e.name }); toast('Aufnahme nicht möglich'); return; }
  r.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  r.onstop = async () => {
    stream.getTracks().forEach((x) => x.stop());
    rec = null; recBtns(false);
    const blob = new Blob(chunks, { type: r.mimeType || mime || 'audio/mp4' });
    const n = { id: uid(), mime: blob.type, dur: (Date.now() - t0) / 1000, created: Date.now() };
    await DB.put('notes', blob, n.id);
    if (!S.proj || S.proj.id !== target.pid) { log('notiz-projekt-gewechselt', { pid: target.pid, sel: target.selId }); toast('Notiz gespeichert, aber Projekt gewechselt'); return; }
    // Ziel über die ID neu suchen – Undo/Löschen kann das alte Objekt ersetzt haben; immer im Kontext der Aufnahme
    const list = target.ctx.selections;
    let dest = list.find((x) => x.id === target.selId);
    if (!dest) { dest = { id: uid(), kind: 'marker', t: target.t, stars: 0, text: '', notes: [], created: Date.now() }; list.push(dest); toast('Auswahl war weg → Notiz als Marker gespeichert'); }
    if (dest.take && S.state === target.ctx) S.selTake = dest.take;
    dest.notes.push(n);
    if (S.state === target.ctx && !dest.shot && !dest.passage) S.curSel = dest;
    log('notiz-ende', { s: n.dur.toFixed(1), zu: dest.id });
    changed();
  };
  rec = r; recStarting = false;
  r.start(); recBtns(true); log('notiz-start', { zu: s.id });
}
let noteAudio = null;
async function playNote(n) {
  if (istAnhang(n)) return anhZeigen(n);
  const b = await DB.get('notes', n.id); if (!b) return;
  if (noteAudio) noteAudio.pause();
  noteAudio = new Audio(URL.createObjectURL(b)); noteAudio.play();
}

/* ---------- Tempo (v4.9r, Robert 13.11.) ----------
 * Je Bereich bzw. Szene ein Wunschtempo 10–200 % (10er-Schritte). Die Vorschau spielt nur grob in diesem Tempo (nicht flüssig);
 * gemeint ist die Vorgabe für den Schnitt: Reichen die Bilder der Quelle (z. B. 50p in 25p-Sequenz → bis 50 % echt), geht es ohne
 * Weiteres – sonst muss das Material mit Topaz (Frame-Interpolation) gestreckt werden. Das steht in tempoInfo und in auswahl.md. */
const TEMPI = Array.from({ length: 20 }, (_, i) => (i + 1) * 10);
const seqFps = () => (S.ver ? S.ver.manifest.fps : (S.proj && S.proj.meta && S.proj.meta.seq_fps) || 25);
function tempoInfo(tempo, srcFps) {
  if (!tempo || tempo === 100) return null;
  const sf = seqFps(), q = +srcFps || sf, noetig = sf * 100 / tempo;
  const topaz = tempo < 100 && q < noetig - 0.5;
  return { quelle_fps: +q.toFixed(3), seq_fps: sf, topaz, faktor: topaz ? Math.ceil((noetig / q) * 10) / 10 : 1 };
}
function tempoHint(tempo, srcFps) {
  const i = tempoInfo(tempo, srcFps);
  if (!i) return 'normal';
  if (tempo > 100) return `schneller · ${i.quelle_fps} fps`;
  return i.topaz ? `⚠ Topaz nötig: Quelle ${i.quelle_fps} fps → Bilder ×${String(i.faktor).replace('.', ',')}` : `✓ echte Zeitlupe (Quelle ${i.quelle_fps} fps)`;
}
const tempoHtml = (tempo, srcFps) => `<div class="card-row tempo-row"><span class="lbl">⏱ Tempo</span>
  <select class="tempo-sel" title="Wunschtempo für diese Stelle">${TEMPI.map((t) => `<option value="${t}"${t === (tempo || 100) ? ' selected' : ''}>${t} %</option>`).join('')}</select>
  <span class="tempo-hint${tempoInfo(tempo, srcFps) && tempoInfo(tempo, srcFps).topaz ? ' warn' : ''}">${esc(tempoHint(tempo, srcFps))}</span></div>`;
function tempoBind(box, zielFn, fpsFn) {
  const sel = box.querySelector('.tempo-sel'); if (!sel) return;
  sel.onchange = () => {
    const ziel = zielFn(); if (!ziel) return;
    const t = +sel.value;
    if (t === 100) { delete ziel.tempo; delete ziel.tempoInfo; } else { ziel.tempo = t; ziel.tempoInfo = tempoInfo(t, fpsFn()); }
    log('tempo', { zu: ziel.id, t });
    changed();
    if (t !== 100) toast(S.ver ? `⏱ ${t} % – nur das Bild wird ${t < 100 ? 'langsamer' : 'schneller'}, Musik und Länge bleiben${t < 100 ? ` (man sieht ${t} % der Szene)` : ''}`
      : t < 100 ? `⏱ ${t} % – Vorschau läuft langsamer (nicht flüssig, nur zur Orientierung)` : `⏱ ${t} % – Vorschau läuft schneller`, 3500);
    tempoVorschau();
  };
}
/* Tempo in der Schnittversion (v5.0, Robert 14.11.: „Musik und Takt sollen gleich bleiben, nur das Footage langsamer“):
 * Die Version läuft normal weiter (Ton, Zeitleiste, Länge). Über ihr spielt ein stummes zweites Video die Szene ab ihrem
 * Anfang im Wunschtempo – bei 70 % sieht man also nur die ersten 70 % des Inhalts; über 100 % bleibt am Szenenende das letzte Bild stehen
 * (mehr Inhalt als die Szene hat die Version nicht). */
const vTempo = $('vTempo');
let VT = null;
function tempoBereichVersion(T) {
  if (!S.ver || CUT.rec || CUT.countdown || !S.clips[0]) return null;
  const hit = sels().find((x) => x.kind === 'range' && x.tempo && x.tempo !== 100 && (() => { const [a, b] = selRange(x); return T >= a && T < b; })());
  if (hit) { const [a, b] = selRange(hit); return { a, b, t: hit.tempo / 100 }; }
  const c = S.clips[0], sg = shotAt(T - c.s), m = sg && shotComment(sg.shot);
  if (m && m.tempo && m.tempo !== 100 && !(typeof effZiel === 'function' && effZiel(sg.shot))) return { a: c.s + sg.a, b: c.s + sg.b, t: m.tempo / 100 };
  return null;
}
function tempoVorschau() {
  const B = tempoBereichVersion(S.T), c = S.clips[0], u = c && S.urls.get(c.id);
  if (!B || !u) {
    if (VT) { VT = null; vTempo.pause(); vTempo.classList.add('hidden'); $('tempoBadge').classList.add('hidden'); }
    return;
  }
  if (vTempo.dataset.u !== u) { vTempo.src = u; vTempo.dataset.u = u; }
  const ende = B.b - c.s - 0.5 / (c.fps || 25);
  const soll = clamp(B.a - c.s + (S.T - B.a) * B.t, 0, ende);
  const neu = !VT || VT.a !== B.a || VT.t !== B.t;
  if (neu) {
    log('tempo-vorschau', { t: B.t, a: +B.a.toFixed(2) });
    $('tempoBadge').textContent = `⏱ ${Math.round(B.t * 100)} % · Musik läuft normal`;
    $('tempoBadge').classList.remove('hidden'); vTempo.classList.remove('hidden');
  }
  VT = B;
  if (vTempo.readyState < 1) { vTempo.addEventListener('loadedmetadata', () => tempoVorschau(), { once: true }); return; }
  if (S.playing && soll < ende) {
    if (Math.abs(vTempo.playbackRate - B.t) > 1e-3) { try { vTempo.playbackRate = B.t; } catch { /* Gerät kann das Tempo nicht */ } }
    if (neu || Math.abs(vTempo.currentTime - soll) > 0.3) vTempo.currentTime = soll;
    if (vTempo.paused) vTempo.play().catch((e) => log('tempo-play', { name: e.name }));
  } else {
    if (!vTempo.paused) vTempo.pause();
    if (Math.abs(vTempo.currentTime - soll) > 0.02) vTempo.currentTime = soll;
  }
}
// Tempo am Abspielzeiger: Bereich mit Tempo (aktive Spur zuerst); beim Cut-Takt immer 100 %
// (in der Schnittversion bleibt die Version selbst auf 100 % – das Tempo zeigt tempoVorschau)
function tempoAt(T) {
  if (VO || CUT.rec || CUT.countdown) return 100;
  if (S.ver) return 100;
  const hits = sels().filter((x) => x.kind === 'range' && x.tempo && (() => { const [a, b] = selRange(x); return T >= a && T <= b; })());
  const h = hits.find((x) => x.track === S.activeTrack) || hits[0];
  if (h) return h.tempo;
  return 100;
}

/* ---------- Anhänge an Kommentaren (v4.9p, Robert 13.11.) ----------
 * „＋“ neben dem Kommentarfeld: Bild, kurzes Video oder Datei als Referenz anhängen (iOS bietet Fotomediathek, Kamera und Dateien an).
 * Ein Anhang ist technisch eine Notiz mit art 'datei' (+ name, size) – gleicher Weg wie Sprachnotizen: IndexedDB 'notes', Speicherdatei,
 * einzeln an den Briefkasten (große in Teilen), beim Abholen nach Eingang\<Name>\anhaenge\. Fotos werden auf max. 2560 px verkleinert. */
const ANH_MAX = 60 * 1024 * 1024, ANH_TEIL = 19 * 1024 * 1024;
const istAnhang = (n) => !!n && n.art === 'datei';
const anzAnh = (s) => (s.notes || []).filter(istAnhang).length;
const anzSprache = (s) => (s.notes || []).filter((n) => !istAnhang(n) && n.art !== 'vo').length;
const anhFelder = (n) => (istAnhang(n) ? { art: 'datei', name: n.name, size: n.size } : n.art === 'vo' ? { art: 'vo', vor: n.vor } : {});
const anhIcon = (n) => (/^image\//.test(n.mime) ? '🖼' : /^video\//.test(n.mime) ? '🎞' : '📄');
const mbTxt = (b) => (b >= 1048576 ? (b / 1048576).toFixed(1).replace('.', ',') + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');
const anhKnopf = (attr) => `<button type="button" class="anh-plus" ${attr} title="Bild, Video oder Datei anhängen" aria-label="Anhang hinzufügen">＋</button>`;
function notizZeilen(notes, playAttr, delAttr) {
  let k = 0;
  return notes.map((n, i) => (istAnhang(n)
    ? `<div class="note anh">${anhIcon(n)} <span class="anh-name">${esc(n.name || 'Anhang')}</span> · ${mbTxt(n.size || 0)}
      <button ${playAttr(i)} title="Ansehen">👁</button><button ${delAttr(i)} class="ghost danger" title="Anhang entfernen">✕</button></div>`
    : `<div class="note">🎙 Sprachnotiz ${++k} · ${n.dur ? n.dur.toFixed(0) + ' s' : ''}
      <button ${playAttr(i)}>▶</button><button ${delAttr(i)} class="ghost danger">✕</button></div>`)).join('');
}
async function bildVerkleinern(f) {
  if (!/^image\/(jpeg|png|webp|heic|heif)$/i.test(f.type)) return f;
  try {
    const bmp = await createImageBitmap(f);
    const sc = Math.min(1, 2560 / Math.max(bmp.width, bmp.height));
    if (sc === 1 && f.size < 3e6 && /jpeg|png|webp/i.test(f.type)) return f;
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * sc); c.height = Math.round(bmp.height * sc);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const b = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.85));
    return b && b.size < f.size ? b : f;
  } catch { return f; }
}
// zielFn liefert beim Einfügen das Kommentar-Objekt (oder null, wenn es inzwischen weg ist)
function anhaengen(zielFn) {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.multiple = true; inp.style.cssText = 'position:fixed;left:-9999px;opacity:0';   // ohne accept: iOS zeigt Fotomediathek, Foto/Video aufnehmen, Dateien
  document.body.appendChild(inp);
  const pid = S.proj && S.proj.id;
  inp.onchange = async () => {
    const files = [...inp.files]; inp.remove();
    if (!files.length || !S.proj || S.proj.id !== pid) return;
    const dest = zielFn(); if (!dest) { toast('Kommentar ist weg – Anhang nicht gespeichert'); return; }
    let n0 = 0;
    for (const f of files) {
      const b = await bildVerkleinern(f);
      if (b.size > ANH_MAX) { toast(`„${f.name}“ ist zu groß (${mbTxt(b.size)}, max. 60 MB) – bitte kürzer schneiden`, 6000); continue; }
      const name = (b !== f ? String(f.name || 'Foto').replace(/\.[^.]+$/, '') + '.jpg' : String(f.name || 'Anhang')).slice(0, 120);
      const n = { id: uid(), art: 'datei', mime: b.type || f.type || 'application/octet-stream', name, size: b.size, created: Date.now() };
      try { await DB.put('notes', b, n.id); } catch (e) { log('anhang-fehler', { msg: String(e && e.message) }); toast('Anhang konnte nicht gespeichert werden (Speicher voll?)', 5000); continue; }
      dest.notes.push(n); n0++;
      log('anhang', { zu: dest.id, mime: n.mime, kb: Math.round(b.size / 1024) });
    }
    if (n0) { changed(); toast(n0 === 1 ? '📎 Angehängt' : `📎 ${n0} Anhänge angehängt`); }
  };
  inp.click();
}
async function anhZeigen(n) {
  const b = await DB.get('notes', n.id).catch(() => null);
  if (!b) { toast('Anhang fehlt auf diesem Gerät'); return; }
  const u = URL.createObjectURL(b);
  const inhalt = /^image\//.test(n.mime) ? `<img src="${u}" class="anh-voll" alt="">`
    : /^video\//.test(n.mime) ? `<video src="${u}" class="anh-voll" controls playsinline autoplay></video>`
    : `<p><a href="${u}" download="${esc(n.name || 'Anhang')}" target="_blank" rel="noopener">${anhIcon(n)} ${esc(n.name || 'Anhang')} öffnen</a></p>`;
  modal(`<h2 style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${anhIcon(n)} ${esc(n.name || 'Anhang')}</h2>${inhalt}
    <div class="modal-actions"><button data-x="1">Schließen</button></div>`, (box) => {
    box.querySelector('[data-x]').onclick = () => { closeModal(); URL.revokeObjectURL(u); };
  });
}

/* ---------- Timeline (Canvas) ---------- */
const cv = $('tl'); const ctx = cv.getContext('2d');
const RULER = 26, HEAD = 92;
let drawPending = false;
function requestDraw() { if (!drawPending) { drawPending = true; requestAnimationFrame(draw); } }
function resizeCanvas() {
  const r = cv.getBoundingClientRect(); const dpr = window.devicePixelRatio || 1;
  cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  requestDraw();
}
window.addEventListener('resize', resizeCanvas);
/* rechte Karte: Schatten unten, solange darunter noch etwas kommt (v5.1) */
function karteMehr() { const el = $('current'); if (el) el.classList.toggle('mehr', el.scrollHeight - el.scrollTop - el.clientHeight > 4); }
$('current').addEventListener('scroll', karteMehr, { passive: true });
new ResizeObserver(karteMehr).observe($('current'));
new MutationObserver(() => requestAnimationFrame(karteMehr)).observe($('current'), { childList: true, subtree: true });

/* ---------- Musik-Wellenform (v5.0, Robert 14.11.: „Musikspur mit Ausschlägen sehen, damit man besser die Cuts setzen kann“) ----------
 * version_export.py legt sie ins Manifest (musik_wellen: 50 Werte/s aus den Musik-Clips der Sequenz, sonst aus dem Ton der Version).
 * Eigene Zeile unter der Version; die Schnitte der Version laufen als feine Linien durch, Tippen dort wirkt wie auf der Version. */
const WAVE_H = 40;
const WELLEN = new WeakMap();
// v5.2: Wellenform aus dem Briefkasten holen – ohne Neu-Import des Videos. v5.3: einmal je Sitzung nachsehen, ob es eine
// neuere gibt (z. B. nachdem weitere Musikspuren dazugekommen sind), und dann ersetzen.
const WELLEN_VERSUCHT = new Set();
async function wellenHolen(ver) {
  if (!ver || !ver.manifest || WELLEN_VERSUCHT.has(ver.version_id)) return;
  WELLEN_VERSUCHT.add(ver.version_id);
  try {
    const link = await bkLink(await projPid(S.proj)); if (!link) return;
    const r = await (await fetch(`${link.url}/v1/wellen?k=${encodeURIComponent(link.key)}&v=${encodeURIComponent(ver.version_id)}`)).json();
    if (!r || !r.ok || !r.wellen || !r.wellen.daten) return;
    const alt = ver.manifest.musik_wellen;
    if (alt && alt.daten === r.wellen.daten && alt.bass === r.wellen.bass) return;
    ver.manifest.musik_wellen = r.wellen;
    log('wellen-geholt', { version: ver.version_id, quelle: r.wellen.quelle });
    save(true);
    if (S.ver === ver) { resizeCanvas(); toast(alt ? '♪ Musikspur aktualisiert' : '♪ Musikspur geladen – links an „♪ Musik“ ziehen macht sie größer', 3500); }
  } catch { /* offline */ }
}
// Höhe der Musikspur: links am Spurkopf ziehen (gemerkt je Gerät)
let waveH = WAVE_H;
try { waveH = +localStorage.getItem('fp-wellen-h') || WAVE_H; } catch { /* privat */ }
function wellen() {
  const w = S.ver && S.ver.manifest && S.ver.manifest.musik_wellen;
  if (!w || !w.daten) return null;
  let d = WELLEN.get(S.ver);
  if (!d || d.src !== w.daten) {
    const dek = (t) => { if (!t) return null; const b = atob(t), a = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) a[i] = b.charCodeAt(i); return a; };
    d = { src: w.daten, a: dek(w.daten), bass: dek(w.bass), hz: w.hz || 50, quelle: w.quelle };
    WELLEN.set(S.ver, d);
  }
  return d;
}
function laneGeom() {
  const h = cv.height / (window.devicePixelRatio || 1);
  const nt = ((S.state && S.state.takes) ? S.state.takes.length : 0) + (CUT.rec ? 1 : 0);
  const frei = h - RULER - 6 - COM_H - nt * TAKE_H;
  const whMax = Math.max(WAVE_H, frei - 30 * S.tracks.length);
  const wh = wellen() ? clamp(waveH, WAVE_H, whMax) : 0;
  const lh = Math.max(30, Math.min(70, (frei - wh) / S.tracks.length));
  const wy = RULER + 4 + S.tracks.length * lh, cy = wy + wh;
  return { lh, y: (i) => RULER + 4 + i * lh, wy, wh, whMax: wellen() ? whMax : 0, cy, ty: (k) => cy + COM_H + k * TAKE_H, nt };
}
function drawWellen(w, FS) {
  const WV = wellen(); if (!WV || !S.clips[0]) return;
  const G = laneGeom(), yy = G.wy + 1, hh = G.wh - 6, mid = yy + hh / 2, c0 = S.clips[0].s, n = WV.a.length;
  ctx.fillStyle = FS ? 'rgba(255,255,255,0.04)' : '#141619'; ctx.fillRect(HEAD, yy, w - HEAD, hh);
  // ganze Musik gedämpft, darüber hell der Bass (Bassdrum/Beat, v5.2) – daran lassen sich Cuts auf den Takt setzen
  const step = 2;
  // v5.3 (Robert 15.11.: „Ausschläge künstlich erweitern“): Verstärkung passt sich dem Ausschnitt an (sichtbar ± 6 s) –
  // das leise Grundrauschen der Stelle wird zur Nulllinie, der lauteste Schlag füllt die ganze Höhe. Zeigt Unterschiede, nicht die echte Lautstärke.
  const tL = rOfX(HEAD) - c0 - 6, tR = rOfX(w) - c0 + 6;
  const spur = (arr, farbe, exp) => {
    if (!arr) return;
    const j0 = clamp(Math.floor(tL * WV.hz), 0, n), j1 = clamp(Math.ceil(tR * WV.hz), 0, n);
    if (j1 <= j0) return;
    let hi = 0; const proben = [];
    const sp = Math.max(1, Math.floor((j1 - j0) / 400));
    for (let i = j0; i < j1; i++) { if (arr[i] > hi) hi = arr[i]; if ((i - j0) % sp === 0 && arr[i]) proben.push(arr[i]); }
    if (!hi) return;
    proben.sort((p, q) => p - q);
    const lo = Math.min(hi * 0.8, proben.length ? proben[Math.floor(proben.length * 0.15)] : 0);
    ctx.fillStyle = farbe;
    for (let x = HEAD; x < w; x += step) {
      let i0 = Math.floor((rOfX(x) - c0) * WV.hz), i1 = Math.floor((rOfX(x + step) - c0) * WV.hz);
      if (i1 <= i0) i1 = i0 + 1;
      if (i1 <= 0 || i0 >= n) continue;
      i0 = Math.max(0, i0); i1 = Math.min(n, i1);
      let m = 0; for (let i = i0; i < i1; i++) if (arr[i] > m) m = arr[i];
      if (!m) continue;
      const v = Math.max(0.5, Math.pow(clamp((m - lo) / (hi - lo || 1), 0, 1), exp) * hh / 2);
      ctx.fillRect(x, mid - v, step - 0.5, 2 * v);
    }
  };
  spur(WV.a, WV.bass ? (FS ? 'rgba(94,214,160,0.45)' : '#2f6b55') : (FS ? 'rgba(94,214,160,0.8)' : '#5ed6a0'), 1.3);
  spur(WV.bass, FS ? 'rgba(160,255,200,0.9)' : '#7dffc0', 1.6);
  if (S.vsegs) {   // Schnitte der Version
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    for (const sg of S.vsegs) { const x = xOf(c0 + sg.a); if (x >= HEAD && x <= w) ctx.fillRect(x, yy, 1, hh); }
  }
}
const W = () => cv.width / (window.devicePixelRatio || 1);
// Beim Ziehen eines In/Out-Griffs bleibt die Ansicht stehen (viewLock), sonst läuft sie mit dem Playhead
let viewLock = null;
const viewD = () => (viewLock ?? r2d(S.T));
const xOf = (r) => HEAD + (W() - HEAD) / 2 + (r2d(r) - viewD()) * S.pps;
const rOfX = (x) => d2r(viewD() + (x - HEAD - (W() - HEAD) / 2) / S.pps);

function draw() {
  drawPending = false;
  if (!S.proj) return;
  const w = W(), h = cv.height / (window.devicePixelRatio || 1);
  const { lh, y } = laneGeom();
  const FS = S.fs; // Vollbild: Hintergrund durchsichtig, Clips halbtransparent über dem Video
  ctx.clearRect(0, 0, w, h);
  if (!FS) { ctx.fillStyle = '#111214'; ctx.fillRect(0, 0, w, h); }
  const dNow = viewD();
  const selByClip = new Map();
  for (const s of sels()) if (s.kind === 'range') { if (!selByClip.has(s.clipId)) selByClip.set(s.clipId, []); selByClip.get(s.clipId).push(s); }
  const cx = HEAD + (w - HEAD) / 2;
  const dL = dNow - (cx - HEAD) / S.pps, dR = dNow + (w - cx) / S.pps;

  // Lanes
  S.tracks.forEach((t, i) => {
    ctx.fillStyle = FS ? (t.id === S.activeTrack ? 'rgba(255,255,255,0.10)' : 'rgba(255,255,255,0.03)') : (t.id === S.activeTrack ? '#1d2127' : '#16181b');
    ctx.fillRect(HEAD, y(i), w - HEAD, lh - 4);
    if (t.id === S.activeTrack) { ctx.fillStyle = t.color + '26'; ctx.fillRect(HEAD, y(i), w - HEAD, lh - 4); }
  });

  // Clips
  ctx.save(); ctx.beginPath(); ctx.rect(HEAD, 0, w - HEAD, h); ctx.clip();
  for (const c of S.clips) {
    const d0 = r2d(c.s), d1 = r2d(c.s + c.dur);
    if (d1 < dL || d0 > dR) continue;
    const ti = S.tracks.findIndex((t) => t.id === c.track); if (ti < 0) continue;
    const x0 = cx + (d0 - dNow) * S.pps, x1 = cx + (d1 - dNow) * S.pps;
    const yy = y(ti) + 2, hh = lh - 8;
    ctx.save(); ctx.beginPath(); roundRect(x0, yy, Math.max(2, x1 - x0), hh, 5); ctx.clip();
    if (FS) ctx.globalAlpha = 0.55;
    ctx.fillStyle = '#2a2e34'; ctx.fillRect(x0, yy, x1 - x0, hh);
    const img = S.sprites.get(c.id);
    if (img && img.complete && img.naturalWidth) {
      const tw = hh * 16 / 9;
      const sx0 = Math.max(x0, HEAD - tw); const k0 = Math.floor((sx0 - x0) / tw);
      for (let x = x0 + k0 * tw; x < Math.min(x1, w); x += tw) {
        const tMid = ((x + tw / 2) - x0) / S.pps;
        const idx = clamp(Math.floor(tMid / c.spriteStep), 0, c.spriteN - 1);
        ctx.drawImage(img, idx * 160, 0, 160, 90, x, yy, tw, hh);
      }
    }
    ctx.fillStyle = c.missing ? '#000a' : '#0003'; ctx.fillRect(x0, yy, x1 - x0, hh);
    if (S.ver && S.vsegs) drawShots(c, yy, hh, w);
    // Clip hat Auswahl → alles außerhalb ausgrauen (bleibt sichtbar, nur gedämpft)
    const cs = selByClip.get(c.id);
    if (cs) {
      const iv = cs.map((s) => [xOf(c.s + s.inT), xOf(c.s + s.outT)]).sort((a, b) => a[0] - b[0]);
      if (isVersionView()) {
        // Review einer Schnittversion: der kommentierte Bereich wird dunkler, der Rest bleibt normal
        ctx.fillStyle = 'rgba(0,0,0,0.45)';
        for (const [a, b] of iv) ctx.fillRect(a, yy, b - a, hh);
      } else {
        ctx.fillStyle = 'rgba(14,15,17,0.68)';
        let cur = x0;
        for (const [a, b] of iv) { if (a > cur) ctx.fillRect(cur, yy, a - cur, hh); cur = Math.max(cur, b); }
        if (cur < x1) ctx.fillRect(cur, yy, x1 - cur, hh);
      }
    }
    ctx.restore();
    ctx.strokeStyle = trackOf(c.track).color; ctx.lineWidth = 1.5; if (FS) ctx.globalAlpha = 0.7;
    ctx.beginPath(); roundRect(x0 + 0.5, yy + 0.5, Math.max(2, x1 - x0 - 1), hh - 1, 5); ctx.stroke();
    ctx.globalAlpha = 1;
    if (x1 - x0 > 70 && !S.ver) {
      ctx.fillStyle = '#fff'; ctx.font = '600 11px -apple-system, Segoe UI, sans-serif';
      ctx.shadowColor = '#000'; ctx.shadowBlur = 3;
      ctx.fillText(c.name.replace(/_\d{6}_\w+\./, '.').replace(/\.(mov|mp4)$/i, ''), Math.max(x0, HEAD) + 5, yy + 13);
      ctx.shadowBlur = 0;
    }
  }

  drawWellen(w, FS);

  // Fangzonen der aktiven Spur: dezent; die Zone unter dem Abspielkopf deutlich mit „IN“/„OUT“
  {
    const ti = S.ver ? 0 : S.tracks.findIndex((t) => t.id === S.activeTrack);
    if (ti >= 0) {
      const yy = y(ti) + 2, hh = lh - 8, px = xOf(S.T);
      for (const z of fangZonen()) {
        const a = Math.max(z.x0, HEAD), b = Math.min(z.x1, w); if (b <= a) continue;
        const hier = px >= z.x0 && px < z.x1;
        ctx.fillStyle = hier ? 'rgba(242,193,78,0.30)' : 'rgba(242,193,78,0.08)'; ctx.fillRect(a, yy, b - a, hh);
        // Klammer an der Grenze: [ = IN (erstes Bild), ] = OUT (letztes Bild)
        if (z.xg >= HEAD && z.xg <= w) {
          ctx.fillStyle = hier ? '#f2c14e' : 'rgba(242,193,78,0.45)';
          const k = z.art === 'in' ? 1 : -1;
          ctx.fillRect(z.xg - (k < 0 ? 2 : 0), yy, 2, hh); ctx.fillRect(z.art === 'in' ? z.xg : z.xg - 7, yy, 7, 2); ctx.fillRect(z.art === 'in' ? z.xg : z.xg - 7, yy + hh - 2, 7, 2);
        }
        if (hier) {
          ctx.fillStyle = '#f2c14e'; ctx.font = '700 11px -apple-system, Segoe UI, sans-serif';
          const txt = z.art === 'in' ? 'IN ▸' : '◂ OUT', tw = ctx.measureText(txt).width;
          ctx.fillText(txt, z.art === 'in' ? Math.max(HEAD + 2, z.xg - tw - 4) : Math.min(w - tw - 2, z.xg + 4), yy + hh / 2 + 4);
        }
      }
    }
  }

  // Auswahl
  S.selX = null;
  // ✕ rechts oben an der markierten IN/OUT-Auswahl = löschen (Robert 11.11.: ältere Auswahl ließ sich schwer entfernen)
  const selXZeichnen = (s, x0, x1, yy) => {
    const bw = 24, bh = 22, bx = (x1 - x0 >= bw + 34 ? Math.min(x1, w - 4) - bw - 6 : Math.min(x1 + 6, w - bw - 4)), by = yy + 3;
    ctx.fillStyle = '#ff453a'; ctx.beginPath(); roundRect(bx, by, bw, bh, 6); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.font = '700 13px sans-serif'; ctx.fillText('✕', bx + 6, by + 16);
    S.selX = { id: s.id, track: s.track, box: [bx, by, bw, bh] };
  };
  for (const s of sels()) {
    if (s.kind === 'marker') {
      const x = xOf(s.t); if (s.vo || x < HEAD || x > w) continue;
      ctx.strokeStyle = s === S.curSel ? '#f2c14e' : '#ffffffaa'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(x, RULER); ctx.lineTo(x, h); ctx.stroke();
      ctx.fillStyle = ctx.strokeStyle; ctx.beginPath(); ctx.moveTo(x, RULER); ctx.lineTo(x + 10, RULER + 5); ctx.lineTo(x, RULER + 10); ctx.fill();
      continue;
    }
    const c = S.byId.get(s.clipId); if (!c) continue;
    const ti = S.tracks.findIndex((t) => t.id === c.track);
    const x0 = xOf(c.s + s.inT), x1 = xOf(c.s + s.outT);
    if (x1 < HEAD || x0 > w) continue;
    const yy = y(ti) + 2, hh = lh - 8, cur = s === S.curSel;
    if (s.open) {
      // nur In gesetzt: gestrichelt bis Clipende, Out kommt mit dem nächsten langen Drücken
      ctx.fillStyle = '#f2c14e22'; ctx.fillRect(x0, yy, x1 - x0, hh);
      ctx.strokeStyle = '#f2c14e'; ctx.setLineDash([5, 4]); ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(x0, yy + hh - 2); ctx.lineTo(x1, yy + hh - 2); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = '#f2c14e'; ctx.fillRect(x0 - 3, yy, 6, hh);
      ctx.font = '700 11px -apple-system, Segoe UI, sans-serif'; ctx.fillText('IN', x0 + 6, yy + 13);
      if (cur && !S.ver) selXZeichnen(s, x0, x1, yy);
      continue;
    }
    ctx.fillStyle = cur ? '#f2c14e40' : '#f2c14e1c'; ctx.fillRect(x0, yy, x1 - x0, hh);
    ctx.fillStyle = '#f2c14e'; ctx.fillRect(x0, yy + hh - 5, x1 - x0, 5);
    ctx.fillRect(x0 - (cur ? 3 : 1.5), yy, cur ? 6 : 3, hh);
    ctx.fillRect(x1 - (cur ? 3 : 1.5), yy, cur ? 6 : 3, hh);
    if (cur) {
      ctx.save(); ctx.shadowColor = '#f2c14e'; ctx.shadowBlur = 12; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
      ctx.beginPath(); roundRect(x0 - 1, yy - 1, x1 - x0 + 2, hh + 2, 4); ctx.stroke(); ctx.restore();
    }
    if (s.stars || s.notes.length) {
      ctx.fillStyle = '#1a1400'; ctx.font = '700 11px sans-serif';
      ctx.fillText('★'.repeat(s.stars) + (s.notes.length ? ' 🎙' : ''), x0 + 6, yy + hh - 9);
    }
    if (cur && !S.ver) selXZeichnen(s, x0, x1, yy);
  }

  // Cut-Takes: eine Zeile je Aufnahme mit gelben Strichen; gültige Cuts zusätzlich als feine Linie über die Spuren
  {
    const G = laneGeom(); S.xbox = null;
    ctx.fillStyle = FS ? 'rgba(255,255,255,0.05)' : '#141518'; ctx.fillRect(HEAD, G.cy + 1, w - HEAD, COM_H - 3);
    for (const s of sels()) {
      if (s.kind !== 'marker') continue;
      if (s.vo) {   // v5.11: gültige Stücke dort, wo sie im Film liegen; Ungültiges blass an der Aufnahmestelle
        const st = s.notes.length ? stStuecke(s) : []; if (!st.length) ctx.globalAlpha = 0.3;
        for (const o of st.length ? st : [{ a: s.t, b: s.t + s.dauer }]) voBalken(s, xOf(o.a), xOf(o.b), G.cy + 4, COM_H - 9, s === S.curSel, w);
        ctx.globalAlpha = 1; continue;
      }
      const x = xOf(s.t); if (x < HEAD - 20 || x > w + 20) continue;
      const cur = s === S.curSel;
      ctx.fillStyle = cur ? '#f2c14e' : s.cut ? '#ff9f0a' : '#e8e8ec';
      ctx.beginPath(); roundRect(x - 2, G.cy + 4, 18, COM_H - 9, 4); ctx.fill();
      ctx.fillStyle = '#111'; ctx.font = '700 10px sans-serif'; ctx.fillText(s.cut ? '✂' : s.notes.length ? '🎙' : '⚑', x + 1, G.cy + 18);
    }
    if (VO && S.T > VO.t) voBalken(VO, xOf(VO.t), xOf(voEnde ? VO.ende : S.T), G.cy + 4, COM_H - 9, true, w);
    const takes = [...(S.state.takes || [])]; if (CUT.rec) takes.push({ ...CUT.rec, end: S.T, live: true });
    const eff = new Set(effectiveCuts().map((c) => c.take + ':' + c.t));
    takes.forEach((tk, k) => {
      const yy = G.ty(k), x0 = xOf(tk.start), x1 = xOf(tk.end), sel = tk.id === S.selTake;
      ctx.fillStyle = sel ? 'rgba(242,193,78,0.25)' : 'rgba(255,255,255,0.07)'; ctx.fillRect(x0, yy + 1, Math.max(2, x1 - x0), TAKE_H - 3);
      if (tk.live) { ctx.strokeStyle = '#ff453a'; ctx.lineWidth = 2; ctx.strokeRect(x0, yy + 1, Math.max(2, x1 - x0), TAKE_H - 3); }
      if (!tk.live && takeKommentar(tk)) { ctx.fillStyle = '#f2c14e'; ctx.font = '700 11px sans-serif'; ctx.fillText('💬', Math.max(x0, HEAD) + 3, yy + 14); }
      for (const ct of tk.cuts) {
        const x = xOf(ct); const on = tk.live || eff.has(tk.id + ':' + ct);
        ctx.fillStyle = on ? '#f2c14e' : 'rgba(242,193,78,0.28)'; ctx.fillRect(x - 1.25, yy + 2, 2.5, TAKE_H - 5);
        if (on) { ctx.fillStyle = 'rgba(242,193,78,0.5)'; ctx.fillRect(x - 0.75, RULER, 1.5, G.ty(0) - RULER); }
      }
      if (sel) { // ✕ rechts oben im gewählten Take = löschen
        const bx = Math.min(x1, w - 4) - 26, by = yy + 1;
        ctx.fillStyle = '#ff453a'; ctx.beginPath(); roundRect(bx, by, 24, TAKE_H - 3, 5); ctx.fill();
        ctx.fillStyle = '#fff'; ctx.font = '700 13px sans-serif'; ctx.fillText('✕', bx + 6, by + 15);
        S.xbox = { id: tk.id, box: [bx, by, 24, TAKE_H - 3] };
      }
    });
  }

  // Lücken
  for (const g of S.axis.gaps) {
    const x = cx + ((g.d0 + g.d1) / 2 - dNow) * S.pps; if (x < HEAD - 40 || x > w + 40) continue;
    ctx.strokeStyle = '#555'; ctx.setLineDash([3, 3]); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x, RULER); ctx.lineTo(x, h); ctx.stroke(); ctx.setLineDash([]);
    if ((g.d1 - g.d0) * S.pps > 4 || S.pps > 2) {
      ctx.fillStyle = '#8b9098'; ctx.font = '10px sans-serif';
      ctx.fillText('+' + (g.real >= 3600 ? (g.real / 3600).toFixed(1).replace('.', ',') + ' h' : g.real >= 60 ? Math.round(g.real / 60) + ' min' : Math.round(g.real) + ' s'), x + 3, RULER + 10);
    }
  }
  ctx.restore();

  // Lineal
  ctx.fillStyle = FS ? 'rgba(0,0,0,0.35)' : '#1a1c1f'; ctx.fillRect(0, 0, w, RULER);
  const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
  const st = steps.find((s) => s * S.pps >= 90) || 3600;
  ctx.fillStyle = FS ? '#e8e8ec' : '#8b9098'; ctx.strokeStyle = FS ? '#ffffff88' : '#3a3f46'; ctx.font = (FS ? '600 ' : '') + '11px ui-monospace, Menlo, Consolas, monospace';
  for (const sg of S.axis.segs) {
    const sd1 = sg.d0 + sg.r1 - sg.r0; if (sd1 < dL || sg.d0 > dR) continue;
    for (let r = Math.ceil(sg.r0 / st) * st; r <= sg.r1; r += st) {
      const x = cx + (sg.d0 + r - sg.r0 - dNow) * S.pps; if (x < HEAD || x > w) continue;
      ctx.beginPath(); ctx.moveTo(x, RULER - 7); ctx.lineTo(x, RULER); ctx.stroke();
      ctx.fillText(clock(r).slice(0, st >= 60 ? 5 : 8), x + 3, 15);
    }
  }

  // Spurköpfe
  S.tracks.forEach((t, i) => {
    ctx.fillStyle = FS ? (t.id === S.activeTrack ? 'rgba(0,0,0,0.55)' : 'rgba(0,0,0,0.35)') : (t.id === S.activeTrack ? '#23262a' : '#1a1c1f');
    ctx.fillRect(0, y(i), HEAD - 4, lh - 4);
    ctx.fillStyle = t.color; ctx.fillRect(0, y(i), t.id === S.activeTrack ? 7 : 4, lh - 4);
    ctx.fillStyle = t.id === S.activeTrack ? '#fff' : '#b8bcc2'; ctx.font = '600 12px -apple-system, Segoe UI, sans-serif';
    wrapText(t.label, 10, y(i) + 16, HEAD - 16, 14);
    const off = S.state.offsets[t.id] || 0;
    if (off) { ctx.fillStyle = '#f2c14e'; ctx.font = '10px sans-serif'; ctx.fillText((off > 0 ? '+' : '') + off.toFixed(1) + ' s', 10, y(i) + lh - 10); }
  });
  { const G = laneGeom(), WV = wellen();
    if (G.wh && WV) {
      ctx.fillStyle = FS ? 'rgba(0,0,0,0.45)' : '#1a1c1f'; ctx.fillRect(0, G.wy + 1, HEAD - 4, G.wh - 6);
      ctx.fillStyle = '#5ed6a0'; ctx.fillRect(0, G.wy + 1, 4, G.wh - 6);
      ctx.fillStyle = '#e8e8ec'; ctx.font = '600 12px -apple-system, Segoe UI, sans-serif';
      ctx.fillText(WV.quelle === 'mix' ? '♪ Ton' : '♪ Musik', 10, G.wy + 16);
      if (G.wh >= 34) { ctx.fillStyle = '#8b9098'; ctx.font = '600 15px sans-serif'; ctx.fillText('⇕', HEAD - 24, G.wy + G.wh - 10); }
    }
  }
  if (!FS) { ctx.fillStyle = '#1a1c1f'; ctx.fillRect(0, 0, HEAD - 4, RULER); }
  ctx.fillStyle = '#8b9098'; ctx.font = '10px sans-serif'; ctx.fillText('Spuren', 10, 16);
  { const G = laneGeom(); const n = (S.state.takes || []).length + (CUT.rec ? 1 : 0);
    for (let k = 0; k < n; k++) {
      const live = CUT.rec && k === n - 1;
      ctx.fillStyle = FS ? 'rgba(0,0,0,0.45)' : '#1a1c1f'; ctx.fillRect(0, G.ty(k) + 1, HEAD - 4, TAKE_H - 3);
      ctx.fillStyle = live ? '#ff453a' : '#f2c14e'; ctx.font = '600 11px -apple-system, Segoe UI, sans-serif';
      const tk = (S.state.takes || [])[k];
      ctx.fillText(live ? '● Aufnahme' : (tk && tk.single ? '✂ Einzel-Cuts' : `✂ Take ${k + 1}`), 8, G.ty(k) + 16);
    }
    ctx.fillStyle = FS ? 'rgba(0,0,0,0.45)' : '#1a1c1f'; ctx.fillRect(0, G.cy + 1, HEAD - 4, COM_H - 3);
    ctx.fillStyle = '#e8e8ec'; ctx.font = '600 11px -apple-system, Segoe UI, sans-serif'; ctx.fillText('💬 Kommentar', 8, G.cy + 18);
  }

  // Playhead
  const px = cx + (r2d(S.T) - dNow) * S.pps;
  ctx.strokeStyle = '#e5484d'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, h); ctx.stroke();
  ctx.fillStyle = '#e5484d'; ctx.beginPath(); ctx.moveTo(px - 6, 0); ctx.lineTo(px + 6, 0); ctx.lineTo(px, 8); ctx.fill();
}
// Edit-Tab: Shots der Version auf der Spur – änderbare hell, gesperrte schraffiert (bleiben kommentierbar)
function drawShots(c, yy, hh, w) {
  const UZ = typeof UMW !== 'undefined' && UMW ? (umWahlUpdate(), umWahlZiel()) : null;
  for (const sg of S.vsegs) {
    const a = xOf(c.s + sg.a), b = xOf(c.s + sg.b);
    if (b < HEAD || a > w) continue;
    const sh = sg.shot;
    if (sh.editierbar) { ctx.fillStyle = 'rgba(76,154,255,0.22)'; ctx.fillRect(a, yy, b - a, hh); }
    else {
      ctx.save(); ctx.beginPath(); ctx.rect(a, yy, b - a, hh); ctx.clip();
      ctx.strokeStyle = 'rgba(255,255,255,0.07)'; ctx.lineWidth = 1;
      for (let x = a - hh; x < b; x += 8) { ctx.beginPath(); ctx.moveTo(x, yy + hh); ctx.lineTo(x + hh, yy); ctx.stroke(); }
      ctx.restore();
    }
    const bw = (S.state.bewertungen || {})[sh.id];
    if (bw) {
      ctx.fillStyle = bw.wert === 'rot' ? 'rgba(255,69,58,0.38)' : 'rgba(242,193,78,0.16)'; ctx.fillRect(a, yy, b - a, hh);
      ctx.fillStyle = RATE_COL[bw.wert]; ctx.fillRect(a, yy + hh - 5, b - a, 5);
      if (b - a > 26) { ctx.font = '700 11px sans-serif'; ctx.fillText(bw.wert === 'rot' ? '✕' : '★'.repeat(bw.wert), Math.max(a, HEAD) + 5, yy + hh - 9); }
    }
    ctx.fillStyle = '#0b0b0d'; ctx.fillRect(a - 1, yy, 2, hh);
    const az = effZiel(sh);
    if (az) {
      ctx.strokeStyle = '#f2c14e'; ctx.lineWidth = 2; ctx.strokeRect(a + 1, yy + 1, b - a - 2, hh - 2);
      if (b - a > 40) { ctx.fillStyle = '#f2c14e'; ctx.font = '700 11px sans-serif'; ctx.fillText('✎ ' + deltaTxt(sh, az.src_in), Math.max(a, HEAD) + 5, yy + hh / 2 + 4); }
    }
    if (typeof UMW !== 'undefined' && UMW) {   // v5.4 Platz-Wahl: Quelle gestrichelt, Ziel grün
      if (sh.id === UMW.shId) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 3; ctx.setLineDash([6, 4]); ctx.strokeRect(a + 1.5, yy + 1.5, b - a - 3, hh - 3); ctx.setLineDash([]); }
      else if (UZ && UZ.id === sh.id) { ctx.fillStyle = 'rgba(48,209,88,0.32)'; ctx.fillRect(a, yy, b - a, hh); ctx.strokeStyle = '#30d158'; ctx.lineWidth = 3; ctx.strokeRect(a + 1.5, yy + 1.5, b - a - 3, hh - 3); }
    }
    if (b - a > 34) {
      ctx.save(); ctx.beginPath(); ctx.rect(a + 2, yy, b - a - 4, hh); ctx.clip();
      ctx.fillStyle = sh.editierbar ? '#fff' : '#9a9ea6'; ctx.font = '600 11px -apple-system, Segoe UI, sans-serif';
      ctx.fillText(`${sh.nr}`, Math.max(a, HEAD) + 5, yy + 13);
      if (b - a > 70) { ctx.font = '11px -apple-system, Segoe UI, sans-serif'; ctx.fillText(shotName(sh), Math.max(a, HEAD) + 5, yy + 27); }
      ctx.restore();
    }
  }
}
const shotName = (sh) => String(sh.name || sh.clip || '').replace(/_\d{6}_\w+$/, '').replace(/\.(mov|mp4|mxf)$/i, '');
function roundRect(x, y, w, h, r) {
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function wrapText(t, x, y, maxW, lh) {
  const words = t.split(' '); let line = '';
  for (const wd of words) {
    const test = line ? line + ' ' + wd : wd;
    if (ctx.measureText(test).width > maxW && line) { ctx.fillText(line, x, y); line = wd; y += lh; } else line = test;
  }
  ctx.fillText(line, x, y);
}

/* ---------- Gesten ---------- */
const ptrs = new Map();
let g = null; // aktuelle Geste
function hit(x, y) {
  const G = laneGeom();
  if (y >= G.cy && y < G.cy + COM_H) {
    if (x < HEAD) return { type: 'comment' };
    const m = sels().filter((s) => s.kind === 'marker' && !s.vo).map((s) => ({ s, d: Math.abs(xOf(s.t) + 7 - x) })).sort((a, b) => a.d - b.d)[0];
    const voBei = (s, o) => x >= xOf(o.a) - 6 && x <= Math.max(xOf(o.b), xOf(o.a) + 12) + 6;
    const vo = voListe().reverse().find((s) => stStuecke(s).some((o) => voBei(s, o))) || voListe().reverse().find((s) => !stStuecke(s).length && voBei(s, { a: s.t, b: s.t + s.dauer }));
    return m && m.d < 18 ? { type: 'comment', marker: m.s } : vo ? { type: 'comment', marker: vo } : { type: 'comment' };
  }
  if (G.nt && y >= G.ty(0)) {
    const tk = (S.state.takes || [])[Math.floor((y - G.ty(0)) / TAKE_H)];
    if (!tk) return { type: 'empty' };
    if (S.xbox && S.xbox.id === tk.id) { const [bx, , bw] = S.xbox.box; if (x >= bx - 8 && x <= bx + bw + 8) return { type: 'takex', take: tk }; }
    return { type: 'take', take: tk };
  }
  const { lh, y: ly } = G;
  if (G.wh && y >= G.wy && y < G.cy) {
    if (x < HEAD) return { type: 'wellenkopf', h0: G.wh, max: G.whMax };       // ziehen = Höhe, antippen = groß/klein
    return hit(x, ly(0) + lh / 2);                                              // Musik-Wellenform wirkt wie die Version
  }
  const ti = Math.floor((y - RULER - 4) / lh);
  const track = S.tracks[ti];
  if (x < HEAD) return { type: 'head', track };
  if (!track) return { type: 'empty' };
  if (S.selX && S.selX.track === track.id) {   // ✕ der markierten Auswahl geht vor den Griffen
    const [bx, by, bw, bh] = S.selX.box, s = sels().find((q) => q.id === S.selX.id);
    if (s && x >= bx - 8 && x <= bx + bw + 8 && y >= by - 8 && y <= by + bh + 8) return { type: 'selx', s, track };
  }
  // Griffe der Auswahl (aktuelle zuerst)
  const cand = [...sels()].filter((s) => s.kind === 'range' && s.track === track.id).sort((a) => (a === S.curSel ? -1 : 1));
  for (const s of cand) {
    const c = S.byId.get(s.clipId);
    const xi = xOf(c.s + s.inT), xo = xOf(c.s + s.outT);
    if (Math.abs(x - xi) < 18) return { type: 'handle', s, which: 'in', track };
    if (Math.abs(x - xo) < 18) return { type: 'handle', s, which: 'out', track };
  }
  for (const s of cand) {
    const c = S.byId.get(s.clipId);
    if (x > xOf(c.s + s.inT) && x < xOf(c.s + s.outT)) return { type: 'sel', s, track };
  }
  return { type: 'lane', track };
}
cv.addEventListener('pointerdown', (e) => {
  if (VO) { voStopp(); return; }   // Tipp beendet nur das Voice-over, startet nichts Neues
  try { cv.setPointerCapture(e.pointerId); } catch { /* synthetische Events */ }
  const r = cv.getBoundingClientRect();
  ptrs.set(e.pointerId, { x: e.clientX - r.left, y: e.clientY - r.top });
  if (ptrs.size === 2) {
    if (g) clearTimeout(g.lp);
    viewLock = null; $('loupe').classList.add('hidden');
    const [a, b] = [...ptrs.values()];
    g = { type: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y), pps0: S.pps };
    return;
  }
  const p = ptrs.get(e.pointerId);
  const h = hit(p.x, p.y);
  g = { ...h, x0: p.x, y0: p.y, lastX: p.x, moved: false, t0: performance.now(), fine: false, dT: r2d(S.T) };
  if (h.type !== 'wellenkopf') stopPlay();
  if (h.type === 'lane' || h.type === 'sel' || h.type === 'empty') g.lp = setTimeout(longPressMark, MARK_LONGPRESS_MS);
  if (h.type === 'handle') {
    viewLock = r2d(S.T);
    S.curSel = h.s; S.activeTrack = h.s.track; renderSide(); requestDraw();
    g.lp = setTimeout(() => startFine(), LONGPRESS_MS);
    const c = S.byId.get(h.s.clipId);
    g.base = h.which === 'in' ? h.s.inT : h.s.outT;
    g.clip = c;
  }
});
function longPressMark() {
  if (!g || g.moved || ptrs.size !== 1 || !['lane', 'sel', 'empty'].includes(g.type)) return;
  g.lpDone = true;
  markAtPlayhead();
}
// In bzw. Out am Abspielzeiger: erstes langes Drücken = In, zweites = Out (Timeline oder Video)
function markAtPlayhead() {
  stopPlay();
  // Langes Drücken in einer Fangzone: OUT-Hälfte = OUT am letzten Bild, IN-Hälfte = IN am ersten Bild
  const fz = fangAm();
  if (fz && fz.art === 'out') { markOut(); if (navigator.vibrate) navigator.vibrate(15); return; }
  if (fz && fz.art === 'in') { markIn(); if (navigator.vibrate) navigator.vibrate(15); return; }
  const c = clipAt(S.activeTrack, S.T) || shownClip();
  if (!c) { toast('Am Abspielzeiger ist kein Clip'); return; }
  S.activeTrack = c.track;
  const t = snap(S.T - c.s, c);
  const open = sels().find((s) => s.kind === 'range' && s.open && s.clipId === c.id);
  if (open) {
    let a = Math.min(open.inT, t), b = Math.max(open.inT, t) + 1 / c.fps; // Out schließt das Bild ein
    open.inT = a; open.outT = Math.min(b, c.dur); open.open = false; S.curSel = open;
    flash('OUT gesetzt'); log('lang-out', { clip: c.id, in: a, out: open.outT });
  } else {
    newOpenSel(c, t);
    flash('IN gesetzt – nochmal lange drücken für OUT'); log('lang-in', { clip: c.id, pos: t });
  }
  if (navigator.vibrate) navigator.vibrate(15);
  showFrame(true); changed();
}
function flash(msg) {
  const L = $('loupe'); L.textContent = msg; L.classList.remove('hidden');
  clearTimeout(flash._t); flash._t = setTimeout(() => L.classList.add('hidden'), 1300);
}
function startFine() {
  if (!g || g.type !== 'handle') return;
  g.fine = true; g.fineX = g.lastX; g.base = g.which === 'in' ? g.s.inT : g.s.outT;
  showHandleFrame(); updateLoupe();
}
cv.addEventListener('pointermove', (e) => {
  if (!ptrs.has(e.pointerId) || !g) return;
  const r = cv.getBoundingClientRect();
  const p = { x: e.clientX - r.left, y: e.clientY - r.top };
  ptrs.set(e.pointerId, p);
  if (g.type === 'pinch' && ptrs.size === 2) {
    const [a, b] = [...ptrs.values()];
    S.pps = clamp(g.pps0 * Math.hypot(a.x - b.x, a.y - b.y) / g.d0, 0.3, 600);
    requestDraw(); return;
  }
  if (g.type === 'wellenkopf') {
    if (Math.abs(p.y - g.y0) > 4) g.moved = true;
    waveH = clamp(g.h0 + (p.y - g.y0), WAVE_H, g.max); requestDraw(); return;
  }
  if (g.lpDone) return;
  const dx = p.x - g.x0;
  if (Math.abs(dx) > 6 || Math.abs(p.y - g.y0) > 6) { if (!g.moved && g.lp && !g.fine) clearTimeout(g.lp); g.moved = true; }
  g.lastX = p.x;
  if (g.type === 'handle') {
    const c = g.clip, s = g.s;
    let t = g.fine ? g.base + Math.round((p.x - g.fineX) / FINE_PX_PER_FRAME) / c.fps
      : (rOfX(p.x) - c.s);
    t = snap(t, c);
    if (g.which === 'in') s.inT = clamp(t, 0, s.outT - 1 / c.fps); else s.outT = clamp(t, s.inT + 1 / c.fps, c.dur);
    showHandleFrame(); if (g.fine) updateLoupe();
    requestDraw(); return;
  }
  if (g.type === 'lane' || g.type === 'sel' || g.type === 'empty' || g.type === 'head' || g.type === 'take' || g.type === 'takex' || g.type === 'selx' || g.type === 'comment') {
    if (!g.moved) return;
    S.T = d2r(clamp(g.dT - dx / S.pps, -1, S.axis.total + 1));
    showFrame(false); requestDraw();
  }
});
function showHandleFrame() {
  const s = g.s, c = g.clip;
  S.T = c.s + (g.which === 'in' ? s.inT : Math.max(s.inT, s.outT - 1 / c.fps));
  showFrame(true);
}
function updateLoupe() {
  const s = g.s, c = g.clip; const t = g.which === 'in' ? s.inT : s.outT;
  const L = $('loupe'); L.classList.remove('hidden');
  L.textContent = `${g.which.toUpperCase()} · ${clock(c.s + t, c.fps)} · Bild ${Math.round(t * c.fps)} · ziehen = ±1 Bild`;
}
function endPointer(e) {
  if (!ptrs.has(e.pointerId)) return;
  ptrs.delete(e.pointerId);
  if (!g) return;
  if (g.type === 'pinch') { if (ptrs.size === 0) { g = null; save(); } return; }
  if (g.type === 'wellenkopf') {
    if (!g.moved) waveH = g.h0 > WAVE_H + 20 ? WAVE_H : g.max;                   // antippen: ganz groß ↔ klein
    try { localStorage.setItem('fp-wellen-h', String(Math.round(waveH))); } catch { /* privat */ }
    log('wellen-hoehe', { h: Math.round(waveH) }); g = null; requestDraw(); return;
  }
  clearTimeout(g.lp);
  if (!g.lpDone) $('loupe').classList.add('hidden');
  viewLock = null;
  if (g.lpDone) { g = null; requestDraw(); return; }
  if (!g.moved && !g.fine && g.type === 'comment') {
    if (g.marker) { S.curSel = g.marker; S.selTake = g.marker.take || null; log('kommentar-gewaehlt', { id: g.marker.id }); renderSide(); }
    else if (S.ver && shotNow()) { S.curSel = null; log('kommentar-szene', { pos: +S.T.toFixed(3) }); toggleRec('szene'); }
    else { S.curSel = addMarker(); log('kommentar-neu', { pos: +S.T.toFixed(3) }); toggleRec(); }
    g = null; requestDraw(); return;
  }
  if (!g.moved && !g.fine && g.type === 'selx') {
    log('knopf', { act: 'auswahl-x' }); deleteSel(g.s); toast('IN/OUT gelöscht · ↶ Rückgängig holt sie zurück', 2200);
    g = null; requestDraw(); return;
  }
  if (!g.moved && !g.fine && (g.type === 'take' || g.type === 'takex')) {
    if (g.type === 'takex') deleteTake(g.take.id);
    else {
      S.selTake = S.selTake === g.take.id ? null : g.take.id; log('take-gewaehlt', { id: S.selTake });
      const m = S.selTake && takeKommentar(g.take);
      if (m) S.curSel = m; else if (S.curSel && S.curSel.take) S.curSel = null;
      if (S.selTake && !m) toast('Take gewählt · 🎙 = Sprachkommentar · 💬 = Text · ✕ = löschen', 2500);
      renderSide();
    }
    g = null; requestDraw(); return;
  }
  if (!g.moved && !g.fine) {
    if (g.type === 'head' && g.track && !isVersionView()) offsetDialog(g.track);
    else if (g.type === 'sel' || g.type === 'handle') { S.curSel = g.s; S.activeTrack = g.track.id; S.selTake = null; }
    else if (g.type === 'lane') {
      S.activeTrack = g.track.id; S.selTake = null;
      // Tippen auf einen Clip: Playhead dorthin
      const r = rOfX(g.x0); const c = clipAt(g.track.id, r);
      if (c) S.T = r;
      if (S.curSel && S.curSel.kind === 'range' && S.curSel.track !== g.track.id) S.curSel = null; // Notizziel nicht auf fremder Spur lassen
      if (S.ver) S.curSel = null; // Edit-Tab: Tipp auf eine Szene zeigt deren Karte (F11)
      log('spur', { track: g.track.id, clip: c && c.id });
    }
    showFrame(true); renderSide();
  } else if (g.type === 'handle') { changed(); }
  else save();
  g = null; requestDraw();
}
cv.addEventListener('pointerup', endPointer);
cv.addEventListener('pointercancel', (e) => {
  ptrs.delete(e.pointerId);
  if (g) { clearTimeout(g.lp); log('geste-abgebrochen', { typ: g.type }); }
  viewLock = null; $('loupe').classList.add('hidden'); g = null; requestDraw();
});
cv.addEventListener('wheel', (e) => {
  e.preventDefault(); stopPlay();
  if (e.ctrlKey || e.metaKey) { S.pps = clamp(S.pps * Math.exp(-e.deltaY / 300), 0.3, 600); }
  else { const d = (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY); S.T = d2r(clamp(r2d(S.T) + d / S.pps, -1, S.axis.total + 1)); showFrame(false); }
  requestDraw(); save();
}, { passive: false });

/* ---------- Spur-Versatz ---------- */
function offsetDialog(track) {
  const show = () => {
    const off = S.state.offsets[track.id] || 0;
    modal(`<h2>${esc(track.label)} verschieben</h2>
      <p class="hint">Falls die Uhr dieser Kamera falsch ging: Spur so verschieben, dass gleichzeitige Momente übereinander liegen. Die Auswahl wandert mit.</p>
      <p style="font:700 22px ui-monospace,Menlo,monospace;text-align:center">${off > 0 ? '+' : ''}${off.toFixed(2)} s</p>
      <div class="row" style="justify-content:center">${[-60, -10, -1, -0.1, -0.02, 0.02, 0.1, 1, 10, 60].map((v) => `<button data-v="${v}">${v > 0 ? '+' : ''}${String(v).replace('.', ',')}</button>`).join('')}</div>
      <div class="row"><button data-v="reset">Zurücksetzen</button><button id="mOk" class="primary">Fertig</button></div>`, (b) => {
      b.querySelectorAll('button[data-v]').forEach((x) => x.onclick = () => {
        S.state.offsets[track.id] = x.dataset.v === 'reset' ? 0 : Math.round(((S.state.offsets[track.id] || 0) + +x.dataset.v) * 100) / 100;
        applyOffsets(); showFrame(true); changed(); show();
      });
      b.querySelector('#mOk').onclick = closeModal;
    });
  };
  S.activeTrack = track.id; show();
}

/* ---------- Export / Laden ---------- */
const blobToB64 = (b) => new Promise((res) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.readAsDataURL(b); });
/* Stand-Export „bt-stand“ (Vertrag 4): konsistenter Snapshot des ganzen Projekts mit stand_id/revision.
 * Shortlist-Kontext oben (wie v3 – import_auswahl.py liest das weiter), je Version ein Eintrag in `versionen`.
 * Was fehlt (Audio einer Notiz, Video einer Version, Footage), steht in `probleme` und wird beim Speichern angezeigt.
 * Der ganze Zustand wird VOR dem ersten await kopiert; danach kommen nur noch die Audio-Daten dazu (F04). */
// Zeitabbildung Export ↔ Import, immer paarweise (F09): Versionen/Videos relativ zum Videobeginn, Footage-Takes relativ
// zum Tagesbeginn des ersten Clips (nicht modulo 24 h – über Mitternacht bleibt der Tag erhalten)
const dayBase = (s0) => s0 - (((s0 % 86400) + 86400) % 86400);
const footView = (foot, legacy) => (!foot.length ? { clips: [], isVersion: false, base: 0, fps: 25 } // Kunden-Projekt ohne Footage
  : { clips: foot, isVersion: legacy, base: legacy ? foot[0].s0 : dayBase(foot[0].s0), fps: legacy ? foot[0].fps : 25 });
async function exportCtx(ctx, view, probleme, wo) {
  const byId = new Map(view.clips.map((c) => [c.id, c]));
  const at = (s) => (s.kind === 'marker' ? s.t : (byId.get(s.clipId) ? byId.get(s.clipId).s + s.inT : 0));
  const list = [...ctx.selections].sort((a, b) => at(a) - at(b));
  const tkClock = (x) => (view.isVersion ? clock(+(x - view.base).toFixed(3), view.fps) : clock(x));
  const takeFeld = (id) => { const tk = (ctx.takes || []).find((x) => x.id === id); return { take: id, take_clock: tk ? `${tkClock(tk.start)}–${tkClock(tk.end)}` : null, take_cuts: tk ? tk.cuts.length : 0 }; };
  const rel = (x) => +(x - view.base).toFixed(3);
  const selections = []; let missingAudio = 0;
  for (const s of list) {
    const notes = [];
    for (const n of s.notes) {
      const b = await DB.get('notes', n.id);
      if (b) notes.push({ id: n.id, mime: n.mime, dur: n.dur, ...anhFelder(n), created: new Date(n.created).toISOString(), data: await blobToB64(b) });
      else missingAudio++;
    }
    const base = { id: s.id, kind: s.kind, stars: s.stars, text: s.text, created: new Date(s.created).toISOString(), notes, ...(s.shot ? { shot: s.shot } : {}), ...(s.cut ? { cut: true } : {}), ...(s.vo ? { vo: true, dauer: s.dauer, ...(s.passagen ? { passagen: s.passagen } : {}), ...(s.versatz ? { versatz: s.versatz } : {}) } : {}), ...(s.passage ? { passage: s.passage, passage_rev: s.passage_rev, ...(s.gesendet ? { gesendet: true } : {}) } : {}), ...(s.take ? takeFeld(s.take) : {}), ...(s.tempo ? { tempo: s.tempo, tempo_info: s.tempoInfo || null } : {}) };
    if (s.kind === 'marker') {
      selections.push(view.isVersion ? { ...base, t: rel(s.t), frame: Math.round(rel(s.t) * view.fps), clock: clock(rel(s.t), view.fps) }
        : { ...base, clock: clock(s.t), t: s.t });
      continue;
    }
    const c = byId.get(s.clipId);
    if (!c) { probleme.push(`${wo}: Auswahl zu unbekanntem Clip ${s.clipId} ausgelassen`); continue; }
    const t0 = view.isVersion ? c.s - view.base : c.s; // Version: Uhr ab Videobeginn
    selections.push({
      ...base, track: s.track, clip: view.isVersion ? 'version' : c.id, name: c.name, original: c.original, fps: c.fps,
      in: +s.inT.toFixed(4), out: +s.outT.toFixed(4),
      inFrame: Math.round(s.inT * c.fps), outFrame: Math.round(s.outT * c.fps), open: !!s.open,
      clockIn: clock(t0 + s.inT, c.fps), clockOut: clock(t0 + s.outT, c.fps),
    });
  }
  if (missingAudio) probleme.push(`${wo}: ${missingAudio} Sprachnotiz(en) ohne Audio auf diesem Gerät`);
  const takes = (ctx.takes || []).map((tk) => ({ id: tk.id, single: !!tk.single, start: rel(tk.start), end: rel(tk.end), created: new Date(tk.created).toISOString(), cuts: tk.cuts.map(rel), cutCreated: tk.cutCreated || null }));
  const cuts = effectiveCuts(ctx.takes).map((c) => ({ t: rel(c.t), frame: Math.round(rel(c.t) * view.fps), tc: clock(rel(c.t), view.fps), take: c.take }));
  return { offsets: ctx.offsets || {}, selections, takes, cuts };
}
// Shot-Bewertungen lesbar + maschinenlesbar (Shot-Instanz, Clip, Sequenzbilder [in, out))
function shotRatings(v) {
  const shots = new Map(v.manifest.shots.map((s) => [s.id, s]));
  return Object.entries(v.ctx.bewertungen || {}).map(([id, b]) => {
    const sh = shots.get(id) || {};
    return { shot: id, nr: sh.nr, clip: sh.clip, name: sh.name, v_in: sh.v_in, v_out: sh.v_out, wert: b.wert, t: new Date(b.t).toISOString() };
  }).sort((a, b) => (a.v_in || 0) - (b.v_in || 0));
}
async function buildExport() {
  if (S.state) { S.state.activeTrack = S.activeTrack; S.state.T = S.T; S.state.pps = S.pps; }
  // Snapshot: alles, was exportiert wird, jetzt kopieren – Bedienung und Aufnahmen danach ändern ihn nicht mehr
  const proj = S.proj, meta = proj.meta, probleme = [];
  S.ps.revision = (S.ps.revision || 0) + 1;
  const ps = JSON.parse(JSON.stringify(S.ps));
  const foot = S.footClips.map((c) => ({ ...c }));
  // Version: Position in Sekunden ab Versionsbeginn (intern liegt sie um VBASE, Feedback V26 B4)
  const view = { tab: ps.tab, version_id: S.ver ? S.ver.version_id : null, T: S.ver ? Math.round((S.T - VBASE) * 1000) / 1000 : S.T, activeTrack: S.activeTrack, pps: S.pps };
  save();
  const out = {
    format: 'bt-stand', contract: 4, stand_id: 's-' + uid(), revision: ps.revision,
    project_id: await projPid(proj), project: meta.name, projectCreated: meta.created,
    exported: new Date().toISOString(), device: navigator.userAgent, kind: meta.kind || 'footage',
    tracks: meta.tracks,
  };
  const legacy = meta.kind === 'version'; // „Schnittversion prüfen“: ein Video ohne Manifest
  Object.assign(out, await exportCtx(ps.shortlist, footView(foot, legacy), probleme, legacy ? 'Video' : 'Shortlist'));
  if (legacy && foot[0]) { out.dauer = foot[0].dur; out.voiceover = voExport(ps.shortlist, foot[0].s0, foot[0].dur); }
  if (proj.missing) probleme.push(`Footage: ${proj.missing} Dateien fehlen auf diesem Gerät (Auswahl bleibt erhalten)`);
  out.versionen = [];
  for (const v of ps.versions) {
    const vv = { clips: [versionClip(v)], isVersion: true, base: VBASE, fps: v.manifest.fps };
    const x = await exportCtx(v.ctx, vv, probleme, verLabel(v));
    if (!(await DB.keys('files')).includes(v.file)) probleme.push(`${verLabel(v)}: Video fehlt auf diesem Gerät (Kommentare sind trotzdem gesichert)`);
    out.versionen.push({ version_id: v.version_id, export_id: v.export_id, sequenz: v.manifest.sequenz, datei: v.datei, fps: v.manifest.fps,
      timeline_fingerprint: v.manifest.timeline_fingerprint, importiert: new Date(v.imported).toISOString(),
      ereignisse: v.ctx.ereignisse || [], auftraege: BTV.auftraege(v.manifest, v.ctx.ereignisse || []),
      dauer: v.dur, voiceover: voExport(v.ctx, VBASE, v.dur), sprechtext: stExport(v.ctx), kommentare: x.selections, takes: x.takes, cuts: x.cuts, bewertungen: shotRatings(v) });
  }
  // Stände zu Versionen, die auf diesem Gerät (noch) nicht importiert sind, unverändert mitgeben – nichts geht verloren
  for (const w of Object.values(ps.wartend || {})) { out.versionen.push(w); probleme.push(`${w.sequenz || w.version_id}: nur Stand, Version auf diesem Gerät nicht importiert`); }
  // Projektnotizen (v4.9i): allgemeine Sprachnotizen zum ganzen Projekt, ohne Clip/Zeit
  out.projekt_notizen = [];
  for (const n of ps.projektNotizen || []) {
    const b = await DB.get('notes', n.id).catch(() => null);
    if (b) out.projekt_notizen.push({ id: n.id, mime: n.mime, dur: n.dur, created: new Date(n.created).toISOString(), data: await blobToB64(b) });
    else probleme.push('Projektnotiz ohne Audio auf diesem Gerät');
  }
  out.probleme = probleme;
  out.view = view; out.app = APP_VERSION;
  if (probleme.length) log('export-probleme', { n: probleme.length, erste: probleme[0] });
  return out;
}
/* Speichern = Datei mit dem ganzen Arbeitsstand (Auswahl, Marker, Notizen, Versatz, Position).
 * Öffnen lädt sie wieder – auf jedem Gerät, auf dem das Projekt importiert ist, auch ohne Internet. */
const saveName = (proj = S.proj) => proj.meta.name.replace(/[^\w-]+/g, '_') + '_Stand.json';
function markSaved(saved) {
  S.dirty = !saved;
  $('btnSave').textContent = saved ? 'Speichern' : 'Speichern •';
  if (!saved && $('btnSend').textContent === 'Gesendet ✓') $('btnSend').textContent = 'Senden';
}
async function saveFile() {
  if (rec || recStarting) { toast('Erst die Sprachnotiz beenden'); return; }
  stopPlay();
  const rev = S.rev, proj = S.proj;
  log('speichern-start', { eintraege: sels().length });
  const data = await buildExport();
  // Log nur mit Einträgen DIESES Projekts (F03)
  data.log = LOG.filter((e) => e.p === proj.id).slice(-1500).map(logLine);
  const nR = data.selections.filter((s) => s.kind === 'range').length;
  const nN = data.selections.reduce((a, s) => a + s.notes.length, 0)
    + data.versionen.reduce((a, v) => a + (v.kommentare || []).reduce((b, s) => b + (s.notes || []).length, 0), 0);
  const nK = data.versionen.reduce((a, v) => a + (v.kommentare || []).length, 0);
  const nB = data.versionen.reduce((a, v) => a + (v.bewertungen || []).length, 0);
  const summary = `${nR} Clips, ${data.selections.length - nR} Marker` + (data.versionen.length ? `, ${data.versionen.length} Version${data.versionen.length > 1 ? 'en' : ''} mit ${nK} Kommentaren und ${nB} Bewertungen` : '') + `, ${nN} Sprachnotizen`;
  const probHtml = data.probleme.length ? `<div class="problems"><b>${data.probleme.length} Hinweis${data.probleme.length > 1 ? 'e' : ''}:</b><ul>${data.probleme.map((p) => `<li>${esc(p)}</li>`).join('')}</ul></div>` : '';
  const done = (wo) => {
    if (!data.probleme.length) { toast(`Gespeichert: ${wo} (${summary})`, 3500); return; }
    modal(`<h2>Gespeichert – mit Hinweisen</h2><p>${esc(wo)}<br>${summary}.</p>${probHtml}<div class="row"><span class="grow"></span><button class="primary" onclick="closeModal()">OK</button></div>`);
  };
  const dir = await projectDir(true, proj);
  if (dir) {
    try {
      await writeStand(dir, data, proj);
      if (S.rev === rev) markSaved(true);
      log('speichern-ordner', { datei: saveName(proj), stand: data.stand_id });
      done(`${dir.name}/${saveName(proj)}`); return;
    } catch (e) { log('speichern-ordner-fehler', { msg: e.message }); }
  }
  const name = saveName(proj);
  const file = new File([JSON.stringify(data, null, 1)], name, { type: 'application/json' });
  const download = () => {
    const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    if (S.rev === rev) markSaved(true);
    log('speichern-datei', { name, aktuell: S.rev === rev, stand: data.stand_id });
  };
  const touch = matchMedia('(pointer: coarse)').matches;
  const canShare = navigator.canShare && navigator.canShare({ files: [file] });
  if (!touch || !canShare) { download(); done(`${name} im Download-Ordner`); return; }
  // iPad: Teilen braucht einen frischen Fingertipp → kurzer Dialog
  modal(`<h2>Speichern</h2><p>${summary}.</p>${probHtml}
    <p class="hint">„Teilen“ → „In Dateien sichern“ → in den OneDrive-Projektordner <b>${esc(S.proj.meta.name || '')}</b> (nicht in „Versionen“). Mit „Öffnen“ machst du später genau hier weiter – auch auf einem anderen Gerät.</p>
    <div class="row"><button id="mClose">Abbrechen</button><button id="mDl">Herunterladen</button><button id="mShare" class="primary">Teilen</button></div>`, (b) => {
    b.querySelector('#mClose').onclick = closeModal;
    b.querySelector('#mDl').onclick = () => { download(); closeModal(); };
    b.querySelector('#mShare').onclick = () => navigator.share({ files: [file] })   // ohne title: iOS legt sonst eine Text.txt daneben (V26, B3)
      .then(() => { if (S.rev === rev) markSaved(true); log('speichern-geteilt', { name, stand: data.stand_id }); closeModal(); toast('An „Teilen“ übergeben'); }).catch((e) => log('teilen-abgebrochen', { name: e.name }));
  });
}
async function readSaveFile(f) {
  let d; try { d = JSON.parse(await f.text()); } catch { toast('Datei nicht lesbar'); return null; }
  if (d.format !== 'bt-sichtung-auswahl' && d.format !== 'bt-stand') { toast('Keine Framepoint-Speicherdatei'); return null; }
  if (d.format === 'bt-stand' && d.contract !== 4) { toast('Speicherdatei aus einer neueren App-Version – bitte App aktualisieren', 4500); return null; }
  if (!Array.isArray(d.selections)) { toast('Speicherdatei unvollständig'); return null; }
  return d;
}
// Gehört die Datei zu diesem Projekt? Ab Vertrag 4 über die feste Projekt-ID, ältere Dateien über den Namen (F02)
async function belongsTo(d, proj) {
  return d.format === 'bt-stand' && d.project_id ? d.project_id === await projPid(proj) : d.project === proj.meta.name;
}
const hasContent = (ps) => (ps.projektNotizen || []).length > 0 || contexts(ps).some((c) => c.selections.length || (c.takes || []).length
  || Object.keys(c.bewertungen || {}).length || (c.ereignisse || []).length) || Object.keys(ps.wartend || {}).length > 0;
async function openSaveFile(f) { const d = await readSaveFile(f); if (d) await openStand(d, false); }
async function openStand(d, fromHome) {
  if (!(await belongsTo(d, S.proj))) { toast(`Die Datei gehört zu einem anderen Projekt („${d.project}“)`, 4000); return; }
  if (rec || recStarting) { toast('Erst die Sprachnotiz beenden'); return; }
  const apply = () => loadSelection(d);
  if (!hasContent(S.ps) || (!S.dirty && !fromHome)) return apply();
  modal(`<h2>Stand öffnen?</h2><p>${Array.isArray(d.versionen)
    ? 'Dein Stand auf diesem Gerät – Shortlist <b>und alle Versionen</b> mit Kommentaren und Bewertungen – wird durch den Stand aus der Datei ersetzt.'
    : 'Ältere Speicherdatei: Die <b>Shortlist</b> wird durch den Stand aus der Datei ersetzt, Versionen bleiben unverändert.'}</p>
    <div class="row"><button id="mNo">Abbrechen</button><button id="mYes" class="primary">Ersetzen</button></div>`, (b) => {
    b.querySelector('#mNo').onclick = closeModal;
    b.querySelector('#mYes').onclick = () => { closeModal(); apply(); };
  });
}
async function openSaveFileFromHome(f) {
  const d = await readSaveFile(f); if (!d) return;
  const projs = await DB.all('projects'), cands = [];
  for (const p of projs) if (await belongsTo(d, p)) cands.push(p);
  if (!cands.length) { toast(`Projekt „${d.project}“ ist auf diesem Gerät noch nicht importiert – erst den Projektordner importieren`, 5000); return; }
  if (cands.length > 1) { toast(`Mehrere Projekte heißen „${d.project}“ – bitte im Projekt selbst „Öffnen“ nutzen`, 5000); return; }
  await openProject(cands[0].id);
  await openStand(d, true);
}
// Auswahl/Kommentare aus einer Speicherdatei in Kontext-Form bringen (Audio der Notizen landet in IndexedDB)
async function importSels(arr, clipIdOf) {
  const list = []; let skipped = 0;
  for (const x of arr || []) {
    const notes = [];
    for (const n of x.notes || []) {
      if (n.data) {
        const bin = Uint8Array.from(atob(n.data), (ch) => ch.charCodeAt(0));
        await DB.put('notes', new Blob([bin], { type: n.mime }), n.id);
      }
      notes.push({ id: n.id, mime: n.mime, dur: n.dur, ...anhFelder(n), created: Date.parse(n.created) });
    }
    const base = { id: x.id, kind: x.kind, stars: x.stars || 0, text: x.text || '', notes, created: Date.parse(x.created), ...(x.tempo ? { tempo: x.tempo, tempoInfo: x.tempo_info || null } : {}) };
    if (x.kind === 'marker') { list.push({ ...base, t: x.t, ...(x.shot ? { shot: x.shot } : {}), ...(x.cut ? { cut: true } : {}), ...(x.vo ? { vo: true, dauer: x.dauer, ...(x.passagen ? { passagen: x.passagen } : {}), ...(x.versatz ? { versatz: x.versatz } : {}) } : {}), ...(x.passage ? { passage: x.passage, passage_rev: x.passage_rev, ...(x.gesendet ? { gesendet: true } : {}) } : {}), ...(x.take ? { take: x.take } : {}) }); continue; }
    const cid = clipIdOf(x);
    if (cid) list.push({ ...base, clipId: cid, track: x.track, inT: x.in, outT: x.out, open: !!x.open });
    else skipped++;
  }
  return { list, skipped };
}
const importTakes = (arr, base) => (arr || []).map((tk) => ({ id: tk.id, single: !!tk.single, start: base + tk.start, end: base + tk.end, created: Date.parse(tk.created) || Date.now(), cuts: tk.cuts.map((x) => base + x), ...(tk.cutCreated ? { cutCreated: tk.cutCreated } : {}) }));
const keepView = (c) => ({ T: c.T, pps: c.pps, activeTrack: c.activeTrack, ...(c.sprechtext ? { sprechtext: c.sprechtext } : {}) });   // Sprechtext: die neuere Fassung gilt (Gerät oder Speicherdatei)
// Versions-Kontext aus einem `versionen`-Eintrag (Zeiten dort = Sekunden ab Versionsbeginn)
function ereignisseGueltig(evs, ver) {
  const shots = new Map(ver.manifest.shots.map((s) => [s.id, s]));
  const gut = [];
  for (const e of Array.isArray(evs) ? evs : []) {
    const sh = e && shots.get(e.shot);
    const ok = sh && typeof e.change_id === 'string' && (e.typ === 'reset'
      || ((e.typ === 'slip' || e.typ === 'tausch' || e.typ === 'umstellen') && e.ziel && typeof e.ziel.clip === 'string' && Number.isInteger(e.ziel.src_in) && e.ziel.src_fps > 0 && sh.editierbar));
    if (ok) gut.push(e); else log('ereignis-verworfen', { shot: e && e.shot, typ: e && e.typ });
  }
  return gut;
}
async function ctxFromStand(v, ver, keep) {
  const { list } = await importSels((v.kommentare || []).map((x) => (x.kind === 'marker' ? { ...x, t: VBASE + x.t } : x)), () => 'v:' + ver.version_id);
  return newCtx({ ...(keep || {}), sprechtext: stNeuer(keep && keep.sprechtext, v.sprechtext), selections: list, offsets: {}, takes: importTakes(v.takes, VBASE), ereignisse: ereignisseGueltig(v.ereignisse, ver), activeTrack: 'VERSION',
    bewertungen: Object.fromEntries((v.bewertungen || []).map((b) => [b.shot, { wert: b.wert, t: Date.parse(b.t) || Date.now() }])) });
}
// Stand laden: erst den kompletten neuen Zustand vorbereiten, dann in einem Schritt übernehmen (F05).
// bt-stand = vollständige Wiederherstellung (Versionen, die nicht in der Datei sind, werden leer); v3-Datei = nur Shortlist.
async function loadSelection(d) {
  const legacy = S.proj.meta.kind === 'version';
  const f0 = S.footClips[0], fv = footView(S.footClips, legacy);
  const footIds = new Set(S.footClips.map((c) => c.id));
  // Legacy-Video in bt-stand: Marker stehen relativ zum Videobeginn → zurück auf die Basis (F09)
  const src = d.format === 'bt-stand' && legacy ? d.selections.map((x) => (x.kind === 'marker' ? { ...x, t: fv.base + x.t } : x)) : d.selections;
  const { list, skipped } = await importSels(src, (x) => (legacy ? f0.id : footIds.has(x.clip) ? x.clip : null));
  const shortlist = newCtx({ ...keepView(S.ps.shortlist), selections: list, offsets: d.offsets || {}, takes: importTakes(d.takes, fv.base) });
  const pn = Array.isArray(d.projekt_notizen) ? (await importSels([{ kind: 'marker', notes: d.projekt_notizen }], () => null)).list[0].notes : null;
  if (d.view && (d.view.tab || 'shortlist') === 'shortlist') Object.assign(shortlist, { T: d.view.T ?? shortlist.T, activeTrack: d.view.activeTrack || shortlist.activeTrack, pps: d.view.pps || shortlist.pps });
  const full = Array.isArray(d.versionen);
  const verCtx = new Map(), wartend = {};
  for (const v of d.versionen || []) {
    const ver = S.ps.versions.find((x) => x.version_id === v.version_id);
    if (ver) verCtx.set(ver, await ctxFromStand(v, ver, keepView(ver.ctx))); else wartend[v.version_id] = v;
  }
  // Abspielposition der Version wiederherstellen (ältere Dateien hatten die interne Zeit um VBASE)
  if (d.view && d.view.tab === 'edit' && Number.isFinite(d.view.T)) {
    const vc = [...verCtx].find(([ver]) => ver.version_id === d.view.version_id);
    if (vc) vc[1].T = d.view.T > VBASE / 2 ? d.view.T : VBASE + d.view.T;
  }
  // Übernehmen
  const tab = S.ps.tab, av = S.ps.activeVersion;
  stopPlay(); endReel(); if (CUT.mode) toggleCutMode(false);
  S.state = null; S.hist = {};
  S.ps.shortlist = shortlist;
  if (pn) S.ps.projektNotizen = pn;
  if (full) {
    for (const ver of S.ps.versions) ver.ctx = verCtx.get(ver) || newCtx({ ...keepView(ver.ctx), ereignisse: [], activeTrack: 'VERSION' });
    S.ps.wartend = wartend;
  }
  for (const c of S.footClips) c.s = c.s0 + (shortlist.offsets[c.track] || 0);
  closeModal();
  const back = tab === 'edit' && S.ps.versions.some((v) => v.version_id === av);
  await enterContext(back ? 'edit' : 'shortlist', back ? av : null);
  await save(true); markSaved(true);
  log('stand-geoeffnet', { format: d.format, stand: d.stand_id, auswahl: list.length, versionen: verCtx.size, wartend: Object.keys(wartend).length, voll: full });
  const nv = verCtx.size, nw = Object.keys(wartend).length;
  toast(`Stand geöffnet: ${list.length} Einträge` + (nv ? ` · ${nv} Version${nv > 1 ? 'en' : ''}` : '') + (skipped ? ` (${skipped} Clips fehlen im Projekt)` : '')
    + (nw ? ` · ${nw} Version${nw > 1 ? 'en' : ''} noch importieren` : ''), 4500);
}

/* ---------- Projektnotizen (Robert 13.11.) ----------
 * Allgemeine Sprachnotizen zum GANZEN Projekt – nicht an Clip oder Zeit gebunden: Struktur, Arbeitsanweisungen, Wünsche nach dem
 * Durchsehen. Liegen in S.ps.projektNotizen (Audio wie alle Notizen in IndexedDB „notes“), gehen mit Senden/Speichern als
 * `projekt_notizen` mit und stehen in der Auswertung (auswahl.md) ganz oben. */
let pnRec = null;
function pnKnopf() {
  const b = $('btnProjNotiz'); if (!b) return;
  const n = ((S.ps && S.ps.projektNotizen) || []).length;
  b.classList.toggle('rec', !!pnRec);
  b.innerHTML = pnRec ? '■<span class="pn-wort"> Projekt</span>' : `🎙<span class="pn-wort"> Projekt</span>${n ? ' · ' + n : ''}`;
}
const pnZeit = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
function pnFenster() {
  if (!S.ps) return;
  const liste = S.ps.projektNotizen || [];
  modal(`<h2>🎙 Notizen zum ganzen Projekt</h2>
    <p class="hint">Für alles, was nicht zu einem bestimmten Clip gehört: Struktur, Reihenfolge, Arbeitsanweisungen, Wünsche – z. B. nachdem du
    das ganze Footage durchgesehen hast. Geht mit „Senden“ bzw. „Speichern“ mit.</p>
    <button id="pnRecBtn" class="gold pn-rec${pnRec ? ' rec' : ''}">${pnRec ? '■ Aufnahme beenden' : '🎙 Projektnotiz aufnehmen'}</button>
    <div class="pn-list">${liste.length ? liste.map((n, i) => `<div class="pn-item"><div class="t"><b>Projektnotiz ${i + 1}</b>
      <div class="l2">${pnZeit(n.dur || 0)} · ${new Date(n.created).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</div></div>
      <button data-pp="${i}">▶</button><button data-pd="${i}" class="ghost danger">✕</button></div>`).join('') : '<p class="hint">Noch keine Projektnotiz.</p>'}</div>
    <div class="row"><span class="grow"></span><button class="primary" id="pnZu">Fertig</button></div>`, (b) => {
    b.querySelector('#pnRecBtn').onclick = () => pnAufnahme();
    b.querySelector('#pnZu').onclick = () => { if (pnRec) pnRec.stop(); closeModal(); };
    b.querySelectorAll('[data-pp]').forEach((x) => x.onclick = () => playNote(liste[+x.dataset.pp]));
    b.querySelectorAll('[data-pd]').forEach((x) => x.onclick = () => {
      if (!confirm('Diese Projektnotiz löschen?')) return;
      const n = liste[+x.dataset.pd];
      S.ps.projektNotizen = liste.filter((q) => q !== n);   // Audio bleibt in der Datenbank (wie bei Clip-Notizen)
      log('projektnotiz-geloescht', { id: n.id }); changed(); pnKnopf(); pnFenster();
    });
  });
}
async function pnAufnahme() {
  if (pnRec) { pnRec.stop(); return; }
  if (rec || recStarting) { toast('Erst die Clip-Sprachnotiz beenden'); return; }
  stopPlay();
  const mime = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m));
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  catch (e) { log('mikro-fehler', { name: e.name, wo: 'projekt' }); toast('Kein Mikrofonzugriff – in den Einstellungen erlauben'); return; }
  let r;
  try { r = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: 64000 }); }
  catch (e) { stream.getTracks().forEach((x) => x.stop()); toast('Aufnahme nicht möglich'); return; }
  const chunks = [], t0 = Date.now(), pid = S.proj.id;
  r.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  r.onstop = async () => {
    stream.getTracks().forEach((x) => x.stop());
    pnRec = null;
    const blob = new Blob(chunks, { type: r.mimeType || mime || 'audio/mp4' });
    const n = { id: uid(), mime: blob.type, dur: (Date.now() - t0) / 1000, created: Date.now() };
    await DB.put('notes', blob, n.id);
    if (!S.proj || S.proj.id !== pid) { toast('Projektnotiz gespeichert, aber Projekt gewechselt'); return; }
    S.ps.projektNotizen = [...(S.ps.projektNotizen || []), n];
    log('projektnotiz-ende', { s: n.dur.toFixed(1) });
    changed(); pnKnopf(); toast('Projektnotiz gespeichert ✓', 1800);
    if (!$('modal').classList.contains('hidden') && $('pnRecBtn')) pnFenster();
  };
  pnRec = r; r.start(); log('projektnotiz-start', {});
  pnKnopf();
  const rb = $('pnRecBtn'); if (rb) { rb.classList.add('rec'); rb.textContent = '■ Aufnahme beenden'; }
}
$('btnProjNotiz').onclick = () => (pnRec ? pnRec.stop() : pnFenster());

/* ---------- Musikvorschläge (Robert 13.11.) ----------
 * Nach dem Senden sucht Claude je Reel 5–10 Artlist-Songs und legt sie im Briefkasten für genau diesen Link ab. Die App holt sie
 * (beim Öffnen, wenn sie wieder sichtbar wird, alle 3 min), meldet neue Vorschläge per Fenster, spielt Hörproben und schickt die Wahl
 * zurück (POST /v1/musik/wahl) – der Wächter auf Roberts PC lädt dann den Song und baut weiter. */
let muDaten = null, muAudio = null, muLaeuft = false;
async function muPruefen(zeigen) {
  if (!S.proj || muLaeuft) return;
  muLaeuft = true;
  try {
    const link = await bkLink(await projPid(S.proj)); if (!link) { $('btnMusik').classList.add('hidden'); return; }
    const r = await fetch(`${link.url}/v1/musik?k=${encodeURIComponent(link.key)}`); if (!r.ok) return;
    const j = await r.json(); muDaten = j.musik ? { ...j.musik, link } : null;
    const b = $('btnMusik');
    b.classList.toggle('hidden', !muDaten);
    if (!muDaten) return;
    const neu = !muDaten.wahl && S.ps && S.ps.musikGesehen !== muDaten.erstellt;
    b.classList.toggle('neu', neu);
    b.textContent = muDaten.wahl ? '🎵 ✓' : '🎵';
    if (neu && (zeigen || $('modal').classList.contains('hidden'))) {
      log('musik-neu', { reels: muDaten.reels.length });
      modal(`<h2>🎵 Deine Musikvorschläge sind da</h2><p>Blue Tacit hat für <b>${muDaten.reels.length} Reel${muDaten.reels.length > 1 ? 's' : ''}</b>
        Songs herausgesucht. Hör rein und wähl je Reel einen aus.</p>
        <div class="row"><span class="grow"></span><button id="muSpaeter">Später</button><button id="muJetzt" class="primary">Anhören</button></div>`, (m) => {
        m.querySelector('#muSpaeter').onclick = () => { S.ps.musikGesehen = muDaten.erstellt; save(); b.classList.remove('neu'); closeModal(); };
        m.querySelector('#muJetzt').onclick = () => muFenster();
      });
    }
  } catch { /* offline – später nochmal */ } finally { muLaeuft = false; }
}
/* Je Song (Robert/Lena 13.11.): eigene Abspielleiste (Zeit / Dauer, Schieberegler zum Spulen) und Sprachnotiz.
 * Notizen je Vorschlagsrunde in S.ps.musikNotizen[erstellt][song_id] (Audio in IndexedDB „notes“), gehen mit „Senden“ mit –
 * auch ohne Wahl („gefällt, aber bitte mehr mit Gesang“). */
let muRec = null, muZieht = false; const muProben = new Map();   // song_id → Blob-URL der Hörprobe
const muZeit = (s) => (Number.isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '0:00');
function muStop() {
  if (muAudio) { muAudio.pause(); muAudio = null; }
  document.querySelectorAll('.mu-player button.play').forEach((x) => { x.textContent = '▶'; });
}
function muNotizenVon(sid) { const r = ((S.ps.musikNotizen || {})[muDaten.erstellt]) || {}; return r[sid] || []; }
function muNotizenSetzen(sid, liste) {
  S.ps.musikNotizen = S.ps.musikNotizen || {};
  const r = S.ps.musikNotizen[muDaten.erstellt] = S.ps.musikNotizen[muDaten.erstellt] || {};
  if (liste.length) r[sid] = liste; else delete r[sid];
  save(); markSaved(false);
}
function muNotizHtml(sid) {
  return muNotizenVon(sid).map((n, i) => `<div class="mu-notiz">🎙 Notiz ${i + 1} · ${muZeit(n.dur)}
    <button type="button" data-np="${esc(sid)}|${i}">▶</button><button type="button" class="ghost danger" data-nd="${esc(sid)}|${i}">✕</button></div>`).join('');
}
async function muAufnahme(sid, knopf, box) {
  if (muRec) { muRec.stop(); return; }
  if (rec || recStarting || pnRec) { toast('Erst die andere Aufnahme beenden'); return; }
  muStop();
  const mime = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find((x) => window.MediaRecorder && MediaRecorder.isTypeSupported(x));
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  catch (e) { log('mikro-fehler', { name: e.name, wo: 'musik' }); toast('Kein Mikrofonzugriff – in den Einstellungen erlauben'); return; }
  let r;
  try { r = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: 64000 }); }
  catch { stream.getTracks().forEach((x) => x.stop()); toast('Aufnahme nicht möglich'); return; }
  const chunks = [], t0 = Date.now(), runde = muDaten.erstellt;
  r.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  r.onstop = async () => {
    stream.getTracks().forEach((x) => x.stop());
    muRec = null; knopf.classList.remove('rec'); knopf.textContent = '🎙';
    const blob = new Blob(chunks, { type: r.mimeType || mime || 'audio/mp4' });
    const n = { id: uid(), mime: blob.type, dur: (Date.now() - t0) / 1000, created: Date.now() };
    await DB.put('notes', blob, n.id);
    if (!muDaten || muDaten.erstellt !== runde) return;
    muNotizenSetzen(sid, [...muNotizenVon(sid), n]);
    log('musik-notiz', { s: sid, dauer: +n.dur.toFixed(1) });
    if (box && box.isConnected) box.innerHTML = muNotizHtml(sid);
    toast('Notiz zum Song gespeichert ✓', 1500);
  };
  muRec = r; r.start(); knopf.classList.add('rec'); knopf.textContent = '■';
}
function muFenster() {
  if (!muDaten) return;
  S.ps.musikGesehen = muDaten.erstellt; save(); $('btnMusik').classList.remove('neu');
  const m = muDaten, w = m.wahl || {};
  const fmt = (s) => (s ? muZeit(s) : '');
  modal(`<h2>🎵 Musikvorschläge</h2>${m.hinweis ? `<p class="hint">${esc(m.hinweis)}</p>` : ''}
    ${m.gewaehlt ? `<p class="hint">✓ Deine Rückmeldung ist bei Blue Tacit angekommen (${new Date(m.gewaehlt).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}). Du kannst sie noch ändern.</p>` : ''}
    <p class="hint">▶ anhören, am Regler spulen · 🎙 Notiz zum Song oder zur ganzen Auswahl · je Reel einen Song wählen – oder nur Notizen schicken.</p>
    <div class="mu-liste">
      <div class="mu-song mu-allg"><div class="mu-player"><div class="t"><b>🎙 Notiz zur ganzen Auswahl</b>
        <div class="l2">z. B. „alles zu ruhig – bitte neue Vorschläge mit Gesang, eher wie …“</div></div>
        <button type="button" class="mu-rec" data-s="_alle" title="Sprachnotiz zur ganzen Musikauswahl">🎙</button></div>
        <div class="mu-notizen" data-s="_alle">${muNotizHtml('_alle')}</div></div>
      ${m.reels.map((r) => `<div class="mu-reel">${esc(r.name || r.id)}</div>
      ${(r.songs || []).map((s, i) => `<div class="mu-song${w[r.id] === s.id ? ' on' : ''}" data-s="${esc(s.id)}">
        <label class="mu-kopf"><input type="radio" name="mu-${esc(r.id)}" value="${esc(s.id)}" ${w[r.id] === s.id ? 'checked' : ''}>
          <div class="t"><b>${i + 1}. ${esc(s.titel || '')}</b> <span class="l2">– ${esc(s.kuenstler || '')}</span>
            <div class="l2">${[s.genre, s.bpm ? s.bpm + ' BPM' : '', fmt(s.laenge)].filter(Boolean).map(esc).join(' · ')}</div>
            ${s.warum ? `<div class="warum">${esc(s.warum)}</div>` : ''}</div></label>
        <div class="mu-player"><button type="button" class="play" data-s="${esc(s.id)}">▶</button>
          <input type="range" class="mu-pos" min="0" max="1000" value="0" step="1" data-s="${esc(s.id)}" aria-label="Position">
          <span class="mu-zeit" data-s="${esc(s.id)}">0:00</span>
          <button type="button" class="mu-rec" data-s="${esc(s.id)}" title="Sprachnotiz zu diesem Song">🎙</button>
          <button type="button" class="mu-cut${muCutHat(s.id) ? ' hat' : ''}" data-s="${esc(s.id)}" title="Cuts auf diesen Song setzen">${muCutKnopf(s.id)}</button></div>
        <div class="mu-notizen" data-s="${esc(s.id)}">${muNotizHtml(s.id)}</div></div>`).join('')}
      <label class="mu-song mu-eigen${w[r.id] === 'eigener' ? ' on' : ''}"><input type="radio" name="mu-${esc(r.id)}" value="eigener" ${w[r.id] === 'eigener' ? 'checked' : ''}>
        <div class="t">Ich habe schon einen eigenen Song (in der Projektnotiz gesagt)</div></label>`).join('')}</div>
    <input type="text" id="muNotiz" placeholder="Anmerkung zur Musik (optional)" value="${esc(m.notiz || '')}">
    <div class="row"><span class="grow"></span><button id="muZu">Schließen</button><button id="muSenden" class="primary">Senden</button></div>`, (b) => {
    const el = (sel, sid) => b.querySelector(`${sel}[data-s="${CSS.escape(sid)}"]`);
    const anzeigen = () => {
      if (!muAudio) return;
      const sid = muAudio._s, d = muAudio.duration, t = muAudio.currentTime;
      const pos = el('.mu-pos', sid), z = el('.mu-zeit', sid);
      if (pos && !muZieht && Number.isFinite(d) && d > 0) pos.value = Math.round((t / d) * 1000);
      if (z) z.textContent = `${muZeit(t)} / ${muZeit(d)}`;
    };
    // Hörprobe einmal ganz laden und als Blob abspielen – nur so kann man spulen (der Briefkasten liefert keine Range-Abrufe)
    const starten = async (sid, abAnteil) => {
      muStop();
      const knopf = el('.mu-player button.play', sid); knopf.textContent = '…';
      let url = muProben.get(sid);
      if (!url) {
        try {
          const r = await fetch(`${m.link.url}/v1/musik/probe?k=${encodeURIComponent(m.link.key)}&s=${encodeURIComponent(sid)}`);
          if (!r.ok) throw new Error(r.status);
          url = URL.createObjectURL(await r.blob()); muProben.set(sid, url);
        } catch { knopf.textContent = '▶'; toast('Hörprobe nicht ladbar – Internet?'); return; }
      }
      muAudio = new Audio(url);
      muAudio._s = sid; muAudio.preload = 'auto';
      muAudio.ontimeupdate = anzeigen; muAudio.onloadedmetadata = () => { if (abAnteil != null && Number.isFinite(muAudio.duration)) muAudio.currentTime = abAnteil * muAudio.duration; anzeigen(); };
      muAudio.onended = () => { const p = el('.mu-pos', sid); if (p) p.value = 0; muStop(); };
      el('.mu-player button.play', sid).textContent = '❚❚';
      muAudio.play().catch(() => { muStop(); toast('Hörprobe nicht ladbar – Internet?'); });
      log('musik-probe', { s: sid });
    };
    b.querySelectorAll('.mu-player button.play').forEach((x) => x.onclick = () => {
      const sid = x.dataset.s;
      if (muAudio && muAudio._s === sid) { if (muAudio.paused) { muAudio.play(); x.textContent = '❚❚'; } else { muAudio.pause(); x.textContent = '▶'; } return; }
      starten(sid, null);
    });
    b.querySelectorAll('.mu-pos').forEach((x) => {
      x.addEventListener('pointerdown', () => { muZieht = true; });
      x.addEventListener('input', () => {
        const sid = x.dataset.s;
        if (muAudio && muAudio._s === sid && Number.isFinite(muAudio.duration)) { muAudio.currentTime = (x.value / 1000) * muAudio.duration; anzeigen(); }
        else { const z = el('.mu-zeit', sid); if (z) z.textContent = `${Math.round(x.value / 10)} %`; }
      });
      x.addEventListener('change', () => {
        muZieht = false; const sid = x.dataset.s;
        if (!muAudio || muAudio._s !== sid) starten(sid, x.value / 1000);   // anteilig zur Länge der Hörprobe
      });
    });
    b.querySelectorAll('.mu-rec').forEach((x) => x.onclick = () => muAufnahme(x.dataset.s, x, el('.mu-notizen', x.dataset.s)));
    b.querySelectorAll('.mu-cut').forEach((x) => x.onclick = () => {
      if (muRec) { toast('Erst die Notiz beenden'); return; }
      muStop();
      muCutOeffnen(x.dataset.s, () => {   // nach „Fertig“: Knopf aktualisieren, Song mit Cuts gilt als gewählt
        const n = muCutHat(x.dataset.s);
        x.innerHTML = muCutKnopf(x.dataset.s); x.classList.toggle('hat', !!n);
        const r = b.querySelector(`input[type=radio][value="${CSS.escape(x.dataset.s)}"]`);
        if (n && r && !r.checked) { r.checked = true; r.onchange(); }
      });
    });
    b.addEventListener('click', (e) => {
      const np = e.target.closest('[data-np]'), nd = e.target.closest('[data-nd]');
      if (np) { const [sid, i] = np.dataset.np.split('|'); playNote(muNotizenVon(sid)[+i]); }
      if (nd) {
        const [sid, i] = nd.dataset.nd.split('|');
        if (!confirm('Diese Notiz löschen?')) return;
        muNotizenSetzen(sid, muNotizenVon(sid).filter((_, k) => k !== +i)); el('.mu-notizen', sid).innerHTML = muNotizHtml(sid);
      }
    });
    b.querySelectorAll('input[type=radio]').forEach((x) => x.onchange = () => {
      b.querySelectorAll(`input[name="${x.name}"]`).forEach((y) => y.closest('.mu-song').classList.toggle('on', y.checked));
    });
    b.querySelector('#muZu').onclick = () => { if (muRec) muRec.stop(); muStop(); closeModal(); };
    b.querySelector('#muSenden').onclick = async () => {
      if (muRec) { toast('Erst die Notiz beenden'); return; }
      const wahl = {};
      for (const r of m.reels) { const x = b.querySelector(`input[name="mu-${CSS.escape(r.id)}"]:checked`); if (x) wahl[r.id] = x.value; }
      const runde = (S.ps.musikNotizen || {})[m.erstellt] || {}, notizen = {}, alle = [];
      for (const [sid, liste] of Object.entries(runde)) {
        notizen[sid] = liste.map((n) => ({ id: n.id, mime: n.mime, dur: n.dur, created: new Date(n.created).toISOString() }));
        alle.push(...liste.map((n) => ({ id: n.id, mime: n.mime })));
      }
      const text = b.querySelector('#muNotiz').value.trim();
      if (!Object.keys(wahl).length && !alle.length && !text) { toast('Wähl einen Song oder nimm eine Notiz auf'); return; }
      const cuts = {};   // v5.5: gesetzte Cuts nur für die gewählten Songs (Sekunden in der Hörprobe + deren Start im Song)
      for (const sid of Object.values(wahl)) {
        const t = muCutsVon(sid), be = muBereichVon(sid) || {}; if (!t.length && be.von == null && be.bis == null) continue;
        const so = muSong(sid), r3 = (x) => (x == null ? null : Math.round(x * 1000) / 1000);
        cuts[sid] = { t: t.map(r3), ab: so && Number.isFinite(so.probe_ab) ? so.probe_ab : null, von: r3(be.von), bis: r3(be.bis) };
      }
      const fehlt = m.reels.filter((r) => !wahl[r.id]).map((r) => r.name || r.id);
      if (Object.keys(wahl).length && fehlt.length && !confirm(`Für ${fehlt.join(', ')} ist noch nichts gewählt. Trotzdem senden?`)) return;
      const knopf = b.querySelector('#muSenden'); knopf.disabled = true; knopf.textContent = 'Senden …';
      try {
        if (alle.length) {
          const res = await bkNotizenHoch(m.link, alle, true);
          if (res !== 'ok') { toast(res === 'netz' ? 'Kein Internet – bitte später nochmal senden' : res, 4500); knopf.disabled = false; knopf.textContent = 'Senden'; return; }
        }
        const r = await fetch(`${m.link.url}/v1/musik/wahl?k=${encodeURIComponent(m.link.key)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ wahl, notiz: text, notizen, cuts }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j.ok) { toast('Nicht gesendet: ' + (j.fehler || r.status), 4000); knopf.disabled = false; knopf.textContent = 'Senden'; return; }
        log('musik-wahl', { n: Object.keys(wahl).length, notizen: alle.length, cuts: Object.values(cuts).reduce((n, c) => n + c.t.length, 0) });
        muStop(); closeModal(); toast('Danke! Deine Rückmeldung zur Musik ist bei Blue Tacit ✓', 3000); muPruefen(false);
      } catch { toast('Kein Internet – bitte später nochmal senden', 4000); knopf.disabled = false; knopf.textContent = 'Senden'; }
    };
  });
}
/* ---------- Song-Schnitt (Robert 15.11., v5.5) ----------
 * In der Musikauswahl je Song „✂ Schnitt“: Wellenform der Hörprobe (Bass hell, je Ausschnitt verstärkt wie die Musikspur), abspielen und im
 * Takt „✂ Cut“ tippen (rastet auf den nächsten Schlag ein) oder in die Wellenform tippen und setzen. Cuts antippen = wählen, ziehen = verschieben.
 * Gespeichert je Vorschlagsrunde in S.ps.musikCuts[erstellt][song_id] (Sekunden in der Hörprobe); „Senden“ schickt sie für die gewählten Songs mit
 * ({t, ab}: ab = Start der Hörprobe im Song, wenn bekannt) – der Rough Cut wird dann auf genau diese Stellen geschnitten. */
function muCutsVon(sid) { return (((S.ps.musikCuts || {})[muDaten.erstellt]) || {})[sid] || []; }
function muCutsSetzen(sid, liste) {
  S.ps.musikCuts = S.ps.musikCuts || {};
  const r = S.ps.musikCuts[muDaten.erstellt] = S.ps.musikCuts[muDaten.erstellt] || {};
  if (liste.length) r[sid] = liste; else delete r[sid];
  save(); markSaved(false);
}
// v5.6 (Robert 15.11.): Anfang und Ende der Auswahl im Song – {von, bis} in Sekunden der Hörprobe (null = Anfang/Ende der Hörprobe)
function muBereichVon(sid) { return (((S.ps.musikBereich || {})[muDaten.erstellt]) || {})[sid] || null; }
function muBereichSetzen(sid, b) {
  S.ps.musikBereich = S.ps.musikBereich || {};
  const r = S.ps.musikBereich[muDaten.erstellt] = S.ps.musikBereich[muDaten.erstellt] || {};
  if (b && (b.von != null || b.bis != null)) r[sid] = b; else delete r[sid];
  save(); markSaved(false);
}
const muCutHat = (sid) => muCutsVon(sid).length > 0 || !!muBereichVon(sid);
const muCutKnopf = (sid) => {
  const n = muCutsVon(sid).length, b = muBereichVon(sid);
  return n || b ? `✂ ${n ? `${n} Cut${n > 1 ? 's' : ''}` : ''}${n && b ? ' · ' : ''}${b ? '[ ]' : ''}` : '✂ Schnitt';
};
const muSong = (sid) => (muDaten && muDaten.reels || []).flatMap((r) => r.songs || []).find((s) => s.id === sid) || null;
async function muProbeUrl(sid) {
  let url = muProben.get(sid); if (url) return url;
  const r = await fetch(`${muDaten.link.url}/v1/musik/probe?k=${encodeURIComponent(muDaten.link.key)}&s=${encodeURIComponent(sid)}`);
  if (!r.ok) throw new Error(r.status);
  url = URL.createObjectURL(await r.blob()); muProben.set(sid, url); return url;
}
const MC_HZ = 50, MC_FPS = 25;
const MCW = new Map();   // song_id → {dur, voll, bass} (Spitzen je 20 ms, 0–1)
async function muCutWellen(sid, url) {
  if (MCW.has(sid)) return MCW.get(sid);
  const AC = window.AudioContext || window.webkitAudioContext, OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const ac = new AC();
  const buf = await new Promise((ok, nein) => { fetch(url).then((r) => r.arrayBuffer()).then((ab) => { const p = ac.decodeAudioData(ab, ok, nein); if (p && p.then) p.then(ok, nein); }).catch(nein); });
  try { ac.close(); } catch { /* egal */ }
  const spitzen = (b) => {
    const n = Math.ceil(b.duration * MC_HZ), step = b.sampleRate / MC_HZ, out = new Float32Array(n), ch = [];
    for (let c = 0; c < b.numberOfChannels; c++) ch.push(b.getChannelData(c));
    for (let i = 0; i < n; i++) {
      let m = 0; const a = Math.floor(i * step), e = Math.min(b.length, Math.floor((i + 1) * step));
      for (const d of ch) for (let k = a; k < e; k++) { const v = d[k] < 0 ? -d[k] : d[k]; if (v > m) m = v; }
      out[i] = m;
    }
    return out;
  };
  let bass = null;
  try {
    const oc = new OAC(1, buf.length, buf.sampleRate), src = oc.createBufferSource(), lp = oc.createBiquadFilter();
    src.buffer = buf; lp.type = 'lowpass'; lp.frequency.value = 150; src.connect(lp); lp.connect(oc.destination); src.start();
    bass = spitzen(await oc.startRendering());
  } catch { bass = null; }
  const w = { dur: buf.duration, voll: spitzen(buf), bass };
  MCW.set(sid, w); return w;
}
let MC = null;   // {sid, song, audio, w, cuts, sel, zoom, off, fertig, g}
const mcCv = $('muCutCv'), mcCtx = mcCv.getContext('2d');
async function muCutOeffnen(sid, fertig) {
  const so = muSong(sid); if (!so) return;
  $('muCutTitel').textContent = `✂ ${so.titel || ''} – ${so.kuenstler || ''}`;
  $('muCutInfo').textContent = 'Hörprobe wird geladen …';
  $('muCut').classList.remove('hidden');
  const be = muBereichVon(sid) || {};
  MC = { sid, song: so, audio: null, w: null, cuts: muCutsVon(sid).slice().sort((a, b) => a - b), sel: -1, zoom: 1, off: 0, fertig, g: null,
    von: be.von ?? null, bis: be.bis ?? null };
  log('song-schnitt', { s: sid, cuts: MC.cuts.length });
  try {
    const url = await muProbeUrl(sid);
    const w = await muCutWellen(sid, url);
    if (!MC || MC.sid !== sid) return;
    MC.w = w; MC.audio = new Audio(url); MC.audio.preload = 'auto';
    MC.audio.onended = () => { $('muCutPlay').textContent = '▶'; mcZeichnen(); };
  } catch (e) { $('muCutInfo').textContent = 'Hörprobe nicht ladbar – Internet?'; log('song-schnitt-fehler', { s: sid, e: String(e) }); return; }
  mcGroesse(); mcInfo();
}
function muCutZu() {
  if (!MC) return;
  if (MC.audio) MC.audio.pause();
  muCutsSetzen(MC.sid, MC.cuts);
  muBereichSetzen(MC.sid, { von: MC.von, bis: MC.bis });
  log('song-schnitt-fertig', { s: MC.sid, cuts: MC.cuts.length });
  const f = MC.fertig; MC = null;
  $('muCut').classList.add('hidden');
  if (f) f();
}
const mcT = () => (MC && MC.audio ? MC.audio.currentTime : 0);
const mcSongZeit = (t) => (MC && Number.isFinite(MC.song.probe_ab) ? MC.song.probe_ab + t : t);
function mcSichtbar() { const W = mcCv.clientWidth || 1; return MC.w.dur / MC.zoom * Math.min(1, W / Math.max(W, 1)); }
function mcPps() { return (mcCv.clientWidth || 1) / (MC.w.dur / MC.zoom); }
function mcXOf(t) { return (t - MC.off) * mcPps(); }
function mcTOf(x) { return MC.off + x / mcPps(); }
function mcOffKlemmen() { MC.off = clamp(MC.off, 0, Math.max(0, MC.w.dur - MC.w.dur / MC.zoom)); }
function mcGroesse() {
  const r = mcCv.getBoundingClientRect(), d = devicePixelRatio || 1;
  mcCv.width = Math.round(r.width * d); mcCv.height = Math.round(r.height * d);
  mcZeichnen();
}
function mcInfo() {
  if (!MC || !MC.w) return;
  const g = mcGrenzen(), c = g.slice(1, -1), n = c.length, aus = MC.cuts.length - n;
  const laengen = g.map((x, i, a) => (i ? x - a[i - 1] : null)).filter((x) => x != null);
  const ab = Number.isFinite(MC.song.probe_ab) ? ` · Hörprobe = ${muZeit(MC.song.probe_ab)}–${muZeit(MC.song.probe_ab + MC.w.dur)} im Song` : ' · Zeiten in der Hörprobe';
  const be = MC.von != null || MC.bis != null ? ` · Auswahl ${muZeit(mcSongZeit(g[0]))}–${muZeit(mcSongZeit(g[g.length - 1]))} (${BTV.fmtS(g[g.length - 1] - g[0])} s)` : '';
  $('muCutInfo').textContent = (n ? `${n} Cut${n > 1 ? 's' : ''} → ${n + 1} Szenen · Ø ${BTV.fmtS(laengen.reduce((a, b) => a + b, 0) / laengen.length)} s`
    : 'Noch keine Cuts') + be + (aus > 0 ? ` · ${aus} Cut${aus > 1 ? 's' : ''} außerhalb (zählt nicht)` : '') + ab;
}
// Grenzen der Szenen: Anfang der Auswahl, Cuts darin, Ende der Auswahl
const mcVon = () => (MC.von != null ? MC.von : 0), mcBis = () => (MC.bis != null ? MC.bis : MC.w.dur);
function mcGrenzen() { const a = mcVon(), b = mcBis(); return [a, ...MC.cuts.filter((t) => t > a + 0.02 && t < b - 0.02), b]; }
function mcZeichnen() {
  if (!MC || !MC.w) return;
  const d = devicePixelRatio || 1, W = mcCv.width / d, H = mcCv.height / d, c = mcCtx, w = MC.w;
  c.setTransform(d, 0, 0, d, 0, 0); c.clearRect(0, 0, W, H);
  const OV = MC.zoom > 1 ? 18 : 0, RUL = 22, top = RUL + 4, hh = H - top - 26 - OV, mid = top + hh / 2;
  // Zeitlineal (Song-Zeit)
  c.fillStyle = '#8b9098'; c.font = '11px -apple-system, Segoe UI, sans-serif';
  const pps = mcPps(), schritt = pps > 60 ? 1 : pps > 25 ? 2 : pps > 10 ? 5 : 10;
  for (let t = Math.ceil(MC.off / schritt) * schritt; t <= MC.off + W / pps; t += schritt) {
    const x = mcXOf(t); c.fillRect(x, RUL - 6, 1, 6); c.fillText(muZeit(mcSongZeit(t)), x + 3, 13);
  }
  // Wellenform, je Ausschnitt verstärkt (wie die Musikspur v5.3)
  const i0 = Math.max(0, Math.floor(MC.off * MC_HZ)), i1 = Math.min(w.voll.length, Math.ceil((MC.off + W / pps) * MC_HZ));
  const lauf = (arr, exp, farbe) => {
    if (!arr) return;
    let hi = 0; const proben = [];
    for (let i = i0; i < i1; i++) { if (arr[i] > hi) hi = arr[i]; if ((i & 3) === 0) proben.push(arr[i]); }
    proben.sort((a, b) => a - b);
    const lo = Math.min(hi * 0.8, proben[Math.floor(proben.length * 0.15)] || 0);
    if (hi <= 0) return;
    c.fillStyle = farbe;
    const breite = Math.max(1, pps / MC_HZ);
    for (let i = i0; i < i1; i++) {
      const v = Math.pow(clamp((arr[i] - lo) / Math.max(1e-6, hi - lo), 0, 1), exp), x = mcXOf(i / MC_HZ), hv = Math.max(1, v * hh / 2);
      c.fillRect(x, mid - hv, breite, hv * 2);
    }
  };
  lauf(w.voll, 1.3, '#2f6b55'); lauf(w.bass, 1.6, '#7dffc0');
  // Cuts und Szenenlängen
  const cuts = MC.cuts;
  c.font = '600 12px -apple-system, Segoe UI, sans-serif';
  // außerhalb der Auswahl abdunkeln, Griffe „[“ und „]“
  { const xa = mcXOf(mcVon()), xb = mcXOf(mcBis());
    c.fillStyle = 'rgba(0,0,0,0.62)';
    if (xa > 0) c.fillRect(0, top - 2, xa, hh + 4);
    if (xb < W) c.fillRect(xb, top - 2, W - xb, hh + 4);
    c.font = '700 11px -apple-system, Segoe UI, sans-serif';
    for (const [x, ist, text, links] of [[xa, MC.von != null, 'ANFANG', true], [xb, MC.bis != null, 'ENDE', false]]) {
      if (!ist || x < -20 || x > W + 20) continue;
      c.fillStyle = '#5ed6ff'; c.fillRect(x - 1.5, top - 2, 3, hh + 4);
      c.fillRect(links ? x : x - 10, top - 2, 10, 3); c.fillRect(links ? x : x - 10, top + hh - 1, 10, 3);
      c.fillText(text, links ? x + 5 : x - 5 - c.measureText(text).width, top + hh - 8);
    }
  }
  mcGrenzen().forEach((t, i, a) => {
    if (!i) return;
    const a0 = a[i - 1], x0 = mcXOf(a0), x1 = mcXOf(t);
    if (x1 - x0 > 34 && x1 > 0 && x0 < W) { c.fillStyle = '#c9ccd2'; c.fillText(BTV.fmtS(t - a0) + ' s', Math.max(x0, 0) + 5, H - 8 - OV); }
  });
  cuts.forEach((t, i) => {
    const x = mcXOf(t); if (x < -10 || x > W + 10) return;
    const s = i === MC.sel;
    c.fillStyle = s ? '#fff' : '#f2c14e'; c.fillRect(x - (s ? 1.5 : 1), top - 2, s ? 3 : 2, hh + 4);
    c.beginPath(); c.moveTo(x - 7, top - 2); c.lineTo(x + 7, top - 2); c.lineTo(x, top + 8); c.fill();
  });
  // Übersicht beim Zoomen (v5.6): ganzer Song, heller Rahmen = sichtbarer Ausschnitt; darin ziehen = blättern
  if (OV) {
    const y0 = H - OV + 4, k = W / w.dur;
    c.fillStyle = '#23262b'; c.fillRect(0, y0, W, OV - 6);
    c.fillStyle = '#f2c14e'; for (const t of cuts) c.fillRect(t * k, y0, 1, OV - 6);
    c.fillStyle = '#5ed6ff'; if (MC.von != null) c.fillRect(MC.von * k - 1, y0, 2, OV - 6); if (MC.bis != null) c.fillRect(MC.bis * k - 1, y0, 2, OV - 6);
    c.strokeStyle = '#e8e8ec'; c.lineWidth = 2; c.strokeRect(MC.off * k + 1, y0, (w.dur / MC.zoom) * k - 2, OV - 6);
    c.fillStyle = '#e5484d'; c.fillRect(mcT() * k - 1, y0, 2, OV - 6);
  }
  // Abspielkopf
  const px = mcXOf(mcT()); c.fillStyle = '#e5484d'; c.fillRect(px - 1, 0, 2, H - OV);
  c.beginPath(); c.moveTo(px - 7, 0); c.lineTo(px + 7, 0); c.lineTo(px, 9); c.fill();
  $('muCutZeit').textContent = `${muZeit(mcSongZeit(mcT()))}`;
  $('muCutWeg').disabled = $('muCutLinks').disabled = $('muCutRechts').disabled = MC.sel < 0;
}
function mcSchleife() {
  if (!MC || !MC.audio || MC.audio.paused) return;
  const t = mcT(), sicht = MC.w.dur / MC.zoom;
  if (t > MC.off + sicht * 0.85 || t < MC.off) { MC.off = t - sicht * 0.15; mcOffKlemmen(); }
  mcZeichnen(); requestAnimationFrame(mcSchleife);
}
// Einrasten: stärkster Bass-Ausschlag knapp vor/nach der getippten Stelle (Tipp-Verzögerung ≈ 0,1 s)
function mcEinrasten(t) {
  if (!$('muCutSnap').checked) return t;
  const arr = MC.w.bass || MC.w.voll, a = Math.max(0, Math.round((t - 0.16) * MC_HZ)), e = Math.min(arr.length - 1, Math.round((t + 0.08) * MC_HZ));
  let best = -1, bi = -1;
  for (let i = a; i <= e; i++) if (arr[i] > best) { best = arr[i]; bi = i; }
  // Anschlag = Anstieg vor der Spitze: ein Schritt zurück, solange es dort deutlich leiser ist
  while (bi > a && arr[bi - 1] > arr[bi] * 0.75) bi--;
  return bi >= 0 ? bi / MC_HZ : t;
}
function mcCutSetzen(t) {
  if (!MC || !MC.w) return;
  t = clamp(t, 0.05, MC.w.dur - 0.05);
  const nah = MC.cuts.findIndex((x) => Math.abs(x - t) < 0.12);
  if (nah >= 0) { MC.sel = nah; mcZeichnen(); return; }
  MC.cuts.push(t); MC.cuts.sort((a, b) => a - b); MC.sel = MC.cuts.indexOf(t);
  mcInfo(); mcZeichnen();
}
// Abspielkopf setzen (v5.6, Robert 15.11.: „man kann nicht mehr zurück“) – auch beim Abspielen; gezoomt folgt die Ansicht
function mcSpulen(t) {
  if (!MC || !MC.w) return;
  t = clamp(t, 0, Math.max(0, MC.w.dur - 0.02));
  if (MC.audio) { try { MC.audio.currentTime = t; } catch { /* noch nicht geladen */ } }
  const sicht = MC.w.dur / MC.zoom;
  if (t < MC.off || t > MC.off + sicht) { MC.off = t - sicht * 0.15; mcOffKlemmen(); }
  mcZeichnen();
}
$('muCutAnfang').onclick = () => mcSpulen(0);
function mcBereichSetzen(art) {
  if (!MC || !MC.w) return;
  let t = MC.audio && !MC.audio.paused ? mcEinrasten(mcT()) : mcT();
  t = clamp(t, 0, MC.w.dur);
  if (art === 'von') { if (MC.bis != null && t >= MC.bis - 0.2) { toast('Anfang muss vor dem Ende liegen'); return; } MC.von = t < 0.05 ? null : t; }
  else { if (t <= mcVon() + 0.2) { toast('Ende muss nach dem Anfang liegen'); return; } MC.bis = t > MC.w.dur - 0.05 ? null : t; }
  log('song-bereich', { art, t: +t.toFixed(2) }); mcInfo(); mcZeichnen();
}
$('muCutVon').onclick = () => mcBereichSetzen('von');
$('muCutBis').onclick = () => mcBereichSetzen('bis');
$('muCutZurueck').onclick = () => mcSpulen(mcT() - 5);
$('muCutSetzen').onclick = () => { if (MC && MC.w) mcCutSetzen(MC.audio && !MC.audio.paused ? mcEinrasten(mcT()) : mcT()); };
$('muCutPlay').onclick = () => {
  if (!MC || !MC.audio) return;
  if (MC.audio.paused) { if (MC.audio.ended || mcT() >= MC.w.dur - 0.05) mcSpulen(0); MC.audio.play().then(() => { $('muCutPlay').textContent = '❚❚'; requestAnimationFrame(mcSchleife); }).catch(() => toast('Abspielen nicht möglich')); }
  else { MC.audio.pause(); $('muCutPlay').textContent = '▶'; mcZeichnen(); }
};
const mcSchieben = (dt) => { if (!MC || MC.sel < 0) return; const t = clamp(MC.cuts[MC.sel] + dt, 0.05, MC.w.dur - 0.05); MC.cuts[MC.sel] = t; MC.cuts.sort((a, b) => a - b); MC.sel = MC.cuts.indexOf(t); mcInfo(); mcZeichnen(); };
$('muCutLinks').onclick = () => mcSchieben(-1 / MC_FPS);
$('muCutRechts').onclick = () => mcSchieben(1 / MC_FPS);
$('muCutWeg').onclick = () => { if (!MC || MC.sel < 0) return; MC.cuts.splice(MC.sel, 1); MC.sel = -1; mcInfo(); mcZeichnen(); };
$('muCutLeeren').onclick = () => {
  if (!MC || (!MC.cuts.length && MC.von == null && MC.bis == null) || !confirm('Alle Cuts und Anfang/Ende dieses Songs löschen?')) return;
  MC.cuts = []; MC.von = MC.bis = null; MC.sel = -1; mcInfo(); mcZeichnen();
};
$('muCutZoom').onclick = () => {
  if (!MC || !MC.w) return;
  const t = mcT(), z = MC.zoom >= 8 ? 1 : MC.zoom * 2;
  MC.zoom = z; MC.off = t - MC.w.dur / z / 2; mcOffKlemmen();
  $('muCutZoom').textContent = `🔍 ${z}×`; mcZeichnen();
};
$('muCutZu').onclick = () => muCutZu();
mcCv.addEventListener('pointerdown', (e) => {
  if (!MC || !MC.w) return;
  try { mcCv.setPointerCapture(e.pointerId); } catch { /* egal */ }
  const r = mcCv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
  if (MC.zoom > 1 && y > r.height - 22) {   // Übersichtsbalken: Ausschnitt dorthin
    MC.g = { art: 'blaettern' }; MC.off = (x / r.width) * MC.w.dur - MC.w.dur / MC.zoom / 2; mcOffKlemmen(); mcZeichnen(); return;
  }
  const griff = MC.von != null && Math.abs(mcXOf(MC.von) - x) < 16 ? 'von' : MC.bis != null && Math.abs(mcXOf(MC.bis) - x) < 16 ? 'bis' : null;
  if (griff) { MC.g = { art: griff, x0: e.clientX, moved: false }; return; }
  const i = MC.cuts.findIndex((t) => Math.abs(mcXOf(t) - x) < 16);
  MC.g = { art: i >= 0 ? 'cut' : 'kopf', x0: e.clientX, cut: i, moved: false };
  if (i >= 0) { MC.sel = i; mcZeichnen(); return; }
  MC.sel = -1; mcSpulen(mcTOf(x));
});
mcCv.addEventListener('pointermove', (e) => {
  if (!MC || !MC.g) return;
  const g = MC.g, r = mcCv.getBoundingClientRect(), x = e.clientX - r.left;
  if (g.art === 'blaettern') { MC.off = (x / r.width) * MC.w.dur - MC.w.dur / MC.zoom / 2; mcOffKlemmen(); mcZeichnen(); return; }
  if (Math.abs(e.clientX - g.x0) > 6) g.moved = true;
  if (!g.moved) return;
  if (g.art === 'von') { MC.von = clamp(mcTOf(x), 0, (MC.bis ?? MC.w.dur) - 0.2); mcInfo(); mcZeichnen(); return; }
  if (g.art === 'bis') { MC.bis = clamp(mcTOf(x), mcVon() + 0.2, MC.w.dur); mcInfo(); mcZeichnen(); return; }
  if (g.art === 'cut') {   // Cut ziehen
    MC.cuts[MC.sel] = clamp(mcTOf(x), 0.05, MC.w.dur - 0.05); mcZeichnen();
  } else mcSpulen(mcTOf(clamp(x, 0, r.width)));   // Abspielkopf ziehen – am Rand blättert die Ansicht mit
});
const mcLos = (e) => {
  if (!MC || !MC.g) return;
  const g = MC.g; MC.g = null;
  if (g.art === 'cut' && g.moved) { const t = MC.cuts[MC.sel]; MC.cuts.sort((a, b) => a - b); MC.sel = MC.cuts.indexOf(t); mcInfo(); }
  mcZeichnen();
};
mcCv.addEventListener('pointerup', mcLos); mcCv.addEventListener('pointercancel', mcLos);
window.addEventListener('resize', () => { if (MC && MC.w) mcGroesse(); });
$('btnMusik').onclick = () => muFenster();
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') muPruefen(false); });
setInterval(() => { if (document.visibilityState === 'visible') muPruefen(false); }, 180000);

/* ---------- Push-Benachrichtigung (Robert 13.11.) ----------
 * Statt WhatsApp: Die Home-Bildschirm-App (iPadOS ≥ 16.4) meldet ein Push-Abo beim Briefkasten an; liegen Musikvorschläge bereit,
 * schickt der Briefkasten einen Push ohne Inhalt und der Service Worker zeigt „🎵 Deine Musikvorschläge sind da“.
 * Erlaubnis braucht einen Fingertipp → nach dem ersten erfolgreichen Senden einmal fragen (und über Hilfe → „🔔 Benachrichtigungen“). */
const VAPID_PUBLIC = 'BObPoHO4RHwY1O9hCoh3PML2jPt2xCfLO5ozDzDvHMM3K6RG4EZ6OD0uvkDUoHNxTgMwauYFUZfo0ZGMCJRfc5Q';
const pushGeht = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
function vapidBytes() { const p = VAPID_PUBLIC + '='.repeat((4 - VAPID_PUBLIC.length % 4) % 4); return Uint8Array.from(atob(p.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)); }
async function pushAnmelden(still) {
  if (!pushGeht()) { if (!still) toast(/iPhone|iPad|Macintosh/.test(navigator.userAgent) && !standalone() ? 'Benachrichtigungen gehen nur in der App auf dem Home-Bildschirm' : 'Dieses Gerät kann keine Benachrichtigungen', 4000); return false; }
  try {
    const erlaubt = Notification.permission === 'granted' || (await Notification.requestPermission()) === 'granted';
    if (!erlaubt) { if (!still) toast('Benachrichtigungen nicht erlaubt (Einstellungen → Mitteilungen → Framepoint)', 4500); log('push-abgelehnt', {}); return false; }
    const reg = await navigator.serviceWorker.ready;
    const abo = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: vapidBytes() }));
    let n = 0;
    for (const l of await bkAlleLinks()) {
      const r = await fetch(`${l.url}/v1/push/abo?k=${encodeURIComponent(l.key)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(abo.toJSON()) }).catch(() => null);
      if (r && r.ok) n++;
    }
    log('push-angemeldet', { links: n });
    try { localStorage.setItem('fp-push', String(Date.now())); } catch { /* egal */ }
    if (!still) toast('🔔 Benachrichtigungen an – du bekommst Bescheid, sobald Musik da ist', 3500);
    return true;
  } catch (e) { log('push-fehler', { msg: String(e && e.message || e) }); if (!still) toast('Benachrichtigungen ließen sich nicht einschalten'); return false; }
}
// Einmal nach dem ersten erfolgreichen Senden fragen (Fingertipp nötig → eigenes Fenster mit Knopf)
function pushFragen() {
  if (!pushGeht() || Notification.permission !== 'default') return;
  try { if (localStorage.getItem('fp-push-gefragt')) return; localStorage.setItem('fp-push-gefragt', '1'); } catch { /* egal */ }
  modal(`<h2>🔔 Bescheid bekommen?</h2><p>Sobald Blue Tacit etwas Neues für dich hat – eine neue Version oder Musikvorschläge –, zeigt
    dein Gerät eine Mitteilung, auch wenn Framepoint gerade zu ist.</p><div class="row"><span class="grow"></span><button id="puNein">Nein danke</button><button id="puJa" class="primary">Ja, benachrichtigen</button></div>`, (b) => {
    b.querySelector('#puNein').onclick = closeModal;
    b.querySelector('#puJa').onclick = async () => { closeModal(); await pushAnmelden(false); };
  });
}
// Schon erlaubt → Abo still auffrischen (z. B. neuer Link auf diesem Gerät)
setTimeout(() => { if (pushGeht() && Notification.permission === 'granted') pushAnmelden(true); }, 4000);

/* ---------- Hilfe ---------- */
function help() {
  modal(`<h2>So geht’s</h2>
  <button id="mFeedback" class="primary fb-hilfe">💡 Feedback zum Tool geben</button>
  <p class="hint fb-hilfe-hint">Etwas unklar, fehlt etwas, nervt etwas? Mit Text, Sprachnachricht, Bildern (zum Einzeichnen) oder Video.</p><ul>
    <li><b>Timeline wischen</b> = spulen (Playhead bleibt in der Mitte). <b>Zwei Finger auseinander</b> = zoomen. Am PC: Mausrad spult, Strg+Mausrad zoomt.</li>
    <li><b>Shortlist-Sequenz (▶★):</b> antippen = dorthin springen. <b>Zwei Finger auseinander</b> = ranzoomen; dann wischen = spulen
      (Abspielkopf bleibt in der Mitte), zwei Finger zusammen = wieder alles sehen. Am PC: Strg+Mausrad zoomt.</li>
    <li><b>Spur antippen</b> = diese Kamera im Bild zeigen. Gleichzeitige Aufnahmen liegen übereinander.</li>
    <li><b>IN</b> / <b>OUT</b> setzen die Auswahl am Playhead (Tasten I / O). OUT schließt das aktuelle Bild ein.</li>
    <li><b>Gelben Rand ziehen</b> = In/Out verschieben. <b>Lange draufhalten</b> = Lupe: jede Fingerbewegung = 1 Bild.</li>
    <li>In der Seitenleiste: −1 / +1 Bild, Sterne, Text, Sprachnotizen (🎙, Taste N).</li>
    <li><b>⚑ Marker</b> = Notiz zu einer Stelle ohne Clip-Auswahl (z. B. „ab hier Essen“).</li>
    <li><b>Spurname antippen</b> = Spur verschieben, falls die Kamera-Uhr falsch ging.</li>
    <li>Lücken ohne Aufnahme sind auf 2 s gekürzt (gestrichelt, mit echter Dauer).</li>
    <li><b>Lange auf die Timeline oder aufs Video drücken</b> = IN am Abspielzeiger, nochmal lange drücken = OUT. Beliebig viele Stellen pro Clip; alles außerhalb wird ausgegraut. Lange auf einen gelben Rand drücken = Lupe zum Feinjustieren.</li>
    <li><b>Shortlist | Edit</b> oben: <b>Shortlist</b> = Footage sichten. <b>Edit</b> = eine Schnittversion dieses Drehs ansehen und kommentieren. Mit <b>Edit ▾</b> Versionen wählen oder importieren (im Ordner <i>Versionen</i> Video + gleichnamige .json auswählen). Jede Version hat eigene Kommentare, Cut-Takes, Position und Rückgängig. Die Spur zeigt die Shots der Version: blau = änderbar, schraffiert = gesperrt (kommentierbar). ⏮ ⏭ springen von Shot zu Shot. Rechts: Shot am Abspielzeiger mit <b>★ 1–3</b> oder <b>✕ Muss raus</b> (rot, nur Markierung – es wird nichts entfernt) bewerten, Tasten 1–3 / X.</li>
    <li><b>Schnittversion prüfen</b> (Startseite): ein fertiges Video laden. <b>✂</b> in der Leiste öffnet den Cut-Takt: <b>▶</b> startet die Takt-Aufnahme nach 3-2-1, <b>✂</b> setzt Cuts (ohne Aufnahme: ein einzelner Cut am Abspielzeiger), rotes <b>■</b> stoppt. Jede Aufnahme ist ein Take (gelbe Striche); neuere Takes ersetzen ältere in ihrem Bereich. Take antippen → ✕ löscht. Am PC: B = Aufnahme, C = Cut, V = Stopp.</li>
    <li><b>● Voice-over</b> (roter Punkt, nur in Schnittversionen): Abspielzeiger dorthin, wo die Stimme beginnen soll, Punkt antippen. Das Video startet 3 s vorher und zählt 3-2-1, dann sprichst du. Punkt oder ■ beendet. Ist der Film vorher zu Ende, bleibt das letzte Bild stehen und die Aufnahme läuft weiter, bis du sie beendest. Danach anhören, neu aufnehmen oder verschieben. Der Filmton ist beim Sprechen aus, mit Kopfhörern kannst du ihn über <b>🎧</b> einschalten.</li>
    <li><b>▶★ Shortlist abspielen</b>: spielt nur deine In/Out-Stellen nacheinander; oben ★★★ zum Bewerten (Taste 1–3), ⏮ ⏭ = vorige/nächste Stelle, Play/Pause beendet.</li>
    <li><b>💬 Kommentar-Zeile</b> unter den Spuren antippen = Marker am Abspielzeiger + Sprachnotiz startet sofort (🎙 nochmal = Ende). Vorhandenen Kommentar antippen = auswählen. Bereich kommentieren: IN/OUT setzen + Notiz – bei Schnittversionen wird der Bereich dunkler.</li>
    <li>Die Zeile <b>„🎙 Notiz zu …“</b> zeigt immer, wohin die nächste Sprachnotiz geht. Eintrag in der Shortlist oder auf der Timeline antippen = auswählen.</li>
    <li><b>↶</b> oben rechts = Rückgängig (auch Löschen), <b>↷</b> = Wiederholen.</li>
    <li><b>⛶ Vollbild</b>: Video bildschirmfüllend, Timeline durchsichtig darüber. <b>•••</b> klappt die Knöpfe aus. Aufs Video tippen = Play/Pause.</li>
    <li>Am PC: Leertaste = Play, ←/→ = ±1 Bild, Shift+←/→ = ±1 s, M = Marker, F = Vollbild, Strg+Z = Rückgängig.</li>
    <li>Alles wird automatisch auf diesem Gerät gespeichert. <b>Speichern</b> erstellt eine Datei mit deinem Stand; mit <b>Öffnen</b> machst du damit weiter – auch auf einem anderen Gerät, ohne Internet. Die Datei bekommt auch Claude.</li>
  </ul><p class="hint">Framepoint ${APP_VERSION} · Blue Tacit Productions</p>
  <div class="row"><button id="mLog">Log ansehen</button><button onclick="location.href='labor/sync.html'">Sync-Test (Labor)</button><span class="grow"></span><button class="primary" onclick="closeModal()">OK</button></div>`,
  (b) => { b.querySelector('#mLog').onclick = showLog; b.querySelector('#mFeedback').onclick = () => fbFenster(); });
}

/* ---------- Tool-Feedback (Robert 14.11., v4.9x) ----------
 * Hilfe → „💡 Feedback zum Tool“: Text, Sprachnachricht, Bilder (vor dem Hochladen bemalen) und Videos zur Verbesserung von Framepoint.
 * Geht NICHT in den Projekt-Briefkasten (kein Stand, kein OneDrive-Eingang), sondern an /v1/feedback → der Wächter stellt es dem
 * Framepoint-Entwicklungschat zu. Der Link-Schlüssel des Geräts dient nur als Absender-Nachweis. Entwurf bleibt bis zum Senden (im Speicher). */
const FB_TEIL = 19 * 1024 * 1024, FB_MAX = 4 * FB_TEIL, FB_ANZ = 6;
let FB = null, fbRec = null;
const fbGroesse = (b) => (b < 1e6 ? Math.max(1, Math.round(b / 1e3)) + ' KB' : mbGb(b));
const fbEntwurf = () => (FB = FB || { id: uid() + uid(), text: '', anhaenge: [] });
async function fbLinkWaehlen() {
  const eigen = S.proj ? await projPid(S.proj).then(bkLink).catch(() => null) : null;
  return (eigen && eigen.key ? eigen : (await bkAlleLinks())[0]) || null;
}
function fbFenster() {
  const f = fbEntwurf();
  const art = { audio: '🎙 Sprachnachricht', bild: '🖼 Bild', video: '🎬 Video' };
  modal(`<h2>💡 Feedback zum Tool</h2>
    <p class="hint">Was fehlt, was nervt, was ist unklar? Das geht direkt an Blue Tacit, um Framepoint zu verbessern – nicht in dein Projekt.</p>
    <textarea id="fbText" rows="4" class="fb-text" placeholder="Schreib hier, was dir auffällt …">${esc(f.text)}</textarea>
    <div class="fb-knoepfe">
      <button id="fbRec" class="${fbRec ? 'rec' : ''}">${fbRec ? '■ Aufnahme beenden' : '🎙 Sprachnachricht'}</button>
      <button id="fbBild">📷 Bild</button><button id="fbVideo">🎬 Video</button>
      <input id="fbBildIn" type="file" accept="image/*" multiple hidden><input id="fbVideoIn" type="file" accept="video/*" hidden>
    </div>
    <div class="fb-liste">${f.anhaenge.map((a, i) => `<div class="fb-anhang fb-${a.art}">
      ${a.art === 'bild' ? `<img src="${a.url}" alt="">` : a.art === 'audio' ? `<audio controls src="${a.url}"></audio>` : `<video src="${a.url}#t=0.1" muted playsinline preload="metadata"></video>`}
      <div class="fb-info">${art[a.art] || '📎'}${a.bemalt ? ' · ✏️' : ''}<br><span class="hint">${fbGroesse(a.blob.size)}${a.dauer ? ' · ' + Math.round(a.dauer) + ' s' : ''}</span></div>
      ${a.art === 'bild' ? `<button data-fbmal="${i}" title="Einzeichnen">✏️</button>` : ''}<button data-fbweg="${i}" class="danger" title="Entfernen">✕</button></div>`).join('')}</div>
    <div id="fbFortschritt" class="progress hidden"><div></div></div>
    <div class="row"><button id="fbZu">Schließen</button><span class="grow"></span><button id="fbSenden" class="primary">Senden</button></div>`, (b) => {
    const t = b.querySelector('#fbText'); t.oninput = () => { f.text = t.value; };
    b.querySelector('#fbRec').onclick = () => fbAufnahme();
    b.querySelector('#fbBild').onclick = () => (f.anhaenge.length >= FB_ANZ ? toast(`Höchstens ${FB_ANZ} Anhänge`) : b.querySelector('#fbBildIn').click());
    b.querySelector('#fbVideo').onclick = () => (f.anhaenge.length >= FB_ANZ ? toast(`Höchstens ${FB_ANZ} Anhänge`) : b.querySelector('#fbVideoIn').click());
    b.querySelector('#fbBildIn').onchange = (e) => fbDateien([...e.target.files], 'bild');
    b.querySelector('#fbVideoIn').onchange = (e) => fbDateien([...e.target.files], 'video');
    b.querySelectorAll('[data-fbweg]').forEach((x) => { x.onclick = () => { const a = f.anhaenge.splice(+x.dataset.fbweg, 1)[0]; if (a) URL.revokeObjectURL(a.url); fbFenster(); }; });
    b.querySelectorAll('[data-fbmal]').forEach((x) => { x.onclick = () => fbMalen(f.anhaenge[+x.dataset.fbmal], []); });
    b.querySelector('#fbZu').onclick = () => { if (f.text.trim() || f.anhaenge.length) toast('Entwurf bleibt, bis du ihn sendest', 2000); closeModal(); };
    b.querySelector('#fbSenden').onclick = () => fbSenden();
  });
}
function fbDateien(files, art) {
  const f = fbEntwurf(), neu = [];
  for (const d of files) {
    if (f.anhaenge.length + neu.length >= FB_ANZ) { toast(`Höchstens ${FB_ANZ} Anhänge`); break; }
    if (art === 'video' && d.size > FB_MAX) { toast(`Video zu groß (${mbGb(d.size)}, höchstens ${mbGb(FB_MAX)}) – bitte kürzer aufnehmen`, 4500); continue; }
    if (art === 'bild' && d.size > 60e6) { toast('Bild zu groß'); continue; }
    neu.push({ n: uid(), art, mime: d.type || (art === 'video' ? 'video/mp4' : 'image/jpeg'), name: d.name || '', blob: d, url: URL.createObjectURL(d) });
  }
  if (!neu.length) { fbFenster(); return; }
  f.anhaenge.push(...neu);
  log('feedback-anhang', { art, n: neu.length });
  if (art === 'video') neu.forEach((a) => { const v = document.createElement('video'); v.preload = 'metadata'; v.onloadedmetadata = () => { a.dauer = v.duration; }; v.src = a.url; });
  if (art === 'bild') fbMalen(neu[0], neu.slice(1)); else fbFenster();
}
// Zeichnen auf dem Bild (Robert: „vor dem Hochladen was einzeichnen“) – Striche bleiben am Anhang, nochmal ✏️ = weiter bemalen
function fbMalen(a, rest) {
  if (!a) { fbFenster(); return; }
  if (!a.orig) a.orig = a.blob;
  const img = new Image(), ou = URL.createObjectURL(a.orig);
  img.onerror = () => { URL.revokeObjectURL(ou); toast('Bild ließ sich nicht öffnen'); fbFenster(); };
  img.onload = () => {
    const sk = Math.min(1, 2400 / Math.max(img.naturalWidth, img.naturalHeight));
    const W = Math.round(img.naturalWidth * sk), H = Math.round(img.naturalHeight * sk);
    const striche = a.striche || [];
    let farbe = a.farbe || '#ff453a', dicke = a.dicke || 0.008, zug = null;
    modal(`<h2>✏️ Einzeichnen</h2><p class="hint">Mit dem Finger markieren, was du meinst – z. B. einkreisen oder Pfeil.${rest.length ? ` Danach noch ${rest.length} Bild${rest.length > 1 ? 'er' : ''}.` : ''}</p>
      <div class="fb-mal"><canvas id="fbC" width="${W}" height="${H}"></canvas></div>
      <div class="fb-werkzeug">${['#ff453a', '#ffd60a', '#30d158', '#ffffff'].map((c) => `<button data-farbe="${c}" class="fb-farbe${c === farbe ? ' an' : ''}" style="background:${c}" aria-label="Farbe"></button>`).join('')}
        <span class="grow"></span><button id="fbZurueck" title="Rückgängig">↶</button></div>
      <div class="fb-werkzeug fb-staerke">
        <button data-dicke="0.004" class="fb-dicke${dicke < 0.006 ? ' an' : ''}">dünn</button><button data-dicke="0.008" class="fb-dicke${dicke >= 0.006 && dicke < 0.012 ? ' an' : ''}">mittel</button><button data-dicke="0.016" class="fb-dicke${dicke >= 0.012 ? ' an' : ''}">dick</button></div>
      <div class="row"><button id="fbOhne">${striche.length ? 'Alles weg' : 'Ohne Zeichnung'}</button><span class="grow"></span><button id="fbFertig" class="primary">Fertig</button></div>`, (b) => {
      const c = b.querySelector('#fbC'), g = c.getContext('2d');
      const zeichne = (s) => { g.strokeStyle = s.farbe; g.lineWidth = s.dicke * Math.max(W, H); g.lineCap = g.lineJoin = 'round';
        g.beginPath(); s.p.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); if (s.p.length === 1) g.lineTo(s.p[0][0] + 0.1, s.p[0][1]); g.stroke(); };
      const alles = () => { g.drawImage(img, 0, 0, W, H); striche.forEach(zeichne); };
      alles();
      const pt = (e) => { const r = c.getBoundingClientRect(); return [(e.clientX - r.left) * W / r.width, (e.clientY - r.top) * H / r.height]; };
      c.onpointerdown = (e) => { e.preventDefault(); try { c.setPointerCapture(e.pointerId); } catch { /* egal */ } zug = { farbe, dicke, p: [pt(e)] }; striche.push(zug); zeichne(zug); };
      c.onpointermove = (e) => { if (!zug) return; const p = pt(e), q = zug.p[zug.p.length - 1]; zug.p.push(p);
        g.strokeStyle = zug.farbe; g.lineWidth = zug.dicke * Math.max(W, H); g.lineCap = 'round'; g.beginPath(); g.moveTo(q[0], q[1]); g.lineTo(p[0], p[1]); g.stroke(); };
      c.onpointerup = c.onpointercancel = () => { zug = null; };
      b.querySelectorAll('[data-farbe]').forEach((x) => { x.onclick = () => { farbe = a.farbe = x.dataset.farbe; b.querySelectorAll('[data-farbe]').forEach((y) => y.classList.toggle('an', y === x)); }; });
      b.querySelectorAll('[data-dicke]').forEach((x) => { x.onclick = () => { dicke = a.dicke = +x.dataset.dicke; b.querySelectorAll('[data-dicke]').forEach((y) => y.classList.toggle('an', y === x)); }; });
      b.querySelector('#fbZurueck').onclick = () => { striche.pop(); alles(); };
      const weiter = () => { URL.revokeObjectURL(ou); rest.length ? fbMalen(rest[0], rest.slice(1)) : fbFenster(); };
      b.querySelector('#fbOhne').onclick = () => { striche.length = 0; a.striche = []; a.bemalt = false; alles(); fbBildFertig(a, c, weiter); };
      b.querySelector('#fbFertig').onclick = () => { a.striche = striche; a.bemalt = striche.length > 0; fbBildFertig(a, c, weiter); };
    });
  };
  img.src = ou;
}
function fbBildFertig(a, c, weiter) {   // als JPEG (auch HEIC/PNG vereinheitlicht, max. 2400 px)
  c.toBlob((bl) => {
    if (bl) { URL.revokeObjectURL(a.url); a.blob = bl; a.mime = 'image/jpeg'; a.url = URL.createObjectURL(bl); }
    log('feedback-bild', { bemalt: !!a.bemalt, kb: Math.round(a.blob.size / 1024) });
    weiter();
  }, 'image/jpeg', 0.88);
}
async function fbAufnahme() {
  if (fbRec) { fbRec.stop(); return; }
  if (rec || recStarting || pnRec) { toast('Erst die andere Sprachnotiz beenden'); return; }
  if (fbEntwurf().anhaenge.length >= FB_ANZ) { toast(`Höchstens ${FB_ANZ} Anhänge`); return; }
  stopPlay();
  const mime = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m));
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  catch (e) { log('mikro-fehler', { name: e.name, wo: 'feedback' }); toast('Kein Mikrofonzugriff – in den Einstellungen erlauben'); return; }
  let r;
  try { r = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: 64000 }); }
  catch (e) { stream.getTracks().forEach((x) => x.stop()); toast('Aufnahme nicht möglich'); return; }
  const chunks = [], t0 = Date.now();
  r.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  r.onstop = () => {
    stream.getTracks().forEach((x) => x.stop());
    fbRec = null;
    const blob = new Blob(chunks, { type: r.mimeType || mime || 'audio/mp4' });
    if (blob.size) fbEntwurf().anhaenge.push({ n: uid(), art: 'audio', mime: blob.type, name: '', blob, url: URL.createObjectURL(blob), dauer: (Date.now() - t0) / 1000 });
    log('feedback-sprachnachricht', { s: ((Date.now() - t0) / 1000).toFixed(1) });
    if ($('fbText')) fbFenster(); else toast('🎙 Sprachnachricht im Feedback-Entwurf ✓', 2200);
  };
  fbRec = r; r.start(); log('feedback-aufnahme-start', {});
  const k = $('fbRec'); if (k) { k.classList.add('rec'); k.textContent = '■ Aufnahme beenden'; }
}
async function fbSenden() {
  const f = fbEntwurf();
  if (fbRec) { toast('Erst die Aufnahme beenden'); return; }
  if (!f.text.trim() && !f.anhaenge.length) { toast('Schreib etwas oder häng etwas an'); return; }
  const link = await fbLinkWaehlen();
  if (!link) {
    modal(`<h2>💡 Feedback</h2><p>Zum Senden braucht Framepoint auf diesem Gerät einen Blue-Tacit-Link (den du von Blue Tacit bekommen hast).
      Öffne ihn einmal, dann klappt es. Dein Entwurf bleibt so lange erhalten.</p><div class="row"><button id="fbZurueck2" class="primary">Zurück zum Entwurf</button></div>`,
    (b) => { b.querySelector('#fbZurueck2').onclick = fbFenster; });
    return;
  }
  const btn = $('fbSenden'), fp = $('fbFortschritt');
  btn.disabled = true; btn.textContent = 'Wird gesendet …'; fp.classList.remove('hidden');
  const gesamt = f.anhaenge.reduce((s, a) => s + a.blob.size, 0);
  const q = (o) => Object.entries(o).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  const teileVon = (a) => Math.max(1, Math.ceil(a.blob.size / FB_TEIL));
  let fertig = 0;
  try {
    for (const a of f.anhaenge) {
      const teile = teileVon(a);
      for (let i = 1; i <= teile; i++) {
        const stueck = a.blob.slice((i - 1) * FB_TEIL, i * FB_TEIL, a.mime);
        const r = await fetch(`${link.url}/v1/feedback/anhang?${q({ k: link.key, f: f.id, n: a.n, teil: i, teile })}`,
          { method: 'POST', headers: { 'content-type': a.mime || 'application/octet-stream' }, body: stueck });
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).fehler || 'HTTP ' + r.status);
        fertig += stueck.size; fp.firstElementChild.style.width = Math.round(fertig / (gesamt || 1) * 95) + '%';
      }
    }
    const body = { text: f.text, anhaenge: f.anhaenge.map((a) => ({ n: a.n, art: a.art, mime: a.mime, name: a.name, bytes: a.blob.size, teile: teileVon(a), dauer: a.dauer, bemalt: !!a.bemalt })),
      app: APP_VERSION, geraet: navigator.userAgent.slice(0, 200), projekt: S.proj ? S.proj.meta.name : '',
      ansicht: $('editor').classList.contains('hidden') ? 'Startseite' : 'Projekt', bildschirm: `${innerWidth}×${innerHeight}` };
    const r = await fetch(`${link.url}/v1/feedback?${q({ k: link.key, f: f.id })}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) throw new Error(j.fehler || 'HTTP ' + r.status);
    log('feedback-gesendet', { anhaenge: body.anhaenge.length, bytes: gesamt });
    f.anhaenge.forEach((a) => URL.revokeObjectURL(a.url)); FB = null;
    modal(`<h2>💡 Danke!</h2><p>Dein Feedback ist bei Blue Tacit angekommen${gesamt ? ` (${mbGb(gesamt)})` : ''}. Wir schauen es uns an und verbessern Framepoint damit.</p>
      <div class="row"><button class="primary" onclick="closeModal()">OK</button></div>`);
  } catch (e) {
    const m = String((e && e.message) || e);
    log('feedback-fehler', { msg: m });
    if (!$('fbSenden')) return;
    btn.disabled = false; btn.textContent = 'Nochmal senden'; fp.classList.add('hidden');
    toast(m === 'Tageslimit erreicht' ? 'Heute schon sehr viel gesendet – bitte morgen nochmal' : m === 'Link ungültig oder gesperrt' ? 'Dein Link ist gesperrt – bitte Robert Bescheid geben'
      : 'Senden ging nicht – Internet prüfen und nochmal tippen. Dein Entwurf bleibt.', 4500);
  }
}

/* ---------- Bedienung ---------- */
let lastToggle = 0;
const ACT = {
  play: () => {
    const now = performance.now();
    if (now - lastToggle < 400) { log('play-doppelt-ignoriert'); return; } // iOS: Tipp + nachgereichter Klick
    lastToggle = now;
    return S.playing ? stopPlay() : play();
  },
  backF: () => stepFrames(-1), fwdF: () => stepFrames(1),
  back1s: () => jumpSec(-1), fwd1s: () => jumpSec(1),
  prevClip: () => { if (reelMove(-1)) return; stopPlay(); const c = prevClipStart(S.T); if (c) { S.T = c.s; showFrame(true); requestDraw(); save(); } },
  nextClip: () => { if (reelMove(1)) return; stopPlay(); const c = nextClipStart(S.T); if (c) { S.T = c.s; showFrame(true); requestDraw(); save(); } },
  in: markIn, out: markOut, marker: addMarker, rec: toggleRec,
  mute: () => { S.muted = !S.muted; if (!VO) video.muted = S.muted; updateMute(); },
  vo: () => voKnopf(),
  undo, redo,
  fs: () => toggleFS(),
  cutmode: () => toggleCutMode(),
  cutstop: () => stopCutRec(),
  cutrec: () => startCutCountdown(),
  cutnotiz: () => cutKommentar(),
  reel: () => (reel ? endReel(true) : playShortlist()),
  more: () => { document.body.classList.toggle('fs-open'); sternSchluessel = ''; sternZeichnen(); },
};
function updateMute() { document.querySelectorAll('[data-act=mute]').forEach((b) => { b.textContent = S.muted ? '🔇' : '🔊'; }); }
document.querySelectorAll('#reelBar [data-star]').forEach((b) => b.addEventListener('click', () => setStars(+b.dataset.star)));
document.querySelectorAll('button[data-act]').forEach((b) => b.addEventListener('click', () => {
  if (typeof SL !== 'undefined' && SL) return; // Verschiebe-Modus: globale Aktionen gesperrt (F15)
  log('knopf', { act: b.dataset.act }); ACT[b.dataset.act]();
}));
// Aufs Video tippen = Play/Pause
let vPress = null;
// Vollbild (Robert 13.11.): im Bild nach unten wischen = Bedienung unten ausblenden, nach oben = einblenden;
// links/rechts wischen spult durchs Footage wie die Zeitleiste (auch bei ausgeblendeter Bedienung).
$('videoWrap').addEventListener('pointerdown', (e) => {
  if (e.target.closest('button') || (typeof SL !== 'undefined' && SL)) return;
  if (VO) { voStopp(); return; }
  vPress = { x: e.clientX, y: e.clientY, long: false, art: null, d0: r2d(S.T), war: S.playing };
  try { $('videoWrap').setPointerCapture(e.pointerId); } catch { /* egal */ }
  vPress.timer = setTimeout(() => { if (vPress && !vPress.art) { vPress.long = true; log('knopf', { act: 'video-lang' }); markAtPlayhead(); } }, MARK_LONGPRESS_MS);
});
$('videoWrap').addEventListener('pointermove', (e) => {
  if (!vPress) return;
  const dx = e.clientX - vPress.x, dy = e.clientY - vPress.y;
  if (!vPress.art) {
    if (Math.hypot(dx, dy) <= 10) return;
    clearTimeout(vPress.timer);
    if (!S.fs || vPress.long) { vPress = null; return; }
    vPress.art = Math.abs(dx) > Math.abs(dy) ? 'spulen' : 'hochrunter';
    if (vPress.art === 'spulen') stopPlay();
  }
  if (vPress.art === 'spulen') { S.T = d2r(clamp(vPress.d0 - dx / S.pps, -1, S.axis.total + 1)); showFrame(false); requestDraw(); }
});
$('videoWrap').addEventListener('pointerup', (e) => {
  if (!vPress) return; clearTimeout(vPress.timer); e.preventDefault();
  const dy = e.clientY - vPress.y;
  if (vPress.art === 'spulen') { showFrame(true); save(); log('video-spulen', {}); }
  else if (vPress.art === 'hochrunter') { if (dy > 40) uiWeg(true); else if (dy < -40) uiWeg(false); }
  else if (!vPress.long) { log('knopf', { act: 'video-tap' }); ACT.play(); }
  vPress = null;
});
/* ---------- Handy quer = automatisch Vollbild, ••• = Sterne (v5.9a, Robert 18.12.) ----------
 * Quer halten schaltet dasselbe Vollbild ein wie ⛶ (hochkant wieder aus, wenn es automatisch kam). Am Handy klappt ••• im Vollbild
 * nicht mehr die Knopfleiste aus (passt nicht auf den Bildschirm), sondern öffnet die große Sterne-Auswahl. Sie schreibt wie bisher:
 * Edit → Bewertung des Shots am Abspielzeiger (★ 1–3, ✕ Muss raus), „▶★“-Abspielen → Stelle, sonst gewählter Bereich. */
const QUER = matchMedia('(orientation: landscape) and (max-height: 500px)');
const editorOffen = () => !$('editor').classList.contains('hidden') && !!S.state;
function querAuto() {
  if (QUER.matches && editorOffen() && !S.fs) { toggleFS(true); S.fsAuto = true; log('quer-vollbild', { an: true }); }
  else if (!QUER.matches && S.fs && S.fsAuto) { toggleFS(false); log('quer-vollbild', { an: false }); }
  if (!S.fs) S.fsAuto = false;
}
QUER.addEventListener('change', querAuto);
function querZiel() {
  if (!S.state) return null;
  if (S.ver && !reel) {
    const sg = shotNow(); if (!sg) return null;
    const b = (S.state.bewertungen || {})[sg.shot.id];
    return { titel: `Shot ${+sg.shot.nr} · ${shotName(sg.shot)}`, wert: b ? b.wert : 0, rot: true };
  }
  const s = (reel && reel.list[reel.i]) || S.curSel;
  if (!s || s.kind !== 'range') return null;
  return { titel: reel ? `Stelle ${reel.i + 1} von ${reel.list.length}` : 'Gewählter Bereich', wert: s.stars || 0, rot: false };
}
// v5.9c (Robert 18.12.): kein Extra-Menü – ••• klappt im Vollbild die Knopfleiste aus, am Handy quer mit Sterne-Reihe. Die Reihe zeigt und
// schreibt immer die Bewertung der Szene am Abspielzeiger; Spulen, Abspielen, Zeitleiste bleiben normal bedienbar.
let sternSchluessel = '';
function sternZeichnen() {
  const L = $('tpSterne');
  if (!L || !S.fs || !document.body.classList.contains('fs-open') || !QUER.matches) { sternSchluessel = ''; return; }
  const z = querZiel(), key = z ? `${z.titel}|${z.wert}|${z.rot}` : '-';
  if (key === sternSchluessel) return;
  sternSchluessel = key;
  L.innerHTML = [1, 2, 3].map((n) => `<button data-s="${n}" class="stern${z && z.wert !== 'rot' && z.wert >= n ? ' on' : ''}"${z ? '' : ' disabled'} aria-label="${n} Stern${n > 1 ? 'e' : ''}">★</button>`).join('')
    + (z && z.rot ? `<button data-s="rot" class="rot${z.wert === 'rot' ? ' on' : ''}">✕ Muss raus</button>` : '')
    + (z ? '' : '<span class="tp-hint">erst eine In/Out-Stelle wählen</span>');
  L.querySelectorAll('[data-s]').forEach((b) => b.onclick = (e) => {
    e.stopPropagation();
    const v = b.dataset.s;
    if (v === 'rot') rateShot('rot'); else setStars(+v);
    log('knopfleiste-bewertung', { wert: v });
    sternSchluessel = ''; sternZeichnen();
  });
}
setInterval(sternZeichnen, 200);
$('videoWrap').addEventListener('pointercancel', () => { if (vPress) clearTimeout(vPress.timer); vPress = null; });
function uiWeg(weg) {
  if (weg && !S.fs) return;
  document.body.classList.toggle('ui-weg', !!weg);
  log('vollbild-ui', { weg: !!weg });
  if (weg) toast('Bedienung ausgeblendet – nach oben wischen holt sie zurück', 1800);
}
$('uiGriff').onclick = () => uiWeg(false);
$('videoWrap').addEventListener('contextmenu', (e) => e.preventDefault());
// ✂ reagiert schon beim Berühren (nicht erst beim Loslassen) – sonst hinkt der Takt hinterher
$('btnCut').addEventListener('pointerdown', (e) => { e.preventDefault(); cutTap(); });

/* ---------- Vollbild ---------- */
function toggleFS(on = !S.fs) {
  S.fs = on; if (!on) S.fsAuto = false;

  S.fsEndeGewollt = !on;
  document.body.classList.toggle('fs', on);
  if (!on) document.body.classList.remove('fs-open', 'ui-weg');
  const el = document.documentElement;
  try {
    if (on && !document.fullscreenElement && el.requestFullscreen) el.requestFullscreen().catch(() => {});
    else if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  } catch { /* iPhone: kein Fullscreen-API – reicht als App ohnehin */ }
  log('vollbild', { an: on });
  setTimeout(resizeCanvas, 60); setTimeout(resizeCanvas, 400);
}
// v5.1 (Robert 14.11.): Am iPad beendet das System-Wischen nach unten das Browser-Vollbild, obwohl man nur die Bedienung wegziehen
// wollte. Auf Touch-Geräten bleibt Framepoints Vollbild deshalb stehen und die Bedienung wird ausgeblendet; beenden nur mit ⤡.
const TOUCH = matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 1;
document.addEventListener('fullscreenchange', () => {
  if (document.fullscreenElement || !S.fs) return;
  if (TOUCH && !S.fsEndeGewollt) { log('vollbild-system-ende', {}); uiWeg(true); return; }
  toggleFS(false);
});
// Nach unten wischen auf der Bedienung (Zeitleiste, Knöpfe) blendet sie aus – wie im Bild
let uiWisch = null;
document.addEventListener('pointerdown', (e) => {
  uiWisch = S.fs && !document.body.classList.contains('ui-weg') && e.target.closest('.tl-wrap, .seq-wrap, .transport, .fs-mini, .tc')
    && !e.target.closest('button, input, select, textarea') ? { x: e.clientX, y: e.clientY, t: performance.now() } : null;
}, true);
document.addEventListener('pointerup', (e) => {
  if (!uiWisch) return;
  const dx = e.clientX - uiWisch.x, dy = e.clientY - uiWisch.y, schnell = performance.now() - uiWisch.t < 600;
  uiWisch = null;
  if (schnell && dy > 70 && Math.abs(dx) < dy * 0.5) uiWeg(true);
}, true);

/* ---------- Log ansehen ---------- */
function showLog() {
  const txt = LOG.slice(-400).map(logLine).join('\n');
  modal(`<h2>Log</h2><p class="hint">${LOG.length} Einträge. Bei Problemen „Teilen“ und mir die Datei schicken – sie steckt auch in jeder Speicherdatei.</p>
    <pre class="logbox">${esc(txt)}</pre>
    <div class="row"><button id="lLive">${S.liveLog ? 'Live-Log aus' : 'Live-Log an'}</button><button id="lClr" class="ghost danger">Leeren</button>
    <span class="grow"></span><button id="lShare" class="primary">Teilen / Sichern</button><button id="lOk">Schließen</button></div>`, (b) => {
    const pre = b.querySelector('.logbox'); pre.scrollTop = pre.scrollHeight;
    b.querySelector('#lOk').onclick = closeModal;
    b.querySelector('#lClr').onclick = () => { LOG.length = 0; logDirty = true; log('log-geleert'); showLog(); };
    b.querySelector('#lLive').onclick = () => { S.liveLog = !S.liveLog; $('liveLog').classList.toggle('hidden', !S.liveLog); renderLiveLog(); closeModal(); };
    b.querySelector('#lShare').onclick = () => {
      const d = new Date();
      const name = `framepoint_log_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.txt`;
      const file = new File([`Framepoint ${APP_VERSION}\n${navigator.userAgent}\n\n` + LOG.map(logLine).join('\n')], name, { type: 'text/plain' });
      if (matchMedia('(pointer: coarse)').matches && navigator.canShare && navigator.canShare({ files: [file] })) navigator.share({ files: [file] }).catch(() => {});
      else { const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; a.click(); }
    };
  });
}
document.addEventListener('keydown', (e) => {
  if ($('editor').classList.contains('hidden') || e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
  if (typeof SL !== 'undefined' && SL) return; // Verschiebe-Modus hat eigene Tasten (slip.js)
  const k = e.key.toLowerCase();
  if (k === ' ') { e.preventDefault(); ACT.play(); }
  else if (k === 'arrowleft') e.shiftKey ? ACT.back1s() : ACT.backF();
  else if (k === 'arrowright') e.shiftKey ? ACT.fwd1s() : ACT.fwdF();
  else if (k === 's' && (e.ctrlKey || e.metaKey)) saveFile();
  else if (k === 'z' && (e.ctrlKey || e.metaKey)) (e.shiftKey ? redo() : undo());
  else if (k === 'y' && (e.ctrlKey || e.metaKey)) redo();
  else if (k === 'f') toggleFS();
  else if (k === 'c' && CUT.mode) cutTap();
  else if (k === 'b' && CUT.mode) startCutCountdown();
  else if (k === 'r') ACT.reel();
  else if (k === '1' || k === '2' || k === '3') setStars(+k);
  else if (k === 'v' && CUT.mode) stopCutRec();
  else if (k === 'x' && S.ver) rateShot('rot');
  else if (k === 'escape' && S.fs) toggleFS(false);
  else if (k === 'i') ACT.in(); else if (k === 'o') ACT.out(); else if (k === 'm') ACT.marker(); else if (k === 'n') ACT.rec();
  else if (k === 'arrowup') { const i = S.tracks.findIndex((t) => t.id === S.activeTrack); S.activeTrack = S.tracks[Math.max(0, i - 1)].id; showFrame(true); requestDraw(); }
  else if (k === 'arrowdown') { const i = S.tracks.findIndex((t) => t.id === S.activeTrack); S.activeTrack = S.tracks[Math.min(S.tracks.length - 1, i + 1)].id; showFrame(true); requestDraw(); }
  else return;
  e.preventDefault();
});
$('btnBack').onclick = showHome;
$('btnSave').onclick = saveFile;
$('openInput').onchange = (e) => { if (e.target.files[0]) openSaveFile(e.target.files[0]); e.target.value = ''; };
$('homeOpenInput').onchange = (e) => { if (e.target.files[0]) openSaveFileFromHome(e.target.files[0]); e.target.value = ''; };
$('btnHelp').onclick = help; $('btnHelp2').onclick = help;
$('btnPaste').onclick = () => bkLinkEinfuegen();   // Link für die Home-Bildschirm-App (iOS öffnet Links nur im Browser)
// Jede Dateiauswahl protokollieren (öffnen / Auswahl angekommen) und Fehler sichtbar machen statt still abzubrechen
const auswahlLog = (wo, fs) => log('datei-auswahl', { wo, n: fs.length, dateien: fs.slice(0, 6).map((f) => `${f.name} (${(f.size / 1e6).toFixed(1)} MB)`) });
const sichtbar = (wo) => (e) => { log('import-fehler', { wo, msg: String(e && e.message || e) }); closeModal(); toast(`Import abgebrochen: ${e && e.message || e}`, 6000); };
// iPad-Log 07.11. 23:19: sechs Antipper in 1,4 s öffneten mehrere Auswahlen übereinander, danach startete iOS die App neu
// (app-start ohne datei-auswahl). Deshalb: eine Auswahl gleichzeitig, und merken, dass eine offen war.
let auswahlSeit = 0;
// gilt für alle Datei-Knöpfe, auch die im Versionen-Blatt (verInput)
document.addEventListener('click', (e) => {
  if (!(e.target instanceof HTMLInputElement) || e.target.type !== 'file') return;
  const id = e.target.id || 'datei';
  if (Date.now() - auswahlSeit < 2500) { e.preventDefault(); log('auswahl-doppelt', { wo: id }); return; }
  auswahlSeit = Date.now();
  log('auswahl-geoeffnet', { wo: id });
  try { localStorage.setItem('fp-auswahl', JSON.stringify({ wo: id, t: Date.now() })); } catch { /* egal */ }
  flushLog();
}, true);
document.addEventListener('change', (e) => {
  if (!(e.target instanceof HTMLInputElement) || e.target.type !== 'file') return;
  auswahlSeit = 0; try { localStorage.removeItem('fp-auswahl'); } catch { /* egal */ }
}, true);
window.addEventListener('focus', () => { auswahlSeit = 0; });   // Auswahl abgebrochen → sofort wieder antippbar
$('importInput').onchange = (e) => {
  const fs = [...e.target.files]; e.target.value = ''; auswahlLog('projekt', fs);
  if (fs.length) importFiles(fs).catch(sichtbar('projekt'));
};
$('versionInput').onchange = (e) => {
  const fs = [...e.target.files]; e.target.value = ''; auswahlLog('version', fs);
  // Video + .json (bt-version) = Version eines Projekts (auch ohne Footage, z. B. beim Kunden); nur Video = einfaches Prüf-Video
  if (fs.some((f) => /\.json$/i.test(f.name))) importKundenVersion(fs).catch(sichtbar('version'));
  else if (fs[0]) importVersion(fs[0]).catch(sichtbar('version'));
};
// Kunde hat nur Video + JSON: gehört die Version zu einem Projekt auf dem Gerät, dorthin; sonst ein Kunden-Projekt ohne Footage anlegen
async function importKundenVersion(files) {
  let m = null;
  for (const f of files.filter((x) => /\.json$/i.test(x.name))) {
    try { const d = JSON.parse(await f.text()); if (d.format === 'bt-version') { m = d; break; } } catch { /* nächste */ }
  }
  if (!m) { toast('In der Auswahl ist keine Versionsdatei (.json) – bitte Video und JSON zusammen auswählen', 5000); return; }
  const mf = m.contract === 4 ? manifestFehler(m) : `Vertrag ${m.contract}`;
  if (mf) { toast(`Versionsdatei ist fehlerhaft (${mf})`, 5000); return; }
  let p = null;
  for (const x of await DB.all('projects')) if ((await projPid(x)) === m.project_id) p = x;
  if (!p) {
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
    p = { id: m.project_id, project_id: m.project_id, bytes: 0, missing: 0, opened: Date.now(),
      meta: { format: 'bt-sichtung', version: 1, kind: 'kunde', name: m.projekt || m.sequenz, project_id: m.project_id, created: m.erstellt || '', tracks: [], clips: [] } };
    await DB.put('projects', p);
    log('kunden-projekt', { projekt: p.meta.name, pid: m.project_id });
  }
  await openProject(p.id);
  await importVersionPair(files);
}
// Schnittversion = ein fertiges/halbfertiges Video als eigenes Projekt (eine Spur), zum Prüfen und Cut-Takt-Tippen
async function importVersion(f) {
  const name = f.name.replace(/\.[^.]+$/, '');
  modal(`<h2>Importiere ${esc(name)}</h2><p class="hint">Video wird auf das Gerät kopiert …</p>`);
  const blob = new Blob([await f.arrayBuffer()], { type: f.type || 'video/mp4' });
  const dur = await new Promise((res) => {
    const v = document.createElement('video'); v.preload = 'metadata'; v.muted = true;
    v.onloadedmetadata = () => res(v.duration); v.onerror = () => res(0); v.src = URL.createObjectURL(blob);
  });
  if (!dur || !isFinite(dur)) { closeModal(); toast('Video lässt sich nicht lesen (Format?)'); log('version-fehler', { name }); return; }
  const ext = (f.name.match(/\.[^.]+$/) || ['.mp4'])[0].toLowerCase();
  const meta = { format: 'bt-sichtung', version: 1, kind: 'version', name, created: new Date().toISOString().slice(0, 19),
    tracks: [{ id: 'VERSION', label: 'Schnittversion' }],
    clips: [{ id: 'version', track: 'VERSION', name: f.name, file: 'version' + ext, sprite: 'version.jpg', spriteN: 1, spriteStep: dur,
      start: '2000-01-01T00:00:00.000', dur, fps: 25, original: f.name }] };
  const same = (await DB.all('projects')).find((x) => x.meta.name === name);
  const id = same ? same.id : name + '|' + meta.created;
  await DB.put('files', blob, id + '/' + meta.clips[0].file);
  await DB.put('projects', { id, meta, bytes: blob.size, missing: 0, opened: Date.now() });
  log('version-import', { name, dauer: +dur.toFixed(2), mb: +(blob.size / 1e6).toFixed(1) });
  closeModal(); await showHome(); openProject(id);
}

/* ---------- Versionen (v4): MP4 + gleichnamige JSON aus OneDrive\Sichtung\<Projekt>\Versionen ----------
 * Import prüft das Paar (F01): Format/Vertrag, Projekt-ID, SHA-1 des Videos = export.sha1, Länge = dauer_frames.
 * Gleiche version_id (gleiche Timeline) mit neuem Export → Video wird ersetzt, Kommentare/Änderungen bleiben. */
function versionSheet() {
  const vs = S.ps.versions, w = Object.values(S.ps.wartend || {});
  const row = (v) => {
    const m = v.manifest, n = m.shots.length, ne = m.shots.filter((s) => s.editierbar).length;
    const nk = v.ctx.selections.length, nev = (v.ctx.ereignisse || []).length;
    const br = Object.values(v.ctx.bewertungen || {}), nrot = br.filter((x) => x.wert === 'rot').length;
    return `<div class="ver${S.ver === v ? ' cur' : ''}"><div class="info"><div class="name">${esc(m.sequenz)}${PRUEF.has(v.export_id) ? ' <span class="pruef">🔒 Prüfversion – noch nicht beim Kunden</span>' : ''}</div>${zeitHtml(verZeit(v))}
      <div class="meta">${durTxt(m.dauer_frames / m.fps)} · ${ne} von ${n} Shots änderbar · ${nk} Kommentar${nk === 1 ? '' : 'e'}${nev ? ` · ${nev} Änderung${nev === 1 ? '' : 'en'}` : ''}${br.length ? ` · ${br.length} bewertet${nrot ? ` (${nrot} rot)` : ''}` : ''}<br>
      auf dieses Gerät geladen: ${zeitTxt(v.imported)}</div></div>
      <button class="primary" data-open="${esc(v.version_id)}">Öffnen</button><button class="ghost danger" data-del="${esc(v.version_id)}" title="Version vom Gerät entfernen">✕</button></div>`;
  };
  modal(`<h2>Versionen</h2>
    <div class="ver-list">${vs.length ? [...vs].sort((a, b) => new Date(verZeit(b)) - new Date(verZeit(a))).map(row).join('') : '<p class="hint">Noch keine Version in diesem Projekt.</p>'}
    ${w.map((x) => `<div class="ver wait"><div class="info"><div class="name">${esc(x.sequenz || x.version_id)}</div><div class="meta">Stand vorhanden – Video + JSON noch importieren</div></div></div>`).join('')}</div>
    <div id="verLaden"></div>
    <label class="import-btn"><input id="verInput" type="file" multiple accept=".json,.mp4,application/json,video/mp4"><span>＋ Version importieren</span></label>
    <p class="hint">Im Ordner <b>Versionen</b> das Video <b>und</b> die gleichnamige .json auswählen. Die App prüft, ob beide zusammengehören.</p>
    <div class="row"><span class="grow"></span><button id="mOk">Schließen</button></div>`, (b) => {
    b.querySelector('#mOk').onclick = closeModal;
    b.querySelector('#verInput').onchange = (e) => { const fs = [...e.target.files]; e.target.value = ''; if (fs.length) importVersionPair(fs); };
    b.querySelectorAll('[data-open]').forEach((x) => x.onclick = () => { closeModal(); enterContext('edit', x.dataset.open); });
    b.querySelectorAll('[data-del]').forEach((x) => x.onclick = () => deleteVersion(S.ps.versions.find((v) => v.version_id === x.dataset.del)));
  });
  // neue Versionen aus dem Briefkasten (Framepoint-Link dieses Projekts) gleich hier anbieten
  projPid(S.proj).then((pid) => bkOffen(pid, true)).then((alle) => {
    const box = $('verLaden'); if (!box || !alle.length) return;
    const liste = alle.filter((x) => !x.weg), weg = alle.filter((x) => x.weg);
    box.innerHTML = liste.map(angebotHtml).join('') + wegKnopf(weg.length);
    angebotKnoepfe(box, liste, [], weg, versionSheet);
  }).catch(() => {});
}
function importError(msg, data) {
  log('version-abgelehnt', { grund: msg, ...(data || {}) });
  modal(`<h2>Version nicht importiert</h2><p>${esc(msg)}</p><div class="row"><span class="grow"></span><button class="primary" id="mOk">OK</button></div>`,
    (b) => { b.querySelector('#mOk').onclick = versionSheet; });
}
// Manifest vollständig prüfen, BEVOR Medien angefasst werden (F08). Rückgabe: Fehlertext oder null.
function manifestFehler(m) {
  const int = (x) => Number.isInteger(x) && x >= 0;
  const e = m.export || {};
  if (typeof m.version_id !== 'string' || !m.version_id) return 'version_id fehlt';
  if (typeof m.sequenz !== 'string') return 'sequenz fehlt';
  if (!(m.fps > 0 && m.fps <= 120)) return 'fps ungültig';
  if (!int(m.dauer_frames) || !m.dauer_frames) return 'dauer_frames ungültig';
  if (typeof e.export_id !== 'string' || typeof e.sha1 !== 'string' || !/^[0-9a-f]{40}$/.test(e.sha1)) return 'export (export_id/sha1) ungültig';
  if (typeof e.datei !== 'string' || !e.datei || /[\\/]/.test(e.datei)) return 'export.datei ungültig';
  if (!Array.isArray(m.shots) || !m.shots.length) return 'keine Shots';
  const ids = new Set();
  for (const sh of m.shots) {
    if (typeof sh.id !== 'string' || ids.has(sh.id)) return `Shot-ID fehlt/doppelt (${sh.id})`;
    ids.add(sh.id);
    if (!int(sh.v_in) || !int(sh.v_out) || sh.v_out <= sh.v_in || sh.v_out > m.dauer_frames) return `Shot ${sh.id}: Zeiten ungültig`;
    if (!int(sh.nr)) return `Shot ${sh.id}: Nummer ungültig`;
    if (sh.editierbar && (!int(sh.src_in) || !int(sh.src_out) || sh.src_out <= sh.src_in || !(sh.src_fps > 0 && sh.src_fps <= 240))) return `Shot ${sh.id}: Quellzeiten ungültig`;
    if (!/^V\d+$/.test(String(sh.ebene))) return `Shot ${sh.id}: Ebene ungültig`;
  }
  return null;
}
async function importVersionPair(files) {
  try { await importVersionPairInner(files); }
  catch (e) { importError('Import abgebrochen: ' + (e && e.message || e) + ' – vorhandene Versionen sind unverändert.'); }
}
async function importVersionPairInner(files) {
  const jsons = files.filter((f) => /\.json$/i.test(f.name));
  const vids = files.filter((f) => /\.(mp4|mov|m4v)$/i.test(f.name));
  if (!jsons.length) return importError('Die JSON-Datei zur Version fehlt. Bitte Video und gleichnamige .json zusammen auswählen.');
  if (!vids.length) return importError('Das Video zur Version fehlt. Bitte Video und gleichnamige .json zusammen auswählen.');
  let m = null;
  for (const f of jsons) {
    try { const d = JSON.parse(await f.text()); if (d.format === 'bt-version') { m = d; break; } } catch { /* nächste Datei */ }
  }
  if (!m) return importError('Keine Versionsdatei (bt-version) in der Auswahl.');
  if (m.contract !== 4) return importError(`Versionsdatei hat Vertrag ${m.contract}, die App erwartet 4 – bitte mit version_export.py neu erzeugen.`);
  const mf = manifestFehler(m);
  if (mf) return importError(`Versionsdatei ist fehlerhaft (${mf}).`);
  const pid = await projPid(S.proj);
  if (m.project_id !== pid) return importError(`Die Version gehört zu einem anderen Projekt („${m.projekt || m.project_id}“).`, { soll: pid, ist: m.project_id });
  const vf = vids.find((f) => f.name === m.export.datei) || (vids.length === 1 && jsons.length === 1 ? vids[0] : null);
  if (!vf) return importError(`Zur JSON gehört das Video „${m.export.datei}“ – es ist nicht in der Auswahl.`);
  modal(`<h2>Version ${esc(m.sequenz)}</h2><div class="progress"><div id="impBar" style="width:15%"></div></div><p id="impTxt" class="hint">Video wird auf das Gerät kopiert …</p>`);
  let buf;
  try { buf = await vf.arrayBuffer(); } catch (e) { return importError('Video ließ sich nicht lesen: ' + e.message); }
  $('impBar').style.width = '55%'; $('impTxt').textContent = 'Prüfsumme wird berechnet …';
  const sha = await sha1hex(buf);
  if (sha !== m.export.sha1) return importError('Video und JSON passen nicht zusammen (Prüfsumme). Vermutlich wurde das Video neu exportiert – JSON mit version_export.py neu erzeugen.', { video: sha.slice(0, 10), json: m.export.sha1.slice(0, 10) });
  const blob = new Blob([buf], { type: 'video/mp4' }); buf = null;
  $('impBar').style.width = '75%'; $('impTxt').textContent = 'Länge wird geprüft …';
  const dur = await new Promise((res) => {
    const v = document.createElement('video'); v.preload = 'metadata'; v.muted = true;
    const done = (x) => { clearTimeout(to); URL.revokeObjectURL(v.src); res(x); };
    const to = setTimeout(() => done(0), 20000);
    v.onloadedmetadata = () => done(v.duration); v.onerror = () => done(0); v.src = URL.createObjectURL(blob);
  });
  const frames = Math.round(dur * m.fps);
  if (!dur || Math.abs(frames - m.dauer_frames) > 2) return importError(`Länge passt nicht (Video ${frames} Bilder, JSON ${m.dauer_frames}).`);
  const key = `${S.proj.id}/versionen/${m.export.export_id}.mp4`;
  DB.gross++;
  try { await DB.put('files', blob, key); } finally { DB.gross--; }
  $('impBar').style.width = '100%';
  let ver = S.ps.versions.find((v) => v.version_id === m.version_id);
  const info = { export_id: m.export.export_id, datei: vf.name, file: key, dur: m.dauer_frames / m.fps, imported: Date.now(), manifest: m, ...(HOCH.has(m.export.export_id) ? { hochgeladen: HOCH.get(m.export.export_id) } : {}) };
  let neu = false;
  if (ver) {
    const oldFile = ver.file;
    Object.assign(ver, info);
    if (oldFile !== key) { await DB.del('files', oldFile).catch(() => {}); S.urls.delete('v:' + ver.version_id); }
  } else {
    ver = { version_id: m.version_id, ...info, ctx: newCtx({ ereignisse: [], activeTrack: 'VERSION' }) };
    const w = S.ps.wartend && S.ps.wartend[m.version_id];
    if (w) { ver.ctx = await ctxFromStand(w, ver); delete S.ps.wartend[m.version_id]; }
    S.ps.versions.push(ver); neu = true;
  }
  const ersetzt = await gleichnamigeAusduennen();
  S.proj.bytes = (S.proj.bytes || 0) + blob.size; DB.put('projects', S.proj);
  log('version-import', { version: m.version_id, export: m.export.export_id, mb: +(blob.size / 1e6).toFixed(1), neu, shots: m.shots.length });
  closeModal();
  save(true);
  await enterContext('edit', ver.version_id);
  toast(ersetzt ? `Version ${verLabel(ver)} geladen – ältere gleichnamige Version ersetzt` : neu ? `Version ${verLabel(ver)} importiert – ${m.shots.filter((s) => s.editierbar).length} Shots änderbar` : `Version ${verLabel(ver)} aktualisiert – Kommentare bleiben`, 4000);
}
// Robert 15.11.: von gleichnamigen Versionen (z. B. viermal „Hauptvideo … V4“) bleibt auf dem Gerät nur die zuletzt geladene
async function gleichnamigeAusduennen() {
  if (!S.ps || !S.ps.versions || S.ps.versions.length < 2) return 0;
  const name = (v) => ((v.manifest && v.manifest.sequenz) || '').trim().toLowerCase();
  const neueste = new Map();
  for (const v of S.ps.versions) { const n = name(v), a = neueste.get(n); if (n && (!a || (v.imported || 0) >= (a.imported || 0))) neueste.set(n, v); }
  const weg = S.ps.versions.filter((v) => name(v) && neueste.get(name(v)) !== v);
  for (const v of weg) {
    await DB.del('files', v.file).catch(() => {});
    for (const s of v.ctx.selections || []) for (const n of s.notes || []) await DB.del('notes', n.id).catch(() => {});
    S.urls.delete('v:' + v.version_id); if (S.hist) delete S.hist[v.version_id];
    if (S.ps.activeVersion === v.version_id) S.ps.activeVersion = neueste.get(name(v)).version_id;
    log('version-ersetzt', { alt: v.version_id, neu: neueste.get(name(v)).version_id });
  }
  if (weg.length) S.ps.versions = S.ps.versions.filter((v) => !weg.includes(v));
  return weg.length;
}
function deleteVersion(v) {
  if (!v) return;
  const nk = v.ctx.selections.length + (v.ctx.ereignisse || []).length;
  modal(`<h2>Version entfernen?</h2><p>„${esc(v.manifest.sequenz)}“ wird von diesem Gerät entfernt${nk ? `, mit ${nk} Kommentaren/Änderungen. Vorher speichern, falls du sie noch brauchst` : ''}.</p>
    <div class="row"><button id="mNo">Abbrechen</button><button id="mYes" class="primary">Entfernen</button></div>`, (b) => {
    b.querySelector('#mNo').onclick = versionSheet;
    b.querySelector('#mYes').onclick = async () => {
      if (S.ver === v) {
        // vorher in einen Kontext wechseln, der bleibt (F13): andere Version, sonst Footage, sonst gar keiner
        const rest = S.ps.versions.filter((x) => x !== v);
        if (rest.length) await enterContext('edit', rest[rest.length - 1].version_id);
        else if (S.footClips.length) await enterContext('shortlist');
        else { stopAlles(); stopPlay(); S.state = null; S.ver = null; S.ps.activeVersion = null; }
      }
      await DB.del('files', v.file).catch(() => {});
      if (v.export_id) await wegMerken(v.export_id).catch(() => {});   // nicht gleich wieder als „Laden“ anbieten (v5.9g)
      for (const s of v.ctx.selections) for (const n of s.notes || []) await DB.del('notes', n.id).catch(() => {});
      S.urls.delete('v:' + v.version_id); delete S.hist[v.version_id];
      S.ps.versions = S.ps.versions.filter((x) => x !== v);
      log('version-entfernt', { version: v.version_id });
      if (!S.state) {   // Kunden-Projekt ohne Version: Zustand direkt sichern, zur Projektliste
        await DB.put('state', JSON.parse(JSON.stringify(S.ps)), S.proj.id);
        closeModal(); S.proj = null; $('editor').classList.add('hidden'); $('home').classList.remove('hidden'); await showHome(); return;
      }
      save(true); renderTabs(); versionSheet();
    };
  });
}
document.querySelectorAll('#tabs [data-tab]').forEach((b) => b.addEventListener('click', () => {
  if (!S.ps) return;
  log('knopf', { act: 'tab-' + b.dataset.tab });
  if (b.dataset.tab === 'shortlist') { if (S.ver) enterContext('shortlist'); return; }
  if (S.ver || !S.ps.versions.length) { versionSheet(); return; }
  const v = S.ps.versions.find((x) => x.version_id === S.ps.activeVersion) || S.ps.versions[S.ps.versions.length - 1];
  enterContext('edit', v.version_id);
}));

/* ---------- PC (Chrome/Edge): Projektordner direkt öffnen, Stand-Datei liegt im Ordner ----------
 * iPad-Safari kann nicht in Ordner schreiben → dort bleibt Speichern über „Teilen“. */
const canDir = 'showDirectoryPicker' in window;
if (canDir) $('btnDir').classList.remove('hidden');
$('btnDir').onclick = async () => {
  let dir;
  try { dir = await window.showDirectoryPicker({ id: 'bb-projekt', mode: 'readwrite' }); } catch { return; }
  const files = [];
  for await (const [name, h] of dir.entries()) if (h.kind === 'file' && /\.(json|mp4|jpg)$/i.test(name) && !/_Stand\.json$/i.test(name)) files.push(await h.getFile());
  log('ordner-import', { ordner: dir.name, dateien: files.length });
  importFiles(files, dir);
};
async function projectDir(ask, proj = S.proj) {
  if (!canDir || !proj) return null;
  const dir = await DB.get('state', '__dir__' + proj.id).catch(() => null);
  if (!dir) return null;
  let perm = await dir.queryPermission({ mode: 'readwrite' });
  if (perm === 'prompt' && ask) perm = await dir.requestPermission({ mode: 'readwrite' }).catch(() => 'denied');
  return perm === 'granted' ? dir : null;
}
async function writeStand(dir, data, proj = S.proj) {
  const fh = await dir.getFileHandle(saveName(proj), { create: true });
  const w = await fh.createWritable(); await w.write(JSON.stringify(data, null, 1)); await w.close();
}
// Beim Öffnen: Stand-Datei im Ordner anlegen (falls noch keine) bzw. Hinweis, dass es eine gibt
async function ensureStandFile() {
  const proj = S.proj, dir = await projectDir(true, proj); if (!dir) return;
  try {
    await dir.getFileHandle(saveName(proj));
    log('stand-datei-vorhanden', { datei: saveName(proj) });
    if (!hasContent(S.ps)) toast(`Im Ordner liegt ${saveName(proj)} – mit „Öffnen“ laden`, 4000);
  } catch {
    const data = await buildExport();
    await writeStand(dir, data, proj); log('stand-datei-angelegt', { datei: saveName(proj) });
    toast(`Speicherdatei ${saveName(proj)} im Projektordner angelegt`, 3500);
  }
}
$('modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });
// Chrome/Safari am iPad frieren eine verlassene Seite für „Zurück“ ein – auch mitten in einem Speichervorgang. Die eingefrorene
// Seite hält den Speicher dann fest und die nächste Seite hängt. Deshalb beim Verlassen offene Vorgänge abbrechen und den
// Speicher freigeben; kommt man per „Zurück“ wieder (eingefrorene Seite), neu laden.
window.addEventListener('pagehide', () => {
  // Notfall-Sicherung (F02): die gleich abgebrochene letzte Speicherung synchron festhalten; beim nächsten Öffnen übernommen
  try {
    if (S.proj && S.ps) {
      if (S.state) { S.state.activeTrack = S.activeTrack; S.state.T = S.T; S.state.pps = S.pps; }
      localStorage.setItem('fp-notfall', JSON.stringify({ pid: S.proj.id, gen: S.ps.gen || 0, t: Date.now(), ps: S.ps }));
    }
  } catch { /* Speicher voll o. ä. – dann gilt der letzte gespeicherte Stand */ }
  for (const t of DB.offen) { try { t.abort(); } catch { /* schon fertig */ } }
  DB.offen.clear();
  try { DB.db && DB.db.close(); } catch { /* egal */ }
  DB.db = null;                                                    // nächster Zugriff öffnet neu (DB.bereit)
  log('seite-verlassen');
});
// Früher: bei Rückkehr neu laden. Das schloss am iPad die gerade offene Dateiauswahl (Bildschirmaufnahme 07.11.) –
// die Verbindung öffnet sich jetzt bei Bedarf selbst wieder, Neuladen ist nicht mehr nötig.
window.addEventListener('pageshow', (e) => { if (e.persisted) log('seite-zurueck'); });
// v5.9h: zurück in der App → Liste der ladbaren Versionen auffrischen (sonst fehlte eine neue Version bis zum Neustart)
document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('home').classList.contains('hidden') && $('modal').classList.contains('hidden')) bkAngeboteZeigen(); });
document.addEventListener('visibilitychange', () => {
  log(document.hidden ? 'app-hintergrund' : 'app-vordergrund', vstate());
  if (document.hidden) {
    stopPlay(); save(true); flushLog();
    // andere App/Startbildschirm: ungesendete Änderungen bestmöglich senden (Rest beim nächsten Öffnen aus der Warteschlange)
    if (S.proj && S.ps && (S.ps.gen || 0) > (S.ps.bkGen || 0)) projPid(S.proj).then(bkLink).then((l) => l && bkSend(true)).catch(() => {});
  }
});

/* ---------- Briefkasten: Stand ohne Dialog an Blue Tacit senden ----------
 * Einrichtung per Link …/bt-sichtung/?bk=<Schlüssel> (je Kunde/Gerät ein Schlüssel, nur Schreiben). Der Schlüssel gehört zu
 * genau einem Projekt (project_id). „Senden“ schickt den kompletten Stand (bt-stand, ohne Diagnose-Log) an den Briefkasten;
 * Roberts PC holt ihn ab, legt ihn in OneDrive ab und transkribiert die Sprachnotizen (sichtung/briefkasten_abholen.py).
 * Ohne Netz bleibt der Stand in einer Warteschlange und wird beim nächsten Öffnen / sobald wieder Netz da ist gesendet. */
const BK_URL_DEFAULT = 'https://framepoint-briefkasten.bluetacit.workers.dev';
const bkOk = (u) => /^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/i.test(u) || /^http:\/\/localhost:\d+$/.test(u);
const bkLink = async (pid) => (pid ? DB.get('state', '__bk__' + pid).catch(() => null) : null);
const standalone = () => !!navigator.standalone || matchMedia('(display-mode: standalone)').matches;
async function bkSetup(key, url) {
  url = url && bkOk(url) ? url : BK_URL_DEFAULT;
  // schon eingerichtet (z. B. jeder Start der Home-Bildschirm-App mit ?bk in der Adresse) → still, nur Angebote auffrischen
  if ((await bkAlleLinks()).some((l) => l.key === key && l.url === url)) { log('bk-schon-eingerichtet', { standalone: standalone() }); bkAngeboteZeigen(); if (S.proj) bkRender(); return; }
  let r;
  try { r = await (await fetch(`${url}/v1/link?k=${encodeURIComponent(key)}`)).json(); }
  catch { toast('Briefkasten nicht erreichbar – Link später noch einmal öffnen', 5000); log('bk-setup-netz'); return; }
  if (!r.ok) { toast('Dieser Senden-Link ist ungültig oder gesperrt', 5000); log('bk-setup-abgelehnt'); return; }
  const alt = await bkLink(r.project_id);
  await DB.put('state', { key, url, name: r.name, projekt: r.projekt, project_id: r.project_id, eingerichtet: Date.now(),
    ...(r.abgeschlossen || (alt && alt.abgeschlossen) ? { abgeschlossen: (alt && alt.abgeschlossen) || { zeit: null }, aufgeraeumt: alt && alt.aufgeraeumt } : {}) }, '__bk__' + r.project_id);
  log('bk-eingerichtet', { projekt: r.projekt, name: r.name, rohmaterial: !!r.rohmaterial, abgeschlossen: !!r.abgeschlossen });
  if (r.abgeschlossen) { toast(`🏁 „${r.projekt}“ ist abgeschlossen – die Final-Links findest du auf der Startseite`, 5000); bkAngeboteZeigen(); return; }
  const vorhanden = r.rohmaterial ? await projAufGeraet(r.project_id) : null;
  if (r.rohmaterial && (!vorhanden || vorhanden.missing || nurVersionen(vorhanden))) {
    const link = { key, url, name: r.name, projekt: r.projekt, project_id: r.project_id };
    modal(`<h2>Footage bereit</h2><p><b>${esc(r.projekt)}</b> liegt zum Sichten bereit. Tippe auf <b>„Laden“</b> – das Footage kommt direkt in Framepoint, ohne Dateiauswahl.</p>
      <p class="hint">Bitte die App offen lassen und das Gerät am WLAN lassen. Bricht es ab, setzt „Fortsetzen“ auf der Startseite dort fort.</p>
      <p>Wenn du fertig bist, tippst du auf <b>„Senden“</b>: deine Auswahl geht direkt an Blue Tacit.</p>
      <div class="row"><span class="grow"></span><button id="bkLater">Später</button><button id="bkLoad" class="primary">Laden</button></div>`, (b) => {
      b.querySelector('#bkLater').onclick = () => { closeModal(); bkAngeboteZeigen(); };
      b.querySelector('#bkLoad').onclick = () => bkRohLaden(link);
    });
    return;
  }
  const offen = await bkOffen(r.project_id).catch(() => []);
  const neu = offen[0];   // neueste zuerst (v5.9h)
  modal(`<h2>${neu ? 'Dein Video ist bereit' : 'Senden eingerichtet'}</h2>
    ${neu ? `<p><b>${esc(neu.v.sequenz)}</b> liegt für dich bereit. Tippe auf <b>„Laden“</b> – das Video kommt direkt in Framepoint.</p>` : ''}
    <p>${neu ? 'Wenn du fertig bist, tippst du auf <b>„Senden“</b>: Dein Stand' : `Für <b>${esc(r.projekt)}</b> (${esc(r.name)}): Mit <b>„Senden“</b> geht dein Stand`} – Kommentare, Bewertungen und
    Sprachnotizen – ${neu ? 'geht ' : ''}direkt an Blue Tacit.</p>
    <p class="hint">Ohne Internet merkt sich die App den Stand und sendet ihn automatisch nach.</p>
    ${!standalone() && /iPhone|iPad|Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1 ? `<p class="hint">📲 <b>Als App nutzen:</b> jetzt auf „Teilen“ ⬆︎ → „Zum Home-Bildschirm“.
      Framepoint auf dem Home-Bildschirm ist dann schon eingerichtet – dort einfach öffnen und laden.</p>` : ''}
    <div class="row"><span class="grow"></span>${neu ? '<button id="bkLater">Später</button><button id="bkLoad" class="primary">Laden</button>' : '<button class="primary" onclick="closeModal()">OK</button>'}</div>`, (b) => {
    if (!neu) return;
    b.querySelector('#bkLater').onclick = () => { closeModal(); bkAngeboteZeigen(); };
    b.querySelector('#bkLoad').onclick = () => bkLaden(neu);
  });
  if (S.proj && (await projPid(S.proj)) === r.project_id) bkRender();
}
async function bkRender() {
  const b = $('btnSend'); if (!S.proj) return;
  const pid = await projPid(S.proj), link = await bkLink(pid);
  b.classList.toggle('hidden', !link);
  $('btnSave').classList.toggle('primary', !link);
  if (!link) return;
  // ⚠ nur, wenn ein abgelehnter Stand NEUER ist als der zuletzt erfolgreich gesendete (sonst ist er überholt)
  const q = await bkQ(pid), wartet = q.some((x) => !x.fehler), fehler = q.some((x) => x.fehler && (x.gen || 0) > ((S.ps && S.ps.bkGen) || 0));
  const gesendet = S.ps && (S.ps.bkGen || 0) >= (S.ps.gen || 0) && (S.ps.gen || 0) > 0;
  b.textContent = fehler ? 'Senden ⚠' : wartet ? 'Senden ⏳' : gesendet ? 'Gesendet ✓' : 'Senden';
  b.title = fehler ? 'Ein Stand wurde abgelehnt – erneut senden oder als Datei speichern' : wartet ? 'Wartet auf Internet – wird automatisch nachgesendet' : `An Blue Tacit senden (${link.name})`;
  muPruefen(false);   // Musikvorschläge für diesen Link?
  finPruefen();       // Final-Dateien (v4.9v)?
  frPruefen();        // Prüfversion zum Freigeben (v5.8)?
}
// Ein Stand-JSON an den Briefkasten (60 s Zeitgrenze). Rückgabe: 'ok' | 'netz' (→ später nochmal) | Fehlertext (endgültig)
async function bkPost(link, body) {
  let r;
  const ab = new AbortController(), to = setTimeout(() => ab.abort(), 60000);
  try { r = await fetch(`${link.url}/v1/stand?k=${encodeURIComponent(link.key)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: ab.signal }); }
  catch { return 'netz'; } finally { clearTimeout(to); }
  if (r.ok) return 'ok';
  const j = await r.json().catch(() => ({}));
  if (r.status >= 500 || r.status === 429) return 'netz';
  if (j.fehler === 'zu_gross') return 'Der Stand ist zu groß für den Briefkasten (viele lange Sprachnotizen). Bitte über „Speichern“ als Datei schicken.';
  return 'Senden abgelehnt: ' + (j.fehler || r.status);
}
/* Warteschlange (F04): je Projekt eine Liste {stand_id, body, gen, t, fehler?}. Ein Stand wird VOR dem Senden eingereiht und nach
 * der Bestätigung genau anhand seiner stand_id entfernt – ein inzwischen eingereihter neuerer Stand bleibt. Endgültig abgelehnte
 * bleiben mit Fehler stehen (nicht still verwerfen). */
const bkQKey = (pid) => '__bkq__' + pid;
async function bkQ(pid) { const q = await DB.get('state', bkQKey(pid)).catch(() => null); return Array.isArray(q) ? q : q && q.body ? [{ ...q, stand_id: 'alt' }] : []; }
async function bkQSet(pid, q) { if (q.length) await DB.put('state', q, bkQKey(pid)); else await DB.del('state', bkQKey(pid)).catch(() => {}); }
let bkLaeuft = Promise.resolve();
function bkSerial(fn) { const p = bkLaeuft.then(fn, fn); bkLaeuft = p.catch(() => {}); return p; } // Übertragungen nacheinander
async function bkSend(silent, fertig, musikBitte = true, abschluss = null, textZuerst = null) {
  if (rec || recStarting) { if (!silent) toast('Erst die Sprachnotiz beenden'); return; }
  const proj = S.proj, pid = await projPid(proj), link = await bkLink(pid);
  if (!link) return;
  if (!silent) { stopPlay(); $('btnSend').textContent = 'Senden …'; }
  const gen = S.ps.gen || 0;
  if (fertig) stGesendet(textZuerst);
  const data = await buildExport(); // ohne Diagnose-Log (Astra F03)
  if (fertig) { data.fertig = true; data.fertig_zeit = new Date().toISOString(); data.musik_bitte = !!musikBitte; }   // nur dieser Stand löst bei Blue Tacit die Musik aus
  if (S.ps.textZuerst != null) data.text_zuerst = S.ps.textZuerst;   // v5.11: Stimme/Text erst im Chat bearbeiten, noch nicht in den Schnitt
  if (abschluss) data.abschluss = { ...abschluss, zeit: new Date().toISOString() };   // v4.9v: Projekt abschließen → Final-Dateien + OneDrive-Link
  const notes = bkNotizenAuslagern(data);
  const body = JSON.stringify(data);
  await bkQSet(pid, [...(await bkQ(pid)).filter((x) => x.fehler), { stand_id: data.stand_id, body, notes, gen, t: Date.now() }]);
  await bkSerial(() => bkFlush(pid, link, silent));
  if (S.proj === proj) await bkRender();
}
/* Sprachnotizen einzeln (Robert 11.11.: Stand mit vielen langen Notizen > 24 MiB → „zu groß“). Der Stand trägt statt `data`
 * nur `bk: true`; jede Notiz geht einmal als eigene Datei an den Briefkasten (schon vorhandene werden übersprungen). */
function bkNotizenAuslagern(data) {
  const liste = [];
  const alle = [...(data.selections || []), ...(data.versionen || []).flatMap((v) => v.kommentare || [])].flatMap((x) => x.notes || []).concat(data.projekt_notizen || []);
  for (const n of alle) if (n && n.data) { delete n.data; n.bk = true; liste.push({ id: n.id, mime: n.mime }); }
  return liste;
}
async function bkNotizenHoch(link, notes, silent) {
  let da;
  try {
    const r = await fetch(`${link.url}/v1/notizen?k=${encodeURIComponent(link.key)}`);
    if (r.status >= 500 || r.status === 429) return 'netz';
    const j = await r.json(); if (!j.ok) return 'Senden abgelehnt: ' + (j.fehler || r.status);
    da = new Set(j.ids);
  } catch { return 'netz'; }
  const offen = notes.filter((n) => !da.has(n.id));
  for (let i = 0; i < offen.length; i++) {
    const n = offen[i], b = await DB.get('notes', n.id).catch(() => null);
    if (!b) continue;   // Audio fehlt auf diesem Gerät (steht schon in „probleme“)
    if (!silent) $('btnSend').textContent = `Senden … ${i + 1}/${offen.length} 🎙`;
    // Anhänge (Bild/Video/Datei, v4.9p) über 19 MB gehen in Teilen (je KV-Wert max. 25 MiB), der Briefkasten setzt sie wieder zusammen
    const teile = b.size > ANH_TEIL ? Math.ceil(b.size / ANH_TEIL) : 1;
    for (let t = 1; t <= teile; t++) {
      if (!silent && teile > 1) $('btnSend').textContent = `Senden … ${i + 1}/${offen.length} 📎 ${t}/${teile}`;
      const stueck = teile > 1 ? b.slice((t - 1) * ANH_TEIL, t * ANH_TEIL) : b;
      let r; const ab = new AbortController(), to = setTimeout(() => ab.abort(), 300000);
      try { r = await fetch(`${link.url}/v1/notiz?k=${encodeURIComponent(link.key)}&n=${encodeURIComponent(n.id)}${teile > 1 ? `&teil=${t}&teile=${teile}` : ''}`, { method: 'POST', headers: { 'content-type': n.mime || b.type || 'audio/mp4' }, body: stueck, signal: ab.signal }); }
      catch { return 'netz'; } finally { clearTimeout(to); }
      if (r.status >= 500 || r.status === 429) return 'netz';
      if (!r.ok) { const j = await r.json().catch(() => ({})); return j.fehler === 'zu_gross' ? (istAnhang(n) ? `Anhang „${n.name}“ ist zu groß (max. 60 MB).` : 'Eine Sprachnotiz ist zu lang (über 20 MB). Bitte über „Speichern“ als Datei schicken.') : (istAnhang(n) ? 'Anhang abgelehnt: ' : 'Sprachnotiz abgelehnt: ') + (j.fehler || r.status); }
    }
  }
  log('bk-notizen', { neu: offen.length, schon_da: notes.length - offen.length });
  return 'ok';
}
// Alle wartenden Stände eines Projekts der Reihe nach senden
async function bkFlush(pid, link, silent) {
  for (const e of (await bkQ(pid)).filter((x) => !x.fehler)) {
    const res = e.notes && e.notes.length ? await bkNotizenHoch(link, e.notes, silent).then((r) => (r === 'ok' ? bkPost(link, e.body) : r)) : await bkPost(link, e.body);
    log('bk-senden', { ergebnis: res === 'ok' || res === 'netz' ? res : 'fehler', kb: Math.round(e.body.length / 1024), stand: e.stand_id });
    if (res === 'netz') { if (!silent) toast('Kein Internet – wird automatisch gesendet, sobald Netz da ist', 4000); return; }
    const q = await bkQ(pid), i = q.findIndex((x) => x.stand_id === e.stand_id);
    if (res === 'ok') {
      if (i >= 0) q.splice(i, 1);
      // ältere abgelehnte Stände sind durch diesen vollständigen Stand überholt → weg (sonst bleibt „Senden ⚠“ stehen)
      for (let k = q.length - 1; k >= 0; k--) if (q[k].fehler && (q[k].gen || 0) <= (e.gen || 0)) q.splice(k, 1);
      if (S.ps && S.proj && (await projPid(S.proj)) === pid) { S.ps.bkGen = Math.max(S.ps.bkGen || 0, e.gen || 0); save(); }
      if (!silent) {
        const fertig = /"fertig":true/.test(e.body), abg = /"abschluss":\{/.test(e.body), musik = /"musik_bitte":true/.test(e.body);
        toast(abg ? '🏁 Danke! Blue Tacit erstellt jetzt deine Final-Dateien – du bekommst den OneDrive-Link ✓'
          : fertig && musik ? 'Danke! Blue Tacit sucht jetzt die Musik – du bekommst Bescheid ✓' : fertig ? 'Danke! Blue Tacit arbeitet es ab – du bekommst Bescheid ✓'
          : 'An Blue Tacit gesendet ✓', fertig ? 4000 : 2500);
        setTimeout(pushFragen, fertig ? 4200 : 2700);
      }
    } else {
      if (i >= 0) q[i].fehler = res;
      if (!silent) modal(`<h2>Nicht gesendet</h2><p>${esc(res)}</p><div class="row"><span class="grow"></span><button class="primary" onclick="closeModal()">OK</button></div>`);
    }
    await bkQSet(pid, q);
  }
}
// Warteschlangen aller Projekte erneut senden (beim Start, wenn Netz zurückkommt)
async function bkRetry() {
  const keys = (await DB.keys('state').catch(() => [])).filter((k) => typeof k === 'string' && k.startsWith('__bkq__'));
  for (const k of keys) { const pid = k.slice(7), link = await bkLink(pid); if (link) await bkSerial(() => bkFlush(pid, link, true)); }
  if (S.proj) await bkRender();
}
window.addEventListener('online', bkRetry);
/* Senden bei Team-Links (Footage-Sichtung, Robert 13.11.): Auswahl „Zwischenstand sichern“ oder „✅ Sichtung fertig – Musik bitte“.
 * Nur der fertige Stand weckt den Wächter auf Roberts PC (Musikvorschläge). Kunden-Links senden wie bisher direkt. */
async function bkSendenFragen() {
  if (rec || recStarting) { toast('Erst die Sprachnotiz beenden'); return; }
  const pid = await projPid(S.proj), link = await bkLink(pid);
  if (!link) return;
  // Link-Angaben frisch holen (Gruppe, v4.9z: „Musik schon da“) – offline gilt der zuletzt gemerkte Stand
  try {
    const r = await (await fetch(`${link.url}/v1/link?k=${encodeURIComponent(link.key)}`)).json();
    if (r && r.ok) { link.team = !!r.rohmaterial; link.musik_da = !!r.musik_da; link.gruppe = r.gruppe; await DB.put('state', link, '__bk__' + pid); }
  } catch { /* offline */ }
  if (link.abgeschlossen || (S.ps && S.ps.abgeschlossen)) return abgeschlossenFenster(link);
  if (S.ps) await Promise.all(S.ps.versions.map((v) => stHolen(v)));   // v5.11: nie zu einer veralteten Textfassung senden
  const hatVersion = !!(S.ps && S.ps.versions.length);
  const abschlussKnopf = hatVersion ? `<button id="bsAbschluss" class="pn-rec" style="background:var(--panel2)">🏁 Projekt abschließen – Endergebnis passt</button>` : '';
  if (!link.team) {   // Kunden: wie bisher direkt senden – mit Version zusätzlich „Projekt abschließen“ (v4.9v)
    if (!hatVersion) return bkSend(false);
    modal(`<h2>An Blue Tacit senden</h2>${stSendeHtml(link)}
      <button id="bsFeedback" class="gold pn-rec">Feedback senden</button>${abschlussKnopf}
      <p class="hint">„Projekt abschließen“ nur tippen, wenn das Video so fertig ist. Dann wählst du, wofür du es brauchst, und bekommst die fertige Datei als OneDrive-Link.</p>
      <div class="row"><span class="grow"></span><button onclick="closeModal()">Abbrechen</button></div>`, (b) => {
      b.querySelector('#bsFeedback').onclick = () => { const tz = stSendeWert(b); closeModal(); bkSend(false, true, false, null, tz); };   // v5.8: ausdrücklich = fertig → Blue Tacit setzt um (Freigabe von Hand)
      b.querySelector('#bsAbschluss').onclick = () => abschlussFenster();
    });
    return;
  }
  // Musik schon gewählt (Robert 13.11.) → „fertig“ fordert keine Musik mehr an; der Stand trägt musik_bitte: false
  // v4.9z (Robert 14.11.): Musik ist auch da, wenn der Link es sagt oder eine Schnittversion schon Musik im Ton hat
  let musikDa = !!link.musik_da || (S.ps.versions || []).some((v) => v.manifest && v.manifest.musik)
    || !!(muDaten && muDaten.wahl && Object.keys(muDaten.wahl).length);
  if (!musikDa) { try { const r = await fetch(`${link.url}/v1/musik?k=${encodeURIComponent(link.key)}`); const j = r.ok ? await r.json() : null; musikDa = !!(j && j.musik && j.musik.wahl && Object.keys(j.musik.wahl).length); } catch { /* offline */ } }
  const fertigTxt = musikDa ? '✅ Sichtung fertig' : '✅ Sichtung fertig – Musik bitte';
  modal(`<h2>An Blue Tacit senden</h2>
    <p class="hint">Deine Arbeit wird auf dem iPad <b>automatisch gespeichert</b> – auch wenn es sich sperrt oder die App zugeht. Ein
    Zwischenstand ist nur eine zusätzliche Sicherung.</p>${stSendeHtml(link)}
    <button id="bsZwischen" class="pn-rec" style="background:var(--panel2)">Zwischenstand sichern</button>
    <button id="bsFertig" class="gold pn-rec">${fertigTxt}</button>${abschlussKnopf}
    <p class="hint">„Sichtung fertig“ erst tippen, wenn du alles durchgesehen und deine Projektnotizen aufgenommen hast. ${musikDa
      ? 'Musik ist schon da – es wird keine neue gesucht.' : 'Dann sucht Blue Tacit die Musik und du bekommst Bescheid.'}${hatVersion
      ? ' „Projekt abschließen“ = das Video ist fertig: du wählst, wofür du es brauchst, und bekommst die Datei als OneDrive-Link.' : ''}</p>
    <div class="row"><span class="grow"></span><button onclick="closeModal()">Abbrechen</button></div>`, (b) => {
    b.querySelector('#bsZwischen').onclick = () => { closeModal(); log('senden-zwischen', {}); bkSend(false); };
    b.querySelector('#bsFertig').onclick = () => { const tz = stSendeWert(b); closeModal(); log('senden-fertig', { musik: !musikDa, text: tz }); bkSend(false, true, !musikDa, null, tz); };
    if (hatVersion) b.querySelector('#bsAbschluss').onclick = () => abschlussFenster();
  });
}
/* Projekt abschließen (Lena 14.11., v4.9v): Endergebnis passt → Version + Zweck wählen (Instagram, TikTok, YouTube, Master).
 * Der Stand trägt `abschluss: {version_id, export_id, sequenz, zwecke, notiz}` und gilt als fertig (weckt den Wächter auf Roberts PC).
 * Dort baut die Pipeline je Zweck die passende Datei, legt sie in OneDrive ab und schickt den Link zurück (🏁 oben in der App). */
const ZWECKE = [['instagram', 'Instagram', '9:16, 1080×1920, für Reels'], ['tiktok', 'TikTok', '9:16, 1080×1920'],
  ['youtube', 'YouTube', 'volle Qualität für YouTube/Shorts'], ['master', 'Master', 'Original-Export, höchste Qualität (Archiv)']];
function abschlussFenster() {
  const vs = S.ps.versions;
  const akt = vs.find((v) => v.version_id === S.ps.activeVersion) || vs[vs.length - 1];
  modal(`<h2>🏁 Projekt abschließen</h2>
    <p class="hint">Welche Version ist das Endergebnis – und wofür brauchst du sie? Blue Tacit erstellt die Dateien und schickt dir einen
    OneDrive-Link (zum Herunterladen, ohne Anmeldung).</p>
    <label class="hint">Version</label>
    <select id="abVer" style="width:100%;font-size:16px;margin:4px 0 12px;padding:8px;color:var(--text);background:var(--bg);border:1px solid var(--line);border-radius:8px">${vs.map((v) =>
      `<option value="${esc(v.version_id)}"${v === akt ? ' selected' : ''}>${esc(v.manifest.sequenz)}</option>`).join('')}</select>
    <div id="abZwecke">${ZWECKE.map(([id, name, info]) => `<label style="display:flex;gap:10px;align-items:center;padding:10px 0;font-size:17px">
      <input type="checkbox" value="${id}" style="width:24px;height:24px"${id === 'instagram' ? ' checked' : ''}> <b>${name}</b>
      <span class="hint" style="margin:0">${info}</span></label>`).join('')}</div>
    <input id="abNotiz" type="text" placeholder="Anmerkung (optional)" style="width:100%;font-size:16px;margin:8px 0">
    <div class="row"><span class="grow"></span><button onclick="closeModal()">Abbrechen</button><button id="abOk" class="gold">🏁 Abschließen</button></div>`, (b) => {
    const ok = b.querySelector('#abOk'), boxen = [...b.querySelectorAll('#abZwecke input')];
    const pruefen = () => { ok.disabled = !boxen.some((x) => x.checked); };
    boxen.forEach((x) => x.onchange = pruefen); pruefen();
    ok.onclick = () => {
      const v = vs.find((x) => x.version_id === b.querySelector('#abVer').value) || akt;
      const abschluss = { version_id: v.version_id, export_id: v.export_id, sequenz: v.manifest.sequenz,
        zwecke: boxen.filter((x) => x.checked).map((x) => x.value), notiz: b.querySelector('#abNotiz').value.trim().slice(0, 500) };
      closeModal(); log('senden-abschluss', { version: v.version_id, zwecke: abschluss.zwecke });
      abgeschlossenMerken({ sequenz: abschluss.sequenz, zwecke: abschluss.zwecke, zeit: new Date().toISOString() });   // v4.9w: bleibt abgeschlossen
      bkSend(false, true, false, abschluss);
    };
  });
}
/* Final-Dateien (v4.9v): die Pipeline legt je Link {dateien:[{zweck, name, url, bytes}], sequenz} ab → 🏁 oben in der App. */
let finDaten = null;
/* ---------- Kunden-Freigabe (v5.8, Robert 17.11.2026) ----------
 * Kunden-Feedback setzt der Wächter automatisch um, die neue Version liegt aber nur als PRÜFVERSION im Briefkasten (meta.pruefung):
 * nur interne Links sehen sie. Nach dem Prüfen gibt das Team sie hier frei → Kunde bekommt „Neue Version ist da“; danach optional
 * WhatsApp an den Kunden (wa.me mit fertigem Text – man tippt dort selbst auf Senden). */
async function frPruefen() {
  frZeit = Date.now();
  const b = $('btnFreigabe'); if (!b) return;
  try {
    const link = S.proj ? await bkLink(await projPid(S.proj)) : null;
    if (!link) { PRUEF = new Set(); b.classList.add('hidden'); return; }
    const r = await (await fetch(`${link.url}/v1/versionen?k=${encodeURIComponent(link.key)}`)).json();
    PRUEF = new Set(((r && r.versionen) || []).filter((v) => v.pruefung && !((FREI.get(v.export_id) || 0) > Date.now() - 180000)).map((v) => v.export_id));
    b.classList.toggle('hidden', !(S.ver && PRUEF.has(S.ver.export_id)));
    renderTabs();
  } catch { /* offline */ }
}
async function frFreigeben() {
  const ver = S.ver; if (!ver) return;
  const link = await bkLink(await projPid(S.proj)); if (!link) return;
  modal(`<h2>✅ An Kunden freigeben?</h2><p><b>${esc(ver.manifest.sequenz)}</b> ist eine <b>Prüfversion</b>: Das Kunden-Feedback ist umgesetzt,
    der Kunde sieht sie noch nicht.</p><p class="hint">Nach der Freigabe bekommt der Kunde in Framepoint „🎬 Neue Version ist da“.
    </p><label class="fr-wa-wahl"><input type="checkbox" id="frWa" checked> 💬 Kunde zusätzlich per WhatsApp benachrichtigen
    <span class="hint">(Claude schickt die Nachricht über die WhatsApp-App am PC)</span></label>
    <div class="row"><button onclick="closeModal()">Noch nicht</button><span class="grow"></span><button id="frJa" class="primary">Freigeben</button></div>`, (m) => {
    m.querySelector('#frJa').onclick = async () => {
      m.querySelector('#frJa').disabled = true;
      const mitWa = m.querySelector('#frWa').checked;
      let d;
      try { d = await (await fetch(`${link.url}/v1/version/freigeben?k=${encodeURIComponent(link.key)}&e=${encodeURIComponent(ver.export_id)}${mitWa ? '&whatsapp=1' : ''}`, { method: 'POST' })).json(); }
      catch { d = { ok: false, fehler: 'kein Internet' }; }
      log('freigabe', { version: ver.version_id, ok: !!d.ok, kunden: (d.kunden || []).length, fehler: d.fehler });
      if (!d.ok) { closeModal(); toast('Freigabe hat nicht geklappt: ' + (d.fehler || ''), 4500); return; }
      PRUEF.delete(ver.export_id); FREI.set(ver.export_id, Date.now()); $('btnFreigabe').classList.add('hidden'); renderTabs();
      const kunden = d.kunden || [];
      modal(`<h2>Freigegeben ✓</h2><p>„${esc(d.sequenz)}“ ist jetzt beim Kunden – Framepoint zeigt ${kunden.length ? esc(kunden.map((k) => k.name).join(', ')) : 'ihm'} „Neue Version ist da“.</p>
        ${!kunden.length ? '<p class="hint">Für dieses Projekt gibt es noch keinen Kunden-Link.</p>'
          : d.whatsapp ? '<p class="fr-wa">💬 WhatsApp an den Kunden ist beauftragt – Claude schickt sie über die WhatsApp-App am PC.</p>' : ''}
        <div class="row"><span class="grow"></span><button class="primary" onclick="closeModal()">OK</button></div>`);
    };
  });
}
$('btnFreigabe').onclick = () => frFreigeben();
// v5.8c (Robert 17.11.): Ein Download-Link darf das Fenster nicht „verbrauchen“ – es bleibt offen bzw. kommt nach der Rückkehr
// aus OneDrive wieder (iPad lädt die App dabei oft neu), bis man ✕/Fertig tippt oder alles löscht.
function finZu() { try { sessionStorage.removeItem('fp-fin-offen'); } catch { /* privat */ } closeModal(); }
const finWarOffen = () => { try { return sessionStorage.getItem('fp-fin-offen') === '1'; } catch { return false; } };
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && S.proj && finWarOffen() && finDaten && $('modal').classList.contains('hidden')) finFenster();
});
async function finPruefen() {
  if (!S.proj) return;
  try {
    const link = await bkLink(await projPid(S.proj)), b = $('btnFinal');
    if (!link) { b.classList.add('hidden'); return; }
    const r = await fetch(`${link.url}/v1/final?k=${encodeURIComponent(link.key)}`); if (!r.ok) return;
    finDaten = (await r.json()).final || null;
    b.classList.toggle('hidden', !finDaten);
    if (!finDaten) return;
    if (!link.abgeschlossen) await abgeschlossenMerken({ sequenz: finDaten.sequenz, zeit: finDaten.erstellt });   // z. B. auf einem anderen Gerät abgeschlossen
    const neu = S.ps && S.ps.finalGesehen !== finDaten.erstellt;
    b.classList.toggle('neu', neu);
    if ((neu || finWarOffen()) && $('modal').classList.contains('hidden')) finFenster();
  } catch { /* offline */ }
}
function finFenster(fd = finDaten, link = null) {
  if (!fd) return;
  const name = { instagram: 'Instagram', tiktok: 'TikTok', youtube: 'YouTube', master: 'Master' };
  const aufrOk = !!S.proj && !link;   // Aufräumen aus dem offenen Projekt heraus
  try { sessionStorage.setItem('fp-fin-offen', '1'); } catch { /* privat */ }   // v5.8c: nach Rückkehr aus OneDrive wieder öffnen
  modal(`<button class="ghost fin-x" onclick="finZu()" title="Schließen">✕</button><h2>🏁 Deine Final-Dateien</h2><p class="hint">${esc(fd.sequenz || '')} – tippen öffnet OneDrive (dort herunterladen).
    Die Links bleiben gültig, auch wenn du hier alles löschst.</p>
    ${(fd.dateien || []).map((d) => `<a class="pn-rec gold" style="display:block;text-align:center;text-decoration:none;margin:8px 0"
      href="${esc(d.url)}" target="_blank" rel="noopener">⬇ ${esc(name[d.zweck] || d.zweck)}${d.bytes ? ` · ${(d.bytes / 1e6).toFixed(0)} MB` : ''}</a>`).join('')}
    ${aufrOk ? '<button id="finAufr" class="pn-rec" style="background:var(--panel2)">🧹 Alles löschen &amp; Speicher freigeben</button>' : ''}
    <div class="row"><span class="grow"></span><button class="primary" onclick="finZu()">Fertig</button></div>`, (b) => {
    const a = b.querySelector('#finAufr'); if (a) { a.onclick = () => aufraeumenFragen(); aufrKnopfBeschriften(b); }
  });
  if (S.ps && !link) { S.ps.finalGesehen = fd.erstellt; save(); }
  $('btnFinal').classList.remove('neu');
}
/* ---------- Abgeschlossen + Aufräumen (Robert 14.11., v4.9w) ----------
 * Einmal abgeschlossen bleibt abgeschlossen: kein Senden/Abschließen mehr, nur Final-Links + Aufräumen. Aufräumen löscht auf DIESEM
 * Gerät alles zum Projekt (Footage, Versionen, Sprachnotizen, Anhänge, Stand) und im Briefkasten Versionen, Notizen, Musik und Stände
 * (POST /v1/aufraeumen; vor dem Melden der Final-Dateien merkt er es sich). Übrig bleibt nur die Startseiten-Kachel „🏁 abgeschlossen“
 * mit den Final-Links (✕ entfernt auch die). Ohne Aufräumen löschen sich die Daten im Briefkasten nach 30–60 Tagen von selbst. */
// Belegter Speicher (Robert 14.11.: „wie viel Speicher in Anspruch genommen worden ist“): Dateien des Projekts + Notizen/Anhänge
async function geraetBytes(proj) {
  let bytes = 0;
  for (const k of (await DB.keys('files')).filter((k) => String(k).startsWith(proj.id + '/'))) { const b = await DB.get('files', k).catch(() => null); bytes += (b && b.size) || 0; }
  for (const id of notizIds(await DB.get('state', proj.id).catch(() => null))) { const b = await DB.get('notes', id).catch(() => null); bytes += (b && b.size) || 0; }
  return bytes;
}
function notizIds(st) {
  const ids = new Set();
  const lauf = (o) => { if (Array.isArray(o)) o.forEach(lauf); else if (o && typeof o === 'object') { if (typeof o.id === 'string' && (o.mime || o.art || o.dur !== undefined)) ids.add(o.id); Object.values(o).forEach(lauf); } };
  lauf(st);
  return ids;
}
async function briefkastenBytes(link) {   // Versionen des Projekts im Briefkasten (Notizen sind klein)
  try { const j = await (await fetch(`${link.url}/v1/versionen?k=${encodeURIComponent(link.key)}`)).json(); return (j.versionen || []).reduce((a, v) => a + (v.bytes || 0), 0); } catch { return null; }
}
async function aufrKnopfBeschriften(b) {   // „🧹 Alles löschen & 1,24 GB freigeben“
  const k = b && b.querySelector('#agAufr, #finAufr'); if (!k || !S.proj) return;
  const n = await geraetBytes(S.proj).catch(() => 0);
  if (k.isConnected) k.innerHTML = `🧹 Alles löschen &amp; ${mbGb(n)} freigeben`;
}
async function abgeschlossenMerken(info) {
  const pid = S.proj ? await projPid(S.proj) : null, link = pid ? await bkLink(pid) : null;
  if (link && !link.abgeschlossen) { link.abgeschlossen = info; await DB.put('state', link, '__bk__' + pid); }
  if (S.ps && !S.ps.abgeschlossen) { S.ps.abgeschlossen = info; save(); }
}
function abgeschlossenFenster(link) {
  const info = link.abgeschlossen || (S.ps && S.ps.abgeschlossen) || {};
  modal(`<h2>🏁 Projekt abgeschlossen</h2>
    <p>${esc(info.sequenz || (finDaten && finDaten.sequenz) || link.projekt || '')} ist das Endergebnis${info.zeit ? ` (seit ${new Date(info.zeit).toLocaleDateString('de-DE')})` : ''}.
    ${finDaten ? 'Deine Final-Dateien liegen bereit.' : 'Blue Tacit erstellt die Final-Dateien – du bekommst eine Mitteilung mit dem Link.'}</p>
    ${finDaten ? '<button id="agFinal" class="gold pn-rec">🏁 Final-Dateien öffnen</button>' : ''}
    <button id="agAufr" class="pn-rec" style="background:var(--panel2)">🧹 Alles löschen &amp; Speicher freigeben</button>
    <p class="hint">Löscht alle Videos, Versionen und Sprachnotizen, die Framepoint für dieses Projekt auf diesem Gerät geladen hat, und
    die Daten im Blue-Tacit-Briefkasten. In OneDrive wird nichts gelöscht – die Final-Dateien bleiben.</p>
    <div class="row"><span class="grow"></span><button onclick="closeModal()">Schließen</button></div>`, (b) => {
    const f = b.querySelector('#agFinal'); if (f) f.onclick = () => finFenster();
    b.querySelector('#agAufr').onclick = () => aufraeumenFragen();
    aufrKnopfBeschriften(b);
  });
}
async function aufraeumenFragen() {
  const proj = S.proj; if (!proj) return;
  const pid = await projPid(proj), link = await bkLink(pid);
  if ((await bkQ(pid)).length) { toast('Erst muss alles gesendet sein (Internet?) – dann nochmal', 4000); bkRetry(); return; }
  const bytes = await geraetBytes(proj), bkBytes = link ? await briefkastenBytes(link) : null;
  modal(`<h2>🧹 Alles löschen?</h2>
    <p>Belegt sind <b>${mbGb(bytes)}</b> auf diesem Gerät${bkBytes ? ` und <b>${mbGb(bkBytes)}</b> im Blue-Tacit-Briefkasten` : ''}.</p>
    <p>Gelöscht wird alles, was Framepoint zu „${esc(proj.meta.name)}“ geladen hat: Videos, Versionen, Sprachnotizen, Anhänge und dein Stand –
    hier auf dem Gerät und im Briefkasten.</p>
    <p class="hint"><b>In OneDrive wird nichts gelöscht.</b> Die Final-Dateien bleiben, die Links findest du weiter auf der Startseite unter
    „🏁 abgeschlossen“. Das Löschen lässt sich nicht rückgängig machen.</p>
    <div class="row"><button onclick="closeModal()">Abbrechen</button><span class="grow"></span><button id="aufrJa" class="primary danger">Alles löschen</button></div>`, (b) => {
    b.querySelector('#aufrJa').onclick = async () => {
      b.querySelector('#aufrJa').disabled = true; b.querySelector('#aufrJa').textContent = 'Lösche …';
      let server = 'offline';
      if (link) { try { const r = await fetch(`${link.url}/v1/aufraeumen?k=${encodeURIComponent(link.key)}`, { method: 'POST' }); const j = await r.json(); server = j.ok ? (j.sofort ? 'geloescht' : 'vorgemerkt') : 'fehler'; } catch { /* offline: Briefkasten löscht selbst nach 30–60 Tagen */ } }
      await geraetLeeren(proj);
      if (link) { link.aufgeraeumt = { zeit: new Date().toISOString(), server, bytes, bk_bytes: bkBytes, projekt: proj.meta.name }; link.abgeschlossen = link.abgeschlossen || {}; await DB.put('state', link, '__bk__' + pid); }
      log('aufraeumen', { mb: Math.round(bytes / 1e6), server });
      S.proj = null; S.ps = null; S.state = null; S.ver = null; closeModal();
      toast(`🧹 ${mbGb(bytes)} auf dem Gerät freigegeben${server === 'offline' ? ' (Briefkasten löscht sich in 30–60 Tagen selbst)' : bkBytes ? ` · ${mbGb(bkBytes)} im Briefkasten` : ''} ✓`, 5000);
      showHome();
    };
  });
}
// Alles eines Projekts aus IndexedDB: Dateien (Footage, Filmstreifen, Versionen), alle Notizen/Anhänge im Stand, Stand, Projekt
async function geraetLeeren(proj) {
  if (typeof stopAlles === 'function') stopAlles();
  stopPlay();
  for (const k of (await DB.keys('files')).filter((k) => String(k).startsWith(proj.id + '/'))) await DB.del('files', k).catch(() => {});
  const st = await DB.get('state', proj.id).catch(() => null);
  for (const id of notizIds(st)) await DB.del('notes', id).catch(() => {});
  await DB.del('state', proj.id).catch(() => {}); await DB.del('projects', proj.id).catch(() => {});
  try { if ((JSON.parse(localStorage.getItem('fp-notfall') || 'null') || {}).pid === proj.id) localStorage.removeItem('fp-notfall'); } catch { /* egal */ }   // sonst käme der alte Stand beim nächsten Laden zurück
  if (S.urls) { for (const u of S.urls.values()) { try { URL.revokeObjectURL(u); } catch { /* egal */ } } S.urls.clear(); }
}
$('btnFinal').onclick = () => finFenster();
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') finPruefen(); });
setInterval(() => { if (document.visibilityState === 'visible') finPruefen(); }, 180000);
$('btnSend').onclick = () => bkSendenFragen();

/* ---------- Start ---------- */
(async () => {
  await DB.open(); DB.gestartet = true;
  if (document.readyState === 'loading') await new Promise((r) => document.addEventListener('DOMContentLoaded', r, { once: true }));   // v5.11: erst starten, wenn voiceover.js/sprechtext.js da sind (langsames Netz: „VO is not defined“)
  const oldLog = await DB.get('state', '__log__').catch(() => null);
  if (oldLog && oldLog.length) LOG.unshift(...oldLog.slice(-LOG_MAX + 50));
  log('app-start', { v: APP_VERSION, ua: navigator.userAgent.slice(0, 120), standalone: !!navigator.standalone || matchMedia('(display-mode: standalone)').matches });
  // Hat iOS die App neu gestartet, während die Dateiauswahl offen war? Dann ist die Auswahl verloren → klar sagen
  try {
    const a = JSON.parse(localStorage.getItem('fp-auswahl') || 'null');
    localStorage.removeItem('fp-auswahl');
    if (a && Date.now() - a.t < 5 * 60e3) {
      log('neustart-waehrend-auswahl', { wo: a.wo, vor_s: Math.round((Date.now() - a.t) / 1000) });
      setTimeout(() => modal(`<h2>Auswahl unterbrochen</h2><p>Das iPad hat Framepoint während der Dateiauswahl neu gestartet – die gewählten Dateien sind nicht angekommen.</p>
        <p class="hint">Bitte noch einmal wählen und dabei den Knopf <b>nur einmal</b> antippen. Liegen die Dateien in OneDrive, vorher in der Dateien-App einmal öffnen bzw. „Offline verfügbar“ machen, damit sie nicht erst beim Import geladen werden.</p>
        <div class="row"><span class="grow"></span><button class="primary" onclick="closeModal()">OK</button></div>`), 600);
    }
  } catch { /* egal */ }
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
  $('appVer').textContent = `Framepoint ${APP_VERSION}`;
  await showHome();
  { const hi = new Image(); hi.onload = () => $('hero').classList.add('has-img'); hi.src = 'hero.jpg'; }
  // ?import=<Pfad>/ lädt einen Projektordner vom selben Server (Testserver am PC, ohne Dateiauswahl)
  const q = new URLSearchParams(location.search);
  const imp = q.get('import');
  // ?bk bleibt in der Adresse: legt man die Seite in Safari „Zum Home-Bildschirm“, startet die App genau mit dieser Adresse
  // (Manifest ohne start_url) und richtet sich in ihrem eigenen Speicher selbst ein (Robert 08.11.)
  bkRetry();
  if (imp && !/^[a-z]+:|^\/\//i.test(imp)) { // nur Ordner derselben Seite
    history.replaceState(null, '', location.pathname);
    const base = imp.endsWith('/') ? imp : imp + '/';
    const meta = await (await fetch(base + 'projekt.json')).json();
    const files = [new File([JSON.stringify(meta)], 'projekt.json')];
    const lazy = meta.clips.flatMap((c) => [c.file, c.sprite]).map((n) => ({
      name: n, arrayBuffer: async () => (await fetch(base + encodeURIComponent(n))).arrayBuffer(),
    }));
    await importFiles([...files, ...lazy]);
    // &version=<Pfad zur JSON> (mehrfach möglich): Version gleich mit importieren – für Tests ohne Dateiauswahl
    const vers = q.getAll('version');
    const mpid = await projectIdOf(meta);
    let p = null;
    for (const x of await DB.all('projects')) if ((await projPid(x)) === mpid) p = x;
    if (p && vers.length) {
      await openProject(p.id);
      for (const vj of vers) {
        if (/^[a-z]+:|^\/\//i.test(vj)) { log('version-url-abgelehnt', { vj }); continue; } // nur Pfade derselben Seite
        const jb = await (await fetch(vj)).blob();
        const m = JSON.parse(await jb.text());
        const dir = vj.slice(0, vj.lastIndexOf('/') + 1);
        const vb = await (await fetch(dir + encodeURIComponent(m.export.datei))).blob();
        await importVersionPair([new File([jb], vj.split('/').pop()), new File([vb], m.export.datei, { type: 'video/mp4' })]);
      }
    }
  }
  // ?bk=<Schlüssel>[&bkurl=…]: Senden an Blue Tacit einrichten – nach einem Import, damit der Hinweis sichtbar bleibt
  if (q.get('bk')) {
    const bkurl = q.get('bkurl');
    if (bkurl && bkOk(bkurl)) { try { localStorage.setItem('bk-url', bkurl); } catch { /* egal */ } }
    await bkSetup(q.get('bk'), bkurl || (() => { try { return localStorage.getItem('bk-url'); } catch { return null; } })());
  }
})();
