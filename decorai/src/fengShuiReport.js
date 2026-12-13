/**
 * The feng shui report for a room photo or a version (COMPETITIVE_PLAN.md,
 * Phase 3 item 16): a score out of 10, five measures, what already works,
 * the five elements, and suggestions that can each be applied on their own.
 *
 * The server asks Claude (POST /api/feng-shui, analysisType 'room-photo')
 * with fengShuiSystem() and FENG_SHUI_SCHEMA, and turns the answer into a
 * report with fengShuiFromPixels(). Each suggestion says how it can be shown:
 * - 'area': one thing in the picture is replaced, recolored or removed (the
 *   pillows, the art on a wall). Its box becomes the painted area of "Edit
 *   one thing", the way a shop piece's Swap is (src/shopPieces.js:
 *   pieceEditBox, boxStrokes).
 * - 'room': something is added or moved, or the whole room changes (a plant
 *   in a bare corner, turn the sofa to face the door). A whole-image edit,
 *   told to keep the room (src/roomStructure.js). Tested on real photos,
 *   Claude's boxes around things that exist were right; its boxes for empty
 *   space to add something in often landed on the furniture beside it, so
 *   additions go to the image model, which places them itself.
 * - 'advice': a habit or anything a picture can't show. No Apply.
 *
 * The client keeps the report on the version (meta.fengShui), so it is asked
 * once and comes back with the session and the room; the room's card shows
 * the latest score.
 *
 * Plain data, shared by server.js, lib/rooms.js and main.js; unit-tested in
 * test/unit/fengShuiReport.test.mjs.
 */

/** The five measures, in the order the report shows them. */
export const FENG_SHUI_MEASURES = [
    { key: 'flow', label: 'Flow' },
    { key: 'command', label: 'Command position' },
    { key: 'light', label: 'Light and air' },
    { key: 'clutter', label: 'Clear space' },
    { key: 'balance', label: 'Five elements' },
];

export const FENG_SHUI_ELEMENTS = ['wood', 'fire', 'earth', 'metal', 'water'];

const LEVELS = ['low', 'balanced', 'strong'];
const PRIORITIES = ['high', 'medium', 'low'];
const CHANGES = ['area', 'room', 'advice'];

export const MAX_SUGGESTIONS = 6;
const MAX_STRENGTHS = 3;
const MAX_LIST = 3;

/**
 * What the model is told. Claude places things by the photo's pixels, so it
 * is told the photo's size and answers with boxes in pixels.
 * @param {number} width @param {number} height  the photo as sent, in pixels
 */
export function fengShuiSystem(width, height) {
    return `You are a feng shui consultant. You look at a photo of a room and write a short, practical report for the person who lives there.
The photo is ${width} pixels wide and ${height} pixels tall.

Judge only what you can see. Do not invent furniture, doors or windows that are not in the photo.

score: the room overall, 1 to 10.
scores: each measure, 1 to 10:
- flow: can energy and people move easily from the way in through the room, without blocked paths or sharp corners in the way.
- command: the main seat, bed or desk faces the way in without being directly in line with it, with something solid behind it.
- light: natural and artificial light, and air.
- clutter: open, uncluttered surfaces and floor (10 is clear).
- balance: the five elements in balance.
summary: two sentences at most: how the room feels and the most important thing to change.
strengths: up to ${MAX_STRENGTHS} short things that already work.
elementsSummary: one sentence on which elements are low or strong.
elements: each of wood, fire, earth, metal, water: level (low, balanced or strong), score 1 to 10 (5 or 6 is balanced), summary in one short sentence, present (up to ${MAX_LIST} things you can see that carry it), add (up to ${MAX_LIST} ways to strengthen it). Wood: plants, wood, green. Fire: light, warm colors, red and orange. Earth: ceramics, stone, beige and brown. Metal: metal, white and gray, round shapes. Water: mirrors, glass, blue and black, flowing shapes.

suggestions: 3 to ${MAX_SUGGESTIONS}, the most valuable first. For each:
- title: 3 to 7 words, an instruction: "Add a plant to the bare corner".
- principle: the feng shui idea, in a few words.
- why: one or two plain sentences on what it does for the room.
- priority: high, medium or low.
- change: how it can be shown on the photo.
  "area" when one thing you can see is replaced, recolored or removed, such as the pillows on the sofa, the art on a wall, the clutter on a table or the rug.
  "room" when something new is added, pieces are moved, or the whole room changes, such as a plant in a bare corner, a mirror on an empty wall, turning the sofa to face the door, or warmer light throughout.
  "advice" for a habit or anything a picture can't show, such as keeping a path clear every day or opening windows.
- instruction: for area and room, the change as one sentence to an image editor: what to add, remove, move or change, where, and what it looks like ("Add a tall fiddle-leaf fig in a white ceramic pot in the empty corner right of the window"). Never move or add walls, windows or doors. Empty for advice.
- target: for area, the thing being changed, in a few words ("the beige pillows on the sofa"). Empty otherwise.
- box: for area, that thing's bounding box in pixels of this photo, from its top left corner: left, top, right, bottom, tight around all of it. For room and advice, all 0.`;
}

