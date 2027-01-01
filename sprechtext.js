'use strict';
/* ---------- Sprechtext + Teleprompter (v5.11, Robert 30.12., Hub-Aufgabe 69) ----------
 * Der Text entsteht im Heimat-Chat, wird dort freigegeben und kommt über den Briefkasten (GET /v1/sprechtext) an die Version:
 * ctx.sprechtext = {rev, passagen: [{id, start, ende, text, aufnahme?, drin?}]}, Zeiten in Sekunden ab Versionsbeginn.
 * Beim Abspielen und Aufnehmen läuft er als Teleprompter mit. Jede Passage lässt sich einsprechen oder kommentieren.
 * Zuordnung Ton → Passage = festes Stück der Tondatei: {id, text, von, bis, ab} (Sekunden in der Datei, ab = Stelle, die auf dem
 * Beginn der Passage liegt). Sie steht am Voice-over-Marker (s.passagen, beim Aufnehmen) oder kommt aus dem Chat (p.aufnahme mit
 * notiz-ID, bei frei Eingesprochenem). Die Lage im Film wird immer frisch aus p.start berechnet → Verschieben braucht keinen Abgleich.
 * Mit Sprechtext gelangt nur in den Schnitt, was zu einer Passage gehört und deren jetzigen Text spricht. */
const stNorm = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();   // Satzzeichen/Groß-klein ändern die Aufnahme nicht
const stText = (c = S.state) => (c && c.sprechtext && Array.isArray(c.sprechtext.passagen) ? c.sprechtext : null);
const stPassagen = (c = S.state) => { const t = stText(c); return t ? t.passagen.map((p, i) => ({ ...p, nr: i + 1, a: VBASE + p.start, b: VBASE + p.ende })) : []; };
// nur saubere Daten übernehmen (Speicherdateien können von überall kommen)
const stStueckOk = (x, felder) => !x || (typeof x.text === 'string' && felder.every((f) => Number.isFinite(x[f])));
const stGueltig = (d) => !!d && Number.isInteger(d.rev) && Array.isArray(d.passagen) && new Set(d.passagen.map((p) => p && p.id)).size === d.passagen.length
  && d.passagen.every((p) => p && typeof p.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(p.id) && typeof p.text === 'string' && Number.isFinite(p.start) && Number.isFinite(p.ende) && p.start >= 0 && p.ende > p.start
    && stStueckOk(p.aufnahme, ['von', 'bis', 'ab']) && stStueckOk(p.drin, ['start']));
const stNeuer = (x, y) => (stGueltig(y) && (!x || y.rev > x.rev) ? { rev: y.rev, passagen: y.passagen } : x || undefined);

