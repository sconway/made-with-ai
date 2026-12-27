// "Ready-made plans": pictures of the plans there are to start from. A click opens one.
import './planDrawing.css';
import { openCards } from './cardDialog.js';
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
    const plans = STARTERS.map((starter) => starterPlan(starter, library));
    const cards = STARTERS.map((starter, i) => {
        const plan = plans[i], { bedrooms, bathrooms, floors, areaFt } = starterFacts(starter);
        const facts = [bedrooms ? count(bedrooms, 'bedroom') : '', count(bathrooms, 'bathroom'), floors > 1 ? count(floors, 'floor') : '', formatArea(areaFt, unit)].filter(Boolean).map((fact) => fact.replaceAll(' ', '\u00a0')).join(' · ');
        const picture = el('span', { className: 'starter-picture' }, drawFloor(readPlan(plan).floors[0], unit));
        picture.setAttribute('aria-hidden', 'true');
        return el('button', { type: 'button', className: 'starter-card' }, picture, el('strong', { textContent: starter.name }), el('span', { className: 'starter-facts', textContent: facts }));
    });
    return openCards({ id: 'starters-modal', title: 'Ready-made plans', note: 'Pick the one nearest to your home, then move the walls and furniture to match.', cards, pick: (at) => open(plans[at], STARTERS[at].name) });
}
