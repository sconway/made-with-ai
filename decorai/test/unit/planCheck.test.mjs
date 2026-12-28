// What the plan check says about plans with one thing wrong, and that it says
// nothing about ordinary ones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkPlan } from '../../src/planCheck.js';
import { readPlan } from '../../src/planDrawing.js';

/** A room in feet, `openings` as [side 0-3 from the top clockwise, type, share along it, width, more], furniture as [typeId, middle x, y, w, h, turn]. */
function plan({ w = 14, h = 12, openings = [[2, 'door', 0.5, 3]], furniture = [], name, more = {} }) {
  const corners = [[0, 0], [w, 0], [w, h], [0, h]].map(([x, y], i) => ({ id: `c${i}`, x: x * 50, y: y * 50 }));
  const walls = corners.map((c, i) => ({ id: `w${i}`, startId: c.id, endId: corners[(i + 1) % 4].id, openings: openings.filter(([side]) => side === i).map(([, type, position, width, rest], n) => ({ id: `o${i}${n}`, type, position, width: width * 50, ...rest })) }));
  return {
    corners, walls, freeformOpenings: [], unit: 'ft', wallThickness: 20, labels: name ? [{ x: w * 25, y: h * 25, text: name }] : [],
    furniture: furniture.map(([typeId, x, y, fw, fh, rotation = 0], i) => ({ id: `f${i}`, typeId, x: (x - fw / 2) * 50, y: (y - fh / 2) * 50, width: fw * 50, height: fh * 50, rotation })), ...more,
  };
}
const check = (p) => checkPlan(readPlan(plan(p)));
const titles = (p) => check(p).map((i) => i.title);

const BEDROOM = { openings: [[0, 'window', 0.5, 4], [2, 'door', 0.2, 2.5, { swingInvert: true }]], furniture: [['queen-bed', 7, 3.5, 5, 6.5], ['nightstand', 3.4, 1.3, 2, 2], ['nightstand', 10.6, 1.3, 2, 2], ['dresser', 3, 10.8, 5, 2, 180]] };

test('ordinary rooms have nothing wrong with them', () => {
  assert.deepEqual(titles(BEDROOM), []);
  // A sofa with a coffee table close by, a plant in the corner behind an armchair, a rug under it all
  assert.deepEqual(titles({ w: 16, h: 14, furniture: [['area-rug', 8, 5, 8, 5], ['sofa', 8, 1.8, 7, 3], ['coffee-table', 8, 5.5, 4, 2], ['armchair', 14.2, 3, 3, 3, 90], ['floor-plant', 15, 1, 1.5, 1.5], ['floor-lamp', 1, 1, 1.3, 1.3]] }), []);
  // Chairs pushed under a table, one of them in front of the door
  assert.deepEqual(titles({ furniture: [['dining-table', 7, 5, 6, 3.5], ['dining-chair', 5, 7, 1.5, 1.5], ['dining-chair', 7, 10, 1.5, 1.5]] }), []);
  // A 5 by 8 ft bathroom
  assert.deepEqual(titles({ w: 5.4, h: 8.4, openings: [[2, 'door', 0.35, 2.5]], furniture: [['bathtub', 2.7, 1.5, 2.5, 5, 90], ['toilet', 1.5, 4, 1.5, 2.5, 270], ['sink-bath', 1, 6, 2, 1.5, 270]] }), []);
  // A closet with a wardrobe right behind its door
  assert.deepEqual(titles({ w: 5, h: 3, openings: [[2, 'door', 0.5, 2.5]], furniture: [['wardrobe', 2.5, 1.2, 4, 2]] }), []);
});

