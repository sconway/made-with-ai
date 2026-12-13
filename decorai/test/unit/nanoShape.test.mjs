import test from 'node:test';
import assert from 'node:assert/strict';
import { nanoInputSize, NANO_SIZES } from '../../src/nanoShape.js';

test('a photo is stretched to the nearest shape the model answers in, never shrunk', () => {
    assert.deepEqual(nanoInputSize(1600, 900), { width: 1600, height: 914 }); // 16:9 → 1344x768
    assert.deepEqual(nanoInputSize(4032, 3024), { width: 4144, height: 3024 }); // 4:3 → 1184x864
    assert.deepEqual(nanoInputSize(900, 1600), { width: 914, height: 1600 });
    for (const [W, H] of [[1600, 900], [2000, 1100], [3000, 1000], [1170, 2532], [1000, 930]]) {
        const s = nanoInputSize(W, H);
        assert.ok(s.width >= W && s.height >= H, `${W}x${H} keeps its detail`);
        const near = Math.min(...NANO_SIZES.map(([w, h]) => Math.abs(w / h / (s.width / s.height) - 1)));
        assert.ok(near < 0.002, `${W}x${H} is sent in one of the model's shapes`);
    }
});

test('a photo already in one of its shapes, or of unknown size, is sent as it is', () => {
    for (const [w, h] of NANO_SIZES) assert.equal(nanoInputSize(w, h), null);
    assert.equal(nanoInputSize(3000, 2000), null);
    assert.equal(nanoInputSize(undefined, undefined), null);
    assert.equal(nanoInputSize(0, 100), null);
});
