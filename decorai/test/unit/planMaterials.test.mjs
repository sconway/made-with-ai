// How much flooring, paint and trim a plan needs, checked against sums done by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { costed, materialsCsv, parsePrice, priceOf, readMaterials, roomAmounts, roomCosts, shoppingList } from '../../src/planMaterials.js';

const FT = 1;
/** Walls around a rectangle, in feet, with openings by side (top, right, bottom, left). */
const box = (x, y, w, h, openings = {}) => [[x, y, x + w, y], [x + w, y, x + w, y + h], [x + w, y + h, x, y + h], [x, y + h, x, y]]
  .map(([ax, ay, bx, by], i) => ({ a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness: 0.4 * FT, openings: openings[i] || [] }));
const room = (key, x, y, w, h, finish = null) => ({ key, name: key, finish, points: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }] });
const DOOR = { type: 'door', position: 0.5, width: 3, height: 7 }, WINDOW = { type: 'window', position: 0.5, width: 4, height: 4, sill: 3 };
const plan = (rooms, walls, ceiling = 8) => ({ rooms, walls, ceiling, furniture: [] });
const near = (got, want) => { for (const [k, v] of Object.entries(want)) assert.ok(Math.abs(got[k] - v) < 0.01, `${k}: ${got[k]}, not ${v}`); };

test('a room with a door and a window: floor, walls less the openings, baseboard less the door, trim around both', () => {
  const [r] = roomAmounts(plan([room('a', 0, 0, 12, 10)], box(0, 0, 12, 10, { 0: [WINDOW], 2: [DOOR] })));
  near(r, { floor: 120, ceiling: 120, walls: 44 * 8 - 16 - 21, baseboard: 41, trim: 16 + 17 });
});

test('a door between two rooms counts in both; an open doorway and a garage door have no trim', () => {
  const walls = [...box(0, 0, 10, 10, { 1: [DOOR], 3: [{ type: 'garage', position: 0.5, width: 8, height: 7 }] }), ...box(10, 0, 10, 10, { 1: [{ ...DOOR, kind: 'open' }] }).slice(0, 3)];
  const [a, b] = roomAmounts(plan([room('a', 0, 0, 10, 10), room('b', 10, 0, 10, 10)], walls));
  near(a, { walls: 320 - 21 - 56, baseboard: 40 - 11, trim: 17 });
  near(b, { walls: 320 - 42, baseboard: 34, trim: 17 });
});

test('a wall drawn twice, door and all, counts once', () => {
  const [r] = roomAmounts(plan([room('a', 0, 0, 10, 10)], [...box(0, 0, 10, 10, { 0: [DOOR] }), ...box(0, 0, 10, 10, { 0: [DOOR] })]));
  near(r, { walls: 320 - 21, baseboard: 37, trim: 17 });
});

test('a wall that stands in a room is painted on both sides', () => {
  const partition = { a: { x: 5, y: 0 }, b: { x: 5, y: 6 }, thickness: 0.4, openings: [] };
  const [r] = roomAmounts(plan([room('a', 0, 0, 10, 10)], [...box(0, 0, 10, 10), partition]));
  near(r, { floor: 100, walls: (40 + 12) * 8, baseboard: 52 });
});

test('a closet standing inside a room takes its floor out of it and adds its outside', () => {
  const [big, closet] = roomAmounts(plan([room('big', 0, 0, 20, 20), room('closet', 8, 8, 4, 4)], [...box(0, 0, 20, 20), ...box(8, 8, 4, 4, { 0: [{ ...DOOR, width: 2 }] })]));
  near(big, { floor: 384, ceiling: 384, baseboard: 80 + 16 - 2, walls: 96 * 8 - 14 });
  near(closet, { floor: 16, baseboard: 14, walls: 16 * 8 - 14 });
});

test('stairs leave a hole in the ceiling below and the floor above', () => {
  const well = [{ x: 1, y: 1 }, { x: 4, y: 1 }, { x: 4, y: 9 }, { x: 1, y: 9 }], one = plan([room('a', 0, 0, 10, 10)], box(0, 0, 10, 10));
  near(roomAmounts(one, { up: [well] })[0], { floor: 100, ceiling: 76 });
  near(roomAmounts(one, { down: [well] })[0], { floor: 76, ceiling: 100 });
});

const amounts = (o) => ({ floor: 0, walls: 0, ceiling: 0, baseboard: 0, trim: 0, finish: null, name: 'Den', floorName: '1st floor', ...o });
const line = (list, item, detail = '') => list.find((l) => l.item === item && l.detail === detail);

test('what to buy is by finish, with extra for cuts, and rounded up to whole cans', () => {
  const rooms = [amounts({ floor: 100, walls: 300, finish: { floor: 'walnut', wall: 'sage' } }), amounts({ floor: 50, walls: 100, finish: { floor: 'walnut' } }), amounts({ floor: 20, walls: 60, ceiling: 170, baseboard: 40, trim: 17 })];
  const list = shoppingList(rooms, { unit: 'ft', waste: 0.1, coats: 2 });
  assert.deepEqual(list.map((l) => [l.item, l.detail, Math.round(l.need), l.buy, l.buyUnit]), [
    ['Flooring', 'Walnut', 150, 165, 'sq ft'], ['Flooring', 'Not chosen yet', 20, 22, 'sq ft'],
    ['Wall paint', 'Sage', 300, 2, 'gallon'], ['Wall paint', 'Not chosen yet', 160, 1, 'gallon'],
    ['Ceiling paint', '', 170, 1, 'gallon'], ['Baseboard', '', 40, 44, 'ft'], ['Door and window trim', '', 17, 19, 'ft'],
  ]);
  assert.equal(line(shoppingList(rooms, { unit: 'ft', waste: 0, coats: 1 }), 'Wall paint', 'Sage').buy, 1);
  assert.deepEqual(shoppingList([], { unit: 'ft', waste: 0.1, coats: 2 }), []);
});

