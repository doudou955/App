// Contrôleur de l'interface Time Box.
import {
  toMin, fmtHM, fmtDuration, fmtClock, snapTo, clamp,
  dateKey, keyToDate, addDays, minutesOfDay,
  makeBox, endOf, sortBoxes, findOverlaps, layoutColumns, nextFreeSlot,
  elapsedSec, remainingSec, startBox, pauseBox, finishBox,
  copyBoxes, shiftPending, dayStats, emptyStore, normalizeStore,
} from './core.js';

const KEY = 'timebox.v1';
const ZOOMS = [0.9, 1.2, 1.6, 2.2, 3];
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- État ----------
let store = load();
let day = dateKey();
let zoomIdx = Number(safeGet('timebox.zoom') ?? 2);
if (!(zoomIdx >= 0 && zoomIdx < ZOOMS.length)) zoomIdx = 2;
let pinnedId = null;        // box choisie explicitement pour le minuteur
let editing = null;         // { box, isNew } pendant l'édition
let undoSnap = null;        // { day, json } pour « Annuler »
let lastMinute = Math.floor(minutesOfDay());
let view = { start: 0, end: 0 };
const reminded = new Set(); // rappels de début déjà émis

function safeGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function safeSet(k, v) { try { localStorage.setItem(k, v); } catch { /* stockage indisponible */ } }

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return normalizeStore(JSON.parse(raw));
  } catch (e) { console.warn('Données illisibles, nouveau planning.', e); }
  return emptyStore();
}

function save() {
  for (const [k, v] of Object.entries(store.days)) if (!v.length) delete store.days[k];
  safeSet(KEY, JSON.stringify(store));
}

const S = () => store.settings;
const px = () => ZOOMS[zoomIdx];
const today = () => dateKey();
function boxesOf(k) { return (store.days[k] ??= []); }
function catOf(id) { return store.categories.find((c) => c.id === id) ?? { id, name: '—', color: '#7a8699' }; }

function findRunning() {
  for (const [k, list] of Object.entries(store.days)) {
    const b = list.find((x) => x.startedAt);
    if (b) return { box: b, day: k };
  }
  return null;
}

function snapshot(label) {
  undoSnap = { day, json: JSON.stringify(boxesOf(day)), label };
}

function undo() {
  if (!undoSnap) return;
  store.days[undoSnap.day] = JSON.parse(undoSnap.json).map((b) => makeBox(b));
  undoSnap = null;
  save(); render();
  toast('Modification annulée.');
}

// ---------- Choix de la box affichée dans le minuteur ----------
function focusInfo() {
  const run = findRunning();
  if (run) return run;
  const list = sortBoxes(boxesOf(day)).filter((b) => b.status === 'todo' || b.status === 'doing');
  if (!list.length) return null;
  const pinned = list.find((b) => b.id === pinnedId);
  if (pinned) return { box: pinned, day };
  const paused = list.find((b) => b.status === 'doing');
  if (paused) return { box: paused, day };
  if (day === today()) {
    const now = minutesOfDay();
    return { box: list.find((b) => b.start <= now && endOf(b) > now) ?? list.find((b) => b.start >= now) ?? list[0], day };
  }
  return { box: list[0], day };
}

// ---------- Rendu ----------
function render() {
  renderHeader();
  renderTimeline();
  renderList();
  renderStats();
  tick(true);
}

function renderHeader() {
  const d = keyToDate(day);
  const t = today();
  const rel = day === t ? "Aujourd'hui · " : day === addDays(t, 1) ? 'Demain · ' : day === addDays(t, -1) ? 'Hier · ' : '';
  const txt = d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
  $('dayLabel').textContent = rel + txt;
  $('dayInput').value = day;
  $('todayBtn').disabled = day === t;
}

