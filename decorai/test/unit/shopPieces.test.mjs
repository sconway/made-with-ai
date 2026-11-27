import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    parsePieces, buildPieceList, imageContentRect, markerPosition, MAX_PIECES, SHOP_PIECES_SYSTEM, PIECES_HINT,
    pieceEditBox, boxStrokes, swapIdeas, swapInstruction,
} from '../../src/shopPieces.js';

test('the model is asked for JSON with positions, and no brands', () => {
    assert.match(SHOP_PIECES_SYSTEM, /Return ONLY JSON/);
    assert.match(SHOP_PIECES_SYSTEM, /"x"/);
    assert.match(SHOP_PIECES_SYSTEM, /No brand names/);
    assert.match(SHOP_PIECES_SYSTEM, new RegExp(`up to ${MAX_PIECES}`));
});

test('parsePieces keeps well-formed pieces, in order', () => {
    const out = parsePieces({ pieces: [
        { type: 'Sofa', description: 'Cream Boucle sofa', x: 0.4, y: 0.62 },
        { type: 'floor lamp', description: 'brass arc floor lamp', x: 0.8, y: 0.3 },
    ] });
    assert.deepEqual(out, [
        { type: 'sofa', description: 'cream boucle sofa', x: 0.4, y: 0.62, box: null },
        { type: 'floor lamp', description: 'brass arc floor lamp', x: 0.8, y: 0.3, box: null },
    ]);
});

test('parsePieces survives a bad answer', () => {
    for (const raw of [null, undefined, 'text', 42, {}, { pieces: 'sofa' }, { pieces: [null, 7, 'x'] }]) {
        assert.deepEqual(parsePieces(raw), []);
    }
});

test('parsePieces drops pieces without a type or a position, and clamps positions', () => {
    const out = parsePieces({ pieces: [
        { description: 'no type', x: 0.5, y: 0.5 },
        { type: 'rug', description: 'jute rug', x: 'left', y: 0.5 },
        { type: 'rug', description: 'jute rug', y: 0.5 },
        { type: 'mirror', description: 'round mirror', x: 1.4, y: -0.2 },
        { type: 'vase', description: 'white vase', x: '0.33333', y: 0.5 },
    ] });
    assert.deepEqual(out.map((p) => [p.type, p.x, p.y]), [['mirror', 1, 0], ['vase', 0.333, 0.5]]);
});

test('parsePieces makes the description a store search: plain text, short, naming the piece', () => {
    const [a, b, c] = parsePieces({ pieces: [
        { type: 'armchair', description: 'velvet "green" <b>chair</b>\n{x}', x: 0.1, y: 0.1 },
        { type: 'coffee table', description: '', x: 0.2, y: 0.2 },
        { type: 'pendant light', description: 'woven rattan', x: 0.3, y: 0.3 },
    ] });
    assert.equal(a.description, 'velvet green b chair /b x armchair');
    assert.doesNotMatch(a.description, /[<>"{}]/);
    assert.equal(b.description, 'coffee table');
    assert.equal(c.description, 'woven rattan pendant light');
    const [long] = parsePieces({ pieces: [{ type: 'sofa', description: 'very '.repeat(40), x: 0, y: 0 }] });
    assert.ok(long.description.length <= 90);
});

test('parsePieces drops repeats and caps the list', () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ type: 'chair', description: `chair ${i % 12}`, x: 0.5, y: 0.5 }));
    const out = parsePieces({ pieces: many });
    assert.equal(out.length, MAX_PIECES);
    assert.equal(new Set(out.map((p) => p.description)).size, MAX_PIECES);
});

test('buildPieceList gives one row per piece with a search at each store', () => {
    const pieces = [{ type: 'sofa', description: 'cream boucle sofa', x: 0.4, y: 0.6 }, { type: 'rug', description: 'jute rug', x: 0.5, y: 0.9 }];
    const built = buildPieceList(pieces, { retailers: [{ id: 'amazon', amazonTag: 'decorait-20' }, { id: 'ikea' }] });
    assert.equal(built.fromImage, true);
    assert.equal(built.fromPicks, false);
    assert.deepEqual(built.rows.map((r) => [r.id, r.label, r.query]), [
        ['piece-1', 'Cream boucle sofa', 'cream boucle sofa'],
        ['piece-2', 'Jute rug', 'jute rug'],
    ]);
    assert.deepEqual(built.rows[0].links.map((l) => l.name), ['Amazon', 'IKEA']);
    assert.equal(built.rows[0].links[0].url, 'https://www.amazon.com/s?k=cream%20boucle%20sofa&tag=decorait-20');
});

test('buildPieceList uses the default stores without a config, and handles no pieces', () => {
    const built = buildPieceList([{ type: 'lamp', description: 'brass lamp', x: 0, y: 0 }], undefined);
    assert.deepEqual(built.rows[0].links.map((l) => l.retailer), ['amazon', 'wayfair', 'target']);
    assert.deepEqual(buildPieceList(null, undefined).rows, []);
});

test('the hint is honest about what the links are', () => {
    assert.match(PIECES_HINT, /similar pieces, not the exact ones/);
});

test('imageContentRect: contain letterboxes, cover crops, fill stretches', () => {
    // A 2:1 image in a square box.
    assert.deepEqual(imageContentRect(400, 400, 2000, 1000, 'contain'), { left: 0, top: 100, width: 400, height: 200 });
    assert.deepEqual(imageContentRect(400, 400, 2000, 1000, 'cover'), { left: -200, top: 0, width: 800, height: 400 });
    assert.deepEqual(imageContentRect(400, 400, 2000, 1000, 'fill'), { left: 0, top: 0, width: 400, height: 400 });
    // Not measured yet: the whole box.
    assert.deepEqual(imageContentRect(400, 300, 0, 0, 'contain'), { left: 0, top: 0, width: 400, height: 300 });
});

