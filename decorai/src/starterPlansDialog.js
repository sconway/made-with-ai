// "Ready-made plans": pictures of the plans there are to start from. A click opens one.
import feather from 'feather-icons';
import './planDrawing.css';
import { drawFloor, readPlan } from './planDrawing.js';
import { formatArea } from './planGeometry.js';
import { STARTERS, starterFacts, starterPlan } from './starterPlans.js';

const el = (tag, props = {}, ...children) => { const node = Object.assign(document.createElement(tag), props); node.append(...children); return node; };
const count = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;

/**
 * @param {{ library: Array, unit: string, open: (plan: object, name: string) => Promise<boolean> }} host
 *   `open` puts a plan in the editor, and says whether it did
 * @returns {() => void} closes it
 */
export function openStarters({ library, unit, open }) {
    const before = document.activeElement;
    let closed = false;
    const cards = STARTERS.map((starter) => {
        const plan = starterPlan(starter, library), { bedrooms, bathrooms, floors, areaFt } = starterFacts(starter);
        const facts = [bedrooms ? count(bedrooms, 'bedroom') : '', count(bathrooms, 'bathroom'), floors > 1 ? count(floors, 'floor') : '', formatArea(areaFt, unit)].filter(Boolean).map((fact) => fact.replaceAll(' ', '\u00a0')).join(' · ');
        const picture = el('span', { className: 'starter-picture' }, drawFloor(readPlan(plan).floors[0], unit));
        picture.setAttribute('aria-hidden', 'true');
        const card = el('button', { type: 'button', className: 'starter-card' }, picture, el('strong', { textContent: starter.name }), el('span', { className: 'starter-facts', textContent: facts }));
        card.addEventListener('click', async () => { if (await open(plan, starter.name)) close(); });
        return card;
    });
    const shut = el('button', { type: 'button', className: 'close-modal-btn', ariaLabel: 'Close', innerHTML: '<i data-feather="x"></i>' });
    const modal = el('div', { id: 'starters-modal', className: 'modal show' }, el('div', { className: 'modal-content starters-content' },
        el('div', { className: 'modal-header' }, el('h2', { id: 'starters-title', textContent: 'Ready-made plans' }), shut),
        el('div', { className: 'modal-body' }, el('p', { className: 'materials-note', textContent: 'Pick the one nearest to your home, then move the walls and furniture to match.' }), el('div', { className: 'starter-cards' }, ...cards))));
    for (const [name, value] of [['role', 'dialog'], ['aria-modal', 'true'], ['aria-labelledby', 'starters-title']]) modal.setAttribute(name, value);
    function close() {
        if (closed) return;
        closed = true;
        modal.remove();
        before?.focus?.();
    }
    shut.addEventListener('click', close);
    modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
    modal.addEventListener('keydown', (e) => {
        e.stopPropagation(); // the editor has its own use for keys
        if (e.key === 'Escape') close();
        if (e.key !== 'Tab') return;
        const [first, last] = [shut, cards.at(-1)];
        if (document.activeElement === (e.shiftKey ? first : last)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
    });
    document.getElementById('confirm-modal').before(modal); // whether to replace unsaved work is asked over this
    feather.replace();
    shut.focus();
    return close;
}
