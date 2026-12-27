// Walking through a floor: what's in the way, and where a step ends up.
// All in feet, in plan coordinates: x right, y down.
import { interiorPoint } from '../planGeometry.js';
import { inferRoomName, pointInPolygon, viewpointsFor } from './scene.js';

export { solids } from '../planShapes.js';

/** How close a person gets to walls and furniture. */
const REACH = 0.4;
/** How far past the last room someone can go: just out of the front door. */
const OUTSIDE = 1;

const nearestOn = (p, a, b) => {
    const dx = b.x - a.x, dy = b.y - a.y, long = dx * dx + dy * dy;
    const t = long ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / long)) : 0;
    return { x: a.x + dx * t, y: a.y + dy * t };
};

/** How far to move `p` to be clear of a box; null if it's clear already. */
function push(p, box) {
    const dx = p.x - box.x, dy = p.y - box.y;
    const along = dx * box.cos + dy * box.sin, across = -dx * box.sin + dy * box.cos;
    const x = box.w + REACH - Math.abs(along), y = box.h + REACH - Math.abs(across);
    if (x <= 1e-6 || y <= 1e-6) return null;
    // Out by the nearest side
    const [u, v] = x < y ? [x * (Math.sign(along) || 1), 0] : [0, y * (Math.sign(across) || 1)];
    return { x: u * box.cos - v * box.sin, y: u * box.sin + v * box.cos };
}

const onFloor = (plan, p) => plan.rooms.some(({ points }) => pointInPolygon(p.x, p.y, points)
    || points.some((a, i) => { const q = nearestOn(p, a, points[(i + 1) % points.length]); return Math.hypot(q.x - p.x, q.y - p.y) <= OUTSIDE; }));

/** The nearest place to `p` where someone can stand, or null if there's none close by. */
export function placeToStand(plan, boxes, p) {
    let at = p;
    for (let i = 0; i < 6; i++) {
        const moves = boxes.map((box) => push(at, box)).filter(Boolean);
        if (!moves.length) return onFloor(plan, at) ? at : null;
        at = { x: at.x + moves[0].x, y: at.y + moves[0].y };
    }
    return null;
}

/** Where walking from `from` by (dx, dy) gets to: along whatever is in the way, never through it. */
export function walk(plan, boxes, from, dx, dy) {
    // Something put down on top of someone doesn't hold them there
    const ahead = boxes.filter((box) => !push(from, box));
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / 0.2));
    let at = from;
    for (let i = 0; i < steps; i++) {
        const next = placeToStand(plan, ahead, { x: at.x + dx / steps, y: at.y + dy / steps });
        if (!next || Math.hypot(next.x - at.x, next.y - at.y) > 0.5) break;
        at = next;
    }
    return at;
}

/** The room someone is in, or null in a doorway or outside. */
export const roomAt = (plan, p) => plan.rooms.find((r) => pointInPolygon(p.x, p.y, r.points)) || null;

/** Where to stand first in a room, and which way to look: `{ x, y, turn }`, the angle clockwise from right on the plan. */
export function wayIn(plan, boxes, room) {
    for (const { pos, look } of viewpointsFor(plan, room)) {
        // Into the room from its doorway, so it's this room and not the one next door
        const long = Math.hypot(look.x - pos.x, look.y - pos.y) || 1;
        const spot = walk(plan, boxes, pos, (look.x - pos.x) / long, (look.y - pos.y) / long);
        if (roomAt(plan, spot) === room && placeToStand(plan, boxes, spot)) return { ...spot, turn: Math.atan2(look.y - pos.y, look.x - pos.x) };
    }
    const middle = interiorPoint(room.points), spot = placeToStand(plan, boxes, middle);
    return { ...(spot && roomAt(plan, spot) === room ? spot : middle), turn: -Math.PI / 2 };
}

/** The floor's rooms with a name for each: its own, what's in it, or a number. */
export function namedRooms(plan) {
    const names = plan.rooms.map((r) => r.name || inferRoomName(plan, r) || 'Room'), used = {};
    return plan.rooms.map((r, i) => {
        const name = names[i], n = used[name] = (used[name] || 0) + 1;
        return { key: r.key, name: names.filter((other) => other === name).length > 1 ? `${name} ${n}` : name };
    });
}
