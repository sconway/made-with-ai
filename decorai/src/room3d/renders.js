// What "Render a room" (dialog.js) and "Render every room" (gallery.js) share: the renders
// made so far, and the ways of their windows. Renders are paid for, so they're kept on this
// device, with the plan they're of, and put in the account's saved designs if there's room
// (saveToDesigns). Nothing here may break the app if they can't be kept.
import { withStore, toDurableImage } from '../sessionStore.js';

/** The most kept for an account. The oldest go first, but for favorites: they're a couple of megabytes each. */
const MOST = 150;

/** What a plan's renders go under, and one room's. Accounts sharing a browser never see each other's. */
export const planKeyOf = (owner, plan) => `${owner} ${plan} `;
export const renderKeyOf = (owner, plan, floor, room) => `${planKeyOf(owner, plan)}${floor} ${room}`;

/**
 * Those of the plans opened since the page was.
 * `renders`: a room's `renderKey` → [{ id, url, viewLabel, place, styleLabel, finishes, roomName, favorite, kept }], oldest
 *   first, with one `favorite` at most. `finishes` is the floor and walls it was made with, in words; `place` tells one marked view from another. `kept` is false if it's only in this tab.
 *   `designId` is what it's called in the saved designs, once it's there; `saving` a promise while it's on its way; `notSaved` why it isn't: 'full', 'over' or 'failed'.
 * `making`: { key, styleLabel, place, settled } for each on its way: a room's `renderKey`, and a promise for when it's in, or has failed.
 */
export const memory = { styleId: 'modern', renders: new Map(), making: new Set() };

/** Plans' keys that have changed, as when one is first saved, for renders that were on their way. */
const moved = new Map();
function keyNow(key) {
    for (let from = [...moved.keys()].find((k) => key.startsWith(k)); from; from = [...moved.keys()].find((k) => key.startsWith(k))) key = moved.get(from) + key.slice(from.length);
    return key;
}

const within = (prefix) => IDBKeyRange.bound(prefix, `${prefix}\uffff`);
const timeOf = (key) => parseInt(key.slice(key.lastIndexOf(' ') + 1), 10);

/** One at a time, so a plan's renders aren't moved before the last one is in. Resolves to null if it fails. */
let queue = Promise.resolve();
function inTurn(what, fn) {
    queue = queue.then(fn).catch((err) => { console.warn(`[renders] Could not ${what}:`, err); return null; });
    return queue;
}

export const rendersFor = (room) => memory.renders.get(keyNow(room.renderKey)) || [];

const byAge = (a, b) => parseInt(a.id, 10) - parseInt(b.id, 10);

/** Keep a render on the device. `entry.keeping` resolves once `entry.kept` says whether it could be. */
function keep(key, entry) {
    entry.keeping = inTurn('keep a render', async () => {
        const lasting = await toDurableImage(entry.url), { keeping: _keeping, kept: _kept, saving: _saving, notSaved: _notSaved, ...record } = entry;
        if (!lasting.startsWith('data:')) return; // a link, which would stop working
        const now = keyNow(key), account = `render:${now.slice(0, now.indexOf(' ') + 1)}`, own = `render:${now} ${entry.id}`;
        await withStore('readwrite', (store) => store.put({ ...record, url: lasting }, own));
        entry.kept = true;
        const all = await withStore('readonly', (store) => store.getAllKeys(within(account)));
        let over = all.length - MOST;
        for (const old of over > 0 ? all.filter((k) => k !== own).sort((a, b) => timeOf(a) - timeOf(b)) : []) {
            if (over <= 0) break;
            if ((await withStore('readonly', (store) => store.get(old)))?.favorite) continue; // not those chosen
            await withStore('readwrite', (store) => store.delete(old));
            over--;
        }
    }).then(() => { entry.kept ||= false; });
    return entry;
}

