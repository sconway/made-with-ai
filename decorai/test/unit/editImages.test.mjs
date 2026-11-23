import { test } from 'node:test';
import assert from 'node:assert/strict';
import { editImageParts, decodeImage } from '../../lib/editImages.js';

const ROOM = 'data:image/png;base64,iVBORw0KGgo=';
const REF = 'data:image/jpeg;base64,/9j/4AAQ';

test('one image goes as "image", unchanged from before', () => {
    const parts = editImageParts(ROOM);
    assert.equal(parts.field, 'image');
    assert.equal(parts.images.length, 1);
    assert.equal(parts.images[0].mime, 'image/png');
    assert.equal(parts.images[0].filename, 'input.png');
    assert.deepEqual(editImageParts(ROOM, ''), parts);
    assert.deepEqual(editImageParts(ROOM, null), parts);
});

test('"Your photo" goes second, both as image[]', () => {
    const parts = editImageParts(ROOM, REF);
    assert.equal(parts.field, 'image[]');
    assert.deepEqual(parts.images.map((i) => i.filename), ['input.png', 'reference.jpg']);
    assert.deepEqual([...parts.images[1].buf], [...Buffer.from('/9j/4AAQ', 'base64')]);
});

test('a reference that isn\'t an image data URL is refused, never fetched', () => {
    for (const bad of ['https://example.com/a.jpg', 'data:text/html;base64,PGI+', 42, {}]) {
        assert.ok(editImageParts(ROOM, bad).error, String(bad));
    }
});

test('bare base64 is read as PNG, as before', () => {
    const img = decodeImage('iVBORw0KGgo=', 'input');
    assert.equal(img.mime, 'image/png');
    assert.equal(img.filename, 'input.png');
});
