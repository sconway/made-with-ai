/**
 * Snap an outline's edges to the photo's own edges.
 *
 * The outline model draws its masks coarser than the photo and upsamples
 * them, so a wall's edge wobbles a few pixels either side of the real corner,
 * the ceiling line or a door frame: paint would spill onto the trim or stop
 * short of it. A guided filter (He, Sun and Tang, 2010) fixes that: near an
 * edge in the photo the mask is refitted to follow it, and where the photo is
 * flat the mask is left as it was. Then the edge is made firm again, keeping
 * about a pixel of blend.
 *
 * Pure: unit-tested in test/unit/refineMask.test.mjs.
 */

/** Window radius, as a share of the photo's longer side (8 px at 1000: wider than the model's wobble). */
export const RADIUS_SHARE = 0.008;
/** How strong an edge in the photo must be to steer the mask (variance, brightness 0–1). */
export const EPSILON = 4e-4;
/** Local brightness variance (0–1 scale) at which an edge in the photo counts half: about 8/255 of contrast. */
export const EDGE_VARIANCE = 1e-3;
/** Below this the refined mask is out, above the next it's in; between, a blend. */
export const FIRM = [0.3, 0.7];

/**
 * Mean of each pixel's (2r+1)² window, clipped at the borders.
 * @param {Float32Array} src
 * @returns {Float32Array}
 */
export function boxMean(src, w, h, r) {
    // Summed-area table, one row and column of zeros in front.
    const W = w + 1;
    const sat = new Float64Array(W * (h + 1));
    for (let y = 0; y < h; y++) {
        let row = 0;
        for (let x = 0; x < w; x++) {
            row += src[y * w + x];
            sat[(y + 1) * W + x + 1] = sat[y * W + x + 1] + row;
        }
    }
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
        const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
        for (let x = 0; x < w; x++) {
            const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
            const sum = sat[y1 * W + x1] - sat[y0 * W + x1] - sat[y1 * W + x0] + sat[y0 * W + x0];
            out[y * w + x] = sum / ((y1 - y0) * (x1 - x0));
        }
    }
    return out;
}

/**
 * The guided filter: `p` (the mask) refitted, window by window, as a linear
 * function of `I` (the photo's brightness), so its edges land on I's edges.
 * @param {Float32Array} I  guide, 0–1
 * @param {Float32Array} p  input, 0–1
 * @returns {Float32Array}
 */
export function guidedFilter(I, p, w, h, r, eps) {
    const n = w * h;
    const II = new Float32Array(n), Ip = new Float32Array(n);
    for (let i = 0; i < n; i++) { II[i] = I[i] * I[i]; Ip[i] = I[i] * p[i]; }
    const mI = boxMean(I, w, h, r), mp = boxMean(p, w, h, r);
    const mII = boxMean(II, w, h, r), mIp = boxMean(Ip, w, h, r);
    const a = new Float32Array(n), b = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        const varI = mII[i] - mI[i] * mI[i];
        a[i] = (mIp[i] - mI[i] * mp[i]) / (varI + eps);
        b[i] = mp[i] - a[i] * mI[i];
    }
    const ma = boxMean(a, w, h, r), mb = boxMean(b, w, h, r);
    const q = new Float32Array(n);
    for (let i = 0; i < n; i++) q[i] = ma[i] * I[i] + mb[i];
    return q;
}

/** How far a wall may grow past the model's outline, as a share of the photo's longer side. */
export const GROW_SHARE = 0.03;
/** Neighbouring pixels differing by more than this (any channel, 0–255) are an edge: growth stops there. */
export const STEP_TOLERANCE = 8;
/**
 * And only into pixels this close to the color of the wall it grew from
 * (distance in 0–255 RGB): a white lampshade in front of a white wall is a
 * little brighter and warmer than the wall beside it.
 */
export const COLOR_TOLERANCE = 24;

/**
 * The holes in a mask: outside pixels walled in by inside ones, not reaching
 * the photo's border. The model leaves a hole where something is in front of
 * the wall (a lampshade) on purpose.
 * @returns {Uint8Array}  1 in a hole
 */
export function holes(alpha, w, h) {
    const n = w * h;
    const open = new Uint8Array(n); // outside, and reaches the border
    const queue = new Int32Array(n);
    let tail = 0;
    const seed = (i) => { if (alpha[i] < 128 && !open[i]) { open[i] = 1; queue[tail++] = i; } };
    for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
    for (let head = 0; head < tail; head++) {
        const p = queue[head];
        const x = p % w;
        if (x > 0) seed(p - 1);
        if (x < w - 1) seed(p + 1);
        if (p >= w) seed(p - w);
        if (p + w < n) seed(p + w);
    }
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = alpha[i] < 128 && !open[i] ? 1 : 0;
    return out;
}

/**
 * Grow a wall (or floor, or ceiling) into the parts of it the model missed:
 * the strip under a beam, the wall behind a chair, a corner. From the
 * outline's outer edge it spreads, pixel by pixel, while the photo stays
 * smooth (no edge crossed) and the color stays that of the wall where it
 * started (so it follows the wall into shadow, but not onto a lampshade), up
 * to a distance,
 * and never into something else that was outlined (`blocked`) or a hole the
 * model left in the outline (see holes).
 * @param {Uint8ClampedArray} rgba  the photo, w × h
 * @param {ArrayLike<number>} alpha  0–255 per pixel; 128 and up is inside
 * @param {ArrayLike<number>|null} blocked  nonzero where something else is
 * @returns {Uint8ClampedArray}  alpha with the grown pixels set to 255
 */
