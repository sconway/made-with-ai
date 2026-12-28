import { test } from 'node:test';
import assert from 'node:assert/strict';
import { arrangeRoom, belongTogether, gapToPartner, moveRugs, tucksUnder } from '../../src/arrangeRoom.js';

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

const inRoom = (f) => { const flat = f.rotation % 180 === 0, m = middle(f), w = (flat ? f.width : f.height) / 2, h = (flat ? f.height : f.width) / 2; return m.x - w >= 0 && m.y - h >= 0 && m.x + w <= W && m.y + h <= H; };

test('a rug keeps its place under the sofa, turned with it', () => {
  const sofa = piece('sofa', 200, 200, 7, 3), table = piece('coffee-table', 275, 400, 4, 2), rug = piece('area-rug', 175, 300, 8, 5);
  const now = { ...sofa, x: 525, y: 300, rotation: 90 };
  const [moved] = moveRugs([rug], [sofa, table], [now, { ...table, x: 100, y: 100 }], room());
  // 125 in front of the sofa's middle before, and after
  assert.equal(moved.rotation, 90);
  assert.ok(Math.abs(middle(moved).x - (middle(now).x - 150)) < 1e-6 && Math.abs(middle(moved).y - middle(now).y) < 1e-6);
});

test('a rug stays where it is with nothing on it, or when what is on it does', () => {
  const sofa = piece('sofa', 30, 30, 7, 3), bed = piece('queen-bed', 500, 300, 5, 6.5), under = piece('area-rug', 30, 100, 8, 5), alone = { ...piece('area-rug', 30, 420, 8, 5), id: 'alone' };
  assert.deepEqual(moveRugs([under, alone], [sofa, bed], [sofa, { ...bed, x: 520, y: 30 }], room()), [under, alone]);
});

test('a rug is slid off a wall, still under its bed', () => {
  const bed = piece('queen-bed', 275, 30, 5, 6.5), rug = piece('area-rug', 200, 150, 8, 5), now = { ...bed, x: 30 };
  assert.ok(!inRoom({ ...rug, x: rug.x - 245 }));
  const [moved] = moveRugs([rug], [bed], [now], room());
  assert.ok(inRoom(moved) && moved.rotation === 0 && moved.x < now.x + now.width);
  assert.equal(moved.y, rug.y);
});

test('two rugs aren’t moved onto each other', () => {
  const bed = piece('queen-bed', 500, 300, 5, 6.5), under = piece('area-rug', 420, 420, 8, 5), other = { ...piece('round-rug', 60, 60, 6, 6), id: 'other' };
  const [moved, still] = moveRugs([under, other], [bed], [{ ...bed, x: 100, y: 200 }], room());
  assert.deepEqual(still, other);
  assert.ok(moved.x !== under.x && moved.y >= 360 && inRoom(moved));
});

test('a bed with its foot or side to the wall is turned to have its head there', () => {
  for (const [x, y, rotation] of [[30, 200, 90], [30, 345, 0], [200, 30, 180]]) {
    const [bed] = arrangeRoom([piece('queen-bed', x, y, 5, 6.5, rotation)], room());
    assert.equal(offTheWalls(['queen-bed'])([bed]), 0, `${x} ${y} ${rotation}`);
  }
});

test('a back that’s near a wall but not to it doesn’t count, and a desk may stand free', () => {
  // The end of the shelf is at the wall, with its back to the room
  const [shelf] = arrangeRoom([piece('bookshelf', 100, 30, 1, 4, 180)], room()), r = (shelf.rotation * Math.PI) / 180, m = middle(shelf);
  const back = { x: m.x + Math.sin(r) * (shelf.height / 2), y: m.y - Math.cos(r) * (shelf.height / 2) };
  assert.ok(Math.min(back.x, back.y, W - back.x, H - back.y) <= 40);
  const desk = piece('desk', 300, 300, 5, 2.5);
  assert.deepEqual(arrangeRoom([desk], room()), [desk]);
});
