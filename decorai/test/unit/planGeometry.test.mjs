import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    CEILING_FT, DOOR_KINDS, ceilingHeight, openingHeights, parseHeight, clearSpot, doorKind, doorShape, holdOpenings, moveWithin, openingBetween, openingSpot, slideOpening, widenOpening, scaleByDoors, scaleImageTo, standardOpeningFeet,
  alongWall, bendOf, bendWall, boxesMeet, buildingSize, carryRoomFinishes, carryRoomNames, doorSwing, dropLostRoomNames, findRooms, findSolids, formatArea, formatLength, interiorPoint, joinWalls, nearestOnWall, openingOn, outerWalls, pieceInBox, planIn3D, roundCorner, wallPieces, roomTextSpot, stairsOver, stairsShape, wallEdges,
  parseLength, placeFreeOpenings, pointInPolygon, resizeWall, toFeet, wallPoints,
} from '../../src/planGeometry.js';

/** A plan from corner points and [from, to, extras] walls. */
function plan(points, pairs) {
  const corners = points.map(([x, y], i) => ({ id: `c${i}`, x, y, walls: [] }));
  const walls = pairs.map(([a, b, extra = {}], i) => {
    const w = { id: `w${i}`, start: corners[a], end: corners[b], openings: [], ...extra };
    corners[a].walls.push(w);
    corners[b].walls.push(w);
    return w;
  });
  return { corners, walls };
}
let n = 0;
const newId = (kind) => `${kind}-new-${n++}`;
const box = (x1, y1, x2, y2) => [[x1, y1], [x2, y1], [x2, y2], [x1, y2]];
const loop = (at = 0) => [[at, at + 1], [at + 1, at + 2], [at + 2, at + 3], [at + 3, at]];
const areas = (walls) => findRooms(walls).map((r) => Math.round(r.areaPx)).sort((a, b) => a - b);
/** Every wall knows its corners and every corner its walls. */
function assertLinked(p) {
  for (const w of p.walls) for (const c of [w.start, w.end]) {
    assert.ok(p.corners.includes(c), `${w.id} ends on a corner of the plan`);
    assert.ok(c.walls.includes(w), `${c.id} knows ${w.id}`);
  }
  for (const c of p.corners) for (const w of c.walls) assert.ok(p.walls.includes(w), `${c.id} only knows real walls`);
}

// ── Units ──

test('meters convert the value, not just the label', () => {
  assert.equal(formatArea(313.4, 'm'), '29.1 sq m');
  assert.equal(formatArea(313.4, 'ft'), '313 sq ft');
  assert.equal(formatLength(20, 'm'), '6.10m');
  assert.equal(formatLength(12.5, 'ft'), `12' 6"`);
  assert.equal(formatLength(11.999, 'ft'), `12'`);
  assert.equal(formatLength(-0.5, 'ft'), `-0' 6"`);
  assert.equal(formatLength(12 + 7.5 / 12, 'ft', 1), `12' 7.5"`);
});

test('typed lengths: feet and inches, decimals, meters; anything else is refused', () => {
  for (const s of ['12.5', "12' 6\"", '12’6”', '12 ft 6 in', '150"', "12'6"]) assert.equal(parseLength(s, 'ft'), 12.5, s);
  assert.equal(parseLength('3.81m', 'm'), toFeet(3.81, 'm'));
  assert.equal(parseLength('3,81', 'm'), toFeet(3.81, 'm'));
  assert.ok(Math.abs(parseLength('381 cm', 'm') - 12.5) < 1e-9);
  for (const s of ['', '0', '-4', 'abc', '12 13', null]) assert.equal(parseLength(s, 'ft'), null, String(s));
});

// ── Rooms ──

test('two equal rooms are two rooms', () => {
  const p = plan([[0, 0], [100, 0], [200, 0], [200, 100], [100, 100], [0, 100]], [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 0], [1, 4]]);
  assert.deepEqual(areas(p.walls), [10000, 10000]);
});

test('rooms are found in plans whose walls overlap or cross without being joined', () => {
  const next = plan([...box(0, 0, 200, 200), ...box(200, 0, 300, 100)], [...loop(), ...loop(4)]);
  assert.deepEqual(areas(next.walls), [10000, 40000]);
  const crossed = plan([...box(0, 0, 200, 100), [50, -30], [50, 130]], [...loop(), [4, 5]]);
  assert.deepEqual(areas(crossed.walls), [5000, 15000]);
});

test('an outline drawn around the rooms is not a room; a wall that leads nowhere changes nothing', () => {
  const p = plan([...box(0, 0, 2000, 1000), ...box(-4, -4, 2004, 1004)], [...loop(), ...loop(4)]);
  assert.deepEqual(areas(p.walls), [2000000]);
  const stub = plan([...box(0, 0, 200, 100), [100, 0], [100, 50]], [...loop(), [4, 5]]);
  assert.deepEqual(areas(stub.walls), [20000]);
  assert.equal(findRooms(stub.walls)[0].points.length, 4);
});

test('a curved wall counts toward the area', () => {
  const p = plan(box(0, 0, 200, 100), [[0, 1], [1, 2], [2, 3], [3, 0, { control: { x: -100, y: 50 } }]]);
  // A quadratic curve adds two thirds of the triangle to its control point.
  assert.ok(Math.abs(areas(p.walls)[0] - (20000 + (2 / 3) * 5000)) < 40);
  assert.equal(wallPoints(p.walls[3]).length, 17);
});

test('the interior point of an L-shaped room is inside it', () => {
  const l = [[0, 0], [300, 0], [300, 20], [20, 20], [20, 300], [0, 300]].map(([x, y]) => ({ x, y }));
  const at = interiorPoint(l);
  assert.ok(pointInPolygon(at.x, at.y, l));
});

// ── Room names ──

test('names follow their rooms when walls move, even far, and next to other named rooms', () => {
  const p = plan([[0, 0], [100, 0], [300, 0], [300, 100], [100, 100], [0, 100]], [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 0], [1, 4]]);
  const before = findRooms(p.walls);
  const small = before.find((r) => r.areaPx === 10000), big = before.find((r) => r.areaPx === 20000);
  p.corners[1].x = 250;
  p.corners[4].x = 250;
  const after = findRooms(p.walls);
  const names = carryRoomNames({ [small.key]: 'Hall', [big.key]: 'Kitchen' }, before, after);
  assert.deepEqual(after.map((r) => [Math.round(r.areaPx), names[r.key]]).sort((a, b) => a[0] - b[0]), [[5000, 'Kitchen'], [25000, 'Hall']]);
  assert.equal(Object.keys(names).length, 2);
});

test('a loaded plan matches names by where the room was; a removed room takes its name with it only on delete', () => {
  const rooms = findRooms(plan(box(0, 0, 200, 100), loop()).walls);
  assert.equal(carryRoomNames({ 'room-90-40': 'Den' }, [], rooms)[rooms[0].key], 'Den');
  assert.deepEqual(carryRoomNames({ 'room-900-40': 'Den' }, [], rooms), { 'room-900-40': 'Den' });
  const names = { [rooms[0].key]: 'Den' };
  const corners = (n) => [0, 1, 2, 3].slice(0, n).map((i) => ({ id: `c${i}` }));
  assert.deepEqual(dropLostRoomNames(names, rooms, corners(4)), names, 'a missing wall keeps the name');
  assert.deepEqual(dropLostRoomNames(names, rooms, corners(2)), {}, 'a deleted room does not');
});

