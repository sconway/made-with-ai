/**
 * Finding the walls in a picture of a floor plan, and the doors, windows and plain openings in them: solid ones, ones drawn as
 * two lines, or failing those, single lines. Level and upright walls only.
 * Plain pixels in and lines out, tested in test/unit/findWalls.test.mjs.
 *
 * Everything is worked out for level walls; upright ones are the same thing
 * with the picture turned over its diagonal.
 */

/** How light the paper is around each spot, `at(x, y)`: what the lighter part of each tile is like, blended between tiles. */
function paperOf(shades, width, height) {
    const tile = Math.max(24, Math.ceil(Math.max(width, height) / 14)), across = Math.ceil(width / tile), down = Math.ceil(height / tile);
    const paper = new Float32Array(across * down);
    for (let ty = 0; ty < down; ty++) for (let tx = 0; tx < across; tx++) {
        const counts = new Uint32Array(256);
        let n = 0;
        for (let y = ty * tile; y < Math.min(height, (ty + 1) * tile); y++) for (let x = tx * tile; x < Math.min(width, (tx + 1) * tile); x++) { counts[shades[y * width + x]]++; n++; }
        let at = 255;
        for (let seen = counts[255]; seen < n * 0.2 && at > 0;) seen += counts[--at];
        paper[ty * across + tx] = at;
    }
    return (x, y) => {
        const v = Math.max(0, Math.min(down - 1, y / tile - 0.5)), y0 = Math.floor(v), y1 = Math.min(down - 1, y0 + 1), fy = v - y0;
        const u = Math.max(0, Math.min(across - 1, x / tile - 0.5)), x0 = Math.floor(u), x1 = Math.min(across - 1, x0 + 1), fx = u - x0;
        return (paper[y0 * across + x0] * (1 - fx) + paper[y0 * across + x1] * fx) * (1 - fy) + (paper[y1 * across + x0] * (1 - fx) + paper[y1 * across + x1] * fx) * fy;
    };
}

/**
 * `ink` is 1 where the picture is darker than the paper around it, however it's lit. `dark` is how marked each spot
 * is (0-1) by whichever color shows it best: a yellow line is as light as paper, but has no blue in it. `shade` is the same by lightness alone.
 */
function inkOf({ data, width, height }) {
    const shades = [0, 1, 2, 3].map(() => new Uint8Array(width * height)), [gray, ...colors] = shades;
    for (let i = 0; i < gray.length; i++) {
        gray[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
        for (let c = 0; c < 3; c++) colors[c][i] = data[i * 4 + c];
    }
    const papers = shades.map(s => paperOf(s, width, height));
    const ink = new Uint8Array(gray.length), dark = new Float32Array(gray.length), shade = new Float32Array(gray.length);
    for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i++) {
        const [plain, ...tinted] = shades.map((s, c) => Math.max(0, 1 - s[i] / (papers[c](x, y) || 1)));
        dark[i] = Math.max(plain, ...tinted);
        shade[i] = plain;
        if (plain > 0.32) ink[i] = 1;
    }
    return { ink, dark, shade, marked: markedOf(dark, width, height), width, height };
}

/** 1 where a spot is plainly marked, or faintly but more than what's right around it, as a pale line in a photo is. */
function markedOf(dark, width, height) {
    const around = 4, sums = new Float64Array((width + 1) * (height + 1)), over = new Float32Array(dark.length);
    for (let y = 0; y < height; y++) for (let x = 0, row = 0; x < width; x++) { row += dark[y * width + x]; sums[(y + 1) * (width + 1) + x + 1] = sums[y * (width + 1) + x + 1] + row; }
    const counts = new Uint32Array(1001);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const x0 = Math.max(0, x - around), x1 = Math.min(width, x + around + 1), y0 = Math.max(0, y - around), y1 = Math.min(height, y + around + 1), i = y * width + x;
        over[i] = dark[i] - (sums[y1 * (width + 1) + x1] - sums[y0 * (width + 1) + x1] - sums[y1 * (width + 1) + x0] + sums[y0 * (width + 1) + x0]) / ((x1 - x0) * (y1 - y0));
        counts[Math.min(1000, Math.abs(over[i]) * 1000 | 0)]++;
    }
    // Clear of the grain, going by what half the picture is under
    let grain = 0;
    for (let seen = counts[0]; seen < dark.length / 2 && grain < 1000;) seen += counts[++grain];
    const least = Math.max(0.045, Math.min(0.2, grain / 1000 * 4)), marked = new Uint8Array(dark.length);
    for (let i = 0; i < dark.length; i++) if (dark[i] > 0.2 || over[i] > least) marked[i] = 1;
    return marked;
}

