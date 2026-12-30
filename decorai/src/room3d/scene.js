// 3D guide for "Render a room": the whole floor is modeled (walls with their real thickness,
// door and window openings, floors, ceilings, furniture in every room) and the camera stands
// inside ONE room. Neighboring rooms show through doorways, windows read as daylight, and the
// image model gets an accurate blockout of the room to turn into a photograph.
import * as THREE from 'three';
import { CEILING_FT, ceilingHeight, doorKind, doorShape, furnitureFootprint, isDownStairs, isOutOfTheWay, openingHeights } from '../planGeometry.js';
import { furnitureParts } from './furniture.js';
import { floorOf, floorPicture, paintOf } from './finishes.js';

// Camera: level at about chest height, like real-estate photos (no tilt, so walls stay upright),
// with a wide lens so the shot takes in as much of the room as possible
const EYE_FT = 4.75;
const MIN_FOV = 75, MAX_FOV = 100; // horizontal, degrees (100° is about a 15 mm lens)
const CLEAR_FT = 0.6;              // gap between the camera and the wall face behind it
export const GUIDE_W = 1152, GUIDE_H = 768; // 3:2, renders come back landscape

const FURNITURE_LABELS = {
    sofa: 'sofa', armchair: 'armchair', 'coffee-table': 'coffee table', 'floor-plant': 'floor plant', 'tv-stand': 'TV stand',
    bookshelf: 'bookshelf', 'queen-bed': 'queen bed', 'king-bed': 'king bed', 'twin-bed': 'twin bed', nightstand: 'nightstand',
    dresser: 'dresser', wardrobe: 'wardrobe', 'dining-table': 'dining table', 'dining-chair': 'dining chair', buffet: 'sideboard',
    fridge: 'refrigerator', stove: 'stove', 'sink-kitchen': 'kitchen sink', dishwasher: 'dishwasher', counter: 'counter',
    toilet: 'toilet', bathtub: 'bathtub', shower: 'shower', 'sink-bath': 'bathroom sink', 'towel-holder': 'towel rail',
    'floor-mat': 'rug', 'light-fixture': 'lamp', desk: 'desk', 'office-chair': 'desk chair', 'filing-cabinet': 'filing cabinet',
    stairs: 'staircase', loveseat: 'loveseat', sectional: 'corner sectional sofa', recliner: 'recliner', ottoman: 'footstool',
    'side-table': 'round side table', 'console-table': 'console table', 'area-rug': 'large rug', 'round-rug': 'round rug', fireplace: 'fireplace',
    piano: 'piano', 'pool-table': 'pool table', 'full-bed': 'double bed', 'bunk-bed': 'bunk bed', crib: 'crib', vanity: 'dressing table',
    bench: 'bedroom bench seat', 'floor-mirror': 'full-length mirror', 'round-table': 'round dining table', 'dining-set': 'dining table with six chairs',
    'bar-stool': 'bar stool', 'china-cabinet': 'china cabinet', 'kitchen-island': 'kitchen island', 'wall-oven': 'tall built-in oven', pantry: 'tall pantry cabinet',
    washer: 'washing machine', dryer: 'tumble dryer', 'double-vanity': 'double bathroom sink', 'freestanding-tub': 'freestanding bathtub',
    'walk-in-shower': 'walk-in shower', bidet: 'bidet', 'floor-lamp': 'floor lamp', chandelier: 'chandelier', 'ceiling-fan': 'ceiling fan',
    'corner-desk': 'corner desk', 'conference-table': 'conference table'
};

/** Pieces a plain box would misplace in the guide: L-shaped, round, flat on the floor or up at the ceiling. */
const SHAPED = new Set(['sectional', 'corner-desk', 'side-table', 'round-table', 'dining-set', 'bar-stool', 'area-rug', 'round-rug', 'chandelier',
    'ceiling-fan', 'floor-lamp', 'freestanding-tub', 'walk-in-shower', 'conference-table', 'bunk-bed', 'pool-table', 'fireplace', 'piano']);

const labelOf = (piece) => (isDownStairs(piece) ? 'stairwell going down' : furnitureLabel(piece.typeId));
export function furnitureLabel(typeId) { return FURNITURE_LABELS[typeId] || String(typeId).replace(/-/g, ' '); }

function furnitureColor(typeId) {
    const beds = ['queen-bed', 'king-bed', 'twin-bed', 'full-bed', 'crib'];
    const seating = ['sofa', 'armchair', 'dining-chair', 'office-chair', 'loveseat', 'recliner', 'ottoman', 'bench'];
    const wood = ['coffee-table', 'dining-table', 'desk', 'counter', 'buffet', 'nightstand', 'tv-stand', 'console-table', 'vanity', 'kitchen-island'];
    const storage = ['wardrobe', 'dresser', 'bookshelf', 'fridge', 'filing-cabinet', 'dishwasher', 'china-cabinet', 'pantry', 'wall-oven', 'floor-mirror'];
    const fixtures = ['toilet', 'bathtub', 'shower', 'sink-bath', 'sink-kitchen', 'stove', 'washer', 'dryer', 'double-vanity', 'bidet'];
    if (beds.includes(typeId)) return 0xd8cdbf;
    if (seating.includes(typeId)) return 0x8a94a6;
    if (wood.includes(typeId)) return 0x9c7a55;
    if (storage.includes(typeId)) return 0x6f7480;
    if (fixtures.includes(typeId)) return 0xe8eaed;
    if (typeId === 'floor-plant') return 0x5f7d52;
    if (typeId === 'stairs') return 0xc9b9a3;
    return 0xa7adb8;
}

const HANGING = new Set(['chandelier', 'ceiling-fan']); // drawn for the usual ceiling
function furnitureHeight(typeId) {
    const h = {
        wardrobe: 6, fridge: 5.8, bookshelf: 6, 'tv-stand': 1.8, dresser: 3, 'filing-cabinet': 4, 'coffee-table': 1.4,
        'floor-mat': 0.05, 'floor-plant': 4, toilet: 2.5, bathtub: 1.8, shower: 6.5, 'queen-bed': 2, 'king-bed': 2,
        'twin-bed': 2, nightstand: 2, sofa: 2.6, armchair: 2.6, 'dining-table': 2.5, 'dining-chair': 3, desk: 2.5,
        'office-chair': 3, counter: 3, stove: 3, 'sink-kitchen': 3, dishwasher: 3, buffet: 3, 'sink-bath': 2.8,
        'light-fixture': 5, 'towel-holder': 3, loveseat: 2.6, recliner: 2.7, ottoman: 1.4, 'console-table': 2.5, 'full-bed': 2, crib: 3.2,
        vanity: 2.5, bench: 1.5, 'floor-mirror': 5.8, 'china-cabinet': 6.7, 'kitchen-island': 3, 'wall-oven': 7, pantry: 7, washer: 3.1, dryer: 3.1,
        'double-vanity': 2.8, bidet: 1.3
    };
    return h[typeId] ?? 2.5;
}

// ── plan helpers (all in feet, plan coordinates: x right, y down) ──────────────

export function pointInPolygon(x, y, pts) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const xi = pts[i].x, yi = pts[i].y, xj = pts[j].x, yj = pts[j].y;
        if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
}

