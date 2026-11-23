import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldRestoreOnLoad } from '../../src/sessionStore.js';

test('a refresh on /design or /result puts the session back', () => {
    assert.equal(shouldRestoreOnLoad('design'), true);
    assert.equal(shouldRestoreOnLoad('result', { search: '?payment=success' }), true);
});

test('a plain visit to the home page shows the home page', () => {
    assert.equal(shouldRestoreOnLoad('home'), false);
    assert.equal(shouldRestoreOnLoad('home', { search: '?utm_source=site', hash: '' }), false);
    assert.equal(shouldRestoreOnLoad('home', { search: '?auth=signin' }), false);
});

test('the sign-up email and checkout returning to / do put it back', () => {
    assert.equal(shouldRestoreOnLoad('home', { hash: '#access_token=abc&type=signup' }), true);
    assert.equal(shouldRestoreOnLoad('home', { search: '?code=123' }), true);
    assert.equal(shouldRestoreOnLoad('home', { search: '?payment=success&session_id=cs_1' }), true);
    assert.equal(shouldRestoreOnLoad('home', { search: '?subscription=success' }), true);
});

test('other workspaces never open on a result', () => {
    assert.equal(shouldRestoreOnLoad('plan', { search: '?payment=success' }), false);
    assert.equal(shouldRestoreOnLoad('library'), false);
});
