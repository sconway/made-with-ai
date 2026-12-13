// Tap to select, which outline a tap picks (src/segments.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanSegments, groupSegments, candidatesAt, nextTap, displayLabel, selectionText, maskStats, hits, surrounds,
  cutFromSurfaces, isSurface,
} from '../../src/segments.js';

const GW = 20;
const GH = 10;
/** An outline filling a rectangle of grid cells [x0, x1) × [y0, y1). */
function rect(id, label, x0, y0, x1, y1) {
  const bits = new Uint8Array(GW * GH);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) bits[y * GW + x] = 1;
  return { id, label, bits, gw: GW, gh: GH };
}
const at = (gx, gy) => [(gx + 0.5) / GW, (gy + 0.5) / GH];

test('area and box are fractions of the photo', () => {
  const { area, box } = maskStats(rect('a', 'rug', 2, 5, 12, 10).bits, GW, GH);
  assert.equal(area, 50 / 200);
  assert.deepEqual(box, { left: 0.1, top: 0.5, right: 0.6, bottom: 1 });
  assert.deepEqual(maskStats(new Uint8Array(GW * GH), GW, GH), { area: 0, box: null });
});

test('specks and the same thing found twice are dropped; the first label wins', () => {
  const segs = cleanSegments([
    rect('door-0', 'door', 0, 0, 4, 8),
    rect('cabinet-0', 'cabinet', 0, 0, 4, 8), // same outline, later prompt
    rect('pillow-0', 'pillow', 10, 2, 11, 3), // 1 of 200 cells: kept (0.5% > MIN_AREA)
    { id: 'speck', label: 'lamp', bits: (() => { const b = new Uint8Array(1000 * 1000); b[0] = 1; return b; })(), gw: 1000, gh: 1000 },
  ]);
  assert.deepEqual(segs.map((s) => s.id), ['door-0', 'pillow-0']);
  assert.ok(segs[0].area > 0 && segs[0].box);
});

test('things found more than once get a group covering all of them', () => {
  const segs = groupSegments(cleanSegments([
    rect('wall-0', 'wall', 0, 0, 8, 6),
    rect('wall-1', 'wall', 8, 0, 20, 6),
    rect('sofa-0', 'sofa', 4, 6, 16, 10),
  ]));
  const group = segs.find((s) => s.group);
  assert.equal(group.id, 'all-wall');
  assert.deepEqual(group.members, ['wall-0', 'wall-1']);
  assert.equal(group.area, 120 / 200);
  assert.ok(hits(group, ...at(2, 2)) && hits(group, ...at(15, 2)) && !hits(group, ...at(10, 8)));
  assert.equal(segs.filter((s) => s.group).length, 1); // one sofa: no group
});

test('a tap picks the smallest thing, then steps out, then lets go', () => {
  const segs = groupSegments(cleanSegments([
    rect('sofa-0', 'sofa', 2, 4, 18, 10),
    rect('pillow-0', 'pillow', 4, 4, 6, 6),
    rect('pillow-1', 'pillow', 12, 4, 14, 6),
  ]));
  const here = candidatesAt(segs, ...at(4, 4));
  assert.deepEqual(here.map((s) => s.id), ['pillow-0', 'all-pillow', 'sofa-0']);

  const selected = new Set();
  const tap = () => {
    const { remove, add } = nextTap(here, selected);
    remove.forEach((id) => selected.delete(id));
    if (add) selected.add(add);
    return [...selected];
  };
  assert.deepEqual(tap(), ['pillow-0']);
  assert.deepEqual(tap(), ['all-pillow']);
  assert.deepEqual(tap(), ['sofa-0']);
  assert.deepEqual(tap(), []);
  assert.deepEqual(tap(), ['pillow-0']);
});

/** Like rect, with holes cut where other things sit (as the model outlines a sofa under its pillows). */
function withHoles(seg, ...holes) {
  for (const h of holes) for (let i = 0; i < seg.bits.length; i++) if (h.bits[i]) seg.bits[i] = 0;
  return seg;
}

test('a sofa cut around its pillows is still the step out from a pillow, and comes with them', () => {
  const p0 = rect('pillow-0', 'pillow', 4, 5, 6, 7);
  const p1 = rect('pillow-1', 'pillow', 12, 5, 14, 7);
  const sofa = withHoles(rect('sofa-0', 'sofa', 2, 4, 18, 10), p0, p1);
  const segs = groupSegments(cleanSegments([sofa, p0, p1, rect('wall-0', 'wall', 0, 0, 20, 4)]));
  const [s, q0] = ['sofa-0', 'pillow-0'].map((id) => segs.find((x) => x.id === id));
  assert.ok(surrounds(s, q0));
  assert.ok(!surrounds(q0, s));
  const here = candidatesAt(segs, ...at(4, 5));
  assert.deepEqual(here.map((c) => c.id), ['pillow-0', 'all-pillow', 'sofa-0+on']);
  const withPillows = here[2];
  assert.equal(displayLabel(withPillows), 'Sofa');
  assert.deepEqual(withPillows.members, ['sofa-0', 'pillow-0', 'pillow-1']);
  assert.equal(withPillows.area, (16 * 6) / 200);
  // Tapping the sofa itself is the sofa alone.
  assert.deepEqual(candidatesAt(segs, ...at(9, 8)).map((c) => c.id), ['sofa-0']);
});

