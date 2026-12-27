import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findCorners } from '../../src/findCorners.js';

const W = 640, H = 480, LENS = 512;
/** A photo of a flat scene: `paint(u, v)` is its shade, the camera leaned back, to the side and rolled (degrees). */
function snap(paint, { lean = 0, side = 0, roll = 0, far = 1.8 } = {}) {
  const [a, b, c] = [lean, side, roll].map((d) => d * Math.PI / 180);
  const turn = ([x, y, z]) => {
    [x, y] = [x * Math.cos(c) - y * Math.sin(c), x * Math.sin(c) + y * Math.cos(c)];
    [y, z] = [y * Math.cos(a) - z * Math.sin(a), y * Math.sin(a) + z * Math.cos(a)];
    return [x * Math.cos(b) + z * Math.sin(b), y, -x * Math.sin(b) + z * Math.cos(b)];
  };
  const [ex, ey, n] = [turn([1, 0, 0]), turn([0, 1, 0]), turn([0, 0, 1])], data = new Uint8ClampedArray(W * H * 4).fill(255);
  let seed = 1;
  const grain = () => { seed = seed * 16807 % 2147483647; return (seed / 2147483647 - 0.5) * 16; };
  for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i += 4) {
    const d = [(x + 0.5 - W / 2) / LENS, (y + 0.5 - H / 2) / LENS, 1], t = n[2] * far / (n[0] * d[0] + n[1] * d[1] + n[2]);
    const q = [d[0] * t, d[1] * t, t - far], on = (e) => q[0] * e[0] + q[1] * e[1] + q[2] * e[2];
    data.fill(paint(on(ex), on(ey)) * (0.75 + 0.25 * x / W) + grain(), i, i + 3); // lit from one side
  }
  const see = (u, v) => { const [x, y, z] = [0, 1, 2].map((k) => ex[k] * u + ey[k] * v); return { x: W / 2 + LENS * x / (z + far), y: H / 2 + LENS * y / (z + far) }; };
  return { picture: { data, width: W, height: H }, see };
}
/** Walls around a room `w` × `h` with one inside, on a sheet `sw` × `sh`. */
const plan = (table, { w = 1.3, h = 0.9, sw = 1.5, sh = 1.15, t = 0.02 } = {}) => (u, v) => {
  if (Math.abs(u) > sw / 2 || Math.abs(v) > sh / 2) return table;
  const wall = Math.abs(u) < w / 2 && Math.abs(v) < h / 2 && (Math.abs(u) > w / 2 - t || Math.abs(v) > h / 2 - t || Math.abs(u - 0.1) < t / 2);
  return wall ? 40 : 238;
};
const around = (see, w, h) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => see(a * w / 2, b * h / 2));
const expectAt = (got, want) => { assert.ok(got, 'none found'); got.forEach((p, i) => assert.ok(Math.hypot(p.x - want[i].x, p.y - want[i].y) < 4, `corner ${i} at ${p.x.toFixed()},${p.y.toFixed()}, not ${want[i].x.toFixed()},${want[i].y.toFixed()}`)); };
const HOW = [{}, { roll: 7 }, { lean: 28, side: 14 }, { lean: -25, side: -18, roll: -6 }];

test('a sheet on a table is found from any angle, in order from the top left', () => {
  for (const how of HOW) for (const table of [90, 185]) { const { picture, see } = snap(plan(table), how); expectAt(findCorners(picture), around(see, 1.5, 1.15)); }
});

test('with no edge of the sheet to see, the outer walls are found', () => {
  for (const how of HOW) { const { picture, see } = snap(plan(238), how); expectAt(findCorners(picture), around(see, 1.3, 0.9)); }
});

test('nothing is found where there’s no rectangle', () => {
  assert.equal(findCorners(snap(() => 230).picture), null, 'a blank sheet');
  assert.equal(findCorners(snap((u, v) => (Math.hypot(u, v) < 0.5 ? 60 : 230)).picture), null, 'a round table');
  assert.equal(findCorners(snap((u, v) => (Math.abs(v) < 0.01 || Math.abs(u) < 0.01 ? 40 : 230)).picture), null, 'a cross');
});
