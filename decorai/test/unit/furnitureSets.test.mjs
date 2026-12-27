// The ready-made furniture sets: real pieces, laid out so nothing is in anything's way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FURNITURE_SETS, layOut, setPicture, setWords } from '../../src/furnitureSets.js';
import { boxOf } from '../../src/lineUp.js';
import { checkPlan } from '../../src/planCheck.js';
import { readPlan } from '../../src/planDrawing.js';

const source = readFileSync(new URL('../../src/floorPlanEditor.js', import.meta.url), 'utf8');
const library = new Function(`return [${source.match(/const furnitureLibrary = \[([\s\S]*?)\n {4}\];/)[1]}]`)();
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

test('every set is made of pieces in the list, has its own id, and belongs to a room in it', () => {
  const rooms = new Set(library.map((f) => f.category));
  assert.equal(new Set([...FURNITURE_SETS, ...library].map((s) => s.id)).size, FURNITURE_SETS.length + library.length);
  for (const set of FURNITURE_SETS) {
    assert.ok(rooms.has(set.category), set.id);
    assert.ok(set.pieces.length > 1, set.id);
    for (const p of layOut(set, library).pieces) assert.ok(p.template, set.id);
  }
});

test('a set is measured round all its pieces, turned ones too, from its own corner', () => {
  for (const set of FURNITURE_SETS) {
    const { width, height, pieces } = layOut(set, library), boxes = pieces.map(boxOf);
    near(Math.min(...boxes.map((b) => b.x[0])), 0); near(Math.max(...boxes.map((b) => b.x[1])), width);
    near(Math.min(...boxes.map((b) => b.y[0])), 0); near(Math.max(...boxes.map((b) => b.y[1])), height);
  }
  const { width, height, pieces } = layOut(library.find((f) => f.id === 'sofa'), library);
  assert.deepEqual([width, height, pieces.length, pieces[0].x, pieces[0].y, pieces[0].rotation], [7, 3, 1, 0, 0, 0]);
});

test('no piece of a set overlaps another in a way the plan check minds', () => {
  for (const set of FURNITURE_SETS) {
    const furniture = layOut(set, library).pieces.map((p, i) => ({ id: `f${i}`, typeId: p.template.id, name: p.template.name, x: p.x * 50, y: p.y * 50, width: p.width * 50, height: p.height * 50, rotation: p.rotation }));
    const issues = checkPlan(readPlan({ corners: [], walls: [], labels: [], furniture }));
    assert.deepEqual(issues.filter((i) => i.kind === 'overlap').map((i) => i.title), [], set.id);
  }
});

test('a set is found by what is in it, and its picture has every piece', () => {
  const set = FURNITURE_SETS.find((s) => s.id === 'set-round-4');
  assert.match(setWords(set, library), /Round Table.*dining.*Dining Chair/);
  assert.equal(setPicture(set, library, (id) => `/${id}.svg`).match(/<image /g).length, 5);
});
