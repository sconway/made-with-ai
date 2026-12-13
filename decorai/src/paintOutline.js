// The exact wall for Paint color (server: lib/paintOutline.js).
//
// A tap's outline is close but never exact: the segmentation model's edges
// wander, and it sometimes leaves part of a wall out or takes in something
// beside it. So the marked photo goes to the image model, which repaints the
// whole wall in a bright key color, light and shadow kept. That repaint is
// put back into the photo like any region edit (only what changed is taken),
// and the wall is found IN IT: the key color can't be mistaken for anything
// in the room, and the edges are the model's own, so nothing has to line up
// across two pictures. (An outline taken from the repaint and applied to the
// original photo didn't: the model redraws a lamp or a molding a few pixels
// differently, and the edge went ragged there.)
//
// Every color is then painted over that wall in the browser, so the chosen
// color is exact and trying another is instant and free. The wall is keyed
// out like a green screen: each edge pixel is unmixed into how much of it is
// wall and what the rest is, and the color goes in by that share (splitWall),
// so edges stay as the model drew them, with no dark or green fringe.

import { boxMean } from './refineMask.js';
import { TO_LINEAR, toSrgb, luma, parseHex, areaReference } from './paintColor.js';

/** Must match lib/paintOutline.js OUTLINE_KEYS. */
export const OUTLINE_KEYS = { green: [0, 255, 0], blue: [0, 71, 255] };

/** The output shapes gpt-image takes. The photo is stretched to the nearest, so the model has no reason to reframe it. */
export const MODEL_SIZES = [[1024, 1024], [1536, 1024], [1024, 1536]];

/** How much a pixel must differ from the photo to count as repainted (0–255, any channel). */
export const CHANGED = 30;
/** How closely a pixel's color must point the key's way (cosine of the chroma angle). */
export const KEY_ANGLE = 0.9;
/** The same where it touches key paint already found: a lamp's warm light turns green paint yellow-green. */
export const KEY_ANGLE_LIT = 0.7;
/** How strong its color must be, as a share of the key's. */
export const KEY_STRENGTH = 0.35;
/** Gaps in the outline smaller than this share of the photo are filled (speckle, not a lampshade). */
export const SPECKLE_SHARE = 0.0002;
/** A part of the model's paint is kept only if the selection covers this share of it. */
export const ANCHOR_SHARE = 0.05;
/** At least this share of the selection must have been repainted, or the model missed. */
export const MIN_COVERED = 0.3;

/** The model output size nearest the photo's shape: { w, h, size: '1536x1024' }. */
export function modelSize(W, H) {
    const r = Math.log(W / H);
    let best = MODEL_SIZES[0];
    for (const s of MODEL_SIZES) if (Math.abs(Math.log(s[0] / s[1]) - r) < Math.abs(Math.log(best[0] / best[1]) - r)) best = s;
    return { w: best[0], h: best[1], size: `${best[0]}x${best[1]}` };
}

/** A color minus its gray: which way and how strongly it's colored. */
function chroma(r, g, b) {
    const m = (r + g + b) / 3;
    return [r - m, g - m, b - m];
}
const norm = (c) => Math.hypot(c[0], c[1], c[2]);

/** True when rgb points the key's way, strongly enough to be the key paint. */
function isKeyColor(r, g, b, k, kn, strength = KEY_STRENGTH, angle = KEY_ANGLE) {
    const c = chroma(r, g, b);
    const cn = norm(c);
    return cn >= strength * kn && (c[0] * k[0] + c[1] * k[1] + c[2] * k[2]) / (cn * kn) > angle;
}

/** The key the photo has least of (a plant is green, the sky through a window blue), so the repaint can't be confused with it. */
export function chooseKey(rgba, n) {
    let best = 'green', least = Infinity;
    for (const [name, key] of Object.entries(OUTLINE_KEYS)) {
        const k = chroma(...key), kn = norm(k);
        let count = 0;
        for (let i = 0; i < n; i += 3) if (isKeyColor(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2], k, kn, 0.15)) count++;
        if (count < least) { least = count; best = name; }
    }
    return best;
}

/**
 * Pixels the model repainted in the key color: changed from the photo, and
 * colored the key's way. With the picture's width, paint under colored light
 * counts too where it joins the rest.
 */
