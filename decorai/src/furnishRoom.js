// Furnish a whole room: what each kind of room usually has, each piece put where
// it fits (placeFurniture.js). All in feet, but for the pieces, which are as saved.
import { pointInPolygon, signedArea } from './planGeometry.js';
import { FURNITURE_SETS, layOut } from './furnitureSets.js';
import { findPlace } from './placeFurniture.js';
import { FOOT } from './planShapes.js';

/**
 * Each of `ways` is one way to do the room, most important first. The first thing has to
 * fit, and the rest go in while there's room. A list in a list is the first of those that fits.
 * A way without all the `needs` is only for a room where none has them, and `small` is for one too small for the rest.
 */
export const ROOM_KINDS = [
    { id: 'living', name: 'Living room', words: /living|family|lounge|sitting|studio|great room|media|tv/i, ways: [
        ['set-seating', 'tv-stand', 'bookshelf', 'floor-lamp', 'floor-plant'],
        [['sofa', 'loveseat'], 'coffee-table', 'tv-stand', 'area-rug', 'armchair', 'side-table', 'floor-plant', 'bookshelf'],
        ['sectional', 'coffee-table', 'tv-stand', 'floor-lamp', 'console-table', 'floor-plant'],
    ] },
    { id: 'bedroom', name: 'Bedroom', words: /^(?!.*bath).*(bed|guest|nursery|kid)/i, ways: [
        ['set-queen', ['wardrobe', 'dresser'], 'dresser', 'floor-plant'],
        ['set-king', 'dresser', 'wardrobe', 'armchair'],
        ['set-twins', 'dresser', 'bookshelf', 'set-desk'],
        ['full-bed', 'nightstand', ['wardrobe', 'dresser'], 'set-desk'],
        ['twin-bed', 'nightstand', ['dresser', 'bookshelf'], 'floor-plant'],
    ] },
    { id: 'dining', name: 'Dining room', words: /dining|breakfast/i, ways: [
        ['set-dining-8', 'chandelier', 'buffet', 'china-cabinet', 'floor-plant'],
        ['set-dining-4', 'chandelier', 'buffet', 'floor-plant'],
        ['set-round-4', 'chandelier', 'china-cabinet', 'floor-plant'],
    ] },
    { id: 'kitchen', name: 'Kitchen', words: /kitchen|pantry/i, needs: ['fridge', 'stove', 'sink-kitchen'], ways: [
        ['set-kitchen', ['set-island', 'set-round-4']],
        ['fridge', 'sink-kitchen', 'stove', 'counter', 'dishwasher', 'counter', ['set-island', 'set-round-4']],
        ['stove', 'sink-kitchen', 'fridge', 'counter', 'pantry', 'set-round-4'],
    ] },
    { id: 'bathroom', name: 'Bathroom', words: /bath|powder|toilet|\bwc\b|en-?suite|shower/i, needs: ['toilet', 'sink-bath'], ways: [
        ['bathtub', 'toilet', ['double-vanity', 'sink-bath'], 'towel-holder'],
        [['walk-in-shower', 'shower'], 'toilet', 'sink-bath', 'towel-holder'],
        ['freestanding-tub', 'shower', 'toilet', ['double-vanity', 'sink-bath']],
    ], small: [['shower', 'toilet', 'sink-bath'], ['toilet', 'sink-bath']] },
    { id: 'office', name: 'Office', words: /office|study|\bden\b|library|work/i, ways: [
        ['set-desk', 'bookshelf', 'filing-cabinet', 'armchair', 'floor-plant'],
        ['corner-desk', 'office-chair', 'bookshelf', 'floor-lamp', 'floor-plant'],
        ['set-meeting', 'bookshelf', 'floor-plant'],
    ] },
    { id: 'laundry', name: 'Laundry room', words: /laundry|utility|mud/i, ways: [
        ['set-laundry', 'counter', 'pantry'],
        ['washer', 'dryer', 'pantry', 'counter'],
    ] },
];

