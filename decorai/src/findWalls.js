/**
 * Finding the walls in a picture of a floor plan, and the doors and windows in them: solid ones, ones drawn as
 * two lines, or failing those, single lines. Level and upright walls only.
 * Plain pixels in and lines out, tested in test/unit/findWalls.test.mjs.
 *
 * Everything is worked out for level walls; upright ones are the same thing
 * with the picture turned over its diagonal.
 */

/** 1 where the picture is darker than the paper around it, however it's lit. */
function inkOf({ data, width, height }) {
    const gray = new Uint8Array(width * height);
    for (let i = 0; i < gray.length; i++) gray[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
    // The paper: what the lighter part of each tile is like, blended between tiles
    const tile = Math.max(24, Math.ceil(Math.max(width, height) / 14)), across = Math.ceil(width / tile), down = Math.ceil(height / tile);
    const paper = new Float32Array(across * down);
    for (let ty = 0; ty < down; ty++) for (let tx = 0; tx < across; tx++) {
        const counts = new Uint32Array(256);
        let n = 0;
        for (let y = ty * tile; y < Math.min(height, (ty + 1) * tile); y++) for (let x = tx * tile; x < Math.min(width, (tx + 1) * tile); x++) { counts[gray[y * width + x]]++; n++; }
        let at = 255;
        for (let seen = counts[255]; seen < n * 0.2 && at > 0;) seen += counts[--at];
        paper[ty * across + tx] = at;
    }
    const ink = new Uint8Array(gray.length), dark = new Float32Array(gray.length);
    for (let y = 0; y < height; y++) {
        const v = Math.max(0, Math.min(down - 1, y / tile - 0.5)), y0 = Math.floor(v), y1 = Math.min(down - 1, y0 + 1), fy = v - y0;
        for (let x = 0; x < width; x++) {
            const u = Math.max(0, Math.min(across - 1, x / tile - 0.5)), x0 = Math.floor(u), x1 = Math.min(across - 1, x0 + 1), fx = u - x0;
            const light = (paper[y0 * across + x0] * (1 - fx) + paper[y0 * across + x1] * fx) * (1 - fy) + (paper[y1 * across + x0] * (1 - fx) + paper[y1 * across + x1] * fx) * fy;
            dark[y * width + x] = Math.max(0, 1 - gray[y * width + x] / light);
            if (dark[y * width + x] > 0.32) ink[y * width + x] = 1;
        }
    }
    return { ink, dark, width, height };
}

function turned({ ink, dark, width, height }) {
    const out = new Uint8Array(ink.length), shade = new Float32Array(ink.length);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) { out[x * height + y] = ink[y * width + x]; shade[x * height + y] = dark[y * width + x]; }
    return { ink: out, dark: shade, width: height, height: width };
}

/** Only the ink in level runs at least `least` long; breaks of a pixel or two don't count. */
function levelRuns({ ink, width, height }, least) {
    const out = new Uint8Array(ink.length);
    for (let y = 0; y < height; y++) {
        let from = -1, last = -1;
        for (let x = 0; x <= width; x++) {
            if (x < width && ink[y * width + x]) { if (from < 0) from = x; last = x; }
            else if (from >= 0 && (x - last > 2 || x === width)) {
                if (last - from + 1 >= least) out.fill(1, y * width + from, y * width + last + 1);
                from = -1;
            }
        }
    }
    return { ink: out, width, height };
}

/** The bands of ink in each column, [top, bottom) pairs. */
function bandsAt({ ink, width, height }, x) {
    const bands = [];
    for (let y = 0, from = -1; y <= height; y++) {
        const on = y < height && ink[y * width + x];
        if (on && from < 0) from = y;
        if (!on && from >= 0) { bands.push([from, y]); from = -1; }
    }
    return bands;
}

/** How much level line there is of each thickness, and how much with each distance between two lines. */
function measure(runs, most) {
    const thick = new Float32Array(most + 1), pairs = new Float32Array(most + 1);
    for (let x = 0; x < runs.width; x++) {
        const bands = bandsAt(runs, x);
        bands.forEach(([a, b], i) => {
            if (b - a <= most) thick[b - a]++;
            const next = bands[i + 1];
            if (next && next[1] - a <= most && next[0] - b >= 2) pairs[next[1] - a]++;
        });
    }
    return { thick, pairs };
}