function distToSegment(p, a, b) {
    const dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy;
    const t = L2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2)) : 0;
    return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
}

function onBoundary(p, poly, tol) {
    for (let i = 0; i < poly.length; i++) if (distToSegment(p, poly[i], poly[(i + 1) % poly.length]) <= tol) return true;
    return false;
}

function centroid(pts) {
    // area-weighted centroid (falls back to vertex mean for degenerate shapes)
    let a = 0, cx = 0, cy = 0;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const f = pts[j].x * pts[i].y - pts[i].x * pts[j].y;
        a += f; cx += (pts[j].x + pts[i].x) * f; cy += (pts[j].y + pts[i].y) * f;
    }
    if (Math.abs(a) < 1e-6) return { x: pts.reduce((s, p) => s + p.x, 0) / pts.length, y: pts.reduce((s, p) => s + p.y, 0) / pts.length };
    return { x: cx / (3 * a), y: cy / (3 * a) };
}

/** Openings as plan points: { type, center, along (unit), width, wall } */
function openingsOf(wall) {
    const dx = wall.b.x - wall.a.x, dy = wall.b.y - wall.a.y, L = Math.hypot(dx, dy) || 1;
    const u = { x: dx / L, y: dy / L };
    return (wall.openings || []).map(o => ({
        type: o.type, width: o.width, double: !!o.double, kind: o.kind, height: o.height, sill: o.sill, u, wall,
        center: { x: wall.a.x + dx * o.position, y: wall.a.y + dy * o.position }
    }));
}

/**
 * Facts about one room for the prompt and the dialog.
 * plan = { rooms: [{ id, name, points }], walls: [{ a, b, thickness, openings }], furniture: [{ typeId, cx, cy, w, h, rotation }] } (feet)
 */
export function describeRoom(plan, room) {
    const xs = room.points.map(p => p.x), ys = room.points.map(p => p.y);
    const widthFt = Math.max(...xs) - Math.min(...xs), depthFt = Math.max(...ys) - Math.min(...ys);
    const doors = [], windows = [];
    for (const wall of plan.walls) {
        for (const o of openingsOf(wall)) {
            if (!onBoundary(o.center, room.points, wall.thickness / 2 + 0.4)) continue;
            if (o.type === 'window') { windows.push(o); continue; }
            // which room is on the other side of the door?
            const n = { x: -o.u.y, y: o.u.x };
            let beyond = null;
            for (const s of [1, -1]) {
                const p = { x: o.center.x + n.x * s * 2, y: o.center.y + n.y * s * 2 };
                if (pointInPolygon(p.x, p.y, room.points)) continue;
                beyond = plan.rooms.find(r => r !== room && pointInPolygon(p.x, p.y, r.points)) || null;
                break;
            }
            doors.push({ ...o, beyond });
        }
    }
    const items = plan.furniture.filter(f => pointInPolygon(f.cx, f.cy, room.points));
    const counts = {};
    for (const f of items) counts[labelOf(f)] = (counts[labelOf(f)] || 0) + 1;
    return { widthFt, depthFt, areaFt: polygonArea(room.points), doors, windows, furniture: counts };
}

function polygonArea(pts) {
    let a = 0;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += pts[j].x * pts[i].y - pts[i].x * pts[j].y;
    return Math.abs(a / 2);
}

const compass = (dx, dy) => `${dy < 0 ? 'north' : 'south'}-${dx < 0 ? 'west' : 'east'}`; // plan up = north

/**
 * Camera positions worth offering for a room: from each doorway, then from the corners.
 * Each stands as far back as it can (in the doorway, or tucked into the corner) and gets the
 * aim and lens width that take in the most of the room.
 * @returns [{ id, kind, pos, look, fov, label }] fov = horizontal degrees
 */
export function viewpointsFor(plan, room) {
    const facts = describeRoom(plan, room);
    const views = [];
    // from `from`, step along `dir` until the camera isn't standing in furniture (up to 3 ft more)
    const clearSpot = (from, dir, back) => {
        for (let d = back; d <= back + 3; d += 0.25) {
            const pos = { x: from.x + dir.x * d, y: from.y + dir.y * d };
            if (!pointInPolygon(pos.x, pos.y, room.points)) return null;
            if (!insideFurniture(plan, pos)) return pos;
        }
        return null;
    };
    for (const d of facts.doors) {
        if (views.length >= 3) break; // leave room for corner views
        const n = { x: -d.u.y, y: d.u.x };
        const inward = pointInPolygon(d.center.x + n.x * 1.5, d.center.y + n.y * 1.5, room.points) ? 1 : -1;
        const fwd = { x: n.x * inward, y: n.y * inward };
        // in the doorway itself: the jambs stay out of the wide shot
        const pos = clearSpot(d.center, fwd, 0.05);
        if (!pos) continue;
        // the two leaves of a double door are one doorway
        if (views.some(v => Math.hypot(v.pos.x - pos.x, v.pos.y - pos.y) < 4)) continue;
        const label = d.beyond?.name ? `From the ${d.beyond.name} doorway`
            : d.beyond ? 'From the doorway' : 'From the entrance';
        if (views.some(v => v.label === label)) continue;
        views.push({ id: `door-${views.length}`, kind: 'door', pos, ...frameView(room, pos, fwd), label });
    }
    // convex corners, widest first
    const c = centroid(room.points);
    const corners = [];
    const n = room.points.length;
    const sign = Math.sign(signedArea(room.points));
    for (let i = 0; i < n; i++) {
        const p = room.points[i], prev = room.points[(i - 1 + n) % n], next = room.points[(i + 1) % n];
        const cross = (p.x - prev.x) * (next.y - p.y) - (p.y - prev.y) * (next.x - p.x);
        if (Math.sign(cross) !== sign) continue; // reflex corner
        const unit = (q) => { const L = Math.hypot(q.x - p.x, q.y - p.y) || 1; return { x: (q.x - p.x) / L, y: (q.y - p.y) / L }; };
        const e1 = unit(prev), e2 = unit(next);
        const bl = Math.hypot(e1.x + e2.x, e1.y + e2.y);
        if (bl < 0.35) continue; // nearly straight (over 160°): a point along a curved wall, not a corner
        const bis = { x: (e1.x + e2.x) / bl, y: (e1.y + e2.y) / bl };
        // back into the corner: just clear of both wall faces
        const sinHalf = Math.abs(e1.x * bis.y - e1.y * bis.x) || 1;
        const back = Math.min((wallHalfThickness(plan, p) + CLEAR_FT) / sinHalf, 4);
        const pos = clearSpot(p, bis, back);
        if (!pos) continue;
        corners.push({ id: `corner-${i}`, kind: 'corner', pos, ...frameView(room, pos, bis), dist: Math.hypot(c.x - p.x, c.y - p.y), label: `From the ${compass(p.x - c.x, p.y - c.y)} corner` });
    }
    corners.sort((a, b) => b.dist - a.dist);
    const seen = new Set(views.map(v => v.label));
    for (const v of corners) { if (!seen.has(v.label)) { seen.add(v.label); views.push(v); } }
    return views.slice(0, 6);
}

