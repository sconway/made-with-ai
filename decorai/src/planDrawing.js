// A saved plan drawn flat, to look at and not to edit: on the page behind a share
// link and in the comparison. The plan can be someone else's, so all of it goes on
// the page as text and numbers, never as markup. Styles are in planDrawing.css.
import { doorKind, doorShape, formatArea, formatLength, interiorPoint, isRug, planIn3D, savedFloors, wallPoints } from './planGeometry.js';
import { describeRoom, inferRoomName } from './room3d/scene.js';

/** A saved plan's units to a foot. */
export const FOOT = 50;
const USUAL_WALL = 4.5 / 12 * FOOT;

/** A saved plan as { unit, floors }, lowest first: { id, name, main, walls, …, in3D, names }. */
export function readPlan(state) {
    const unit = state.unit === 'm' ? 'm' : 'ft', thickness = state.wallThickness > 0 ? state.wallThickness : USUAL_WALL;
    return {
        unit,
        floors: savedFloors(state).map((floor) => {
            const in3D = planIn3D(floor, { perFoot: FOOT, unit, thickness });
            return { ...floor, thickness, in3D, names: new Map(in3D.rooms.map((r) => [r.key, r.name || inferRoomName(in3D, r)])) };
        }),
    };
}

export const make = (parent, tag, attributes = {}, text) => {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, value);
    if (text !== undefined) el.textContent = text;
    return parent.appendChild(el);
};

function drawOpening(layer, o, from, to, at, width, thickness) {
    const turn = Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI;
    const g = make(layer, 'g', { transform: `translate(${from.x + (to.x - from.x) * at} ${from.y + (to.y - from.y) * at}) rotate(${turn})` });
    const box = { x: -width / 2, y: -thickness / 2 - 1, width, height: thickness + 2 };
    make(g, 'rect', { ...box, class: o.type === 'window' ? 'p-window' : 'p-gap', ...(o.type === 'garage' || (o.type === 'door' && doorKind(o) === 'open') ? { 'stroke-dasharray': '6 4' } : {}) });
    if (o.type === 'window') make(g, 'line', { x1: -width / 2, x2: width / 2, y1: 0, y2: 0, class: 'p-gap' });
    if (o.type !== 'door') return;
    const shape = doorShape(o, width, thickness, FOOT), side = o.swingInvert ? make(g, 'g', { transform: 'scale(1 -1)' }) : g;
    if (shape.arc) make(side, 'path', { d: shape.arc, class: 'p-arc' });
    for (const [[x1, y1], [x2, y2]] of shape.lines) make(side, 'line', { x1, y1, x2, y2, class: 'p-door' });
}

function drawPiece(layer, f) {
    const g = make(layer, 'g', { transform: `translate(${f.x} ${f.y}) rotate(${f.rotation} ${f.width / 2} ${f.height / 2})` });
    const plain = () => make(g, 'rect', { width: f.width, height: f.height, class: 'p-piece' });
    if (f.typeId === 'stairs') {
        plain();
        const along = f.width >= f.height, long = along ? f.width : f.height, steps = Math.max(2, Math.floor(long / (FOOT * 11 / 12)));
        for (let i = 1; i < steps; i++) make(g, 'line', { class: 'p-piece', ...(along ? { x1: long * i / steps, x2: long * i / steps, y1: 0, y2: f.height } : { y1: long * i / steps, y2: long * i / steps, x1: 0, x2: f.width }) });
        return;
    }
    const picture = make(g, 'image', { href: `/furniture/${encodeURIComponent(f.typeId)}.svg`, width: f.width, height: f.height, preserveAspectRatio: 'none' });
    picture.addEventListener('error', () => { picture.remove(); plain(); }, { once: true });
}

/** Lines of text around a point, 14 high; fitWords makes that 14 pixels on the screen. */
function words(layer, at, lines, room = Infinity) {
    const g = make(layer, 'g', { class: 'p-words' });
    Object.assign(g.dataset, { x: at.x, y: at.y, room });
    lines.forEach(([text, kind], i) => make(g, 'text', { y: (i - (lines.length - 1) / 2) * 17 + 5, 'font-size': 14, class: kind }, text));
}

