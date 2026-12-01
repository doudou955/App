// Interface de pilotage de la Timebox Mini (Web Serial, Bluetooth SPP).
import {
  SIZE, PIXELS, SPP_UUID, encodeFrame, decodeFrames, cmd, quantize, blank, floodFill, fromAscii,
  countdownFrame, toHex, parseHex,
} from './core.js';

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const supported = 'serial' in navigator;

function safeGet(k, fallback) {
  try { const v = localStorage.getItem(k); return v == null ? fallback : JSON.parse(v); } catch { return fallback; }
}
function safeSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* stockage indisponible */ } }

const prefs = Object.assign(
  { bright: 80, vol: 8, autoSync: true, clock24: true, clockColorOn: false, clockColor: '#ffffff', live: false, timerMin: 25, timerColor: '#33dd55', timerBeep: true, timerBack: true },
  safeGet('timebox.prefs', {}),
);
const savePrefs = () => safeSet('timebox.prefs', prefs);

// ---------- Journal ----------
function log(text, cls = '') {
  const el = $('log');
  const line = document.createElement('div');
  line.className = cls;
  line.textContent = `${new Date().toLocaleTimeString('fr-FR')} ${text}`;
  el.append(line);
  while (el.childElementCount > 300) el.firstElementChild.remove();
  el.scrollTop = el.scrollHeight;
}

let toastTimer = 0;
function toast(msg, ms = 3500) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

// ---------- Liaison Bluetooth (Web Serial) ----------
const link = {
  port: null, writer: null, reader: null, reading: false,
  queue: [], pumping: false, rx: [],

  get connected() { return Boolean(this.writer); },

  async connect() {
    let port;
    try {
      port = await navigator.serial.requestPort({ allowedBluetoothServiceClassIds: [SPP_UUID] });
    } catch (e) {
      if (e.name !== 'NotFoundError') toast(`Sélection impossible : ${e.message}`);
      return false;
    }
    setStatus('busy', 'Connexion…');
    try {
      await port.open({ baudRate: 115200 });
    } catch (e) {
      setStatus('off', 'Non connectée');
      log(`Ouverture impossible : ${e.message}`, 'err');
      toast("Connexion impossible. Vérifiez que l'enceinte est allumée, appairée, et que l'application Divoom du téléphone est fermée.", 7000);
      return false;
    }
    this.port = port;
    this.writer = port.writable.getWriter();
    this.reading = true;
    this.readLoop();
    setStatus('on', 'Connectée');
    log('Connectée.');
    return true;
  },

  async readLoop() {
    while (this.reading && this.port?.readable) {
      this.reader = this.port.readable.getReader();
      try {
        for (;;) {
          const { value, done } = await this.reader.read();
          if (done) break;
          if (value?.length) this.onData(value);
        }
      } catch (e) {
        if (this.reading) log(`Lecture interrompue : ${e.message}`, 'err');
        break;
      } finally {
        try { this.reader.releaseLock(); } catch { /* déjà libéré */ }
        this.reader = null;
      }
    }
    if (this.reading) this.disconnect(true);
  },

  onData(bytes) {
    this.rx.push(...bytes);
    const { frames, rest } = decodeFrames(this.rx);
    this.rx = rest.length > 4096 ? [] : rest;
    for (const f of frames) {
      const ascii = f.payload.length && f.payload.every((b) => b >= 0x20 && b < 0x7f) ? ` « ${String.fromCharCode(...f.payload)} »` : '';
      log(`← ${toHex(f.payload)}${ascii}${f.ok ? '' : ' (somme de contrôle invalide)'}`, 'in');
    }
    if (!frames.length && this.rx.length > 64) { log(`← brut ${toHex(this.rx)}`, 'in'); this.rx = []; }
  },

  async disconnect(lost = false) {
    if (!this.port) return;
    this.reading = false;
    this.queue = [];
    const port = this.port;
    try { await this.reader?.cancel(); } catch { /* ignoré */ }
    try { this.writer?.releaseLock(); } catch { /* ignoré */ }
    this.port = this.writer = null;
    try { await port.close(); } catch { /* ignoré */ }
    setStatus('off', 'Non connectée');
    log(lost ? 'Connexion perdue.' : 'Déconnectée.', lost ? 'err' : '');
    if (lost) toast("Connexion à l'enceinte perdue.");
  },

  /**
   * Met une commande en file d'attente. `key` : une commande en attente avec la même clé
   * est remplacée (utile pour l'envoi en direct d'images ou les curseurs).
   */
  send(payload, { key = null, raw = false, label = '' } = {}) {
    if (!this.connected) return false;
    const bytes = raw ? Uint8Array.from(payload) : encodeFrame(payload);
    const item = { bytes, key, label };
    const i = key ? this.queue.findIndex((q) => q.key === key) : -1;
    if (i >= 0) this.queue[i] = item; else this.queue.push(item);
    this.pump();
    return true;
  },

  async pump() {
    if (this.pumping) return;
    this.pumping = true;
    while (this.queue.length && this.writer) {
      const { bytes, label } = this.queue.shift();
      try {
        await this.writer.write(bytes);
        log(`→ ${label ? `${label} : ` : ''}${bytes.length > 24 ? `${toHex(bytes.slice(0, 12))} … (${bytes.length} octets)` : toHex(bytes)}`, 'out');
      } catch (e) {
        log(`Envoi impossible : ${e.message}`, 'err');
        break;
      }
      await sleep(bytes.length > 64 ? 80 : 40);
    }
    this.pumping = false;
  },
};

