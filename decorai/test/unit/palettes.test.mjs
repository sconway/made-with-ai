import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    PRESET_PALETTES, STYLE_PALETTE_ID, CUSTOM_PALETTE_ID, MAX_CUSTOM_COLORS, DEFAULT_CUSTOM_COLORS,
    normaliseHex, nameForHex, resolvePalette, paletteClause, paletteSummary, hasPaletteClause, nextCustomColor,
} from '../../src/palettes.js';

test('presets: unique ids, four named colors each', () => {
    assert.ok(PRESET_PALETTES.length >= 10);
    assert.equal(new Set(PRESET_PALETTES.map((p) => p.id)).size, PRESET_PALETTES.length);
    for (const p of PRESET_PALETTES) {
        assert.equal(p.colors.length, 4, p.name);
        p.colors.forEach((c) => {
            assert.match(c.hex, /^#[0-9a-f]{6}$/, `${p.name}: ${c.hex}`);
            assert.ok(c.name && !/#/.test(c.name), `${p.name}: named`);
        });
    }
});

test('hex codes are read loosely and written one way', () => {
    assert.equal(normaliseHex('#ABC'), '#aabbcc');
    assert.equal(normaliseHex('9CAF88'), '#9caf88');
    assert.equal(normaliseHex('red'), null);
    assert.equal(normaliseHex(''), null);
});

test('a picked color gets the nearest interior color word', () => {
    assert.equal(nameForHex('#9cb08a'), 'sage green');
    assert.equal(nameForHex('#1e2e4f'), 'navy blue');
    assert.equal(nameForHex('#c4643e'), 'terracotta');
    assert.equal(nameForHex('#ffffff'), 'white');
    assert.equal(nameForHex('#111111'), 'black');
    assert.equal(nameForHex('nope'), null);
});

test('"From the style" adds nothing; a preset is itself; your colors are named, deduplicated and capped', () => {
    assert.equal(resolvePalette(STYLE_PALETTE_ID), null);
    assert.equal(resolvePalette('unknown'), null);
    assert.equal(resolvePalette('sage-cream').name, 'Sage & cream');
    assert.equal(resolvePalette(CUSTOM_PALETTE_ID, []), null, 'no colors picked: nothing to send');
    const mine = resolvePalette(CUSTOM_PALETTE_ID, ['#9CAF88', '#9caf88', '#1f2f4d', 'junk', '#c2643f', '#f4c542']);
    assert.equal(mine.colors.length, MAX_CUSTOM_COLORS);
    assert.deepEqual(mine.colors.map((c) => c.name), ['sage green', 'navy blue', 'terracotta']);
});

test('the prompt sentence: names for presets, names and codes for picked colors, walls kept', () => {
    assert.equal(paletteClause(null), '');
    const preset = paletteClause(resolvePalette('navy-brass'));
    assert.equal(preset, ' Color palette for the furniture, fabrics and decor: navy blue, warm white, brass and walnut. Keep the walls, floor and ceiling their current colors.');
    const mine = paletteClause(resolvePalette(CUSTOM_PALETTE_ID, ['#9caf88', '#1f2f4d']));
    assert.match(mine, /: sage green \(#9caf88\) and navy blue \(#1f2f4d\)\./);
    assert.ok(hasPaletteClause(`Add furniture. Style: x.${mine}`));
    assert.equal(hasPaletteClause('Add furniture. Style: x.'), false);
    assert.equal(hasPaletteClause(null), false);
});

test('summaries for the collapsed row and the library', () => {
    assert.equal(paletteSummary(null), 'From the style');
    assert.equal(paletteSummary(resolvePalette('earthy')), 'Earthy');
    assert.equal(paletteSummary(resolvePalette(CUSTOM_PALETTE_ID, ['#9caf88', '#c2643f'])), 'sage green, terracotta');
});

test('each added color starts as a different one', () => {
    assert.equal(nextCustomColor(), DEFAULT_CUSTOM_COLORS[0]);
    assert.equal(nextCustomColor(['#9CAF88']), DEFAULT_CUSTOM_COLORS[1]);
    assert.equal(nextCustomColor(DEFAULT_CUSTOM_COLORS.slice(0, 2)), DEFAULT_CUSTOM_COLORS[2]);
});
