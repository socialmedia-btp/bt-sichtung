'use strict';
/* ---------- Voice-over (v5.10, Robert 25.12.) ----------
 * Roter Punkt in der Schnittversion: Das Video springt 3 s zurück und läuft an (3-2-1 im Bild), ab dem Abspielzeiger zählt die Aufnahme.
 * Technisch ein Marker mit vo: true (t = Beginn, dauer = Länge) und genau einer Notiz art 'vo'; `vor` = Sekunden am Dateianfang, die
 * vor t liegen (Vorlauf). Damit laufen Speichern, Senden, Briefkasten und Rückgängig wie bei Sprachnotizen.
 * Überlappen sich Aufnahmen, gilt die neuere (wie beim Cut-Takt). Beim Abspielen liegt die Stimme über der Version. */
const VO_VORLAUF = 3;
let VO = null;                    // laufende Aufnahme {t, ab, r, start, proben, dest, ersetzt}
let voCtx = null, voSpielt = null; const voPuffer = new Map();
let voMithoeren = false; try { voMithoeren = localStorage.getItem('voMithoeren') === '1'; } catch { /* egal */ }
// v5.12 (Lena 01.01.): Der Film ist zu Ende, die Stimme noch nicht → letztes Bild bleibt stehen, S.playing bleibt an (jeder Stopp wirkt wie sonst).
// Aufnahme läuft bis „Fertig“ weiter, beim Anhören klingt der Überhang aus. {T: Abspielzeiger, bis: Ende laut performance.now()}
let voEnde = null;
const VO_MAX_UEBER = 600;         // nur gegen vergessene Aufnahmen: 10 min nach dem Filmende sichern
const voJetzt = (v) => median(v.proben) + (performance.now() - v.start) / 1000;
const voFilmende = () => S.clips[0].s + S.clips[0].dur;
const voUeber = (st) => Math.max(0, ...st.map((o) => o.b - voFilmende()));
const voUeberHinweis = (x) => (x > 0.3 ? `<div class="hint">Läuft ${x.toFixed(1).replace('.', ',')} s über das Filmende hinaus. Im Schnitt wird der Film dafür verlängert.</div>` : '');
const voListe = (c = S.state) => ((c && c.selections) || []).filter((s) => s.vo && s.notes.length);
const median = (a) => { const b = [...a].sort((x, y) => x - y); return b.length ? b[b.length >> 1] : null; };

// Gültige Abschnitte: neuere Aufnahmen verdecken ältere. {s, n, a, b} in Zeiten der Version, ab = Stelle in der Audiodatei
function voAbschnitte(c = S.state) {
  let out = [];
  for (const s of voListe(c).sort((x, y) => x.created - y.created)) {
    for (const { a, b, ab, id } of stStuecke(s, c)) {   // v5.11: mit Sprechtext nur Stücke, die zum jetzigen Text gehören
      out = out.flatMap((o) => (o.b <= a || o.a >= b ? [o] : [...(o.a < a ? [{ ...o, b: a }] : []), ...(o.b > b ? [{ ...o, a: b, ab: o.ab + b - o.a }] : [])]));
      out.push({ s, a, b, ab, id });
    }
  }
  if (stText(c)) out = out.map((o) => (o.a < VBASE ? { ...o, a: VBASE, ab: o.ab + VBASE - o.a } : o));   // verschobene Passage: nicht vor den Filmanfang
  return out.filter((o) => o.b - o.a > 0.04).sort((x, y) => x.a - y.a).map((o) => ({ ...o, n: o.s.notes[0] }));
}

