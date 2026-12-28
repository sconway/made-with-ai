// The shapes of what's on a floor, in feet, and what gets in the way of what: for the
// plan check (planCheck.js) and for finding a piece a place (placeFurniture.js).
import { doorKind, furnitureFootprint, isDownStairs, isOutOfTheWay, isRug, pointInPolygon, signedArea, stairsWay } from './planGeometry.js';

export const FOOT = 50; // a saved plan's units to a foot
/** How far into a wall a piece can be drawn before it's worth saying. */
export const INTO_WALL = 0.25;
/** How far in front of a door has to be clear, and how much of its width. */
const DOORWAY = 2, THROUGH = 2;
/** A way through narrower than this is too narrow, and one under `NO_WAY` isn't one. */
const NARROW = 2.5, NO_WAY = 1;
/** Moved without a thought, or up on a wall: never in the way. */
const LIGHT = new Set(['dining-chair', 'office-chair', 'bar-stool', 'ottoman', 'towel-holder', 'light-fixture', 'floor-mat']);
export const ON_WALL = new Set(['towel-holder', 'light-fixture']);
/** Nobody has to be able to walk up to these: they fill corners and gaps. */
const NO_VISITS = new Set(['floor-plant', 'floor-lamp', 'side-table', 'coffee-table', 'floor-mirror']);
/** Two pieces can be drawn this far into each other before it's worth saying. */
const INTO_EACH_OTHER = 0.3;
/** What goes together in one place: a seat at a table, a sink or a stove in a counter, a dryer on a washer. */
const SEATS = new Set(['dining-chair', 'office-chair', 'bar-stool', 'ottoman', 'bench', 'armchair']);
const TABLES = new Set(['dining-table', 'round-table', 'dining-set', 'desk', 'corner-desk', 'conference-table', 'vanity', 'console-table', 'counter', 'kitchen-island']);
const COUNTERS = new Set(['counter', 'kitchen-island']);
const FITTED = new Set(['counter', 'sink-kitchen', 'stove', 'dishwasher', 'wall-oven', 'washer', 'dryer']);
const together = (a, b) => [[a, b], [b, a]].some(([p, q]) => (SEATS.has(p) && TABLES.has(q)) || (COUNTERS.has(p) && FITTED.has(q)) || (p === 'washer' && q === 'dryer') || (p === 'wall-oven' && q === 'pantry'));
/** A room this small, in square feet, is a closet: what's in it may well be right behind its door. */
export const CLOSET = 20;

// ── Shapes ──────────────────────────────────────────────────────────────────
export const cornersOf = ({ x, y, cos, sin, w, h }) => [[-w, -h], [w, -h], [w, h], [-w, h]].map(([a, b]) => ({ x: x + a * cos - b * sin, y: y + a * sin + b * cos }));

/** What two shapes without dents have in common. Both go round the same way, as cornersOf has them. */
export function common(shape, by) {
    let out = shape;
    for (let i = 0; i < by.length && out.length; i++) {
        const a = by[i], b = by[(i + 1) % by.length], side = (p) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
        out = out.flatMap((p, j) => {
            const q = out[(j + 1) % out.length], s = side(p), t = side(q);
            const cut = { x: p.x + (q.x - p.x) * s / (s - t), y: p.y + (q.y - p.y) * s / (s - t) };
            return [...(s >= 0 ? [p] : []), ...(s >= 0 !== t >= 0 ? [cut] : [])];
        });
    }
    return out;
}
export const areaOf = (points) => (points.length < 3 ? 0 : Math.abs(signedArea(points)));
export const middleOf = (points) => ({ x: points.reduce((sum, p) => sum + p.x, 0) / points.length, y: points.reduce((sum, p) => sum + p.y, 0) / points.length });

/** How far two boxes are into each other: the least either would have to move. 0 or less if they're apart. */
export function depth(a, b) {
    const p = cornersOf(a), q = cornersOf(b);
    return Math.min(...[[a.cos, a.sin], [-a.sin, a.cos], [b.cos, b.sin], [-b.sin, b.cos]].map(([x, y]) => {
        const [s, t] = [p, q].map((c) => c.map((v) => v.x * x + v.y * y));
        return Math.min(Math.max(...s) - Math.min(...t), Math.max(...t) - Math.min(...s));
    }));
}

