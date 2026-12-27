// What it takes to redo the rooms of a plan: flooring, paint and trim. All in
// feet and square feet, from the plan as planIn3D gives it; the window is in
// planMaterialsDialog.js.
import { fromFeet, interiorPoint, openingHeights, pointInPolygon, signedArea } from './planGeometry.js';
import { floorOf, paintOf } from './room3d/finishes.js';

const M2 = fromFeet(1, 'm') ** 2;
/** How far one gallon or liter goes in one coat, as sold: a usual figure for smooth, primed walls. */
export const COVERAGE = { ft: { area: 350, per: 'gallon', text: '350 sq ft per gallon' }, m: { area: 10, per: 'liter', text: '10 sq m per liter' } };

const nearEdge = (p, points) => points.some((a, i) => {
    const b = points[(i + 1) % points.length], dx = b.x - a.x, dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(p.x - a.x - dx * t, p.y - a.y - dy * t) < 0.1;
});
const areaOf = (points) => Math.abs(signedArea(points));

/**
 * Each room's floor, walls, ceiling, baseboard and trim, in the order of `plan.rooms`.
 * @param {object} plan a floor from planIn3D
 * @param {{ down?: Array, up?: Array }} [wells] where stairs open this floor (`down`) and its ceiling (`up`): outlines, see stairwells
 */
export function roomAmounts(plan, { down = [], up = [] } = {}) {
    const rooms = plan.rooms.map((room) => ({ key: room.key, finish: room.finish, points: room.points, size: areaOf(room.points), floor: 0, walls: 0, ceiling: 0, baseboard: 0, trim: 0 }));
    /** The room a point is in: the smallest, where one stands inside another. */
    const roomAt = (x, y) => rooms.reduce((found, r) => (pointInPolygon(x, y, r.points) && (!found || r.size < found.size) ? r : found), null);

    for (const room of rooms) {
        room.floor += room.size;
        room.baseboard += room.points.reduce((sum, p, i) => { const q = room.points[(i + 1) % room.points.length]; return sum + Math.hypot(q.x - p.x, q.y - p.y); }, 0);
        // A room standing inside this one takes its own floor out of it
        const middle = interiorPoint(room.points);
        const around = rooms.reduce((found, r) => (r.size > room.size && pointInPolygon(middle.x, middle.y, r.points) && (!found || r.size < found.size) ? r : found), null);
        if (around) around.floor -= room.size;
    }
    // A wall that stands in a room without closing it off has two more sides to paint
    const sides = (w) => {
        const long = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y), u = { x: (w.b.x - w.a.x) / long, y: (w.b.y - w.a.y) / long }, off = w.thickness / 2 + 0.1;
        const at = (t, side) => ({ x: w.a.x + u.x * t - u.y * off * side, y: w.a.y + u.y * t + u.x * off * side });
        return { long, on: (t) => ({ x: w.a.x + u.x * t, y: w.a.y + u.y * t }), rooms: (t) => [1, -1].map((side) => at(t, side)).map((p) => roomAt(p.x, p.y)) };
    };
    for (const wall of plan.walls) {
        const { long, on, rooms: beside } = sides(wall);
        if (!(long > 0)) continue;
        const pieces = Math.max(1, Math.round(long / 0.25));
        for (let i = 0; i < pieces; i++) {
            const t = (i + 0.5) * long / pieces;
            for (const room of beside(t)) if (room && !nearEdge(on(t), room.points)) room.baseboard += long / pieces;
        }
    }
    for (const room of rooms) {
        room.walls = room.baseboard * plan.ceiling;
        room.ceiling = room.floor;
    }

    const counted = []; // a door drawn where two walls overlap is in both
    for (const wall of plan.walls) {
        const { long, on, rooms: beside } = sides(wall);
        for (const o of long > 0 ? wall.openings : []) {
            const t = o.position * long, at = on(t);
            if (counted.some((c) => c.type === o.type && Math.hypot(c.x - at.x, c.y - at.y) < 0.1)) continue;
            counted.push({ type: o.type, ...at });
            const { height } = openingHeights(o, plan.ceiling);
            for (const room of beside(t)) {
                if (!room) continue;
                room.walls -= o.width * height;
                if (o.type !== 'window') room.baseboard -= o.width;
                if (o.type === 'window') room.trim += 2 * (o.width + height);
                else if (o.type === 'door' && o.kind !== 'open') room.trim += o.width + 2 * height;
            }
        }
    }
    for (const [wells, part] of [[down, 'floor'], [up, 'ceiling']]) {
        for (const well of wells) {
            const mean = (axis) => well.reduce((sum, p) => sum + p[axis], 0) / well.length, room = roomAt(mean('x'), mean('y'));
            if (room) room[part] -= areaOf(well);
        }
    }
    return rooms.map(({ key, finish, ...room }) => ({ key, finish, ...Object.fromEntries(['floor', 'walls', 'ceiling', 'baseboard', 'trim'].map((k) => [k, Math.max(0, room[k])])) }));
}