function turned({ width, height, ...maps }) {
    const over = (from) => {
        const to = new from.constructor(from.length);
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) to[x * height + y] = from[y * width + x];
        return to;
    };
    return { ...Object.fromEntries(Object.entries(maps).map(([name, map]) => [name, over(map)])), width: height, height: width };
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
 * The door that fills a wall from `a` to `b`, or null: { type: 'door', hinge: 'a' | 'b', side: -1 | 1, a, b, score }.
 * `a` is the left (or top) end, and it opens toward lower (-1) or higher (1) positions across the wall.
 * `leaf` is how long the door itself is, without its frame, or null for one with two leaves.
 * `sure` asks for a clear drawing of one, for when it's a guess where its sides are.
 */
function doorIn(view, { at, thickness }, a, b, sure = false) {
    const { marked, width, height } = view, wide = b - a, steps = 24;
    const inked = (x, y) => x >= 0 && y >= 0 && x < width && y < height && marked[Math.round(y) * width + Math.round(x)] === 1;
    // The arc its tip sweeps, and the leaf standing open. Hinged on the wall's middle or either face.
    const swing = (hinge, way, side, foot, reach) => {
        let arc = 0, leaf = 0;
        for (let i = 1; i <= steps; i++) {
            const turn = (0.06 + 0.86 * i / steps) * Math.PI / 2, cos = Math.cos(turn), sin = Math.sin(turn);
            if ([-1.5, -0.5, 0.5, 1.5].some(d => inked(hinge + way * (reach + d) * cos, at + foot + side * (reach + d) * sin))) arc++;
            else if (i - arc > steps * (sure ? 0.13 : 0.3)) return 0; // too much missing already
        }
        for (let i = 1; i <= steps; i++) {
            const out = reach * (0.15 + 0.8 * i / steps);
            if ([-2, -1, 0, 1, 2].some(d => inked(hinge + d, at + foot + side * out))) leaf++;
        }
        // With nothing much inside: wood grain, a hatched floor or a shadow has marks everywhere
        let inside = 0;
        for (const far of [0.3, 0.45, 0.6, 0.75]) for (const turn of [0.3, 0.55, 0.8, 1.05, 1.3]) if (inked(hinge + way * reach * far * Math.cos(turn), at + foot + side * reach * far * Math.sin(turn))) inside++;
        if (inside > 7) return 0;
        return leaf >= (sure ? steps * 0.75 : 0) && arc * 2 + leaf >= steps * 2 ? (arc * 2 + leaf) / steps : 0;
    };
    const feet = [0, -thickness / 2, thickness / 2], sizes = sure ? [0.97, 1.02] : [0.9, 0.94, 0.97, 1, 1.03, 1.06];
    let best = null;
    const consider = (hinge, side, score) => { if (score > (best?.score || 0)) best = { type: 'door', hinge, side, a, b, score }; };
    for (const side of [-1, 1]) for (const foot of feet) for (const by of sizes) {
        consider('a', side, swing(a, 1, side, foot, wide * by));
        consider('b', side, swing(b, -1, side, foot, wide * by));
    }
    if (best) return best;
    // Two leaves that meet in the middle
    for (const side of [-1, 1]) for (const foot of feet) for (const by of sizes) {
        const left = swing(a, 1, side, foot, wide / 2 * by);
        if (left) consider('a', side, Math.min(left, swing(b, -1, side, foot, wide / 2 * by)));
    }
    return best && { ...best, two: true };
}

