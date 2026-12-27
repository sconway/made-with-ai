// "Render every room": the rooms of the whole home, each as its 3D guide until its render is
// in (see renderWindow.js).
import { viewpointsFor } from './scene.js';
import { el, openRenderWindow } from './renderWindow.js';
import { makingFor, memory, rendersFor, rendersOfPlan } from './renders.js';
import { ROOM_STYLES } from '../homeStyles.js';
import { kindsOf } from '../furnishRoom.js';
import { pointInPolygon } from '../planGeometry.js';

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
 * @param opts  the rest as for openRenderWindow
 */
export function openRenderGallery(floors, { styleId, planKey, ...host }) {
    const items = roomsToRender(floors).map((item) => ({ ...item, making: makingFor(item.room) }));
    // Renders of rooms that have been changed since, or taken out
    const kept = rendersOfPlan(planKey), there = new Set(items.map((i) => i.room.renderKey));
    for (const [renderKey, renders] of kept) if (!there.has(renderKey)) items.push({ gone: true, room: { renderKey }, name: renders.at(-1).roomName || 'Unnamed room', floor: '', wanted: false });
    const newest = kept.flatMap(([, renders]) => renders).sort((a, b) => parseInt(b.id, 10) - parseInt(a.id, 10))[0];
    let style = ROOM_STYLES.find((s) => s.id === styleId) || ROOM_STYLES.find((s) => s.label === newest?.styleLabel) || ROOM_STYLES.find((s) => s.id === memory.styleId) || ROOM_STYLES[0];

    const select = el('select', { id: 'rg-style' }, ...ROOM_STYLES.map((s) => new Option(s.label, s.id, false, s === style)));
    const cards = openRenderWindow({
        ...host, items, noun: 'room',
        title: 'Render every room', sub: 'Tick the rooms to render. To choose where the camera stands, use Render a room.',
        pick: el('div', { className: 'rg-pick' }, el('label', { htmlFor: 'rg-style', textContent: 'Style' }), select),
        styleFor: () => style,
        renderOf: (item) => rendersFor(item.room).findLast((r) => r.styleLabel === style.label) || null,
        caption: (item, render) => `${item.name}, ${render.styleLabel}`,
        fact: (item) => (floors.length > 1 ? item.floor : ''),
        onDraw: ({ running }) => {
            select.disabled = running;
            for (const [i, { label }] of ROOM_STYLES.entries()) {
                const n = items.filter((item) => rendersFor(item.room).some((r) => r.styleLabel === label)).length;
                select.options[i].textContent = n ? `${label} (${n} rendered)` : label;
            }
        },
    });
    select.addEventListener('change', () => {
        style = ROOM_STYLES.find((s) => s.id === select.value);
        memory.styleId = style.id;
        cards.retick();
    });
}
