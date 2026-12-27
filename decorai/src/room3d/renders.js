// What "Render a room" (dialog.js) and "Render every room" (gallery.js) share: the renders
// made so far, which are kept nowhere else, and the ways of their windows.

/**
 * Remembered between openings, while the page is open.
 * `renders`: a room's `renderKey` → [{ url, viewLabel, styleLabel }], oldest first.
 * `making`: a room's `renderKey` → a promise that settles once the render on its way is in, or has failed.
 */
export const memory = { styleId: 'modern', renders: new Map(), making: new Map() };

export const rendersFor = (room) => memory.renders.get(room.renderKey || room.key) || [];
export const addRender = (room, entry) => memory.renders.set(room.renderKey || room.key, [...rendersFor(room), entry]);

// Leaving the page would lose what's being made, and it has been paid for
if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('beforeunload', (e) => { if (memory.making.size) e.preventDefault(); });

/** `make()`, remembered as on its way for this room until it settles. */
export function whileMaking(room, make) {
    const key = room.renderKey || room.key, made = make();
    const settled = made.then(() => {}, () => {}).finally(() => { if (memory.making.get(key) === settled) memory.making.delete(key); });
    memory.making.set(key, settled);
    return made;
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
