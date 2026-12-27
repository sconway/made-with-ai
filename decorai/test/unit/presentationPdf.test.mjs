import { test } from 'node:test';
import assert from 'node:assert/strict';
import { presentationPdf } from '../../src/presentationPdf.js';

const box = (x, y, w, h) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
const room = (name, x, more = {}) => ({ name, points: box(x, 0, 500, 500), areaPx: 250000, ...more });
const floor = (name, rooms) => ({ name, rooms, labels: [], shapes: [{ path: [['M', 0, 0], ['L', 500 * rooms.length, 0]], stroke: [0, 0, 0], width: 19 }] });
const picture = { jpeg: Uint8Array.from([1, 2, 3]), width: 1536, height: 1024, style: 'Farmhouse' };
const make = (floors, more) => presentationPdf({ title: 'Lake house', floors, perFoot: 50, unit: 'ft', paper: 'letter', date: 'December 27, 2026', stencil: () => ({ bits: Uint8Array.from([0]), width: 8, height: 1, wide: 9, tall: 9 }), ...more });
const read = (made) => { const text = Buffer.from(made.pdf).toString('latin1'); return { text, words: [...text.matchAll(/<([0-9a-f]+)> Tj/g)].map((m) => Buffer.from(m[1], 'hex').toString('latin1')) }; };

test('a cover, each floor, each room with a render, and every room’s floor and walls', () => {
  const made = make([
    floor('1st floor', [room('Den', 0, { picture, finish: { floor: 'oak', wall: 'cream' } }), room('Hall', 500)]),
    floor('2nd floor', [room('Bedroom', 0, { picture, finish: { wall: '#123abc' } })]),
  ], { style: 'Farmhouse', facts: ['1 bedroom'] });
  assert.equal(made.pages, 1 + 2 + 2 + 1);
  assert.equal(made.pictures, 2);
  const { text, words } = read(made);
  assert.match(text, /\/Count 6 /);
  assert.ok(text.includes('/MediaBox [0 0 792 612]'));
  for (const said of ['Lake house', '1 bedroom · 2 floors · 300 sq ft', 'Farmhouse style', 'December 27, 2026', "10' × 10' · 100 sq ft · 1st floor · Farmhouse style", 'Honey oak', 'Cream', '#EFE3C8', '#123ABC', 'Floors and walls', 'Hall, 1st floor', 'Not chosen', '2 of 6', '6 of 6']) assert.ok(words.includes(said), `${said} in ${words.join(' | ')}`);
  // Each picture is in the file once, though one is on the cover too
  assert.equal(text.match(/\/Filter \/DCTDecode/g).length, 2);
  // Every object is where the table says
  const table = text.slice(+text.match(/startxref\n(\d+)/)[1]).split('\n').slice(3).filter((l) => / n $/.test(l));
  table.forEach((l, i) => assert.ok(text.startsWith(`${i + 1} 0 obj`, parseInt(l, 10)), `object ${i + 1}`));
});

test('with no renders or finishes it’s the cover and the plans, and with no walls it’s nothing', () => {
  const made = make([floor('1st floor', [room('Den', 0)])]);
  assert.equal(made.pages, 2);
  assert.equal(made.pictures, 0);
  assert.ok(read(made).words.includes('Floor plan'));
  assert.equal(make([{ name: '1st floor', rooms: [], labels: [], shapes: [] }]), null);
});

test('a long list of rooms goes over more pages, and long names are cut to fit, on any paper', () => {
  const rooms = Array.from({ length: 50 }, (_, i) => room(`Room ${i} with a name that goes on and on and on, further than anyone would type`, i * 500, { finish: { floor: 'slate', wall: 'sage' } }));
  for (const paper of ['letter', 'a4', 'tabloid', 'a3']) {
    const { text, words } = read(make([floor('1st floor', rooms)], { paper }));
    assert.ok(words.filter((w) => w === 'Floors and walls').length >= 2, paper);
    const [, width, height] = text.match(/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/).map(Number);
    assert.ok(width > height);
    for (const [, x, y] of text.matchAll(/ ([\d.-]+) ([\d.-]+) Tm/g)) assert.ok(+x > 0 && +x < width && +y > 0 && +y < height, `${x}, ${y} on ${paper}`);
  }
});