test('a split room keeps its finish in both halves, and a finish never spreads to a neighbor', () => {
  const p = plan(box(0, 0, 200, 100), loop());
  const [whole] = findRooms(p.walls);
  const halves = findRooms(plan([[0, 0], [80, 0], [200, 0], [200, 100], [80, 100], [0, 100]].map((c) => c), [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 0], [1, 4]]).walls);
  // The new corners get new names, as they do in the editor
  const ids = { c0: 'c0', c1: 'n1', c2: 'c1', c3: 'c2', c4: 'n2', c5: 'c3' };
  const renamed = halves.map((r) => ({ ...r, cornerIds: r.cornerIds.map((id) => ids[id]) }));
  const oak = { floor: 'oak' };
  assert.deepEqual(renamed.map((r) => carryRoomFinishes({ [whole.key]: oak }, [whole], renamed)[r.key]), [oak, oak]);

  // Two rooms, one finished; the wall between them moves far into the finished one.
  const q = plan([[0, 0], [100, 0], [300, 0], [300, 100], [100, 100], [0, 100]], [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 0], [1, 4]]);
  const before = findRooms(q.walls), big = before.find((r) => r.areaPx === 20000);
  q.corners[1].x = 270;
  q.corners[4].x = 270;
  const after = findRooms(q.walls), finishes = carryRoomFinishes({ [big.key]: oak }, before, after);
  assert.deepEqual(after.map((r) => [Math.round(r.areaPx), finishes[r.key]]).sort((a, b) => a[0] - b[0]), [[3000, oak], [27000, undefined]]);
});

// ── Joining walls ──

test('a room drawn against a taller one shares its wall', () => {
  const p = plan([...box(0, 0, 200, 200), ...box(200, 0, 300, 100)], [...loop(), ...loop(4)]);
  joinWalls(p, p.walls.slice(4), newId);
  assertLinked(p);
  assert.equal(p.walls.length, 8);
  assert.equal(p.corners.length, 7);
  assert.deepEqual(areas(p.walls), [10000, 40000]);
  const pairs = p.walls.map((w) => [w.start.id, w.end.id].sort().join());
  assert.equal(new Set(pairs).size, pairs.length, 'no wall lies on another');
});

test('a room drawn over the middle of a longer wall splits it twice, and crossing walls join', () => {
  const p = plan([...box(0, 0, 200, 300), ...box(200, 100, 300, 200)], [...loop(), ...loop(4)]);
  joinWalls(p, p.walls.slice(4), newId);
  assertLinked(p);
  assert.equal(p.walls.length, 9);
  const x = plan([...box(0, 0, 200, 100), [50, -30], [50, 130]], [...loop(), [4, 5]]);
  joinWalls(x, x.walls.slice(4), newId);
  assertLinked(x);
  assert.equal(x.walls.length, 9);
  assert.equal(x.corners.length, 8);
});

test('joining keeps doors where they were, and never cuts through one', () => {
  const door = (position) => ({ openings: [{ id: 'd', type: 'door', position, width: 30 }] });
  const p = plan([...box(0, 0, 200, 200), ...box(200, 0, 300, 100)], [[0, 1], [1, 2, door(0.75)], [2, 3], [3, 0], ...loop(4)]);
  joinWalls(p, p.walls.slice(4), newId);
  const w = p.walls.find((o) => o.openings.length);
  assert.equal(p.walls.flatMap((o) => o.openings).length, 1);
  assert.equal(w.start.y + w.openings[0].position * (w.end.y - w.start.y), 150);
  const blocked = plan([...box(0, 0, 200, 200), [100, 100], [300, 100]], [[0, 1], [1, 2, door(0.5)], [2, 3], [3, 0], [4, 5]]);
  joinWalls(blocked, blocked.walls.slice(4), newId);
  assertLinked(blocked);
  assert.equal(blocked.walls.find((o) => o.id === 'w1').openings[0].position, 0.5);
});

// ── Exact lengths ──

test('typing a length moves the far side of the room and keeps it square', () => {
  const p = plan([[0, 0], [200, 0], [200, 100], [0, 100]], [[0, 1], [1, 2], [2, 3, { openings: [{ id: 'd', type: 'door', position: 0.75, width: 30 }] }], [3, 0]]);
  assert.equal(resizeWall(p.walls[0], 250), true);
  assert.deepEqual(p.corners.map((c) => [c.x, c.y]), [[0, 0], [250, 0], [250, 100], [0, 100]]);
  // The door on the wall opposite stays 50 from the side that didn't move.
  assert.equal(250 - p.walls[2].openings[0].position * 250, 50);
});

test('a length that would crush another wall or a door is refused, and nothing moves', () => {
  const p = plan([[0, 0], [100, 0], [300, 0], [300, 100], [100, 100], [0, 100]], [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 0], [1, 4]]);
  assert.equal(resizeWall(p.walls[0], 301), false);
  assert.equal(p.corners[1].x, 100);
  assert.equal(resizeWall(p.walls[0], 0), false);
  p.walls[1].openings.push({ id: 'd', type: 'door', position: 0.5, width: 60 });
  assert.equal(resizeWall(p.walls[0], 260), false);
  assert.equal(resizeWall(p.walls[0], 220), true);
});

// ── Doors and windows ──

test('a door swings from its open leaf to the other jamb, a quarter turn about the hinge', () => {
  for (const right of [false, true]) {
    const { hinge, leafEnd, arc } = doorSwing(150, right);
    const [, x1, y1, , rx, ry, , , sweep, x2, y2] = arc.split(' ').map(Number);
    assert.equal(hinge, right ? 75 : -75);
    assert.deepEqual([x1, y1], [hinge, leafEnd]);
    assert.deepEqual([x2, y2], [-hinge, 0]);
    assert.deepEqual([rx, ry], [150, 150]);
    // Swept the way that bulges away from the hinge: clockwise on screen from a left hinge.
    assert.equal(sweep, right ? 0 : 1);
  }
});

test('a double door has a leaf at each jamb, and their tips meet in the middle', () => {
  for (const right of [false, true]) {
    const { leaves, leafEnd, arc } = doorSwing(200, right, true);
    assert.deepEqual(leaves, [-100, 100]);
    assert.equal(leafEnd, -100);
    const n = arc.split(' ').map(Number);
    assert.deepEqual([n[1], n[2], n[9], n[10]], [-100, -100, 0, 0]); // the left one shuts
    assert.deepEqual([n[17], n[18]], [100, -100]); // the right one opens
  }
  assert.deepEqual(doorSwing(150, true).leaves, [75]);
});

test('each kind of door is drawn its own way, within its opening', () => {
  const shape = (kind, width = 150, more = {}) => doorShape({ ...(kind === 'double' ? { double: true } : { kind }), ...more }, width, 20, 50);
  assert.deepEqual(Object.keys(DOOR_KINDS).map((k) => shape(k).lines.length), [1, 2, 2, 1, 2, 0]);
  assert.equal(shape('bifold', 200).lines.length, 4); // a wide one folds to both sides
  assert.deepEqual(Object.keys(DOOR_KINDS).map((k) => shape(k).out > 0), [true, true, false, false, true, false]);
  assert.deepEqual(Object.keys(DOOR_KINDS).map((k) => shape(k).sides), [true, false, false, true, true, false]);
  assert.deepEqual([shape('pocket').slot, shape('pocket', 150, { swingRight: true }).slot], [[-225, -75], [75, 225]]);
  for (const kind of ['sliding', 'bifold']) for (const [x, y] of shape(kind, 200).lines.flat()) { assert.ok(Math.abs(x) <= 100); assert.ok(y > -80 && y < 10); }
  for (const { usual: [feet], from, to } of Object.values(DOOR_KINDS)) assert.ok(feet >= from && feet <= to);
  // The two halves of a fold are each half the leaf
  for (const [p, q] of shape('bifold').lines) assert.ok(Math.abs(Math.hypot(q[0] - p[0], q[1] - p[1]) - 75) < 1e-9);
  assert.deepEqual([{}, { double: true }, { kind: 'pocket' }, { kind: 'toString' }].map(doorKind), ['swing', 'double', 'pocket', 'swing']);
});

test('a free-standing double door drawn on a wall keeps its leaves, opening the side it was drawn to', () => {
  const walls = [wall3d(0, 0, 20, 0)], door = (x0, x1, out) => ({ type: 'door', double: true, out, start: { x: x0, y: 0 }, end: { x: x1, y: 0 } });
  const placed = (...d) => placeFreeOpenings(walls, [door(...d)], 0.375)[0].openings[0];
  assert.deepEqual([placed(5, 10, false).double, placed(5, 10, false).out, placed(5, 10, true).out], [true, false, true]);
  assert.deepEqual([placed(10, 5, false).out, placed(10, 5, true).out], [true, false]); // the wall runs the other way
});

const wall3d = (ax, ay, bx, by, openings = []) => ({ a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness: 0.375, openings });
const free = (type, ax, ay, bx, by) => ({ type, start: { x: ax, y: ay }, end: { x: bx, y: by } });

