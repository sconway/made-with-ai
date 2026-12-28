import { test } from 'node:test';
import assert from 'node:assert/strict';
import { numbered, pathSegments, pickScale, planPdf, roomSides, textWidth } from '../../src/planPdf.js';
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

test('doors and windows are numbered through the building as they are read, each kind on its own', () => {
  const wall = (x1, y1, x2, y2, ...openings) => ({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: 20, openings });
  const door = (position, more) => ({ type: 'door', position, width: 150, ...more }), window = (position) => ({ type: 'window', position, width: 200 });
  const [first, second] = numbered([
    // Drawn from the right, so its first door is the one on the right
    { name: '1st floor', walls: [wall(0, 900, 1000, 900, door(0.5, { kind: 'open' })), wall(1000, 0, 0, 0, door(0.2), door(0.8, { double: true }), window(0.5))], freeOpenings: [{ type: 'garage', start: { x: 0, y: 1200 }, end: { x: 300, y: 1600 } }] },
    { name: '2nd floor', walls: [wall(0, 0, 1000, 0, door(0.5, { swingInvert: true }), window(0.1))] },
  ], 50);
  assert.deepEqual(first.map((o) => [o.mark, o.what, Math.round(o.width)]), [['D1', 'Double door', 150], ['W1', 'Window', 200], ['D2', 'Door', 150], ['O1', 'Opening', 150], ['G1', 'Garage door', 500]]);
  assert.deepEqual(second.map((o) => [o.mark, o.floor, o.out]), [['W2', '2nd floor', 0], ['D3', '2nd floor', 1]]);
});

test('sizes are numbered on the plan and listed on pages of their own, as many as it takes, or left out', () => {
  const floor = lShape(), make = (more) => { const made = planPdf({ title: 'T', floors: [floor], perFoot: 50, unit: 'ft', paper: 'letter', date: '', sizes: true, ...more }); return { ...made, said: words(Buffer.from(made.pdf).toString('latin1')) }; };
  assert.equal(make().pages, 1); // nothing to list
  floor.walls[0].openings = [{ type: 'door', position: 0.3, width: 125 }, { type: 'window', position: 0.7, width: 200 }];
  const { pages, said } = make();
  assert.equal(pages, 2);
  for (const word of ['D1', 'W1']) assert.equal(said.filter((w) => w === word).length, 2, word);
  for (const word of ['Doors and windows', 'Door', "2' 6\"", 'Window', "4'", 'Page 2 of 2']) assert.ok(said.includes(word), `${word} in ${said}`);
  assert.ok(!said.includes('Floor')); // there's only one
  assert.equal(said.filter((w) => w.startsWith('Scale')).length, 1); // the table isn't to scale
  assert.ok(make({ unit: 'm' }).said.some((w) => /^0\.76/.test(w)));
  const plain = make({ sizes: false });
  assert.deepEqual([plain.pages, plain.said.includes('D1')], [1, false]);
  floor.walls[0].openings = Array.from({ length: 95 }, (_, i) => ({ type: 'window', position: (i + 0.5) / 95, width: 10 }));
  const many = make();
  assert.ok(many.pages > 2);
  for (let i = 1; i <= 95; i++) assert.equal(many.said.filter((w) => w === `W${i}`).length, 2, `W${i}`);
});

test('the table has heights, marked where none was set, and how far windows are off the floor', () => {
  const floor = lShape();
  floor.walls[0].openings = [{ type: 'door', position: 0.2, width: 150, height: 400 }, { type: 'window', position: 0.5, width: 200, height: 250, sill: 0 }, { type: 'window', position: 0.8, width: 100 }];
  const make = () => words(Buffer.from(planPdf({ title: 'T', floors: [floor], perFoot: 50, unit: 'ft', paper: 'letter', date: '', sizes: true }).pdf).toString('latin1')), said = make();
  const row = (mark) => said.slice(said.lastIndexOf(mark), said.lastIndexOf(mark) + 5);
  assert.deepEqual(row('D1'), ['D1', 'Door', "3'", "8'", '\x96']);
  assert.deepEqual(row('W1'), ['W1', 'Window', "4'", "5'", "0'"]);
  assert.deepEqual(row('W2'), ['W2', 'Window', "2'", "4' *", "3' *"]);
  assert.ok(said.some((w) => w.includes('* The usual height')));
  assert.ok(words(Buffer.from(planPdf({ title: 'T', floors: [{ ...floor, ceiling: 7 }], perFoot: 50, unit: 'ft', paper: 'letter', date: '', sizes: true }).pdf).toString('latin1')).includes("7'")); // no higher than its floor's ceiling
  floor.walls[0].openings.pop();
  assert.ok(!make().some((w) => w.includes('*')));
});

test('a curved wall has its length, around the curve, on a line that bends with it', () => {
  const make = (control) => {
    const floor = lShape(); Object.assign(floor.walls[1], { control });
    floor.rooms = findRooms(floor.walls).map((r) => ({ ...r, name: 'Studio' }));
    return Buffer.from(planPdf({ title: 'T', floors: [floor], perFoot: 50, unit: 'ft', paper: 'letter', date: '' }).pdf).toString('latin1');
  };
  const bent = make({ x: 1250, y: 250 }), lines = (text) => [...text.matchAll(/ m\n((?:[\d.-]+ [\d.-]+ l\n?)+)/g)].map((m) => m[1].trim().split('\n').length);
  assert.ok(words(bent).includes("11' 6\""), `${words(bent)}`); // and 10' straight across
  assert.ok(Math.max(...lines(bent)) > 10);
  assert.ok(Math.max(...lines(make(undefined))) < 10);
  // Bent sharply into the room, the line would cross itself: the length alone
  const tight = make({ x: 0, y: 250 });
  assert.ok(words(tight).some((w) => /^2\d'/.test(w)), `${words(tight)}`);
  assert.ok(!/NaN|Infinity/.test(tight));
});

test('a curved wall’s length stays outside the building with a window in the middle of it, and the window is numbered', () => {
  const make = (openings) => {
    const floor = lShape(); Object.assign(floor.walls[1], { control: { x: 1300, y: 250 }, openings });
    floor.rooms = findRooms(floor.walls).map((r) => ({ ...r, name: 'Studio' }));
    return Buffer.from(planPdf({ title: 'T', floors: [floor], perFoot: 50, unit: 'ft', paper: 'letter', date: '', sizes: true }).pdf).toString('latin1');
  };
  /** The furthest right the line that bends with the wall goes. */
  const reach = (text) => Math.max(...[...text.matchAll(/ m\n((?:[\d.-]+ [\d.-]+ l\n?){10,})/g)].flatMap((m) => m[1].trim().split('\n').map((l) => parseFloat(l))));
  const plain = make([]), held = make([{ id: 'w', type: 'window', position: 0.5, width: 300 }]);
  // The page is centered a few points over; inside the wall it would be 40 off
  assert.ok(Math.abs(reach(held) - reach(plain)) < 10, `${reach(held)} and ${reach(plain)}`);
  assert.ok(words(held).includes('W1') && words(held).includes("6'"), `${words(held)}`);
});
