/**
 * Rearrange, the arithmetic: which outlines make up one piece of furniture,
 * what to clear when it moves, how big it looks somewhere else, and which
 * pixels of the model's picture to keep. No DOM (src/rearrange.js draws),
 * unit-tested in test/unit/arrangeMask.test.mjs.
 *
 * A mask is a Uint8Array of w × h, 1 = inside. Lengths are in its pixels.
 */

import { surrounds, isSurface, maskStats } from './segments.js';

/** What can be picked up: things that stand on the floor. */
const MOVABLE = new Set(['sofa', 'chair', 'table', 'bed', 'lamp', 'plant', 'cabinet', 'ottoman', 'stool', 'bench']);
export const isMovable = (label) => MOVABLE.has(label);
/** Soft things that lie on furniture: they go with the piece they touch. */
const RIDES = new Set(['pillow', 'blanket']);
/** Part of the room: never locked against a clearing (a piece's shadow falls on them). */
const ROOM = new Set(['rug', 'door', 'window', 'door frame', 'window frame', 'curtain']);
/** Seats carry pillows and throws; a vase that seems to be on one is in front of it, or behind. */
const SEATS = new Set(['sofa', 'chair', 'bed']);
/** Never stands on another piece. */
const GROUND = new Set(['sofa', 'chair', 'bed', 'cabinet', 'ottoman', 'stool', 'bench', 'table', 'fireplace', 'artwork', 'mirror', 'shelf', 'countertop']);
/** One piece of these is often outlined in two parts (a sectional and its back). */
const IN_PARTS = new Set(['sofa', 'bed', 'cabinet']);
/** Upholstered, so solid: a gap in one's outline is a cushion that wasn't named. */
const SOLID = new Set(['sofa', 'bed']);
/** A cabinet taller than this share of the photo is built in. */
const BUILT_IN = 0.42;
/** As many pieces as one Apply may change (lib/rearrange.js holds the same limit). */
export const MAX_MOVES = 3;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// ── Masks ────────────────────────────────────────────────────────────────

/** Squared distance from every pixel to the nearest one inside (Felzenszwalb & Huttenlocher). */
export function distance2(bits, w, h) {
    const FAR = 1e12;
    const d = new Float64Array(w * h);
    for (let i = 0; i < d.length; i++) d[i] = bits[i] ? 0 : FAR;
    const n = Math.max(w, h);
    const f = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
    const line = (start, step, len) => {
        for (let i = 0; i < len; i++) f[i] = d[start + i * step];
        let k = 0;
        v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
        for (let q = 1; q < len; q++) {
            let s;
            do {
                const p = v[k];
                s = (f[q] + q * q - (f[p] + p * p)) / (2 * q - 2 * p);
            } while (s <= z[k] && --k >= 0);
            k++;
            v[k] = q; z[k] = s; z[k + 1] = Infinity;
        }
        k = 0;
        for (let q = 0; q < len; q++) {
            while (z[k + 1] < q) k++;
            d[start + q * step] = (q - v[k]) * (q - v[k]) + f[v[k]];
        }
    };
    for (let x = 0; x < w; x++) line(x, w, h);
    for (let y = 0; y < h; y++) line(y * w, 1, w);
    return d;
}

export function grow(bits, w, h, r) {
    const d = distance2(bits, w, h);
    return Uint8Array.from(d, (v) => (v <= r * r ? 1 : 0));
}

const invert = (bits) => Uint8Array.from(bits, (b) => (b ? 0 : 1));
export const shrink = (bits, w, h, r) => invert(grow(invert(bits), w, h, r));

/**
 * Everything the outside can't reach becomes inside.
 * @param {Uint8Array} [within] the photo's edge here doesn't count as outside
 *   (a sofa that runs off the photo)
 */