export function growAlpha(rgba, alpha, blocked, w, h, {
    maxDist = Math.max(2, Math.round(Math.max(w, h) * GROW_SHARE)),
    step = STEP_TOLERANCE,
    color = COLOR_TOLERANCE,
    hole = holes(alpha, w, h),
} = {}) {
    const n = w * h;
    const out = Uint8ClampedArray.from(alpha);
    const color2 = color * color;
    const dist = new Uint16Array(n);
    // Where each grown pixel's growth started: its color is the wall's there.
    const from = new Int32Array(n);
    const queue = new Int32Array(n);
    let head = 0, tail = 0;
    for (let i = 0; i < n; i++) if (alpha[i] >= 128) { dist[i] = 1; from[i] = i; queue[tail++] = i; }
    while (head < tail) {
        const p = queue[head++];
        const d = dist[p];
        if (d > maxDist) continue;
        const px = p % w;
        const po = p * 4;
        for (let k = 0; k < 4; k++) {
            let q;
            if (k === 0) { if (px === 0) continue; q = p - 1; }
            else if (k === 1) { if (px === w - 1) continue; q = p + 1; }
            else if (k === 2) { if (p < w) continue; q = p - w; }
            else { q = p + w; if (q >= n) continue; }
            if (dist[q] || hole[q] || (blocked && blocked[q])) continue;
            const qo = q * 4;
            if (Math.abs(rgba[qo] - rgba[po]) > step || Math.abs(rgba[qo + 1] - rgba[po + 1]) > step
                || Math.abs(rgba[qo + 2] - rgba[po + 2]) > step) continue;
            const so = from[p] * 4;
            const dr = rgba[qo] - rgba[so], dg = rgba[qo + 1] - rgba[so + 1], db = rgba[qo + 2] - rgba[so + 2];
            if (dr * dr + dg * dg + db * db > color2) continue;
            dist[q] = d + 1;
            from[q] = from[p];
            out[q] = 255;
            queue[tail++] = q;
        }
    }
    return out;
}

/**
 * A mask with its edges snapped to the photo's.
 * @param {Uint8ClampedArray} rgba  the photo, w × h
 * @param {ArrayLike<number>} alpha  0–255 per pixel, w × h
 * @returns {Uint8ClampedArray}  0–255 per pixel
 */
export function refineAlpha(rgba, alpha, w, h, { radius = Math.max(2, Math.round(Math.max(w, h) * RADIUS_SHARE)), eps = EPSILON } = {}) {
    const n = w * h;
    const I = new Float32Array(n), p = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        const o = i * 4;
        I[i] = (0.2126 * rgba[o] + 0.7152 * rgba[o + 1] + 0.0722 * rgba[o + 2]) / 255;
        p[i] = alpha[i] / 255;
    }
    const q = guidedFilter(I, p, w, h, radius, eps);
    const [lo, hi] = FIRM;
    const out = new Uint8ClampedArray(n);
    for (let i = 0; i < n; i++) {
        const t = Math.min(1, Math.max(0, (q[i] - lo) / (hi - lo)));
        out[i] = Math.round(255 * t * t * (3 - 2 * t));
    }
    return out;
}

/** How far a straightened edge may stray from the traced one, as a share of the photo's longer side (8 px at 1000: more than the model's wobble, which straightening must take out end to end). */
export const STRAIGHTEN_SHARE = 0.008;

/**
 * The outlines of a mask, as closed loops of pixel-corner points, inside on
 * the right. Follows the cracks between inside and outside pixels.
 * @returns {Array<Array<[number, number]>>}
 */
export function traceLoops(inside, w, h) {
    const at = (x, y) => x >= 0 && y >= 0 && x < w && y < h && inside[y * w + x];
    // Directed edges along each inside pixel's outside sides, clockwise around it.
    const W1 = w + 1;
    const next = new Map(); // start vertex → list of end vertices
    const add = (x0, y0, x1, y1) => {
        const k = y0 * W1 + x0;
        const v = y1 * W1 + x1;
        const list = next.get(k);
        if (list) list.push(v); else next.set(k, [v]);
    };
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            if (!inside[y * w + x]) continue;
            if (!at(x, y - 1)) add(x, y, x + 1, y); // top, left to right
            if (!at(x + 1, y)) add(x + 1, y, x + 1, y + 1); // right, downward
            if (!at(x, y + 1)) add(x + 1, y + 1, x, y + 1); // bottom, right to left
            if (!at(x - 1, y)) add(x, y + 1, x, y); // left, upward
        }
    }
    const loops = [];
    for (const [start, ends] of next) {
        while (ends.length) {
            const loop = [];
            let from = start;
            let to = ends.pop();
            let guard = 0;
            loop.push([from % W1, Math.floor(from / W1)]);
            while (to !== start && guard++ < 4 * (w + 1) * (h + 1)) {
                loop.push([to % W1, Math.floor(to / W1)]);
                const options = next.get(to);
                if (!options || !options.length) break;
                // Where two loops touch at a corner, turn right: keeps them apart.
                let pick = 0;
                if (options.length > 1) {
                    const dx = to % W1 - from % W1, dy = Math.floor(to / W1) - Math.floor(from / W1);
                    pick = options.findIndex((v) => {
                        const ex = v % W1 - to % W1, ey = Math.floor(v / W1) - Math.floor(to / W1);
                        return dx * ey - dy * ex > 0; // a right turn (y down)
                    });
                    if (pick < 0) pick = 0;
                }
                from = to;
                to = options.splice(pick, 1)[0];
            }
            if (loop.length >= 4) loops.push(loop);
        }
    }
    return loops;
}

/** Fill closed polygons (even–odd: holes stay holes) into a 0/1 mask, sampling at pixel centres. */
export function fillLoops(loops, w, h) {
    const out = new Uint8Array(w * h);
    const edges = [];
    for (const loop of loops) {
        for (let i = 0; i < loop.length; i++) {
            const [x0, y0] = loop[i], [x1, y1] = loop[(i + 1) % loop.length];
            if (y0 !== y1) edges.push(y0 < y1 ? [x0, y0, x1, y1] : [x1, y1, x0, y0]);
        }
    }
    edges.sort((a, b) => a[1] - b[1]);
    const xs = [];
    let first = 0;
    for (let y = 0; y < h; y++) {
        const cy = y + 0.5;
        while (first < edges.length && edges[first][3] <= cy && edges[first][1] <= cy) first++;
        xs.length = 0;
        for (let i = first; i < edges.length; i++) {
            const [x0, y0, x1, y1] = edges[i];
            if (y0 > cy) break;
            if (y1 <= cy) continue;
            xs.push(x0 + ((cy - y0) * (x1 - x0)) / (y1 - y0));
        }
        xs.sort((a, b) => a - b);
        for (let i = 0; i + 1 < xs.length; i += 2) {
            const from = Math.max(0, Math.ceil(xs[i] - 0.5)), to = Math.min(w - 1, Math.floor(xs[i + 1] - 0.5));
            for (let x = from; x <= to; x++) out[y * w + x] = 1;
        }
    }
    return out;
}

/**
 * A mask with its outline straightened: traced, each run of edge that's
 * nearly straight made straight (within tol), and filled again. A wall's
 * edges are lines (a corner, the ceiling, a door frame); the model's outline
 * wobbles a few pixels either side of them.
 * @returns {Uint8Array}  0/1
 */