function renderTimeline() {
  const tl = $('timeline');
  const boxes = boxesOf(day);
  const P = px();
  let start = S().dayStart, end = S().dayEnd;
  for (const b of boxes) { start = Math.min(start, b.start); end = Math.max(end, endOf(b)); }
  start = Math.floor(start / 60) * 60;
  end = Math.min(1440, Math.ceil(end / 60) * 60);
  view = { start, end };
  document.documentElement.style.setProperty('--px', `${P}px`);
  tl.style.height = `${(end - start) * P}px`;

  let html = '';
  for (let m = start; m <= end; m += 30) {
    const full = m % 60 === 0;
    if (!full && P < 1.2) continue;
    html += `<div class="hour${full ? '' : ' half'}" style="top:${(m - start) * P}px">${full ? `<b>${fmtHM(m)}</b>` : ''}</div>`;
  }
  html += '<div class="past-shade" id="pastShade" hidden></div><div class="now-line" id="nowLine" hidden></div>';

  const cols = layoutColumns(boxes.filter((b) => b.status !== 'skipped'));
  const overlaps = findOverlaps(boxes.filter((b) => b.status !== 'skipped'));
  for (const b of sortBoxes(boxes)) {
    const c = catOf(b.category);
    const { col, cols: n } = cols.get(b.id) ?? { col: 0, cols: 1 };
    const h = b.duration * P;
    const tiny = h < 36;
    const cls = ['block', b.status, tiny ? 'tiny' : '', overlaps.has(b.id) ? 'overlap' : '', b.startedAt ? 'doing' : ''].join(' ');
    html += `<div class="${cls}" data-id="${b.id}" tabindex="0" role="button"
      aria-label="${esc(b.title)}, ${fmtHM(b.start)} à ${fmtHM(endOf(b))}"
      style="--c:${c.color};top:${(b.start - start) * P}px;height:${h - 2}px;left:calc(${col} * (100% / ${n}) + 4px);width:calc(100% / ${n} - 8px)">
      <div class="fill" data-fill="${b.id}"></div>
      <div class="bt">${b.status === 'done' ? '✓ ' : ''}${esc(b.title)}</div>
      <div class="bm" data-meta>${fmtHM(b.start)} – ${fmtHM(endOf(b))} · ${fmtDuration(b.duration)}</div>
      <div class="grip" title="Changer la durée"></div>
    </div>`;
  }
  tl.innerHTML = html;
}

function renderList() {
  const list = sortBoxes(boxesOf(day));
  const f = focusInfo();
  const run = findRunning();
  $('countPill').textContent = String(list.length);
  $('emptyList').hidden = list.length > 0;
  const overlaps = findOverlaps(list.filter((b) => b.status !== 'skipped'));
  $('boxList').innerHTML = list.map((b) => {
    const c = catOf(b.category);
    const spent = elapsedSec(b);
    const real = spent > 0 ? ` · réel ${fmtDuration(spent / 60)}` : '';
    const isRun = run && run.box.id === b.id;
    const actionable = b.status === 'todo' || b.status === 'doing';
    return `<li class="${b.status}${f && f.box.id === b.id ? ' current' : ''}" style="--c:${c.color}" data-id="${b.id}">
      <button class="chk" data-act="toggle" title="${b.status === 'done' ? 'Rouvrir' : 'Marquer comme terminée'}" aria-label="Terminée">${b.status === 'done' ? '✓' : ''}</button>
      <div class="info" data-act="edit">
        <div class="t">${esc(b.title)}${overlaps.has(b.id) ? ' <span title="Chevauche une autre box">⚠️</span>' : ''}</div>
        <div class="m">${fmtHM(b.start)} – ${fmtHM(endOf(b))} · ${fmtDuration(b.duration)}${real} · ${esc(c.name)}</div>
      </div>
      ${actionable ? `<button class="play" data-act="play" title="${isRun ? 'Pause' : 'Démarrer cette box'}">${isRun ? '❚❚' : '▶'}</button>` : '<span></span>'}
    </li>`;
  }).join('');
}

