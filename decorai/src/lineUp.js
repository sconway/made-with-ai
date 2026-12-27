// Furniture lining up with other furniture as it's dragged: edges and middles in
// line, the same gap on both sides, and how far it is to what's around it.
// Everything is in the plan's own units.
import { wallPoints } from './planGeometry.js';

/** The upright box round a piece, however it's turned. `square` is whether its sides are upright too. */
export function boxOf(f) {
    const turn = (f.rotation || 0) * Math.PI / 180, cos = Math.abs(Math.cos(turn)), sin = Math.abs(Math.sin(turn));
    const w = (f.width * cos + f.height * sin) / 2, h = (f.width * sin + f.height * cos) / 2, x = f.x + f.width / 2, y = f.y + f.height / 2;
    return { x: [x - w, x + w], y: [y - h, y + h], square: Math.min(cos, sin) < 1e-3 };
}
const mid = ([a, b]) => (a + b) / 2;
const other = (axis) => (axis === 'x' ? 'y' : 'x');
/** What two stretches share, or null. */
const shared = (a, b) => { const from = Math.max(a[0], b[0]), to = Math.min(a[1], b[1]); return to - from > 1 ? [from, to] : null; };

/** The nearest thing to a box one way along `axis`: how far, where across, and the piece if it isn't a wall. */
function nearest(box, axis, way, solid, walls, thicknessOf) {
    const across = other(axis), edge = box[axis][way > 0 ? 1 : 0], middle = mid(box[across]);
    let best = null;
    for (const o of solid) {
        const at = shared(o.box[across], box[across]), far = at && (o.box[axis][way > 0 ? 0 : 1] - edge) * way;
        if (at && far > -1 && (!best || far < best.far)) best = { far, at: mid(at), o };
    }
    for (const wall of walls) {
        const points = wallPoints(wall);
        points.slice(1).forEach((q, i) => {
            const p = points[i], span = q[across] - p[across], t = (middle - p[across]) / span;
            if (!(t >= 0 && t <= 1)) return;
            // To its face, not its middle
            const far = (p[axis] + (q[axis] - p[axis]) * t - edge) * way - thicknessOf(wall) / 2 * Math.hypot(q.x - p.x, q.y - p.y) / Math.abs(span);
            if (far > -1 && (!best || far < best.far)) best = { far, at: middle };
        });
    }
    return best;
}

/** Every way `box` can line up along `axis`: { by, rank }. A lower rank wins when it's as near. */
function ways(box, axis, others) {
    const out = [], own = box[axis];
    for (const o of others) {
        const [a, b] = o.box[axis];
        out.push({ by: mid([a, b]) - mid(own), rank: 0 });
        if (!box.square || !o.box.square) continue;
        for (const [mine, theirs] of [[0, a], [1, b], [0, b], [1, a]]) out.push({ by: theirs - own[mine], rank: 1 });
    }
    // The same gap: between two, or carrying on a row
    const row = box.square ? others.filter((o) => o.solid && o.box.square && shared(o.box[other(axis)], box[other(axis)])).sort((p, q) => p.box[axis][0] - q.box[axis][0]) : [];
    const size = own[1] - own[0];
    row.slice(1).forEach((q, i) => {
        const p = row[i], from = p.box[axis][1], to = q.box[axis][0], gap = to - from;
        if (gap < 1) return;
        if (gap > size + 1) out.push({ by: (from + to - size) / 2 - own[0], rank: 2 });
        out.push({ by: q.box[axis][1] + gap - own[0], rank: 2 }, { by: p.box[axis][0] - gap - own[1], rank: 2 });
    });
    return out;
}

/**
 * Line a piece up with the others near it.
 * @param {object} piece where it's been dragged to
 * @param {Array<{ box: object, solid: boolean }>} others `solid` is false for what other things can stand on, like a rug
 * @param {number} within how near counts
 * @param {{ x: boolean, y: boolean }} free the directions it isn't already held in, by a wall
 * @param {Array} walls to be in the middle between, where no furniture is nearer
 * @returns {{ x: number | null, y: number | null }} how far to move it each way, or null where nothing lines up
 */
export function lineUp(piece, others, within, free = { x: true, y: true }, walls = [], thicknessOf = () => 0) {
    const box = boxOf(piece), out = { x: null, y: null }, solid = others.filter((o) => o.solid);
    for (const axis of ['x', 'y']) {
        if (!free[axis]) continue;
        const all = ways(box, axis, others);
        if (box.square && walls.length) {
            const [back, on] = [-1, 1].map((way) => nearest(box, axis, way, solid, walls, thicknessOf));
            if (back && on && !back.o && !on.o && back.far + on.far > 2) all.push({ by: (on.far - back.far) / 2, rank: 2 });
        }
        const near = all.filter((w) => Math.abs(w.by) <= within);
        if (near.length) out[axis] = near.reduce((best, w) => (Math.abs(w.by) - Math.abs(best.by) || w.rank - best.rank) < 0 ? w : best).by;
    }
    return out;
}

/** The lines to draw for a piece where it is now: { axis, at, from, to }, one for each place it's in line. */
export function linesFor(piece, others) {
    const box = boxOf(piece);
    return ['x', 'y'].flatMap((axis) => {
        const lines = new Map(), across = other(axis), marks = (b) => (b.square ? [b[axis][0], mid(b[axis]), b[axis][1]] : [mid(b[axis])]), own = marks(box);
        for (const o of others) {
            const theirs = marks(o.box);
            own.forEach((v, i) => theirs.forEach((t, j) => {
                const middle = (list, k) => list.length === 1 || k === 1;
                if (Math.abs(v - t) > 0.5 || middle(own, i) !== middle(theirs, j)) return;
                const key = Math.round(t), was = lines.get(key) || { axis, at: t, from: box[across][0], to: box[across][1] };
                lines.set(key, { ...was, from: Math.min(was.from, o.box[across][0]), to: Math.max(was.to, o.box[across][1]) });
            }));
        }
        return [...lines.values()];
    });
}

/**
 * How far it is from a piece to the nearest thing each way: { axis, from, to, at, equal }.
 * With `equal`, the same gap is on its other side, or next along; that one is in the list too.
 */
export function gapsFor(piece, others, walls, thicknessOf, most) {
    const box = boxOf(piece), solid = others.filter((o) => o.solid), sides = [];
    if (!box.square) return [];
    for (const axis of ['x', 'y']) for (const way of [-1, 1]) {
        const best = nearest(box, axis, way, solid, walls, thicknessOf);
        if (best) sides.push({ axis, way, ...best });
    }
    const gap = (axis, edge, way, { far, at }) => ({ axis, from: Math.min(edge, edge + far * way), to: Math.max(edge, edge + far * way), at });
    const out = [];
    for (const s of sides) {
        const back = sides.find((x) => x.axis === s.axis && x.way === -s.way);
        const beyond = s.o && nearest(s.o.box, s.axis, s.way, solid.filter((o) => o !== s.o), [], thicknessOf);
        const same = (x) => !!x && s.far > 1 && Math.abs(x.far - s.far) < 0.5;
        const equal = (!!back && !back.o === !s.o && same(back)) || same(beyond);
        if (s.far > 1 && (s.far <= most || equal)) out.push({ ...gap(s.axis, box[s.axis][s.way > 0 ? 1 : 0], s.way, s), equal });
        if (s.o && same(beyond)) out.push({ ...gap(s.axis, s.o.box[s.axis][s.way > 0 ? 1 : 0], s.way, beyond), equal: true });
    }
    return out;
}