export function keyMask(orig, edit, n, key, w = 0) {
    const k = chroma(...key);
    const kn = norm(k);
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
        const o = i * 4;
        const changed = Math.max(
            Math.abs(orig[o] - edit[o]), Math.abs(orig[o + 1] - edit[o + 1]), Math.abs(orig[o + 2] - edit[o + 2]),
        ) > CHANGED;
        if (!changed) continue;
        if (isKeyColor(edit[o], edit[o + 1], edit[o + 2], k, kn)) out[i] = 1;
        else if (w && isKeyColor(edit[o], edit[o + 1], edit[o + 2], k, kn, KEY_STRENGTH, KEY_ANGLE_LIT)) out[i] = 2;
    }
    if (!w) return out;
    // 2 = maybe: paint only if it's joined to paint.
    const stack = [];
    for (let i = 0; i < n; i++) if (out[i] === 1) stack.push(i);
    while (stack.length) {
        const i = stack.pop(), x = i % w;
        for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
            if (j >= 0 && j < n && out[j] === 2) { out[j] = 1; stack.push(j); }
        }
    }
    for (let i = 0; i < n; i++) if (out[i] === 2) out[i] = 0;
    return out;
}

/**
 * 4-connected parts of a 0/1 mask where mask[i] === value.
 * @returns {{ label: Int32Array, sizes: number[], border: boolean[] }} label is -1 elsewhere.
 */
export function components(mask, w, h, value = 1) {
    const n = w * h;
    const label = new Int32Array(n).fill(-1);
    const sizes = [];
    const border = [];
    const stack = new Int32Array(n);
    for (let s = 0; s < n; s++) {
        if (label[s] !== -1 || (mask[s] ? 1 : 0) !== value) continue;
        const id = sizes.length;
        let size = 0, edge = false, top = 0;
        label[s] = id;
        stack[top++] = s;
        while (top) {
            const i = stack[--top];
            size++;
            const x = i % w, y = (i - x) / w;
            if (x === 0 || y === 0 || x === w - 1 || y === h - 1) edge = true;
            const near = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
            for (const j of near) {
                if (j < 0 || label[j] !== -1 || (mask[j] ? 1 : 0) !== value) continue;
                label[j] = id;
                stack[top++] = j;
            }
        }
        sizes.push(size);
        border.push(edge);
    }
    return { label, sizes, border };
}

/**
 * The wall in the repaint (the photo with the model's key-colored wall put
 * back in): the key-colored parts the selection anchors (a stray patch
 * elsewhere is dropped), speckle filled. Returns 0/1 per pixel at w×h, or
 * null when the model didn't paint what was selected.
 */
export function wallInside(orig, base, sel, w, h, key) {
    const n = w * h;
    const keyed = keyMask(orig, base, n, key, w);
    const parts = components(keyed, w, h, 1);
    const overlap = new Array(parts.sizes.length).fill(0);
    let selCount = 0;
    for (let i = 0; i < n; i++) {
        if (sel[i] < 128) continue;
        selCount++;
        if (parts.label[i] >= 0) overlap[parts.label[i]]++;
    }
    if (!selCount) return null;
    const keep = parts.sizes.map((size, id) => overlap[id] >= Math.max(16, ANCHOR_SHARE * size));
    const inside = new Uint8Array(n);
    let covered = 0;
    for (let i = 0; i < n; i++) {
        if (parts.label[i] < 0 || !keep[parts.label[i]]) continue;
        inside[i] = 1;
        if (sel[i] >= 128) covered++;
    }
    // The model didn't paint what was marked (it ignored the marker, or painted something else).
    if (covered < MIN_COVERED * selCount) return null;
    // Fill speckle the model left unpainted; real holes (a lamp, a picture) are far bigger.
    const gaps = components(inside, w, h, 0);
    const speckle = Math.max(4, SPECKLE_SHARE * n);
    for (let i = 0; i < n; i++) {
        const g = gaps.label[i];
        if (g >= 0 && !gaps.border[g] && gaps.sizes[g] < speckle) inside[i] = 1;
    }
    return inside;
}

/** Pixels within r of the edge on either side are unmixed; the rest are wholly wall or wholly not. */
export const EDGE_BAND = 2;
/** How far around an edge pixel to look for the pure key paint and for what's beside the wall. */
const LOCAL = 6;

