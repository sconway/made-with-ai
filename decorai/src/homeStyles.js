// The styles a home can have: how a render of it looks, and the floors and wall
// colors that go with that (room3d/finishes.js).
import { pointInPolygon } from './planGeometry.js';
import { ROOM_KINDS, kindsOf } from './furnishRoom.js';

/**
 * `finishes` are [floor, wall]: `rest` for every room, but for those kinds of room
 * (furnishRoom.js) that have their own. `wet` is for bathrooms and laundry rooms.
 */
export const ROOM_STYLES = [
    { id: 'modern', label: 'Modern', desc: 'Clean lines, a neutral palette', swatches: ['#e7e3dc', '#a89f91', '#2b2a28'],
        prompt: 'modern contemporary interior design, clean lines, neutral palette, designer furniture',
        finishes: { rest: ['gray-wood', 'white'], bedroom: ['gray-wood', 'greige'], wet: ['slate', 'white'] } },
    { id: 'scandinavian', label: 'Scandinavian', desc: 'Pale oak, white walls, soft daylight', swatches: ['#f4f1ea', '#d9c4a3', '#9fb2a8'],
        prompt: 'scandinavian interior, light oak floors, white walls, cozy minimal styling, soft daylight',
        finishes: { rest: ['light-oak', 'white'], bedroom: ['light-oak', 'light-gray'], wet: ['white-tile', 'white'] } },
    { id: 'farmhouse', label: 'Farmhouse', desc: 'Honey oak, cream and sage', swatches: ['#efe3c8', '#b98650', '#a3b18f'],
        prompt: 'modern farmhouse interior, warm wood, shiplap and simple painted cabinetry, linen and cotton, vintage touches, black iron details',
        finishes: { rest: ['oak', 'cream'], bedroom: ['oak', 'sage'], kitchen: ['oak', 'white'], wet: ['checker', 'white'] } },
    { id: 'midcentury', label: 'Mid-century', desc: 'Walnut, tapered legs, earthy color', swatches: ['#6b4a34', '#d0a243', '#3f5a48'],
        prompt: 'mid-century modern interior, walnut furniture with tapered legs, organic shapes, earthy accent colors, globe lighting',
        finishes: { rest: ['walnut', 'white'], bedroom: ['walnut', 'sage'], dining: ['walnut', 'clay'], office: ['walnut', 'forest'], wet: ['terracotta', 'white'] } },
    { id: 'coastal', label: 'Coastal', desc: 'Light wood, white and pale blue', swatches: ['#f6f5f1', '#b4cbd9', '#d9bd92'],
        prompt: 'coastal interior, light airy rooms, white and pale blue, natural linen, rattan and weathered wood, bright daylight',
        finishes: { rest: ['light-oak', 'white'], bedroom: ['beige-carpet', 'sky'], wet: ['white-tile', 'sky'] } },
    { id: 'cozy', label: 'Warm and layered', desc: 'Soft textiles and lamplight', swatches: ['#e9dccb', '#c9a27e', '#8c5a3c'],
        prompt: 'cozy warm interior, soft layered textiles and rugs, warm lamplight, inviting',
        finishes: { rest: ['oak', 'greige'], bedroom: ['beige-carpet', 'blush'], wet: ['terracotta', 'cream'] } },
    { id: 'minimalist', label: 'Minimal', desc: 'Uncluttered, muted, calm', swatches: ['#f2f2ef', '#cfcac1', '#7d7a73'],
        prompt: 'minimalist interior, uncluttered, muted tones, refined simple furniture, calm',
        finishes: { rest: ['concrete', 'white'], bedroom: ['light-oak', 'white'], wet: ['concrete', 'light-gray'] } },
    { id: 'industrial', label: 'Industrial', desc: 'Brick, concrete and black steel', swatches: ['#9a5b42', '#8d8d88', '#2a2a2a'],
        prompt: 'industrial loft interior, exposed brick, polished concrete, black steel accents, leather',
        finishes: { rest: ['concrete', 'light-gray'], bedroom: ['gray-wood', 'charcoal'], wet: ['slate', 'white'] } },
    { id: 'luxury', label: 'Classic luxury', desc: 'Marble, brass and rich fabrics', swatches: ['#efe9e1', '#b08d57', '#2f3d4a'],
        prompt: 'luxury interior, elegant furnishings, marble and brass, rich fabrics, sophisticated',
        finishes: { rest: ['walnut', 'cream'], bedroom: ['walnut', 'navy'], kitchen: ['marble', 'greige'], wet: ['marble', 'white'] } },
];

export const styleOf = (id) => ROOM_STYLES.find((s) => s.id === id) || null;

/** What stands in a room and says what it's for, surest first. */
const SIGNS = [
    ['bathroom', ['toilet', 'bathtub', 'shower', 'sink-bath', 'double-vanity', 'freestanding-tub', 'walk-in-shower', 'bidet']],
    ['kitchen', ['stove', 'fridge', 'sink-kitchen', 'dishwasher', 'kitchen-island', 'wall-oven']],
    ['bedroom', ['queen-bed', 'king-bed', 'twin-bed', 'full-bed', 'bunk-bed', 'crib']],
    ['laundry', ['washer', 'dryer']],
    ['living', ['sofa', 'loveseat', 'sectional', 'tv-stand']],
    ['dining', ['dining-table', 'round-table', 'dining-set']],
    ['office', ['desk', 'corner-desk', 'conference-table']],
];

/**
 * What a style gives each room of a floor.
 * @param {object} style one of ROOM_STYLES
 * @param {object} in3D the floor, from planIn3D
 * @param {boolean} [upstairs] as for kindsOf
 * @returns {Object<string, { floor: string, wall: string }>} by the rooms' keys
 */
export function finishesFor(style, in3D, upstairs = false) {
    const guessed = kindsOf(in3D, upstairs), of = {};
    for (const { key, name, points } of in3D.rooms) {
        const there = new Set(in3D.furniture.filter((f) => pointInPolygon(f.cx, f.cy, points)).map((f) => f.typeId));
        // A name that says so comes first, then what's in the room
        const named = name && ROOM_KINDS.some((k) => k.words.test(name)) && guessed.get(key);
        const kind = named || SIGNS.find(([, ids]) => ids.some((id) => there.has(id)))?.[0] || guessed.get(key);
        const [floor, wall] = style.finishes[kind === 'bathroom' || kind === 'laundry' ? 'wet' : kind] || style.finishes.rest;
        of[key] = { floor, wall };
    }
    return of;
}
