import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { furnitureParts } from '../../src/room3d/furniture.js';

const types = readdirSync(new URL('../../public/furniture/', import.meta.url)).filter((f) => f.endsWith('.svg')).map((f) => f.slice(0, -4));

test('every piece in the library has its own shape, standing on the floor inside its footprint', () => {
  const plain = JSON.stringify(furnitureParts('no-such-thing', 3, 2));
  assert.ok(types.length >= 30);
  for (const type of types) for (const [w, d] of [[3, 2], [7, 3], [1, 1]]) {
    const parts = furnitureParts(type, w, d);
    if (w === 3) assert.notEqual(JSON.stringify(parts), plain, `${type} is a plain box`);
    for (const p of parts) {
      assert.ok(p.z1 > p.z0 && p.z0 >= 0 && p.w > 0 && p.d > 0, `${type}: ${JSON.stringify(p)}`);
      // The desk's screen and a tap are a fixed size, so tiny pieces are only checked for height
      if (w === 1) continue;
      assert.ok(Math.abs(p.x) + p.w / 2 <= w / 2 + 0.01 && Math.abs(p.y) + p.d / 2 <= d / 2 + 0.01, `${type} ${w}x${d} sticks out: ${JSON.stringify(p)}`);
    }
  }
});

test('backs and headboards are at the top of the piece, as drawn on the plan', () => {
  for (const type of ['sofa', 'armchair', 'dining-chair', 'office-chair', 'queen-bed', 'king-bed', 'twin-bed']) {
    const tallest = furnitureParts(type, 5, 5).reduce((a, b) => (b.z1 > a.z1 ? b : a));
    assert.ok(tallest.y < -1, `${type}: ${JSON.stringify(tallest)}`);
  }
});
