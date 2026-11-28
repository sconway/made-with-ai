/**
 * "Shop what's in the picture": the pieces a vision model sees in a version,
 * turned into store searches and markers on the image (COMPETITIVE_PLAN.md,
 * Phase 1 items 5 and 7, without a product catalogue yet).
 *
 * The server asks Claude (POST /api/shop/pieces) for each piece's box in the
 * photo's pixels and turns the answer into fractions with piecesFromPixels(); the client keeps the result on the version, lists each
 * piece in Shop this look with buildPieceList(), and places a numbered marker
 * on the image with markerPosition(). The searches stay honest: "pieces like
 * these", never "this exact sofa". Each piece can also be changed: its box
 * becomes the painted area of "Edit one thing" (pieceEditBox, boxStrokes).
 *
 * Plain data, shared by server.js and main.js; unit-tested in
 * test/unit/shopPieces.test.mjs.
 */

import { RETAILERS, DEFAULT_RETAILERS, retailerLink } from './shop.js';

/** Pieces listed at most: the same cap as the picks-based list. */
export const MAX_PIECES = 8;

/**
 * What the model is asked. Claude places things by the photo's pixels, so it
 * is told the photo's size and answers with a box in pixels;
 * piecesFromPixels() turns that into the fractions the app uses.
 * @param {number} width @param {number} height  the photo as sent, in pixels
 */
export function shopPiecesSystem(width, height) {
    return `You list the furniture and decor in an interior design photo so a shopper can search stores for similar pieces.
The photo is ${width} pixels wide and ${height} pixels tall.
List up to ${MAX_PIECES} of the most prominent pieces a person could buy: furniture, rugs, lighting, wall art, mirrors, curtains, large plants in planters, large decor. Not walls, floors, ceilings, windows, doors, radiators or anything built in.
type: one or two plain words for what it is ("sofa", "floor lamp", "coffee table").
description: 3 to 7 words a shopper would type into a store's search: color, material and shape, then the type. No brand names.
box: the piece's bounding box in pixels of this photo, from its top left corner: left, top, right, bottom. Tight around the whole visible piece, including legs and base.
Most prominent first. List each piece once; a set of matching chairs is one piece: box the chair nearest the viewer.`;
}

/** The answer's shape (structured output: the model can't reply otherwise). */
export const SHOP_PIECES_SCHEMA = {
    type: 'object',
    additionalProperties: false,
    required: ['pieces'],
    properties: {
        pieces: {
            type: 'array',
            items: {
                type: 'object',
                additionalProperties: false,
                required: ['type', 'description', 'box'],
                properties: {
                    type: { type: 'string' },
                    description: { type: 'string' },
                    box: {
                        type: 'object',
                        additionalProperties: false,
                        required: ['left', 'top', 'right', 'bottom'],
                        properties: {
                            left: { type: 'integer' },
                            top: { type: 'integer' },
                            right: { type: 'integer' },
                            bottom: { type: 'integer' },
                        },
                    },
                },
            },
        },
    },
};

/**
 * The model's answer in pixels, as pieces in fractions of the photo: the box
 * divided by the photo's size, the marker at the box's center. Cleaned by
 * parsePieces like any other answer.
 * @param {unknown} raw parsed JSON from the model ({ pieces: [{ type, description, box: { left, top, right, bottom } }] })
 * @param {number} width @param {number} height  the photo as sent, in pixels
 */
export function piecesFromPixels(raw, width, height) {
    if (!(width > 0) || !(height > 0)) return [];
    const list = Array.isArray(raw?.pieces) ? raw.pieces : [];
    const pieces = list.map((p) => {
        const b = p?.box || {};
        const n = (v, size) => {
            const f = Number(v) / size;
            return Number.isFinite(f) ? Math.min(1, Math.max(0, f)) : null;
        };
        let [l, t, r, bt] = [n(b.left, width), n(b.top, height), n(b.right, width), n(b.bottom, height)];
        if ([l, t, r, bt].some((v) => v === null)) return { type: p?.type, description: p?.description };
        // Corners given the wrong way round are still the same box.
        if (r < l) [l, r] = [r, l];
        if (bt < t) [t, bt] = [bt, t];
        return { type: p?.type, description: p?.description, x: (l + r) / 2, y: (t + bt) / 2, box: [l, t, r, bt] };
    });
    return parsePieces({ pieces });
}