function setStatus(state, text) {
  $('status').dataset.state = state;
  $('statusText').textContent = text;
  $('connectBtn').textContent = state === 'on' ? 'Déconnecter' : 'Connecter';
  $('connectBtn').classList.toggle('primary', state !== 'on');
  $('connectBtn').disabled = !supported || state === 'busy';
}

/** Envoie si l'enceinte est connectée ; sinon prévient (sauf `quiet`). */
function send(payload, opts = {}) {
  if (link.send(payload, opts)) return true;
  if (!opts.quiet) toast(supported ? "Connectez d'abord l'enceinte." : 'Connexion impossible depuis ce navigateur : utilisez Chrome ou Edge sur ordinateur.');
  return false;
}

// ---------- Aperçu de l'écran ----------
function buildLeds(el) {
  el.innerHTML = '<i></i>'.repeat(PIXELS);
  return [...el.children];
}
const ledColor = (c) => (c && c !== '#000000' ? quantize(c) : '');
const screenLeds = buildLeds($('screen'));
function showScreen(pixels, label) {
  screenLeds.forEach((led, i) => { led.style.background = pixels ? ledColor(pixels[i]) : ''; });
  $('screenLabel').textContent = label;
}

// ---------- Affichages ----------
const VIEW_LABELS = { clock: 'Horloge', temperature: 'Température', image: 'Image', animation: 'Animation', equalizer: 'Égaliseur', stopwatch: 'Chronomètre' };
const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
let lastImage = null;

function markView(name) {
  document.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('on', b.dataset.view === name));
}

function showView(name) {
  stopTimer(true);
  const payload = name === 'clock'
    ? cmd.clock(prefs.clock24, prefs.clockColorOn ? hexRgb(prefs.clockColor) : null)
    : cmd.view(name);
  const ok = send(payload, { label: VIEW_LABELS[name] });
  markView(name);
  if (name === 'image' && lastImage) showScreen(lastImage, 'Image');
  else showScreen(null, `${VIEW_LABELS[name]}${ok ? ' (sur l’enceinte)' : ' (aperçu)'}`);
}

function sendImage(px, label = 'Image', opts = {}) {
  lastImage = [...px];
  showScreen(px, label);
  markView('image');
  return send(cmd.image(px), { key: 'image', label, ...opts });
}

