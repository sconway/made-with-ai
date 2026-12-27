/**
 * The floor plan being worked on, kept on this device so a refresh, a crash or
 * a closed tab doesn't lose it. Saving to the account clears it.
 *
 * One draft per account, so two people sharing a browser never see each
 * other's. Like the redesign session it fails soft and never leaves the device.
 */
import { withStore } from './sessionStore.js';

const SCHEMA = 1;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const keyFor = (userId) => `plan-draft:${userId}`;

/** One at a time: a clear asked for after a save must land after it. */
let queue = Promise.resolve();
function inTurn(what, userId, fn) {
    if (!userId) return Promise.resolve(null);
    queue = queue.then(fn).catch((err) => {
        console.warn(`[plan draft] Could not ${what} the draft:`, err);
        return null;
    });
    return queue;
}

/** @param {{ state: object, name: string, saved: { id: string|null, name: string } }} draft `saved`: the plan in the account it belongs to */
export function savePlanDraft(userId, { state, name, saved }) {
    return inTurn('save', userId, () => withStore('readwrite', (store) => store.put({ schema: SCHEMA, savedAt: Date.now(), state, name, saved }, keyFor(userId))));
}

/** @returns {Promise<{ state: object, name: string, saved?: object }|null>} */
export function loadPlanDraft(userId) {
    return inTurn('read', userId, async () => {
        const draft = await withStore('readonly', (store) => store.get(keyFor(userId)));
        const usable = draft?.schema === SCHEMA && Array.isArray(draft.state?.corners) && Array.isArray(draft.state?.walls);
        return usable && Date.now() - draft.savedAt < MAX_AGE_MS ? draft : null;
    });
}

export function clearPlanDraft(userId) {
    return inTurn('clear', userId, () => withStore('readwrite', (store) => store.delete(keyFor(userId))));
}