test('a free-standing door on a wall becomes an opening in it, whichever way it was drawn', () => {
  const walls = [wall3d(0, 0, 10, 0), wall3d(10, 0, 10, 10)];
  for (const door of [free('door', 2, 0.1, 5, 0.1), free('door', 5, 0.1, 2, 0.1)]) {
    const out = placeFreeOpenings(walls, [door], 0.375);
    assert.equal(out.length, 2);
    assert.deepEqual(out[0].openings, [{ type: 'door', position: 0.35, width: 3 }]);
    assert.deepEqual(out[1].openings, []);
  }
  assert.deepEqual(walls[0].openings, [], 'the plan itself is left alone');
});

test('a free-standing window off any wall, or in the gap between two, brings its own piece of wall', () => {
  const alone = placeFreeOpenings([wall3d(0, 0, 10, 0)], [free('window', 2, 5, 6, 5)], 0.4);
  assert.deepEqual(alone[1], { a: { x: 2, y: 5 }, b: { x: 6, y: 5 }, thickness: 0.4, openings: [{ type: 'window', position: 0.5, width: 4 }] });
  const gap = placeFreeOpenings([wall3d(0, 0, 4, 0), wall3d(7, 0, 12, 0)], [free('door', 4, 0, 7, 0)], 0.4);
  assert.equal(gap.length, 3);
  assert.deepEqual(gap.map((w) => w.openings.length), [0, 0, 1]);
  assert.deepEqual([gap[2].a.x, gap[2].b.x], [4, 7]);
  // Across a wall rather than along it: not a hole in that wall.
  assert.deepEqual(placeFreeOpenings([wall3d(0, 0, 10, 0)], [free('door', 5, -2, 5, 2)], 0.4).map((w) => w.openings.length), [0, 1]);
});

test('a door goes where it is asked for, and moves or narrows only to fit', () => {
  const wall = { from: 0.2, to: 19.8, taken: [], width: 3 };
  assert.deepEqual(openingSpot({ ...wall, at: 10 }), { center: 10, width: 3 });
  assert.deepEqual(openingSpot({ ...wall, at: 0 }), { center: 1.7, width: 3 });
  assert.deepEqual(openingSpot({ ...wall, at: 20 }), { center: 18.3, width: 3 });
  const taken = [{ from: 8, to: 12 }];
  assert.deepEqual(openingSpot({ ...wall, taken, at: 7.5 }), { center: 6.5, width: 3 });
  assert.deepEqual(openingSpot({ ...wall, taken, at: 12.1 }), { center: 13.5, width: 3 });
  assert.equal(openingSpot({ ...wall, taken, at: 10 }), null, 'on top of another');
  // Between two others: narrower down to two thirds, then not at all
  const between = (gap) => openingSpot({ ...wall, taken: [{ from: 1, to: 5 }, { from: 5 + gap, to: 15 }], at: 5.5 });
  assert.deepEqual(between(2.5), { center: 6.25, width: 2.5 });
  assert.equal(between(1.9), null);
  assert.equal(openingSpot({ from: 0.2, to: 1.5, taken: [], at: 1, width: 3 }), null, 'a wall too short');
  // A door already against the corner leaves nothing to squeeze into
  assert.equal(openingSpot({ ...wall, taken: [{ from: 0.2, to: 3.2 }], at: 0 }), null);
});

test('standard doors and windows are round sizes in both units', () => {
  assert.deepEqual(['door', 'window', 'garage'].map((t) => standardOpeningFeet(t, 'ft')), [3, 4, 9]);
  assert.deepEqual(Object.keys(DOOR_KINDS).map((k) => standardOpeningFeet('door', 'ft', k)), [3, 5, 6, 2.5, 4, 4]);
  assert.deepEqual(['door', 'window', 'garage'].map((t) => +(standardOpeningFeet(t, 'm') * 0.3048).toFixed(6)), [0.9, 1.2, 2.4]);
});

test('an image is resized so the marked length is right, and its first end stays put', () => {
  const image = { x: 100, y: 50, width: 800, height: 600 };
  const from = { x: 200, y: 150 }, to = { x: 500, y: 550 }; // 500 long
  const sized = scaleImageTo(image, from, to, 1250);
  assert.deepEqual(sized, { x: -50, y: -100, width: 2000, height: 1500 });
  // The same spots of the picture, before and after
  const spot = (p) => ({ x: sized.x + (p.x - image.x) / image.width * sized.width, y: sized.y + (p.y - image.y) / image.height * sized.height });
  assert.deepEqual(spot(from), from);
  assert.equal(Math.hypot(spot(to).x - from.x, spot(to).y - from.y), 1250);
});

test('copied walls land clear of the plan, as near as they can', () => {
  const box = { x1: 0, y1: 0, x2: 10, y2: 8 }, spot = (...taken) => clearSpot(box, taken, 2, 0.25);
  assert.deepEqual(spot(), { x: 0, y: 0 }, 'an empty plan: right where they were');
  assert.deepEqual(spot(box), { x: 12, y: 0 });
  assert.deepEqual(spot(box, { x1: 12, y1: 0, x2: 20, y2: 8 }), { x: 0, y: 10 });
  assert.deepEqual(spot(box, { x1: 5, y1: 0, x2: 20, y2: 20 }), { x: -12, y: 0 });
  assert.deepEqual(spot({ x1: -30, y1: -30, x2: 40, y2: 40 }), { x: 42, y: 0 }, 'surrounded: past everything');
  assert.deepEqual(clearSpot({ x1: 0, y1: 0, x2: 10.1, y2: 8 }, [box], 2, 0.25), { x: 12.25, y: 0 }, 'in whole steps');
});

test('the outside walls are those with a room on one side only', () => {
  // Two rooms side by side, a wall that leads nowhere, and a round bay on the left
  const { walls } = plan([[0, 0], [500, 0], [1000, 0], [1000, 500], [500, 500], [0, 500], [700, 200]], [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 0, { control: { x: -200, y: 250 } }], [1, 4], [2, 6]]);
  assert.deepEqual(outerWalls(walls, findRooms(walls)).map((w) => w.id), ['w0', 'w1', 'w2', 'w3', 'w4', 'w5']);
  assert.deepEqual(outerWalls(walls, []), []);
});

test('doors say how much bigger a plan should be, when they agree and it isn’t right already', () => {
  assert.equal(scaleByDoors([1.1, 1.1, 1.1]), 2.5);
  assert.equal(scaleByDoors([11, 11]), 0.25);
  assert.equal(scaleByDoors([1, 1.1, null, 1.2, 4]), 2.75 / 1.15); // two leaves don't count, and one odd one doesn't matter much
  assert.equal(scaleByDoors([2.4, 2.7, 3]), null); // right already
  assert.equal(scaleByDoors([1]), null);
  assert.equal(scaleByDoors([1, 2]), null);
  assert.equal(scaleByDoors([1, 1, 3, 3]), null);
  assert.equal(scaleByDoors([]), null);
});

test('doors and windows have usual heights, or what is set, always under the ceiling', () => {
  assert.deepEqual(openingHeights({ type: 'window' }), { height: 4, sill: 3 });
  assert.deepEqual(openingHeights({ type: 'garage' }), { height: 7, sill: 0 });
  assert.equal(openingHeights({ type: 'door' }).height * 12, 80);
  assert.deepEqual(openingHeights({ type: 'door', height: 8, sill: 2 }), { height: 8, sill: 0 }); // doors start at the floor
  assert.deepEqual(openingHeights({ type: 'window', height: 8.5, sill: 0 }), { height: 8.5, sill: 0 });
  for (const [height, sill] of [[20, 3], [4, 20], [0, -1], [undefined, 7]]) { const h = openingHeights({ type: 'window', height, sill }); assert.ok(h.sill >= 0 && h.height >= 0.5 && h.sill + h.height <= CEILING_FT, JSON.stringify(h)); }
});

