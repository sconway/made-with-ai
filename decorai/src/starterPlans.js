// Ready-made plans to start from, drawn here in feet: rooms as rectangles, with
// the walls worked out from them. North is up.
import { planIn3D, pointInPolygon, savedFloors } from './planGeometry.js';

const FOOT = 50; // a saved plan's units to a foot
const AT = 10; // how far in from the corner of the page a plan starts, in feet

/**
 * A floor's `rooms` are [name, left, top, right, bottom, ...more rectangles that are part of it].
 * `openings` are [type, x, y, width, more], on whichever wall is there. A door's
 * `into` is the way it opens (N, E, S or W), and `hinge` 'end' has its hinge at the
 * right or lower side. `furniture` is [typeId, middle x, middle y, turn, width, height]:
 * its back is to the north, and a turn of 90 puts that to the east.
 */
export const STARTERS = [
    {
        id: 'studio', name: 'Studio apartment',
        floors: [{
            name: '1st floor',
            rooms: [['Studio', 0, 0, 24, 12, 8, 12, 24, 18], ['Bathroom', 0, 12, 8, 18]],
            openings: [
                ['door', 10.5, 18, 3, { into: 'N' }], ['door', 8, 16.2, 2.5, { into: 'W', hinge: 'end' }],
                ['window', 4, 0, 4], ['window', 18, 0, 6], ['window', 24, 11, 3], ['window', 0, 14, 2],
            ],
            furniture: [
                ['queen-bed', 4, 3.5, 0], ['nightstand', 7.7, 1.3, 0], ['wardrobe', 3, 10.7, 180],
                ['area-rug', 18.6, 4.5, 90], ['loveseat', 14, 4.5, 270], ['coffee-table', 18, 4.5, 90], ['tv-stand', 23, 4.5, 90],
                ['round-table', 19, 10.6, 0], ['dining-chair', 16.2, 10.6, 270], ['dining-chair', 21.8, 10.6, 90],
                ['fridge', 14.2, 16.25, 180], ['sink-kitchen', 17.3, 16.75, 180], ['stove', 20.1, 16.5, 180], ['counter', 22.6, 16.75, 180, 2.3],
                ['bathtub', 1.5, 15.2, 0], ['toilet', 4.2, 13.5, 0], ['sink-bath', 6.4, 13, 0],
            ],
        }],
    },
    {
        id: 'one-bedroom', name: 'One-bedroom apartment',
        floors: [{
            name: '1st floor',
            rooms: [['Living room', 0, 0, 18, 13], ['Kitchen', 0, 13, 12, 22], ['Entry', 12, 13, 18, 22], ['Bedroom', 18, 0, 30, 14], ['Bathroom', 18, 14, 25, 22], ['Closet', 25, 14, 30, 22]],
            openings: [
                ['door', 15, 22, 3, { into: 'N' }], ['door', 15, 13, 4, { kind: 'open' }], ['door', 12, 16.5, 3.5, { kind: 'open' }],
                ['door', 18, 18.5, 2.5, { into: 'E', hinge: 'end' }], ['door', 18, 11, 2.7, { into: 'E', hinge: 'end' }], ['door', 27.5, 14, 2.5, { into: 'S' }],
                ['window', 5, 0, 5], ['window', 13, 0, 5], ['window', 24, 0, 5], ['window', 30, 7, 3], ['window', 0, 17.5, 3], ['window', 21.5, 22, 2],
            ],
            furniture: [
                ['area-rug', 6.4, 6.5, 90], ['sofa', 1.9, 6.5, 270], ['coffee-table', 5.8, 6.5, 90], ['tv-stand', 17, 5, 90], ['armchair', 7.5, 1.9, 0], ['floor-plant', 1.2, 1.2, 0],
                ['counter', 1.25, 20, 270, 3.4], ['sink-kitchen', 1.25, 16.7, 270], ['stove', 5, 20.5, 180], ['fridge', 8.2, 20.25, 180], ['dining-table', 7.3, 14.7, 0, 3.5, 2.5],
                ['queen-bed', 24, 3.5, 0], ['nightstand', 20.3, 1.3, 0], ['nightstand', 27.7, 1.3, 0], ['dresser', 23.3, 12.8, 180, 4],
                ['bathtub', 21.5, 15.6, 90], ['toilet', 23.5, 18.4, 90], ['sink-bath', 24, 20.6, 90],
            ],
        }],
    },
    {
        id: 'two-bedroom', name: 'Two-bedroom apartment',
        floors: [{
            name: '1st floor',
            rooms: [
                ['Living room', 0, 0, 16, 15], ['Kitchen', 0, 15, 16, 26], ['Hall', 16, 11, 36, 15], ['Bathroom', 16, 0, 22, 11], ['Bedroom', 22, 0, 36, 11],
                ['Laundry', 16, 15, 24, 20], ['Closet', 16, 20, 24, 26], ['Bedroom 2', 24, 15, 36, 26],
            ],
            openings: [
                ['door', 0, 12.7, 3, { into: 'E', hinge: 'end' }], ['door', 8, 15, 6, { kind: 'open' }], ['door', 16, 13, 3.2, { kind: 'open' }],
                ['door', 20, 11, 2.5, { into: 'N', hinge: 'end' }], ['door', 24.5, 11, 2.7, { into: 'N' }], ['door', 26.2, 15, 2.7, { into: 'S' }],
                ['door', 21.5, 15, 2.7, { into: 'S', hinge: 'end' }], ['door', 24, 23, 2.5, { into: 'W', hinge: 'end' }],
                ['window', 5, 0, 5], ['window', 11.5, 0, 5], ['window', 19, 0, 2], ['window', 29, 0, 6], ['window', 36, 21, 5], ['window', 8, 26, 4], ['window', 0, 20, 3],
            ],
            furniture: [
                ['area-rug', 7.5, 6, 90], ['sofa', 1.9, 6, 270], ['coffee-table', 5.6, 6, 90], ['tv-stand', 15, 6, 90], ['armchair', 8, 1.9, 0], ['bookshelf', 13, 0.7, 0],
                ['fridge', 1.9, 24.25, 180], ['sink-kitchen', 8, 24.75, 180], ['stove', 5, 24.5, 180], ['counter', 11.6, 24.75, 180], ['round-table', 7, 18.8, 0], ['dining-chair', 4.2, 18.8, 270], ['dining-chair', 9.8, 18.8, 90],
                ['bathtub', 19, 1.6, 90], ['toilet', 17.5, 4.9, 270], ['sink-bath', 17, 8, 270],
                ['queen-bed', 29, 3.5, 0], ['nightstand', 25.3, 1.3, 0], ['nightstand', 32.7, 1.3, 0], ['dresser', 34.9, 7, 90, 4],
                ['full-bed', 32.5, 22.5, 180], ['nightstand', 29, 24.7, 180], ['desk', 33, 16.5, 0, 4, 2], ['office-chair', 33, 18.3, 0, 1.6, 1.6],
                ['washer', 17.5, 16.4, 270], ['dryer', 17.5, 18.65, 270], ['wardrobe', 17.3, 23, 270],
            ],
        }],
    },
    {
        id: 'three-bedroom', name: 'Three-bedroom house',
        floors: [{
            name: '1st floor',
            rooms: [
                ['Kitchen', 0, 0, 12, 13], ['Dining room', 12, 0, 22, 13], ['Living room', 0, 13, 22, 28], ['Hall', 22, 13, 50, 17], ['Bathroom', 22, 0, 28, 13],
                ['Bedroom 2', 28, 0, 39, 13], ['Bedroom 3', 39, 0, 50, 13], ['Laundry', 22, 17, 28, 28], ['Primary bathroom', 28, 17, 34, 28], ['Primary bedroom', 34, 17, 50, 28],
            ],
            openings: [
                ['door', 18.5, 28, 3, { into: 'N', hinge: 'end' }], ['door', 12, 6.5, 5, { kind: 'open' }], ['door', 17, 13, 6, { kind: 'open' }], ['door', 22, 15, 3.2, { kind: 'open' }], ['door', 17, 0, 6, { kind: 'sliding' }],
                ['door', 26, 13, 2.5, { into: 'N', hinge: 'end' }], ['door', 30.2, 13, 2.7, { into: 'N' }], ['door', 41.2, 13, 2.7, { into: 'N' }],
                ['door', 24.2, 17, 2.7, { into: 'S' }], ['door', 36.2, 17, 2.7, { into: 'S' }], ['door', 34, 22.5, 2.5, { into: 'W' }],
                ['window', 6, 0, 4], ['window', 0, 6.5, 3], ['window', 25, 0, 2], ['window', 33.5, 0, 5], ['window', 44.5, 0, 5], ['window', 50, 15, 2.5],
                ['window', 7, 28, 7], ['window', 0, 20.5, 5], ['window', 31, 28, 2], ['window', 42.5, 28, 6], ['window', 50, 22, 4],
            ],
            furniture: [
                ['counter', 2.3, 1.25, 0], ['sink-kitchen', 6, 1.25, 0], ['dishwasher', 8.7, 1.25, 0], ['stove', 1.5, 6, 270], ['fridge', 1.75, 9, 270], ['kitchen-island', 7, 6.8, 90, 4, 2.4],
                ['dining-table', 17, 6.8, 90], ['dining-chair', 14.4, 5.3, 270], ['dining-chair', 14.4, 8.3, 270], ['dining-chair', 19.6, 5.3, 90], ['dining-chair', 19.6, 8.3, 90],
                ['area-rug', 7, 20.5, 90], ['sofa', 1.9, 20.5, 270], ['coffee-table', 5.8, 20.5, 90], ['tv-stand', 7, 14, 0], ['armchair', 10.5, 18, 90], ['armchair', 10.5, 23, 90], ['floor-plant', 1.2, 26.8, 0],
                ['bathtub', 25, 1.6, 90], ['toilet', 23.5, 5, 270], ['sink-bath', 23, 8.5, 270],
                ['full-bed', 35, 3.5, 0], ['nightstand', 31.6, 1.3, 0], ['dresser', 38, 9.5, 90, 4],
                ['twin-bed', 47.8, 3.5, 0], ['nightstand', 44.9, 1.3, 0], ['desk', 49, 9.8, 90, 4, 2], ['office-chair', 47, 9.8, 90, 1.6, 1.6],
                ['washer', 23.4, 26.4, 180], ['dryer', 25.7, 26.4, 180],
                ['walk-in-shower', 31, 26.3, 180], ['toilet', 29.5, 22.4, 270], ['double-vanity', 31, 18.1, 0, 4.4],
                ['king-bed', 43, 24.5, 180], ['nightstand', 38.7, 26.8, 180], ['nightstand', 47.3, 26.8, 180], ['dresser', 35.2, 25.8, 270, 4],
            ],
        }],
    },
    {
        id: 'two-story', name: 'Two-story house',
        floors: [{
            name: '1st floor',
            rooms: [['Dining room', 0, 0, 13, 12], ['Kitchen', 13, 0, 30, 12], ['Living room', 0, 12, 13, 26], ['Entry', 13, 12, 20, 26], ['Bathroom', 20, 12, 25, 18], ['Office', 25, 12, 30, 18, 20, 18, 30, 26]],
            openings: [
                ['door', 15, 26, 3, { into: 'N' }], ['door', 13, 19, 5, { kind: 'open' }], ['door', 6.5, 12, 6, { kind: 'open' }], ['door', 13, 7, 4, { kind: 'open' }], ['door', 15, 12, 3.2, { kind: 'open' }],
                ['door', 23.3, 12, 2.5, { into: 'S', hinge: 'end' }], ['door', 27.5, 12, 2.7, { into: 'S', hinge: 'end' }],
                ['window', 6.5, 0, 6], ['window', 0, 6, 4], ['window', 21, 0, 5], ['window', 30, 6, 3], ['window', 6.5, 26, 6], ['window', 0, 19, 5], ['window', 25, 26, 5], ['window', 30, 20, 4],
            ],
            furniture: [
                ['dining-table', 6.5, 6, 0], ['dining-chair', 4.8, 3.4, 0], ['dining-chair', 8.2, 3.4, 0], ['dining-chair', 4.8, 8.6, 180], ['dining-chair', 8.2, 8.6, 180],
                ['counter', 16.2, 1.25, 0], ['sink-kitchen', 20, 1.25, 0], ['dishwasher', 22.7, 1.25, 0], ['stove', 25, 1.5, 0], ['fridge', 28, 1.75, 0], ['kitchen-island', 21.5, 6.6, 0, 6, 2.5],
                ['area-rug', 6.3, 19, 90], ['sofa', 1.9, 19, 270], ['coffee-table', 5.4, 19, 90], ['armchair', 9.5, 24, 180], ['floor-lamp', 1.2, 24.8, 0],
                ['stairs', 18.2, 18.5, 270, 9, 3],
                ['toilet', 21.5, 16.4, 180], ['sink-bath', 23.8, 16.9, 180],
                ['desk', 28.5, 22.6, 90], ['office-chair', 26, 22.6, 90], ['bookshelf', 23, 25.3, 180],
            ],
        }, {
            name: '2nd floor',
            rooms: [['Bedroom 2', 0, 0, 13, 12], ['Bathroom', 13, 0, 20, 9], ['Hall', 13, 9, 20, 26], ['Bedroom 3', 20, 0, 30, 14], ['Bedroom 4', 20, 14, 30, 26], ['Primary bedroom', 0, 12, 13, 26]],
            openings: [
                ['door', 13, 10.5, 2.5, { into: 'W', hinge: 'end' }], ['door', 13, 17, 2.7, { into: 'W' }], ['door', 16, 9, 2.5, { into: 'N' }], ['door', 20, 11.2, 2.7, { into: 'E', hinge: 'end' }], ['door', 20, 24.4, 2.5, { into: 'E', hinge: 'end' }],
                ['window', 6.5, 0, 5], ['window', 0, 4, 3], ['window', 16.5, 0, 2], ['window', 25, 0, 5], ['window', 30, 8, 3], ['window', 30, 20, 5], ['window', 25.5, 26, 4], ['window', 16.5, 26, 3], ['window', 6.5, 26, 5], ['window', 0, 16, 3],
            ],
            furniture: [
                ['full-bed', 6.5, 3.5, 0], ['nightstand', 3, 1.3, 0], ['dresser', 4, 10.8, 180],
                ['bathtub', 18.5, 5, 0], ['toilet', 14.7, 1.6, 0], ['sink-bath', 14, 5, 270],
                ['twin-bed', 27.9, 3.5, 0], ['nightstand', 25, 1.3, 0], ['desk', 21.4, 4.5, 270, 4, 2], ['office-chair', 23.4, 4.5, 270, 1.6, 1.6], ['bookshelf', 26.5, 13.3, 180],
                ['full-bed', 26.5, 17.5, 0], ['nightstand', 23, 15.3, 0], ['dresser', 28.8, 23.5, 90, 4],
                ['queen-bed', 6, 22.5, 180], ['nightstand', 2.4, 24.7, 180], ['nightstand', 9.6, 24.7, 180], ['dresser', 4.5, 13.3, 0],
                ['stairs', 18.2, 18.5, 90, 9, 3, 'down'],
            ],
        }],
    },
];

