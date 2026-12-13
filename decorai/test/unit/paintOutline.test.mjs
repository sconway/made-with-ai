// The exact wall for Paint color: browser half (src/paintOutline.js) and server half (lib/paintOutline.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { modelSize, chooseKey, keyMask, components, wallInside, splitWall, paintWall, despill, keyedBase, OUTLINE_KEYS } from '../../src/paintOutline.js';
import { paintOutlinePrompt, readOutlineRequest, OUTLINE_KEYS as SERVER_KEYS } from '../../lib/paintOutline.js';

const W = 80;
const H = 60;
const GREEN = OUTLINE_KEYS.green;

/**
 * A white room: the wall is x 10–69, y 5–49, with a lampshade (x 30–39, y 20–29) in front of it.
 * The beige trim at y 50+ and the ceiling above y 5 are left alone.
 */
function photo() {
    const rgba = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < W * H; i++) {
        const x = i % W, y = Math.floor(i / W);
        const c = y < 5 ? [245, 245, 245] : y >= 50 ? [200, 185, 160] : (x >= 30 && x < 40 && y >= 20 && y < 30) ? [240, 230, 205] : [232, 230, 226];
        rgba.set([...c, 255], i * 4);
    }
    return rgba;
}
const isWall = (x, y) => x >= 10 && x < 70 && y >= 5 && y < 50 && !(x >= 30 && x < 40 && y >= 20 && y < 30);

/** What the model gives back: the wall in key green, darker to the right (its light), with the shade glowing a little green. */
function repaint() {
    const rgba = photo();
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const o = (y * W + x) * 4;
        if (isWall(x, y)) rgba.set([20, 230 - x, 25], o);
        else if (x >= 30 && x < 40 && y >= 20 && y < 30) rgba.set([215, 240, 190], o); // green spill on the shade
    }
    // Three speckles the model left unpainted, and a stray green patch on the trim, away from the selection.
    for (const [x, y] of [[50, 10], [51, 10], [20, 40]]) rgba.set([232, 230, 226], (y * W + x) * 4);
    for (let y = 53; y < 57; y++) for (let x = 2; x < 8; x++) rgba.set([30, 220, 40], (y * W + x) * 4);
    return rgba;
}

/** The tap's selection: most of the wall, missing its left part and the top rows. */
function selection() {
    const sel = new Uint8ClampedArray(W * H);
    for (let y = 12; y < 48; y++) for (let x = 22; x < 66; x++) sel[y * W + x] = 255;
    return sel;
}

test('the model is sent the output shape nearest the photo, so it has no reason to reframe it', () => {
    assert.equal(modelSize(1000, 667).size, '1536x1024');
    assert.equal(modelSize(640, 360).size, '1536x1024');
    assert.equal(modelSize(3024, 4032).size, '1024x1536');
    assert.equal(modelSize(1200, 1100).size, '1024x1024');
});

test('the key is the color the photo has least of', () => {
    const rgba = photo();
    assert.equal(chooseKey(rgba, W * H), 'green');
    // A big plant: green would be confused with it.
    for (let i = 0; i < W * H / 2; i++) rgba.set([60, 140, 50, 255], i * 4);
    assert.equal(chooseKey(rgba, W * H), 'blue');
});

test('only what changed to the key color counts as repainted', () => {
    const orig = photo();
    const m = keyMask(orig, repaint(), W * H, GREEN);
    assert.equal(m[20 * W + 15], 1, 'the wall');
    assert.equal(m[2 * W + 15], 0, 'the ceiling, untouched');
    assert.equal(m[25 * W + 35], 0, 'a shade with a little green on it is not the wall');
    // Something already green in the photo, unchanged, is not the wall either.
    const plant = photo(); plant.set([30, 220, 40, 255], (55 * W + 75) * 4);
    const again = plant.slice(); assert.equal(keyMask(plant, again, W * H, GREEN)[55 * W + 75], 0);
});

test('connected parts are labeled, with their size and whether they touch the border', () => {
    const m = new Uint8Array(W * H);
    for (let y = 1; y < 4; y++) for (let x = 1; x < 4; x++) m[y * W + x] = 1; // 9, not on the border
    m[0] = 1; // 1, on the border
    const { label, sizes, border } = components(m, W, H, 1);
    assert.deepEqual(sizes.slice().sort((a, b) => a - b), [1, 9]);
    assert.equal(border[label[0]], true);
    assert.equal(border[label[2 * W + 2]], false);
});

