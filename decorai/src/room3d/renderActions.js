// A render shown big can be made its room's favorite, which the presentation uses, or be
// deleted. It was paid for, so deleting can be undone until its window closes.
import { removeRender, restoreRender, setFavorite } from './renders.js';

/**
 * @param {(what: 'favorite'|'deleted'|'restored', room, render) => void} onChange  to draw it again
 * @returns {{ buttons: HTMLElement[], notice: HTMLElement, draw: Function }} `draw({ room, render, favorite, disabled })`
 *   shows the buttons for a render, or hides them if there's none; `favorite: false` leaves that one out
 */
export function renderActions(onChange) {
    const button = (text) => Object.assign(document.createElement('button'), { type: 'button', className: 'rr-btn rr-btn--quiet rr-keep-btn', textContent: text });
    const star = button('☆ Favorite'), bin = button('Delete'), undo = button('Undo');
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
    bin.addEventListener('click', async () => {
        const { room, render } = on, removing = removeRender(room, render);
        const gone = { room, render };
        say('Render deleted.', gone);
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
        buttons: [star, bin], notice,
        draw({ room, render, favorite = true, disabled = false }) {
            on = render && { room, render };
            star.hidden = !render || !favorite;
            bin.hidden = !render;
            star.disabled = bin.disabled = disabled;
            star.textContent = render?.favorite ? '★ Favorite' : '☆ Favorite';
            star.setAttribute('aria-pressed', String(!!render?.favorite));
            // What was said of one render isn't of the next
            if (!deleted && render !== last) say();
            last = render;
        },
    };
}
