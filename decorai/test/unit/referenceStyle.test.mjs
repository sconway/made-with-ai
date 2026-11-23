import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    REFERENCE_STYLE, REFERENCE_STYLE_ID, isReferenceStyle, hasReferenceStyle, runImages, dominantColors,
} from '../../src/referenceStyle.js';
import { DESIGN_STYLES, proplabsCanExpressStyle } from '../../src/styleCatalog.js';
import { variationMeta } from '../../src/variations.js';

test('"Your photo" is a style of its own: not a catalogue id, and the staging model can\'t draw it', () => {
    assert.equal(REFERENCE_STYLE.id, REFERENCE_STYLE_ID);
    assert.ok(!DESIGN_STYLES.some((s) => s.id === REFERENCE_STYLE_ID || s.name === REFERENCE_STYLE.name));
    assert.equal(isReferenceStyle(REFERENCE_STYLE), true);
    assert.equal(isReferenceStyle(DESIGN_STYLES[0]), false);
    assert.equal(isReferenceStyle(null), false);
    assert.equal(proplabsCanExpressStyle(REFERENCE_STYLE), false);
});

test('the prompt takes the photo\'s look and nothing structural', () => {
    const text = REFERENCE_STYLE.promptText;
    assert.match(text, /second image/);
    assert.match(text, /do not copy its room, layout, walls, windows, floor or architecture/);
    assert.equal(hasReferenceStyle(`Furnish it. Style: ${text}.`), true);
    assert.equal(hasReferenceStyle(`Furnish it. Style: ${DESIGN_STYLES[0].promptText}.`), false);
    assert.equal(hasReferenceStyle('make the walls blue'), false);
    assert.equal(hasReferenceStyle(null), false);
});

test('the reference goes second, and only with a prompt that asks for it', () => {
    const prompt = `Furnish it. Style: ${REFERENCE_STYLE.promptText}.`;
    assert.deepEqual(runImages('room', 'ref', prompt), ['room', 'ref']);
    assert.deepEqual(runImages('room', null, prompt), ['room']);
    assert.deepEqual(runImages('room', 'ref', 'make the walls blue'), ['room'], 'a refine of the result needs no reference');
});

test('Another take remembers the photo it matched', () => {
    const base = { id: 'h1', isOriginal: true };
    assert.equal(variationMeta({ base, route: 'reference', reference: 'data:image/jpeg;base64,AA' }).reference, 'data:image/jpeg;base64,AA');
    assert.ok(!('reference' in variationMeta({ base, route: 'style' })), 'no photo, no field');
});

test('a photo\'s colors: most common first, near-duplicates skipped', () => {
    const px = (r, g, b, n) => Array.from({ length: n }, () => [r, g, b, 255]).flat();
    const pixels = [
        ...px(240, 236, 228, 50), // cream walls
        ...px(242, 238, 230, 20), // the same cream
        ...px(30, 47, 77, 15), // navy sofa
        ...px(181, 140, 72, 10), // brass
        ...px(90, 60, 40, 5), // walnut
        ...px(0, 0, 0, 0),
    ];
    const colors = dominantColors(Uint8ClampedArray.from(pixels));
    assert.equal(colors.length, 4);
    assert.match(colors[0], /^#f[0-9a-f]ec?[0-9a-f]{3}/, colors[0]);
    assert.deepEqual(colors.slice(1), ['#1e2f4d', '#b58c48', '#5a3c28']);
    assert.deepEqual(dominantColors([]), []);
    assert.equal(dominantColors(Uint8ClampedArray.from(px(10, 10, 10, 9))).length, 1, 'one color is one color');
});