function renderStats() {
  const boxes = boxesOf(day);
  const st = dayStats(boxes);
  $('kpis').innerHTML = `
    <div class="kpi"><b>${fmtDuration(st.planned)}</b><span>prévu</span></div>
    <div class="kpi"><b>${fmtDuration(st.spent)}</b><span>réalisé</span></div>
    <div class="kpi"><b>${st.done}/${st.count}${st.count ? ` <small>${Math.round(st.completion * 100)} %</small>` : ''}</b><span>terminées</span></div>`;

  const rows = Object.entries(st.byCategory).sort((a, b) => b[1].planned - a[1].planned);
  const max = Math.max(1, ...rows.map(([, v]) => Math.max(v.planned, v.spent)));
  $('catStats').innerHTML = rows.map(([id, v]) => {
    const c = catOf(id);
    return `<div class="cat-row" style="--c:${c.color}">
      <div class="lbl"><span><i></i>${esc(c.name)}</span><span>${fmtDuration(v.spent)} / ${fmtDuration(v.planned)}</span></div>
      <div class="bar"><div class="p" style="width:${(v.planned / max) * 100}%"></div><div class="s" style="width:${(v.spent / max) * 100}%"></div></div>
    </div>`;
  }).join('');

  const days = Array.from({ length: 7 }, (_, i) => addDays(day, i - 6));
  const data = days.map((k) => ({ k, ...dayStats(store.days[k] ?? []) }));
  const wmax = Math.max(60, ...data.map((d) => Math.max(d.planned, d.spent)));
  $('week').innerHTML = data.map((d) => {
    const lbl = keyToDate(d.k).toLocaleDateString('fr-FR', { weekday: 'short' }).replace('.', '');
    return `<div class="wday${d.k === day ? ' sel' : ''}" data-day="${d.k}" title="${d.k} : ${fmtDuration(d.spent)} réalisé / ${fmtDuration(d.planned)} prévu">
      <div class="col"><div class="p" style="height:${(d.planned / wmax) * 100}%"></div><div class="s" style="height:${(Math.min(d.spent, wmax) / wmax) * 100}%"></div></div>
      <small>${lbl}</small></div>`;
  }).join('');
}

// ---------- Minuteur (appelé chaque seconde) ----------
const RING = 2 * Math.PI * 52;
$('ringFg').style.strokeDasharray = String(RING);

function tick(force = false) {
  const now = Date.now();
  const nowMin = minutesOfDay();
  const isToday = day === today();

  // Ligne « maintenant » et zone passée.
  const line = $('nowLine'), shade = $('pastShade');
  if (line && shade) {
    const inView = isToday && nowMin >= view.start && nowMin <= view.end;
    line.hidden = shade.hidden = !inView;
    if (inView) {
      const y = (nowMin - view.start) * px();
      line.style.top = `${y}px`;
      shade.style.height = `${y}px`;
    }
  }

  // Changement de minute : on rafraîchit les listes (retards, prochaines box) et on vérifie les rappels.
  const minute = Math.floor(nowMin);
  if (minute !== lastMinute) {
    const prev = lastMinute;
    lastMinute = minute;
    if (minute < prev && !findRunning()) { day = today(); }   // passage à minuit
    checkStartReminders(prev, minute);
    if (!force) { renderList(); renderStats(); }
  }

  const f = focusInfo();
  const panel = $('focus');
  const run = findRunning();
  const btn = (id, on) => { $(id).disabled = !on; };

  if (!f) {
    const all = boxesOf(day);
    $('focusKicker').textContent = all.length ? 'Tout est fait' : 'Rien de prévu';
    $('focusTitle').textContent = all.length ? 'Journée bouclée 🎉' : 'Ajoutez votre première box';
    $('focusMeta').textContent = all.length ? 'Toutes les box de ce jour sont terminées ou passées.' : 'Cliquez dans le planning ou sur « Nouvelle box ».';
    $('clock').textContent = '--:--';
    $('clockSub').textContent = '';
    $('ringFg').style.strokeDashoffset = String(RING);
    panel.classList.remove('running', 'over');
    ['playBtn', 'plusBtn', 'doneBtn', 'skipBtn'].forEach((id) => btn(id, false));
    $('playBtn').textContent = '▶ Démarrer';
    document.title = 'Time Box';
    return;
  }

  const b = f.box;
  const running = Boolean(b.startedAt);
  const elapsed = elapsedSec(b, now);
  const remain = remainingSec(b, now);
  const over = remain < 0;

  if (running && over && !b.notified) {
    b.notified = true;
    save();
    alarm(`⏰ Temps écoulé : ${b.title}`, 'La box est terminée. Terminez, ajoutez 5 min ou passez à la suivante.');
  }

  let kicker;
  if (running) kicker = over ? 'Dépassement' : 'En cours';
  else if (b.status === 'doing') kicker = 'En pause';
  else if (f.day === today()) {
    if (b.start > nowMin) kicker = `Prochaine · dans ${fmtDuration(b.start - nowMin)}`;
    else if (endOf(b) > nowMin) kicker = 'C’est maintenant';
    else kicker = 'En retard';
  } else kicker = f.day === day ? 'Première box du jour' : `Box du ${f.day}`;

  $('focusKicker').textContent = kicker;
  $('focusTitle').textContent = b.title;
  $('focusMeta').textContent = `${fmtHM(b.start)} – ${fmtHM(endOf(b))} · ${fmtDuration(b.duration)} · ${catOf(b.category).name}${b.notes ? ` — ${b.notes}` : ''}`;
  $('clock').textContent = elapsed > 0 ? fmtClock(Math.abs(remain) < 1 ? 0 : remain) : fmtClock(b.duration * 60);
  $('clockSub').textContent = elapsed > 0 ? (over ? 'de dépassement' : 'restant') : 'prévu';
  $('ringFg').style.strokeDashoffset = String(RING * (1 - Math.min(1, elapsed / (b.duration * 60))));
  $('ringFg').style.stroke = over ? '' : catOf(b.category).color;
  panel.classList.toggle('running', running);
  panel.classList.toggle('over', over && elapsed > 0);
  $('playBtn').textContent = running ? '❚❚ Pause' : elapsed > 0 ? '▶ Reprendre' : '▶ Démarrer';
  ['playBtn', 'plusBtn', 'doneBtn', 'skipBtn'].forEach((id) => btn(id, true));

  // Remplissage de la box en cours dans le planning.
  if (run) {
    const fill = document.querySelector(`[data-fill="${run.box.id}"]`);
    if (fill) fill.style.height = `${Math.min(100, (elapsedSec(run.box, now) / (run.box.duration * 60)) * 100)}%`;
  }

  document.title = running ? `${over ? '⏰' : '▶'} ${fmtClock(remain)} · ${b.title}` : 'Time Box';
}