const PIXEL_BOX = {
    type: 'object',
    additionalProperties: false,
    required: ['left', 'top', 'right', 'bottom'],
    properties: {
        left: { type: 'integer' },
        top: { type: 'integer' },
        right: { type: 'integer' },
        bottom: { type: 'integer' },
    },
};

const ELEMENT_SCHEMA = {
    type: 'object',
    additionalProperties: false,
    required: ['level', 'score', 'summary', 'present', 'add'],
    properties: {
        level: { type: 'string', enum: LEVELS },
        score: { type: 'integer' },
        summary: { type: 'string' },
        present: { type: 'array', items: { type: 'string' } },
        add: { type: 'array', items: { type: 'string' } },
    },
};

/** The answer's shape (structured output: the model can't reply otherwise). */
export const FENG_SHUI_SCHEMA = {
    type: 'object',
    additionalProperties: false,
    required: ['score', 'scores', 'summary', 'strengths', 'elementsSummary', 'elements', 'suggestions'],
    properties: {
        score: { type: 'integer' },
        scores: {
            type: 'object',
            additionalProperties: false,
            required: FENG_SHUI_MEASURES.map((m) => m.key),
            properties: Object.fromEntries(FENG_SHUI_MEASURES.map((m) => [m.key, { type: 'integer' }])),
        },
        summary: { type: 'string' },
        strengths: { type: 'array', items: { type: 'string' } },
        elementsSummary: { type: 'string' },
        elements: {
            type: 'object',
            additionalProperties: false,
            required: FENG_SHUI_ELEMENTS,
            properties: Object.fromEntries(FENG_SHUI_ELEMENTS.map((k) => [k, ELEMENT_SCHEMA])),
        },
        suggestions: {
            type: 'array',
            items: {
                type: 'object',
                additionalProperties: false,
                required: ['title', 'principle', 'why', 'priority', 'change', 'instruction', 'target', 'box'],
                properties: {
                    title: { type: 'string' },
                    principle: { type: 'string' },
                    why: { type: 'string' },
                    priority: { type: 'string', enum: PRIORITIES },
                    change: { type: 'string', enum: CHANGES },
                    instruction: { type: 'string' },
                    target: { type: 'string' },
                    box: PIXEL_BOX,
                },
            },
        },
    },
};

// ── Cleaning ────────────────────────────────────────────────────────────────

