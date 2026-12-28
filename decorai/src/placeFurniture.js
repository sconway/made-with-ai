// Where a new piece of furniture, or a set, goes in a room: its back to a wall if
// that's how it's used, clear of doors and of what's already there. All in feet.
import { furnitureFootprint, interiorPoint, isOutOfTheWay, isRug, pointInPolygon } from './planGeometry.js';
import { FOOT, areaOf, common, cornersOf, depth, doorsOf, piecesOf, shapeAt, solids, sweeps, tightSpots } from './planShapes.js';

/** Used from all round, or from no side in particular: these go in the middle of a room. */
const MIDDLE = new Set(['dining-table', 'round-table', 'dining-set', 'conference-table', 'pool-table', 'kitchen-island', 'coffee-table', 'ottoman', 'dining-chair', 'office-chair', 'bar-stool']);
const SOFAS = new Set(['sofa', 'loveseat', 'sectional']), DESKS = new Set(['desk', 'corner-desk']), BEDS = new Set(['queen-bed', 'king-bed', 'twin-bed', 'full-bed', 'bunk-bed']);
const FITTED = new Set(['fridge', 'stove', 'sink-kitchen', 'dishwasher', 'counter', 'wall-oven', 'pantry', 'washer', 'dryer']);
/** Tall enough to cover a window. */
const TALL = new Set(['bookshelf', 'wardrobe', 'fridge', 'pantry', 'wall-oven', 'china-cabinet', 'bunk-bed', 'shower', 'walk-in-shower', 'fireplace', 'floor-mirror', 'tv-stand']);
/** What goes right before what, with how far off and whether they face each other. */
const BEFORE = { 'area-rug': [SOFAS, 0, 0], 'coffee-table': [SOFAS, 1.5, 0], 'office-chair': [DESKS, 0.1, 180] };
/** What goes right beside what along a wall, with the space between. */
const besideWhat = (id) => (id === 'nightstand' ? [BEDS, 0.25] : FITTED.has(id) ? [FITTED, 0] : null);
/** How far in front of a door is kept clear, and how much two things may touch. */
const DOORWAY = 2.5, TOUCH = 0.02;

const turnOf = (x, y) => Math.atan2(-x, y) * 180 / Math.PI; // so that a piece's front is that way

/** The pieces of a layout (furnitureSets.js) with its middle at `at`, turned, as a saved plan has them. */
function placed(layout, at, turn) {
    const angle = turn * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle);
    return layout.pieces.map((p, i) => {
        const dx = p.x + p.width / 2 - layout.width / 2, dy = p.y + p.height / 2 - layout.height / 2;
        const x = at.x + dx * cos - dy * sin, y = at.y + dx * sin + dy * cos;
        return { id: `new-${i}`, typeId: p.template.id, name: p.template.name, x: (x - p.width / 2) * FOOT, y: (y - p.height / 2) * FOOT, width: p.width * FOOT, height: p.height * FOOT, rotation: ((Math.round((p.rotation + turn) * 1e6) / 1e6) % 360 + 360) % 360 };
    });
}

/** A piece's corners, however it's turned. */
const outline = (f) => {
    const turn = f.rotation * Math.PI / 180;
    return cornersOf({ x: (f.x + f.width / 2) / FOOT, y: (f.y + f.height / 2) / FOOT, cos: Math.cos(turn), sin: Math.sin(turn), w: f.width / FOOT / 2, h: f.height / FOOT / 2 });
};