document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));

// ---------- Réglages ----------
function bindSlider(id, outId, fmt, key, build, label) {
  const el = $(id);
  el.value = prefs[key];
  $(outId).textContent = fmt(prefs[key]);
  el.addEventListener('input', () => {
    prefs[key] = Number(el.value);
    $(outId).textContent = fmt(prefs[key]);
    savePrefs();
    send(build(prefs[key]), { key, label, quiet: true });
  });
}
bindSlider('bright', 'brightOut', (v) => `${v} %`, 'bright', cmd.brightness, 'Luminosité');
bindSlider('vol', 'volOut', (v) => String(v), 'vol', cmd.volume, 'Volume');

function bindCheck(id, key, after) {
  const el = $(id);
  el.checked = prefs[key];
  el.addEventListener('change', () => { prefs[key] = el.checked; savePrefs(); after?.(); });
}
bindCheck('autoSync', 'autoSync');
bindCheck('clock24', 'clock24');
bindCheck('clockColorOn', 'clockColorOn');
bindCheck('live', 'live', () => { if (prefs.live) sendImage(pixels, 'Dessin', { quiet: true }); });
bindCheck('timerBeep', 'timerBeep');
bindCheck('timerBack', 'timerBack');
$('clockColor').value = prefs.clockColor;
$('clockColor').addEventListener('change', (e) => {
  prefs.clockColor = e.target.value;
  prefs.clockColorOn = $('clockColorOn').checked = true;
  savePrefs();
});

$('syncTime').addEventListener('click', () => {
  if (send(cmd.datetime(new Date()), { label: 'Heure' })) toast(`Heure envoyée : ${new Date().toLocaleTimeString('fr-FR')}`);
});

$('connectBtn').addEventListener('click', async () => {
  if (link.connected) { stopTimer(true); await link.disconnect(); return; }
  if (!(await link.connect())) return;
  if (prefs.autoSync) link.send(cmd.datetime(new Date()), { label: 'Heure' });
  link.send(cmd.brightness(prefs.bright), { key: 'bright', label: 'Luminosité' });
  toast('Enceinte connectée.');
});

if (supported) {
  navigator.serial.addEventListener('disconnect', (e) => { if (e.target === link.port) link.disconnect(true); });
} else {
  $('unsupported').hidden = false;
}
setStatus('off', 'Non connectée');

// ---------- Dessin ----------
const PALETTE = ['#ff0000', '#ff7700', '#ffee00', '#00dd00', '#00ffcc', '#0088ff', '#2233ff', '#9900ff', '#ff00aa', '#ffffff', '#888888', '#663300'];
const PRESETS = [
  { name: 'Cœur', px: fromAscii([
    '...........', '.RRR...RRR.', 'RRRRR.RRRRR', 'RRRRRRRRRRR', 'RRRRRRRRRRR', '.RRRRRRRRR.',
    '..RRRRRRR..', '...RRRRR...', '....RRR....', '.....R.....', '...........'], { R: '#ff0022' }) },
  { name: 'Sourire', px: fromAscii([
    '...YYYYY...', '..YYYYYYY..', '.YYKYYYKYY.', 'YYYKYYYKYYY', 'YYYYYYYYYYY', 'YYYYYYYYYYY',
    'YYKYYYYYKYY', '.YYKKKKKYY.', '..YYYYYYY..', '...YYYYY...', '...........'], { Y: '#ffcc00' }) },
  { name: 'Validé', px: fromAscii([
    '...........', '..........G', '.........GG', '........GG.', '.......GG..', 'G.....GG...',
    'GG...GG....', '.GG.GG.....', '..GGG......', '...G.......', '...........'], { G: '#00dd44' }) },
  { name: 'Note', px: fromAscii([
    '...BBBBBBBB', '...BBBBBBBB', '...B......B', '...B......B', '...B......B', '...B......B',
    '...B......B', '.BBB....BBB', 'BBBB...BBBB', 'BBBB...BBBB', '.BB.....BB.'], { B: '#2299ff' }) },
];