test('heights are read as they are written, in inches or centimeters when too big for feet or meters', () => {
  const inches = (text) => Math.round(parseHeight(text, 'ft') * 12 * 100) / 100, cm = (text) => Math.round(parseHeight(text, 'm') * 30.48 * 100) / 100;
  assert.deepEqual(['6\' 8"', '80', '80"', '7', '6.5', '0', "0'"].map(inches), [80, 80, 80, 84, 78, 0, 0]);
  assert.deepEqual(['2.1', '210', '210cm', '2,03', '0'].map(cm), [210, 210, 210, 203, 0]);
  assert.deepEqual(['', 'tall', '-3'].map((t) => parseHeight(t, 'ft')), [null, null, null]);
});

test('a ceiling is what is set, within reason, and what is under it fits', () => {
  assert.deepEqual([undefined, null, 0, NaN, 9, 2, 50].map((v) => ceilingHeight(v)), [8.5, 8.5, 8.5, 8.5, 9, 6, 20]);
  assert.deepEqual(openingHeights({ type: 'window', height: 10, sill: 1 }, 12), { height: 10, sill: 1 });
  assert.deepEqual(openingHeights({ type: 'door' }, 6), { height: 6, sill: 0 });
  assert.equal(parseHeight('14', 'ft', 30), 14);
  assert.equal(parseHeight('96', 'ft', 30), 8);
});

test('the building’s whole width and depth are given when no one wall already says them', () => {
  const plan = (points) => { const c = points.map(([x, y]) => ({ x, y })); return c.map((start, i) => ({ id: `w${i}`, start, end: c[(i + 1) % c.length], openings: [] })); };
  const size = (walls) => buildingSize(walls, findRooms(walls));
  assert.equal(buildingSize([], []), null);
  assert.equal(buildingSize(plan([[0, 0], [500, 0]]), []), null);
  const box = [[100, 100], [600, 100], [600, 400], [100, 400]];
  assert.deepEqual(size(plan(box)), { left: 100, right: 600, top: 100, bottom: 400, across: false, down: false });
  // An L: its long sides say both. A step in each side: nothing does
  const l = size(plan([[0, 0], [800, 0], [800, 300], [400, 300], [400, 700], [0, 700]]));
  assert.deepEqual([l.across, l.down], [false, false]);
  assert.deepEqual(size(plan([[0, 0], [400, 0], [400, 200], [800, 200], [800, 700], [300, 700], [300, 500], [0, 500]])), { left: 0, right: 800, top: 0, bottom: 700, across: true, down: true });
  // A side that bows out reaches past its ends
  const bowed = plan(box); bowed[1].control = { x: 800, y: 250 };
  const b = size(bowed);
  assert.equal(b.right, 700);
  assert.deepEqual([b.across, b.down], [true, false]);
});

test('a room’s text goes as near its middle as it is clear of walls, doors and furniture', () => {
  const ring = (points, id = 'w') => { const c = points.map(([x, y]) => ({ x, y })); return c.map((start, i) => ({ id: `${id}${i}`, start, end: c[(i + 1) % c.length], openings: [], thickness: 20 })); };
  const box = (left, top, right, bottom) => ({ left, top, right, bottom });
  const place = (walls, things = [], doors = [], w = 100, h = 40) => {
    const rooms = findRooms(walls), room = rooms.reduce((a, b) => (b.areaPx > a.areaPx ? b : a));
    const at = roomTextSpot(room, { rooms, edges: wallEdges(walls), things: [...things, ...doors], doors }, w, h);
    return { ...at, box: box(at.x - w / 2, at.y - h / 2, at.x + w / 2, at.y + h / 2) };
  };
  const square = ring([[0, 0], [600, 0], [600, 400], [0, 400]]);
  assert.deepEqual([place(square).x, place(square).y, place(square).clear], [300, 200, true]);
  // A table in the middle: just past it, the short way
  const table = box(200, 150, 400, 250), past = place(square, [table]);
  assert.ok(past.clear && !boxesMeet(past.box, table) && past.box.top >= 10 && past.box.bottom <= 390, JSON.stringify(past));
  assert.ok(Math.hypot(past.x - 300, past.y - 200) < 100);
  // Furniture everywhere: over that, but not over the door
  const carpet = box(0, 0, 600, 400), swing = box(240, 100, 360, 300), over = place(square, [carpet], [swing]);
  assert.equal(over.clear, false);
  assert.ok(!boxesMeet(over.box, swing));
  // No space at all: the middle
  assert.deepEqual([place(square, [], [carpet]).x, place(square, [], [carpet]).y], [300, 200]);
  assert.deepEqual([place(square, [], [], 900).x, place(square, [], [], 900).clear], [300, false]);
  // Not over a wall standing in the room, nor in a room within it
  const stub = [...square, { id: 's', start: { x: 300, y: 100 }, end: { x: 300, y: 300 }, openings: [], thickness: 20 }];
  assert.ok(Math.abs(place(stub).x - 300) >= 60 || Math.abs(place(stub).y - 200) >= 120);
  const inner = place([...square, ...ring([[200, 100], [420, 100], [420, 300], [200, 300]], 'i')]);
  assert.ok(inner.clear && !boxesMeet(inner.box, box(190, 90, 430, 310)), JSON.stringify(inner));
});

test('stairs have a step about every 11 inches along their longer side, and say which way they go', () => {
  const flat = stairsShape(500, 150, 50, { direction: 'up' }), tall = stairsShape(150, 500, 50, { direction: 'down', rotation: 90 });
  assert.equal(flat.steps.length, 9); // ten treads
  assert.ok(flat.steps.every((s, i) => s.x1 === s.x2 && Math.abs(s.x1 - 50 * (i + 1)) < 1e-9 && s.y2 === 150));
  assert.ok(tall.steps.every((s) => s.y1 === s.y2 && s.x2 === 150));
  assert.deepEqual([flat.label.text, tall.label.text, stairsShape(500, 150, 50).label.text], ['UP', 'DN', 'UP']);
  // At the tail: the arrow goes right on one, and up the page on the other
  assert.ok(flat.label.x < 100 && flat.label.y === 75 && tall.label.y > 400 && tall.label.x === 75);
  assert.match(flat.arrow, /^M 100 75 L 400 75/);
  assert.match(tall.arrow, /^M 75 400 L 75 100/);
  // The space behind the word is round its middle, and both are turned back about it
  for (const { back, label } of [flat, tall]) assert.ok(Math.abs(back.x + back.width / 2 - label.x) < 1e-9 && Math.abs(back.y + back.height / 2 - label.y) < 1e-9);
  assert.equal(tall.level, `rotate(-90 75 ${tall.label.y})`);
});

test('a box picks up furniture by where it is once turned, not where it was before', () => {
  const box = (left, top, right, bottom) => ({ left, top, right, bottom }), sofa = (rotation) => ({ typeId: 'sofa', x: 0, y: 100, width: 300, height: 100, rotation });
  // Lying from 0 to 300 across and 100 to 200 down, or stood up from 100 to 200 across and 0 to 300 down
  const end = box(-10, 140, 40, 160), top = box(140, -10, 160, 40);
  assert.deepEqual([pieceInBox(sofa(0), end, 50), pieceInBox(sofa(0), top, 50)], [true, false]);
  for (const turn of [90, 270, -90]) assert.deepEqual([pieceInBox(sofa(turn), end, 50), pieceInBox(sofa(turn), top, 50)], [false, true], turn);
  // At 45 degrees its corners are cut off: a box in the corner of the space it takes up misses it
  assert.equal(pieceInBox(sofa(45), box(10, 230, 60, 290), 50), false);
  assert.equal(pieceInBox(sofa(45), box(10, 10, 100, 100), 50), true);
  // A box well inside it, or all round it
  for (const turn of [0, 30, 90]) for (const b of [box(145, 145, 155, 155), box(-500, -500, 900, 900)]) assert.equal(pieceInBox(sofa(turn), b, 50), true);
  // The open corner of an L-shaped sofa isn't the sofa, whichever way that corner is
  const corner = (rotation) => ({ typeId: 'sectional', x: 0, y: 0, width: 400, height: 400, rotation });
  assert.deepEqual([0, 180].map((turn) => pieceInBox(corner(turn), box(300, 300, 390, 390), 50)), [false, true]);
  assert.deepEqual([0, 180].map((turn) => pieceInBox(corner(turn), box(10, 10, 100, 100), 50)), [true, false]);
});