test('furniture drawn into a wall is found, however it is turned, and not when it only touches', () => {
  const [issue, ...rest] = check({ furniture: [['bookshelf', 0.2, 6, 4, 1, 90]] });
  assert.deepEqual([issue.title, issue.pieceId, issue.floorId, rest.length], ['Bookshelf runs into a wall', 'f0', 'floor-1', 0]);
  assert.ok(Math.abs(issue.x) < 0.3 && Math.abs(issue.y - 6) < 0.3, `at ${issue.x}, ${issue.y}`);
  assert.deepEqual(titles({ furniture: [['bookshelf', 0.7, 6, 4, 1, 90]] }), []);
  // An L-shaped sofa in the corner of a room
  assert.deepEqual(titles({ w: 20, h: 16, furniture: [['sectional', 4.7, 3.7, 9, 7]] }), []);
});

test('furniture standing in other furniture is found, once for a piece that is in several', () => {
  const [issue, ...rest] = check({ w: 20, h: 16, furniture: [['bookshelf', 6, 5, 4, 1], ['nightstand', 7.5, 5, 2, 2]] });
  assert.deepEqual([issue.title, issue.pieceId, issue.kind, rest.length], ['Bookshelf overlaps the nightstand', 'f0', 'overlap', 0]);
  assert.ok(Math.abs(issue.x - 7.25) < 0.1 && Math.abs(issue.y - 5) < 0.1, `at ${issue.x}, ${issue.y}`);
  assert.deepEqual(titles({ w: 24, h: 16, furniture: [['armchair', 6.5, 6, 3, 3], ['sofa', 10, 6, 7, 3], ['armchair', 13.5, 6, 3, 3]] }), ['Sofa overlaps the 2 armchairs']);
  assert.deepEqual(titles({ w: 24, h: 16, furniture: [['dining-chair', 6, 6, 1.5, 1.5], ['dining-chair', 6.1, 6, 1.5, 1.5]] }), ['Dining chair overlaps another dining chair']);
  assert.deepEqual(titles({ w: 24, h: 16, furniture: [['stairs', 8, 5, 9, 3], ['desk', 12, 6, 5, 2.5]] }).filter((t) => /overlap/.test(t)), ['Desk overlaps the stairs']);
  // Turned a little: its corner is what's in the other
  assert.deepEqual(titles({ w: 24, h: 16, furniture: [['desk', 8, 6, 5, 2.5, 45], ['bookshelf', 10.5, 7.5, 4, 1]] }).filter((t) => /overlap/.test(t)), ['Bookshelf overlaps the desk']);
});

test('what belongs together, touches, or lies underneath is not an overlap', () => {
  const none = (furniture) => assert.deepEqual(titles({ w: 24, h: 18, furniture }).filter((t) => /overlap/.test(t)), []);
  none([['dining-table', 8, 6, 6, 3.5], ['dining-chair', 7, 8, 1.5, 1.5], ['bench', 8, 4.5, 4, 1.5]]);
  none([['desk', 8, 6, 5, 2.5], ['office-chair', 8, 7.5, 2, 2], ['desk', 14, 6, 5, 2.5], ['armchair', 14, 8, 3, 3]]);
  none([['counter', 8, 2, 10, 2], ['sink-kitchen', 7, 2, 3, 2], ['stove', 10.5, 2.1, 2.5, 2.5], ['dishwasher', 4.6, 2, 2, 2], ['counter', 4, 4, 2, 6]]);
  none([['kitchen-island', 8, 6, 6, 3], ['sink-kitchen', 8, 6, 3, 2], ['bar-stool', 8, 7.6, 1.3, 1.3]]);
  none([['washer', 6, 5, 2.2, 2.5], ['dryer', 6, 5, 2.2, 2.5]]);
  none([['area-rug', 8, 6, 8, 5], ['sofa', 8, 4, 7, 3], ['chandelier', 8, 6, 2.5, 2.5], ['coffee-table', 8, 7, 4, 2]]);
  none([['sofa', 8, 4, 7, 3], ['side-table', 12.2, 4, 1.5, 1.5]]); // snug
  none([['sectional', 8, 6, 9, 7], ['coffee-table', 10, 7.5, 4, 2]]); // in the crook of it
});

