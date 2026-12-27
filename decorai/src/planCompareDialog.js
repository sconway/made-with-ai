// "Compare plans": two of the account's plans side by side, at the same scale,
// with what's different between them.
import feather from 'feather-icons';
import './planDrawing.css';
import { comparePlans, difference, levelsOf } from './planCompare.js';
import { drawFloor, fitWords, readPlan } from './planDrawing.js';
import { formatArea, formatLength } from './planGeometry.js';

const el = (tag, props = {}, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
};
const money = (v) => `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Drawings of the same floor, shown at the same scale: each gets as much plan as the biggest needs. */
function sameScale(svgs) {
    const boxes = svgs.map((svg) => svg.getAttribute('viewBox')?.split(' ').map(Number));
    const wide = Math.max(...boxes.map((b) => b?.[2] || 0)), high = Math.max(...boxes.map((b) => b?.[3] || 0));
    boxes.forEach((b, i) => { if (b) svgs[i].setAttribute('viewBox', `${b[0] - (wide - b[2]) / 2} ${b[1] - (high - b[3]) / 2} ${wide} ${high}`); });
}

/**
 * @param {object} d
 * @param {Array<{ id: string, name: string }>} d.plans every plan there is to pick
 * @param {[string, string]} d.first the two to start with
 * @param {string} d.openId the one that's in the editor
 * @param {(id: string) => Promise<object>} d.load a plan's state
 * @param {(id: string) => void} d.open put one in the editor
 */
export function openCompare({ plans, first, openId, load, open }) {
    const before = document.activeElement, picked = [...first], read = new Map(), title = (id) => plans.find((p) => p.id === id).name;
    let level = 0, turn = 0, closed = false;
    const planOf = (id) => {
        if (!read.has(id)) {
            const reading = load(id).then((state) => ({ ...readPlan(state), materials: state.materials }));
            reading.catch(() => read.delete(id)); // so it can be tried again
            read.set(id, reading);
        }
        return read.get(id);
    };

    const floors = el('div', { className: 'plan-compare-floors' }), facts = el('div', { className: 'plan-compare-facts' }), say = el('p', { className: 'materials-note', role: 'status' });
    floors.setAttribute('role', 'group');
    floors.setAttribute('aria-label', 'Floors');
    const again = el('button', { type: 'button', className: 'secondary-btn', textContent: 'Try again', hidden: true });
    again.addEventListener('click', () => show());
    const sides = ['A', 'B'].map((letter, i) => {
        const select = el('select', { ariaLabel: `Plan ${letter}` }, ...plans.map((p) => new Option(p.id === openId ? `${p.name} (open now)` : p.name, p.id, false, p.id === picked[i])));
        const go = el('button', { type: 'button', className: 'text-btn' }), drawing = el('div', { className: 'plan-compare-drawing' });
        select.addEventListener('change', () => {
            // Picking the other side's plan swaps them
            if (select.value === picked[1 - i]) { picked[1 - i] = picked[i]; sides[1 - i].select.value = picked[i]; }
            picked[i] = select.value;
            show();
        });
        go.addEventListener('click', () => { close(); open(picked[i]); });
        return { select, go, drawing, node: el('div', { className: 'plan-compare-side' }, el('div', { className: 'plan-compare-pick' }, el('strong', { textContent: letter }), select, go), drawing) };
    });

    function draw(both) {
        const levels = both.map((p) => new Map(levelsOf(p).map((l) => [l.level, l]))), all = [...new Set(levels.flatMap((l) => [...l.keys()]))].sort((x, y) => y - x);
        if (!all.includes(level)) level = 0;
        floors.hidden = all.length < 2;
        floors.replaceChildren(...all.map((l) => {
            const button = el('button', { type: 'button', textContent: (levels[0].get(l) || levels[1].get(l)).name });
            button.setAttribute('aria-pressed', String(l === level));
            button.addEventListener('click', () => { level = l; draw(both); [...floors.children][all.indexOf(l)].focus(); });
            return button;
        }));
        const svgs = both.map((p, i) => {
            const here = levels[i].get(level), svg = here && drawFloor(here.floor, both[0].unit);
            sides[i].drawing.replaceChildren(svg || el('p', { className: 'materials-note', textContent: 'This plan doesn’t have this floor.' }));
            return svg;
        }).filter(Boolean);
        sameScale(svgs);
        svgs.forEach(fitWords);
    }

    function tell(both) {
        const { unit } = both[0], { rows, rooms, cost } = comparePlans(both[0], both[1], unit);
        const number = (v, kind) => (kind === 'area' ? formatArea(v, unit) : kind === 'money' ? money(v) : String(v));
        const change = (a, b, kind) => {
            const by = difference(a, b, kind, unit), size = Math.abs(by);
            if (!by) return 'Same';
            return `${by > 0 ? '+' : '−'}${kind === 'area' ? `${unit === 'm' ? size.toFixed(1) : size} ${unit === 'm' ? 'sq m' : 'sq ft'}` : kind === 'money' ? money(size) : size}`;
        };
        const row = (name, a, b, by) => el('tr', { className: by === 'Same' ? '' : 'is-different' }, el('th', { scope: 'row', textContent: name }), ...[a, b, by].map((v) => (v instanceof Node ? v : el('td', { textContent: v }))));
        const size = (r) => (r ? el('td', {}, formatArea(r.areaFt, unit), el('small', { textContent: `${formatLength(r.widthFt, unit)} × ${formatLength(r.depthFt, unit)}` })) : el('td', { textContent: '–' }));
        const body = el('tbody', {}, ...rows.map((r) => row(r.label, number(r.a, r.kind), number(r.b, r.kind), change(r.a, r.b, r.kind))));
        const priced = cost.some((c) => c.priced);
        const costCell = (c) => el('td', {}, money(c.total), ...(c.missing ? [el('small', { textContent: `${c.missing} ${c.missing === 1 ? 'item' : 'items'} without a price` })] : []));
        if (priced) body.append(row('Materials, all rooms', costCell(cost[0]), costCell(cost[1]), change(cost[0].total, cost[1].total, 'money')));
        const table = el('table', { className: 'plan-compare-table' }, el('thead', {}, el('tr', {}, el('th', { scope: 'col' }), ...[0, 1].map((i) => el('th', { scope: 'col', textContent: 'AB'[i], title: title(picked[i]) })), el('th', { scope: 'col', textContent: 'Change' }))), body);
        for (const at of new Set(rooms.map((r) => r.level))) {
            const here = rooms.filter((r) => r.level === at);
            table.append(el('tbody', {}, el('tr', { className: 'materials-floor' }, el('th', { colSpan: 4, scope: 'rowgroup', textContent: floors.hidden ? 'Room by room' : here[0].floorName })),
                ...here.map((r) => row(r.name, size(r.a), size(r.b), !r.a ? 'New' : !r.b ? 'Gone' : change(r.a.areaFt, r.b.areaFt, 'area')))));
        }
        facts.replaceChildren(table, el('p', { className: 'materials-note', textContent: `Both plans are drawn at the same scale, measured to the middle of the walls. ${priced ? 'Materials are for every room, with each plan’s own extra for cuts and coats of paint. An item with no price in one plan uses the other plan’s.' : 'To compare costs too, add prices to either plan in Export, Materials list.'}` }));
    }

    async function show() {
        const mine = ++turn;
        sides.forEach(({ go }, i) => { go.textContent = picked[i] === openId ? '' : 'Open'; go.hidden = picked[i] === openId; go.setAttribute('aria-label', `Open ${title(picked[i])} in the editor`); });
        say.textContent = 'Opening the plans…';
        again.hidden = true;
        let both = null;
        try {
            both = await Promise.all(picked.map(planOf));
            if (mine !== turn || closed) return;
            draw(both);
            tell(both);
            say.textContent = '';
        } catch (err) {
            if (mine !== turn || closed) return;
            console.error('The plans were not compared:', err);
            sides.forEach(({ drawing }) => drawing.replaceChildren());
            floors.hidden = true;
            facts.replaceChildren();
            say.textContent = 'The plans didn’t open. Check your connection and try again.';
            again.hidden = false;
        }
    }

    const shut = el('button', { type: 'button', className: 'close-modal-btn', ariaLabel: 'Close', innerHTML: '<i data-feather="x"></i>' });
    const modal = el('div', { id: 'compare-modal', className: 'modal show' }, el('div', { className: 'modal-content plan-compare-content' },
        el('div', { className: 'modal-header' }, el('h2', { id: 'compare-title', textContent: 'Compare plans' }), shut),
        el('div', { className: 'modal-body' }, floors, el('div', { className: 'plan-compare-sides' }, ...sides.map((s) => s.node)), say, again, facts)));
    for (const [name, value] of [['role', 'dialog'], ['aria-modal', 'true'], ['aria-labelledby', 'compare-title']]) modal.setAttribute(name, value);
    const watch = new ResizeObserver(() => modal.querySelectorAll('.p-drawing').forEach(fitWords));
    function close() {
        if (closed) return;
        closed = true;
        watch.disconnect();
        modal.remove();
        before?.focus?.();
    }
    shut.addEventListener('click', close);
    modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
    modal.addEventListener('keydown', (e) => {
        e.stopPropagation(); // the editor has its own use for keys
        if (e.key === 'Escape') close();
        if (e.key !== 'Tab') return;
        const stops = [...modal.querySelectorAll('button, select')].filter((x) => !x.disabled && x.offsetParent), last = stops.at(-1);
        if (e.shiftKey ? document.activeElement === stops[0] : document.activeElement === last) { e.preventDefault(); (e.shiftKey ? last : stops[0]).focus(); }
    });
    document.body.append(modal);
    feather.replace();
    watch.observe(sides[0].drawing);
    shut.focus();
    show();
    return close;
}
