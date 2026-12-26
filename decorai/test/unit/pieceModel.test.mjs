// Rotate's 3D copies: making one (lib/pieceModel.js) and reading it (src/pieceModel.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makePieceModel } from '../../lib/pieceModel.js';
import { readGlb, matchCurve, wrapAngle } from '../../src/pieceModel.js';
import { boxGlb } from '../boxGlb.mjs';

const json = (body, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body });
const file = (buf) => ({ ok: true, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) });
/** Replicate, answering with these predictions in turn. */
function replicate(states, model = boxGlb()) {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, opts });
    if (url === 'https://replicate.delivery/m.glb') return file(model);
    if (url.endsWith('/cancel')) return json({});
    return json({ urls: { get: 'https://api.replicate.com/p/1', cancel: 'https://api.replicate.com/p/1/cancel' }, ...states[Math.min(calls.filter((c) => !c.url.endsWith('/cancel')).length, states.length) - 1] });
  };
  return { calls, fetchImpl };
}
const make = (fetchImpl, o = {}) => makePieceModel({ picture: 'data:image/png;base64,AAAA', apiKey: 'k', fetchImpl, pollMs: 1, ...o });
const DONE = { status: 'succeeded', output: { model_file: 'https://replicate.delivery/m.glb' } };

test('starts one, waits for it, and hands back the file', async () => {
  const { fetchImpl, calls } = replicate([{ status: 'starting' }, { status: 'processing' }, DONE]);
  assert.match(await make(fetchImpl), /^data:model\/gltf-binary;base64,Z2xURg/);
  assert.deepEqual(JSON.parse(calls[0].opts.body).input.images, ['data:image/png;base64,AAAA']);
  assert.equal(calls.filter((c) => c.opts.method === 'POST').length, 1);
  assert.equal(calls.at(-1).opts.headers, undefined, 'the key does not go to the file host');
});

test('a failure, or something that is not a model, is an error', async () => {
  await assert.rejects(make(replicate([{ status: 'failed', error: 'out of memory' }]).fetchImpl), /out of memory/);
  await assert.rejects(make(replicate([{ status: 'succeeded', output: {} }]).fetchImpl), /no model/);
  await assert.rejects(make(replicate([DONE], Buffer.from('<html>')).fetchImpl), /not a model/);
});

test('one that takes too long is canceled, so it is not paid for to the end', async () => {
  const { fetchImpl, calls } = replicate([{ status: 'processing' }]);
  await assert.rejects(make(fetchImpl, { timeoutMs: 10 }), { name: 'TimeoutError' });
  assert.ok(calls.some((c) => c.url.endsWith('/cancel') && c.opts.method === 'POST'));
});

test('reads the mesh', () => {
  const b = boxGlb([2, 1, 0.5]);
  const g = readGlb(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
  assert.equal(g.position.length, 24);
  assert.equal(g.index.length, 36);
  assert.equal(Math.max(...g.position), 1);
  assert.equal(g.image, null);
  assert.throws(() => readGlb(new ArrayBuffer(40)), /not a model/);
});

test('matchCurve lightens a copy that came out dark, and never turns the order round', () => {
  const dark = Array.from({ length: 200 }, (_, i) => 10 + i * 0.2), light = dark.map((v) => v * 3);
  const c = matchCurve(dark, light);
  assert.ok(Math.abs(c[30] - 90) <= 4, `${c[30]}`);
  for (let i = 1; i < 256; i++) assert.ok(c[i] >= c[i - 1]);
  assert.equal(matchCurve([1], [2])[77], 77, 'too little to go by');
});

test('wrapAngle', () => {
  assert.deepEqual([0, 190, -190, 360, 540].map(wrapAngle), [0, -170, 170, 0, -180]);
});
