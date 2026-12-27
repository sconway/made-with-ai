// The materials list: what to buy to redo the rooms ticked, on every floor.
import feather from 'feather-icons';
import { COVERAGE, materialsCsv, roomAmounts, roomNumbers, shoppingList } from './planMaterials.js';
import { finishLabel } from './room3d/finishes.js';
import { stairwells } from './room3d/scene.js';
import { namedRooms } from './room3d/walk.js';

const el = (tag, props = {}, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
};

/**
 * @param {Array<{ name: string, plan: object }>} floors lowest first, each as planIn3D gives it
 * @param {{ unit: string, save: (blob: Blob, name: string) => void }} options
 */
export function openMaterials(floors, { unit, save }) {
    document.getElementById('materials-modal')?.remove();
    const rooms = floors.flatMap(({ name, plan }, i) => {
        const names = new Map(namedRooms(plan).map((r) => [r.key, r.name]));
        return roomAmounts(plan, { down: i ? stairwells(floors[i - 1].plan) : [], up: i < floors.length - 1 ? stairwells(plan) : [] })
            .map((r) => ({ ...r, name: names.get(r.key), floorName: name, level: i, wanted: true }));
    });
    const sq = unit === 'm' ? 'sq m' : 'sq ft', ft = unit === 'm' ? 'm' : 'ft', before = document.activeElement;
    const pick = (label, value, options) => {
        const select = el('select', {}, ...options.map(([v, text]) => new Option(text, v, v === value, v === value)));
        select.addEventListener('change', showTotals);
        return [el('label', { className: 'materials-pick' }, label, select), select];
    };
    const [extraField, extra] = pick('Extra for cuts', 10, [0, 5, 10, 15, 20].map((v) => [v, v ? `${v}%` : 'None']));
    const [coatsField, coats] = pick('Coats of paint', 2, [1, 2, 3].map((v) => [v, String(v)]));
    const settings = () => ({ unit, waste: Number(extra.value) / 100, coats: Number(coats.value) });

    const list = el('tbody'), none = el('p', { className: 'materials-note', textContent: 'Tick a room to see what it needs.' });
    const totals = el('table', { className: 'materials-table materials-buy' },
        el('thead', {}, el('tr', {}, ...['Item', 'Measured', 'To buy'].map((t) => el('th', { scope: 'col', textContent: t })))), list);
    const download = el('button', { type: 'button', className: 'primary-btn', textContent: 'Download spreadsheet' });
    const wanted = () => rooms.filter((r) => r.wanted);
    function showTotals() {
        const lines = shoppingList(wanted(), settings()), count = (v) => v.toLocaleString('en-US');
        list.replaceChildren(...lines.map((l) => el('tr', {},
            el('th', { scope: 'row' }, l.item, ...(l.detail ? [el('small', { textContent: l.detail })] : [])),
            el('td', { textContent: `${count(unit === 'm' ? Math.round(l.need * 10) / 10 : Math.round(l.need))} ${l.unit}` }),
            el('td', {}, el('strong', { textContent: `${count(l.buy)} ${l.buyUnit}${/gallon|liter/.test(l.buyUnit) && l.buy !== 1 ? 's' : ''}` })))));
        totals.hidden = download.disabled = !lines.length;
        none.hidden = !!lines.length;
    }

    const heads = ['Flooring', 'Walls', 'Ceiling', 'Baseboard', 'Trim'];
    const table = el('table', { className: 'materials-table materials-rooms' },
        el('thead', {}, el('tr', {}, el('th', { scope: 'col', textContent: 'Room' }), ...heads.map((t, i) => el('th', { scope: 'col' }, t, el('small', { textContent: i < 3 ? sq : ft }))))));
    for (const [i, { name }] of floors.entries()) {
        const here = rooms.filter((r) => r.level === i);
        if (!here.length) continue;
        const body = table.appendChild(el('tbody'));
        if (floors.length > 1) body.append(el('tr', { className: 'materials-floor' }, el('th', { colSpan: 6, scope: 'rowgroup', textContent: name })));
        for (const room of here) {
            const box = el('input', { type: 'checkbox', checked: true }), n = Object.values(roomNumbers(room, unit)), finish = finishLabel(room.finish);
            box.addEventListener('change', () => { room.wanted = box.checked; showTotals(); });
            const row = el('tr', {}, el('th', { scope: 'row' }, el('label', {}, box, el('span', {}, room.name, ...(finish ? [el('small', { textContent: finish })] : [])))));
            n.forEach((v, i) => { const cell = el('td', { textContent: v.toLocaleString('en-US') }); cell.dataset.head = `${heads[i]}, ${i < 3 ? sq : ft}`; row.append(cell); });
            body.append(row);
        }
    }

    const shut = el('button', { type: 'button', className: 'close-modal-btn', ariaLabel: 'Close', innerHTML: '<i data-feather="x"></i>' });
    const modal = el('div', { id: 'materials-modal', className: 'modal show' });
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'materials-title');
    modal.append(el('div', { className: 'modal-content materials-content' },
        el('div', { className: 'modal-header' }, el('h2', { id: 'materials-title', textContent: 'Materials list' }), shut),
        el('div', { className: 'modal-body' },
            el('div', { className: 'materials-picks' }, extraField, coatsField), totals, none,
            el('h3', { textContent: 'Rooms to include' }), table,
            el('p', { className: 'materials-note', textContent: `An estimate from your plan, measured to the middle of the walls. Doors and windows are taken out; cabinets, tile and built-ins aren’t. Paint is worked out at ${COVERAGE[unit === 'm' ? 'm' : 'ft'].text}. Check the label and measure before you buy.` })),
        el('div', { className: 'modal-footer' }, download)));
    const close = () => { modal.remove(); before?.focus?.(); };
    shut.addEventListener('click', close);
    modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
    modal.addEventListener('keydown', (e) => {
        e.stopPropagation(); // the editor has its own use for keys
        if (e.key === 'Escape') close();
        if (e.key !== 'Tab') return;
        const stops = [...modal.querySelectorAll('button, input, select')].filter((x) => !x.disabled), last = stops.at(-1);
        if (e.shiftKey ? document.activeElement === stops[0] : document.activeElement === last) { e.preventDefault(); (e.shiftKey ? last : stops[0]).focus(); }
    });
    download.addEventListener('click', () => save(new Blob([materialsCsv(wanted(), settings())], { type: 'text/csv;charset=utf-8' }), 'floor-plan-materials.csv'));
    showTotals();
    document.body.append(modal);
    feather.replace();
    shut.focus();
    return close;
}
