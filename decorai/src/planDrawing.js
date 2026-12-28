// A saved plan drawn flat, to look at and not to edit: on the page behind a share
// link and in the comparison. The plan can be someone else's, so all of it goes on
// the page as text and numbers, never as markup. Styles are in planDrawing.css.
import {
    buildingSize, doorBoxes, doorKind, doorShape, formatArea, formatLength, furnitureBox, interiorPoint, isRug, openingOn, overallLines, planIn3D, roomTextSpot, savedFloors, stairsShape, wallEdges, wallPoints,
} from './planGeometry.js';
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

/** `outlines` has the furniture's drawings by type, for paper; without them they're pictures. */
function drawPiece(layer, f, outlines) {
    const g = make(layer, 'g', { transform: `translate(${f.x} ${f.y}) rotate(${f.rotation} ${f.width / 2} ${f.height / 2})` });
    const plain = () => make(g, 'rect', { width: f.width, height: f.height, class: 'p-piece' });
    if (f.typeId === 'stairs') {
        plain();
        const { steps, arrow, back, level, label: { text, size, x, y } } = stairsShape(f.width, f.height, FOOT, f);
        for (const ends of steps) make(g, 'line', { class: 'p-step', ...ends });
        make(g, 'path', { class: 'p-arrow', d: arrow });
        make(g, 'rect', { class: 'p-way-back', ...back, transform: level });
        make(g, 'text', { class: 'p-way', x, y, 'font-size': size, 'text-anchor': 'middle', 'dominant-baseline': 'central', transform: level }, text);
        return;
    }
    if (outlines) {
        const outline = outlines.get(f.typeId);
        if (!outline) { plain(); return; }
        const drawing = g.appendChild(document.importNode(outline, true));
        for (const [name, value] of Object.entries({ width: f.width, height: f.height, preserveAspectRatio: 'none' })) drawing.setAttribute(name, value);
        return;
    }
    const picture = make(g, 'image', { href: `/furniture/${encodeURIComponent(f.typeId)}.svg`, width: f.width, height: f.height, preserveAspectRatio: 'none' });
    picture.addEventListener('error', () => { picture.remove(); plain(); }, { once: true });
}

const thickIn = (floor) => (w) => (w.thickness > 0 ? w.thickness : floor.thickness);

export function drawPieces(layer, floor, outlines) {
    for (const f of [...floor.furniture].sort((a, b) => isRug(b.typeId) - isRug(a.typeId))) drawPiece(layer, f, outlines);
}

export function drawBuilding(layer, floor) {
    const { walls, thickness } = floor, thick = thickIn(floor);
    for (const points of floor.in3D.solids) make(layer, 'polygon', { class: 'p-solid', points: points.map((p) => `${p.x * FOOT},${p.y * FOOT}`).join(' ') });
    for (const w of walls) make(layer, 'path', { class: 'p-wall', 'stroke-width': thick(w), d: wallPoints(w).map((p, i) => `${i ? 'L' : 'M'}${p.x} ${p.y}`).join('') });
    for (const w of walls) for (const o of w.openings) { const { a, b, width } = openingOn(w, o); drawOpening(layer, o, a, b, 0.5, width, thick(w)); }
    for (const o of floor.freeformOpenings) drawOpening(layer, o, o.start, o.end, 0.5, Math.hypot(o.end.x - o.start.x, o.end.y - o.start.y), thickness);
}

/** What the words on a floor keep clear of, and its rooms' shapes by room, in the plan's own units. */
export function surroundings(floor) {
    const { walls, thickness, in3D } = floor, doors = doorBoxes(walls, floor.freeformOpenings, { perFoot: FOOT, thickness });
    const rooms = new Map(in3D.rooms.map((r) => [r, { points: r.points.map((p) => ({ x: p.x * FOOT, y: p.y * FOOT })) }]));
    return { rooms, doors, pieces: floor.furniture.filter((f) => !isRug(f.typeId)).map(furnitureBox) };
}

/** Lines of text around a point, 14 high; fitWords makes that 14 pixels on the screen. `room` is the one it's about. */
function words(layer, at, lines, room) {
    const g = make(layer, 'g', { class: 'p-words' });
    write(g, lines);
    return { g, at, lines, room };
}
function write(g, lines) {
    g.replaceChildren();
    lines.forEach(([text, kind], i) => make(g, 'text', { y: (i - (lines.length - 1) / 2) * LINE + 5, 'font-size': 14, class: kind }, text));
}
const LINE = 17;

/** What fitWords needs of each drawing: its `written` words, what's around them, and with `overall`, the building. */
const drawings = new WeakMap();

/**
 * The text at a size that can be read on this screen, but no wider than its room unless that's under 9 pixels, and
 * where it's clear of doors and furniture, with fewer lines where there's no space for them all; and around the
 * building, its whole width and depth.
 */
