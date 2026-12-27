// "Home style": floors and wall colors for the whole home, picked in one go.
import { openCards } from './cardDialog.js';
import { ROOM_STYLES } from './homeStyles.js';
import { floorOf, floorPicture, paintOf } from './room3d/finishes.js';

const el = (tag, props = {}, ...children) => { const node = Object.assign(document.createElement(tag), props); node.append(...children); return node; };
const SHOWN = [['rest', 'Living areas'], ['bedroom', 'Bedrooms'], ['wet', 'Bathrooms']];

/**
 * @param {{ current: string, pick: (style: object) => void }} host `current` is the style the home has, if any
 * @returns {() => void} closes it
 */
export function openHomeStyles({ current, pick }) {
    const cards = ROOM_STYLES.map((style) => {
        // A bit of wall over a bit of floor, for each kind of room
        const looks = SHOWN.map(([kind, name]) => {
            const [floor, wall] = style.finishes[kind], finish = { floor, wall };
            const bit = el('span', { className: 'home-style-look' }, el('i', { className: 'home-style-wall' }), el('i', { className: 'home-style-floor' }), el('small', { textContent: name }));
            bit.children[0].style.background = paintOf(finish).color;
            bit.children[1].style.backgroundImage = `url(${floorPicture(floorOf(finish), 12).toDataURL()})`;
            return bit;
        });
        const card = el('button', { type: 'button', className: 'starter-card home-style-card' }, el('span', { className: 'home-style-looks' }, ...looks), el('strong', { textContent: style.label }), el('span', { className: 'starter-facts', textContent: style.desc }));
        card.firstChild.setAttribute('aria-hidden', 'true');
        card.setAttribute('aria-pressed', String(style.id === current));
        return card;
    });
    return openCards({ id: 'home-styles-modal', title: 'Home style', note: 'Sets the floor and wall color of every room, on every floor. Renders start with the same style.', cards, pick: (at) => pick(ROOM_STYLES[at]) });
}
