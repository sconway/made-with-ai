// What's wrong with a plan, if anything: furniture in a wall, in other furniture or
// in the way of a door, ways through that are too narrow, rooms with no way in, bedrooms with no
// window. All in feet. It says less rather than more: what might well be meant,
// like a chair pushed under a table, isn't a problem.
import { DOOR_KINDS, doorKind, formatLength, furnitureFootprint, isOutOfTheWay, isRug, pointInPolygon, signedArea } from './planGeometry.js';
import { describeRoom, furnitureLabel } from './room3d/scene.js';
import { namedRooms, solids } from './room3d/walk.js';

const FOOT = 50; // a saved plan's units to a foot
/** How far into a wall a piece can be drawn before it's worth saying. */
const INTO_WALL = 0.25;
/** How far in front of a door has to be clear, and how much of its width. */
const DOORWAY = 2, THROUGH = 2;
/** A way through narrower than this is too narrow, and one under `NO_WAY` isn't one. */
const NARROW = 2.5, NO_WAY = 1;
/** Moved without a thought, or up on a wall: never in the way. */
const LIGHT = new Set(['dining-chair', 'office-chair', 'bar-stool', 'ottoman', 'towel-holder', 'light-fixture', 'floor-mat']);
const ON_WALL = new Set(['towel-holder', 'light-fixture']);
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
const CLOSET = 20;

// ── Shapes ──────────────────────────────────────────────────────────────────
const cornersOf = ({ x, y, cos, sin, w, h }) => [[-w, -h], [w, -h], [w, h], [-w, h]].map(([a, b]) => ({ x: x + a * cos - b * sin, y: y + a * sin + b * cos }));

