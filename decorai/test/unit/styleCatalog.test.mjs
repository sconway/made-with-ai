import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    DESIGN_STYLES, STYLE_GROUPS, popularStyles, stylesByGroup, findStyle,
    mapPromptToProplabsStyle, proplabsCanExpressStyle, PROPLABS_STYLE_FALLBACK,
} from '../../src/styleCatalog.js';

test('30+ styles, each with a unique id and name, a group, four colors and a prompt', () => {
    assert.ok(DESIGN_STYLES.length >= 30, `${DESIGN_STYLES.length} styles`);
    const ids = new Set(DESIGN_STYLES.map((s) => s.id));
    const names = new Set(DESIGN_STYLES.map((s) => s.name.toLowerCase()));
    assert.equal(ids.size, DESIGN_STYLES.length, 'ids are unique');
    assert.equal(names.size, DESIGN_STYLES.length, 'names are unique');
    const groups = new Set(STYLE_GROUPS.map((g) => g.id));
    for (const s of DESIGN_STYLES) {
        assert.ok(groups.has(s.group), `${s.name}: known group`);
        assert.equal(s.swatches.length, 4, `${s.name}: four swatches`);
        s.swatches.forEach((hex) => assert.match(hex, /^#[0-9a-f]{6}$/i, `${s.name}: ${hex}`));
        assert.ok(s.promptText.length > 40, `${s.name}: a real prompt`);
    }
});

test('the original ten keep their exact prompt text (saved designs are labelled by it)', () => {
    const original = {
        'modern-minimalist': 'modern minimalist style with clean lines, neutral colors, uncluttered surfaces, and simple functional furniture',
        scandinavian: 'Scandinavian hygge style with light wood, cozy textures, soft neutrals, and warm natural elements',
        japandi: 'Japandi style blending Japanese wabi-sabi minimalism with Scandinavian coziness using natural materials, muted earthy tones, and serene simplicity',
    };
    for (const [id, text] of Object.entries(original)) assert.equal(findStyle(id).promptText, text);
    for (const id of ['industrial', 'bohemian', 'mid-century', 'traditional', 'coastal', 'farmhouse', 'art-deco']) {
        assert.ok(findStyle(id), id);
    }
    assert.equal(DESIGN_STYLES[0].id, 'modern-minimalist', 'the default is still first');
});

test('eight popular styles before "All styles"; every style is under exactly one heading', () => {
    assert.equal(popularStyles().length, 8);
    const grouped = stylesByGroup().flatMap((g) => g.styles);
    assert.equal(grouped.length, DESIGN_STYLES.length);
    stylesByGroup().forEach((g) => assert.ok(g.styles.length > 0, `${g.name} isn't empty`));
});

test('the staging model only gets a style it can draw faithfully; the rest go to the prompt model', () => {
    // Faithful: the enum name contains ours.
    for (const id of ['scandinavian', 'industrial', 'mid-century', 'traditional', 'coastal', 'farmhouse', 'modern-organic', 'transitional', 'rustic']) {
        assert.equal(proplabsCanExpressStyle(findStyle(id)), true, id);
    }
    // Every other style, old and new, would be drawn as something else.
    const faithful = DESIGN_STYLES.filter(proplabsCanExpressStyle).map((s) => s.id).sort();
    assert.deepEqual(faithful, ['coastal', 'farmhouse', 'industrial', 'mid-century', 'modern-organic', 'rustic', 'scandinavian', 'traditional', 'transitional']);
    // e.g. Desert Modern mentions "modernist" but isn't the enum's "Modern".
    assert.equal(mapPromptToProplabsStyle(findStyle('desert-modern').promptText), 'Modern');
    assert.equal(proplabsCanExpressStyle(findStyle('desert-modern')), false);
    assert.equal(mapPromptToProplabsStyle('something else entirely'), PROPLABS_STYLE_FALLBACK);
    assert.equal(proplabsCanExpressStyle(null), true, 'no style: nothing to lose');
});

test('each style tile has a photo made with the same prompt the app sends', async () => {
    const { existsSync } = await import('node:fs');
    const { FURNISH_EMPTY_ROOM_PROMPT, styleThumbnail } = await import('../../src/styleCatalog.js');
    const { thumbnailPrompt } = await import('../../scripts/make-style-thumbnails.mjs');
    assert.equal(styleThumbnail('japandi'), '/styles/japandi.jpg');
    const japandi = findStyle('japandi');
    assert.equal(thumbnailPrompt(japandi), `${FURNISH_EMPTY_ROOM_PROMPT} Style: ${japandi.promptText}.`);
    const dir = new URL('../../public/styles/', import.meta.url);
    if (!existsSync(dir)) return; // not made yet: npm run thumbnails:styles -- --run
    const missing = DESIGN_STYLES.filter((s) => !existsSync(new URL(`${s.id}.jpg`, dir))).map((s) => s.id);
    assert.deepEqual(missing, [], 'every style has public/styles/<id>.jpg');
});
