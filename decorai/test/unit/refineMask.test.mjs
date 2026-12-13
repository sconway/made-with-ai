// Snapping an outline to the photo's edges (src/refineMask.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boxMean, refineAlpha, growAlpha, holes, fitSurface, traceLoops, fillLoops, straightenMask, squareOpening, dropWedges } from '../../src/refineMask.js';
import { isFurniture, isOpening } from '../../src/segments.js';
import { drawEdge } from '../../src/maskEditor.js';

const W = 80;
const H = 40;
/** A light wall (x < 50) meeting dark trim (x ≥ 50), with a little noise. */
function photo() {
  const rgba = new Uint8ClampedArray(W * H * 4);
  let seed = 7;
  const noise = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31 - 0.5) * 6;
  for (let i = 0; i < W * H; i++) {
    const x = i % W;
    const v = (x < 50 ? 225 : 90) + noise();
    rgba.set([v, v * 0.97, v * 0.92, 255], i * 4);
  }
  return rgba;
}
/** The model's outline: meant to stop at x = 50, but wobbling between 46 and 54 in blocks. */
function coarseMask() {
  const alpha = new Uint8ClampedArray(W * H);
  for (let y = 0; y < H; y++) {
    const edge = Math.floor(y / 8) % 2 ? 54 : 46;
    for (let x = 0; x < edge; x++) alpha[y * W + x] = 255;
  }
  return alpha;
}

test('box means are exact, borders included', () => {
  const src = Float32Array.from({ length: 12 }, (_, i) => i);
  const m = boxMean(src, 4, 3, 1);
  // Corner (0,0): mean of 0,1,4,5.
  assert.equal(m[0], 2.5);
  // Middle (1,1): mean of 0,1,2,4,5,6,8,9,10.
  assert.equal(m[5], 5);
});

test('a wobbly edge snaps to the edge in the photo', () => {
  const out = refineAlpha(photo(), coarseMask(), W, H, { radius: 8 });
  for (let y = 4; y < H - 4; y++) {
    // Over the trim the wall's outline had crept onto: out.
    for (let x = 51; x < 55; x++) assert.ok(out[y * W + x] < 40, `(${x},${y}) ${out[y * W + x]}`);
    // On the wall the outline had stopped short of: in.
    for (let x = 44; x < 49; x++) assert.ok(out[y * W + x] > 215, `(${x},${y}) ${out[y * W + x]}`);
  }
});

test('where the photo is flat, the mask stays as it was', () => {
  const rgba = new Uint8ClampedArray(W * H * 4).fill(200);
  const alpha = coarseMask();
  const out = refineAlpha(rgba, alpha, W, H, { radius: 8 });
  // Well inside and well outside are unchanged.
  for (let y = 0; y < H; y++) {
    assert.equal(out[y * W + 10], 255);
    assert.equal(out[y * W + 75], 0);
  }
});

/** A cream wall under a brown beam (y < 6), over a darker floor (y ≥ 34); a chair (blocked) at x 30–40, y 20–34. */
function room() {
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    const x = i % W, y = Math.floor(i / W);
    // The wall darkens gently to the right, as walls do.
    const c = y < 6 ? [120, 80, 50] : y >= 34 ? [150, 110, 80] : [236 - x * 0.3, 230 - x * 0.3, 218 - x * 0.3];
    rgba.set([...c, 255], i * 4);
  }
  const blocked = new Uint8Array(W * H);
  for (let y = 20; y < 34; y++) for (let x = 30; x < 40; x++) blocked[y * W + x] = 1;
  return { rgba, blocked };
}

test('a wall grows into the strip the model missed, up to the beam and the floor, around what is in front of it', () => {
  const { rgba, blocked } = room();
  // The model's wall: y 10–28 only, x 0–60.
  const alpha = new Uint8ClampedArray(W * H);
  for (let y = 10; y < 28; y++) for (let x = 0; x < 60; x++) alpha[y * W + x] = 255;
  const out = growAlpha(rgba, alpha, blocked, W, H, { maxDist: 15 });
  const v = (x, y) => out[y * W + x];
  assert.equal(v(20, 6), 255, 'up to the beam');
  assert.equal(v(20, 5), 0, 'not the beam');
  assert.equal(v(20, 33), 255, 'down to the floor');
  assert.equal(v(20, 34), 0, 'not the floor');
  assert.equal(v(35, 30), 0, 'not the chair');
  assert.equal(v(70, 15), 255, 'along the wall, within reach');
  // Beyond reach it stops: 15 steps from x = 59.
  assert.equal(v(74, 15), 255);
  assert.equal(v(75, 15), 0);
});