test('stairs drawn over a flight from below are its top, going back down it', () => {
  const flight = (more) => ({ typeId: 'stairs', x: 100, y: 100, width: 300, height: 150, rotation: 0, direction: 'up', ...more }), drawn = (x, y, width, height) => ({ typeId: 'stairs', x, y, width, height });
  const over = (at, below = [flight()], here = []) => stairsOver(at, below, here);
  // About the same: right on it, the other way round
  assert.deepEqual(over(drawn(110, 90, 290, 150)), { direction: 'down', x: 100, y: 100, width: 300, height: 150, rotation: 180 });
  assert.equal(over(drawn(100, 100, 300, 150), [flight({ rotation: 270 })]), null, 'stood on end it is somewhere else, and only partly under these');
  assert.deepEqual(over(drawn(175, 25, 150, 300), [flight({ rotation: 270 })]), { direction: 'down', x: 100, y: 100, width: 300, height: 150, rotation: 90 });
  // Much smaller: the size it was drawn, with the arrow back down the flight
  assert.deepEqual(over(drawn(100, 100, 120, 100)), { direction: 'down', rotation: 180 });
  assert.deepEqual(over(drawn(100, 100, 120, 100), [flight({ rotation: 180 })]), { direction: 'down', rotation: 0 });
  assert.deepEqual(over(drawn(200, 30, 100, 110), [flight({ rotation: 90 })]), { direction: 'down', rotation: 0 }); // that one goes down the page, so these go up it
  assert.deepEqual(over(drawn(200, 30, 100, 110), [flight({ rotation: 270 })]), { direction: 'down', rotation: 180 });
  // Beside it, over stairs that go down themselves, over something else, or with its top there already
  assert.equal(over(drawn(380, 100, 300, 150)), null);
  assert.equal(over(drawn(100, 100, 300, 150), [flight({ direction: 'down' })]), null);
  assert.equal(over(drawn(100, 100, 300, 150), [{ ...flight(), typeId: 'sofa' }]), null);
  assert.equal(over(drawn(100, 100, 300, 150), [flight()], [flight({ direction: 'down' })]), null);
  // Two side by side: the one it's mostly over
  assert.equal(over(drawn(100, 240, 300, 160), [flight(), flight({ y: 250 })]).y, 250);
});

test('a wall is measured along its line, around the curve if it has one', () => {
  const at = (x, y) => ({ x, y }), straight = alongWall({ start: at(0, 0), end: at(300, 400) });
  assert.equal(straight.long, 500);
  assert.deepEqual(straight.at(0.5), { x: 150, y: 200, dx: 0.6, dy: 0.8 });
  // A bend whose exact length is known
  const bend = alongWall({ start: at(0, 0), end: at(1000, 0), control: at(500, 500) });
  assert.ok(Math.abs(bend.long - 500 * (Math.SQRT2 + Math.asinh(1))) < 0.2, `${bend.long}`);
  const top = bend.at(0.5);
  assert.ok(Math.abs(top.x - 500) < 0.01 && Math.abs(top.y - 250) < 0.01 && Math.abs(top.dx - 1) < 0.01);
  assert.deepEqual([bend.at(0), bend.at(1)].map(({ x, y }) => [Math.round(x), Math.round(y)]), [[0, 0], [1000, 0]]);
  assert.equal(alongWall({ start: at(5, 5), end: at(5, 5) }).long, 0);
  assert.equal(alongWall({ start: at(5, 5), end: at(5, 5) }).at(0.5).x, 5);
});

// A bowed wall, bending as far as a bay does
const bow = (openings = []) => ({ id: 'bow', start: { id: 'a', x: 0, y: 0 }, end: { id: 'b', x: 1000, y: 0 }, control: { x: 500, y: 600 }, openings });
const apart = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);

test('a door on a curved wall is flat and its own width, with both ends on the curve', () => {
  const wall = bow(), { long } = alongWall(wall);
  for (const position of [0.15, 0.4, 0.5, 0.77]) for (const width of [50, 150, 300]) {
    const o = openingOn(wall, { position, width });
    assert.ok(Math.abs(apart(o.a, o.b) - width) < 0.1 && Math.abs(o.width - width) < 0.1, `${position} ${width}: ${o.width}`);
    for (const end of [o.a, o.b]) assert.ok(nearestOnWall(wall, end).away < 0.01);
    assert.ok(o.to - o.from >= width - 0.1 && o.from >= 0 && o.to <= long);
    assert.ok(Math.abs(Math.hypot(o.dx, o.dy) - 1) < 1e-6);
  }
  // Kept within the wall, and never wider than it reaches
  assert.ok(Math.abs(openingOn(wall, { position: 0, width: 150 }).from) < 1e-6);
  const most = openingOn(wall, { position: 0.2, width: 5000 });
  assert.deepEqual([Math.round(most.a.x), Math.round(most.b.x), Math.round(most.width)], [0, 1000, 1000]);
  // On a straight wall it's as ever
  const { a, b, dx, dy } = openingOn({ start: { x: 0, y: 0 }, end: { x: 0, y: 400 } }, { position: 0.25, width: 50 });
  assert.deepEqual([a, b, dx, dy], [{ x: 0, y: 75 }, { x: 0, y: 125 }, 0, 1]);
});

test('a curved wall in pieces: end to end, and one for each door and window', () => {
  const wall = bow([{ id: 'w', type: 'window', position: 0.7, width: 200 }, { id: 'd', type: 'door', position: 0.3, width: 150 }]), pieces = wallPieces(wall);
  pieces.slice(1).forEach((p, i) => assert.deepEqual(p.a, pieces[i].b));
  assert.deepEqual([pieces[0].a, pieces.at(-1).b], [{ x: 0, y: 0 }, { x: 1000, y: 0 }]);
  const held = pieces.filter((p) => p.openings.length);
  assert.deepEqual(held.map((p) => [p.openings[0].id, p.openings[0].position, Math.round(apart(p.a, p.b))]), [['d', 0.5, 150], ['w', 0.5, 200]]);
  assert.ok(pieces.every((p) => apart(p.a, p.b) > 5), 'no slivers');
  assert.deepEqual(wallPoints(wall), [pieces[0].a, ...pieces.map((p) => p.b)]);
  // At its very end, all the way across, and two on top of each other
  for (const openings of [[{ position: 0, width: 150 }], [{ position: 1, width: 150 }], [{ position: 0.5, width: 1000 }], [{ position: 0.5, width: 150 }, { position: 0.52, width: 150 }]]) {
    const some = wallPieces(bow(openings));
    some.slice(1).forEach((p, i) => assert.deepEqual(p.a, some[i].b));
    assert.equal(some.flatMap((p) => p.openings).length, openings.length);
    assert.ok(some.flatMap((p) => p.openings).every((o) => o.position >= 0 && o.position <= 1));
    assert.ok(apart(some[0].a, { x: 0, y: 0 }) < 0.01 && apart(some.at(-1).b, { x: 1000, y: 0 }) < 0.01);
  }
});

test('a window on a curved wall reaches 3D in a piece of wall its own size, and the room follows it', () => {
  const p = plan(box(0, 0, 1000, 500), [[0, 1], [1, 2, { control: { x: 1300, y: 250 }, openings: [{ id: 'w', type: 'window', position: 0.5, width: 200 }] }], [2, 3], [3, 0]]);
  const made = planIn3D({ walls: p.walls, furniture: [], labels: [], freeformOpenings: [], roomNames: {}, roomFinishes: {} }, { perFoot: 50, unit: 'ft', thickness: 25 });
  const at = made.walls.findIndex((w) => w.openings.length), wall = made.walls[at];
  assert.deepEqual([wall.openings.length, wall.openings[0].type, wall.openings[0].position], [1, 'window', 0.5]);
  assert.ok(Math.abs(wall.openings[0].width - 4) < 0.01 && Math.abs(apart(wall.a, wall.b) - 4) < 0.01);
  assert.deepEqual([made.walls[at - 1].stopsAtB, made.walls[at + 1].stopsAtA, wall.stopsAtA], [true, true, undefined]);
  assert.equal(made.rooms.length, 1);
  for (const end of [wall.a, wall.b]) assert.ok(made.rooms[0].points.some((q) => apart(q, end) < 0.05));
});

