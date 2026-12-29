import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { buildFloor, openingsDown, roomBrief, seenFrom, stairwells, storeyFt } from '../../src/room3d/scene.js';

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

  const height = (under, ceiling) => {
    const { root } = buildFloor({ rooms: [], walls: [], furniture: [stairs()], ceiling }, { open: true, under });
    return new THREE.Box3().setFromObject(root).max.y;
  };
  assert.ok(Math.abs(height(true) - 9.5) < 1e-9);
  assert.ok(height(false) < 8.5);
  assert.equal(storeyFt({ ceiling: 12 }), 13);
  assert.ok(Math.abs(height(true, 12) - 13) < 1e-9);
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

test('doors and windows are as tall as they are set, and a brief says when a window is out of the ordinary', () => {
  const p = plan();
  /** Whether anything is in the way going out through the middle of the first wall at this height, and if it's wall. */
  const hits = (opening, y) => {
    p.walls[0].openings = opening ? [{ position: 0.5, width: 4, ...opening }] : [];
    const { root } = buildFloor(p, { open: true });
    root.updateMatrixWorld(true);
    return new THREE.Raycaster(new THREE.Vector3(9, y, -4), new THREE.Vector3(0, 0, 1), 0, 8).intersectObject(root, true).map((h) => h.object.material.color?.getHex());
  };
  const [wall] = hits(null, 4), solid = (opening, y) => hits(opening, y).includes(wall), clear = (opening, y) => hits(opening, y).length === 0;
  assert.ok(clear({ type: 'door' }, 6.5) && solid({ type: 'door' }, 6.8));
  assert.ok(clear({ type: 'door', height: 8 }, 7.9) && solid({ type: 'door', height: 8 }, 8.1));
  assert.ok(solid({ type: 'window' }, 2.9) && !solid({ type: 'window' }, 3.1) && !solid({ type: 'window' }, 6.9) && solid({ type: 'window' }, 7.1));
  assert.ok(solid({ type: 'window', height: 1.5, sill: 5.5 }, 5) && !solid({ type: 'window', height: 1.5, sill: 5.5 }, 6));
  assert.ok(!solid({ type: 'window', height: 8, sill: 0 }, 0.5));

  const brief = (...windows) => { p.walls[0].openings = windows.map((w, i) => ({ type: 'window', position: (i + 1) / 4, width: 2, ...w })); return roomBrief(p, p.rooms[0], { label: 'From the entrance' }); };
  assert.match(brief({}, {}), /2 windows;|2 windows\./);
  assert.match(brief({ height: 8, sill: 0 }), /1 window \(floor to ceiling\)/);
  assert.match(brief({ height: 8, sill: 0 }, { height: 1.5, sill: 6 }, {}), /3 windows \(1 floor to ceiling, 1 high on the wall\)/);
});

test('walls, hanging lights and tall furniture follow the ceiling, and so does the brief', () => {
  const top = (ceiling, more) => { const { root } = buildFloor({ rooms: [], walls: [], furniture: [], ...more, ceiling }, { open: true }); root.updateMatrixWorld(true); return new THREE.Box3().setFromObject(root); };
  const { walls } = plan(), piece = (typeId) => ({ furniture: [{ typeId, cx: 5, cy: 5, w: 3, h: 3, rotation: 0 }] });
  for (const [ceiling, high] of [[undefined, 8.5], [7, 7], [12, 12]]) assert.ok(Math.abs(top(ceiling, { walls }).max.y - high) < 0.05, `${ceiling}`);
  for (const type of ['chandelier', 'ceiling-fan']) {
    const usual = top(undefined, piece(type)), high = top(12, piece(type));
    assert.ok(Math.abs(high.max.y - usual.max.y - 3.5) < 1e-6 && Math.abs(high.min.y - usual.min.y - 3.5) < 1e-6, type);
    assert.ok(top(6, piece(type)).min.y > 0);
  }
  assert.equal(top(12, piece('walk-in-shower')).max.y, top(undefined, piece('walk-in-shower')).max.y);
  assert.ok(top(6, piece('walk-in-shower')).max.y < 6);

  const brief = (ceiling, window) => { const p = { ...plan(), ceiling }; p.walls[0].openings = [{ type: 'window', position: 0.5, width: 3, ...window }]; return roomBrief(p, p.rooms[0], { label: 'From the entrance' }); };
  assert.match(brief(), /with an 8\.5 ft ceiling/);
  assert.match(brief(9), /with a 9 ft ceiling/);
  assert.match(brief(11), /with an 11 ft ceiling/);
  assert.match(brief(12, { height: 11, sill: 0 }), /floor to ceiling/);
  assert.doesNotMatch(brief(12, { height: 8, sill: 0 }), /floor to ceiling/);
});

