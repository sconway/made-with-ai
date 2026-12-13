/**
 * Tap to select: which outline a tap picks. The outlines come from
 * POST /api/segment (lib/segment.js); here each is a small grid of hits
 * (`bits`, `gw` × `gh`, 1 = inside) so a tap can be looked up at once.
 *
 *   - The smallest thing under the finger is picked first: a pillow before
 *     the sofa it sits on.
 *   - Tapping inside what's selected steps out to the next bigger thing
 *     there (the pillow → all the pillows → the sofa), and past the biggest,
 *     lets go.
 *   - Things found more than once (a wall in three panels, six pillows) also
 *     get a group, "All walls", between the single ones and anything bigger.
 *   - The model cuts what sits on a thing out of its outline: the sofa's
 *     outline has holes where its pillows are, so a tap on a pillow isn't on
 *     the sofa. A bigger outline that surrounds the tapped thing is still a
 *     step out, and comes with everything it surrounds ("Sofa" = the sofa and
 *     its pillows). A wall, floor or ceiling comes alone: the art on a wall
 *     isn't part of it.
 *
 * No DOM: unit-tested in test/unit/segments.test.mjs.
 */

/** Outlines that overlap this much are the same thing found twice (a cabinet door as "door" and "cabinet"). */
export const SAME_THING_IOU = 0.85;

/** Outlines smaller than this share of the photo are dropped (specks, a sliver of a frame). */
export const MIN_AREA = 0.0015;

const PLURALS = { shelf: 'shelves', artwork: 'art', countertop: 'countertops' };

/** "sofa" → "Sofa"; a group → "All sofas". */
export function displayLabel(seg) {
    const label = String(seg?.label || 'area');
    if (seg?.group) return `All ${PLURALS[label] || `${label}s`}`;
    return label.charAt(0).toUpperCase() + label.slice(1);
}

/** Share of the grid that's inside, and the box around it (fractions of the photo). */
export function maskStats(bits, gw, gh) {
    let n = 0, x0 = gw, y0 = gh, x1 = -1, y1 = -1;
    for (let y = 0; y < gh; y++) {
        for (let x = 0; x < gw; x++) {
            if (!bits[y * gw + x]) continue;
            n++;
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
        }
    }
    if (!n) return { area: 0, box: null };
    return { area: n / (gw * gh), box: { left: x0 / gw, top: y0 / gh, right: (x1 + 1) / gw, bottom: (y1 + 1) / gh } };
}

function iou(a, b) {
    let both = 0, either = 0;
    for (let i = 0; i < a.length; i++) {
        if (a[i] && b[i]) both++;
        if (a[i] || b[i]) either++;
    }
    return either ? both / either : 0;
}

/**
 * Drop specks and repeats. Order matters: the earlier of two outlines of the
 * same thing is kept (the server lists surfaces first).
 * @param {Array<{ id: string, label: string, bits: Uint8Array, gw: number, gh: number }>} segs
 */
export function cleanSegments(segs) {
    const kept = [];
    for (const s of segs) {
        const { area, box } = maskStats(s.bits, s.gw, s.gh);
        if (area < MIN_AREA) continue;
        const seg = { ...s, area, box };
        if (kept.some((k) => k.gw === seg.gw && k.gh === seg.gh && iou(k.bits, seg.bits) >= SAME_THING_IOU)) continue;
        kept.push(seg);
    }
    return kept;
}

/** A thing covering more than this share of a surface is the surface found under another name, not something in front of it. */
export const CUT_MAX_SHARE = 0.5;

/**
 * The model's wall outline runs over what's in front of the wall (the French
 * doors, a framed print), and a wall is what gets painted. Each wall, floor
 * and ceiling has the things found over it cut out: `bits` lose them, and
 * `cut` lists their ids so the full-size mask can lose them too.
 * Run before groupSegments, so "All walls" is made of the cut walls.
 * @param {Array<{ id: string, label: string, bits: Uint8Array, gw: number, gh: number, area: number }>} segs  from cleanSegments
 */
