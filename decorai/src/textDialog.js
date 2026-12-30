// Asks for a short text, such as a room's name, in a window of the app's own.
import feather from 'feather-icons';

const el = (tag, props = {}, ...children) => { const node = Object.assign(document.createElement(tag), props); node.append(...children); return node; };

/**
 * @param {{ title: string, value?: string, placeholder?: string, action?: string, max?: number }} options
 * @returns {Promise<string|null>} what was typed, trimmed; null if they changed their mind
 */
export function askText({ title, value = '', placeholder = '', action = 'Save', max = 60 }) {
    return new Promise((resolve) => {
        const before = document.activeElement;
        const field = el('input', { type: 'text', value, placeholder, maxLength: max, autocomplete: 'off', ariaLabel: title });
        const shut = el('button', { type: 'button', className: 'close-modal-btn', ariaLabel: 'Close', innerHTML: '<i data-feather="x"></i>' });
        const cancel = el('button', { type: 'button', className: 'secondary-btn', textContent: 'Cancel' });
        const save = el('button', { type: 'submit', className: 'primary-btn', textContent: action });
        const form = el('form', { className: 'modal-body', noValidate: true },
            el('div', { className: 'form-list' }, field), el('div', { className: 'modal-footer' }, cancel, save));
        const modal = el('div', { id: 'text-modal', className: 'modal show' }, el('div', { className: 'modal-content alert-modal' },
            el('div', { className: 'modal-header' }, el('h2', { id: 'text-modal-title', textContent: title }), shut), form));
        for (const [name, of] of [['role', 'dialog'], ['aria-modal', 'true'], ['aria-labelledby', 'text-modal-title']]) modal.setAttribute(name, of);
        const done = (answer) => { modal.remove(); before?.focus?.(); resolve(answer); };
        form.addEventListener('submit', (e) => { e.preventDefault(); done(field.value.trim()); });
        for (const button of [shut, cancel]) button.addEventListener('click', () => done(null));
        modal.addEventListener('mousedown', (e) => { if (e.target === modal) { e.preventDefault(); done(null); } });
        modal.addEventListener('keydown', (e) => {
            e.stopPropagation(); // the editor has its own use for keys
            if (e.key === 'Escape') done(null);
            if (e.key !== 'Tab') return;
            const [first, last] = [shut, save];
            if (document.activeElement === (e.shiftKey ? first : last)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
        });
        document.getElementById('confirm-modal').before(modal);
        feather.replace();
        field.focus();
        field.select();
    });
}