/** The walls round `rooms`, each going right or down, split wherever another meets it. */
function wallsOf(rooms) {
    const all = rooms.flatMap(([name, ...sides]) => Array.from({ length: sides.length / 4 }, (_, i) => ({ name, box: sides.slice(i * 4, i * 4 + 4) })));
    const corners = all.flatMap(({ box: [l, t, r, b] }) => [[l, t], [r, t], [r, b], [l, b]]), found = new Map();
    for (const { name, box: [l, t, r, b] } of all) {
        for (const [x1, y1, x2, y2] of [[l, t, r, t], [l, b, r, b], [l, t, l, b], [r, t, r, b]]) {
            const stops = [...new Set(corners.filter(([x, y]) => (y1 === y2 ? y === y1 && x >= x1 && x <= x2 : x === x1 && y >= y1 && y <= y2)).map(([x, y]) => (y1 === y2 ? x : y)))].sort((p, q) => p - q);
            stops.slice(1).forEach((to, i) => {
                const ends = y1 === y2 ? [stops[i], y1, to, y1] : [x1, stops[i], x1, to], key = ends.join(' ');
                found.set(key, { ends, names: [...(found.get(key)?.names || []), name] });
            });
        }
    }
    // Two rectangles of the same room have no wall between them
    const walls = [...found.values()].filter(({ names }) => !(names.length > 1 && names[0] === names[1])).map(({ ends }) => ends);
    // and what's left of one going straight on is a single wall
    for (const [x, y] of corners) {
        const here = walls.filter(([x1, y1, x2, y2]) => (x1 === x && y1 === y) || (x2 === x && y2 === y)), [a, b] = here[0]?.[0] === x && here[0]?.[1] === y ? [here[1], here[0]] : here;
        if (here.length !== 2 || (a[1] === a[3]) !== (b[1] === b[3])) continue;
        a.splice(2, 2, b[2], b[3]);
        walls.splice(walls.indexOf(b), 1);
    }
    return walls;
}