/** A 20 by 10 ft room, its walls going around or not, and its top right corner rounded: 5 ft along the top, 4 down the side. */
function rounded(top, side, { turn = [], thick = [] } = {}) {
  const walls = [[0, 1], [1, 2], [2, 3], [3, 0]].map((pair, i) => [...(turn.includes(i) ? [...pair].reverse() : pair), { openings: [top, side][i] || [], ...(thick[i] ? { thickness: thick[i] } : {}) }]);
  const p = plan(box(0, 0, 1000, 500), walls), [a, b] = p.walls;
  const where = (w) => w.openings.map((o) => ({ id: o.id, ...openingOn(w, o), out: o.swingInvert ? 1 : -1, right: !!o.swingRight }));
  const before = [...where(a), ...where(b)];
  const made = roundCorner(p, p.corners[1], [a, { x: 750, y: 0 }], [b, { x: 1000, y: 200 }], newId, (w) => w.thickness || 20);
  return { p, a, b, made, before, after: p.walls.flatMap(where) };
}
/** The hinge's place and the way the door opens, wherever its wall starts. */
const hung = ({ a, b, dx, dy, out, right }) => ({ hinge: right ? b : a, way: { x: -dy * out, y: dx * out } });

test('rounding a corner: the walls stay, cut short, and a curve as thick joins them', () => {
  const { p, a, b, made } = rounded([], [], { thick: [30, 30] });
  assertLinked(p);
  assert.deepEqual([p.walls.length, p.corners.length, a.id, b.id], [5, 5, 'w0', 'w1']);
  assert.deepEqual([made.curve.thickness, a.thickness, b.thickness], [30, 30, 30]);
  assert.deepEqual([made.curve.start.x, made.curve.end.y, made.curve.control], [750, 200, { x: 1000, y: 0 }]);
  assert.equal(findRooms(p.walls).length, 1);
  assert.equal(rounded([], [], { thick: [0, 30] }).made.curve.thickness, 30); // the thicker
  assert.equal(rounded([], []).made.curve.thickness, undefined); // the plan's own
});

test('rounding a corner keeps its doors and windows: in place on what is left, around the curve if they were past it', () => {
  for (const turn of [[], [0], [1], [0, 1]]) {
    const flip = (i, position) => (turn.includes(i) ? 1 - position : position);
    const door = { id: 'd', type: 'door', width: 150, position: flip(0, 0.3) }, near = { id: 'n', type: 'door', width: 150, swingRight: true, position: flip(0, 0.88) }, glass = { id: 'g', type: 'window', width: 100, sill: 40, position: flip(1, 0.8) };
    const { made, a, b, before, after } = rounded([door, near], [glass], { turn });
    assert.deepEqual([made.lost, made.narrowed], [[], []]);
    assert.deepEqual([a.openings.map((o) => o.id), b.openings.map((o) => o.id), made.curve.openings.map((o) => o.id)], [['d'], ['g'], ['n']], `${turn}`);
    const at = (list, id) => list.find((o) => o.id === id);
    for (const id of ['d', 'g']) assert.ok(apart(at(before, id), at(after, id)) < 0.01, `${id} moved, ${turn}`);
    assert.equal(b.openings[0].sill, 40);
    assert.ok(Math.abs(at(after, 'n').width - 150) < 0.1);
    // Still hinged at the same end, and opening to the same side
    const [was, is] = [hung(at(before, 'n')), hung(at(after, 'n'))];
    assert.ok(was.way.x * is.way.x + was.way.y * is.way.y > 0.7, `${turn} opens the other way`);
    const other = (o, h) => (h.hinge === o.a ? o.b : o.a);
    const along = (o, h) => ({ x: other(o, h).x - h.hinge.x, y: other(o, h).y - h.hinge.y }), [p, q] = [along(at(before, 'n'), was), along(at(after, 'n'), is)];
    assert.ok(p.x * q.x + p.y * q.y > 0, `${turn} hinged at the other end`);
  }
});

test('rounding a corner moves what overhangs the cut, and says what it had to narrow or had no room for', () => {
  // Across the cut, by its middle still on the wall: it slides back
  const over = rounded([{ id: 'd', type: 'door', width: 150, position: 0.72 }], []);
  assert.deepEqual([over.a.openings.length, over.made.curve.openings.length], [1, 0]);
  assert.ok(Math.abs(over.after[0].b.x - 750) < 0.01 && over.after[0].width === 150);
  // Nothing overlaps, however many there are
  const many = rounded([0.1, 0.27, 0.44, 0.61, 0.78, 0.92].map((position, i) => ({ id: `o${i}`, type: 'window', width: 160, position })), [{ id: 's', type: 'window', width: 280, position: 0.4 }]);
  assert.equal(many.after.length + many.made.lost.length, 7);
  for (const w of many.p.walls) {
    const spans = w.openings.map((o) => openingOn(w, o)).sort((p, q) => p.from - q.from);
    spans.slice(1).forEach((s, i) => assert.ok(s.from > spans[i].to - 2, `${w.id} overlaps`));
  }
  const full = rounded([{ id: 'g', type: 'garage', width: 960, position: 0.5 }], []);
  assert.deepEqual([full.made.lost.length, full.made.narrowed.map((o) => o.id), Math.round(full.after[0].width)], [0, ['g'], 750]);
  assert.deepEqual(rounded([], [{ id: 'g', type: 'garage', width: 495, position: 0.5 }]).made.lost.map((o) => o.id), ['g']);
});

test('a curve’s bend: how deep it is, changed either way, and straight at 0', () => {
  const wall = bow([{ id: 'w', type: 'window', position: 0.5, width: 200 }]);
  assert.deepEqual([bendOf(wall).deep, bendOf(wall).along, bendOf(wall).across], [300, 0, 1000]);
  assert.ok(Math.abs(alongWall(wall).at(0.5).y - 300) < 0.1); // as deep as it's drawn
  assert.ok(bendWall(wall, { deep: -120 }));
  assert.deepEqual([wall.control, wall.openings[0].position], [{ x: 500, y: -240 }, 0.5]);
  assert.ok(bendWall(wall, { deep: 200, along: 50 }));
  assert.deepEqual([wall.control, bendOf(wall).along], [{ x: 600, y: 400 }, 50]);
  assert.ok(bendWall(wall, { deep: 100 }) && bendOf(wall).along === 50); // as lopsided as it was
  assert.ok(bendWall(wall, { deep: 5000 }) && bendOf(wall).deep === 1000);
  assert.ok(bendWall(wall, { deep: 0 }));
  assert.equal(wall.control, undefined);
  // Whichever way it runs
  const down = { start: { x: 0, y: 0 }, end: { x: 0, y: 400 }, openings: [] };
  bendWall(down, { deep: 80 });
  assert.deepEqual([down.control.x, down.control.y, bendOf(down).deep], [-160, 200, 80]);
});

test('a curve doesn’t flatten past where its doors and windows fit', () => {
  // Three that need the length the curve has over a straight wall
  const wall = bow([0.17, 0.5, 0.83].map((position, i) => ({ id: `${i}`, type: 'window', position, width: 340 }))), was = structuredClone(wall);
  assert.equal(bendWall(wall, { deep: 0 }), false);
  assert.deepEqual(wall, was);
  assert.ok(bendWall(wall, { deep: 310 }));
  // One by its end isn't left hanging over it
  const end = bow([{ id: 'd', type: 'door', position: 0, width: 150 }]);
  assert.ok(bendWall(end, { deep: 0 }));
  assert.equal(end.openings[0].position, 0.075);
});

