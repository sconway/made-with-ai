// A window of cards that can each be rendered: what "Render every room" (gallery.js) and
// "Compare styles" (compareStyles.js) are made of. What it will cost is said before it
// starts, and it can be stopped.
import { renderGuide, roomBrief } from './scene.js';
import { finishBrief } from './finishes.js';
import { renderActions } from './renderActions.js';
import { rendersFor, addRender, saveToDesigns, whileMaking, saveRender, windowKeys } from './renders.js';

const AT_ONCE = 2;
export const el = (tag, props = {}, ...children) => { const node = Object.assign(document.createElement(tag), props); node.append(...children); return node; };
const count = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;

/**
 * An item is a card: { name, room, plan, view, wanted }, with `wanted` for ones to tick to
 * begin with, `making` for one that's on its way already, and `gone` for one that's only there to look at.
 * @param {object} spec
 * @param {string} spec.title
 * @param {string} spec.sub       what to do here
 * @param {string} spec.noun      what a card is of: "room"
 * @param {HTMLElement} spec.pick what goes above the cards; hidden while one is shown big
 * @param {HTMLElement} [spec.board]  where the cards go, if `arrange` puts them there
 * @param {(items: Array) => void} [spec.arrange]  called whenever the cards may belong elsewhere
 * @param {(item) => object} spec.styleFor   the style to render it in
 * @param {(item) => object|null} spec.renderOf  the render it has, if any
 * @param {(item, render) => string} spec.caption  under a render shown big
 * @param {(item) => string} [spec.fact]     something to say on its card
 * @param {{ text: string, act: (item) => void }} [spec.use]  a button to choose a rendered one, which closes the window
 * @param {{ text: string, act: (item) => void }} [spec.drop]  a button to take a card out of the window
 * @param {(state) => void} [spec.onDraw]
 * @param spec.generate, spec.onMade, spec.saveDesign, spec.onQuota, spec.onRedesign  as for openRoomRenderDialog
 * @param spec.left       async () => how many premium generations there are to use, or null if it can't be told
 * @returns {{ setItems: (items: Array) => void, retick: () => void, ticked: () => Array }}
 */
