import { test } from 'node:test';
import assert from 'node:assert/strict';
import { suggestRoomName, roomCardMeta, roomVersions, tidyRoomName, designFileName, saveState } from '../../src/rooms.js';

const DATE = new Date('2026-11-27T15:00:00Z');

test('a room is named for what is in it', () => {
    const name = (types) => suggestRoomName({ pieces: types.map((type) => ({ type, description: type })), date: DATE });
    assert.deepEqual(name(['bed frame', 'rug']), { name: 'Bedroom', guessed: true });
    assert.deepEqual(name(['sofa', 'floor lamp']), { name: 'Living room', guessed: true });
    assert.deepEqual(name(['dining table', 'pendant light']), { name: 'Dining room', guessed: true });
    assert.deepEqual(name(['desk', 'bookshelf']), { name: 'Office', guessed: true });
    assert.deepEqual(name(['crib', 'rug']), { name: 'Nursery', guessed: true });
    // A bed beats the armchair beside it.
    assert.equal(name(['armchair', 'bed']).name, 'Bedroom');
    // "bedside" isn’t a bed.
    assert.equal(name(['bedside lamp']).guessed, false);
});

test('with nothing to go on, a room is named for the day it was started', () => {
    assert.deepEqual(suggestRoomName({ pieces: null, date: DATE }), { name: 'Room, Nov 27', guessed: false });
    assert.deepEqual(suggestRoomName({ pieces: [{ type: 'plant', description: 'fig plant' }], date: DATE }), { name: 'Room, Nov 27', guessed: false });
});

test('a room card says how many versions and when', () => {
    const fmt = () => 'Nov 27';
    assert.equal(roomCardMeta({ versionCount: 1, updatedAt: 'x' }, fmt), '1 version · Nov 27');
    assert.equal(roomCardMeta({ versionCount: 4, updatedAt: null }, fmt), '4 versions');
    // With a feng shui report on a version, its newest score.
    assert.equal(roomCardMeta({ versionCount: 3, updatedAt: 'x', fengShuiScore: 7 }, fmt), '3 versions · Feng shui 7/10 · Nov 27');
});

test('a room keeps the saved versions, each as its design id and meta', () => {
    const history = [
        { isOriginal: true, imageUrl: 'o' },
        { imageUrl: 'a', meta: { designId: 'd1', prompt: 'p', pieces: [] } },
        { imageUrl: 'b', meta: { prompt: 'not saved yet' } },
        { imageUrl: 'c', meta: null },
    ];
    assert.deepEqual(roomVersions(history), [{ designId: 'd1', meta: { prompt: 'p', pieces: [] } }]);
    assert.deepEqual(roomVersions(null), []);
});

test('a typed name is tidied the way the server keeps it', () => {
    assert.equal(tidyRoomName('  Kids’\n room '), 'Kids’ room');
    assert.equal(tidyRoomName('x'.repeat(80)).length, 60);
});

test('a saved file is called what the design is called, minus what a file name can’t hold', () => {
    assert.equal(designFileName('Front room', 'jpg', 'x.jpg'), 'Front room.jpg');
    assert.equal(designFileName('Kids’ café 2.0', 'pdf', 'x.pdf'), 'Kids’ café 2.0.pdf');
    assert.equal(designFileName('Den/Office: "v2"?', 'jpg', 'x.jpg'), 'Den Office v2.jpg');
    assert.equal(designFileName('../..\\den.', 'jpg', 'x.jpg'), 'den.jpg');
    // Nothing to use: the plain name.
    for (const name of [null, undefined, '', '  ', '???', '...']) assert.equal(designFileName(name, 'jpg', 'decorait-design.jpg'), 'decorait-design.jpg');
});

test('the note by the name says what is really saved', () => {
    const kept = { meta: { designId: 'd1' } };
    const lost = { meta: {} };
    const at = (args) => saveState({ signedIn: true, history: [{ isOriginal: true }, kept], ...args });
    assert.equal(at({}), 'saved');
    // Nothing to say signed out, or before there's a version.
    assert.equal(at({ signedIn: false }), null);
    assert.equal(at({ history: [{ isOriginal: true }] }), null);
    // A first save or a rename is announced; a background update isn't.
    assert.equal(at({ busy: true, settling: true }), 'saving');
    assert.equal(at({ busy: true }), 'saved');
    assert.equal(at({ history: [kept, lost], busy: true }), 'saving');
    // One version missing, or the room or its name, is not saved.
    assert.equal(at({ history: [kept, lost] }), 'failed');
    assert.equal(at({ failed: true }), 'failed');
    assert.equal(at({ failed: true, busy: true }), 'saving');
});
