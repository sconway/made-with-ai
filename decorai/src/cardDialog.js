// A window of cards to pick one from: the ready-made plans and the home styles.
import feather from 'feather-icons';

const el = (tag, props = {}, ...children) => { const node = Object.assign(document.createElement(tag), props); node.append(...children); return node; };

/**
 * @param {{ id: string, title: string, note: string, cards: Array<HTMLButtonElement>, pick: (at: number) => any }} options
 *   `pick` is told which card was clicked; the window closes unless it comes to false
 * @returns {() => void} closes it
 */
export function openCards({ id, title, note, cards, pick }) {
    const before = document.activeElement;
    let closed = false;
    cards.forEach((card, at) => card.addEventListener('click', async () => { if (await pick(at) !== false) close(); }));
    const shut = el('button', { type: 'button', className: 'close-modal-btn', ariaLabel: 'Close', innerHTML: '<i data-feather="x"></i>' });
    const modal = el('div', { id, className: 'modal show' }, el('div', { className: 'modal-content starters-content' },
        el('div', { className: 'modal-header' }, el('h2', { id: `${id}-title`, textContent: title }), shut),
        el('div', { className: 'modal-body' }, el('p', { className: 'materials-note', textContent: note }), el('div', { className: 'starter-cards' }, ...cards))));
    for (const [name, value] of [['role', 'dialog'], ['aria-modal', 'true'], ['aria-labelledby', `${id}-title`]]) modal.setAttribute(name, value);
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
