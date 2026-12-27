import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ROOM_STYLES, finishesFor, styleOf } from '../../src/homeStyles.js';
import { FLOORS, WALLS } from '../../src/room3d/finishes.js';
import { ROOM_KINDS } from '../../src/furnishRoom.js';

const box = (x, y, w, h) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
const at = (typeId, cx, cy) => ({ typeId, cx, cy, w: 2, h: 2, rotation: 0 });
const farmhouse = styleOf('farmhouse');

test('every style has a name, a prompt, and floors and walls that exist', () => {
  assert.equal(new Set(ROOM_STYLES.map((s) => s.id)).size, ROOM_STYLES.length);
  const kinds = [...ROOM_KINDS.map((k) => k.id), 'rest', 'wet'];
  for (const { id, label, desc, prompt, swatches, finishes } of ROOM_STYLES) {
    assert.ok(label && desc && prompt && swatches.length === 3, id);
    for (const kind of ['rest', 'bedroom', 'wet']) assert.ok(finishes[kind], `${id} ${kind}`);
    for (const [kind, [floor, wall]] of Object.entries(finishes)) {
      assert.ok(kinds.includes(kind), `${id} ${kind}`);
      assert.ok(FLOORS.some((f) => f.id === floor), `${id} ${floor}`);
      assert.ok(WALLS.some((w) => w.id === wall), `${id} ${wall}`);
    }
  }
});

test('the furniture that tells what a room is for is in the furniture list', () => {
  const ids = (file, from) => [...readFileSync(new URL(file, import.meta.url), 'utf8').match(from)[1].matchAll(/'([a-z-]+)'/g)].map((m) => m[1]);
  const signs = ids('../../src/homeStyles.js', /const SIGNS = \[([\s\S]*?)\n\];/).filter((id) => !ROOM_KINDS.some((k) => k.id === id));
  const listed = new Set(ids('../../src/floorPlanEditor.js', /const furnitureLibrary = \[([\s\S]*?)\n {4}\];/));
  assert.deepEqual(signs.filter((id) => !listed.has(id)), []);
});

test('each room gets what suits it: by its name, then its furniture, then its size', () => {
  const rooms = [
    { key: 'named', name: 'Bedroom', points: box(0, 0, 12, 12) },
    { key: 'full', name: '', points: box(20, 0, 12, 12) },
    { key: 'odd', name: 'Gym', points: box(40, 0, 12, 12) },
    { key: 'hall', name: 'Hall', points: box(60, 0, 4, 20) },
    { key: 'biggest', name: '', points: box(80, 0, 20, 20) },
  ];
  const furniture = [at('toilet', 6, 6), at('toilet', 26, 6)];
  assert.deepEqual(finishesFor(farmhouse, { rooms, furniture, walls: [] }), {
    named: { floor: 'oak', wall: 'sage' }, // whatever stands in it
    full: { floor: 'checker', wall: 'white' },
    odd: { floor: 'oak', wall: 'cream' },
    hall: { floor: 'oak', wall: 'cream' },
    biggest: { floor: 'oak', wall: 'cream' },
  });
});

test('a style this version doesn’t know counts as none', () => {
  assert.equal(styleOf('disco'), null);
  assert.equal(styleOf(undefined), null);
});
