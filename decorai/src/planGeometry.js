/**
 * The floor plan's geometry and units, apart from the editor's drawing code so
 * it can be tested on its own (test/unit/planGeometry.test.mjs).
 *
 * Coordinates are the editor's canvas pixels (y down). A wall is
 * { id, start, end, openings, control? } where start and end are corner
 * objects { id, x, y, walls } and control bends it (quadratic curve).
 */

// ── Units ──────────────────────────────────────────────────────────────────

const M_PER_FT = 0.3048;

/** Feet to the number shown in `unit` ('ft' or 'm'). */
export const fromFeet = (feet, unit) => (unit === 'm' ? feet * M_PER_FT : feet);
/** A number in `unit` to feet. */
export const toFeet = (value, unit) => (unit === 'm' ? value / M_PER_FT : value);

/** 12.5 → `12' 6"` or `3.81m`. `inchDigits` keeps fractions of an inch. */
export function formatLength(feet, unit, inchDigits = 0) {
    if (unit === 'm') return `${fromFeet(feet, 'm').toFixed(2)}m`;
    const k = 10 ** inchDigits;
    const total = Math.round(Math.abs(feet) * 12 * k) / k;
    const whole = Math.floor(total / 12);
    const inches = Math.round((total - whole * 12) * k) / k;
    return `${feet < 0 && total > 0 ? '-' : ''}${whole}'${inches > 0 ? ` ${inches}"` : ''}`;
}

export function formatArea(sqFeet, unit) {
    return unit === 'm' ? `${(sqFeet * M_PER_FT * M_PER_FT).toFixed(1)} sq m` : `${Math.round(sqFeet)} sq ft`;
}

/**
 * A typed length in feet, or null if it isn't one. In feet: 12.5, 12', 12' 6",
 * 12 ft 6 in, 150". In meters: 3.8, 3,8, 3.8m, 380cm.
 */
export function parseLength(text, unit) {
    const s = String(text ?? '').trim().toLowerCase().replace(/[’′]/g, "'").replace(/[”″]|''/g, '"');
    let feet = null;
    if (unit === 'm') {
        const m = s.match(/^(\d+(?:[.,]\d+)?|[.,]\d+)\s*(m|cm)?$/);
        if (m) feet = toFeet(Number(m[1].replace(',', '.')) / (m[2] === 'cm' ? 100 : 1), 'm');
    } else {
        const num = '(\\d+(?:\\.\\d+)?|\\.\\d+)';
        let m;
        if ((m = s.match(new RegExp(`^${num}\\s*(?:'|ft|feet)?$`)))) feet = Number(m[1]);
        else if ((m = s.match(new RegExp(`^${num}\\s*(?:"|in|inches)$`)))) feet = Number(m[1]) / 12;
        else if ((m = s.match(new RegExp(`^${num}\\s*(?:'|ft|feet)\\s*${num}\\s*(?:"|in|inches)?$`)))) feet = Number(m[1]) + Number(m[2]) / 12;
    }
    return feet > 0 && Number.isFinite(feet) ? feet : null;
}

/**
 * How far to move `box` ({ x1, y1, x2, y2 }) to be clear of the `taken` boxes: not at all if it already is,
 * else to its right, below, left or above, or past them all. `gap` is left between, in whole `step`s.
 */
export function clearSpot(box, taken, gap, step) {
    const hits = (by, room = gap) => taken.some((t) => box.x1 + by.x < t.x2 + room && box.x2 + by.x > t.x1 - room && box.y1 + by.y < t.y2 + room && box.y2 + by.y > t.y1 - room);
    const up = (n) => Math.ceil(n / step - 1e-9) * step;
    const across = up(box.x2 - box.x1 + gap), down = up(box.y2 - box.y1 + gap);
    const spots = [{ x: 0, y: 0 }, { x: across, y: 0 }, { x: 0, y: down }, { x: -across, y: 0 }, { x: 0, y: -down }];
    return spots.find((by) => !hits(by, gap - 1e-6)) || { x: up(Math.max(...taken.map((t) => t.x2)) + gap - box.x1), y: 0 };
}

/** Where an image goes, and how big, so that `from`–`to` on it is `length` long. `from` stays where it is. */
export function scaleImageTo(image, from, to, length) {
    const by = length / Math.hypot(to.x - from.x, to.y - from.y);
    return {
        x: from.x - (from.x - image.x) * by,
        y: from.y - (from.y - image.y) * by,
        width: image.width * by,
        height: image.height * by,
    };
}

const USUAL_DOOR = 2.75; // feet: they're mostly 2' 4" to 3'

/** How much bigger a plan should be for its doors to be the size doors are, going by their `leaves` in feet, or null if they look right or don't agree. */
export function scaleByDoors(leaves) {
    const sizes = leaves.filter(l => l > 0).sort((p, q) => p - q), middle = (sizes[(sizes.length - 1) >> 1] + sizes[sizes.length >> 1]) / 2;
    if (sizes.length < 2 || sizes.filter(l => Math.abs(l / middle - 1) <= 0.25).length * 2 <= sizes.length) return null;
    const by = USUAL_DOOR / middle;
    return by > 0.8 && by < 1.25 ? null : by;
}

/** How wide a door of some `kind`, a window or a garage door is when it's placed with one click, in feet. */
export function standardOpeningFeet(type, unit, kind = 'swing') {
    const [feet, meters] = { door: DOOR_KINDS[kind].usual, window: [4, 1.2], garage: [9, 2.4] }[type];
    return unit === 'm' ? toFeet(meters, 'm') : feet;
}

/**
 * Where an opening `width` wide fits on a wall, as near `at` as it can be: { center, width }, or null.
 * It stays between `from` and `to` and off what's `taken` ([{ from, to }]). In a tighter space it's made
 * narrower, down to two thirds; it never goes past another opening or on top of one.
 */
export function openingSpot({ from, to, taken, at, width }) {
    const near = Math.max(from, Math.min(to, at));
    if (taken.some((o) => near > o.from && near < o.to)) return null;
    const lo = Math.max(from, ...taken.filter((o) => o.to <= near).map((o) => o.to));
    const hi = Math.min(to, ...taken.filter((o) => o.from >= near).map((o) => o.from));
    const fits = Math.min(width, hi - lo);
    if (fits < width * 2 / 3) return null;
    return { center: Math.max(lo + fits / 2, Math.min(hi - fits / 2, near)), width: fits };
}

/** What Snap to Grid snaps to, in feet: 3 inches, or 10 cm. */
export const gridStepFeet = (unit) => (unit === 'm' ? 0.1 / M_PER_FT : 0.25);

// ── Shapes ─────────────────────────────────────────────────────────────────

/** Shoelace area; positive for the direction rooms are traced in. */
export function signedArea(points) {
    let a = 0;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
        a += points[j].x * points[i].y - points[i].x * points[j].y;
    }
    return a / 2;
}

export function pointInPolygon(x, y, pts) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const a = pts[i], b = pts[j];
        if (((a.y > y) !== (b.y > y)) && (x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x)) inside = !inside;
    }
    return inside;
}

/** A point inside the polygon: its centroid, or for an L or U shape the middle of its widest part there. */
export function interiorPoint(pts) {
    const area = signedArea(pts);
    let cx = 0, cy = 0;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const f = pts[j].x * pts[i].y - pts[i].x * pts[j].y;
        cx += (pts[j].x + pts[i].x) * f;
        cy += (pts[j].y + pts[i].y) * f;
    }
    cx /= 6 * area;
    cy /= 6 * area;
    if (pointInPolygon(cx, cy, pts)) return { x: cx, y: cy };
    const xs = [];
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const a = pts[i], b = pts[j];
        if ((a.y > cy) !== (b.y > cy)) xs.push(((b.x - a.x) * (cy - a.y)) / (b.y - a.y) + a.x);
    }
    xs.sort((a, b) => a - b);
    let best = { x: cx, y: cy }, widest = 0;
    for (let i = 0; i + 1 < xs.length; i += 2) {
        if (xs[i + 1] - xs[i] > widest) {
            widest = xs[i + 1] - xs[i];
            best = { x: (xs[i] + xs[i + 1]) / 2, y: cy };
        }
    }
    return best;
}

const CURVE_STEPS = 16;

/** The wall's line as points: two for a straight wall, more along a curved one, which is flat where a door or window is. */
export function wallPoints(wall) {
    if (!wall.control || !wall.openings?.length) return pointsOn(wall, CURVE_STEPS);
    const pieces = wallPieces(wall);
    return [pieces[0].a, ...pieces.map((p) => p.b)].map(({ x, y }) => ({ x, y }));
}

function pointsOn({ start: a, end: b, control: c }, steps) {
    if (!c) return [{ x: a.x, y: a.y }, { x: b.x, y: b.y }];
    const out = [];
    for (let i = 0; i <= steps; i++) {
        const t = i / steps, u = 1 - t;
        out.push({ x: u * u * a.x + 2 * u * t * c.x + t * t * b.x, y: u * u * a.y + 2 * u * t * c.y + t * t * b.y });
    }
    return out;
}

/**
 * A wall measured along its line, around the curve if it has one: `long`, and `at(share)` for the point that far
 * along it (0 to 1), with the way the wall runs there as `dx, dy` (one long).
 */