export function openRenderWindow(spec) {
    const { noun, styleFor, renderOf, generate, left, onMade, saveDesign, onQuota, onRedesign } = spec;
    const prevFocus = document.activeElement;
    let items = [];
    const state = { left: null, running: false, stopping: false, big: null, opening: null, closed: false, more: false };

    // ── the window ──────────────────────────────────────────────────────
    const button = (action, text, look = 'quiet') => { const b = el('button', { type: 'button', className: `rr-btn rr-btn--${look}`, textContent: text }); b.dataset.action = action; return b; };
    const shut = el('button', { type: 'button', className: 'rr-close', ariaLabel: 'Close', innerHTML: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>' });
    shut.dataset.action = 'close';
    const grid = spec.board || el('ul', { className: 'rg-grid' });
    const bigImage = el('img', { className: 'rg-big-image' }), bigName = el('p', { className: 'rg-big-name' });
    const back = button('back', `All ${noun}s`), previous = button('previous', 'Previous'), next = button('next', 'Next');
    const actionsOf = renderActions((what, _room, render) => {
        if (what === 'favorite' || what === 'saved') { if (!state.closed) draw(); return; }
        const item = items.find((i) => renderOf(i) === render);
        if (what === 'deleted') { state.big = null; draw(); } else if (item) showBig(item); else draw();
    }, saveDesign);
    const big = el('div', { className: 'rg-big', hidden: true }, bigImage, el('div', { className: 'rg-big-bar' }, back, bigName, ...actionsOf.buttons, previous, next));
    const alert = el('p', { className: 'rg-alert', hidden: true });
    alert.setAttribute('role', 'alert');
    const note = el('p', { className: 'rr-note' });
    note.setAttribute('role', 'status');
    const more = button('more', 'Get more'), downloadAll = button('download-all', 'Download all'), download = button('download', 'Download'), redesign = button('redesign', 'Redesign'), use = button('use', spec.use?.text || '', 'primary'), go = button('render', '', 'primary');
    const modal = el('div', { className: 'modal show rr-modal rg-modal' }, el('div', { className: 'rr-dialog' },
        el('header', { className: 'rr-header' }, el('div', {}, el('h2', { className: 'rr-title', id: 'rg-title', textContent: spec.title }), el('p', { className: 'rr-sub', textContent: spec.sub })), shut),
        el('div', { className: 'rg-body' }, spec.pick, grid, big),
        el('footer', { className: 'rr-footer rg-footer' }, el('div', { className: 'rg-said' }, alert, actionsOf.notice, note), el('div', { className: 'rr-actions' }, more, downloadAll, download, redesign, use, go))));
    for (const [name, value] of [['role', 'dialog'], ['aria-modal', 'true'], ['aria-labelledby', 'rg-title']]) modal.firstChild.setAttribute(name, value);

    function addCard(item) {
        item.ticked = false;
        item.state = item.making ? 'making' : '';
        item.image = el('img', { alt: '' });
        item.open = el('button', { type: 'button', className: 'rg-picture' }, item.image);
        item.open.addEventListener('click', () => showBig(item));
        item.box = el('input', { type: 'checkbox' });
        item.box.addEventListener('change', () => { item.ticked = item.box.checked; draw(); });
        item.said = el('span', { className: 'rg-room-said' });
        item.card = el('li', { className: 'rg-card' }, item.open, el('label', { className: 'rg-room' }, item.box, el('span', {}, el('strong', { textContent: item.name }), item.said)));
        if (spec.use) {
            item.use = el('button', { type: 'button', className: 'rr-btn rr-btn--quiet rg-use', textContent: spec.use.text, ariaLabel: `${spec.use.text}: ${item.name}` });
            item.use.addEventListener('click', () => useIt(item));
            item.card.append(item.use);
        }
        if (spec.drop) {
            item.drop = el('button', { type: 'button', className: 'rr-btn rr-btn--quiet rg-use', textContent: spec.drop.text, ariaLabel: `${spec.drop.text}: ${item.name}` });
            item.drop.addEventListener('click', () => dropIt(item));
            item.card.append(item.drop);
        }
        if (!spec.board) grid.append(item.card);
    }

    const ticked = () => items.filter((i) => i.ticked && i.state !== 'making');
    const made = () => items.filter(renderOf);

    function draw() {
        const chosen = ticked(), done = made(), short = state.left !== null && chosen.length > state.left;
        const unkept = items.some((i) => rendersFor(i.room).some((r) => r.kept === false && !r.designId && !r.saving));
        spec.onDraw?.(state);
        for (const item of items) {
            const render = renderOf(item), making = item.state === 'making';
            const src = render?.url || item.guide || '';
            if (src && item.image.getAttribute('src') !== src) item.image.src = src;
            item.card.dataset.state = making ? 'making' : item.state === 'failed' ? 'failed' : render ? 'done' : '';
            item.open.disabled = !render;
            item.open.setAttribute('aria-label', render ? `See the render of ${item.name}` : `3D guide of ${item.name}`);
            item.card.hidden = !!item.gone && !render;
            item.box.hidden = !!item.gone;
            item.box.checked = item.ticked;
            item.box.disabled = state.running || making || !!item.broken || !!item.gone;
            const said = item.gone ? 'Not in the plan now' : item.broken ? 'Couldn’t be drawn in 3D' : making ? 'Rendering…' : item.state === 'failed' ? item.why : state.running && item.ticked ? 'Waiting' : render?.favorite ? '★ Favorite' : render ? 'Rendered' : '';
            item.said.textContent = [spec.fact?.(item), said].filter(Boolean).join(' · ');
            if (item.drop) item.drop.disabled = state.running || making;
            if (item.use) { item.use.hidden = !render; item.use.disabled = state.running || items.some((i) => i.state === 'making'); }
        }
        spec.arrange?.(items, state);
        const shown = state.big && renderOf(state.big);
        big.hidden = !shown;
        grid.hidden = spec.pick.hidden = !!shown;
        if (shown) {
            bigImage.src = shown.url;
            bigImage.alt = `Render of ${spec.caption(state.big, shown)} style`;
            bigName.textContent = spec.caption(state.big, shown);
            previous.disabled = next.disabled = done.length < 2;
        }
        actionsOf.draw({ room: state.big?.room, render: shown, favorite: !state.big?.gone, disabled: !!state.opening });
        const making = items.filter((i) => i.state === 'making').length;
        if (state.running) {
            note.textContent = state.stopping ? `Stopping once ${making === 1 ? 'the one being made is' : 'the ones being made are'} done.` : `${state.done} of ${state.of} done. Keep this tab open.`;
        } else if (chosen.length) {
            const cost = `${count(chosen.length, 'premium generation')}${state.left === null ? '' : ` of the ${state.left} you have left`}`;
            note.textContent = short
                ? `You have ${count(state.left, 'premium generation')} left. ${state.left ? `Untick ${count(chosen.length - state.left, noun)}, or get more.` : 'Get more to render these.'}`
                : `This uses ${cost} and takes about ${count(Math.ceil(chosen.length / AT_ONCE), 'minute')}.`;
            if (unkept) note.textContent += ' Download the renders you have before you close or reload this tab.';
        } else note.textContent = unkept ? 'Some renders couldn’t be kept on this device. Download them before you close or reload this tab.' : shown?.notSaved ? '' /* it's said above */ : done.length ? whereKept(done.map(renderOf)) : `Tick a ${noun} to render it.`;
        more.hidden = state.running || !!shown || !(short || state.more);
        downloadAll.hidden = !!shown || !done.length || state.running;
        download.hidden = redesign.hidden = !shown;
        redesign.disabled = state.running || making > 0 || !!state.opening;
        redesign.textContent = state.opening ? 'Opening…' : 'Redesign';
        go.hidden = !!shown;
        use.hidden = !shown || !spec.use;
        use.disabled = redesign.disabled;
        go.textContent = state.running ? 'Stop' : chosen.length ? `Render ${count(chosen.length, noun)}` : `Render ${noun}s`;
        go.disabled = state.running ? state.stopping : !chosen.length || short || chosen.some((i) => !i.guide);
    }

    function whereKept(renders) {
        const out = renders.filter((r) => !r.designId), full = out.filter((r) => r.notSaved === 'full').length;
        if (out.some((r) => r.saving)) return 'Adding to your saved designs…';
        if (full) return `Your saved designs are full, so ${full === 1 ? 'one render wasn’t' : `${full} renders weren’t`} added. Open one to save it in place of your oldest design.`;
        if (!out.length) return 'Renders are kept with this plan and in your saved designs.';
        return out.length === renders.length ? 'Renders are kept with this plan, on this device only. Open one to save it to your designs.' : `${count(out.length, 'render')} ${out.length === 1 ? 'isn’t' : 'aren’t'} in your saved designs. Open one to save it.`;
    }

    function say(text = '') { alert.textContent = text; alert.hidden = !text; }

    /** Tick the ones worth rendering that haven't been. */
    function tickUsual() {
        for (const item of items) {
            item.ticked = item.wanted && !renderOf(item) && item.state !== 'making';
            if (item.state === 'failed') item.state = '';
        }
    }

    function showBig(item) {
        state.big = item;
        draw();
        (item ? back : (state.from?.open ?? go)).focus();
        if (item) state.from = item;
    }
    function step(by) {
        const done = made();
        state.big = state.from = done[(done.indexOf(state.big) + by + done.length) % done.length];
        draw();
    }

    // ── rendering ───────────────────────────────────────────────────────
    async function renderOne(item, style) {
        const { room, view, plan, guide } = item, finishes = finishBrief(room.finish);
        item.state = 'making';
        draw();
        try {
            await whileMaking(room, style.label, async () => {
                const url = await generate(guide, { stylePrompt: style.prompt, roomBrief: roomBrief(plan, room, view), finishes, roomName: room.name || '' });
                if (!url) throw new Error('The render came back empty.');
                const entry = addRender(room, { url, viewLabel: view.label, styleLabel: style.label, finishes, place: view.place }); // even if the window has closed
                entry.keeping.then(() => { if (!state.closed) draw(); });
                if (saveDesign) saveToDesigns(room, entry, saveDesign).then(() => { if (!state.closed) draw(); });
                onMade?.();
            }, view.place);
            item.state = '';
            item.ticked = false;
            state.failures = 0;
            state.done++;
        } catch (err) {
            item.state = 'failed';
            if (err?.code === 'QUOTA_EXCEEDED') {
                item.state = '';
                state.stopping = true;
                // Only the monthly limit has a number; the others say what they are
                state.more = err.quota?.limit != null;
                say(state.more ? 'You’ve used all your premium generations, so the rest weren’t rendered.' : err.message);
            } else {
                console.error(`Could not render ${item.name}:`, err);
                item.why = err?.name === 'AbortError' ? 'Took too long. It may have used a generation.' : 'Didn’t render';
                // Something's wrong with more than this one: don't put the rest through it
                if (++state.failures >= 2 && !state.stopping) { state.stopping = true; say('Two renders in a row failed, so this stopped. Try again in a few minutes.'); }
            }
        }
        if (!state.closed) draw();
    }

    async function renderAll() {
        const queue = ticked().map((item) => [item, styleFor(item)]);
        if (state.running || !queue.length) return;
        Object.assign(state, { running: true, stopping: false, failures: 0, done: 0, of: queue.length, more: false });
        say();
        // They've gone to the top, side by side
        if (spec.board) { draw(); modal.querySelector('.rg-body').scrollTop = 0; }
        const work = async () => { while (queue.length && !state.stopping && !state.closed) await renderOne(...queue.shift()); };
        await Promise.all(Array.from({ length: AT_ONCE }, work));
        Object.assign(state, { running: false, stopping: false });
        const now = await left().catch(() => null); // which also puts the count in the app right
        if (state.closed) return;
        state.left = now;
        draw();
    }

    async function redesignShown() {
        if (state.opening) return;
        const opening = state.opening = new AbortController();
        say();
        draw();
        try {
            await onRedesign(renderOf(state.big).url, { signal: opening.signal });
            if (!state.closed) close();
        } catch (err) {
            state.opening = null;
            if (state.closed) return;
            console.error('Could not open the render in the redesign flow:', err);
            say(err?.userMessage || 'That render didn’t open. Check your connection and try again.');
            draw();
        }
    }

    // ── open / close ────────────────────────────────────────────────────
    function close() {
        if (state.closed) return;
        state.closed = true; // no more are started; those being made are kept for next time
        state.opening?.abort();
        document.removeEventListener('keydown', onKey, true);
        modal.remove();
        document.body.classList.remove('rr-open');
        prevFocus?.focus?.();
    }
    function useIt(item) {
        close();
        spec.use.act(item);
    }
    /** Take a card out. With the last one, the window has nothing to show. */
    function dropIt(item) {
        const at = items.indexOf(item);
        items = items.filter((i) => i !== item);
        item.card.remove();
        spec.drop.act(item);
        if (!items.length) { close(); return; }
        draw();
        items[Math.min(at, items.length - 1)].drop.focus();
    }
    const onKey = windowKeys(modal, () => { if (state.big) showBig(null); else if (!state.running) close(); });
    document.addEventListener('keydown', onKey, true);
    const actions = {
        close, back: () => showBig(null), previous: () => step(-1), next: () => step(1),
        render: () => { if (state.running) { state.stopping = true; draw(); } else renderAll(); },
        download: () => saveRender(renderOf(state.big), state.big.fileName || state.big.name),
        'download-all': async () => { for (const item of made()) await saveRender(renderOf(item), item.fileName || item.name); },
        redesign: redesignShown,
        use: () => useIt(state.big),
        more: () => { close(); onQuota?.(); },
    };
    modal.addEventListener('click', (e) => {
        // A stray click beside the window doesn't stop a run
        if (e.target === modal) { if (!state.running) close(); } else actions[e.target.closest('[data-action]')?.dataset.action]?.();
    });
    document.body.appendChild(modal);
    document.body.classList.add('rr-open');
    /** Put these cards in the window in place of any there. Not while it's rendering. */
    function setItems(list) {
        for (const { card } of items) card.remove();
        items = list;
        state.big = state.from = null;
        items.forEach(addCard);
        say();
        tickUsual();
        draw();
        // From before this window was last closed
        for (const item of list) item.making?.then(() => { if (state.closed || items !== list || item.state !== 'making') return; item.state = ''; draw(); });
        // One at a time, so the window is there to see at once
        (async () => {
            for (const item of list.filter((i) => !i.gone)) {
                await new Promise((resolve) => setTimeout(resolve));
                if (state.closed || items !== list) return;
                try { item.guide = renderGuide(item.plan, item.room, item.view); } catch (err) {
                    console.error('3D guide failed:', err);
                    item.ticked = item.wanted = false;
                    item.broken = true;
                }
                draw();
            }
        })();
    }

    setItems(spec.items);
    shut.focus();
    left().catch(() => null).then((n) => { if (!state.closed) { state.left = n; draw(); } });
    return { setItems, retick: () => { tickUsual(); draw(); }, ticked: () => items.filter((i) => i.ticked) };
}
