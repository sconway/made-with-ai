// Furniture for the live 3D view: each piece as a few simple solids, sized to
// the item on the plan. Feet; x runs right and y toward the front, from the
// middle of the piece, as it's drawn on the plan (backs at the top).
import { furnitureFootprint } from '../planGeometry.js';

const C = {
    fabric: 0x8f9aab, cushion: 0xa9b2c0, wood: 0xa67c52, darkWood: 0x7a5a3e, linen: 0xf3efe8, duvet: 0xb9c4cf,
    white: 0xf4f4f2, steel: 0xc3c8cd, dark: 0x3a3d42, glass: 0xcfe3ea, leaf: 0x5f8a55, pot: 0xb5654a, shade: 0xf6e7c4, rug: 0xc7b299,
    brick: 0x9c5f4a, felt: 0x3f7a5a, brass: 0xb8954f, mirror: 0xdfe8ec, flame: 0xf0a04b,
    red: 0xa8574a, blue: 0x55708c, ochre: 0xc09a4d,
};

/**
 * @returns {Array<{ x: number, y: number, w: number, d: number, z0: number, z1: number, color: number, round?: 'post'|'ball', clear?: boolean }>}
 *   x, y: the middle of the part; z0 to z1: its height off the floor.
 */
export function furnitureParts(typeId, w, d) {
    const X = w / 2, Y = d / 2;
    const parts = [];
    /** A box from corner to corner. */
    const box = (x0, y0, x1, y1, z0, z1, color, more) => {
        if (x1 - x0 > 0.01 && y1 - y0 > 0.01) parts.push({ x: (x0 + x1) / 2, y: (y0 + y1) / 2, w: x1 - x0, d: y1 - y0, z0, z1, color, ...more });
    };
    const post = (x, y, across, z0, z1, color) => parts.push({ x, y, w: across, d: across, z0, z1, color, round: 'post' });
    /** A round part that needn't be a circle. */
    const oval = (x, y, across, deep, z0, z1, color, round = 'post') => parts.push({ x, y, w: across, d: deep, z0, z1, color, round });
    const chair = (x, y, back) => {
        const s = Math.min(0.7, w * 0.1, d * 0.11);
        box(x - s, y - s, x + s, y + s, 1.4, 1.55, C.wood);
        box(x - s, back < 0 ? y - s : y + s - 0.12, x + s, back < 0 ? y - s + 0.12 : y + s, 1.55, 2.9, C.wood);
        for (const i of [-1, 1]) for (const j of [-1, 1]) box(x + i * (s - 0.07) - 0.06, y + j * (s - 0.07) - 0.06, x + i * (s - 0.07) + 0.06, y + j * (s - 0.07) + 0.06, 0, 1.4, C.darkWood);
    };
    const legs = (top, color, size = 0.2) => {
        for (const x of [-X + size, X - size]) for (const y of [-Y + size, Y - size]) box(x - size / 2, y - size / 2, x + size / 2, y + size / 2, 0, top, color);
    };
    /** A cabinet, with its doors or drawers standing a little proud of the front. */
    const cabinet = (height, rows, cols, body, front = body) => {
        box(-X, -Y, X, Y - 0.06, 0, height, body);
        const gap = 0.06, cw = w / cols, rh = (height - 0.2) / rows;
        for (let c = 0; c < cols; c++) for (let r = 0; r < rows; r++) {
            box(-X + c * cw + gap / 2, Y - 0.06, -X + (c + 1) * cw - gap / 2, Y, 0.15 + r * rh + gap / 2, 0.15 + (r + 1) * rh - gap / 2, front);
        }
    };
    const basin = (x, across, deep, top) => {
        box(x - across / 2, -deep / 2 + 0.05, x + across / 2, deep / 2 + 0.05, top, top + 0.02, C.steel);
        post(x, -deep / 2 - 0.12, 0.12, top, top + 0.8, C.steel);
    };

    switch (typeId) {
        case 'sofa':
        case 'loveseat':
        case 'recliner':
        case 'armchair': {
            const arm = Math.min(0.55, w * 0.18), back = Math.min(0.75, d * 0.28), seats = w > 4 ? 2 : 1;
            box(-X, -Y, X, Y, 0.25, 1.1, C.fabric);
            box(-X, -Y, X, -Y + back, 1.1, 2.7, C.fabric);
            for (const s of [-1, 1]) box(Math.min(s * X, s * (X - arm)), -Y + back, Math.max(s * X, s * (X - arm)), Y, 1.1, 1.95, C.fabric);
            const wide = (w - arm * 2) / seats;
            for (let i = 0; i < seats; i++) box(-X + arm + i * wide + 0.04, -Y + back, -X + arm + (i + 1) * wide - 0.04, Y, 1.1, 1.5, C.cushion);
            break;
        }
        case 'queen-bed': case 'king-bed': case 'twin-bed': case 'full-bed': {
            const pillows = typeId === 'twin-bed' ? 1 : 2, wide = w / pillows;
            box(-X, -Y, X, -Y + 0.25, 0, 3.6, C.wood);
            box(-X, -Y + 0.25, X, Y, 0.3, 1, C.wood);
            box(-X + 0.1, -Y + 0.25, X - 0.1, Y - 0.1, 1, 1.8, C.linen);
            box(-X + 0.05, -Y + d * 0.36, X - 0.05, Y - 0.05, 1.2, 1.95, C.duvet);
            for (let i = 0; i < pillows; i++) box(-X + i * wide + 0.3, -Y + 0.4, -X + (i + 1) * wide - 0.3, -Y + 1.6, 1.8, 2.2, C.white);
            break;
        }
        case 'coffee-table': box(-X, -Y, X, Y, 1.25, 1.4, C.wood); legs(1.25, C.darkWood); break;
        case 'dining-table': box(-X, -Y, X, Y, 2.35, 2.5, C.wood); legs(2.35, C.darkWood, 0.25); break;
        case 'desk':
            box(-X, -Y, X, Y, 2.3, 2.45, C.wood); legs(2.3, C.darkWood);
            box(-X, -Y + 0.2, -X + w * 0.28, Y - 0.05, 0.3, 2.3, C.darkWood);
            box(-0.9, -Y + 0.35, 0.9, -Y + 0.45, 2.8, 3.95, C.dark); // monitor
            box(-0.3, -Y + 0.3, 0.3, -Y + 0.7, 2.45, 2.5, C.dark); post(0, -Y + 0.5, 0.12, 2.45, 3, C.dark);
            box(-0.6, 0, 0.6, 0.4, 2.45, 2.5, C.dark);
            break;
        case 'dining-chair': box(-X, -Y, X, Y, 1.4, 1.55, C.wood); legs(1.4, C.darkWood, 0.14); box(-X, -Y, X, -Y + 0.14, 1.55, 3, C.wood); break;
        case 'office-chair':
            post(0, 0, Math.min(w, d) * 0.75, 0.1, 0.25, C.dark); post(0, 0, 0.2, 0.25, 1.5, C.dark);
            box(-X * 0.8, -Y * 0.6, X * 0.8, Y * 0.8, 1.5, 1.8, C.dark); box(-X * 0.75, -Y * 0.8, X * 0.75, -Y * 0.6, 1.9, 3.4, C.dark);
            break;
        case 'bookshelf': {
            box(-X, -Y, X, -Y + 0.06, 0, 6, C.darkWood);
            for (const x of [-X, X - 0.1]) box(x, -Y, x + 0.1, Y, 0, 6, C.wood);
            const books = [C.red, C.blue, C.ochre, C.linen, C.leaf];
            for (let s = 0; s <= 5; s++) {
                const z = Math.min(s * 1.18, 5.9);
                box(-X, -Y, X, Y, z, z + 0.1, C.wood);
                if (s === 5) continue;
                const count = Math.max(2, Math.floor(w * 1.6)), each = (w - 0.4) / count;
                for (let i = 0; i < count; i++) {
                    if ((i + s) % 4 === 3) continue;
                    box(-X + 0.2 + i * each, -Y + 0.1, -X + 0.2 + (i + 0.85) * each, Y - 0.15, z + 0.1, z + 0.72 + ((i * 7 + s * 3) % 3) * 0.1, books[(i + s * 2) % books.length]);
                }
            }
            break;
        }
        case 'tv-stand':
            cabinet(1.6, 1, 3, C.darkWood, C.wood);
            box(-X * 0.8, -0.06, X * 0.8, 0.06, 1.8, 1.8 + w * 0.45, C.dark); box(-0.5, -0.25, 0.5, 0.25, 1.6, 1.65, C.dark); post(0, 0, 0.15, 1.6, 1.9, C.dark);
            break;
        case 'nightstand': cabinet(1.9, 2, 1, C.darkWood, C.wood); break;
        case 'dresser': cabinet(3, 3, 2, C.darkWood, C.wood); break;
        case 'buffet': cabinet(2.9, 1, 3, C.darkWood, C.wood); break;
        case 'wardrobe': cabinet(6.6, 1, 2, C.darkWood, C.wood); break;
        case 'filing-cabinet': cabinet(4, 3, 1, 0x8b9197, C.steel); break;
        case 'fridge':
            box(-X, -Y, X, Y - 0.15, 0, 5.8, C.steel); box(-X, Y - 0.15, X, Y, 0.1, 2, C.white); box(-X, Y - 0.15, X, Y, 2.06, 5.8, C.white);
            break;
        case 'dishwasher': cabinet(2.85, 1, 1, C.steel, C.white); box(-X, -Y, X, Y, 2.85, 3, C.linen); break;
        case 'counter': cabinet(2.85, 1, Math.max(1, Math.round(w / 2)), C.linen, C.white); box(-X, -Y, X, Y, 2.85, 3, 0x9a958c); break;
        case 'stove':
            box(-X, -Y, X, Y - 0.08, 0, 2.95, C.steel); box(-X + 0.1, Y - 0.08, X - 0.1, Y, 0.5, 2.3, C.dark); box(-X, -Y, X, Y - 0.08, 2.95, 3, C.dark);
            for (const x of [-X / 2, X / 2]) for (const y of [-Y / 2, Y / 2.5]) post(x, y, Math.min(w, d) * 0.28, 3, 3.04, 0x6b6f75);
            box(-X, -Y, X, -Y + 0.15, 3, 3.5, C.steel);
            break;
        case 'sink-kitchen': cabinet(2.85, 1, 2, C.linen, C.white); box(-X, -Y, X, Y, 2.85, 3, 0x9a958c); basin(0, w * 0.7, d * 0.6, 3); break;
        case 'sink-bath': cabinet(2.6, 1, 2, C.linen, C.white); box(-X, -Y, X, Y, 2.6, 2.8, C.white); basin(0, w * 0.6, d * 0.55, 2.8); break;
        case 'toilet':
            box(-X * 0.9, -Y, X * 0.9, -Y + 0.65, 1.2, 2.6, C.white); box(-X * 0.5, -Y + 0.4, X * 0.5, Y * 0.5, 0, 1.2, C.white);
            parts.push({ x: 0, y: Y * 0.25, w: w * 0.92, d: d * 0.72, z0: 1.1, z1: 1.4, color: C.white, round: 'post' });
            break;
        case 'bathtub': {
            const rim = 0.25;
            box(-X, -Y, X, -Y + rim, 0, 1.8, C.white); box(-X, Y - rim, X, Y, 0, 1.8, C.white);
            box(-X, -Y + rim, -X + rim, Y - rim, 0, 1.8, C.white); box(X - rim, -Y + rim, X, Y - rim, 0, 1.8, C.white);
            box(-X + rim, -Y + rim, X - rim, Y - rim, 0, 0.5, 0xe3e8ea); post(0, -Y + rim / 2, 0.14, 1.8, 2.4, C.steel);
            break;
        }
        case 'shower':
            box(-X, -Y, X, Y, 0, 0.25, C.white); box(-X, Y - 0.05, X, Y, 0.25, 6.5, C.glass, { clear: true }); box(X - 0.05, -Y, X, Y - 0.05, 0.25, 6.5, C.glass, { clear: true });
            box(-X, -0.3, -X + 0.15, 0.3, 0.25, 6.6, C.steel); post(-X + 0.6, 0, 0.7, 6.4, 6.5, C.steel);
            break;
        case 'towel-holder': box(-X, -Y, X, -Y + 0.08, 3.9, 4.1, C.steel); box(-X + 0.15, -Y + 0.08, X - 0.15, -Y + 0.2, 2.4, 4.05, C.linen); break;
        case 'floor-mat': box(-X, -Y, X, Y, 0.01, 0.07, C.rug); break;
        case 'floor-plant':
            post(0, 0, Math.min(w, d) * 0.6, 0, 1.2, C.pot);
            parts.push({ x: 0, y: 0, w, d, z0: 1.2, z1: 4, color: C.leaf, round: 'ball' });
            break;
        case 'light-fixture':
            post(0, 0, Math.min(w, d) * 0.7, 0, 0.1, C.dark); post(0, 0, 0.1, 0.1, 4.6, C.dark); post(0, 0, Math.min(w, d), 4.4, 5.4, C.shade);
            break;
        case 'sectional': {
            const [across, down] = furnitureFootprint(typeId, w, d), arm = across.height, back = Math.min(0.75, arm * 0.28);
            box(-X, -Y, X, -Y + arm, 0.25, 1.1, C.fabric);
            box(-X, -Y + arm, -X + down.width, Y, 0.25, 1.1, C.fabric);
            box(-X, -Y, X, -Y + back, 1.1, 2.7, C.fabric);
            box(-X, -Y + back, -X + back, Y, 1.1, 2.7, C.fabric);
            box(X - 0.5, -Y + back, X, -Y + arm, 1.1, 1.95, C.fabric);
            box(-X + back, Y - 0.5, -X + down.width, Y, 1.1, 1.95, C.fabric);
            box(-X + back, -Y + back, -X + arm - 0.04, -Y + arm - 0.04, 1.1, 1.5, C.cushion);
            const seats = Math.max(1, Math.round((w - arm - 0.5) / 2.6)), wide = (w - arm - 0.5) / seats;
            for (let i = 0; i < seats; i++) box(-X + arm + i * wide, -Y + back, -X + arm + (i + 1) * wide - 0.04, -Y + arm, 1.1, 1.5, C.cushion);
            box(-X + back, -Y + arm, -X + down.width, Y - 0.54, 1.1, 1.5, C.cushion);
            break;
        }
        case 'ottoman': box(-X, -Y, X, Y, 0.3, 1.4, C.cushion); legs(0.3, C.darkWood, 0.15); break;
        case 'side-table': oval(0, 0, w, d, 1.75, 1.9, C.wood); post(0, 0, 0.2, 0, 1.75, C.darkWood); oval(0, 0, w * 0.6, d * 0.6, 0, 0.1, C.darkWood); break;
        case 'console-table': box(-X, -Y, X, Y, 2.3, 2.5, C.wood); box(-X + 0.2, -Y + 0.1, X - 0.2, Y - 0.1, 0.5, 0.6, C.wood); legs(2.3, C.darkWood, 0.18); break;
        case 'area-rug': box(-X, -Y, X, Y, 0.01, 0.05, C.rug); box(-X + 0.35, -Y + 0.35, X - 0.35, Y - 0.35, 0.05, 0.06, C.linen); break;
        case 'round-rug': oval(0, 0, w, d, 0.01, 0.05, C.rug); oval(0, 0, w - 0.7, d - 0.7, 0.05, 0.06, C.linen); break;
        case 'fireplace': {
            const open = w * 0.3;
            box(-X, -Y, -open, Y, 0, 4, C.brick); box(open, -Y, X, Y, 0, 4, C.brick);
            box(-open, -Y, open, Y, 2.6, 4, C.brick); box(-open, -Y, open, -Y + 0.2, 0, 2.6, C.dark);
            box(-X, -Y, X, Y, 4, 4.3, C.white); box(-open * 0.7, -0.1, open * 0.7, 0.2, 0.05, 0.4, C.darkWood);
            for (const [x, tall] of [[-0.4, 1], [0, 1.4], [0.35, 0.9]]) box(x * open - 0.12, -0.05, x * open + 0.12, 0.15, 0.4, tall, C.flame);
            break;
        }
        case 'piano': {
            const keys = Y - d * 0.36;
            box(-X, -Y, X, keys, 0, 4, C.dark); box(-X, keys, X, Y, 2, 2.3, C.dark);
            box(-X + 0.2, keys, X - 0.2, Y - 0.1, 2.3, 2.38, C.white);
            for (let i = 0; i < 14; i++) if (i % 7 !== 2 && i % 7 !== 6) box(-X + 0.2 + ((i + 0.8) * (w - 0.4)) / 14, keys, -X + 0.2 + ((i + 1.2) * (w - 0.4)) / 14, keys + d * 0.18, 2.38, 2.44, C.dark);
            for (const x of [-X, X - 0.2]) box(x, Y - 0.2, x + 0.2, Y, 0, 2, C.dark);
            break;
        }
        case 'pool-table':
            box(-X, -Y, X, Y, 2, 2.6, C.wood); box(-X + 0.35, -Y + 0.35, X - 0.35, Y - 0.35, 2.6, 2.64, C.felt); legs(2, C.darkWood, 0.45);
            for (const x of [-X + 0.35, 0, X - 0.35]) for (const y of [-Y + 0.3, Y - 0.3]) post(x, y, 0.35, 2.6, 2.66, C.dark);
            break;
        case 'bunk-bed':
            for (const z of [1, 4.6]) {
                box(-X, -Y, X, Y, z - 0.4, z, C.wood); box(-X + 0.15, -Y + 0.2, X - 0.15, Y - 0.15, z, z + 0.6, C.linen);
                box(-X + 0.12, -Y + d * 0.36, X - 0.12, Y - 0.12, z + 0.1, z + 0.7, C.duvet); box(-X + 0.4, -Y + 0.35, X - 0.4, -Y + 1.4, z + 0.6, z + 0.9, C.white);
            }
            for (const x of [-X, X - 0.2]) for (const y of [-Y, Y - 0.2]) box(x, y, x + 0.2, y + 0.2, 0, y < 0 ? 6 : 5.8, C.wood);
            box(-X, -Y, X, -Y + 0.12, 4.6, 5.9, C.wood); box(-X, -Y, -X + 0.1, Y, 5.3, 5.6, C.wood); box(X - 0.1, -Y, X, Y * 0.4, 5.3, 5.6, C.wood);
            for (let z = 0.8; z < 5.6; z += 0.9) box(X - 0.12, Y * 0.45, X, Y - 0.2, z, z + 0.12, C.darkWood);
            break;
        case 'crib': {
            box(-X, -Y, X, Y, 1, 1.15, C.white); box(-X + 0.12, -Y + 0.12, X - 0.12, Y - 0.12, 1.15, 1.6, C.linen);
            for (const y of [-Y, Y - 0.1]) box(-X, y, X, y + 0.1, 0, y < 0 ? 3.4 : 3, C.white);
            for (const x of [-X, X - 0.08]) {
                box(x, -Y, x + 0.08, Y, 2.8, 2.95, C.white);
                for (let y = -Y + 0.35; y < Y - 0.2; y += 0.35) box(x, y, x + 0.08, y + 0.08, 1, 2.8, C.white);
            }
            break;
        }
        case 'vanity':
            box(-X, -Y, X, Y, 2.3, 2.45, C.white);
            for (const [a, b] of [[-X, -X + w * 0.3], [X - w * 0.3, X]]) box(a, -Y, b, Y - 0.05, 0.2, 2.3, C.linen);
            box(-w * 0.27, -Y, w * 0.27, -Y + 0.1, 2.6, 5, C.brass); box(-w * 0.24, -Y + 0.1, w * 0.24, -Y + 0.13, 2.7, 4.9, C.mirror);
            break;
        case 'bench': box(-X, -Y, X, Y, 1.1, 1.5, C.cushion); legs(1.1, C.darkWood); break;
        case 'floor-mirror': box(-X, -Y, X, 0, 0, 5.8, C.darkWood); box(-X + 0.15, 0, X - 0.15, Math.min(0.03, Y), 0.2, 5.6, C.mirror); break;
        case 'round-table': oval(0, 0, w, d, 2.35, 2.5, C.wood); post(0, 0, 0.4, 0.1, 2.35, C.darkWood); oval(0, 0, w * 0.5, d * 0.5, 0, 0.1, C.darkWood); break;
        case 'dining-set': {
            const tx = w * 0.4, ty = d * 0.27;
            box(-tx, -ty, tx, ty, 2.35, 2.5, C.wood);
            for (const x of [-tx + 0.2, tx - 0.2]) for (const y of [-ty + 0.2, ty - 0.2]) box(x - 0.12, y - 0.12, x + 0.12, y + 0.12, 0, 2.35, C.darkWood);
            for (const x of [-w * 0.26, 0, w * 0.26]) for (const side of [-1, 1]) chair(x, side * d * 0.385, side);
            break;
        }
        case 'bar-stool': oval(0, 0, w, d, 2.35, 2.6, C.darkWood); post(0, 0, 0.16, 0.1, 2.35, C.steel); oval(0, 0, w * 0.8, d * 0.8, 0, 0.1, C.steel); break;
        case 'china-cabinet':
            cabinet(2.8, 1, 2, C.darkWood, C.wood);
            box(-X, -Y, X, -Y + 0.08, 2.8, 6.6, C.darkWood); box(-X, -Y, X, Y - 0.1, 6.5, 6.7, C.wood);
            for (const x of [-X, X - 0.12]) box(x, -Y, x + 0.12, Y - 0.1, 2.8, 6.5, C.wood);
            for (const z of [4, 5.2]) {
                box(-X + 0.12, -Y + 0.08, X - 0.12, Y - 0.2, z, z + 0.06, C.wood);
                for (const x of [-0.5, 0, 0.5]) post(x * X, -Y * 0.2, Math.min(0.5, d * 0.35), z + 0.06, z + 0.4, C.white);
            }
            box(-X + 0.12, Y - 0.14, X - 0.12, Y - 0.1, 2.9, 6.5, C.glass, { clear: true });
            break;
        case 'kitchen-island': box(-X + 0.1, -Y + 0.1, X - 0.1, Y - d * 0.25, 0, 2.85, C.linen); box(-X, -Y, X, Y, 2.85, 3.05, C.white); break;
        case 'wall-oven':
            box(-X, -Y, X, Y - 0.08, 0, 7, C.white);
            for (const [a, b] of [[2.2, 4], [4.2, 5.4]]) { box(-X + 0.12, Y - 0.08, X - 0.12, Y, a, b, C.dark); box(-X + 0.3, Y - 0.03, X - 0.3, Y, b - 0.25, b - 0.15, C.steel); }
            break;
        case 'pantry': cabinet(7, 1, 2, C.linen, C.white); break;
        case 'washer': case 'dryer':
            box(-X, -Y, X, Y - 0.08, 0, 3.1, C.white); box(-X, Y - 0.08, X, Y, 2.6, 3.1, C.steel);
            box(-w * 0.32, Y - 0.08, w * 0.32, Y, 0.6, 2.3, typeId === 'washer' ? C.dark : C.steel); box(-w * 0.24, Y - 0.04, w * 0.24, Y, 0.85, 2.05, C.glass);
            break;
        case 'double-vanity':
            cabinet(2.6, 1, 4, C.linen, C.white); box(-X, -Y, X, Y, 2.6, 2.8, C.white);
            for (const x of [-w * 0.24, w * 0.24]) basin(x, w * 0.3, d * 0.55, 2.8);
            break;
        case 'freestanding-tub':
            oval(0, 0, w, d, 0, 1.9, C.white); oval(0, 0, w - 0.4, d - 0.4, 1.9, 1.92, C.glass); post(0, -Y + 0.5, 0.12, 1.9, 2.8, C.steel);
            break;
        case 'walk-in-shower':
            box(-X, -Y, X, Y, 0, 0.12, 0xb9bec2); box(-X, Y - 0.05, X * 0.3, Y, 0.12, 6.6, C.glass, { clear: true });
            box(-X + 0.6, -Y, -X + 0.75, -Y + 0.1, 3, 6.8, C.steel); post(-X + 0.68, -Y + 0.45, 0.7, 6.7, 6.8, C.steel);
            break;
        case 'bidet': box(-X * 0.8, -Y, X * 0.8, 0, 0, 1.1, C.white); oval(0, Y * 0.1, w * 0.9, d * 0.8, 0.9, 1.3, C.white); post(0, -Y + 0.25, 0.12, 1.1, 1.7, C.steel); break;
        case 'floor-lamp': oval(0, 0, w * 0.7, d * 0.7, 0, 0.1, C.brass); post(0, 0, 0.1, 0.1, 4.7, C.brass); oval(0, 0, w, d, 4.6, 5.6, C.shade); break;
        case 'chandelier':
            post(0, 0, 0.08, 6.4, 8.4, C.brass); post(0, 0, 0.5, 6.1, 6.5, C.brass);
            box(-X * 0.8, -0.05, X * 0.8, 0.05, 6.2, 6.3, C.brass); box(-0.05, -Y * 0.8, 0.05, Y * 0.8, 6.2, 6.3, C.brass);
            for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) post(x * X * 0.78, y * Y * 0.78, Math.min(w, d) * 0.18, 6.3, 6.8, C.shade);
            break;
        case 'ceiling-fan':
            post(0, 0, 0.12, 7.6, 8.4, C.steel); post(0, 0, Math.min(w, d) * 0.18, 7.2, 7.6, C.steel);
            box(-X, -d * 0.07, X, d * 0.07, 7.4, 7.46, C.wood); box(-w * 0.07, -Y, w * 0.07, Y, 7.4, 7.46, C.wood);
            break;
        case 'corner-desk': {
            const [across, down] = furnitureFootprint(typeId, w, d);
            for (const r of [across, down]) box(r.x - r.width / 2, r.y - r.height / 2, r.x + r.width / 2, r.y + r.height / 2, 2.3, 2.45, C.wood);
            for (const [x, y] of [[-X, -Y], [X - 0.2, -Y], [X - 0.2, -Y + across.height - 0.2], [-X, Y - 0.2], [-X + down.width - 0.2, Y - 0.2]]) box(x, y, x + 0.2, y + 0.2, 0, 2.3, C.darkWood);
            box(-X + 0.3, -Y + 0.25, -X + Math.min(2, w * 0.4), -Y + 0.35, 2.8, 3.95, C.dark); box(-X + 0.6, -Y + 0.2, -X + Math.min(1.5, w * 0.35), -Y + 0.5, 2.45, 2.8, C.dark);
            break;
        }
        case 'conference-table': {
            const end = Math.min(w * 0.4, d);
            box(-X + end / 2, -Y, X - end / 2, Y, 2.35, 2.5, C.wood);
            for (const s of [-1, 1]) { oval(s * (X - end / 2), 0, end, d, 2.35, 2.5, C.wood); box(s * X * 0.5 - 0.3, -Y * 0.6, s * X * 0.5 + 0.3, Y * 0.6, 0, 2.35, C.darkWood); }
            break;
        }
        default: box(-X, -Y, X, Y, 0, 2.5, 0xa7adb8);
    }
    return parts;
}