/** How far (0–255) an edge pixel may be from a mix of the wall and what's beside it before it counts as a color of its own. */
const THIRD_COLOR = 24;

/** How close to the wall the model's repaint is used: past the edge band, it blends back to the photo over BLEND. */
const NEAR = EDGE_BAND + 2;
const BLEND = 3;

/**
 * The photo with the model's repaint put in around the wall only: the wall,
 * and what's just beside it (for unmixing its edge); everything further away
 * is the photo as it was, whatever the model redrew there. Found by the key
 * color itself, so it holds for a wall of any size (a general "what changed"
 * composite can't tell what changed when most of the photo did).
 * @returns {Uint8ClampedArray | null} RGBA, null when the model didn't paint the selection
 */
export function keyedBase(orig, raw, sel, w, h, key) {
    const inside = wallInside(orig, raw, sel, w, h, key);
    if (!inside) return null;
    const near = boxMean(Float32Array.from(inside), w, h, NEAR);
    const hard = new Float32Array(w * h);
    for (let i = 0; i < hard.length; i++) hard[i] = near[i] > 0 ? 1 : 0;
    const t = boxMean(hard, w, h, BLEND);
    const base = new Uint8ClampedArray(orig);
    for (let i = 0; i < hard.length; i++) {
        const a = hard[i] ? 1 : t[i];
        if (!a) continue;
        const o = i * 4;
        for (let ch = 0; ch < 3; ch++) base[o + ch] = a * raw[o + ch] + (1 - a) * orig[o + ch];
    }
    return base;
}

/** Mean of rgba over the pixels where `where` is set, within r: [r, g, b] per pixel and how many counted (0 = none near). */
function localMean(rgba, where, w, h, r) {
    const n = w * h;
    const m = new Float32Array(n);
    const ch = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
    for (let i = 0; i < n; i++) {
        if (!where[i]) continue;
        m[i] = 1;
        for (let c = 0; c < 3; c++) ch[c][i] = rgba[i * 4 + c];
    }
    const cnt = boxMean(m, w, h, r);
    return { cnt, mean: ch.map((a) => boxMean(a, w, h, r)) };
}

/**
 * Split the repaint into the wall and what's in front of it, the way a
 * chroma key does. Edge pixels are part key paint, part something else (a
 * door frame, the ceiling): each is unmixed into how much is wall (alpha),
 * what the rest is (fg, with the key taken out), and the light on the wall
 * there. Painting then mixes the new color back in by alpha, so an edge is as
 * soft or crisp as the model drew it, with no dark or green fringe.
 * @returns {{ alpha: Float32Array, fg: Uint8ClampedArray, light: Float32Array, w, h } | null}
 */