const clean = (s, max) => String(s ?? '')
    .replace(/[\r\n\t"`<>{}[\]\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

const unit = (n) => {
    const v = Number(n);
    return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : null;
};

const round3 = (n) => Number(n.toFixed(3));

/**
 * A box the model gave, if it's usable: four numbers in order, some size, and
 * around the piece's center (a box elsewhere is a box for something else).
 */
function parseBox(raw, x, y) {
    if (!Array.isArray(raw) || raw.length !== 4) return null;
    const [l, t, r, b] = raw.map(unit);
    if ([l, t, r, b].some((v) => v === null)) return null;
    if (r - l < 0.01 || b - t < 0.01) return null;
    const slack = 0.05;
    if (x < l - slack || x > r + slack || y < t - slack || y > b + slack) return null;
    return [round3(l), round3(t), round3(r), round3(b)];
}

/**
 * The model's answer, made safe and small: known shape only, short plain
 * text, positions in 0..1, duplicates and empties dropped.
 * @param {unknown} raw parsed JSON from the model
 * @returns {Array<{ type: string, description: string, x: number, y: number, box: number[]|null }>}
 */
export function parsePieces(raw) {
    const list = Array.isArray(raw?.pieces) ? raw.pieces : [];
    const seen = new Set();
    const out = [];
    for (const p of list) {
        const type = clean(p?.type, 30).toLowerCase();
        let description = clean(p?.description, 80).toLowerCase();
        const x = unit(p?.x);
        const y = unit(p?.y);
        if (!type || x === null || y === null) continue;
        if (!description) description = type;
        if (!description.includes(type.split(' ').pop())) description = `${description} ${type}`;
        if (seen.has(description)) continue;
        seen.add(description);
        out.push({ type, description, x: round3(x), y: round3(y), box: parseBox(p?.box, x, y) });
        if (out.length >= MAX_PIECES) break;
    }
    return out;
}

const sentence = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Shop rows for the pieces, in the shape buildShopList returns, so the panel
 * and the design sheet take either.
 * @param {Array<{ type: string, description: string }>} pieces
 * @param {{ retailers?: Array }} config from parseShopConfig
 */
export function buildPieceList(pieces, config) {
    const retailers = config?.retailers?.length ? config.retailers : DEFAULT_RETAILERS.map((id) => ({ id }));
    const rows = (pieces || []).slice(0, MAX_PIECES).map((p, i) => ({
        id: `piece-${i + 1}`,
        label: sentence(p.description),
        query: p.description,
        links: retailers
            .map((r) => ({ retailer: r.id, name: RETAILERS[r.id]?.name, url: retailerLink(r, p.description) }))
            .filter((l) => l.url),
    }));
    return { fromPicks: false, fromImage: true, style: null, rows };
}

/** The line under the heading for a list read from the picture. */
export const PIECES_HINT = 'What’s in this picture. These are store searches for similar pieces, not the exact ones.';

/**
 * Where the image's pixels sit inside its box, as object-fit draws them.
 * @param {number} boxW @param {number} boxH  the <img> element's size
 * @param {number} natW @param {number} natH  the image's natural size
 * @param {'contain'|'cover'|'fill'|string} fit
 * @returns {{ left: number, top: number, width: number, height: number }}
 */
export function imageContentRect(boxW, boxH, natW, natH, fit) {
    if (!natW || !natH || !boxW || !boxH || fit === 'fill' || (fit !== 'contain' && fit !== 'cover')) {
        return { left: 0, top: 0, width: boxW, height: boxH };
    }
    const scale = fit === 'contain' ? Math.min(boxW / natW, boxH / natH) : Math.max(boxW / natW, boxH / natH);
    const width = natW * scale;
    const height = natH * scale;
    return { left: (boxW - width) / 2, top: (boxH - height) / 2, width, height };
}

/**
 * A marker's position in its box, in percent, or null if the piece is cut
 * off (object-fit: cover crops the image's edges).
 * @param {{ x: number, y: number }} piece
 * @param {{ left: number, top: number, width: number, height: number }} content from imageContentRect
 * @param {number} boxW @param {number} boxH
 */
export function markerPosition(piece, content, boxW, boxH) {
    const px = content.left + piece.x * content.width;
    const py = content.top + piece.y * content.height;
    if (px < 0 || py < 0 || px > boxW || py > boxH) return null;
    return { left: (px / boxW) * 100, top: (py / boxH) * 100 };
}

/**
 * Markers nudged apart where they would overlap (a rug's center is often under
 * the coffee table's), each by as little as it takes, so every number can be
 * read and tapped. Points in pixels; the result is in the same order.
 * @param {Array<{ x: number, y: number }>} points
 * @param {number} gap  the closest two markers may be, center to center
 * @param {{ width: number, height: number }} [bounds]  kept inside, if given
 */
export function spreadMarkers(points, gap, bounds = null) {
    const out = points.map((p) => ({ x: p.x, y: p.y }));
    for (let pass = 0; pass < 20; pass++) {
        let moved = false;
        for (let i = 0; i < out.length; i++) {
            for (let j = i + 1; j < out.length; j++) {
                const a = out[i];
                const b = out[j];
                let dx = b.x - a.x;
                let dy = b.y - a.y;
                let dist = Math.hypot(dx, dy);
                if (dist >= gap - 0.01) continue;
                // Exactly on top of each other: move the later one down.
                if (dist < 0.01) { dx = 0; dy = 1; dist = 1; }
                const push = (gap - Math.hypot(b.x - a.x, b.y - a.y)) / 2;
                const ux = dx / dist;
                const uy = dy / dist;
                a.x -= ux * push; a.y -= uy * push;
                b.x += ux * push; b.y += uy * push;
                moved = true;
            }
        }
        if (bounds) {
            const half = gap / 2;
            for (const p of out) {
                p.x = Math.min(bounds.width - half, Math.max(half, p.x));
                p.y = Math.min(bounds.height - half, Math.max(half, p.y));
            }
        }
        if (!moved) break;
    }
    return out;
}

// ── Editing a piece (Swap, Remove, Keep) ────────────────────────────────────
// A piece's box becomes the painted area of the region editor
// (src/maskEditor.js), so a piece edit runs exactly like "Edit one thing":
// the same models, prompts and composite, which keeps every change the model
// makes outside the piece off the result.

/** Around a piece with no box (saved before boxes were asked for). */
const FALLBACK_HALF = 0.1;

/**
 * The area to edit for a piece: its box grown a little (the model's boxes are
 * loose, and a stroke that misses an edge leaves a sliver of the old piece),
 * or a square-ish area around its center when there's no box.
 * @param {{ x: number, y: number, box?: number[]|null }} piece
 * @param {number} aspect  the image's width / height
 * @returns {[number, number, number, number]} [left, top, right, bottom], 0..1
 */
export function pieceEditBox(piece, aspect = 1) {
    let [l, t, r, b] = Array.isArray(piece?.box) ? piece.box
        : [piece.x - FALLBACK_HALF, piece.y - FALLBACK_HALF * aspect, piece.x + FALLBACK_HALF, piece.y + FALLBACK_HALF * aspect];
    const padX = Math.max(0.015, (r - l) * 0.08);
    const padY = Math.max(0.015, (b - t) * 0.08);
    const c = (v) => round3(Math.min(1, Math.max(0, v)));
    return [c(l - padX), c(t - padY), c(r + padX), c(b + padY)];
}

/**
 * Brush strokes that fill a box, in the region editor's terms: points as
 * fractions of the image, size as a fraction of its width. Parallel strokes
 * along the box's long side, each as thick as its band, so the box is covered
 * without gaps (round caps take only the corners off).
 * @param {[number, number, number, number]} box
 * @param {number} aspect  the image's width / height
 * @returns {Array<{ erase: false, size: number, points: Array<{ x: number, y: number }> }>}
 */
export function boxStrokes(box, aspect = 1) {
    const [l, t, r, b] = box;
    const w = r - l;                // fractions of the width
    const h = (b - t) / aspect;     // the height, in fractions of the width
    const wide = w >= h;
    const short = wide ? h : w;
    // Six bands: thin enough that the round caps miss only a sliver at the
    // corners (the box is grown first), and each stroke has some length.
    const bands = 6;
    const size = short / bands;
    const strokes = [];
    for (let i = 0; i < bands; i++) {
        const mid = (i + 0.5) * size;   // across the box, in width fractions
        const half = size / 2;          // a round cap's reach, in width fractions
        if (wide) {
            const y = t + mid * aspect;
            strokes.push({ erase: false, size, points: [{ x: l + half, y }, { x: Math.max(l + half, r - half), y }] });
        } else {
            const x = l + mid;
            strokes.push({ erase: false, size, points: [{ x, y: t + half * aspect }, { x, y: Math.max(t + half * aspect, b - half * aspect) }] });
        }
    }
    return strokes;
}

/** "a sofa", "throw pillows": a piece's type as the thing to swap in. */
function aType(type) {
    return /[^s]s$/.test(type) ? type : `${/^[aeiou]/.test(type) ? 'an' : 'a'} ${type}`;
}

/** One-tap ideas for Swap, as the replacement's description. */
export function swapIdeas(piece) {
    const type = piece?.type || 'piece';
    return ['more modern', 'more vintage', 'bolder-colored', 'lighter-colored']
        .map((m) => aType(`${m} ${type}`));
}

/** What the model is told for a Swap. */
export function swapInstruction(piece, replacement) {
    const want = String(replacement || '').trim().replace(/[.!\s]+$/, '');
    return `Replace the ${piece.description} with ${want}. Keep it in the same place, at a similar size, in the room's lighting.`;
}
