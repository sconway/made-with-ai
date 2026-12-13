// The premium model's output size: the photo's own shape (src/editSize.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { editSize } from '../../src/editSize.js';
import { readEditSize } from '../../lib/openaiImage.js';

test('common photo shapes come back exactly', () => {
  assert.equal(editSize(4032, 3024), '1408x1056'); // phone, 4:3
  assert.equal(editSize(3024, 4032), '1056x1408');
  assert.equal(editSize(1920, 1080), '1536x864'); // widescreen
  assert.equal(editSize(1080, 1920), '864x1536');
  assert.equal(editSize(6000, 4000), '1536x1024'); // camera, 3:2
});

test('any shape is matched to within 1%, at a size the server takes', () => {
  for (let r = 1 / 3; r <= 3; r *= 1.01) {
    const size = editSize(3000 * r, 3000);
    const [w, h] = size.split('x').map(Number);
    assert.ok(Math.abs(w / h / r - 1) < 0.01, `${r.toFixed(3)} → ${size}`);
    assert.equal(readEditSize(size), size);
  }
});

test('a panorama gets the longest shape there is, and an unread photo a square', () => {
  for (const [w, h] of [[9000, 1000], [1000, 9000]]) {
    const size = editSize(w, h);
    const [a, b] = size.split('x').map(Number);
    assert.ok(Math.max(a / b, b / a) > 2.9, size);
    assert.equal(readEditSize(size), size);
  }
  for (const bad of [[undefined, undefined], [0, 10], [NaN, 5]]) assert.equal(editSize(...bad), '1024x1024');
});