export function splitWall(orig, base, sel, w, h, key) {
    const n = w * h;
    const inside = wallInside(orig, base, sel, w, h, key);
    if (!inside) return null;
    const f = Float32Array.from(inside);
    const near = boxMean(f, w, h, EDGE_BAND);
    const core = new Uint8Array(n), out = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
        if (near[i] > 0.999) core[i] = 1;
        else if (near[i] < 0.001) out[i] = 1;
    }
    const K = localMean(base, core, w, h, LOCAL);
    const B = localMean(base, out, w, h, LOCAL);

    const alpha = new Float32Array(n);
    const fg = new Uint8ClampedArray(base);
    // How far a color points the key's way (its chroma along the key's).
    const kc0 = chroma(...key), kn0 = norm(kc0);
    const unit = kc0.map((v) => v / kn0);
    const along = (rgb) => { const q = chroma(rgb[0], rgb[1], rgb[2]); return q[0] * unit[0] + q[1] * unit[1] + q[2] * unit[2]; };
    const keyRgb = new Float32Array(n * 3); // the key paint at each wall pixel, for its light
    for (let i = 0; i < n; i++) {
        const o = i * 4;
        if (core[i]) {
            alpha[i] = 1;
            keyRgb.set([base[o], base[o + 1], base[o + 2]], i * 3);
            continue;
        }
        if (out[i]) continue;
        const kc = K.cnt[i], bc = B.cnt[i];
        if (!kc) continue; // no pure paint near: not wall
        const k = [K.mean[0][i] / kc, K.mean[1][i] / kc, K.mean[2][i] / kc];
        keyRgb.set(k, i * 3);
        const c = [base[o], base[o + 1], base[o + 2]];
        if (!bc) { alpha[i] = inside[i]; continue; }
        const b = [B.mean[0][i] / bc, B.mean[1][i] / bc, B.mean[2][i] / bc];
        const d = [k[0] - b[0], k[1] - b[1], k[2] - b[2]];
        const dd = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
        if (dd < 100) { alpha[i] = inside[i]; continue; }
        const v = [c[0] - b[0], c[1] - b[1], c[2] - b[2]];
        let a = Math.min(1, Math.max(0, (v[0] * d[0] + v[1] * d[1] + v[2] * d[2]) / dd));
        // A third color, not a mix of those two (a thin black frame between the
        // wall and a white picture): go by how much key color is in it, or it
        // would be part wall, part picture, and the frame would fade to gray.
        const off = Math.hypot(v[0] - a * d[0], v[1] - a * d[1], v[2] - a * d[2]);
        const third = Math.min(1, Math.max(0, (off - THIRD_COLOR) / THIRD_COLOR));
        if (third) {
            const q = chroma(...d);
            const qq = q[0] * q[0] + q[1] * q[1] + q[2] * q[2];
            if (qq >= 100) a += third * (Math.min(1, Math.max(0, (v[0] * q[0] + v[1] * q[1] + v[2] * q[2]) / qq)) - a);
        }
        alpha[i] = a;
        // What's under the paint: the pixel with the key's share taken out. The
        // less of it is left, the more that amplifies noise (a pink fringe
        // beside green), so mostly-wall pixels lean on what's beside the wall.
        const lean = (1 - third) * Math.min(1, Math.max(0, (a - 0.3) / 0.4));
        const g = [0, 1, 2].map((ch) => {
            const unmixed = a < 0.999 ? (c[ch] - a * k[ch]) / (1 - a) : b[ch];
            return (1 - lean) * unmixed + lean * b[ch];
        });
        // Taking out too much key leaves its opposite (magenta beside green):
        // no further from the key than what's beside the wall.
        const short = along(b) - along(g);
        if (short > 0) for (let ch = 0; ch < 3; ch++) g[ch] += short * (unit[ch] - 1 / 3 * (unit[0] + unit[1] + unit[2]));
        for (let ch = 0; ch < 3; ch++) fg[o + ch] = g[ch];
    }
    // Key color the model let glow onto things beside the wall.
    const whole = new Uint8ClampedArray(n);
    for (let i = 0; i < n; i++) whole[i] = alpha[i] > 0.5 ? 255 : 0;
    despill(fg, orig, whole, n, key);

    // The light on the wall, relative to the wall as typically lit.
    const coreAlpha = new Uint8ClampedArray(n);
    for (let i = 0; i < n; i++) coreAlpha[i] = core[i] ? 255 : 0;
    const ref = areaReference(base, coreAlpha);
    if (!ref) return null;
    const light = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        if (!alpha[i]) continue;
        const j = i * 3;
        const y = luma(TO_LINEAR[Math.round(keyRgb[j])], TO_LINEAR[Math.round(keyRgb[j + 1])], TO_LINEAR[Math.round(keyRgb[j + 2])]);
        light[i] = y / ref.y;
    }
    return { alpha, fg, light, w, h };
}

/** The wall in a color: the color in the wall's light, mixed with what's in front by alpha. RGBA. */
export function paintWall(split, hex) {
    const color = parseHex(hex);
    if (!color) return null;
    const t = [TO_LINEAR[color.r], TO_LINEAR[color.g], TO_LINEAR[color.b]];
    const { alpha, fg, light } = split;
    const out = new Uint8ClampedArray(fg);
    for (let i = 0; i < alpha.length; i++) {
        const a = alpha[i];
        if (!a) continue;
        const o = i * 4;
        for (let c = 0; c < 3; c++) out[o + c] = a * toSrgb(t[c] * light[i]) + (1 - a) * fg[o + c];
    }
    return out;
}

/**
 * Take back the key color the model added to every pixel that isn't wholly
 * wall (in place): its paint glows onto a lampshade or sits in an edge pixel,
 * and that must not show as a green fringe once the wall is recolored. Only
 * what the repaint added over the photo goes, so a plant that was green
 * stays green; the pixel keeps its brightness.
 */
