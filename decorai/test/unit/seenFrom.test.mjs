import { test } from 'node:test';
import assert from 'node:assert/strict';
import { roomBrief, seenFrom, viewpointsFor } from '../../src/room3d/scene.js';

const poly = (...pts) => pts.map(([x, y]) => ({ x, y }));
const plan = (points, furniture, openings = {}) => ({
  rooms: [{ id: 'r', key: 'r', name: 'Living room', points, finish: { floor: 'oak', wall: 'cream' } }],
  walls: points.map((a, i) => ({ a, b: points[(i + 1) % points.length], thickness: 0.5, openings: openings[i] || [] })),
  furniture,
});
const piece = (typeId, cx, cy, w, h, rotation = 0) => ({ typeId, cx, cy, w, h, rotation });
const ROOM = poly([0, 0], [21, 0], [21, 15.5], [0, 15.5]);
// Looking north from the middle of the south wall
const north = { id: 'v', kind: 'door', pos: { x: 10.5, y: 15 }, look: { x: 10.5, y: 5 }, fov: 90, label: 'From the entrance' };
const labels = (p, view) => seenFrom(p, p.rooms[0], view).pieces.map((s) => s.piece.typeId).sort();

test('the brief leaves out what is behind the camera, and says where the rest is', () => {
  const window = (position) => ({ type: 'window', position, width: 4 });
  const p = plan(ROOM, [
    piece('sofa', 5, 2, 7, 3), piece('loveseat', 17, 4, 5, 3, 52), piece('coffee-table', 10.5, 7, 4, 2),
    piece('tv-stand', 4, 14.6, 5, 1.5), // against the south wall, beside the camera
  ], { 0: [window(0.25), window(0.75)], 2: [window(0.75), { type: 'door', position: 0.5, width: 3 }] });
  assert.deepEqual(labels(p, north), ['coffee-table', 'loveseat', 'sofa']);
  const said = roomBrief(p, p.rooms[0], north);
  assert.doesNotMatch(said, /TV/);
  assert.match(said, /2 windows in view/);
  assert.doesNotMatch(said, /doorway/); // the only one is where the camera stands
  assert.match(said, /a sofa \(left of center, at the back\)/);
  assert.match(said, /a coffee table \(in the center/);
  assert.match(said, /a loveseat \((right of center|at the far right), at the back, set at an angle/);
  assert.match(said, /do not add, swap or leave out any/);
  // Left and right are as in the picture whichever way the camera looks
  const south = { ...north, pos: { x: 10.5, y: 0.5 }, look: { x: 10.5, y: 10 } };
  const seen = Object.fromEntries(seenFrom(p, p.rooms[0], south).pieces.map((s) => [s.piece.typeId, s.x]));
  assert.ok(seen['tv-stand'] > 0.5, 'west is on the right, looking south');
  assert.match(roomBrief(p, p.rooms[0], south), /TV stand \(/);
});

test('what’s hidden by something tall, or round a corner, isn’t in the picture', () => {
  assert.deepEqual(labels(plan(ROOM, [piece('wardrobe', 10.5, 6, 5, 2), piece('ottoman', 10.5, 2, 2, 2)]), north), ['wardrobe']);
  assert.deepEqual(labels(plan(ROOM, [piece('ottoman', 10.5, 2, 2, 2)]), north), ['ottoman']);
  const ell = poly([0, 0], [30, 0], [30, 6], [12, 6], [12, 15.5], [0, 15.5]);
  const view = { ...north, pos: { x: 6, y: 15 }, look: { x: 6, y: 5 } };
  assert.deepEqual(labels(plan(ell, [piece('sofa', 6, 2, 7, 3), piece('desk', 27, 4, 4, 2)]), view), ['sofa']);
});

test('many of a kind are counted, an empty view adds nothing, and an empty room is left open', () => {
  const chairs = [6, 9, 12, 15].map((x) => piece('dining-chair', x, 5, 1.5, 1.5));
  assert.match(roomBrief(plan(ROOM, chairs), { ...plan(ROOM, chairs).rooms[0] }, north), /4 dining chairs/);
  const behind = plan(ROOM, [piece('tv-stand', 3, 14.6, 5, 1.5)]);
  assert.match(roomBrief(behind, behind.rooms[0], north), /None of the room’s furniture is in this picture, so add none/);
  const bare = plan(ROOM, []);
  assert.doesNotMatch(roomBrief(bare, bare.rooms[0], north), /furniture/i);
  // Every place the app offers can be described, a view of one's own looking down too
  const p = plan(ROOM, [piece('sofa', 5, 2, 7, 3), piece('sectional', 17, 4, 8, 6)], { 2: [{ type: 'door', position: 0.5, width: 3 }] });
  for (const view of viewpointsFor(p, p.rooms[0])) assert.match(roomBrief(p, p.rooms[0], view), /sofa/);
  assert.match(roomBrief(p, p.rooms[0], { ...north, own: true, eye: 5.4, tilt: -0.5 }), /looking down/);
});
