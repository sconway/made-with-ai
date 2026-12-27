// What a room's floor and walls are made of: { floor?: id, wall?: id or '#rrggbb' }.
// Without one, the 3D view uses its plain colors and a render follows its style.

const wood = (color, grain) => ({ color, wide: 8, deep: 4, paint: planks(color, grain) });
const tile = (color, size, options) => ({ color, wide: size * 4, deep: size * 4, paint: tiles(color, size, options) });
const plain = (color, rough) => ({ color, wide: 4, deep: 4, paint: speckle(color, rough) });

export const FLOORS = [
    { id: 'light-oak', name: 'Light oak', brief: 'light natural oak planks', ...wood('#d9bd92', 0.05) },
    { id: 'oak', name: 'Honey oak', brief: 'warm honey-colored oak planks', ...wood('#b98650', 0.07) },
    { id: 'walnut', name: 'Walnut', brief: 'dark walnut planks', ...wood('#6b4a34', 0.1) },
    { id: 'gray-wood', name: 'Gray wood', brief: 'weathered gray wood planks', ...wood('#a39c92', 0.06) },
    { id: 'white-tile', name: 'White tile', brief: 'square white ceramic tiles with light gray grout', ...tile('#eeeeea', 1, { grout: '#b9b8b2' }) },
    { id: 'checker', name: 'Black and white', brief: 'black and white checkerboard tiles', ...tile('#f0efea', 1, { grout: '#8c8a85', other: '#2f2f30' }) },
    { id: 'terracotta', name: 'Terracotta', brief: 'square terracotta tiles', ...tile('#bf6f4a', 1, { grout: '#d8b79f', vary: 0.09 }) },
    { id: 'slate', name: 'Slate', brief: 'large dark slate tiles', ...tile('#5b6166', 2, { grout: '#3f4447', vary: 0.09 }) },
    { id: 'marble', name: 'Marble', brief: 'large polished white marble tiles with soft gray veins', ...tile('#ecebe8', 2, { grout: '#cfcdc8', veins: true }) },
    { id: 'concrete', name: 'Concrete', brief: 'smooth polished concrete', ...plain('#a9a8a4', 0.03) },
    { id: 'beige-carpet', name: 'Beige carpet', brief: 'soft beige wall-to-wall carpet', ...plain('#cfc0a8', 0.09) },
    { id: 'gray-carpet', name: 'Gray carpet', brief: 'soft gray wall-to-wall carpet', ...plain('#94979c', 0.09) },
];

export const WALLS = [
    { id: 'white', name: 'White', color: '#f6f5f1' },
    { id: 'cream', name: 'Cream', color: '#efe3c8' },
    { id: 'greige', name: 'Greige', color: '#cdc3b4' },
    { id: 'light-gray', name: 'Light gray', color: '#c9ccce' },
    { id: 'sage', name: 'Sage', color: '#a3b18f' },
    { id: 'forest', name: 'Forest green', color: '#3f5a48' },
    { id: 'sky', name: 'Pale blue', color: '#b4cbd9' },
    { id: 'navy', name: 'Navy', color: '#2f415c' },
    { id: 'blush', name: 'Blush', color: '#e2bfb3' },
    { id: 'clay', name: 'Clay', color: '#b9714f' },
    { id: 'mustard', name: 'Mustard', color: '#d0a243' },
    { id: 'charcoal', name: 'Charcoal', color: '#45484c' },
];

const HEX = /^#[0-9a-f]{6}$/i;

/** The floor picked for a room, or null. One this version doesn't know counts as none. */
export const floorOf = (finish) => FLOORS.find((f) => f.id === finish?.floor) || null;

/** The paint picked for a room as { name, color }, or null. */
export function paintOf(finish) {
    if (HEX.test(finish?.wall)) return { name: finish.wall.toUpperCase(), color: finish.wall, custom: true };
    return WALLS.find((w) => w.id === finish?.wall) || null;
}

/** For people: "Walnut floor, sage walls". Empty if nothing was picked. */
export function finishLabel(finish) {
    const floor = floorOf(finish), wall = paintOf(finish);
    const text = [floor && `${floor.name} floor`, wall && `${wall.custom ? wall.name : wall.name.toLowerCase()} walls`].filter(Boolean).join(', ');
    return text.charAt(0).toUpperCase() + text.slice(1);
}

