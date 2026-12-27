import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { furnitureParts } from '../../src/room3d/furniture.js';
import { furnitureLabel, inferRoomName } from '../../src/room3d/scene.js';
import { furnitureFootprint } from '../../src/planGeometry.js';

const types = readdirSync(new URL('../../public/furniture/', import.meta.url)).filter((f) => f.endsWith('.svg')).map((f) => f.slice(0, -4));

test('every piece in the library has its own shape, standing on the floor inside its footprint', () => {
  const plain = JSON.stringify(furnitureParts('no-such-thing', 3, 2));
  assert.ok(types.length >= 30);
  for (const type of types) for (const [w, d] of [[3, 2], [7, 3], [1, 1]]) {
    const parts = furnitureParts(type, w, d);
    if (w === 3) assert.notEqual(JSON.stringify(parts), plain, `${type} is a plain box`);
    for (const p of parts) {
      assert.ok(p.z1 > p.z0 && p.z0 >= 0 && p.w > 0 && p.d > 0, `${type}: ${JSON.stringify(p)}`);
      // The desk's screen and a tap are a fixed size, so tiny pieces are only checked for height
      if (w === 1) continue;
      assert.ok(Math.abs(p.x) + p.w / 2 <= w / 2 + 0.01 && Math.abs(p.y) + p.d / 2 <= d / 2 + 0.01, `${type} ${w}x${d} sticks out: ${JSON.stringify(p)}`);
    }
  }
});

test('backs and headboards are at the top of the piece, as drawn on the plan', () => {
  for (const type of ['sofa', 'armchair', 'dining-chair', 'office-chair', 'queen-bed', 'king-bed', 'twin-bed', 'full-bed', 'loveseat', 'recliner', 'crib']) {
    const tallest = furnitureParts(type, 5, 5).reduce((a, b) => (b.z1 > a.z1 ? b : a));
    assert.ok(tallest.y < -1, `${type}: ${JSON.stringify(tallest)}`);
  }
});

test('every piece in the list has a drawing of its own shape, and a name for the image model', () => {
  const editor = readFileSync(new URL('../../src/floorPlanEditor.js', import.meta.url), 'utf8');
  const library = [...editor.matchAll(/\{ id: '([\w-]+)', name: '([^']+)', category: '(\w+)', width: ([\d.]+), height: ([\d.]+)/g)].map(([, id, name, category, w, h]) => ({ id, name, category, w: +w, h: +h }));
  assert.equal(library.length, 65);
  assert.equal(new Set(library.map((f) => f.id)).size, 65);
  assert.equal(new Set(library.map((f) => f.name)).size, 65);
  assert.deepEqual(library.map((f) => f.id).sort(), [...types].sort());
  for (const { id, w, h } of library) {
    assert.ok(furnitureLabel(id).length > 2);
    if (id === 'towel-holder') continue; // drawn thicker than it is, to be seen
    const [, vw, vh] = readFileSync(new URL(`../../public/furniture/${id}.svg`, import.meta.url), 'utf8').match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/);
    assert.ok(Math.abs(vw / vh - w / h) / (w / h) < 0.03, `${id} would be stretched: ${vw}x${vh} for ${w}x${h}`);
  }
});

test('ceiling lights hang clear of heads, and rugs lie flat', () => {
  for (const type of ['chandelier', 'ceiling-fan']) assert.ok(furnitureParts(type, 3, 3).every((p) => p.z0 > 6 && p.z1 < 8.5), type);
  for (const type of ['area-rug', 'round-rug']) assert.ok(furnitureParts(type, 6, 6).every((p) => p.z1 < 0.1), type);
});

test('an L-shaped piece leaves its inner corner free, at any size', () => {
  for (const [type, w, h] of [['sectional', 9, 7], ['corner-desk', 5, 5], ['sectional', 4, 4]]) {
    const covers = (x, y) => furnitureFootprint(type, w, h).some((r) => Math.abs(x - r.x) <= r.width / 2 && Math.abs(y - r.y) <= r.height / 2);
    assert.ok(covers(-w / 2 + 0.1, -h / 2 + 0.1) && covers(w / 2 - 0.1, -h / 2 + 0.1) && covers(-w / 2 + 0.1, h / 2 - 0.1), type);
    assert.ok(!covers(w / 2 - 0.1, h / 2 - 0.1), type);
  }
  assert.deepEqual(furnitureFootprint('sofa', 7, 3), [{ x: 0, y: 0, width: 7, height: 3 }]);
});

test('a room with only new pieces in it is still recognized', () => {
  const room = { points: [[0, 0], [20, 0], [20, 20], [0, 20]].map(([x, y]) => ({ x, y })) };
  const named = (typeId) => inferRoomName({ furniture: [{ typeId, cx: 10, cy: 10 }] }, room);
  assert.deepEqual(['walk-in-shower', 'kitchen-island', 'bunk-bed', 'dining-set', 'sectional', 'corner-desk', 'washer', 'area-rug'].map(named),
    ['Bathroom', 'Kitchen', 'Bedroom', 'Dining room', 'Living room', 'Office', 'Laundry room', '']);
});