export function alongWall(wall) {
    const points = pointsOn(wall, CURVE_STEPS * 4), ends = [0];
    for (let i = 1; i < points.length; i++) ends.push(ends[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
    const long = ends.at(-1);
    return {
        long, points, ends,
        at(share) {
            // Rounding can put the very end a hair past it
            const found = ends.findIndex((end) => end > 0 && end >= share * long), i = found < 0 ? points.length - 1 : found, a = points[i - 1], b = points[i], piece = ends[i] - ends[i - 1] || 1;
            const dx = (b.x - a.x) / piece, dy = (b.y - a.y) / piece, on = share * long - ends[i - 1];
            return { x: a.x + dx * on, y: a.y + dy * on, dx, dy };
        },
    };
}

/**
 * How a wall bends, seen from the straight line between its ends: how `deep` it is halfway (to one side of the line
 * above zero, to the other below), how far that point is `along` from the line's middle, and how far apart the ends are.
 */
export function bendOf({ start: a, end: b, control: c }) {
    const across = Math.hypot(b.x - a.x, b.y - a.y), u = { x: (b.x - a.x) / (across || 1), y: (b.y - a.y) / (across || 1) };
    const x = c ? (c.x - (a.x + b.x) / 2) / 2 : 0, y = c ? (c.y - (a.y + b.y) / 2) / 2 : 0;
    return { deep: x * -u.y + y * u.x, along: x * u.x + y * u.y, across, u };
}

/**
 * Bend a wall as bendOf says it: no deeper than its ends are apart, and straight at 0. Its doors and windows keep their
 * share of the way along it.
 * @returns {boolean} false, with nothing changed, if they wouldn't fit
 */
export function bendWall(wall, { deep, along = bendOf(wall).along }) {
    const { across, u } = bendOf(wall), was = wall.control, held = wall.openings, d = Math.max(-across, Math.min(across, deep));
    const a = Math.max(-across / 2, Math.min(across / 2, along)), middle = { x: (wall.start.x + wall.end.x) / 2, y: (wall.start.y + wall.end.y) / 2 };
    /** How far doors and windows are into each other or past an end, and how much narrower than they should be. */
    const squeezed = () => {
        const line = alongWall(wall), spans = wall.openings.map((o) => ({ o, ...openingOn(wall, o, line) })).sort((p, q) => p.from - q.from);
        return spans.reduce((sum, s, i) => sum + Math.max(0, (i ? spans[i - 1].to : 0) - s.from) + Math.max(0, s.to - line.long) + Math.max(0, s.o.width - s.width), 0);
    };
    const before = squeezed();
    wall.control = Math.abs(d) < 0.5 ? undefined : { x: middle.x + 2 * (u.x * a - u.y * d), y: middle.y + 2 * (u.y * a + u.x * d) };
    if (!wall.control) {
        // A straight one goes no nearer an end than it fits
        wall.openings = held.map((o) => { const half = Math.min(0.5, o.width / 2 / (across || 1)); return { ...o, position: Math.max(half, Math.min(1 - half, o.position)) }; });
    }
    if (squeezed() > before + 1) {
        Object.assign(wall, { control: was, openings: held });
        return false;
    }
    return true;
}

/** The nearest place on a wall's line to a point, with `t` how far along the wall it is (0 to 1), and how far `away`. */
export function nearestOnWall(wall, p) {
    const { long, points, ends } = alongWall(wall);
    let best = null;
    for (let i = 1; i < points.length; i++) {
        const a = points[i - 1], b = points[i], dx = b.x - a.x, dy = b.y - a.y, len2 = dx * dx + dy * dy;
        const t = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
        const x = a.x + dx * t, y = a.y + dy * t, away = Math.hypot(p.x - x, p.y - y);
        if (!best || away < best.away) best = { x, y, away, t: long ? (ends[i - 1] + (ends[i] - ends[i - 1]) * t) / long : 0 };
    }
    return best;
}

/**
 * Where a wall's door or window is: its ends `a` and `b`, its middle, the way it runs (`dx, dy`, one long), how wide it
 * is, and what it takes up along the wall, `from` and `to`. On a curved wall it's flat, straight from one place on the
 * curve to another, and stays within the wall's ends.
 */
export function openingOn(wall, { position, width }, line = alongWall(wall)) {
    const { long, at } = line;
    if (!wall.control) {
        const { x, y, dx, dy } = at(position), half = width / 2;
        return { a: { x: x - dx * half, y: y - dy * half }, b: { x: x + dx * half, y: y + dy * half }, x, y, dx, dy, width, from: position * long - half, to: position * long + half };
    }
    // Around the curve it's a little further than straight across
    let half = Math.min(width, long) / 2, middle, a, b, wide;
    for (let i = 0; i < 24; i++) {
        middle = Math.max(half, Math.min(long - half, position * long));
        a = at((middle - half) / long); b = at((middle + half) / long);
        wide = Math.hypot(b.x - a.x, b.y - a.y);
        if (i === 23 || Math.abs(wide - width) < 1e-4 * width || !wide || (half >= long / 2 && wide < width)) break;
        half = Math.min(long / 2, half * width / wide);
    }
    return {
        a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y }, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, dx: (b.x - a.x) / (wide || 1), dy: (b.y - a.y) / (wide || 1),
        width: wide, from: middle - half, to: middle + half,
    };
}

/**
 * A door or window dragged out from one place on a wall to another (0-1): its { position, width }, stopping at the next
 * one, or null if it starts on one or there's less than `least` for it.
 */
export function openingBetween(wall, start, end, least) {
    const line = alongWall(wall), { long, at } = line, taken = wall.openings.map((o) => openingOn(wall, o, line)), from = start * long;
    if (taken.some((o) => from > o.from && from < o.to)) return null;
    const low = Math.max(0, ...taken.filter((o) => o.to <= from).map((o) => o.to)), high = Math.min(long, ...taken.filter((o) => o.from >= from).map((o) => o.from));
    const to = Math.max(Math.min(low, from), Math.min(Math.max(high, from), end * long)), a = at(start), b = at(to / long);
    const width = Math.max(least, Math.hypot(a.x - b.x, a.y - b.y)), spot = openingOn(wall, { position: (from + to) / 2 / long, width }, line), half = (spot.to - spot.from) / 2;
    if (half * 2 > high - low + 0.5 || spot.width < least - 0.5) return null;
    const [first, last] = [low + half, high - half].sort((p, q) => p - q);
    return { position: Math.max(first, Math.min(last, (from + to) / 2)) / long, width };
}

/** The wall there is for an opening, from the one before it to the one after. */
function roomFor(wall, opening, line) {
    const middle = (o) => o.from + o.to, own = middle(openingOn(wall, opening, line)), others = wall.openings.filter((o) => o !== opening).map((o) => openingOn(wall, o, line));
    return { from: Math.max(0, ...others.filter((o) => middle(o) <= own).map((o) => o.to)), to: Math.min(line.long, ...others.filter((o) => middle(o) > own).map((o) => o.from)) };
}
const holds = (room, spot) => spot.from > room.from - 0.5 && spot.to < room.to + 0.5;

/**
 * The position (0-1) nearest `t` that a door or window can be slid to: on the wall, and not past or over the next one.
 * One in a space too small for it already goes anywhere, to be got out.
 */
export function slideOpening(wall, opening, t, line = alongWall(wall)) {
    const { long } = line;
    if (long < 1e-6) return t;
    const spotAt = (position) => openingOn(wall, { ...opening, position }, line);
    const share = opening.width / 2 / long, on = wall.control ? spotAt(t) : null;
    const at = on ? (on.from + on.to) / 2 / long : share >= 0.5 ? 0.5 : Math.max(share, Math.min(1 - share, t));
    if (wall.openings.length < 2) return at;
    const room = roomFor(wall, opening, line);
    let position = at;
    // Around a curve it's a little longer or shorter in another place, so it's done again there
    for (let i = 0; i < (wall.control ? 4 : 1); i++) {
        const { from, to } = spotAt(position), half = (to - from) / 2, low = room.from + half, high = room.to - half;
        if (low - high > 0.5) return holds(room, openingOn(wall, opening, line)) ? opening.position : at;
        position = Math.max(Math.min(low, high), Math.min(Math.max(low, high), (from + to) / 2)) / long;
    }
    return position;
}

/** A door or window made `wanted` wide: its { position, width }, moved along if it has to be, and no wider than the space it's in, or narrower than `least`. */
export function widenOpening(wall, opening, wanted, least) {
    const line = alongWall(wall), { long, at } = line, was = openingOn(wall, opening, line);
    let whole = Math.max(least, Math.min(long, wanted));
    if (wall.control) {
        // Straight across a curve, never wider than fits on it
        const { width } = openingOn(wall, { ...opening, width: wanted }, line);
        whole = width < wanted - 1 ? width : wanted;
    }
    const room = roomFor(wall, opening, line);
    let most = whole;
    if (wall.openings.length > 1 && long >= 1e-6) {
        const a = at(room.from / long), b = at(room.to / long);
        most = room.to > room.from ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
    }
    // In a space that was too small already it isn't made any narrower than it is, or was asked to be
    const width = whole <= most ? whole : Math.max(least, most, Math.min(opening.width, whole));
    const now = { ...opening, width }, changed = { ...wall, openings: wall.openings.map((o) => (o === opening ? now : o)) };
    now.position = slideOpening(changed, now, opening.position, line);
    // Where a curve is tighter it takes up more of it: then it fills the space
    if (wall.control && holds(room, was) && !holds(room, openingOn(wall, now, line))) return { position: (room.from + room.to) / 2 / long, width: Math.min(width, most) };
    return { position: now.position, width };
}

/**
 * A wall's doors and windows as they are before its ends are moved. `refit()` puts them where they go once they have been:
 * at their share of a longer wall. On a shorter one they keep their distance from each other, while there's bare wall at
 * its ends to lose, and then close up evenly. It's false if they don't fit.
 * Those that overlapped or stuck out already just keep their share, and always fit.
 */
export function holdOpenings(wall) {
    const spots = () => { const line = alongWall(wall); return { long: line.long, on: (list) => list.map((o) => openingOn(wall, o, line)) }; };
    const line = spots(), was = wall.openings.map((opening) => ({ opening, position: opening.position, ...line.on([opening])[0] })).sort((p, q) => p.from + p.to - q.from - q.to);
    const order = was.map((w) => w.opening);
    const ok = () => {
        const { long, on } = spots(), at = on(order);
        return at.every((s, i) => s.from > (i ? at[i - 1].to : 0) - 0.5 && s.to < long + 0.5 && s.width > order[i].width - 1);
    };
    const fit = ok(), space = [...was, { from: line.long }].map((s, i) => Math.max(0, s.from - (i ? was[i - 1].to : 0)));
    const between = space.slice(1, -1).reduce((sum, s) => sum + s, 0), ends = space[0] + space.at(-1);
    return {
        wall,
        refit() {
            was.forEach((w) => { w.opening.position = w.position; });
            const now = spots();
            if (!fit || !order.length || (now.long >= line.long - 1e-6 && ok())) return true;
            // Around a curve each is a little longer or shorter in another place, so it's done again there
            for (let i = 0; i < (wall.control ? 6 : 1); i++) {
                const long = now.on(order).map((s) => s.to - s.from), bare = now.long - long.reduce((sum, l) => sum + l, 0);
                if (bare < -0.5) return false;
                const left = Math.max(0, bare - between), closer = between ? Math.min(1, Math.max(0, bare) / between) : 0;
                let along = ends ? (left * space[0]) / ends : left / 2;
                order.forEach((o, k) => {
                    o.position = (along + long[k] / 2) / now.long;
                    along += long[k] + (k < order.length - 1 ? space[k + 1] * closer : 0);
                });
            }
            return ok();
        },
    };
}

/**
 * Move walls' ends as far as their doors and windows fit: `place(share)` puts them that share of the way, from where they
 * were when `held` (see holdOpenings) at 0 to where they're wanted at 1. Returns the share they got.
 */
export function moveWithin(held, place) {
    const fits = (share) => { place(share); return held.reduce((all, h) => h.refit() && all, true); };
    if (fits(1)) return 1;
    let low = 0, high = 1;
    for (let i = 0; i < 20; i++) {
        const share = (low + high) / 2;
        if (fits(share)) low = share; else high = share;
    }
    fits(low);
    return low;
}

/** A curved wall as short straight pieces { a, b, openings }, each door and window on one its own size. */
export function wallPieces(wall) {
    const line = alongWall(wall), { long, points, ends } = line, flat = [];
    for (const o of wall.openings || []) flat.push({ ...openingOn(wall, o, line), openings: [o] });
    flat.sort((p, q) => p.from - q.from);
    // Two that overlap share a piece
    for (let i = 1; i < flat.length; i++) {
        const p = flat[i - 1], q = flat[i];
        if (q.from >= p.to - 0.01) continue;
        const last = q.to > p.to ? q : p;
        flat.splice(i - 1, 2, { a: p.a, b: last.b, from: p.from, to: last.to, openings: [...p.openings, ...q.openings] });
        i--;
    }
    // The curve between them, with no slivers beside them
    const marks = [], near = long / CURVE_STEPS / 4;
    for (let i = 0; i < points.length; i += 4) {
        const at = ends[i], end = i === 0 || i === points.length - 1;
        if (flat.every(({ from, to }) => (end ? at < from - 0.01 || at > to + 0.01 : at < from - near || at > to + near))) marks.push({ at, x: points[i].x, y: points[i].y });
    }
    for (const { a, b, from, to, openings } of flat) marks.push({ at: from, ...a, openings }, { at: to, ...b });
    marks.sort((p, q) => p.at - q.at);
    return marks.slice(1).map((b, i) => {
        const a = marks[i], openings = a.openings || [], across = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        return {
            a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y },
            openings: openings.map((o) => {
                if (openings.length === 1) return { ...o, position: 0.5, width: across };
                const { x, y, width } = openingOn(wall, o, line);
                return { ...o, position: ((x - a.x) * (b.x - a.x) + (y - a.y) * (b.y - a.y)) / across ** 2, width };
            }),
        };
    });
}

