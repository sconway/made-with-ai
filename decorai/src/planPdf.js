/**
 * The floor plan as a PDF drawn to scale: a page for each floor, in lines that
 * stay sharp at any size, with wall lengths, room sizes and a scale bar. Every
 * floor has the same scale and the same place on its page, so they line up.
 * Doors and windows can be numbered, with a table of their sizes at the end.
 *
 * Coordinates come in as the editor's canvas pixels (y down). Only shapesOf()
 * and rasterText() need a browser; the rest is tested in
 * test/unit/planPdf.test.mjs.
 */
import { pdfFile } from './designSheet.js';
import { DOOR_KINDS, alongWall, buildingSize, doorKind, doorShape, findSolids, formatArea, formatLength, openingHeights, openingOn, outerWalls, pointInPolygon, roomTextSpot, wallEdges, wallPoints } from './planGeometry.js';

/** Portrait sizes in points (1/72 inch). */
export const PAPERS = { letter: [612, 792], tabloid: [792, 1224], a4: [595.28, 841.89], a3: [841.89, 1190.55] };

const MARGIN = 36, TITLE_BLOCK = 66;
const AROUND = 46; // room for the wall lengths outside the drawing
const FOOT_PT = 864; // a foot at full size

/** What an architect's or a metric scale ruler has on it, largest drawing first: [1 to this, how it's written]. */
const SCALES = {
    ft: [[24, '1/2" = 1\'-0"'], [32, '3/8" = 1\'-0"'], [48, '1/4" = 1\'-0"'], [64, '3/16" = 1\'-0"'], [96, '1/8" = 1\'-0"'], [128, '3/32" = 1\'-0"'], [192, '1/16" = 1\'-0"'], [384, '1/32" = 1\'-0"']],
    m: [25, 50, 75, 100, 125, 150, 200, 250, 300, 400, 500].map((n) => [n, `1:${n}`]),
};

/** The largest scale a drawing of this size (in feet) fits a page at, and which way round the page goes. */
export function pickScale(wide, tall, unit, paper) {
    const [short, long] = PAPERS[paper] || PAPERS.letter;
    const best = [[long, short], [short, long]].map(([width, height]) => {
        const across = width - (MARGIN + AROUND) * 2, down = height - (MARGIN + AROUND) * 2 - TITLE_BLOCK;
        const least = Math.max(wide * FOOT_PT / across, tall * FOOT_PT / down);
        const beyond = Math.ceil(least / 500) * 500; // an estate: no ruler goes this far
        const [ratio, note] = SCALES[unit === 'm' ? 'm' : 'ft'].find(([n]) => n >= least) || [beyond, `1:${beyond}`];
        return { width, height, ratio, note };
    });
    return best[1].ratio < best[0].ratio ? best[1] : best[0];
}

// ── Shapes ────────────────────────────────────────────────────────────────

/** An SVG arc as cubic curves: [[x1, y1, x2, y2, x, y], ...] (SVG 1.1, appendix F.6). */
function arcCurves(x0, y0, rx, ry, turn, large, sweep, x, y) {
    rx = Math.abs(rx); ry = Math.abs(ry);
    if (!rx || !ry || (x0 === x && y0 === y)) return [[x0, y0, x, y, x, y]];
    const cos = Math.cos(turn * Math.PI / 180), sin = Math.sin(turn * Math.PI / 180);
    const hx = (x0 - x) / 2, hy = (y0 - y) / 2, px = cos * hx + sin * hy, py = -sin * hx + cos * hy;
    const grow = Math.sqrt(Math.max(1, (px / rx) ** 2 + (py / ry) ** 2));
    rx *= grow; ry *= grow;
    const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, (rx * rx * ry * ry - rx * rx * py * py - ry * ry * px * px) / (rx * rx * py * py + ry * ry * px * px)));
    const mx = k * rx * py / ry, my = -k * ry * px / rx;
    const cx = cos * mx - sin * my + (x0 + x) / 2, cy = sin * mx + cos * my + (y0 + y) / 2;
    const from = Math.atan2((py - my) / ry, (px - mx) / rx);
    let sweepBy = Math.atan2((-py - my) / ry, (-px - mx) / rx) - from;
    if (sweep && sweepBy < 0) sweepBy += Math.PI * 2;
    if (!sweep && sweepBy > 0) sweepBy -= Math.PI * 2;
    const n = Math.max(1, Math.ceil(Math.abs(sweepBy) / (Math.PI / 2) - 1e-6)), step = sweepBy / n, reach = 4 / 3 * Math.tan(step / 4);
    const at = (u, v) => [cx + cos * rx * u - sin * ry * v, cy + sin * rx * u + cos * ry * v];
    return Array.from({ length: n }, (_, i) => {
        const a = from + step * i, b = a + step;
        return [
            ...at(Math.cos(a) - reach * Math.sin(a), Math.sin(a) + reach * Math.cos(a)),
            ...at(Math.cos(b) + reach * Math.sin(b), Math.sin(b) - reach * Math.cos(b)),
            ...at(Math.cos(b), Math.sin(b)),
        ];
    });
}

