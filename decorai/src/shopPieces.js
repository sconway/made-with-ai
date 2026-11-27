/**
 * "Shop what's in the picture": the pieces a vision model sees in a version,
 * turned into store searches and markers on the image (COMPETITIVE_PLAN.md,
 * Phase 1 items 5 and 7, without a product catalogue yet).
 *
 * The server asks the model (POST /api/shop/pieces) and cleans its answer
 * with parsePieces(); the client keeps the result on the version, lists each
 * piece in Shop this look with buildPieceList(), and places a numbered marker
 * on the image with markerPosition(). The searches stay honest: "pieces like
 * these", never "this exact sofa".
 *
 * Plain data, shared by server.js and main.js; unit-tested in
 * test/unit/shopPieces.test.mjs.
 */

import { RETAILERS, DEFAULT_RETAILERS, retailerLink } from './shop.js';

/** Pieces listed at most: the same cap as the picks-based list. */
export const MAX_PIECES = 8;

/** What the model is asked. */
export const SHOP_PIECES_SYSTEM = `You list the furniture and decor in an interior design image so a shopper can search stores for similar pieces.
Return ONLY JSON: {"pieces": [{"type": "armchair", "description": "cream boucle armchair with curved back", "x": 0.42, "y": 0.63}]}.
List up to ${MAX_PIECES} of the most prominent pieces a person could buy: furniture, rugs, lighting, wall art, mirrors, curtains, large plants in planters, large decor. Not walls, floors, ceilings, windows, doors, radiators or anything built in.
type: one or two plain words for what it is ("sofa", "floor lamp", "coffee table").
description: 3 to 7 words a shopper would type into a store's search: color, material and shape, then the type. No brand names.
x and y: the center of the piece as fractions of the image's width and height, from the top left (0 to 1).
Most prominent first. List each piece once; a set of matching chairs is one piece.`;

const clean = (s, max) => String(s ?? '')
    .replace(/[\r\n\t"`<>{}[\]\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

const unit = (n) => {
    const v = Number(n);
    return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : null;
};

/**
 * The model's answer, made safe and small: known shape only, short plain
 * text, positions in 0..1, duplicates and empties dropped.
 * @param {unknown} raw parsed JSON from the model
 * @returns {Array<{ type: string, description: string, x: number, y: number }>}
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
        out.push({ type, description, x: Number(x.toFixed(3)), y: Number(y.toFixed(3)) });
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
