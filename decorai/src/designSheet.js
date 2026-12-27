/**
 * The design sheet: one page to keep, print or pass on (COMPETITIVE_PLAN.md,
 * Phase 4 item 19, "PDF mood board / spec sheet with the shopping list").
 *
 * It holds the version on screen beside the room it started from, the style,
 * the colors and the Shop this look list, and it's made in the browser from
 * what each version already saved: no model runs and nothing is uploaded.
 * The page is drawn on a canvas (src/designSheetCanvas.js) and wrapped in a
 * one-page PDF here, with the shopping list's store searches as real links.
 *
 * Plain data, unit-tested in test/unit/designSheet.test.mjs; main.js uses it.
 */

import { nameForHex } from './palettes.js';

/** US Letter, landscape, in PDF points (1/72 inch). */
export const PAGE_WIDTH_PT = 792;
export const PAGE_HEIGHT_PT = 612;

/** The canvas the page is drawn on: Letter landscape at 200 dpi. */
export const SHEET_WIDTH = 2200;
export const SHEET_HEIGHT = 1700;

/** Rows on the shopping list; the panel in the app shows the same eight at most. */
export const SHEET_MAX_SHOP_ROWS = 8;

/**
 * What the sheet says, from a version's saved metadata.
 * @param {object} args
 * @param {{ styleName?: string|null, palette?: { name?: string, colors?: Array<{ name?: string, hex: string }> }|null, paints?: Array<{ name?: string, hex: string }> }|null} args.metadata
 * @param {{ name: string, swatches?: string[]|null }|null} args.style  the catalogue style, or "Your photo", if known
 * @param {{ rows: Array<{ label: string, links: Array<{ name: string, url: string }> }> }|null} args.shopList  buildShopList's result, or null
 * @param {Date} args.date
 * @returns {{ styleName: string|null, colorsTitle: string|null, colors: Array<{ name: string, hex: string }>, shopping: Array<{ label: string, links: Array<{ name: string, url: string }> }>, dateText: string, filename: string }}
 */
