// "Render a room" dialog. The whole floor is shown as a small plan; one room is chosen at a
// time, a camera marker shows where the shot is taken from, and the render is built from a 3D
// guide of the entire floor so doorways, windows and neighboring rooms come out right.
import { renderGuide, viewpointsFor, describeRoom, roomBrief } from './scene.js';
import { finishBrief, finishLabel } from './finishes.js';
import { formatArea, formatLength } from '../planGeometry.js';
import { ROOM_STYLES } from '../homeStyles.js';
import { renderActions } from './renderActions.js';
import { memory, rendersFor, addRender, saveToDesigns, whileMaking, saveRender, windowKeys } from './renders.js';

export { ROOM_STYLES };

const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const r2 = (v) => Math.round(v * 100) / 100;

/**
 * @param plan   { rooms: [{ id, key, renderKey, name, points, finish }], walls, furniture } in feet (see scene.js)
 * @param opts.generate  async (guideDataUrl, { stylePrompt, roomBrief, finishes, roomName }) => imageUrl
 * @param opts.onMade    called when a render is in, even if the window has closed
 * @param opts.saveDesign  puts a render in the saved designs, as `send` in saveToDesigns (renders.js)
 * @param opts.onQuota   called when generation is refused for quota (dialog closes first)
 * @param opts.onRedesign  async (imageUrl, { signal }) => opens a render in the redesign flow, behind this dialog,
 *                         which then closes. Throws a message to show; `signal` aborts if the dialog closes first.
 * @param opts.initialRoomId optional
 * @param opts.styleId   optional: the home's own style, to start with
 * @param opts.initialView   optional: a view of someone's own in that room, offered before the usual ones
 */