/** The thickness most of the walls have, or 0: the peak, wider ones counting for more by `ink`, if there's enough of it. */
function usual(counts, from, enough, ink = 0.5) {
    let best = 0, most = 0;
    for (let t = from; t < counts.length; t++) {
        const near = counts[t - 1] + counts[t] + (counts[t + 1] || 0);
        if (near * t ** ink > most) { most = near * t ** ink; best = t; }
    }
    let total = 0;
    for (let t = Math.ceil(best * 0.7); t <= Math.min(counts.length - 1, best * 1.5); t++) total += counts[t];
    return total >= enough ? best : 0;
}

/** Fill between two lines that make a wall. */
function filled(runs, thickness) {
    const ink = runs.ink.slice();
    for (let x = 0; x < runs.width; x++) {
        const bands = bandsAt(runs, x), taken = new Set();
        // The likeliest pair first: furniture beside a wall has a line close to it too
        bands.slice(1).map((b, i) => ({ i, off: Math.abs(Math.log((b[1] - bands[i][0]) / thickness)) })).filter(p => p.off < 0.55).sort((p, q) => p.off - q.off).forEach(({ i }) => {
            if (taken.has(i) || taken.has(i + 1)) return;
            taken.add(i).add(i + 1);
            for (let y = bands[i][1]; y < bands[i + 1][0]; y++) ink[y * runs.width + x] = 1;
        });
    }
    return { ...runs, ink };
}

/** Level strips of ink that keep their thickness and don't wander: { a, b, at, thickness }. */
function strips(runs, thinnest, thickest, least) {
    const done = [];
    let open = [];
    const close = (s) => {
        if (s.b - s.a + 1 < least) return;
        s.sizes.sort((p, q) => p - q);
        s.middles.sort((p, q) => p - q);
        done.push({ a: s.a, b: s.b + 1, at: s.middles[s.middles.length >> 1], thickness: s.sizes[s.sizes.length >> 1] });
    };
    for (let x = 0; x < runs.width; x++) {
        const next = [];
        for (const [top, bottom] of bandsAt(runs, x)) {
            const size = bottom - top, middle = (top + bottom) / 2;
            if (size < thinnest || size > thickest) continue;
            const fits = open.find(s => !s.taken && x - s.b <= 3 && Math.abs(s.middle - middle) <= Math.max(1.5, thinnest * 0.5));
            const strip = fits || { a: x, middles: [], sizes: [], middle };
            strip.taken = true;
            strip.b = x;
            strip.middle = strip.middle * 0.8 + middle * 0.2;
            strip.middles.push(middle);
            strip.sizes.push(size);
            next.push(strip);
        }
        for (const s of open) if (!next.includes(s)) { if (x - s.b > 3) close(s); else next.push(s); }
        for (const s of next) s.taken = false;
        open = next;
    }
    open.forEach(close);
    return done;
}

const touches = (end, at, wall, slack) => Math.abs(wall.at - end) <= slack && at >= wall.a - slack && at <= wall.b + slack;

/**
 * What's drawn between two ends of a wall: { type: 'door', hinge: 'a' | 'b', side: -1 | 1 }, { type: 'window' }, or null.
 * `a` is the left (or top) end, and the door opens toward lower (-1) or higher (1) positions across the wall.
 */