// ── Rooms ──────────────────────────────────────────────────────────────────

/** Closer than this (px, a quarter inch) is the same point. */
const TOUCH = 1;

/** Where along a→b (0..1) p sits, or null if p isn't on that line. */
function alongSegment(p, a, b) {
    const dx = b.x - a.x, dy = b.y - a.y, len2 = dx * dx + dy * dy;
    if (!len2) return null;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)) <= TOUCH ? t : null;
}

/** Where two segments cross, as { t, u } along each, or null (parallel lines never cross). */
function crossing(a, b, c, d) {
    const rx = b.x - a.x, ry = b.y - a.y, sx = d.x - c.x, sy = d.y - c.y;
    const den = rx * sy - ry * sx;
    if (Math.abs(den) < 1e-9 * Math.hypot(rx, ry) * Math.hypot(sx, sy) || !den) return null;
    const t = ((c.x - a.x) * sy - (c.y - a.y) * sx) / den;
    const u = ((c.x - a.x) * ry - (c.y - a.y) * rx) / den;
    return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? { t, u } : null;
}

/**
 * The rooms the walls enclose: [{ points, areaPx, key, cornerIds }].
 *
 * It works from where the walls actually run, not from which corners they
 * share: walls that cross, end on each other or lie on top of each other
 * (plans saved before walls were joined as they're drawn) still make rooms.
 * With a least area for a room, the spaces findSolids gives are left out.
 */
export function findRooms(walls, minAreaPx = 0) {
    return enclosed(walls, minAreaPx).filter((r) => !r.solid && r.areaPx >= minAreaPx);
}

/**
 * The small spaces behind a curve, as across the corner of a crossroads, that nothing opens into: filled in like the
 * walls around them, not rooms. `minAreaPx` is the least area for a room; these are up to five times that.
 */
export const findSolids = (walls, minAreaPx) => (walls.some((w) => w.control) ? enclosed(walls, minAreaPx).filter((r) => r.solid) : []);

function isSolid({ points, areaPx }, walls, minAreaPx) {
    if (areaPx > minAreaPx * 5) return false;
    const within = (x, y) => pointInPolygon(x, y, points), off = TOUCH * 2;
    // The side of a curve its corner was on
    const behind = walls.some((w) => {
        if (!w.control) return false;
        const { x, y } = alongWall(w).at(0.5), dx = w.control.x - x, dy = w.control.y - y, long = Math.hypot(dx, dy);
        return long > off && within(x + dx / long * off, y + dy / long * off);
    });
    return behind && !walls.some((w) => (w.openings || []).some((o) => {
        const { x, y, dx, dy } = openingOn(w, o);
        return within(x - dy * off, y + dx * off) || within(x + dy * off, y - dx * off);
    }));
}