function fromBox(x, y, box) {
    const dx = x - box.x, dy = y - box.y;
    return Math.hypot(Math.max(0, Math.abs(dx * box.cos + dy * box.sin) - box.w), Math.max(0, Math.abs(-dx * box.sin + dy * box.cos) - box.h));
}

// ── What's on a floor ───────────────────────────────────────────────────────
/** `labelOf` names what has no name of its own. */
export const piecesOf = (floor, labelOf = (id) => id.replace(/-/g, ' ')) => floor.furniture.filter((f) => !isOutOfTheWay(f.typeId) && !isRug(f.typeId)).map((f) => {
    const x = (f.x + f.width / 2) / FOOT, y = (f.y + f.height / 2) / FOOT, turn = (f.rotation || 0) * Math.PI / 180, cos = Math.cos(turn), sin = Math.sin(turn);
    return {
        id: f.id, typeId: f.typeId, name: f.name || (f.typeId === 'stairs' ? 'Stairs' : labelOf(f.typeId)), x, y, light: LIGHT.has(f.typeId), ...(f.typeId === 'stairs' && { way: stairsWay(f), down: isDownStairs(f) }),
        boxes: furnitureFootprint(f.typeId, f.width / FOOT, f.height / FOOT).map((r) => ({ x: x + r.x * cos - r.y * sin, y: y + r.x * sin + r.y * cos, cos, sin, w: r.width / 2, h: r.height / 2 })),
    };
});

/** The doors, with `at(along, out)` for a point beside each: along its wall from its middle, and out to the side it opens to. */
export function doorsOf(floor, types = ['door']) {
    const all = [
        ...floor.walls.filter((w) => !w.control).flatMap((w) => w.openings.map((o) => ({ o, a: w.start, b: w.end, share: o.position, width: o.width, thickness: w.thickness > 0 ? w.thickness : floor.thickness }))),
        ...floor.freeformOpenings.map((o) => ({ o, a: o.start, b: o.end, share: 0.5, width: Math.hypot(o.end.x - o.start.x, o.end.y - o.start.y), thickness: floor.thickness, free: true })),
    ].filter(({ o }) => types.includes(o.type));
    const doors = [];
    for (const { o, a, b, share, width, thickness, free } of all) {
        const long = Math.hypot(b.x - a.x, b.y - a.y);
        if (!long) continue;
        const u = { x: (b.x - a.x) / long, y: (b.y - a.y) / long }, side = o.swingInvert ? 1 : -1;
        const x = (a.x + (b.x - a.x) * share) / FOOT, y = (a.y + (b.y - a.y) * share) / FOOT;
        if (doors.some((d) => Math.hypot(d.x - x, d.y - y) < 0.1)) continue; // on two walls that lie on each other
        doors.push({ id: o.id, free, x, y, kind: o.type === 'door' ? doorKind(o) : 'open', right: !!o.swingRight, width: width / FOOT, half: thickness / FOOT / 2, at: (along, out) => ({ x: x + u.x * along - u.y * out * side, y: y + u.y * along + u.x * out * side }) });
    }
    return doors;
}

/** Shapes from a door's own points, going round the way `common` needs. */
export const shapeAt = (door, points) => { const shape = points.map(([along, out]) => door.at(along, out)); return signedArea(shape) < 0 ? shape.reverse() : shape; };

/** What each leaf of a door that swings passes over. */
export function sweeps({ kind, right, width }) {
    if (kind !== 'swing' && kind !== 'double') return [];
    const leaves = kind === 'double' ? [[-width / 2, 1], [width / 2, -1]] : [[right ? width / 2 : -width / 2, right ? -1 : 1]], long = kind === 'double' ? width / 2 : width;
    return leaves.map(([hinge, way]) => [[hinge, 0], ...Array.from({ length: 9 }, (_, i) => i * Math.PI / 16).map((a) => [hinge + way * Math.cos(a) * long, Math.sin(a) * long])]);
}