/**
 * Aim and lens for a camera at `pos` facing roughly `fwd`: wide enough to take in the room's
 * walls (up to MAX_FOV), centered on them. The walls right beside the camera don't count.
 */
function frameView(room, pos, fwd) {
    const base = Math.atan2(fwd.y, fwd.x);
    const limit = (85 * Math.PI) / 180;
    let lo = Infinity, hi = -Infinity;
    const pts = room.points;
    for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.5));
        for (let k = 0; k <= steps; k++) {
            const x = a.x + ((b.x - a.x) * k) / steps, y = a.y + ((b.y - a.y) * k) / steps;
            if (Math.hypot(x - pos.x, y - pos.y) < 4) continue;
            let ang = Math.atan2(y - pos.y, x - pos.x) - base;
            ang = Math.atan2(Math.sin(ang), Math.cos(ang));
            if (Math.abs(ang) > limit) continue;
            lo = Math.min(lo, ang); hi = Math.max(hi, ang);
        }
    }
    const deg = (r) => (r * 180) / Math.PI;
    if (!isFinite(lo)) return { look: { x: pos.x + fwd.x * 10, y: pos.y + fwd.y * 10 }, fov: MAX_FOV };
    const fov = Math.min(MAX_FOV, Math.max(MIN_FOV, deg(hi - lo) + 6));
    const aim = base + (lo + hi) / 2;
    return { look: { x: pos.x + Math.cos(aim) * 10, y: pos.y + Math.sin(aim) * 10 }, fov: Math.round(fov) };
}

/** Half the thickness of the wall nearest a point (feet). */
function wallHalfThickness(plan, p) {
    let best = Infinity, half = 0.25;
    for (const w of plan.walls) {
        const d = distToSegment(p, w.a, w.b);
        if (d < best) { best = d; half = (w.thickness || 0.5) / 2; }
    }
    return half;
}

/** Whether a camera here would stand in furniture (a wardrobe or a plant in the corner). Rugs don't count. */
function insideFurniture(plan, p) {
    return plan.furniture.some(f => {
        if (f.typeId === 'floor-mat' || isOutOfTheWay(f.typeId)) return false;
        const r = ((f.rotation || 0) * Math.PI) / 180, dx = p.x - f.cx, dy = p.y - f.cy;
        const lx = dx * Math.cos(r) + dy * Math.sin(r), ly = -dx * Math.sin(r) + dy * Math.cos(r);
        return furnitureFootprint(f.typeId, f.w, f.h).some(r => Math.abs(lx - r.x) <= r.width / 2 + 0.3 && Math.abs(ly - r.y) <= r.height / 2 + 0.3);
    });
}

function signedArea(pts) {
    let a = 0;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += pts[j].x * pts[i].y - pts[i].x * pts[j].y;
    return a / 2;
}

// ── scene ─────────────────────────────────────────────────────────────────────

/** Floors already drawn, by finish and direction. Drawing one takes longer than a frame of a drag. */
const floorTextures = new Map();

function floorTexture(floor, turned) {
    const key = `${floor.id} ${turned}`;
    let texture = floorTextures.get(key);
    if (!texture) {
        texture = new THREE.CanvasTexture(floorPicture(floor, 64));
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
        texture.anisotropy = 8;
        // A floor's own coordinates are feet
        texture.repeat.set(1 / floor.wide, 1 / floor.deep);
        if (turned) texture.rotation = Math.PI / 2;
        floorTextures.set(key, texture);
    }
    return texture;
}

/** Let go of a renderer that's done: the kept pictures would hold on to it. Another one just loads them again. */
export function releaseFloors() { floorTextures.forEach((t) => t.dispose()); }

const BETWEEN_FLOORS_FT = 1;
/** From this floor to the next: the room's height and what's between them. */
export const storeyFt = (plan) => ceilingHeight(plan.ceiling) + BETWEEN_FLOORS_FT;

/** Around a flight of stairs on the plan, a hair inside it so it clears the walls. */
function outlineOf(f) {
    const turn = (f.rotation || 0) * Math.PI / 180, cos = Math.cos(turn), sin = Math.sin(turn);
    const w = Math.max(0.1, f.w / 2 - 0.05), h = Math.max(0.1, f.h / 2 - 0.05);
    return [[-w, -h], [w, -h], [w, h], [-w, h]].map(([x, y]) => ({ x: f.cx + x * cos - y * sin, y: f.cy + x * sin + y * cos }));
}

/** Where stairs come up through the floor above. */
export const stairwells = (plan) => plan.furniture.filter(f => f.typeId === 'stairs' && !isDownStairs(f)).map(outlineOf);

/** Two outlines, each with its corners in order, share some ground. */
function overlaps(a, b) {
    return ![a, b].some((shape) => shape.some((p, i) => {
        const q = shape[(i + 1) % shape.length], along = (o) => (o.x - p.x) * (q.y - p.y) - (o.y - p.y) * (q.x - p.x);
        const [mine, other] = [a, b].map((s) => s.map(along));
        return Math.max(...mine) <= Math.min(...other) || Math.max(...other) <= Math.min(...mine);
    }));
}

/** The stairs down that the floor can be opened for: each all in one room, and none across another. The rest stay a dark patch. */
export function openingsDown(plan) {
    const open = [];
    for (const piece of plan.furniture.filter(isDownStairs)) {
        const outline = outlineOf(piece);
        if (plan.rooms.some(r => outline.every(p => pointInPolygon(p.x, p.y, r.points))) && !open.some(o => overlaps(o.outline, outline))) open.push({ piece, outline });
    }
    return open;
}

/** How far those stairs go: to the floor below, or as far as if there were one. */
export const depthDown = (plan) => storeyFt(plan.below || {});

const RAIL_FT = 0.2, RAIL_HIGH_FT = 3; // round the top of stairs down

/** What a wall shows of itself while it's cut away, so the room still has an edge. */
const LOW_WALL_FT = 0.4;

/**
 * The floor in 3D, in feet: X = plan x, Z = -plan y. The live view turns z over; the guide flips its picture.
 * @param {object} [options]
 * @param {object} [options.room] gets the warmer floor
 * @param {boolean} [options.open] for looking in from above: no ceilings, detailed furniture, and walls that can be cut away
 * @param {{ x: number, y: number }} [options.from] where it's seen from: a double door's leaves right there would be in the way
 * @param {{ x: number, y: number }} [options.shut] for a guide seen from here: doors with no room beyond are closed, not holes full of sky that pass for windows, and doorways have trim
 * @param {boolean} [options.under] another floor stands on this one: its stairs go all the way up
 * @param {Array<Array<{ x: number, y: number }>>} [options.wells] set when this floor stands on another that's shown too: a solid floor, with these openings (see stairwells) where its own stairs down don't already make one
 * @param {boolean} [options.inside] with `open`, for walking through it: ceilings as well
 * @param {Array<Array<{ x: number, y: number }>>} [options.seenThrough] this floor is seen through these openings in the one above, whose stairs come down here
 * @param {boolean} [options.whole] its own stairs down stay a dark patch
 * Where its own stairs go down the floor is opened, and unless there are `wells`, `plan.below`, the floor under it, is built to show through there.
 * @returns {{ root: THREE.Group, walls: Array<{ wall: object, full: THREE.Group, low: THREE.Group }>, dispose: () => void }}
 */
