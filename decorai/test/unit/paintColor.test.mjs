// Exact paint colors (src/paintColor.js): the chosen color lands exactly where
// the wall is typically lit, shadows stay shadows, and nothing else changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHex, toHex, colorName, paintPixels, areaReference, PAINT_SWATCHES } from '../../src/paintColor.js';

const W = 40;
const H = 10;
/** A cream wall (left 30 columns, lit from the left: brighter to darker) next to a red sofa (right 10). */
function room() {
  const data = new Uint8ClampedArray(W * H * 4);
  const alpha = new Uint8ClampedArray(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const o = i * 4;
      if (x < 30) {
        const light = 1.1 - x / 60; // 1.1 → 0.62
        data.set([235 * light, 225 * light, 205 * light].map((v) => Math.min(255, Math.round(v))), o);
        alpha[i] = 255;
      } else {
        data.set([170, 30, 40], o);
      }
      data[o + 3] = 255;
    }
  }
  return { data, alpha };
}
const px = (data, x, y = 5) => Array.from(data.slice((y * W + x) * 4, (y * W + x) * 4 + 3));
const lum = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

test('hex codes read and write, and swatches have names', () => {
  assert.deepEqual(parseHex('#a3b09a'), { r: 163, g: 176, b: 154 });
  assert.deepEqual(parseHex('fff'), { r: 255, g: 255, b: 255 });
  assert.equal(parseHex('sage'), null);
  assert.equal(parseHex('#12345'), null);
  assert.equal(toHex({ r: 163, g: 176, b: 154 }), '#A3B09A');
  assert.equal(colorName('#a3b09a'), 'Sage');
  assert.equal(colorName('#123456'), '#123456');
  assert.equal(colorName('nope'), '');
  assert.equal(new Set(PAINT_SWATCHES.map((s) => s.name)).size, PAINT_SWATCHES.length);
  assert.ok(PAINT_SWATCHES.every((s) => parseHex(s.hex)));
});

test('where the wall is typically lit, it is exactly the chosen color', () => {
  const { data, alpha } = room();
  const out = paintPixels(data, alpha, '#3E5245');
  const ref = areaReference(data, alpha);
  // The column whose brightness is the reference: the paint's own code there.
  let best = 0, bestGap = Infinity;
  for (let x = 0; x < 30; x++) {
    const [r, g, b] = px(data, x).map((v) => ((v / 255 + 0.055) / 1.055) ** 2.4);
    const gap = Math.abs(0.2126 * r + 0.7152 * g + 0.0722 * b - ref.y);
    if (gap < bestGap) { bestGap = gap; best = x; }
  }
  const got = px(out, best);
  [0x3e, 0x52, 0x45].forEach((want, c) => assert.ok(Math.abs(got[c] - want) <= 3, `channel ${c}: ${got[c]} vs ${want}`));
});

test('shading is kept: the wall stays brighter where the light is, in the same hue', () => {
  const { data, alpha } = room();
  const out = paintPixels(data, alpha, '#A3B09A');
  const lit = px(out, 2), shade = px(out, 28);
  assert.ok(lum(lit) > lum(shade) + 30, `${lit} vs ${shade}`);
  // Green stays the strongest channel in both: the same paint, less light.
  assert.ok(lit[1] > lit[0] && lit[1] > lit[2]);
  assert.ok(shade[1] > shade[0] && shade[1] > shade[2]);
});

test('nothing outside the selection changes, and soft edges blend', () => {
  const { data, alpha } = room();
  alpha[5 * W + 10] = 128; // half selected
  const out = paintPixels(data, alpha, '#2E3A4F');
  for (let y = 0; y < H; y++) for (let x = 30; x < W; x++) assert.deepEqual(px(out, x, y), px(data, x, y));
  const half = px(out, 10), full = px(out, 11), orig = px(data, 10);
  for (let c = 0; c < 3; c++) {
    assert.ok((half[c] - orig[c]) * (full[c] - orig[c]) >= 0, 'moves toward the paint');
    assert.ok(Math.abs(half[c] - orig[c]) < Math.abs(full[c] - orig[c]) + 2, 'but only part way');
  }
  assert.equal(out[3], 255);
  assert.notEqual(out, data);
});

test('a bad color or an empty selection paints nothing', () => {
  const { data, alpha } = room();
  assert.equal(paintPixels(data, alpha, 'sage'), null);
  assert.equal(paintPixels(data, new Uint8ClampedArray(W * H), '#fff'), null);
});
