// "Render every room": the rooms of the whole home, each as its 3D guide until its render is
// in. What it will cost is said before it starts, and it can be stopped.
import { renderGuide, viewpointsFor, roomBrief } from './scene.js';
import { finishBrief } from './finishes.js';
import { memory, rendersFor, rendersOfPlan, addRender, whileMaking, saveRender, windowKeys } from './renders.js';
import { ROOM_STYLES } from '../homeStyles.js';
import { kindsOf } from '../furnishRoom.js';
import { pointInPolygon } from '../planGeometry.js';

const AT_ONCE = 2;
const el = (tag, props = {}, ...children) => { const node = Object.assign(document.createElement(tag), props); node.append(...children); return node; };
const count = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;

/**
 * The rooms that can be rendered, each with a name of its own. `wanted`: one that's lived in,
 * so not an empty hall or closet.
 * @param {Array<{ name: string, plan: object, upstairs: boolean }>} floors `plan` as for openRoomRenderDialog
 */
export function roomsToRender(floors) {
    const seen = new Map();
    return floors.flatMap(({ name: floor, plan, upstairs }) => {
        const kinds = kindsOf(plan, upstairs);
        return plan.rooms.flatMap((room) => {
            const view = viewpointsFor(plan, room)[0];
            if (!view) return [];
            const name = room.name || 'Unnamed room', nth = (seen.get(name) || 0) + 1;
            seen.set(name, nth);
            const furnished = plan.furniture.some((f) => f.typeId !== 'stairs' && pointInPolygon(f.cx, f.cy, room.points));
            return [{ floor, plan, room, view, name: nth > 1 ? `${name} (${nth})` : name, wanted: furnished || kinds.has(room.key) }];
        });
    });
}

/**
 * @param {Array} floors as for roomsToRender
 * @param opts.styleId    the home's own style, if it has one
 * @param opts.planKey    what the plan's renders go under (renders.js)
 * @param opts.generate, opts.onMade, opts.onQuota, opts.onRedesign  as for openRoomRenderDialog
 * @param opts.left       async () => how many premium generations there are to use, or null if it can't be told
 */