test('a door is blocked by what is in front of it, on either side, and hits what is in its way', () => {
  assert.deepEqual(titles({ furniture: [['sofa', 7, 10, 7, 3]] }), ['A door in Living room is blocked']);
  assert.deepEqual(titles({ furniture: [['sofa', 7, 14, 7, 3]] }), ['A door in Room is blocked']);
  // Past the way in front of it, but where its leaf comes
  assert.deepEqual(titles({ openings: [[2, 'door', 0.5, 3]], furniture: [['dresser', 7, 8.4, 5, 2]] }).filter((t) => /all the way/.test(t)).length + titles({ openings: [[2, 'door', 0.5, 3, { swingInvert: true }]], furniture: [['dresser', 7, 8.4, 5, 2]] }).filter((t) => /all the way/.test(t)).length, 1);
  // Sliding doors don't come out into the room
  assert.deepEqual(['sliding', 'pocket', 'open'].flatMap((kind) => [true, false].flatMap((swingInvert) => titles({ openings: [[2, 'door', 0.5, 5, { kind, swingInvert }]], furniture: [['dresser', 7, 8.4, 5, 2]] }).filter((t) => /all the way/.test(t)))), []);
});

test('a way through that is too narrow is found, with about how wide it is, and one that is shut', () => {
  const wall = (gap) => ({ w: 20, h: 12, openings: [[1, 'door', 0.5, 3], [3, 'door', 0.5, 3]], furniture: [['bookshelf', 10, (11.8 - gap) / 2 + 0.2, 11.8 - gap, 1, 90]] });
  assert.deepEqual(titles(wall(3)), []);
  const [narrow, ...others] = check(wall(1.75));
  assert.equal(others.length, 0);
  assert.match(narrow.title, /^A narrow way through /);
  const width = +narrow.detail.match(/about (\d+)'/)[1] + +(narrow.detail.match(/' (\d+)"/)?.[1] || 0) / 12;
  assert.ok(Math.abs(width - 1.75) < 0.3, narrow.detail);
  assert.ok(Math.abs(narrow.x - 10) < 1.2 && narrow.y > 9, `at ${narrow.x}, ${narrow.y}`);
  assert.match(check(wall(0.3))[0].title, /^No clear way through /);
});

test('a bedroom without a window, and a room without a way in once there are doors', () => {
  assert.deepEqual(titles({ ...BEDROOM, openings: BEDROOM.openings.slice(1) }), ['Bedroom has no window']);
  assert.deepEqual(titles({ name: 'Bedroom 2' }), ['Bedroom 2 has no window']);
  assert.deepEqual(titles({ name: 'Den', openings: [] }), []); // still being drawn
});

test('what is wrong on each floor is told apart, and an empty plan has nothing wrong', () => {
  const bad = plan({ furniture: [['bookshelf', 0.2, 6, 4, 1, 90]] });
  const two = { ...bad, floors: [{ id: 'a', name: '1st floor' }, { id: 'b', name: '2nd floor', plan: bad }] };
  assert.deepEqual(checkPlan(readPlan(two)).map((i) => i.floorId), ['a', 'b']);
  assert.deepEqual(checkPlan(readPlan({ corners: [], walls: [], furniture: [], labels: [] })), []);
});

test('a big, full floor is checked quickly', () => {
  const furniture = Array.from({ length: 80 }, (_, i) => ['desk', 6 + (i % 10) * 9, 6 + Math.floor(i / 10) * 9, 5, 2.5]);
  const read = readPlan(plan({ w: 100, h: 80, furniture })), from = performance.now();
  checkPlan(read);
  const took = performance.now() - from;
  assert.ok(took < 1500, `${took} ms`);
});

test('a room reached by stairs has a way in, whether they go up or down', () => {
  const beside = plan({}), corners = [[14, 0], [28, 0], [28, 12], [14, 12]].map(([x, y], i) => ({ id: `d${i}`, x: x * 50 + 100, y: y * 50 }));
  const closed = { ...beside, corners: [...beside.corners, ...corners], walls: [...beside.walls, ...corners.map((c, i) => ({ id: `v${i}`, startId: c.id, endId: corners[(i + 1) % 4].id, openings: [] }))] };
  const said = (stairs) => checkPlan(readPlan({ ...closed, furniture: stairs ? [{ id: 's', typeId: 'stairs', name: 'Stairs', x: 1000, y: 200, width: 300, height: 150, rotation: 0, ...stairs }] : [] })).filter((i) => /no door/.test(i.title)).length;
  assert.deepEqual([said(null), said({ direction: 'up' }), said({ direction: 'down' })], [1, 0, 0]);
});

test('stairs are checked against the floor above and the floor below', () => {
  const size = { w: 40, h: 30 }, up = (x, y, turn = 0) => ['stairs', x, y, 9, 3, turn];
  const build = (furniture, downs = []) => { const p = plan({ ...size, furniture }); p.furniture.forEach((f, i) => { if (f.typeId === 'stairs') f.direction = downs.includes(i) ? 'down' : 'up'; }); return p; };
  const said = (first, second) => checkPlan(readPlan({ ...first, floors: [{ id: 'a', name: '1st floor' }, { id: 'b', name: '2nd floor', plan: second }] })).map((i) => [i.floorId, i.title, i.pieceId]);
  const top = (x, y, turn = 180) => build([up(x, y, turn)], [0]);
  // A flight and its top, and one with a bit of the bottom left out of the drawing
  assert.deepEqual(said(build([up(20, 15)]), top(20, 15)), []);
  assert.deepEqual(said(build([up(20, 15)]), build([['stairs', 21.5, 15, 6, 3, 180]], [0])), []);
  // One floor only, and stairs on past the highest floor or down from the lowest, may just not be drawn yet
  assert.deepEqual(check({ ...size, furniture: [up(20, 15)] }), []);
  assert.deepEqual(said(build([]), build([up(20, 15)])), []);
  assert.deepEqual(said(build([up(20, 15)], [0]), build([])), []);

  assert.deepEqual(said(build([up(20, 15)]), build([])), [['a', 'The stairs up have no top on 2nd floor', 'f0']]);
  assert.deepEqual(said(build([]), top(20, 15)), [['b', 'The stairs down have nothing below them on 1st floor', 'f0']]);
  assert.deepEqual(said(build([up(20, 15)]), top(24, 15)), [['b', 'The stairs down don’t line up with 1st floor', 'f0']]);
  assert.deepEqual(said(build([up(20, 15)]), top(20, 15, 0)), [['b', 'The stairs down point the wrong way', 'f0']]);
  // Two flights each have their own top, and the third has none
  assert.deepEqual(said(build([up(12, 8), up(12, 20), up(30, 14, 90)]), build([up(12, 20, 180), up(12, 8, 180)], [0, 1])), [['a', 'The stairs up have no top on 2nd floor', 'f2']]);
  // Going on up from the same place is how stairs are stacked
  assert.deepEqual(said(build([up(20, 15)]), build([up(20, 15, 180), up(20, 15)], [0])), []);

  // Over the opening: said once, whether the top is drawn there or not. A rug can go either way
  assert.deepEqual(said(build([up(20, 15)]), build([['desk', 20, 15.5, 5, 2.5]])), [['a', 'The stairs up have no top on 2nd floor', 'f0'], ['b', 'Desk is over the stairs', 'f0']]);
  assert.deepEqual(said(build([up(20, 15)]), build([['desk', 20, 15.5, 5, 2.5], up(20, 15, 180)], [1])).map(([, title]) => title), ['Desk overlaps the stairs']);
  assert.deepEqual(said(build([up(20, 15)]), build([['area-rug', 20, 18, 8, 5], up(20, 15, 180), ['desk', 20, 19, 5, 2.5]], [1])), []);
});
