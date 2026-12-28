import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cutListEmpty, furnitureEmpty, useSavedEmpty } from '../../src/emptyStates.js';

test('the cut list offers to add the first board', () => {
    const s = cutListEmpty();
    assert.equal(s.title, 'No boards yet');
    assert.deepEqual(s.actions.map((a) => a.id), ['add-board']);
});

test('furniture: a search that matches nothing anywhere offers to clear it', () => {
    const s = furnitureEmpty({ query: ' zebra ' });
    assert.equal(s.title, 'Nothing called “zebra”');
    assert.deepEqual(s.actions.map((a) => a.id), ['clear-search']);
});

test('furniture: no search and nothing in the room', () => {
    assert.equal(furnitureEmpty({}).actions.length, 0);
});

test('use a saved design: signed out, failed, and empty', () => {
    assert.deepEqual(useSavedEmpty({ signedIn: false }).actions.map((a) => a.id), ['signin']);
    assert.deepEqual(useSavedEmpty({ failed: true }).actions.map((a) => a.id), ['retry']);
    const empty = useSavedEmpty();
    assert.equal(empty.title, 'No saved designs yet');
    assert.deepEqual(empty.actions.map((a) => a.id), ['close']);
});