export function despill(base, orig, alpha, n, key) {
    const k = chroma(...key);
    const kn = norm(k);
    const u = k.map((v) => v / kn);
    for (let i = 0; i < n; i++) {
        if (alpha[i] === 255) continue;
        const o = i * 4;
        const r = base[o], g = base[o + 1], b = base[o + 2];
        const c = chroma(r, g, b);
        const c0 = chroma(orig[o], orig[o + 1], orig[o + 2]);
        const along = (c[0] - c0[0]) * u[0] + (c[1] - c0[1]) * u[1] + (c[2] - c0[2]) * u[2];
        if (along <= 4) continue;
        const y = 0.299 * r + 0.587 * g + 0.114 * b;
        const nr = r - along * u[0], ng = g - along * u[1], nb = b - along * u[2];
        // Same brightness as before.
        const dy = y - (0.299 * nr + 0.587 * ng + 0.114 * nb);
        base[o] = nr + dy;
        base[o + 1] = ng + dy;
        base[o + 2] = nb + dy;
    }
}

// ── In the browser ───────────────────────────────────────────────────────────

function loadImage(src) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('image load failed'));
        img.src = src;
    });
}

function canvasOf(w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
}

function pixelsOf(img, w, h) {
    const ctx = canvasOf(w, h).getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h).data;
}

/**
 * Ask for the exact wall of a selection.
 * @param src        the photo
 * @param marked     the photo with the selection marked (maskEditor buildRegionMarkup)
 * @param stroke     the selection: opaque where selected
 * @param post       async ({ image, size, key }) => data URL of the model's repaint
 * @param composite  async (src, repaint, stroke) => data URL: the repaint put back into the photo (maskEditor compositeRegionEdit)
 * @returns {{ split, mask: HTMLCanvasElement } | null} at work size: the wall
 *   split from what's in front of it (paint it with paintExactWall), and the
 *   wall as a mask (opaque where it is). Null if the model missed.
 */
export async function requestExactWall({ src, marked, stroke, post, maxSide = 2048 }) {
    const [photo, mark, sel] = await Promise.all([src, marked, stroke].map(loadImage));
    const W = photo.naturalWidth, H = photo.naturalHeight;
    const k = Math.min(1, maxSide / Math.max(W, H));
    const w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H * k));
    const n = w * h;
    const orig = pixelsOf(photo, w, h);
    const key = chooseKey(orig, n);

    // Stretched to the model's shape, so it has no reason to reframe; stretched back below.
    const size = modelSize(W, H);
    const send = canvasOf(size.w, size.h);
    send.getContext('2d').drawImage(mark, 0, 0, size.w, size.h);
    const repaint = await post({ image: send.toDataURL('image/jpeg', 0.92), size: size.size, key });
    const raw = pixelsOf(await loadImage(repaint), w, h);

    const selRgba = pixelsOf(sel, w, h);
    const selAlpha = new Uint8ClampedArray(n);
    for (let i = 0; i < n; i++) selAlpha[i] = selRgba[i * 4 + 3];
    const base = keyedBase(orig, raw, selAlpha, w, h, OUTLINE_KEYS[key]);
    if (!base) return null;
    const split = splitWall(orig, base, selAlpha, w, h, OUTLINE_KEYS[key]);
    if (!split) return null;

    const mask = canvasOf(w, h);
    const mctx = mask.getContext('2d');
    const mid = mctx.createImageData(w, h);
    for (let i = 0; i < n; i++) {
        mid.data[i * 4] = mid.data[i * 4 + 1] = mid.data[i * 4 + 2] = 255;
        mid.data[i * 4 + 3] = Math.round(255 * split.alpha[i]);
    }
    mctx.putImageData(mid, 0, 0);
    return { split, mask };
}

/** The photo with the exact wall in a color, as a canvas at work size. */
export function paintExactWall(wall, hex) {
    const px = paintWall(wall.split, hex);
    if (!px) return null;
    const { w, h } = wall.split;
    const c = canvasOf(w, h);
    const ctx = c.getContext('2d');
    const id = ctx.createImageData(w, h);
    id.data.set(px);
    ctx.putImageData(id, 0, 0);
    return c;
}
