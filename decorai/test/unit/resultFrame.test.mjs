// Every version in the original photo's shape (src/resultFrame.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { conformPlan, SAME_SHAPE_TOLERANCE, MAX_TRIM } from '../../src/resultFrame.js';

test('a result already in the photo\'s shape is left as it is, whatever its size', () => {
  assert.equal(conformPlan({ width: 1024, height: 768 }, { width: 2000, height: 1500 }), null);
  assert.equal(conformPlan({ width: 2000, height: 1500 }, { width: 2000, height: 1500 }), null);
  // 1000x667 and 3:2 are the same shape, give or take a pixel.
  assert.equal(conformPlan({ width: 1536, height: 1024 }, { width: 1000, height: 667 }), null);
});

test('a wider result loses an even strip from each side, and is drawn at the photo\'s size', () => {
  const plan = conformPlan({ width: 1184, height: 864 }, { width: 2000, height: 1500 });
  assert.deepEqual({ ...plan, trim: undefined }, { sx: 16, sy: 0, sw: 1152, sh: 864, width: 2000, height: 1500, trim: undefined });
  assert.ok(plan.trim > SAME_SHAPE_TOLERANCE && plan.trim < MAX_TRIM);
});

test('a taller result loses an even strip from top and bottom', () => {
  const plan = conformPlan({ width: 864, height: 1184 }, { width: 1500, height: 2000 });
  assert.equal(plan.sx, 0);
  assert.equal(plan.sw, 864);
  assert.equal(plan.sh, 1152);
  assert.equal(plan.sy, 16);
  assert.equal(plan.width, 1500);
  assert.equal(plan.height, 2000);
});

test('the crop is in the photo\'s shape', () => {
  for (const [result, frame] of [
    [{ width: 1344, height: 768 }, { width: 1600, height: 1000 }],   // 16:9 for a 16:10 photo
    [{ width: 1248, height: 832 }, { width: 2048, height: 1536 }],   // 3:2 for a 4:3 photo
    [{ width: 896, height: 1152 }, { width: 1536, height: 2048 }],   // 7:9 for a 3:4 photo
  ]) {
    const plan = conformPlan(result, frame);
    assert.ok(plan, `${result.width}x${result.height} is conformed`);
    assert.ok(Math.abs(plan.sw / plan.sh - frame.width / frame.height) < 0.002);
    assert.ok(plan.sx >= 0 && plan.sy >= 0 && plan.sx + plan.sw <= result.width && plan.sy + plan.sh <= result.height);
  }
});

test('a result in a very different shape is not cut down', () => {
  assert.equal(conformPlan({ width: 1024, height: 1024 }, { width: 2000, height: 1500 }), null);
  assert.equal(conformPlan({ width: 768, height: 1024 }, { width: 2000, height: 1500 }), null);
});

test('a missing or broken size changes nothing', () => {
  assert.equal(conformPlan(null, { width: 10, height: 10 }), null);
  assert.equal(conformPlan({ width: 0, height: 10 }, { width: 10, height: 10 }), null);
  assert.equal(conformPlan({ width: 10, height: 10 }, { width: NaN, height: 10 }), null);
});
