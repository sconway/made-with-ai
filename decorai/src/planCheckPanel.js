// The list of what's wrong with the plan, beside it: a click goes to the place.
// Numbered marks on the plan match the list, and both keep up with changes.
import { checkPlan } from './planCheck.js';
import { readPlan } from './planDrawing.js';

const SVG = 'http://www.w3.org/2000/svg';
const el = (tag, props = {}, ...children) => { const node = Object.assign(document.createElement(tag), props); node.append(...children); return node; };

/**
 * @param {{ container: HTMLElement, group: SVGGElement, scale: number, plan: () => object, floor: () => string, go: (issue: object) => void, onClose: () => void }} host
 *   `plan` gives the plan as it's saved, `floor` the id of the one on screen, and `go` shows an issue's place
 */
export function openCheck({ container, group, scale, plan, floor, go, onClose }) {
    const said = el('p', { className: 'plan-check-said' }), list = el('ol', { className: 'plan-check-list' });
    said.setAttribute('role', 'status');
    const closeButton = el('button', { type: 'button', className: 'plan-check-close', ariaLabel: 'Close the plan check' });
    closeButton.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
    const panel = el('section', { className: 'plan-check', id: 'plan-check', ariaLabel: 'Plan check' },
        el('div', { className: 'plan-check-bar' }, el('h3', { textContent: 'Plan check' }), closeButton), el('div', { className: 'plan-check-body' }, said, list,
            el('p', { className: 'plan-check-note', textContent: 'A quick look at the drawing, not a building code review.' })));
    const marks = document.createElementNS(SVG, 'g');
    marks.setAttribute('class', 'check-marks');
    let issues = [], shown = '', due = 0, zoom = 1;

    const sizeMarks = (now = zoom) => { zoom = now; for (const mark of marks.children) mark.setAttribute('transform', `translate(${mark.dataset.x} ${mark.dataset.y}) scale(${1 / zoom})`); };

    function show() {
        const state = plan(), read = readPlan(state), now = floor();
        issues = checkPlan(read);
        const key = JSON.stringify([issues, now, read.floors.map((f) => f.name)]);
        if (key === shown) return;
        shown = key;
        const at = [...list.querySelectorAll('button')].indexOf(document.activeElement);
        const anything = read.floors.some((f) => f.in3D.rooms.length || f.furniture.length);
        const text = issues.length ? `${issues.length} thing${issues.length === 1 ? '' : 's'} to look at` : anything ? 'No problems found.' : 'Draw a room and add furniture, and what doesn’t fit shows here.';
        if (said.textContent !== text) said.textContent = text;
        list.replaceChildren(...issues.map((issue, i) => {
            const button = el('button', { type: 'button' }, el('span', { className: 'plan-check-number', textContent: i + 1, ariaHidden: 'true' }), el('span', {},
                el('strong', { textContent: issue.title }), el('span', { textContent: issue.detail }),
                ...(read.floors.length > 1 ? [el('span', { className: 'plan-check-floor', textContent: read.floors.find((f) => f.id === issue.floorId).name })] : [])));
            button.addEventListener('click', () => go(issue));
            return el('li', {}, button);
        }));
        if (at >= 0) (list.querySelectorAll('button')[Math.min(at, issues.length - 1)] || closeButton).focus();
        marks.replaceChildren(...issues.flatMap((issue, i) => {
            if (issue.floorId !== now) return [];
            const mark = document.createElementNS(SVG, 'g');
            Object.assign(mark.dataset, { x: issue.x * scale, y: issue.y * scale });
            mark.innerHTML = `<circle r="11"/><text text-anchor="middle" dy="0.35em">${i + 1}</text>`;
            return [mark];
        }));
        sizeMarks();
    }

    function close() {
        clearTimeout(due);
        panel.remove();
        marks.remove();
        onClose();
    }
    closeButton.addEventListener('click', close);
    container.append(panel);
    group.append(marks);
    show();
    return {
        close, sizeMarks, panel,
        /** After a change: not at every step of a drag. */
        refresh() { clearTimeout(due); due = setTimeout(show, 200); },
    };
}