export function straightenMask(inside, w, h, tol = Math.max(1.5, Math.max(w, h) * STRAIGHTEN_SHARE)) {
    const loops = traceLoops(inside, w, h)
        .map((l) => fitLines(l, tol))
        .filter((l) => l.length >= 3);
    return fillLoops(loops, w, h);
}

/** sin 10°: a fitted line this close to vertical is made vertical. */
const VERTICAL_SLACK = 0.174;

/**
 * A closed loop redrawn as straight lines: cut into short runs, neighbouring
 * runs merged while one best-fit line still fits them all (every point
 * within tol of it), and the corners put where those lines meet. A wobble along a wall's edge becomes the line through it; a real
 * corner, which no one line fits, stays where it is.
 */
export function fitLines(loop, tol) {
    const n = loop.length;
    if (n < 8) return loop;
    // Running sums over the loop twice round, for any run's best-fit line in O(1).
    const N = 2 * n + 1;
    const Sx = new Float64Array(N), Sy = new Float64Array(N), Sxx = new Float64Array(N), Syy = new Float64Array(N), Sxy = new Float64Array(N);
    for (let i = 0; i < 2 * n; i++) {
        const [x, y] = loop[i % n];
        Sx[i + 1] = Sx[i] + x; Sy[i + 1] = Sy[i] + y;
        Sxx[i + 1] = Sxx[i] + x * x; Syy[i + 1] = Syy[i] + y * y; Sxy[i + 1] = Sxy[i] + x * y;
    }
    // The best-fit line through points a..b (b ≥ a, b - a < n): centre, direction, mean squared distance.
    const fit = (a, b) => {
        const m = b - a + 1;
        const cx = (Sx[b + 1] - Sx[a]) / m, cy = (Sy[b + 1] - Sy[a]) / m;
        const xx = (Sxx[b + 1] - Sxx[a]) / m - cx * cx, yy = (Syy[b + 1] - Syy[a]) / m - cy * cy, xy = (Sxy[b + 1] - Sxy[a]) / m - cx * cy;
        const tr = xx + yy, det = xx * yy - xy * xy;
        const small = tr / 2 - Math.sqrt(Math.max(0, tr * tr / 4 - det));
        const big = tr - small;
        // Direction: the eigenvector of the larger eigenvalue.
        let dx = xy, dy = big - xx;
        if (Math.abs(dx) + Math.abs(dy) < 1e-9) { dx = big - yy; dy = xy; }
        if (Math.abs(dx) + Math.abs(dy) < 1e-9) { dx = 1; dy = 0; }
        const len = Math.hypot(dx, dy);
        return { cx, cy, dx: dx / len, dy: dy / len, err: Math.max(0, small) };
    };
    // Start from runs of a few points each, beginning at a corner of the trace.
    const RUN = 4;
    let runs = [];
    for (let i = 0; i < n; i += RUN) runs.push([i, Math.min(n - 1, i + RUN - 1)]);
    const limit = (tol / 2) ** 2;
    // A merge's cost: how far the worst point strays from the one line (the
    // mean would let a long edge swallow a short one at an angle to it).
    const cost = (r1, r2) => {
        const a = r1[0], b = r2[1] < r1[0] ? r2[1] + n : r2[1];
        const L = fit(a, b);
        if (L.err > limit) return Infinity;
        let worst = 0;
        for (let i = a; i <= b; i++) {
            const [x, y] = loop[i % n];
            const d = Math.abs((x - L.cx) * L.dy - (y - L.cy) * L.dx);
            if (d > worst) worst = d;
        }
        return worst;
    };
    // Merge the cheapest neighbouring pair while it still fits one line.
    let costs = runs.map((r, i) => cost(r, runs[(i + 1) % runs.length]));
    while (runs.length > 3) {
        let best = -1, bestCost = tol;
        for (let i = 0; i < costs.length; i++) if (costs[i] <= bestCost) { bestCost = costs[i]; best = i; }
        if (best < 0) break;
        const j = (best + 1) % runs.length;
        const merged = [runs[best][0], runs[j][1]];
        if (j === 0) {
            runs[0] = merged; runs.pop(); costs.pop();
            const last = runs.length - 1;
            costs[last] = cost(runs[last], runs[0]);
            costs[0] = cost(runs[0], runs[1 % runs.length]);
        } else {
            runs.splice(best, 2, merged); costs.splice(best, 1);
            const prev = (best - 1 + runs.length) % runs.length;
            costs[best] = cost(runs[best], runs[(best + 1) % runs.length]);
            costs[prev] = cost(runs[prev], runs[best]);
        }
    }
    // Each run's line; corners where consecutive lines meet. Room photos are
    // taken upright, so a wall's corners and a door's sides are vertical: a
    // line within ~10° of vertical is made vertical, through its middle.
    const lines = runs.map(([a, b]) => {
        const L = fit(a, b < a ? b + n : b);
        if (Math.abs(L.dx) < VERTICAL_SLACK) { L.dx = 0; L.dy = L.dy < 0 ? -1 : 1; }
        return L;
    });
    const out = [];
    for (let i = 0; i < lines.length; i++) {
        const L1 = lines[i], L2 = lines[(i + 1) % lines.length];
        const end = loop[runs[i][1]];
        const cross = L1.dx * L2.dy - L1.dy * L2.dx;
        let px = end[0], py = end[1];
        if (Math.abs(cross) > 0.17) { // lines more than ~10° apart meet at a corner
            const t = ((L2.cx - L1.cx) * L2.dy - (L2.cy - L1.cy) * L2.dx) / cross;
            const ix = L1.cx + t * L1.dx, iy = L1.cy + t * L1.dy;
            if (Math.hypot(ix - end[0], iy - end[1]) <= 3 * tol) { px = ix; py = iy; }
        } else {
            // Nearly in line: the run's end, put onto its line.
            const t = (end[0] - L1.cx) * L1.dx + (end[1] - L1.cy) * L1.dy;
            px = L1.cx + t * L1.dx; py = L1.cy + t * L1.dy;
        }
        out.push([px, py]);
    }
    return out;
}