function checkStartReminders(prev, minute) {
  if (findRunning()) return;
  const k = today();
  for (const b of store.days[k] ?? []) {
    const tag = `${k}:${b.id}:${b.start}`;
    if (b.status === 'todo' && b.start > prev && b.start <= minute && !reminded.has(tag)) {
      reminded.add(tag);
      alarm(`▶ C’est l’heure : ${b.title}`, `${fmtHM(b.start)} – ${fmtHM(endOf(b))} · ${fmtDuration(b.duration)}`, true);
      if (day === k) { pinnedId = b.id; renderList(); }
    }
  }
}

// ---------- Sons et notifications ----------
let audio = null;
function ensureAudio() {
  if (!audio) { try { audio = new (window.AudioContext || window.webkitAudioContext)(); } catch { audio = null; } }
  if (audio?.state === 'suspended') audio.resume().catch(() => {});
}

function beep(soft) {
  if (!S().sound || !audio) return;
  const notes = soft ? [660, 880] : [880, 880, 880, 1175];
  notes.forEach((freq, i) => {
    const t = audio.currentTime + i * 0.28;
    const o = audio.createOscillator(), g = audio.createGain();
    o.type = 'sine'; o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
    o.connect(g).connect(audio.destination);
    o.start(t); o.stop(t + 0.25);
  });
}

function alarm(title, body, soft = false) {
  beep(soft);
  toast(title);
  const panel = $('focus');
  panel.classList.remove('alarm'); void panel.offsetWidth; panel.classList.add('alarm');
  if (S().notify && 'Notification' in window && Notification.permission === 'granted' && document.hidden) {
    try { new Notification(title, { body, icon: 'icon.svg', tag: 'timebox' }); } catch { /* ignoré */ }
  }
  if (navigator.vibrate) navigator.vibrate(soft ? 150 : [200, 100, 200]);
}

function askNotify() {
  if (S().notify && 'Notification' in window && Notification.permission === 'default') {
    Notification.requestPermission().catch(() => {});
  }
}

// ---------- Toast ----------
let toastTimer = 0;
function toast(msg, withUndo = false) {
  const el = $('toast');
  el.innerHTML = `<span>${esc(msg)}</span>${withUndo ? '<button id="undoBtn">Annuler</button>' : ''}`;
  el.hidden = false;
  if (withUndo) $('undoBtn').onclick = () => { el.hidden = true; undo(); };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, withUndo ? 6000 : 3500);
}

// ---------- Actions sur les box ----------
function getBox(id, k = day) { return (store.days[k] ?? []).find((b) => b.id === id); }

function toggleRun(info) {
  ensureAudio();
  const b = info.box;
  if (b.startedAt) pauseBox(b);
  else {
    const run = findRunning();
    if (run) pauseBox(run.box);
    startBox(boxesOf(info.day), b.id);
    pinnedId = b.id;
    askNotify();
  }
  save(); render();
}

