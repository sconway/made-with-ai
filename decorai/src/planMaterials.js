// What it takes to redo the rooms of a plan: flooring, paint and trim. All in
// feet and square feet, from the plan as planIn3D gives it; the window is in
// planMaterialsDialog.js.
import { fromFeet, interiorPoint, openingHeights, pointInPolygon, signedArea } from './planGeometry.js';
import { floorOf, paintOf } from './room3d/finishes.js';
import { stairwells } from './room3d/scene.js';
import { namedRooms } from './room3d/walk.js';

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

/** Every floor's rooms with their amounts and names. `floors`: [{ name, plan }], lowest first, each plan from planIn3D. */
export function allRooms(floors) {
    return floors.flatMap(({ name, plan }, i) => {
        const names = new Map(namedRooms(plan).map((r) => [r.key, r.name]));
        return roomAmounts(plan, { down: i ? stairwells(floors[i - 1].plan) : [], up: i < floors.length - 1 ? stairwells(plan) : [] })
            .map((r) => ({ ...r, name: names.get(r.key), floorName: name, level: i }));
    });
}

/** Which line of the list a room's part goes on: floors and walls by their finish. */
function keyOf(part, finish) {
    if (part === 'floor') return `floor:${floorOf(finish)?.id || ''}`;
    if (part !== 'walls') return part;
    const paint = paintOf(finish);
    return `walls:${paint?.custom ? paint.color.toLowerCase() : paint?.id || ''}`;
}

/** Rounded up, but not for what's only a rounding error over. */
const up = (v) => Math.ceil(v - 1e-6);

/**
 * What to buy for these rooms: [{ key, item, detail, need, unit, buy, buyUnit }], amounts in the plan's units.
 * `key` is what its price is kept under.
 * @param {Array} rooms from roomAmounts
 * @param {{ unit: string, waste: number, coats: number }} options `waste` is the share to add for cuts, 0.1 for 10%
 */
export function shoppingList(rooms, { unit, waste, coats }) {
    const metric = unit === 'm', area = (v) => (metric ? v * M2 : v), long = (v) => fromFeet(v, unit), sq = metric ? 'sq m' : 'sq ft', ft = metric ? 'm' : 'ft';
    const grouped = (part, nameOf) => {
        const by = new Map();
        for (const room of rooms) {
            if (!(room[part] > 0)) continue;
            const key = keyOf(part, room.finish);
            by.set(key, { key, name: nameOf(room.finish), v: (by.get(key)?.v || 0) + room[part] });
        }
        return [...by.values()].sort((a, b) => !a.name - !b.name || a.name.localeCompare(b.name)); // what isn't chosen comes last
    };
    const paint = (key, item, detail, v) => ({ key, item, detail, need: area(v), unit: sq, buy: up(area(v) * coats / COVERAGE[metric ? 'm' : 'ft'].area), buyUnit: COVERAGE[metric ? 'm' : 'ft'].per });
    const cut = (key, item, detail, need, of) => ({ key, item, detail, need, unit: of, buy: up(need * (1 + waste)), buyUnit: of });
    const total = (part) => rooms.reduce((sum, r) => sum + r[part], 0);
    return [
        ...grouped('floor', (f) => floorOf(f)?.name || '').map(({ key, name, v }) => cut(key, 'Flooring', name || 'Not chosen yet', area(v), sq)),
        ...grouped('walls', (f) => paintOf(f)?.name || '').map(({ key, name, v }) => paint(key, 'Wall paint', name || 'Not chosen yet', v)),
        ...(total('ceiling') > 0 ? [paint('ceiling', 'Ceiling paint', '', total('ceiling'))] : []),
        ...(total('baseboard') > 0 ? [cut('baseboard', 'Baseboard', '', long(total('baseboard')), ft)] : []),
        ...(total('trim') > 0 ? [cut('trim', 'Door and window trim', '', long(total('trim')), ft)] : []),
    ];
}

/** One room's amounts in the plan's units, rounded. */
export function roomNumbers(room, unit) {
    const metric = unit === 'm', round = (v) => (metric ? Math.round(v * 10) / 10 : Math.round(v));
    return Object.fromEntries(['floor', 'walls', 'ceiling', 'baseboard', 'trim'].map((k) => [k, round(k === 'baseboard' || k === 'trim' ? fromFeet(room[k], unit) : metric ? room[k] * M2 : room[k])]));
}

// ── Prices ──────────────────────────────────────────────────────────────────
const MOST = 1e6;
const cents = (v) => Math.round(v * 100) / 100;
const LITERS = 3.785411784;
/** How many of the metric unit are in the other, for what this line is sold by. */
const metricIn = (key) => (/^floor/.test(key) ? M2 : /^(walls|ceiling)/.test(key) ? LITERS : fromFeet(1, 'm'));

