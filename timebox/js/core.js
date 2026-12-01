// Protocole Bluetooth de la Divoom Timebox Mini (écran 11×11) et rendu des images.
// Logique pure, sans DOM : testable sous Node.
//
// Format d'une trame (protocole établi par la communauté, non officiel) :
//   01 | longueur (2 octets LE) | charge utile | somme de contrôle (2 octets LE) | 02
//   - longueur = taille de la charge utile + 2 (la somme de contrôle) ;
//   - somme de contrôle = somme des octets de longueur + charge utile, sur 16 bits ;
//   - entre 01 et 02, les octets 01, 02 et 03 sont échappés en 03 04, 03 05 et 03 06.

export const SIZE = 11;
export const PIXELS = SIZE * SIZE;
export const SPP_UUID = '00001101-0000-1000-8000-00805f9b34fb';

export function checksum(bytes) {
  return bytes.reduce((s, b) => (s + b) & 0xffff, 0);
}

export function escape(bytes) {
  const out = [];
  for (const b of bytes) {
    if (b >= 0x01 && b <= 0x03) out.push(0x03, b + 0x03);
    else out.push(b);
  }
  return out;
}

export function unescape(bytes) {
  const out = [];
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0x03 && i + 1 < bytes.length) out.push(bytes[++i] - 0x03);
    else out.push(bytes[i]);
  }
  return out;
}

/** Charge utile → trame complète prête à envoyer. */
export function encodeFrame(payload) {
  const len = payload.length + 2;
  const body = [len & 0xff, len >> 8, ...payload];
  const crc = checksum(body);
  return Uint8Array.from([0x01, ...escape([...body, crc & 0xff, crc >> 8]), 0x02]);
}

/** Découpe un flux reçu en charges utiles valides. Renvoie { frames, rest }. */
export function decodeFrames(bytes) {
  const frames = [];
  let start = -1, last = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0x01) start = i;
    else if (bytes[i] === 0x02 && start >= 0) {
      const body = unescape(bytes.slice(start + 1, i));
      if (body.length >= 4) {
        const len = body[0] | (body[1] << 8);
        const crc = body[body.length - 2] | (body[body.length - 1] << 8);
        const ok = len === body.length - 2 && crc === checksum(body.slice(0, -2));
        frames.push({ payload: body.slice(2, -2), ok });
      }
      start = -1;
      last = i + 1;
    }
  }
  return { frames, rest: start >= 0 ? bytes.slice(start) : bytes.slice(last) };
}

// ---------- Commandes ----------

const clampByte = (v, lo, hi) => Math.min(hi, Math.max(lo, Math.round(Number(v) || 0)));

export const VIEWS = {
  clock: 0x00,
  temperature: 0x01,
  animation: 0x03,
  equalizer: 0x04,
  image: 0x05,
  stopwatch: 0x06,
};

export const cmd = {
  /** Change d'affichage. */
  view: (name) => [0x45, VIEWS[name] ?? 0x00],
  /**
   * Horloge. Sans couleur : commande de base (45 00).
   * Avec couleur (expérimental) : 45 00 <24h> R G B.
   */
  clock: (h24 = true, rgb = null) => (rgb ? [0x45, 0x00, h24 ? 1 : 0, ...rgb.map((c) => clampByte(c, 0, 255))] : [0x45, 0x00]),
  brightness: (pct) => [0x74, clampByte(pct, 0, 100)],
  volume: (lvl) => [0x08, clampByte(lvl, 0, 16)],
  /** Date et heure : 18 AA SS MM JJ hh mm ss 00 (AA = année % 100, SS = siècle). */
  datetime: (d = new Date()) => [
    0x18, d.getFullYear() % 100, Math.floor(d.getFullYear() / 100),
    d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds(), 0x00,
  ],
  /** Image fixe 11×11 : 44 00 0A 0A 04 + pixels encodés. */
  image: (pixels) => [0x44, 0x00, 0x0a, 0x0a, 0x04, ...encodeImage(pixels)],
};

// ---------- Couleurs et images ----------

export function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex));
  if (!m) return [0, 0, 0];
  const n = parseInt(m[1], 16);
  return [n >> 16, (n >> 8) & 0xff, n & 0xff];
}

export function rgbToHex([r, g, b]) {
  return `#${[r, g, b].map((c) => clampByte(c, 0, 255).toString(16).padStart(2, '0')).join('')}`;
}

