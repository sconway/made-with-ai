import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findWalls } from '../../src/findWalls.js';

const W = 1000, H = 750;
/** A picture with these boxes painted on it in turn: [left, top, right, bottom, shade]. */
function paint(boxes, light = () => 1) {
  const data = new Uint8ClampedArray(W * H * 4).fill(255);
  const shades = new Uint8Array(W * H).fill(245);
  for (const [x0, y0, x1, y1, shade] of boxes) for (let y = Math.max(0, y0); y < Math.min(H, y1); y++) shades.fill(shade, y * W + x0, y * W + x1);
  for (let i = 0; i < shades.length; i++) data.fill(shades[i] * light(i % W, Math.floor(i / W)), i * 4, i * 4 + 3);
  return { data, width: W, height: H };
}
const level = (y, a, b, t, shade = 20) => [a, y - t / 2, b, y + t / 2, shade];
const upright = (x, a, b, t, shade = 20) => [x - t / 2, a, x + t / 2, b, shade];
/** An outline 100-900 across and 100-600 down with a wall down the middle, `t` thick. */
const house = (t, shade) => [level(100, 100 - t / 2, 900 + t / 2, t, shade), level(600, 100 - t / 2, 900 + t / 2, t, shade), upright(100, 100, 600, t, shade), upright(900, 100, 600, t, shade), upright(500, 100, 600, t, shade)];
const outline = (x0, y0, x1, y1, t = 2, shade = 90) => [level(y0, x0, x1, t, shade), level(y1, x0, x1, t, shade), upright(x0, y0, y1, t, shade), upright(x1, y0, y1, t, shade)];
const HOUSE = ['100,100-100,600', '100,100-900,100', '100,600-900,600', '500,100-500,600', '900,100-900,600'];
/** Walls as text, ends to the nearest 10. */
const said = (walls) => walls.map((w) => [[w.x1, w.y1], [w.x2, w.y2]].map((p) => p.map((n) => Math.round(n / 10) * 10).join()).join('-')).sort();

test('solid walls are found along their middles, with how thick they are', () => {
  for (const shade of [20, 130]) {
    const walls = findWalls(paint(house(12, shade)));
    assert.deepEqual(said(walls), HOUSE);
    for (const w of walls) assert.ok(Math.abs(w.thickness - 12) <= 1, `${w.thickness} thick`);
  }
});

test('ends meet exactly, so rooms close', () => {
  const walls = findWalls(paint(house(12)));
  const [left, top] = [walls.find((w) => w.x1 === w.x2 && w.x1 < 200), walls.find((w) => w.y1 === w.y2 && w.y1 < 200)];
  assert.equal(top.x1, left.x1);
  assert.equal(left.y1, top.y1);
});

test('a wall drawn as two lines is one wall, and stairs aren’t walls', () => {
  const stairs = Array.from({ length: 12 }, (_, i) => level(200 + i * 20, 180, 260, 2));
  const walls = findWalls(paint([...house(16), ...house(12, 245), ...stairs, ...outline(180, 200, 260, 420)]));
  assert.deepEqual(said(walls), HOUSE);
  for (const w of walls) assert.ok(Math.abs(w.thickness - 16) <= 2, `${w.thickness} thick`);
});

test('single lines count as walls when there’s nothing thicker, without a thickness', () => {
  const walls = findWalls(paint([...house(4), ...outline(200, 250, 330, 330, 2, 110)]));
  assert.deepEqual(said(walls), HOUSE);
  assert.ok(walls.every((w) => w.thickness === null));
});

test('a wall goes on across a door or a window, but not across a corridor', () => {
  const door = [494, 300, 506, 370, 245], window = [250, 94, 350, 106, 245], panes = [level(96, 250, 350, 2, 60), level(104, 250, 350, 2, 60)];
  assert.deepEqual(said(findWalls(paint([...house(12), door, window, ...panes]))), HOUSE);
  // Two rooms' walls in a row with a corridor between them
  const corridor = [...house(12).slice(0, 4), upright(460, 100, 600, 12), upright(540, 100, 600, 12), level(350, 100, 460, 12), level(350, 540, 900, 12)];
  const across = said(findWalls(paint(corridor))).filter((w) => /,350-/.test(w));
  assert.deepEqual(across, ['100,350-460,350', '540,350-900,350']);
});

test('furniture, names and a photo’s shadows are left out', () => {
  const things = [...outline(180, 200, 320, 290), ...outline(600, 380, 760, 470), ...outline(610, 390, 750, 460), ...Array.from({ length: 12 }, (_, i) => [650 + i * 9, 250, 653 + i * 9, 262, 40])];
  assert.deepEqual(said(findWalls(paint([...house(12), ...things], (x, y) => 0.55 + 0.45 * (x / W + y / H) / 2))), HOUSE);
});

test('nothing is found on a blank sheet or a page of text', () => {
  assert.deepEqual(findWalls(paint([])), []);
  const text = Array.from({ length: 900 }, (_, i) => [80 + i % 45 * 18, 80 + Math.floor(i / 45) * 28, 80 + i % 45 * 18 + 4 + i * 7 % 9, 92 + Math.floor(i / 45) * 28, 30]);
  assert.deepEqual(findWalls(paint(text)), []);
});