/** For the image model: what must be in the photo whatever the style says. Empty if nothing was picked. */
export function finishBrief(finish) {
    const floor = floorOf(finish), wall = paintOf(finish);
    return [
        floor && `the floor is ${floor.brief}`,
        wall && `the walls are painted ${wall.custom ? `the exact color ${wall.color}` : `${wall.name.toLowerCase()} (${wall.color})`}`,
    ].filter(Boolean).join(' and ');
}

// ── Floor pictures ─────────────────────────────────────────────────────────
// Drawn here rather than downloaded. Each repeats without a seam every `wide` × `deep` feet.

/** The same numbers every time, so a floor doesn't shimmer when it's drawn again. */
function dice(seed) {
    let n = seed;
    return () => {
        n = (n * 16807) % 2147483647;
        return n / 2147483647;
    };
}

/** A color made lighter (up to 1) or darker (down to -1). */
function shade(hex, by) {
    const to = by < 0 ? 0 : 255, amount = Math.min(1, Math.abs(by));
    return `rgb(${[1, 3, 5].map((i) => { const c = parseInt(hex.slice(i, i + 2), 16); return Math.round(c + (to - c) * amount); }).join(',')})`;
}

function planks(color, grain) {
    return (ctx, px) => {
        const roll = dice(7), row = 0.5;
        for (let r = 0; r < 8; r++) {
            const joint = roll() * 8;
            // Two planks to a row, the second running over the edge and back in
            for (const [start, long, tone] of [[joint, 4.6, roll()], [joint + 4.6, 3.4, roll()]]) for (const x of [start, start - 8]) {
                ctx.fillStyle = shade(color, (tone - 0.5) * grain * 3);
                ctx.fillRect(x * px, r * row * px, long * px, row * px);
                ctx.fillStyle = shade(color, -0.35);
                ctx.fillRect(x * px, r * row * px, Math.max(1, px * 0.02), row * px);
            }
            for (let i = 0; i < 7; i++) {
                ctx.fillStyle = shade(color, -grain * (1 + roll()));
                ctx.globalAlpha = 0.35;
                ctx.fillRect(0, (r + roll()) * row * px, 8 * px, Math.max(0.5, px * 0.008));
                ctx.globalAlpha = 1;
            }
            ctx.fillStyle = shade(color, -0.35);
            ctx.fillRect(0, r * row * px, 8 * px, Math.max(1, px * 0.02));
        }
    };
}

function tiles(color, size, { grout, other, vary = 0.02, veins }) {
    return (ctx, px) => {
        const roll = dice(11), gap = Math.max(1, px * 0.03);
        ctx.fillStyle = grout;
        ctx.fillRect(0, 0, size * 4 * px, size * 4 * px);
        for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) {
            const x = c * size * px + gap / 2, y = r * size * px + gap / 2, side = size * px - gap;
            ctx.fillStyle = shade(other && (r + c) % 2 ? other : color, (roll() - 0.5) * 2 * vary);
            ctx.fillRect(x, y, side, side);
            if (!veins) continue;
            ctx.save();
            ctx.beginPath();
            ctx.rect(x, y, side, side);
            ctx.clip();
            ctx.strokeStyle = '#a9aaad';
            for (let v = 0; v < 3; v++) {
                ctx.globalAlpha = 0.25 + roll() * 0.3;
                ctx.lineWidth = px * (0.01 + roll() * 0.03);
                ctx.beginPath();
                ctx.moveTo(x + roll() * side, y);
                ctx.bezierCurveTo(x + roll() * side, y + side * 0.3, x + roll() * side, y + side * 0.7, x + roll() * side, y + side);
                ctx.stroke();
            }
            ctx.restore();
        }
    };
}

function speckle(color, rough) {
    return (ctx, px) => {
        const roll = dice(23), dot = Math.max(1, px / 24);
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 4 * px, 4 * px);
        for (let i = 0; i < 6000; i++) {
            ctx.fillStyle = shade(color, (roll() - 0.5) * 2 * rough);
            ctx.fillRect(Math.floor(roll() * 4 * px), Math.floor(roll() * 4 * px), dot, dot);
        }
    };
}

/** One repeat of a floor, at `px` pixels per foot. */
export function floorPicture(floor, px) {
    const canvas = document.createElement('canvas');
    canvas.width = floor.wide * px;
    canvas.height = floor.deep * px;
    floor.paint(canvas.getContext('2d'), px);
    return canvas;
}
