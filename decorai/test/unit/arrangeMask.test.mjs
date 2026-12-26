// Rearrange's arithmetic (src/arrangeMask.js), on small made-up rooms.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  planPieces, fillHoles, keepParts, bounds, clearMask, completePiece, horizonOf, floorTopOf, standsBelow, placeAt, targetBox, boxOverlap, isChanged,
  colorDrift, driftAt, drawnArea, clearedArea, softEdge, smoothFill, MIN_SCALE, MAX_SCALE,
} from '../../src/arrangeMask.js';

const W = 200, H = 150;
const rect = (x0, y0, x1, y1, w = W, h = H) => Uint8Array.from({ length: w * h }, (_, i) => {
  const x = i % w, y = (i / w) | 0;
  return x >= x0 * w && x < x1 * w && y >= y0 * h && y < y1 * h ? 1 : 0;
});
const or = (...ms) => ms[0].map((_, i) => (ms.some((m) => m[i]) ? 1 : 0));
const minus = (a, b) => a.map((v, i) => (b[i] ? 0 : v));
/** An outline as cleanSegments leaves it. */
const seg = (id, label, x0, y0, x1, y1) => {
  const gw = 100, gh = 75, bits = rect(x0, y0, x1, y1, gw, gh);
  return { id, label, bits, gw, gh, area: bits.reduce((a, b) => a + b, 0) / (gw * gh), box: { left: x0, top: y0, right: x1, bottom: y1 } };
};
const flat = (r, g, b) => { const d = new Uint8ClampedArray(W * H * 4); for (let i = 0; i < W * H; i++) d.set([r, g, b, 255], i * 4); return d; };
const paint = (px, mask, rgb) => { const d = px.slice(); mask.forEach((m, i) => { if (m) d.set(rgb, i * 4); }); return d; };
const count = (m) => m.reduce((a, b) => a + (b ? 1 : 0), 0);

test('pillows go with the sofa, a vase with its table; walls and pictures are not furniture', () => {
  const pieces = planPieces([
    seg('w', 'wall', 0, 0, 1, 0.5), seg('s', 'sofa', 0.1, 0.5, 0.5, 0.8), seg('p', 'pillow', 0.2, 0.52, 0.28, 0.62),
    seg('t', 'table', 0.6, 0.6, 0.9, 0.85), seg('v', 'vase', 0.7, 0.5, 0.75, 0.66), seg('a', 'artwork', 0.4, 0.1, 0.5, 0.2),
  ]);
  const by = Object.fromEntries(pieces.map((p) => [p.label, [...p.members].sort()]));
  assert.deepEqual(by, { sofa: ['p', 's'], table: ['t', 'v'] });
});

test('a vase behind the sofa stays where it is', () => {
  const pieces = planPieces([seg('s', 'sofa', 0.1, 0.5, 0.5, 0.8), seg('v', 'vase', 0.2, 0.35, 0.25, 0.5)]);
  assert.deepEqual(pieces.find((p) => p.label === 'sofa').members, ['s']);
});

test('a tall cabinet is built in; a low one can be moved', () => {
  const labels = (list) => planPieces(list).map((p) => p.id);
  assert.deepEqual(labels([seg('tall', 'cabinet', 0, 0.2, 0.2, 0.8), seg('low', 'cabinet', 0.5, 0.5, 0.7, 0.7)]), ['low']);
});

test('fillHoles, keepParts and bounds', () => {
  const ring = minus(rect(0.2, 0.2, 0.8, 0.8), rect(0.4, 0.4, 0.6, 0.6));
  assert.equal(count(fillHoles(ring, W, H)), count(rect(0.2, 0.2, 0.8, 0.8)));
  const two = or(rect(0, 0, 0.1, 0.1), rect(0.5, 0.5, 0.9, 0.9));
  assert.deepEqual(keepParts(two, W, H, ({ size }) => size > 1000), rect(0.5, 0.5, 0.9, 0.9));
  assert.deepEqual(bounds(rect(0.5, 0.5, 0.9, 0.9), W, H), { x0: 100, y0: 75, x1: 180, y1: 135 });
  assert.equal(bounds(new Uint8Array(W * H), W, H), null);
});