function openingIn(view, wall, a, b, least, doorOnly = false) {
    const { dark, width, height } = view, { at, thickness, hollow } = wall;
    const wide = b - a, inked = (x, y) => x >= 0 && y >= 0 && x < width && y < height && dark[Math.round(y) * width + Math.round(x)] > 0.2;
    if (wide < least * 0.8) return null;
    // A door: the arc its tip sweeps, and the leaf standing open. Hinged on the wall's middle or either face.
    let best = null;
    const swing = (hinge, way, side, foot, reach) => {
        let arc = 0, leaf = 0;
        const steps = 24;
        for (let i = 1; i <= steps; i++) {
            const turn = (0.06 + 0.86 * i / steps) * Math.PI / 2, cos = Math.cos(turn), sin = Math.sin(turn);
            if ([-1.5, -0.5, 0.5, 1.5].some(d => inked(hinge + way * (reach + d) * cos, at + foot + side * (reach + d) * sin))) arc++;
            else if (i - arc > steps * 0.3) return { arc: 0, leaf: 0 }; // too much missing already
            const out = reach * (0.15 + 0.8 * i / steps);
            if ([-2, -1, 0, 1, 2].some(d => inked(hinge + d, at + foot + side * out))) leaf++;
        }
        return { arc: arc / steps, leaf: leaf / steps };
    };
    const feet = [0, -thickness / 2, thickness / 2], sizes = [0.9, 0.94, 0.97, 1, 1.03, 1.06];
    for (const hinge of ['a', 'b']) for (const side of [-1, 1]) for (const foot of feet) for (const by of sizes) {
        const { arc, leaf } = swing(hinge === 'a' ? a : b, hinge === 'a' ? 1 : -1, side, foot, wide * by);
        const score = arc * 2 + leaf;
        if (arc >= 0.7 && score >= 2 && score > (best?.score || 0)) best = { type: 'door', hinge, side, score };
    }
    if (!best) {
        // Two leaves that meet in the middle
        for (const side of [-1, 1]) for (const foot of feet) for (const by of sizes) {
            const both = [swing(a, 1, side, foot, wide / 2 * by), swing(b, -1, side, foot, wide / 2 * by)];
            if (both.every(({ arc, leaf }) => arc >= 0.7 && arc * 2 + leaf >= 2)) best = { type: 'door', hinge: 'a', side, score: 3 };
        }
    }
    if (best) return { type: 'door', hinge: best.hinge, side: best.side, a, b, score: best.score };
    if (doorOnly) return null;
    // A window: lines all the way across. A wall drawn as two lines has those itself, so there it takes one between them.
    const spread = Math.ceil(thickness * (hollow ? 0.25 : 0.7));
    for (let off = -spread; wide >= least && off <= spread; off++) {
        let hits = 0;
        for (let x = Math.ceil(a) + 2; x < b - 2; x++) if (inked(x, at + off) || inked(x, at + off + 1)) hits++;
        if (hits >= (b - a - 4) * 0.9) return { type: 'window', a, b };
    }
    // The bit of wall between a door and a corner may be too short to have been seen: a door at either end of the gap
    let part = null;
    for (let cut = 2; cut <= wide * 0.6 && wide - cut >= least; cut += 2.5) {
        for (const door of [openingIn(view, wall, a, b - cut, least, true), openingIn(view, wall, a + cut, b, least, true)]) {
            if (door && door.score > (part?.score || 0)) part = door;
        }
    }
    return part;
}

/** Windows drawn within a wall that has no gap for them: a line down the middle of a double wall, or one on each side of a single one. */
function windowsAlong({ dark, width, height }, wall, single, size) {
    const inked = (x, y) => y >= 0 && y < height && dark[y * width + x] > 0.2, y = Math.round(wall.at);
    const found = [], least = single ? size * 0.03 : Math.max(size * 0.035, wall.thickness * 2);
    const offsets = single ? Array.from({ length: Math.round(size * 0.012) - 2 }, (_, i) => i + 3) : [0];
    for (const off of offsets) {
        const on = (x) => (single ? [-off, off].every(d => inked(x, y + d) || inked(x, y + d + Math.sign(d))) : inked(x, y) || inked(x, y - 1));
        for (let x = Math.ceil(wall.a), from = -1, miss = 0; x <= wall.b; x++) {
            if (x < wall.b - 1 && x < width && on(x)) { if (from < 0) from = x; miss = 0; }
            else if (from >= 0 && (++miss > 1 || x >= wall.b - 1)) {
                const to = x - miss + 1;
                if (to - from >= least && to - from <= size * 0.2 && !found.some(o => o.a < to && o.b > from)) found.push({ type: 'window', a: from, b: to });
                from = -1; miss = 0;
            }
        }
    }
    return found;
}

/** Make one wall of pieces in a row, where a door or window is between them, and take ends across one that's beside a corner. */
function bridged(walls, crossing, { thickness, gap, far, look }) {
    const out = [];
    const meets = (end, at) => crossing.some(c => touches(end, at, c, thickness * 1.2));
    for (const wall of [...walls].sort((p, q) => p.a - q.a)) {
        const before = out.filter(w => Math.abs(w.at - wall.at) <= Math.max(2, thickness * 0.6) && wall.a - w.b <= far && wall.b > w.a).sort((p, q) => q.b - p.b)[0];
        if (before) {
            const opening = wall.a - before.b < thickness ? null : look(before, before.b, wall.a);
            // A corridor between two rooms' corners is no doorway, unless there's a door in it
            // Nor is a wide gap with nothing in it
            if (opening || wall.a - before.b < thickness * 2 || wall.a - before.b <= gap && !(meets(before.b, before.at) && meets(wall.a, wall.at))) {
                const [p, q] = [before.b - before.a, wall.b - wall.a];
                if (opening) before.openings.push(opening);
                before.at = (before.at * p + wall.at * q) / (p + q);
                before.thickness = p > q ? before.thickness : wall.thickness;
                before.b = Math.max(before.b, wall.b);
                continue;
            }
        }
        out.push({ ...wall, openings: [] });
    }
    for (const wall of out) {
        for (const [end, way] of [['a', -1], ['b', 1]]) {
            if (meets(wall[end], wall.at)) continue;
            const reach = crossing.filter(c => wall.at >= c.a - thickness && wall.at <= c.b + thickness).map(c => ({ c, face: c.at - way * c.thickness / 2 }))
                .filter(({ face }) => (face - wall[end]) * way > thickness && (face - wall[end]) * way <= far).sort((p, q) => (p.face - q.face) * way)[0];
            const span = reach && [wall[end], reach.face].sort((p, q) => p - q), opening = reach && look(wall, ...span);
            if (!opening) continue;
            wall.openings.push(opening);
            wall[end] = reach.face;
        }
    }
    return out;
}