test('growth stays inside the wall when the photo is a different color next to it', () => {
  const { rgba } = room();
  for (let y = 6; y < 34; y++) for (let x = 50; x < W; x++) rgba.set([90, 110, 150], (y * W + x) * 4); // a blue door, no edge line
  const alpha = new Uint8ClampedArray(W * H);
  for (let y = 10; y < 28; y++) for (let x = 0; x < 45; x++) alpha[y * W + x] = 255;
  // Even with no step at all, the door's color is not the wall's.
  const out = growAlpha(rgba, alpha, null, W, H, { maxDist: 30, step: 255 });
  assert.equal(out[15 * W + 49], 255);
  assert.equal(out[15 * W + 50], 0);
});

test('a hole the model left in the wall (a lampshade in front of it) is not grown into', () => {
  const { rgba } = room();
  const alpha = new Uint8ClampedArray(W * H);
  for (let y = 8; y < 30; y++) for (let x = 0; x < 60; x++) alpha[y * W + x] = 255;
  for (let y = 14; y < 20; y++) for (let x = 20; x < 26; x++) alpha[y * W + x] = 0; // the shade: wall-colored, but left out
  const h = holes(alpha, W, H);
  assert.equal(h[16 * W + 22], 1);
  assert.equal(h[2 * W + 22], 0, 'what reaches the border is not a hole');
  const out = growAlpha(rgba, alpha, null, W, H, { maxDist: 15 });
  assert.equal(out[16 * W + 22], 0, 'the shade stays out');
  assert.equal(out[7 * W + 22], 255, 'the outer edge still grows');
});

test('a lampshade a little brighter and warmer than the wall beside it is not grown onto, even with no edge line', () => {
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) rgba.set([220, 215, 209, 255], i * 4);
  // The shade, x 40–50, y 10–20, shading softly into the wall over 4 px.
  for (let y = 6; y < 24; y++) for (let x = 36; x < 54; x++) {
    const inside = Math.min(x - 36, 53 - x, y - 6, 23 - y);
    const t = Math.min(1, Math.max(0, inside / 4));
    rgba.set([220 + 28 * t, 215 + 25 * t, 209 + 16 * t, 255], (y * W + x) * 4);
  }
  // The model's wall: everything left of x = 30.
  const alpha = new Uint8ClampedArray(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < 30; x++) alpha[y * W + x] = 255;
  const out = growAlpha(rgba, alpha, null, W, H, { maxDist: 40, step: 10 });
  assert.equal(out[15 * W + 34], 255, 'the wall beside it');
  assert.equal(out[15 * W + 45], 0, 'not the shade');
});

test('a fitted wall has a crisp edge, one pixel of blend, on the edge in the photo', () => {
  const out = fitSurface(photo(), coarseMask(), null, W, H, { radius: 8 });
  for (let y = 4; y < H - 4; y++) {
    const row = Array.from(out.slice(y * W + 44, y * W + 56));
    // Solid up to the edge, nothing past it, and a blend no wider than three pixels.
    assert.deepEqual(row.slice(0, 4), [255, 255, 255, 255], `row ${y}: ${row}`);
    assert.deepEqual(row.slice(9), [0, 0, 0], `row ${y}: ${row}`);
    assert.ok(row.filter((v) => v > 0 && v < 255).length <= 3, `row ${y}: ${row}`);
  }
});

test('what was cut out of a fitted wall stays out', () => {
  const rgba = new Uint8ClampedArray(W * H * 4).fill(200);
  const alpha = new Uint8ClampedArray(W * H).fill(255);
  const blocked = new Uint8Array(W * H);
  for (let y = 10; y < 20; y++) for (let x = 10; x < 20; x++) { alpha[y * W + x] = 0; blocked[y * W + x] = 1; }
  const out = fitSurface(rgba, alpha, blocked, W, H, { radius: 8 });
  assert.equal(out[15 * W + 15], 0);
  assert.equal(out[15 * W + 30], 255);
});

test('tracing and filling a mask gives it back, holes and touching corners included', () => {
  const w = 30, h = 20;
  const inside = new Uint8Array(w * h);
  for (let y = 2; y < 18; y++) for (let x = 2; x < 25; x++) inside[y * w + x] = 1;
  for (let y = 6; y < 10; y++) for (let x = 8; x < 14; x++) inside[y * w + x] = 0; // a hole
  inside[0] = 1; inside[w + 1] = 1; // two pixels touching at a corner
  const loops = traceLoops(inside, w, h);
  assert.deepEqual(Array.from(fillLoops(loops, w, h)), Array.from(inside));
});

