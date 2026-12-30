// A render shown big can be made its room's favorite, which the presentation uses, or be
// deleted, or put in the saved designs if it isn't there. It was paid for, so deleting can be undone until its window closes.
import { removeRender, restoreRender, saveToDesigns, setFavorite } from './renders.js';

/** Why a render isn't in the saved designs. */
const NOT_SAVED = {
    full: 'Your saved designs are full, so this wasn’t added. Saving it replaces your oldest design.',
    over: 'You have more saved designs than your account keeps, so this wasn’t added. Delete some, then try again.',
    failed: 'This wasn’t added to your saved designs. Check your connection and try again.',
};

/**
 * @param {(what: 'favorite'|'deleted'|'restored'|'saved', room, render) => void} onChange  to draw it again
 * @param {Function} send  as for saveToDesigns
 * @returns {{ buttons: HTMLElement[], notice: HTMLElement, draw: Function }} `draw({ room, render, favorite, disabled })`
 *   shows the buttons for a render, or hides them if there's none; `favorite: false` leaves that one out
 */
export function renderActions(onChange, send) {
    const button = (text) => Object.assign(document.createElement('button'), { type: 'button', className: 'rr-btn rr-btn--quiet rr-keep-btn', textContent: text });
    const star = button('☆ Favorite'), bin = button('Delete'), save = button(''), undo = button('Undo');
    const said = document.createElement('span'), notice = Object.assign(document.createElement('div'), { className: 'rr-notice', hidden: true });
    star.title = 'The presentation PDF uses each room’s favorite';
    said.setAttribute('role', 'status');
    notice.append(said, undo);
    let on = null, deleted = null, last = null;

    function say(text = '', gone = null) {
        deleted = gone;
        said.textContent = text;
        notice.hidden = !text;
        undo.hidden = !gone;
    }
    star.addEventListener('click', () => {
        const { room, render } = on;
        setFavorite(room, render, !render.favorite);
        say(render.favorite ? 'This room’s favorite. The presentation PDF will use it.' : '');
        onChange('favorite', room, render);
    });
    save.addEventListener('click', async () => {
        const { room, render } = on;
        if (render.saving || render.designId) return;
        // Only once they've been told that the oldest would go
        const saving = saveToDesigns(room, render, send, { replace: render.notSaved === 'full' });
        onChange('saved', room, render);
        await saving;
        onChange('saved', room, render);
    });
    bin.addEventListener('click', async () => {
        const { room, render } = on, removing = removeRender(room, render);
        const gone = { room, render };
        say(render.designId ? 'Render deleted here. It’s still in your saved designs.' : 'Render deleted.', gone);
        onChange('deleted', room, render);
        undo.focus();
        if (!await removing && deleted === gone) say('Render deleted here, but it couldn’t be taken off this device, so it may come back.', gone);
    });
    undo.addEventListener('click', () => {
        const { room, render } = deleted;
        restoreRender(room, render);
        say();
        onChange('restored', room, render);
        if (bin.offsetParent) bin.focus();
    });
    return {
        buttons: [star, save, bin], notice,
        draw({ room, render, favorite = true, disabled = false }) {
            on = render && { room, render };
            star.hidden = !render || !favorite;
            bin.hidden = !render;
            save.hidden = !render || !send;
            save.disabled = disabled;
            save.textContent = render?.designId ? '✓ In your designs' : render?.saving ? 'Saving…' : render?.notSaved === 'full' ? 'Save, replacing oldest' : 'Save to my designs';
            save.setAttribute('aria-disabled', String(!!(render?.designId || render?.saving)));
            star.disabled = bin.disabled = disabled;
            star.textContent = render?.favorite ? '★ Favorite' : '☆ Favorite';
            star.setAttribute('aria-pressed', String(!!render?.favorite));
            // What was said of one render isn't of the next
            if (!deleted && (render !== last || Object.values(NOT_SAVED).includes(said.textContent))) say();
            if (!deleted && !said.textContent && render && !render.saving && !render.designId && render.notSaved) say(NOT_SAVED[render.notSaved]);
            last = render;
        },
    };
}