// ── Furniture in furniture ──────────────────────────────────────────────────
/** Pieces standing in others, as { piece, others, at }. One that's in several is said once, with all of them. */
export function overlaps(pieces) {
    const found = [];
    const standing = pieces.filter((p) => !ON_WALL.has(p.typeId));
    standing.forEach((a, i) => {
        for (const b of standing.slice(i + 1)) {
            if (together(a.typeId, b.typeId)) continue;
            if (a.way && b.way && a.down !== b.down) continue; // one flight carrying on up over another
            let worst = null;
            for (const p of a.boxes) for (const q of b.boxes) { const d = depth(p, q); if (d > INTO_EACH_OTHER && (!worst || d > worst.d)) worst = { d, at: middleOf(common(cornersOf(p), cornersOf(q))) }; }
            if (worst) found.push({ pair: [a, b], ...worst });
        }
    });
    const out = [];
    while (found.length) {
        const times = (p) => found.filter((f) => f.pair.includes(p)).length, size = (p) => p.boxes.reduce((sum, b) => sum + b.w * b.h, 0);
        // The one in the most others, or else the smaller, as that's easier to move
        const piece = found.flatMap((f) => f.pair).reduce((best, p) => ((times(p) - times(best) || size(best) - size(p)) > 0 ? p : best)), own = found.filter((f) => f.pair.includes(piece));
        out.push({ piece, others: own.map((f) => f.pair.find((p) => p !== piece)), at: own.reduce((best, f) => (f.d > best.d ? f : best)).at });
        for (const f of own) found.splice(found.indexOf(f), 1);
    }
    return out;
}

// ── Stairs ──────────────────────────────────────────────────────────────────
/** Stairs on both floors are the same flight if this much of the smaller lies over the other. */
const SAME_FLIGHT = 0.8;

/**
 * How the stairs on one floor meet those on the next, from the pieces on each.
 * @returns {{ noTop: Array, noBottom: Array, apart: Array<{ up, down, by: number }>, sameWay: Array, over: Array<{ piece, at }> }}
 *   flights up with nothing at the top, and down with nothing below; pairs that aren't over each other, and how far
 *   apart their middles are; stairs down with their arrow the same way as the ones below; and what stands over the opening
 */
export function flightsBetween(lower, upper) {
    const ups = lower.filter((p) => p.way && !p.down), downs = upper.filter((p) => p.down), size = ({ boxes: [b] }) => b.w * b.h * 4;
    const far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y), covered = (a, b) => areaOf(common(cornersOf(a.boxes[0]), cornersOf(b.boxes[0]))) / Math.min(size(a), size(b));
    const left = { ups: new Set(ups), downs: new Set(downs) }, sameWay = [], apart = [];
    /** The nearest first, so that two flights beside each other each get their own. */
    const pairUp = (fits, found) => {
        for (const { up, down } of ups.flatMap((up) => downs.map((down) => ({ up, down, d: far(up, down) }))).sort((a, b) => a.d - b.d)) {
            if (!left.ups.has(up) || !left.downs.has(down) || !fits(up, down)) continue;
            left.ups.delete(up);
            left.downs.delete(down);
            found(up, down);
        }
    };
    pairUp((up, down) => covered(up, down) >= SAME_FLIGHT, (up, down) => { if (up.way.x * down.way.x + up.way.y * down.way.y > 0.7) sameWay.push(down); });
    pairUp(() => true, (up, down) => apart.push({ up, down, by: far(up, down) }));
    const over = upper.filter((p) => !p.way && !ON_WALL.has(p.typeId)).flatMap((piece) => {
        const inAny = (flights) => flights.flatMap((f) => piece.boxes.filter((b) => depth(b, f.boxes[0]) > INTO_EACH_OTHER).map((b) => middleOf(common(cornersOf(b), cornersOf(f.boxes[0])))));
        const [at] = inAny(ups);
        return at && !inAny(downs).length ? [{ piece, at }] : []; // in the stairs on its own floor, it's found there
    });
    return { noTop: [...left.ups], noBottom: [...left.downs], apart, sameWay, over };
}