/** SVG path data as moves, lines, cubic curves and closes: [['M', x, y], ['L', x, y], ['C', ...], ['Z']]. */
export function pathSegments(d) {
    const out = [];
    let x = 0, y = 0, startX = 0, startY = 0, handle = null; // the last curve's handle, for S and T
    for (const [, letter, rest] of String(d).matchAll(/([MLHVCSQTAZ])([^MLHVCSQTAZ]*)/gi)) {
        const kind = letter.toUpperCase(), relative = letter !== kind;
        // An arc's two flags can run into the number after them
        const numbers = kind === 'A'
            ? [...rest.matchAll(/([-+.\de]+)[\s,]+([-+.\de]+)[\s,]+([-+.\de]+)[\s,]+([01])[\s,]*([01])[\s,]*([-+]?[\d.]+(?:e[-+]?\d+)?)[\s,]*([-+]?[\d.]+(?:e[-+]?\d+)?)/gi)].flatMap((m) => m.slice(1).map(Number))
            : (rest.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) || []).map(Number);
        if (kind === 'Z') { out.push(['Z']); x = startX; y = startY; handle = null; continue; }
        const each = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7 }[kind];
        for (let i = 0; i + each <= numbers.length; i += each) {
            const n = numbers.slice(i, i + each);
            if (relative && kind === 'H') n[0] += x;
            else if (relative && kind === 'V') n[0] += y;
            else if (relative && kind === 'A') { n[5] += x; n[6] += y; }
            else if (relative) n.forEach((_, j) => { n[j] += j % 2 ? y : x; });
            const before = handle, x0 = x, y0 = y;
            handle = null;
            if (kind === 'H') x = n[0];
            else if (kind === 'V') y = n[0];
            else [x, y] = n.slice(-2);
            if (kind === 'M') {
                // More points after a move are lines
                out.push([i ? 'L' : 'M', x, y]);
                if (!i) { startX = x; startY = y; }
            } else if (kind === 'L' || kind === 'H' || kind === 'V') {
                out.push(['L', x, y]);
            } else if (kind === 'A') {
                for (const curve of arcCurves(x0, y0, ...n)) out.push(['C', ...curve]);
            } else if (kind === 'C' || kind === 'S') {
                const first = kind === 'C' ? n.slice(0, 2) : before?.kind === 'C' ? [2 * x0 - before.x, 2 * y0 - before.y] : [x0, y0];
                const second = n.slice(-4, -2);
                out.push(['C', ...first, ...second, x, y]);
                handle = { kind: 'C', x: second[0], y: second[1] };
            } else {
                const [qx, qy] = kind === 'Q' ? n : before?.kind === 'Q' ? [2 * x0 - before.x, 2 * y0 - before.y] : [x0, y0];
                out.push(['C', x0 + (qx - x0) * 2 / 3, y0 + (qy - y0) * 2 / 3, x + (qx - x) * 2 / 3, y + (qy - y) * 2 / 3, x, y]);
                handle = { kind: 'Q', x: qx, y: qy };
            }
        }
    }
    return out;
}

/** Path data for any SVG shape, or null for something that isn't one. */
function outlineOf(el) {
    const n = (name) => parseFloat(el.getAttribute(name)) || 0;
    const round = (cx, cy, rx, ry) => (rx > 0 && ry > 0 ? `M${cx - rx} ${cy}A${rx} ${ry} 0 0 1 ${cx + rx} ${cy}A${rx} ${ry} 0 0 1 ${cx - rx} ${cy}Z` : null);
    switch (el.localName) {
        case 'path': return el.getAttribute('d');
        case 'line': return `M${n('x1')} ${n('y1')}L${n('x2')} ${n('y2')}`;
        case 'polyline': case 'polygon': return `M${el.getAttribute('points') || ''}${el.localName === 'polygon' ? 'Z' : ''}`;
        case 'circle': return round(n('cx'), n('cy'), n('r'), n('r'));
        case 'ellipse': return round(n('cx'), n('cy'), n('rx'), n('ry'));
        case 'rect': {
            const x = n('x'), y = n('y'), w = n('width'), h = n('height');
            if (!(w > 0 && h > 0)) return null;
            const rx = Math.min(n('rx') || n('ry'), w / 2), ry = Math.min(n('ry') || n('rx'), h / 2);
            if (!rx || !ry) return `M${x} ${y}h${w}v${h}h${-w}Z`;
            const corner = (dx, dy) => `a${rx} ${ry} 0 0 1 ${dx} ${dy}`;
            return `M${x + rx} ${y}h${w - 2 * rx}${corner(rx, ry)}v${h - 2 * ry}${corner(-rx, ry)}h${2 * rx - w}${corner(-rx, -ry)}v${2 * ry - h}${corner(rx, -ry)}Z`;
        }
        default: return null;
    }
}

/** Any CSS color as [r, g, b] from 0 to 1 on white paper, or null if it doesn't show. */
let ink;
function paperColor(color, opacity) {
    if (!color || color === 'none' || color.startsWith('url(')) return null;
    ink ||= Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
    ink.clearRect(0, 0, 1, 1);
    ink.fillStyle = '#000';
    ink.fillStyle = color;
    ink.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ink.getImageData(0, 0, 1, 1).data, shown = a / 255 * opacity;
    return shown < 0.02 ? null : [r, g, b].map((v) => 1 - (1 - v / 255) * shown);
}

const PASSED_DOWN = ['fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-dasharray', 'fill-opacity', 'stroke-opacity', 'font-size', 'text-anchor'];

/**
 * What a drawn SVG group shows, bottom first, with every transform worked in.
 * It has to be in the page to be measured. Pictures are left out.
 * @returns {Array<{ path?: Array, text?: string, x?: number, y?: number, ... }>}
 */
