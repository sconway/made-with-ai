// The ready-made plans have to be good ones: nothing wrong with them, by the
// plan check, and nothing standing in anything else.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { STARTERS, starterFacts, starterPlan } from '../../src/starterPlans.js';
import { checkPlan } from '../../src/planCheck.js';
import { readPlan } from '../../src/planDrawing.js';
import { furnitureFootprint, isRug, pointInPolygon } from '../../src/planGeometry.js';

const editor = readFileSync(new URL('../../src/floorPlanEditor.js', import.meta.url), 'utf8');
const library = new Function(`return ${editor.match(/const furnitureLibrary = (\[[\s\S]*?\n    \]);/)[1]}`)();

/** The upright boxes a piece covers. Everything is turned by quarters. */
const boxes = (f) => furnitureFootprint(f.typeId, f.width, f.height).map((r) => {
  const turned = f.rotation % 180 !== 0, turn = f.rotation * Math.PI / 180, x = f.x + f.width / 2 + r.x * Math.cos(turn) - r.y * Math.sin(turn), y = f.y + f.height / 2 + r.x * Math.sin(turn) + r.y * Math.cos(turn);
  const [w, h] = turned ? [r.height / 2, r.width / 2] : [r.width / 2, r.height / 2];
  return [x - w, y - h, x + w, y + h];
});

for (const starter of STARTERS) {
  test(`${starter.name}: every room is there and named, and nothing is wrong with it`, () => {
    const plan = starterPlan(starter, library), { floors, unit } = readPlan(plan);
    assert.deepEqual(checkPlan({ floors, unit }).map((i) => `${i.title}: ${i.detail}`), []);
    floors.forEach((floor, n) => {
      assert.deepEqual(floor.in3D.rooms.map((r) => r.name).sort(), starter.floors[n].rooms.map(([name]) => name).sort());
      const things = floor.furniture.filter((f) => !isRug(f.typeId));
      things.forEach((a, i) => {
        assert.equal(floor.in3D.rooms.filter((r) => pointInPolygon((a.x + a.width / 2) / 50, (a.y + a.height / 2) / 50, r.points)).length, 1, `${a.name} is in no room`);
        for (const b of things.slice(i + 1)) for (const p of boxes(a)) for (const q of boxes(b)) {
          assert.ok(!(p[0] < q[2] - 1 && q[0] < p[2] - 1 && p[1] < q[3] - 1 && q[1] < p[3] - 1), `${floor.name}: ${a.name} and ${b.name} overlap`);
        }
      });
      // Nothing upstairs stands where the stairs come up
      if (n) for (const s of floors[n - 1].furniture.filter((f) => f.typeId === 'stairs')) for (const p of boxes(s)) for (const f of things.filter((t) => t.direction !== 'down')) for (const q of boxes(f)) assert.ok(p[0] >= q[2] || q[0] >= p[2] || p[1] >= q[3] || q[1] >= p[3], `${f.name} is over the stairs`);
    });
    const area = floors.reduce((sum, f) => sum + f.in3D.rooms.reduce((s, r) => s + r.points.reduce((a, p, i) => { const q = r.points[(i + 1) % r.points.length]; return a + (p.x * q.y - q.x * p.y) / 2; }, 0), 0), 0);
    assert.ok(Math.abs(Math.abs(area) - starterFacts(starter).areaFt) < 1, 'the size it says is the size it is');
  });
}

test('starters say what they have', () => {
  assert.deepEqual(STARTERS.map((s) => { const f = starterFacts(s); return [s.id, f.bedrooms, f.bathrooms, f.floors, f.areaFt]; }), [
    ['studio', 0, 1, 1, 432], ['one-bedroom', 1, 1, 1, 660], ['two-bedroom', 2, 1, 1, 936], ['three-bedroom', 3, 2, 1, 1400], ['two-story', 4, 2, 2, 1560],
  ]);
  assert.equal(new Set(STARTERS.map((s) => s.id)).size, STARTERS.length);
});
