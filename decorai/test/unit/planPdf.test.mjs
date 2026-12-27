import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pathSegments, pickScale, planPdf, roomSides, textWidth } from '../../src/planPdf.js';
import { findRooms } from '../../src/planGeometry.js';

const near = (got, want, by = 0.01) => got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < by, `${got} is not ${want}`));

test('the scale is the largest on a ruler that fits, turning the page if that helps', () => {
  assert.deepEqual(pickScale(30, 15, 'ft', 'letter'), { width: 792, height: 612, ratio: 48, note: '1/4" = 1\'-0"' });
  assert.deepEqual(pickScale(15, 30, 'ft', 'letter'), { width: 612, height: 792, ratio: 48, note: '1/4" = 1\'-0"' });
  assert.equal(pickScale(60, 40, 'ft', 'letter').note, '1/8" = 1\'-0"');
  assert.equal(pickScale(60, 40, 'ft', 'tabloid').note, '3/16" = 1\'-0"');
  assert.equal(pickScale(30, 15, 'm', 'a4').note, '1:50');
  assert.equal(pickScale(3000, 1000, 'ft', 'letter').ratio % 500, 0); // still fits, still round
  for (const [w, h] of [[10, 10], [47, 33], [200, 90], [3000, 1000]]) {
    const { width, height, ratio } = pickScale(w, h, 'ft', 'letter');
    assert.ok(w * 864 / ratio <= width - 72 && h * 864 / ratio <= height - 72);
  }
});

test('path data: relative moves, curves carried on, and arcs that end where they say', () => {
  assert.deepEqual(pathSegments('m10 10 5 0 v5h-5z'), [['M', 10, 10], ['L', 15, 10], ['L', 15, 15], ['L', 10, 15], ['Z']]);
  assert.deepEqual(pathSegments('M0-1.5.5L1e1,2'), [['M', 0, -1.5], ['L', 10, 2]]);
  const [, q, t] = pathSegments('M0 0Q5 10 10 0T20 0');
  near(q.slice(1), [10 / 3, 20 / 3, 20 / 3, 20 / 3, 10, 0]);
  near(t.slice(1), [40 / 3, -20 / 3, 50 / 3, -20 / 3, 20, 0]);
  // A door's swing: a quarter circle around (0, 0)
  const [, arc] = pathSegments('M 0 -10 A 10 10 0 0 1 10 0');
  near(arc.slice(1), [5.5228, -10, 10, -5.5228, 10, 0]);
  const around = pathSegments('M-5 0a5 5 0 1110 0a5 5 0 11-10 0');
  assert.equal(around.length, 5);
  near(around.at(-1).slice(-2), [-5, 0]);
});

test('a square-cornered room has two sides, across the page first, at any angle; others have none', () => {
  const at = (list, turn = 0) => list.map(([x, y]) => ({ x: x * Math.cos(turn) - y * Math.sin(turn), y: x * Math.sin(turn) + y * Math.cos(turn) }));
  near(roomSides(at([[0, 0], [100, 0], [200, 0], [200, 50], [0, 50]])), [200, 50]);
  near(roomSides(at([[0, 0], [0, 80], [30, 80], [30, 0]])), [30, 80]);
  near(roomSides(at([[0, 0], [200, 0], [200, 50], [0, 50]], 0.3)), [200, 50]);
  assert.equal(roomSides(at([[0, 0], [200, 0], [200, 100], [100, 100], [100, 50], [0, 50]])), null);
  assert.equal(roomSides(at([[0, 0], [200, 0], [230, 50], [30, 50]])), null);
});

/** An L of a plan: nothing in it but walls, as the editor draws them. */
function lShape() {
  const c = [[0, 0], [1000, 0], [1000, 500], [500, 500], [500, 900], [0, 900]].map(([x, y], i) => ({ id: `c${i}`, x, y, walls: [] }));
  const walls = c.map((start, i) => ({ id: `w${i}`, start, end: c[(i + 1) % 6], openings: [], thickness: 20 }));
  const shapes = walls.map((w) => ({ path: [['M', w.start.x, w.start.y], ['L', w.end.x, w.end.y]], fill: null, stroke: [0, 0, 0], width: 20, round: true, dash: [] }));
  return { name: '1st floor', shapes, walls, rooms: findRooms(walls).map((r) => ({ ...r, name: 'Studio' })), labels: [] };
}
const words = (text) => [...text.matchAll(/<([0-9a-f]+)> Tj/g)].map((m) => Buffer.from(m[1], 'hex').toString('latin1'));

test('the file is well formed, to scale, and leaves out empty floors', () => {
  const empty = { name: 'Basement', shapes: [], walls: [], rooms: [], labels: [] };
  const options = { title: 'Ünsal’s 家', floors: [empty, lShape()], perFoot: 50, unit: 'ft', paper: 'letter', date: 'December 27, 2026', stencil: () => ({ bits: Uint8Array.from([0]), width: 8, height: 1, wide: 9, tall: 9 }) };
  const { pdf, note, ratio, pages } = planPdf(options);
  const text = Buffer.from(pdf).toString('latin1');
  assert.equal(pages, 1);
  assert.equal(note, '1/4" = 1\'-0"');
  assert.match(text, /\/Title <FEFF00dc/);
  assert.match(text, /\/Info 3 0 R/);
  // Every object is where the table says
  const table = text.slice(+text.match(/startxref\n(\d+)/)[1]).split('\n').slice(3).filter((l) => / n $/.test(l));
  table.forEach((l, i) => assert.ok(text.startsWith(`${i + 1} 0 obj`, parseInt(l, 10)), `object ${i + 1}`));

  // The 20 ft wall is 20 × 18 points on paper
  const [, x1, y1, x2, y2] = text.match(/ 7\.2 w[^\n]*\n([\d.]+) ([\d.]+) m\n([\d.]+) ([\d.]+) l/).map(Number);
  near([x2 - x1, y2 - y1], [20 * 864 / ratio, 0]);
  const said = words(text);
  for (const length of ["20'", "10'", "8'", "18'", '280 sq ft', 'Studio']) assert.ok(said.includes(length), `${length} in ${said}`);
  assert.equal(said.filter((w) => w === "20'").length, 1); // the top wall says how wide it is
  assert.ok(!said.some((w) => w.includes('×')), 'an L has no two sides');
  assert.equal(planPdf({ ...options, floors: [empty] }), null);
});

test('the clear patch behind a room\'s name goes over furniture but under walls and doors', () => {
  const floor = lShape(), line = (width, more) => ({ path: [['M', 200, 300], ['L', 600, 300]], fill: null, stroke: [1, 0, 0], width, round: false, dash: [], ...more });
  floor.shapes.push(line(30), line(30, { fine: true }));
  const text = Buffer.from(planPdf({ title: 'T', floors: [floor], perFoot: 50, unit: 'ft', paper: 'letter', date: '' }).pdf).toString('latin1');
  const patch = text.indexOf('q 1 1 1 rg'), rug = text.indexOf('1 0 0 RG 0.6 w'), door = text.indexOf('1 0 0 RG 10.8 w'), name = text.indexOf(`<${Buffer.from('Studio').toString('hex')}>`);
  assert.ok(rug > 0 && rug < patch && patch < door && door < name, [rug, patch, door, name].join());
  assert.ok(text.lastIndexOf(' 7.2 w') > patch);
});

test('text is measured as Helvetica prints it', () => {
  near([textWidth('Hello', 10)], [22.78]);
  near([textWidth('é', 10)], [5.56]);
});
