/**
 * Which versions the results panel folds away.
 *
 * Beside the photo (desktop and iPad landscape) the versions are a grid of
 * three across. It used to scroll inside a fixed height once there were more
 * than six, which put a second scrollbar beside the page's. Instead the grid
 * keeps two rows: five versions and a "+N more" tile that opens the rest in
 * place. On phones the versions are one sideways strip and nothing folds
 * (styles.css hides .is-folded only in the grid layouts).
 *
 * Plain data, unit-tested in test/unit/historyFold.test.mjs; main.js draws it.
 */

/** Two rows of three. */
export const HISTORY_GRID_CELLS = 6;

/**
 * @param {Array<{ id: string }>} entries the original first, then each version, oldest first
 * @param {string|undefined} activeId the version on screen
 * @returns {Set<string>} ids to fold away; empty when everything fits
 */
export function foldedHistoryIds(entries, activeId) {
    const list = Array.isArray(entries) ? entries : [];
    if (list.length <= HISTORY_GRID_CELLS) return new Set();
    // One cell goes to the "+N more" tile.
    const room = HISTORY_GRID_CELLS - 1;
    const shown = new Set();
    // The original stays, to compare against; so does the version on screen.
    shown.add(list[0].id);
    if (activeId && list.some((e) => e.id === activeId)) shown.add(activeId);
    // Then the newest.
    for (let i = list.length - 1; i > 0 && shown.size < room; i--) shown.add(list[i].id);
    return new Set(list.filter((e) => !shown.has(e.id)).map((e) => e.id));
}