/** Remember a render at once, and keep it on the device. */
export function addRender(room, { url, viewLabel, styleLabel, finishes = '', place = '' }) {
    const entry = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, url, viewLabel, styleLabel, finishes, place, roomName: room.name || '', favorite: false };
    const key = keyNow(room.renderKey);
    memory.renders.set(key, [...rendersFor(room), entry]);
    return keep(key, entry);
}

/** One at a time, so that each is told truly whether there's room. */
let saves = Promise.resolve();

/**
 * Put a render in the account's saved designs. `send`: (entry, { replace }) => { id } or { why }, as `notSaved`.
 * Unless `replace`, it isn't saved if an older design would have to go. Resolves once it's known.
 */
export function saveToDesigns(room, entry, send, { replace = false } = {}) {
    if (entry.saving || entry.designId) return entry.saving || Promise.resolve();
    entry.notSaved = '';
    entry.saving = saves = saves.then(async () => {
        const { id, why } = await send(entry, { replace });
        if (!id) { entry.notSaved = why || 'failed'; return; }
        entry.designId = id;
        inTurn('note where a render is saved', () => withStore('readwrite', (store) => {
            const at = `render:${keyNow(room.renderKey)} ${entry.id}`, reading = store.get(at);
            reading.onsuccess = () => { if (reading.result) store.put({ ...reading.result, designId: id }, at); };
        }));
    }).catch((err) => {
        console.warn('[renders] Could not save a render to the designs:', err);
        entry.notSaved = 'failed';
    }).finally(() => { entry.saving = null; });
    return entry.saving;
}

/** Designs that aren't in the account any more: their renders can be saved again. */
const GONE = 'designs-gone';
export function forgetDesigns(ids) {
    for (const entry of [...memory.renders.values()].flat()) if (ids.includes(entry.designId)) entry.designId = null;
    return inTurn('note designs that went', async () => {
        const gone = await withStore('readonly', (store) => store.get(GONE)) || [];
        await withStore('readwrite', (store) => store.put([...gone, ...ids].slice(-500), GONE));
    });
}

/** Delete one. Resolves to whether it's off the device too. */
export async function removeRender(room, entry) {
    const key = keyNow(room.renderKey);
    memory.renders.set(key, rendersFor(room).filter((r) => r !== entry));
    const gone = await inTurn('delete a render', async () => {
        if (entry.kept) await withStore('readwrite', (store) => store.delete(`render:${keyNow(key)} ${entry.id}`));
        return true;
    });
    return !!gone;
}

/** Put back one that was deleted. */
export function restoreRender(room, entry) {
    const key = keyNow(room.renderKey), there = rendersFor(room);
    if (there.some((r) => r.favorite)) entry.favorite = false; // another was chosen since
    delete entry.kept;
    memory.renders.set(key, [...there, entry].sort(byAge));
    return keep(key, entry);
}

/** Make a render its room's favorite, in place of any other, or not one. */
export function setFavorite(room, entry, on) {
    const key = keyNow(room.renderKey), changed = rendersFor(room).filter((r) => !!r.favorite !== (r === entry && on));
    for (const r of changed) r.favorite = r === entry && on;
    return inTurn('keep a favorite', () => withStore('readwrite', (store) => {
        for (const { id, favorite } of changed) {
            const at = `render:${keyNow(key)} ${id}`, reading = store.get(at);
            reading.onsuccess = () => { if (reading.result) store.put({ ...reading.result, favorite }, at); };
        }
    }));
}

/** Bring back a plan's renders from before the page was last opened. */
export function loadRenders(planKey) {
    return inTurn('read the renders', async () => {
        const keys = await withStore('readonly', (store) => store.getAllKeys(within(`render:${planKey}`)));
        const gone = await withStore('readonly', (store) => store.get(GONE)) || [];
        for (const key of keys.sort((a, b) => timeOf(a) - timeOf(b))) {
            const cut = key.lastIndexOf(' '), room = key.slice('render:'.length, cut), id = key.slice(cut + 1), there = memory.renders.get(room) || [];
            if (there.some((entry) => entry.id === id)) continue;
            const record = await withStore('readonly', (store) => store.get(key));
            if (typeof record?.url === 'string') memory.renders.set(room, [...there, { ...record, id, kept: true, designId: gone.includes(record.designId) ? null : record.designId }].sort(byAge));
        }
    });
}