export function cutFromSurfaces(segs) {
    const things = segs.filter((t) => !t.group && !SURFACES.has(t.label));
    if (!things.length) return segs;
    return segs.map((s) => {
        if (s.group || !SURFACES.has(s.label)) return s;
        const n = s.area * s.gw * s.gh;
        const bits = Uint8Array.from(s.bits);
        const cut = [];
        for (const t of things) {
            if (t.gw !== s.gw || t.gh !== s.gh) continue;
            let both = 0;
            for (let i = 0; i < bits.length; i++) if (t.bits[i] && s.bits[i]) both++;
            if (!both || both / n > CUT_MAX_SHARE) continue;
            for (let i = 0; i < bits.length; i++) if (t.bits[i]) bits[i] = 0;
            cut.push(t.id);
        }
        if (!cut.length) return s;
        return { ...s, bits, cut, ...maskStats(bits, s.gw, s.gh) };
    });
}

/** A group for each label found more than once: "All walls". */
export function groupSegments(segs) {
    const byLabel = new Map();
    for (const s of segs) {
        if (s.group) continue;
        if (!byLabel.has(s.label)) byLabel.set(s.label, []);
        byLabel.get(s.label).push(s);
    }
    const groups = [];
    for (const [label, members] of byLabel) {
        if (members.length < 2) continue;
        const { gw, gh } = members[0];
        if (members.some((m) => m.gw !== gw || m.gh !== gh)) continue;
        const bits = new Uint8Array(gw * gh);
        for (const m of members) for (let i = 0; i < bits.length; i++) if (m.bits[i]) bits[i] = 1;
        groups.push({ id: `all-${label}`, label, group: true, members: members.map((m) => m.id), bits, gw, gh, ...maskStats(bits, gw, gh) });
    }
    return [...segs, ...groups];
}

/** Whether a point (fractions of the photo) is inside an outline. */
export function hits(seg, x, y) {
    if (!(x >= 0 && x < 1 && y >= 0 && y < 1)) return false;
    return !!seg.bits[Math.floor(y * seg.gh) * seg.gw + Math.floor(x * seg.gw)];
}

/** A bigger outline surrounds a smaller one when this share of the ring just outside it is inside the bigger one. */
export const SURROUND_SHARE = 0.4;
const RING = 2; // grid cells

/** Surfaces: things lie on them, but aren't part of them. */
const SURFACES = new Set(['wall', 'floor', 'ceiling']);

/** A wall, floor or ceiling (what gets painted, and what's asked for first). */
export const isSurface = (label) => SURFACES.has(label);

/**
 * Furniture: where it meets a wall, the wall's outline follows the furniture
 * (a sofa's back, a lamp), so it isn't drawn as a straight line there. Doors,
 * windows, their frames, the fireplace, art and shelves are the room's own
 * straight edges.
 */
const FURNITURE = new Set(['sofa', 'chair', 'table', 'bed', 'lamp', 'plant', 'pillow', 'rug', 'curtain', 'cabinet']);
export const isFurniture = (label) => FURNITURE.has(label);

/** Openings and their trim: four-sided, so they're cut from a wall as clean shapes. */
const OPENINGS = new Set(['window', 'door', 'door frame', 'window frame']);
export const isOpening = (label) => OPENINGS.has(label);

/** Cells just outside an outline (within RING cells of it), cached on the outline. */
function ring(seg) {
    if (seg._ring) return seg._ring;
    const { bits, gw, gh, box } = seg;
    const out = [];
    if (box) {
        const x0 = Math.max(0, Math.floor(box.left * gw) - RING), x1 = Math.min(gw - 1, Math.ceil(box.right * gw) + RING);
        const y0 = Math.max(0, Math.floor(box.top * gh) - RING), y1 = Math.min(gh - 1, Math.ceil(box.bottom * gh) + RING);
        for (let y = y0; y <= y1; y++) {
            for (let x = x0; x <= x1; x++) {
                if (bits[y * gw + x]) continue;
                let near = false;
                for (let dy = -RING; dy <= RING && !near; dy++) {
                    const yy = y + dy;
                    if (yy < 0 || yy >= gh) continue;
                    for (let dx = -RING; dx <= RING; dx++) {
                        const xx = x + dx;
                        if (xx >= 0 && xx < gw && bits[yy * gw + xx]) { near = true; break; }
                    }
                }
                if (near) out.push(y * gw + x);
            }
        }
    }
    seg._ring = out;
    return out;
}