/** What two shapes without dents have in common. Both go round the same way, as cornersOf has them. */
function common(shape, by) {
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
const areaOf = (points) => (points.length < 3 ? 0 : Math.abs(signedArea(points)));
const middleOf = (points) => ({ x: points.reduce((sum, p) => sum + p.x, 0) / points.length, y: points.reduce((sum, p) => sum + p.y, 0) / points.length });

/** How far two boxes are into each other: the least either would have to move. 0 or less if they're apart. */
function depth(a, b) {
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
const piecesOf = (floor) => floor.furniture.filter((f) => !isOutOfTheWay(f.typeId) && !isRug(f.typeId)).map((f) => {
    const x = (f.x + f.width / 2) / FOOT, y = (f.y + f.height / 2) / FOOT, turn = (f.rotation || 0) * Math.PI / 180, cos = Math.cos(turn), sin = Math.sin(turn);
    return {
        id: f.id, typeId: f.typeId, name: f.name || (f.typeId === 'stairs' ? 'Stairs' : furnitureLabel(f.typeId)), x, y, light: LIGHT.has(f.typeId),
        boxes: furnitureFootprint(f.typeId, f.width / FOOT, f.height / FOOT).map((r) => ({ x: x + r.x * cos - r.y * sin, y: y + r.x * sin + r.y * cos, cos, sin, w: r.width / 2, h: r.height / 2 })),
    };
});

/** The doors, with `at(along, out)` for a point beside each: along its wall from its middle, and out to the side it opens to. */
function doorsOf(floor) {
    const all = [
        ...floor.walls.filter((w) => !w.control).flatMap((w) => w.openings.map((o) => ({ o, a: w.start, b: w.end, share: o.position, width: o.width, thickness: w.thickness > 0 ? w.thickness : floor.thickness }))),
        ...floor.freeformOpenings.map((o) => ({ o, a: o.start, b: o.end, share: 0.5, width: Math.hypot(o.end.x - o.start.x, o.end.y - o.start.y), thickness: floor.thickness, free: true })),
    ].filter(({ o }) => o.type === 'door');
    const doors = [];
    for (const { o, a, b, share, width, thickness, free } of all) {
        const long = Math.hypot(b.x - a.x, b.y - a.y);
        if (!long) continue;
        const u = { x: (b.x - a.x) / long, y: (b.y - a.y) / long }, side = o.swingInvert ? 1 : -1;
        const x = (a.x + (b.x - a.x) * share) / FOOT, y = (a.y + (b.y - a.y) * share) / FOOT;
        if (doors.some((d) => Math.hypot(d.x - x, d.y - y) < 0.1)) continue; // on two walls that lie on each other
        doors.push({ id: o.id, free, x, y, kind: doorKind(o), right: !!o.swingRight, width: width / FOOT, half: thickness / FOOT / 2, at: (along, out) => ({ x: x + u.x * along - u.y * out * side, y: y + u.y * along + u.x * out * side }) });
    }
    return doors;
}

/** Shapes from a door's own points, going round the way `common` needs. */
const shapeAt = (door, points) => { const shape = points.map(([along, out]) => door.at(along, out)); return signedArea(shape) < 0 ? shape.reverse() : shape; };

/** What each leaf of a door that swings passes over. */
function sweeps({ kind, right, width }) {
    if (kind !== 'swing' && kind !== 'double') return [];
    const leaves = kind === 'double' ? [[-width / 2, 1], [width / 2, -1]] : [[right ? width / 2 : -width / 2, right ? -1 : 1]], long = kind === 'double' ? width / 2 : width;
    return leaves.map(([hinge, way]) => [[hinge, 0], ...Array.from({ length: 9 }, (_, i) => i * Math.PI / 16).map((a) => [hinge + way * Math.cos(a) * long, Math.sin(a) * long])]);
}

// ── Furniture in furniture ──────────────────────────────────────────────────
/** Pieces standing in others, as { piece, others, at }. One that's in several is said once, with all of them. */
function overlaps(pieces) {
    const found = [];
    const standing = pieces.filter((p) => !ON_WALL.has(p.typeId));
    standing.forEach((a, i) => {
        for (const b of standing.slice(i + 1)) {
            if (together(a.typeId, b.typeId)) continue;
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

// ── Doors ───────────────────────────────────────────────────────────────────
/** What keeps a door from being used: `blocked` is in front of it, `hits` is in the way of it opening. */
function doorTrouble(door, pieces, closetAt) {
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

function tightSpots(room, name, doors, pieces, walls) {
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

// ── All of it ───────────────────────────────────────────────────────────────
const listed = (names) => (names.length < 3 ? names.join(' and ') : `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`);

/**
 * @param {Array} floors from readPlan (planDrawing.js), lowest first
 * @returns {Array<{ floorId: string, kind: string, title: string, detail: string, x: number, y: number, pieceId?: string, doorId?: string }>}
 *   floor by floor, `x` and `y` in feet
 */
export function checkPlan({ floors, unit }) {
    const long = (feet) => formatLength(feet, unit);
    return floors.flatMap((floor) => {
        const { in3D } = floor, pieces = piecesOf(floor), doors = doorsOf(floor), issues = [];
        const walls = solids({ walls: in3D.walls, furniture: [] }), names = new Map(namedRooms(in3D).map((r) => [r.key, r.name]));
        const add = (kind, title, detail, at, more) => issues.push({ floorId: floor.id, kind, title: title[0].toUpperCase() + title.slice(1), detail, x: at.x, y: at.y, ...more });

        const inWall = new Set();
        for (const p of pieces) {
            if (ON_WALL.has(p.typeId)) continue;
            let worst = null;
            for (const b of p.boxes) for (const w of walls) { const d = depth(b, w); if (d > INTO_WALL && (!worst || d > worst.d)) worst = { d, at: common(cornersOf(b), cornersOf(w)) }; }
            if (!worst) continue;
            inWall.add(p);
            add('wall', `${p.name} ${p.typeId === 'stairs' ? 'run' : 'runs'} into a wall`, 'Move it clear of the wall, or move the wall.', worst.at.length ? middleOf(worst.at) : p, { pieceId: p.id });
        }

        for (const { piece, others, at } of overlaps(pieces)) {
            const all = others.map((p) => p.name.toLowerCase()), same = all.length === 1 && all[0] === piece.name.toLowerCase();
            const names = [...new Set(all)].map((name) => { const n = all.filter((x) => x === name).length; return n > 1 ? `${n} ${name}s` : name; });
            add('overlap', `${piece.name} ${piece.typeId === 'stairs' ? 'overlap' : 'overlaps'} ${same ? `another ${names[0]}` : `the ${listed(names)}`}`, same ? 'Move one of them, or delete it if it’s there twice.' : 'They can’t both stand there. Move one of them.', at, { pieceId: piece.id });
        }

        const roomAt = (door, side) => { const p = door.at(0, side * (door.half + 0.5)); return in3D.rooms.find((r) => pointInPolygon(p.x, p.y, r.points)); };
        const roomsBy = (door) => [1, -1].map((side) => roomAt(door, side)).filter(Boolean);
        const stuck = new Set();
        for (const door of doors) {
            const trouble = doorTrouble(door, pieces, (side) => { const room = roomAt(door, side); return room && areaOf(room.points) < CLOSET; });
            if (!trouble) continue;
            const beside = [...new Set(roomsBy(door).map((r) => names.get(r.key)))], what = DOOR_KINDS[door.kind].name.toLowerCase();
            const title = beside.length > 1 ? `The ${what} between ${beside.join(' and ')}` : beside.length ? `A ${what} in ${beside[0]}` : `A ${what}`;
            const by = listed((trouble.blocked || trouble.hits).map((p) => p.name.toLowerCase())), more = door.free ? {} : { doorId: door.id };
            if (trouble.blocked) stuck.add(door);
            add('door', `${title} ${trouble.blocked ? 'is blocked' : 'can’t open all the way'}`, trouble.blocked ? `There’s too little room to get through because of the ${by}.` : `It hits the ${by}. Move that, or have the door open the other way.`, door.at(0, trouble.side * (door.half + 0.5)), more);
        }

        const free = pieces.filter((p) => !inWall.has(p));
        for (const room of in3D.rooms) {
            const name = names.get(room.key), own = doors.filter((d) => roomsBy(d).includes(room));
            for (const spot of tightSpots(room, name, own.filter((d) => !stuck.has(d)), free, walls)) {
                add('tight', spot.none ? `No clear way through ${name}` : `A narrow way through ${name}`, `${spot.none ? 'There’s no room to get' : `Only about ${long(spot.width)} to get`} to the ${listed(spot.to)}. Aim for ${long(3)} or more.`, spot, spot.piece ? { pieceId: spot.piece.id } : {});
            }
            const { windows, doors: ways, furniture } = describeRoom(in3D, room), middle = middleOf(room.points);
            if (doors.length && !ways.length && !furniture[furnitureLabel('stairs')]) add('door', `${name} has no door`, 'Add a door or an opening, so there’s a way in.', middle);
            const beds = in3D.furniture.some((f) => /-bed$|^crib$/.test(f.typeId) && pointInPolygon(f.cx, f.cy, room.points));
            if ((beds || /\bbedroom\b/i.test(name)) && !windows.length) add('window', `${name} has no window`, 'Building codes usually ask for one in a bedroom, big enough to get out of in a fire.', middle);
        }
        return issues;
    });
}