/** A plan's renders by room, whether or not it still has the room: [renderKey, renders]. */
export const rendersOfPlan = (planKey) => [...memory.renders].filter(([key]) => key.startsWith(planKey));

/** The same render in a copy of its plan, to be deleted or chosen apart from it. */
function twin(entry) {
    const copy = { ...entry, saving: null };
    entry.keeping?.then(() => { copy.kept = entry.kept; });
    return copy;
}

/** A plan goes by another key now, and its renders with it. `copy`: the one with the old key is still there too. */
export function moveRenders(from, to, { copy = false } = {}) {
    if (from === to) return null;
    for (const [key, entries] of rendersOfPlan(from)) {
        const there = to + key.slice(from.length);
        memory.renders.set(there, [...(memory.renders.get(there) || []), ...(copy ? entries.map(twin) : entries)]);
        if (!copy) memory.renders.delete(key);
    }
    if (!copy) {
        for (const making of memory.making) if (making.key.startsWith(from)) making.key = to + making.key.slice(from.length);
        moved.set(from, to);
    }
    return inTurn('move the renders', () => withStore('readwrite', (store) => {
        const reading = store.openCursor(within(`render:${from}`));
        reading.onsuccess = () => {
            const at = reading.result;
            if (!at) return;
            store.put(at.value, `render:${to}${at.key.slice(`render:${from}`.length)}`);
            if (!copy) at.delete();
            at.continue();
        };
    }));
}

/** A plan was deleted: its renders go too. */
export function removeRenders(planKey) {
    for (const [key] of rendersOfPlan(planKey)) memory.renders.delete(key);
    return inTurn('remove the renders', () => withStore('readwrite', (store) => store.delete(within(`render:${planKey}`))));
}

// Leaving the page would lose what's being made, and it has been paid for
if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('beforeunload', (e) => { if (memory.making.size) e.preventDefault(); });

/** `make()`, remembered as on its way for this room in this style until it settles. */
export function whileMaking(room, styleLabel, make, place = '') {
    const made = make(), making = { key: keyNow(room.renderKey), styleLabel, place };
    making.settled = made.then(() => {}, () => {}).finally(() => memory.making.delete(making));
    memory.making.add(making);
    return made;
}

/** A promise for when what's on its way for a room is in, in one style or in any, from one marked view or from anywhere; null if nothing is. */
export function makingFor(room, styleLabel, place) {
    const key = keyNow(room.renderKey), on = [...memory.making].filter((m) => m.key === key && (!styleLabel || m.styleLabel === styleLabel) && (!place || m.place === place));
    return on.length ? Promise.all(on.map((m) => m.settled)) : null;
}

const slug = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-');

/** Save a render as a file, or show it in a tab if it can't be fetched. */
export async function saveRender({ url, styleLabel }, roomName) {
    try {
        const blob = await (await fetch(url)).blob();
        const href = URL.createObjectURL(blob);
        const a = Object.assign(document.createElement('a'), { href, download: `${slug(roomName || 'room')}-${slug(styleLabel)}.png` });
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(href), 1000);
    } catch {
        window.open(url, '_blank', 'noopener');
    }
}

/** Escape and Tab in one of these windows. Returns the listener, for `document`'s keydown while capturing. */
export const windowKeys = (modal, escape) => (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); escape(); return; }
    if (e.key !== 'Tab') return;
    const els = [...modal.querySelectorAll('button, input, select, [tabindex="0"]')].filter(el => !el.disabled && el.offsetParent !== null);
    if (!els.length) return;
    if (e.shiftKey && document.activeElement === els[0]) { e.preventDefault(); els[els.length - 1].focus(); }
    else if (!e.shiftKey && document.activeElement === els[els.length - 1]) { e.preventDefault(); els[0].focus(); }
};