export function buildFloor(plan, { room = null, open = false, from = null, shut = null, under = false, wells = null, inside = false, seenThrough = null, whole = false } = {}) {
    const root = new THREE.Group(), ceiling = ceilingHeight(plan.ceiling);
    const disposables = [];
    const opened = whole ? [] : openingsDown(plan), depth = depthDown(plan), holes = opened.map(o => o.outline);
    if (wells) wells = [...wells.filter(well => !holes.some(hole => overlaps(well, hole))), ...holes]; // one opening for one flight, where this floor has it
    else if (opened.length && plan.below) {
        wells = holes; // there's a floor's thickness to see
        const { below: _, ...lower } = plan.below, floor = buildFloor(lower, { open, inside, seenThrough: holes, whole: true });
        for (const { low } of floor.walls) low.visible = false;
        floor.root.traverse((o) => { delete o.userData.piece; }); // not this floor's
        floor.root.position.y = -depth;
        root.add(floor.root);
        disposables.push(floor);
    }
    const mat = (color, extra = {}) => { const m = new THREE.MeshStandardMaterial({ color, roughness: 0.92, ...extra }); disposables.push(m); return m; };
    const wallMat = mat(0xece7dd, { side: THREE.DoubleSide });
    const glassMat = mat(0xf4f8fb, { emissive: 0xe9f1f7, emissiveIntensity: 0.9, roughness: 0.2 });
    const frameMat = mat(0xffffff);
    let leafMat = null, doorMat = null, panelMat = null, knobMat = null;

    const capMat = open && mat(0x5d564c);
    let into = root;

    // A box between two plan points, from y0 to y1 (feet).
    const slab = (p, q, y0, y1, thick, material) => {
        const dx = q.x - p.x, dz = -(q.y - p.y), len = Math.hypot(dx, dz);
        if (len < 0.02 || y1 - y0 < 0.01) return;
        const geo = new THREE.BoxGeometry(len, y1 - y0, thick);
        disposables.push(geo);
        const mesh = new THREE.Mesh(geo, material);
        mesh.position.set((p.x + q.x) / 2, (y0 + y1) / 2, -(p.y + q.y) / 2);
        mesh.rotation.y = Math.atan2(-dz, dx);
        into.add(mesh);
    };

    // Each face of a wall wears the paint of the room it's in
    const painted = plan.rooms.filter(r => paintOf(r.finish));
    const paints = new Map();
    const paintFor = (x, y) => {
        const color = paintOf(painted.find(r => pointInPolygon(x, y, r.points))?.finish)?.color;
        if (!color) return wallMat;
        if (!paints.has(color)) paints.set(color, mat(color));
        return paints.get(color);
    };
    const wallSlab = (p, q, y0, y1, thick) => {
        const L = Math.hypot(q.x - p.x, q.y - p.y);
        if (!painted.length || !L) { slab(p, q, y0, y1, thick, wallMat); return; }
        const off = (thick / 2 + 0.2) / L, x = (p.x + q.x) / 2, y = (p.y + q.y) / 2;
        const nx = (q.y - p.y) * off, ny = (p.x - q.x) * off;
        // A box's faces: two ends, top, bottom, then its long sides
        slab(p, q, y0, y1, thick, [wallMat, wallMat, wallMat, wallMat, paintFor(x + nx, y + ny), paintFor(x - nx, y - ny)]);
    };

    // A door's leaf between two plan points: solid, or glass in a frame
    const leaf = (p, q, glass, top) => {
        if (!glass) { slab(p, q, 0.03, top, 0.14, leafMat); return; }
        const L = Math.hypot(q.x - p.x, q.y - p.y), along = (d) => ({ x: p.x + (q.x - p.x) * d / L, y: p.y + (q.y - p.y) * d / L }), rail = 0.2;
        slab(p, q, 0.03 + rail, top - rail, 0.05, glassMat);
        slab(p, q, 0.03, 0.03 + rail, 0.12, frameMat);
        slab(p, q, top - rail, top, 0.12, frameMat);
        for (const d of [0, L - rail]) slab(along(d), along(d + rail), 0.03, top, 0.12, frameMat);
    };

    // A closed door that can't be taken for a window: brown, with panels and a knob on both faces. A garage's is white, in sections
    const closedDoor = (p, q, top, { leaves = 1, garage = false } = {}) => {
        const L = Math.hypot(q.x - p.x, q.y - p.y), along = (d) => ({ x: p.x + (q.x - p.x) * d / L, y: p.y + (q.y - p.y) * d / L });
        doorMat ||= mat(0x7a5a40, { roughness: 0.7 });
        panelMat ||= mat(0x644832, { roughness: 0.7 });
        knobMat ||= mat(0x2b2b2b, { roughness: 0.4 });
        if (garage) {
            slab(p, q, 0.03, top, 0.14, frameMat);
            for (const part of [0.25, 0.5, 0.75]) slab(p, q, top * part - 0.03, top * part + 0.03, 0.17, knobMat);
            return;
        }
        const wide = L / leaves;
        for (let i = 0; i < leaves; i++) {
            const s = i * wide + (i ? 0.03 : 0), e = (i + 1) * wide, knob = i ? s + 0.2 : e - 0.35;
            slab(along(s), along(e), 0.03, top, 0.14, doorMat);
            for (const [low, high] of [[0.1, 0.4], [0.5, 0.93]]) slab(along(s + wide * 0.18), along(e - wide * 0.18), top * low, top * high, 0.17, panelMat);
            slab(along(knob), along(knob + 0.15), 2.95, 3.1, 0.5, knobMat);
        }
    };

    // Walls with door and window openings cut out
    const walls = [];
    for (const wall of plan.walls) {
        const dx = wall.b.x - wall.a.x, dy = wall.b.y - wall.a.y, L = Math.hypot(dx, dy);
        if (L < 0.05) continue;
        const at = (t) => ({ x: wall.a.x + (dx / L) * t, y: wall.a.y + (dy / L) * t });
        const t = Math.max(0.25, wall.thickness);
        // From outside, corners show: each wall runs on to the far face of the next
        const reach = open ? t / 2 : 0, first = wall.stopsAtA ? 0 : -reach, last = L + (wall.stopsAtB ? 0 : reach);
        const full = new THREE.Group(), low = new THREE.Group();
        if (open) { root.add(full, low); walls.push({ wall, full, low }); into = full; }
        const ops = (wall.openings || []).map(o => ({ ...o, s: Math.max(0, o.position * L - o.width / 2), e: Math.min(L, o.position * L + o.width / 2) }))
            .filter(o => o.e > o.s).sort((a, b) => a.s - b.s);
        const solid = (s, e) => {
            wallSlab(at(s), at(e), 0, ceiling, t);
            if (open) { into = low; slab(at(s), at(e), 0, LOW_WALL_FT, t, capMat); into = full; }
        };
        let cursor = first;
        for (const o of ops) {
            if (o.s > cursor) solid(cursor, o.s);
            const { height, sill } = openingHeights(o, ceiling), head = sill + height;
            if (o.type === 'window') {
                wallSlab(at(o.s), at(o.e), 0, sill, t);
                wallSlab(at(o.s), at(o.e), head, ceiling, t);
                slab(at(o.s), at(o.e), sill, head, 0.06, glassMat);
                // mullion + sill trim so it reads as a window, not a hole
                const mid = (o.s + o.e) / 2;
                slab(at(mid - 0.04), at(mid + 0.04), sill, head, t * 0.6, frameMat);
                slab(at(o.s), at(o.e), Math.max(0, sill - 0.08), Math.max(0.05, sill), t + 0.15, frameMat);
            } else {
                wallSlab(at(o.s), at(o.e), head, ceiling, t);
                // A door that swings is shown as an open doorway, and a pocket door is in its wall. The rest show their leaves
                const width = o.e - o.s, middle = at((o.s + o.e) / 2), kind = doorKind(o);
                const u = { x: dx / L, y: dy / L }, turn = o.out ? -1 : 1, point = ([x, y]) => ({ x: middle.x + u.x * x - u.y * y * turn, y: middle.y + u.y * x + u.x * y * turn });
                const outside = [1, -1].some(s => { const p = point([0, s * (t / 2 + 0.5)]); return !plan.rooms.some(r => pointInPolygon(p.x, p.y, r.points)); });
                // Not the doorway the picture is taken from
                const away = shut && Math.hypot(shut.x - middle.x, shut.y - middle.y) > (from ? width * 0.75 + 1 : 1);
                if (away && (o.type === 'garage' || kind !== 'open')) {
                    const trim = 0.3, thick = t + 0.12;
                    slab(at(Math.max(0, o.s - trim)), at(o.s), 0, head + trim, thick, frameMat);
                    slab(at(o.e), at(Math.min(L, o.e + trim)), 0, head + trim, thick, frameMat);
                    slab(at(o.s), at(o.e), head, Math.min(ceiling, head + trim), thick, frameMat);
                }
                if (shut && outside && (o.type === 'garage' || !['open', 'sliding'].includes(kind))) {
                    if (away) closedDoor(at(o.s), at(o.e), head, { leaves: kind === 'double' ? 2 : 1, garage: o.type === 'garage' });
                } else if (o.type === 'door' && !['swing', 'pocket', 'open'].includes(kind) && !(from && Math.hypot(from.x - middle.x, from.y - middle.y) < width * 0.75 + 1)) {
                    leafMat ||= mat(0xc8b08a, { roughness: 0.7 });
                    // One that slides, to the outside, is a patio door
                    for (const [a, b] of doorShape(o, width - 0.16, t, 1).lines) leaf(point(a), point(b), outside && kind === 'sliding', head - 0.05);
                }
            }
            cursor = Math.max(cursor, o.e);
        }
        if (cursor < last) solid(cursor, last);
        if (open) slab(at(first), at(last), ceiling, ceiling + 0.04, t, capMat);
        into = root;
    }

    // The small spaces behind curves are as solid as the walls around them
    for (const points of plan.solids || []) {
        const from = wells ? -BETWEEN_FLOORS_FT : 0, shape = new THREE.Shape(points.map((p) => new THREE.Vector2(p.x, p.y)));
        const block = new THREE.ExtrudeGeometry(shape, { depth: ceiling + (open ? 0.04 : 0) - from, bevelEnabled: false });
        block.rotateX(-Math.PI / 2);
        block.translate(0, from, 0);
        disposables.push(block);
        root.add(new THREE.Mesh(block, [open ? capMat : wallMat, wallMat]));
    }

    // Floors and ceilings for every room; the chosen room gets the warmer floor
    for (const r of plan.rooms) {
        const shape = new THREE.Shape();
        shape.moveTo(r.points[0].x, r.points[0].y);
        for (let i = 1; i < r.points.length; i++) shape.lineTo(r.points[i].x, r.points[i].y);
        shape.closePath();
        const above = shape.clone();
        for (const well of wells || holes) {
            if (well.every(p => pointInPolygon(p.x, p.y, r.points))) shape.holes.push(new THREE.Path(well.map(p => new THREE.Vector2(p.x, p.y))));
        }
        if (wells) {
            const base = new THREE.ExtrudeGeometry(shape, { depth: BETWEEN_FLOORS_FT - 0.05, bevelEnabled: false });
            base.rotateX(-Math.PI / 2);
            base.translate(0, -BETWEEN_FLOORS_FT, 0);
            disposables.push(base);
            root.add(new THREE.Mesh(base, wallMat));
        }
        const floorGeo = new THREE.ShapeGeometry(shape);
        floorGeo.rotateX(-Math.PI / 2); // (x, y, 0) → (x, 0, -y): plan y → world -z, like the walls
        let ceilingShows = !open || inside;
        for (const hole of seenThrough || []) {
            const inIt = hole.filter(p => pointInPolygon(p.x, p.y, r.points)).length;
            if (inIt === hole.length) above.holes.push(new THREE.Path(hole.map(p => new THREE.Vector2(p.x, p.y))));
            else if (inIt) ceilingShows = false; // the underside of the floor above does for one that's cut across
        }
        const ceilGeo = new THREE.ShapeGeometry(above).rotateX(-Math.PI / 2).translate(0, ceiling, 0);
        disposables.push(floorGeo, ceilGeo);
        const floor = floorOf(r.finish);
        const span = (axis) => Math.max(...r.points.map(p => p[axis])) - Math.min(...r.points.map(p => p[axis]));
        // Planks run the long way
        root.add(new THREE.Mesh(floorGeo, floor
            ? mat(0xffffff, { side: THREE.DoubleSide, map: floorTexture(floor, span('y') > span('x')) })
            : mat(r === room ? 0xb89576 : 0xc4a888, { side: THREE.DoubleSide })));
        if (ceilingShows) root.add(new THREE.Mesh(ceilGeo, mat(0xf5f3ef, { side: THREE.DoubleSide })));
    }

    /** A box in a group: its middle, and its size. */
    const boxIn = (group, x, y, z, w, tall, d, material) => {
        const geo = new THREE.BoxGeometry(w, tall, d);
        disposables.push(geo);
        const m = new THREE.Mesh(geo, material);
        m.position.set(x, y, z);
        group.add(m);
        return m;
    };

    /** Steps from this floor down to the next, the first level with it. Between walls if there's no floor there to see. */
    function stepsDown(f, group) {
        const w = f.w - 0.1, h = f.h - 0.1, alongX = f.w >= f.h, run = Math.max(w, h), steps = Math.max(4, Math.round(run / (11 / 12))), deep = run / steps;
        const stepMat = mat(furnitureColor('stairs'));
        for (let i = 0; i < steps; i++) {
            const top = -depth * i / steps, off = -run / 2 + deep * (i + 0.5);
            boxIn(group, alongX ? off : 0, (top - depth) / 2, alongX ? 0 : off, alongX ? deep : w, top + depth, alongX ? h : deep, stepMat);
        }
        if (wells) return;
        const shaft = (wider, deeper, side) => {
            const m = boxIn(group, 0, -(depth + deeper) / 2, 0, w + wider, depth + deeper, h + wider, [side]);
            m.geometry.groups = m.geometry.groups.filter((g) => g.materialIndex !== 2).map((g) => ({ ...g, materialIndex: 0 })); // no top
            return m;
        };
        shaft(0, 0, mat(0xece7dd, { side: THREE.BackSide }));
        if (!open || inside) return;
        // From above, what's under the floor would show past its edge: this is in front of it, and not drawn
        shaft(0.04, 0.02, mat(0, { colorWrite: false })).renderOrder = -1;
    }

    /** Round the opening but for where the stairs begin, and where a wall does already. */
    function railing(f, group) {
        const alongX = f.w >= f.h, long = Math.max(f.w, f.h) / 2 - RAIL_FT / 2, wide = Math.min(f.w, f.h) / 2 - RAIL_FT / 2;
        const turn = (f.rotation || 0) * Math.PI / 180, cos = Math.cos(turn), sin = Math.sin(turn);
        const place = (along, across) => (alongX ? [along, across] : [across, along]); // in the group: x, and z up the plan
        const byWall = (a, b) => [0.1, 0.3, 0.5, 0.7, 0.9].filter((t) => {
            const [x, z] = place(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t), p = { x: f.cx + x * cos + z * sin, y: f.cy + x * sin - z * cos };
            return plan.walls.some((w) => {
                const dx = w.b.x - w.a.x, dy = w.b.y - w.a.y, on = Math.max(0, Math.min(1, ((p.x - w.a.x) * dx + (p.y - w.a.y) * dy) / (dx * dx + dy * dy || 1)));
                return Math.hypot(w.a.x + dx * on - p.x, w.a.y + dy * on - p.y) < w.thickness / 2 + 0.6;
            });
        }).length > 2;
        const railMat = mat(0x8a6a4a), postMat = mat(0xf7f5f0), posts = new Set();
        for (const [a, b] of [[[-long, -wide], [long, -wide]], [[long, -wide], [long, wide]], [[long, wide], [-long, wide]]]) {
            if (byWall(a, b)) continue;
            const L = Math.hypot(b[0] - a[0], b[1] - a[1]), [ax, az] = place(...a), [bx, bz] = place(...b), gaps = Math.max(1, Math.round(L / 0.4));
            boxIn(group, (ax + bx) / 2, RAIL_HIGH_FT, (az + bz) / 2, Math.abs(bx - ax) || RAIL_FT, 0.12, Math.abs(bz - az) || RAIL_FT, railMat);
            for (let i = 1; i < gaps; i++) boxIn(group, ax + (bx - ax) * i / gaps, RAIL_HIGH_FT / 2, az + (bz - az) * i / gaps, 0.07, RAIL_HIGH_FT, 0.07, postMat);
            for (const [x, z] of [[ax, az], [bx, bz]]) {
                if (posts.has(`${x} ${z}`)) continue;
                posts.add(`${x} ${z}`);
                boxIn(group, x, RAIL_HIGH_FT / 2 + 0.08, z, RAIL_FT + 0.05, RAIL_HIGH_FT + 0.16, RAIL_FT + 0.05, railMat);
            }
        }
    }

    // Furniture in every room (stairs as real steps)
    for (const f of plan.furniture) {
        const rot = (f.rotation || 0) * Math.PI / 180; // clockwise on the plan, once the picture is flipped below
        if (isDownStairs(f)) {
            const at = opened.find(o => o.piece === f);
            if (at || wells?.some(well => pointInPolygon(f.cx, f.cy, well))) {
                const group = new THREE.Group();
                railing(f, group);
                if (at) stepsDown(f, group);
                group.position.set(f.cx, 0, -f.cy);
                group.rotation.y = rot;
                group.userData.piece = f;
                root.add(group);
                continue;
            }
            // No opening: a dark patch
            const geo = new THREE.BoxGeometry(f.w, 0.03, f.h);
            disposables.push(geo);
            const hole = new THREE.Mesh(geo, mat(0x3a352e));
            hole.position.set(f.cx, 0.015, -f.cy);
            hole.rotation.y = rot;
            hole.userData.piece = f;
            root.add(hole);
            continue;
        }
        if (f.typeId === 'stairs') {
            if (seenThrough?.some(hole => overlaps(outlineOf(f), hole))) continue; // the flight down from above is this one
            const run = Math.max(f.w, f.h), width = Math.min(f.w, f.h), alongX = f.w >= f.h;
            const steps = Math.max(4, Math.round(run / (11 / 12)));
            const group = new THREE.Group();
            for (let i = 0; i < steps; i++) {
                const h = ((i + 1) / steps) * (under ? storeyFt(plan) : ceiling * 0.95);
                const depth = run / steps;
                const geo = new THREE.BoxGeometry(alongX ? depth : width, h, alongX ? width : depth);
                disposables.push(geo);
                const m = new THREE.Mesh(geo, mat(furnitureColor('stairs')));
                const off = -run / 2 + depth * (i + 0.5);
                m.position.set(alongX ? off : 0, h / 2, alongX ? 0 : off);
                group.add(m);
            }
            group.position.set(f.cx, 0, -f.cy);
            group.rotation.y = rot;
            group.userData.piece = f;
            root.add(group);
            continue;
        }
        if (open || SHAPED.has(f.typeId)) {
            const group = new THREE.Group();
            const parts = furnitureParts(f.typeId, Math.max(f.w, 0.2), Math.max(f.h, 0.2));
            for (const part of parts) {
                const tall = part.z1 - part.z0;
                const geo = part.round === 'ball' ? new THREE.SphereGeometry(0.5, 14, 10) : part.round ? new THREE.CylinderGeometry(0.5, 0.5, 1, 20) : new THREE.BoxGeometry(1, 1, 1);
                disposables.push(geo);
                const m = new THREE.Mesh(geo, mat(part.color, part.clear ? { transparent: true, opacity: 0.35 } : {}));
                m.scale.set(part.w, tall, part.d);
                m.position.set(part.x, part.z0 + tall / 2, -part.y);
                group.add(m);
            }
            // What hangs goes up and down with the ceiling, and what stands stays under it
            const hangs = HANGING.has(f.typeId);
            if (!hangs) group.scale.y = Math.min(1, (ceiling - 0.05) / Math.max(...parts.map(p => p.z1)));
            group.position.set(f.cx, hangs ? ceiling - CEILING_FT : 0, -f.cy);
            group.rotation.y = rot;
            group.userData.piece = f;
            root.add(group);
            continue;
        }
        const h = Math.min(ceiling - 0.05, furnitureHeight(f.typeId));
        const geo = new THREE.BoxGeometry(Math.max(f.w, 0.2), h, Math.max(f.h, 0.2));
        disposables.push(geo);
        const m = new THREE.Mesh(geo, mat(furnitureColor(f.typeId)));
        m.position.set(f.cx, h / 2, -f.cy);
        m.rotation.y = rot;
        m.userData.piece = f;
        root.add(m);
    }

    return { root, walls, dispose: () => disposables.forEach(d => d.dispose()) };
}

