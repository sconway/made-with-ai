/**
 * Rooms in the app: what a room is called before anyone names it, what its
 * card says, and what each version sends to be kept (the server's side is
 * lib/rooms.js). No DOM here: unit-tested in test/unit/roomsClient.test.mjs.
 */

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
export function roomCardMeta({ versionCount = 0, updatedAt = null }, formatDate) {
    const n = Math.max(0, Number(versionCount) || 0);
    const versions = `${n} ${n === 1 ? 'version' : 'versions'}`;
    return updatedAt ? `${versions} · ${formatDate(updatedAt)}` : versions;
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
            const { designId, ...meta } = h.meta;
            return { designId, meta };
        });
}

/** The room's name, cleaned the way the server will (one line, 60 characters). */
export function tidyRoomName(value) {
    return String(value ?? '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60).trim();
}