/** Take each end to the middle of the wall it runs into. */
function joined(walls, crossing, slack) {
    return walls.map((wall) => {
        const [a, b] = [wall.a, wall.b].map((end) => {
            const near = crossing.filter(c => touches(end, wall.at, c, slack + c.thickness / 2)).sort((p, q) => Math.abs(p.at - end) - Math.abs(q.at - end))[0];
            return near ? near.at : end;
        });
        return { ...wall, a, b };
    }).filter(w => w.b - w.a > slack);
}

/** Leave out short ones without enough ends on another wall: among single lines, open doors, and what only hung on them. */
function closed(level, upright, slack, short, ends = 2) {
    for (let before = -1; before !== level.length + upright.length;) {
        before = level.length + upright.length;
        const held = (w, crossing) => w.b - w.a > short || [w.a, w.b].filter(end => crossing.some(c => touches(end, w.at, c, slack))).length >= ends;
        [level, upright] = [level.filter(w => held(w, upright)), upright.filter(w => held(w, level))];
    }
    return [level, upright];
}

/** Leave out what isn't part of the building: groups of walls much smaller than the biggest. */
function connected(level, upright, slack) {
    const all = [...level.map(w => ({ w, level: true })), ...upright.map(w => ({ w, level: false }))], group = all.map((_, i) => i);
    const root = (i) => { while (group[i] !== i) i = group[i]; return i; };
    all.forEach((p, i) => all.forEach((q, j) => {
        if (!p.level || q.level) return;
        const { w } = p, c = q.w;
        if (c.at >= w.a - slack && c.at <= w.b + slack && w.at >= c.a - slack && w.at <= c.b + slack) group[root(i)] = root(j);
    }));
    const size = new Map();
    all.forEach(({ w }, i) => size.set(root(i), (size.get(root(i)) || 0) + w.b - w.a));
    const most = Math.max(0, ...size.values()), members = (i) => all.filter((_, j) => root(j) === root(i)).length;
    const keep = all.filter((_, i) => size.get(root(i)) >= most * 0.2 && members(i) > 1);
    return [keep.filter(k => k.level).map(k => k.w), keep.filter(k => !k.level).map(k => k.w)];
}

/**
 * The walls in a picture of a floor plan, along their middles, in the picture's pixels.
 * `thickness` is null for walls drawn as single lines.
 * @param {{ data: Uint8ClampedArray, width: number, height: number }} picture as getImageData gives it, its plan level; about 1200 pixels across is plenty
 * Doors and windows are { type, a, b }, from `a` to `b` along the wall in the picture; a door has `hinge` and `side` as well (see openingIn).
 * @returns {Array<{ x1: number, y1: number, x2: number, y2: number, thickness: number | null, openings: Array<object> }>}
 */
