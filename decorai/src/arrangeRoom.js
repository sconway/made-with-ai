// A better way to stand the furniture in a room: what's in a bad place is moved, together with
// what belongs to it, and the rest is left where it is. In the plan's own units.
import { furnitureFootprint, pointInPolygon } from './planGeometry.js';

const BEDS = ['queen-bed', 'king-bed', 'twin-bed', 'full-bed', 'bunk-bed'], SOFAS = ['sofa', 'loveseat', 'sectional'];
const DESKS = ['desk', 'corner-desk'], TABLES = ['dining-table', 'round-table', 'conference-table', 'dining-set'];
/** What stands at or beside what. */
const PARTNERS = {
    nightstand: BEDS, 'coffee-table': SOFAS, ottoman: [...SOFAS, 'armchair', 'recliner'], 'side-table': [...SOFAS, 'armchair', 'recliner'],
    'office-chair': [...DESKS, 'conference-table'], 'dining-chair': [...TABLES, ...DESKS], 'bar-stool': ['kitchen-island', 'counter'],
};
const SEATS = new Set(['office-chair', 'dining-chair', 'bar-stool']);
/** Plumbed in, wired in or built in. */
const FIXED = new Set(['stairs', 'fireplace', 'toilet', 'bathtub', 'shower', 'sink-bath', 'towel-holder', 'double-vanity', 'freestanding-tub', 'walk-in-shower', 'bidet',
    'fridge', 'stove', 'sink-kitchen', 'dishwasher', 'counter', 'kitchen-island', 'wall-oven', 'pantry', 'washer', 'dryer']);
/** Tall enough to cover a window. */
const TALL = new Set(['bookshelf', 'wardrobe', 'china-cabinet', 'bunk-bed', 'floor-mirror', 'tv-stand']);
/** What stands with its back, or the head of a bed, to a wall. */
const BACKED = new Set([...BEDS, ...SOFAS, 'dresser', 'wardrobe', 'bookshelf', 'tv-stand', 'buffet', 'china-cabinet', 'piano']);
const ALONG = [0.5, 0, 1, 0.25, 0.75, 0.125, 0.875, 0.375, 0.625];
const HAIR = 1e-6, PASSES = 5, PER_FOOT = 0.02, BACK_OUT = 3;

/** Whether one of two pieces is meant to be right by the other. */
export const belongTogether = (a, b) => !!(PARTNERS[a]?.includes(b) || PARTNERS[b]?.includes(a));
/** Whether one is a seat that's pushed in under the other. */
export const tucksUnder = (a, b) => belongTogether(a, b) && (SEATS.has(a) || SEATS.has(b));

const middleOf = (f) => ({ x: f.x + f.width / 2, y: f.y + f.height / 2 });
const rad = (deg) => (deg * Math.PI) / 180;
/** A place in a piece's own directions, from its middle, on the plan. */
const from = (f, x, y) => { const m = middleOf(f), c = Math.cos(rad(f.rotation)), s = Math.sin(rad(f.rotation)); return { x: m.x + x * c - y * s, y: m.y + x * s + y * c }; };
const standing = (f, at, rotation) => ({ ...f, x: at.x - f.width / 2, y: at.y - f.height / 2, rotation: ((Math.round(rotation * 1e6) / 1e6) % 360 + 360) % 360 });
const cornersOf = (f) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => from(f, (i * f.width) / 2, (j * f.height) / 2));

function boxesOf(f, foot) {
    return furnitureFootprint(f.typeId, f.width, f.height, foot).map((r) => {
        const c = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => from(f, r.x + (i * r.width) / 2, r.y + (j * r.height) / 2));
        const xs = c.map((p) => p.x), ys = c.map((p) => p.y);
        return { x1: Math.min(...xs), y1: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys) };
    });
}
/** The space between two pieces; under 0 if they overlap. */
function gapOf(a, b, foot) {
    let least = Infinity;
    for (const p of boxesOf(a, foot)) for (const q of boxesOf(b, foot)) {
        const x = Math.max(p.x1 - q.x2, q.x1 - p.x2), y = Math.max(p.y1 - q.y2, q.y1 - p.y2);
        least = Math.min(least, x > 0 && y > 0 ? Math.hypot(x, y) : Math.max(x, y));
    }
    return least;
}