let pixels = safeGet('timebox.current', null);
if (!Array.isArray(pixels) || pixels.length !== PIXELS) pixels = [...PRESETS[0].px];
let color = PALETTE[0];
let tool = 'pen';
const history = [];

const editorLeds = buildLeds($('editor'));
function renderEditor() {
  editorLeds.forEach((led, i) => { led.style.background = ledColor(pixels[i]); });
}

function commit(next, { record = true } = {}) {
  if (record) { history.push(pixels); if (history.length > 60) history.shift(); }
  pixels = next;
  renderEditor();
  safeSet('timebox.current', pixels);
  if (prefs.live && link.connected && !timer.active) sendImage(pixels, 'Dessin', { quiet: true });
}

function renderPalette() {
  $('palette').innerHTML = PALETTE.map((c) => `<button style="background:${c}" data-color="${c}" title="${c}" aria-label="Couleur ${c}"></button>`).join('')
    + `<input type="color" id="customColor" value="${color}" title="Autre couleur" aria-label="Autre couleur">`;
  syncPalette();
}
function syncPalette() {
  $('palette').querySelectorAll('[data-color]').forEach((b) => b.classList.toggle('on', b.dataset.color === color));
  $('customColor').value = color;
}
function setTool(t) {
  tool = t;
  document.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === t));
}
function pickColor(c) {
  color = c;
  if (tool === 'erase' || tool === 'pick') setTool('pen');
  syncPalette();
}
$('palette').addEventListener('click', (e) => {
  const c = e.target.closest('[data-color]')?.dataset.color;
  if (c) pickColor(c);
});
$('palette').addEventListener('input', (e) => { if (e.target.id === 'customColor') pickColor(e.target.value); });
document.querySelectorAll('[data-tool]').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));

// Peinture à la souris ou au doigt.
const editor = $('editor');
let painting = null;
function cellAt(e) {
  const r = editor.getBoundingClientRect();
  const pad = 8;
  const x = Math.floor(((e.clientX - r.left - pad) / (r.width - 2 * pad)) * SIZE);
  const y = Math.floor(((e.clientY - r.top - pad) / (r.height - 2 * pad)) * SIZE);
  return x >= 0 && x < SIZE && y >= 0 && y < SIZE ? y * SIZE + x : -1;
}
function paintAt(i) {
  if (i < 0 || !painting) return;
  const c = tool === 'erase' ? '#000000' : color;
  if (painting.next[i] === c) return;
  painting.next[i] = c;
  editorLeds[i].style.background = ledColor(c);
}
editor.addEventListener('pointerdown', (e) => {
  const i = cellAt(e);
  if (i < 0) return;
  if (tool === 'pick') { pickColor(pixels[i] === '#000000' ? color : pixels[i]); return; }
  if (tool === 'fill') { commit(floodFill(pixels, i, color)); return; }
  editor.setPointerCapture(e.pointerId);
  painting = { next: [...pixels] };
  paintAt(i);
});
editor.addEventListener('pointermove', (e) => { if (painting) paintAt(cellAt(e)); });
function endPaint() {
  if (!painting) return;
  const { next } = painting;
  painting = null;
  if (next.some((c, i) => c !== pixels[i])) commit(next);
}
editor.addEventListener('pointerup', endPaint);
editor.addEventListener('pointercancel', endPaint);

function undoDraw() { if (history.length) commit(history.pop(), { record: false }); }
$('undoDraw').addEventListener('click', undoDraw);
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.target.matches('input, textarea')) { e.preventDefault(); undoDraw(); }
});
$('clearDraw').addEventListener('click', () => commit(blank()));
$('sendDraw').addEventListener('click', () => {
  stopTimer(true);
  if (sendImage(pixels, 'Dessin')) toast('Dessin affiché sur l’enceinte.');
});

