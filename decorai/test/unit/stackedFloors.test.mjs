import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { buildFloor, roomBrief, stairwells, STOREY_FT } from '../../src/room3d/scene.js';

const box = [[0, 0], [20, 0], [20, 15], [0, 15]].map(([x, y]) => ({ x, y }));
const plan = (furniture = []) => ({
  rooms: [{ id: 'r', points: box, finish: null }],
  walls: box.map((a, i) => ({ a, b: box[(i + 1) % 4], thickness: 0.4, openings: [] })),
  furniture,
});
const stairs = (more = {}) => ({ typeId: 'stairs', cx: 10, cy: 5, w: 8, h: 3, rotation: 0, ...more });
/** Whether something dropped from the ceiling at a point on the plan lands on this floor. */
function solidAt(floor, x, y) {
  floor.root.updateMatrixWorld(true);
  const ray = new THREE.Raycaster(new THREE.Vector3(x, 3, -y), new THREE.Vector3(0, -1, 0));
  return ray.intersectObject(floor.root, true).length > 0;
}

test('the floor above opens over the stairs, turned as they are, and nowhere else', () => {
  const level = buildFloor(plan(), { open: true, wells: stairwells(plan([stairs()])) });
  assert.equal(solidAt(level, 10, 5), false);
  assert.equal(solidAt(level, 13.5, 6), false);
  assert.equal(solidAt(level, 10, 8), true);
  assert.equal(solidAt(level, 3, 5), true);

  const turned = buildFloor(plan(), { open: true, wells: stairwells(plan([stairs({ rotation: 90, cy: 7 })])) });
  assert.equal(solidAt(turned, 10, 10), false);
  assert.equal(solidAt(turned, 13.5, 7), true);
});

test('stairs that miss the floor above leave it whole, and those under a floor reach it', () => {
  const missed = buildFloor(plan(), { open: true, wells: stairwells(plan([stairs({ cx: 19 })])) });
  assert.equal(solidAt(missed, 17, 5), true);

  const height = (under) => {
    const { root } = buildFloor({ rooms: [], walls: [], furniture: [stairs()] }, { open: true, under });
    return new THREE.Box3().setFromObject(root).max.y;
  };
  assert.ok(Math.abs(height(true) - STOREY_FT) < 1e-9);
  assert.ok(height(false) < STOREY_FT - 1);
});

test('a double door’s leaves stand open on the side it opens to, and stay out of a picture taken from it', () => {
  const withDoor = (more) => { const p = plan(); p.walls[0].openings = [{ type: 'door', position: 0.5, width: 6, ...more }]; return p; };
  // Knee height, just inside or outside the top wall's left jamb
  const leafAt = (p, y, options) => {
    const { root } = buildFloor(p, { open: true, ...options });
    root.updateMatrixWorld(true);
    return new THREE.Raycaster(new THREE.Vector3(5, 3, -y), new THREE.Vector3(1, 0, 0), 0, 4).intersectObject(root, true).length > 0;
  };
  assert.deepEqual([leafAt(withDoor({ double: true, out: true }), 2), leafAt(withDoor({ double: true, out: true }), -2)], [true, false]);
  assert.deepEqual([leafAt(withDoor({ double: true, out: false }), 2), leafAt(withDoor({ double: true, out: false }), -2)], [false, true]);
  assert.equal(leafAt(withDoor({}), 2), false);
  assert.equal(leafAt(withDoor({ double: true, out: true }), 2, { from: { x: 10, y: 0.1 } }), false);
  const said = (p) => roomBrief(p, p.rooms[0], { label: 'From the entrance' });
  assert.match(said(withDoor({ double: true })), /1 doorway \(with double doors\)/);
  assert.match(said(withDoor({})), /1 doorway[;.]/);
});

test('sliding and folding doors stand in their doorways, patio ones in glass, and a brief says what each is', () => {
  const withDoor = (more, beyond = false) => {
    const p = plan();
    p.walls[0].openings = [{ type: 'door', position: 0.5, width: 6, ...more }];
    if (beyond) p.rooms.push({ id: 'n', points: [[0, -10], [20, -10], [20, 0], [0, 0]].map(([x, y]) => ({ x, y })), finish: null });
    return p;
  };
  /** What's met going straight through the doorway a foot from its left jamb, at waist height. */
  const through = (p, options) => {
    const { root } = buildFloor(p, { open: true, ...options });
    root.updateMatrixWorld(true);
    return new THREE.Raycaster(new THREE.Vector3(8, 3, -4), new THREE.Vector3(0, 0, 1), 0, 8).intersectObject(root, true).map((h) => h.object.material.color.getHex());
  };
  assert.equal(through(withDoor({ kind: 'open' })).length, 0);
  assert.equal(through(withDoor({ kind: 'pocket' })).length, 0);
  assert.ok(through(withDoor({ kind: 'bifold' })).length > 0);
  const [patio, closet] = [through(withDoor({ kind: 'sliding' })), through(withDoor({ kind: 'sliding' }, true))];
  assert.ok(patio.length && closet.length);
  assert.notEqual(patio[0], closet[0]);
  assert.equal(through(withDoor({ kind: 'sliding' }), { from: { x: 10, y: 0.1 } }).length, 0);

  const p = withDoor({ kind: 'sliding' });
  p.walls[1].openings = [{ type: 'door', kind: 'pocket', position: 0.3, width: 3 }, { type: 'door', kind: 'pocket', position: 0.7, width: 3 }];
  p.walls[2].openings = [{ type: 'door', position: 0.5, width: 3 }];
  assert.match(roomBrief(p, p.rooms[0], { label: 'From the entrance' }), /4 doorways \(1 with a sliding door, 2 with pocket doors\)/);
});