export function fitWords(svg) {
    const drawing = drawings.get(svg), pixel = () => 1 / (svg.getScreenCTM()?.a || 0);
    if (!drawing || !Number.isFinite(pixel())) return;
    if (drawing.overall) drawOverall(svg, drawing, pixel);
    const perPixel = pixel(), put = (g, { x, y }, scale) => g.setAttribute('transform', `translate(${x} ${y}) scale(${scale})`), taken = [];
    const least = perPixel * 9 / 14;
    for (const { g, at, lines, room } of drawing.written) {
        const box = (scale, count) => [(g.getBBox().width + 6) * scale, count * LINE * scale];
        if (!room) {
            const [w, h] = box(perPixel, lines.length);
            put(g, at, perPixel);
            taken.push({ left: at.x - w / 2, right: at.x + w / 2, top: at.y - h / 2, bottom: at.y + h / 2 });
            continue;
        }
        const plan = { ...drawing.around, things: [...drawing.around.things, ...taken] };
        // All of it, or without the width and depth, or only the first line
        let best = null;
        for (const some of [lines, [...lines.slice(0, -2), ...lines.slice(-1)], lines.length > 2 ? lines.slice(0, 1) : null].filter(Boolean)) {
            write(g, some);
            const full = Math.max(least, Math.min(perPixel, room.wide * 0.9 / g.getBBox().width));
            for (const scale of [full, Math.max(least, full * 0.8), least]) {
                best = { scale, ...roomTextSpot(room, plan, ...box(scale, some.length)) };
                if (best.clear) break;
            }
            if (best.clear) break;
        }
        put(g, best, best.scale);
    }
}

/** The whole width and depth outside the building, and the picture made just large enough for them. */
function drawOverall(svg, { overall, frame, half, unit, around }, pixel) {
    const { building, layer } = overall;
    let lines = [];
    // Making space changes how much of the plan a pixel is, so a few turns settle it
    for (let turn = 0; turn < 4; turn++) {
        const size = 14 * (turn ? pixel() : 0);
        lines = turn ? overallLines(building, { half, boxes: around.things, size }).filter(({ long }) => formatLength(long / FOOT, unit).length * size * 0.6 <= long).map((l) => ({ ...l, size })) : [];
        const left = Math.min(frame.left, ...lines.filter((l) => l.turned).map((l) => l.x - size)), bottom = Math.max(frame.bottom, ...lines.filter((l) => !l.turned).map((l) => l.y + size));
        svg.setAttribute('viewBox', [left, frame.top, frame.right - left, bottom - frame.top].map((v) => Math.round(v)).join(' '));
    }
    layer.replaceChildren();
    for (const { long, lines: drawn, x, y, turned, size } of lines) {
        for (const ends of drawn) make(layer, 'line', { ...ends, class: 'p-length' });
        make(layer, 'text', { x, y: y + size * 0.35, 'font-size': size, class: 'p-name', ...(turned ? { transform: `rotate(-90 ${x} ${y})` } : {}) }, formatLength(long / FOOT, unit));
    }
}

/**
 * A floor from readPlan as an SVG. `onRoom(key)` is called when a room is clicked, and `overall` adds the building's
 * whole width and depth. Put fitWords to it once it's on the page, and when its size changes.
 */
export function drawFloor(floor, unit, { onRoom, overall = false } = {}) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'p-drawing');
    svg.setAttribute('role', 'img');
    const { walls, in3D } = floor, thick = thickIn(floor);
    const spots = [
        ...walls.flatMap(wallPoints), ...floor.freeformOpenings.flatMap((o) => [o.start, o.end]), ...floor.labels,
        ...floor.furniture.flatMap((f) => { const r = Math.hypot(f.width, f.height) / 2, x = f.x + f.width / 2, y = f.y + f.height / 2; return [{ x: x - r, y: y - r }, { x: x + r, y: y + r }]; }),
    ];
    if (!spots.length) return svg;
    const [left, top, right, bottom] = [Math.min(...spots.map((p) => p.x)), Math.min(...spots.map((p) => p.y)), Math.max(...spots.map((p) => p.x)), Math.max(...spots.map((p) => p.y))];
    const margin = FOOT * 1.2, frame = { left: left - margin, right: right + margin, top: top - margin, bottom: bottom + margin };
    svg.setAttribute('viewBox', [frame.left, frame.top, frame.right - frame.left, frame.bottom - frame.top].map((v) => Math.round(v)).join(' '));

    for (const room of in3D.rooms) {
        const area = make(svg, 'polygon', { class: 'p-room', points: room.points.map((p) => `${p.x * FOOT},${p.y * FOOT}`).join(' ') });
        if (onRoom) area.addEventListener('click', () => onRoom(room.key));
    }
    drawPieces(make(svg, 'g'), floor);
    drawBuilding(svg, floor);
    const { rooms, doors, pieces } = surroundings(floor);
    const around = { rooms: [...rooms.values()], edges: wallEdges(walls, thick), things: [...doors, ...pieces], doors };
    const written = [], sizes = overall && { building: buildingSize(walls, [...around.rooms, ...in3D.solids.map((points) => ({ points: points.map((p) => ({ x: p.x * FOOT, y: p.y * FOOT })) }))]), layer: make(svg, 'g') };
    drawings.set(svg, { written, around, overall: sizes, frame, half: Math.max(0, ...walls.map(thick)) / 2, unit });
    for (const room of in3D.rooms) {
        const { widthFt, depthFt, areaFt } = describeRoom(in3D, room), shape = rooms.get(room), name = floor.names.get(room.key);
        const lines = [...(name ? [[name, 'p-name']] : []), [`${formatLength(widthFt, unit)} × ${formatLength(depthFt, unit)}`, 'p-text'], [formatArea(areaFt, unit), 'p-text']];
        shape.wide = widthFt * FOOT;
        written.push(words(svg, interiorPoint(shape.points), lines, shape));
    }
    const taken = new Set(floor.names.values());
    // First in line, as they stay where they were put
    for (const l of floor.labels) if (!taken.has(l.text)) written.unshift(words(svg, l, [[l.text, 'p-name']]));
    svg.setAttribute('aria-label', `${floor.name}: ${in3D.rooms.map((r) => `${floor.names.get(r.key) || 'room'}, ${formatArea(describeRoom(in3D, r).areaFt, unit)}`).join('; ') || 'no rooms'}`);
    return svg;
}