export function fillHoles(bits, w, h, within = null) {
    const out = new Uint8Array(w * h);
    const stack = [];
    const push = (i) => { if (!bits[i] && !out[i]) { out[i] = 1; stack.push(i); } };
    const edge = (i) => { if (!within?.[i]) push(i); };
    for (let x = 0; x < w; x++) { edge(x); edge((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { edge(y * w); edge(y * w + w - 1); }
    while (stack.length) {
        const i = stack.pop(), x = i % w;
        if (x) push(i - 1);
        if (x < w - 1) push(i + 1);
        if (i >= w) push(i - w);
        if (i < w * (h - 1)) push(i + w);
    }
    return invert(out);
}

/** The joined-up parts of a mask for which keep(part) holds. part: { size, pixels }. */
export function keepParts(bits, w, h, keep) {
    const seen = new Uint8Array(w * h);
    const out = new Uint8Array(w * h);
    for (let s = 0; s < bits.length; s++) {
        if (!bits[s] || seen[s]) continue;
        const pixels = [s];
        seen[s] = 1;
        for (let k = 0; k < pixels.length; k++) {
            const i = pixels[k], x = i % w;
            for (const j of [x ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
                if (j >= 0 && j < bits.length && bits[j] && !seen[j]) { seen[j] = 1; pixels.push(j); }
            }
        }
        if (keep({ size: pixels.length, pixels })) for (const i of pixels) out[i] = 1;
    }
    return out;
}

/** The box around a mask in pixels (x1 and y1 just past it), or null. */
export function bounds(bits, w, h) {
    const { box } = maskStats(bits, w, h);
    return box && { x0: Math.round(box.left * w), y0: Math.round(box.top * h), x1: Math.round(box.right * w), y1: Math.round(box.bottom * h) };
}

const touches = (dist, bits, r) => {
    let n = 0;
    for (let i = 0; i < bits.length; i++) if (bits[i] && dist[i] <= r * r) n++;
    return n;
};

// ── Pieces ───────────────────────────────────────────────────────────────

const overlapOfBoxes = (a, b) => {
    const w = Math.min(a.right, b.right) - Math.max(a.left, b.left), h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    return w > 0 && h > 0 ? (w * h) / ((b.right - b.left) * (b.bottom - b.top)) : 0;
};

/**
 * Whether `t` stands on a piece (a vase on the table) rather than behind it:
 * where it ends, the piece carries on to its left or right.
 */
export function standsOn(t, bits, box) {
    if (!t.box || t.box.bottom >= box.bottom - 0.01) return false;
    const { gw, gh } = t;
    const last = Math.min(gh, Math.round(t.box.bottom * gh)) - 1;
    let rows = 0, on = 0;
    for (let y = Math.max(0, last - 2); y <= last; y++) {
        let x0 = -1, x1 = -1;
        for (let x = 0; x < gw; x++) if (t.bits[y * gw + x]) { if (x0 < 0) x0 = x; x1 = x; }
        if (x0 < 0) continue;
        rows++;
        let beside = false;
        for (let d = 1; d <= 4 && !beside; d++) beside = !!((x0 - d >= 0 && bits[y * gw + x0 - d]) || (x1 + d < gw && bits[y * gw + x1 + d]));
        if (beside) on++;
    }
    return rows > 0 && on / rows >= 0.6;
}

/**
 * The furniture to arrange, biggest first: each piece is the outlines that
 * travel together (the sofa, its back, its pillows, the throw).
 * @param {Array<{ id: string, label: string, bits: Uint8Array, gw: number, gh: number, area: number, box: object }>} segs  from cleanSegments
 * @returns {Array<{ id: string, label: string, members: string[] }>}
 */
export function planPieces(segs) {
    const things = segs.filter((s) => !s.group && s.box && !isSurface(s.label));
    const movable = things.filter((s) => isMovable(s.label) && !(s.label === 'cabinet' && s.box.bottom - s.box.top > BUILT_IN)).sort((a, b) => b.area - a.area);
    const taken = new Set();
    const pieces = [];
    for (const s of movable) {
        if (taken.has(s.id)) continue;
        // On a bigger piece already (a lamp on the table): it goes with that.
        const members = [s];
        taken.add(s.id);
        for (let pass = 0; pass < 3; pass++) {
            const bits = new Uint8Array(s.bits.length);
            for (const m of members) for (let i = 0; i < bits.length; i++) if (m.bits[i]) bits[i] = 1;
            const { box, area } = maskStats(bits, s.gw, s.gh);
            const whole = { ...s, bits, box, area, _ring: null };
            const more = things.filter((t) => !taken.has(t.id) && !ROOM.has(t.label) && t.gw === s.gw && t.gh === s.gh && (
                (IN_PARTS.has(s.label) && t.label === s.label && overlapOfBoxes(box, t.box) >= 0.7)
                // Standing on the floor behind or before it isn't lying on it.
                || (t.box.bottom < box.bottom - 0.01 && surrounds(whole, t, { share: 0.3, margin: 0.1 }) && (RIDES.has(t.label) || (!SEATS.has(s.label) && !GROUND.has(t.label))))
                || (!GROUND.has(t.label) && !RIDES.has(t.label) && !SEATS.has(s.label) && standsOn(t, bits, box))
            ));
            if (!more.length) break;
            for (const t of more) { taken.add(t.id); members.push(t); }
        }
        pieces.push({ id: s.id, label: s.label, seg: s, members });
    }
    // A pillow or throw on nothing yet goes with the piece it touches most.
    const reach = pieces.length ? Math.max(2, pieces[0].seg.gw * 0.012) : 0;
    for (let pass = 0; pass < 2; pass++) {
        const near = pieces.map((p) => {
            const bits = new Uint8Array(p.seg.bits.length);
            for (const m of p.members) for (let i = 0; i < bits.length; i++) if (m.bits[i]) bits[i] = 1;
            return distance2(bits, p.seg.gw, p.seg.gh);
        });
        for (const t of things) {
            if (!RIDES.has(t.label) || taken.has(t.id)) continue;
            let best = -1, most = 0;
            pieces.forEach((p, k) => {
                if (p.seg.gw !== t.gw || p.seg.gh !== t.gh) return;
                const n = touches(near[k], t.bits, reach);
                if (n > most) { most = n; best = k; }
            });
            if (best >= 0) { taken.add(t.id); pieces[best].members.push(t); }
        }
    }
    return pieces.map((p) => ({ id: p.id, label: p.label, members: p.members.map((m) => m.id) }));
}

/** Whether an outline is held in place while its neighbor is cleared. */
export const isLocked = (label) => !isSurface(label) && !ROOM.has(label) && !RIDES.has(label);

/**
 * A piece's mask from its outlines, with the gaps the model left in it (a
 * cushion it didn't name) filled: places nothing else was found, all but
 * closed in by the piece. A sofa or bed is filled to its whole silhouette:
 * what's missing from one is nearly always a cushion.
 * @param {Uint8Array} own     its outlines together
 * @param {Uint8Array} others  everything else that was outlined, the room included
 * @param {string} [label]
 */
export function completePiece(own, others, w, h, label = '') {
    // Between a chair's legs is floor, not chair.
    const r = Math.max(2, Math.round(w * (SOLID.has(label) ? 0.022 : 0.006)));
    const closed = shrink(grow(own, w, h, r), w, h, r);
    const filled = fillHoles(closed, w, h);
    if (SOLID.has(label)) hullFill(own, w, h).forEach((v, i) => { if (v) filled[i] = 1; });
    const out = Uint8Array.from(own);
    for (let i = 0; i < out.length; i++) if (filled[i] && !others[i]) out[i] = 1;
    return out;
}

/** The convex silhouette of a mask, filled. */
function hullFill(bits, w, h) {
    // The two ends of each row are all its corners can come from.
    const pts = [];
    for (let y = 0; y < h; y++) {
        let a = -1, b = -1;
        for (let x = 0; x < w; x++) if (bits[y * w + x]) { if (a < 0) a = x; b = x; }
        if (a >= 0) pts.push([y, a, b]);
    }
    const out = new Uint8Array(w * h);
    const side = (k, sign) => {
        const hull = [];
        for (const p of pts) {
            const q = [p[0], p[k]];
            while (hull.length > 1) {
                const [y1, x1] = hull[hull.length - 2], [y2, x2] = hull[hull.length - 1];
                if (sign * ((x2 - x1) * (q[0] - y1) - (q[1] - x1) * (y2 - y1)) < 0) hull.pop();
                else break;
            }
            hull.push(q);
        }
        const at = new Map();
        for (let i = 0; i + 1 < hull.length; i++) {
            const [y1, x1] = hull[i], [y2, x2] = hull[i + 1];
            for (let y = y1; y <= y2; y++) at.set(y, x1 + ((x2 - x1) * (y - y1)) / (y2 - y1));
        }
        if (hull.length === 1) at.set(hull[0][0], hull[0][1]);
        return at;
    };
    const left = side(1, -1), right = side(2, 1);
    for (const [y, x0] of left) out.fill(1, y * w + Math.round(x0), y * w + Math.round(right.get(y)) + 1);
    return out;
}

/**
 * What to clear when a piece leaves: all of it, a little over its edge, and
 * the shadow at its foot; never the things beside it.
 * @param {Uint8Array} piece
 * @param {Uint8Array} locked   things that stay (isLocked)
 * @param {Uint8Array} [before] places cleared earlier: the ones this touches are
 *   cleared again with it, since what shows there may be a guess at this piece
 */
export function clearMask(piece, locked, w, h, before = null) {
    const edge = Math.max(3, w * 0.009);
    const out = grow(piece, w, h, edge);
    const b = bounds(piece, w, h);
    if (!b) return out;
    // Its shadow: a flat ellipse where it stands (nothing to add for one that leaves the photo).
    const cx = (b.x0 + b.x1) / 2, cy = b.y1 - h * 0.006, rx = (b.x1 - b.x0) * 0.56, ry = h * 0.024;
    for (let y = Math.max(0, Math.floor(cy - ry)); y <= Math.min(h - 1, cy + ry); y++) {
        for (let x = Math.max(0, Math.floor(cx - rx)); x <= Math.min(w - 1, cx + rx); x++) {
            if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1) out[y * w + x] = 1;
        }
    }
    // Between its legs goes too: a gap left there keeps a bit of its shadow.
    const closed = fillHoles(out, w, h);
    for (let i = 0; i < out.length; i++) if (closed[i]) out[i] = 1;
    if (before) {
        const near = distance2(out, w, h);
        const joined = keepParts(before, w, h, ({ pixels }) => pixels.some((i) => near[i] <= edge * edge));
        for (let i = 0; i < out.length; i++) if (joined[i]) out[i] = 1;
    }
    // Things beside it stay, up to a hair from the piece: the line where they
    // met is part of the piece's edge.
    const seam = grow(piece, w, h, Math.max(1.5, w * 0.003));
    for (let i = 0; i < out.length; i++) if (locked[i] && !seam[i]) out[i] = 0;
    return out;
}

// ── Where it goes ────────────────────────────────────────────────────────

/** Where the floor ends, as a fraction of the height: the first row with more than a sliver of it. */
export function floorTopOf(floor, w, h) {
    for (let y = 0; y < h; y++) {
        let n = 0;
        for (let x = 0; x < w; x++) n += floor[y * w + x];
        if (n >= w * 0.04) return y / h;
    }
    return null;
}

/** These stand on the floor. A cabinet can hang on a wall; a lamp or a plant can be on something. */
const ON_FLOOR = new Set(['sofa', 'chair', 'bed', 'ottoman', 'stool', 'bench']);

/**
 * Eye level, as a fraction of the height: things shrink toward it. Judged
 * from where the floor ends; a photo of a room is seldom far from level.
 * @param {{ floorTop?: number|null, pieces?: Array<{ label: string, box: { bottom: number } }> }} room
 */
export function horizonOf({ floorTop = null, pieces = [] } = {}) {
    const guess = clamp(floorTop == null ? 0.5 : floorTop - 0.14, 0.25, 0.55);
    // What stands on the floor is well below it. A foot above where the floor
    // ends is hidden behind something, and says nothing.
    const feet = pieces.filter((p) => ON_FLOOR.has(p.label) && (floorTop == null || p.box.bottom >= floorTop)).map((p) => p.box.bottom);
    return Math.max(0.1, Math.min(guess, ...feet.map((b) => b - 0.1)));
}

/** Can it be slid along the floor? Not a wall cabinet, or something whose foot is hidden: there's no telling where it stands. */
export const standsBelow = (box, horizon) => box.bottom - horizon >= 0.06;

/** How big a piece looks with its foot at `foot`, against how it looks at `from` (fractions of the height). */
export const scaleAt = (horizon, from, foot) => (foot - horizon) / (from - horizon);

export const MIN_SCALE = 0.45;
export const MAX_SCALE = 2.5;

/**
 * Where a piece ends up for a drag: kept on the floor, at a size that makes
 * sense, with at least a third of it in the photo.
 * @param {{ left: number, top: number, right: number, bottom: number }} box  where it was (fractions)
 * @param {{ x: number, foot: number }} at  its middle and foot now
 * @returns {{ x: number, foot: number, scale: number }}
 */
export function placeAt(box, at, horizon) {
    const from = box.bottom;
    const lowest = Math.max(1, from);
    const foot = clamp(at.foot, horizon + MIN_SCALE * (from - horizon), Math.min(lowest, horizon + MAX_SCALE * (from - horizon)));
    const scale = scaleAt(horizon, from, foot);
    const w = (box.right - box.left) * scale;
    return { x: clamp(at.x, -w / 6, 1 + w / 6), foot, scale };
}

/** The box a moved piece takes up, not yet cut to the photo (fractions of it). */
export function targetBox(box, at) {
    const w = (box.right - box.left) * at.scale, h = (box.bottom - box.top) * at.scale;
    return { left: at.x - w / 2, right: at.x + w / 2, top: at.foot - h, bottom: at.foot };
}

/** How much two boxes share: 1 the same, 0 apart. */
export function boxOverlap(a, b) {
    const w = Math.min(a.right, b.right) - Math.max(a.left, b.left), h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    if (w <= 0 || h <= 0) return 0;
    const area = (q) => (q.right - q.left) * (q.bottom - q.top);
    return (w * h) / (area(a) + area(b) - w * h);
}

export const clipBox = (b) => ({ left: clamp(b.left, 0, 1), top: clamp(b.top, 0, 1), right: clamp(b.right, 0, 1), bottom: clamp(b.bottom, 0, 1) });

/** Has it been moved or turned enough to matter? */
export function isChanged(box, at, turn) {
    return !!turn || Math.abs(at.x - (box.left + box.right) / 2) > 0.008 || Math.abs(at.foot - box.bottom) > 0.008;
}

// ── The model's picture, put back ────────────────────────────────────────

/** A pixel pair further apart than this isn't the same thing in slightly different color. */
const SAME = 40;

/** Unknown cells even out from the known ones around them. The known ones settle for `loose` passes, then hold. */
function spread(cells, known, gw, gh, loose = 0) {
    let data = cells;
    for (let pass = 0; pass < 120; pass++) {
        const next = Float32Array.from(data);
        for (let y = 0; y < gh; y++) {
            for (let x = 0; x < gw; x++) {
                const c = y * gw + x;
                if (known[c] && pass >= loose) continue;
                const l = y * gw + Math.max(0, x - 1), r = y * gw + Math.min(gw - 1, x + 1), u = Math.max(0, y - 1) * gw + x, d = Math.min(gh - 1, y + 1) * gw + x;
                for (let k = 0; k < 3; k++) next[c * 3 + k] = (data[l * 3 + k] + data[r * 3 + k] + data[u * 3 + k] + data[d * 3 + k]) / 4;
            }
        }
        data = next;
    }
    return data;
}

/** The colors around a place, blurred across it: what stands in while the model clears it. */
export function smoothFill(photo, mask, w, h) {
    const step = 8, gw = Math.ceil(w / step), gh = Math.ceil(h / step);
    const sum = new Float32Array(gw * gh * 3), n = new Float32Array(gw * gh), all = [0, 0, 0];
    let total = 0;
    for (let i = 0; i < mask.length; i++) {
        if (mask[i]) continue;
        const c = (((i / w) | 0) / step | 0) * gw + ((i % w) / step | 0);
        for (let k = 0; k < 3; k++) { sum[c * 3 + k] += photo[i * 4 + k]; all[k] += photo[i * 4 + k]; }
        n[c]++; total++;
    }
    const known = Uint8Array.from(n, (v) => (v >= 6 ? 1 : 0));
    for (let c = 0; c < n.length; c++) for (let k = 0; k < 3; k++) sum[c * 3 + k] = known[c] ? sum[c * 3 + k] / n[c] : total ? all[k] / total : 128;
    return { data: spread(sum, known, gw, gh), w: gw, h: gh, step };
}

/**
 * The model's colors drift a little from the photo's. How far, measured just
 * outside `mask` and spread smoothly across it, so there's no line where the
 * two meet.
 * @param {Uint8ClampedArray} base   RGBA of the picture it goes into
 * @param {Uint8ClampedArray} made   RGBA of the model's picture
 * @returns {{ data: Float32Array, w: number, h: number, step: number }}  add to `made`; one RGB per step × step pixels
 */
export function colorDrift(base, made, mask, w, h) {
    const step = 8, gw = Math.ceil(w / step), gh = Math.ceil(h / step);
    const ring = distance2(mask, w, h);
    const reach = Math.max(10, w * 0.025) ** 2;
    const sum = new Float32Array(gw * gh * 3), n = new Float32Array(gw * gh);
    const all = [0, 0, 0];
    let total = 0;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = y * w + x;
            if (mask[i] || ring[i] > reach) continue;
            const r = base[i * 4] - made[i * 4], g = base[i * 4 + 1] - made[i * 4 + 1], b = base[i * 4 + 2] - made[i * 4 + 2];
            if (Math.max(Math.abs(r), Math.abs(g), Math.abs(b)) > SAME) continue;
            const c = ((y / step) | 0) * gw + ((x / step) | 0);
            sum[c * 3] += r; sum[c * 3 + 1] += g; sum[c * 3 + 2] += b; n[c]++;
            all[0] += r; all[1] += g; all[2] += b; total++;
        }
    }
    let data = new Float32Array(gw * gh * 3);
    const known = new Uint8Array(gw * gh);
    for (let c = 0; c < n.length; c++) {
        known[c] = n[c] >= 6 ? 1 : 0;
        for (let k = 0; k < 3; k++) data[c * 3 + k] = known[c] ? sum[c * 3 + k] / n[c] : total ? all[k] / total : 0;
    }
    data = spread(data, known, gw, gh, 2);
    return { data, w: gw, h: gh, step };
}

/** The drift at a pixel, between its cells. */
export function driftAt(drift, x, y, out) {
    const gx = clamp(x / drift.step - 0.5, 0, drift.w - 1), gy = clamp(y / drift.step - 0.5, 0, drift.h - 1);
    const x0 = gx | 0, y0 = gy | 0, x1 = Math.min(drift.w - 1, x0 + 1), y1 = Math.min(drift.h - 1, y0 + 1);
    const fx = gx - x0, fy = gy - y0;
    for (let k = 0; k < 3; k++) {
        const a = drift.data[(y0 * drift.w + x0) * 3 + k] * (1 - fx) + drift.data[(y0 * drift.w + x1) * 3 + k] * fx;
        const b = drift.data[(y1 * drift.w + x0) * 3 + k] * (1 - fx) + drift.data[(y1 * drift.w + x1) * 3 + k] * fx;
        out[k] = a * (1 - fy) + b * fy;
    }
    return out;
}

/**
 * What the model drew: the pixels in and around the target box that differ
 * from the cleared room, as one solid shape with its shadow. Following the
 * piece rather than a rectangle keeps everything next to it as it was.
 * @param {{ x0: number, y0: number, x1: number, y1: number }} box  in pixels
 * @param {Uint8Array} [shape]  the piece's own outline there, when it wasn't
 *   turned: a part the same color as what's behind it doesn't look changed
 * @returns {{ mask: Uint8Array, share: number }}  share: how much of the box it fills
 */
export function drawnArea(plate, made, box, w, h, shape = null) {
    const bw = box.x1 - box.x0, bh = box.y1 - box.y0;
    const area = {
        x0: Math.max(0, Math.floor(box.x0 - bw * 0.35 - w * 0.01)), x1: Math.min(w, Math.ceil(box.x1 + bw * 0.35 + w * 0.01)),
        y0: Math.max(0, Math.floor(box.y0 - bh * 0.3 - h * 0.01)), y1: Math.min(h, Math.ceil(box.y1 + bh * 0.25 + h * 0.01)),
    };
    const target = new Uint8Array(w * h);
    for (let y = Math.max(0, box.y0); y < Math.min(h, box.y1); y++) target.fill(1, y * w + Math.max(0, box.x0), y * w + Math.min(w, box.x1));
    const drift = colorDrift(plate, made, target, w, h);
    const diff = new Uint8Array(w * h);
    const c = [0, 0, 0];
    for (let y = area.y0; y < area.y1; y++) {
        for (let x = area.x0; x < area.x1; x++) {
            const i = (y * w + x) * 4;
            driftAt(drift, x, y, c);
            const d = Math.abs(plate[i] - made[i] - c[0]) + Math.abs(plate[i + 1] - made[i + 1] - c[1]) + Math.abs(plate[i + 2] - made[i + 2] - c[2]);
            if (d > 42) diff[i / 4] = 1;
        }
    }
    // Fine texture redrawn a hair off (a rug's weave) isn't something new:
    // only where most of the neighborhood changed counts.
    const r = Math.max(2, Math.round(w * 0.004));
    const solid = majority(diff, w, h, r, 0.5);
    const joined = shrink(grow(solid, w, h, r * 2), w, h, r * 2);
    const smallest = Math.max(20, bw * bh * 0.03);
    const kept = keepParts(joined, w, h, ({ size, pixels }) => {
        if (size < smallest) return false;
        let inside = 0;
        for (const i of pixels) if (target[i]) inside++;
        return inside / size > 0.35;
    });
    let whole = kept;
    if (shape) {
        let n = 0, hit = 0;
        for (let i = 0; i < shape.length; i++) if (shape[i]) { n++; if (kept[i]) hit++; }
        if (n && hit / n > 0.6) {
            // Its edge may be a little off: the outline only vouches for the middle.
            const core = shrink(shape, w, h, Math.max(3, w * 0.012));
            whole = Uint8Array.from(kept, (v, i) => v | core[i]);
        }
    }
    const mask = grow(fillHoles(whole, w, h, grow(target, w, h, w * 0.015)), w, h, Math.max(3, w * 0.007));
    let n = 0, inBox = 0;
    for (let i = 0; i < target.length; i++) if (target[i]) { n++; if (kept[i]) inBox++; }
    return { mask, share: n ? inBox / n : 0 };
}

/**
 * What to take from the model's picture of the room without a piece: the
 * place it was asked to clear, and anything else it took away right beside
 * it (a cushion that was never outlined). Never a thing that stays.
 */
export function clearedArea(photo, made, asked, locked, w, h) {
    const drift = colorDrift(photo, made, asked, w, h);
    const near = distance2(asked, w, h);
    const reach = (w * 0.09) ** 2;
    const diff = new Uint8Array(w * h);
    const c = [0, 0, 0];
    for (let i = 0; i < diff.length; i++) {
        if (asked[i]) { diff[i] = 1; continue; }
        if (locked[i] || near[i] > reach) continue;
        driftAt(drift, i % w, (i / w) | 0, c);
        const k = i * 4;
        if (Math.abs(photo[k] - made[k] - c[0]) + Math.abs(photo[k + 1] - made[k + 1] - c[1]) + Math.abs(photo[k + 2] - made[k + 2] - c[2]) > 60) diff[i] = 1;
    }
    const r = Math.max(2, Math.round(w * 0.004));
    const solid = majority(diff, w, h, r, 0.6);
    for (let i = 0; i < solid.length; i++) if (asked[i]) solid[i] = 1;
    const joined = keepParts(solid, w, h, ({ pixels }) => pixels.some((i) => asked[i]));
    const out = grow(joined, w, h, r + 1);
    for (let i = 0; i < out.length; i++) if (locked[i] && !asked[i]) out[i] = 0;
    return out;
}

/** 1 where more than `share` of the (2r+1)² around a pixel is inside. */
function majority(bits, w, h, r, share) {
    const sat = new Int32Array((w + 1) * (h + 1));
    for (let y = 0; y < h; y++) {
        let row = 0;
        for (let x = 0; x < w; x++) {
            row += bits[y * w + x];
            sat[(y + 1) * (w + 1) + x + 1] = sat[y * (w + 1) + x + 1] + row;
        }
    }
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
        const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
        for (let x = 0; x < w; x++) {
            const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
            const s = sat[y1 * (w + 1) + x1] - sat[y0 * (w + 1) + x1] - sat[y1 * (w + 1) + x0] + sat[y0 * (w + 1) + x0];
            if (s > share * (x1 - x0) * (y1 - y0)) out[y * w + x] = 1;
        }
    }
    return out;
}

/** A mask as opacity (0–255), softened inward over `feather` px. Solid at the photo's own edges. */
export function softEdge(mask, w, h, feather) {
    const d = distance2(invert(mask), w, h);
    return Uint8ClampedArray.from(d, (v) => Math.min(1, Math.sqrt(v) / (feather + 1)) * 255);
}