/** A straight run of outline at least this long (share of the photo's longer side) is drawn as an exact line, put on the photo's edge. */
export const LINE_SHARE = 0.05;
/** How far such a line may move to reach the photo's edge, as a share of the straightening tolerance (the model's wobble, not a jump to the next edge over). */
export const LINE_REACH = 0.6;
/** How much a line may turn to lie along the photo's edge, either way (radians, about 1.5°). */
const LINE_TURN = 0.026;
/** The least brightness step across a line, on average along it, that counts as an edge to put it on (about 5 of 255). */
export const LINE_STEP = 0.02;
/** And the share of the line along which the photo steps the same way: a real edge runs its whole length (furniture's outline doesn't). */
export const LINE_AGREE = 0.8;
/** An edge with no photo edge along it (white trim on a white wall) keeps the model's line, unless at least this share of it has some edge nearby (a curve, a shadow). */
export const LINE_FLAT = 0.3;
/** Neighbouring lines within this of each other's direction (sin of the angle, about 2°) are one edge. */
const LINE_SAME = 0.035;

/** Brightness at a point, between pixels (bilinear), clamped to the photo. */
function sample(I, w, h, x, y) {
    x = Math.min(w - 1.001, Math.max(0, x - 0.5));
    y = Math.min(h - 1.001, Math.max(0, y - 0.5));
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const i = y0 * w + x0;
    return (I[i] * (1 - fx) + I[i + 1] * fx) * (1 - fy) + (I[i + w] * (1 - fx) + I[i + w + 1] * fx) * fy;
}

/**
 * An outline's long straight edges put exactly on the photo's: each is
 * moved (a few pixels at most, turned a degree or so) to where the photo
 * steps most evenly from one side of it to the other (the bottom of the
 * crown molding, a door casing's edge), and neighbouring edges meet at a
 * sharp corner. Short edges (a curve: a pillow, a lamp) stay as they are.
 * Vertical edges stay vertical.
 * @param {Array<[number, number]>} poly  a closed outline (fitLines)
 * @param {Float32Array|Float32Array[]} I  the photo's brightness, 0–1 (or several measures: an edge in any one counts)
 * @returns {{ poly: Array<[number, number]>, lines: Array<{ a: [number, number], b: [number, number] }>, patches: Array<Array<[number, number]>> }}
 *   the new outline, its long edges where they now are, and the corners it squared off
 */