/** The text at a size that can be read on this screen, but no wider than its room unless that's under 9 pixels. */
export function fitWords(svg) {
    const perPixel = 1 / (svg.getScreenCTM()?.a || 0);
    if (!Number.isFinite(perPixel)) return;
    for (const g of svg.querySelectorAll('.p-words')) {
        const fits = g.dataset.room * 0.9 / g.getBBox().width;
        g.setAttribute('transform', `translate(${g.dataset.x} ${g.dataset.y}) scale(${Math.max(perPixel * 9 / 14, Math.min(perPixel, fits))})`);
    }
}

/** A floor from readPlan as an SVG. `onRoom(key)` is called when a room is clicked. Put fitWords to it once it's on the page. */
export function drawFloor(floor, unit, onRoom) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'p-drawing');
    svg.setAttribute('role', 'img');
    const { walls, thickness, in3D } = floor, thick = (w) => (w.thickness > 0 ? w.thickness : thickness);
    const spots = [
        ...walls.flatMap(wallPoints), ...floor.freeformOpenings.flatMap((o) => [o.start, o.end]), ...floor.labels,
        ...floor.furniture.flatMap((f) => { const r = Math.hypot(f.width, f.height) / 2, x = f.x + f.width / 2, y = f.y + f.height / 2; return [{ x: x - r, y: y - r }, { x: x + r, y: y + r }]; }),
    ];
    if (!spots.length) return svg;
    const [left, top, right, bottom] = [Math.min(...spots.map((p) => p.x)), Math.min(...spots.map((p) => p.y)), Math.max(...spots.map((p) => p.x)), Math.max(...spots.map((p) => p.y))];
    const margin = FOOT * 1.2;
    svg.setAttribute('viewBox', [left - margin, top - margin, right - left + margin * 2, bottom - top + margin * 2].map((v) => Math.round(v)).join(' '));

    for (const room of in3D.rooms) {
        const area = make(svg, 'polygon', { class: 'p-room', points: room.points.map((p) => `${p.x * FOOT},${p.y * FOOT}`).join(' ') });
        if (onRoom) area.addEventListener('click', () => onRoom(room.key));
    }
    const pieces = make(svg, 'g');
    for (const f of [...floor.furniture].sort((a, b) => isRug(b.typeId) - isRug(a.typeId))) drawPiece(pieces, f);
    for (const w of walls) make(svg, 'path', { class: 'p-wall', 'stroke-width': thick(w), d: wallPoints(w).map((p, i) => `${i ? 'L' : 'M'}${p.x} ${p.y}`).join('') });
    for (const w of walls) for (const o of w.openings) drawOpening(svg, o, w.start, w.end, o.position, o.width, thick(w));
    for (const o of floor.freeformOpenings) drawOpening(svg, o, o.start, o.end, 0.5, Math.hypot(o.end.x - o.start.x, o.end.y - o.start.y), thickness);
    for (const room of in3D.rooms) {
        const { widthFt, depthFt, areaFt } = describeRoom(in3D, room), at = interiorPoint(room.points), name = floor.names.get(room.key);
        const lines = [...(name ? [[name, 'p-name']] : []), [`${formatLength(widthFt, unit)} × ${formatLength(depthFt, unit)}`, 'p-text'], [formatArea(areaFt, unit), 'p-text']];
        words(svg, { x: at.x * FOOT, y: at.y * FOOT }, lines, widthFt * FOOT);
    }
    const taken = new Set(floor.names.values());
    for (const l of floor.labels) if (!taken.has(l.text)) words(svg, l, [[l.text, 'p-name']]);
    svg.setAttribute('aria-label', `${floor.name}: ${in3D.rooms.map((r) => `${floor.names.get(r.key) || 'room'}, ${formatArea(describeRoom(in3D, r).areaFt, unit)}`).join('; ') || 'no rooms'}`);
    return svg;
}