export function openRoomRenderDialog(plan, { generate, onMade, saveDesign, onQuota, onRedesign, initialRoomId, initialView, styleId } = {}) {
    const rooms = plan.rooms;
    if (!rooms.length) return;
    const state = {
        room: rooms.find(r => r.id === initialRoomId) || rooms[0],
        views: [], view: null,
        style: ROOM_STYLES.find(s => s.id === styleId) || ROOM_STYLES.find(s => s.id === memory.styleId) || ROOM_STYLES[0],
        guide: null, shown: 'guide', current: null, busy: false, opening: null
    };
    const ownRoom = initialView && state.room;
    const prevFocus = document.activeElement;

    const modal = document.createElement('div');
    modal.className = 'modal show rr-modal';
    modal.innerHTML = `
        <div class="rr-dialog" role="dialog" aria-modal="true" aria-labelledby="rr-title">
            <header class="rr-header">
                <div>
                    <h2 class="rr-title" id="rr-title">Render a room</h2>
                    <p class="rr-sub">Pick a room on the plan, a style, and where the camera stands.</p>
                </div>
                <button type="button" class="rr-close" data-action="close" aria-label="Close">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                </button>
            </header>
            <div class="rr-body">
                <aside class="rr-side">
                    <div class="rr-plan-wrap">
                        <svg class="rr-plan" role="radiogroup" aria-label="Rooms"></svg>
                    </div>
                    <div class="rr-room-meta">
                        <h3 class="rr-room-name"></h3>
                        <p class="rr-room-facts"></p>
                    </div>
                    <fieldset class="rr-group">
                        <legend class="rr-h">Camera</legend>
                        <div class="rr-views"></div>
                    </fieldset>
                    <fieldset class="rr-group">
                        <legend class="rr-h">Style</legend>
                        <div class="rr-styles"></div>
                    </fieldset>
                </aside>
                <section class="rr-main" aria-label="Preview">
                    <div class="rr-stage">
                        <img class="rr-image" alt="">
                        <div class="rr-stage-tabs" role="tablist" aria-label="Preview" hidden>
                            <button type="button" role="tab" data-show="guide">3D guide</button>
                            <button type="button" role="tab" data-show="render">Render</button>
                        </div>
                        <div class="rr-working" hidden>
                            <div class="rr-working-bar"><span></span></div>
                            <p class="rr-working-text"></p>
                        </div>
                        <p class="rr-stage-error" role="alert" hidden></p>
                    </div>
                    <div class="rr-caption">
                        <p class="rr-caption-view"></p>
                        <ol class="rr-history" aria-label="Renders of this room"></ol>
                    </div>
                    <div class="rr-keep"></div>
                </section>
            </div>
            <footer class="rr-footer">
                <p class="rr-note">Each render uses one premium generation, takes about a minute, and is added to your saved designs.</p>
                <div class="rr-actions">
                    <button type="button" class="rr-btn rr-btn--quiet" data-action="download" disabled>Download</button>
                    <button type="button" class="rr-btn rr-btn--quiet" data-action="redesign" disabled>Redesign</button>
                    <button type="button" class="rr-btn rr-btn--primary" data-action="render">Render room</button>
                </div>
            </footer>
        </div>`;
    document.body.appendChild(modal);
    document.body.classList.add('rr-open');

    const $ = (sel) => modal.querySelector(sel);
    const planSvg = $('.rr-plan'), image = $('.rr-image'), tabs = $('.rr-stage-tabs');
    const renderBtn = $('[data-action="render"]'), downloadBtn = $('[data-action="download"]'), redesignBtn = $('[data-action="redesign"]');

    const actionsOf = renderActions((what, room, render) => {
        if (room === state.room && (what === 'deleted' || what === 'restored')) {
            state.current = what === 'restored' ? render : rendersFor(room).at(-1) || null;
            state.shown = state.current && !state.busy ? 'render' : 'guide';
        }
        drawStage();
    }, saveDesign);
    $('.rr-keep').append(...actionsOf.buttons, actionsOf.notice);

    // ── plan ────────────────────────────────────────────────────────────
    const all = rooms.flatMap(r => r.points);
    const minX = Math.min(...all.map(p => p.x)), maxX = Math.max(...all.map(p => p.x));
    const minY = Math.min(...all.map(p => p.y)), maxY = Math.max(...all.map(p => p.y));
    const span = Math.max(maxX - minX, maxY - minY);
    const pad = span * 0.06;
    planSvg.setAttribute('viewBox', `${r2(minX - pad)} ${r2(minY - pad)} ${r2(maxX - minX + pad * 2)} ${r2(maxY - minY + pad * 2)}`);
    const labelSize = span / 32;

    function drawPlan() {
        const roomEls = rooms.map(r => {
            const pts = r.points.map(p => `${r2(p.x)},${r2(p.y)}`).join(' ');
            const c = r.points.reduce((a, p) => ({ x: a.x + p.x / r.points.length, y: a.y + p.y / r.points.length }), { x: 0, y: 0 });
            const on = r === state.room;
            const area = describeRoom(plan, r).areaFt;
            const name = r.name || 'Unnamed room';
            return `<g class="rr-room${on ? ' is-on' : ''}" data-room="${esc(r.id)}" role="radio" tabindex="${on ? 0 : -1}" aria-checked="${on}" aria-label="${esc(name)}, ${Math.round(area)} square feet">
                <polygon points="${pts}"/>
                ${area > 25 ? `<text x="${r2(c.x)}" y="${r2(c.y)}" font-size="${r2(labelSize)}">${esc(r.name || '')}</text>` : ''}
            </g>`;
        }).join('');
        const wallEls = plan.walls.map(w => {
            const dx = w.b.x - w.a.x, dy = w.b.y - w.a.y, L = Math.hypot(dx, dy) || 1;
            const at = (t) => `${r2(w.a.x + (dx / L) * t)},${r2(w.a.y + (dy / L) * t)}`;
            const ops = (w.openings || []).map(o => [Math.max(0, o.position * L - o.width / 2), Math.min(L, o.position * L + o.width / 2), o.type]).sort((a, b) => a[0] - b[0]);
            let d = '', glass = '', cur = 0;
            for (const [s, e, type] of ops) {
                if (s > cur) d += `M${at(cur)}L${at(s)}`;
                if (type === 'window') glass += `M${at(s)}L${at(e)}`;
                cur = Math.max(cur, e);
            }
            if (cur < L) d += `M${at(cur)}L${at(L)}`;
            const t = r2(Math.max(w.thickness, span / 220));
            return `${d ? `<path class="rr-wall" d="${d}" stroke-width="${t}"/>` : ''}${glass ? `<path class="rr-glass" d="${glass}" stroke-width="${r2(t * 0.35)}"/>` : ''}`;
        }).join('');
        // camera: marker + view cone; other positions in this room as small hollow dots
        let cam = '';
        if (state.view) {
            const v = state.view, ang = Math.atan2(v.look.y - v.pos.y, v.look.x - v.pos.x), half = ((v.fov || 84) * Math.PI) / 360;
            const reach = Math.min(Math.max(span / 5, 6), 14);
            const p1 = { x: v.pos.x + Math.cos(ang - half) * reach, y: v.pos.y + Math.sin(ang - half) * reach };
            const p2 = { x: v.pos.x + Math.cos(ang + half) * reach, y: v.pos.y + Math.sin(ang + half) * reach };
            const others = state.views.filter(o => o !== v).map(o =>
                `<circle class="rr-cam-alt" data-view="${o.id}" cx="${r2(o.pos.x)}" cy="${r2(o.pos.y)}" r="${r2(span / 90)}"><title>${esc(o.label)}</title></circle>`).join('');
            cam = `<path class="rr-cone" d="M${r2(v.pos.x)},${r2(v.pos.y)} L${r2(p1.x)},${r2(p1.y)} A${r2(reach)},${r2(reach)} 0 0 1 ${r2(p2.x)},${r2(p2.y)} Z"/>
                ${others}<circle class="rr-cam" cx="${r2(v.pos.x)}" cy="${r2(v.pos.y)}" r="${r2(span / 70)}"/>`;
        }
        planSvg.innerHTML = `<g class="rr-rooms">${roomEls}</g><g class="rr-walls">${wallEls}</g><g class="rr-camera">${cam}</g>`;
    }

    planSvg.addEventListener('click', (e) => {
        if (state.busy) return;
        const alt = e.target.closest('[data-view]');
        if (alt) { selectView(state.views.find(v => v.id === alt.dataset.view)); return; }
        const g = e.target.closest('[data-room]');
        if (g) selectRoom(rooms.find(r => r.id === g.dataset.room));
    });
    planSvg.addEventListener('keydown', (e) => {
        const g = e.target.closest('[data-room]');
        if (!g || state.busy) return;
        const i = rooms.findIndex(r => r.id === g.dataset.room);
        let next = null;
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = rooms[(i + 1) % rooms.length];
        if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = rooms[(i - 1 + rooms.length) % rooms.length];
        if (e.key === ' ' || e.key === 'Enter') next = rooms[i];
        if (!next) return;
        e.preventDefault();
        selectRoom(next);
        planSvg.querySelector(`[data-room="${CSS.escape(next.id)}"]`)?.focus();
    });

    // ── camera + style lists ────────────────────────────────────────────
    function drawViews() {
        $('.rr-views').innerHTML = state.views.map(v => `
            <label class="rr-option${v === state.view ? ' is-on' : ''}">
                <input type="radio" name="rr-view" value="${v.id}" ${v === state.view ? 'checked' : ''} ${state.busy ? 'disabled' : ''}>
                <span>${esc(v.label)}</span>
            </label>`).join('') || '<p class="rr-empty">This room is too small to place a camera in.</p>';
    }
    $('.rr-views').addEventListener('change', (e) => selectView(state.views.find(v => v.id === e.target.value)));

    function drawStyles() {
        $('.rr-styles').innerHTML = ROOM_STYLES.map(s => `
            <label class="rr-style${s === state.style ? ' is-on' : ''}">
                <input type="radio" name="rr-style" value="${s.id}" ${s === state.style ? 'checked' : ''} ${state.busy ? 'disabled' : ''}>
                <span class="rr-swatches" aria-hidden="true">${s.swatches.map(c => `<i style="background:${c}"></i>`).join('')}</span>
                <span class="rr-style-text"><span class="rr-style-name">${esc(s.label)}</span><span class="rr-style-desc">${esc(s.desc)}</span></span>
            </label>`).join('');
    }
    $('.rr-styles').addEventListener('change', (e) => {
        state.style = ROOM_STYLES.find(s => s.id === e.target.value) || state.style;
        memory.styleId = state.style.id;
        drawStyles();
    });

    // ── stage ───────────────────────────────────────────────────────────
    function drawStage() {
        const list = rendersFor(state.room);
        const showRender = state.shown === 'render' && state.current;
        image.src = showRender ? state.current.url : (state.guide || '');
        image.alt = showRender
            ? `Render of ${state.room.name || 'the room'}, ${state.current.styleLabel.toLowerCase()} style, ${state.current.viewLabel.toLowerCase()}`
            : `3D guide of ${state.room.name || 'the room'} that the render is based on`;
        tabs.hidden = !state.current;
        tabs.querySelectorAll('[role="tab"]').forEach(t => {
            const on = t.dataset.show === (showRender ? 'render' : 'guide');
            t.setAttribute('aria-selected', String(on));
            t.tabIndex = on ? 0 : -1;
        });
        $('.rr-caption-view').textContent = showRender
            ? `${state.current.styleLabel}, ${state.current.viewLabel.charAt(0).toLowerCase()}${state.current.viewLabel.slice(1)}`
            : (state.view ? `3D guide, ${state.view.label.charAt(0).toLowerCase()}${state.view.label.slice(1)}` : '');
        $('.rr-history').innerHTML = list.map((r, i) => `
            <li><button type="button" class="${r === state.current && showRender ? 'is-on' : ''}" data-render="${i}" aria-label="Show render ${i + 1}: ${esc(r.styleLabel)}, ${esc(r.viewLabel)}${r.favorite ? ', favorite' : ''}">
                <img src="${esc(r.url)}" alt="">${r.favorite ? '<span class="rr-star" aria-hidden="true">★</span>' : ''}</button></li>`).join('');
        actionsOf.draw({ room: state.room, render: showRender ? state.current : null, disabled: !!state.opening });
        downloadBtn.disabled = !showRender;
        redesignBtn.disabled = !showRender || state.busy || !!state.opening;
        redesignBtn.textContent = state.opening ? 'Opening…' : 'Redesign';
        renderBtn.textContent = state.busy ? 'Rendering…' : (list.length ? 'Render again' : 'Render room');
        renderBtn.disabled = state.busy || !!state.opening || !state.guide;
    }
    tabs.addEventListener('click', (e) => {
        const t = e.target.closest('[data-show]');
        if (!t) return;
        state.shown = t.dataset.show;
        drawStage();
    });
    $('.rr-history').addEventListener('click', (e) => {
        const b = e.target.closest('[data-render]');
        if (!b) return;
        state.current = rendersFor(state.room)[+b.dataset.render];
        state.shown = 'render';
        drawStage();
    });

    function refreshGuide() {
        state.guide = null;
        if (state.view) {
            try { state.guide = renderGuide(plan, state.room, state.view); } catch (err) { console.error('3D guide failed:', err); }
        }
        $('.rr-stage-error').hidden = true;
        drawStage();
    }

    function selectRoom(room) {
        if (!room) return;
        state.room = room;
        state.views = [...(room === ownRoom ? [initialView] : []), ...viewpointsFor(plan, room)];
        state.view = state.views[0] || null;
        const list = rendersFor(room);
        state.current = list[list.length - 1] || null;
        state.shown = state.current ? 'render' : 'guide';
        const f = describeRoom(plan, room);
        $('.rr-room-name').textContent = room.name || 'Unnamed room';
        $('.rr-room-facts').textContent = (plan.unit === 'm'
            ? `${formatLength(f.widthFt, 'm')} × ${formatLength(f.depthFt, 'm')}, ${formatArea(f.areaFt, 'm')}`
            : `${Math.round(f.widthFt)} × ${Math.round(f.depthFt)} ft, ${formatArea(f.areaFt, 'ft')}`)
            + (f.windows.length ? `, ${f.windows.length} window${f.windows.length === 1 ? '' : 's'}` : '')
            + (finishLabel(room.finish) ? `. ${finishLabel(room.finish)}` : '');
        drawPlan(); drawViews(); refreshGuide();
    }

    function selectView(view) {
        if (!view || state.busy) return;
        state.view = view;
        state.shown = 'guide';
        drawPlan(); drawViews(); refreshGuide();
    }

    // ── render ──────────────────────────────────────────────────────────
    async function render() {
        if (state.busy || !state.guide || !state.view) return;
        const room = state.room, view = state.view, style = state.style, guide = state.guide, finishes = finishBrief(room.finish);
        state.busy = true;
        state.shown = 'guide';
        $('.rr-working').hidden = false;
        $('.rr-working-text').textContent = room.name ? `Rendering ${room.name}…` : 'Rendering the room…';
        $('.rr-stage-error').hidden = true;
        modal.classList.add('is-busy');
        drawViews(); drawStyles(); drawStage();
        try {
            const entry = await whileMaking(room, style.label, async () => {
                const url = await generate(guide, { stylePrompt: style.prompt, roomBrief: roomBrief(plan, room, view), finishes, roomName: room.name || '' });
                if (!url) throw new Error('The render came back empty. Try again.');
                const made = addRender(room, { url, viewLabel: view.label, styleLabel: style.label, finishes });
                if (saveDesign) saveToDesigns(room, made, saveDesign).then(() => { if (modal.isConnected) drawStage(); });
                return made;
            });
            onMade?.();
            if (state.room === room) { state.current = entry; state.shown = 'render'; }
        } catch (err) {
            if (err && err.code === 'QUOTA_EXCEEDED') { close(); onQuota?.(); return; }
            const msg = $('.rr-stage-error');
            msg.textContent = err?.message ? `Render failed: ${err.message}` : 'Render failed. Try again.';
            msg.hidden = false;
        } finally {
            state.busy = false;
            modal.classList.remove('is-busy');
            if (!modal.isConnected) return;
            $('.rr-working').hidden = true;
            drawViews(); drawStyles(); drawStage();
        }
    }

    const download = () => state.current && saveRender(state.current, state.room.name);

    /** Hand the render on screen to the redesign flow, where every style is. */
    async function redesign() {
        if (!state.current || state.busy || state.opening) return;
        const opening = state.opening = new AbortController();
        $('.rr-stage-error').hidden = true;
        drawStage();
        try {
            await onRedesign(state.current.url, { signal: opening.signal });
            if (modal.isConnected) close();
        } catch (err) {
            state.opening = null;
            if (!modal.isConnected) return;
            console.error('Could not open the render in the redesign flow:', err);
            const msg = $('.rr-stage-error');
            msg.textContent = err?.userMessage || 'That render didn’t open. Check your connection and try again.';
            msg.hidden = false;
            drawStage();
        }
    }

    // ── open / close ────────────────────────────────────────────────────
    function close() {
        state.opening?.abort();
        document.removeEventListener('keydown', onKey, true);
        modal.remove();
        document.body.classList.remove('rr-open');
        prevFocus?.focus?.();
    }
    const onKey = windowKeys(modal, close);
    document.addEventListener('keydown', onKey, true);
    modal.addEventListener('click', (e) => {
        const action = e.target.closest('[data-action]')?.dataset.action;
        if (action === 'close' || e.target === modal) close();
        if (action === 'render') render();
        if (action === 'download') download();
        if (action === 'redesign') redesign();
    });

    drawStyles();
    selectRoom(state.room);
    if (initialView) selectView(initialView); // not the last render of this room
    renderBtn.focus();
}
