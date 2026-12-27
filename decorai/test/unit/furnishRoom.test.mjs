// Furnishing a whole room: everything it needs, nothing in the way, and another way each time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ROOM_KINDS, furnishRoom, guessKind } from '../../src/furnishRoom.js';
import { FURNITURE_SETS } from '../../src/furnitureSets.js';
import { checkPlan } from '../../src/planCheck.js';
import { readPlan } from '../../src/planDrawing.js';

const source = readFileSync(new URL('../../src/floorPlanEditor.js', import.meta.url), 'utf8');
const library = new Function(`return [${source.match(/const furnitureLibrary = \[([\s\S]*?)\n {4}\];/)[1]}]`)();
/** A room with a window at the top and a door at the bottom. */
const plan = (w, h, furniture = []) => ({
  unit: 'ft', wallThickness: 19, labels: [], furniture,
  corners: [[0, 0], [w, 0], [w, h], [0, h]].map(([x, y], i) => ({ id: `c${i}`, x: x * 50, y: y * 50 })),
  walls: [0, 1, 2, 3].map((i) => ({ id: `w${i}`, startId: `c${i}`, endId: `c${(i + 1) % 4}`, openings: { 0: [{ id: 'w', type: 'window', position: 0.5, width: 200 }], 2: [{ id: 'd', type: 'door', position: 0.75, width: 150 }] }[i] || [] })),
});
const go = (kind, state, from, last) => { const floor = readPlan(state).floors[0]; return furnishRoom(kind, floor.in3D.rooms[0], floor, library, from, last); };
const filled = (state, pieces) => ({ ...state, furniture: [...state.furniture, ...pieces.map((p, i) => ({ id: `f${i}`, ...p }))] });
const types = (made) => made.pieces.map((p) => p.typeId);
const SIZES = { living: [[16, 14], [12, 11], [22, 16]], bedroom: [[13, 12], [10, 10]], dining: [[13, 12], [16, 13]], kitchen: [[17, 13], [9, 9]], bathroom: [[8, 8], [5, 8]], office: [[11, 10], [8, 9]], laundry: [[8, 7], [6, 6]] };

test('everything a room can be given is in the list', () => {
  const ids = new Set([...library, ...FURNITURE_SETS].map((f) => f.id));
  for (const { ways, small = [], needs = [] } of ROOM_KINDS) for (const id of [...ways, ...small, needs].flat(2)) assert.ok(ids.has(id), id);
});

test('ordinary rooms of every kind come out with nothing wrong, whichever layout it is', () => {
  for (const { id, needs = [] } of ROOM_KINDS) for (const [w, h] of SIZES[id]) {
    let made = null;
    for (let i = 0; i < 4; i++) {
      const next = go(id, plan(w, h), made?.go, made?.pieces);
      if (!next) { assert.ok(i, `nothing for ${id} ${w} by ${h}`); break; }
      if (made) assert.notDeepEqual(next.pieces, made.pieces);
      made = next;
      assert.deepEqual(checkPlan(readPlan(filled(plan(w, h), made.pieces))).map((x) => x.title), [], `${id} ${w} by ${h}, layout ${i + 1}`);
      const has = types(made).join();
      for (const need of needs) assert.match(has, need === 'sink-bath' ? /sink-bath|double-vanity/ : new RegExp(need), `${id} ${w} by ${h}`);
      if (has.includes('office-chair')) assert.match(has, /desk|conference/);
    }
  }
});

test('a big living room gets the whole seating group', () => {
  assert.equal(types(go('living', plan(22, 16))).filter((t) => t === 'armchair').length, 2);
});

test('what a room has already stays, and isn’t given again', () => {
  const bed = { id: 'b', typeId: 'king-bed', name: 'King Bed', x: 250, y: 12, width: 325, height: 325, rotation: 0 };
  const made = go('bedroom', plan(16, 14, [bed]));
  assert.ok(made.pieces.length);
  assert.ok(!types(made).some((t) => /-bed$/.test(t)));
  assert.deepEqual(checkPlan(readPlan(filled(plan(16, 14, [bed]), made.pieces))).map((x) => x.title), []);
});

test('a room too small for any of it gets nothing', () => {
  assert.equal(go('dining', plan(4, 4)), null);
});

test('what a room is for comes from its name, or else its size', () => {
  assert.deepEqual(['Master Bedroom', 'Guest bath', 'KITCHEN', 'Family room', 'Home office', 'Utility', 'Breakfast nook'].map((n) => guessKind(n, 100)), ['bedroom', 'bathroom', 'kitchen', 'living', 'office', 'laundry', 'dining']);
  assert.deepEqual([40, 120, 300].map((size) => guessKind('', size)), ['bathroom', 'bedroom', 'living']);
});
