import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  encodeFrame, decodeFrames, escape, unescape, checksum, cmd, encodeImage, quantize,
  blank, floodFill, fromAscii, countdownFrame, drawNumber, parseHex, toHex, PIXELS,
} from '../timebox/js/core.js';

test('timebox : trame de base (passage à l’horloge)', () => {
  assert.equal(toHex(encodeFrame([0x45, 0x00])), '01 04 00 45 00 49 00 02');
});

test('timebox : échappement des octets 01, 02, 03', () => {
  assert.deepEqual(escape([0x01, 0x02, 0x03, 0x04]), [0x03, 0x04, 0x03, 0x05, 0x03, 0x06, 0x04]);
  assert.deepEqual(unescape(escape([0, 1, 2, 3, 250])), [0, 1, 2, 3, 250]);
  // luminosité 1 % : l'octet 01 de la charge utile est échappé.
  assert.equal(toHex(encodeFrame([0x74, 0x01])), '01 04 00 74 03 04 79 00 02');
  // Aucun 01 / 02 parasite entre les délimiteurs.
  const f = encodeFrame(cmd.image(blank('#123456')));
  assert.ok(f.slice(1, -1).every((b) => b !== 0x01 && b !== 0x02));
});

test('timebox : décodage aller-retour et flux fragmenté', () => {
  const a = [...encodeFrame([0x74, 0x50])], b = [...encodeFrame([0x00, 0x05, 0x48, 0x45, 0x4c, 0x4c, 0x4f])];
  const r1 = decodeFrames([...a, ...b.slice(0, 4)]);
  assert.equal(r1.frames.length, 1);
  assert.deepEqual(r1.frames[0], { payload: [0x74, 0x50], ok: true });
  const r2 = decodeFrames([...r1.rest, ...b.slice(4)]);
  assert.deepEqual(r2.frames[0].payload, [0x00, 0x05, 0x48, 0x45, 0x4c, 0x4c, 0x4f]);
  assert.equal(r2.rest.length, 0);
  const bad = [...a]; bad[bad.length - 3] ^= 0xff;
  assert.equal(decodeFrames(bad).frames[0].ok, false);
  assert.equal(checksum([0xff, 0xff, 0xff]), 0x2fd);
});

test('timebox : commandes', () => {
  assert.deepEqual(cmd.brightness(150), [0x74, 100]);
  assert.deepEqual(cmd.volume(-3), [0x08, 0]);
  assert.deepEqual(cmd.view('temperature'), [0x45, 0x01]);
  assert.deepEqual(cmd.clock(true, [255, 0, 16]), [0x45, 0x00, 1, 255, 0, 16]);
  assert.deepEqual(cmd.datetime(new Date(2026, 11, 1, 18, 5, 9)), [0x18, 26, 20, 12, 1, 18, 5, 9, 0]);
});

test('timebox : encodage de l’image 11×11', () => {
  const px = blank();
  px[0] = '#f01020'; // R=15 G=1 B=2
  px[1] = '#30ff00'; // R=3 G=15 B=0
  const bytes = encodeImage(px);
  assert.equal(bytes.length, 182);
  assert.deepEqual(bytes.slice(0, 3), [0x1f, 0x32, 0x0f]);
  assert.equal(cmd.image(px).length, 5 + 182);
  assert.equal(encodeImage(blank('#ffffff'))[181], 0x0f); // dernier quartet de remplissage à 0
  assert.equal(quantize('#ff8844'), '#ff8844');
  assert.equal(quantize('#123456'), '#113355');
});

test('timebox : dessin (remplissage, texte)', () => {
  const px = fromAscii(['...........', '.XXXXXXXXX.', '.X.......X.', '.XXXXXXXXX.'], { X: '#ffffff' });
  const out = floodFill(px, 2 * 11 + 5, '#ff0000');
  assert.equal(out.filter((c) => c === '#ff0000').length, 7);
  assert.equal(out[0], '#000000');
  const all = floodFill(blank(), 0, '#00ff00');
  assert.equal(all.filter((c) => c === '#00ff00').length, PIXELS);
});

test('timebox : image du minuteur', () => {
  const lit = (px) => px.slice(0, 9 * 11).filter((c) => c !== '#000000').length;
  const one = drawNumber(blank(), 1, '#fff');
  const eight = drawNumber(blank(), 88, '#fff');
  assert.ok(lit(one) > 0 && lit(eight) > lit(one));
  const a = countdownFrame(25 * 60, 25 * 60);
  assert.equal(a.unit, 'min');
  assert.equal(a.pixels.slice(99).filter((c) => c === a.color).length, 22); // barre pleine
  const b = countdownFrame(42, 25 * 60);
  assert.equal(b.unit, 's');
  assert.equal(b.color, '#ff2a2a');
  assert.equal(countdownFrame(500, 1000).color, '#33dd55');
  assert.equal(countdownFrame(200, 1000).color, '#ff9a1a');
});

test('timebox : saisie hexadécimale', () => {
  assert.deepEqual(parseHex('45 00'), [0x45, 0]);
  assert.deepEqual(parseHex('0x74,0x32'), [0x74, 0x32]);
  assert.throws(() => parseHex('4'), /invalide/);
  assert.throws(() => parseHex('zz'), /invalide/);
});
