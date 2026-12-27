// A plan flipped or turned is the same home: same rooms, sizes, names and
// problems, with everything where a mirror or a quarter turn puts it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { turnPlan } from '../../src/planTurn.js';
import { STARTERS, starterPlan } from '../../src/starterPlans.js';
import { checkPlan } from '../../src/planCheck.js';
import { readPlan } from '../../src/planDrawing.js';
import { doorShape, furnitureFootprint } from '../../src/planGeometry.js';

const editor = readFileSync(new URL('../../src/floorPlanEditor.js', import.meta.url), 'utf8');
const library = new Function(`return ${editor.match(/const furnitureLibrary = (\[[\s\S]*?\n    \]);/)[1]}`)();
const rooms = (state) => readPlan(state).floors.map((f) => f.in3D.rooms.map((r) => `${r.name} ${Math.round(Math.abs(r.points.reduce((a, p, i) => { const q = r.points[(i + 1) % r.points.length]; return a + p.x * q.y - q.x * p.y; }, 0)) / 2)}`).sort());
/** Points in the plan for everything there is to see of a door: its leaves, and which way it opens. */
const doorSpots = (state) => state.walls.flatMap((w) => {
  const at = (id) => state.corners.find((c) => c.id === id), a = at(w.startId), b = at(w.endId), long = Math.hypot(b.x - a.x, b.y - a.y), u = { x: (b.x - a.x) / long, y: (b.y - a.y) / long };
  return w.openings.filter((o) => o.type === 'door').flatMap((o) => {
    const mid = { x: a.x + (b.x - a.x) * o.position, y: a.y + (b.y - a.y) * o.position }, s = o.swingInvert ? -1 : 1;
    return doorShape(o, o.width, 20, 50).lines.flat().map(([x, y]) => ({ x: mid.x + u.x * x - u.y * y * s, y: mid.y + u.y * x + u.x * y * s }));
  });
});
/** The outline of each piece of a plan's furniture. */
const pieceSpots = (state) => state.furniture.flatMap((f) => {
  const turn = f.rotation * Math.PI / 180, cx = f.x + f.width / 2, cy = f.y + f.height / 2, w = f.width / 2, h = f.height / 2;
  const parts = furnitureFootprint(f.typeId, f.width, f.height, 50), arm = parts[0].height;
  const outline = parts.length > 1 ? [[-w, -h], [w, -h], [w, arm - h], [arm - w, arm - h], [arm - w, h], [-w, h]] : [[-w, -h], [w, -h], [w, h], [-w, h]];
  return outline.map(([x, y]) => ({ x: cx + x * Math.cos(turn) - y * Math.sin(turn), y: cy + x * Math.sin(turn) + y * Math.cos(turn) }));
});
const sorted = (spots) => spots.map((p) => `${(Math.round(p.x * 10) / 10 + 0).toFixed(1)},${(Math.round(p.y * 10) / 10 + 0).toFixed(1)}`).sort();
const flipAbout = (state) => { const xs = state.corners.map((c) => c.x), sum = Math.min(...xs) + Math.max(...xs); return (p) => ({ x: sum - p.x, y: p.y }); };

for (const starter of STARTERS) test(`${starter.name}, flipped and turned, is the same home`, () => {
  const plan = starterPlan(starter, library), before = JSON.stringify(plan);
  for (const how of ['flip', 'turn']) {
    const out = turnPlan(plan, how);
    assert.deepEqual(rooms(out), rooms(plan));
    assert.deepEqual(checkPlan(readPlan(out)), []);
    let back = plan;
    for (let i = 0; i < (how === 'flip' ? 2 : 4); i++) back = turnPlan(back, how);
    assert.deepEqual(rooms(back), rooms(plan));
    assert.deepEqual(back.corners, plan.corners);
    assert.deepEqual(sorted(pieceSpots(back)), sorted(pieceSpots(plan)));
    assert.deepEqual(sorted(doorSpots(back)), sorted(doorSpots(plan)));
  }
  const flipped = turnPlan(plan, 'flip'), to = flipAbout(plan);
  assert.deepEqual(sorted(doorSpots(flipped)), sorted(doorSpots(plan).map(to)));
  assert.deepEqual(sorted(pieceSpots(flipped)), sorted(pieceSpots(plan).map(to)));
  assert.equal(JSON.stringify(plan), before);
});

const box = (more) => ({ corners: [[0, 0], [1000, 0], [1000, 600], [0, 600]].map(([x, y], i) => ({ id: `c${i}`, x, y })), walls: [0, 1, 2, 3].map((i) => ({ id: `w${i}`, startId: `c${i}`, endId: `c${(i + 1) % 4}`, openings: [] })), furniture: [], labels: [], unit: 'ft', wallThickness: 20, ...more });

test('every kind of door is a mirror image of itself, whichever way it opens', () => {
  for (const kind of [{}, { double: true }, { kind: 'sliding' }, { kind: 'pocket' }, { kind: 'bifold' }]) for (const swingRight of [true, false]) for (const swingInvert of [true, false]) for (let i = 0; i < 4; i++) {
    const plan = box({}); plan.walls[i].openings = [{ id: 'd', type: 'door', position: 0.3, width: 150, ...kind, swingRight, swingInvert }];
    assert.deepEqual(sorted(doorSpots(turnPlan(plan, 'flip'))), sorted(doorSpots(plan).map(flipAbout(plan))), JSON.stringify({ kind, swingRight, swingInvert, i }));
  }
});