/** Whether `outer` surrounds `inner` (a sofa its pillow). `bits` and `box` stand in for outer's own (outer with what's on it). */
export function surrounds(outer, inner, { bits = outer.bits, box = outer.box, share = SURROUND_SHARE, margin = 0.05 } = {}) {
    if (outer === inner || outer.group || outer.area <= inner.area || outer.gw !== inner.gw || outer.gh !== inner.gh) return false;
    const b = box, c = inner.box;
    if (!b || !c || c.left < b.left - margin || c.right > b.right + margin || c.top < b.top - margin || c.bottom > b.bottom + margin) return false;
    const r = ring(inner);
    if (!r.length) return false;
    let n = 0;
    for (const i of r) if (bits[i]) n++;
    return n / r.length >= share;
}

/** What's on a thing is gathered in passes: a pillow on a pillow on the sofa is on the sofa. */
const ON_IT_SHARE = 0.3;
const ON_IT_PASSES = 3;
/** A pillow can hang over the sofa's edge. */
const ON_IT_MARGIN = 0.15;

/** A thing with everything on it: the sofa and its pillows. Cached on the thing. */
function withWhatsOnIt(outer, segs) {
    if (outer._withOn) return outer._withOn;
    const bits = Uint8Array.from(outer.bits);
    const on = [];
    let { box } = outer;
    for (let pass = 0; pass < ON_IT_PASSES; pass++) {
        const more = segs.filter((t) => !t.group && t !== outer && !on.includes(t) && !SURFACES.has(t.label) && surrounds(outer, t, { bits, box, share: ON_IT_SHARE, margin: ON_IT_MARGIN }));
        if (!more.length) break;
        for (const t of more) for (let i = 0; i < bits.length; i++) if (t.bits[i]) bits[i] = 1;
        on.push(...more);
        ({ box } = maskStats(bits, outer.gw, outer.gh));
    }
    outer._withOn = { id: `${outer.id}+on`, label: outer.label, members: [outer.id, ...on.map((t) => t.id)], bits, gw: outer.gw, gh: outer.gh, ...maskStats(bits, outer.gw, outer.gh) };
    return outer._withOn;
}

/**
 * Everything under a point, smallest first (a single thing before a group of
 * the same size), then the things that surround the smallest of them.
 */
export function candidatesAt(segs, x, y) {
    const under = segs.filter((s) => hits(s, x, y));
    if (!under.length) return [];
    const order = (a, b) => a.area - b.area || Number(!!a.group) - Number(!!b.group);
    under.sort(order);
    const smallest = under[0];
    // A sofa comes with its pillows; a wall or floor comes alone (painting
    // the wall must not repaint the art on it).
    const around = segs
        .filter((s) => !s.group && !under.includes(s) && surrounds(s, smallest))
        .map((s) => (SURFACES.has(s.label) ? s : withWhatsOnIt(s, segs)));
    return [...under, ...around].sort(order);
}

/**
 * What a tap does, given what's selected.
 * @param {Array<{ id: string }>} candidates  from candidatesAt
 * @param {Set<string>} selected  ids selected now
 * @returns {{ remove: string[], add: string|null }}
 */
export function nextTap(candidates, selected) {
    if (!candidates.length) return { remove: [], add: null };
    let top = -1;
    candidates.forEach((c, i) => { if (selected.has(c.id)) top = i; });
    if (top === -1) return { remove: [], add: candidates[0].id };
    const remove = candidates.filter((c) => selected.has(c.id)).map((c) => c.id);
    return { remove, add: top + 1 < candidates.length ? candidates[top + 1].id : null };
}

/** "Sofa", "Sofa and wall", "Sofa, wall and rug", "5 things". */
export function selectionText(labels) {
    const names = [...new Set(labels.filter(Boolean))];
    if (!names.length) return '';
    if (names.length > 3) return `${names.length} things`;
    const lower = names.map((n, i) => (i === 0 ? n : n.charAt(0).toLowerCase() + n.slice(1)));
    return lower.length === 1 ? lower[0] : `${lower.slice(0, -1).join(', ')} and ${lower[lower.length - 1]}`;
}
