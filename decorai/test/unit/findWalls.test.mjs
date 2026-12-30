import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findWalls } from '../../src/findWalls.js';

const W = 1000, H = 750;
/** A picture with these boxes painted on it in turn: [left, top, right, bottom, shade]. */
function paint(boxes, light = () => 1) {
  const data = new Uint8ClampedArray(W * H * 4).fill(255);
  const shades = new Uint8Array(W * H).fill(245);
  for (const [x0, y0, x1, y1, shade] of boxes) for (let y = Math.max(0, y0); y < Math.min(H, y1); y++) shades.fill(shade, y * W + x0, y * W + x1);
  for (let i = 0; i < shades.length; i++) data.fill(shades[i] * light(i % W, Math.floor(i / W)), i * 4, i * 4 + 3);
  return { data, width: W, height: H };
}
const level = (y, a, b, t, shade = 20) => [a, y - t / 2, b, y + t / 2, shade];
const upright = (x, a, b, t, shade = 20) => [x - t / 2, a, x + t / 2, b, shade];
/** An outline 100-900 across and 100-600 down with a wall down the middle, `t` thick. */
const house = (t, shade) => [level(100, 100 - t / 2, 900 + t / 2, t, shade), level(600, 100 - t / 2, 900 + t / 2, t, shade), upright(100, 100, 600, t, shade), upright(900, 100, 600, t, shade), upright(500, 100, 600, t, shade)];
const outline = (x0, y0, x1, y1, t = 2, shade = 90) => [level(y0, x0, x1, t, shade), level(y1, x0, x1, t, shade), upright(x0, y0, y1, t, shade), upright(x1, y0, y1, t, shade)];
const HOUSE = ['100,100-100,600', '100,100-900,100', '100,600-900,600', '500,100-500,600', '900,100-900,600'];
/** Walls as text, ends to the nearest 10. */
const said = (walls) => walls.map((w) => [[w.x1, w.y1], [w.x2, w.y2]].map((p) => p.map((n) => Math.round(n / 10) * 10).join()).join('-')).sort();

test('solid walls are found along their middles, with how thick they are', () => {
  for (const shade of [20, 130]) {
    const walls = findWalls(paint(house(12, shade)));
    assert.deepEqual(said(walls), HOUSE);
    for (const w of walls) assert.ok(Math.abs(w.thickness - 12) <= 1, `${w.thickness} thick`);
  }
});

test('a filled wall with an outline is as thick as from the middle of one line to the middle of the other', () => {
  // 14 pixels of ink with a line 2 wide on each side, so 12 from face to face
  const walls = findWalls(paint([...house(14, 10), ...house(10, 110), ...outline(200, 250, 330, 330, 2, 90)]));
  assert.deepEqual(said(walls), HOUSE);
  for (const w of walls) assert.ok(Math.abs(w.thickness - 12) <= 0.6, `${w.thickness} thick`);
});

test('ends meet exactly, so rooms close', () => {
  const walls = findWalls(paint(house(12)));
  const [left, top] = [walls.find((w) => w.x1 === w.x2 && w.x1 < 200), walls.find((w) => w.y1 === w.y2 && w.y1 < 200)];
  assert.equal(top.x1, left.x1);
  assert.equal(left.y1, top.y1);
});

test('a wall drawn as two lines is one wall, and stairs aren’t walls', () => {
  const stairs = Array.from({ length: 12 }, (_, i) => level(200 + i * 20, 180, 260, 2));
  const walls = findWalls(paint([...house(16), ...house(12, 245), ...stairs, ...outline(180, 200, 260, 420)]));
  assert.deepEqual(said(walls), HOUSE);
  for (const w of walls) assert.ok(Math.abs(w.thickness - 16) <= 2, `${w.thickness} thick`);
});

test('a wall is as thick as most of it, not as the window that’s its longest piece', () => {
  // Between its other walls and beside the window it's in three pieces, and the window's line is close to one side
  const window = [upright(900, 180, 400, 12, 245), upright(893, 180, 400, 2, 60), upright(900, 180, 400, 2, 60), upright(907, 180, 400, 2, 60)];
  const walls = findWalls(paint([...house(16), ...house(12, 245), ...window]));
  assert.deepEqual(said(walls), HOUSE);
  for (const w of walls) assert.ok(Math.abs(w.thickness - 16) <= 2, `${w.thickness} thick`);
});

test('single lines count as walls when there’s nothing thicker, without a thickness', () => {
  const walls = findWalls(paint([...house(4), ...outline(200, 250, 330, 330, 2, 110)]));
  assert.deepEqual(said(walls), HOUSE);
  assert.ok(walls.every((w) => w.thickness === null));
});