function cameraFor(view) {
    // three.js takes the vertical angle; views carry the horizontal one
    const hfov = ((view.fov || 84) * Math.PI) / 180;
    const vfov = (2 * Math.atan(Math.tan(hfov / 2) / (GUIDE_W / GUIDE_H)) * 180) / Math.PI;
    const camera = new THREE.PerspectiveCamera(vfov, GUIDE_W / GUIDE_H, 0.05, 400);
    const eye = view.eye ?? EYE_FT, far = Math.hypot(view.look.x - view.pos.x, view.look.y - view.pos.y);
    camera.position.set(view.pos.x, eye, -view.pos.y);
    camera.lookAt(view.look.x, eye + Math.tan(view.tilt || 0) * far, -view.look.y);
    camera.updateMatrixWorld();
    return camera;
}

const RAYS_ACROSS = 90, RAYS_DOWN = 60, SEEN_RAYS = 3; // fewer than that is a sliver nobody would notice

/**
 * What of a room is in the picture from `view`, and where: not what's behind the camera, round a
 * corner, or hidden by something in front of it.
 * @returns {{ pieces: Array<{ piece: object, x: number, back: number, cut: boolean }>, doors: Array, windows: Array }}
 *   doors and windows as in describeRoom, with their `x` too; `x` across the picture, 0 to 1; `back` how far into the room, 0 to 1; `cut` off by the picture's edge
 */