// Import d'une photo, réduite à 11×11.
$('importImg').addEventListener('click', () => $('imgFile').click());
$('imgFile').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const bmp = await createImageBitmap(file);
    const cv = document.createElement('canvas');
    cv.width = cv.height = SIZE;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, SIZE, SIZE);
    ctx.imageSmoothingQuality = 'high';
    const s = Math.min(SIZE / bmp.width, SIZE / bmp.height);
    const w = bmp.width * s, h = bmp.height * s;
    ctx.drawImage(bmp, (SIZE - w) / 2, (SIZE - h) / 2, w, h);
    const d = ctx.getImageData(0, 0, SIZE, SIZE).data;
    const next = [];
    for (let i = 0; i < PIXELS; i++) {
      next.push(`#${[0, 1, 2].map((k) => d[i * 4 + k].toString(16).padStart(2, '0')).join('')}`);
    }
    commit(next);
  } catch {
    toast('Image illisible.');
  }
});

// Galerie : modèles + dessins enregistrés.
let saved = safeGet('timebox.drawings', []);
if (!Array.isArray(saved)) saved = [];
let galleryItems = [];
function renderGallery() {
  galleryItems = [...PRESETS, ...saved.map((px, i) => ({ name: `Dessin ${i + 1}`, px, idx: i }))];
  $('gallery').innerHTML = galleryItems.map((it, n) => `<div class="thumb" role="button" tabindex="0" data-n="${n}" title="${it.name}" aria-label="${it.name}">
    <div class="leds">${it.px.map((c) => `<i style="background:${ledColor(c)}"></i>`).join('')}</div>
    ${it.idx == null ? '' : `<button class="del" data-del="${it.idx}" aria-label="Supprimer ${it.name}">✕</button>`}
  </div>`).join('');
}
$('gallery').addEventListener('click', (e) => {
  const del = e.target.closest('[data-del]');
  if (del) { saved.splice(Number(del.dataset.del), 1); safeSet('timebox.drawings', saved); renderGallery(); return; }
  const n = e.target.closest('.thumb')?.dataset.n;
  if (n != null) commit([...galleryItems[n].px]);
});
$('gallery').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('.thumb')) e.target.click(); });
$('saveDraw').addEventListener('click', () => {
  saved.push([...pixels]);
  if (saved.length > 40) saved.shift();
  safeSet('timebox.drawings', saved);
  renderGallery();
  toast('Dessin enregistré dans ce navigateur.');
});

// ---------- Minuteur affiché sur l'enceinte ----------
const timer = { total: 0, endAt: 0, remain: 0, running: false, active: false, sig: '', iv: 0, run: 0 };

function fmtClock(sec) {
  const s = Math.max(0, Math.ceil(sec));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}
const remaining = () => (timer.running ? (timer.endAt - Date.now()) / 1000 : timer.remain);

function timerTick() {
  const rem = remaining();
  $('timerClock').textContent = fmtClock(rem);
  const f = countdownFrame(rem, timer.total, prefs.timerColor);
  const sig = f.pixels.join('');
  if (sig !== timer.sig) { // on n'envoie une image que si l'affichage change
    timer.sig = sig;
    sendImage(f.pixels, `Minuteur (${f.unit})`, { quiet: true });
  }
  if (timer.running && rem <= 0) finishTimer();
}

async function finishTimer() {
  clearInterval(timer.iv);
  timer.running = timer.active = false;
  const run = timer.run;
  updateTimerButtons();
  $('timerClock').textContent = '00:00';
  $('timerClock').classList.add('end');
  if (prefs.timerBeep) beep();
  toast('⏰ Temps écoulé !', 5000);
  for (let k = 0; k < 3; k++) {
    if (timer.run !== run) return; // relancé entre-temps
    sendImage(blank('#ff0000'), 'Fin', { quiet: true }); await sleep(600);
    sendImage(blank(), 'Fin', { quiet: true }); await sleep(400);
  }
  if (timer.run !== run) return;
  if (prefs.timerBack) showView('clock');
  else sendImage(countdownFrame(0, 1, prefs.timerColor).pixels, 'Fin', { quiet: true });
}