test('in meters it is square meters and liters', () => {
  const list = shoppingList([amounts({ floor: 107.639, walls: 430.556, baseboard: 32.8084 })], { unit: 'm', waste: 0.1, coats: 2 });
  assert.deepEqual([line(list, 'Flooring', 'Not chosen yet').buy, line(list, 'Flooring', 'Not chosen yet').unit], [11, 'sq m']);
  assert.deepEqual([line(list, 'Wall paint', 'Not chosen yet').buy, line(list, 'Wall paint', 'Not chosen yet').buyUnit], [8, 'liter']);
  assert.deepEqual([line(list, 'Baseboard').buy, line(list, 'Baseboard').buyUnit], [11, 'm']);
});

test('the spreadsheet keeps names with commas whole, and never as a formula', () => {
  const csv = materialsCsv([amounts({ floor: 100, name: '=HYPERLINK("x"), Den' })], { unit: 'ft', waste: 0.1, coats: 2 });
  assert.match(csv, /\r\n1st floor,"'=HYPERLINK\(""x""\), Den",100,/);
  assert.match(csv, /Flooring,Not chosen yet,100,sq ft,110,sq ft/);
});

// ── Prices ──────────────────────────────────────────────────────────────────
const TWO = [amounts({ floor: 100, walls: 300, baseboard: 30, finish: { floor: 'walnut', wall: '#AABBCC' } }), amounts({ floor: 50, walls: 100, baseboard: 20, finish: { floor: 'walnut', wall: 'sage' } })];
const FEET = { unit: 'ft', waste: 0.1, coats: 2 };

test('a price times what to buy, for the lines that have one', () => {
  const { lines, total, missing } = costed(shoppingList(TWO, FEET), { 'floor:walnut': { price: 5.25, unit: 'ft' }, 'walls:#aabbcc': { price: 40, unit: 'ft' }, baseboard: { price: 0, unit: 'ft' }, 'floor:oak': { price: 9, unit: 'ft' } }, 'ft');
  assert.deepEqual(lines.map((l) => [l.key, l.buy, l.cost]), [['floor:walnut', 165, 866.25], ['walls:#aabbcc', 2, 80], ['walls:sage', 1, null], ['baseboard', 55, 0]]);
  assert.deepEqual([total, missing], [946.25, 1]);
});

test('rooms share the cost by what they take, and to the cent it adds up', () => {
  const three = [1, 1, 1].map(() => amounts({ floor: 10, finish: { floor: 'oak' } }));
  const { lines, total } = costed(shoppingList(three, { ...FEET, waste: 0 }), { 'floor:oak': { price: 3.3333, unit: 'ft' } }, 'ft');
  const shares = roomCosts(three, lines);
  assert.equal(total, 100);
  assert.equal(shares.reduce((sum, v) => sum + Math.round(v * 100), 0), 10000);
  assert.ok(shares.every((v) => Math.abs(v - 33.33) < 0.02));
  const own = costed(shoppingList(TWO, FEET), { 'walls:sage': { price: 40, unit: 'ft' } }, 'ft');
  assert.deepEqual(roomCosts(TWO, own.lines), [0, 40]); // only the room with that color
});

test('a price typed in feet still means the same in meters, and is as typed on the way back', () => {
  const prices = { 'floor:oak': { price: 5, unit: 'ft' }, 'walls:sage': { price: 40, unit: 'ft' }, trim: { price: 2, unit: 'ft' }, ceiling: { price: 10, unit: 'm' } };
  assert.deepEqual(['floor:oak', 'walls:sage', 'trim'].map((k) => priceOf(prices, k, 'm')), [53.82, 10.57, 6.56]);
  assert.equal(priceOf(prices, 'floor:oak', 'ft'), 5);
  assert.equal(priceOf(prices, 'ceiling', 'ft'), 37.85);
  assert.equal(priceOf(prices, 'baseboard', 'ft'), null);
});

test('prices are read as people type them, and nothing else is one', () => {
  for (const [text, price] of [['4.5', 4.5], ['$4.50', 4.5], ['4,50', 4.5], ['1,200.50', 1200.5], ['1,200', 1200], ['.99', 0.99], ['0', 0], [' 12 ', 12]]) assert.equal(parsePrice(text), price, text);
  for (const text of ['', 'abc', '-5', '1e5', '1.2.3', '.', '99999999']) assert.equal(parsePrice(text), null, text);
});

test('prices from a file are only used where they make sense', () => {
  assert.deepEqual(readMaterials(undefined), { waste: 0.1, coats: 2, prices: {} });
  assert.deepEqual(readMaterials({ waste: 9, coats: '3', prices: { trim: { price: 2, unit: 'm' }, 'floor:<b>': { price: 1 }, ceiling: { price: -1 }, baseboard: 'x', other: { price: 1 } } }), { waste: 0.1, coats: 2, prices: { trim: { price: 2, unit: 'm' } } });
  assert.deepEqual(readMaterials({ waste: 0, coats: 3, prices: null }), { waste: 0, coats: 3, prices: {} });
});

test('the spreadsheet has prices, costs and a total once there are any', () => {
  assert.doesNotMatch(materialsCsv(TWO, FEET), /\$/);
  const csv = materialsCsv(TWO, { ...FEET, prices: { 'floor:walnut': { price: 5, unit: 'ft' } } });
  assert.match(csv, /Flooring,Walnut,150,sq ft,165,sq ft,5,825\r\n/);
  assert.match(csv, /Total,3 without a price,,,,,,825\r\n/);
  assert.match(csv, /1st floor,Den,100,.*,550\r\n/);
});