export function sheetContent({ metadata, style, shopList, date }) {
    const styleName = metadata?.styleName || style?.name || null;

    // The colors asked for, or else the style's own; none for "Your photo"
    // with no palette (its colors are in the picture).
    let colorsTitle = null;
    let colors = [];
    const palette = metadata?.palette;
    if (palette?.colors?.length) {
        colorsTitle = palette.name || 'Your colors';
        colors = palette.colors
            .filter((c) => /^#[0-9a-f]{6}$/i.test(c?.hex || ''))
            .map((c) => ({ name: c.name || nameForHex(c.hex) || c.hex, hex: c.hex.toLowerCase() }));
    } else if (style?.swatches?.length) {
        colorsTitle = 'From the style';
        colors = style.swatches.map((hex) => ({ name: nameForHex(hex) || hex, hex: hex.toLowerCase() }));
    }
    // Paint colors chosen on the version (src/paintColor.js) come first: they're
    // the ones to buy. Named with their code, which is what the store needs.
    const paints = (Array.isArray(metadata?.paints) ? metadata.paints : [])
        .filter((p) => /^#[0-9a-f]{6}$/i.test(p?.hex || ''))
        .map((p) => ({ name: p.name && p.name.toUpperCase() !== p.hex.toUpperCase() ? `${p.name} ${p.hex.toUpperCase()}` : p.hex.toUpperCase(), hex: p.hex.toLowerCase() }));
    if (paints.length) {
        colorsTitle = colors.length ? 'Paint and colors' : 'Paint';
        colors = [...paints, ...colors.filter((c) => !paints.some((p) => p.hex === c.hex))];
    }

    const shopping = (shopList?.rows || [])
        .slice(0, SHEET_MAX_SHOP_ROWS)
        .map((row) => ({ label: row.label, links: row.links.map((l) => ({ name: l.name, url: l.url })) }));

    const iso = date.toISOString().slice(0, 10);
    const dateText = date.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
    return { styleName, colorsTitle, colors: colors.slice(0, 4), shopping, dateText, filename: `decorait-design-${iso}.pdf` };
}

// ── A one-page PDF around a JPEG ────────────────────────────────────────────

/** A PDF literal string: backslashes and parentheses escaped, ASCII only. */
function pdfString(text) {
    return `(${String(text).replace(/[^\x20-\x7e]/g, encodeURIComponent).replace(/([\\()])/g, '\\$1')})`;
}

/**
 * Wrap one JPEG as a full-page PDF, with links over parts of it.
 * @param {object} args
 * @param {Uint8Array} args.jpeg   the page, already drawn
 * @param {number} args.width      the JPEG's size in pixels
 * @param {number} args.height
 * @param {Array<{ x: number, y: number, w: number, h: number, url: string }>} [args.links]
 *   rectangles in the JPEG's pixels (top-left origin); only http(s) URLs are kept
 * @param {string} [args.title]
 * @returns {Uint8Array}
 */
export function imagePdf({ jpeg, width, height, links = [], title = 'DecorAIt design' }) {
    const sx = PAGE_WIDTH_PT / width;
    const sy = PAGE_HEIGHT_PT / height;
    const safe = links.filter((l) => /^https?:\/\//i.test(l.url || ''));
    const pt = (n) => Number(n.toFixed(2));

    // Object numbers: 1 catalog, 2 pages, 3 page, 4 image, 5 contents, 6 info, 7+ links.
    const annotIds = safe.map((_, i) => 7 + i);
    const content = `q ${PAGE_WIDTH_PT} 0 0 ${PAGE_HEIGHT_PT} 0 0 cm /Im0 Do Q`;
    const objects = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH_PT} ${PAGE_HEIGHT_PT}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R${annotIds.length ? ` /Annots [${annotIds.map((n) => `${n} 0 R`).join(' ')}]` : ''} >>`,
        { head: `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>`, bytes: jpeg },
        `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
        `<< /Title ${pdfString(title)} /Producer (DecorAIt) >>`,
        // PDF's origin is bottom left; the canvas's is top left.
        ...safe.map((l) => `<< /Type /Annot /Subtype /Link /Rect [${pt(l.x * sx)} ${pt(PAGE_HEIGHT_PT - (l.y + l.h) * sy)} ${pt((l.x + l.w) * sx)} ${pt(PAGE_HEIGHT_PT - l.y * sy)}] /Border [0 0 0] /A << /S /URI /URI ${pdfString(l.url)} >> >>`),
    ];
    return pdfFile(objects, 6);
}

/**
 * Number the objects of a PDF from 1 and put them in a file. The first is the catalog.
 * @param {Array<string | { head: string, bytes: Uint8Array }>} objects  text, or a stream's dictionary and data
 * @param {number} info  which one holds the title
 * @returns {Uint8Array}
 */
export function pdfFile(objects, info) {
    const enc = new TextEncoder();
    const parts = [];
    let length = 0;
    const push = (chunk) => {
        const bytes = typeof chunk === 'string' ? enc.encode(chunk) : chunk;
        parts.push(bytes);
        length += bytes.length;
    };
    // The binary comment line tells readers the file holds binary data.
    push('%PDF-1.4\n%');
    push(new Uint8Array([0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
    const offsets = [];
    objects.forEach((obj, i) => {
        offsets.push(length);
        if (typeof obj === 'string') {
            push(`${i + 1} 0 obj\n${obj}\nendobj\n`);
        } else {
            push(`${i + 1} 0 obj\n${obj.head}\nstream\n`);
            push(obj.bytes);
            push('\nendstream\nendobj\n');
        }
    });
    const xrefAt = length;
    push(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`);
    offsets.forEach((o) => push(`${String(o).padStart(10, '0')} 00000 n \n`));
    push(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${info} 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`);

    const out = new Uint8Array(length);
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
}
