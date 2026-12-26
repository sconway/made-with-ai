// Tap to select, the server's half (lib/segment.js): reading the model's zips
// and running every prompt at once. Fetch is faked: no model is called.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { readZip, segmentImage, promptsFor, SEGMENT_PROMPTS, SURFACE_PROMPTS, THING_PROMPTS, SEGMENT_MODEL_VERSION, MAX_MASKS_PER_PROMPT } from '../../lib/segment.js';

/** A zip as the model writes it: local headers, no data descriptors. */
function zip(files, { deflate = true } = {}) {
  const parts = [];
  for (const { name, data } of files) {
    const body = deflate ? deflateRawSync(data) : data;
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(0, 6);
    head.writeUInt16LE(deflate ? 8 : 0, 8);
    head.writeUInt32LE(body.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(Buffer.byteLength(name), 26);
    head.writeUInt16LE(0, 28);
    parts.push(head, Buffer.from(name), body);
  }
  // A central directory record follows in real zips; the reader stops at it.
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  parts.push(end);
  return Buffer.concat(parts);
}

const png = (n) => Buffer.from(`\x89PNG fake mask ${n}`);

test('reads stored and deflated entries, in order, and stops at the directory', () => {
  for (const deflate of [true, false]) {
    const files = readZip(zip([{ name: 'mask_000.png', data: png(0) }, { name: 'mask_001.png', data: png(1) }], { deflate }));
    assert.deepEqual(files.map((f) => f.name), ['mask_000.png', 'mask_001.png']);
    assert.equal(files[1].data.toString(), png(1).toString());
  }
  assert.deepEqual(readZip(Buffer.alloc(0)), []);
  assert.deepEqual(readZip(Buffer.from('not a zip at all, just text')), []);
});

/** A fake Replicate: each prompt's prediction succeeds with a zip of `found[prompt]` masks. */
function fakeReplicate(found, { fail = [], slow = [] } = {}) {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, opts });
    if (url === 'https://api.replicate.com/v1/predictions') {
      const { version, input } = JSON.parse(opts.body);
      assert.equal(version, SEGMENT_MODEL_VERSION);
      assert.equal(input.mask_only, true);
      assert.equal(input.return_zip, true);
      const p = input.prompt;
      if (fail.includes(p)) return { ok: true, json: async () => ({ status: 'failed', error: 'boom' }) };
      if (slow.includes(p)) return { ok: true, json: async () => ({ status: 'processing', urls: { get: `https://api.replicate.com/v1/predictions/${p}` } }) };
      return { ok: true, json: async () => ({ status: 'succeeded', output: `https://replicate.delivery/x/${p}.zip` }) };
    }
    if (url.startsWith('https://api.replicate.com/v1/predictions/')) {
      const p = url.split('/').pop();
      return { ok: true, json: async () => ({ status: 'succeeded', output: `https://replicate.delivery/x/${p}.zip` }) };
    }
    const p = url.split('/').pop().replace('.zip', '');
    const n = found[p] || 0;
    const body = zip(Array.from({ length: n }, (_, i) => ({ name: `mask_${String(i).padStart(3, '0')}.png`, data: png(i) })));
    return { ok: true, arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.length) };
  };
  return { fetchImpl, calls };
}

test('runs every prompt and labels each mask with its prompt', async () => {
  const { fetchImpl, calls } = fakeReplicate({ wall: 3, sofa: 1 }, { slow: ['floor'] });
  const { masks, failed } = await segmentImage({ image: 'data:image/jpeg;base64,AAAA', apiKey: 'k', fetchImpl, prompts: ['wall', 'floor', 'sofa', 'bed'] });
  assert.deepEqual(failed, []);
  assert.deepEqual(masks.map((m) => m.label), ['wall', 'wall', 'wall', 'sofa']);
  assert.ok(masks.every((m) => m.png.startsWith('data:image/png;base64,')));
  assert.equal(calls.filter((c) => c.url === 'https://api.replicate.com/v1/predictions').length, 4);
  assert.ok(calls.every((c) => !c.opts.headers || c.opts.headers.Authorization === 'Token k'));
});

test('a failed prompt is left out and named; the rest still come back', async () => {
  const { fetchImpl } = fakeReplicate({ wall: 2, sofa: 1 }, { fail: ['sofa'] });
  const { masks, failed } = await segmentImage({ image: 'data:image/jpeg;base64,AAAA', apiKey: 'k', fetchImpl, prompts: ['wall', 'sofa'] });
  assert.deepEqual(failed, ['sofa']);
  assert.equal(masks.length, 2);
});

test('caps the masks per prompt, and the default prompts start with the surfaces', async () => {
  const { fetchImpl } = fakeReplicate({ artwork: MAX_MASKS_PER_PROMPT + 5 });
  const { masks } = await segmentImage({ image: 'data:image/jpeg;base64,AAAA', apiKey: 'k', fetchImpl, prompts: ['artwork'] });
  assert.equal(masks.length, MAX_MASKS_PER_PROMPT);
  assert.deepEqual(SEGMENT_PROMPTS.slice(0, 3), ['wall', 'floor', 'ceiling']);
});

test('the surfaces can be asked for first, then the things; anything else asks for all', () => {
  assert.deepEqual(promptsFor('surfaces'), ['wall', 'floor', 'ceiling']);
  assert.deepEqual(promptsFor('things'), THING_PROMPTS);
  assert.deepEqual(promptsFor(undefined), SEGMENT_PROMPTS);
  assert.deepEqual(promptsFor('nonsense'), SEGMENT_PROMPTS);
  assert.ok(promptsFor('arrange').includes('ottoman'));
  assert.ok(promptsFor('arrange').every((p) => !SEGMENT_PROMPTS.includes(p)), 'Rearrange asks only for what the others leave out');
  assert.deepEqual([...SURFACE_PROMPTS, ...THING_PROMPTS], SEGMENT_PROMPTS);
  assert.equal(new Set(SEGMENT_PROMPTS).size, SEGMENT_PROMPTS.length);
});
