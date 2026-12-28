/**
 * The home as a PDF to show someone: a cover, a page for each floor, a page for
 * each room that has a render, with its floor and wall color, and a list of
 * every room's. For measuring there's the plan to scale (planPdf.js).
 *
 * Only pictureOf() and floorSwatch() need a browser; the rest is tested in
 * test/unit/presentationPdf.test.mjs.
 */
import { INK, PAPERS, drawRooms, drawShapes, pdfBook, rasterText, reachOf, roomSides, shortened } from './planPdf.js';
import { formatArea, formatLength } from './planGeometry.js';
import { floorOf, floorPicture, paintOf } from './room3d/finishes.js';

const SOFT = [0.4, 0.38, 0.35], RULE = [0.82, 0.8, 0.77];
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
/** A floor's color, pale enough to read a room's name on. */
const pale = (hex) => rgb(hex).map((v) => 1 - (1 - v) * 0.35);
const count = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;

async function jpegOf(canvas, width, height) {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));
    if (!blob) throw new Error('The picture could not be read');
    return { jpeg: new Uint8Array(await blob.arrayBuffer()), width, height };
}

/** A render, ready for a page: { jpeg, width, height }. Rejects if it can't be loaded or read. */
export async function pictureOf(url) {
    const img = document.createElement('img');
    img.crossOrigin = 'anonymous';
    img.src = url;
    await img.decode();
    const k = Math.min(1, 2000 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(img.naturalWidth * k), height: Math.round(img.naturalHeight * k) });
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return jpegOf(canvas, canvas.width, canvas.height);
}

/** A square of a floor, ready for a page. */
export function floorSwatch(floor) {
    const canvas = Object.assign(document.createElement('canvas'), { width: 160, height: 160 }), ctx = canvas.getContext('2d');
    ctx.fillStyle = ctx.createPattern(floorPicture(floor, 48), 'repeat');
    ctx.fillRect(0, 0, 160, 160);
    return jpegOf(canvas, 160, 160);
}

/**
 * @param {object} home
 * @param {string} home.title
 * @param {string} [home.style] the home's style, by name
 * @param {Array<{ name: string, shapes: Array, labels: Array, rooms: Array<{ name: string, points: Array, areaPx: number, finish?: object, picture?: { jpeg: Uint8Array, width: number, height: number, style: string } }> }>} home.floors
 *   lowest first, as for planPdf
 * @param {Map<string, object>} [home.swatches] floorSwatch() by floor id; without one its color is shown
 * @param {string[]} [home.facts] for the cover, such as "2 bedrooms"
 * @param {number} home.perFoot
 * @param {'ft'|'m'} home.unit
 * @param {string} home.paper one of PAPERS
 * @param {string} home.date
 * @returns {{ pdf: Uint8Array, pages: number, pictures: number } | null} null if there's nothing to draw
 */
