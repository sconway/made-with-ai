import test from 'node:test';
import assert from 'node:assert/strict';
import { lastRoomSummary } from '../../src/homeExample.js';

test('the last design is summed up by its style and how many versions it has', () => {
    assert.equal(lastRoomSummary('Japandi', 3), 'Japandi, 3 versions');
    assert.equal(lastRoomSummary('Japandi', 1), 'Japandi, 1 version');
    assert.equal(lastRoomSummary(null, 2), '2 versions');
    assert.equal(lastRoomSummary('Japandi', 0), 'Not redesigned yet');
});