/** How long a door's leaf is, going by the arc its tip sweeps: its opening is often drawn wider, to take a frame. */
function leafOf({ marked, width, height }, { at, thickness }, { a, b, hinge, side }) {
    const wide = b - a, way = hinge === 'a' ? 1 : -1, steps = 30;
    const inked = (x, y) => x >= 0 && y >= 0 && x < width && y < height && marked[Math.round(y) * width + Math.round(x)] === 1;
    let most = 0, fits = [];
    for (const foot of [0, -thickness / 2, thickness / 2]) for (let inset = 0; inset <= wide * 0.2; inset++) for (let reach = wide * 0.7; reach <= wide * 1.08; reach += 0.5) {
        let arc = 0;
        for (let i = 1; i <= steps; i++) {
            const turn = (0.06 + 0.86 * i / steps) * Math.PI / 2;
            if (inked((way > 0 ? a : b) + way * (inset + reach * Math.cos(turn)), at + foot + side * reach * Math.sin(turn))) arc++;
        }
        if (arc > most) { most = arc; fits = []; }
        if (arc === most) fits.push(reach);
    }
    return most >= steps * 0.7 ? fits.reduce((p, q) => p + q, 0) / fits.length : null;
}

/** The longest line along a wall between `a` and `b`, as [from, to]. A wall drawn as two lines has those itself, so there it takes one between them. */
function lineIn({ dark, width, height }, { at, thickness, hollow }, a, b) {
    const inked = (x, y) => y >= 0 && y < height && x >= 0 && x < width && dark[Math.round(y) * width + x] > 0.2;
    const spread = Math.ceil(thickness * (hollow ? 0.25 : 0.7));
    let best = [a, a];
    for (let off = -spread; off <= spread; off++) {
        for (let x = Math.ceil(a) + 2, from = -1, last = -1; x <= b - 2 + 3; x++) {
            if (x < b - 2 && (inked(x, at + off) || inked(x, at + off + 1))) { if (from < 0) from = x; last = x; }
            else if (from >= 0 && x - last > 2) { if (last - from > best[1] - best[0]) best = [from, last + 1]; from = -1; }
        }
    }
    return best;
}

/** The doors and windows drawn between two ends of a wall, none of them narrower than `least`. `sure` takes only a clear drawing of a door. */
function openingsIn(view, wall, a, b, least, sure = false) {
    const wide = b - a;
    if (wide < least * 0.8) return [];
    // The best door there is with these much cut off the ends
    const best = (cuts, clear) => cuts.filter(([p, q]) => wide - p - q >= least * 0.8).map(([p, q]) => doorIn(view, wall, a + p, b - q, clear)).reduce((p, q) => (q && q.score > (p?.score || 0) ? q : p), null);
    const upTo = (most) => Array.from({ length: Math.floor(most / 2) + 1 }, (_, i) => i * 2);
    const frames = upTo(Math.min(wide * 0.15, least * 0.4));
    const [from, to] = lineIn(view, wall, a, b), filled = to - from >= (wide - 4) * 0.9;
    // It fills the gap, or all but its frame. With lines all the way across, it's a window unless a door is plain to see
    let door = best([[0, 0]], sure || filled) || best(frames.flatMap(p => frames.map(q => [p, q])), sure || filled || wall.thin);
    if (!door && filled) return [{ type: 'window', a, b }];
    // Or it's at one end, beside a bit of wall too short to have been seen or a window
    if (!door) door = best(upTo(wide * 0.7).slice(1).flatMap(p => frames.flatMap(q => [[p, q], [q, p]])), true);
    if (door) return [...(door.a - a > least * 1.5 ? openingsIn(view, wall, a, door.a, least) : []), door, ...(b - door.b > least * 1.5 ? openingsIn(view, wall, door.b, b, least) : [])];
    // Among thin lines, one that stops partway could be anything
    return !wall.thin && to - from >= Math.max(least * 1.5, wide * 0.5) ? [{ type: 'window', a: from, b: to }] : [];
}