test('a brief for a view of someone’s own says where from, and if it looks up or down', () => {
  const p = plan(), brief = (tilt) => roomBrief(p, p.rooms[0], { own: true, label: 'Your view', tilt });
  assert.match(brief(-0.12), /taken from inside the room at eye level\.$/);
  assert.match(brief(-0.6), /at eye level, looking down\.$/);
  assert.match(brief(0.6), /at eye level, looking up\.$/);
});

const down = (more) => stairs({ direction: 'down', ...more });
/** How high the first thing met is, straight down from eye level at a point on the plan. */
function dropAt({ root }, x, y) {
  root.updateMatrixWorld(true);
  return new THREE.Raycaster(new THREE.Vector3(x, 5, -y), new THREE.Vector3(0, -1, 0)).intersectObject(root, true)[0]?.point.y;
}

test('stairs down open the floor, with steps that go as far as the floor below, deeper the way they point', () => {
  for (const [rotation, at] of [[0, (d) => [10 + d, 5]], [90, (d) => [10, 5 + d]], [180, (d) => [10 - d, 5]]]) {
    const level = buildFloor(plan([down({ rotation, cy: 5 })]), { open: true, inside: true });
    const [first, middle, last] = [-3.4, 0.1, 3.4].map((d) => dropAt(level, ...at(d)));
    assert.ok(first <= 0 && first > -0.2, `${rotation}: ${first}`);
    assert.ok(middle < -3 && middle > -6, `${middle}`);
    assert.ok(last < -7 && last > -9.5, `${last}`);
    assert.ok(Math.abs(dropAt(level, 3, 12)) < 1e-6); // the rest is whole
    const over = new THREE.Raycaster(new THREE.Vector3(10, 5, -5), new THREE.Vector3(0, 1, 0)).intersectObject(level.root, true); // and the ceiling over it
    assert.ok(Math.abs(over[0].point.y - 8.5) < 1e-6);
  }
  // As deep as the floor below is tall
  const tall = buildFloor({ ...plan([down()]), below: { ...plan(), ceiling: 12 } }, { open: true, inside: true });
  assert.ok(dropAt(tall, 13.4, 5) < -10);
});

test('the floor below shows through the opening: its floor, no ceiling there, and one flight and not two', () => {
  const lower = plan([stairs({ rotation: 180 }), { typeId: 'sofa', cx: 4, cy: 12, w: 6, h: 3, rotation: 0 }]);
  const seen = (below) => {
    const { root } = buildFloor({ ...plan([down()]), below }, { open: true, inside: true });
    root.updateMatrixWorld(true);
    // From the top of the stairs, down past them and out to one side
    const ray = new THREE.Raycaster(new THREE.Vector3(13, -5, -5), new THREE.Vector3(0.2, -1, -1).normalize());
    return ray.intersectObject(root, true).map((h) => h.point);
  };
  assert.ok(seen(lower).some((p) => Math.abs(p.y + 9.5) < 0.01), 'its floor');
  assert.ok(Math.abs(seen(null)[0].z + 6.45) < 0.05, 'without it, a wall round the steps');
  const flights = (below) => { let n = 0; buildFloor({ ...plan([down()]), below }, { open: true, inside: true }).root.traverse((o) => { if (o.isMesh && o.material.color?.getHex() === 0xc9b9a3) n++; }); return n; };
  assert.equal(flights(lower), flights(plan()));
  assert.ok(flights(plan([stairs({ cy: 12 })])) > flights(plan()), 'another flight stays');
  // None of what's down there is in a room up here
  const view = { pos: { x: 1, y: 1 }, look: { x: 12, y: 8 }, fov: 90, tilt: -0.3 }, p = { ...plan([down()]), below: lower };
  assert.deepEqual(seenFrom(p, p.rooms[0], view).pieces.map(({ piece }) => piece.typeId), ['stairs']);
});