/** Pieces that do the same job: a room with one doesn't need another. */
const SAME = [
    ['queen-bed', 'king-bed', 'twin-bed', 'full-bed', 'bunk-bed'], ['sofa', 'loveseat', 'sectional'], ['dining-table', 'round-table', 'dining-set'], ['desk', 'corner-desk', 'conference-table'],
    ['sink-bath', 'double-vanity'], ['bathtub', 'freestanding-tub', 'shower', 'walk-in-shower'], ['area-rug', 'round-rug'],
];
const jobOf = (id) => SAME.find((ids) => ids.includes(id))?.[0] || id;
/** How much of the floor can be taken up. */
const FULL = 0.45;
/** How many walls the main piece is tried on. */
const WALLS = 3;

/** What a room is probably for, from its name, or else its size. */
export function guessKind(name, squareFeet) {
    return (ROOM_KINDS.find((k) => k.words.test(name || '')) || ROOM_KINDS.find((k) => k.id === (squareFeet < 60 ? 'bathroom' : squareFeet < 160 ? 'bedroom' : 'living'))).id;
}

/**
 * What each room of a floor is for, with nobody asked: from its name, or else from its
 * size, its doors and windows, and what the floor hasn't got yet. Rooms that aren't
 * furnished, like halls and closets, and rooms with a name that says none of these, are left out.
 * @param {object} in3D the floor, from planIn3D
 * @param {boolean} [upstairs] then nobody is thought to cook or have a living room here
 * @returns {Map<string, string>} the kinds, by the rooms' keys
 */