// Zuordnungen einer Aufnahme: beim Sprechen gemerkte + im Chat festgelegte
function stLinks(s, c = S.state) {
  const t = stText(c), n = s.notes[0]; if (!t || !n) return s.passagen || [];
  return [...(s.passagen || []), ...t.passagen.filter((p) => p.aufnahme && p.aufnahme.notiz === n.id).map((p) => ({ id: p.id, text: p.aufnahme.text, von: p.aufnahme.von, bis: p.aufnahme.bis, ab: p.aufnahme.ab }))];
}
// neueste Aufnahme, die den jetzigen Text der Passage spricht: {s, l} oder null
function stAufnahme(p, c = S.state) {
  let best = null;
  for (const s of voListe(c)) for (const l of stLinks(s, c)) if (l.id === p.id && stNorm(l.text) === stNorm(p.text) && (!best || s.created > best.s.created)) best = { s, l };
  return best;
}
// offen = noch nie gesprochen · neu = Text geändert · lage = steckt im Ton der Version, aber an anderer Stelle · ok
function stStatus(p, c = S.state) {
  if (stAufnahme(p, c)) return 'ok';
  if (p.drin && stNorm(p.drin.text) === stNorm(p.text)) return Math.abs(p.drin.start - p.start) < 0.021 ? 'ok' : 'lage';   // drin: Stimme ist schon im Ton dieser Version
  return p.drin || voListe(c).some((s) => stLinks(s, c).some((l) => l.id === p.id)) ? 'neu' : 'offen';
}
// Gültige Stücke einer Aufnahme {a, b, ab, id}: Zeiten der Version, ab = Stelle in der Tondatei
function stStuecke(s, c = S.state) {
  const n = s.notes[0], P = stPassagen(c);
  if (!stText(c) || (!P.length && !s.passagen)) return [{ a: s.t, b: s.t + s.dauer, ab: n.vor }];   // ohne (oder mit zurückgezogenem) Sprechtext wie bisher, außer die Aufnahme gehörte schon zu einem Text
  const da = (q) => q && stStatus(q, c) === 'ok', out = [];
  P.forEach((p, i) => {
    const x = stAufnahme(p, c); if (!x || x.s.id !== s.id) return;
    const l = x.l, a0 = p.a + l.von - l.ab + (s.versatz || 0), vor = P[i - 1], nach = P[i + 1];
    // nicht in die Nachbarpassage hineinreden, wenn die ihre eigene Aufnahme hat
    const a = da(vor) ? Math.max(a0, (vor.b + p.a) / 2) : a0, b = Math.min(a0 + l.bis - l.von, da(nach) ? (p.b + nach.a) / 2 : Infinity);
    if (b - a > 0.04) out.push({ a, b, ab: l.von + a - a0, id: p.id });
  });
  return out;
}
const voPos = (s) => { const x = stStuecke(s)[0]; return x ? x.a : s.t; };
const stUeberlang = (p) => {   // Sekunden, die in die nächste (gesprochene) Passage hineinragen und dort abgeschnitten werden
  const x = stAufnahme(p), n = stPassagen()[p.nr]; if (!x || !n || stStatus(n) !== 'ok') return 0;
  return Math.max(0, p.a + x.l.bis - x.l.ab + (x.s.versatz || 0) - n.a);
};
// Aufnahme ab t mit dieser Dauer: welche Passagen sind gesprochen? gezielt = über „Einsprechen“ an der Passage gestartet
function stVerknuepfen(c, t, dauer, vor, gezielt) {
  const P = stPassagen(c), ende = t + dauer;
  const drin = P.filter((p) => p.id === gezielt || Math.min(p.b, ende) - Math.max(p.a, t) >= (p.b - p.a) / 2);
  return drin.map((p) => {
    const i = P.findIndex((x) => x.id === p.id), v = P[i - 1], n = P[i + 1];
    const a = v && p.id !== gezielt ? clamp((v.b + p.a) / 2, t, ende) : t, b = n && (p.id !== gezielt || drin.some((x) => x.id === n.id)) ? clamp((p.b + n.a) / 2, t, ende) : ende;
    return { id: p.id, text: p.text, von: +(vor + a - t).toFixed(3), bis: +(vor + b - t).toFixed(3), ab: +(vor + p.a - t).toFixed(3) };
  });
}
// So schnell spricht niemand (22 Buchstaben/s) → versehentlich gestoppt
const stZuKurz = (c, id, dauer) => { const p = stPassagen(c).find((x) => x.id === id); return !!p && dauer < Math.max(0.5, stNorm(p.text).replace(/ /g, '').length / 22); };

