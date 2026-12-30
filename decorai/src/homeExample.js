/**
 * The home page's example room (Before | Japandi), and what's said about the
 * last design. Styles: src/home.css.
 */

/** "Japandi, 3 versions": what's kept of the last design. */
export function lastRoomSummary(styleName, count) {
    if (!count) return 'Not redesigned yet';
    const versions = `${count} ${count === 1 ? 'version' : 'versions'}`;
    return styleName ? `${styleName}, ${versions}` : versions;
}

export function initHomeExample() {
    const root = document.getElementById('home-example');
    if (!root) return;
    const buttons = [...root.querySelectorAll('[data-example]')];
    root.addEventListener('click', (e) => {
        const picked = e.target.closest('[data-example]');
        if (!picked) return;
        root.classList.toggle('is-before', picked.dataset.example === 'before');
        for (const btn of buttons) {
            btn.classList.toggle('is-active', btn === picked);
            btn.setAttribute('aria-pressed', String(btn === picked));
        }
    });
}