test('markerPosition follows the drawn picture, and hides pieces cut off by cover', () => {
    const contain = imageContentRect(400, 400, 2000, 1000, 'contain');
    assert.deepEqual(markerPosition({ x: 0.5, y: 0.5 }, contain, 400, 400), { left: 50, top: 50 });
    assert.deepEqual(markerPosition({ x: 0, y: 0 }, contain, 400, 400), { left: 0, top: 25 });
    const cover = imageContentRect(400, 400, 2000, 1000, 'cover');
    assert.deepEqual(markerPosition({ x: 0.5, y: 1 }, cover, 400, 400), { left: 50, top: 100 });
    assert.equal(markerPosition({ x: 0.1, y: 0.5 }, cover, 400, 400), null);
    assert.equal(markerPosition({ x: 0.9, y: 0.5 }, cover, 400, 400), null);
});

test('parsePieces keeps a usable box, and drops one that is out of order or away from the piece', async () => {
    const [a, b, c, d] = parsePieces({ pieces: [
        { type: 'sofa', description: 'grey sofa', x: 0.5, y: 0.6, box: [0.3, 0.45, 0.7, 0.75] },
        { type: 'lamp', description: 'brass lamp', x: 0.8, y: 0.3, box: [0.9, 0.1, 0.7, 0.5] },
        { type: 'rug', description: 'jute rug', x: 0.2, y: 0.9, box: [0.5, 0.1, 0.6, 0.2] },
        { type: 'plant', description: 'fig plant', x: 0.1, y: 0.5, box: 'big' },
    ] });
    assert.deepEqual(a.box, [0.3, 0.45, 0.7, 0.75]);
    assert.equal(b.box, null);
    assert.equal(c.box, null);
    assert.equal(d.box, null);
});

test('the model is asked for a box around each piece', () => {
    assert.match(SHOP_PIECES_SYSTEM, /"box": \[/);
    assert.match(SHOP_PIECES_SYSTEM, /\[left, top, right, bottom\]/);
});

test('pieceEditBox grows the box a little, stays on the image, and falls back to an area around the center', () => {
    assert.deepEqual(pieceEditBox({ x: 0.5, y: 0.6, box: [0.3, 0.4, 0.7, 0.8] }), [0.268, 0.368, 0.732, 0.832]);
    assert.deepEqual(pieceEditBox({ x: 0.02, y: 0.98, box: [0, 0.9, 0.05, 1] }), [0, 0.885, 0.065, 1]);
    // No box: 0.2 of the width across, the same distance down on a 4:3 image.
    const [l, t, r, b] = pieceEditBox({ x: 0.5, y: 0.5, box: null }, 4 / 3);
    assert.ok(Math.abs((r - l) - 0.23) < 0.002);
    assert.ok(Math.abs((b - t) * 3 - (r - l) * 4) < 0.02);
});

/** Paint the strokes on a grid in image fractions, the way the editor's round brush does. */
function coverage(strokes, aspect, box) {
    const N = 200;
    const inside = (px, py) => strokes.some((s) => {
        const [p, q] = s.points;
        // Distance from the segment, measured in width fractions on both axes.
        const ax = p.x, ay = p.y / aspect, bx = q.x, by = q.y / aspect;
        const x = px, y = py / aspect;
        const dx = bx - ax, dy = by - ay;
        const t = dx || dy ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy))) : 0;
        return Math.hypot(x - (ax + t * dx), y - (ay + t * dy)) <= s.size / 2 + 1e-9;
    });
    let inBox = 0, covered = 0, outside = 0;
    for (let i = 0; i < N; i++) {
        for (let j = 0; j < N; j++) {
            const x = (i + 0.5) / N, y = (j + 0.5) / N;
            const inB = x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3];
            const hit = inside(x, y);
            if (inB) { inBox++; if (hit) covered++; } else if (hit) outside++;
        }
    }
    return { share: covered / inBox, outside };
}

test('boxStrokes fill the box, wide or tall, without spilling out of it', () => {
    for (const [box, aspect] of [[[0.2, 0.5, 0.8, 0.8], 4 / 3], [[0.7, 0.1, 0.8, 0.7], 4 / 3], [[0.4, 0.4, 0.6, 0.6], 1]]) {
        const strokes = boxStrokes(box, aspect);
        assert.equal(strokes.length, 6);
        assert.ok(strokes.every((s) => !s.erase && s.size > 0 && s.points.length === 2));
        const { share, outside } = coverage(strokes, aspect, box);
        assert.ok(share > 0.95, `covers ${share} of ${box}`);
        assert.equal(outside, 0, `spills outside ${box}`);
    }
});

test('Swap ideas name the piece, and the instruction names what is replaced', () => {
    assert.deepEqual(swapIdeas({ type: 'armchair' }), ['a more modern armchair', 'a more vintage armchair', 'a bolder-colored armchair', 'a lighter-colored armchair']);
    assert.equal(swapIdeas({ type: 'throw pillows' })[0], 'more modern throw pillows');
    assert.equal(
        swapInstruction({ description: 'cream boucle sofa' }, 'a green velvet sofa.'),
        'Replace the cream boucle sofa with a green velvet sofa. Keep it in the same place, at a similar size, in the room’s lighting.'.replace('’', "'"),
    );
});