test('a wall goes on across a door or a window, but not across a corridor', () => {
  const door = [494, 300, 506, 370, 245], window = [250, 94, 350, 106, 245], panes = [level(96, 250, 350, 2, 60), level(104, 250, 350, 2, 60)];
  assert.deepEqual(said(findWalls(paint([...house(12), door, window, ...panes]))), HOUSE);
  // Two rooms' walls in a row with a corridor between them
  const corridor = [...house(12).slice(0, 4), upright(460, 100, 600, 12), upright(540, 100, 600, 12), level(350, 100, 460, 12), level(350, 540, 900, 12)];
  const across = said(findWalls(paint(corridor))).filter((w) => /,350-/.test(w));
  assert.deepEqual(across, ['100,350-460,350', '540,350-900,350']);
});

test('furniture, names and a photo’s shadows are left out', () => {
  const things = [...outline(180, 200, 320, 290), ...outline(600, 380, 760, 470), ...outline(610, 390, 750, 460), ...Array.from({ length: 12 }, (_, i) => [650 + i * 9, 250, 653 + i * 9, 262, 40])];
  assert.deepEqual(said(findWalls(paint([...house(12), ...things], (x, y) => 0.55 + 0.45 * (x / W + y / H) / 2))), HOUSE);
});

test('nothing is found on a blank sheet or a page of text', () => {
  assert.deepEqual(findWalls(paint([])), []);
  const text = Array.from({ length: 900 }, (_, i) => [80 + i % 45 * 18, 80 + Math.floor(i / 45) * 28, 80 + i % 45 * 18 + 4 + i * 7 % 9, 92 + Math.floor(i / 45) * 28, 30]);
  assert.deepEqual(findWalls(paint(text)), []);
});

/** Boxes for a line or an arc, drawn as dots. */
const dots = (n, spot, shade = 60) => Array.from({ length: n }, (_, i) => { const [x, y] = spot(i / (n - 1)).map(Math.round); return [x - 1, y - 1, x + 1, y + 1, shade]; });
/** A door in a wall: `hinge` and `jamb` are its two sides, `out` the way it opens. */
const door = ([hx, hy], [jx, jy], [ox, oy]) => {
  const wide = Math.hypot(jx - hx, jy - hy), [ux, uy] = [(jx - hx) / wide, (jy - hy) / wide];
  return [...dots(120, (t) => [hx + ox * wide * t, hy + oy * wide * t]), ...dots(200, (t) => { const a = t * Math.PI / 2; return [hx + wide * (ux * Math.cos(a) + ox * Math.sin(a)), hy + wide * (uy * Math.cos(a) + oy * Math.sin(a))]; })];
};
const openings = (walls) => walls.flatMap((w) => w.openings.map((o) => `${o.type}${o.type === 'door' ? ` ${o.hinge} ${o.side}` : ''} ${Math.round(o.a / 5) * 5}-${Math.round(o.b / 5) * 5}`)).sort();

test('doors are found with the side they’re hinged on and the way they open', () => {
  const boxes = [...house(12), [200, 92, 270, 108, 245], ...door([200, 100], [270, 100], [0, 1]), [650, 592, 720, 608, 245], ...door([720, 600], [650, 600], [0, -1]),
    [492, 200, 508, 270, 245], ...door([500, 270], [500, 200], [1, 0]), [92, 400, 108, 470, 245], ...door([100, 400], [100, 470], [-1, 0])];
  const walls = findWalls(paint(boxes));
  assert.deepEqual(said(walls), HOUSE);
  assert.deepEqual(openings(walls), ['door a -1 400-470', 'door a 1 200-270', 'door b -1 650-720', 'door b 1 200-270']);
});

test('windows are found in solid, double and single walls, and a plain gap is an opening', () => {
  const gap = [200, 90, 320, 110, 245], panes = [level(97, 200, 320, 2, 60), level(103, 200, 320, 2, 60)];
  assert.deepEqual(openings(findWalls(paint([...house(12), gap, ...panes]))), ['window 200-320']);
  assert.deepEqual(openings(findWalls(paint([...house(12), gap]))), ['opening 200-320']);
  assert.deepEqual(openings(findWalls(paint([...house(16), ...house(12, 245), level(100, 200, 320, 2, 60)]))), ['window 200-320']);
  assert.deepEqual(openings(findWalls(paint([...house(4), level(94, 200, 320, 2, 60), level(106, 200, 320, 2, 60)]))), ['window 200-320']);
});

test('a door right beside a corner is found, and closes its room', () => {
  const walls = findWalls(paint([...house(12), level(350, 500, 900, 12), [506, 342, 576, 358, 245], ...door([506, 350], [576, 350], [0, 1])]));
  assert.ok(said(walls).includes('500,350-900,350'));
  assert.deepEqual(openings(walls), ['door a 1 505-575']);
});