test('clearing covers the piece and the gap between its legs, and leaves its neighbour', () => {
  const chair = or(rect(0.3, 0.4, 0.5, 0.6), rect(0.3, 0.6, 0.32, 0.8), rect(0.48, 0.6, 0.5, 0.8));
  const table = rect(0.51, 0.5, 0.7, 0.8);
  const m = clearMask(chair, table, W, H);
  chair.forEach((v, i) => v && assert.ok(m[i]));
  assert.ok(m[Math.round(0.7 * H) * W + Math.round(0.4 * W)], 'between the legs');
  assert.ok(!m[Math.round(0.6 * H) * W + Math.round(0.6 * W)], 'the table');
});

test('a sofa cushion nobody named is still sofa, but not where something else is', () => {
  const sofa = minus(rect(0.2, 0.4, 0.8, 0.8), rect(0.4, 0.4, 0.5, 0.6));
  const at = (m, x, y) => m[Math.round(y * H) * W + Math.round(x * W)];
  assert.ok(at(completePiece(sofa, new Uint8Array(W * H), W, H, 'sofa'), 0.45, 0.5));
  assert.ok(!at(completePiece(sofa, rect(0.4, 0.4, 0.5, 0.6), W, H, 'sofa'), 0.45, 0.5));
});

test('further back is smaller, within limits; the floor ends below the horizon', () => {
  const box = { left: 0.4, top: 0.5, right: 0.6, bottom: 0.8 };
  const horizon = horizonOf({ floorTop: 0.55, pieces: [{ label: 'chair', box }] });
  assert.ok(horizon < 0.55);
  assert.ok(Math.abs(placeAt(box, { x: 0.5, foot: 0.8 }, horizon).scale - 1) < 1e-9);
  const back = placeAt(box, { x: 0.5, foot: 0.65 }, horizon), front = placeAt(box, { x: 0.5, foot: 0.95 }, horizon);
  assert.ok(back.scale < 1 && front.scale > 1);
  const wall = placeAt(box, { x: 0.5, foot: 0 }, horizon);
  assert.ok(wall.scale >= MIN_SCALE - 1e-9 && wall.foot > horizon);
  assert.ok(placeAt(box, { x: 0.5, foot: 3 }, horizon).scale <= MAX_SCALE + 1e-9);
});

test('eye level: wall cabinets and hidden feet do not move it (the real lounge, whose lines meet at 0.51 to 0.53)', () => {
  const at = (label, bottom) => ({ label, box: { bottom } });
  const lounge = [at('sofa', 1), at('cabinet', 0.3), at('cabinet', 0.51), at('chair', 0.73), at('chair', 0.7), at('table', 0.68)];
  for (const floorTop of [0.645, null]) {
    const horizon = horizonOf({ floorTop, pieces: lounge });
    assert.ok(Math.abs(horizon - 0.52) < 0.03, `floorTop ${floorTop}: ${horizon}`);
    // The image model drew this chair 1.6 times as big at 0.845.
    const { scale } = placeAt({ left: 0.6, top: 0.55, right: 0.7, bottom: 0.73 }, { x: 0.8, foot: 0.845 }, horizon);
    assert.ok(scale > 1.45 && scale < 1.7, `scale ${scale}`);
    assert.deepEqual(lounge.filter((p) => !standsBelow(p.box, horizon)).map((p) => p.box.bottom), [0.3, 0.51]);
  }
  assert.ok(horizonOf({ floorTop: 0.65, pieces: [at('chair', 0.4)] }) > 0.5, 'a chair seen over a counter');
  assert.ok(horizonOf({ pieces: [at('chair', 0.5)] }) <= 0.4, 'a photo looking down');
});