/** One line of plain text: no markup, quotes or control characters. */
const clean = (value, max) => (typeof value === 'string'
    ? value.replace(/[\u0000-\u001f\u007f"`<>{}[\]\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim()
    : '');

const textList = (value, max, len) => (Array.isArray(value) ? value : [])
    .map((v) => clean(v, len))
    .filter(Boolean)
    .slice(0, max);

/** A whole score from 1 to 10, or null. */
export function scoreOf(value) {
    const n = Math.round(Number(value));
    return Number.isFinite(n) && n >= 1 ? Math.min(10, n) : null;
}

const round3 = (n) => Number(n.toFixed(3));

/** A box as fractions [left, top, right, bottom], if it has some size. */
function cleanBox(raw) {
    if (!Array.isArray(raw) || raw.length !== 4) return null;
    let [l, t, r, b] = raw.map((v) => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : null;
    });
    if ([l, t, r, b].some((v) => v === null)) return null;
    // Corners given the wrong way round are still the same box.
    if (r < l) [l, r] = [r, l];
    if (b < t) [t, b] = [b, t];
    if (r - l < 0.02 || b - t < 0.02) return null;
    // The whole photo isn't one spot.
    if ((r - l) * (b - t) > 0.8) return null;
    return [round3(l), round3(t), round3(r), round3(b)];
}

function cleanElement(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const level = LEVELS.includes(raw.level) ? raw.level : 'balanced';
    return {
        level,
        score: scoreOf(raw.score) ?? (level === 'low' ? 3 : level === 'strong' ? 9 : 6),
        summary: clean(raw.summary, 160),
        present: textList(raw.present, MAX_LIST, 60),
        add: textList(raw.add, MAX_LIST, 80),
    };
}

/** "Add a plant to the bare corner." → "Add a plant to the bare corner" */
const title = (value) => clean(value, 70).replace(/[.!]+$/, '');

function cleanSuggestion(raw, index) {
    if (!raw || typeof raw !== 'object') return null;
    const why = clean(raw.why ?? raw.description, 320);
    const name = title(raw.title) || title(raw.principle) || '';
    if (!name && !why) return null;
    const instruction = clean(raw.instruction, 300).replace(/[.!\s]+$/, '');
    const box = cleanBox(raw.box);
    let change = CHANGES.includes(raw.change) ? raw.change : 'advice';
    // An area needs a spot to paint; without one, it's shown on the whole
    // picture. Either needs something to tell the image model.
    if (change === 'area' && !box) change = 'room';
    if (change !== 'advice' && !instruction) change = 'advice';
    const out = {
        id: clean(raw.id, 12) || `s${index + 1}`,
        title: name || why.split(/[.!?]/)[0].slice(0, 70),
        principle: clean(raw.principle, 80),
        why,
        priority: PRIORITIES.includes(raw.priority) ? raw.priority : 'medium',
        change,
        instruction: change === 'advice' ? '' : instruction,
        target: change === 'area' ? clean(raw.target, 80) : '',
        box: change === 'area' ? box : null,
    };
    if (raw.applied === true) out.applied = true;
    return out;
}

/**
 * A report, made safe and small: known fields only, short plain text, scores
 * 1 to 10, boxes as fractions of the photo. Used on the model's answer (after
 * fengShuiFromPixels) and again on a report read back from storage.
 * @param {unknown} raw
 * @returns {object|null} null when there is no score to show
 */
export function cleanFengShuiReport(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const score = scoreOf(raw.score ?? raw.overallScore);
    if (score === null) return null;
    const scores = {};
    for (const { key } of FENG_SHUI_MEASURES) {
        const s = scoreOf(raw.scores?.[key]);
        if (s !== null) scores[key] = s;
    }
    const elements = {};
    for (const key of FENG_SHUI_ELEMENTS) {
        const el = cleanElement(raw.elements?.[key]);
        if (el) elements[key] = el;
    }
    const seen = new Set();
    const suggestions = [];
    for (const s of Array.isArray(raw.suggestions) ? raw.suggestions : []) {
        const c = cleanSuggestion(s, suggestions.length);
        if (!c || seen.has(c.id)) continue;
        seen.add(c.id);
        suggestions.push(c);
        if (suggestions.length >= MAX_SUGGESTIONS) break;
    }
    return {
        score,
        scores,
        summary: clean(raw.summary, 400),
        strengths: textList(raw.strengths, MAX_STRENGTHS, 160),
        elementsSummary: clean(raw.elementsSummary, 200),
        elements,
        suggestions,
    };
}

/**
 * The model's answer with boxes in pixels, as a report with boxes in
 * fractions of the photo.
 * @param {unknown} raw parsed JSON from the model (FENG_SHUI_SCHEMA)
 * @param {number} width @param {number} height  the photo as sent, in pixels
 */
export function fengShuiFromPixels(raw, width, height) {
    if (!raw || typeof raw !== 'object') return null;
    const list = Array.isArray(raw.suggestions) ? raw.suggestions : [];
    const suggestions = list.map((s) => {
        const b = s?.box;
        const box = b && width > 0 && height > 0
            ? [Number(b.left) / width, Number(b.top) / height, Number(b.right) / width, Number(b.bottom) / height]
            : null;
        return { ...s, box };
    });
    return cleanFengShuiReport({ ...raw, suggestions });
}

/**
 * An answer from the older analysis (gpt-4o, used when the server has no
 * Claude key): the same report, with every suggestion shown on the whole
 * picture, as "Apply feng shui to my room" always did.
 */
export function fengShuiFromLegacy(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const suggestions = (Array.isArray(raw.suggestions) ? raw.suggestions : []).map((s) => ({
        title: s?.principle || s?.category,
        principle: s?.principle,
        why: s?.description,
        priority: s?.priority,
        change: 'room',
        instruction: s?.description,
    }));
    return cleanFengShuiReport({ ...raw, score: raw.overallScore, suggestions });
}

// ── Applying ────────────────────────────────────────────────────────────────

/**
 * How a suggestion is applied, or null when it can't be shown.
 * @returns {{ kind: 'area', instruction: string, target: string, box: number[] }
 *   | { kind: 'room', instruction: string } | null}
 */
export function fengShuiApplyPlan(suggestion) {
    if (!suggestion?.instruction) return null;
    if (suggestion.change === 'area' && suggestion.box) {
        return {
            kind: 'area',
            instruction: `${suggestion.instruction}. Match the room's lighting and perspective.`,
            target: suggestion.target || 'this part of the room',
            box: suggestion.box,
        };
    }
    if (suggestion.change === 'room') {
        return { kind: 'room', instruction: `${suggestion.instruction}.` };
    }
    return null;
}

/** The suggestions with the one applied marked, for the version to keep. */
export function markApplied(report, id) {
    if (!report) return report;
    return {
        ...report,
        suggestions: report.suggestions.map((s) => (s.id === id ? { ...s, applied: true } : s)),
    };
}

// ── What the visitor reads ──────────────────────────────────────────────────

/** good (7+), fair (4 to 6) or poor: the color a score is shown in. */
export function scoreBand(score) {
    const s = scoreOf(score) ?? 0;
    return s >= 7 ? 'good' : s >= 4 ? 'fair' : 'poor';
}

/** "Feng shui 7/10", for a room's card. */
export function fengShuiCardText(score) {
    const s = scoreOf(score);
    return s === null ? '' : `Feng shui ${s}/10`;
}

/** The newest score among a room's versions, or null. */
export function latestFengShuiScore(versions) {
    for (const v of [...(Array.isArray(versions) ? versions : [])].reverse()) {
        const s = scoreOf(v?.meta?.fengShui?.score);
        if (s !== null) return s;
    }
    return null;
}
