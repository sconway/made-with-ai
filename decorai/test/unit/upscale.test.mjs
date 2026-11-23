// The HD button's server rules: a pinned model, a capped factor, and no
// free design spent (server.js /replicate/predictions).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { UPSCALE_MODEL, UPSCALE_MAX_SCALE, isUpscale, upscaleInput } from '../../lib/upscale.js';

test('the model is pinned to a version (the bare name only works for official models)', () => {
  assert.match(UPSCALE_MODEL, /^nightmareai\/real-esrgan:[0-9a-f]{64}$/);
  assert.equal(isUpscale(UPSCALE_MODEL), true);
  assert.equal(isUpscale('nightmareai/real-esrgan'), false);
  assert.equal(isUpscale('google/nano-banana'), false);
});

test('the browser and the server name the same version', () => {
  const client = readFileSync(new URL('../../src/main.js', import.meta.url), 'utf8');
  assert.ok(client.includes(`'${UPSCALE_MODEL}'`), 'src/main.js sends UPSCALE_MODEL');
});

test('the factor is capped at 2x and face enhancement stays off', () => {
  assert.equal(UPSCALE_MAX_SCALE, 2);
  assert.deepEqual(upscaleInput({ image: 'data:x', scale: 10, face_enhance: true }), { image: 'data:x', scale: 2, face_enhance: false });
  assert.deepEqual(upscaleInput({ image: 'data:x', scale: 1.5 }), { image: 'data:x', scale: 1.5, face_enhance: false });
  for (const scale of [undefined, 0, -3, 'lots', NaN]) {
    assert.equal(upscaleInput({ image: 'data:x', scale }).scale, 2, String(scale));
  }
  // Nothing else the browser sends goes through.
  assert.deepEqual(Object.keys(upscaleInput({ image: 'i', extra: 'x' })).sort(), ['face_enhance', 'image', 'scale']);
  assert.deepEqual(upscaleInput(null), { image: undefined, scale: 2, face_enhance: false });
});

test('an upscale is allowed for accounts, but not for the pre-signup run, and spends no free design', () => {
  const server = readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
  const anonList = server.slice(server.indexOf('const ANON_ALLOWED_MODELS'), server.indexOf(']);', server.indexOf('const ANON_ALLOWED_MODELS')));
  assert.ok(!/real-esrgan|UPSCALE_MODEL/.test(anonList), 'not on the anonymous list');
  assert.match(server, /UPSCALE_MODEL, \/\/ the result's HD button/, 'on the allowlist');
  assert.match(server, /else if \(!isUpscale\(requestedVersion\)\) \{[\s\S]{0,400}reserveFreeDailyGeneration/, 'free slot skipped for upscales');
});