export function seenFrom(plan, room, view) {
    const facts = describeRoom(plan, room), camera = cameraFor(view), eye = camera.position;
    const floor = buildFloor({ ...plan, rooms: plan.rooms.map(r => ({ ...r, finish: null })), below: null }, { from: view.own ? null : view.pos, shut: view.pos });
    floor.root.updateMatrixWorld(true);
    const ray = new THREE.Raycaster(), at = new THREE.Vector2(), hits = new Map();
    for (let i = 0; i < RAYS_ACROSS; i++) for (let j = 0; j < RAYS_DOWN; j++) {
        at.set(((i + 0.5) / RAYS_ACROSS) * 2 - 1, ((j + 0.5) / RAYS_DOWN) * 2 - 1);
        ray.setFromCamera(at, camera);
        let object = ray.intersectObject(floor.root, true)[0]?.object;
        while (object && !object.userData.piece) object = object.parent;
        if (!object) continue;
        const { piece } = object.userData, hit = hits.get(piece) || { rays: 0, x: 0, cut: false };
        hit.rays++;
        hit.x += (1 - at.x) / 2; // the picture is flipped
        hit.cut ||= i === 0 || i === RAYS_ACROSS - 1;
        hits.set(piece, hit);
    }
    // A point is seen if it's in the frame with nothing in front of it: how far across, or null
    const sees = (x, height, y) => {
        const point = new THREE.Vector3(x, height, -y), on = point.clone().project(camera);
        if (Math.abs(on.x) > 1 || Math.abs(on.y) > 1 || Math.abs(on.z) > 1) return null;
        const far = point.distanceTo(eye);
        ray.set(eye, point.sub(eye).normalize());
        const first = ray.intersectObject(floor.root, true)[0];
        return !first || first.distance > far - 0.3 ? (1 - on.x) / 2 : null; // the picture is flipped
    };
    const inView = (o) => {
        const { sill, height } = openingHeights(o, ceilingHeight(plan.ceiling)), n = { x: -o.u.y, y: o.u.x }, off = Math.max(0.25, o.wall.thickness) / 2 + 0.1;
        const side = pointInPolygon(o.center.x + n.x * (off + 0.2), o.center.y + n.y * (off + 0.2), room.points) ? off : -off;
        const seen = [];
        for (const along of [-0.4, -0.2, 0, 0.2, 0.4]) for (const up of [0.1, 0.5, 0.9]) {
            const x = sees(o.center.x + o.u.x * o.width * along + n.x * side, sill + height * up, o.center.y + o.u.y * o.width * along + n.y * side);
            if (x !== null) seen.push(x);
        }
        return seen.length >= 2 ? [{ ...o, x: seen.reduce((sum, x) => sum + x, 0) / seen.length }] : [];
    };
    const L = Math.hypot(view.look.x - view.pos.x, view.look.y - view.pos.y) || 1, fwd = { x: (view.look.x - view.pos.x) / L, y: (view.look.y - view.pos.y) / L };
    const into = (x, y) => (x - view.pos.x) * fwd.x + (y - view.pos.y) * fwd.y, deepest = Math.max(1, ...room.points.map(p => into(p.x, p.y)));
    const seen = {
        pieces: [...hits].filter(([piece, { rays }]) => rays >= SEEN_RAYS && pointInPolygon(piece.cx, piece.cy, room.points))
            .map(([piece, { rays, x, cut }]) => ({ piece, x: x / rays, back: into(piece.cx, piece.cy) / deepest, cut })),
        doors: facts.doors.flatMap(inView), windows: facts.windows.flatMap(inView),
    };
    floor.dispose();
    return seen;
}