export function shapesOf(group) {
    const out = [], home = group.getScreenCTM().inverse();
    const walk = (el, from, opacity) => {
        const said = (name) => el.style?.getPropertyValue(name) || el.getAttribute(name);
        if (said('display') === 'none' || said('visibility') === 'hidden') return;
        const style = { ...from };
        for (const name of PASSED_DOWN) { const value = said(name); if (value && value !== 'inherit') style[name] = value; }
        const own = parseFloat(said('opacity')), shown = opacity * (Number.isNaN(own) ? 1 : own);
        const isText = el.localName === 'text', d = isText ? null : outlineOf(el);
        if (!isText && !d) { for (const child of el.children) walk(child, style, shown); return; }

        const m = home.multiply(el.getScreenCTM()), at = (x, y) => [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f];
        const size = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c));
        const share = (name) => { const v = parseFloat(style[name]); return shown * (Number.isNaN(v) ? 1 : v); };
        const fill = el.localName === 'line' ? null : paperColor(style.fill || '#000', share('fill-opacity'));
        if (isText) {
            const text = el.textContent.trim();
            if (!text || !fill) return;
            const [x, y] = at(parseFloat(el.getAttribute('x')) || 0, parseFloat(el.getAttribute('y')) || 0);
            out.push({ text, x, y, size: (parseFloat(style['font-size']) || 16) * size, angle: Math.atan2(m.b, m.a), anchor: style['text-anchor'] || 'start', middle: ['middle', 'central'].includes(said('dominant-baseline')), color: fill });
            return;
        }
        const width = style['stroke-width'] === undefined ? 1 : parseFloat(style['stroke-width']) || 0;
        const stroke = width > 0 ? paperColor(style.stroke, share('stroke-opacity')) : null;
        if (!fill && !stroke) return;
        const path = pathSegments(d).map(([kind, ...n]) => [kind, ...Array.from({ length: n.length / 2 }, (_, i) => at(n[i * 2], n[i * 2 + 1])).flat()]);
        const dash = (style['stroke-dasharray'] || '').split(/[\s,]+/).map(parseFloat).filter((v) => v > 0).map((v) => v * size);
        out.push({ path, fill, stroke, width: width * size, round: style['stroke-linecap'] === 'round', dash, evenOdd: said('fill-rule') === 'evenodd' });
    };
    walk(group, {}, 1);
    return out;
}

// ── Text ──────────────────────────────────────────────────────────────────

/** Helvetica's letter widths, from space to ~, in thousandths of the size. */
const WIDTHS = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
/** Typed on a phone or pasted, and in the PDF's own letters under another number. */
const ALSO = { '€': 0x80, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97 };

const letterCode = (c) => { const code = c.codePointAt(0); return ALSO[c] || ((code >= 32 && code < 127) || (code >= 160 && code < 256) ? code : 0); };
const plain = (text) => [...text].every(letterCode);
export function textWidth(text, size, bold = false) {
    const units = [...text].reduce((sum, c) => sum + (WIDTHS[c.normalize('NFD').charCodeAt(0) - 32] || 556), 0);
    return units / 1000 * size * (bold ? 1.07 : 1);
}
const pdfText = (text) => `<${[...text].map((c) => letterCode(c).toString(16).padStart(2, '0')).join('')}>`;
const pdfTitle = (text) => `<FEFF${Array.from(text, (c) => Array.from({ length: c.length }, (_, i) => c.charCodeAt(i).toString(16).padStart(4, '0')).join('')).join('')}>`;

/** Words the PDF's own letters can't spell (日本語, emoji), drawn as a stencil at print sharpness. */
export function rasterText(text, size, bold) {
    const sharp = 600 / 72, font = `${bold ? 'bold ' : ''}${size * sharp}px Arial, sans-serif`;
    const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d');
    ctx.font = font;
    const width = canvas.width = Math.max(1, Math.ceil(ctx.measureText(text).width)), height = canvas.height = Math.ceil(size * sharp * 1.4);
    ctx.font = font;
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 0, height / 2);
    const { data } = ctx.getImageData(0, 0, width, height), row = Math.ceil(width / 8), bits = new Uint8Array(row * height).fill(255);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 3] > 127) bits[y * row + (x >> 3)] &= ~(128 >> (x & 7));
    return { bits, width, height, wide: width / sharp, tall: height / sharp };
}

// ── Pages ─────────────────────────────────────────────────────────────────

export const INK = [0.13, 0.12, 0.1], SOFT = [0.4, 0.38, 0.35];
const num = (v) => String(Number(v.toFixed(3)));

