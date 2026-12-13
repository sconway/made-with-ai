import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sheetContent, imagePdf, PAGE_WIDTH_PT, PAGE_HEIGHT_PT, SHEET_WIDTH, SHEET_HEIGHT, SHEET_MAX_SHOP_ROWS } from '../../src/designSheet.js';
import { findStyle } from '../../src/styleCatalog.js';
import { REFERENCE_STYLE } from '../../src/referenceStyle.js';

const DATE = new Date('2026-11-27T15:00:00Z');
const row = (label) => ({ label, query: label.toLowerCase(), links: [{ retailer: 'amazon', name: 'Amazon', url: `https://www.amazon.com/s?k=${encodeURIComponent(label)}` }] });

test('the page is US Letter landscape, drawn at the same proportions', () => {
    assert.equal(PAGE_WIDTH_PT / PAGE_HEIGHT_PT, 11 / 8.5);
    assert.ok(Math.abs(SHEET_WIDTH / SHEET_HEIGHT - 11 / 8.5) < 0.001);
});

test('a palette names its colors; without one, the style\'s own are named', () => {
    const withPalette = sheetContent({
        metadata: { styleName: 'Japandi', palette: { name: 'Navy & brass', colors: [{ name: 'navy blue', hex: '#1F2F4D' }, { name: 'brass', hex: '#b5a642' }] } },
        style: findStyle('japandi'), shopList: null, date: DATE,
    });
    assert.equal(withPalette.styleName, 'Japandi');
    assert.equal(withPalette.colorsTitle, 'Navy & brass');
    assert.deepEqual(withPalette.colors, [{ name: 'navy blue', hex: '#1f2f4d' }, { name: 'brass', hex: '#b5a642' }]);

    const fromStyle = sheetContent({ metadata: { styleName: 'Scandinavian' }, style: findStyle('scandinavian'), shopList: null, date: DATE });
    assert.equal(fromStyle.colorsTitle, 'From the style');
    assert.equal(fromStyle.colors.length, 4);
    fromStyle.colors.forEach((c) => assert.ok(c.name && !c.name.startsWith('#'), c.name));
});

test('"Your photo" with no palette lists no colors: they\'re in the picture', () => {
    const c = sheetContent({ metadata: { styleName: 'Your photo' }, style: REFERENCE_STYLE, shopList: null, date: DATE });
    assert.equal(c.styleName, 'Your photo');
    assert.deepEqual(c.colors, []);
    assert.equal(c.colorsTitle, null);
});

test('the shopping list is capped, a dated filename, and nothing for a refine-only version', () => {
    const rows = Array.from({ length: 12 }, (_, i) => row(`Item ${i}`));
    const c = sheetContent({ metadata: null, style: null, shopList: { rows }, date: DATE });
    assert.equal(c.shopping.length, SHEET_MAX_SHOP_ROWS);
    assert.deepEqual(Object.keys(c.shopping[0]), ['label', 'links']);
    assert.equal(c.styleName, null);
    assert.equal(c.filename, 'decorait-design-2026-11-27.pdf');
    assert.equal(c.dateText, 'November 27, 2026');
});

test('the PDF: one page, the image whole, offsets right, links where they were drawn', () => {
    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
    const pdf = imagePdf({
        jpeg, width: SHEET_WIDTH, height: SHEET_HEIGHT,
        links: [
            { x: 1100, y: 850, w: 220, h: 85, url: 'https://www.wayfair.com/keyword.php?keyword=area%20rug' },
            { x: 0, y: 0, w: 10, h: 10, url: 'javascript:alert(1)' },
        ],
        title: 'DecorAIt design: Rattan (and cane) \\ test',
    });
    const text = Buffer.from(pdf).toString('latin1');
    assert.ok(text.startsWith('%PDF-1.4\n'));
    assert.ok(text.trimEnd().endsWith('%%EOF'));
    assert.match(text, /\/Type \/Page .*\/MediaBox \[0 0 792 612\]/);
    assert.ok(text.includes(`/Width ${SHEET_WIDTH} /Height ${SHEET_HEIGHT}`));
    assert.ok(Buffer.from(pdf).includes(Buffer.from(jpeg)), 'the JPEG bytes are in it untouched');

    // Each xref offset points at its object.
    const xrefAt = Number(text.match(/startxref\n(\d+)/)[1]);
    assert.ok(text.slice(xrefAt).startsWith('xref\n'));
    const offsets = [...text.slice(xrefAt).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
    assert.equal(offsets.length, 7, '6 objects and one link');
    offsets.forEach((o, i) => assert.ok(text.slice(o).startsWith(`${i + 1} 0 obj`), `object ${i + 1}`));

    // Only the web link survives; its rectangle is the drawn one, in points, from the bottom.
    assert.equal((text.match(/\/Subtype \/Link/g) || []).length, 1);
    assert.ok(!text.includes('javascript:'));
    const rect = text.match(/\/Rect \[([\d. ]+)\]/)[1].split(' ').map(Number);
    assert.deepEqual(rect, [396, 275.4, 475.2, 306]);
    assert.ok(text.includes('/URI (https://www.wayfair.com/keyword.php?keyword=area%20rug)'));
    assert.ok(text.includes('/Title (DecorAIt design: Rattan \\(and cane\\) \\\\ test)'), 'parentheses and backslashes escaped');
});

test('paint colors chosen on the version come first on the sheet, with their codes', () => {
    const painted = sheetContent({
        metadata: { styleName: 'Scandinavian', paints: [{ name: 'Navy', hex: '#2E3A4F' }, { name: '#123456', hex: '#123456' }, { hex: 'nope' }] },
        style: findStyle('scandinavian'),
        shopList: null,
        date: DATE,
    });
    assert.equal(painted.colorsTitle, 'Paint and colors');
    assert.deepEqual(painted.colors.slice(0, 2), [{ name: 'Navy #2E3A4F', hex: '#2e3a4f' }, { name: '#123456', hex: '#123456' }]);
    assert.equal(painted.colors.length, 4);
    const paintOnly = sheetContent({ metadata: { paints: [{ name: 'Sage', hex: '#A3B09A' }] }, style: null, shopList: null, date: DATE });
    assert.equal(paintOnly.colorsTitle, 'Paint');
    assert.deepEqual(paintOnly.colors, [{ name: 'Sage #A3B09A', hex: '#a3b09a' }]);
});