/** A typed price, or null if it isn't one: 4.5, $4.50, 4,50, 1,200.50. */
export function parsePrice(text) {
    let s = String(text).replace(/[$\s]/g, '');
    s = /^\d{1,3}(,\d{3})+(\.\d*)?$/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.');
    return /^(\d+\.?\d*|\.\d+)$/.test(s) && Number(s) <= MOST ? cents(Number(s)) : null;
}

/** What was saved with a plan, or came in a file, as { waste, coats, prices: { key: { price, unit } } }, with only what makes sense. */
export function readMaterials(saved) {
    const from = saved && typeof saved === 'object' ? saved : {}, prices = {};
    for (const [key, p] of Object.entries(from.prices && typeof from.prices === 'object' ? from.prices : {}).slice(0, 500)) {
        if (/^(floor:[a-z-]*|walls:[a-z0-9#-]*|ceiling|baseboard|trim)$/.test(key) && Number.isFinite(p?.price) && p.price >= 0 && p.price <= MOST) prices[key] = { price: p.price, unit: p.unit === 'm' ? 'm' : 'ft' };
    }
    return { waste: WASTES.includes(from.waste) ? from.waste : 0.1, coats: COATS.includes(from.coats) ? from.coats : 2, prices };
}
export const WASTES = [0, 0.05, 0.1, 0.15, 0.2], COATS = [1, 2, 3];

/** The price of one of what `key` is sold by, in the plan's units now, or null. It's kept in the units it was typed in. */
export function priceOf(prices, key, unit) {
    const p = prices[key];
    if (!p) return null;
    if (p.unit === unit) return p.price;
    return cents(unit === 'm' ? p.price / metricIn(key) : p.price * metricIn(key));
}

/** The shopping list with `price` and `cost` for each line (null without one), and what they come to. */
export function costed(lines, prices, unit) {
    const all = lines.map((l) => { const price = priceOf(prices, l.key, unit); return { ...l, price, cost: price === null ? null : cents(price * l.buy) }; });
    return { lines: all, total: cents(all.reduce((sum, l) => sum + (l.cost || 0), 0)), missing: all.filter((l) => l.cost === null).length };
}

/** Each room's share of what the lines cost, by how much of each it takes. To the cent, the shares add up to the total. */
export function roomCosts(rooms, lines) {
    const costs = rooms.map(() => 0);
    for (const line of lines) {
        if (!line.cost) continue;
        const parts = rooms.map((r) => ['floor', 'walls', 'ceiling', 'baseboard', 'trim'].reduce((sum, part) => sum + (keyOf(part, r.finish) === line.key ? r[part] : 0), 0));
        const whole = parts.reduce((sum, v) => sum + v, 0);
        let so = 0, given = 0;
        parts.forEach((v, i) => {
            so += v;
            const upTo = Math.round(line.cost * 100 * so / whole);
            costs[i] += upTo - given;
            given = upTo;
        });
    }
    return costs.map((c) => c / 100);
}

/** A spreadsheet's file: what to buy, then each room. `rooms` have a `name` and `floorName`. Prices are in it once there are any. */
export function materialsCsv(rooms, { unit, waste, coats, prices = {} }) {
    // Quoted where it has to be, and never read as a formula
    const cell = (v) => {
        const s = typeof v === 'number' ? String(v) : String(v ?? '').replace(/^(?=[=+\-@\t\r])/, "'");
        return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const sq = unit === 'm' ? 'sq m' : 'sq ft', ft = unit === 'm' ? 'm' : 'ft';
    const { lines, total, missing } = costed(shoppingList(rooms, { unit, waste, coats }), prices, unit), priced = missing < lines.length, shares = roomCosts(rooms, lines);
    const rows = [
        ['Item', 'Finish', 'Measured', 'Unit', 'To buy', 'Unit', ...(priced ? ['Price each ($)', 'Cost ($)'] : [])],
        ...lines.map((l) => [l.item, l.detail, Math.round(l.need * 10) / 10, l.unit, l.buy, l.buyUnit, ...(priced ? [l.price, l.cost] : [])]),
        ...(priced ? [['Total', missing ? `${missing} without a price` : '', '', '', '', '', '', total]] : []),
        [],
        ['Floor', 'Room', `Flooring (${sq})`, `Walls (${sq})`, `Ceiling (${sq})`, `Baseboard (${ft})`, `Trim (${ft})`, 'Floor finish', 'Wall color', ...(priced ? ['Cost ($)'] : [])],
        ...rooms.map((r, i) => { const n = roomNumbers(r, unit); return [r.floorName, r.name, n.floor, n.walls, n.ceiling, n.baseboard, n.trim, floorOf(r.finish)?.name, paintOf(r.finish)?.name, ...(priced ? [shares[i]] : [])]; }),
        [],
        [`Flooring, baseboard and trim include ${Math.round(waste * 100)}% extra. Paint is for ${coats} coat${coats === 1 ? '' : 's'} at ${COVERAGE[unit === 'm' ? 'm' : 'ft'].text}. Measured to the middle of the walls.`],
    ];
    return `\ufeff${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}
