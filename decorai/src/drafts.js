/**
 * The floor plan and the woodworking project being worked on, kept on this
 * device so a refresh, a crash or a closed tab doesn't lose them. Saving to the
 * account clears them.
 *
 * One of each per account, so two people sharing a browser never see each
 * other's. Like the redesign session it fails soft and never leaves the device.
 */
import { withStore } from './sessionStore.js';

const SCHEMA = 1;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

function draftsOf(kind, usable) {
    const keyFor = (userId) => `${kind}-draft:${userId}`;

    /** One at a time: a clear asked for after a save must land after it. */
    let queue = Promise.resolve();
    function inTurn(what, userId, fn) {
        if (!userId) return Promise.resolve(null);
        queue = queue.then(fn).catch((err) => {
            console.warn(`[${kind} draft] Could not ${what} the draft:`, err);
            return null;
        });
        return queue;
    }

    return {
        /** @param {{ state: object, name: string, saved: { id: string|null, name?: string } }} draft `saved`: the one in the account it belongs to */
        save(userId, { state, name, saved }) {
            return inTurn('save', userId, () => withStore('readwrite', (store) => store.put({ schema: SCHEMA, savedAt: Date.now(), state, name, saved }, keyFor(userId))));
        },
        /** @returns {Promise<{ state: object, name: string, saved?: object }|null>} */
        load(userId) {
            return inTurn('read', userId, async () => {
                const draft = await withStore('readonly', (store) => store.get(keyFor(userId)));
                return draft?.schema === SCHEMA && usable(draft.state) && Date.now() - draft.savedAt < MAX_AGE_MS ? draft : null;
            });
        },
        clear(userId) {
            return inTurn('clear', userId, () => withStore('readwrite', (store) => store.delete(keyFor(userId))));
        },
    };
}

export const planDrafts = draftsOf('plan', (state) => Array.isArray(state?.corners) && Array.isArray(state?.walls));
export const buildDrafts = draftsOf('build', (state) => Array.isArray(state?.boards));