/** Rounded up, but not for what's only a rounding error over. */
const up = (v) => Math.ceil(v - 1e-6);

/**
 * What to buy for these rooms: [{ item, detail, need, buy, unit }], amounts in the plan's units.
 * @param {Array} rooms from roomAmounts
 * @param {{ unit: string, waste: number, coats: number }} options `waste` is the share to add for cuts, 0.1 for 10%
 */
export function shoppingList(rooms, { unit, waste, coats }) {
    const metric = unit === 'm', area = (v) => (metric ? v * M2 : v), long = (v) => fromFeet(v, unit), sq = metric ? 'sq m' : 'sq ft', ft = metric ? 'm' : 'ft';
    const grouped = (part, nameOf) => {
        const by = new Map();
        for (const room of rooms) if (room[part] > 0) by.set(nameOf(room.finish), (by.get(nameOf(room.finish)) || 0) + room[part]);
        return [...by].sort(([a], [b]) => !a - !b || a.localeCompare(b)); // what isn't chosen comes last
    };
    const paint = (item, detail, v) => ({ item, detail, need: area(v), unit: sq, buy: up(area(v) * coats / COVERAGE[metric ? 'm' : 'ft'].area), buyUnit: COVERAGE[metric ? 'm' : 'ft'].per });
    const cut = (item, detail, need, of) => ({ item, detail, need, unit: of, buy: up(need * (1 + waste)), buyUnit: of });
    const total = (part) => rooms.reduce((sum, r) => sum + r[part], 0);
    return [
        ...grouped('floor', (f) => floorOf(f)?.name || '').map(([name, v]) => cut('Flooring', name || 'Not chosen yet', area(v), sq)),
        ...grouped('walls', (f) => paintOf(f)?.name || '').map(([name, v]) => paint('Wall paint', name || 'Not chosen yet', v)),
        ...(total('ceiling') > 0 ? [paint('Ceiling paint', '', total('ceiling'))] : []),
        ...(total('baseboard') > 0 ? [cut('Baseboard', '', long(total('baseboard')), ft)] : []),
        ...(total('trim') > 0 ? [cut('Door and window trim', '', long(total('trim')), ft)] : []),
    ];
}

/** One room's amounts in the plan's units, rounded. */
export function roomNumbers(room, unit) {
    const metric = unit === 'm', round = (v) => (metric ? Math.round(v * 10) / 10 : Math.round(v));
    return Object.fromEntries(['floor', 'walls', 'ceiling', 'baseboard', 'trim'].map((k) => [k, round(k === 'baseboard' || k === 'trim' ? fromFeet(room[k], unit) : metric ? room[k] * M2 : room[k])]));
}

/** A spreadsheet's file: what to buy, then each room. `rooms` have a `name` and `floorName`. */
export function materialsCsv(rooms, { unit, waste, coats }) {
    // Quoted where it has to be, and never read as a formula
    const cell = (v) => {
        const s = typeof v === 'number' ? String(v) : String(v ?? '').replace(/^(?=[=+\-@\t\r])/, "'");
        return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const sq = unit === 'm' ? 'sq m' : 'sq ft', ft = unit === 'm' ? 'm' : 'ft';
    const rows = [
        ['Item', 'Finish', 'Measured', 'Unit', 'To buy', 'Unit'],
        ...shoppingList(rooms, { unit, waste, coats }).map((l) => [l.item, l.detail, Math.round(l.need * 10) / 10, l.unit, l.buy, l.buyUnit]),
        [],
        ['Floor', 'Room', `Flooring (${sq})`, `Walls (${sq})`, `Ceiling (${sq})`, `Baseboard (${ft})`, `Trim (${ft})`, 'Floor finish', 'Wall color'],
        ...rooms.map((r) => { const n = roomNumbers(r, unit); return [r.floorName, r.name, n.floor, n.walls, n.ceiling, n.baseboard, n.trim, floorOf(r.finish)?.name, paintOf(r.finish)?.name]; }),
        [],
        [`Flooring, baseboard and trim include ${Math.round(waste * 100)}% extra. Paint is for ${coats} coat${coats === 1 ? '' : 's'} at ${COVERAGE[unit === 'm' ? 'm' : 'ft'].text}. Measured to the middle of the walls.`],
    ];
    return `\ufeff${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}