export function findWalls(picture) {
    const ink = inkOf(picture), views = [ink, turned(ink)], size = Math.max(picture.width, picture.height);
    const most = Math.round(size * 0.05), enough = size * 0.8;
    const sum = (key, lists) => lists[0][key].map((n, i) => n + lists[1][key][i]);

    // Solid walls stand out from thin lines; two lines a wall's width apart are next
    const long = views.map(v => levelRuns(v, size * 0.03)), sizes = long.map(v => measure(v, most));
    const line = usual(sum('thick', sizes), 1, 0) || 1;
    let thickness = usual(sum('thick', sizes), Math.max(4, Math.round(size * 0.0055)), enough), runs = null, single = false;
    const solid = thickness ? views.map(v => levelRuns(v, thickness * 2)) : null;
    if (solid) runs = solid;
    else {
        // Going by long lines only: the treads of a stair are a wall's width apart too
        thickness = usual(sum('pairs', views.map(v => measure(levelRuns(v, size * 0.1), Math.round(size * 0.03)))), Math.max(4, Math.round(size * 0.005)), enough / 2, 0);
        if (thickness) {
            runs = views.map(v => filled(levelRuns(v, thickness * 1.6), thickness)); // down to the stubs beside doors
            // Windows and beds are two lines as well, but not for as far
            const far = (list, from, to) => list.flatMap(v => strips(v, from, to, size * 0.1)).reduce((n, s) => n + s.b - s.a, 0);
            const both = far(runs, thickness * 0.55, thickness * 1.6);
            const least = thickness > size * 0.022 ? 0.5 : 0.35; // of the long lines; that wide, they're more likely furniture
            if (both < enough || both * 2 < far(long, 1, thickness * 0.5) * least) thickness = 0;
        }
        if (!thickness) {
            single = true;
            thickness = line;
            runs = views.map(v => levelRuns(v, size * 0.022));
        }
    }
    const least = single ? size * 0.024 : thickness * 2;
    let [level, upright] = runs.map(v => strips(v, single ? 1 : Math.max(3, thickness * 0.45), single ? thickness * 2.5 + 2 : thickness * 1.8, least));

    if (single) {
        // Walls are drawn heavier than furniture, when there's a difference
        const weigh = (list, { dark, width, height }) => list.map((w) => {
            const y = Math.round(w.at);
            let sum = 0;
            for (let x = Math.ceil(w.a); x < w.b; x++) for (let d = -3; d <= 3; d++) if (y + d >= 0 && y + d < height) sum += dark[(y + d) * width + x];
            return { ...w, weight: sum / (w.b - w.a) };
        });
        [level, upright] = [weigh(level, views[0]), weigh(upright, views[1])];
        const heavy = [...level, ...upright].sort((p, q) => q.b - q.a - p.b + p.a).slice(0, 8).map(w => w.weight).sort((p, q) => p - q);
        const lightest = (heavy[heavy.length >> 1] || 0) * 0.65;
        [level, upright] = [level.filter(w => w.weight > lightest), upright.filter(w => w.weight > lightest)];
    }

    const gap = single ? size * 0.07 : Math.min(size * 0.12, thickness * 11), slack = single ? size * 0.008 : thickness * 0.8;
    const across = (view) => ({ thickness: Math.max(thickness, slack), gap, far: size * 0.2, look: (wall, a, b) => openingIn(view, { at: wall.at, thickness: single ? size * 0.014 : wall.thickness, hollow: runs !== solid && !single }, a, b, size * 0.03) });
    [level, upright] = [bridged(level, upright, across(views[0])), bridged(upright, level, across(views[1]))];
    [level, upright] = [joined(level, upright, slack), joined(upright, level, slack)];
    if (runs !== solid) [level, upright] = closed(level, upright, slack + 1, size * (single ? 0.15 : 0.4), single ? 2 : 1);
    // Lines beside a wall, such as a counter's front, look like another; walls are never that close
    const close = single ? size * 0.014 : thickness * 2.2;
    const alone = (list) => list.filter(w => !list.some(o => o !== w && o.b - o.a > w.b - w.a && Math.abs(o.at - w.at) < close && Math.min(o.b, w.b) - Math.max(o.a, w.a) > (w.b - w.a) * 0.7));
    if (runs !== solid) [level, upright] = [alone(level), alone(upright)];
    [level, upright] = connected(level, upright, slack + 1);
    if (runs !== solid) {
        for (const [walls, view] of [[level, views[0]], [upright, views[1]]]) for (const wall of walls) {
            for (const o of windowsAlong(view, wall, single, size)) if (!wall.openings.some(p => p.a < o.b && p.b > o.a)) wall.openings.push(o);
        }
    }
    const wide = (w) => (single ? null : w.thickness);
    return [
        ...level.map(w => ({ x1: w.a, y1: w.at, x2: w.b, y2: w.at, thickness: wide(w), openings: w.openings.map(({ score, ...o }) => o) })),
        ...upright.map(w => ({ x1: w.at, y1: w.a, x2: w.at, y2: w.b, thickness: wide(w), openings: w.openings.map(({ score, ...o }) => o) })),
    ];
}
