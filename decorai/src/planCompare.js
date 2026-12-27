// Two plans measured against each other: rooms, floor area and what the
// materials cost. The window is in planCompareDialog.js.
import { fromFeet, interiorPoint, pointInPolygon } from './planGeometry.js';
import { allRooms, costed, readMaterials, roomAmounts, shoppingList } from './planMaterials.js';
import { describeRoom } from './room3d/scene.js';
import { namedRooms } from './room3d/walk.js';

/** Floors are lined up by how far they are from the main one: { level, name, floor }. */
export function levelsOf({ floors }) {
    const main = floors.findIndex((f) => f.main);
    return floors.map((floor, i) => ({ level: i - main, name: floor.name, floor }));
}

const roomsOf = (plan) => levelsOf(plan).flatMap(({ level, name, floor: { in3D } }) => {
    const names = new Map(namedRooms(in3D).map((r) => [r.key, r.name]));
    return in3D.rooms.map((r) => ({ level, floorName: name, key: r.key, name: names.get(r.key), points: r.points, ...describeRoom(in3D, r) }));
});

/**
 * Each room of one plan with the same one in the other: the one that hasn't
 * moved, or else of the same name, or else in the same place. [[a, b]], where
 * either can be undefined.
 */
function pairs(a, b) {
    const left = new Set(b), found = new Map();
    const over = (r, s) => { const p = interiorPoint(r.points), q = interiorPoint(s.points); return pointInPolygon(p.x, p.y, s.points) || pointInPolygon(q.x, q.y, r.points); };
    for (const same of [(r, s) => r.key === s.key, (r, s) => r.name === s.name, over]) {
        for (const r of a) {
            const s = !found.has(r) && [...left].find((s) => s.level === r.level && same(r, s));
            if (s) { found.set(r, s); left.delete(s); }
        }
    }
    return [...a.map((r) => [r, found.get(r)]), ...[...left].map((s) => [undefined, s])].sort(([a1, b1], [a2, b2]) => (a1 || b1).level - (a2 || b2).level);
}

/** What the materials for every room come to. An item one plan has no price for goes by the other's. */
function costOf(plan, other, unit) {
    const own = readMaterials(plan.materials || other.materials), prices = { ...readMaterials(other.materials).prices, ...own.prices };
    const lines = shoppingList(allRooms(plan.floors.map((f) => ({ name: f.name, plan: f.in3D }))), { ...own, unit });
    const { total, missing } = costed(lines, prices, unit);
    return { total, missing, priced: missing < lines.length };
}

/**
 * @param {{ floors: Array, materials?: object }} a from readPlan, with the prices saved with it
 * @param {{ floors: Array, materials?: object }} b
 * @returns {{ rows: Array<{ label: string, kind: string, a: number|null, b: number|null }>, rooms: Array, cost: Array }}
 *   areas in square feet, sizes in feet
 */
export function comparePlans(a, b, unit) {
    const count = (plan, type) => plan.floors.reduce((sum, f) => sum + [...f.walls.flatMap((w) => w.openings), ...f.freeformOpenings].filter((o) => o.type === type).length, 0);
    const area = (plan) => plan.floors.reduce((sum, f) => sum + roomAmounts(f.in3D).reduce((all, r) => all + r.floor, 0), 0);
    const each = (label, kind, of) => ({ label, kind, a: of(a), b: of(b) });
    return {
        rows: [
            each('Floor area', 'area', area),
            each('Rooms', 'count', (p) => p.floors.reduce((sum, f) => sum + f.in3D.rooms.length, 0)),
            each('Doors', 'count', (p) => count(p, 'door')),
            each('Windows', 'count', (p) => count(p, 'window')),
        ],
        cost: [costOf(a, b, unit), costOf(b, a, unit)],
        rooms: pairs(roomsOf(a), roomsOf(b)).map(([r, s]) => ({
            level: (r || s).level, floorName: (r || s).floorName, a: r, b: s,
            name: r && s && r.name !== s.name ? `${r.name} → ${s.name}` : (r || s).name,
        })),
    };
}

/** How much more (or less, below 0) `b` is than `a`, by the numbers as they're shown. */
export function difference(a, b, kind, unit) {
    const shown = (v) => (kind !== 'area' ? v : unit === 'm' ? Math.round(v * fromFeet(1, 'm') ** 2 * 10) / 10 : Math.round(v));
    return Math.round((shown(b) - shown(a)) * 100) / 100;
}

/** A name for another version of a plan: "Home – Option B", or the next letter that isn't taken. */
export function optionName(name, taken, most = 80) {
    const base = name.replace(/ – Option [A-Z0-9]+$/, ''), used = new Set(taken);
    for (let i = 1; ; i++) {
        const end = ` – Option ${i < 26 ? String.fromCharCode(65 + i) : i + 1}`, made = base.slice(0, most - end.length).trimEnd() + end;
        if (!used.has(made)) return made;
    }
}
