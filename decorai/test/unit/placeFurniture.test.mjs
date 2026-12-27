// Where new furniture goes: in the room, to a wall or in the middle, clear of doors and the rest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FURNITURE_SETS, layOut } from '../../src/furnitureSets.js';
import { findPlace } from '../../src/placeFurniture.js';
import { checkPlan } from '../../src/planCheck.js';
import { readPlan } from '../../src/planDrawing.js';
import { STARTERS, starterPlan } from '../../src/starterPlans.js';

const source = readFileSync(new URL('../../src/floorPlanEditor.js', import.meta.url), 'utf8');
const library = new Function(`return [${source.match(/const furnitureLibrary = \[([\s\S]*?)\n {4}\];/)[1]}]`)();
const layoutOf = (id) => layOut([...library, ...FURNITURE_SETS].find((f) => f.id === id), library);
const T = 20; // walls this thick, so their faces are 10 in

/** A room from its corners in feet, counting its walls round from the first. */
const plan = (points, openings = {}, furniture = []) => ({
  unit: 'ft', wallThickness: T, labels: [], furniture,
  corners: points.map(([x, y], i) => ({ id: `c${i}`, x: x * 50, y: y * 50 })),
  walls: points.map((_, i) => ({ id: `w${i}`, startId: `c${i}`, endId: `c${(i + 1) % points.length}`, openings: openings[i] || [] })),
});
const box = (w, h) => [[0, 0], [w, 0], [w, h], [0, h]];
/** Add these one after another, each where it's put. */
function furnish(state, ids) {
  const now = { ...state, furniture: [...state.furniture] };
  const added = ids.map((id) => {
    const floor = readPlan(now).floors[0], layout = layoutOf(id), place = findPlace(layout, floor.in3D.rooms[0], floor);
    if (!place) return null;
    const pieces = layout.pieces.map((p, i) => ({ id: `${id}-${now.furniture.length}-${i}`, typeId: p.template.id, name: p.template.name, width: p.width * 50, height: p.height * 50, ...place[i] }));
    now.furniture.push(...pieces);
    return pieces;
  });
  return { added, state: now };
}
const middle = (f) => [f.x + f.width / 2, f.y + f.height / 2].map((v) => +(v / 50).toFixed(3));

test('a big piece has its back to the middle of a wall; a table or a rug is in the middle of the room', () => {
  const room = plan(box(20, 12));
  const [[sofa]] = furnish(room, ['sofa']).added;
  assert.ok([0, 180].includes(sofa.rotation));
  assert.deepEqual(middle(sofa), [10, sofa.rotation ? 12 - 0.2 - 1.5 : 0.2 + 1.5]);
  for (const id of ['dining-table', 'area-rug', 'chandelier', 'set-dining-4']) assert.deepEqual(middle(furnish(room, [id]).added[0][0]), [10, 6], id);
  // The long way along the long way
  assert.equal(furnish(plan(box(12, 20)), ['dining-table']).added[0][0].rotation % 180, 90);
});

test('what goes together goes together', () => {
  const { added: [[bed], [one], [two]] } = furnish(plan(box(14, 12)), ['queen-bed', 'nightstand', 'nightstand']);
  assert.deepEqual([one.rotation, two.rotation], [bed.rotation, bed.rotation]);
  for (const stand of [one, two]) assert.ok(Math.abs(Math.hypot(middle(stand)[0] - middle(bed)[0], middle(stand)[1] - middle(bed)[1]) - Math.hypot(3.75, 2.25)) < 0.01);
  assert.notDeepEqual(middle(one), middle(two));
  const { added: [[sofa], [table], [tv]] } = furnish(plan(box(18, 14)), ['sofa', 'coffee-table', 'tv-stand']);
  assert.equal(table.rotation, sofa.rotation);
  assert.equal(Math.abs(tv.rotation - sofa.rotation), 180);
  const { added: [[fridge], [stove]] } = furnish(plan(box(14, 12)), ['fridge', 'stove']);
  assert.equal(stove.rotation, fridge.rotation);
  assert.ok(Math.abs(Math.hypot(...middle(stove).map((v, i) => v - middle(fridge)[i])) - Math.hypot(2.75, 0.25)) < 0.01); // side by side
});

test('doors are kept clear, tall things stay off windows, and rooms can be at an angle', () => {
  const door = (position) => ({ id: `d${position}`, type: 'door', position, width: 150 }), window = { id: 'w', type: 'window', position: 0.5, width: 300 };
  const read = furnish(plan(box(12, 10), { 0: [door(0.5)], 2: [window] }), ['queen-bed', 'dresser', 'bookshelf']);
  assert.deepEqual(checkPlan(readPlan(read.state)).map((i) => i.title), []);
  const shelf = read.added[2][0];
  assert.ok(!(shelf.rotation === 180 && Math.abs(middle(shelf)[0] - 6) < 5), 'over the window');
  const turned = plan([[10, 0], [20, 10], [10, 20], [0, 10]]), [[sofa]] = furnish(turned, ['sofa']).added;
  assert.equal(sofa.rotation % 90, 45);
});

test('with no clear place there is none', () => {
  assert.equal(furnish(plan(box(5, 5)), ['king-bed']).added[0], null);
  assert.equal(furnish(plan(box(10, 10)), ['set-tv']).added[0], null);
});

test('in every room of the ready-made plans, nothing new is in a wall, a doorway or other furniture', () => {
  const kinds = (state) => checkPlan(readPlan(state)).filter((i) => ['wall', 'overlap', 'door'].includes(i.kind)).length;
  for (const starter of STARTERS) {
    const state = starterPlan(starter, library), was = kinds(state), floor = readPlan(state).floors.find((f) => f.main);
    for (const room of floor.in3D.rooms) for (const id of ['armchair', 'bookshelf', 'set-desk', 'round-table', 'nightstand', 'sink-bath']) {
      const layout = layoutOf(id), place = findPlace(layout, room, floor);
      if (!place) continue;
      const more = layout.pieces.map((p, i) => ({ id: `n${i}`, typeId: p.template.id, name: p.template.name, width: p.width * 50, height: p.height * 50, ...place[i] }));
      assert.ok(kinds({ ...state, furniture: [...state.furniture, ...more] }) <= was, `${id} in ${starter.id}, ${room.name}`);
    }
  }
});
