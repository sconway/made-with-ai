import { canFlatten, trueRatio } from './flatten.js';

/**
 * Finding the four corners to flatten a photo by: the sheet a plan is on, its
 * outer walls, or a big room in it. Plain pixels in and corners out, tested in
 * test/unit/findCorners.test.mjs.
 *
 * Edges are kept with which side of them is lighter. All four sides of a sheet
 * are lighter on the inside and all four outer walls are lighter on the
 * outside, so lines that don't belong together are rarely tried together.
 */

const TURN = Math.PI * 2;
const ANGLES = 180; // two degrees each, all the way around
const PER_SIDE = 16; // lines tried for each side
const apart = (a, b) => Math.abs(((a - b) % TURN + TURN * 1.5) % TURN - Math.PI);

/** The picture's edges, one pixel thin: which way is lighter at each (radians), or NaN. */
function edgesOf({ data, width, height }) {
    const gray = new Float32Array(width * height);
    for (let i = 0; i < gray.length; i++) gray[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
    // Evens out grain
    for (const step of [1, width]) {
        const from = gray.slice();
        for (let i = step; i < gray.length - step; i++) gray[i] = (from[i - step] + 2 * from[i] + from[i + step]) / 4;
    }
    const gx = new Float32Array(gray.length), gy = new Float32Array(gray.length), strength = new Float32Array(gray.length);
    const rim = 3, counts = new Uint32Array(256); // the picture's own border is no edge
    for (let y = rim; y < height - rim; y++) {
        for (let x = rim; x < width - rim; x++) {
            const i = y * width + x;
            const [a, b, c, d] = [gray[i - width - 1], gray[i - width + 1], gray[i + width - 1], gray[i + width + 1]];
            gx[i] = (b + d - a - c + 2 * (gray[i + 1] - gray[i - 1])) / 8;
            gy[i] = (c + d - a - b + 2 * (gray[i + width] - gray[i - width])) / 8;
            strength[i] = Math.hypot(gx[i], gy[i]);
            counts[Math.min(255, strength[i] * 4 | 0)]++;
        }
    }
    let least = 255;
    for (let seen = 0; least > 10 && seen < gray.length * 0.15; least--) seen += counts[least];
    least /= 4;
    const lighter = new Float32Array(gray.length).fill(NaN);
    for (let y = rim; y < height - rim; y++) {
        for (let x = rim; x < width - rim; x++) {
            const i = y * width + x, s = strength[i];
            if (s <= least) continue;
            const step = Math.abs(gx[i]) > Math.abs(gy[i]) ? 1 : width; // the strongest across the edge
            if (s >= strength[i - step] && s > strength[i + step]) lighter[i] = Math.atan2(gy[i], gx[i]);
        }
    }
    return lighter;
}

/** The longest straight edges: { angle, at }, `angle` the way that's lighter and `at` how far that way from the middle. */
function linesOf(points) {
    const reach = Math.ceil(points.reach / 2) + 1, across = reach * 2 + 1;
    const cos = Float64Array.from({ length: ANGLES }, (_, i) => Math.cos(i * TURN / ANGLES)), sin = Float64Array.from({ length: ANGLES }, (_, i) => Math.sin(i * TURN / ANGLES));
    const votes = new Float32Array(ANGLES * across);
    for (let n = 0; n < points.x.length; n++) {
        const near = Math.round(points.way[n] / TURN * ANGLES);
        for (let k = -3; k <= 3; k++) {
            const a = (near + k + ANGLES * 2) % ANGLES;
            votes[a * across + Math.round((points.x[n] * cos[a] + points.y[n] * sin[a]) / 2) + reach]++;
        }
    }
    // For each of the four ways a side can face, the lines with most on them
    const sides = [[], [], [], []], least = points.reach * 0.06;
    const order = [];
    for (let i = 0; i < votes.length; i++) if (votes[i] > least) order.push(i);
    order.sort((a, b) => votes[b] - votes[a]);
    for (const i of order) {
        const angle = Math.floor(i / across) * TURN / ANGLES;
        const side = Math.round(angle / (TURN / 4)) % 4;
        if (sides[side].length >= PER_SIDE) {
            if (sides.every(s => s.length >= PER_SIDE)) break;
            continue;
        }
        const line = settle(points, { angle, at: (i % across - reach) * 2 });
        if (line && !sides[side].some(l => same(l, line, points.reach))) sides[side].push(line);
    }
    return sides;
}

/** Whether two lines are as good as one within the picture. */
function same(a, b, reach) {
    const turn = apart(a.angle, b.angle);
    return turn < 0.12 && Math.abs(a.at - b.at) < 3 + turn * reach * 0.25 && turn * reach * 0.25 < 6;
}

/** A line moved to run through the middle of the points on it. */
function settle(points, line) {
    for (const by of [3.5, 2.5, 1.8]) {
        const cos = Math.cos(line.angle), sin = Math.sin(line.angle);
        let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0, syy = 0;
        for (let i = 0; i < points.x.length; i++) {
            const x = points.x[i], y = points.y[i];
            if (Math.abs(x * cos + y * sin - line.at) > by || apart(points.way[i], line.angle) > 0.3) continue;
            n++; sx += x; sy += y; sxx += x * x; sxy += x * y; syy += y * y;
        }
        if (n < 12) return null;
        const mx = sx / n, my = sy / n;
        // Across the way the points spread, on the lighter side
        let angle = 0.5 * Math.atan2(2 * (sxy / n - mx * my), sxx / n - mx * mx - syy / n + my * my) + Math.PI / 2;
        if (apart(angle, line.angle) > Math.PI / 2) angle += Math.PI;
        if (apart(angle, line.angle) > 0.12) return null;
        line = { angle, at: mx * Math.cos(angle) + my * Math.sin(angle) };
    }
    return line;
}

/** How much of a line has an edge under it: `share(from, to)` between two places along it. */
function coverOf(lighter, width, height, line) {
    const reach = Math.ceil(Math.hypot(width, height) / 2) + 2, cos = Math.cos(line.angle), sin = Math.sin(line.angle);
    const hit = new Uint8Array(reach * 2);
    for (let t = -reach; t < reach; t++) {
        for (let off = -2; off <= 2 && !hit[t + reach]; off++) {
            const x = Math.round((line.at + off) * cos - t * sin + width / 2), y = Math.round((line.at + off) * sin + t * cos + height / 2);
            if (x >= 0 && y >= 0 && x < width && y < height && apart(lighter[y * width + x], line.angle) < 0.35) hit[t + reach] = 1;
        }
    }
    const sum = new Uint32Array(hit.length + 1);
    for (let i = 0; i < hit.length; i++) sum[i + 1] = sum[i] + (hit[i] || (hit[i - 1] && hit[i + 1]) ? 1 : 0);
    const place = (t) => Math.max(0, Math.min(hit.length, Math.round(t) + reach));
    return (from, to) => { const a = place(Math.min(from, to)), b = place(Math.max(from, to)); return b > a ? (sum[b] - sum[a]) / (b - a) : 0; };
}

function meet(a, b) {
    const ca = Math.cos(a.angle), sa = Math.sin(a.angle), cb = Math.cos(b.angle), sb = Math.sin(b.angle), under = ca * sb - cb * sa;
    return Math.abs(under) < 0.3 ? null : { x: (a.at * sb - b.at * sa) / under, y: (b.at * ca - a.at * cb) / under };
}

/**
 * The four corners of the biggest clear rectangle in a photo, as it's seen from wherever it was taken: top left,
 * top right, bottom right, bottom left, in the picture's pixels. Null if there's none to be sure of.
 * @param {{ data: Uint8ClampedArray, width: number, height: number }} picture as getImageData gives it; about 640 pixels across is plenty
 */
export function findCorners(picture) {
    const { width, height } = picture, lighter = edgesOf(picture);
    const points = { x: [], y: [], way: [], reach: Math.hypot(width, height) };
    for (let i = 0; i < lighter.length; i++) {
        if (Number.isNaN(lighter[i])) continue;
        points.x.push(i % width - width / 2);
        points.y.push(Math.floor(i / width) - height / 2);
        points.way.push(lighter[i]);
    }
    const [right, down, left, up] = linesOf(points).map(lines => lines.map(l => ({ ...l, cover: coverOf(lighter, width, height, l) })));
    const along = (l, p) => p.y * Math.cos(l.angle) - p.x * Math.sin(l.angle);
    const inside = (p) => p && Math.abs(p.x) <= width / 2 + 2 && Math.abs(p.y) <= height / 2 + 2;

    /** Between two corners: how much of it is there, and how surely it reaches each. */
    const sideOf = (l, p, q) => {
        const a = along(l, p), b = along(l, q), end = (b - a) * 0.08;
        return { all: l.cover(a, b), ends: [l.cover(a, a + end), l.cover(b - end, b)] };
    };
    let best = null, most = 0;
    // Lighter inside: a sheet, or a room between its walls. Lighter outside: the outer walls.
    for (const [tops, rights, bottoms, lefts] of [[down, left, up, right], [up, right, down, left]]) {
        for (const t of tops) for (const l of lefts) {
            const a = meet(t, l);
            if (!inside(a)) continue;
            for (const r of rights) {
                const b = meet(t, r);
                if (!inside(b) || b.x - a.x < width * 0.2) continue;
                const top = sideOf(t, a, b);
                if (top.all < 0.6) continue;
                for (const o of bottoms) {
                    const c = meet(o, r), d = meet(o, l);
                    if (!inside(c) || !inside(d) || d.y - a.y < height * 0.2 || c.y - b.y < height * 0.2) continue;
                    const size = Math.abs((c.x - a.x) * (d.y - b.y) - (d.x - b.x) * (c.y - a.y)) / 2 / (width * height);
                    if (size < 0.1 || Math.sqrt(size) <= most) continue;
                    const sides = [top, sideOf(r, b, c), sideOf(o, c, d), sideOf(l, d, a)];
                    if (sides.some(s => s.all < 0.6)) continue;
                    let score = Math.sqrt(size);
                    sides.forEach((s, i) => { score *= s.all * (0.4 + 0.6 * Math.min(s.ends[1], sides[(i + 1) % 4].ends[0])); });
                    if (score <= most) continue;
                    const corners = [a, b, c, d].map(p => ({ x: p.x + width / 2, y: p.y + height / 2 }));
                    if (!canFlatten(corners)) continue;
                    const ratio = trueRatio(corners, picture);
                    if (!(ratio > 0.2 && ratio < 5)) continue;
                    best = corners;
                    most = score;
                }
            }
        }
    }
    return most > 0.12 ? best : null;
}
