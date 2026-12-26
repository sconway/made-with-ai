import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createImageProviders } from '../../lib/imageProviders.js';

const room = { buffer: readFileSync(new URL('../../public/samples/lounge-before.jpg', import.meta.url)), mime: 'image/jpeg' };
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
function setup(answer) {
  const calls = [];
  const providers = createImageProviders({
    fetchImpl: async (url, options = {}) => { calls.push({ url, ...options }); return answer; },
    openaiModel: 'gpt-image-test', longTimeoutMs: 180000, keys: () => ({ openai: 'OK', replicate: 'RK' }),
  });
  return { providers, calls };
}

test('a premium edit asks for a JPEG in the photo\'s shape, with the reference second', async () => {
  const { providers, calls } = setup(reply({ data: [{ b64_json: Buffer.from('pic').toString('base64') }] }));
  const out = await providers.openaiEdit({ images: [room, room], prompt: 'P', format: 'jpg' });
  assert.equal(out.buffer.toString(), 'pic');
  assert.equal(out.mime, 'image/jpeg');
  const form = calls[0].body;
  assert.equal(form.get('output_format'), 'jpeg');
  assert.equal(form.getAll('image[]').length, 2);
  assert.match(form.get('size'), /^\d+x\d+$/);
  assert.equal(calls[0].timeoutMs, 180000);
});

test('an area edit stays a PNG', async () => {
  const { providers, calls } = setup(reply({ data: [{ b64_json: 'AAAA' }] }));
  assert.equal((await providers.openaiEdit({ images: [room], prompt: 'P', format: 'png' })).mime, 'image/png');
  assert.equal(calls[0].body.get('output_format'), null);
  assert.equal(calls[0].body.getAll('image').length, 1);
});

test('a refusal carries the provider\'s reason', async () => {
  const { providers } = setup(reply({ error: { message: 'declined' } }, 400));
  await assert.rejects(providers.openaiEdit({ images: [room], prompt: 'P', format: 'png' }), /declined/);
});

test('official models go to their own address, pinned ones by version, and only proplabs gets the key', async () => {
  const { providers, calls } = setup(reply({ id: 'pred12345' }));
  assert.equal(await providers.replicateStart('google/nano-banana', { prompt: 'x' }), 'pred12345');
  await providers.replicateStart('proplabs/virtual-staging:abc', { image: 'i' });
  assert.match(calls[0].url, /models\/google\/nano-banana\/predictions$/);
  assert.deepEqual(JSON.parse(calls[0].body), { input: { prompt: 'x' } });
  assert.match(calls[1].url, /v1\/predictions$/);
  assert.deepEqual(JSON.parse(calls[1].body), { version: 'proplabs/virtual-staging:abc', input: { image: 'i', replicate_api_key: 'RK' } });
});

test('a prediction\'s picture is its first output', async () => {
  const { providers } = setup(reply({ status: 'succeeded', output: ['https://a', 'https://b'], metrics: { predict_time: 2 } }));
  assert.deepEqual(await providers.replicateGet('pred12345'), { status: 'succeeded', url: 'https://a', error: null, durationMs: 2000 });
  await assert.rejects(providers.replicateGet('../account'), /Bad prediction id/);
});