// ── Doors ───────────────────────────────────────────────────────────────────
/** What keeps a door from being used: `blocked` is in front of it, `hits` is in the way of it opening. */
export function doorTrouble(door, pieces, closetAt) {
    const heavy = pieces.filter((p) => !p.light), hits = heavy.filter((p) => sweeps(door).some((s) => p.boxes.some((b) => areaOf(common(cornersOf(b), shapeAt(door, s))) > 0.15)));
    for (const side of [1, -1]) {
        if (closetAt(side)) continue;
        const { width, half } = door, zone = shapeAt(door, [[-width / 2, side * half], [width / 2, side * half], [width / 2, side * (half + DOORWAY)], [-width / 2, side * (half + DOORWAY)]]);
        const from = door.at(0, 0), to = door.at(1, 0), along = (p) => (p.x - from.x) * (to.x - from.x) + (p.y - from.y) * (to.y - from.y);
        const covered = heavy.flatMap((p) => p.boxes.map((b) => common(cornersOf(b), zone)).filter((c) => areaOf(c) > 0.05).map((c) => ({ p, from: Math.min(...c.map(along)), to: Math.max(...c.map(along)) }))).sort((a, b) => a.from - b.from);
        let at = -width / 2, clear = 0;
        for (const c of [...covered, { from: width / 2, to: width / 2 }]) { clear = Math.max(clear, c.from - at); at = Math.max(at, c.to); }
        if (clear < Math.min(THROUGH, width * 0.7)) return { blocked: [...new Set(covered.map((c) => c.p))], side };
    }
    return hits.length ? { hits, side: 1 } : null;
}

// ── Ways through ────────────────────────────────────────────────────────────
const LEVEL = 0.05, WIDE = 30; // widths go in steps of a half inch or so, and past 3 feet it's all the same

/** A room's floor as a grid of spots, each with how near the nearest thing is, and the next nearest that isn't part of the same piece. */
function gridOf(room, things) {
    const xs = room.points.map((p) => p.x), ys = room.points.map((p) => p.y), left = Math.min(...xs), top = Math.min(...ys), wide = Math.max(...xs) - left, high = Math.max(...ys) - top;
    const step = Math.max(0.125, Math.sqrt(wide * high / 30000)), columns = Math.ceil(wide / step), rows = Math.ceil(high / step), size = columns * rows;
    const near = new Float32Array(size), next = new Float32Array(size), whose = new Int32Array(size), inside = new Uint8Array(size);
    for (let i = 0; i < size; i++) {
        const x = left + (i % columns + 0.5) * step, y = top + (Math.floor(i / columns) + 0.5) * step;
        if (!pointInPolygon(x, y, room.points)) continue;
        inside[i] = 1;
        let a = 99, b = 99, who = -1;
        things.forEach(({ boxes }, t) => {
            let d = 99;
            for (const box of boxes) d = Math.min(d, fromBox(x, y, box));
            if (d < a) { b = a; a = d; who = t; } else if (d < b) b = d;
        });
        near[i] = a; next[i] = b; whose[i] = who;
    }
    const spot = (i) => ({ x: left + (i % columns + 0.5) * step, y: top + (Math.floor(i / columns) + 0.5) * step });
    return { size, columns, step, near, next, whose, inside, spot };
}

/** The widest way from `start` to a spot where `there` is true, as if thing `without` weren't there: { width, x, y } where it's tightest, or null if there's none. */
function widestWay(grid, start, there, without) {
    const { size, columns, near, next, whose, inside, spot } = grid;
    const room = (i) => (inside[i] ? Math.min(WIDE, Math.floor((whose[i] === without ? next[i] : near[i]) / LEVEL)) : 0);
    const best = new Int16Array(size), tightest = new Int32Array(size).fill(-1), done = new Uint8Array(size), waiting = Array.from({ length: WIDE + 1 }, () => []);
    best[start] = WIDE; // where they come in is the door's own business
    waiting[WIDE].push(start);
    for (let level = WIDE; level > 0; level--) {
        while (waiting[level].length) {
            const i = waiting[level].pop();
            if (done[i]) continue;
            done[i] = 1;
            if (there(i)) return { width: 2 * level * LEVEL, ...(tightest[i] < 0 ? {} : spot(tightest[i])) };
            const column = i % columns;
            for (const j of [column && i - 1, column < columns - 1 && i + 1, i - columns, i + columns]) {
                if (!(j > 0 || (j === 0 && i)) || j >= size || done[j]) continue;
                const own = room(j), to = Math.min(level, own);
                if (to <= best[j] || !to) continue;
                best[j] = to;
                tightest[j] = own < level ? j : tightest[i];
                waiting[to].push(j);
            }
        }
    }
    return null;
}