/** Collects one page's drawing, in points from the top left. */
function pageInk(height, stencils, stencil) {
    const ops = [], patches = []; // clear paper behind words: over the furniture, never over the building
    const color = (c, op) => `${c.map(num).join(' ')} ${op}`;
    const xy = (x, y) => `${num(x)} ${num(height - y)}`;
    let into = ops;
    const ink = {
        ops, patches,
        pictures: new Set(),
        taken: [], // [left, top, right, bottom] of what a door's number has to keep off
        patch(corners) {
            into = patches;
            ink.path([...corners.map(([x, y], i) => [i ? 'L' : 'M', x, y]), ['Z']], { fill: [1, 1, 1] });
            into = ops;
        },
        path(segments, { fill, stroke, width = 0.5, dash = [], round = false, evenOdd = false }) {
            into.push(`q ${fill ? color(fill, 'rg ') : ''}${stroke ? `${color(stroke, 'RG')} ${num(width)} w ${round ? 1 : 0} J 1 j ${dash.length ? `[${dash.map(num).join(' ')}] 0 d ` : ''}` : ''}`);
            for (const [kind, ...n] of segments) {
                if (kind === 'Z') { into.push('h'); continue; }
                const points = [];
                for (let i = 0; i < n.length; i += 2) points.push(xy(n[i], n[i + 1]));
                into.push(`${points.join(' ')} ${{ M: 'm', L: 'l', C: 'c' }[kind]}`);
            }
            const star = evenOdd ? '*' : '';
            into.push(`${fill && stroke ? `B${star}` : fill ? `f${star}` : 'S'} Q`);
        },
        /** A picture from the book's addPicture(), filling this box: what doesn't fit its shape is cut off evenly. */
        picture({ at, width: wide, height: tall }, x, y, w, h) {
            const k = Math.max(w / wide, h / tall), [across, down] = [wide * k, tall * k];
            ink.pictures.add(at);
            into.push(`q ${xy(x, y + h)} ${num(w)} ${num(h)} re W n ${num(across)} 0 0 ${num(down)} ${xy(x - (across - w) / 2, y + (down + h) / 2)} cm /P${at} Do Q`);
        },
        line: (x1, y1, x2, y2, stroke = SOFT, width = 0.5) => ink.path([['M', x1, y1], ['L', x2, y2]], { stroke, width }),
        width: (text, size, bold) => (plain(text) ? textWidth(text, size, bold) : stencil(text, size, bold).wide),
        /** `x, y` is the text's middle line; `angle` is clockwise on the page. */
        text(text, x, y, { size = 8, bold = false, anchor = 'start', angle = 0, fill = INK, paper = false } = {}) {
            const wide = ink.width(text, size, bold), cos = Math.cos(angle), sin = Math.sin(angle);
            const left = anchor === 'middle' ? -wide / 2 : anchor === 'end' ? -wide : 0;
            const at = (u, v) => [x + cos * u - sin * v, y + sin * u + cos * v];
            const corners = [[left, -size / 2], [left + wide, -size / 2], [left + wide, size / 2], [left, size / 2]].map(([u, v]) => at(u, v));
            ink.taken.push([0, 1].map((i) => Math.min(...corners.map((c) => c[i]))).concat([0, 1].map((i) => Math.max(...corners.map((c) => c[i])))));
            if (paper) ink.patch([[left - 1.5, -size * 0.55], [left + wide + 1.5, -size * 0.55], [left + wide + 1.5, size * 0.55], [left - 1.5, size * 0.55]].map(([u, v]) => at(u, v)));
            if (plain(text)) {
                ops.push(`BT ${color(fill, 'rg')} /${bold ? 'F2' : 'F1'} ${num(size)} Tf ${num(cos)} ${num(-sin)} ${num(sin)} ${num(cos)} ${xy(...at(left, size * 0.36))} Tm ${pdfText(text)} Tj ET`);
                return;
            }
            const { wide: w, tall, ...picture } = stencil(text, size, bold);
            stencils.push(picture);
            ops.push(`q ${color(fill, 'rg')} ${num(cos * w)} ${num(-sin * w)} ${num(sin * tall)} ${num(cos * tall)} ${xy(...at(left, tall / 2))} cm /T${stencils.length} Do Q`);
        },
    };
    return ink;
}