/* ----- Aufnahme ----- */
let voTipp = 0;
async function voKnopf(ersetzt, passage = null) {
  if (performance.now() - voTipp < 600) return;   // Doppeltipp
  voTipp = performance.now();
  if (VO) { voStopp(); return; }
  if (rec || recStarting || pnRec) { toast('Erst die Sprachnotiz beenden'); return; }
  if (!S.proj || !isVersionView()) { toast('Voice-over geht in einer Schnittversion'); return; }
  if (S.vorbereitung) { toast('Video wird noch vorbereitet …'); return; }
  if (S.clips[0].missing) { toast('Das Video fehlt auf diesem Gerät'); return; }
  if (ersetzt && S.T >= S.clips[0].s + S.clips[0].dur - 0.3) { toast('Zu nah am Ende – bitte erst nach vorn verschieben'); return; }
  recStarting = true;
  stopPlay(); voStille(); endReel(); if (CUT.mode) toggleCutMode(false);
  const c0 = S.clips[0], T = S.T >= c0.s + c0.dur - 0.3 ? c0.s : Math.max(S.T, c0.s);
  // iPad: Video im Fingertipp freischalten (play() nach dem Warten aufs Mikrofon gilt sonst nicht mehr als Tipp)
  try { video.muted = !voMithoeren; const p = video.play(); video.pause(); if (p && p.catch) p.catch(() => {}); } catch { /* egal */ }
  const mime = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m));
  let stream, r;
  try {   // ohne Telefon-Filter: Stimme klingt voller; der Filmton ist während der Aufnahme aus
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
    r = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: 192000 });
  } catch (e) {
    recStarting = false; if (stream) stream.getTracks().forEach((x) => x.stop());
    log('mikro-fehler', { name: e.name, msg: e.message, vo: true }); toast('Kein Mikrofonzugriff – in den Einstellungen erlauben'); return;
  }
  const ziel = { pid: S.proj.id, ctx: S.state, ende: voFilmende() }, chunks = [];
  const v = VO = { t: T, r, start: 0, proben: [], ende: T, halt: 0, passage };
  r.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  r.onstart = () => { v.start = performance.now(); };
  r.onstop = () => voFertig(v, stream, new Blob(chunks, { type: r.mimeType || mime || 'audio/mp4' }), ziel, ersetzt);
  rec = r; recStarting = false;       // sperrt Senden/Speichern/Projektwechsel wie bei jeder Sprachnotiz
  S.curSel = null; S.selTake = null;
  S.T = Math.max(c0.s, T - VO_VORLAUF); showFrame(true); renderSide();
  v.halt = VO_VORLAUF - (T - S.T);    // ganz am Anfang fehlt Vorlauf → so lange zählt es im Standbild
  try { r.start(); } catch (e) {
    VO = null; rec = null; stream.getTracks().forEach((q) => q.stop()); S.T = T; showFrame(true); requestDraw();
    log('mikro-fehler', { name: e.name, vo: true }); toast('Aufnahme ging nicht – bitte noch einmal antippen'); return;
  }
  document.body.classList.add('vo-an');
  log('vo-start', { pos: +(T - c0.s).toFixed(2), halt: +v.halt.toFixed(2), ton: voMithoeren });
  const los = performance.now();
  v.uhr = setInterval(() => {
    if (VO !== v) return;
    if (S.playing) v.laeuft = true;
    if (!v.laeuft && (performance.now() - los) / 1000 >= v.halt) { v.laeuft = true; play(); }
    voAnzeige(v, v.laeuft ? 0 : v.halt - (performance.now() - los) / 1000);
  }, 60);
  voAnzeige(v, v.halt);
}
// aus playTick: Zuordnung Videozeit ↔ Aufnahmezeit sammeln (Median → unempfindlich gegen einzelne Ruckler)
function voProbe(springt) {   // springt = echter Sprung laut playTick (iOS lässt video.seeking manchmal fälschlich stehen)
  if (!VO || !VO.start || springt || video.paused) return;
  const pos = S.clips[0].s + video.currentTime;
  if (video.currentTime !== VO.letzte) { VO.letzte = video.currentTime; VO.proben.push(pos - (performance.now() - VO.start) / 1000); }
  VO.ende = Math.max(VO.ende, pos);
}
// aus playTick am Filmende: true = es geht ohne Bild weiter
function voAmEnde() {
  const jetzt = performance.now(), rest = VO ? (VO.proben.length && !VO.stoppt ? VO_MAX_UEBER : 0) : voSpielt ? voSpielt.ende - voCtx.currentTime : 0;
  if (rest < 0.05) return false;
  voEnde = { T: S.T, bis: jetzt + (VO ? rest : rest + 10) * 1000 };   // Anhören endet nach der Audio-Uhr, +10 s nur falls die hängt
  video.pause(); vTempo.pause(); log('vo-filmende', { aufnahme: !!VO, rest: +rest.toFixed(2) });
  return true;
}
function voEndeTick() {
  if (VO) VO.ende = Math.max(VO.ende, voJetzt(VO));
  if ((!VO && (!voSpielt || voCtx.currentTime >= voSpielt.ende)) || performance.now() >= voEnde.bis || Math.abs(S.T - voEnde.T) > 0.05) stopPlay();   // ausgeklungen oder woandershin gespult
  requestDraw();
}
function voAnzeige(v, rest) {
  const bis = rest > 0 ? v.t - S.T + rest : v.t - S.T, el = $('countdown'), vor = bis > 0.02;
  el.classList.toggle('hidden', !vor); if (vor) el.textContent = Math.min(VO_VORLAUF, Math.ceil(bis));
  document.body.classList.toggle('vo-live', !vor);
  $('voZeit').textContent = vor ? 'Gleich los …' : `${voEnde ? 'Läuft weiter' : 'Aufnahme'} ${((voEnde ? v.ende : S.T) - v.t).toFixed(1).replace('.', ',')} s`;
  requestDraw();
}
function voStopp() {
  const v = VO; if (!v || v.stoppt) return;
  if (voEnde) v.ende = Math.max(v.ende, voJetzt(v));
  v.stoppt = true; clearInterval(v.uhr); voTipp = lastToggle = performance.now();
  if (S.playing) stopPlay();
  try { if (v.r.state !== 'inactive') v.r.stop(); } catch (e) { log('vo-stopp-fehler', { name: e.name }); }
}
async function voFertig(v, ...rest) {   // Senden/Speichern bleibt gesperrt, bis die Aufnahme wirklich gesichert ist
  try { await voSichern(v, ...rest); } finally { if (rec === v.r) rec = null; }
  stNachholen(); stHolen();   // v5.11: während der Aufnahme eingetroffene Textfassung
}
async function voSichern(v, stream, blob, ziel, ersetzt) {
  clearInterval(v.uhr); stream.getTracks().forEach((x) => x.stop());
  $('countdown').classList.add('hidden'); document.body.classList.remove('vo-an', 'vo-live');
  VO = null; video.muted = S.muted;
  if (voCtx) { voCtx.close().catch(() => {}); voCtx = null; }    // iOS wechselt nach dem Mikrofon die Abtastrate → neu anlegen
  if (S.playing) stopPlay();
  const t0 = median(v.proben), dauer = +(v.ende - v.t).toFixed(3);
  if (t0 == null || dauer < 0.3 || !blob.size) { log('vo-verworfen', { dauer }); toast('Abgebrochen – nichts aufgenommen'); S.T = v.t; showFrame(true); requestDraw(); return; }
  if (v.passage && stZuKurz(ziel.ctx, v.passage, dauer)) { log('vo-zu-kurz', { dauer }); toast('Zu kurz für diese Passage – nicht gespeichert, nichts ersetzt', 4000); S.T = v.t; showFrame(true); requestDraw(); return; }
  const ueber = v.ende - ziel.ende, streu = Math.max(...v.proben.map((x) => Math.abs(x - t0)));
  const n = { id: uid(), mime: blob.type, dur: (performance.now() - v.start) / 1000, art: 'vo', vor: +(v.t - t0).toFixed(3), created: Date.now() };
  try { await DB.put('notes', blob, n.id); } catch (e) { log('vo-speicher-fehler', { msg: String(e && e.message) }); toast('Aufnahme konnte nicht gespeichert werden (Speicher voll?)', 5000); return; }
  if (!S.proj || S.proj.id !== ziel.pid) { log('vo-projekt-gewechselt'); toast('Projekt gewechselt – Voice-over nicht übernommen', 4000); return; }
  // gleicher Beginn = Ersatz (auch wenn die neue Aufnahme kürzer ist); ↶ holt die alte zurück
  const passagen = stVerknuepfen(ziel.ctx, v.t, dauer, n.vor, v.passage), mitText = stPassagen(ziel.ctx).length > 0;   // v5.11: welche Passagen sind damit gesprochen?
  const weg = ziel.ctx.selections.filter((q) => (q.id === ersetzt || (q.vo && Math.abs(q.t - v.t) < 0.3))
    && (!mitText || (stLinks(q, ziel.ctx).length && stLinks(q, ziel.ctx).every((l) => passagen.some((x) => x.id === l.id)))));   // deckt die alte noch andere Passagen ab oder ist nicht zugeordnet, bleibt sie
  const m = { id: uid(), kind: 'marker', vo: true, t: v.t, dauer, stars: 0, text: weg.map((q) => q.text).filter(Boolean).join(' · '), notes: [n], created: Date.now(), ...(passagen.length ? { passagen } : {}) };
  ziel.ctx.selections = ziel.ctx.selections.filter((q) => !weg.includes(q)); ziel.ctx.selections.push(m);
  log('vo-ende', { dauer, vor: n.vor, streuung: +streu.toFixed(3), kb: Math.round(blob.size / 1024) });
  if (streu > 0.25) toast('Das Video hat beim Aufnehmen geruckelt – bitte einmal anhören', 4500);
  else if (v.passage && dauer < 0.6 * ((p) => (p ? p.ende - p.start : 0))(stPassagen(ziel.ctx).find((p) => p.id === v.passage))) toast('Deutlich kürzer als die Passage – bitte anhören. ↶ holt die alte Aufnahme zurück', 5000);
  else if (mitText && !passagen.length) toast('Gespeichert, gehört aber zu keiner Passage – kommt nicht in den Schnitt', 5000);
  else toast('🔴 Voice-over gespeichert – ▶ Anhören' + (ueber > 0.3 ? ` · ${ueber.toFixed(1).replace('.', ',')} s länger als der Film` : ''), ueber > 0.3 ? 4000 : 2500);
  if (S.state === ziel.ctx) { S.curSel = v.passage ? null : m; S.curPass = v.passage; S.T = m.t; showFrame(true); }   // Passage: Karte bleibt offen
  changed();
}