function startTimer() {
  ensureAudio();
  if (timer.running) { // pause
    timer.remain = remaining();
    timer.running = false;
    clearInterval(timer.iv);
    updateTimerButtons();
    return;
  }
  if (!timer.active) {
    const min = Math.min(600, Math.max(1, Number($('timerMin').value) || 25));
    timer.total = timer.remain = min * 60;
    timer.active = true;
    timer.run += 1;
    timer.sig = '';
    $('timerClock').classList.remove('end');
    if (!link.connected) toast('Enceinte non connectée : le minuteur tourne en aperçu seulement.');
  }
  timer.endAt = Date.now() + timer.remain * 1000;
  timer.running = true;
  clearInterval(timer.iv);
  timer.iv = setInterval(timerTick, 250);
  timerTick();
  updateTimerButtons();
}

function stopTimer(silent = false) {
  if (!timer.active) return;
  clearInterval(timer.iv);
  timer.running = timer.active = false;
  timer.run += 1;
  timer.sig = '';
  $('timerClock').textContent = fmtClock(prefs.timerMin * 60);
  updateTimerButtons();
  if (!silent) showView('clock');
}

function updateTimerButtons() {
  $('timerStart').textContent = timer.running ? '❚❚ Pause' : timer.active ? '▶ Reprendre' : '▶ Démarrer';
  $('timerStop').disabled = !timer.active;
}

$('timerStart').addEventListener('click', startTimer);
$('timerStop').addEventListener('click', () => stopTimer(false));
$('timerMin').value = prefs.timerMin;
$('timerColor').value = prefs.timerColor;
$('timerMin').addEventListener('input', () => {
  prefs.timerMin = Math.min(600, Math.max(1, Number($('timerMin').value) || 25));
  savePrefs();
  if (!timer.active) { $('timerClock').textContent = fmtClock(prefs.timerMin * 60); $('timerClock').classList.remove('end'); }
  syncChips();
});
$('timerColor').addEventListener('input', () => { prefs.timerColor = $('timerColor').value; timer.sig = ''; savePrefs(); });
$('timerChips').addEventListener('click', (e) => {
  const m = e.target.closest('[data-min]')?.dataset.min;
  if (!m) return;
  $('timerMin').value = m;
  $('timerMin').dispatchEvent(new Event('input'));
});
function syncChips() {
  $('timerChips').querySelectorAll('button').forEach((b) => b.classList.toggle('on', Number(b.dataset.min) === prefs.timerMin));
}

// Signal sonore (sur l'ordinateur).
let audio = null;
function ensureAudio() {
  if (!audio) { try { audio = new (window.AudioContext || window.webkitAudioContext)(); } catch { audio = null; } }
  if (audio?.state === 'suspended') audio.resume().catch(() => {});
}
function beep() {
  if (!audio) return;
  [880, 880, 880, 1175].forEach((freq, i) => {
    const t = audio.currentTime + i * 0.28;
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
    o.connect(g).connect(audio.destination);
    o.start(t); o.stop(t + 0.25);
  });
}

// ---------- Console ----------
$('rawSend').addEventListener('click', () => {
  try {
    send(parseHex($('rawHex').value), { raw: $('rawMode').value === 'raw', label: 'Console' });
  } catch (e) { toast(e.message); }
});
$('rawHex').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('rawSend').click(); });
$('logClear').addEventListener('click', () => { $('log').textContent = ''; });

// ---------- Démarrage ----------
renderPalette();
renderEditor();
renderGallery();
syncChips();
updateTimerButtons();
$('timerClock').textContent = fmtClock(prefs.timerMin * 60);
showScreen(pixels, 'Aperçu');
if (!supported) log('Web Serial indisponible dans ce navigateur.', 'err');