/** A PDF being put together, page by page. */
export function pdfBook(title, stencil = rasterText) {
    const objects = [], kids = [], add = (object) => objects.push(object);
    add(''); add(''); // the catalog and the list of pages, once they're known
    add(`<< /Title ${pdfTitle(title)} /Producer (DecorAIt) >>`);
    for (const font of ['Helvetica', 'Helvetica-Bold']) add(`<< /Type /Font /Subtype /Type1 /BaseFont /${font} /Encoding /WinAnsiEncoding >>`);
    return {
        /** A JPEG for ink.picture(), stored once however many pages it's on. */
        addPicture: ({ jpeg, width, height }) => ({ width, height, at: add({ head: `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>`, bytes: jpeg }) }),
        /** `fill` draws on the page, and returns what goes under it, if anything. */
        addPage(width, height, fill) {
            const stencils = [], ink = pageInk(height, stencils, stencil), under = fill(ink) || [];
            const masks = stencils.map((s) => add({ head: `<< /Type /XObject /Subtype /Image /ImageMask true /BitsPerComponent 1 /Width ${s.width} /Height ${s.height} /Length ${s.bits.length} >>`, bytes: s.bits }));
            const content = [...under, ...ink.patches, ...ink.ops].join('\n');
            const at = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
            const named = [...masks.map((n, j) => `/T${j + 1} ${n} 0 R`), ...[...ink.pictures].map((n) => `/P${n} ${n} 0 R`)];
            kids.push(add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Contents ${at} 0 R /Resources << /Font << /F1 4 0 R /F2 5 0 R >>${named.length ? ` /XObject << ${named.join(' ')} >>` : ''} >> >>`));
        },
        /** @param {string} [more] for the catalog */
        file(more = '') {
            objects[0] = `<< /Type /Catalog /Pages 2 0 R${more} >>`;
            objects[1] = `<< /Type /Pages /Kids [${kids.map((n) => `${n} 0 R`).join(' ')}] /Count ${kids.length} >>`;
            return pdfFile(objects, 3);
        },
    };
}

/** A room's corners without the points along its straight sides. */
function turns(points) {
    return points.filter((p, i) => {
        const a = points.at(i - 1), b = points[(i + 1) % points.length];
        return Math.abs((p.x - a.x) * (b.y - p.y) - (p.y - a.y) * (b.x - p.x)) > 0.01 * Math.hypot(p.x - a.x, p.y - a.y) * Math.hypot(b.x - p.x, b.y - p.y);
    });
}

/** A square-cornered room's two sides in pixels, the one across the page first; null for any other shape. */
export function roomSides(points) {
    const c = turns(points);
    if (c.length !== 4) return null;
    const side = c.map((p, i) => ({ x: c[(i + 1) % 4].x - p.x, y: c[(i + 1) % 4].y - p.y }));
    const long = side.map((s) => Math.hypot(s.x, s.y));
    if (side.some((s, i) => Math.abs(s.x * side[(i + 1) % 4].x + s.y * side[(i + 1) % 4].y) > 0.01 * long[i] * long[(i + 1) % 4])) return null;
    return Math.abs(side[0].x) >= Math.abs(side[0].y) ? [long[0], long[1]] : [long[1], long[0]];
}

/** Wall lengths: every outside wall on a line beside it, and inside walls no room's size already gives. */
function drawLengths(ink, { walls, rooms }, { spot, k, perFoot, unit, sizes }) {
    const solids = findSolids(walls, perFoot * perFoot * 2), indoors = [...rooms, ...solids], outer = new Set(outerWalls(walls, indoors));
    const squares = rooms.filter((r) => roomSides(r.points));
    for (const wall of walls) {
        const line = alongWall(wall), { long } = line;
        if (long < perFoot / 4) continue;
        const text = formatLength(long / perFoot, unit), middle = line.at(0.5), { dx, dy } = middle;
        let nx = -dy, ny = dx;
        // From where the wall is: a door or window makes a curve flat there
        const points = wallPoints(wall), half = Math.floor(points.length / 2), beside = { x: (points[half - 1].x + points[half].x) / 2, y: (points[half - 1].y + points[half].y) / 2 };
        const roomOn = (side, list) => list.some((r) => pointInPolygon(beside.x + nx * 4 * side, beside.y + ny * 4 * side, r.points));
        let angle = Math.atan2(dy, dx);
        if (angle > Math.PI / 2 - 0.01 || angle <= -Math.PI / 2 - 0.01) angle += angle > 0 ? -Math.PI : Math.PI;
        const [x, y] = spot(middle.x, middle.y);

        if (!outer.has(wall)) {
            if (roomOn(1, squares) || roomOn(-1, squares)) continue;
            // On the upper side of the line, or its left
            if (ny > 0.01 || (Math.abs(ny) <= 0.01 && nx > 0)) { nx = -nx; ny = -ny; }
            if (roomOn(1, solids)) { nx = -nx; ny = -ny; }
            const off = (wall.thickness || 0) / 2 * k + 6;
            ink.text(text, x + nx * off, y + ny * off, { size: 6.5, anchor: 'middle', angle, fill: SOFT, paper: true });
            continue;
        }
        if (roomOn(1, indoors)) { nx = -nx; ny = -ny; }
        // Clear of any door that opens outward
        const swings = (wall.openings || []).filter((o) => o.type === 'door').map((o) => {
            const out = -doorShape(o, o.width, 0, perFoot).out * (o.swingInvert ? -1 : 1);
            return out * (-dy * nx + dx * ny);
        });
        const off = Math.max(sizes ? 22 : 18, Math.max(0, ...swings) * k + 8);
        // The line runs beside the wall, bending with it
        const side = -dy * nx + dx * ny, n = Math.ceil(long * k / 4), marked = Array.from({ length: n + 1 }, (_, i) => {
            const on = line.at(i / n), [px, py] = spot(on.x, on.y);
            return { on, x: px - on.dy * side * off, y: py + on.dx * side * off };
        });
        // Inside a bend tighter than that there's no space for one, only for the length
        const fits = marked.every((p, i) => !i || (p.x - marked[i - 1].x) * p.on.dx + (p.y - marked[i - 1].y) * p.on.dy > 0);
        if (fits) {
            const [first, last] = [marked[0], marked[n]];
            if (wall.control) ink.path(marked.map((p, i) => [i ? 'L' : 'M', p.x, p.y]), { stroke: SOFT, width: 0.5 });
            else ink.line(first.x, first.y, last.x, last.y);
            for (const { x: px, y: py } of marked) ink.taken.push([px - 0.5, py - 0.5, px + 0.5, py + 0.5]);
            for (const { on, x: px, y: py } of [first, last]) {
                const ox = -on.dy * side, oy = on.dx * side, tx = on.dx * 2.2 + ox * 2.2, ty = on.dy * 2.2 + oy * 2.2;
                ink.line(px - ox * (off - 6), py - oy * (off - 6), px + ox * 3, py + oy * 3, SOFT, 0.35);
                ink.line(px - tx, py - ty, px + tx, py + ty, INK, 0.8);
            }
        }
        let size = 7.5;
        while (size > 5 && ink.width(text, size) > long * k - 3) size -= 0.5;
        let out = fits ? off + 6 : (wall.thickness || 0) / 2 * k + 7;
        // Inside a bend, the line or the wall comes around the ends of the text: further out, until it's clear of them
        const wide = ink.width(text, size) / 2 + 1.5, bend = fits ? marked : marked.map(({ on }) => { const [px, py] = spot(on.x, on.y); return { x: px, y: py }; }), space = size / 2 + (fits ? 1 : (wall.thickness || 0) / 2 * k + 1);
        const touches = () => bend.some((p) => { const px = p.x - x - nx * out, py = p.y - y - ny * out; return Math.abs(px * dx + py * dy) < wide && Math.abs(px * nx + py * ny) < space; });
        if (wall.control) for (const most = out + 40; out < most && touches();) out += 1;
        ink.text(text, x + nx * out, y + ny * out, { size, anchor: 'middle', angle });
    }

    // The whole building, unless one wall already says it
    const whole = buildingSize(walls, indoors);
    if (!whole) return;
    const { left, right, top, bottom } = whole;
    const [l, t] = spot(left, top), [r, b] = spot(right, bottom);
    const lowest = Math.max(b, spot(0, ink.reach.y1)[1]) + 34, leftmost = Math.min(l, spot(ink.reach.x0, 0)[0]) - 34;
    const cross = (x, y) => ink.line(x - 2.2, y + 2.2, x + 2.2, y - 2.2, INK, 0.8);
    if (whole.across) {
        ink.line(l, lowest, r, lowest); cross(l, lowest); cross(r, lowest);
        ink.text(formatLength((right - left) / perFoot, unit), (l + r) / 2, lowest + 6, { size: 7.5, bold: true, anchor: 'middle' });
    }
    if (whole.down) {
        ink.line(leftmost, t, leftmost, b); cross(leftmost, t); cross(leftmost, b);
        ink.text(formatLength((bottom - top) / perFoot, unit), leftmost - 6, (t + b) / 2, { size: 7.5, bold: true, anchor: 'middle', angle: -Math.PI / 2 });
    }
}

/** Each room's name, size and area in the middle of it. */
export function drawRooms(ink, { rooms, labels, walls = [], things = [], doors = [] }, { spot, k, perFoot, unit }) {
    // One that names its room is there already
    const said = labels.filter((l) => !rooms.some((r) => r.name === l.text && pointInPolygon(l.x, l.y, r.points)));
    // What's drawn already, and will be, as boxes on the plan
    const [x0, y0] = spot(0, 0), drawn = ink.taken.map(([l, t, r, b]) => ({ left: (l - x0) / k, right: (r - x0) / k, top: (t - y0) / k, bottom: (b - y0) / k }));
    const written = said.map((l) => { const w = ink.width(String(l.text || ''), 8) / 2 / k, h = 5 / k; return { left: l.x - w, right: l.x + w, top: l.y - h, bottom: l.y + h }; });
    const plan = { rooms, edges: wallEdges(walls), things: [...things, ...doors, ...drawn, ...written], doors };
    for (const room of rooms) {
        const sides = roomSides(room.points);
        const lines = [
            room.name && [room.name, 9, true],
            sides && [sides.map((s) => formatLength(s / perFoot, unit)).join(' × '), 7.5, false],
            [formatArea(room.areaPx / (perFoot * perFoot), unit), 7.5, false],
        ].filter(Boolean);
        const span = (axis) => (Math.max(...room.points.map((p) => p[axis])) - Math.min(...room.points.map((p) => p[axis]))) * k;
        const largest = Math.max(0.55, Math.min(1, span('x') * 0.88 / Math.max(...lines.map(([text, size, bold]) => ink.width(text, size, bold))), span('y') * 0.7 / (lines.length * 10)));
        const long = Math.max(...lines.map(([text, size, bold]) => ink.width(text, size, bold))) / 2 + 3, high = lines.length * 5 + 1.5;
        const at = (fit) => ({ fit, ...roomTextSpot(room, plan, long * 2 * fit / k, high * 2 * fit / k) });
        // Clear of furniture and doors, a little smaller if that's what it takes
        const full = at(largest), smaller = full.clear ? null : at(Math.max(0.55, largest * 0.8));
        const { fit, x: px, y: py } = smaller?.clear ? smaller : full, [x, y] = spot(px, py);
        // One clear patch behind all of it, over any furniture
        const w = long * fit, h = high * fit;
        ink.patch([[x - w, y - h], [x + w, y - h], [x + w, y + h], [x - w, y + h]]);
        lines.forEach(([text, size, bold], i) => ink.text(text, x, y + (i - (lines.length - 1) / 2) * 10 * fit, { size: size * fit, bold, anchor: 'middle', fill: bold ? INK : SOFT }));
    }
    for (const label of said) ink.text(String(label.text || ''), ...spot(label.x, label.y), { size: 8, paper: true });
}

// ── Doors and windows ─────────────────────────────────────────────────────

const LETTERS = { door: 'D', opening: 'O', window: 'W', garage: 'G' };

/**
 * Every door and window of the floors, numbered through the building as they're read: across, then down.
 * `u` is the way along it, and `out` is the side [-1, 1] its leaf is on, where the other side is `u` turned a
 * quarter clockwise on the page; 0 if it has none. `height` and `sill` are in feet, and `usual` says which weren't set.
 */
export function numbered(floors, perFoot) {
    const next = {};
    return floors.map(({ name, walls, freeOpenings = [], ceiling }) => {
        const found = [
            ...walls.flatMap((w) => (w.openings || []).map((o) => { const { a, b, width } = openingOn(w, o); return { o, start: a, end: b, at: 0.5, width, deep: (w.thickness || 0) / 2 }; })),
            ...freeOpenings.map((o) => ({ o, start: o.start, end: o.end, at: 0.5, width: Math.hypot(o.end.x - o.start.x, o.end.y - o.start.y), deep: (o.thickness || 0) / 2 })),
        ].map(({ o, start, end, at, width, deep }) => {
            const long = Math.hypot(end.x - start.x, end.y - start.y) || 1, door = o.type === 'door', kind = door && doorKind(o), reach = door ? doorShape(o, width, 0, perFoot).out : 0;
            return {
                letter: LETTERS[kind === 'open' ? 'opening' : o.type] || LETTERS.window, what: door ? DOOR_KINDS[kind].name : o.type === 'garage' ? 'Garage door' : 'Window', floor: name,
                x: start.x + (end.x - start.x) * at, y: start.y + (end.y - start.y) * at, u: { x: (end.x - start.x) / long, y: (end.y - start.y) / long },
                ...openingHeights({ type: o.type, height: o.height && o.height / perFoot, sill: o.sill == null ? undefined : o.sill / perFoot }, ceiling),
                usual: { height: o.height == null, sill: o.sill == null }, hung: o.type === 'window',
                width, deep, reach, out: reach ? (o.swingInvert ? 1 : -1) : 0,
            };
        });
        const row = (o) => Math.round(o.y / (perFoot * 2)); // ones about level with each other are in a row
        return found.sort((p, q) => row(p) - row(q) || p.x - q.x).map((o) => ({ ...o, mark: `${o.letter}${next[o.letter] = (next[o.letter] || 0) + 1}` }));
    });
}

/** Each door's and window's number beside it: off its swing, and outside the building if it can be. */
function drawMarks(ink, marks, { rooms }, { spot, k }) {
    const size = 6, tall = 8.5;
    for (const { mark, x, y, u, width, deep, reach, out } of marks) {
        const wide = Math.max(tall, ink.width(mark, size, true) + 6), n = { x: -u.y, y: u.x }, [px, py] = spot(x, y);
        const indoors = (side) => { const d = side * (deep + 8 / k); return rooms.some((r) => pointInPolygon(x + n.x * d, y + n.y * d, r.points)); };
        const better = -out || (indoors(1) && !indoors(-1) ? -1 : 1);
        const half = Math.abs(n.x) * wide / 2 + Math.abs(n.y) * tall / 2; // how deep it is, going away from the wall
        const near = deep * k + 1.5 + half, slide = Math.min(width * k / 2, 14);
        const places = [[better, near, 0], [better, near, -slide], [better, near, slide], [-better, near, 0], [-better, near, -slide], [-better, near, slide], [-better, reach * k + 1.5 + half, 0], [better, near + 11, 0]]
            .map(([side, off, along]) => [px + n.x * side * off + u.x * along, py + n.y * side * off + u.y * along]);
        const clear = ([cx, cy]) => !ink.taken.some(([l, t, r, b]) => cx + wide / 2 > l && cx - wide / 2 < r && cy + tall / 2 > t && cy - tall / 2 < b);
        const [cx, cy] = places.find(clear) || places[0], l = cx - wide / 2, r = tall / 2;
        ink.path(pathSegments(`M${l + r} ${cy - r}H${l + wide - r}A${r} ${r} 0 0 1 ${l + wide - r} ${cy + r}H${l + r}A${r} ${r} 0 0 1 ${l + r} ${cy - r}Z`), { fill: [1, 1, 1], stroke: INK, width: 0.5 });
        ink.text(mark, cx, cy, { size, bold: true, anchor: 'middle' });
        ink.taken.push([l, cy - r, l + wide, cy + r]);
    }
}

const ROW = 15;
const TABLE = 330, GAP = 28;
/** How the table goes on pages this size: this many side by side, with this many rows. */
const tablesOn = (width) => Math.max(1, Math.floor((width - MARGIN * 2 + GAP) / (TABLE + GAP)));
const rowsOn = (height) => Math.floor((height - MARGIN * 2 - TITLE_BLOCK - 46) / ROW);

/** One page of the table of doors and windows. */
function drawSizes(ink, marks, { width, height, perFoot, unit, floors }) {
    ink.text('Doors and windows', MARGIN, MARGIN + 8, { size: 13, bold: true });
    const rows = rowsOn(height), wide = TABLE, top = MARGIN + 34, said = (o, key) => `${formatLength(o[key], unit)}${o.usual[key] ? ' *' : ''}`;
    for (let c = 0; c * rows < marks.length; c++) {
        const left = MARGIN + c * (wide + GAP), at = [0, 30, 104, 152, 204, 264].map((x) => left + x);
        ['No.', 'Type', 'Width', 'Height', 'Off floor', ...(floors > 1 ? ['Floor'] : [])].forEach((head, i) => ink.text(head, at[i], top, { size: 8, bold: true }));
        ink.line(left, top + 7, left + wide, top + 7, INK, 0.8);
        marks.slice(c * rows, (c + 1) * rows).forEach((o, i) => {
            const y = top + 16 + i * ROW;
            [o.mark, o.what, formatLength(o.width / perFoot, unit), said(o, 'height'), o.hung ? said(o, 'sill') : '–', ...(floors > 1 ? [shortened(ink, o.floor, 8.5, false, left + wide - at[5])] : [])].forEach((text, j) => ink.text(text, at[j], y, { size: 8.5, bold: !j }));
            ink.line(left, y + ROW / 2, left + wide, y + ROW / 2, SOFT, 0.25);
        });
    }
}

/** Text cut to fit. */
export function shortened(ink, text, size, bold, room) {
    if (ink.width(text, size, bold) <= room) return text;
    let letters = [...text];
    while (letters.length && ink.width(`${letters.join('')}…`, size, bold) > room) letters = letters.slice(0, -1);
    return `${letters.join('').trimEnd()}…`;
}

/** The strip along the bottom: whose plan, which floor, the scale and how to print it. */
function drawTitle(ink, { title, floor, date, page, pages, width, height, ratio, note, unit }) {
    const top = height - MARGIN - TITLE_BLOCK + 12, right = width - MARGIN, middle = MARGIN + (width - MARGIN * 2) * 0.42;
    ink.line(MARGIN, top, right, top, INK, 1);
    ink.text(shortened(ink, title, 13, true, middle - MARGIN - 14), MARGIN, top + 15, { size: 13, bold: true });
    if (floor) ink.text(shortened(ink, floor, 9, false, middle - MARGIN - 14), MARGIN, top + 31, { size: 9 });
    ink.text(date, right, top + 15, { size: 8, anchor: 'end', fill: SOFT });
    if (pages > 1) ink.text(`Page ${page} of ${pages}`, right, top + 31, { size: 8, anchor: 'end', fill: SOFT });
    if (!ratio) { ink.text(note, MARGIN, top + 50, { size: 6.5, fill: SOFT }); return; }

    ink.text(`Scale ${note}`, middle, top + 15, { size: 10, bold: true });
    const perUnit = FOOT_PT / ratio / (unit === 'm' ? 0.3048 : 1);
    const long = [1, 2, 4, 10, 20, 40, 100, 200, 400, 1000, 2000].filter((n) => n * perUnit <= 130).pop() || 1, step = long * perUnit / 4;
    for (let i = 0; i < 4; i++) ink.path([['M', middle + i * step, top + 26], ['L', middle + (i + 1) * step, top + 26], ['L', middle + (i + 1) * step, top + 30], ['L', middle + i * step, top + 30], ['Z']], { fill: i % 2 ? [1, 1, 1] : INK, stroke: INK, width: 0.5 });
    for (const at of [0, 2, 4]) ink.text(at === 4 ? `${long} ${unit === 'm' ? 'm' : 'ft'}` : String(long * at / 4), middle + at * step, top + 36.5, { size: 6.5, anchor: 'middle' });

    ink.text('Print at actual size (100%) to keep the scale. Sizes are to the middle of the walls; check them on site before building.', MARGIN, top + 50, { size: 6.5, fill: SOFT });
}

/** A floor's shapes: the building on the page, and its furniture as what to put under that. */
export function drawShapes(ink, shapes, { spot, k }) {
    const draw = (s) => {
        if (s.path) {
            const path = s.path.map(([kind, ...n]) => [kind, ...n.flatMap((v, j) => (j % 2 ? [] : spot(v, n[j + 1])))]);
            // Fine lines still have to print, and dashes to show as dashes
            const dash = s.dash?.length ? s.dash.map((v) => v * Math.max(k, 2.4 / s.dash[0])) : [];
            ink.path(path, { ...s, width: Math.min(s.fine ? 0.6 : Infinity, Math.max(0.35, s.width * k)), dash });
        } else {
            const size = Math.max(4, s.size * k);
            const [x, y] = spot(s.x, s.y);
            ink.text(s.text, x + (s.middle ? 0 : Math.sin(s.angle) * size * 0.36), y - (s.middle ? 0 : Math.cos(s.angle) * size * 0.36), { size, anchor: s.anchor, angle: s.angle, fill: s.color });
        }
    };
    shapes.filter((s) => s.fine).forEach(draw);
    const furniture = ink.ops.splice(0);
    shapes.filter((s) => !s.fine).forEach(draw);
    return furniture;
}

/** How far a floor's shapes reach, in pixels. */
export function reachOf(floors) {
    const reach = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    const take = (x, y, r = 0) => {
        reach.x0 = Math.min(reach.x0, x - r); reach.y0 = Math.min(reach.y0, y - r);
        reach.x1 = Math.max(reach.x1, x + r); reach.y1 = Math.max(reach.y1, y + r);
    };
    for (const { shapes, labels } of floors) {
        for (const s of shapes) {
            if (!s.path) { take(s.x, s.y); continue; }
            for (const [, ...n] of s.path) for (let i = 0; i < n.length; i += 2) take(n[i], n[i + 1], s.stroke ? s.width / 2 : 0);
        }
        for (const l of labels) take(l.x, l.y);
    }
    return reach;
}

/**
 * @param {object} plan
 * @param {string} plan.title
 * @param {Array<{ name: string, shapes: Array, walls: Array, rooms: Array<{ name: string, points: Array, areaPx: number }>, labels: Array, freeOpenings?: Array }>} plan.floors
 *   lowest first; a floor with nothing drawn on it gets no page. A shape marked `fine` never prints heavier than a thin line
 * @param {number} plan.perFoot canvas pixels in a foot
 * @param {'ft'|'m'} plan.unit
 * @param {keyof typeof PAPERS} plan.paper
 * @param {string} plan.date
 * @param {boolean} [plan.sizes] number the doors and windows, and list their sizes on pages of their own
 * @param {typeof rasterText} [plan.stencil]
 * @returns {{ pdf: Uint8Array, note: string, ratio: number, pages: number } | null} null if there's nothing to draw
 */
export function planPdf({ title, floors, perFoot, unit, paper, date, sizes = false, stencil = rasterText }) {
    const drawn = floors.filter((f) => f.shapes.length || f.labels.length);
    if (!drawn.length) return null;
    const reach = reachOf(drawn);
    const wide = reach.x1 - reach.x0, tall = reach.y1 - reach.y0;
    const { width, height, ratio, note } = pickScale(wide / perFoot, tall / perFoot, unit, paper);
    const k = FOOT_PT / ratio / perFoot;
    const left = (width - wide * k) / 2, top = MARGIN + (height - MARGIN * 2 - TITLE_BLOCK - tall * k) / 2;
    const spot = (x, y) => [left + (x - reach.x0) * k, top + (y - reach.y0) * k];

    const book = pdfBook(title, stencil), addPage = (fill) => book.addPage(width, height, fill);
    const marks = sizes ? numbered(drawn, perFoot) : [], order = Object.values(LETTERS), each = rowsOn(height) * tablesOn(width);
    const listed = marks.flat().sort((p, q) => order.indexOf(p.letter) - order.indexOf(q.letter)); // and by number, as they come
    const lists = Array.from({ length: Math.ceil(listed.length / each) }, (_, i) => listed.slice(i * each, (i + 1) * each));
    const pages = drawn.length + lists.length;
    drawn.forEach((floor, i) => addPage((ink) => {
        const on = { spot, k, perFoot, unit, sizes: marks[i]?.length > 0 };
        ink.reach = reach;
        const furniture = drawShapes(ink, floor.shapes, on);
        drawLengths(ink, floor, on);
        drawRooms(ink, floor, on);
        if (sizes) drawMarks(ink, marks[i], floor, on);
        drawTitle(ink, { title, floor: floor.name, date, page: i + 1, pages, width, height, ratio, note, unit });
        return furniture;
    }));
    lists.forEach((list, i) => addPage((ink) => {
        drawSizes(ink, list, { width, height, perFoot, unit, floors: drawn.length });
        drawTitle(ink, { title, date, page: drawn.length + i + 1, pages, width, height, note: `Sizes are of the whole opening, as drawn. Measure on site before ordering.${listed.some((o) => o.usual.height || (o.hung && o.usual.sill)) ? ' * The usual height, as none was set on the plan.' : ''}` });
    }));

    // Asks the print window for actual size, not "fit to page"
    return { pdf: book.file(' /ViewerPreferences << /PrintScaling /None >>'), note, ratio, pages };
}
