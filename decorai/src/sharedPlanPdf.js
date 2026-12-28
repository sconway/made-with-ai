// The PDF of a shared plan, from the page behind its link: the same sheets the
// editor makes (planPdf.js), from the plan as planDrawing.js draws it.
import { FOOT, drawBuilding, drawPieces, make, surroundings } from './planDrawing.js';
import { signedArea } from './planGeometry.js';
import { planPdf, shapesOf } from './planPdf.js';

/** The furniture's own drawings, by type. One that can't be had is left out, and drawn as a box. */
async function loadOutlines(floors) {
    const types = new Set(floors.flatMap((f) => f.furniture.map((piece) => piece.typeId))), outlines = new Map();
    types.delete('stairs'); // drawn step by step
    await Promise.all([...types].map(async (type) => {
        try {
            const res = await fetch(`/furniture/${encodeURIComponent(type)}.svg`);
            const svg = res.ok && new DOMParser().parseFromString(await res.text(), 'image/svg+xml').documentElement;
            if (svg?.localName === 'svg') outlines.set(type, svg);
        } catch { /* a box, then */ }
    }));
    return outlines;
}

const SEEN = ['fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-dasharray'];

/** One floor as planPdf wants it. */
function onPaper(floor, outlines) {
    const holder = make(document.body, 'svg');
    holder.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;visibility:hidden';
    try {
        const [building, contents] = [make(holder, 'g'), make(holder, 'g')];
        drawBuilding(building, floor);
        drawPieces(contents, floor, outlines);
        // The page's stylesheet says how these look; on paper they have to say it themselves
        for (const el of holder.querySelectorAll('[class^="p-"]')) {
            const look = getComputedStyle(el);
            for (const name of SEEN) el.setAttribute(name, look.getPropertyValue(name));
        }
        holder.style.visibility = ''; // or nothing in it counts as shown
        const { rooms, doors, pieces } = surroundings(floor);
        return {
            name: floor.name, ceiling: floor.in3D.ceiling, labels: floor.labels, doors, things: pieces,
            shapes: [...shapesOf(building), ...shapesOf(contents).map((s) => ({ ...s, fine: true }))],
            walls: floor.walls.map((w) => ({ ...w, thickness: w.thickness > 0 ? w.thickness : floor.thickness })),
            freeOpenings: floor.freeformOpenings.map((o) => ({ ...o, thickness: floor.thickness })),
            rooms: [...rooms].map(([room, { points }]) => ({ key: room.key, name: floor.names.get(room.key) || '', points, areaPx: Math.abs(signedArea(points)) })),
        };
    } finally {
        holder.remove();
    }
}

/**
 * Every floor to scale, a page each, and a list of the doors and windows.
 * @param {{ name: string, unit: 'ft'|'m', floors: Array }} plan `floors` from readPlan
 * @returns {Promise<Uint8Array | null>} null if there's nothing drawn
 */
export async function sharedPlanPdf({ name, unit, floors }) {
    const outlines = await loadOutlines(floors);
    return planPdf({
        title: name, floors: floors.map((f) => onPaper(f, outlines)), perFoot: FOOT, unit, paper: unit === 'm' ? 'a4' : 'letter', sizes: true,
        date: new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }),
    })?.pdf || null;
}