test('a wobbly edge is straightened, and a real corner stays a corner', () => {
  const w = 120, h = 80;
  const inside = new Uint8Array(w * h);
  // A wall from x = 10 to a wobbling right edge near x = 90 (±3 px), from y = 10 to 70.
  for (let y = 10; y < 70; y++) {
    const edge = 90 + Math.round(3 * Math.sin(y / 3));
    for (let x = 10; x < edge; x++) inside[y * w + x] = 1;
  }
  const out = straightenMask(inside, w, h, 6);
  const rights = [];
  for (let y = 12; y < 68; y++) { let x = w - 1; while (x > 0 && !out[y * w + x]) x--; rights.push(x); }
  // The traced edge spans 87–93; straightened, it's one line (a pixel of slope at most).
  assert.ok(Math.max(...rights) - Math.min(...rights) <= 2, `right edge ${Math.min(...rights)}–${Math.max(...rights)}`);
  // The corners are where they were, give or take a pixel or two of rounding.
  for (const [x, y] of [[12, 12], [12, 67], [84, 12], [83, 67]]) assert.equal(out[y * w + x], 1, `(${x},${y}) in`);
  for (const [x, y] of [[9, 9], [9, 70], [95, 9], [95, 70]]) assert.equal(out[y * w + x], 0, `(${x},${y}) out`);
});

test('a nearly vertical edge (a corner the model drew leaning) is made vertical', () => {
  const w = 120, h = 100;
  const inside = new Uint8Array(w * h);
  // The left edge leans 8 px over 80 rows (about 6°).
  for (let y = 10; y < 90; y++) for (let x = 20 + Math.round((y - 10) / 10); x < 100; x++) inside[y * w + x] = 1;
  const out = straightenMask(inside, w, h, 6);
  const lefts = [];
  for (let y = 14; y < 86; y++) { let x = 0; while (x < w && !out[y * w + x]) x++; lefts.push(x); }
  assert.ok(Math.max(...lefts) - Math.min(...lefts) <= 1, `left edge ${Math.min(...lefts)}–${Math.max(...lefts)}`);
});

test('on a plain wall a fitted corner stays square', () => {
  const w = 80, h = 60;
  const rgba = new Uint8ClampedArray(w * h * 4).fill(220);
  const alpha = new Uint8ClampedArray(w * h);
  for (let y = 10; y < 50; y++) for (let x = 10; x < 60; x++) alpha[y * w + x] = 255;
  // Everything around it is something else (another wall, the ceiling): nothing to grow into.
  const blocked = Uint8Array.from(alpha, (v) => (v ? 0 : 1));
  const out = fitSurface(rgba, alpha, blocked, w, h, { radius: 8 });
  assert.equal(out[11 * w + 11], 255, 'just inside the corner is in');
  assert.ok(out[9 * w + 9] < 40, 'just outside it, at most a trace of blend');
  assert.equal(out[8 * w + 8], 0);
  assert.equal(out[30 * w + 58], 255);
  assert.ok(out[30 * w + 60] < 100);
});

/**
 * A white wall (x < 360, y >= 120) under a ceiling a shade brighter, beside a
 * return wall a shade darker: faint edges, as white rooms have. The model's
 * outline wobbles 2 px either way and cuts the top-right corner off on a
 * diagonal.
 */
function whiteRoom() {
  const w = 600, h = 400;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const x = i % w, y = Math.floor(i / w);
    const v = y < 120 ? 236 : x >= 360 ? 206 : 222;
    rgba.set([v, v, v, 255], i * 4);
  }
  const alpha = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const top = 120 + Math.round(2 * Math.sin(x / 9)), right = 360 + Math.round(2 * Math.sin(y / 11));
      if (y >= top && x < right && x - y <= 225) alpha[y * w + x] = 255; // the corner cut off, 20 px across
    }
  }
  return { w, h, rgba, alpha };
}

test('a wall\'s long edges are drawn as exact lines on the photo\'s edges, and a cut-off corner is squared', () => {
  const { w, h, rgba, alpha } = whiteRoom();
  const blocked = Uint8Array.from(alpha, (v) => (v ? 0 : 1)); // the ceiling and the return wall were outlined
  const out = fitSurface(rgba, alpha, blocked, w, h);
  // The top edge: one straight line at y = 120 across the wall.
  for (let x = 20; x < 320; x += 23) {
    assert.ok(out[121 * w + x] > 200, `(${x}, 121) in: ${out[121 * w + x]}`);
    assert.ok(out[118 * w + x] < 60, `(${x}, 118) out: ${out[118 * w + x]}`);
  }
  // The right edge: straight at x = 360, top to bottom.
  for (let y = 170; y < 390; y += 19) {
    assert.ok(out[y * w + 358] > 200, `(358, ${y}) in: ${out[y * w + 358]}`);
    assert.ok(out[y * w + 362] < 60, `(362, ${y}) out: ${out[y * w + 362]}`);
  }
  // The corner the model cut off is wall again, square.
  assert.ok(out[122 * w + 357] > 200, `corner: ${out[122 * w + 357]}`);
});