/* ----- Abspielen: Stimme über der Version ----- */
function voBereit() {   // aus play(), also im Fingertipp
  if (VO || !isVersionView() || !voListe().length) return;
  if (!voCtx) voCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (voCtx.state !== 'running') voCtx.resume().catch(() => {});
  for (const s of voListe()) voLaden(s.notes[0]);
}
async function voLaden(n) {
  if (voPuffer.has(n.id)) return;
  voPuffer.set(n.id, null);
  try {
    const b = await DB.get('notes', n.id); if (!b) return;
    const buf = await voCtx.decodeAudioData(await b.arrayBuffer());
    let max = 0; for (const x of buf.getChannelData(0)) { const y = Math.abs(x); if (y > max) max = y; }
    voPuffer.set(n.id, { buf, laut: max > 0.001 ? Math.min(8, 0.9 / max) : 1 });   // nur Vorschau: leise Aufnahmen anheben
  } catch (e) { voPuffer.delete(n.id); log('vo-laden-fehler', { name: e && e.name }); toast('Voice-over kann hier nicht vorgespielt werden – die Aufnahme ist gespeichert', 4000); }
}
function voStille() {
  if (voSpielt) { try { voSpielt.q.stop(); } catch { /* schon zu Ende */ } voSpielt = null; }
  if (video.volume !== 1) video.volume = 1;
}
function voTick(springt) {     // aus playTick
  if (VO) { voProbe(springt); return; }
  const o = S.playing && !S.muted && voCtx && !springt && isVersionView() ? voAbschnitte().find((x) => S.T >= x.a && S.T < x.b - 0.02) : null;
  const p = o && voPuffer.get(o.n.id);
  if (!p) { if (voSpielt) voStille(); return; }
  const soll = o.ab + S.T - o.a;
  if (voSpielt && voSpielt.id === o.n.id && voSpielt.a === o.a && Math.abs(voSpielt.pos + voCtx.currentTime - voSpielt.seit - soll) < 0.15) return;
  voStille();
  const q = voCtx.createBufferSource(), g = voCtx.createGain(); q.buffer = p.buf; g.gain.value = p.laut; q.connect(g); g.connect(voCtx.destination);
  q.start(0, Math.max(0, soll), o.b - S.T);
  voSpielt = { id: o.n.id, a: o.a, q, pos: soll, seit: voCtx.currentTime, ende: voCtx.currentTime + o.b - S.T };
  video.volume = 0.3;   // Musik leiser unter der Stimme (iPad ignoriert das – dort läuft sie normal weiter)
}
function voAnhoeren(s) { jumpTo(s); const st = stStuecke(s), t0 = st.length ? st[0].a : s.t, t1 = st.length ? st[st.length - 1].b : s.t + s.dauer; S.T = Math.max(S.clips[0].s, t0 - 1); showFrame(true); lastToggle = 0; play(); clearInterval(selStop); selStop = setInterval(() => { if (!S.playing || S.T >= t1 + 0.3) { clearInterval(selStop); stopPlay(); } }, 30); }

