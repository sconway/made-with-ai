#!/usr/bin/env node
/**
 * Makes the drawings in tools/plans/, which hold what the web app's own samples
 * (../decorai/test-fixtures/floor-plans/synthetic) don't: blocks within blocks,
 * hidden layers, curves, filled walls, and PDFs that are packed, turned,
 * protected or damaged. tools/sync-from-web.mjs asks the web app what it finds
 * in each, and the core has to find the same. Only reads from ../decorai.
 *
 *   node tools/make-plan-files.mjs          (a Mac with Chrome, for the last two)
 */
import { execFileSync } from 'node:child_process';
import { createCipheriv, createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const HERE = dirname(fileURLToPath(import.meta.url));
const SAMPLES = join(process.env.DECORAI_DIR || join(HERE, '..', '..', 'decorai'), 'test-fixtures/floor-plans/synthetic');
const save = (name, data) => { writeFileSync(join(HERE, 'plans', name), data); console.log(`wrote plans/${name}`); };

// ── DXF ─────────────────────────────────────────────────────────────────────

const g = (...pairs) => { let s = ''; for (let i = 0; i < pairs.length; i += 2) s += `${pairs[i]}\n${pairs[i + 1]}\n`; return s; };
const line = (l, x1, y1, x2, y2) => g(0, 'LINE', 8, l, 10, x1, 20, y1, 30, 0, 11, x2, 21, y2, 31, 0);
const poly = (l, pts, closed, width = 0) => g(0, 'LWPOLYLINE', 5, 'A1', 100, 'AcDbPolyline', 8, l, 90, pts.length, 70, closed ? 1 : 0, 43, width) + pts.map(([x, y, b]) => g(10, x, 20, y) + (b ? g(42, b) : '')).join('');
const rect = (l, x, y, w, h) => poly(l, [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], true);
const arc = (l, x, y, r, a, b) => g(0, 'ARC', 8, l, 10, x, 20, y, 30, 0, 40, r, 50, a, 51, b);
const insert = (l, name, x, y, o = {}) => g(0, 'INSERT', 8, l, 2, name, 10, x, 20, y, 30, 0, 41, o.sx ?? 1, 42, o.sy ?? 1, 43, 1, 50, o.turn ?? 0, 70, o.cols ?? 1, 71, o.rows ?? 1, 44, o.dx ?? 0, 45, o.dy ?? 0);
const block = (name, bx, by, body) => g(0, 'BLOCK', 8, 0, 2, name, 70, 0, 10, bx, 20, by, 30, 0, 3, name) + body + g(0, 'ENDBLK', 8, 0);
const text = (l, x, y, h, t, o = {}) => g(0, 'TEXT', 8, l, 10, x, 20, y, 30, 0, 40, h, 1, t, 50, o.turn ?? 0) + (o.mid ? g(72, 1, 73, 2, 11, x, 21, y, 31, 0) : '');
const mtext = (l, x, y, h, t, a = 1) => g(0, 'MTEXT', 8, l, 10, x, 20, y, 30, 0, 40, h, 41, 3000, 71, a, 72, 1, 1, t);
const layer = (name, color = 7, flags = 0) => g(0, 'LAYER', 2, name, 70, flags, 62, color, 6, 'CONTINUOUS');
const dxf = ({ units, layers = '', blocks = '', body }) => g(0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 9, '$INSUNITS', 70, units, 0, 'ENDSEC')
  + g(0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LAYER', 70, 9) + layers + g(0, 'ENDTAB', 0, 'ENDSEC')
  + g(0, 'SECTION', 2, 'BLOCKS') + blocks + g(0, 'ENDSEC') + g(0, 'SECTION', 2, 'ENTITIES') + body + g(0, 'ENDSEC', 0, 'EOF');

/** Walls as pairs of lines along the sides of a box with gaps in them. */
function box(l, x0, y0, x1, y1, t, gaps = {}) {
  let s = '';
  const side = (from, to, at, across, holes = []) => {
    let a = from;
    for (const [p, q] of [...holes, [to, to]]) { for (const o of [0, t]) s += across ? line(l, a, at + o, p, at + o) : line(l, at + o, a, at + o, p); a = q; }
    for (const [p, q] of holes) for (const e of [p, q]) s += across ? line(l, e, at, e, at + t) : line(l, at, e, at + t, e);
  };
  side(x0, x1, y0, true, gaps.bottom); side(x0, x1, y1 - t, true, gaps.top); side(y0, y1, x0, false, gaps.left); side(y0, y1, x1 - t, false, gaps.right);
  return s;
}

save('blocks-in-millimetres.dxf', dxf({
  units: 4,
  layers: layer('0') + layer('MURS') + layer('HIDDEN-FURN', -3) + layer('FROZEN', 7, 1) + layer('A-DOOR') + layer('MOBILIER') + layer('A-STAIR') + layer('DIMS'),
  blocks: block('PORTE-90', 0, 0, line('0', 0, 0, 0, 900) + arc('0', 0, 0, 900, 0, 90))
    + block('FENETRE', 0, 0, line('0', 0, 0, 1500, 0) + line('0', 0, 100, 1500, 100) + line('0', 0, 200, 1500, 200))
    + block('CANAPE 3 PLACES', 1000, 0, rect('0', 0, 0, 2100, 900) + rect('0', 150, 0, 1800, 700) + line('0', 1050, 0, 1050, 700))
    + block('HOB', 0, 0, rect('0', 0, 0, 600, 600) + g(0, 'CIRCLE', 8, 0, 10, 180, 20, 180, 40, 90) + g(0, 'CIRCLE', 8, 0, 10, 420, 20, 420, 40, 90))
    + block('CUISINE', 0, 0, rect('0', 0, 0, 2400, 600) + insert('0', 'HOB', 900, 0) + insert('0', 'HOB', 1700, 100, { sx: 0.5, sy: 0.5, turn: 90 }))
    + block('LIT DOUBLE', 0, 0, rect('0', 0, 0, 1500, 2000) + poly('0', [[100, 1500], [700, 1500, -0.3], [700, 1900], [100, 1900]], true)),
  body: box('MURS', 0, 0, 9000, 6000, 200, { bottom: [[1000, 1900], [5500, 7000]], top: [[2000, 3500]] })
    + line('MURS', 4900, 200, 4900, 2500) + line('MURS', 5000, 200, 5000, 2500) + line('MURS', 4900, 3400, 4900, 5800) + line('MURS', 5000, 3400, 5000, 5800) + line('MURS', 4900, 2500, 5000, 2500) + line('MURS', 4900, 3400, 5000, 3400)
    + insert('A-DOOR', 'PORTE-90', 1000, 200) + insert('A-DOOR', 'PORTE-90', 5000, 3400, { turn: -90, sx: 1 }) + insert('A-GLAZ', 'FENETRE', 5500, 0) + insert('A-GLAZ', 'FENETRE', 2000, 5800)
    + insert('MOBILIER', 'CANAPE 3 PLACES', 2500, 4700) + insert('MOBILIER', 'CUISINE', 200, 200, { turn: 0 }) + insert('MOBILIER', 'LIT DOUBLE', 7100, 3600) + insert('MOBILIER', 'HOB', 5300, 300, { cols: 2, rows: 1, dx: 900 })
    + Array.from({ length: 11 }, (_, i) => line('A-STAIR', 3300, 700 + i * 280, 4300, 700 + i * 280)).join('') + line('A-STAIR', 3300, 700, 3300, 3500) + line('A-STAIR', 4300, 700, 4300, 3500) + text('A-ANNO', 3800, 450, 150, 'UP', { mid: true })
    + line('HIDDEN-FURN', 1000, 3000, 2000, 3000) + line('FROZEN', 1000, 3200, 2000, 3200) + g(0, 'LINE', 8, 'MURS', 60, 1, 10, 0, 20, 0, 11, 4000, 21, 4000) + g(0, 'LINE', 67, 1, 8, 'MURS', 10, 0, 20, 0, 11, 90000, 21, 4000)
    + g(0, 'SPLINE', 8, 'MOBILIER', 71, 3, 72, 8, 73, 4, 40, 0, 40, 0, 40, 0, 40, 0, 40, 1, 40, 1, 40, 1, 40, 1, 10, 500, 20, 3000, 30, 0, 10, 900, 20, 3300, 30, 0, 10, 1200, 20, 2800, 30, 0, 10, 1500, 20, 3100, 30, 0)
    + g(0, 'ELLIPSE', 8, 'MOBILIER', 10, 2500, 20, 3000, 30, 0, 11, 600, 21, 100, 31, 0, 40, 0.5, 41, 0, 42, 6.283185307179586)
    + g(0, 'POLYLINE', 8, 'MOBILIER', 66, 1, 70, 1, 10, 0, 20, 0) + [[8000, 400], [8600, 400], [8600, 1000], [8000, 1000]].map(([x, y]) => g(0, 'VERTEX', 8, 'MOBILIER', 10, x, 20, y, 42, 0.2)).join('') + g(0, 'SEQEND', 8, 'MOBILIER')
    + g(0, 'HATCH', 8, 'MURS', 2, 'ANSI31', 70, 0, 91, 1, 10, 0, 20, 0, 98, 1)
    + mtext('A-AREA', 1500, 2600, 250, '{\\fArial|b0|i0;S\\H0.7x;ÉJOUR}\\P24 m2', 5) + mtext('A-AREA', 7000, 2600, 250, 'CHAMBRE 1', 5) + text('A-AREA', 6200, 5000, 200, 'BUREAU %%C12')
    + g(0, 'DIMENSION', 8, 'DIMS', 2, '*D1', 10, 0, 20, -600, 1, '') + line('DIMS', 0, -600, 9000, -600) + text('DIMS', 4500, -500, 200, '9000 mm', { mid: true }),
}));

// Filled walls, drawn by their middles too, and an elevation on the same sheet.
const solid = (l, x0, y0, x1, y1) => g(0, 'SOLID', 8, l, 10, x0, 20, y0, 11, x1, 21, y0, 12, x0, 22, y1, 13, x1, 23, y1);
save('filled-walls-and-elevation.dxf', dxf({
  units: 1,
  body: [[0, 0, 60, 6], [96, 0, 360, 6], [0, 234, 120, 240], [180, 234, 360, 240], [0, 0, 6, 240], [354, 0, 360, 240], [200, 6, 206, 100], [200, 136, 206, 234], [206, 120, 290, 126], [320, 120, 354, 126]].map((r) => solid('0', ...r)).join('')
    + arc('0', 60, 6, 36, 0, 90) + line('0', 60, 6, 60, 42) + arc('0', 206, 100, 36, 0, 90) + line('0', 206, 100, 242, 100) + arc('0', 320, 126, 30, 90, 180) + line('0', 320, 126, 320, 156)
    + line('0', 120, 235, 180, 235) + line('0', 120, 239, 180, 239) + line('0', 120, 237, 180, 237)
    + rect('0', 270, 20, 60, 80) + rect('0', 275, 80, 22, 15) + rect('0', 303, 80, 22, 15) + rect('0', 20, 100, 36, 84) + rect('0', 40, 60, 24, 24)
    + text('0', 90, 160, 9, 'LIVING') + text('0', 90, 146, 9, 'ROOM') + text('0', 280, 50, 6, 'QUEEN BED') + text('0', 250, 190, 9, 'KITCHEN') + text('0', 10, 252, 9, `12'-0"`)
    + rect('0', 1000, 0, 400, 120) + rect('0', 1010, 10, 380, 100) + rect('0', 1100, 20, 60, 80) + rect('0', 1106, 26, 48, 68) + line('0', 1000, 130, 1400, 130) + line('0', 1200, 0, 1200, 120) + line('0', 1206, 0, 1206, 120),
}));

// Walls that are single thick lines, turned 12 degrees, in metres.
const turned = (x, y) => [x * Math.cos(0.209) - y * Math.sin(0.209) + 50, x * Math.sin(0.209) + y * Math.cos(0.209) + 20].map((v) => Math.round(v * 1e5) / 1e5);
const thick = (l, w, ...pts) => poly(l, pts.map(([x, y]) => turned(x, y)), false, w);
save('thick-lines-in-metres.dxf', dxf({
  units: 6,
  body: thick('WALL', 0.2, [0, 0], [3, 0]) + thick('WALL', 0.2, [3.9, 0], [8, 0], [8, 6], [0, 6], [0, 0]) + thick('WALL', 0.1, [5, 0], [5, 2]) + thick('WALL', 0.1, [5, 2.8], [5, 6]) + thick('WALL', 0.1, [5, 4], [8, 4])
    + (() => { const [x, y] = turned(3, 0); const [a, b] = turned(3, 0.9); return g(0, 'LINE', 8, 'DOOR', 10, x, 20, y, 11, a, 21, b) + arc('DOOR', x, y, 0.9, 0.209 * 180 / Math.PI, 90 + 0.209 * 180 / Math.PI); })()
    + (() => { const [x, y] = turned(5, 2); const [a, b] = turned(5.8, 2); return g(0, 'LINE', 8, 'DOOR', 10, x, 20, y, 11, a, 21, b) + arc('DOOR', x, y, 0.8, 0.209 * 180 / Math.PI, 90 + 0.209 * 180 / Math.PI); })()
    + mtext('ROOM', ...turned(2.5, 3), 0.25, 'Bedroom', 5) + mtext('ROOM', ...turned(6.5, 5), 0.25, 'WC', 5),
}));

// ── PDF ─────────────────────────────────────────────────────────────────────

/** What's drawn on the page of one of the web app's samples. */
const drawn = (name) => { const s = readFileSync(join(SAMPLES, name), 'latin1'); const from = s.indexOf('stream\n') + 7; return s.slice(from, s.indexOf('endstream', from)); };
const bytes = (s) => Buffer.from(s, 'latin1');
const plan = drawn('01-simple-apartment.pdf');

/** @param objects number → { dict, data } or text */
function pdf(objects, { trailer = '', seal, broken } = {}) {
  let out = '%PDF-1.5\n%\xE2\xE3\xCF\xD3\n';
  const at = {};
  for (const [n, o] of Object.entries(objects)) {
    at[n] = out.length;
    if (typeof o === 'string') { out += `${n} 0 obj\n${o}\nendobj\n`; continue; }
    const data = seal ? seal(o.data, Number(n)) : o.data;
    out += `${n} 0 obj\n<< ${o.dict} /Length ${broken ? 7 : data.length} >>\nstream\n${data.toString('latin1')}\nendstream\nendobj\n`;
  }
  const size = Math.max(...Object.keys(objects).map(Number)) + 1;
  const start = out.length;
  out += `xref\n0 ${size}\n0000000000 65535 f \n${Array.from({ length: size - 1 }, (_, i) => (at[i + 1] === undefined ? '0000000000 65535 f ' : `${String(at[i + 1] + (broken ? 31 : 0)).padStart(10, '0')} 00000 n `)).join('\n')}\n`;
  return bytes(`${out}trailer\n<< /Size ${size} /Root 1 0 R ${trailer} >>\nstartxref\n${broken ? 12 : start}\n%%EOF\n`);
}
const flate = (dict, data) => ({ dict: `${dict} /Filter /FlateDecode`, data: deflateSync(Buffer.isBuffer(data) ? data : bytes(data)) });
const helvetica = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';

// Turned on its side, partly cropped, in a frame of its own, with colors and letters written every which way.
const toUnicode = '/CIDInit /ProcSet findresource begin 12 dict begin begincmap 1 begincodespacerange <0000> <FFFF> endcodespacerange 2 beginbfrange <0001> <001A> <0041> <0030> <0032> [<004F0066> <00660069> <0063>] endbfrange 1 beginbfchar <0040> <D83DDE00> endbfchar endcmap end end';
const extras = `
q 0.2 0.9 0.1 0.3 K 0.1 0.4 0.8 0 k 1.2 w 560 200 30 40 re B Q
q /Spot cs 0.6 scn /Table CS 1 SC 0.7 w 500 200 30 40 re b Q
q /Icc cs 0.5 0.25 0.75 scn 520 260 20 0 re f 520 270 m 540 270 550 280 v 560 290 530 300 y h f Q
q /Tile cs /P1 scn 470 200 20 20 re f Q
q 1 0 0 1 20 10 cm 0.5 0 0 0.5 0 0 cm 2 w 900 300 m 905 340 960 350 990 300 c 1000 280 950 260 920 270 c S Q
BT /F2 9 Tf 1 0 0 1 480 330 Tm [(K) 20 (IT) -10 (CHEN) -300 (2)] TJ 0 -14 Td (caf\\351 \\223nook\\224 \\200) Tj T* 2 Tc (WIDE) Tj 0 Tc 12 TL (next) ' 1 2 (spaced out) " ET
BT /F3 10 Tf 0 1 -1 0 450 230 Tm <000200010014000800300031> Tj ET
BT /F4 8 Tf 0.7071 0.7071 -0.7071 0.7071 300 300 Tm (HALL) Tj ( WAY) Tj 3 Ts (up) Tj 0 Ts 80 Tz ( thin) Tj ET
BT /F1 7 Tf 200 220 Td (P) Tj 4.67 0 Td (A) Tj 4.67 0 Td (N) Tj 5.05 0 Td (T) Tj 4.3 0 Td (R) Tj 5.05 0 Td (Y) Tj 40 0 Td (FAR) Tj -30 0 Td (BACK) Tj -900 0 Td (OFF PAGE) Tj ET
BI /W 2 /H 2 /BPC 8 /CS /G ID \x00EI\x01 EI
`;
const parts = {
  1: '<< /Type /Catalog /Pages 2 0 R >>',
  2: '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 792 612] /Rotate 90 /Resources 6 0 R >>',
  3: '<< /Type /Page /Parent 2 0 R /CropBox [40 30 760 600] /Contents [4 0 R 5 0 R] >>',
  6: `<< /Font << /F1 ${helvetica} /F2 7 0 R /F3 8 0 R /F4 10 0 R >> /XObject << /Plan 12 0 R >> /ColorSpace << /Spot [/Separation /Rust /DeviceCMYK << /FunctionType 2 /Domain [0 1] /C0 [0 0 0 0] /C1 [0 0.7 0.9 0.2] /N 1 >>] /Table [/Indexed /DeviceRGB 1 <FF0000336699>] /Icc [/ICCBased 13 0 R] /Tile /Pattern >> /Pattern << /P1 << /Type /Pattern /PatternType 2 /Shading << /ShadingType 2 /ColorSpace /DeviceRGB /Coords [470 200 490 220] /Function << /FunctionType 2 /Domain [0 1] /C0 [1 0 0] /C1 [0 0 1] /N 1 >> >> >> >> >>`,
  7: '<< /Type /Font /Subtype /TrueType /BaseFont /ABCDEF+Arial-BoldMT /Encoding /WinAnsiEncoding /FirstChar 32 /LastChar 90 /Widths [278 333 474 556 556 889 722 238 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 333 333 584 584 584 611 975 722 722 722 722 667 611 778 722 278 556 722 611 833 722 778 667 778 722 667 611 722 667 944 667 667 611] /FontDescriptor << /Type /FontDescriptor /FontName /ABCDEF+Arial-BoldMT /Flags 32 /MissingWidth 500 >> >>',
  8: '<< /Type /Font /Subtype /Type0 /BaseFont /Wide /Encoding /Identity-H /DescendantFonts [9 0 R] /ToUnicode 11 0 R >>',
  9: '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Wide /DW 600 /W [1 [700 650] 20 48 500] /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor << /Type /FontDescriptor /FontName /Wide /Flags 4 >> >>',
  10: '<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman /Encoding << /Type /Encoding /Differences [72 /H /A 76 /uni004C /L.alt /M /ydieresis] >> >>',
};
const streams = {
  4: flate('', 'q 1 0 0 1 0 0 cm /Plan Do Q'),
  5: flate('', extras),
  11: flate('', toUnicode),
  12: flate('/Type /XObject /Subtype /Form /BBox [0 0 792 612] /Matrix [1.05 0 0 1.05 -10 -5]', plan),
  13: flate('/N 3', 'x'),
};

/** Objects packed together, found through a table that's packed too. */
function packed() {
  const inner = Object.entries(parts);
  const texts = inner.map(([, t]) => `${t} `);
  let at = 0;
  const head = inner.map(([n], i) => { const s = `${n} ${at}`; at += texts[i].length; return s; }).join(' ') + '\n';
  let out = '%PDF-1.5\n%\xE2\xE3\xCF\xD3\n';
  const rows = Array.from({ length: 16 }, () => [0, 0, 0]);
  const put = (n, o) => { rows[n] = [1, out.length, 0]; out += `${n} 0 obj\n<< ${o.dict} /Length ${o.data.length} >>\nstream\r\n${o.data.toString('latin1')}\nendstream\nendobj\n`; };
  for (const [n, o] of Object.entries(streams)) put(n, o);
  put(14, flate(`/Type /ObjStm /N ${inner.length} /First ${head.length}`, head + texts.join('')));
  inner.forEach(([n], i) => { rows[n] = [2, 14, i]; });
  rows[15] = [1, out.length, 0];
  // Each row as its difference from the one above.
  const plain = rows.map(([k, a, b]) => [k, a >> 16 & 255, a >> 8 & 255, a & 255, b]);
  const table = Buffer.from(plain.flatMap((r, i) => [2, ...r.map((v, j) => (v - (i ? plain[i - 1][j] : 0)) & 255)]));
  const start = out.length;
  put(15, flate('/Type /XRef /Size 16 /W [1 3 1] /Root 1 0 R /DecodeParms << /Predictor 12 /Columns 5 >>', table));
  return bytes(`${out}startxref\n${start}\n%%EOF\n`);
}
save('packed-turned-cropped.pdf', packed());

const small = (extra = {}) => ({
  1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [6 0 R 3 0 R] /Count 2 >>', 3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 792 612] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
  4: flate('', plan), 5: helvetica, 6: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>', ...extra,
});
save('wrong-table.pdf', pdf(small(), { broken: true }));

// Protected against changes only: it opens without a password.
const md5 = (...b) => createHash('md5').update(Buffer.concat(b)).digest();
const rc4 = (key, data) => { const s = [...Array(256).keys()]; let j = 0; for (let i = 0; i < 256; i++) { j = (j + s[i] + key[i % key.length]) & 255; [s[i], s[j]] = [s[j], s[i]]; } let a = 0; let b = 0; return Buffer.from(data.map((v) => { a = (a + 1) & 255; b = (b + s[a]) & 255; [s[a], s[b]] = [s[b], s[a]]; return v ^ s[(s[a] + s[b]) & 255]; })); };
const PAD = Buffer.from('28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A', 'hex');
const ID = Buffer.from('00112233445566778899aabbccddeeff', 'hex');
function locked(aes) {
  let o = md5(PAD); for (let i = 0; i < 50; i++) o = md5(o);
  let owner = PAD; for (let i = 0; i < 20; i++) owner = rc4(o.map((v) => v ^ i), owner);
  const permissions = Buffer.alloc(4); permissions.writeInt32LE(-3904);
  let key = md5(PAD, owner, permissions, ID); for (let i = 0; i < 50; i++) key = md5(key);
  let user = md5(PAD, ID); for (let i = 0; i < 20; i++) user = rc4(key.map((v) => v ^ i), user);
  const seal = (data, n) => {
    const k = md5(key, Buffer.from([n, n >> 8, 0, 0, 0]), aes ? Buffer.from('sAlT') : Buffer.alloc(0));
    if (!aes) return rc4(k, data);
    const iv = md5(Buffer.from([n])); const c = createCipheriv('aes-128-cbc', k, iv);
    return Buffer.concat([iv, c.update(data), c.final()]);
  };
  const how = aes ? '/V 4 /R 4 /CF << /StdCF << /CFM /AESV2 /AuthEvent /DocOpen /Length 16 >> >> /StmF /StdCF /StrF /StdCF' : '/V 2 /R 3';
  const hex = (b) => `<${b.toString('hex')}>`;
  return pdf(small(), { seal, trailer: `/ID [${hex(ID)} ${hex(ID)}] /Encrypt << /Filter /Standard ${how} /Length 128 /P -3904 /O ${hex(owner)} /U ${hex(Buffer.concat([user, Buffer.alloc(16)]))} >>` });
}
save('protected-rc4.pdf', locked(false));
save('protected-aes.pdf', locked(true));

// As other programs write them: fonts within, and everything their own way.
const dir = mkdtempSync(join(tmpdir(), 'plan-files-'));
const lines = [...plan.matchAll(/([\d.]+) w ([\d.]+) ([\d.]+) m ([\d.]+) ([\d.]+) l S/g)].map((m) => m.slice(1).map(Number));
const curves = [...plan.matchAll(/([\d.]+) ([\d.]+) m ([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+) c S/g)].map((m) => m.slice(1).map(Number));
const words = [['LIVING ROOM', 230, 330, 0], ['침실', 500, 440, 0], ['Küche & Bad', 520, 230, 0], ["18'-0\"", 260, 120, 0], ["12'-0\"", 520, 120, 0], ["30'-6\"", 370, 145, 0], ["20'-6\"", 60, 350, 90]];
writeFileSync(join(dir, 'plan.json'), JSON.stringify({ lines, curves, words }));
writeFileSync(join(dir, 'draw.swift'), `
import Foundation; import CoreGraphics; import CoreText
struct Plan: Decodable { let lines: [[Double]]; let curves: [[Double]]; let words: [Word] }
struct Word: Decodable { let t: String, x: Double, y: Double, turn: Double; init(from d: Decoder) throws { var c = try d.unkeyedContainer(); t = try c.decode(String.self); x = try c.decode(Double.self); y = try c.decode(Double.self); turn = try c.decode(Double.self) } }
let p = try! JSONDecoder().decode(Plan.self, from: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))
var box = CGRect(x: 0, y: 0, width: 792, height: 612)
let c = CGContext(URL(fileURLWithPath: CommandLine.arguments[2]) as CFURL, mediaBox: &box, nil)!
c.beginPDFPage(nil)
c.saveGState(); c.translateBy(x: 0, y: 612); c.scaleBy(x: 1, y: -1)
for l in p.lines { c.setStrokeColor(CGColor(red: 0.1, green: 0.1, blue: 0.1, alpha: 1)); c.setLineWidth(l[0]); c.move(to: CGPoint(x: l[1], y: 612 - l[2])); c.addLine(to: CGPoint(x: l[3], y: 612 - l[4])); c.strokePath() }
for l in p.curves { c.setLineWidth(0.5); c.move(to: CGPoint(x: l[0], y: 612 - l[1])); c.addCurve(to: CGPoint(x: l[6], y: 612 - l[7]), control1: CGPoint(x: l[2], y: 612 - l[3]), control2: CGPoint(x: l[4], y: 612 - l[5])); c.strokePath() }
c.restoreGState()
for w in p.words { let f = CTFontCreateWithName("Helvetica" as CFString, 9, nil); let line = CTLineCreateWithAttributedString(NSAttributedString(string: w.t, attributes: [NSAttributedString.Key(kCTFontAttributeName as String): f])); c.saveGState(); c.translateBy(x: w.x, y: w.y); c.rotate(by: w.turn * .pi / 180); c.textPosition = .zero; CTLineDraw(line, c); c.restoreGState() }
c.endPDFPage(); c.closePDF()
`);
execFileSync('swift', [join(dir, 'draw.swift'), join(dir, 'plan.json'), join(HERE, 'plans', 'made-by-a-mac.pdf')], { stdio: 'inherit' });
console.log('wrote plans/made-by-a-mac.pdf');

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="792" height="612" viewBox="0 0 792 612"><g fill="none" stroke="#223">${lines.map(([w, a, b, c, d]) => `<path stroke-width="${w}" d="M${a} ${612 - b}L${c} ${612 - d}"/>`).join('')}${curves.map(([a, b, c, d, e, f, x, y]) => `<path stroke-width="0.5" d="M${a} ${612 - b}C${c} ${612 - d} ${e} ${612 - f} ${x} ${612 - y}"/>`).join('')}</g><g font-family="Arial" font-size="9" fill="#444">${words.map(([t, x, y, a]) => `<text transform="translate(${x} ${612 - y}) rotate(${-a})">${t.replace('&', '&amp;')}</text>`).join('')}</g></svg>`;
writeFileSync(join(dir, 'plan.html'), `<!doctype html><meta charset="utf-8"><style>@page{size:792px 612px;margin:0}body{margin:0}svg{display:block}</style>${svg}`);
execFileSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--no-first-run', '--disable-gpu', `--user-data-dir=${join(dir, 'chrome')}`, '--no-pdf-header-footer', `--print-to-pdf=${join(HERE, 'plans', 'made-by-chrome.pdf')}`, `file://${join(dir, 'plan.html')}`], { stdio: 'ignore', timeout: 40000 });
console.log('wrote plans/made-by-chrome.pdf');
rmSync(dir, { recursive: true, force: true });