export function snapLines(poly, I, w, h, { minLen, reach, furniture = null }) {
    // The photo's brightness, or several measures of it (brightness, warmth): an edge in any one will do.
    const channels = Array.isArray(I) ? I : [I];
    const n = poly.length;
    const edges = [];
    for (let i = 0; i < n; i++) {
        const a = poly[i], b = poly[(i + 1) % n];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const dx = (b[0] - a[0]) / (len || 1), dy = (b[1] - a[1]) / (len || 1);
        edges.push({ cx: (a[0] + b[0]) / 2, cy: (a[1] + b[1]) / 2, dx, dy, len, long: len >= minLen });
    }
    // Furniture beside an edge (on either side, just past where it may move): it's
    // where the furniture hides the wall, which follows the furniture, not a line.
    const besideFurniture = (e) => {
        if (!furniture) return false;
        let hit = 0, m = 0;
        const nx = -e.dy, ny = e.dx, off = reach + 3;
        for (let t = -0.4 * e.len; t <= 0.4 * e.len; t += 2) {
            for (const side of [-1, 1]) {
                const x = Math.round(e.cx + t * e.dx + side * off * nx), y = Math.round(e.cy + t * e.dy + side * off * ny);
                if (x >= 0 && y >= 0 && x < w && y < h && furniture[y * w + x]) hit++;
            }
            m++;
        }
        return hit > 0.15 * m;
    };
    // The share of points along an edge with a clear edge in the photo
    // anywhere across it (within reach), in any measure.
    const edgesAcross = (e) => {
        const nx = -e.dy, ny = e.dx;
        let hit = 0, m = 0;
        for (let t = -0.35 * e.len; t <= 0.35 * e.len; t += 1) {
            let found = false;
            for (let o = -reach; o <= reach + 1e-9 && !found; o += 0.5) {
                const px = e.cx + t * e.dx + o * nx, py = e.cy + t * e.dy + o * ny;
                for (const C of channels) {
                    if (Math.abs(sample(C, w, h, px + 0.75 * nx, py + 0.75 * ny) - sample(C, w, h, px - 0.75 * nx, py - 0.75 * ny)) >= LINE_STEP) { found = true; break; }
                }
            }
            if (found) hit++;
            m++;
        }
        return hit / (m || 1);
    };
    for (const e of edges) {
        if (!e.long) continue;
        if (besideFurniture(e)) { e.long = false; continue; }
        const vertical = Math.abs(e.dx) < 1e-9;
        let best = null;
        for (let turn = vertical ? 0 : -LINE_TURN; turn <= (vertical ? 0 : LINE_TURN) + 1e-9; turn += LINE_TURN / 6) {
            const c = Math.cos(turn), sn = Math.sin(turn);
            const dx = e.dx * c - e.dy * sn, dy = e.dx * sn + e.dy * c;
            const nx = -dy, ny = dx;
            for (let o = -reach; o <= reach + 1e-9; o += 0.5) for (const C of channels) {
                // Along the middle of the edge (its ends may turn a corner), the step across it.
                let sum = 0, m = 0, up = 0, down = 0;
                for (let t = -0.35 * e.len; t <= 0.35 * e.len; t += 1) {
                    const px = e.cx + t * dx + o * nx, py = e.cy + t * dy + o * ny;
                    const d = sample(C, w, h, px + 0.75 * nx, py + 0.75 * ny) - sample(C, w, h, px - 0.75 * nx, py - 0.75 * ny);
                    sum += d;
                    m++;
                    if (d > 0.004) up++; else if (d < -0.004) down++;
                }
                const step = Math.abs(sum / (m || 1));
                const agree = Math.max(up, down) / (m || 1);
                // An edge the same strength nearer the model's line wins.
                const score = step * (1 - 0.25 * Math.abs(o) / reach);
                if (step >= LINE_STEP && agree >= LINE_AGREE && (!best || score > best.score)) best = { score, step, agree, dx, dy, cx: e.cx + o * nx, cy: e.cy + o * ny };
            }
        }
        if (best) { Object.assign(e, { dx: best.dx, dy: best.dy, cx: best.cx, cy: best.cy, step: best.step, agree: best.agree }); continue; }
        // No straight edge in the photo along it. Where there's no edge at all
        // (white trim on a white wall) the model's line is the best there is,
        // and straight beats the pixels' wobble; where there are edges that
        // aren't a line (a soft shadow, something in front), it's left to the pixels.
        if (edgesAcross(e) >= LINE_FLAT) e.long = false;
        else e.flat = true;
    }
    // Two lines next to each other running the same way are one edge the
    // outline split (at a bump): the longer one's line, so there's no jog.
    for (let pass = 0; pass < 2; pass++) {
        for (let i = 0; i < n; i++) {
            const e1 = edges[i], e2 = edges[(i + 1) % n];
            if (!e1.long || !e2.long || e1 === e2) continue;
            if (Math.abs(e1.dx * e2.dy - e1.dy * e2.dx) > LINE_SAME || e1.dx * e2.dx + e1.dy * e2.dy < 0) continue;
            const [from, to] = e1.len >= e2.len ? [e1, e2] : [e2, e1];
            const off = (to.cx - from.cx) * -from.dy + (to.cy - from.cy) * from.dx;
            if (Math.abs(off) > 2 * reach) continue;
            Object.assign(to, { dx: from.dx, dy: from.dy, cx: to.cx - off * -from.dy, cy: to.cy - off * from.dx });
        }
    }
    const meet = (e1, e2) => {
        const cross = e1.dx * e2.dy - e1.dy * e2.dx;
        if (Math.abs(cross) <= 0.17) return null;
        const t = ((e2.cx - e1.cx) * e2.dy - (e2.cy - e1.cy) * e2.dx) / cross;
        return [e1.cx + t * e1.dx, e1.cy + t * e1.dy];
    };
    // Two lines joined by a short cut across their corner that isn't an edge in
    // the photo (the model rounded the corner off): the cut goes, the lines meet.
    const cornerAt = new Map(); // vertex index → the corner it moves to
    const patches = []; // the cut-off corners, to be filled in
    const longIdx = [];
    for (let i = 0; i < n; i++) if (edges[i].long) longIdx.push(i);
    for (let k = 0; k < longIdx.length && longIdx.length > 1; k++) {
        const i = longIdx[k], j = longIdx[(k + 1) % longIdx.length];
        const gap = (j - i - 1 + n) % n;
        if (gap < 1 || gap > 3) continue;
        let cut = 0;
        for (let g = 1; g <= gap; g++) cut += edges[(i + g) % n].len;
        if (cut > minLen) continue;
        const q = meet(edges[i], edges[j]);
        if (!q) continue;
        // The cut's points: from the end of the one line to the start of the other.
        let near = true;
        for (let g = 1; g <= gap + 1; g++) { const p = poly[(i + g) % n]; if (Math.hypot(q[0] - p[0], q[1] - p[1]) > minLen) near = false; }
        if (!near) continue;
        // Not where furniture cuts the corner off: that's the furniture's outline.
        if (furniture) {
            const xs = [q[0]], ys = [q[1]];
            for (let g = 1; g <= gap + 1; g++) { xs.push(poly[(i + g) % n][0]); ys.push(poly[(i + g) % n][1]); }
            let hit = 0, m = 0;
            for (let y = Math.floor(Math.min(...ys)); y <= Math.ceil(Math.max(...ys)); y++) {
                for (let x = Math.floor(Math.min(...xs)); x <= Math.ceil(Math.max(...xs)); x++) {
                    if (x < 0 || y < 0 || x >= w || y >= h) continue;
                    m++;
                    if (furniture[y * w + x]) hit++;
                }
            }
            if (hit > 0.05 * m) continue;
        }
        const patch = [];
        for (let g = 1; g <= gap + 1; g++) { cornerAt.set((i + g) % n, q); patch.push(poly[(i + g) % n]); }
        patch.push(q);
        patches.push(patch);
        edges[i].bCorner = true;
        edges[j].aCorner = true;
    }
    // A corner between two lines is where they meet.
    const onto = (e, p) => { const t = (p[0] - e.cx) * e.dx + (p[1] - e.cy) * e.dy; return [e.cx + t * e.dx, e.cy + t * e.dy]; };
    const out = [];
    for (let i = 0; i < n; i++) {
        const e1 = edges[(i - 1 + n) % n], e2 = edges[i];
        const p = poly[i];
        if (cornerAt.has(i)) { out.push(cornerAt.get(i)); continue; }
        if (!e1.long && !e2.long) { out.push(p); continue; }
        // Beside a curve, the point just moves onto the line: where the line meets
        // a curve's direction can be far off.
        if (!e1.long || !e2.long) { out.push(onto(e1.long ? e1 : e2, p)); continue; }
        const cross = e1.dx * e2.dy - e1.dy * e2.dx;
        if (Math.abs(cross) > 0.17) {
            const t = ((e2.cx - e1.cx) * e2.dy - (e2.cy - e1.cy) * e2.dx) / cross;
            const q = [e1.cx + t * e1.dx, e1.cy + t * e1.dy];
            if (Math.hypot(q[0] - p[0], q[1] - p[1]) <= 2 * reach + 2) { out.push(q); continue; }
        }
        out.push(onto(e1.long && (!e2.long || e1.len >= e2.len) ? e1 : e2, p));
    }
    // Each line, and whether each end is a corner with another line (else it meets a curve).
    const lines = [];
    for (let i = 0; i < n; i++) {
        if (!edges[i].long) continue;
        lines.push({ a: out[i], b: out[(i + 1) % n], aCorner: edges[i].aCorner || edges[(i - 1 + n) % n].long, bCorner: edges[i].bCorner || edges[(i + 1) % n].long });
    }
    return { poly: out, lines, patches };
}

/**
 * What growAlpha may not grow into: what's outlined, and a fence just past
 * each straight stretch of the model's own outline (at least 3 × tol long),
 * a little further out than snapLines looks for the photo's edge. Where the
 * model drew a straight edge it saw where the wall ends; past it, wall-colored
 * is as likely a ledge, a sill or trim the same pale stone as the wall.
 * Only where what's past the edge wasn't outlined: beside something that
 * was (a ceiling, a picture, a lamp), growth fills the gap up to it. Growth
 * still fills where the outline is ragged (a corner, behind a chair).
 */