/** Walls out from one corner at (0, 0), 600 long, by their angles; the first two are rounded 200 along each. */
function star(angles, openings = [], turn = []) {
  const ends = angles.map((deg) => ({ x: Math.round(600 * Math.cos(deg * Math.PI / 180)), y: Math.round(600 * Math.sin(deg * Math.PI / 180)) }));
  const p = plan([[0, 0], ...ends.map((e) => [e.x, e.y])], angles.map((_, i) => [...(turn.includes(i) ? [i + 1, 0] : [0, i + 1]), { openings: openings[i] || [] }]));
  const [a, b] = p.walls, along = (e) => ({ x: e.x / 3, y: e.y / 3 });
  const where = () => Object.fromEntries(p.walls.flatMap((w) => w.openings.map((o) => [o.id, { ...openingOn(w, o), out: o.swingInvert ? 1 : -1, right: !!o.swingRight, on: w }])));
  const before = where(), made = roundCorner(p, p.corners[0], [a, along(ends[0])], [b, along(ends[1])], newId, (w) => w.thickness || 20);
  assertLinked(p);
  // Everything still hangs together
  const seen = new Set([p.corners[0]]);
  for (const c of seen) for (const w of c.walls) { seen.add(w.start); seen.add(w.end); }
  assert.equal(seen.size, p.corners.length, `${angles} came apart`);
  return { p, made, before, after: where(), other: p.walls[2] };
}

test('rounding a corner where another wall goes straight on carries it on to the curve, doors in place', () => {
  for (const turn of [[], [0], [2], [0, 2]]) {
    const flip = (i, position) => (turn.includes(i) ? 1 - position : position);
    // One wall left, one down, and one to the right that goes on in line with the first
    const { p, made, before, after, other } = star([180, 90, 0], [[{ id: 'n', type: 'door', width: 100, position: flip(0, 0.15) }], [], [{ id: 'w', type: 'window', width: 200, position: flip(2, 0.5) }]], turn);
    assert.deepEqual([p.walls.length, p.corners.length, made.curves.length], [4, 5, 1]);
    const ends = [other.start, other.end].map((c) => c.x).sort((x, y) => x - y);
    assert.deepEqual(ends, [-200, 600]);
    for (const id of ['n', 'w']) { assert.ok(apart(before[id], after[id]) < 0.01, `${id} moved, ${turn}`); assert.equal(after[id].on, other); }
    assert.ok(apart(hung(before.n).hinge, hung(after.n).hinge) < 0.01 && apart(hung(before.n).way, hung(after.n).way) < 0.01, `${turn} hung the same`);
  }
});

test('rounding a corner cuts a wall between the two short, where it meets the curve', () => {
  const { p, made, other, after } = star([180, 90, 135], [[], [], [{ id: 'd', type: 'door', width: 100, position: 0.5 }]]);
  assert.deepEqual([made.curves.length, p.walls.length], [2, 5]);
  const joint = other.start;
  assert.ok(Math.abs(joint.x + 50) < 1 && Math.abs(joint.y - 50) < 1); // the middle of the curve
  assert.deepEqual([made.curves[0].end, made.curves[1].start], [joint, joint]);
  assert.ok(apart(after.d, { x: -212, y: 212 }) < 1);
  // The two pieces draw the curve that was there
  const whole = { start: { x: -200, y: 0 }, end: { x: 0, y: 200 }, control: { x: 0, y: 0 }, openings: [] };
  for (const w of made.curves) for (const q of wallPoints(w)) assert.ok(nearestOnWall(whole, q).away < 0.1);
  // One too near the corner to stay moves back along its wall
  const near = star([180, 90, 135], [[], [], [{ id: 'd', type: 'door', width: 100, position: 0.1 }]]);
  assert.ok(near.after.d.from >= -0.01 && near.after.d.width > 99.9);
});

test('rounding a corner keeps every other wall joined, whichever way they go', () => {
  // On past the corner, at an angle: to the curve in its own line
  const slant = star([180, 90, -45]);
  assert.ok(Math.abs(slant.other.start.x + 50) < 1 && slant.made.curves.length === 2);
  // Neither way meets the curve: left where it is, with a short wall to it
  const aside = star([180, 90, 45]);
  assert.deepEqual([aside.other.start.x, aside.other.start.y, aside.p.walls.length], [0, 0, 6]);
  // A crossroads: both others stay straight
  const cross = star([180, 90, 0, 270]);
  assert.deepEqual([cross.p.walls.length, cross.made.curves.length], [7, 1]);
  assert.ok(cross.p.walls.some((w) => w.start.x === 0 && w.end.x === -200 && w.end.y === 0) && cross.p.walls.some((w) => w.start.y === 0 && w.end.y === 200 && w.end.x === 0));
  // All sorts, five at once
  for (const angles of [[180, 90, 0, 45], [180, 90, 135, 0], [10, 70, 40, 200, 300], [180, 60, 0, 120, 240], [180, 90, 181], [0, 150, 80, 330]]) star(angles);
});

test('rounding a corner two rooms share leaves both closed', () => {
  // Side by side, sharing the wall down the middle
  const p = plan([[0, 0], [500, 0], [1000, 0], [1000, 500], [500, 500], [0, 500]], [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 0], [1, 4]]);
  const middle = p.walls[6];
  roundCorner(p, p.corners[1], [p.walls[0], { x: 300, y: 0 }], [middle, { x: 500, y: 200 }], newId, () => 20);
  assertLinked(p);
  const areas = findRooms(p.walls).map((r) => r.areaPx).sort((x, y) => x - y);
  assert.equal(areas.length, 2);
  assert.ok(Math.abs(areas[0] + areas[1] - 500000) < 1 && areas[0] < 250000 && areas[1] > 250000);
});

/** Four rooms 12 by 10 ft around a crossroads, with the corner of the first rounded `by` feet. */
function crossroads(by, openings = []) {
  const at = [0, 1, 2].flatMap((y) => [0, 1, 2].map((x) => [x * 600, y * 500]));
  const p = plan(at, [[3, 4, { openings }], [1, 4], [4, 5], [4, 7], [0, 1], [1, 2], [2, 5], [5, 8], [7, 8], [6, 7], [3, 6], [0, 3]]);
  const made = roundCorner(p, p.corners[4], [p.walls[0], { x: 600 - by * 50, y: 500 }], [p.walls[1], { x: 600, y: 500 - by * 50 }], newId, () => 20);
  return { p, made };
}
const LEAST = 5000; // 2 sq ft

test('a small space behind a curve is solid, not a room, unless something opens into it', () => {
  for (const by of [1, 2, 4, 6]) {
    const { p } = crossroads(by);
    assert.equal(findRooms(p.walls, LEAST).length, 4, `${by} ft`);
    const [solid, ...more] = findSolids(p.walls, LEAST);
    assert.equal(more.length, 0);
    assert.ok(Math.abs(solid.areaPx - (by * 50) ** 2 / 6) < 0.02 * solid.areaPx);
    // The walls around it are still inside ones
    const outside = outerWalls(p.walls, [...findRooms(p.walls, LEAST), solid]);
    assert.equal(outside.length, 8);
    const made = planIn3D({ walls: p.walls, furniture: [], labels: [], freeformOpenings: [], roomNames: {}, roomFinishes: {} }, { perFoot: 50, unit: 'ft', thickness: 25 });
    assert.deepEqual([made.rooms.length, made.solids.length, made.solids[0].length], [4, 1, solid.points.length]);
  }
  // Large enough to be one
  const large = crossroads(9.5).p;
  assert.deepEqual([findRooms(large.walls, LEAST).length, findSolids(large.walls, LEAST).length], [5, 0]);
  // A cupboard with a door
  const { p } = crossroads(6), piece = p.walls.find((w) => !w.control && w.start.x === 600 && w.start.y === 500 && w.end.x === 300);
  piece.openings.push({ id: 'd', type: 'door', position: 0.5, width: 120 });
  assert.deepEqual([findRooms(p.walls, LEAST).length, findSolids(p.walls, LEAST).length], [5, 0]);
  // A small room with a bow window isn't behind its curve, and one with straight walls has none
  const bay = plan(box(0, 0, 150, 150), [[0, 1], [1, 2, { control: { x: 200, y: 75 } }], [2, 3], [3, 0]]);
  assert.deepEqual([findRooms(bay.walls, LEAST).length, findSolids(bay.walls, LEAST).length], [1, 0]);
  const closet = plan(box(0, 0, 150, 150), [[0, 1], [1, 2], [2, 3], [3, 0]]);
  assert.deepEqual([findRooms(closet.walls, LEAST).length, findSolids(closet.walls, LEAST).length], [1, 0]);
});