function finish(info) {
  finishBox(info.box);
  if (pinnedId === info.box.id) pinnedId = null;
  save(); render();
  toast(`✓ « ${info.box.title} » terminée en ${fmtDuration(elapsedSec(info.box) / 60)}.`);
}

function skip(info) {
  pauseBox(info.box);
  info.box.status = 'skipped';
  if (pinnedId === info.box.id) pinnedId = null;
  save(); render();
}

function addFive(info) {
  info.box.duration += 5;
  info.box.notified = false;
  save(); render();
}

// ---------- Dialogue d'édition ----------
const form = $('boxForm');
const F = (n) => form.elements[n];

function fillCategories(select, value) {
  select.innerHTML = store.categories.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
  select.value = store.categories.some((c) => c.id === value) ? value : store.categories[0]?.id;
}

function openEditor(box, isNew) {
  editing = { box, isNew };
  $('boxDlgTitle').textContent = isNew ? 'Nouvelle box' : 'Modifier la box';
  F('title').value = isNew ? '' : box.title;
  F('start').value = fmtHM(box.start);
  F('duration').value = box.duration;
  F('end').value = fmtHM(endOf(box));
  fillCategories($('catSelect'), box.category);
  F('status').value = box.status;
  F('notes').value = box.notes;
  $('deleteBox').hidden = isNew;
  syncChips(); checkOverlap();
  $('boxDlg').showModal();
  F('title').focus();
}

function newBoxAt(start) {
  const list = boxesOf(day);
  const dur = S().defaultDuration;
  if (start == null) {
    const from = day === today() ? snapTo(Math.ceil(minutesOfDay()), 5) : S().dayStart;
    start = nextFreeSlot(list, Math.max(from, 0), dur, 1440) ?? from;
  }
  openEditor(makeBox({ start: clamp(start, 0, 1440 - dur), duration: dur, title: '', category: store.categories[0]?.id }), true);
}

function formValues() {
  const start = toMin(F('start').value);
  const duration = Math.round(Number(F('duration').value));
  return { start, duration };
}

function syncChips() {
  const d = Number(F('duration').value);
  $('durChips').querySelectorAll('button').forEach((b) => b.classList.toggle('on', Number(b.dataset.d) === d));
}

function checkOverlap() {
  const { start, duration } = formValues();
  const w = $('overlapWarn');
  if (!(start >= 0) || !(duration > 0)) { w.hidden = true; return; }
  const clash = boxesOf(day).filter((b) => b.id !== editing?.box.id && b.status !== 'skipped' && b.start < start + duration && endOf(b) > start);
  w.hidden = !clash.length && start + duration <= 1440;
  w.textContent = start + duration > 1440
    ? '⚠️ La box dépasse minuit.'
    : `⚠️ Chevauche : ${clash.map((b) => `« ${b.title} » (${fmtHM(b.start)}–${fmtHM(endOf(b))})`).join(', ')}`;
}

F('start').addEventListener('input', () => {
  const { start, duration } = formValues();
  if (start >= 0 && duration > 0) F('end').value = fmtHM(start + duration);
  checkOverlap();
});
F('duration').addEventListener('input', () => {
  const { start, duration } = formValues();
  if (start >= 0 && duration > 0) F('end').value = fmtHM(start + duration);
  syncChips(); checkOverlap();
});
F('end').addEventListener('input', () => {
  const start = toMin(F('start').value), end = toMin(F('end').value);
  if (start >= 0 && end > start) { F('duration').value = end - start; syncChips(); checkOverlap(); }
});
$('durChips').addEventListener('click', (e) => {
  const d = e.target.closest('button')?.dataset.d;
  if (!d) return;
  F('duration').value = d;
  F('duration').dispatchEvent(new Event('input'));
});
$('freeSlot').addEventListener('click', () => {
  const { duration } = formValues();
  const from = day === today() ? snapTo(Math.ceil(minutesOfDay()), 5) : S().dayStart;
  const slot = nextFreeSlot(boxesOf(day), from, duration > 0 ? duration : 30, 1440, editing?.box.id);
  if (slot == null) { toast('Aucun créneau libre assez long aujourd’hui.'); return; }
  F('start').value = fmtHM(slot);
  F('start').dispatchEvent(new Event('input'));
});
$('deleteBox').addEventListener('click', () => {
  if (!editing || editing.isNew) return;
  const { box } = editing;
  snapshot();
  const list = boxesOf(day);
  list.splice(list.findIndex((b) => b.id === box.id), 1);
  if (pinnedId === box.id) pinnedId = null;
  $('boxDlg').close('deleted');
  save(); render();
  toast(`« ${box.title} » supprimée.`, true);
});