test('the wall is the whole repainted wall, not just what was tapped, around the lamp, without strays', () => {
    const inside = wallInside(photo(), repaint(), selection(), W, H, GREEN);
    const v = (x, y) => inside[y * W + x];
    assert.equal(v(12, 7), 1, 'the part the tap missed');
    assert.equal(v(68, 48), 1, 'its far corner');
    assert.equal(v(50, 10), 1, 'a speckle is filled');
    assert.equal(v(35, 25), 0, 'not the lampshade');
    assert.equal(v(5, 55), 0, 'not a stray patch away from the selection');
    assert.equal(v(15, 2), 0, 'not the ceiling');
    assert.equal(v(15, 52), 0, 'not the trim');
});

test('when the model painted something other than the selection, there is no wall', () => {
    const base = photo();
    for (let y = 53; y < 58; y++) for (let x = 2; x < 60; x++) base.set([30, 220, 40], (y * W + x) * 4);
    assert.equal(wallInside(photo(), base, selection(), W, H, GREEN), null);
    assert.equal(splitWall(photo(), base, selection(), W, H, GREEN), null);
});

test('the repaint is used around the wall only, however much of the photo the wall is', () => {
    // A wall that is most of the photo (x 0–69, y 0–49): a general "what changed" composite saw no change here.
    const orig = photo();
    const raw = orig.slice();
    for (let y = 0; y < 50; y++) for (let x = 0; x < 70; x++) {
        if (!(x >= 30 && x < 40 && y >= 20 && y < 30)) raw.set([20, 230 - x, 25], (y * W + x) * 4);
    }
    // The model also redrew the trim far from the wall, a little darker.
    for (let y = 56; y < H; y++) for (let x = 0; x < W; x++) raw.set([180, 165, 140], (y * W + x) * 4);
    const base = keyedBase(orig, raw, selection(), W, H, GREEN);
    const at = (x, y) => Array.from(base.slice((y * W + x) * 4, (y * W + x) * 4 + 3));
    assert.deepEqual(at(5, 5), Array.from(raw.slice((5 * W + 5) * 4, (5 * W + 5) * 4 + 3)), 'the wall, as the model painted it');
    assert.deepEqual(at(10, 58), [200, 185, 160], 'the trim far away, as it was');
    assert.deepEqual(at(35, 25), [240, 230, 205], 'the lampshade, as it was');
    const split = splitWall(orig, base, selection(), W, H, GREEN);
    assert.equal(split.alpha[5 * W + 5], 1, 'the wall the tap missed is wall');
    assert.equal(split.alpha[58 * W + 10], 0);
    assert.equal(keyedBase(orig, orig.slice(), selection(), W, H, GREEN), null, 'nothing painted: no wall');
});

/** The repaint with a soft left edge: column 9 is half key paint, half the wall beside it, as a model draws an edge. */
function softRepaint() {
    const rgba = repaint();
    for (let y = 5; y < 50; y++) rgba.set([126, 200, 126], (y * W + 9) * 4);
    return rgba;
}

test('painted, the wall takes the chosen color in its own light, around the lamp', () => {
    const split = splitWall(photo(), softRepaint(), selection(), W, H, GREEN);
    const out = paintWall(split, '#6D8299');
    const at = (x, y) => Array.from(out.slice((y * W + x) * 4, (y * W + x) * 4 + 3));
    // Slate blue where the wall is typically lit, darker where the model's light was.
    const [r, g, b] = at(15, 30);
    assert.ok(b > g && g > r, `wall ${at(15, 30)}`);
    assert.ok(at(65, 30)[2] < b, 'darker to the right');
    assert.equal(split.alpha[25 * W + 35], 0, 'not the lampshade');
    assert.deepEqual(at(15, 55), [200, 185, 160], 'the trim as it was');
});

test('an edge pixel is unmixed: half the color, half what is beside the wall, never dark and never green', () => {
    const split = splitWall(photo(), softRepaint(), selection(), W, H, GREEN);
    const a = split.alpha[30 * W + 9];
    assert.ok(a > 0.35 && a < 0.65, `alpha ${a}`);
    // What's beside the wall there: its own color, with no key left in it.
    const f = Array.from(split.fg.slice((30 * W + 9) * 4, (30 * W + 9) * 4 + 3));
    f.forEach((v, i) => assert.ok(Math.abs(v - [232, 230, 226][i]) <= 12, `fg ${f}`));
    const out = paintWall(split, '#6D8299');
    const px = Array.from(out.slice((30 * W + 9) * 4, (30 * W + 9) * 4 + 3));
    const inner = Array.from(out.slice((30 * W + 11) * 4, (30 * W + 11) * 4 + 3));
    // Between the paint and the wall beside it, channel by channel: no dark line.
    px.forEach((v, i) => assert.ok(v >= Math.min(inner[i], [232, 230, 226][i]) - 6 && v <= Math.max(inner[i], [232, 230, 226][i]) + 6, `edge ${px}, paint ${inner}`));
    // And nowhere outside the wall is green.
    for (let i = 0; i < W * H; i++) {
        if (split.alpha[i] === 1) continue;
        const x = i % W, y = Math.floor(i / W);
        if (x >= 2 && x < 8 && y >= 53 && y < 57) continue; // the stray patch is outside the composite in the app
        const o = i * 4;
        assert.ok(out[o + 1] - Math.max(out[o], out[o + 2]) < 12, `green at (${x},${y}): ${Array.from(out.slice(o, o + 3))}`);
    }
});

