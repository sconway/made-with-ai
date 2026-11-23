import { test } from 'node:test';
import assert from 'node:assert/strict';
import { foldedHistoryIds, HISTORY_GRID_CELLS } from '../../src/historyFold.js';

const history = (n) => [{ id: 'orig' }, ...Array.from({ length: n }, (_, i) => ({ id: `v${i + 1}` }))];

test('nothing folds while every version fits the grid', () => {
    assert.equal(HISTORY_GRID_CELLS, 6);
    assert.deepEqual([...foldedHistoryIds(history(5), 'v5')], []);
    assert.deepEqual([...foldedHistoryIds([], undefined)], []);
});

test('past two rows, the original and the newest four stay, beside a "+N more" tile', () => {
    const folded = foldedHistoryIds(history(8), 'v8');
    assert.deepEqual([...folded], ['v1', 'v2', 'v3', 'v4']);
});

test('an older version on screen stays shown, in place of the oldest of the newest', () => {
    const folded = foldedHistoryIds(history(8), 'v2');
    assert.deepEqual([...folded], ['v1', 'v3', 'v4', 'v5']);
});

test('the original on screen takes no extra cell', () => {
    const folded = foldedHistoryIds(history(8), 'orig');
    assert.deepEqual([...folded], ['v1', 'v2', 'v3', 'v4']);
});
