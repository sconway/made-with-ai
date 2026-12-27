// Furniture for the live 3D view: each piece as a few simple solids, sized to
// the item on the plan. Feet; x runs right and y toward the front, from the
// middle of the piece, as it's drawn on the plan (backs at the top).

const C = {
    fabric: 0x8f9aab, cushion: 0xa9b2c0, wood: 0xa67c52, darkWood: 0x7a5a3e, linen: 0xf3efe8, duvet: 0xb9c4cf,
    white: 0xf4f4f2, steel: 0xc3c8cd, dark: 0x3a3d42, glass: 0xcfe3ea, leaf: 0x5f8a55, pot: 0xb5654a, shade: 0xf6e7c4, rug: 0xc7b299,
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
        case 'armchair': {
            const arm = Math.min(0.55, w * 0.18), back = Math.min(0.75, d * 0.28), seats = w > 4 ? 2 : 1;
            box(-X, -Y, X, Y, 0.25, 1.1, C.fabric);
            box(-X, -Y, X, -Y + back, 1.1, 2.7, C.fabric);
            for (const s of [-1, 1]) box(Math.min(s * X, s * (X - arm)), -Y + back, Math.max(s * X, s * (X - arm)), Y, 1.1, 1.95, C.fabric);
            const wide = (w - arm * 2) / seats;
            for (let i = 0; i < seats; i++) box(-X + arm + i * wide + 0.04, -Y + back, -X + arm + (i + 1) * wide - 0.04, Y, 1.1, 1.5, C.cushion);
            break;
        }
        case 'queen-bed': case 'king-bed': case 'twin-bed': {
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
        default: box(-X, -Y, X, Y, 0, 2.5, 0xa7adb8);
    }
    return parts;
}
