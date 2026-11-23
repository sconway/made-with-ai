import { test } from 'node:test';
import assert from 'node:assert/strict';
import { variationMeta, variationBase, isHd, HD_MIN_LONG_SIDE } from '../../src/variations.js';

const original = { id: 'h-orig', isOriginal: true };
const v1 = { id: 'h-1', meta: { prompt: 'Japandi living room', variation: variationMeta({ base: original, route: null }) } };
const v2 = { id: 'h-2', meta: { prompt: 'Add a few more plants.', variation: variationMeta({ base: v1, route: 'refinement' }) } };

test('a run remembers where it started, its route and negative prompt', () => {
    assert.deepEqual(variationMeta({ base: v1, route: 'refinement', negativePrompt: 'blurry' }), {
        baseId: 'h-1', baseIsOriginal: false, route: 'refinement', negativePrompt: 'blurry',
    });
    assert.equal(variationMeta({ base: null, route: null }), null);
});

test('another take starts from the same image the version did', () => {
    const history = [original, v1, v2];
    assert.equal(variationBase(history, v1), original);
    assert.equal(variationBase(history, v2), v1);
});

test('the original, a region edit and a version without a prompt have no take', () => {
    const regionEdit = { id: 'h-3', meta: { prompt: 'Remove the selected item', variation: null } };
    assert.equal(variationBase([original, v1, regionEdit], original), null);
    assert.equal(variationBase([original, v1, regionEdit], regionEdit), null);
    assert.equal(variationBase([original], { id: 'x', meta: { variation: v1.meta.variation } }), null);
});

test('after a restore (new ids), a version made from the original still finds it', () => {
    const restoredOriginal = { id: 'h-new-orig', isOriginal: true };
    assert.equal(variationBase([restoredOriginal, v1], v1), restoredOriginal);
    // One made from a version that's gone has no take.
    assert.equal(variationBase([restoredOriginal, v2], v2), null);
});

test('HD: upscaled here, or already 2000px on its long side', () => {
    assert.equal(isHd({ meta: { hd: true } }), true);
    assert.equal(isHd({ meta: {} }, { width: 1024, height: 768 }), false);
    assert.equal(isHd({ meta: {} }, { width: 1536, height: HD_MIN_LONG_SIDE }), true);
    assert.equal(isHd(null), false);
});
