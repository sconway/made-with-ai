// Two plans measured against each other, checked against sums done by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { comparePlans, difference, optionName } from '../../src/planCompare.js';
import { readPlan } from '../../src/planDrawing.js';

/** Rooms in a row, 10 ft deep, as [width, name?], as a saved plan. A name goes in as a label. */
function row(...rooms) {
  const xs = [0]; for (const [w] of rooms) xs.push(xs.at(-1) + w * 50);
  const corners = xs.flatMap((x, i) => [{ id: `t${i}`, x, y: 0 }, { id: `b${i}`, x, y: 500 }]);
  const walls = [
    ...xs.map((_, i) => [`t${i}`, `b${i}`]), ...rooms.flatMap((_, i) => [[`t${i}`, `t${i + 1}`], [`b${i}`, `b${i + 1}`]]),
  ].map(([startId, endId], i) => ({ id: `w${i}`, startId, endId, openings: [] }));
  return { corners, walls, labels: rooms.flatMap(([w, text], i) => (text ? [{ x: xs[i] + w * 25, y: 100, text }] : [])), furniture: [], freeformOpenings: [], unit: 'ft', wallThickness: 20 };
}
const read = (state) => ({ ...readPlan(state), materials: state.materials });
const rooms = (a, b) => comparePlans(read(a), read(b), 'ft').rooms.map((r) => [r.name, r.a && Math.round(r.a.areaFt), r.b && Math.round(r.b.areaFt)]);

test('a room keeps its partner when a wall moves, when it is renamed, and when others come or go', () => {
  const home = row([10, 'Kitchen'], [20, 'Den'], [10, 'Bath']);
  assert.deepEqual(rooms(home, home), [['Kitchen', 100, 100], ['Den', 200, 200], ['Bath', 100, 100]]);
  assert.deepEqual(rooms(home, row([14, 'Kitchen'], [16, 'Den'], [10, 'Bath'])), [['Kitchen', 100, 140], ['Den', 200, 160], ['Bath', 100, 100]]);
  assert.deepEqual(rooms(home, row([10, 'Kitchen'], [20, 'Office'], [10, 'Bath'])), [['Kitchen', 100, 100], ['Den → Office', 200, 200], ['Bath', 100, 100]]);
  assert.deepEqual(rooms(home, row([10, 'Kitchen'], [30, 'Den'])), [['Kitchen', 100, 100], ['Den', 200, 300], ['Bath', 100, undefined]]);
  assert.deepEqual(rooms(row([10, 'Den']), row([10, 'Den'], [5, 'Bath'])), [['Den', 100, 100], ['Bath', undefined, 50]]);
});

test('area and counts are for every floor, and floors line up by the main one', () => {
  const up = row([10, 'Loft']), house = { ...row([10, 'Den']), floors: [{ id: 'x', name: '1st floor' }, { id: 'y', name: 'Top', plan: up }] };
  up.walls[0].openings.push({ id: 'o', type: 'window', position: 0.5, width: 100 });
  const { rows, rooms: list } = comparePlans(read(row([12, 'Den'])), read(house), 'ft');
  assert.deepEqual(rows.map((r) => [r.label, Math.round(r.a), Math.round(r.b)]), [['Floor area', 120, 200], ['Rooms', 1, 2], ['Doors', 0, 0], ['Windows', 0, 1]]);
  assert.deepEqual(list.map((r) => [r.level, r.name, r.floorName]), [[0, 'Den', '1st floor'], [1, 'Loft', 'Top']]);
});

test('costs use each plan’s own prices, and the other’s where it has none', () => {
  const prices = { waste: 0, coats: 1, prices: { 'floor:': { price: 5, unit: 'ft' } } };
  const a = { ...row([10]), materials: prices }, bare = row([20]), dear = { ...row([20]), materials: { waste: 0.1, coats: 1, prices: { 'floor:': { price: 6, unit: 'ft' } } } };
  assert.deepEqual(comparePlans(read(a), read(bare), 'ft').cost.map((c) => c.total), [500, 1000]);
  assert.deepEqual(comparePlans(read(a), read(dear), 'ft').cost.map((c) => c.total), [500, 1320]);
  const none = comparePlans(read(bare), read(bare), 'ft').cost;
  assert.deepEqual(none.map((c) => c.priced), [false, false]);
});

test('a difference goes by the numbers people see', () => {
  assert.equal(difference(100.4, 100.6, 'area', 'ft'), 1);
  assert.equal(difference(100.1, 100.4, 'area', 'ft'), 0);
  assert.equal(difference(107.639, 215.278, 'area', 'm'), 10);
  assert.equal(difference(10.1, 9.9, 'money', 'ft'), -0.2);
});

test('an option is named after the plan it came from, by the next free letter', () => {
  assert.equal(optionName('Home', ['Home']), 'Home – Option B');
  assert.equal(optionName('Home – Option B', ['Home', 'Home – Option B']), 'Home – Option C');
  assert.equal(optionName('Home', ['Home – Option C']), 'Home – Option B');
  assert.equal(optionName('Home', Array.from({ length: 25 }, (_, i) => `Home – Option ${String.fromCharCode(66 + i)}`)), 'Home – Option 27');
  const long = optionName('x'.repeat(80), []);
  assert.equal(long.length, 80);
  assert.match(long, / – Option B$/);
});