test('L-shaped furniture has its corner on the other side, at any turn, and stairs go up the other way', () => {
  for (const rotation of [0, 30, 90, 180, 270]) {
    const plan = box({ furniture: [{ id: 'f', typeId: 'sectional', x: 100, y: 100, width: 450, height: 350, rotation }] });
    assert.deepEqual(sorted(pieceSpots(turnPlan(plan, 'flip'))), sorted(pieceSpots(plan).map(flipAbout(plan))));
  }
  const turnOf = (width, height, rotation) => turnPlan(box({ furniture: [{ id: 's', typeId: 'stairs', x: 100, y: 100, width, height, rotation }] }), 'flip').furniture[0].rotation;
  assert.deepEqual([turnOf(500, 150, 0), turnOf(500, 150, 90), turnOf(150, 500, 0), turnOf(150, 500, 90)], [180, 90, 0, 270]);
});

test('curves, labels, loose openings, images, imported lines, finishes and settings all come along', () => {
  const plan = box({
    labels: [{ id: 'l', x: 200, y: 100, text: 'Sunny' }], freeformOpenings: [{ id: 'o', type: 'door', start: { x: 100, y: 300 }, end: { x: 250, y: 300 }, swingInvert: false }, { id: 'v', type: 'window', start: { x: 300, y: 300 }, end: { x: 400, y: 300 } }],
    referenceImages: [{ id: 'i', dataUrl: 'old', x: 100, y: 50, width: 400, height: 200, originalWidth: 800, originalHeight: 400, opacity: 0.4, snapData: { enabled: true } }],
    importedElementsHTML: [{ id: 'a', type: 'line', html: '<line x1="0" y1="0" x2="5" y2="5"/>' }, { id: 'b', type: 'path', html: '<path d="M 0 0" transform="scale(2)" class="x"></path>' }],
    roomNames: { 'room-500-300': 'Den', 'room-200-100': 'Gone' }, roomFinishes: { 'room-500-300': { floor: 'oak' } }, ceiling: 9, materials: { waste: 0.1 },
  });
  plan.walls[0].control = { x: 300, y: -100 };
  const flipped = turnPlan(plan, 'flip', () => ({ dataUrl: 'new', id: 'n' })), turned = turnPlan(plan, 'turn', () => ({ dataUrl: 'new', id: 'n' }));
  assert.deepEqual(flipped.walls[0].control, { x: 700, y: -100 });
  assert.deepEqual(flipped.labels, [{ id: 'l', x: 800, y: 100, text: 'Sunny' }]);
  assert.deepEqual(flipped.freeformOpenings.map((o) => [o.start.x, o.end.x, o.swingInvert]), [[900, 750, true], [700, 600, undefined]]);
  assert.deepEqual(flipped.referenceImages, [{ id: 'n', dataUrl: 'new', x: 500, y: 50, width: 400, height: 200, originalWidth: 800, originalHeight: 400, opacity: 0.4 }]);
  assert.deepEqual(flipped.importedElementsHTML.map((e) => e.html), ['<line x1="0" y1="0" x2="5" y2="5" transform="matrix(-1 0 0 1 1000 0)"/>', '<path d="M 0 0" transform="matrix(-1 0 0 1 1000 0) scale(2)" class="x"></path>']);
  assert.deepEqual([flipped.roomNames['room-800-100'], Object.values(flipped.roomNames).sort(), Object.values(flipped.roomFinishes), flipped.ceiling, flipped.materials], ['Gone', ['Den', 'Gone'], [{ floor: 'oak' }], 9, { waste: 0.1 }]);
  const [image] = turned.referenceImages;
  assert.deepEqual([image.width, image.height, image.originalWidth, image.originalHeight], [200, 400, 400, 800]);
  assert.deepEqual(Object.keys(turned.roomFinishes).length, 1);
  assert.deepEqual(turnPlan({ corners: [], walls: [] }, 'flip'), { corners: [], walls: [] });
});

test('floors stay over each other, whatever size each is', () => {
  const small = { ...box({}), corners: [[600, 0], [1000, 0], [1000, 300], [600, 300]].map(([x, y], i) => ({ id: `c${i}`, x, y })) };
  const two = box({ floors: [{ id: 'a', name: '1' }, { id: 'b', name: '2', plan: small }] });
  assert.deepEqual(turnPlan(two, 'flip').floors[1].plan.corners.map((c) => [c.x, c.y]), [[400, 0], [0, 0], [0, 300], [400, 300]]);
  const turned = turnPlan(two, 'turn'), at = (p, i) => [p.corners[i].x, p.corners[i].y];
  assert.deepEqual(at(turned, 1), at(turned.floors[1].plan, 1)); // the corner they share
  assert.equal(turnPlan(two, 'flip').floors[0].plan, undefined);
});