export function openRenderGallery(floors, { styleId, planKey, generate, left, onMade, onQuota, onRedesign }) {
    const prevFocus = document.activeElement;
    const items = roomsToRender(floors).map((item) => ({ ...item, ticked: false, state: memory.making.has(item.room.renderKey) ? 'making' : '', guide: null }));
    // Renders of rooms that have been changed since, or taken out
    const kept = rendersOfPlan(planKey), there = new Set(items.map((i) => i.room.renderKey));
    for (const [renderKey, renders] of kept) if (!there.has(renderKey)) items.push({ gone: true, room: { renderKey }, name: renders.at(-1).roomName || 'Unnamed room', floor: '', ticked: false, wanted: false, state: '' });
    const newest = kept.flatMap(([, renders]) => renders).sort((a, b) => parseInt(b.id, 10) - parseInt(a.id, 10))[0];
    const state = {
        style: ROOM_STYLES.find((s) => s.id === styleId) || ROOM_STYLES.find((s) => s.label === newest?.styleLabel) || ROOM_STYLES.find((s) => s.id === memory.styleId) || ROOM_STYLES[0],
        left: null, running: false, stopping: false, big: null, opening: null, closed: false, more: false,
    };

    // ── the window ──────────────────────────────────────────────────────
    const button = (action, text, look = 'quiet') => { const b = el('button', { type: 'button', className: `rr-btn rr-btn--${look}`, textContent: text }); b.dataset.action = action; return b; };
    const shut = el('button', { type: 'button', className: 'rr-close', ariaLabel: 'Close', innerHTML: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>' });
    shut.dataset.action = 'close';
    const select = el('select', { id: 'rg-style' }, ...ROOM_STYLES.map((s) => new Option(s.label, s.id, false, s === state.style)));
    const grid = el('ul', { className: 'rg-grid' });
    const bigImage = el('img', { className: 'rg-big-image' }), bigName = el('p', { className: 'rg-big-name' });
    const back = button('back', 'All rooms'), previous = button('previous', 'Previous'), next = button('next', 'Next');
    const big = el('div', { className: 'rg-big', hidden: true }, bigImage, el('div', { className: 'rg-big-bar' }, back, bigName, previous, next));
    const alert = el('p', { className: 'rg-alert', hidden: true });
    alert.setAttribute('role', 'alert');
    const note = el('p', { className: 'rr-note' });
    note.setAttribute('role', 'status');
    const more = button('more', 'Get more'), downloadAll = button('download-all', 'Download all'), download = button('download', 'Download'), redesign = button('redesign', 'Redesign'), go = button('render', '', 'primary');
    const modal = el('div', { className: 'modal show rr-modal rg-modal' }, el('div', { className: 'rr-dialog' },
        el('header', { className: 'rr-header' }, el('div', {}, el('h2', { className: 'rr-title', id: 'rg-title', textContent: 'Render every room' }), el('p', { className: 'rr-sub', textContent: 'Tick the rooms to render. To choose where the camera stands, use Render a room.' })), shut),
        el('div', { className: 'rg-body' }, el('div', { className: 'rg-pick' }, el('label', { htmlFor: 'rg-style', textContent: 'Style' }), select), grid, big),
        el('footer', { className: 'rr-footer rg-footer' }, el('div', { className: 'rg-said' }, alert, note), el('div', { className: 'rr-actions' }, more, downloadAll, download, redesign, go))));
    for (const [name, value] of [['role', 'dialog'], ['aria-modal', 'true'], ['aria-labelledby', 'rg-title']]) modal.firstChild.setAttribute(name, value);

    for (const item of items) {
        item.image = el('img', { alt: '' });
        item.open = el('button', { type: 'button', className: 'rg-picture' }, item.image);
        item.open.addEventListener('click', () => showBig(item));
        item.box = el('input', { type: 'checkbox' });
        item.box.addEventListener('change', () => { item.ticked = item.box.checked; draw(); });
        item.said = el('span', { className: 'rg-room-said' });
        item.card = el('li', { className: 'rg-card' }, item.open, el('label', { className: 'rg-room' }, item.box, el('span', {}, el('strong', { textContent: item.name }), item.said)));
        grid.append(item.card);
    }

    /** The newest render of a room in the style that's picked. */
    const renderOf = (item) => rendersFor(item.room).findLast((r) => r.styleLabel === state.style.label) || null;
    const ticked = () => items.filter((i) => i.ticked && i.state !== 'making');
    const made = () => items.filter(renderOf);

    function draw() {
        const chosen = ticked(), done = made(), short = state.left !== null && chosen.length > state.left;
        const unkept = items.some((i) => rendersFor(i.room).some((r) => r.kept === false));
        select.disabled = state.running;
        for (const [i, { label }] of ROOM_STYLES.entries()) {
            const n = items.filter((item) => rendersFor(item.room).some((r) => r.styleLabel === label)).length;
            select.options[i].textContent = n ? `${label} (${n} rendered)` : label;
        }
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
            const said = item.gone ? 'Not in the plan now' : item.broken ? 'Couldn’t be drawn in 3D' : making ? 'Rendering…' : item.state === 'failed' ? item.why : state.running && item.ticked ? 'Waiting' : render ? 'Rendered' : '';
            item.said.textContent = [floors.length > 1 ? item.floor : '', said].filter(Boolean).join(' · ');
        }
        const shown = state.big && renderOf(state.big);
        big.hidden = !shown;
        grid.hidden = select.parentNode.hidden = !!shown;
        if (shown) {
            bigImage.src = shown.url;
            bigImage.alt = `Render of ${state.big.name}, ${shown.styleLabel.toLowerCase()} style`;
            bigName.textContent = [state.big.name, shown.styleLabel].join(', ');
            previous.disabled = next.disabled = done.length < 2;
        }
        const making = items.filter((i) => i.state === 'making').length;
        if (state.running) {
            note.textContent = state.stopping ? `Stopping once ${making === 1 ? 'the one being made is' : 'the ones being made are'} done.` : `${state.done} of ${state.of} done. Keep this tab open.`;
        } else if (chosen.length) {
            const cost = `${count(chosen.length, 'premium generation')}${state.left === null ? '' : ` of the ${state.left} you have left`}`;
            note.textContent = short
                ? `You have ${count(state.left, 'premium generation')} left. ${state.left ? `Untick ${count(chosen.length - state.left, 'room')}, or get more.` : 'Get more to render these.'}`
                : `This uses ${cost} and takes about ${count(Math.ceil(chosen.length / AT_ONCE), 'minute')}.`;
            if (unkept) note.textContent += ' Download the renders you have before you close or reload this tab.';
        } else note.textContent = unkept ? 'Some renders couldn’t be kept on this device. Download them before you close or reload this tab.' : done.length ? 'Renders are kept with this plan, on this device only. Download the ones you want elsewhere.' : 'Tick a room to render it.';
        more.hidden = state.running || !!shown || !(short || state.more);
        downloadAll.hidden = !!shown || !done.length || state.running;
        download.hidden = redesign.hidden = !shown;
        redesign.disabled = state.running || making > 0 || !!state.opening;
        redesign.textContent = state.opening ? 'Opening…' : 'Redesign';
        go.hidden = !!shown;
        go.textContent = state.running ? 'Stop' : chosen.length ? `Render ${count(chosen.length, 'room')}` : 'Render rooms';
        go.disabled = state.running ? state.stopping : !chosen.length || short || chosen.some((i) => !i.guide);
    }

    function say(text = '') { alert.textContent = text; alert.hidden = !text; }

    /** Tick the rooms worth rendering that haven't been in this style. */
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
        const { room, view, plan, guide } = item;
        item.state = 'making';
        draw();
        try {
            await whileMaking(room, async () => {
                const url = await generate(guide, { stylePrompt: style.prompt, roomBrief: roomBrief(plan, room, view), finishes: finishBrief(room.finish), roomName: room.name || '' });
                if (!url) throw new Error('The render came back empty.');
                const entry = addRender(room, { url, viewLabel: view.label, styleLabel: style.label }); // even if the window has closed
                entry.keeping.then(() => { if (!state.closed) draw(); });
                onMade?.();
            });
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
                // Something's wrong with more than this room: don't put the rest through it
                if (++state.failures >= 2 && !state.stopping) { state.stopping = true; say('Two renders in a row failed, so this stopped. Try again in a few minutes.'); }
            }
        }
        if (!state.closed) draw();
    }

    async function renderAll() {
        const queue = ticked(), style = state.style;
        if (state.running || !queue.length) return;
        Object.assign(state, { running: true, stopping: false, failures: 0, done: 0, of: queue.length, more: false });
        say();
        const work = async () => { while (queue.length && !state.stopping && !state.closed) await renderOne(queue.shift(), style); };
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
    const onKey = windowKeys(modal, () => { if (state.big) showBig(null); else if (!state.running) close(); });
    document.addEventListener('keydown', onKey, true);
    const actions = {
        close, back: () => showBig(null), previous: () => step(-1), next: () => step(1),
        render: () => { if (state.running) { state.stopping = true; draw(); } else renderAll(); },
        download: () => saveRender(renderOf(state.big), state.big.name),
        'download-all': async () => { for (const item of made()) await saveRender(renderOf(item), item.name); },
        redesign: redesignShown,
        more: () => { close(); onQuota?.(); },
    };
    modal.addEventListener('click', (e) => {
        // A stray click beside the window doesn't stop a run
        if (e.target === modal) { if (!state.running) close(); } else actions[e.target.closest('[data-action]')?.dataset.action]?.();
    });
    select.addEventListener('change', () => {
        state.style = ROOM_STYLES.find((s) => s.id === select.value);
        memory.styleId = state.style.id;
        tickUsual();
        draw();
    });

    document.body.appendChild(modal);
    document.body.classList.add('rr-open');
    tickUsual();
    draw();
    shut.focus();
    left().catch(() => null).then((n) => { if (!state.closed) { state.left = n; draw(); } });
    // From before this window was last closed
    for (const item of items) memory.making.get(item.room.renderKey)?.then(() => { if (state.closed || item.state !== 'making') return; item.state = ''; draw(); });
    // One at a time, so the window is there to see at once
    (async () => {
        for (const item of items.filter((i) => !i.gone)) {
            await new Promise((resolve) => setTimeout(resolve));
            if (state.closed) return;
            try { item.guide = renderGuide(item.plan, item.room, item.view); } catch (err) {
                console.error('3D guide failed:', err);
                item.ticked = item.wanted = false;
                item.broken = true;
            }
            draw();
        }
    })();
}