test('doors in pale colors and frames are found, and a window sharing a door’s gap', () => {
  // Orange and yellow, as CAD drawings print them: light as paper in black and white
  const tint = (boxes, color) => boxes.map(([x0, y0, x1, y1]) => [x0, y0, x1, y1, color]);
  const colored = (boxes) => {
    const plain = boxes.map((b) => (Array.isArray(b[4]) ? [...b.slice(0, 4), 245] : b)), picture = paint(plain);
    for (const [x0, y0, x1, y1, color] of boxes) if (Array.isArray(color)) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) color.forEach((c, i) => { picture.data[(y * W + x) * 4 + i] = c; });
    return picture;
  };
  const ORANGE = [255, 200, 140], YELLOW = [255, 255, 40];
  const framed = [[194, 92, 276, 108, 245], ...tint(door([200, 100], [270, 100], [0, 1]), ORANGE)];
  const shared = [[492, 200, 508, 390, 245], ...tint([[495, 200, 497, 300], [503, 200, 505, 300]], YELLOW), ...tint(door([500, 384], [500, 316], [1, 0]), ORANGE)];
  const walls = findWalls(colored([...house(12), ...framed, ...shared]));
  assert.deepEqual(said(walls), HOUSE);
  const found = walls.flatMap((w) => w.openings).sort((p, q) => p.a - q.a);
  assert.deepEqual(found.map((o) => [o.type, o.hinge, o.side].filter(Boolean).join(' ')), ['door a 1', 'window', 'door b 1']);
  assert.ok(Math.abs(found[0].leaf - 70) < 2.5 && Math.abs(found[2].leaf - 68) < 2.5, `leaves ${found[0].leaf} and ${found[2].leaf}`); // without the frame
  found.forEach((o, i) => { const [a, b] = [[197, 273], [200, 303], [313, 387]][i]; assert.ok(Math.abs(o.a - a) < 9 && Math.abs(o.b - b) < 9, `${o.type} ${o.a}-${o.b}`); });
});

test('faint doors in a grainy photo are found, and lettering near a wall isn’t one', () => {
  const FAINT = 218, faint = (boxes) => boxes.map(([x0, y0, x1, y1]) => [x0, y0, x1, y1, FAINT]);
  const picture = paint([...house(12), [200, 92, 270, 108, 245], ...faint(door([200, 100], [270, 100], [0, 1])),
    ...[0, 1, 2, 3].map((i) => [150 + i * 14, 330, 160 + i * 14, 341])]);
  for (let i = 0, seed = 7; i < W * H; i++) { seed = (seed * 1103515245 + 12345) % 2147483648; const by = (seed / 2147483648 - 0.5) * 14; for (let c = 0; c < 3; c++) picture.data[i * 4 + c] += by; }
  const walls = findWalls(picture);
  assert.deepEqual(said(walls), HOUSE);
  assert.deepEqual(walls.flatMap((w) => w.openings).map((o) => [o.type, o.hinge, o.side].join(' ')), ['door a 1']);
});

test('a wall whose end is covered by a mark still meets the next one', () => {
  const walls = findWalls(paint([...house(12), [490, 572, 510, 594, 245]]));
  assert.deepEqual(said(walls), HOUSE);
  const [middle, bottom] = [walls.find((w) => w.x1 === w.x2 && w.x1 > 400 && w.x1 < 600), walls.find((w) => w.y1 === w.y2 && w.y1 > 500)];
  assert.equal(middle.y2, bottom.y1);
});

test('two leaves that meet in the middle are one double door, opening the way they’re drawn', () => {
  const pair = (y, side) => [...door([200, y], [260, y], [0, side]), ...door([320, y], [260, y], [0, side])];
  const walls = findWalls(paint([...house(12), [200, 92, 320, 108, 245], ...pair(100, 1), [650, 592, 720, 608, 245], ...door([650, 600], [720, 600], [0, -1])]));
  assert.deepEqual(said(walls), HOUSE);
  const [two, one] = walls.flatMap((w) => w.openings).sort((p, q) => p.a - q.a);
  assert.deepEqual([two.type, two.double, two.side, two.leaf], ['door', true, 1, null]);
  assert.ok(Math.abs(two.a - 200) < 4 && Math.abs(two.b - 320) < 4);
  assert.deepEqual([one.type, one.double, one.side], ['door', false, -1]);
});

test('a plain gap is an opening, wide or not, but not where lettering covers a wall, between two rooms’ corners, or at a wall’s free end', () => {
  const across = level(350, 100, 500, 12), at = (...boxes) => openings(findWalls(paint([...house(12), across, ...boxes])));
  assert.deepEqual(at([200, 340, 380, 360, 245]), ['opening 200-380']);
  assert.deepEqual(at([200, 340, 290, 360, 245], ...[0, 1, 2, 3, 4].map((i) => [204 + i * 17, 342, 214 + i * 17, 358])), []);
  // The wall stops in the room
  assert.deepEqual(at([350, 340, 494, 360, 245]), []);
  const walls = findWalls(paint([...house(12), across, [200, 340, 380, 360, 245]]));
  assert.ok(said(walls).includes('100,350-500,350'));
  // Rooms either side of a hall: their top walls line up, and the hall is open
  const hall = [upright(400, 100, 350, 12), upright(500, 100, 350, 12), level(350, 100, 406, 12), level(350, 494, 900, 12)];
  assert.deepEqual(openings(findWalls(paint([level(100, 94, 906, 12), level(600, 94, 906, 12), upright(100, 100, 600, 12), upright(900, 100, 600, 12), ...hall]))), []);
});