/**
 * Render the guide for `room` seen from `view`. Returns a PNG data URL (GUIDE_W × GUIDE_H).
 * A view of someone's own (`own`, see live.js) also has the height of the `eye` and its `tilt`, up from level.
 */
export function renderGuide(plan, room, view) {
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xdde6ee); // daylight outside the windows
    const floor = buildFloor(plan, { room, from: view.own ? null : view.pos, shut: view.pos });
    scene.add(floor.root);

    // Light: soft sky fill, daylight through the windows, a ceiling light in the chosen room
    scene.add(new THREE.HemisphereLight(0xffffff, 0xb7b2a8, 1.35));
    scene.add(new THREE.AmbientLight(0xffffff, 0.35));
    const sun = new THREE.DirectionalLight(0xfff4e2, 0.55);
    sun.position.set(40, 60, 30);
    scene.add(sun);
    const c = centroid(room.points);
    const lamp = new THREE.PointLight(0xfff2e0, 2.2, 0, 1.2);
    lamp.position.set(c.x, ceilingHeight(plan.ceiling) - 1, -c.y);
    scene.add(lamp);

    const camera = cameraFor(view);
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setSize(GUIDE_W, GUIDE_H);
    renderer.setPixelRatio(1);
    renderer.render(scene, camera);

    // Plan y runs down while world z runs away from the viewer, which mirrors left/right.
    // Flip the image so the room reads the same way round as the plan.
    const out = document.createElement('canvas');
    out.width = GUIDE_W; out.height = GUIDE_H;
    const ctx = out.getContext('2d');
    ctx.translate(GUIDE_W, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(renderer.domElement, 0, 0);
    const dataUrl = out.toDataURL('image/png');

    floor.dispose();
    releaseFloors();
    renderer.dispose();
    renderer.forceContextLoss && renderer.forceContextLoss();
    return dataUrl;
}

/** How a brief puts each kind of door, for one and for more. One that swings goes without saying. */
const DOORS_SAID = {
    double: ['with double doors', 'with double doors'], sliding: ['with a sliding door', 'with sliding doors'], pocket: ['with a pocket door', 'with pocket doors'],
    bifold: ['with a bifold door', 'with bifold doors'], open: ['an opening with no door', 'openings with no door'],
};

