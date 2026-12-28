import { test } from 'node:test';
import assert from 'node:assert/strict';
import { arrangeRoom, belongTogether, gapToPartner, tucksUnder } from '../../src/arrangeRoom.js';

const W = 800, H = 700;
const piece = (typeId, x, y, w, h, rotation = 0) => ({ id: typeId, typeId, x, y, width: w * 50, height: h * 50, rotation });
const side = (ax, ay, bx, by, nx, ny) => { const long = Math.hypot(bx - ax, by - ay); return { a: { x: ax, y: ay }, u: { x: (bx - ax) / long, y: (by - ay) / long }, n: { x: nx, y: ny }, long }; };
const room = (more) => ({
  sides: [side(0, 0, W, 0, 0, 1), side(W, 0, W, H, -1, 0), side(W, H, 0, H, 0, -1), side(0, H, 0, 0, 1, 0)],
  points: [{ x: 0, y: 0 }, { x: W, y: 0 }, { x: W, y: H }, { x: 0, y: H }], doors: [], windows: [], foot: 50, margin: 30, judge: () => 0, inWall: () => false, ...more,
});
const middle = (f) => ({ x: f.x + f.width / 2, y: f.y + f.height / 2 });
const at = (list, id) => list.find((f) => f.id === id);
/** Everything out in the room is wrong: it wants a wall at its back. */
const offTheWalls = (ids) => (list) => list.filter((f) => ids.includes(f.typeId)).reduce((sum, f) => {
  const r = (f.rotation * Math.PI) / 180, m = middle(f), back = { x: m.x + Math.sin(r) * (f.height / 2), y: m.y - Math.cos(r) * (f.height / 2) };
  return sum + (Math.min(back.x, back.y, W - back.x, H - back.y) > 40 ? 2 : 0);
}, 0);

test('what stands well is left where it is', () => {
  const items = [piece('sofa', 200, 30, 7, 3), piece('coffee-table', 275, 255, 4, 2)];
  assert.deepEqual(arrangeRoom(items, room()), items);
});

test('a bed goes to a wall by its head, and the nightstand goes with it', () => {
  const items = [piece('queen-bed', 300, 200, 5, 6.5), piece('nightstand', 560, 200, 2, 2)];
  const now = arrangeRoom(items, room({ judge: offTheWalls(['queen-bed']) })), bed = at(now, 'queen-bed'), stand = at(now, 'nightstand');
  assert.equal(offTheWalls(['queen-bed'])(now), 0);
  assert.ok(gapToPartner(stand, bed, 50) !== null);
  assert.equal(stand.rotation, bed.rotation);
});

test('a nightstand on its own is put by the head of the bed, not at its foot', () => {
  const now = arrangeRoom([piece('queen-bed', 300, 30, 5, 6.5), piece('nightstand', 600, 560, 2, 2)], room({
    judge: (list) => (list.length < 2 || gapToPartner(at(list, 'nightstand'), at(list, 'queen-bed'), 50) !== null ? 0 : 1),
  }));
  assert.ok(gapToPartner(at(now, 'nightstand'), at(now, 'queen-bed'), 50) !== null);
  const bed = piece('queen-bed', 300, 30, 5, 6.5);
  assert.equal(gapToPartner(piece('nightstand', 560, 250, 2, 2), bed, 50), null);
  assert.equal(gapToPartner(piece('nightstand', 560, 30, 2, 2), bed, 50), 10);
});

test('what’s plumbed or built in stays, with the stools at it', () => {
  const items = [piece('toilet', 300, 300, 1.5, 2.5), piece('kitchen-island', 450, 300, 6, 3), piece('bar-stool', 500, 460, 1.3, 1.3), piece('dresser', 200, 500, 5, 2)];
  const now = arrangeRoom(items, room({ judge: offTheWalls(['toilet', 'kitchen-island', 'bar-stool', 'dresser']) }));
  for (const id of ['toilet', 'kitchen-island', 'bar-stool']) assert.deepEqual(at(now, id), at(items, id));
  assert.notDeepEqual(at(now, 'dresser'), at(items, 'dresser'));
});

test('nothing tall is stood over a window, or anything by a door', () => {
  const windows = [{ x: 400, y: 0 }, { x: 400, y: H }], doors = [{ x: 0, y: 350 }];
  const shelf = at(arrangeRoom([piece('bookshelf', 350, 300, 4, 1)], room({ windows, doors, judge: offTheWalls(['bookshelf']) })), 'bookshelf'), m = middle(shelf);
  assert.equal(offTheWalls(['bookshelf'])([shelf]), 0);
  for (const w of windows) assert.ok(Math.hypot(m.x - w.x, m.y - w.y) >= 75);
  for (const d of doors) assert.ok(Math.hypot(m.x - d.x, m.y - d.y) >= 150);
});

test('a TV goes where the sofa faces', () => {
  const now = arrangeRoom([piece('sofa', 200, 30, 7, 3), piece('tv-stand', 30, 60, 5, 1.5, 270)], room()), sofa = at(now, 'sofa'), r = (sofa.rotation * Math.PI) / 180, [t, s] = [at(now, 'tv-stand'), sofa].map(middle);
  assert.ok((-Math.sin(r) * (t.x - s.x) + Math.cos(r) * (t.y - s.y)) / Math.hypot(t.x - s.x, t.y - s.y) >= 0.8);
});

test('which pieces belong together', () => {
  assert.ok(belongTogether('nightstand', 'king-bed') && belongTogether('king-bed', 'nightstand') && !belongTogether('nightstand', 'sofa'));
  assert.ok(tucksUnder('desk', 'office-chair') && !tucksUnder('coffee-table', 'sofa'));
});