/** How far a piece is from the one it's meant to be by, or null if it isn't: a nightstand is by the head of a bed, and a coffee table before a sofa. */
export function gapToPartner(f, g, foot) {
    if (!PARTNERS[f.typeId]?.includes(g.typeId)) return null;
    const m = middleOf(f), o = middleOf(g), ahead = (o.x - m.x) * Math.sin(rad(g.rotation)) + (m.y - o.y) * Math.cos(rad(g.rotation));
    if ((f.typeId === 'nightstand' && ahead > -HAIR) || (f.typeId === 'coffee-table' && ahead < HAIR)) return null;
    const gap = gapOf(f, g, foot);
    return gap < 2 * foot && (gap > -HAIR || SEATS.has(f.typeId)) ? gap : null;
}

/**
 * @param {Array<{ id: string, typeId: string, x: number, y: number, width: number, height: number, rotation: number }>} items
 * @param {object} room
 * @param {Array<{ a: object, u: object, n: object, long: number }>} room.sides its straight walls: from `a` along `u`, with `n` into the room
 * @param {Array<{ x: number, y: number }>} room.points its outline
 * @param {Array<{ x: number, y: number }>} room.doors the middle of each, and of the `windows`
 * @param {number} room.foot how long a foot is
 * @param {number} room.margin how far a piece's back stays from the middle of a wall
 * @param {(items: Array) => number} room.judge how much is wrong with an arrangement
 * @param {(item: object) => boolean} room.inWall
 * @returns {Array<{ id: string, x: number, y: number, rotation: number }>} all of them, moved or not
 */