export function presentationPdf({ title, style = '', floors, swatches = new Map(), facts = [], perFoot, unit, paper, date, stencil = rasterText }) {
    const drawn = floors.filter((f) => f.shapes.length);
    if (!drawn.length) return null;
    const [height, width] = PAPERS[paper] || PAPERS.letter, u = Math.min(height / 612, width / 792); // text grows with the paper
    const M = 36 * u, right = width - M, across = width - M * 2;
    const book = pdfBook(title, stencil), reach = reachOf(drawn);
    const size = (r) => [roomSides(r.points)?.map((s) => formatLength(s / perFoot, unit)).join(' × '), formatArea(r.areaPx / (perFoot * perFoot), unit)].filter(Boolean).join(' · ');
    const rooms = drawn.flatMap((f) => f.rooms.map((r) => ({ ...r, floor: f.name })).sort((a, b) => b.areaPx - a.areaPx));
    const shown = rooms.filter((r) => r.picture).map((r) => ({ ...r, picture: { ...r.picture, ...book.addPicture(r.picture) } }));
    const patterns = new Map([...swatches].map(([id, picture]) => [id, book.addPicture(picture)]));
    const finished = rooms.some((r) => floorOf(r.finish) || paintOf(r.finish));
    const perList = Math.floor((height - M * 2 - 80 * u) / (22 * u)), lists = finished ? Math.ceil(rooms.length / perList) : 0;
    const pages = 1 + drawn.length + shown.length + lists;
    let page = 1;

    const swatch = (ink, x, y, side, floor, paint) => {
        const pattern = floor && patterns.get(floor.id), box = [['M', x, y], ['L', x + side, y], ['L', x + side, y + side], ['L', x, y + side], ['Z']];
        if (pattern) ink.picture(pattern, x, y, side, side);
        ink.path(box, { fill: pattern ? undefined : rgb((floor || paint).color), stroke: RULE });
    };
    const drawPlan = (ink, floor, { left, top, wide, tall }) => {
        const [w, h] = [reach.x1 - reach.x0, reach.y1 - reach.y0], k = Math.min(wide / w, tall / h, 40 * u / perFoot);
        const on = { k, perFoot, unit, spot: (x, y) => [left + (wide - w * k) / 2 + (x - reach.x0) * k, top + (tall - h * k) / 2 + (y - reach.y0) * k] };
        for (const r of floor.rooms) {
            const made = floorOf(r.finish);
            if (made) ink.path([...r.points.map((p, i) => [i ? 'L' : 'M', ...on.spot(p.x, p.y)]), ['Z']], { fill: pale(made.color) });
        }
        const under = ink.ops.splice(0), furniture = drawShapes(ink, floor.shapes, on);
        // A long name may be wider than its room, but not run off the page
        const named = floor.rooms.map((r) => { const xs = r.points.map((p) => p.x * k); return { ...r, name: r.name && shortened(ink, r.name, 9, true, Math.max(90, Math.max(...xs) - Math.min(...xs))) }; });
        drawRooms(ink, { ...floor, rooms: named, labels: floor.labels.filter((l) => !floor.rooms.some((r) => r.name === l.text)) }, on);
        return [...under, ...furniture];
    };
    const foot = (ink) => {
        page++;
        ink.text(shortened(ink, title, 7.5 * u, false, across * 0.6), M, height - 20 * u, { size: 7.5 * u, fill: SOFT });
        ink.text(`${page} of ${pages}`, right, height - 20 * u, { size: 7.5 * u, anchor: 'end', fill: SOFT });
    };

    // The cover: the biggest room with a render, or else the plan
    book.addPage(width, height, (ink) => {
        const tall = height - M * 2 - 92 * u, best = [...shown].sort((a, b) => b.areaPx - a.areaPx)[0], y = M + tall + 34 * u;
        const under = best ? [] : drawPlan(ink, drawn.reduce((a, b) => (b.rooms.length > a.rooms.length ? b : a)), { left: M, top: M, wide: across, tall });
        if (best) ink.picture(best.picture, M, M, across, tall);
        ink.text(shortened(ink, title, 28 * u, true, across), M, y, { size: 28 * u, bold: true });
        const about = [...facts, drawn.length > 1 ? count(drawn.length, 'floor') : '', rooms.length ? formatArea(rooms.reduce((sum, r) => sum + r.areaPx, 0) / (perFoot * perFoot), unit) : ''].filter(Boolean).join(' · ');
        ink.text(shortened(ink, about, 11 * u, false, across * 0.75), M, y + 28 * u, { size: 11 * u, fill: SOFT });
        if (style) ink.text(`${style} style`, M, y + 46 * u, { size: 11 * u, fill: SOFT });
        ink.text(date, right, y + 28 * u, { size: 9 * u, anchor: 'end', fill: SOFT });
        return under;
    });

    for (const floor of drawn) book.addPage(width, height, (ink) => {
        const area = floor.rooms.reduce((sum, r) => sum + r.areaPx, 0) / (perFoot * perFoot);
        const under = drawPlan(ink, floor, { left: M, top: M + 34 * u, wide: across, tall: height - M * 2 - 44 * u });
        ink.text(drawn.length > 1 ? floor.name : 'Floor plan', M, M + 8 * u, { size: 18 * u, bold: true });
        if (floor.rooms.length) ink.text(`${count(floor.rooms.length, 'room')} · ${formatArea(area, unit)}`, right, M + 8 * u, { size: 10 * u, anchor: 'end', fill: SOFT });
        foot(ink);
        return under;
    });

    for (const room of shown) book.addPage(width, height, (ink) => {
        // All of the picture, but for a sliver if that lines it up with the margins
        const { picture } = room, most = height - M * 2 - 78 * u, k = Math.min(across / picture.width, most / picture.height);
        const near = Math.abs(across / most / (picture.width / picture.height) - 1) < 0.06, [w, h] = near ? [across, most] : [picture.width * k, picture.height * k];
        ink.picture(picture, (width - w) / 2, M, w, h);
        const y = M + most + 24 * u, made = [[floorOf(room.finish), 'Floor'], [paintOf(room.finish), 'Walls']].filter(([is]) => is);
        const column = 150 * u, from = right - made.length * column;
        ink.text(shortened(ink, room.name, 18 * u, true, from - M - 12 * u), M, y, { size: 18 * u, bold: true });
        ink.text(shortened(ink, [size(room), drawn.length > 1 ? room.floor : '', `${picture.style} style`].filter(Boolean).join(' · '), 9.5 * u, false, from - M - 12 * u), M, y + 20 * u, { size: 9.5 * u, fill: SOFT });
        made.forEach(([is, what], i) => {
            const x = from + i * column, side = 34 * u, text = x + side + 9 * u, room = column - side - 14 * u;
            swatch(ink, x, y - 8 * u, side, what === 'Floor' ? is : null, is);
            ink.text(what, text, y, { size: 8 * u, fill: SOFT });
            ink.text(shortened(ink, is.name, 10 * u, true, room), text, y + 12 * u, { size: 10 * u, bold: true });
            if (what === 'Walls' && !is.custom) ink.text(is.color.toUpperCase(), text, y + 23 * u, { size: 7.5 * u, fill: SOFT });
        });
        foot(ink);
    });

    for (let n = 0; n < lists; n++) book.addPage(width, height, (ink) => {
        const at = [0, 0.24, 0.48, 0.74].map((x) => M + across * x), top = M + 40 * u, one = drawn.length > 1;
        const cell = (text, i, y, bold, shift = 0) => ink.text(shortened(ink, text, 9.5 * u, bold, (at[i + 1] || right) - at[i] - 8 * u - shift), at[i] + shift, y, { size: 9.5 * u, bold });
        ink.text('Floors and walls', M, M + 8 * u, { size: 18 * u, bold: true });
        ['Room', 'Size', 'Floor', 'Walls'].forEach((head, i) => cell(head, i, top, true));
        ink.line(M, top + 10 * u, right, top + 10 * u, INK, 0.8);
        rooms.slice(n * perList, (n + 1) * perList).forEach((r, i) => {
            const y = top + 23 * u + i * 22 * u, floor = floorOf(r.finish), paint = paintOf(r.finish), side = 13 * u;
            cell(one ? `${r.name}, ${r.floor}` : r.name, 0, y, true);
            cell(size(r), 1, y);
            [floor, paint].forEach((is, j) => {
                if (is) swatch(ink, at[j + 2], y - side / 2, side, j ? null : is, is);
                cell(is ? `${is.name}${j && !is.custom ? ` ${is.color.toUpperCase()}` : ''}` : 'Not chosen', j + 2, y, false, is ? side + 6 * u : 0);
            });
            ink.line(M, y + 11 * u, right, y + 11 * u, RULE, 0.4);
        });
        foot(ink);
    });

    return { pdf: book.file(), pages, pictures: shown.length };
}