export function kindsOf({ rooms, walls }, upstairs = false) {
    const kinds = new Map(), unnamed = [], openings = walls.flatMap((w) => (w.openings || []).map((o) => ({ type: o.type, near: w.thickness / 2 + 0.2, x: w.a.x + (w.b.x - w.a.x) * o.position, y: w.a.y + (w.b.y - w.a.y) * o.position })));
    const besides = (points, o) => points.some((a, i) => {
        const b = points[(i + 1) % points.length], dx = b.x - a.x, dy = b.y - a.y, t = Math.max(0, Math.min(1, ((o.x - a.x) * dx + (o.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
        return Math.hypot(a.x + dx * t - o.x, a.y + dy * t - o.y) < o.near;
    });
    const anyWindows = openings.some((o) => o.type === 'window');
    for (const { key, name, points } of rooms) {
        const size = Math.abs(signedArea(points));
        if (name?.trim()) {
            const kind = /closet|pantry/i.test(name) && !/laundry|kitchen/i.test(name) ? null : ROOM_KINDS.find((k) => k.words.test(name));
            if (kind) kinds.set(key, kind.id);
            continue;
        }
        const [wide, high] = ['x', 'y'].map((v) => Math.max(...points.map((p) => p[v])) - Math.min(...points.map((p) => p[v]))), narrow = Math.min(wide, high), long = Math.max(wide, high);
        const own = openings.filter((o) => besides(points, o)), doors = own.filter((o) => o.type === 'door').length;
        const hall = (narrow < 7.5 && long > narrow * 2.2) || (narrow < 8 && doors > 3);
        if (size >= 25 && !hall) unnamed.push({ key, size, dark: anyWindows && !own.some((o) => o.type === 'window') });
    }
    const missing = (kind) => ![...kinds.values()].includes(kind);
    unnamed.sort((a, b) => b.size - a.size);
    // Small ones are bathrooms if they've a window. Without one they're likely closets, but for the biggest if there's no bathroom yet
    const small = unnamed.filter((r) => r.size < 60), others = unnamed.filter((r) => r.size >= 60 && !r.dark);
    for (const { key } of small.filter((r) => !r.dark)) kinds.set(key, 'bathroom');
    if (small.length && missing('bathroom')) kinds.set(small[0].key, 'bathroom');
    // The biggest to live in, the smallest to cook in, and the rest to sleep in
    if (!upstairs && others.length && missing('living')) kinds.set(others.shift().key, 'living');
    if (!upstairs && others.length > (missing('bedroom') ? 1 : 0) && missing('kitchen')) kinds.set(others.pop().key, 'kitchen');
    for (const { key } of others) kinds.set(key, 'bedroom');
    return kinds;
}

/**
 * @param {string} kind one of ROOM_KINDS
 * @param {object} room one of `floor.in3D.rooms`
 * @param {object} floor as findPlace has it, without what a last go put there
 * @param {Array} library the furniture list
 * @param {number} [from] which go this is: each is another way, or another wall
 * @param {Array} [last] the pieces the last go put there, not to be given again
 * @returns {{ pieces: Array<object>, go: number } | null} the pieces as saved, but for their ids, and the next `from`; null if nothing fits
 */
export function furnishRoom(kind, room, floor, library, from = 0, last = []) {
    const { ways, small = [], needs = [] } = ROOM_KINDS.find((k) => k.id === kind), size = Math.abs(signedArea(room.points));
    const templateOf = (id) => library.find((f) => f.id === id) || FURNITURE_SETS.find((s) => s.id === id);
    const there = floor.furniture.filter((f) => pointInPolygon((f.x + f.width / 2) / FOOT, (f.y + f.height / 2) / FOOT, room.points)), had = new Set(there.map((f) => jobOf(f.typeId)));
    const covers = (pieces) => pieces.filter((p) => !/rug$|^chandelier$/.test(p.typeId)).reduce((sum, p) => sum + p.width * p.height / FOOT / FOOT, 0);

    /** Put one thing in with what's there, or null. */
    const put = (id, pieces, options) => {
        const layout = layOut(templateOf(id), library), main = layout.pieces.find((p) => p.template.id !== 'area-rug') || layout.pieces[0];
        if (had.has(jobOf(main.template.id))) return null;
        const place = findPlace(layout, room, { ...floor, furniture: [...floor.furniture, ...pieces] }, { ...options, afloat: id === 'set-seating' });
        const made = place && layout.pieces.map((p, i) => ({ typeId: p.template.id, name: p.template.name, width: p.width * FOOT, height: p.height * FOOT, color: p.template.color, ...place[i] }));
        return made && covers([...there, ...pieces, ...made]) <= size * FULL ? made : null;
    };
    const lay = (way, walls, strict) => {
        const [first, ...rest] = way.map((w) => [w].flat()), away = [], pieces = [];
        // What's most important is there already: only add what goes with it
        const done = first.some((id) => had.has(jobOf(layOut(templateOf(id), library).pieces.find((p) => p.template.id !== 'area-rug').template.id)));
        for (let i = 0; !done && i <= walls; i++) {
            let main = null;
            for (const id of first) main ||= put(id, [], { away, strict });
            if (!main) return null;
            const turn = main.find((p) => p.typeId !== 'area-rug').rotation;
            if (away.includes(turn)) return null; // no other wall will do
            away.push(turn);
            pieces.splice(0, pieces.length, ...main);
        }
        for (const ids of rest) for (const id of ids) {
            const more = put(id, pieces, { strict: true });
            if (more) { pieces.push(...more); break; }
        }
        return pieces.length ? pieces : null;
    };
    const mark = (pieces) => JSON.stringify(pieces.map((p) => [p.typeId, Math.round(p.x), Math.round(p.y)])), was = mark(last);
    const whole = (pieces) => needs.every((id) => had.has(jobOf(id)) || pieces.some((p) => jobOf(p.typeId) === jobOf(id)));
    let partly = null;
    for (const some of [ways, small]) {
        const goes = some.length * WALLS;
        for (let i = 0; i < goes; i++) {
            const go = (from + i) % goes, pieces = lay(some[go % some.length], Math.floor(go / some.length), true);
            if (!pieces || mark(pieces) === was) continue;
            if (whole(pieces)) return { pieces, go: go + 1 };
            partly ||= { pieces, go: go + 1 };
        }
        // Around again to the only way there is: that's no other way
        if (last.length && whole(last)) return null;
    }
    if (partly) return partly;
    // A tight room: at least the main thing
    if (!last.length) for (const [i, way] of ways.entries()) {
        const pieces = lay(way, 0, false);
        if (pieces) return { pieces, go: i + 1 };
    }
    return null;
}