function buildFloor({ rooms, openings, furniture }, library, tag) {
    const walls = wallsOf(rooms), corners = new Map(), units = (feet) => Math.round((feet + AT) * FOOT);
    const cornerAt = (x, y) => {
        const key = `${x} ${y}`;
        if (!corners.has(key)) corners.set(key, { id: `${tag}-corner-${corners.size + 1}`, x: units(x), y: units(y), wallIds: [] });
        return corners.get(key);
    };
    const built = walls.map(([x1, y1, x2, y2], i) => {
        const id = `${tag}-wall-${i + 1}`, ends = [cornerAt(x1, y1), cornerAt(x2, y2)];
        for (const end of ends) end.wallIds.push(id);
        return { id, startId: ends[0].id, endId: ends[1].id, openings: [] };
    });
    openings.forEach(([type, x, y, width, { into, hinge, ...more } = {}], i) => {
        const at = walls.findIndex(([x1, y1, x2, y2]) => (y1 === y2 ? y === y1 && x - width / 2 >= x1 && x + width / 2 <= x2 : x === x1 && y - width / 2 >= y1 && y + width / 2 <= y2));
        if (at < 0) throw new Error(`No wall for the ${type} at ${x}, ${y}`);
        const [x1, y1, x2, y2] = walls[at];
        built[at].openings.push({
            id: `${tag}-opening-${i + 1}`, type, position: y1 === y2 ? (x - x1) / (x2 - x1) : (y - y1) / (y2 - y1), width: width * FOOT, ...more,
            ...(into ? { swingInvert: into === 'S' || into === 'W', swingRight: hinge === 'end' } : {}),
        });
    });
    const floor = {
        corners: [...corners.values()], walls: built, freeformOpenings: [], labels: [], referenceImages: [],
        furniture: furniture.map(([typeId, x, y, rotation, w, h, direction = 'up'], i) => {
            const kind = library.find((f) => f.id === typeId) || { name: 'Stairs' }, width = w || kind.width, height = h || kind.height;
            return {
                id: `${tag}-furniture-${i + 1}`, typeId, name: kind.name, x: units(x - width / 2), y: units(y - height / 2), width: width * FOOT, height: height * FOOT, rotation,
                ...(typeId === 'stairs' ? { direction } : { color: kind.color }),
            };
        }),
    };
    // Rooms go by the middle of their outline
    const { rooms: faces } = planIn3D(savedFloors(floor)[0], { perFoot: FOOT, unit: 'ft', thickness: 0.375 * FOOT });
    floor.roomNames = Object.fromEntries(rooms.map(([name, l, t, r, b]) => [faces.find((f) => pointInPolygon((l + r) / 2 + AT, (t + b) / 2 + AT, f.points)).key, name]));
    return floor;
}

/** A starter as a plan to open. `library` is the editor's list of furniture: { id, name, width, height, color }, in feet. */
export function starterPlan({ floors }, library) {
    const [main, ...others] = floors.map((f, i) => buildFloor(f, library, `f${i + 1}`));
    return { ...main, ...(others.length ? { floors: floors.map((f, i) => ({ id: `floor-${i + 1}`, name: f.name, ...(i ? { plan: others[i - 1] } : {}) })) } : {}) };
}

/** What to say about one: { bedrooms, bathrooms, floors, areaFt }. */
export function starterFacts({ floors }) {
    const rooms = floors.flatMap((f) => f.rooms), named = (word) => rooms.filter(([name]) => new RegExp(word, 'i').test(name)).length;
    const areaFt = rooms.reduce((sum, [, ...s]) => { for (let i = 0; i < s.length; i += 4) sum += (s[i + 2] - s[i]) * (s[i + 3] - s[i + 1]); return sum; }, 0);
    return { bedrooms: named('bedroom'), bathrooms: named('bathroom'), floors: floors.length, areaFt };
}