/* ----- Text holen (Briefkasten) ----- */
const stHolt = new Map(), stWartet = new Map();   // laufende Abfragen (geteilt) · während einer Aufnahme eingetroffene Fassungen
function stHolen(ver = S.ver) {
  if (!ver || !S.proj) return Promise.resolve();
  if (!stHolt.has(ver)) stHolt.set(ver, stAbfragen(ver).finally(() => stHolt.delete(ver)));
  return stHolt.get(ver);
}
function stNachholen() { for (const [ver, d] of [...stWartet]) { stWartet.delete(ver); stUebernehmen(ver, d); } }   // direkt nach der Aufnahme
async function stAbfragen(ver) {
  try {
    const link = await bkLink(await projPid(S.proj)); if (!link) return;
    const ab = new AbortController(), zu = setTimeout(() => ab.abort(), 8000);
    const r = await fetch(`${link.url}/v1/sprechtext?k=${encodeURIComponent(link.key)}&v=${encodeURIComponent(ver.version_id)}`, { cache: 'no-store', signal: ab.signal }).then((x) => x.json()).finally(() => clearTimeout(zu));
    if (r && r.ok && r.sprechtext) stUebernehmen(ver, r.sprechtext);
  } catch { /* offline: der zuletzt geladene Text bleibt */ }
}
function stUebernehmen(ver, d) {
  if (!S.ps || !S.ps.versions.includes(ver) || !stGueltig(d)) return false;
  if (VO || rec || recStarting) { stWartet.set(ver, d); return false; }   // nie mitten in einer Aufnahme – stNachholen() direkt danach
  const alt = ver.ctx.sprechtext;
  if (alt && alt.rev >= d.rev) return false;
  // im Chat zugeordnete freie Aufnahmen merken: gelten nach einem zurückgezogenen Text nicht plötzlich wieder ganz
  for (const s of voListe(ver.ctx)) if (!s.passagen && [...((alt || {}).passagen || []), ...d.passagen].some((p) => p.aufnahme && p.aufnahme.notiz === s.notes[0].id)) s.passagen = [];
  ver.ctx.sprechtext = { rev: d.rev, passagen: d.passagen };
  // noch nicht gesendetes Feedback gilt auch für die neue Fassung
  for (const s of ver.ctx.selections) if (s.passage && !s.gesendet && alt && s.passage_rev === alt.rev && d.passagen.some((p) => p.id === s.passage)) s.passage_rev = d.rev;
  log('sprechtext-neu', { rev: d.rev, n: d.passagen.length });
  if (S.ver === ver) {
    lastSnap = snapState();   // kein eigener Rückgängig-Schritt
    const n = stPassagen().filter((p) => stStatus(p) !== 'ok').length;
    toast(!d.passagen.length ? '📝 Sprechtext wurde zurückgezogen' : `📝 ${alt ? 'Text aktualisiert' : 'Sprechtext ist da'} – ${n ? n + (n === 1 ? ' Passage' : ' Passagen') + ' einsprechen' : 'nichts neu einzusprechen'}`, 4000);
    save(); renderSide(); requestDraw();
  } else save();
  return true;
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') stHolen(); });
setInterval(() => { if (document.visibilityState === 'visible') stHolen(); }, 180000);

/* ----- Kommentar zur Passage ----- */
// Marker mit passage-ID, je Textfassung einer: Feedback zu einer älteren Fassung ist mit der neuen erledigt
function stKommentar(id, anlegen) {
  const P = stPassagen().find((p) => p.id === id), t = stText(); if (!P) return null;
  let m = sels().find((x) => x.passage === id && x.passage_rev === t.rev);
  if (!m && anlegen) { m = { id: uid(), kind: 'marker', passage: id, passage_rev: t.rev, t: P.a, stars: 0, text: '', notes: [], created: Date.now() }; sels().push(m); }
  if (m && anlegen) delete m.gesendet;
  return m || null;
}
const ST_TXT = { offen: ['● einsprechen', '#ff453a'], neu: ['● neu einsprechen', '#ff9f0a'], lage: ['● Zeit geändert, neu einsprechen', '#ff9f0a'], ok: ['✓ gesprochen', '#5ed6a0'] };
const stZeile = (t) => String(t).replace(/\s*\n\s*/g, ' / ');

/* ----- Seitenleiste ----- */
function stListe(list) {
  const P = stPassagen(); if (!P.length || !S.ver) return;
  const offen = P.filter((p) => stStatus(p) !== 'ok').length;
  list.insertAdjacentHTML('beforeend', `<div class="list-sub">📝 Sprechtext · Fassung ${esc(String(stText().rev))} · ${offen ? offen + ' offen' : 'alles gesprochen'}</div>`);
  for (const p of P) {
    const st = stStatus(p), k = stKommentar(p.id), el = document.createElement('div');
    el.className = 'sel-item st-item' + (S.curPass === p.id && !S.curSel ? ' cur' : '');
    el.innerHTML = `<span class="dot" style="background:${ST_TXT[st][1]}"></span><div class="t"><div class="l1">${p.nr} · ${esc(stZeile(p.text))}</div>
      <div class="l2">${clock(p.a)} · ${durTxt(p.b - p.a)} · ${ST_TXT[st][0]}</div></div><span class="st">${k && (k.text || k.notes.length) ? '💬' : ''}</span>`;
    el.onclick = () => stWaehlen(p.id);
    list.appendChild(el);
  }
}
function stWaehlen(id) {
  if (VO || rec) return;
  const p = stPassagen().find((x) => x.id === id); if (!p) return;
  stopPlay(); S.curSel = null; S.selTake = null; S.curPass = id; S.T = p.a; showFrame(true); renderSide(); requestDraw(); save();
}
const stGewaehlt = () => (S.ver && S.curPass && !S.selTake && !(S.curSel && sels().includes(S.curSel)) ? stPassagen().find((p) => p.id === S.curPass) || null : null);
function stKarte(box, p) {
  const st = stStatus(p), x = stAufnahme(p), lang = stUeberlang(p), k = () => stKommentar(p.id, true), m = stKommentar(p.id);
  box.innerHTML = `<div class="card-title"><span class="dot" style="background:${ST_TXT[st][1]}"></span><span style="flex:1">Passage ${p.nr} · ${ST_TXT[st][0].slice(2)}</span></div>
    <div class="card-row"><span class="val">${clock(p.a)} – ${clock(p.b)} · ${durTxt(p.b - p.a)}</span></div>
    <div class="st-text">${esc(p.text)}</div>
    <div class="card-row vo-knoepfe"><button data-p="rec" class="${st === 'ok' ? '' : 'primary'}"><span class="vo-punkt"></span> ${st === 'offen' ? 'Einsprechen' : 'Neu einsprechen'}</button>${st === 'ok' ? '<button data-p="play">▶ Anhören</button>' : ''}</div>
    ${lang > 0.3 ? `<div class="hint st-warn">Die Aufnahme ragt ${lang.toFixed(1).replace('.', ',')} s in Passage ${p.nr + 1} und wird dort abgeschnitten.</div>` : ''}
    ${x && x.s.notes.length ? voUeberHinweis(voUeber(stStuecke(x.s).filter((o) => o.id === p.id))) : ''}
    ${p.drin && x ? '<div class="hint">In der Vorschau hörst du auch die alte Stimme – sie steckt noch im Ton dieser Version und fliegt im Schnitt raus.</div>' : ''}
    <div class="txt-anh"><input type="text" id="stKomm" placeholder="Feedback: Wortlaut, Timing, anderes Bild …" value="${esc((m || {}).text || '')}"></div>
    <div class="notes">${notizZeilen((m || {}).notes || [], (i) => `data-pn="${i}"`, (i) => `data-dn="${i}"`)}
      <button data-p="notiz" class="rec-scene">🎙 Sprachnotiz als Feedback</button></div>
    <div class="hint">Feedback geht beim Senden in den Chat. Dort wird der Text angepasst und kommt neu hierher.</div>`;
  const ti = box.querySelector('#stKomm');
  ti.oninput = () => { k().text = ti.value; save(); };
  ti.onchange = () => { const q = stKommentar(p.id); if (q && !q.text && !q.notes.length) S.state.selections = sels().filter((y) => y !== q); changed(); };
  box.querySelector('[data-p=rec]').onclick = () => { if (VO) return; stopPlay(); S.T = p.a; voKnopf(null, p.id); };
  const pl = box.querySelector('[data-p=play]'); if (pl) pl.onclick = () => stAnhoeren(p);
  box.querySelector('[data-p=notiz]').onclick = () => toggleRec({ passage: p.id });
  box.querySelectorAll('[data-pn]').forEach((b) => b.onclick = () => playNote(stKommentar(p.id).notes[+b.dataset.pn]));
  box.querySelectorAll('[data-dn]').forEach((b) => b.onclick = () => { const q = stKommentar(p.id); q.notes = q.notes.filter((_, i) => i !== +b.dataset.dn); if (!q.text && !q.notes.length) S.state.selections = sels().filter((y) => y !== q); changed(); });
}
function stAnhoeren(p) {
  const x = stAufnahme(p), ende = Math.max(p.b, ...(x ? stStuecke(x.s).filter((o) => o.id === p.id).map((o) => o.b) : []));   // v5.12: bis die Stimme zu Ende ist
  stopPlay(); S.T = Math.max(S.clips[0].s, p.a - 1); showFrame(true); lastToggle = 0; play(); clearInterval(selStop);
  selStop = setInterval(() => { if (!S.playing || S.T >= ende + 0.5) { clearInterval(selStop); stopPlay(); } }, 30);
}

/* ----- Teleprompter über dem Bild ----- */
// v5.13 (Robert 01.01., Hub-Aufgabe 92): alle Passagen stehen untereinander. Wischen, Ziehen oder Mausrad scrollt von Hand, die gelbe
// Markierung läuft weiter; „Mitlaufen“ oder ein neuer Start holt den Text zurück. Tempo-Knopf: die Markierung geht schneller oder langsamer
// durch eine Passage, beginnt sie aber nie vor ihrer Stelle im Film. Auf Aufnahme und Zuordnung hat beides keinen Einfluss.
const ST_TEMPI = [1, 1.25, 1.5, 1.75, 2, 0.75];
let stGross = 1, stZu = false, stTempo = 1, stBild = '', stHand = false, stAb = 0, stT = 0, stLief = null, stZiel = -1, stZug = null, stWorte = [];
try { stGross = +(localStorage.getItem('stGross') ?? 1); stZu = localStorage.getItem('stZu') === '1'; const x = +localStorage.getItem('stTempo'); if (ST_TEMPI.includes(x)) stTempo = x; } catch { /* privat */ }
const stMerken = () => { try { localStorage.setItem('stGross', stGross); localStorage.setItem('stZu', stZu ? '1' : '0'); localStorage.setItem('stTempo', stTempo); } catch { /* egal */ } };
const stKomma = (x) => x.toFixed(1).replace('.', ',');
// Wann läuft die Markierung durch welche Passage? Gerechnet ab der Stelle, an der gestartet wurde
function stPlan(P) {
  let frei = -Infinity;
  return P.map((p) => { if (p.b <= stAb) return { von: p.a, bis: p.b }; const von = Math.max(p.a, frei); frei = von + (p.b - p.a) / stTempo; return { von, bis: frei }; });
}
function stBauen(el, P) {   // nur bei neuem Text, anderer Größe oder Auf-/Zuklappen – sonst ginge beim Scrollen die Stelle verloren
  el.className = `st-pult g${stGross}${stZu ? ' zu' : ''}`; stZug = null; stZiel = -1; stWorte = [];
  if (stZu) { el.innerHTML = '<button data-st="auf" title="Sprechtext zeigen">📝 Text</button>'; return; }
  el.innerHTML = `<div class="st-kopf"><b></b><span class="st-zeit"></span><span class="grow"></span><button data-st="mit" class="hidden" title="Text läuft wieder von selbst mit">Mitlaufen</button><button data-st="tempo" title="Tempo der Markierung"></button><button data-st="aa" title="Schriftgröße">Aa</button><button data-st="zu" title="Ausblenden">–</button></div>
    <div class="st-rolle">${P.map((p) => `<div class="st-p">${p.text.split(/(\s+)/).map((w) => (!w.trim() ? (w.includes('\n') ? '<br>' : ' ') : `<span>${esc(w)}</span>`)).join('')}</div>`).join('')}</div>`;
  stWorte = [...el.querySelectorAll('.st-p')].map((d) => { let bis = 0; const w = [...d.children].filter((x) => x.tagName === 'SPAN').map((x) => { const ab = bis; bis += x.textContent.length; return { x, ab }; }); return { d, w, ges: bis || 1 }; });
}
function stPult() {
  const el = $('stPult'), P = S.proj && S.ver && S.state === S.ver.ctx ? stPassagen() : [], lief = VO || S.playing;
  if (lief && lief !== stLief) stHand = false;   // neuer Start: Text läuft wieder mit
  if (VO) stAb = VO.t; else if (!S.playing || stLief !== lief || S.T < stT - 0.05 || S.T > stT + 1) stAb = S.T;
  stLief = lief; stT = S.T;
  const plan = stPlan(P), letzte = P.length - 1;
  if (!P.length || (!stZu && !VO && S.T >= Math.max(P[letzte].b, plan[letzte].bis))) { if (stBild !== '-') { stBild = '-'; stHand = false; el.classList.add('hidden'); } return; }
  const bild = JSON.stringify([stZu, stGross, stZu || P.map((p) => p.text)]);
  if (bild !== stBild) { stBild = bild; stBauen(el, P); }
  if (stZu) return;
  // beim Aufnehmen bleibt die Passage stehen, bis sie zu Ende ist – auch wenn man etwas länger braucht
  const T = VO && voEnde ? Math.max(S.T, VO.ende) : S.T;   // nach dem Filmende steht S.T, die Stimme läuft weiter
  let i = P.findIndex((p, k) => p.b > stAb && T < plan[k].bis + (VO ? 0.4 : 0)); if (i < 0) i = letzte;
  const p = P[i], { von, bis } = plan[i], f = clamp((T - von) / (bis - von), 0, 1), vor = von - T, drueber = T > p.b || !!(VO && voEnde);
  let wort = null;
  stWorte.forEach(({ d, w, ges }, k) => {
    d.className = `st-p${k < i ? ' alt' : k > i ? ' dann' : ' jetzt'}${k === i && drueber ? ' drueber' : ''}`;
    for (const { x, ab } of w) { const an = k === i && f > 0 && ab / ges < f; x.classList.toggle('an', an); if (an || (k === i && !wort)) wort = x; }
  });
  el.querySelector('b').textContent = `${p.nr}/${P.length}`;
  el.querySelector('.st-zeit').textContent = VO && voEnde ? 'Film zu Ende, sprich ruhig weiter' : vor > 0.05 ? `in ${stKomma(vor)} s` : drueber ? 'Zeit ist um' : `noch ${stKomma(p.b - S.T)} s`;
  el.querySelector('[data-st=tempo]').textContent = `${String(stTempo).replace('.', ',')}×`;
  el.querySelector('[data-st=mit]').classList.toggle('hidden', !stHand); el.querySelector('.st-kopf').classList.toggle('hand', stHand);
  const box = el.querySelector('.st-rolle');
  if (stHand || !wort || !box.clientHeight) { stZiel = -1; return; }
  const ziel = Math.round(clamp(wort.offsetTop - box.clientHeight / 4, 0, box.scrollHeight - box.clientHeight));   // laufendes Wort oben, darunter der nächste Satz
  if (ziel !== stZiel) { box.scrollTo({ top: ziel, behavior: stZiel < 0 ? 'auto' : 'smooth' }); stZiel = ziel; }
}
// Von Hand scrollen. Selbst gerechnet statt overflow: auto, weil im Vollbild touch-action: none gilt und ein Tipp aufs Bild die Aufnahme beendet
function stRollen(dy) { const box = $('stPult').querySelector('.st-rolle'); if (!box) return; stHand = true; box.scrollTo({ top: box.scrollTop + dy, behavior: 'instant' }); }
function stAuslaufen(z, zuletzt) {   // Schwung nach dem Loslassen
  requestAnimationFrame((t) => {
    if (stZug !== z) return; if (!stHand) { stZug = null; return; }
    const dt = Math.min(50, Math.max(0, t - zuletzt)); stRollen(-z.v * dt); z.v *= Math.exp(-dt / 325);
    if (Math.abs(z.v) > 0.02) stAuslaufen(z, t); else stZug = null;
  });
}
{
  const el = $('stPult');
  el.addEventListener('pointerdown', (e) => {   // alles auf der Tafel bleibt hier: nichts davon stoppt Aufnahme oder Film aus Versehen
    e.preventDefault(); e.stopPropagation();
    const b = e.target.closest('[data-st]');
    if (!b) {
      const box = el.querySelector('.st-rolle'); if (!box || (stZug && stZug.unten)) return;
      stZug = { id: e.pointerId, y: e.clientY, y0: e.clientY, t: e.timeStamp, v: 0, rest: 0, unten: true, weit: false, rollte: !!stZug };
      try { el.setPointerCapture(e.pointerId); } catch { /* egal */ }
      return;
    }
    const k = b.dataset.st;
    if (k === 'aa') stGross = (stGross + 1) % 3;
    else if (k === 'tempo') stTempo = ST_TEMPI[(ST_TEMPI.indexOf(stTempo) + 1) % ST_TEMPI.length];
    else if (k === 'mit') { stHand = false; stZug = null; stZiel = -2; }
    else { stZu = k === 'zu'; stHand = false; }
    stMerken(); stPult();
  });
  el.addEventListener('pointermove', (e) => {
    const z = stZug; if (!z || !z.unten || z.id !== e.pointerId) return;
    e.stopPropagation();
    if (!z.weit) { if (Math.abs(e.clientY - z.y0) < 6) return; z.weit = true; }
    const dy = e.clientY - z.y, dt = Math.max(1, e.timeStamp - z.t);
    z.v = 0.6 * (dy / dt) + 0.4 * z.v; z.y = e.clientY; z.t = e.timeStamp;
    const ganz = Math.round(z.rest + dy); z.rest += dy - ganz; stRollen(-ganz);
  });
  const los = (e) => {
    const z = stZug; if (!z || !z.unten || z.id !== e.pointerId) return;
    e.stopPropagation(); z.unten = false;
    if (z.weit && e.type === 'pointerup' && e.timeStamp - z.t < 80 && Math.abs(z.v) > 0.05) { z.v = clamp(z.v, -3, 3); stAuslaufen(z, performance.now()); return; }
    stZug = null;
    if (!z.weit && !z.rollte && e.type === 'pointerup' && !VO) ACT.play();   // Tippen = Play/Pause wie überall im Bild, nur nicht während der Aufnahme
  };
  el.addEventListener('pointerup', los); el.addEventListener('pointercancel', los);
  el.addEventListener('wheel', (e) => { if (stZu) return; e.preventDefault(); e.stopPropagation(); stRollen(e.deltaY * (e.deltaMode === 1 ? 30 : 1)); }, { passive: false });
}
setInterval(() => {
  stPult();
  if (S.curPass && !VO && !rec && S.ver) {   // Karte schließen, sobald der Abspielzeiger die Passage verlässt
    const p = stPassagen().find((x) => x.id === S.curPass);
    if (!p || S.T < p.a - VO_VORLAUF - 0.2 || S.T > p.b + 0.6) { S.curPass = null; if (!S.curSel) renderSide(); }
  }
}, 100);

/* ----- Export und Senden ----- */
const stExport = (c) => (stText(c) ? { rev: stText(c).rev, passagen: stText(c).passagen.map((p) => ({ ...p, status: stStatus(p, c), ...(p.drin && stAufnahme(p, c) ? { ersetzt_ton: true } : {}) })) } : null);
const stOffen = (v) => { const t = stText(v.ctx); return !!t && (t.passagen.some((p) => stStatus(p, v.ctx) !== 'ok') || v.ctx.selections.some((s) => s.passage && s.passage_rev === t.rev && (s.text || s.notes.length))); };
// Häkchen im Senden-Fenster: Text/Stimme zuerst im Chat bearbeiten. Bei offenen Passagen oder Feedback zum Text schon gesetzt.
function stSendeHtml(link) {
  const V = (S.ps && S.ps.versions) || [];
  if ((link.gruppe || 'intern') !== 'intern' || !V.some((v) => stText(v.ctx) || voListe(v.ctx).length)) return '';
  return `<label class="st-haken"><input type="checkbox" id="stZuerst"${V.some(stOffen) ? ' checked' : ''}> <span>📝 <b>Text erst im Chat bearbeiten</b><br><small>Stimme und Text kommen noch nicht in den Schnitt.</small></span></label>`;
}
const stSendeWert = (b) => { const x = b.querySelector('#stZuerst'); return x ? x.checked : null; };
// Beim Senden: Entscheidung gilt auch für spätere stille Stände; Feedback zum Text ist damit unterwegs
function stGesendet(textZuerst) {
  if (textZuerst !== null) S.ps.textZuerst = textZuerst;
  for (const v of S.ps.versions) for (const s of v.ctx.selections) if (s.passage) s.gesendet = true;
  save();
}