$('boxDlg').addEventListener('close', () => {
  const dlg = $('boxDlg');
  if (dlg.returnValue !== 'ok' || !editing) { editing = null; dlg.returnValue = ''; return; }
  dlg.returnValue = '';
  const { start, duration } = formValues();
  if (!(start >= 0) || !(duration >= 5)) { toast('Horaire ou durée invalide.'); editing = null; return; }
  const b = editing.box;
  const prevStatus = b.status;
  b.title = F('title').value.trim() || 'Sans titre';
  b.start = clamp(start, 0, 1435);
  b.duration = clamp(duration, 5, 1440 - b.start);
  b.category = F('category').value;
  b.notes = F('notes').value.trim();
  const status = F('status').value;
  if (status !== prevStatus) {
    if (status === 'done') finishBox(b);
    else { pauseBox(b); b.status = status; }
  }
  if (remainingSec(b) > 0) b.notified = false;
  if (editing.isNew) boxesOf(day).push(b);
  editing = null;
  save(); render();
});

// ---------- Glisser-déposer dans le planning ----------
let drag = null;
const timeline = $('timeline');

timeline.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  ensureAudio();
  const el = e.target.closest('.block');
  if (!el) return;
  const b = getBox(el.dataset.id);
  if (!b) return;
  drag = {
    el, b, mode: e.target.closest('.grip') ? 'resize' : 'move',
    y0: e.clientY, start: b.start, duration: b.duration, moved: false, id: e.pointerId,
  };
  el.setPointerCapture(e.pointerId);
});

// Clic sur une plage libre → nouvelle box à cette heure (« click » ne se déclenche pas lors d'un défilement tactile).
timeline.addEventListener('click', (e) => {
  if (e.target.closest('.block')) return;
  const y = e.clientY - timeline.getBoundingClientRect().top;
  newBoxAt(Math.floor((view.start + y / px()) / 15) * 15);
});

timeline.addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  const dy = e.clientY - drag.y0;
  if (!drag.moved && Math.abs(dy) < 5) return;
  if (!drag.moved) { drag.moved = true; drag.el.classList.add('dragging'); }
  const step = Number(S().snap) || 5;
  const dm = dy / px();
  if (drag.mode === 'move') {
    drag.nStart = clamp(snapTo(drag.start + dm, step), 0, 1440 - drag.duration);
    drag.nDur = drag.duration;
    drag.el.style.top = `${(drag.nStart - view.start) * px()}px`;
  } else {
    drag.nStart = drag.start;
    drag.nDur = clamp(snapTo(drag.duration + dm, step), Math.max(5, step), 1440 - drag.start);
    drag.el.style.height = `${drag.nDur * px() - 2}px`;
  }
  const meta = drag.el.querySelector('[data-meta]');
  if (meta) meta.textContent = `${fmtHM(drag.nStart)} – ${fmtHM(drag.nStart + drag.nDur)} · ${fmtDuration(drag.nDur)}`;
});

function endDrag(e, cancelled) {
  if (!drag || e.pointerId !== drag.id) return;
  const d = drag;
  drag = null;
  if (!d.moved) { if (!cancelled) openEditor(d.b, false); return; }
  if (cancelled || d.nStart == null) { render(); return; }
  if (d.nStart !== d.b.start || d.nDur !== d.b.duration) {
    snapshot();
    d.b.start = d.nStart;
    d.b.duration = d.nDur;
    if (remainingSec(d.b) > 0) d.b.notified = false;
    save();
    toast(`« ${d.b.title} » : ${fmtHM(d.b.start)} – ${fmtHM(endOf(d.b))}`, true);
  }
  render();
}
timeline.addEventListener('pointerup', (e) => endDrag(e, false));
timeline.addEventListener('pointercancel', (e) => endDrag(e, true));
timeline.addEventListener('keydown', (e) => {
  const el = e.target.closest('.block');
  if (el && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); e.stopPropagation(); openEditor(getBox(el.dataset.id), false); }
});

