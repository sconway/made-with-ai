import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { imageSize } from '../../lib/imageSize.js';

test('imageSize reads a JPEG’s size from its header', () => {
    assert.deepEqual(imageSize(fs.readFileSync('public/samples/apartment-japandi-after.jpg')), { width: 960, height: 640 });
    assert.deepEqual(imageSize(fs.readFileSync('public/samples/lounge-before.jpg')), { width: 1000, height: 667 });
});

test('imageSize reads PNG and WebP headers', () => {
    // A PNG's IHDR: 300 × 200.
    const png = new Uint8Array(33);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 1, 44, 0, 0, 0, 200]);
    assert.deepEqual(imageSize(png), { width: 300, height: 200 });
    // A WebP with a VP8X chunk: 1024 × 683 (stored minus one).
    const webp = new Uint8Array(30);
    webp.set([...Buffer.from('RIFF'), 0, 0, 0, 0, ...Buffer.from('WEBPVP8X'), 10, 0, 0, 0, 0, 0, 0, 0]);
    webp.set([0xff, 0x03, 0x00, 0xaa, 0x02, 0x00], 24);
    assert.deepEqual(imageSize(webp), { width: 1024, height: 683 });
});

test('imageSize gives up on anything else', () => {
    assert.equal(imageSize(Buffer.from('not an image at all, just some text')), null);
    assert.equal(imageSize(new Uint8Array([0xff, 0xd8, 0xff])), null);
    assert.equal(imageSize(null), null);
});