/** Every space the walls enclose that's a room's size or `solid`. */
function enclosed(walls, minAreaPx) {
    const nodes = [];
    const cells = new Map();
    const nodeAt = (p, cornerId) => {
        const gx = Math.floor(p.x / TOUCH), gy = Math.floor(p.y / TOUCH);
        let found = null;
        for (let x = gx - 1; x <= gx + 1 && !found; x++) {
            for (let y = gy - 1; y <= gy + 1 && !found; y++) {
                found = (cells.get(`${x},${y}`) || []).find((n) => Math.hypot(n.x - p.x, n.y - p.y) <= TOUCH) || null;
            }
        }
        if (!found) {
            found = { index: nodes.length, x: p.x, y: p.y, cornerIds: [], next: new Set() };
            nodes.push(found);
            const cell = `${gx},${gy}`;
            if (!cells.has(cell)) cells.set(cell, []);
            cells.get(cell).push(found);
        }
        if (cornerId && !found.cornerIds.includes(cornerId)) found.cornerIds.push(cornerId);
        return found;
    };

    const segments = [];
    for (const wall of walls) {
        nodeAt(wall.start, wall.start.id);
        nodeAt(wall.end, wall.end.id);
        const pts = wallPoints(wall);
        for (let i = 1; i < pts.length; i++) {
            const a = pts[i - 1], b = pts[i];
            segments.push({
                a, b, cuts: [0, 1],
                minX: Math.min(a.x, b.x) - TOUCH, maxX: Math.max(a.x, b.x) + TOUCH,
                minY: Math.min(a.y, b.y) - TOUCH, maxY: Math.max(a.y, b.y) + TOUCH,
            });
        }
    }
    for (let i = 0; i < segments.length; i++) {
        const s = segments[i];
        for (let j = i + 1; j < segments.length; j++) {
            const o = segments[j];
            if (s.maxX < o.minX || o.maxX < s.minX || s.maxY < o.minY || o.maxY < s.minY) continue;
            for (const p of [o.a, o.b]) { const t = alongSegment(p, s.a, s.b); if (t !== null) s.cuts.push(t); }
            for (const p of [s.a, s.b]) { const t = alongSegment(p, o.a, o.b); if (t !== null) o.cuts.push(t); }
            const x = crossing(s.a, s.b, o.a, o.b);
            if (x) { s.cuts.push(x.t); o.cuts.push(x.u); }
        }
    }
    for (const { a, b, cuts } of segments) {
        let prev = null;
        for (const t of cuts.sort((p, q) => p - q)) {
            const node = nodeAt({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
            if (prev && prev !== node) { prev.next.add(node); node.next.add(prev); }
            prev = node;
        }
    }

    // Walls that lead nowhere don't enclose anything.
    const ends = nodes.filter((n) => n.next.size === 1);
    while (ends.length) {
        const n = ends.pop();
        for (const m of n.next) {
            m.next.delete(n);
            if (m.next.size === 1) ends.push(m);
        }
        n.next.clear();
    }

    // Walk each side of each wall, always taking the tightest turn.
    const around = new Map(nodes.map((n) => [n, [...n.next].sort((p, q) => Math.atan2(p.y - n.y, p.x - n.x) - Math.atan2(q.y - n.y, q.x - n.x))]));
    const walked = new Set();
    const rooms = [];
    for (const from of nodes) {
        for (const to of from.next) {
            if (walked.has(`${from.index}>${to.index}`)) continue;
            const loop = [];
            let u = from, v = to;
            do {
                walked.add(`${u.index}>${v.index}`);
                loop.push(u);
                const out = around.get(v);
                const w = out[(out.indexOf(u) - 1 + out.length) % out.length];
                u = v;
                v = w;
            } while (u !== from || v !== to);
            const areaPx = signedArea(loop);
            // The outside of a group of walls is walked the other way round.
            if (areaPx <= 0 || (areaPx < minAreaPx && !walls.some((w) => w.control))) continue;
            const points = loop.filter((p, i) => {
                const a = loop[(i - 1 + loop.length) % loop.length], b = loop[(i + 1) % loop.length];
                const cross = (p.x - a.x) * (b.y - p.y) - (p.y - a.y) * (b.x - p.x);
                return Math.abs(cross) > 1e-6 * Math.hypot(p.x - a.x, p.y - a.y) * Math.hypot(b.x - p.x, b.y - p.y);
            }).map(({ x, y }) => ({ x, y }));
            const solid = minAreaPx > 0 && isSolid({ points, areaPx }, walls, minAreaPx);
            if (areaPx < minAreaPx && !solid) continue;
            rooms.push({ points, areaPx, key: roomKey(points), cornerIds: loop.flatMap((n) => n.cornerIds), ...(solid ? { solid } : {}) });
        }
    }
    // An outline drawn separately around all the rooms (imported plans) isn't a room itself.
    const inner = rooms.map((r) => interiorPoint(r.points));
    return rooms.filter((r) => {
        const within = rooms.filter((o, i) => o !== r && o.areaPx < r.areaPx && pointInPolygon(inner[i].x, inner[i].y, r.points));
        return within.reduce((sum, o) => sum + o.areaPx, 0) < r.areaPx * 0.98;
    });
}

/** The walls with a room on one side only: the outside of the building. */
export function outerWalls(walls, rooms) {
    return walls.filter((wall) => {
        const points = wallPoints(wall), i = Math.floor(points.length / 2);
        const a = points[i - 1], b = points[i], length = Math.hypot(b.x - a.x, b.y - a.y);
        if (!length) return false;
        const x = (a.x + b.x) / 2, y = (a.y + b.y) / 2, off = TOUCH * 4 / length;
        const inside = (side) => rooms.some((r) => pointInPolygon(x - (b.y - a.y) * off * side, y + (b.x - a.x) * off * side, r.points));
        return inside(1) !== inside(-1);
    });
}

/**
 * How far the building reaches each way, along the middle of its outside walls: { left, right, top, bottom }, with
 * `across` and `down` for whether that width or depth is worth giving, as no one wall already does. Null with no rooms.
 */
export function buildingSize(walls, rooms) {
    const outer = outerWalls(walls, rooms);
    if (!outer.length) return null;
    const points = outer.flatMap(wallPoints), xs = points.map((p) => p.x), ys = points.map((p) => p.y);
    const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const said = (long, along, other) => outer.some(({ start: a, end: b, control }) => !control && Math.abs(Math.abs(b[along] - a[along]) - long) < 0.5 && Math.abs(b[other] - a[other]) < 0.5);
    return { left, right, top, bottom, across: !said(right - left, 'x', 'y'), down: !said(bottom - top, 'y', 'x') };
}

/** The walls as straight pieces { a, b, half }, `half` being half how thick each is. */
export const wallEdges = (walls, thicknessOf = (w) => w.thickness || 0) => walls.flatMap((w) => {
    const points = wallPoints(w), half = thicknessOf(w) / 2;
    return points.slice(1).map((b, i) => ({ a: points[i], b, half }));
});

export const boxesMeet = (p, q) => p.left < q.right && p.right > q.left && p.top < q.bottom && p.bottom > q.top;

/** Whether a piece of wall, as thick as it's drawn, goes through a box { left, right, top, bottom }. */
export function edgeCrosses({ a, b, half }, box) {
    let from = 0, to = 1;
    for (const [start, along, low, high] of [[a.x, b.x - a.x, box.left - half, box.right + half], [a.y, b.y - a.y, box.top - half, box.bottom + half]]) {
        if (!along) {
            if (start <= low || start >= high) return false;
            continue;
        }
        const [enter, leave] = [(low - start) / along, (high - start) / along].sort((p, q) => p - q);
        from = Math.max(from, enter);
        to = Math.min(to, leave);
    }
    return from < to;
}

/**
 * What each door takes up when it's open, as boxes: those in `walls`, and those standing on their own, which have a
 * bar `thickness` thick for a wall.
 */
export function doorBoxes(walls, free, { perFoot, thickness }) {
    const inWalls = walls.flatMap((w) => (w.openings || []).map((o) => { const { a, b } = openingOn(w, o); return { door: o, a, b, bar: 0 }; }));
    return [...inWalls, ...free.map((o) => ({ door: o, a: o.start, b: o.end, bar: thickness / 2 }))].filter(({ door }) => door.type === 'door').map(({ door, a, b, bar }) => {
        const long = Math.hypot(b.x - a.x, b.y - a.y) || 1, out = doorShape(door, long, 0, perFoot).out * (door.swingInvert ? -1 : 1) / long;
        const off = { x: (b.y - a.y) * out, y: (a.x - b.x) * out };
        const xs = [a.x, b.x, a.x + off.x, b.x + off.x], ys = [a.y, b.y, a.y + off.y, b.y + off.y];
        return { left: Math.min(...xs) - bar, right: Math.max(...xs) + bar, top: Math.min(...ys) - bar, bottom: Math.max(...ys) + bar };
    });
}

/** What a piece of furniture takes up, turned as it is. */
export function furnitureBox({ x, y, width, height, rotation = 0 }) {
    const turn = rotation * Math.PI / 180, cos = Math.abs(Math.cos(turn)), sin = Math.abs(Math.sin(turn));
    const w = (width * cos + height * sin) / 2, h = (width * sin + height * cos) / 2;
    return { left: x + width / 2 - w, right: x + width / 2 + w, top: y + height / 2 - h, bottom: y + height / 2 + h };
}

/** Whether a piece of furniture, as it's turned, is at all inside a box { left, right, top, bottom }. */
export function pieceInBox(piece, box, perFoot) {
    const { x, y, width, height, typeId, rotation = 0 } = piece, turn = rotation * Math.PI / 180, cos = Math.cos(turn), sin = Math.sin(turn);
    const middle = { x: x + width / 2, y: y + height / 2 }, across = box.right - box.left, down = box.bottom - box.top;
    // The box as the piece sees it, from its middle
    const dx = box.left + across / 2 - middle.x, dy = box.top + down / 2 - middle.y;
    const seen = furnitureBox({ x: dx * cos + dy * sin - across / 2, y: dy * cos - dx * sin - down / 2, width: across, height: down, rotation: -rotation });
    // They're apart only if a line along a side of one of them goes between them
    return furnitureFootprint(typeId, width, height, perFoot).some((r) => {
        const part = { x: r.x - r.width / 2, y: r.y - r.height / 2, width: r.width, height: r.height };
        const at = { x: middle.x + r.x * cos - r.y * sin - r.width / 2, y: middle.y + r.x * sin + r.y * cos - r.height / 2, width: r.width, height: r.height, rotation };
        return boxesMeet(furnitureBox(at), box) && boxesMeet(furnitureBox(part), seen);
    });
}

/**
 * Where the whole building's width goes below it and its depth to its left, past anything there: each is how `long`,
 * its `lines` with their end ticks, and the middle of its text, `turned` to read upward for the depth.
 * @param {ReturnType<typeof buildingSize>} building
 * @param {{ half: number, boxes: Array<{ left, right, top, bottom }>, size: number }} around half the walls' thickness, what's drawn, and the text's size
 */
export function overallLines(building, { half, boxes, size }) {
    if (!building) return [];
    const { left, right, top, bottom, across, down } = building, gap = size * 0.5, text = size * 1.4, tick = size * 0.25, out = [];
    // Outward from the wall, past each thing in the way
    const past = (from, spans) => spans.sort((p, q) => p[0] - q[0]).reduce((at, [near, far]) => (near < at + text && far > at - gap ? far + gap : at), from + half + gap);
    const add = (long, [x1, y1], [x2, y2], more) => out.push({
        long, ...more, lines: [{ x1, y1, x2, y2 }, ...[[x1, y1], [x2, y2]].map(([x, y]) => ({ x1: x - tick, y1: y + tick, x2: x + tick, y2: y - tick }))],
    });
    if (across) {
        const y = past(bottom, boxes.filter((b) => b.right > left && b.left < right).map((b) => [b.top, b.bottom]));
        add(right - left, [left, y], [right, y], { x: (left + right) / 2, y: y + size * 0.8, turned: false });
    }
    if (down) {
        const x = -past(-left, boxes.filter((b) => b.bottom > top && b.top < bottom).map((b) => [-b.right, -b.left]));
        add(bottom - top, [x, top], [x, bottom], { x: x - size * 0.8, y: (top + bottom) / 2, turned: true });
    }
    return out;
}

/** Stairs that leave this floor for the one below. */
export const isDownStairs = (piece) => piece.typeId === 'stairs' && piece.direction === 'down';

/**
 * What to draw in a flight of stairs `w` by `h`, whose steps go along its longer side: the edge of each step
 * ({ x1, y1, x2, y2 }), an `arrow` the way it goes, as path data, and `label`, what it says at the arrow's tail.
 * `back` is the space to clear behind the label, or a step runs through it, and `level` keeps both level on the
 * plan when the stairs are turned by `rotation`.
 */
export function stairsShape(w, h, perFoot, { direction, rotation = 0 } = {}) {
    const along = w >= h, long = along ? w : h, short = along ? h : w, count = Math.max(2, Math.floor(long / (perFoot * 11 / 12))), step = long / count;
    const steps = Array.from({ length: count - 1 }, (_, i) => { const at = (i + 1) * step; return along ? { x1: at, y1: 0, x2: at, y2: h } : { x1: 0, y1: at, x2: w, y2: at }; });
    const cx = w / 2, cy = h / 2, reach = long * 0.3, head = Math.min(short * 0.25, step * 0.6, 12), size = Math.max(6, Math.min(short * 0.28, 14));
    const [x1, y1] = along ? [cx + reach, cy] : [cx, cy - reach];
    const x = along ? cx - reach - size * 0.9 : cx, y = along ? cy : cy + reach + size * 0.9;
    return {
        steps,
        level: `rotate(${-rotation} ${x} ${y})`,
        back: { x: x - size * 0.8, y: y - size * 0.55, width: size * 1.6, height: size * 1.1 },
        arrow: along ? `M ${cx - reach} ${cy} L ${x1} ${cy} M ${x1 - head} ${cy - head * 0.6} L ${x1} ${cy} L ${x1 - head} ${cy + head * 0.6}`
            : `M ${cx} ${cy + reach} L ${cx} ${y1} M ${cx - head * 0.6} ${y1 + head} L ${cx} ${y1} L ${cx + head * 0.6} ${y1 + head}`,
        label: { text: direction === 'down' ? 'DN' : 'UP', size, x, y },
    };
}

/** Which way the arrow on stairs points: before they're turned, right if they're wide, and up the plan if they're tall. */
export function stairsWay({ width, height, rotation = 0 }) {
    const turn = (rotation - (width >= height ? 0 : 90)) * Math.PI / 180;
    return { x: Math.cos(turn), y: Math.sin(turn) };
}

const sharedArea = (p, q) => Math.max(0, Math.min(p.right, q.right) - Math.max(p.left, q.left)) * Math.max(0, Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top));
const areaOfBox = (b) => (b.right - b.left) * (b.bottom - b.top);

/**
 * Stairs drawn over a flight that comes up from the floor below are the top of that flight: they go down, the
 * opposite way. Drawn at about its size they're put right on it, or else they keep the size they were drawn.
 * @param {{ x, y, width, height }} drawn
 * @param {Array} below the furniture on the floor below
 * @param {Array} here the furniture on this floor: a flight that already has its top here isn't given another
 * @returns {object | null} what's different about them, or null if there's no such flight
 */
export function stairsOver(drawn, below, here) {
    const over = (p, q) => sharedArea(p, q) / Math.min(areaOfBox(p), areaOfBox(q)), box = furnitureBox(drawn), tops = here.filter(isDownStairs).map(furnitureBox);
    const [flight] = below.filter((f) => f.typeId === 'stairs' && !isDownStairs(f)).map((f) => ({ f, at: furnitureBox(f) }))
        .filter(({ at }) => over(at, box) > 0.51 && !tops.some((top) => over(at, top) >= 0.5))
        .sort((a, b) => sharedArea(b.at, box) - sharedArea(a.at, box));
    if (!flight) return null;
    const { f, at } = flight, shared = sharedArea(at, box), back = ((f.rotation || 0) + 180) % 360;
    if (shared / (areaOfBox(at) + areaOfBox(box) - shared) >= 0.5) return { direction: 'down', x: f.x, y: f.y, width: f.width, height: f.height, rotation: back };
    const a = stairsWay({ ...drawn, rotation: 0 }), b = stairsWay(f);
    return { direction: 'down', rotation: a.x * b.x + a.y * b.y > 0.01 ? 180 : 0 };
}

const SPOTS = 24; // places to try each way across a room

/**
 * Where in a room to put the middle of its text, `w` by `h`: as near the room's own middle as it's clear of the walls
 * and everything in `things`; if nowhere is, clear of `doors` at least; or else the middle.
 * @param {{ points: Array<{x,y}> }} room
 * @param {{ rooms: Array<{ points: Array<{x,y}> }>, edges: Array, things: Array, doors: Array }} plan
 *   `edges` from wallEdges; `things` (the doors too) and `doors` as boxes { left, right, top, bottom }
 * @returns {{ x: number, y: number, clear: boolean }} `clear` is whether it's clear of all of them
 */
export function roomTextSpot(room, { rooms, edges, things, doors }, w, h) {
    const middle = interiorPoint(room.points), xs = room.points.map((p) => p.x), ys = room.points.map((p) => p.y);
    const all = { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
    const near = (list) => list.filter((t) => boxesMeet(t, all));
    const walls = edges.filter((e) => edgeCrosses(e, all)), size = Math.abs(signedArea(room.points));
    // A room within this one has its own text
    const within = rooms.filter((r) => r !== room && Math.abs(signedArea(r.points)) < size && r.points.some((p) => pointInPolygon(p.x, p.y, room.points)));
    const boxAt = ({ x, y }) => ({ left: x - w / 2, right: x + w / 2, top: y - h / 2, bottom: y + h / 2 });
    const fits = (at) => {
        const box = boxAt(at);
        return box.left >= all.left && box.right <= all.right && box.top >= all.top && box.bottom <= all.bottom && !walls.some((e) => edgeCrosses(e, box))
            && pointInPolygon(at.x, at.y, room.points) && !within.some((r) => pointInPolygon(at.x, at.y, r.points));
    };
    const clearOf = (list) => (at) => { const box = boxAt(at); return !list.some((t) => boxesMeet(t, box)); };
    const [inWay, swings] = [near(things), near(doors)];
    if (fits(middle) && clearOf(inWay)(middle)) return { ...middle, clear: true };
    const across = (all.right - all.left) / SPOTS, down = (all.bottom - all.top) / SPOTS, spots = [{ ...middle }];
    for (let i = 1; i < SPOTS; i++) for (let j = 1; j < SPOTS; j++) spots.push({ x: all.left + i * across, y: all.top + j * down });
    for (const p of spots) p.far = (p.x - middle.x) ** 2 + (p.y - middle.y) ** 2;
    spots.sort((p, q) => p.far - q.far);
    const nearest = (list) => { const clear = clearOf(list); return spots.find((p) => clear(p) && fits(p)); };
    const best = nearest(inWay), { x, y } = best || nearest(swings) || middle;
    return { x, y, clear: !!best };
}

/** The key a room's name is saved under: its middle, rounded. */
export function roomKey(points) {
    const mean = (axis) => Math.round(points.reduce((sum, p) => sum + p[axis], 0) / points.length);
    return `room-${mean('x')}-${mean('y')}`;
}

/**
 * Move each name to its room's new key after the walls changed. A room is
 * recognized by its corners (`before` is the last findRooms result), or
 * failing that by lying where the named room was. Names with no room keep
 * their old key, so a name survives its wall being removed and redrawn.
 */
export function carryRoomNames(names, before, rooms) {
    const out = {};
    const taken = new Set();
    const lost = [];
    const current = new Set(rooms.map((r) => r.key));
    for (const [key, name] of Object.entries(names)) {
        if (current.has(key)) { out[key] = name; taken.add(key); } else lost.push([key, name]);
    }
    for (const [key, name] of lost) {
        const old = before.find((r) => r.key === key);
        const at = roomAnchor(key, old);
        let best = null;
        for (const room of rooms) {
            if (taken.has(room.key)) continue;
            const shared = old ? new Set(old.cornerIds.filter((id) => room.cornerIds.includes(id))).size : 0;
            const inside = !!at && pointInPolygon(at.x, at.y, room.points);
            // More than two: next-door rooms share the two ends of a wall.
            if (!inside && shared < 3) continue;
            const score = shared + (inside ? 1.5 : 0);
            if (!best || score > best.score) best = { room, score };
        }
        if (best) { out[best.room.key] = name; taken.add(best.room.key); } else out[key] = name;
    }
    return out;
}

/**
 * The same for floor and wall finishes. A room split in two keeps its finish
 * in both halves, unlike its name.
 */
export function carryRoomFinishes(finishes, before, rooms) {
    const out = carryRoomNames(finishes, before, rooms);
    const known = new Set(before.map((r) => r.key));
    for (const room of rooms) {
        if (out[room.key] || known.has(room.key)) continue;
        const at = interiorPoint(room.points);
        const from = before.find((r) => finishes[r.key] && pointInPolygon(at.x, at.y, r.points));
        // Not if it's another room that has grown into the finished one
        const wasOther = before.some((r) => r !== from && new Set(r.cornerIds.filter((id) => room.cornerIds.includes(id))).size > 2);
        if (from && !wasOther) out[room.key] = { ...finishes[from.key] };
    }
    return out;
}

function roomAnchor(key, room) {
    if (room) return interiorPoint(room.points);
    const m = key.match(/^room-(-?\d+)-(-?\d+)$/);
    return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
}

/**
 * Drop the names of deleted rooms, so a new room drawn there doesn't get one.
 * A room with most of its corners left only lost a wall, and keeps its name.
 */
export function dropLostRoomNames(names, before, corners) {
    const left = new Set(corners.map((c) => c.id));
    const gone = new Set(before.filter((r) => new Set(r.cornerIds.filter((id) => left.has(id))).size < 3).map((r) => r.key));
    return Object.fromEntries(Object.entries(names).filter(([key]) => !gone.has(key)));
}

// ── Furniture ──────────────────────────────────────────────────────────────

/** How far each arm of an L-shaped piece comes out from the wall, in feet. */
const L_SHAPED = { sectional: 3, 'corner-desk': 2.2 };
const OFF_THE_FLOOR = new Set(['area-rug', 'round-rug', 'chandelier', 'ceiling-fan']);

/** Rugs lie under the rest of the furniture. */
export const isRug = (typeId) => typeId === 'area-rug' || typeId === 'round-rug' || typeId === 'floor-mat';

/** Whether a piece stands in nobody's way: a large rug, or a light on the ceiling. */
export const isOutOfTheWay = (typeId) => OFF_THE_FLOOR.has(typeId);

/**
 * The rectangles a piece covers, from its middle: one, or two for an L-shaped
 * piece, whose corner is at the top left. `foot` is the size of a foot.
 */
export function furnitureFootprint(typeId, width, height, foot = 1) {
    const arm = Math.min((L_SHAPED[typeId] || 0) * foot, width * 0.45, height * 0.45);
    if (!arm) return [{ x: 0, y: 0, width, height }];
    return [
        { x: 0, y: (arm - height) / 2, width, height: arm },
        { x: (arm - width) / 2, y: arm / 2, width: arm, height: height - arm },
    ];
}

// ── Walls ──────────────────────────────────────────────────────────────────

const lengthOf = (wall) => Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y);

/** Split a straight wall at one of the plan's corners. Null if a door or window is in the way. */
export function splitWall(plan, wall, corner, newId) {
    const length = lengthOf(wall);
    const at = Math.hypot(corner.x - wall.start.x, corner.y - wall.start.y);
    const openings = wall.openings || [];
    if (openings.some((o) => Math.abs(o.position * length - at) < o.width / 2 - TOUCH)) return null;

    const { end } = wall;
    const rest = { ...wall, id: newId('wall'), start: corner, end, openings: [] };
    wall.openings = [];
    for (const o of openings) {
        const center = o.position * length;
        if (center > at) rest.openings.push({ ...o, position: (center - at) / (length - at) });
        else wall.openings.push({ ...o, position: center / at });
    }
    wall.end = corner;
    end.walls = end.walls.filter((w) => w !== wall);
    end.walls.push(rest);
    corner.walls.push(wall, rest);
    plan.walls.push(rest);
    return rest;
}

/**
 * Join newly drawn walls to the plan, changing `plan` ({ corners, walls }) in
 * place: a wall that touches or crosses another splits there, and a wall drawn
 * on top of another becomes one wall. So two rooms drawn side by side share a
 * wall, and its door is one door.
 */
export function joinWalls(plan, added, newId) {
    // Corners in the same place are one corner.
    for (const c of [...new Set(added.flatMap((w) => [w.start, w.end]))]) {
        const same = plan.corners.find((o) => o !== c && Math.hypot(o.x - c.x, o.y - c.y) <= TOUCH);
        if (!same) continue;
        for (const w of c.walls) {
            if (w.start === c) w.start = same;
            if (w.end === c) w.end = same;
            if (!same.walls.includes(w)) same.walls.push(w);
        }
        plan.corners = plan.corners.filter((o) => o !== c);
    }

    const todo = [...added];
    while (todo.length) {
        const wall = todo.pop();
        if (wall.control || !plan.walls.includes(wall)) continue;
        for (const other of [...plan.walls]) {
            if (other === wall || other.control) continue;
            const onWall = (c, w) => c !== w.start && c !== w.end && alongSegment(c, w.start, w.end) !== null;

            for (const c of [wall.start, wall.end]) {
                if (onWall(c, other) && splitWall(plan, other, c, newId)) todo.push(wall); // look again at both halves
            }
            const c = [other.start, other.end].find((p) => onWall(p, wall));
            if (c) {
                const rest = splitWall(plan, wall, c, newId);
                if (rest) { todo.push(wall, rest); break; }
            }
            const ends = [wall.start, wall.end, other.start, other.end];
            const x = crossing(wall.start, wall.end, other.start, other.end);
            if (!x) continue;
            const at = { x: wall.start.x + x.t * (wall.end.x - wall.start.x), y: wall.start.y + x.t * (wall.end.y - wall.start.y) };
            if (ends.some((p) => Math.hypot(p.x - at.x, p.y - at.y) <= TOUCH)) continue;
            const corner = { id: newId('corner'), ...at, walls: [] };
            const restOther = splitWall(plan, other, corner, newId);
            const rest = splitWall(plan, wall, corner, newId);
            if (rest || restOther) plan.corners.push(corner);
            if (rest) { todo.push(wall, rest); break; }
        }
    }

    mergeDuplicateWalls(plan);
}

/**
 * Round the corner where two straight walls meet, from a point on one to a point on the other. The walls stay, cut
 * short, with a curved one between them as thick as they are (the thicker, if they differ). Doors and windows stay
 * where they are, or go around the curve with the part of the wall they were on. Any other wall at the corner stays
 * joined: cut short or carried on in its own line to the curve or an end of it, else with a short wall between.
 * @param {(wall: object) => number} thicknessOf
 * @returns {{ curve: object, curves: object[], narrowed: object[], lost: object[] }} the doors and windows with less space than they
 *   need, and those with nowhere to go. `curves` is the curve in its pieces, where other walls meet it
 */
export function roundCorner(plan, corner, [wallA, pointA], [wallB, pointB], newId, thicknessOf) {
    const sides = [[wallA, pointA], [wallB, pointB]].map(([wall, point]) => {
        const from = wall.end === corner, far = from ? wall.start : wall.end; // whether the wall runs to the corner
        const end = { id: newId('corner'), x: point.x, y: point.y, walls: [wall] };
        const long = lengthOf(wall), cut = Math.hypot(point.x - far.x, point.y - far.y);
        // How far each door or window is from the end that stays
        const held = wall.openings.map((o) => ({ o, at: from ? o.position * long : (1 - o.position) * long }));
        wall.openings = [];
        if (from) wall.end = end; else wall.start = end;
        corner.walls = corner.walls.filter((w) => w !== wall);
        return { wall, from, end, long, cut, held };
    });
    const thicker = thicknessOf(wallB) > thicknessOf(wallA) ? wallB : wallA;
    plan.corners.push(sides[0].end, sides[1].end);
    const thick = (wall) => (wall.thickness ? { thickness: wall.thickness } : {});
    const add = (start, end, more) => {
        const wall = { id: newId('wall'), start, end, openings: [], ...more };
        plan.walls.push(wall);
        start.walls.push(wall);
        end.walls.push(wall);
        return wall;
    };

    // The curve, from the corner: (1 - t)² of the way to one end, and t² of the way to the other
    const c = { x: corner.x, y: corner.y }, a = { x: pointA.x - c.x, y: pointA.y - c.y }, b = { x: pointB.x - c.x, y: pointB.y - c.y };
    const pointAt = (t) => ({ x: c.x + (1 - t) ** 2 * a.x + t * t * b.x, y: c.y + (1 - t) ** 2 * a.y + t * t * b.y });
    const NEAR = 10; // closer than this to a joint is at it
    const joints = [{ t: 0, at: sides[0].end }, { t: 1, at: sides[1].end }];
    const jointAt = (t, made) => {
        const p = pointAt(t), near = joints.find(({ at }) => Math.hypot(at.x - p.x, at.y - p.y) < NEAR);
        if (near) return near.at;
        if (!made) plan.corners.push(made = { id: newId('corner'), ...p, walls: [] });
        joints.push({ t, at: made });
        return made;
    };
    /** Where a line from the corner in the direction `d` (one long) meets the curve: `t`, and how `far`. Null if it doesn't. */
    const meets = (d) => {
        const cross = (p, q) => p.x * q.y - p.y * q.x, det = cross(a, b), [longA, longB] = [a, b].map((p) => Math.hypot(p.x, p.y));
        if (Math.abs(det) < 0.01 * longA * longB) return null;
        // Within a couple of degrees of one of the walls is along it
        const toA = cross(d, b) / det, toB = cross(a, d) / det;
        if (toA * longA < -0.035 || toB * longB < -0.035) return null;
        const [ra, rb] = [toA, toB].map((v) => Math.sqrt(Math.max(0, v))), t = rb / (ra + rb), p = pointAt(t);
        return { t, far: Math.hypot(p.x - c.x, p.y - c.y) };
    };
    /** Move a wall's end from the corner to `joint`. Gives back its doors and windows, each with how far it is from the other end. */
    const moveEnd = (wall, joint) => {
        const from = wall.end === corner, long = lengthOf(wall), held = wall.openings.map((o) => ({ o, at: from ? o.position * long : (1 - o.position) * long }));
        wall.openings = [];
        if (from) wall.end = joint; else wall.start = joint;
        corner.walls = corner.walls.filter((w) => w !== wall);
        joint.walls.push(wall);
        return { wall, from, held, cut: lengthOf(wall) };
    };
    const shortened = [], through = []; // `through`: straight walls from an end of the curve back past the corner
    const kept = [];
    let joined = false, behind = false; // `behind`: the walls that go on close off the space behind the curve
    for (const wall of [...corner.walls]) {
        const far = wall.end === corner ? wall.start : wall.end, long = lengthOf(wall), d = { x: (far.x - c.x) / long, y: (far.y - c.y) / long };
        const inside = !wall.control && long ? meets(d) : null;
        if (inside && long > inside.far + NEAR) { shortened.push(moveEnd(wall, jointAt(inside.t))); continue; }
        kept.push({ wall, d, on: !inside && !wall.control && long ? meets({ x: -d.x, y: -d.y }) : null });
        if (!inside) continue;
        // It ends before the curve does: carried on to it
        const joint = jointAt(inside.t, inside.far - long < NEAR ? far : null);
        if (joint !== far) add(far, joint, thick(wall));
        joined = true;
    }
    if (kept.length === 1 && kept[0].on) {
        const { wall, on } = kept[0], joint = jointAt(on.t), { from, held, cut } = moveEnd(wall, joint);
        wall.openings = held.map(({ o, at }) => ({ ...o, position: from ? at / cut : 1 - at / cut }));
        through.push(wall);
    } else {
        for (const { wall, on } of kept) {
            if (!on) continue;
            const joint = jointAt(on.t), side = sides.find(({ end }) => end === joint);
            if (!corner.walls.some((w) => w.start === joint || w.end === joint)) through.push(add(corner, joint, thick(side?.wall || wall)));
            behind = true;
            joined = true;
        }
        if (kept.length && !joined) add(corner, jointAt(0.5), thick(kept[0].wall));
    }
    if (!corner.walls.length) plan.corners = plan.corners.filter((o) => o !== corner);

    joints.sort((p, q) => p.t - q.t);
    const curves = joints.slice(1).map(({ t, at }, i) => {
        const from = joints[i], [u, v] = [(1 - from.t) * (1 - t), from.t * t];
        return add(from.at, at, { control: { x: c.x + u * a.x + v * b.x, y: c.y + u * a.y + v * b.y }, ...thick(thicker) });
    });
    const longs = curves.map((w) => alongWall(w).long), whole = longs.reduce((sum, long) => sum + long, 0);
    /** A place `share` of the way around the whole curve, on the piece that's there, then on the others, nearest first. */
    const onCurve = (o, share, turned) => {
        let start = 0;
        return curves.map((wall, i) => { const at = (share * whole - start) / longs[i]; start += longs[i]; return { wall, at, off: Math.max(0, -at, at - 1) * longs[i] }; })
            .sort((p, q) => p.off - q.off).map(({ wall, at }) => [wall, o, Math.max(0, Math.min(1, at)), turned]);
    };

    /** Put one on a wall near `share` of the way along it, its own width or `narrower`. */
    const put = (wall, o, share, turned, narrower) => {
        const line = alongWall(wall), taken = wall.openings.map((other) => openingOn(wall, other, line));
        const at = share * line.long, needs = (center) => { const { from, to, width } = openingOn(wall, { position: center / line.long, width: o.width }, line); return (to - from) * o.width / (width || 1); };
        const spotNear = (near) => {
            let want = needs(near), spot = null;
            // How much of a curve it takes depends on where it ends up
            for (let i = 0; i < 6; i++) {
                spot = openingSpot({ from: 0, to: line.long, taken, at: near, width: want });
                if (!spot || Math.abs(needs(spot.center) - want) < 0.01) break;
                want = needs(spot.center);
            }
            return spot && { ...spot, whole: spot.width > want * 0.999 };
        };
        const spots = [at, ...taken.flatMap(({ from, to }) => [from, to])].map(spotNear)
            .filter((spot) => spot && (narrower || spot.whole)).sort((p, q) => (narrower ? q.width - p.width : 0) || Math.abs(p.center - at) - Math.abs(q.center - at));
        if (!spots.length) return false;
        const { center, width, whole } = spots[0], [a, b] = [-1, 1].map((way) => line.at((center + way * width / 2) / line.long));
        wall.openings.push({
            ...o, position: center / line.long, width: whole ? o.width : Math.hypot(b.x - a.x, b.y - a.y),
            // Its wall ran the other way: hinged and opening as it was
            ...(turned && o.type === 'door' ? { swingRight: !o.swingRight, swingInvert: !o.swingInvert } : {}),
        });
        return true;
    };
    const narrowed = [], lost = [], waiting = [];
    const back = (wall, from, cut, o, at) => [wall, o, from ? Math.min(1, at / cut) : 1 - Math.min(1, at / cut), false];
    sides.forEach(({ wall, from, end, cut, long, held }, i) => {
        // Where another wall carries on in this one's place, its doors and windows stay in it
        const on = through.find((w) => w.start === end || w.end === end), way = { x: (c.x - end.x) / (long - cut || 1), y: (c.y - end.y) / (long - cut || 1) };
        for (const { o, at } of held) {
            const places = [];
            if (on) {
                const run = lengthOf(on), away = (at - cut) / run, ahead = on.start === end;
                places.push([on, o, Math.max(0, Math.min(1, ahead ? away : 1 - away)), ((on.end.x - on.start.x) * way.x + (on.end.y - on.start.y) * way.y > 0) !== from]);
            }
            const share = Math.max(0, at - cut) / (long - cut || 1) / 2;
            places.push(...onCurve(o, i ? 1 - share : share, i ? from : !from));
            // Nothing should open into the space behind the curve, if there's room elsewhere
            places.splice(at <= cut || (on && behind) ? 0 : places.length, 0, back(wall, from, cut, o, at));
            // One that doesn't have to move goes before any that do
            waiting.push({ o, moves: at + o.width / 2 <= cut || (on && !behind && at - o.width / 2 >= cut) ? 0 : Math.abs(at - cut), places });
        }
    });
    for (const { wall, from, held, cut } of shortened) {
        for (const { o, at } of held) waiting.push({ o, moves: Math.max(0, at + o.width / 2 - cut), places: [back(wall, from, cut, o, at)] });
    }
    for (const { o, places } of waiting.sort((p, q) => p.moves - q.moves)) {
        if (places.some((place) => put(...place))) continue;
        (places.some((place) => put(...place, true)) ? narrowed : lost).push(o);
    }
    return { curve: curves[0], curves, narrowed, lost };
}

/** One wall between two corners: the first drawn stays and takes the other's doors and windows. */
export function mergeDuplicateWalls(plan) {
    const kept = new Map();
    for (const w of plan.walls) {
        const pair = w.control ? w.id : [w.start.id, w.end.id].sort().join('|');
        const first = kept.get(pair);
        if (!first) { kept.set(pair, w); continue; }
        const reversed = first.start !== w.start;
        first.openings.push(...w.openings.map((o) => ({ ...o, position: reversed ? 1 - o.position : o.position })));
    }
    const keep = new Set(kept.values());
    plan.walls = plan.walls.filter((w) => w.start !== w.end && keep.has(w));
    const left = new Set(plan.walls);
    for (const c of plan.corners) c.walls = c.walls.filter((w) => left.has(w));
}

/**
 * Give a straight wall an exact length (px). Its end moves, and with it
 * everything square to the wall there, so the room keeps its right angles and
 * the walls running alongside stretch to match.
 * @returns {boolean} false, with nothing changed, if a wall would shrink away
 *   or no longer hold its doors and windows.
 */
export function resizeWall(wall, length) {
    const now = lengthOf(wall);
    if (wall.control || !(length > 0) || !now) return false;
    const d = { x: (wall.end.x - wall.start.x) / now, y: (wall.end.y - wall.start.y) / now };
    const moving = new Set([wall.end]);
    for (const c of moving) {
        for (const w of c.walls) {
            const l = lengthOf(w) || 1;
            const along = ((w.end.x - w.start.x) * d.x + (w.end.y - w.start.y) * d.y) / l;
            if (w !== wall && Math.abs(along) < 0.01) { moving.add(w.start); moving.add(w.end); }
        }
    }
    if (moving.has(wall.start)) return false;

    const affected = new Set([...moving].flatMap((c) => c.walls));
    const before = new Map([...affected].map((w) => [w, { x: w.end.x - w.start.x, y: w.end.y - w.start.y, length: lengthOf(w), held: w.control && w.openings?.length ? holdOpenings(w) : null }]));
    const by = { x: d.x * (length - now), y: d.y * (length - now) };
    const undo = [];
    const shift = (point, share) => {
        const { x, y } = point;
        undo.push(() => Object.assign(point, { x, y }));
        point.x += by.x * share;
        point.y += by.y * share;
    };
    moving.forEach((c) => shift(c, 1));
    for (const w of affected) if (w.control) shift(w.control, moving.has(w.start) && moving.has(w.end) ? 1 : 0.5);
    for (const [w, was] of before) {
        const l = lengthOf(w);
        const flipped = (w.end.x - w.start.x) * was.x + (w.end.y - w.start.y) * was.y <= 0;
        const needed = (w.openings || []).reduce((sum, o) => sum + o.width, 0);
        if (flipped || l < needed || (was.held && !was.held.refit())) {
            undo.forEach((put) => put());
            for (const { held } of before.values()) held?.refit();
            return false;
        }
    }
    // Doors and windows keep their distance from the end of the wall that stayed, as far as they fit.
    for (const [w, was] of before) {
        const l = lengthOf(w);
        if (w.control || Math.abs(l - was.length) < 1e-6) continue; // around a curve they keep their share of it
        const fromEnd = moving.has(w.start) && !moving.has(w.end);
        for (const o of w.openings || []) {
            const px = fromEnd ? l - (1 - o.position) * was.length : o.position * was.length;
            o.position = Math.max(o.width / 2, Math.min(l - o.width / 2, px)) / l;
        }
        if (l > was.length) continue;
        // On a shorter one the last is pushed back from the end that moved, and any it meets with it
        let room = l;
        for (const o of [...(w.openings || [])].sort((p, q) => (q.position - p.position) * (fromEnd ? -1 : 1))) {
            const from = (fromEnd ? 1 - o.position : o.position) * l, at = Math.max(o.width / 2, Math.min(room - o.width / 2, from));
            o.position = (fromEnd ? l - at : at) / l;
            room = at - o.width / 2;
        }
    }
    return true;
}

// ── Doors and windows ──────────────────────────────────────────────────────

/**
 * An open door drawn on its wall, along the x axis and centered on 0: the leaf
 * standing open from the hinge, and the arc its tip sweeps to the other jamb.
 * A double door has two, each half as wide, that meet in the middle. `leaves` is where each one is hinged.
 */
export function doorSwing(width, hingeRight, double = false) {
    if (double) {
        const half = width / 2;
        return { hinge: -half, leaves: [-half, half], leafEnd: -half, arc: `M ${-half} ${-half} A ${half} ${half} 0 0 1 0 0 A ${half} ${half} 0 0 1 ${half} ${-half}` };
    }
    const hinge = hingeRight ? width / 2 : -width / 2;
    return {
        hinge,
        leaves: [hinge],
        leafEnd: -width,
        arc: `M ${hinge} ${-width} A ${width} ${width} 0 0 ${hingeRight ? 0 : 1} ${-hinge} 0`,
    };
}

/** The kinds of door, by what each is called, a usual width [feet, meters], and the widths in feet it can be. */
export const DOOR_KINDS = {
    swing: { name: 'Door', usual: [3, 0.9], from: 1, to: 4 },
    double: { name: 'Double door', usual: [5, 1.5], from: 4, to: 12 },
    sliding: { name: 'Sliding door', usual: [6, 1.8], from: 4, to: 20 },
    pocket: { name: 'Pocket door', usual: [2.5, 0.8], from: 1, to: 6 },
    bifold: { name: 'Bifold door', usual: [4, 1.2], from: 1.5, to: 16 },
    open: { name: 'Opening', usual: [4, 1.2], from: 1, to: 60 },
};

/** What kind of door this is. Ones without a `kind` swing, on one leaf or two. */
export const doorKind = ({ kind, double }) => (double ? 'double' : Object.hasOwn(DOOR_KINDS, kind) ? kind : 'swing');

/** A ceiling's height in feet unless it's said, and what it can be. */
export const CEILING_FT = 8.5;
export const CEILING_RANGE = [6, 20];
/** A floor's ceiling in feet: what's set, within reason, or else the usual. */
export const ceilingHeight = (set) => (set > 0 ? Math.min(CEILING_RANGE[1], Math.max(CEILING_RANGE[0], set)) : CEILING_FT);

/** How tall each is in feet unless it's said, and how far off the floor. */
const USUAL_HEIGHTS = { door: { height: 80 / 12, sill: 0 }, garage: { height: 7, sill: 0 }, window: { height: 4, sill: 3 } };
export const LEAST_HEIGHT = 0.5;

/** How tall a door or window is and how far off the floor it starts, in feet, always under the `ceiling`: what's set, or else what's usual. */
export function openingHeights({ type, height, sill }, ceiling = CEILING_FT) {
    const usual = USUAL_HEIGHTS[type] || USUAL_HEIGHTS.window;
    const from = type === 'window' ? Math.max(0, Math.min(ceiling - LEAST_HEIGHT, sill ?? usual.sill)) : 0;
    return { sill: from, height: Math.max(LEAST_HEIGHT, Math.min(ceiling - from, height ?? usual.height)) };
}

/** A typed height in feet, 0 included, or null if it isn't one. A bare number over `most` feet, like 80 or 203, is in inches or centimeters. */
export function parseHeight(text, unit, most = 12) {
    const s = String(text).trim();
    if (/^0+([.,]0+)?\s*('|"|ft|in|m|cm)?$/i.test(s)) return 0;
    const feet = parseLength(s, unit);
    return feet > most && /^[\d.,]+$/.test(s) ? parseLength(`${s}${unit === 'm' ? 'cm' : 'in'}`, unit) : feet;
}

const BIFOLD_PAIR = 3.5; // feet: any wider and it folds to both sides

/**
 * What to draw for a door of any kind, along the x axis and centered on 0: its `lines` ([[x, y], [x, y]] each),
 * the `arc` its tip sweeps, the `slot` [from, to] in the wall that it slides into, and how far `out` of the wall it
 * comes, toward -y. `sides` is whether it matters which side it's hinged on or slides to.
 */
export function doorShape(door, width, thickness, perFoot) {
    const kind = doorKind(door), half = width / 2, right = !!door.swingRight, still = { lines: [], arc: '', slot: null, out: 0, sides: false };
    if (kind === 'open') return still;
    if (kind === 'sliding') {
        const y = thickness / 6, over = width * 0.03;
        return { ...still, lines: [[[-half, -y], [over, -y]], [[-over, y], [half, y]]] };
    }
    const jamb = right ? half : -half, way = right ? -1 : 1;
    if (kind === 'pocket') return { ...still, lines: [[[jamb - way * half, 0], [jamb + way * half, 0]]], slot: [jamb - way * width, jamb].sort((p, q) => p - q), sides: true };
    if (kind === 'bifold') {
        const pair = width > BIFOLD_PAIR * perFoot, span = pair ? half : width, out = Math.sqrt(0.5 ** 2 - 0.2 ** 2) * span;
        const lines = (pair ? [[-half, 1], [half, -1]] : [[jamb, way]]).flatMap(([x, to]) => {
            const fold = [x + to * span * 0.2, -out];
            return [[[x, 0], fold], [fold, [x + to * span * 0.4, 0]]];
        });
        return { ...still, lines, out, sides: !pair };
    }
    const { leaves, leafEnd, arc } = doorSwing(width, right, kind === 'double');
    return { ...still, lines: leaves.map((x) => [[x, 0], [x, leafEnd]]), arc, out: -leafEnd, sides: kind === 'swing' };
}

/** Shorter than this (feet) isn't a door or a wall. */
const SLIVER = 0.1;

/**
 * Add free-standing doors and windows to the walls of a 3D plan (in feet:
 * { a, b, thickness, openings }). One drawn on a wall becomes a hole in it;
 * whatever isn't on a wall gets a piece of wall just its own size.
 * @param {Array<{ type: string, start: {x,y}, end: {x,y}, double?: boolean, kind?: string, swingRight?: boolean, out?: boolean }>} free
 */
export function placeFreeOpenings(walls, free, thickness) {
    const out = walls.map((w) => ({ ...w, openings: [...w.openings] }));
    const pieces = [];
    for (const { type, start, end, ...door } of free) {
        const length = Math.hypot(end.x - start.x, end.y - start.y);
        if (!(length > SLIVER)) continue;
        const d = { x: (end.x - start.x) / length, y: (end.y - start.y) / length };
        const covered = [];
        for (const w of out) {
            const l = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
            if (!l) continue;
            const u = { x: (w.b.x - w.a.x) / l, y: (w.b.y - w.a.y) / l };
            const off = (p) => Math.abs((p.x - w.a.x) * u.y - (p.y - w.a.y) * u.x);
            if (Math.max(off(start), off(end)) > w.thickness / 2 + 0.25) continue;
            const along = [start, end].map((p) => (p.x - w.a.x) * u.x + (p.y - w.a.y) * u.y);
            const from = Math.max(0, Math.min(...along)), to = Math.min(l, Math.max(...along));
            if (to - from < SLIVER) continue;
            // Drawn the other way along the wall, it opens to the wall's other side
            const turned = along[0] > along[1] && doorKind(door) !== 'swing' ? { out: !door.out, swingRight: !door.swingRight } : {};
            w.openings.push({ type, position: (from + to) / 2 / l, width: to - from, ...door, ...turned });
            covered.push([from, to].map((t) => (w.a.x + u.x * t - start.x) * d.x + (w.a.y + u.y * t - start.y) * d.y).sort((p, q) => p - q));
        }
        let at = 0;
        for (const [from, to] of [...covered.sort((p, q) => p[0] - q[0]), [length, length]]) {
            if (from - at > SLIVER) {
                const point = (t) => ({ x: start.x + d.x * t, y: start.y + d.y * t });
                pieces.push({ a: point(at), b: point(from), thickness, openings: [{ type, position: 0.5, width: from - at, ...door }] });
            }
            at = Math.max(at, to);
        }
    }
    return [...out, ...pieces];
}

// ── A floor in feet ────────────────────────────────────────────────────────

/** What 3D needs to know of a door or window besides where it is: its heights, and for a door that's more than an open doorway, its kind. */
const lookOf = (o, ft) => ({
    type: o.type,
    ...(o.height == null ? {} : { height: ft(o.height) }), ...(o.sill == null ? {} : { sill: ft(o.sill) }),
    ...(o.type !== 'door' || doorKind(o) === 'swing' ? {} : { ...(o.double ? { double: true } : { kind: o.kind }), swingRight: !!o.swingRight, out: !!o.swingInvert }),
});

/**
 * A whole floor as 3D takes it, in feet: rooms, walls with their openings, furniture.
 * @param {object} floor walls with their `start` and `end` corners, and the rest as saved
 * @param {{ perFoot: number, unit: string, thickness: number, nameRoom?: (plan: object, room: object) => string }} options
 *   `thickness` is of walls without their own; `nameRoom` guesses at a room nobody named
 */
export function planIn3D({ walls, furniture, labels, freeformOpenings, roomNames, roomFinishes, ceiling }, { perFoot, unit, thickness, nameRoom = () => '' }) {
    const ft = (v) => v / perFoot, at = (p) => ({ x: ft(p.x), y: ft(p.y) });
    const plan = {
        rooms: findRooms(walls, perFoot * perFoot * 2).map(({ key, points }) => ({ id: key, key, name: roomNames[key] || '', finish: roomFinishes[key] || null, points: points.map(at) })),
        solids: findSolids(walls, perFoot * perFoot * 2).map(({ points }) => points.map(at)),
        // Only straight walls are built, so a curved one goes over as short pieces
        walls: placeFreeOpenings(walls.flatMap((w) => {
            const pieces = w.control ? wallPieces(w) : [{ a: w.start, b: w.end, openings: w.openings || [] }];
            return pieces.map(({ a, b, openings }, i) => ({
                a: at(a), b: at(b), thickness: ft(w.thickness > 0 ? w.thickness : thickness),
                openings: openings.map((o) => ({ position: o.position, width: ft(o.width), ...lookOf(o, ft) })),
                // The pieces beside a door or window stop at it
                ...(w.control && !openings.length && pieces[i - 1]?.openings.length ? { stopsAtA: true } : {}), ...(w.control && !openings.length && pieces[i + 1]?.openings.length ? { stopsAtB: true } : {}),
            }));
        }), freeformOpenings.map((o) => ({ start: at(o.start), end: at(o.end), ...lookOf(o, ft) })), ft(thickness)),
        unit,
        ceiling: ceilingHeight(ft(ceiling)),
        furniture: furniture.map((f) => ({ typeId: f.typeId, cx: ft(f.x + f.width / 2), cy: ft(f.y + f.height / 2), w: ft(f.width), h: ft(f.height), rotation: f.rotation || 0, ...(isDownStairs(f) && { direction: 'down' }) })),
    };
    // Free labels sitting in an unnamed room name it; otherwise guess from what's in it
    for (const room of plan.rooms) {
        if (room.name) continue;
        const label = labels.find((l) => pointInPolygon(ft(l.x), ft(l.y), room.points));
        room.name = label ? label.text : nameRoom(plan, room);
    }
    return plan;
}

/** A saved plan's floors, lowest first, with their walls joined to their corners. `main` is the one a plan with one floor has. */
export function savedFloors(state) {
    const { floors, ...main } = state;
    const all = Array.isArray(floors) && floors.some((f) => !f.plan) ? floors : [{ id: 'floor-1', name: '1st floor' }];
    return all.map(({ id, name, plan }) => {
        const from = plan || main, corners = new Map(from.corners.map((c) => [c.id, c]));
        return {
            id, name, main: !plan,
            walls: from.walls.map((w) => ({ ...w, start: corners.get(w.startId), end: corners.get(w.endId), openings: w.openings || [] })).filter((w) => w.start && w.end),
            furniture: from.furniture || [], labels: from.labels || [], freeformOpenings: from.freeformOpenings || [],
            roomNames: from.roomNames || {}, roomFinishes: from.roomFinishes || {}, ceiling: from.ceiling,
        };
    });
}
