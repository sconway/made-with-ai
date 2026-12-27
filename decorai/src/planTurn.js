// A whole plan flipped left to right, or turned a quarter clockwise: every
// floor about the same line or point, so they stay over each other.
import { furnitureFootprint, planIn3D, savedFloors } from './planGeometry.js';

const FOOT = 50; // a saved plan's units to a foot

/** A piece of furniture in a mirror, at the same place: its middle stays put. */
export function mirroredPiece(piece) {
    const { width, height, x, y } = piece, turn = piece.rotation || 0, tidy = (degrees) => ((degrees % 360) + 360) % 360;
    // An L-shaped piece has its corner at the left. With it at the right, it's the same piece a quarter turn on
    if (furnitureFootprint(piece.typeId, width, height, FOOT).length > 1) {
        return { ...piece, width: height, height: width, x: x + (width - height) / 2, y: y + (height - width) / 2, rotation: tidy(90 - turn) };
    }
    // Stairs go up along their longer side; the rest are the same on their left and right
    return { ...piece, rotation: tidy(piece.typeId === 'stairs' && width >= height ? 180 - turn : -turn) };
}

const keyOf = (p) => `room-${Math.round(p.x)}-${Math.round(p.y)}`;
const placeOf = (key) => { const [, x, y] = key.match(/^room-(-?\d+)-(-?\d+)$/) || []; return x === undefined ? null : { x: +x, y: +y }; };

/**
 * @param {object} state a plan as it's saved
 * @param {'flip' | 'turn'} how
 * @param {(image: object) => object} redraw what's new about a traced image: its picture, flipped or turned, and an id of its own
 * @returns {object} the plan flipped or turned; `state` is left as it was
 */
export function turnPlan(state, how, redraw = () => ({})) {
    const flip = how === 'flip', plans = [state, ...(state.floors || []).map((f) => f.plan).filter(Boolean)];
    const middleOf = (i) => ({ x: i.x + i.width / 2, y: i.y + i.height / 2 });
    const corners = plans.flatMap((p) => p.corners), curves = plans.flatMap((p) => p.walls.map((w) => w.control).filter(Boolean));
    const loose = () => plans.flatMap((p) => [...(p.freeformOpenings || []).flatMap((o) => [o.start, o.end]), ...(p.furniture || []).map(middleOf), ...(p.labels || []), ...(p.referenceImages || []).map(middleOf)]);
    const spots = corners.length ? [...corners, ...curves] : loose(), xs = spots.map((p) => p.x), ys = spots.map((p) => p.y);
    if (!spots.length) return state;
    const across = Math.min(...xs) + Math.max(...xs), down = Math.min(...ys) + Math.max(...ys);
    // Turned about the corner nearest the middle: what was on the grid stays on it, and four turns come back to the start
    const far = (p) => Math.hypot(p.x - across / 2, p.y - down / 2), about = (corners.length ? corners : spots).reduce((best, p) => (far(p) < far(best) - 1e-6 ? p : best));
    const to = flip ? (p) => ({ x: across - p.x, y: p.y }) : (p) => ({ x: about.x - (p.y - about.y), y: about.y + (p.x - about.x) });
    const moved = (p) => ({ ...p, ...to(p) });
    const door = (o) => (flip && o.type === 'door' ? { ...o, swingInvert: !o.swingInvert } : { ...o }); // its wall still goes from the same end to the other, with its sides changed over
    const placed = (item, middle, turned) => ({ ...item, ...(turned ? { width: item.height, height: item.width } : {}), x: middle.x - (turned ? item.height : item.width) / 2, y: middle.y - (turned ? item.width : item.height) / 2 });

    const turnFloor = (plan) => {
        const out = {
            ...plan,
            corners: plan.corners.map(moved),
            walls: plan.walls.map((w) => ({ ...w, ...(w.control ? { control: to(w.control) } : {}), openings: (w.openings || []).map(door) })),
            furniture: (plan.furniture || []).map((f) => { const piece = flip ? mirroredPiece(f) : { ...f, rotation: ((f.rotation || 0) + 90) % 360 }; return placed(piece, to(middleOf(f))); }),
            labels: (plan.labels || []).map(moved),
            freeformOpenings: (plan.freeformOpenings || []).map((o) => ({ ...door(o), start: to(o.start), end: to(o.end) })),
            referenceImages: (plan.referenceImages || []).map((i) => {
                const { snapData: _spots, ...image } = placed(i, to(middleOf(i)), !flip);
                return { ...image, ...(flip ? {} : { baseWidth: i.baseHeight, baseHeight: i.baseWidth, originalWidth: i.originalHeight, originalHeight: i.originalWidth }), ...redraw(i) };
            }),
        };
        if (plan.importedElementsHTML?.length) {
            const o = to({ x: 0, y: 0 }), by = flip ? `matrix(-1 0 0 1 ${o.x} ${o.y})` : `matrix(0 1 -1 0 ${o.x} ${o.y})`;
            out.importedElementsHTML = plan.importedElementsHTML.map((e) => ({ ...e, html: e.html.replace(/^<[\w:-]+(?:\s+[^\s=>]+="[^"]*")*/, (tag) => (/\stransform="/.test(tag) ? tag.replace(/(\stransform=")/, `$1${by} `) : `${tag} transform="${by}"`)) }));
        }
        // Names and finishes go by the middle of a room, which rounding can put a hair away from where it's worked out here
        const keys = [...new Set([...Object.keys(plan.roomNames || {}), ...Object.keys(plan.roomFinishes || {})])];
        if (keys.length) {
            const rooms = planIn3D(savedFloors({ ...out, floors: undefined })[0], { perFoot: FOOT, unit: 'ft', thickness: 20 }).rooms.map((r) => ({ key: r.key, at: placeOf(r.key) })).filter((r) => r.at);
            const now = new Map(keys.map((key) => {
                const at = placeOf(key), there = at && to(at), room = there && rooms.find((r) => Math.abs(r.at.x - there.x) <= 1.5 && Math.abs(r.at.y - there.y) <= 1.5);
                return [key, room ? room.key : there ? keyOf(there) : key];
            }));
            for (const kind of ['roomNames', 'roomFinishes']) if (plan[kind]) out[kind] = Object.fromEntries(Object.entries(plan[kind]).map(([key, value]) => [now.get(key), value]));
        }
        return out;
    };
    const out = turnFloor(state);
    if (state.floors) out.floors = state.floors.map((f) => (f.plan ? { ...f, plan: turnFloor(f.plan) } : { ...f }));
    return out;
}