export function arrangeRoom(items, { sides, points, doors, windows, foot, margin, judge, inWall }) {
    const was = new Map(items.map((f) => [f.id, f]));
    const partnerOf = (f, list) => {
        let best = null, least = Infinity;
        for (const g of list) {
            const gap = g.id === f.id ? null : gapToPartner(f, g, foot);
            if (gap !== null && gap < least - HAIR) { best = g; least = gap; }
        }
        return best;
    };
    const order = (list) => [...list].sort((a, b) => (BEDS.includes(b.typeId) - BEDS.includes(a.typeId)) || b.width * b.height - a.width * a.height);
    /** What moves as one, by its ids, the piece the rest goes with first. */
    const unitsOf = (list) => {
        const by = new Map(list.map((f) => [f.id, partnerOf(f, list)?.id]));
        return order(list).filter((f) => !by.get(f.id)).map((f) => ({ ids: [f.id, ...list.filter((g) => by.get(g.id) === f.id).map((g) => g.id)], fixed: FIXED.has(f.typeId) }));
    };

    /** Whether a piece's back is to a straight wall, and close to it. */
    const backed = (f) => {
        const p = from(f, 0, -f.height / 2), m = middleOf(f), half = f.height / 2;
        return sides.some(({ a, u, n, long }) => {
            const along = (p.x - a.x) * u.x + (p.y - a.y) * u.y, off = (p.x - a.x) * n.x + (p.y - a.y) * n.y;
            return ((m.x - p.x) * n.x + (m.y - p.y) * n.y) / half > 0.7 && along > -HAIR && along < long + HAIR && off > -HAIR && off < 1.5 * foot + HAIR;
        });
    };

    function cost(list) {
        let sum = judge(list);
        for (const f of list) {
            const m = middleOf(f), o = middleOf(was.get(f.id));
            sum += (Math.hypot(m.x - o.x, m.y - o.y) / foot) * PER_FOOT;
            if (BACKED.has(f.typeId) && !backed(f)) sum += BACK_OUT;
            if (TALL.has(f.typeId) && windows.some((w) => cornersOf(f).some((c) => Math.hypot(c.x - w.x, c.y - w.y) < 1.5 * foot) || Math.hypot(m.x - w.x, m.y - w.y) < 1.5 * foot)) sum += 1;
            if (f.typeId !== 'nightstand' && PARTNERS[f.typeId] && list.some((g) => PARTNERS[f.typeId].includes(g.typeId)) && !partnerOf(f, list)) sum += 0.75;
            const sofa = f.typeId === 'tv-stand' && list.find((g) => SOFAS.includes(g.typeId));
            if (sofa) {
                const s = middleOf(sofa), far = Math.hypot(m.x - s.x, m.y - s.y) || 1, ahead = from(sofa, 0, 1);
                if (((ahead.x - s.x) * (m.x - s.x) + (ahead.y - s.y) * (m.y - s.y)) / far < 0.8) sum += 1;
            }
        }
        return sum;
    }

    function fits(moved, others) {
        return moved.every((f) => {
            const m = middleOf(f);
            return cornersOf(f).every((c) => pointInPolygon(c.x, c.y, points)) && !doors.some((d) => Math.hypot(m.x - d.x, m.y - d.y) < 3 * foot - HAIR)
                && !inWall(f) && others.every((g) => gapOf(f, g, foot) > 0.04 * foot);
        });
    }

    /** Places to try for a piece: its back to each wall, turned where it is, and by what it belongs to. */
    function placesFor(f, list) {
        const places = [];
        const sofa = f.typeId === 'tv-stand' && list.find((g) => SOFAS.includes(g.typeId));
        for (const { a, u, n, long } of sides) {
            const low = margin + f.width / 2, high = long - low;
            if (high < low) continue;
            const spots = ALONG.map((share) => low + (high - low) * share);
            if (sofa) { const s = middleOf(sofa); spots.push(Math.min(high, Math.max(low, (s.x - a.x) * u.x + (s.y - a.y) * u.y))); }
            const off = margin + f.height / 2, turn = (Math.atan2(-n.x, n.y) * 180) / Math.PI;
            for (const t of spots) places.push([{ x: a.x + u.x * t + n.x * off, y: a.y + u.y * t + n.y * off }, turn]);
        }
        for (const turn of [90, 180, 270]) places.push([middleOf(f), f.rotation + turn]);
        for (const g of list) if (g.id !== f.id && PARTNERS[f.typeId]?.includes(g.typeId)) places.push(...placesBy(f, g));
        return places;
    }
    /** Where a piece goes by the one it belongs to: beside a bed, in front of a sofa, or at a desk. */
    function placesBy(f, g) {
        if (f.typeId === 'nightstand') return [-1, 1].map((side) => [from(g, side * (g.width / 2 + 0.25 * foot + f.width / 2), (f.height - g.height) / 2), g.rotation]);
        if (SEATS.has(f.typeId)) return [[from(g, 0, g.height / 2 + 0.1 * foot + f.height / 2), g.rotation + 180]];
        return [[from(g, 0, g.height / 2 + 1.5 * foot + f.height / 2), g.rotation]];
    }
    /** Everything with what it belongs to, wherever that is, so that they're moved together. */
    function gathered(list) {
        for (const f of order(list)) {
            if (partnerOf(f, list)) continue;
            const by = list.filter((g) => g.id !== f.id && !FIXED.has(g.typeId) && PARTNERS[f.typeId]?.includes(g.typeId));
            const near = by.flatMap((g) => placesBy(f, g).map(([at, turn]) => ({ g, there: standing(f, at, turn) })))
                .find(({ g, there }) => list.every((o) => o.id === f.id || o.id === g.id || partnerOf(o, list)?.id !== g.id || gapOf(there, o, foot) > 0));
            if (near) list = swap(list, [near.there]);
        }
        return list;
    }

    /** The best place for a unit among the rest of `list`, if there's one that costs less than `most`. */
    function bestFor(unit, list, rest, most) {
        const members = unit.ids.map((id) => list.find((f) => f.id === id)), [first] = members, m = middleOf(first);
        let best = null;
        for (const [at, rotation] of placesFor(first, rest)) {
            const turn = rad(rotation - first.rotation), c = Math.cos(turn), s = Math.sin(turn);
            const moved = members.map((f) => { const o = middleOf(f), x = o.x - m.x, y = o.y - m.y; return standing(f, { x: at.x + x * c - y * s, y: at.y + x * s + y * c }, f.rotation + rotation - first.rotation); });
            if (!fits(moved, rest)) continue;
            const now = [...rest, ...moved], sum = cost(items.flatMap((f) => now.find((g) => g.id === f.id) || []));
            if (sum < most - HAIR) { best = moved; most = sum; }
        }
        return best;
    }
    const without = (list, unit) => list.filter((f) => !unit.ids.includes(f.id));
    const swap = (list, moved) => list.map((f) => moved.find((g) => g.id === f.id) || f);

    function improved(list) {
        for (let pass = 0; pass < PASSES; pass++) {
            let any = false;
            for (const unit of unitsOf(list)) {
                if (unit.fixed) continue;
                const moved = bestFor(unit, list, without(list, unit), cost(list));
                if (moved) { list = swap(list, moved); any = true; }
            }
            if (!any) break;
        }
        return list;
    }

    // From how it is, and from an empty room, in case it's all in its own way
    const kept = improved(items), together = gathered(items), units = unitsOf(together);
    let filled = items.filter((f) => units.some((u) => u.fixed && u.ids.includes(f.id)));
    for (const unit of units) {
        if (unit.fixed) continue;
        // As one if there's room, or else each where it can go
        for (const one of [unit, ...unit.ids.map((id) => ({ ids: [id] }))]) {
            if (one.ids.some((id) => filled.some((f) => f.id === id))) continue;
            const placed = bestFor(one, together, filled, Infinity) || (one === unit ? [] : [was.get(one.ids[0])]);
            filled = [...filled, ...placed];
        }
    }
    const anew = improved(items.map((f) => filled.find((g) => g.id === f.id)));
    return cost(anew) < cost(kept) - HAIR ? anew : kept;
}