export function withFences(alpha, blocked, w, h, tol, reach) {
    const n = w * h;
    const inside = new Uint8Array(n);
    for (let i = 0; i < n; i++) inside[i] = alpha[i] >= 128 ? 1 : 0;
    const out = blocked ? Uint8Array.from(blocked) : new Uint8Array(n);
    const near = reach + 1, far = reach + 3;
    for (const loop of traceLoops(inside, w, h).map((l) => fitLines(l, tol))) {
        for (let k = 0; k < loop.length; k++) {
            const a = loop[k], b = loop[(k + 1) % loop.length];
            const ex = b[0] - a[0], ey = b[1] - a[1], ll = ex * ex + ey * ey;
            if (ll < 9 * tol * tol) continue;
            const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0]) - far)), x1 = Math.min(w - 1, Math.ceil(Math.max(a[0], b[0]) + far));
            const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1]) - far)), y1 = Math.min(h - 1, Math.ceil(Math.max(a[1], b[1]) + far));
            const fence = [];
            let outlined = 0, band = 0;
            for (let y = y0; y <= y1; y++) {
                for (let x = x0; x <= x1; x++) {
                    const i = y * w + x;
                    if (inside[i]) continue;
                    const px = x + 0.5 - a[0], py = y + 0.5 - a[1];
                    const t = Math.min(1, Math.max(0, (px * ex + py * ey) / ll));
                    const d = Math.hypot(px - t * ex, py - t * ey);
                    if (d > far) continue;
                    band++;
                    if (blocked?.[i]) outlined++;
                    if (d >= near) fence.push(i);
                }
            }
            if (outlined > 0.5 * band) continue;
            for (const i of fence) out[i] = 1;
        }
    }
    return out;
}

/**
 * 1 within d of any of the lines, else 0. An end that meets a curve is left
 * out (by d + 2 along the line): the curve beside it is the pixels' to fit.
 */
function nearLines(lines, w, h, d) {
    const out = new Uint8Array(w * h);
    for (const { a, b, aCorner = true, bCorner = true } of lines) {
        const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0]) - d)), x1 = Math.min(w - 1, Math.ceil(Math.max(a[0], b[0]) + d));
        const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1]) - d)), y1 = Math.min(h - 1, Math.ceil(Math.max(a[1], b[1]) + d));
        const ex = b[0] - a[0], ey = b[1] - a[1], ll = ex * ex + ey * ey || 1, len = Math.sqrt(ll);
        const t0 = aCorner ? 0 : (d + 2) / len, t1 = bCorner ? 1 : 1 - (d + 2) / len;
        if (t0 >= t1) continue;
        for (let y = y0; y <= y1; y++) {
            for (let x = x0; x <= x1; x++) {
                const px = x + 0.5 - a[0], py = y + 0.5 - a[1];
                const raw = (px * ex + py * ey) / ll;
                if ((!aCorner && raw < t0) || (!bCorner && raw > t1)) continue;
                const t = Math.min(1, Math.max(0, raw));
                if (Math.hypot(px - t * ex, py - t * ey) <= d) out[y * w + x] = 1;
            }
        }
    }
    return out;
}

/**
 * A wall, floor or ceiling made to fit the photo, for painting: grown into
 * what the model missed (growAlpha), its outline straightened (a wall's
 * edges are lines), its long straight edges put exactly on the photo's
 * (snapLines: straight to the end, square at the corners), its other edges
 * (curves: a pillow in front, a lamp) snapped to the photo's where it has
 * one (refineAlpha's guided filter), then made crisp: a hard edge with one
 * pixel of anti-aliasing, as a painter's tape line would leave. What was cut
 * out (`blocked`) or left out (a hole in the outline) stays out, except
 * along a straight edge: other outlines are as rough as the wall's was, and
 * would put back the wobble straightening took out. Growth stops just past
 * a straight stretch of the model's outline (withFences: a ledge the wall's
 * color), and a straight edge may not cut a corner deep into a thing
 * (`objects`) or a hole (dropWedges).
 * Work at the photo's own size: an edge drawn at a smaller size and scaled up
 * is soft however sharp it was.
 * @param {Uint8ClampedArray} rgba  the photo, w × h
 * @param {ArrayLike<number>} alpha  the outline, 0–255 per pixel, w × h
 * @param {ArrayLike<number>|null} blocked  nonzero where something else was outlined
 * @param {{ furniture?: ArrayLike<number>|null, objects?: ArrayLike<number>|null }} options  furniture: nonzero where furniture was outlined (its edges aren't the wall's lines); objects: nonzero where a thing (not a wall, floor or ceiling) was outlined
 * @returns {Uint8ClampedArray}  0–255 per pixel
 */
