// What a dragged piece lines up with, and the gaps round it, in plan units.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boxOf, gapsFor, lineUp, linesFor } from '../../src/lineUp.js';

const piece = (x, y, width, height, rotation = 0) => ({ x, y, width, height, rotation });
const thing = (x, y, w, h, rotation = 0, solid = true) => ({ box: boxOf(piece(x, y, w, h, rotation)), solid });
const near = (v) => (v === null ? null : Math.round(v * 100) / 100 + 0);
const line = (p, others, free) => { const { x, y } = lineUp(p, others, 10, free); return [near(x), near(y)]; };

test('middles and edges line up, by the nearest, and nothing else does', () => {
  const sofa = thing(100, 100, 350, 150); // middle 275, 175
  assert.deepEqual(line(piece(180, 300, 200, 100), [sofa]), [-5, null]); // middle 280
  assert.deepEqual(line(piece(107, 300, 60, 60), [sofa]), [-7, null]); // left edges
  assert.deepEqual(line(piece(384, 300, 60, 60), [sofa]), [6, null]); // right edges
  assert.deepEqual(line(piece(455, 300, 60, 60), [sofa]), [-5, null]); // its left at the sofa's right
  assert.deepEqual(line(piece(600, 400, 60, 60), [sofa]), [null, null]);
  assert.deepEqual(line(piece(180, 300, 200, 100), [sofa], { x: false, y: true }), [null, null]); // a wall has it
  // Half and half: a middle with an edge isn't in line
  assert.deepEqual(line(piece(70, 300, 60, 60), [sofa]), [null, null]);
});

test('a turned piece lines up by its own outline at right angles, and by its middle at others', () => {
  const bed = thing(100, 100, 200, 300, 90); // 50 to 350 across, 150 to 350 down
  assert.deepEqual(bed.box.x.map(Math.round), [50, 350]);
  assert.deepEqual(line(piece(55, 500, 60, 60), [bed]), [-5, null]);
  assert.deepEqual(line(piece(55, 500, 60, 60, 45), [bed]), [null, null]);
  assert.deepEqual(line(piece(174, 500, 60, 60, 45), [bed]), [-4, null]);
});

test('gaps even out: between two, and along a row', () => {
  const left = thing(0, 0, 100, 100), right = thing(400, 0, 100, 100);
  assert.deepEqual(line(piece(207, 22, 100, 34), [left, right]), [-7, null]); // 100 each side
  const bed = thing(200, 0, 300, 300), stand = thing(100, 0, 70, 70); // 30 between
  assert.deepEqual(line(piece(536, 20, 70, 90), [bed, stand]), [-6, null]); // 30 on the other side
  // Not with a rug, and not with what isn't alongside
  assert.deepEqual(line(piece(207, 22, 100, 34), [left, { ...right, solid: false }]), [null, null]);
  assert.deepEqual(line(piece(207, 220, 100, 40), [left, right]), [null, null]);
});

test('lines go from one piece to the other, once for each place', () => {
  const sofa = thing(100, 100, 350, 150), table = piece(175, 300, 200, 100);
  assert.deepEqual(linesFor(table, [sofa]), [{ axis: 'x', at: 275, from: 100, to: 400 }]);
  assert.deepEqual(linesFor(piece(100, 300, 350, 100), [sofa]).map((l) => l.at), [100, 275, 450]);
  assert.deepEqual(linesFor(piece(500, 300, 20, 20), [sofa]), []);
});

test('gaps are to the nearest thing each way: a piece, or the face of a wall, straight or slanted', () => {
  const wall = (x1, y1, x2, y2, control) => ({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, control });
  const walls = [wall(0, 0, 1000, 0), wall(0, 0, 0, 600), wall(0, 600, 1000, 600), wall(1000, 0, 1000, 600)];
  const chair = piece(200, 200, 100, 100), gaps = (others, w = walls, most = 5000) => gapsFor(chair, others, w, () => 20, most).map((g) => [g.axis, g.from, g.to, g.at, g.equal].map((v) => (typeof v === 'number' ? Math.round(v) : v)));
  assert.deepEqual(gaps([]), [['x', 10, 200, 250, false], ['x', 300, 990, 250, false], ['y', 10, 200, 250, false], ['y', 300, 590, 250, false]]);
  assert.deepEqual(gaps([], walls, 250), [['x', 10, 200, 250, false], ['y', 10, 200, 250, false]]);
  assert.deepEqual(gaps([thing(350, 250, 100, 100)])[1], ['x', 300, 350, 275, false]);
  assert.deepEqual(gaps([thing(300, 200, 100, 100)]).filter((g) => g[0] === 'x').length, 1); // touching: nothing to say on that side
  assert.deepEqual(gaps([thing(350, 200, 100, 100, 0, false)])[1], ['x', 300, 990, 250, false]); // a rug
  // 45°: the wall's face is 14 nearer than its middle
  assert.deepEqual(gaps([], [wall(400, 0, 900, 500)]).find((g) => g[0] === 'x'), ['x', 300, 636, 250, false]);
  // The same on both sides, and along a row
  assert.deepEqual(gaps([thing(50, 200, 100, 100), thing(350, 200, 100, 100)]).filter((g) => g[0] === 'x'), [['x', 150, 200, 250, true], ['x', 300, 350, 250, true]]);
  assert.deepEqual(gaps([thing(350, 200, 100, 100), thing(500, 200, 100, 100)]).filter((g) => g[0] === 'x' && g[4]), [['x', 300, 350, 250, true], ['x', 450, 500, 250, true]]);
  assert.deepEqual(gapsFor(piece(200, 200, 100, 100, 30), [], walls, () => 20, 5000), []);
});

test('a piece settles in the middle between walls, and not between a wall and furniture', () => {
  const wall = (x1, y1, x2, y2) => ({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 } }), walls = [wall(0, 0, 1000, 0), wall(0, 0, 0, 600), wall(0, 600, 1000, 600), wall(1000, 0, 1000, 600)];
  const go = (p, others = [], thickness = 20) => { const { x, y } = lineUp(p, others, 10, undefined, walls, () => thickness); return [near(x), near(y)]; };
  assert.deepEqual(go(piece(406, 253, 200, 100)), [-6, -3]);
  assert.deepEqual(go(piece(430, 253, 200, 100)), [null, -3]);
  assert.deepEqual(go(piece(356, 253, 200, 100), [thing(890, 260, 40, 20)]), [null, -3]);
  assert.deepEqual(gapsFor(piece(400, 250, 200, 100), [], walls, () => 20, 100).map((g) => g.equal), [true, true, true, true]); // however far
});