test('where the floor ends ignores a sliver', () => {
  const floor = or(rect(0, 0.6, 1, 1), rect(0.5, 0.2, 0.52, 0.6));
  assert.ok(Math.abs(floorTopOf(floor, W, H) - 0.6) < 0.01);
  assert.equal(floorTopOf(new Uint8Array(W * H), W, H), null);
});

test('a moved piece keeps its shape; moving or turning it is a change', () => {
  const box = { left: 0.2, top: 0.5, right: 0.7, bottom: 0.75 }, at = { x: 0.45, foot: 0.75, scale: 1 };
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ${b}`);
  for (const k of ['left', 'top', 'right', 'bottom']) near(targetBox(box, at)[k], box[k]);
  const big = targetBox(box, { x: 0.5, foot: 0.9, scale: 2 });
  near(big.right - big.left, 1); near(big.bottom - big.top, 0.5); near(big.bottom, 0.9);
  assert.equal(isChanged(box, at, 0), false);
  assert.equal(isChanged(box, at, 30), true);
  assert.equal(isChanged(box, { ...at, x: 0.5 }, 0), true);
});

test('boxOverlap: the same place, half of it, somewhere else', () => {
  const b = { left: 0, top: 0, right: 0.4, bottom: 0.4 };
  assert.equal(boxOverlap(b, b), 1);
  assert.ok(Math.abs(boxOverlap(b, { ...b, right: 0.2 }) - 0.5) < 1e-9);
  assert.equal(boxOverlap(b, { left: 0.5, top: 0, right: 0.9, bottom: 0.4 }), 0);
});

test("the model's color cast is measured around the mask", () => {
  const mask = rect(0.4, 0.4, 0.6, 0.6);
  const drift = colorDrift(flat(100, 100, 100), paint(flat(110, 95, 100), mask, [0, 0, 0]), mask, W, H);
  const d = driftAt(drift, W / 2, H / 2, [0, 0, 0]);
  assert.deepEqual(d.map(Math.round), [-10, 5, 0]);
});

test('what was drawn is found, and an empty target is noticed', () => {
  const plate = flat(200, 200, 200), box = { x0: 80, y0: 60, x1: 120, y1: 105 };
  const drawn = drawnArea(plate, paint(plate, rect(0.4, 0.4, 0.6, 0.7), [40, 40, 60]), box, W, H);
  assert.ok(drawn.share > 0.8, `share ${drawn.share}`);
  assert.ok(!drawn.mask[5 * W + 5]);
  assert.ok(drawnArea(plate, plate, box, W, H).share < 0.05);
});

test('what was cleared never reaches what must stay', () => {
  const photo = paint(flat(200, 200, 200), rect(0.3, 0.4, 0.5, 0.7), [40, 40, 60]);
  const locked = rect(0.6, 0.4, 0.9, 0.7);
  const asked = clearMask(rect(0.3, 0.4, 0.5, 0.7), locked, W, H);
  const m = clearedArea(photo, paint(flat(200, 200, 200), locked, [0, 0, 0]), asked, locked, W, H);
  assert.ok(m[80 * W + 80]);
  assert.ok(!m[80 * W + 150]);
});

test('soft edges, and a stand-in fill with no trace of what was there', () => {
  const mask = rect(0.4, 0.4, 0.6, 0.6), a = softEdge(mask, W, H, 3);
  assert.equal(a[75 * W + 100], 255);
  assert.equal(a[0], 0);
  assert.ok(a[75 * W + 80] > 0 && a[75 * W + 80] < 255);
  const fill = smoothFill(paint(flat(180, 170, 160), mask, [0, 0, 0]), mask, W, H);
  const c = (Math.floor(75 / fill.step) * fill.w + Math.floor(100 / fill.step)) * 3;
  assert.deepEqual([0, 1, 2].map((k) => Math.round(fill.data[c + k])), [180, 170, 160]);
});
