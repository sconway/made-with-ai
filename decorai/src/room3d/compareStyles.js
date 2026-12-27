// "Compare styles": one room, from one place, in as many styles as wanted, side by side. Each
// has the floor and walls that style would give it, and the one liked best can be used for
// the whole home.
import { viewpointsFor } from './scene.js';
import { finishBrief, finishLabel } from './finishes.js';
import { el, openRenderWindow } from './renderWindow.js';
import { makingFor, rendersFor } from './renders.js';
import { roomsToRender } from './gallery.js';
import { ROOM_STYLES } from '../homeStyles.js';

/**
 * @param {Array} floors as for roomsToRender, each with `finishesIn(style)`: what a style would give its rooms, by key
 * @param opts.styleId    the home's own style, if it has one
 * @param opts.roomKey    the `renderKey` of the room to start with, if there's one in mind
 * @param opts.onUse      (style) => gives the whole home a style
 * @param opts  the rest as for openRenderWindow
 */
export function openStyleComparison(floors, { styleId, roomKey, onUse, ...host }) {
    const size = ({ room: { points } }) => Math.abs(points.reduce((sum, p, i) => { const q = points[(i + 1) % points.length]; return sum + p.x * q.y - q.x * p.y; }, 0));
    const rooms = roomsToRender(floors), usual = [...rooms].sort((a, b) => b.wanted - a.wanted || size(b) - size(a))[0];
    let on = rooms.find((r) => r.room.renderKey === roomKey) || usual, views = [], view = null;

    const place = el('select', { id: 'rc-room' }, ...rooms.map((r, i) => new Option(floors.length > 1 ? `${r.name}, ${r.floor}` : r.name, i, false, r === on)));
    const camera = el('select', { id: 'rc-view' });
    const together = el('ul', { className: 'rg-grid rg-together' }), others = el('ul', { className: 'rg-grid' }), heading = el('h3', { className: 'rg-heading', textContent: 'Other styles' });

    function lookIn(room) {
        on = room;
        views = viewpointsFor(on.plan, on.room);
        view = views[0];
        camera.replaceChildren(...views.map((v, i) => new Option(v.label, i)));
    }
    /** The room as it would be in each style. The rooms seen through its doors are too. */
    const inEachStyle = (ticked = []) => ROOM_STYLES.map((style) => {
        const finishes = floors.find((f) => f.plan === on.plan).finishesIn(style);
        const plan = { ...on.plan, rooms: on.plan.rooms.map((r) => ({ ...r, finish: finishes[r.key] })) };
        const room = plan.rooms.find((r) => r.key === on.room.key);
        return { style, name: style.label, fileName: on.name, plan, room, view, brief: finishBrief(room.finish), wanted: ticked.includes(style), making: makingFor(room, style.label) };
    });
    lookIn(on);

    const cards = openRenderWindow({
        ...host, items: inEachStyle(), noun: 'style',
        title: 'Compare styles', sub: 'Tick two or three styles to see this room in, each with its own floor and wall color.',
        pick: el('div', { className: 'rg-pick' }, el('label', { htmlFor: 'rc-room', textContent: 'Room' }), place, el('label', { htmlFor: 'rc-view', textContent: 'Camera' }), camera),
        board: el('div', { className: 'rg-board' }, together, heading, others),
        // Side by side at the top: those rendered, and those that are being
        arrange: (items, { running }) => {
            for (const item of items) {
                const list = item.card.dataset.state || (running && item.ticked) ? together : others;
                if (item.card.parentNode !== list) list.insertBefore(item.card, items.slice(items.indexOf(item) + 1).find((i) => i.card.parentNode === list)?.card || null);
            }
            together.hidden = !together.children.length;
            heading.hidden = together.hidden || !others.children.length;
        },
        styleFor: (item) => item.style,
        // Only what can be compared: from the same place, with this style's own floor and walls
        renderOf: (item) => rendersFor(item.room).findLast((r) => r.styleLabel === item.style.label && r.viewLabel === item.view.label && r.finishes === item.brief) || null,
        caption: (item) => `${on.name}, ${item.style.label}`,
        fact: (item) => [item.style.id === styleId && 'Your home’s style', finishLabel(item.room.finish)].filter(Boolean).join(' · '),
        use: { text: 'Use for whole home', act: (item) => onUse(item.style) },
        onDraw: ({ running }) => { place.disabled = camera.disabled = running; },
    });
    const again = () => cards.setItems(inEachStyle(cards.ticked().map((i) => i.style)));
    place.addEventListener('change', () => { const styles = cards.ticked().map((i) => i.style); lookIn(rooms[place.value]); cards.setItems(inEachStyle(styles)); });
    camera.addEventListener('change', () => { view = views[camera.value]; again(); });
}
