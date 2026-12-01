// Logique pure de l'application Time Box (aucune dépendance au DOM, testable sous Node).

export const STORE_VERSION = 1;

export const DEFAULT_CATEGORIES = [
  { id: 'focus', name: 'Travail concentré', color: '#3b6ff5' },
  { id: 'meet', name: 'Réunions', color: '#8a4bdb' },
  { id: 'admin', name: 'Admin / mails', color: '#d98a1c' },
  { id: 'perso', name: 'Perso', color: '#1f9d6b' },
  { id: 'pause', name: 'Pause', color: '#7a8699' },
];

export const DEFAULT_SETTINGS = {
  dayStart: 7 * 60,     // début de la journée affichée (minutes depuis minuit)
  dayEnd: 22 * 60,      // fin de la journée affichée
  defaultDuration: 30,  // durée proposée pour une nouvelle box (minutes)
  snap: 5,              // pas de déplacement / redimensionnement (minutes)
  sound: true,
  notify: true,
};

// ---------- Heures et durées ----------

/** "09:30" → 570. Renvoie NaN si le format est invalide. */
export function toMin(hhmm) {
  const m = /^\s*(\d{1,2})\s*[:hH]\s*(\d{2})?\s*$/.exec(String(hhmm ?? ''));
  if (!m) return NaN;
  const h = Number(m[1]), mn = Number(m[2] ?? 0);
  if (h > 24 || mn > 59 || (h === 24 && mn > 0)) return NaN;
  return h * 60 + mn;
}

/** 570 → "09:30" */
export function fmtHM(min) {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60);
  return `${String(h).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** 90 → "1 h 30", 45 → "45 min", 120 → "2 h" */
export function fmtDuration(min) {
  const m = Math.max(0, Math.round(min));
  const h = Math.floor(m / 60), r = m % 60;
  if (!h) return `${r} min`;
  return r ? `${h} h ${String(r).padStart(2, '0')}` : `${h} h`;
}

/** Secondes → "04:05" ou "1:04:05" ; négatif → "-04:05". */
export function fmtClock(sec) {
  const neg = sec < 0;
  const s = Math.floor(Math.abs(sec));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const body = h
    ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
    : `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  return (neg ? '-' : '') + body;
}

export function snapTo(min, step) {
  return step > 0 ? Math.round(min / step) * step : min;
}

export function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

// ---------- Dates ----------