/** Whether a gap in a wall has next to nothing in it, so it's a way through and not a bit of wall that something is drawn over. */
function isClear({ marked, width, height }, { at, thickness }, a, b) {
    const deep = Math.max(1, Math.round(thickness * 0.35));
    let all = 0, inked = 0;
    for (let y = Math.max(0, Math.round(at) - deep); y <= Math.min(height - 1, Math.round(at) + deep); y++) for (let x = Math.ceil(a) + 3; x < b - 3; x++) { all++; inked += marked[y * width + x]; }
    return all > 0 && inked < all * 0.08;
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

/** The thickness in the middle, by length, of [length, thickness] pieces: a window drawn in a wall can be the longest piece, and thinner. */
function mostly(pieces) {
    const sorted = [...pieces].sort((p, q) => p[1] - q[1]), half = pieces.reduce((n, [length]) => n + length, 0) / 2;
    let sum = 0;
    return sorted.find(([length]) => (sum += length) >= half)[1];
}

/**
 * How thick a wall is from face to face, to a fraction of a pixel, going by many cuts across it away from its openings.
 * A face that's drawn as a line is in the middle of the line, so an outlined wall is thinner than its ink by the width of one.
 */
function facesOf({ shade, width, height }, wall) {
    const middle = (list) => list.sort((p, q) => p - q)[list.length >> 1];
    const far = Math.ceil(wall.thickness * 0.5 + 3), cuts = [];
    for (let i = 1; i < 80; i++) {
        const x = Math.round(wall.a + (wall.b - wall.a) * i / 80);
        if (x < 0 || x >= width || wall.openings.some(o => x > o.a - 3 && x < o.b + 3)) continue;
        const cut = Array.from({ length: far * 2 + 1 }, (_, k) => { const y = Math.round(wall.at) + k - far; return y >= 0 && y < height ? shade[y * width + x] : 0; });
        const inside = middle(cut.slice(far - 1, far + 2)), peaks = [Math.max(...cut.slice(0, far)), Math.max(...cut.slice(far + 1))], faint = Math.min(...peaks);
        if (faint < 0.2) continue;
        // One of its lines can fall between two pixels, and be fainter
        const outlined = Math.max(...peaks) - inside > 0.12 && faint - inside > 0.05, peak = outlined ? Math.max(...peaks) : faint;
        // The outermost spots as dark as the wall is, and how much of each spot from there out is covered
        const least = Math.max(inside * 0.9, peak * 0.5), first = cut.findIndex(d => d >= least), last = cut.findLastIndex(d => d >= least);
        const share = (k) => Math.min(1, (cut[k] || 0) / peak), ends = share(first) + share(last) + share(first - 1) + share(last + 1);
        // The lines are what's darker than the wall is inside, and at least a pixel: thinner ones are blurred into what's beside them
        const lines = outlined && Math.max(1, cut.slice(first, last + 1).reduce((n, d) => n + Math.max(0, Math.min(1, (d - inside) / (peak - inside))), 0) / 2);
        cuts.push(last - first - 1 + ends - (outlined ? lines : 0));
    }
    const thick = cuts.length > 5 ? middle(cuts) : wall.thickness;
    return thick > wall.thickness * 0.6 && thick < wall.thickness * 1.15 ? thick : wall.thickness; // or something else is drawn against it
}

/** Make one wall of pieces in a row, where a door or window is between them, and take ends across one that's beside a corner. */
function bridged(walls, crossing, { thickness, gap, far, least, thin, look, clear }) {
    const out = [];
    const meets = (end, at) => crossing.some(c => touches(end, at, c, thickness * 1.2));
    for (const wall of [...walls].sort((p, q) => p.a - q.a)) {
        const before = out.filter(w => Math.abs(w.at - wall.at) <= Math.max(2, thickness * 0.6) && wall.a - w.b <= far && wall.b > w.a).sort((p, q) => q.b - p.b)[0];
        if (before) {
            const openings = wall.a - before.b < thickness ? [] : look(before, before.b, wall.a, wall.a - before.b > gap);
            // A corridor between two rooms' corners is no doorway, unless there's a door in it
            const corridor = meets(before.b, before.at) && meets(wall.a, wall.at);
            // With nothing in it, it's an opening. A wide one has to be between two pieces of what's plainly the same wall,
            // and among thin lines each piece has to run on to another wall, as furniture's don't
            const rooted = !thin || meets(before.a, before.at) && meets(wall.b, wall.at);
            if (!openings.length && !corridor && rooted && wall.a - before.b >= least && clear(before, before.b, wall.a)
                && (wall.a - before.b <= gap || Math.abs(before.at - wall.at) <= 1.5 && Math.abs(before.thickness - wall.thickness) <= 2)) openings.push({ type: 'opening', a: before.b, b: wall.a });
            if (openings.length || wall.a - before.b < thickness * 2 || wall.a - before.b <= gap && !corridor) {
                const [p, q] = [before.b - before.a, wall.b - wall.a];
                before.openings.push(...openings);
                before.at = (before.at * p + wall.at * q) / (p + q);
                before.pieces.push([q, wall.thickness]);
                before.thickness = mostly(before.pieces);
                before.b = Math.max(before.b, wall.b);
                continue;
            }
        }
        out.push({ ...wall, openings: [], pieces: [[wall.b - wall.a, wall.thickness]] });
    }
    for (const wall of out) {
        delete wall.pieces;
        for (const [end, way] of [['a', -1], ['b', 1]]) {
            if (meets(wall[end], wall.at)) continue;
            // A short piece that's on no wall at its far end either may be lettering
            const held = meets(wall[end === 'a' ? 'b' : 'a'], wall.at);
            if (!held && wall.b - wall.a < gap) continue;
            const reach = crossing.filter(c => wall.at >= c.a - thickness && wall.at <= c.b + thickness).map(c => ({ c, face: c.at - way * c.thickness / 2 }))
                .filter(({ face }) => (face - wall[end]) * way > thickness && (face - wall[end]) * way <= far).sort((p, q) => (p.face - q.face) * way)[0];
            const span = reach && [wall[end], reach.face].sort((p, q) => p - q), openings = reach ? look(wall, ...span, !held) : [];
            if (!openings.length) continue;
            wall.openings.push(...openings);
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
 * `thickness` is from face to face, and null for walls drawn as single lines, and `line` is how thick the line is.
 * @param {{ data: Uint8ClampedArray, width: number, height: number }} picture as getImageData gives it, its plan level; about 1200 pixels across is plenty
 * Doors and windows are { type, a, b }, from `a` to `b` along the wall in the picture; a door has `hinge`, `side`, `double` and `leaf` as well (see doorIn).
 * @returns {Array<{ x1: number, y1: number, x2: number, y2: number, thickness: number | null, line?: number, openings: Array<object> }>}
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
    const across = (view) => {
        const like = (wall) => ({ at: wall.at, thickness: single ? size * 0.014 : wall.thickness, thin: runs !== solid, hollow: runs !== solid && !single });
        return {
            thickness: Math.max(thickness, slack), gap, far: size * 0.2, least: size * 0.03, thin: runs !== solid,
            look: (wall, a, b, sure) => openingsIn(view, like(wall), a, b, size * 0.03, sure), clear: (wall, a, b) => isClear(view, like(wall), a, b),
        };
    };
    [level, upright] = [bridged(level, upright, across(views[0])), bridged(upright, level, across(views[1]))];
    // A solid wall that stops just short of another meets it, with a dimension's mark or some lettering over its end: nobody could walk through there
    const near = runs === solid ? thickness * 2.2 : slack;
    [level, upright] = [joined(level, upright, near), joined(upright, level, near)];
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
    const wide = (w, view) => (single ? { thickness: null, line: w.thickness } : { thickness: facesOf(view, w) });
    const openings = (w, view) => w.openings.map(({ score, two, ...o }) => (o.type === 'door' ? { ...o, double: !!two, leaf: two ? null : leafOf(view, w, o) } : o));
    return [
        ...level.map(w => ({ x1: w.a, y1: w.at, x2: w.b, y2: w.at, ...wide(w, views[0]), openings: openings(w, views[0]) })),
        ...upright.map(w => ({ x1: w.at, y1: w.a, x2: w.at, y2: w.b, ...wide(w, views[1]), openings: openings(w, views[1]) })),
    ];
}
