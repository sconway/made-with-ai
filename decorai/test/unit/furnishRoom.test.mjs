// Furnishing a whole room: everything it needs, nothing in the way, and another way each time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ROOM_KINDS, furnishRoom, guessKind, kindsOf } from '../../src/furnishRoom.js';
import { FURNITURE_SETS } from '../../src/furnitureSets.js';
import { checkPlan } from '../../src/planCheck.js';
import { furnitureBox, pieceInBox } from '../../src/planGeometry.js';
import { readPlan } from '../../src/planDrawing.js';
import { STARTERS, starterPlan } from '../../src/starterPlans.js';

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

/** What each room of a ready-made plan is taken for, by the name it really has. */
function guesses(id, { named, floor: at = 0 }) {
  const state = starterPlan(STARTERS.find((s) => s.id === id), library), floors = readPlan(state).floors, { in3D } = floors[at];
  const real = new Map(in3D.rooms.map((r) => [r.key, r.name]));
  const kinds = kindsOf(named ? in3D : { ...in3D, rooms: in3D.rooms.map((r) => ({ ...r, name: '' })) }, at > 0);
  return Object.fromEntries([...real].map(([key, name]) => [name, kinds.get(key) || null]));
}

test('rooms are furnished for what they’re called, and halls and closets are left', () => {
  assert.deepEqual(guesses('one-bedroom', { named: true }), { 'Living room': 'living', Kitchen: 'kitchen', Entry: null, Bedroom: 'bedroom', Bathroom: 'bathroom', Closet: null });
  assert.deepEqual(guesses('two-bedroom', { named: true }), { 'Living room': 'living', Kitchen: 'kitchen', Hall: null, Bathroom: 'bathroom', Bedroom: 'bedroom', Laundry: 'laundry', Closet: null, 'Bedroom 2': 'bedroom' });
  const square = { points: [{ x: 0, y: 0 }, { x: 12, y: 0 }, { x: 12, y: 12 }, { x: 0, y: 12 }] };
  const of = (name) => kindsOf({ rooms: [{ key: 'a', name, ...square }], walls: [] }).get('a');
  assert.deepEqual(['Bedroom closet', 'Laundry closet', 'Hall bath', 'Gym', 'Pantry', ''].map(of), [undefined, 'laundry', 'bathroom', undefined, undefined, 'living']);
});

test('rooms with no names are told by their size, doors, windows and floor', () => {
  assert.deepEqual(guesses('one-bedroom', { named: false }), guesses('one-bedroom', { named: true }));
  const up = guesses('two-story', { named: false, floor: 1 });
  assert.equal(up.Hall, null);
  assert.ok(!Object.values(up).some((k) => k === 'kitchen' || k === 'living'));
});

test('every ready-made home, emptied and furnished again, has nothing wrong with it', () => {
  for (const starter of STARTERS) {
    const state = starterPlan(starter, library), empty = (p) => { p.furniture = p.furniture.filter((f) => f.typeId === 'stairs'); };
    empty(state);
    state.floors?.forEach((f) => f.plan && empty(f.plan));
    const floor = readPlan(state).floors.find((f) => f.main), kinds = kindsOf(floor.in3D);
    for (const room of floor.in3D.rooms.filter((r) => kinds.has(r.key))) {
      const made = furnishRoom(kinds.get(room.key), room, floor, library);
      assert.ok(made, `${starter.id}, ${room.name}`);
      state.furniture.push(...made.pieces.map((p, i) => ({ id: `${room.key}-${i}`, ...p })));
    }
    assert.deepEqual(checkPlan(readPlan(state)).map((i) => i.title), [], starter.id);
  }
});

test('nothing is put over the opening where stairs come up from the floor below', () => {
  const flight = (x, y, rotation = 0) => ({ id: 'st', typeId: 'stairs', name: 'Stairs', x: x * 50, y: y * 50, width: 450, height: 150, rotation, direction: 'up' });
  let without = 0, laid = 0;
  for (const kind of ['living', 'bedroom', 'dining', 'office']) for (const [w, h] of [[18, 16], [22, 16]]) for (const stairs of [flight(0.4, 0.4), flight(w / 2 - 4.5, h / 2 - 1.5), flight(w - 6.4, h / 2 - 1.5, 90)]) {
    const upper = plan(w, h), floor = readPlan(upper).floors[0], furnish = (fromBelow, from, last) => furnishRoom(kind, floor.in3D.rooms[0], { ...floor, fromBelow }, library, from, last);
    const wrong = (made) => checkPlan(readPlan({ ...plan(w, h, [stairs]), walls: [], corners: [], floors: [{ id: 'a', name: '1st floor' }, { id: 'b', name: '2nd floor', plan: filled(upper, made.pieces) }] })).filter((i) => i.floorId === 'b').map((i) => i.title);
    const plain = furnish([]);
    if (wrong(plain).some((t) => /over the stairs/.test(t))) without++;
    let made = null;
    for (let i = 0; i < 3; i++) {
      made = furnish([stairs], made?.go, made?.pieces);
      if (!made) break;
      laid++;
      assert.deepEqual(wrong(made), [], `${kind} ${w} by ${h}, stairs at ${stairs.x}, ${stairs.y}, layout ${i + 1}`);
      // Rugs too, which the check says nothing about
      for (const rug of made.pieces.filter((p) => p.typeId === 'area-rug')) assert.ok(!pieceInBox(rug, furnitureBox({ ...stairs, x: stairs.x + 2, y: stairs.y + 2, width: 446, height: 146 }), 50), `${kind}: the rug`);
    }
  }
  assert.ok(without > 5 && laid > 24, `${without} would have been over it, and ${laid} were laid out`);
});