export function fitSurface(rgba, alpha, blocked, w, h, { radius = Math.max(2, Math.round(Math.max(w, h) * RADIUS_SHARE)), eps = EPSILON, furniture = null, objects = null } = {}) {
    const n = w * h;
    const hole = holes(alpha, w, h);
    const tol = Math.max(1.5, Math.max(w, h) * STRAIGHTEN_SHARE);
    const reach = Math.max(1, tol * LINE_REACH);
    const grown = growAlpha(rgba, alpha, withFences(alpha, blocked, w, h, tol, reach), w, h, { hole });
    const inside = new Uint8Array(n);
    for (let i = 0; i < n; i++) inside[i] = grown[i] >= 128 ? 1 : 0;
    const loops = traceLoops(inside, w, h).map((l) => fitLines(l, tol)).filter((l) => l.length >= 3);
    const straight = fillLoops(loops, w, h);
    const keepOut = (i) => (blocked?.[i] || hole[i]) && grown[i] < 128;
    const hard = snapHard(rgba, straight, w, h, { radius, eps, keepOut });
    // Along the long straight edges, the exact lines.
    // White trim on a white wall is often the same brightness, a shade warmer or cooler.
    const I = brightness(rgba, n);
    const warm = new Float32Array(n);
    for (let i = 0; i < n; i++) warm[i] = (rgba[i * 4] - rgba[i * 4 + 2]) / 255;
    const snapped = loops.map((l) => snapLines(l, [I, warm], w, h, { minLen: Math.max(24, Math.max(w, h) * LINE_SHARE), reach, furniture }));
    const lines = snapped.flatMap((s) => s.lines);
    const exact = fillLoops(snapped.map((s) => s.poly), w, h);
    const zone = lines.length ? nearLines(lines, w, h, reach + 2) : new Uint8Array(n);
    const patches = snapped.flatMap((s) => s.patches);
    if (patches.length) {
        const filled = fillLoops(patches, w, h);
        for (let i = 0; i < n; i++) if (filled[i]) zone[i] = 1;
    }
    // Where the furniture is known, every edge away from it is the straightened
    // outline's (a wall meets trim, a ceiling, a window in straight lines);
    // only beside furniture do the pixels decide (a pillow's curve).
    const nearFurniture = furniture ? boxMean(Float32Array.from(furniture), w, h, Math.ceil(reach + 3)) : null;
    for (let i = 0; i < n; i++) if (zone[i] || (nearFurniture && nearFurniture[i] < 1e-6)) hard[i] = exact[i];
    // A straight line may smooth over a ragged neighbouring outline, and run
    // into a ceiling's or another wall's rounded corner (theirs are as rough
    // as ours), but not cut a corner deep into a thing outlined (a picture
    // beside a lamp) or a hole the model left.
    dropWedges(hard, (i) => (objects?.[i] || hole[i]) && grown[i] < 128, w, h, tol / 2);
    // Specks the pixels left (a fleck of trim, a fleck of another outline):
    // too small to be wall, or anything worth painting around.
    dropSpecks(hard, w, h, Math.round(2 * tol * tol));
    const out = crisp(hard, w, h);
    // Along the lines, each pixel as much in as the line leaves it (by its
    // centre's distance from the line), so a line a shade off level is a
    // smooth edge, not a one-pixel step.
    const dist = new Float32Array(n).fill(Infinity);
    for (const { a, b } of lines) {
        const ex = b[0] - a[0], ey = b[1] - a[1], ll = ex * ex + ey * ey || 1;
        const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0]) - 1)), x1 = Math.min(w - 1, Math.ceil(Math.max(a[0], b[0]) + 1));
        const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1]) - 1)), y1 = Math.min(h - 1, Math.ceil(Math.max(a[1], b[1]) + 1));
        for (let y = y0; y <= y1; y++) {
            for (let x = x0; x <= x1; x++) {
                const i = y * w + x;
                if (!zone[i]) continue;
                const px = x + 0.5 - a[0], py = y + 0.5 - a[1];
                const t = Math.min(1, Math.max(0, (px * ex + py * ey) / ll));
                const d = Math.hypot(px - t * ex, py - t * ey);
                if (d < dist[i]) dist[i] = d;
            }
        }
    }
    for (let i = 0; i < n; i++) {
        if (dist[i] >= 1) continue;
        out[i] = Math.round(255 * Math.max(0, Math.min(1, hard[i] >= 0.5 ? 0.5 + dist[i] : 0.5 - dist[i])));
    }
    return out;
}

/**
 * Takes out of mask (0..1) each patch of it where keepOut(i) holds that is
 * at least minThick thick (some pixel that far from the patch's edge).
 * Thinner patches, slivers along a ragged outline, stay.
 */
export function dropWedges(mask, keepOut, w, h, minThick) {
    const n = w * h;
    const m = new Uint8Array(n);
    for (let i = 0; i < n; i++) m[i] = mask[i] >= 0.5 && keepOut(i) ? 1 : 0;
    const d = new Float32Array(n);
    for (let i = 0; i < n; i++) d[i] = m[i] ? Infinity : 0;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = y * w + x;
            if (!m[i]) continue;
            d[i] = Math.min(d[i], (x > 0 ? d[i - 1] : 0) + 1, (y > 0 ? d[i - w] : 0) + 1,
                (x > 0 && y > 0 ? d[i - w - 1] : 0) + 1.4, (x < w - 1 && y > 0 ? d[i - w + 1] : 0) + 1.4);
        }
    }
    for (let y = h - 1; y >= 0; y--) {
        for (let x = w - 1; x >= 0; x--) {
            const i = y * w + x;
            if (!m[i]) continue;
            d[i] = Math.min(d[i], (x < w - 1 ? d[i + 1] : 0) + 1, (y < h - 1 ? d[i + w] : 0) + 1,
                (x < w - 1 && y < h - 1 ? d[i + w + 1] : 0) + 1.4, (x > 0 && y < h - 1 ? d[i + w - 1] : 0) + 1.4);
        }
    }
    const seen = new Uint8Array(n);
    for (let s = 0; s < n; s++) {
        if (!m[s] || seen[s] || d[s] < minThick) continue;
        const stack = [s];
        seen[s] = 1;
        while (stack.length) {
            const i = stack.pop();
            mask[i] = 0;
            const x = i % w;
            for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
                if (j >= 0 && j < n && m[j] && !seen[j]) { seen[j] = 1; stack.push(j); }
            }
        }
    }
}

function brightness(rgba, n) {
    const I = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        const o = i * 4;
        I[i] = (0.2126 * rgba[o] + 0.7152 * rgba[o + 1] + 0.0722 * rgba[o + 2]) / 255;
    }
    return I;
}

/** A hard 0/1 mask with one pixel of blend, 0–255. */
/**
 * In a 0/1 mask, flip every 4-connected patch of 1s, and every patch of 0s
 * not touching the border, smaller than minArea pixels. In place.
 */
function dropSpecks(mask, w, h, minArea) {
    const n = w * h;
    const seen = new Uint8Array(n);
    const stack = new Int32Array(n);
    const patch = [];
    for (let s = 0; s < n; s++) {
        if (seen[s]) continue;
        const v = mask[s] >= 0.5 ? 1 : 0;
        let top = 0, border = false;
        patch.length = 0;
        stack[top++] = s;
        seen[s] = 1;
        while (top) {
            const i = stack[--top];
            patch.push(i);
            const x = i % w, y = (i - x) / w;
            if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border = true;
            const next = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
            for (const j of next) {
                if (j < 0 || seen[j] || (mask[j] >= 0.5 ? 1 : 0) !== v) continue;
                seen[j] = 1;
                stack[top++] = j;
            }
        }
        if (patch.length >= minArea || (v === 0 && border)) continue;
        for (const i of patch) mask[i] = 1 - v;
    }
}

function crisp(hard, w, h) {
    const soft = boxMean(hard, w, h, 1);
    const out = new Uint8ClampedArray(w * h);
    for (let i = 0; i < out.length; i++) out[i] = Math.round(255 * soft[i]);
    return out;
}

/**
 * Snap a 0/1 mask's edges to the edges in the photo, where it has some, then
 * make them crisp: a hard edge where the snapped mask crosses half, and one
 * pixel of blend. keepOut(i) forces a pixel out.
 */