test('a pillow resting on a pillow on the sofa is on the sofa too', () => {
  const p0 = rect('pillow-0', 'pillow', 4, 5, 7, 8);
  const p1 = rect('pillow-1', 'pillow', 1, 5, 4, 8); // against p0 and the photo's edge, barely touching the sofa
  const sofa = withHoles(rect('sofa-0', 'sofa', 3, 4, 18, 10), p0, p1);
  const segs = cleanSegments([sofa, p0, p1]);
  const s = segs.find((x) => x.id === 'sofa-0');
  assert.ok(!surrounds(s, segs.find((x) => x.id === 'pillow-1')));
  const up = candidatesAt(segs, ...at(5, 6)).find((c) => c.id === 'sofa-0+on');
  assert.deepEqual(up.members, ['sofa-0', 'pillow-0', 'pillow-1']);
});

test('a wall around a picture is the step out, alone', () => {
  const art = rect('artwork-0', 'artwork', 8, 1, 11, 3);
  const wall = withHoles(rect('wall-0', 'wall', 0, 0, 20, 6), art);
  const segs = cleanSegments([wall, art]);
  assert.deepEqual(candidatesAt(segs, ...at(9, 2)).map((c) => c.id), ['artwork-0', 'wall-0']);
});

test('tapping something else adds it; nothing under the tap does nothing', () => {
  const segs = cleanSegments([rect('rug-0', 'rug', 0, 6, 10, 10), rect('lamp-0', 'lamp', 15, 0, 17, 6)]);
  const selected = new Set(['rug-0']);
  assert.deepEqual(nextTap(candidatesAt(segs, ...at(16, 2)), selected), { remove: [], add: 'lamp-0' });
  assert.deepEqual(nextTap(candidatesAt(segs, ...at(12, 2)), selected), { remove: [], add: null });
  assert.deepEqual(candidatesAt(segs, 1.2, 0.5), []);
});

test('names read naturally', () => {
  assert.equal(displayLabel({ label: 'sofa' }), 'Sofa');
  assert.equal(displayLabel({ label: 'wall', group: true }), 'All walls');
  assert.equal(displayLabel({ label: 'shelf', group: true }), 'All shelves');
  assert.equal(selectionText([]), '');
  assert.equal(selectionText(['Sofa']), 'Sofa');
  assert.equal(selectionText(['Sofa', 'All walls']), 'Sofa and all walls');
  assert.equal(selectionText(['Sofa', 'Rug', 'Lamp']), 'Sofa, rug and lamp');
  assert.equal(selectionText(['Sofa', 'Sofa']), 'Sofa');
  assert.equal(selectionText(['A', 'B', 'C', 'D']), '4 things');
});

test('a wall loses the door and the print in front of it, but not a thing that is the wall under another name', () => {
  const segs = cleanSegments([
    rect('wall-0', 'wall', 0, 0, 20, 6),
    rect('floor-0', 'floor', 0, 6, 20, 10),
    rect('door-0', 'door', 8, 1, 12, 6), // in the wall
    rect('artwork-0', 'artwork', 2, 1, 4, 3), // on the wall
    rect('cabinet-0', 'cabinet', 0, 0, 16, 6), // most of the wall: a mislabel, not in front of it
    rect('rug-0', 'rug', 4, 7, 16, 10), // on the floor
  ]);
  const cut = cutFromSurfaces(segs);
  const wall = cut.find((s) => s.id === 'wall-0');
  assert.deepEqual(wall.cut, ['door-0', 'artwork-0']);
  assert.ok(!hits(wall, ...at(10, 3)), 'the door is not the wall');
  assert.ok(!hits(wall, ...at(3, 2)), 'nor the print');
  assert.ok(hits(wall, ...at(17, 3)));
  assert.equal(wall.area, (120 - 20 - 4) / 200);
  assert.deepEqual(cut.find((s) => s.id === 'floor-0').cut, ['rug-0']);
  // Things are left as they were, and the originals aren't changed.
  assert.equal(cut.find((s) => s.id === 'door-0'), segs.find((s) => s.id === 'door-0'));
  assert.ok(hits(segs.find((s) => s.id === 'wall-0'), ...at(10, 3)));
  // "All walls" is made of the cut walls; with no things there's nothing to cut.
  assert.equal(isSurface('wall') && !isSurface('door'), true);
  assert.equal(cutFromSurfaces(segs.filter((s) => isSurface(s.label)))[0], segs[0]);
});

test('a door frame on a wall is cut out of it, kept apart from the door, and can be tapped on its own', () => {
  const wall = rect('wall-0', 'wall', 0, 0, 20, 8);
  const door = rect('door-0', 'door', 9, 2, 13, 8);
  // The casing: a ring one cell wide around the door, open at the floor.
  const frame = rect('door frame-0', 'door frame', 8, 1, 14, 8);
  for (let y = 2; y < 8; y++) for (let x = 9; x < 13; x++) frame.bits[y * GW + x] = 0;
  const segs = cutFromSurfaces(cleanSegments([wall, door, frame]));
  assert.deepEqual(segs.map((s) => s.id), ['wall-0', 'door-0', 'door frame-0'], 'not the door found twice');
  const cut = segs.find((s) => s.id === 'wall-0');
  assert.deepEqual(cut.cut, ['door-0', 'door frame-0']);
  assert.ok(!hits(cut, ...at(8, 4)), 'the casing beside the door is not wall');
  assert.ok(!hits(cut, ...at(10, 1)), 'nor the head above it');
  assert.ok(hits(cut, ...at(5, 4)));
  assert.equal(displayLabel(segs[2]), 'Door frame');
});
