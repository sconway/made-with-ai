import test from 'node:test';
import assert from 'node:assert/strict';
import { footOf, namedRooms, offStairs, placeToStand, roomAt, solids, walk, wayIn } from '../../src/room3d/walk.js';

/** Two rooms side by side, 10 ft square each, with a wall between them. */
const plan = (openings = [], furniture = []) => {
  const wall = (ax, ay, bx, by, more = []) => ({ a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness: 0.4, openings: more });
  const square = (x) => [[x, 0], [x + 10, 0], [x + 10, 10], [x, 10]].map(([px, py]) => ({ x: px, y: py }));
  return {
    rooms: [{ key: 'a', name: '', points: square(0) }, { key: 'b', name: 'Den', points: square(10) }],
    walls: [wall(0, 0, 20, 0), wall(20, 0, 20, 10), wall(20, 10, 0, 10, [{ type: 'door', position: 0.75, width: 3 }]), wall(0, 10, 0, 0), wall(10, 0, 10, 10, openings)],
    furniture,
  };
};
const go = (p, from, dx, dy) => { const at = walk(p, solids(p), from, dx, dy); return [at.x, at.y].map((v) => +v.toFixed(2)); };

test('walls stop someone walking, windows too, and doorways let them through', () => {
  assert.deepEqual(go(plan(), { x: 5, y: 5 }, 10, 0), [9.4, 5]);
  assert.deepEqual(go(plan([{ type: 'window', position: 0.5, width: 4 }]), { x: 5, y: 5 }, 10, 0), [9.4, 5]);
  for (const type of ['door', 'garage']) assert.deepEqual(go(plan([{ type, position: 0.5, width: 3 }]), { x: 5, y: 5 }, 10, 0), [15, 5], type);
  // Even a narrow one, a little off its middle
  assert.deepEqual(go(plan([{ type: 'door', position: 0.5, width: 2 }]), { x: 5, y: 5.4 }, 10, 0), [15, 5.4]);
  // Any distance at once is no way through a wall
  assert.deepEqual(go(plan(), { x: 5, y: 5 }, 500, 0), [9.4, 5]);
});

test('walking into something at an angle slides along it, and corners hold', () => {
  const [x, y] = go(plan(), { x: 5, y: 2 }, 6, 4);
  assert.ok(x === 9.4 && Math.abs(y - 6) < 0.05, `${x}, ${y}`);
  assert.deepEqual(go(plan(), { x: 5, y: 5 }, -20, -20), [0.6, 0.6]);
});

test('furniture is walked around, but not rugs or lights, and nobody is stuck in it', () => {
  const at = (typeId, more) => [{ typeId, cx: 6, cy: 5, w: 2, h: 2, rotation: 0, ...more }];
  assert.deepEqual(go(plan([], at('sofa')), { x: 2, y: 5 }, 3, 0), [4.6, 5]);
  assert.deepEqual(go(plan([], at('sofa', { w: 4, h: 1, rotation: 90 })), { x: 2, y: 5 }, 4, 0), [5.1, 5]);
  for (const type of ['area-rug', 'chandelier', 'floor-mat']) assert.deepEqual(go(plan([], at(type)), { x: 2, y: 5 }, 5, 0), [7, 5], type);
  assert.deepEqual(go(plan([], at('sofa')), { x: 6, y: 5 }, 2, 0), [8, 5]); // it was put down on them
});

test('the way out goes only as far as the doorstep', () => {
  const p = plan(), [x, y] = go(p, { x: 5, y: 5 }, 0, 40);
  assert.ok(x === 5 && y > 10 && y <= 11, `${x}, ${y}`);
  assert.equal(roomAt(p, { x, y }), null);
  assert.equal(placeToStand(p, solids(p), { x: 40, y: 40 }), null);
});

test('each room is entered standing clear of everything and inside it, and has its own name', () => {
  const sofa = { typeId: 'sofa', cx: 5, cy: 5, w: 6, h: 3, rotation: 0 };
  const p = plan([{ type: 'door', position: 0.5, width: 3 }], [sofa]);
  for (const room of p.rooms) {
    const at = wayIn(p, solids(p), room);
    assert.equal(roomAt(p, at), room);
    assert.equal(placeToStand(p, solids(p), at), at); // nothing to move clear of
    assert.ok(Number.isFinite(at.turn));
  }
  assert.deepEqual(namedRooms(p).map((r) => r.name), ['Living room', 'Den']);
  p.rooms[0].name = 'Den';
  assert.deepEqual(namedRooms(p).map((r) => r.name), ['Den 1', 'Den 2']);
});

/** A room 20 ft square, or two with a wall across at 10 ft down, and stairs 3 by 8 in it. */
const landing = (cx, cy, { rotation = 0, wall = false, more = [] } = {}) => {
  const box = (top, bottom) => [[0, top], [20, top], [20, bottom], [0, bottom]].map(([x, y]) => ({ x, y })), side = (a, b) => ({ a, b, thickness: 0.5, openings: [] });
  const flight = { typeId: 'stairs', cx, cy, w: 3, h: 8, rotation }, around = box(0, 20);
  const p = { rooms: (wall ? [box(0, 10), box(10, 20)] : [around]).map((points, i) => ({ key: `${i}`, name: '', points })), walls: [...around.map((a, i) => side(a, around[(i + 1) % 4])), ...(wall ? [side({ x: 0, y: 10 }, { x: 20, y: 10 })] : [])], furniture: [flight, ...more] };
  return { p, flight, off: offStairs(p, solids(p), flight), foot: footOf(p, solids(p), flight) };
};
const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-6, `${what ?? ''} ${a}, not ${b}`);

test('stairs are taken the way they point, however they are turned', () => {
  for (const rotation of [0, 90, 180, 270]) {
    const { off, foot } = landing(10, 10, { rotation }), turn = (rotation - 90) * Math.PI / 180, way = { x: Math.cos(turn), y: Math.sin(turn) }; // unturned, up the plan
    const along = (at) => (at.x - 10) * way.x + (at.y - 10) * way.y;
    near(along(off), 5.2, rotation);
    near(along(foot), -5.2, rotation);
    near(Math.cos(off.turn) * way.x + Math.sin(off.turn) * way.y, 1, rotation); // looking away from them
  }
});

test('stairs that end at a wall are left to one side, on this side of it', () => {
  for (const wall of [false, true]) {
    const { p, off } = landing(10, wall ? 14.3 : 4.3, { wall });
    near(Math.abs(off.x - 10), 2.3);
    near(Math.abs(Math.cos(off.turn)), 1);
    assert.equal(roomAt(p, off).key, wall ? '1' : '0');
  }
  assert.ok(landing(1.8, 4.3).off.x > 3.3); // in a corner there's one side left
  // Shut in on every side, they still get to the room it's in; outside every room, to none
  const shut = landing(1.8, 4.3, { more: [{ typeId: 'wardrobe', cx: 5.5, cy: 4, w: 4, h: 8, rotation: 0 }] });
  assert.equal(roomAt(shut.p, shut.off).key, '0');
  assert.equal(landing(40, 40).off, null);
});