/** What a rug is laid for, those it goes with first. */
const ON_RUGS = [[...BEDS, ...SOFAS, ...TABLES], ['coffee-table', ...DESKS, 'armchair', 'recliner']];
/** Half feet a rug can be slid by, the shortest way first. */
const SLIDES = Array.from({ length: 169 }, (_, k) => [(k % 13) - 6, Math.floor(k / 13) - 6]).sort((a, b) => a[0] ** 2 + a[1] ** 2 - b[0] ** 2 - b[1] ** 2);

/**
 * Large rugs, moved with what stands on them: each keeps its place under or by its bed, sofa or table,
 * slid or turned if there's a wall in the way. One with nothing on it, or nowhere to go, stays.
 * @param {Array<object>} rugs
 * @param {Array<object>} before the furniture as it was, and as it is `after`
 * @param {{ points: Array<object>, foot: number, inWall: (item: object) => boolean }} room as for arrangeRoom
 */
export function moveRugs(rugs, before, after, { points, foot, inWall }) {
    const hostOf = (rug) => {
        for (const types of ON_RUGS) {
            let best = null, least = foot;
            for (const f of before) {
                const gap = types.includes(f.typeId) ? gapOf(rug, f, foot) : Infinity;
                if (gap < least - HAIR) { best = f; least = gap; }
            }
            if (best) return best;
        }
        return null;
    };
    const moves = new Map(rugs.map((rug) => {
        const was = hostOf(rug), now = was && after.find((f) => f.id === was.id);
        return [rug.id, now && (now.x !== was.x || now.y !== was.y || now.rotation !== was.rotation) ? { was, now } : null];
    }));
    const laid = rugs.filter((r) => !moves.get(r.id));
    for (const rug of rugs) {
        const move = moves.get(rug.id);
        if (!move) continue;
        const { was, now } = move, m = middleOf(rug), o = middleOf(was), c = Math.cos(rad(was.rotation)), s = Math.sin(rad(was.rotation));
        const x = (m.x - o.x) * c + (m.y - o.y) * s, y = (m.y - o.y) * c - (m.x - o.x) * s, near = Math.max(0, gapOf(rug, was, foot)) + HAIR;
        const fits = (r) => {
            // Right at a wall is clear of it, however the numbers round
            const inner = { ...r, x: r.x + 0.01, y: r.y + 0.01, width: r.width - 0.02, height: r.height - 0.02 };
            return cornersOf(inner).every((p) => pointInPolygon(p.x, p.y, points)) && !inWall(inner) && gapOf(r, now, foot) <= near
                && laid.every((l) => gapOf(r, l, foot) > -HAIR || gapOf(rug, rugs.find((g) => g.id === l.id), foot) <= -HAIR);
        };
        let there = null;
        for (const turn of [0, 90]) for (const [i, j] of SLIDES) {
            if (there) break;
            const r = standing(rug, from(now, x + (i * foot) / 2, y + (j * foot) / 2), rug.rotation + now.rotation - was.rotation + turn);
            if (fits(r)) there = r;
        }
        laid.push(there || rug);
    }
    return rugs.map((r) => laid.find((l) => l.id === r.id));
}
