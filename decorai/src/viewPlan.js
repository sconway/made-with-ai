// The page behind a floor plan's share link: the plan, and its 3D view to turn
// and walk through. The plan comes from someone else, so all of it is put on the
// page as text and numbers, never as markup.
import { doorKind, doorShape, formatArea, formatLength, interiorPoint, isRug, planIn3D, savedFloors, wallPoints } from './planGeometry.js';
import { describeRoom, inferRoomName, storeyFt } from './room3d/scene.js';

const FOOT = 50; // a saved plan's units to a foot
const USUAL_WALL = 4.5 / 12 * FOOT;
const $ = (id) => document.getElementById(id);
const id = location.pathname.match(/^\/p\/([A-Za-z0-9]{12})\/?$/)?.[1];

let floors = []; // lowest first: { id, name, walls, …, in3D, el }
let unit = 'ft', shown = null, live = null, walkingAt = null, startedAt = null;

const make = (parent, tag, attributes = {}, text) => {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, value);
    if (text !== undefined) el.textContent = text;
    return parent.appendChild(el);
};

// ── The plan, flat ──────────────────────────────────────────────────────────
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
    // The server lets through letters, digits and dashes only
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
function fitWords() {
    const perPixel = 1 / (shown?.el.getScreenCTM()?.a || 0);
    if (!Number.isFinite(perPixel)) return;
    for (const g of shown.el.querySelectorAll('.p-words')) {
        const fits = g.dataset.room * 0.9 / g.getBBox().width;
        g.setAttribute('transform', `translate(${g.dataset.x} ${g.dataset.y}) scale(${Math.max(perPixel * 9 / 14, Math.min(perPixel, fits))})`);
    }
}

function drawFloor(floor) {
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
        area.addEventListener('click', () => walkTo(room.key));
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

function showFloor(floor) {
    shown = floor;
    floor.el ||= drawFloor(floor);
    $('v-drawing').replaceChildren(floor.el);
    fitWords();
    for (const button of $('v-floors').children) button.setAttribute('aria-pressed', String(button.dataset.floor === floor.id));
    live?.refresh();
    showWalkButton();
}

// ── In 3D ───────────────────────────────────────────────────────────────────
let inside = false;
/** Every floor stacked, or walking, the one that's on the plan. */
function plans() {
    if (!inside) return floors.map((f) => f.in3D);
    const at = floors.indexOf(shown), main = floors.findIndex((f) => f.main);
    const up = floors.slice(Math.min(at, main), Math.max(at, main)).reduce((sum, f) => sum + storeyFt(f.in3D), 0);
    return [{ ...shown.in3D, up: at < main ? -up : up }];
}

function showWalkButton() { $('v-walk').hidden = !live || !shown.in3D.rooms.length; }

function walkTo(key) {
    if (!live) return;
    inside = true;
    live.walkIn(key);
    $('v-stage').querySelector('canvas').focus({ preventScroll: true });
}

function onWalk(at) {
    const began = at && !walkingAt, rooms = $('v-room'), hint = $('v-hint');
    walkingAt = at;
    inside = !!at;
    rooms.hidden = !at;
    $('v-walk').textContent = at ? 'View from above' : 'Walk through';
    if (began) {
        startedAt = at;
        hint.textContent = matchMedia('(pointer: coarse)').matches ? 'Drag to look around. Tap the floor to walk there.' : 'Drag to look around. Click the floor or use the arrow keys to walk.';
    }
    hint.hidden = !at || at.x !== startedAt.x || at.y !== startedAt.y;
    document.querySelector('.p-you')?.remove();
    if (!at) return;
    const list = JSON.stringify(at.rooms);
    if (rooms.dataset.rooms !== list) {
        rooms.dataset.rooms = list;
        rooms.replaceChildren(...at.rooms.map(({ key, name }) => new Option(name, key)));
    }
    if (at.room) rooms.value = at.room;
    const you = make(shown.el, 'g', { class: 'p-you', transform: `translate(${at.x * FOOT} ${at.y * FOOT}) rotate(${at.turn * 180 / Math.PI})` });
    make(you, 'path', { d: 'M 0 0 L 130 -75 A 150 150 0 0 1 130 75 Z' });
    make(you, 'circle', { r: 16 });
}

async function open3D() {
    const say = (text) => { $('v-3d-message').textContent = text; $('v-3d-message').hidden = !text; };
    say('Opening the 3D view…');
    try {
        const { openLiveView } = await import('./room3d/live.js');
        live = openLiveView($('v-stage'), plans, { onContent: (any) => say(any ? '' : 'There are no rooms to show in 3D.'), onWalk });
        showWalkButton();
    } catch (err) {
        console.error('The 3D view did not open:', err);
        say('The 3D view didn’t open. Your browser may not allow 3D graphics.');
    }
}

// ── Opening it ──────────────────────────────────────────────────────────────
function show({ name, state }) {
    unit = state.unit === 'm' ? 'm' : 'ft';
    const thickness = state.wallThickness > 0 ? state.wallThickness : USUAL_WALL;
    floors = savedFloors(state).map((floor) => {
        const in3D = planIn3D(floor, { perFoot: FOOT, unit, thickness });
        // A label in a room names it, as in the editor
        return { ...floor, thickness, in3D, names: new Map(in3D.rooms.map((r) => [r.key, r.name || inferRoomName(in3D, r)])) };
    });
    document.title = `${name} - DecorAIt`;
    $('v-name').textContent = name;
    $('v-floors').hidden = floors.length < 2;
    $('v-floors').replaceChildren(...[...floors].reverse().map((floor) => {
        const button = Object.assign(document.createElement('button'), { type: 'button', textContent: floor.name });
        button.dataset.floor = floor.id;
        button.addEventListener('click', () => showFloor(floor));
        return button;
    }));
    $('v-message').hidden = true;
    $('v-plan').hidden = false;
    showFloor(floors.find((f) => f.main));
    open3D();
}

async function load() {
    const message = $('v-message');
    $('v-retry').hidden = true;
    message.textContent = 'Opening the plan…';
    message.hidden = false;
    try {
        const res = id ? await fetch(`/api/shared-plans/${id}`) : { status: 404 };
        if (res.status === 404) { message.hidden = true; $('v-gone').hidden = false; return; }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        show(await res.json());
    } catch (err) {
        console.error('The plan did not open:', err);
        $('v-plan').hidden = true;
        message.hidden = false;
        message.textContent = 'The plan didn’t open. Check your connection and try again.';
        $('v-retry').hidden = false;
    }
}

new ResizeObserver(fitWords).observe($('v-drawing'));
$('v-retry').addEventListener('click', load);
$('v-walk').addEventListener('click', () => { if (walkingAt) live.leave(); else walkTo(); });
$('v-room').addEventListener('change', (e) => live.walkIn(e.target.value));
load();