const acrossOf = (x) => (x < 0.2 ? 'at the far left' : x < 0.4 ? 'left of center' : x <= 0.6 ? 'in the center' : x <= 0.8 ? 'right of center' : 'at the far right');

/** A door or window in the picture, in words that can't be taken for the other. */
function openingSaid(o, ceiling) {
    if (o.type === 'window') {
        const { sill, height } = openingHeights(o, ceiling);
        return sill <= 0.5 && sill + height >= ceiling - 1.5 ? 'a floor to ceiling window' : sill >= 4.5 ? 'a window high on the wall' : 'a window';
    }
    if (o.type === 'garage') return 'a closed garage door';
    const kind = doorKind(o), to = o.beyond?.name ? ` to the ${o.beyond.name}` : '';
    if (!o.beyond) return { sliding: 'a sliding glass door down to the floor', double: 'a pair of closed solid doors', open: 'an opening with no door' }[kind] || 'a closed solid door';
    return `${{ double: 'a doorway with double doors', sliding: 'a doorway with a sliding door', bifold: 'a doorway with a bifold door', open: 'an opening with no door' }[kind] || 'an open doorway'}${to}`;
}

/** Where a piece is in the picture, in words. */
function placeOf({ piece, x, back, cut }) {
    const across = acrossOf(x);
    const [long, short] = [Math.max(piece.w, piece.h), Math.min(piece.w, piece.h)], turned = (((piece.rotation || 0) % 90) + 90) % 90;
    return [across, back < 0.35 ? 'in the foreground' : back > 0.7 ? 'at the back' : '', long > short * 1.2 && turned > 10 && turned < 80 ? 'set at an angle' : '', cut ? 'partly out of frame' : ''].filter(Boolean).join(', ');
}

const aOr = (what) => `${/^[aeiou]/i.test(what) ? 'an' : 'a'} ${what}`;

/**
 * Plain-language brief of the room for the image model. It only has what's in the picture:
 * told of a piece that isn't, it finds somewhere to put it.
 */
export function roomBrief(plan, room, view) {
    const all = describeRoom(plan, room), seen = view.pos ? seenFrom(plan, room, view) : null, f = { ...all, ...(seen && { doors: seen.doors, windows: seen.windows }) };
    const ceiling = ceilingHeight(plan.ceiling), high = Math.round(ceiling * 10) / 10;
    const ft = (v) => `${Math.round(v)} ft`;
    const parts = [`${room.name ? `${room.name}, ` : ''}about ${Math.round(f.areaFt)} sq ft (${ft(f.widthFt)} by ${ft(f.depthFt)}) with ${/^(8|11|18)/.test(high) ? 'an' : 'a'} ${high} ft ceiling`];
    // Only heights that make a difference to how the room looks
    const heights = f.windows.map(w => openingHeights(w, ceiling)), some = [
        [heights.filter(w => w.sill <= 0.5 && w.sill + w.height >= ceiling - 1.5).length, 'floor to ceiling'],
        [heights.filter(w => w.sill >= 4.5).length, 'high on the wall'],
    ].filter(([n]) => n).map(([n, said]) => `${n === f.windows.length ? '' : `${n} `}${said}`).join(', ');
    // Each by its place, so none is made into something else. Only counted if there's no telling where they are
    const openings = seen && [...f.windows, ...f.doors].sort((a, b) => a.x - b.x);
    if (openings) {
        parts.push(openings.length ? `the doors and windows in view, from left to right: ${openings.map(o => `${openingSaid(o, ceiling)} (${acrossOf(o.x)})`).join('; ')}` : 'no doors or windows in view');
    } else if (f.windows.length) parts.push(`${f.windows.length} window${f.windows.length === 1 ? '' : 's'}${some ? ` (${some})` : ''}`);
    const named = f.doors.map(d => d.beyond?.name).filter(Boolean);
    const kinds = Object.entries(DOORS_SAID).map(([kind, said]) => [f.doors.filter(d => d.type === 'door' && doorKind(d) === kind).length, said]).filter(([n]) => n);
    const doors = kinds.map(([n, [one, more]]) => `${n === f.doors.length ? '' : `${n} `}${n === 1 ? one : more}`).join(', ');
    if (!openings && f.doors.length) parts.push(`${f.doors.length} doorway${f.doors.length === 1 ? '' : 's'}${doors ? ` (${doors})` : ''}${named.length ? ` leading to the ${[...new Set(named)].join(', the ')}` : ''}`);
    let only = !openings ? '' : openings.length ? ' Keep each door a door and each window a window, where it is, and add no others.' : ' Add no doors or windows.';
    if (!seen) {
        const items = Object.entries(f.furniture).map(([k, n]) => (n > 1 ? `${n} ${k}s` : aOr(k)));
        if (items.length) parts.push(`furnished with ${items.join(', ')}`);
    } else if (seen.pieces.length) {
        const kinds = new Map();
        for (const it of seen.pieces.sort((a, b) => a.x - b.x)) { const k = labelOf(it.piece); kinds.set(k, [...(kinds.get(k) || []), it]); }
        // A few have their places given, and more than that, like dining chairs, are counted
        const items = [...kinds].flatMap(([k, its]) => (its.length > 3 ? [`${its.length} ${k}s`] : its.map(it => `${aOr(k)} (${placeOf(it)})`)));
        parts.push(`the furniture in view: ${items.join('; ')}`);
        only += ' That is all the furniture in the picture: do not add, swap or leave out any. Small decor such as cushions, art and plants in pots is fine.';
    } else if (Object.keys(all.furniture).length) only += ' None of the room’s furniture is in this picture, so add none.';
    return `${parts.join('; ')}.${only} The photo is taken ${view.own ? `from inside the room at eye level${view.tilt < -0.35 ? ', looking down' : view.tilt > 0.35 ? ', looking up' : ''}` : view.label.replace(/^From/, 'from').toLowerCase()}.`;
}

/** A sensible name for a room nobody named, from what's in it. */
export function inferRoomName(plan, room) {
    const has = (...ids) => plan.furniture.some(f => ids.includes(f.typeId) && pointInPolygon(f.cx, f.cy, room.points));
    if (has('toilet', 'bathtub', 'shower', 'sink-bath', 'double-vanity', 'freestanding-tub', 'walk-in-shower', 'bidet')) return 'Bathroom';
    if (has('stove', 'fridge', 'sink-kitchen', 'dishwasher', 'kitchen-island', 'wall-oven')) return 'Kitchen';
    if (has('queen-bed', 'king-bed', 'twin-bed', 'full-bed', 'bunk-bed', 'crib')) return 'Bedroom';
    if (has('dining-table', 'round-table', 'dining-set')) return 'Dining room';
    if (has('sofa', 'armchair', 'tv-stand', 'coffee-table', 'sectional', 'loveseat', 'recliner')) return 'Living room';
    if (has('desk', 'office-chair', 'filing-cabinet', 'corner-desk', 'conference-table')) return 'Office';
    if (has('washer', 'dryer')) return 'Laundry room';
    if (has('stairs')) return 'Stair hall';
    return '';
}
