// The materials list: what to buy to redo the rooms ticked, on every floor.
import feather from 'feather-icons';
import { COATS, COVERAGE, WASTES, costed, materialsCsv, parsePrice, priceOf, readMaterials, roomAmounts, roomCosts, roomNumbers, shoppingList } from './planMaterials.js';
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
 * @param {{ unit: string, saved?: object, keep: (materials: object) => void, save: (blob: Blob, name: string) => void }} options
 *   `saved`: the prices, extra and coats that `keep` was last given
 */
export function openMaterials(floors, { unit, saved, keep, save }) {
    document.getElementById('materials-modal')?.remove();
    const rooms = floors.flatMap(({ name, plan }, i) => {
        const names = new Map(namedRooms(plan).map((r) => [r.key, r.name]));
        return roomAmounts(plan, { down: i ? stairwells(floors[i - 1].plan) : [], up: i < floors.length - 1 ? stairwells(plan) : [] })
            .map((r) => ({ ...r, name: names.get(r.key), floorName: name, level: i, wanted: true }));
    });
    const sq = unit === 'm' ? 'sq m' : 'sq ft', ft = unit === 'm' ? 'm' : 'ft', before = document.activeElement;
    const mine = readMaterials(saved);
    const pick = (label, change, options) => {
        const value = mine[change];
        const select = el('select', {}, ...options.map(([v, text]) => new Option(text, v, v === value, v === value)));
        select.addEventListener('change', () => { mine[change] = Number(select.value); keep(mine); showTotals(); });
        return el('label', { className: 'materials-pick' }, label, select);
    };
    const extraField = pick('Extra for cuts', 'waste', WASTES.map((v) => [v, v ? `${Math.round(v * 100)}%` : 'None']));
    const coatsField = pick('Coats of paint', 'coats', COATS.map((v) => [v, String(v)]));
    const settings = () => ({ ...mine, unit });
    const money = (v) => `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

    const list = el('tbody'), none = el('p', { className: 'materials-note', textContent: 'Tick a room to see what it needs.' });
    const totals = el('table', { className: 'materials-table materials-buy' },
        el('thead', {}, el('tr', {}, ...['Item', 'Measured', 'To buy', 'Price each', 'Cost'].map((t) => el('th', { scope: 'col', textContent: t })))), list);
    const download = el('button', { type: 'button', className: 'primary-btn', textContent: 'Download spreadsheet' });
    const wanted = () => rooms.filter((r) => r.wanted);
    const sum = el('div', { className: 'materials-total', ariaLive: 'polite' });
    /** Costs, without touching the fields: someone may be typing in one. */
    function showCosts() {
        const chosen = wanted(), { lines, total, missing } = costed(shoppingList(chosen, settings()), mine.prices, unit), priced = missing < lines.length;
        lines.forEach((l, i) => { list.rows[i].cells[4].textContent = l.cost === null ? '–' : money(l.cost); });
        const shares = new Map(roomCosts(chosen, lines).map((cost, i) => [chosen[i], cost]));
        table.classList.toggle('is-priced', priced);
        for (const room of rooms) room.costCell.textContent = room.wanted ? money(shares.get(room)) : '–';
        sum.replaceChildren(...(priced ? [el('strong', { textContent: `Total ${money(total)}` }), ...(missing ? [el('small', { textContent: `${missing} ${missing === 1 ? 'item has' : 'items have'} no price yet` })] : [])] : lines.length ? [el('small', { textContent: 'Type prices to see what it comes to.' })] : []));
    }
    function priceField(l) {
        const now = priceOf(mine.prices, l.key, unit), name = `Price per ${l.buyUnit} of ${[l.item, l.detail].filter(Boolean).join(', ')}`;
        const input = el('input', { type: 'text', inputMode: 'decimal', autocomplete: 'off', maxLength: 12, placeholder: '0.00', value: now === null ? '' : now.toFixed(2), ariaLabel: name });
        const problem = () => input.value.trim() !== '' && parsePrice(input.value) === null;
        input.addEventListener('input', () => {
            const price = parsePrice(input.value);
            if (price === null) delete mine.prices[l.key]; else mine.prices[l.key] = { price, unit };
            if (!problem()) input.removeAttribute('aria-invalid');
            keep(mine);
            showCosts();
        });
        input.addEventListener('change', () => {
            if (problem()) input.setAttribute('aria-invalid', 'true');
            else if (input.value.trim()) input.value = parsePrice(input.value).toFixed(2);
        });
        return el('span', { className: 'materials-price' }, el('span', {}, '$', input), el('small', { textContent: `per ${l.buyUnit}` }));
    }
    function showTotals() {
        const lines = shoppingList(wanted(), settings()), count = (v) => v.toLocaleString('en-US');
        list.replaceChildren(...lines.map((l) => el('tr', {},
            el('th', { scope: 'row' }, l.item, ...(l.detail ? [el('small', { textContent: l.detail })] : [])),
            el('td', { textContent: `${count(unit === 'm' ? Math.round(l.need * 10) / 10 : Math.round(l.need))} ${l.unit}` }),
            el('td', {}, el('strong', { textContent: `${count(l.buy)} ${l.buyUnit}${/gallon|liter/.test(l.buyUnit) && l.buy !== 1 ? 's' : ''}` })),
            el('td', {}, priceField(l)), el('td'))));
        for (const row of list.rows) ['Measured', 'To buy', 'Price each', 'Cost'].forEach((head, i) => { row.cells[i + 1].dataset.head = head; });
        totals.hidden = download.disabled = !lines.length;
        none.hidden = !!lines.length;
        showCosts();
    }

    const heads = ['Flooring', 'Walls', 'Ceiling', 'Baseboard', 'Trim'];
    const table = el('table', { className: 'materials-table materials-rooms' },
        el('thead', {}, el('tr', {}, el('th', { scope: 'col', textContent: 'Room' }), ...heads.map((t, i) => el('th', { scope: 'col' }, t, el('small', { textContent: i < 3 ? sq : ft }))), el('th', { scope: 'col', className: 'materials-cost', textContent: 'Cost' }))));
    for (const [i, { name }] of floors.entries()) {
        const here = rooms.filter((r) => r.level === i);
        if (!here.length) continue;
        const body = table.appendChild(el('tbody'));
        if (floors.length > 1) body.append(el('tr', { className: 'materials-floor' }, el('th', { colSpan: 7, scope: 'rowgroup', textContent: name })));
        for (const room of here) {
            const box = el('input', { type: 'checkbox', checked: true }), n = Object.values(roomNumbers(room, unit)), finish = finishLabel(room.finish);
            box.addEventListener('change', () => { room.wanted = box.checked; showTotals(); });
            const row = el('tr', {}, el('th', { scope: 'row' }, el('label', {}, box, el('span', {}, room.name, ...(finish ? [el('small', { textContent: finish })] : [])))));
            n.forEach((v, i) => { const cell = el('td', { textContent: v.toLocaleString('en-US') }); cell.dataset.head = `${heads[i]}, ${i < 3 ? sq : ft}`; row.append(cell); });
            room.costCell = row.appendChild(el('td', { className: 'materials-cost' }));
            room.costCell.dataset.head = 'Cost';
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
            el('p', { className: 'materials-note', textContent: `An estimate from your plan, measured to the middle of the walls. Doors and windows are taken out; cabinets, tile and built-ins aren’t. Paint is worked out at ${COVERAGE[unit === 'm' ? 'm' : 'ft'].text}. Check the label and measure before you buy. Costs are for materials only, without tax, tools or labor. Prices are saved with this plan and never shown on a shared link.` })),
        el('div', { className: 'modal-footer materials-footer' }, sum, download)));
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