test('beside furniture, an edge follows the outline, not a line through it', () => {
  const { w, h, rgba, alpha } = whiteRoom();
  // A cabinet outlined over the wall's right part: its edges aren't the wall's.
  const furniture = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 340; x < w; x++) furniture[y * w + x] = 1;
  const blocked = Uint8Array.from(alpha, (v) => (v ? 0 : 1));
  const out = fitSurface(rgba, alpha, blocked, w, h, { furniture });
  // The corner stays cut off where the cabinet is.
  assert.ok(out[122 * w + 357] < 60, `corner: ${out[122 * w + 357]}`);
  assert.equal(isFurniture('cabinet'), true);
  assert.equal(isFurniture('door frame'), false);
});

test('white trim on a white wall (no edge in the photo): the edge is the model\'s line, straight, not its wobble', () => {
  const { w, h, rgba, alpha } = whiteRoom();
  // The ceiling (crown, a casing) the same white as the wall: nothing in the photo to snap to.
  for (let i = 0; i < w * 120; i++) rgba.set([222, 222, 222, 255], i * 4);
  const blocked = Uint8Array.from(alpha, (v) => (v ? 0 : 1));
  const out = fitSurface(rgba, alpha, blocked, w, h);
  const tops = [];
  for (let x = 20; x < 320; x += 7) {
    let y = 100;
    while (y < 140 && out[y * w + x] < 128) y++;
    tops.push(y);
  }
  // The model's outline wobbled 4 px; the fitted edge is one straight row.
  assert.ok(Math.max(...tops) - Math.min(...tops) <= 1, `top edge rows: ${Math.min(...tops)}–${Math.max(...tops)}`);
  assert.ok(Math.abs(tops[0] - 120) <= 2, `top edge at ${tops[0]}`);
});

test('specks are cleaned up: a fleck outside the wall goes, a pinhole in it is filled', () => {
  const { w, h, rgba, alpha } = whiteRoom();
  for (let y = 60; y < 64; y++) for (let x = 200; x < 204; x++) alpha[y * w + x] = 255; // a fleck up on the ceiling
  for (let y = 250; y < 254; y++) for (let x = 200; x < 204; x++) alpha[y * w + x] = 0; // a pinhole in the wall
  const blocked = Uint8Array.from(alpha, (v) => (v ? 0 : 1));
  const out = fitSurface(rgba, alpha, blocked, w, h);
  assert.ok(out[61 * w + 201] < 60, `fleck: ${out[61 * w + 201]}`);
  assert.ok(out[251 * w + 201] > 200, `pinhole: ${out[251 * w + 201]}`);
});

test('a window frame the model drew in part is cut as the whole four-sided frame; a spur doesn\'t count', () => {
  const w = 120, h = 80;
  const m = new Uint8Array(w * h);
  // A frame (a ring 4 px wide) x 20–99, y 16–69, whose top right the model missed, and a 1 px spur up from its top.
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const inBox = x >= 20 && x < 100 && y >= 16 && y < 70;
      const ring = inBox && (x < 24 || x >= 96 || y < 20 || y >= 66);
      if (ring && !(x >= 60 && y < 30)) m[y * w + x] = 1;
      if (x === 40 && y >= 4 && y < 16) m[y * w + x] = 1;
    }
  }
  const q = squareOpening(m, w, h);
  assert.ok(q, 'shaped');
  for (const [x, y] of [[22, 17], [80, 17], [98, 17], [60, 40], [98, 68]]) assert.equal(q[y * w + x], 1, `(${x}, ${y}) in`);
  for (const [x, y] of [[40, 8], [80, 14], [18, 40], [101, 40], [60, 71]]) assert.equal(q[y * w + x], 0, `(${x}, ${y}) out`);
  assert.equal(isOpening('door frame'), true);
  assert.equal(isOpening('sofa'), false);
});