export function snapEdges(rgba, inside, w, h, options = {}) {
    return crisp(snapHard(rgba, inside, w, h, options), w, h);
}

/** snapEdges before the blend: 1 inside, 0 outside. */
function snapHard(rgba, inside, w, h, { radius = Math.max(2, Math.round(Math.max(w, h) * RADIUS_SHARE)), eps = EPSILON, keepOut = null } = {}) {
    const n = w * h;
    const I = new Float32Array(n), p = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        const o = i * 4;
        I[i] = (0.2126 * rgba[o] + 0.7152 * rgba[o + 1] + 0.0722 * rgba[o + 2]) / 255;
        p[i] = inside[i] ? 1 : 0;
    }
    const q = guidedFilter(I, p, w, h, radius, eps);
    // Snapping only where the photo has an edge to snap to: on a plain wall
    // the guided filter is just a blur, which would round the straightened
    // corners and bring a wobble back.
    const II = new Float32Array(n);
    for (let i = 0; i < n; i++) II[i] = I[i] * I[i];
    const mI = boxMean(I, w, h, radius), mII = boxMean(II, w, h, radius);
    // Hard edge where the result crosses half, then one pixel of blend.
    const hard = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        const v = Math.max(0, mII[i] - mI[i] * mI[i]);
        const snap = v / (v + EDGE_VARIANCE);
        const m = snap * q[i] + (1 - snap) * p[i];
        hard[i] = m >= 0.5 && !keepOut?.(i) ? 1 : 0;
    }
    return hard;
}

/**
 * A window, door or frame outline as the four-sided shape it is: upright
 * sides (a level photo keeps uprights upright), and a straight top and bottom
 * over all of it, so a frame the model only half outlined is cut whole.
 * A sliver sticking out (a spur, a corner the model rounded) doesn't count.
 * 1 inside, 0 outside; null for an outline too small to shape, or one that
 * isn't four-sided (the shape would be far bigger than the outline's hull).
 */
export function squareOpening(mask, w, h) {
    const top = new Float64Array(w).fill(-1), bottom = new Float64Array(w).fill(-1), count = new Int32Array(w);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            if (!mask[y * w + x]) continue;
            if (top[x] < 0) top[x] = y;
            bottom[x] = y + 1;
            count[x]++;
        }
    }
    const cols = [];
    for (let x = 0; x < w; x++) if (count[x]) cols.push(x);
    if (cols.length < 6) return null;
    // The sides: where the columns are a real part of it, not a sliver.
    const counts = cols.map((x) => count[x]).sort((p, q) => p - q);
    const tall = counts[counts.length >> 1] * 0.25;
    const solid = cols.filter((x) => count[x] >= tall);
    const x0 = solid[0], x1 = solid[solid.length - 1] + 1;
    if (x1 - x0 < 6) return null;
    // Leave the ends out of the top and bottom: the model rounds corners off.
    const trim = Math.max(1, Math.round((x1 - x0) * 0.03));
    const inner = solid.filter((x) => x >= x0 + trim && x < x1 - trim);
    const use = inner.length >= 3 ? inner : solid;
    // A spike a few columns wide (a spur, a stray bit) is the median of the columns around it.
    const half = Math.max(2, Math.round((x1 - x0) * 0.04));
    const smooth = (v) => use.map((x, i) => {
        const near = use.slice(Math.max(0, i - half), i + half + 1).map((q) => v[q]).sort((p, q) => p - q);
        return [x + 0.5, near[near.length >> 1]];
    });
    const T = cover(smooth(top), -1);
    const B = cover(smooth(bottom), 1);
    const at = (L, x) => L.a + L.b * x;
    const shape = fillLoops([[[x0, at(T, x0)], [x1, at(T, x1)], [x1, at(B, x1)], [x0, at(B, x0)]]], w, h);
    let size = 0;
    for (let i = 0; i < shape.length; i++) size += shape[i];
    return size <= OPENING_SLACK * hullArea(cols.map((x) => [x, top[x], bottom[x]])) ? shape : null;
}

/** How much bigger than its outline's hull an opening's shape may be (a round-topped window is 1.1–1.3). */
const OPENING_SLACK = 1.35;

/** The area of the convex hull of columns [x, top, bottom] (each a pixel wide). */
function hullArea(cols) {
    const pts = [];
    for (const [x, t, b] of cols) pts.push([x, t], [x + 1, t], [x, b], [x + 1, b]);
    pts.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const half = (list) => {
        const hull = [];
        for (const p of list) {
            while (hull.length >= 2 && cross(hull[hull.length - 2], hull[hull.length - 1], p) <= 0) hull.pop();
            hull.push(p);
        }
        hull.pop();
        return hull;
    };
    const hull = [...half(pts), ...half([...pts].reverse())];
    let area = 0;
    for (let i = 0; i < hull.length; i++) {
        const [p, q] = [hull[i], hull[(i + 1) % hull.length]];
        area += p[0] * q[1] - q[0] * p[1];
    }
    return Math.abs(area) / 2;
}

/**
 * The straight line on one side of all the points (side −1: at or above
 * them, as y goes down the photo; 1: at or below) that the most of them sit
 * on: an edge the model drew in part lines up with the part it drew. Points
 * in order of x.
 */
function cover(ps, side) {
    // The hull on the line's side; each of its edges is a line on that side of all of them.
    const hull = [];
    for (const p of ps) {
        while (hull.length >= 2) {
            const [o, q] = [hull[hull.length - 2], hull[hull.length - 1]];
            const cross = (q[0] - o[0]) * (p[1] - o[1]) - (q[1] - o[1]) * (p[0] - o[0]);
            if (side < 0 ? cross <= 0 : cross >= 0) hull.pop(); else break;
        }
        hull.push(p);
    }
    let best = null;
    for (let i = 0; i + 1 < hull.length; i++) {
        const [p, q] = [hull[i], hull[i + 1]];
        const b = (q[1] - p[1]) / (q[0] - p[0] || 1), a = p[1] - b * p[0];
        let on = 0, cost = 0;
        for (const [x, y] of ps) { const d = Math.abs(y - (a + b * x)); cost += d; if (d <= 1) on++; }
        if (!best || on > best.on || (on === best.on && cost < best.cost)) best = { a, b, on, cost };
    }
    if (best) return best;
    const edge = side < 0 ? Math.min(...ps.map(([, y]) => y)) : Math.max(...ps.map(([, y]) => y));
    return { a: edge, b: 0 };
}