/** Where someone stands having come through a door into a room, as a spot of its grid, or -1. */
function doorstep(grid, door, room) {
    const side = [1, -1].map((s) => door.at(0, s * (door.half + 1))).find((p) => pointInPolygon(p.x, p.y, room.points));
    if (!side) return -1;
    let found = -1, best = Infinity;
    for (let i = 0; i < grid.size; i++) {
        if (!grid.inside[i]) continue;
        const p = grid.spot(i), far = Math.hypot(p.x - side.x, p.y - side.y);
        if (far < 0.75 && far - grid.near[i] < best) { best = far - grid.near[i]; found = i; }
    }
    return found;
}

export function tightSpots(room, name, doors, pieces, walls) {
    const here = pieces.filter((p) => !p.light && pointInPolygon(p.x, p.y, room.points));
    if (areaOf(room.points) < CLOSET || !doors.length || !(here.length || doors.length > 1)) return [];
    const things = [...here, { boxes: walls }], grid = gridOf(room, things), found = [];
    const steps = doors.map((d) => ({ d, i: doorstep(grid, d, room) })).filter(({ i }) => i >= 0);
    if (!steps.length) return [];
    const tell = (way, to) => {
        const width = way ? way.width + 0.15 : 0; // the grid runs a little under
        if (width >= NARROW - 0.15) return;
        const at = way && way.x !== undefined ? { x: way.x, y: way.y } : { x: to.x, y: to.y };
        const none = width < NO_WAY, same = found.find((f) => f.none === none && Math.hypot(f.x - at.x, f.y - at.y) < 1.5);
        if (same) { if (!same.to.includes(to.name)) same.to.push(to.name); return; }
        found.push({ ...at, width, none, to: [to.name], piece: to.piece });
    };
    for (const { d, i } of steps.slice(1)) tell(widestWay(grid, steps[0].i, (j) => j === i || Math.hypot(grid.spot(j).x - grid.spot(i).x, grid.spot(j).y - grid.spot(i).y) < 0.6), { name: 'other door', x: d.x, y: d.y });
    here.forEach((p, t) => {
        if (NO_VISITS.has(p.typeId)) return;
        // From whichever door is best
        const ways = steps.map(({ i }) => widestWay(grid, i, (j) => p.boxes.some((b) => fromBox(grid.spot(j).x, grid.spot(j).y, b) < 1.5), t));
        tell(ways.reduce((best, w) => (w && (!best || w.width > best.width) ? w : best), null), { name: p.name.toLowerCase(), x: p.x, y: p.y, piece: p });
    });
    return found.map((f) => ({ ...f, room: name }));
}

// ── Walls ───────────────────────────────────────────────────────────────────
/** What can't be walked through, as boxes: a middle, which way they run, and half their length and depth. */
export function solids(plan) {
    const walls = plan.walls.flatMap((wall) => {
        const dx = wall.b.x - wall.a.x, dy = wall.b.y - wall.a.y, long = Math.hypot(dx, dy);
        if (!long) return [];
        const gaps = (wall.openings || []).filter((o) => o.type !== 'window').map((o) => [o.position * long - o.width / 2, o.position * long + o.width / 2]).sort((a, b) => a[0] - b[0]);
        const spans = [];
        let from = 0;
        for (const [start, end] of gaps) { if (start > from) spans.push([from, start]); from = Math.max(from, end); }
        if (from < long) spans.push([from, long]);
        return spans.map(([start, end]) => {
            const middle = (start + end) / 2 / long;
            return { x: wall.a.x + dx * middle, y: wall.a.y + dy * middle, cos: dx / long, sin: dy / long, w: (end - start) / 2, h: (wall.thickness || 0.4) / 2, wall: true };
        });
    });
    const furniture = plan.furniture.filter((f) => !isOutOfTheWay(f.typeId) && f.typeId !== 'floor-mat').flatMap((f) => {
        const turn = (f.rotation || 0) * Math.PI / 180, cos = Math.cos(turn), sin = Math.sin(turn);
        return furnitureFootprint(f.typeId, f.w, f.h).map((r) => ({ x: f.cx + r.x * cos - r.y * sin, y: f.cy + r.x * sin + r.y * cos, cos, sin, w: r.width / 2, h: r.height / 2, wall: false }));
    });
    return [...walls, ...furniture];
}