/** The sides of a room: from `a` along `u`, `n` into the room, and how far in the wall's face is. */
function sidesOf(room, floor) {
    return room.points.flatMap((a, i) => {
        const b = room.points[(i + 1) % room.points.length], long = Math.hypot(b.x - a.x, b.y - a.y);
        if (long < 0.5) return [];
        const u = { x: (b.x - a.x) / long, y: (b.y - a.y) / long }, middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const into = pointInPolygon(middle.x - u.y * 0.05, middle.y + u.x * 0.05, room.points) ? 1 : -1, n = { x: -u.y * into, y: u.x * into };
        const off = (p) => Math.abs((p.x - a.x) * n.x + (p.y - a.y) * n.y), along = (p) => (p.x - a.x) * u.x + (p.y - a.y) * u.y;
        const own = floor.in3D.walls.filter((w) => off(w.a) < 0.05 && off(w.b) < 0.05 && Math.min(long, Math.max(along(w.a), along(w.b))) - Math.max(0, Math.min(along(w.a), along(w.b))) > 0.1);
        const windows = own.flatMap((w) => w.openings.filter((o) => o.type === 'window').map((o) => { const at = along({ x: w.a.x + (w.b.x - w.a.x) * o.position, y: w.a.y + (w.b.y - w.a.y) * o.position }); return [at - o.width / 2, at + o.width / 2]; }));
        return [{ a, u, n, long, along, windows, face: Math.max(0, ...own.map((w) => w.thickness)) / 2 || floor.thickness / FOOT / 2 }];
    });
}

/**
 * @param {object} layout from layOut (furnitureSets.js)
 * @param {{ points: Array<{ x: number, y: number }> }} room one of `floor.in3D.rooms`
 * @param {object} floor its walls, furniture, freeformOpenings and thickness as saved, with `in3D` as planIn3D has it,
 *   and `fromBelow`, any stairs that come up through it from the floor below
 * @param {{ away?: number[], strict?: boolean, afloat?: boolean }} [options] `away` are ways to face that are better not used again;
 *   `strict` takes no place that leaves a way through too narrow, or that's away from the walls for what goes to one, unless it's fine `afloat`
 * @returns {Array<{ x: number, y: number, rotation: number }> | null} where each piece's top left corner goes, in
 *   the plan's own units, or null if there's no clear place for it
 */