// ---------- Liste ----------
$('boxList').addEventListener('click', (e) => {
  const li = e.target.closest('li');
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (!li || !act) return;
  const b = getBox(li.dataset.id);
  if (!b) return;
  if (act === 'edit') openEditor(b, false);
  else if (act === 'play') toggleRun({ box: b, day });
  else if (act === 'toggle') {
    if (b.status === 'done') { b.status = 'todo'; save(); render(); }
    else finish({ box: b, day });
  }
});

$('week').addEventListener('click', (e) => {
  const k = e.target.closest('[data-day]')?.dataset.day;
  if (k) goTo(k);
});

// ---------- Minuteur : boutons ----------
const withFocus = (fn) => () => { const f = focusInfo(); if (f) fn(f); };
$('playBtn').addEventListener('click', withFocus(toggleRun));
$('doneBtn').addEventListener('click', withFocus(finish));
$('skipBtn').addEventListener('click', withFocus(skip));
$('plusBtn').addEventListener('click', withFocus(addFive));

// ---------- Navigation ----------
function goTo(k) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(k)) return;
  day = k;
  pinnedId = null;
  render();
  scrollToRelevant();
}

function scrollToRelevant() {
  const sc = $('timelineScroll');
  const list = sortBoxes(boxesOf(day));
  const target = day === today() ? Math.min(minutesOfDay() - 60, focusInfo()?.box.start ?? Infinity) - 20 : (list[0]?.start ?? S().dayStart) - 30;
  sc.scrollTop = Math.max(0, (target - view.start) * px());
}

$('prevDay').addEventListener('click', () => goTo(addDays(day, -1)));
$('nextDay').addEventListener('click', () => goTo(addDays(day, 1)));
$('todayBtn').addEventListener('click', () => goTo(today()));
$('dayInput').addEventListener('change', (e) => goTo(e.target.value));
$('addBtn').addEventListener('click', () => { ensureAudio(); newBoxAt(null); });
$('zoomIn').addEventListener('click', () => setZoom(1));
$('zoomOut').addEventListener('click', () => setZoom(-1));

function setZoom(d) {
  const sc = $('timelineScroll');
  const centerMin = view.start + (sc.scrollTop + sc.clientHeight / 2) / px();
  zoomIdx = clamp(zoomIdx + d, 0, ZOOMS.length - 1);
  safeSet('timebox.zoom', String(zoomIdx));
  renderTimeline(); tick(true);
  sc.scrollTop = (centerMin - view.start) * px() - sc.clientHeight / 2;
}

// ---------- Menu ----------
const menu = $('menu');
$('menuBtn').addEventListener('click', (e) => {
  e.stopPropagation();
  menu.hidden = !menu.hidden;
  $('menuBtn').setAttribute('aria-expanded', String(!menu.hidden));
});
document.addEventListener('click', (e) => {
  if (!menu.hidden && !menu.contains(e.target)) { menu.hidden = true; $('menuBtn').setAttribute('aria-expanded', 'false'); }
});
menu.addEventListener('click', (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (!act) return;
  menu.hidden = true;
  actions[act]?.();
});

