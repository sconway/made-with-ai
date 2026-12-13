/**
 * Keep the room: walls, windows, doors and the camera stay where they are
 * (COMPETITIVE_PLAN.md, Phase 2 item 9: "my room, restyled" rather than "a
 * different room").
 *
 * Two halves:
 * - What the instruction models (Nano Banana, gpt-image) are told on every
 *   whole-image run: withRoomKept(). The staging model keeps the room by
 *   design; an area edit only changes the painted area.
 * - A check of each new version against the image it started from
 *   (POST /api/structure-check, Claude Haiku): the request, the schema and
 *   cleaning the answer. When the room changed, the result says what moved
 *   and offers Try again, which re-runs the version naming those parts.
 *
 * Pure, so it is shared by server.js and main.js and unit-tested in
 * test/unit/roomStructure.test.mjs.
 */

/** Appended to every whole-image instruction (never stored with the version). */
export const KEEP_ROOM = 'Keep the room itself exactly as it is in the photo, '
    + 'unless the instruction above asks to change part of it: the same camera position, angle, lens and framing, '
    + 'with nothing cropped or zoomed; every wall, window, door, archway, ceiling, beam, column, stair, fireplace '
    + 'and built-in in the same place, at the same size and in the same number; the same view through the windows.';

const MAX_CHANGES = 3;
const MAX_TEXT = 80;

const ADDED = /\b(added|new|appeared)\b/i;

/**
 * The instruction with the room kept, and, for Try again, what the last
 * attempt changed named: parts it moved or removed are kept as in the photo,
 * parts it added are not added.
 * @param {string} prompt
 * @param {Array<{ part: string, change: string }>} [changes] from the check
 */
export function withRoomKept(prompt, changes = []) {
    const text = String(prompt || '').trim();
    if (!text) return text;
    const list = cleanChanges(changes);
    const keep = list.filter((c) => !ADDED.test(c.change)).map((c) => c.part);
    const added = list.filter((c) => ADDED.test(c.change)).map((c) => c.part);
    let named = '';
    if (keep.length) named += ` In particular, keep ${joinList(keep)} exactly as in the photo.`;
    if (added.length) named += ` Do not add ${joinList(added)}.`;
    const sep = /[.!?]$/.test(text) ? ' ' : '. ';
    return `${text}${sep}${KEEP_ROOM}${named}`;
}

// ── The check ──────────────────────────────────────────────────────────────

export const STRUCTURE_CHECK_SCHEMA = {
    type: 'object',
    properties: {
        changes: {
            type: 'array',
            items: {
                type: 'object',
                properties: {
                    part: { type: 'string' },
                    change: { type: 'string' },
                    severity: { type: 'string', enum: ['major', 'minor'] },
                },
                required: ['part', 'change', 'severity'],
                additionalProperties: false,
            },
        },
    },
    required: ['changes'],
    additionalProperties: false,
};

/*
 * Tuned on real Nano Banana results (the style tiles in public/styles, made
 * from public/samples/apartment-before.jpg) and three made-up changes (the
 * result mirrored, cropped in, and another room). Asked for every change,
 * Haiku flagged 7 of 10 good results for small drift (a window a little
 * narrower) or details it imagined, so it rates each change and only
 * "major" ones reach the visitor.
 */
export const STRUCTURE_CHECK_SYSTEM = `You compare two photos of one room. The first is the photo a redesign started from; the second is the redesign. They may differ in size, and the redesign may be cropped a little tighter: ignore that.

A redesign may change furniture, rugs, curtains, lighting, decor, plants and art, and paint, wallpaper or flooring. It must keep the room itself: the same walls, windows and doors, the same ceiling, and the room seen from the same place. The request that made the redesign follows the photos, and anything it asks for is allowed.

List changes to the room itself and rate each one:
- "major": the owner would say it is no longer their room: a window, door or opening added, removed, or moved to another wall or a clearly different spot; a wall added, removed or moved; a fireplace, staircase or other built-in added or removed; the room seen from a clearly different place or angle, or so zoomed in that a whole window or wall is out of view.
- "minor": anything smaller, such as a window or wall a little wider or narrower, an edge or corner shifted, a soffit, trim or ceiling detail, or a slightly tighter view.

Leave out furniture or curtains standing in front of something, differences in light, color, sharpness or materials, and anything the request asked for. Report only what you can clearly see in both photos; when unsure, leave it out.

For each change, "part" names the element in a few plain words a person can find it by, such as "the window on the left wall" or "a door on the back wall", and "change" says what happened in a few words, such as "is gone", "moved to the right" or "was added". The most noticeable first, three at most. When nothing changed, return an empty list.`;

/** The text sent after the two photos. */
export function structureCheckRequest(instruction) {
    const asked = String(instruction || '').replace(/\s+/g, ' ').trim().slice(0, 1500);
    return asked
        ? `The request that made the redesign: ${asked}\n\nList the changes to the room itself.`
        : 'List the changes to the room itself.';
}

const cleanText = (value) => (typeof value === 'string'
    ? value.replace(/[\u0000-\u001f"`<>{}[\]\\]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[.,;:]+$/, '').slice(0, MAX_TEXT)
    : '');

function cleanChanges(list) {
    return (Array.isArray(list) ? list : [])
        // Only major changes reach the visitor. Kept answers carry no
        // severity (they were major when kept), so only "minor" is dropped.
        .filter((c) => c?.severity !== 'minor')
        .map((c) => ({ part: cleanText(c?.part), change: cleanText(c?.change) }))
        .filter((c) => c.part && c.change)
        .slice(0, MAX_CHANGES);
}

/**
 * The answer as the app keeps it on the version. Cleaned on the server and
 * again in the browser, because a restored session is read back from storage.
 * @returns {{ same: boolean, changes: Array<{ part: string, change: string }> }}
 */
export function parseStructureCheck(raw) {
    const changes = cleanChanges(raw?.changes);
    return { same: changes.length === 0, changes };
}

// ── What the visitor reads ──────────────────────────────────────────────────

function joinList(items) {
    if (items.length <= 1) return items[0] || '';
    return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

const sentence = ({ part, change }) => {
    const s = `${part} ${change}`;
    return `${s.charAt(0).toUpperCase()}${s.slice(1)}.`;
};

/** "The window on the left wall is gone. The ceiling is lower." */
export function structureNoteText(changes) {
    return cleanChanges(changes).map(sentence).join(' ');
}
