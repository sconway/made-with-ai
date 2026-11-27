/**
 * Draw the design sheet (src/designSheet.js) on a canvas: Letter landscape at
 * 200 dpi. The room before and after across the top; the style, the colors
 * and the shopping list in three columns below. Returns the page as a JPEG
 * and where its links are, for the PDF.
 */

import { SHEET_WIDTH, SHEET_HEIGHT } from './designSheet.js';
import { loadImage, drawPanel } from './shareImage.js';

const M = 90;               // page margin
const PANELS_TOP = 240;
const PANEL_H = 720;
const GAP = 40;
const COLUMNS_TOP = 1030;
const JPEG_QUALITY = 0.88;

// The app's light palette (src/tokens.css), fixed so a sheet looks the same
// whatever theme made it.
const PAPER = '#fdfcfa';
const INK = '#201e1a';
const MUTED = '#6b6355';
const RULE = '#e6e1d8';
const LINK = '#4338ca';

const SANS = 'Inter, system-ui, -apple-system, "Segoe UI", sans-serif';
const SERIF = '"Instrument Serif", Georgia, "Times New Roman", serif';

/** Shorten text to fit, with an ellipsis. */
function fit(ctx, text, maxWidth) {
    if (ctx.measureText(text).width <= maxWidth) return text;
    let t = text;
    while (t.length > 1 && ctx.measureText(`${t}…`).width > maxWidth) t = t.slice(0, -1);
    return `${t.trimEnd()}…`;
}

function label(ctx, text, x, y) {
    ctx.save();
    ctx.font = `600 24px ${SANS}`;
    if ('letterSpacing' in ctx) ctx.letterSpacing = '3px';
    ctx.fillStyle = MUTED;
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(text.toUpperCase(), x, y);
    ctx.restore();
}

/**
 * @param {object} args
 * @param {ReturnType<import('./designSheet.js').sheetContent>} args.content
 * @param {string} args.after        the version (data URL or CORS-approved URL)
 * @param {string|null} args.before  the original photo, if there is one
 * @param {string|null} args.styleImage  the style's sample photo, or "Your photo"
 * @param {string} args.siteUrl      e.g. https://decorait.app
 * @returns {Promise<{ blob: Blob, width: number, height: number, links: Array<{ x: number, y: number, w: number, h: number, url: string }> }>}
 */