const actions = {
  copyPrev() {
    const src = store.days[addDays(day, -1)] ?? [];
    if (!src.length) { toast('La veille ne contient aucune box.'); return; }
    snapshot();
    boxesOf(day).push(...copyBoxes(src));
    save(); render();
    toast(`${src.length} box copiée${src.length > 1 ? 's' : ''} depuis la veille.`, true);
  },
  shift() {
    const from = day === today() ? Math.floor(minutesOfDay()) - 15 : 0;
    snapshot();
    shiftPending(boxesOf(day), from, 15);
    save(); render();
    toast('Box restantes décalées de 15 min.', true);
  },
  clearDay() {
    const n = boxesOf(day).length;
    if (!n) return;
    const run = findRunning();
    if (run && run.day === day) pauseBox(run.box);
    snapshot();
    store.days[day] = [];
    save(); render();
    toast(`${n} box supprimée${n > 1 ? 's' : ''}.`, true);
  },
  export() {
    const blob = new Blob([JSON.stringify(store, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `timebox-${today()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  },
  import() { $('importFile').click(); },
  settings: openSettings,
  help() { $('helpDlg').showModal(); },
};

$('importFile').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const data = normalizeStore(JSON.parse(await file.text()));
    const n = Object.values(data.days).reduce((s, d) => s + d.length, 0);
    if (!confirm(`Remplacer toutes vos données par ce fichier (${n} box) ?`)) return;
    store = data;
    save(); render();
    toast('Données importées.');
  } catch (err) {
    toast(`Import impossible : ${err.message}`);
  }
});

// ---------- Réglages ----------
const setForm = $('setForm');
let catDraft = [];

function openSettings() {
  const s = S();
  setForm.elements.dayStart.value = fmtHM(s.dayStart);
  setForm.elements.dayEnd.value = s.dayEnd >= 1440 ? '23:59' : fmtHM(s.dayEnd);
  setForm.elements.defaultDuration.value = s.defaultDuration;
  setForm.elements.snap.value = String(s.snap);
  setForm.elements.sound.checked = s.sound;
  setForm.elements.notify.checked = s.notify;
  catDraft = store.categories.map((c) => ({ ...c }));
  renderCatEdit();
  $('setDlg').showModal();
}

function renderCatEdit() {
  $('catEdit').innerHTML = catDraft.map((c, i) => `<li data-i="${i}">
    <input type="color" value="${c.color}" data-f="color" aria-label="Couleur">
    <input value="${esc(c.name)}" data-f="name" maxlength="40" aria-label="Nom de la catégorie">
    <button type="button" class="ghost" data-del title="Supprimer" ${catDraft.length < 2 ? 'disabled' : ''}>✕</button>
  </li>`).join('');
}

$('catEdit').addEventListener('input', (e) => {
  const i = Number(e.target.closest('li')?.dataset.i);
  const f = e.target.dataset.f;
  if (f && catDraft[i]) catDraft[i][f] = e.target.value;
});
$('catEdit').addEventListener('click', (e) => {
  if (!e.target.closest('[data-del]')) return;
  catDraft.splice(Number(e.target.closest('li').dataset.i), 1);
  renderCatEdit();
});
$('addCat').addEventListener('click', () => {
  const palette = ['#e5484d', '#12a594', '#0090ff', '#f76b15', '#d6409f', '#6e56cf', '#46a758'];
  catDraft.push({ id: `c${Date.now().toString(36)}`, name: 'Nouvelle catégorie', color: palette[catDraft.length % palette.length] });
  renderCatEdit();
  $('catEdit').querySelector('li:last-child input[data-f=name]')?.select();
});

$('setDlg').addEventListener('close', () => {
  const dlg = $('setDlg');
  if (dlg.returnValue !== 'ok') return;
  dlg.returnValue = '';
  const el = setForm.elements;
  const ds = toMin(el.dayStart.value);
  let de = toMin(el.dayEnd.value);
  if (de === 23 * 60 + 59) de = 1440;
  if (ds >= 0 && de > ds) { S().dayStart = ds; S().dayEnd = de; } else toast('Horaires de journée invalides : conservés.');
  S().defaultDuration = clamp(Number(el.defaultDuration.value) || 30, 5, 240);
  S().snap = Number(el.snap.value) || 5;
  S().sound = el.sound.checked;
  S().notify = el.notify.checked;
  const cats = catDraft.map((c) => ({ ...c, name: c.name.trim() || 'Sans nom' }));
  if (cats.length) {
    const ids = new Set(cats.map((c) => c.id));
    for (const list of Object.values(store.days)) for (const b of list) if (!ids.has(b.category)) b.category = cats[0].id;
    store.categories = cats;
  }
  if (S().notify) askNotify();
  save(); render();
});

// ---------- Clavier ----------
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (document.querySelector('dialog[open]') || e.target.matches('input, textarea, select')) return;
  const k = e.key.toLowerCase();
  if (k === 'n') { e.preventDefault(); ensureAudio(); newBoxAt(null); }
  else if (k === ' ' && !e.target.closest('button, .block')) { e.preventDefault(); withFocus(toggleRun)(); }
  else if (k === 'd') withFocus(finish)();
  else if (k === 'arrowleft') goTo(addDays(day, -1));
  else if (k === 'arrowright') goTo(addDays(day, 1));
  else if (k === 't') goTo(today());
  else if (k === 'escape') menu.hidden = true;
});

// Synchronisation entre onglets.
window.addEventListener('storage', (e) => {
  if (e.key !== KEY) return;
  store = load();
  render();
});

document.addEventListener('pointerdown', ensureAudio, { once: true });

// ---------- Démarrage ----------
const run = findRunning();
if (run) day = run.day;
render();
scrollToRelevant();
setInterval(() => tick(), 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