test('rounding a crossroads moves a door along its wall, off the solid corner', () => {
  const { p, made } = crossroads(4, [{ id: 'd', type: 'door', position: 0.8, width: 150 }]);
  assert.deepEqual([made.lost, made.narrowed], [[], []]);
  assert.deepEqual(p.walls.filter((w) => w.openings.length).map((w) => w.id), ['w0']);
  assert.equal(findSolids(p.walls, LEAST).length, 1);
});

test('a door at the very end of a curve stays there, however its length rounds', () => {
    // One whose length, halved and added up again, came out a hair past its end
    const wall = { start: { x: 0, y: 0 }, end: { x: 237.56, y: 41.7 }, control: { x: 476.79, y: 309.91 }, openings: [] };
    const { b, from, to } = openingOn(wall, { position: 0.77, width: 160.98 }), { long } = alongWall(wall);
    assert.ok(Math.hypot(b.x - wall.end.x, b.y - wall.end.y) < 0.01, JSON.stringify(b));
    assert.ok(from >= 0 && Math.abs(to - long) < 0.01, `${from} to ${to} of ${long}`);
});

/** A wall 1000 long with these on it, each its middle and how wide it is. */
const fullWall = (on, control) => ({ start: { x: 0, y: 0 }, end: { x: 1000, y: 0 }, control, openings: on.map(([middle, width], i) => ({ id: 'abc'[i], position: middle / 1000, width })) });

test('a door is slid up to the window beside it, not past it', () => {
  const wall = fullWall([[200, 150], [600, 200]]), [door, win] = wall.openings;
  assert.equal(slideOpening(wall, door, 0.3), 0.3);
  assert.equal(slideOpening(wall, door, 0.5), 0.425);
  assert.equal(slideOpening(wall, door, 1), 0.425);
  assert.equal(slideOpening(wall, door, 0), 0.075);
  assert.equal(slideOpening(wall, win, 0), 0.375);
});

test('a door is widened the way there is room, and no further than the next one', () => {
  const wall = fullWall([[200, 150], [600, 200]]), [door] = wall.openings;
  assert.deepEqual(widenOpening(wall, door, 400, 50), { position: 0.2, width: 400 });
  assert.deepEqual(widenOpening(wall, door, 1500, 50), { position: 0.25, width: 500 });
  assert.deepEqual(widenOpening(fullWall([[200, 150]]), fullWall([[200, 150]]).openings[0], 1500, 50), { position: 0.5, width: 1000 });
});

test('doors that overlap already can be pulled apart', () => {
  const wall = fullWall([[300, 200], [450, 200], [600, 200]]), [, stuck] = wall.openings;
  assert.equal(slideOpening(wall, stuck, 0.85), 0.85);
  assert.equal(widenOpening(wall, stuck, 300, 50).width, 200);
  assert.equal(widenOpening(wall, stuck, 100, 50).width, 100);
});

test('one dragged out stops at the next, and needs a foot', () => {
  const wall = fullWall([[200, 150], [600, 200]]);
  assert.deepEqual(openingBetween(wall, 0.3, 0.9, 50), { position: 0.4, width: 200 });
  assert.deepEqual(openingBetween(wall, 0.45, 0, 50), { position: 0.3625, width: 175 });
  assert.equal(openingBetween(wall, 0.2, 0.9, 50), null);
  assert.equal(openingBetween(fullWall([[200, 150], [400, 200]]), 0.29, 0.9, 50), null);
});

test('nothing on a wall overlaps however it’s slid and widened, straight or curved', () => {
  let n = 9;
  const some = () => (n = (n * 48271) % 2147483647) / 2147483647;
  for (const deep of [null, -300, 250, -900]) for (let k = 0; k < 60; k++) {
    const wall = fullWall([[120, 150], [400, 200], [850, 100]], deep === null ? undefined : { x: 500, y: deep });
    for (let i = 0; i < 15; i++) {
      const o = wall.openings[Math.floor(some() * 3)];
      if (some() < 0.4) Object.assign(o, widenOpening(wall, o, 50 + some() * 700, 50));
      else o.position = slideOpening(wall, o, some());
      const spots = wall.openings.map((p) => openingOn(wall, p));
      assert.ok(spots[0].from > -0.5 && spots[0].to <= spots[1].from + 0.5 && spots[1].to <= spots[2].from + 0.5 && spots[2].to < alongWall(wall).long + 0.5, JSON.stringify([deep, k, i, spots.map((p) => [p.from, p.to])]));
    }
  }
});

const taken = (wall) => wall.openings.map((o) => openingOn(wall, o)).map(({ from, to }) => [from, to].map((v) => +v.toFixed(2)));

test('doors on a wall made shorter keep apart, then close up, then stop it', () => {
  const wall = fullWall([[200, 100], [500, 200], [900, 100]]), held = holdOpenings(wall), to = (x) => { wall.end.x = x; return held.refit(); };
  // Bare wall at the ends goes first: 150 and 50 of it, with 150 and 250 between them
  assert.ok(to(900));
  assert.deepEqual(taken(wall), [[75, 175], [325, 525], [775, 875]]);
  assert.ok(to(800));
  assert.deepEqual(taken(wall), [[0, 100], [250, 450], [700, 800]]);
  assert.ok(to(600));
  assert.deepEqual(taken(wall), [[0, 100], [175, 375], [500, 600]]);
  assert.ok(to(400));
  assert.deepEqual(taken(wall), [[0, 100], [100, 300], [300, 400]]);
  assert.ok(!to(390));
  // Back out again, they're where they were; longer, they keep their share of it
  assert.ok(to(1000));
  assert.deepEqual(taken(wall), [[150, 250], [400, 600], [850, 950]]);
  assert.ok(to(2000));
  assert.deepEqual(wall.openings.map((o) => o.position), [0.2, 0.5, 0.9]);
});

test('a wall is moved as far as what is on it fits', () => {
  const wall = fullWall([[200, 100], [500, 200], [900, 100]]), held = [holdOpenings(wall)], place = (share) => { wall.end.x = 1000 - 900 * share; };
  const share = moveWithin(held, place);
  assert.ok(Math.abs(1000 - 900 * share - 400) < 1, `${share}`);
  assert.ok(Math.abs(wall.end.x - 400) < 1);
  assert.equal(moveWithin(held, (s) => { wall.end.x = 1000 - 500 * s; }), 1);
  assert.equal(wall.end.x, 500);
});

test('doors that overlapped before don’t stop a wall', () => {
  const wall = fullWall([[300, 200], [400, 200]]), held = holdOpenings(wall);
  wall.end.x = 100;
  assert.ok(held.refit());
  assert.deepEqual(wall.openings.map((o) => o.position), [0.3, 0.4]);
});

test('on a curve they keep apart too, however its end is moved', () => {
  for (const deep of [-300, 250, -900]) for (const [x, y] of [[900, 0], [700, 200], [500, -100], [200, 0], [1300, 0]]) {
    const wall = fullWall([[150, 100], [450, 200], [850, 100]], { x: 500, y: deep });
    moveWithin([holdOpenings(wall)], (share) => { wall.end = { x: 1000 + (x - 1000) * share, y: y * share }; });
    const spots = wall.openings.map((o) => openingOn(wall, o));
    assert.ok(spots[0].from > -0.5 && spots[0].to < spots[1].from + 0.5 && spots[1].to < spots[2].from + 0.5 && spots[2].to < alongWall(wall).long + 0.5 && spots.every((s, i) => s.width > wall.openings[i].width - 1), `${deep} ${x} ${JSON.stringify(taken(wall))}`);
  }
});

test('a typed length pushes doors back from the end that moves, and any they meet', () => {
  const p = plan([[0, 0], [1000, 0], [1000, 600], [0, 600]], [[0, 1], [1, 2], [2, 3], [3, 0]]), [top] = p.walls;
  top.openings = [{ id: 'a', position: 0.2, width: 100 }, { id: 'b', position: 0.6, width: 200 }, { id: 'c', position: 0.9, width: 100 }];
  assert.ok(resizeWall(top, 650));
  assert.deepEqual(taken(top), [[150, 250], [350, 550], [550, 650]]);
  assert.ok(resizeWall(top, 400));
  assert.deepEqual(taken(top), [[0, 100], [100, 300], [300, 400]]);
  assert.ok(!resizeWall(top, 390));
});