/* ----- Karte in der Seitenleiste, Balken in der Zeitleiste, Export ----- */
function voKarte(box, s) {
  const raus = !stStuecke(s).length;   // v5.11
  box.innerHTML = `<div class="card-title"><span class="dot" style="background:#ff453a"></span><span style="flex:1">Voice-over · ${durTxt(s.dauer)}</span>
      <button class="ghost danger" data-v="del" title="Voice-over löschen">🗑</button></div>
    <div class="card-row"><span class="val">${clock(s.t)} – ${clock(s.t + s.dauer)}</span></div>
    <div class="card-row vo-knoepfe"><button data-v="play" class="primary">▶ Anhören</button><button data-v="neu"><span class="vo-punkt"></span> Neu aufnehmen</button></div>
    <div class="card-row"><span class="lbl">Lage</span><button data-v="-">◂ früher</button><button data-v="+">später ▸</button></div>
    ${voUeberHinweis(voUeber(stStuecke(s)))}
    <div class="txt-anh"><input type="text" id="selText" placeholder="Hinweis zum Voice-over (optional)" value="${esc(s.text)}"></div>
    <div class="hint${raus ? ' st-warn' : ''}">${raus ? 'Kommt <b>nicht</b> in den Schnitt: Der Sprechtext wurde geändert, oder die Aufnahme gehört zu keiner Passage.' : 'Kommt nach dem Senden so in den Schnitt.'} Eine neue Aufnahme an derselben Stelle ersetzt die alte.</div>`;
  const ti = box.querySelector('#selText'); ti.oninput = () => { s.text = ti.value; save(); }; ti.onchange = () => changed();
  box.querySelectorAll('[data-v]').forEach((b) => b.onclick = () => {
    const k = b.dataset.v;
    if (VO) return;
    if (k === 'del') return deleteSel(s);
    if (k === 'play') return voAnhoeren(s);
    if (k === 'neu') {   // v5.11: die Passage kann inzwischen woanders liegen
      const P = stPassagen().filter((p) => stLinks(s).some((l) => l.id === p.id));
      stopPlay(); S.T = P.length ? P[0].a : s.t; return voKnopf(s.id, P.length === 1 ? P[0].id : null);
    }
    if (stText() && stLinks(s).length) { stopPlay(); s.versatz = +((s.versatz || 0) + (k === '+' ? 0.1 : -0.1)).toFixed(1); S.T = voPos(s); showFrame(true); return changed(); }   // v5.11: Lage folgt der Passage
    stopPlay(); s.t = clamp(s.t + (k === '+' ? 0.1 : -0.1), S.clips[0].s, S.clips[0].s + S.clips[0].dur - 0.1); S.T = s.t; showFrame(true); changed();
  });
}
function voBalken(s, x0, x1, y, h, cur, w) {
  const a = Math.max(x0, HEAD), b = Math.min(x1, w); if (b <= a) return;
  ctx.fillStyle = cur ? '#ff453a' : 'rgba(255,69,58,0.7)'; ctx.beginPath(); roundRect(x0, y, Math.max(12, x1 - x0), h, 4); ctx.fill();
  if (cur) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke(); }
  if (b - a > 74) { ctx.fillStyle = '#fff'; ctx.font = '700 11px sans-serif'; ctx.fillText('Voice-over', a + 6, y + h / 2 + 4); }
}
// für den Schnitt: gültige Abschnitte in Sekunden ab Versionsbeginn. Ein Rest, der erst hinter dem Filmende beginnt, ist das verdeckte Ende
// einer älteren Aufnahme (beim Anhören nie zu hören) → weg
const voExport = (c, base, dur = Infinity) => voAbschnitte(c).filter((o) => o.a - base < dur - 0.05).map((o) => ({ kommentar: o.s.id, notiz: o.n.id, start: +(o.a - base).toFixed(3), ende: +(o.b - base).toFixed(3), quelle_ab: +o.ab.toFixed(3), ...(o.id ? { passage: o.id } : {}) }));

$('voStopp').onclick = () => voStopp();
$('voTon').onclick = () => { voMithoeren = !voMithoeren; try { localStorage.setItem('voMithoeren', voMithoeren ? '1' : '0'); } catch { /* egal */ } if (VO) video.muted = !voMithoeren; voTonZeigen(); };
function voTonZeigen() { $('voTon').textContent = voMithoeren ? '🎧 Filmton an' : '🎧 Filmton aus'; $('voTon').classList.toggle('on', voMithoeren); }
voTonZeigen();
document.addEventListener('visibilitychange', () => { if (document.hidden && VO) voStopp(); });