export async function drawDesignSheet({ content, after, before, styleImage, siteUrl }) {
    const [afterImg, beforeImg, styleImg] = await Promise.all([
        loadImage(after),
        before ? loadImage(before).catch(() => null) : null,
        styleImage ? loadImage(styleImage).catch(() => null) : null,
    ]);
    try {
        await Promise.all([document.fonts.load(`400 72px "Instrument Serif"`), document.fonts.load('600 24px Inter')]);
    } catch (_) { /* system fonts */ }

    const canvas = document.createElement('canvas');
    canvas.width = SHEET_WIDTH;
    canvas.height = SHEET_HEIGHT;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, SHEET_WIDTH, SHEET_HEIGHT);
    const links = [];
    const right = SHEET_WIDTH - M;

    // Header: wordmark, then what this is and when.
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = INK;
    ctx.font = `400 76px ${SERIF}`;
    ctx.fillText('DecorAIt', M, 160);
    ctx.textAlign = 'right';
    ctx.fillStyle = MUTED;
    ctx.font = `400 30px ${SANS}`;
    ctx.fillText(`Design sheet · ${content.dateText}`, right, 150);
    ctx.textAlign = 'left';
    ctx.fillStyle = RULE;
    ctx.fillRect(M, 196, right - M, 2);

    // Before and after.
    if (beforeImg) {
        const w = (right - M - GAP) / 2;
        drawPanel(ctx, beforeImg, M, PANELS_TOP, w, PANEL_H, 'BEFORE');
        drawPanel(ctx, afterImg, M + w + GAP, PANELS_TOP, w, PANEL_H, 'AFTER');
    } else {
        drawPanel(ctx, afterImg, M, PANELS_TOP, right - M, PANEL_H, null);
    }

    // Three columns: style, colors, shopping list.
    const colA = { x: M, w: 560 };
    const colB = { x: colA.x + colA.w + 60, w: 520 };
    const colC = { x: colB.x + colB.w + 60, w: right - (colB.x + colB.w + 60) };
    const labelY = COLUMNS_TOP;

    // Style.
    label(ctx, 'Style', colA.x, labelY);
    ctx.fillStyle = INK;
    ctx.font = `400 58px ${SERIF}`;
    ctx.fillText(fit(ctx, content.styleName || 'Your own changes', colA.w), colA.x, labelY + 72);
    if (styleImg) drawPanel(ctx, styleImg, colA.x, labelY + 110, colA.w, Math.round(colA.w * 2 / 3), null);

    // Colors.
    label(ctx, 'Colors', colB.x, labelY);
    if (content.colors.length) {
        ctx.fillStyle = INK;
        ctx.font = `600 32px ${SANS}`;
        ctx.fillText(fit(ctx, content.colorsTitle || '', colB.w), colB.x, labelY + 62);
        content.colors.forEach((c, i) => {
            const cy = labelY + 140 + i * 100;
            ctx.beginPath();
            ctx.arc(colB.x + 36, cy, 36, 0, Math.PI * 2);
            ctx.fillStyle = c.hex;
            ctx.fill();
            ctx.lineWidth = 2;
            ctx.strokeStyle = 'rgba(32, 30, 26, 0.14)';
            ctx.stroke();
            ctx.fillStyle = INK;
            ctx.font = `500 30px ${SANS}`;
            ctx.fillText(fit(ctx, c.name, colB.w - 100), colB.x + 96, cy - 4);
            ctx.fillStyle = MUTED;
            ctx.font = `400 24px ${SANS}`;
            ctx.fillText(c.hex.toUpperCase(), colB.x + 96, cy + 30);
        });
    } else {
        ctx.fillStyle = MUTED;
        ctx.font = `400 28px ${SANS}`;
        ctx.fillText(fit(ctx, 'The colors come from your photo.', colB.w), colB.x, labelY + 62);
    }

    // Shopping list: each store a link in the PDF.
    label(ctx, 'Shopping list', colC.x, labelY);
    const rowH = 56;
    if (content.shopping.length) {
        content.shopping.forEach((row, i) => {
            const top = labelY + 26 + i * rowH;
            const mid = top + rowH / 2;
            ctx.textBaseline = 'middle';
            // The stores, right-aligned; the item gets what's left.
            ctx.font = `600 26px ${SANS}`;
            let x = colC.x + colC.w;
            const placed = [];
            for (const link of [...row.links].reverse()) {
                const w = ctx.measureText(link.name).width;
                x -= w;
                placed.unshift({ link, x, w });
                x -= 28;
            }
            ctx.fillStyle = INK;
            ctx.font = `400 30px ${SANS}`;
            ctx.fillText(fit(ctx, row.label, x - colC.x - 20), colC.x, mid);
            ctx.font = `600 26px ${SANS}`;
            ctx.fillStyle = LINK;
            for (const p of placed) {
                ctx.fillText(p.link.name, p.x, mid);
                ctx.fillRect(p.x, mid + 17, p.w, 2);
                links.push({ x: p.x - 6, y: top + 6, w: p.w + 12, h: rowH - 12, url: p.link.url });
            }
            if (i < content.shopping.length - 1) {
                ctx.fillStyle = RULE;
                ctx.fillRect(colC.x, top + rowH, colC.w, 2);
            }
            ctx.textBaseline = 'alphabetic';
        });
        ctx.fillStyle = MUTED;
        ctx.font = `400 22px ${SANS}`;
        ctx.fillText(fit(ctx, 'Store searches for pieces like these, not the exact items in the picture.', colC.w),
            colC.x, labelY + 26 + content.shopping.length * rowH + 44);
    } else {
        ctx.fillStyle = MUTED;
        ctx.font = `400 28px ${SANS}`;
        ctx.fillText('No shopping list for this version.', colC.x, labelY + 62);
    }

    // Footer: where to make one.
    const host = siteUrl.replace(/^https?:\/\//, '').replace(/\/$/, '');
    ctx.fillStyle = RULE;
    ctx.fillRect(M, SHEET_HEIGHT - 120, right - M, 2);
    ctx.fillStyle = MUTED;
    ctx.font = `400 26px ${SANS}`;
    ctx.fillText('Made with DecorAIt. Redesign your own room at', M, SHEET_HEIGHT - 64);
    const lead = ctx.measureText('Made with DecorAIt. Redesign your own room at ').width;
    ctx.fillStyle = LINK;
    ctx.font = `600 26px ${SANS}`;
    ctx.fillText(host, M + lead, SHEET_HEIGHT - 64);
    const hostW = ctx.measureText(host).width;
    links.push({ x: M + lead - 6, y: SHEET_HEIGHT - 100, w: hostW + 12, h: 52, url: siteUrl });

    // Throws SecurityError if a provider image came back without CORS approval.
    const blob = await new Promise((resolve, reject) => {
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not draw the design sheet'))), 'image/jpeg', JPEG_QUALITY);
    });
    return { blob, width: SHEET_WIDTH, height: SHEET_HEIGHT, links };
}