test('wall lit yellow-green by a lamp is still wall, and something that color on its own is not', () => {
    const raw = repaint();
    // Light above the shade, falling off; and the same color alone on the trim.
    for (let y = 12; y < 20; y++) for (let x = 31; x < 39; x++) raw.set(y < 16 ? [140, 255, 30] : [190, 255, 90], (y * W + x) * 4);
    for (let y = 53; y < 57; y++) for (let x = 60; x < 66; x++) raw.set([190, 255, 90], (y * W + x) * 4);
    const inside = wallInside(photo(), raw, selection(), W, H, GREEN);
    assert.equal(inside[14 * W + 35], 1, 'lit a little');
    assert.equal(inside[18 * W + 35], 1, 'right by the lamp');
    assert.equal(inside[25 * W + 35], 0, 'the shade itself');
    assert.equal(inside[55 * W + 63], 0, 'the same color, away from the wall');
});

test('a thin black frame between the wall and a white picture stays black', () => {
    const draw = (rgba) => { for (let y = 20; y < 36; y++) for (let x = 50; x < 64; x++) rgba.set(x < 52 || x >= 62 || y < 22 || y >= 34 ? [25, 22, 20] : [240, 240, 238], (y * W + x) * 4); return rgba; };
    const orig = draw(photo());
    const split = splitWall(orig, draw(repaint()), selection(), W, H, GREEN);
    const out = paintWall(split, '#C9A08E');
    for (const [x, y] of [[50, 28], [51, 28], [57, 20], [57, 21], [63, 28]]) {
        const px = Array.from(out.slice((y * W + x) * 4, (y * W + x) * 4 + 3));
        assert.ok(Math.max(...px) < 70, `the frame at ${x},${y}: ${px}`);
    }
});

test('taking the spill out leaves what was green in the photo green', () => {
    const orig = photo();
    orig.set([60, 140, 50], (55 * W + 75) * 4); // a plant on the trim
    const base = orig.slice();
    base.set([150, 245, 120], (25 * W + 35) * 4); // the shade, with green spill
    const alpha = new Uint8ClampedArray(W * H);
    despill(base, orig, alpha, W * H, GREEN);
    assert.deepEqual(Array.from(base.slice((55 * W + 75) * 4, (55 * W + 75) * 4 + 3)), [60, 140, 50], 'the plant');
    const [r, g, b] = base.slice((25 * W + 35) * 4, (25 * W + 35) * 4 + 3);
    assert.ok(g - Math.max(r, b) < 30, `the shade, less green: ${[r, g, b]}`);
});

test('the server and the browser agree on the key colors', () => {
    for (const [name, rgb] of Object.entries(OUTLINE_KEYS)) {
        const hex = `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
        assert.equal(SERVER_KEYS[name].hex, hex, name);
    }
});

test('the outline prompt is fixed: it names the key color and nothing from the browser', () => {
    const p = paintOutlinePrompt('blue');
    assert.match(p, /chroma-key blue/);
    assert.match(p, /#0047FF/);
    assert.match(p, /Remove the magenta marker/);
    assert.equal(paintOutlinePrompt('nonsense'), paintOutlinePrompt('green'));
});

test('an outline request is checked: a data URL, a model size and a known key', () => {
    const image = `data:image/jpeg;base64,${Buffer.from('jpeg').toString('base64')}`;
    const ok = readOutlineRequest({ image, size: '1536x1024', key: 'blue' });
    assert.equal(ok.ok, true);
    assert.equal(ok.mime, 'image/jpeg');
    assert.equal(ok.buf.toString(), 'jpeg');
    assert.equal(readOutlineRequest({ image, size: '1536x1024' }).key, 'green');
    assert.equal(readOutlineRequest({ image: 'https://example.com/a.jpg', size: '1536x1024' }).ok, false);
    assert.equal(readOutlineRequest({ image, size: '4096x4096' }).ok, false);
    assert.equal(readOutlineRequest({ image, size: '1536x1024', key: 'red' }).ok, false);
    assert.equal(readOutlineRequest({ image, size: '1536x1024', key: 'constructor' }).ok, false);
    assert.equal(readOutlineRequest({ image: `data:image/png;base64,${'A'.repeat(5 * 1024 * 1024)}`, size: '1024x1024' }).status, 413);
    assert.equal(readOutlineRequest(null).ok, false);
});