/** L'écran n'affiche que 16 niveaux par canal : couleur réellement affichée. */
export function quantize(hex) {
  return rgbToHex(hexToRgb(hex).map((c) => (c >> 4) * 17));
}

/**
 * 121 couleurs "#rrggbb" (ligne par ligne) → 182 octets.
 * Chaque canal est réduit à 4 bits ; les quartets R, G, B se suivent,
 * deux par octet, le premier dans les bits de poids faible.
 */
export function encodeImage(pixels) {
  const nib = [];
  for (let i = 0; i < PIXELS; i++) for (const c of hexToRgb(pixels[i] ?? '#000000')) nib.push(c >> 4);
  if (nib.length % 2) nib.push(0);
  const out = [];
  for (let i = 0; i < nib.length; i += 2) out.push(nib[i] | (nib[i + 1] << 4));
  return out;
}

export function blank(color = '#000000') {
  return Array(PIXELS).fill(color);
}

/** Remplissage par diffusion (pot de peinture). */
export function floodFill(pixels, index, color) {
  const out = [...pixels];
  const target = out[index];
  if (target === color) return out;
  const stack = [index];
  while (stack.length) {
    const i = stack.pop();
    if (out[i] !== target) continue;
    out[i] = color;
    const x = i % SIZE, y = Math.floor(i / SIZE);
    if (x > 0) stack.push(i - 1);
    if (x < SIZE - 1) stack.push(i + 1);
    if (y > 0) stack.push(i - SIZE);
    if (y < SIZE - 1) stack.push(i + SIZE);
  }
  return out;
}

/** Dessin décrit en texte (11 lignes de 11 caractères) + palette { caractère: couleur }. */
export function fromAscii(rows, palette) {
  const px = blank();
  rows.forEach((row, y) => [...row].forEach((ch, x) => { if (palette[ch]) px[y * SIZE + x] = palette[ch]; }));
  return px;
}

// ---------- Minuteur affiché sur l'écran ----------

const DIGITS = [
  ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  ['11111', '00010', '00100', '00010', '00001', '10001', '01110'],
  ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
];

function drawDigit(px, d, x0, y0, color) {
  DIGITS[d].forEach((row, y) => [...row].forEach((bit, x) => { if (bit === '1') px[(y0 + y) * SIZE + x0 + x] = color; }));
}

/** Nombre de 0 à 99 sur l'écran (chiffres 5×7, lignes 1 à 7). */
export function drawNumber(px, n, color) {
  const v = clampByte(n, 0, 99);
  if (v < 10) drawDigit(px, v, 3, 1, color);
  else { drawDigit(px, Math.floor(v / 10), 0, 1, color); drawDigit(px, v % 10, 6, 1, color); }
  return px;
}

/** Couleur du minuteur selon la part de temps restant. */
export function timerColor(fraction, base = '#33dd55') {
  if (fraction <= 0.1) return '#ff2a2a';
  if (fraction <= 0.25) return '#ff9a1a';
  return base;
}

/**
 * Image du compte à rebours : minutes restantes (arrondies au-dessus) tant qu'il reste
 * au moins 100 s, puis les secondes ; barre de progression sur les 2 lignes du bas.
 */
export function countdownFrame(remainingSec, totalSec, base) {
  const rem = Math.max(0, Math.ceil(remainingSec));
  const frac = totalSec > 0 ? rem / totalSec : 0;
  const color = timerColor(frac, base);
  const px = blank();
  drawNumber(px, rem >= 100 ? Math.min(99, Math.ceil(rem / 60)) : rem, color);
  const filled = Math.ceil(frac * SIZE);
  for (let x = 0; x < SIZE; x++) {
    const c = x < filled ? color : '#1a1a1a';
    px[9 * SIZE + x] = c;
    px[10 * SIZE + x] = c;
  }
  return { pixels: px, unit: rem >= 100 ? 'min' : 's', color };
}

// ---------- Utilitaires ----------

export function toHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' ');
}

/** "45 00", "4500", "0x45,0x00" → [0x45, 0x00]. Lève une erreur si invalide. */
export function parseHex(str) {
  const clean = String(str).replace(/0x/gi, '').replace(/[\s,;:-]+/g, '');
  if (!clean || clean.length % 2 || /[^0-9a-f]/i.test(clean)) throw new Error('Hexadécimal invalide (ex. : 45 00).');
  return clean.match(/../g).map((h) => parseInt(h, 16));
}
