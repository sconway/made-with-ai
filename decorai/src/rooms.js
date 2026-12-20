/**
 * Rooms in the app: what a room is called before anyone names it, what its
 * card says, and what each version sends to be kept (the server's side is
 * lib/rooms.js). No DOM here: unit-tested in test/unit/roomsClient.test.mjs.
 */

import { fengShuiCardText } from './fengShuiReport.js';

/** Pieces that say what kind of room it is, most telling first. */
const ROOM_KINDS = [
    [/\b(crib|changing table)\b/, 'Nursery'],
    [/\bbed\b|\bbed frame\b|\bheadboard\b|\bnightstand\b/, 'Bedroom'],
    [/\bdining (table|chairs?)\b/, 'Dining room'],
    [/\bdesk\b|\boffice chair\b/, 'Office'],
    [/\b(kitchen island|bar stools?)\b/, 'Kitchen'],
    [/\b(vanity|bathtub|bath mat)\b/, 'Bathroom'],
    [/\b(sofa|couch|sectional|armchair|coffee table|tv stand|media console)\b/, 'Living room'],
];

/**
 * A room's first name: what its pieces say it is, or the day it was started.
 * @param {{ pieces?: Array<{ type?: string, description?: string }>|null, date?: Date }} args
 * @returns {{ name: string, guessed: boolean }}  guessed: from the pieces
 */
export function suggestRoomName({ pieces = null, date = new Date() } = {}) {
    const text = (pieces || []).map((p) => `${p?.type || ''} ${p?.description || ''}`).join(' | ').toLowerCase();
    if (text) {
        for (const [re, name] of ROOM_KINDS) if (re.test(text)) return { name, guessed: true };
    }
    const day = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    return { name: `Room, ${day}`, guessed: false };
}

/** The line under a room's name in the library. */
export function roomCardMeta({ versionCount = 0, updatedAt = null, fengShuiScore = null }, formatDate) {
    const n = Math.max(0, Number(versionCount) || 0);
    const parts = [`${n} ${n === 1 ? 'version' : 'versions'}`];
    // The newest version's feng shui score, once a report has been made.
    const fengShui = fengShuiCardText(fengShuiScore);
    if (fengShui) parts.push(fengShui);
    if (updatedAt) parts.push(formatDate(updatedAt));
    return parts.join(' · ');
}

/**
 * What the room keeps for each version on screen: the saved design's id and
 * the version's meta. Versions not saved to the account yet are left for the
 * next save.
 * @param {Array<{ isOriginal?: boolean, meta?: { designId?: string } }>} history
 */
export function roomVersions(history) {
    return (history || [])
        .filter((h) => !h.isOriginal && h.meta?.designId)
        .map((h) => {
            // fromLibrary is this session's only (see syncRoom).
            const { designId, fromLibrary, ...meta } = h.meta;
            return { designId, meta };
        });
}

/**
 * What the results say about the versions Save was picked for (the caller
 * leaves out the rest). Null says nothing:
 * signed out (nothing is kept on an account), or no versions yet.
 * A background update to a room already saved isn't announced.
 * @param {object} args
 * @param {boolean} args.signedIn
 * @param {Array<{ isOriginal?: boolean, meta?: { designId?: string } }>} args.history
 * @param {boolean} args.busy      a save is on its way
 * @param {boolean} args.settling  a first save or a rename is on its way
 * @param {boolean} args.failed    the last save of the room or its name failed
 * @returns {'saving'|'saved'|'failed'|null}
 */
export function saveState({ signedIn, history, busy = false, settling = false, failed = false }) {
    const versions = (history || []).filter((h) => !h.isOriginal);
    if (!signedIn || !versions.length) return null;
    const unsaved = versions.some((h) => !h.meta?.designId);
    if (busy && (settling || unsaved || failed)) return 'saving';
    return unsaved || failed ? 'failed' : 'saved';
}

/**
 * What a saved file is called: the design's name where it has one, without the
 * characters a computer won't take in a file name.
 * @param {string|null|undefined} name
 * @param {string} ext       without the dot
 * @param {string} fallback  the whole file name when there's nothing to use
 */
export function designFileName(name, ext, fallback) {
    const base = tidyRoomName(name)
        .replace(/[\\/:*?"|]/g, ' ')
        .replace(/\s+/g, ' ')
        // A leading dot hides the file; Windows drops a trailing one.
        .replace(/^[. ]+|[. ]+$/g, '');
    return base ? `${base}.${ext}` : fallback;
}

/** The room's name, cleaned the way the server will (one line, 60 characters). */
export function tidyRoomName(value) {
    return String(value ?? '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60).trim();
}
