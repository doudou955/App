import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  toMin, fmtHM, fmtDuration, fmtClock, addDays, dateKey,
  makeBox, findOverlaps, layoutColumns, nextFreeSlot,
  elapsedSec, remainingSec, startBox, pauseBox, finishBox,
  copyBoxes, shiftPending, dayStats, normalizeStore, emptyStore,
} from '../timebox/js/core.js';

const box = (id, start, duration, extra = {}) => makeBox({ id, title: id, start, duration, ...extra });

test('timebox : conversions heures / durées', () => {
  assert.equal(toMin('09:30'), 570);
  assert.equal(toMin('9h'), 540);
  assert.equal(toMin('24:00'), 1440);
  assert.ok(Number.isNaN(toMin('25:00')));
  assert.ok(Number.isNaN(toMin('abc')));
  assert.equal(fmtHM(570), '09:30');
  assert.equal(fmtHM(1440), '00:00');
  assert.equal(fmtDuration(45), '45 min');
  assert.equal(fmtDuration(90), '1 h 30');
  assert.equal(fmtDuration(120), '2 h');
  assert.equal(fmtClock(245), '04:05');
  assert.equal(fmtClock(3845), '1:04:05');
  assert.equal(fmtClock(-65), '-01:05');
});

test('timebox : dates', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(dateKey(new Date(2026, 0, 5)), '2026-01-05');
});

test('timebox : chevauchements et colonnes', () => {
  const list = [box('a', 540, 60), box('b', 570, 60), box('c', 600, 30), box('d', 700, 30)];
  assert.deepEqual([...findOverlaps(list)].sort(), ['a', 'b', 'c']);
  const cols = layoutColumns(list);
  assert.deepEqual(cols.get('a'), { col: 0, cols: 2 });
  assert.deepEqual(cols.get('b'), { col: 1, cols: 2 });
  assert.deepEqual(cols.get('c'), { col: 0, cols: 2 }); // a se termine à 600 : la colonne 0 est libre
  assert.deepEqual(cols.get('d'), { col: 0, cols: 1 });
  // Des box bout à bout ne se chevauchent pas.
  assert.equal(findOverlaps([box('x', 540, 30), box('y', 570, 30)]).size, 0);
});

test('timebox : prochain créneau libre', () => {
  const list = [box('a', 540, 60), box('b', 630, 30), box('s', 600, 30, { status: 'skipped' })];
  assert.equal(nextFreeSlot(list, 540, 30), 600);  // la box passée ne bloque pas
  assert.equal(nextFreeSlot(list, 540, 45), 660);
  assert.equal(nextFreeSlot(list, 500, 30), 500);
  assert.equal(nextFreeSlot(list, 540, 30, 630), 600);
  assert.equal(nextFreeSlot(list, 540, 90, 700), null);
  assert.equal(nextFreeSlot(list, 540, 60, 1440, 'a'), 540); // on ignore la box en cours d'édition
});

test('timebox : chronomètre start / pause / fin', () => {
  const list = [box('a', 540, 25), box('b', 600, 30)];
  const t0 = 1_000_000;
  startBox(list, 'a', t0);
  assert.equal(list[0].status, 'doing');
  assert.equal(elapsedSec(list[0], t0 + 60_000), 60);
  assert.equal(remainingSec(list[0], t0 + 60_000), 25 * 60 - 60);
  // Démarrer b met a en pause.
  startBox(list, 'b', t0 + 120_000);
  assert.equal(list[0].startedAt, null);
  assert.equal(list[0].spent, 120);
  assert.ok(list[1].startedAt);
  pauseBox(list[1], t0 + 180_000);
  assert.equal(list[1].spent, 60);
  finishBox(list[0], t0);
  assert.equal(list[0].status, 'done');
  assert.ok(remainingSec(box('o', 0, 5, { spent: 400 })) < 0);
});

test('timebox : copie et décalage', () => {
  const list = [box('a', 540, 30, { status: 'done', spent: 1800 }), box('b', 600, 30), box('c', 660, 30)];
  const copy = copyBoxes(list);
  assert.equal(copy.length, 3);
  assert.ok(copy.every((b) => b.status === 'todo' && b.spent === 0 && !list.some((o) => o.id === b.id)));
  shiftPending(list, 590, 15);
  assert.deepEqual(list.map((b) => b.start), [540, 615, 675]);
});

test('timebox : statistiques du jour', () => {
  const list = [
    box('a', 540, 30, { status: 'done', spent: 1800, category: 'focus' }),
    box('b', 600, 60, { status: 'done', spent: 4500, category: 'focus' }),
    box('c', 700, 30, { category: 'meet' }),
    box('d', 800, 30, { status: 'skipped' }),
  ];
  const s = dayStats(list);
  assert.equal(s.count, 3);
  assert.equal(s.skipped, 1);
  assert.equal(s.done, 2);
  assert.equal(s.planned, 120);
  assert.equal(s.spent, 105);
  assert.equal(s.onTimeRate, 0.5);
  assert.equal(s.byCategory.focus.planned, 90);
  assert.equal(s.byCategory.meet.count, 1);
});

test('timebox : import / normalisation', () => {
  assert.throws(() => normalizeStore({}), /days/);
  const s = normalizeStore({
    days: { '2026-12-01': [{ title: 'X', start: 600, duration: 2 }], 'oups': [{}] },
    settings: { dayStart: 480 },
    categories: [{ id: 'k', name: 'K', color: 'rouge' }],
  });
  assert.deepEqual(Object.keys(s.days), ['2026-12-01']);
  assert.equal(s.days['2026-12-01'][0].duration, 5);
  assert.equal(s.settings.dayStart, 480);
  assert.equal(s.settings.dayEnd, emptyStore().settings.dayEnd);
  assert.equal(s.categories[0].color, '#7a8699');
});