export function findPlace(layout, room, floor, { away = [], strict = false, afloat = false } = {}) {
    const first = layout.pieces.map((p) => p.template.id).find((id) => !isRug(id) && !isOutOfTheWay(id)) || layout.pieces[0].template.id;
    const flat = layout.pieces.every((p) => isRug(p.template.id) || isOutOfTheWay(p.template.id));
    // Stairs from below leave an opening: nothing can stand there, and nobody can walk through it
    const pieces = piecesOf({ furniture: [...floor.furniture, ...(floor.fromBelow || [])] }), walls = solids({ walls: floor.in3D.walls, furniture: [] }), doors = doorsOf(floor, ['door', 'garage']);
    const keptClear = doors.flatMap((d) => [
        ...[1, -1].map((side) => [[-d.width / 2, side * d.half], [d.width / 2, side * d.half], [d.width / 2, side * (d.half + DOORWAY)], [-d.width / 2, side * (d.half + DOORWAY)]]),
        ...sweeps(d),
    ].map((points) => shapeAt(d, points)));
    const { width, height } = layout, single = layout.pieces.length === 1;

    const fits = (set) => {
        for (const f of set) {
            if (isOutOfTheWay(f.typeId) && !isRug(f.typeId)) continue; // up on the ceiling
            const corners = outline(f), turn = f.rotation * Math.PI / 180;
            if (!corners.every((p) => pointInPolygon(p.x, p.y, room.points))) return false;
            const box = { x: (f.x + f.width / 2) / FOOT, y: (f.y + f.height / 2) / FOOT, cos: Math.cos(turn), sin: Math.sin(turn), w: f.width / FOOT / 2, h: f.height / FOOT / 2 };
            if (walls.some((w) => depth(box, w) > TOUCH)) return false;
            if (pieces.some((p) => p.way && depth(box, p.boxes[0]) > TOUCH)) return false; // not even a rug
        }
        const own = piecesOf({ furniture: set }).flatMap((p) => p.boxes);
        return own.every((b) => !pieces.some((p) => p.boxes.some((q) => depth(b, q) > TOUCH)) && !keptClear.some((zone) => areaOf(common(cornersOf(b), zone)) > 0.02));
    };
    /** Whether there's room to pull the chairs out all round. */
    const roomRound = ({ at, turn }) => {
        const a = turn * Math.PI / 180;
        return cornersOf({ ...at, cos: Math.cos(a), sin: Math.sin(a), w: width / 2 + 1.5, h: height / 2 + 1.5 }).every((p) => pointInPolygon(p.x, p.y, room.points));
    };
    /** How much of the floor before a piece is taken, or not in the room at all. */
    const shut = (at, n, u) => {
        let taken = 0;
        for (const across of [-0.4, 0, 0.4]) for (const out of [0.5, 1.5, 2.5]) {
            const x = at.x + u.x * across * width + n.x * (height / 2 + out), y = at.y + u.y * across * width + n.y * (height / 2 + out);
            if (!pointInPolygon(x, y, room.points) || pieces.some((p) => p.boxes.some((b) => Math.abs((x - b.x) * b.cos + (y - b.y) * b.sin) < b.w && Math.abs(-(x - b.x) * b.sin + (y - b.y) * b.cos) < b.h))) taken++;
        }
        return taken / 9;
    };
    const inRoom = floor.furniture.filter((f) => pointInPolygon((f.x + f.width / 2) / FOOT, (f.y + f.height / 2) / FOOT, room.points)).map((f) => {
        const turn = (f.rotation || 0) * Math.PI / 180;
        return { typeId: f.typeId, x: (f.x + f.width / 2) / FOOT, y: (f.y + f.height / 2) / FOOT, w: f.width / FOOT, h: f.height / FOOT, turn: f.rotation || 0, front: { x: -Math.sin(turn), y: Math.cos(turn) }, corners: outline({ ...f, rotation: f.rotation || 0 }) };
    });
    const spots = [], add = (at, turn, score) => spots.push({ at, turn, score });

    const before = single && BEFORE[first];
    if (before) for (const p of inRoom.filter((q) => before[0].has(q.typeId))) {
        // An L-shaped one has its front in the crook
        const shape = furnitureFootprint(p.typeId, p.w, p.h), arm = shape.length > 1 ? shape[0].height : 0;
        const aside = arm / 2, far = (arm ? arm - p.h / 2 : p.h / 2) + before[1] + height / 2;
        add({ x: p.x + p.front.x * far + p.front.y * aside, y: p.y + p.front.y * far - p.front.x * aside }, p.turn + before[2], 100);
    }

    const sides = sidesOf(room, floor);
    if (!flat && !MIDDLE.has(first)) {
        const big = width >= 4.5, beside = single && besideWhat(first);
        // A sofa and what's watched from it look at each other
        const facing = inRoom.filter((p) => (first === 'tv-stand' ? SOFAS.has(p.typeId) : single && SOFAS.has(first) && p.typeId === 'tv-stand'));
        const longest = Math.max(...sides.map((s) => s.long));
        for (const { a, u, n, long, along, windows, face } of sides) {
            const from = width / 2 + face, to = long - width / 2 - face;
            if (to < from - TOUCH) continue;
            const ways = new Map([[long / 2, 0], [from, 0], [to, 0]]);
            for (let s = from; s < to; s += 0.25) ways.set(s, 0);
            for (const p of facing) ways.set(along(p), 0);
            for (const p of inRoom) {
                if (isRug(p.typeId) || isOutOfTheWay(p.typeId) || Math.min(...p.corners.map((c) => (c.x - a.x) * n.x + (c.y - a.y) * n.y)) > face + 1) continue;
                const spread = p.corners.map(along), goes = beside && beside[0].has(p.typeId), gap = goes ? beside[1] : 0.5;
                for (const s of [Math.min(...spread) - gap - width / 2, Math.max(...spread) + gap + width / 2]) ways.set(s, goes ? 6 : 0);
            }
            for (const [s, bonus] of ways) {
                if (s < from - TOUCH || s > to + TOUCH) continue;
                const out = face + height / 2, at = { x: a.x + u.x * s + n.x * out, y: a.y + u.y * s + n.y * out };
                const offMiddle = Math.abs(s - long / 2) / (long / 2), covered = windows.reduce((sum, [l, r]) => sum + Math.max(0, Math.min(r, s + width / 2) - Math.max(l, s - width / 2)), 0) / width;
                let score = bonus + long / longest - covered * (TALL.has(first) ? 4 : 0.5) - shut(at, n, u) * 4;
                score += big ? -1.5 * offMiddle : 0.5 * offMiddle; // a big piece in the middle of its wall, a small one in the corner
                for (const p of facing) {
                    const dx = at.x - p.x, dy = at.y - p.y, ahead = dx * p.front.x + dy * p.front.y, aside = Math.abs(dx * p.front.y - dy * p.front.x);
                    if (ahead > 3 && n.x * p.front.x + n.y * p.front.y < -0.99) score += Math.max(0, 5 - aside);
                }
                const turn = turnOf(n.x, n.y);
                if (away.some((t) => Math.abs((t - turn) % 360) < 1 || Math.abs((t - turn) % 360) > 359)) score -= 8;
                add(at, turn, score);
            }
        }
    }
    const best = () => {
        const good = [];
        for (const spot of spots.sort((a, b) => b.score - a.score)) {
            if (good.some((g) => Math.hypot(g.at.x - spot.at.x, g.at.y - spot.at.y) < 1)) continue;
            const set = placed(layout, spot.at, spot.turn);
            if (!fits(set) || (strict && MIDDLE.has(first) && !single && !roomRound(spot))) continue;
            good.push({ ...spot, set });
            if (good.length === (strict ? 3 : 6)) break;
        }
        if (!good.length) return null;
        // The first that leaves the ways through as they are, or else the one that spoils the fewest
        const roomDoors = doors.filter((d) => [1, -1].some((side) => { const p = d.at(0, side * (d.half + 0.5)); return pointInPolygon(p.x, p.y, room.points); }));
        const tight = (more) => tightSpots(room, '', roomDoors, [...pieces, ...piecesOf({ furniture: more })], walls).length, now = flat ? 0 : tight([]);
        let pick = null;
        for (const g of good) {
            const spoiled = flat ? 0 : tight(g.set) - now;
            if (!pick || spoiled < pick.spoiled) pick = { ...g, spoiled };
            if (spoiled <= 0) break;
        }
        if (strict && pick.spoiled > 0) return null;
        return pick.set.map(({ x, y, rotation }) => ({ x, y, rotation }));
    };

    const found = spots.length && best();
    if (found) return found;
    if (strict && !afloat && !flat && !MIDDLE.has(first)) return null; // not in the middle of the floor
    // In the middle of the room, or as near it as it'll go, the long way along the long way
    spots.length = 0;
    const main = sides.reduce((most, s) => (s.long > most.long ? s : most), sides[0]), xs = room.points.map((p) => p.x), ys = room.points.map((p) => p.y);
    if (!main) return null;
    const middle = interiorPoint(room.points), long = ((Math.atan2(main.u.y, main.u.x) * 180 / Math.PI) % 180 + 180) % 180, steps = (low, high, at) => { const out = []; for (let v = at - Math.ceil((at - low) / 0.5) * 0.5; v <= high; v += 0.5) out.push(v); return out; };
    const wide = width >= height ? long : long - 90;
    for (const x of steps(Math.min(...xs), Math.max(...xs), middle.x)) for (const y of steps(Math.min(...ys), Math.max(...ys), middle.y)) {
        for (const [turn, less] of [[wide, 0], [wide + 90, 0.75]]) add({ x, y }, turn, -Math.hypot(x - middle.x, y - middle.y) - less);
    }
    return best();
}