/** Date locale → "2026-12-01" */
export function dateKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function keyToDate(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function addDays(key, n) {
  const d = keyToDate(key);
  d.setDate(d.getDate() + n);
  return dateKey(d);
}

/** Minutes écoulées depuis minuit (heure locale). */
export function minutesOfDay(d = new Date()) {
  return d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60;
}

// ---------- Boxes ----------

let seq = 0;
export function newId() {
  seq = (seq + 1) % 1e6;
  return `${Date.now().toString(36)}${seq.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function makeBox(fields = {}) {
  return {
    id: fields.id ?? newId(),
    title: String(fields.title ?? '').trim() || 'Sans titre',
    start: Math.round(fields.start ?? 9 * 60),
    duration: Math.max(5, Math.round(fields.duration ?? 30)),
    category: fields.category ?? 'focus',
    notes: String(fields.notes ?? ''),
    status: fields.status ?? 'todo',   // todo | doing | done | skipped
    spent: Math.max(0, Number(fields.spent) || 0),   // secondes réellement passées (hors session en cours)
    startedAt: fields.startedAt ?? null,             // horodatage (ms) de la session en cours
    notified: Boolean(fields.notified),
  };
}

export const endOf = (b) => b.start + b.duration;

export function sortBoxes(boxes) {
  return [...boxes].sort((a, b) => a.start - b.start || b.duration - a.duration || a.id.localeCompare(b.id));
}

/** Ids des boxes qui en chevauchent au moins une autre. */
export function findOverlaps(boxes) {
  const out = new Set();
  const s = sortBoxes(boxes);
  for (let i = 0; i < s.length; i++) {
    for (let j = i + 1; j < s.length && s[j].start < endOf(s[i]); j++) {
      out.add(s[i].id);
      out.add(s[j].id);
    }
  }
  return out;
}

/**
 * Répartit les boxes qui se chevauchent en colonnes côte à côte.
 * Renvoie Map id → { col, cols }.
 */
export function layoutColumns(boxes) {
  const res = new Map();
  const s = sortBoxes(boxes);
  let group = [], groupEnd = -Infinity, colEnds = [];
  const flush = () => {
    const cols = colEnds.length;
    for (const g of group) res.get(g).cols = cols;
    group = []; colEnds = [];
  };
  for (const b of s) {
    if (b.start >= groupEnd) { flush(); groupEnd = -Infinity; }
    let col = colEnds.findIndex((e) => e <= b.start);
    if (col < 0) { col = colEnds.length; colEnds.push(0); }
    colEnds[col] = endOf(b);
    res.set(b.id, { col, cols: 1 });
    group.push(b.id);
    groupEnd = Math.max(groupEnd, endOf(b));
  }
  flush();
  return res;
}

/** Premier créneau libre d'au moins `duration` minutes à partir de `from`, ou null. */
export function nextFreeSlot(boxes, from, duration, dayEnd = 24 * 60, ignoreId = null) {
  let t = from;
  for (const b of sortBoxes(boxes.filter((x) => x.id !== ignoreId && x.status !== 'skipped'))) {
    if (endOf(b) <= t) continue;
    if (b.start >= t + duration) break;
    t = Math.max(t, endOf(b));
  }
  return t + duration <= dayEnd ? t : null;
}

/** Secondes passées sur une box, session en cours comprise. */
export function elapsedSec(box, now = Date.now()) {
  return box.spent + (box.startedAt ? Math.max(0, (now - box.startedAt) / 1000) : 0);
}

/** Secondes restantes (négatif = dépassement). */
export function remainingSec(box, now = Date.now()) {
  return box.duration * 60 - elapsedSec(box, now);
}

/** Démarre le chrono d'une box (et met en pause toute autre box en cours). Mute les objets. */
export function startBox(boxes, id, now = Date.now()) {
  for (const b of boxes) if (b.id !== id && b.startedAt) pauseBox(b, now);
  const b = boxes.find((x) => x.id === id);
  if (!b || b.startedAt) return b;
  b.startedAt = now;
  b.status = 'doing';
  return b;
}

export function pauseBox(b, now = Date.now()) {
  if (!b.startedAt) return b;
  b.spent = elapsedSec(b, now);
  b.startedAt = null;
  return b;
}

export function finishBox(b, now = Date.now()) {
  pauseBox(b, now);
  b.status = 'done';
  return b;
}

export function resetBox(b) {
  b.spent = 0;
  b.startedAt = null;
  b.status = 'todo';
  b.notified = false;
  return b;
}

/** Copie les boxes d'une journée (nouveaux ids, chronos remis à zéro). */
export function copyBoxes(boxes) {
  return boxes.map((b) => makeBox({ ...b, id: newId(), status: 'todo', spent: 0, startedAt: null, notified: false }));
}

/** Décale toutes les boxes non terminées qui commencent à partir de `from`. */
export function shiftPending(boxes, from, delta) {
  for (const b of boxes) {
    if (b.status !== 'done' && b.status !== 'skipped' && !b.startedAt && b.start >= from) {
      b.start = clamp(b.start + delta, 0, 24 * 60 - b.duration);
    }
  }
  return boxes;
}

// ---------- Statistiques ----------

export function dayStats(boxes, now = Date.now()) {
  const active = boxes.filter((b) => b.status !== 'skipped');
  const planned = active.reduce((s, b) => s + b.duration, 0);
  const spentMin = active.reduce((s, b) => s + elapsedSec(b, now) / 60, 0);
  const done = active.filter((b) => b.status === 'done');
  const onTime = done.filter((b) => elapsedSec(b, now) <= b.duration * 60 + 30).length;
  const byCategory = {};
  for (const b of active) {
    const c = (byCategory[b.category] ??= { planned: 0, spent: 0, count: 0 });
    c.planned += b.duration;
    c.spent += elapsedSec(b, now) / 60;
    c.count += 1;
  }
  return {
    count: active.length,
    skipped: boxes.length - active.length,
    done: done.length,
    planned,
    spent: spentMin,
    completion: active.length ? done.length / active.length : 0,
    onTimeRate: done.length ? onTime / done.length : 0,
    byCategory,
  };
}

// ---------- Stockage ----------

export function emptyStore() {
  return {
    version: STORE_VERSION,
    days: {},
    categories: DEFAULT_CATEGORIES.map((c) => ({ ...c })),
    settings: { ...DEFAULT_SETTINGS },
  };
}

/** Valide et complète des données importées / chargées. Lève une erreur si inutilisable. */
export function normalizeStore(data) {
  if (!data || typeof data !== 'object' || typeof data.days !== 'object' || data.days === null) {
    throw new Error('Fichier invalide : section « days » absente.');
  }
  const store = emptyStore();
  if (Array.isArray(data.categories) && data.categories.length) {
    store.categories = data.categories
      .filter((c) => c && c.id && c.name)
      .map((c) => ({ id: String(c.id), name: String(c.name), color: /^#[0-9a-f]{6}$/i.test(c.color) ? c.color : '#7a8699' }));
  }
  store.settings = { ...DEFAULT_SETTINGS, ...(data.settings || {}) };
  for (const [key, boxes] of Object.entries(data.days)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key) || !Array.isArray(boxes)) continue;
    store.days[key] = boxes.filter((b) => b && typeof b === 'object').map((b) => makeBox(b));
  }
  return store;
}