test('there is a railing round the opening, but not where the stairs begin or along a wall', () => {
  /** Whether something is in the way 2 ft up, going out from the middle of the opening. */
  const railed = (p) => {
    const { root } = buildFloor(p, { open: true, inside: true });
    root.updateMatrixWorld(true);
    const { cx, cy } = p.furniture[0];
    return [[-1, 0], [1, 0], [0, -1], [0, 1]].map(([x, y]) => [-0.03, 0.03].some((d) => new THREE.Raycaster(new THREE.Vector3(cx + d * Math.abs(y), 3, -cy + d * Math.abs(x)), new THREE.Vector3(x, 0, -y), 0, 4.3).intersectObject(root, true).length > 0));
  };
  assert.deepEqual(railed(plan([down()])), [false, true, true, true]);
  assert.deepEqual(railed(plan([down({ rotation: 180 })])), [true, false, true, true]);
  assert.deepEqual(railed(plan([down({ w: 3, h: 8, cy: 7 })])), [true, true, true, false]); // tall ones begin at the bottom
  const walled = buildFloor(plan([down({ cy: 1.75 })]), { open: true, inside: true });
  const usual = buildFloor(plan([down()]), { open: true, inside: true });
  const count = ({ root }) => { let n = 0; root.traverse((o) => { if (o.isMesh) n++; }); return n; };
  assert.ok(count(walled) < count(usual) - 15);
});

test('stairs down that the floor cannot be opened for stay a dark patch', () => {
  assert.equal(openingsDown(plan([down()])).length, 1);
  for (const more of [{ cx: 19 }, { cx: 40 }]) {
    const p = plan([down(more)]);
    assert.equal(openingsDown(p).length, 0);
    assert.ok(dropAt(buildFloor(p, { open: true, inside: true }), more.cx, 5) > 0);
  }
  assert.equal(openingsDown(plan([down(), down({ cx: 12 })])).length, 1); // one across another
  assert.equal(openingsDown(plan([down({ cy: 4 }), down({ cy: 8 })])).length, 2);
});

test('floors on top of each other whose stairs do not line up have one opening for a flight, where the upper one has it', () => {
  const holes = (lower, upper) => {
    const wells = stairwells(lower), level = buildFloor({ ...upper, below: { ceiling: 9 } }, { open: true, wells });
    return (x, y) => dropAt(level, x, y);
  };
  // Partly over each other: open under the railing, and whole where only the lower flight is
  const near = holes(plan([stairs({ cx: 7 })]), plan([down()]));
  assert.ok(near(13.4, 5) < -7, `${near(13.4, 5)}`);
  assert.ok(Math.abs(near(4, 5)) < 1e-6);
  // Apart: both
  const apart = holes(plan([stairs({ cy: 12 })]), plan([down()]));
  assert.ok(apart(13.4, 5) < -7);
  assert.equal(apart(10, 12), undefined);
  // The lower flight is left out for the one from above, and stays when that's somewhere else
  const steps = (cy) => { let n = 0; buildFloor(plan([stairs({ cy })]), { open: true, under: true, seenThrough: openingsDown(plan([down()])).map((o) => o.outline) }).root.traverse((o) => { if (o.userData.piece) n++; }); return n; };
  assert.equal(steps(5.5), 0);
  assert.equal(steps(12), 1);
});
