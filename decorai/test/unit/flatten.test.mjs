import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canFlatten, flattenPixels, intoPhoto, roomAround, trueRatio } from '../../src/flatten.js';

const PHOTO = { width: 1600, height: 1200 };
const at = (list) => list.map(([x, y]) => ({ x, y }));
const near = (got, want, by, what = '') => assert.ok(Math.abs(got - want) <= by, `${what} ${got}, not ${want}`);

/** Where a camera sees the corners of a sheet `wide` × `tall`: leaned back and to the side (degrees), `far` away, with a lens `lens` pixels long. */
function snap(wide, tall, { lean = 0, side = 0, roll = 0, far = 3, lens = 1280 } = {}) {
  const [a, b, c] = [lean, side, roll].map((d) => d * Math.PI / 180);
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => {
    let [x, y, z] = [u * wide / 2, v * tall / 2, 0];
    [x, y] = [x * Math.cos(c) - y * Math.sin(c), x * Math.sin(c) + y * Math.cos(c)];
    [y, z] = [y * Math.cos(a) - z * Math.sin(a), y * Math.sin(a) + z * Math.cos(a)];
    [x, z] = [x * Math.cos(b) + z * Math.sin(b), -x * Math.sin(b) + z * Math.cos(b)];
    return { x: PHOTO.width / 2 + lens * x / (z + far), y: PHOTO.height / 2 + lens * y / (z + far) };
  });
}

test('the real shape comes back from the angle it was taken at', () => {
  for (const [wide, tall] of [[2, 1], [1, 1], [1.4, 1.8]]) {
    for (const how of [{}, { roll: 8 }, { lean: 30, side: 20 }, { lean: -25, side: 35, roll: 5 }, { lean: 35, side: 15, lens: 1000 }]) {
      near(trueRatio(snap(wide, tall, how), PHOTO), wide / tall, 0.02 * wide / tall, JSON.stringify({ wide, tall, ...how }));
    }
    // Leaned only one way, the lens can't be told, and a phone's usual one is close
    for (const lens of [1100, 1280, 1500]) near(trueRatio(snap(wide, tall, { lean: 30, lens }), PHOTO), wide / tall, 0.06 * wide / tall, `lens ${lens}`);
  }
});

test('corners land where they were marked, and straight lines stay straight', () => {
  const corners = snap(2, 1, { lean: 30, side: 20 }), into = intoPhoto(corners);
  [[0, 0], [1, 0], [1, 1], [0, 1]].forEach(([u, v], i) => { const p = into(u, v); near(p.x, corners[i].x, 1e-6); near(p.y, corners[i].y, 1e-6); });
  const [a, b, c] = [into(0.2, 0.3), into(0.5, 0.45), into(0.8, 0.6)];
  near((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x), 0, 1e-6);
});

test('only corners a rectangle could have can be flattened', () => {
  assert.equal(canFlatten(at([[0, 0], [100, 10], [90, 80], [5, 70]])), true);
  assert.equal(canFlatten(at([[0, 0], [90, 80], [100, 10], [5, 70]])), false, 'crossed');
  assert.equal(canFlatten(at([[0, 0], [100, 0], [30, 20], [0, 100]])), false, 'dented');
  assert.equal(canFlatten(at([[100, 0], [0, 0], [0, 100], [100, 100]])), false, 'mirrored');
  assert.equal(canFlatten(at([[0, 0], [50, 0], [100, 0], [0, 100]])), false, 'a triangle');
  assert.equal(canFlatten(at([[0, 0], [0, 0], [100, 100], [0, 100]])), false, 'two in one spot');
});

test('what’s around the plan is kept, as far as the photo goes', () => {
  const photo = { width: 100, height: 100 };
  const all = roomAround(at([[30, 30], [70, 30], [70, 70], [30, 70]]), photo);
  assert.deepEqual(all, { left: 0.2, top: 0.2, right: 0.2, bottom: 0.2 });
  const { left, right } = roomAround(at([[0, 30], [96, 30], [96, 70], [0, 70]]), photo);
  assert.equal(left, 0);
  near(right, 0.04, 0.011);
});

test('a checkered sheet seen at an angle comes out square, white beyond the photo', () => {
  const [width, height] = [400, 300], corners = at([[60, 40], [330, 80], [370, 260], [20, 230]]);
  // Paint the photo by asking, for each square of the sheet, where it lands
  const data = new Uint8ClampedArray(width * height * 4).fill(128), into = intoPhoto(corners);
  for (let v = 0; v < 1; v += 0.001) for (let u = 0; u < 1; u += 0.001) {
    const p = into(u, v), i = (Math.floor(p.y) * width + Math.floor(p.x)) * 4;
    data.fill((Math.floor(u * 4) + Math.floor(v * 4)) % 2 ? 20 : 230, i, i + 3);
  }
  const flat = { data: new Uint8ClampedArray(240 * 240 * 4), width: 240, height: 240 };
  flattenPixels({ data, width, height }, corners, flat, { left: 0.5, top: 0, right: 0, bottom: 0.5 });
  const shade = (u, v) => flat.data[(Math.floor(v / 1.5 * 240) * 240 + Math.floor((u + 0.5) / 1.5 * 240)) * 4];
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) near(shade((c + 0.5) / 4, (r + 0.5) / 4), (c + r) % 2 ? 20 : 230, 12, `square ${c},${r}`);
  assert.equal(shade(-0.45, 0.5), 255);
});