test('an outline that isn\'t four-sided (a gable window\'s triangle) isn\'t made into one', () => {
  const w = 100, h = 100;
  const m = new Uint8Array(w * h);
  for (let y = 10; y < 90; y++) for (let x = 10; x < 90; x++) if (Math.abs(x - 50) <= (y - 10) / 2) m[y * w + x] = 1;
  assert.equal(squareOpening(m, w, h), null);
});

test('with the furniture known, a wall\'s short edges away from it are straight even where the photo has no edge', () => {
  const { w, h, rgba, alpha } = whiteRoom();
  // A short notch down from the top (a casing the model half missed), its bottom ragged, on plain wall.
  for (let y = 120; y < 160; y++) for (let x = 100; x < 126; x++) if (y < 150 + (x % 4 < 2 ? 0 : 3)) alpha[y * w + x] = 0;
  const blocked = Uint8Array.from(alpha, (v) => (v ? 0 : 1));
  const rows = (out) => {
    const r = [];
    for (let x = 104; x < 122; x++) { let y = 140; while (y < 170 && out[y * w + x] < 128) y++; r.push(y); }
    return Math.max(...r) - Math.min(...r);
  };
  const spread = rows(fitSurface(rgba, alpha, blocked, w, h, { furniture: new Uint8Array(w * h) }));
  assert.ok(spread <= 1, `the notch's bottom spans ${spread} rows`);
});

test('the selection\'s outline is smooth along a slanted edge (no staircase)', () => {
  const w = 80, h = 40;
  const src = new Uint8ClampedArray(w * h * 4);
  // A selection whose top edge slants: y = 10 + x / 8, alpha anti-aliased one pixel.
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const e = 10 + x / 8;
    src[(y * w + x) * 4 + 3] = Math.round(255 * Math.max(0, Math.min(1, y + 0.5 - e + 0.5)));
  }
  const out = new Uint8ClampedArray(w * h * 4);
  drawEdge(src, w, h, out);
  // Down each column the dark line's weight centres just above the edge, rising smoothly with x.
  const centres = [];
  for (let x = 8; x < 72; x++) {
    let sum = 0, wt = 0;
    for (let y = 2; y < h - 2; y++) { const o = (y * w + x) * 4; const dark = (255 - out[o]) / 206 * out[o + 3]; sum += dark * y; wt += dark; }
    centres.push(sum / wt);
  }
  for (let i = 1; i < centres.length; i++) {
    const step = centres[i] - centres[i - 1];
    assert.ok(step > -0.1 && step < 0.35, `column ${i + 8}: the line moves ${step.toFixed(2)} px`);
  }
});

test('a wall the model ended in a straight line does not spill onto a ledge the same pale stone below it', () => {
  // A stone wall over a bench top a shade darker, softly shadowed, no edge line.
  const w = 240, h = 160;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const y = Math.floor(i / w);
    const t = Math.min(1, Math.max(0, (y - 98) / 6));
    rgba.set([194 - 12 * t, 192 - 12 * t, 196 - 14 * t, 255], i * 4);
  }
  // The model's wall: x 40–200, down to y 100, its bottom a straight line.
  const alpha = new Uint8ClampedArray(w * h);
  for (let y = 10; y < 100; y++) for (let x = 40; x < 200; x++) alpha[y * w + x] = 255;
  const out = fitSurface(rgba, alpha, null, w, h);
  for (const x of [60, 120, 180]) {
    assert.equal(out[95 * w + x], 255, `the wall at x ${x}`);
    assert.equal(out[104 * w + x], 0, `not the ledge at x ${x}`);
  }
});

test('a straight line cut deep into a thing outlined is taken back out; a sliver along a ragged outline stays', () => {
  const w = 60, h = 40;
  const mask = new Float32Array(w * h);
  const things = new Uint8Array(w * h);
  // A picture (x 30–50, y 5–25) the fitted wall cut a 10 px corner into...
  for (let y = 5; y < 25; y++) for (let x = 30; x < 50; x++) things[y * w + x] = 1;
  for (let y = 15; y < 25; y++) for (let x = 30; x < 40; x++) mask[y * w + x] = 1;
  // ...and a lamp (y 30–40) whose ragged top the wall's line runs 2 px into.
  for (let y = 30; y < h; y++) for (let x = 0; x < 25; x++) { things[y * w + x] = 1; if (y < 32) mask[y * w + x] = 1; }
  dropWedges(mask, (i) => things[i] === 1, w, h, 4);
  assert.equal(mask[20 * w + 35], 0, 'the corner cut into the picture');
  assert.equal(mask[16 * w + 31], 0, 'all of it');
  assert.equal(mask[31 * w + 10], 1, 'the sliver along the lamp');
});
