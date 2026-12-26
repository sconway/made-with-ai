import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createVerify, verify } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createPush, createApnsSender, createFcmSender } from '../../lib/push.js';

const message = { title: 'Your design is ready', body: 'Tap to see it.', data: { type: 'job', jobId: 'j1' } };
const decode = (part) => JSON.parse(Buffer.from(part, 'base64url'));

function devices(rows) {
  const removed = [];
  const upserts = [];
  const q = { select: () => q, eq: () => q, order: () => q, limit: async () => ({ data: rows, error: null }) };
  return {
    removed, upserts,
    supabase: { from: () => ({
      ...q,
      upsert: async (row) => { upserts.push(row); return { error: null }; },
      delete: () => ({ eq: (_c, token) => ({ eq: async () => { removed.push(token); return { error: null }; } }) }),
    }) },
  };
}

test('every device hears, and one no longer in use is dropped', async () => {
  const d = devices([{ token: 'a', platform: 'ios' }, { token: 'b', platform: 'android' }]);
  const sent = [];
  const push = createPush({ supabase: d.supabase, env: {}, senders: {
    ios: async (x) => { sent.push(x.token); return { ok: true }; },
    android: async (x) => { sent.push(x.token); return { ok: false, gone: true }; },
  } });
  await push.notify('u1', message);
  assert.deepEqual(sent, ['a', 'b']);
  assert.deepEqual(d.removed, ['b']);
});

test('off without keys, and only real tokens are taken', async () => {
  const d = devices([]);
  const push = createPush({ supabase: d.supabase, env: {} });
  assert.deepEqual(push.platforms, { ios: false, android: false });
  await push.notify('u1', message);
  assert.equal((await push.register('u1', { platform: 'ios', token: '../x' })).status, 400);
  assert.equal((await push.register('u1', { platform: 'toString', token: 'a'.repeat(64) })).status, 400);
  assert.equal((await push.register('u1', { platform: 'ios', token: 'a'.repeat(64), sandbox: true })).ok, true);
  assert.deepEqual([d.upserts[0].user_id, d.upserts[0].sandbox], ['u1', true]);
});

test('Apple: a signed token, the right host, and 410 means gone', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  let headers; let host; let sent = '';
  const send = createApnsSender({ keyId: 'K', teamId: 'T', bundleId: 'com.x', key: privateKey.export({ type: 'pkcs8', format: 'pem' }) }, {
    connect: (url) => {
      host = url;
      const session = new EventEmitter();
      session.close = () => {}; session.destroy = () => {};
      session.request = (h) => {
        headers = h;
        const req = new EventEmitter();
        req.setEncoding = () => {};
        req.end = (body) => { sent = body; setImmediate(() => { req.emit('response', { ':status': 410 }); req.emit('data', '{"reason":"Unregistered"}'); req.emit('end'); }); };
        return req;
      };
      return session;
    },
  });
  const result = await send({ token: 'abc', sandbox: true }, message);
  assert.deepEqual([result.ok, result.gone], [false, true]);
  assert.match(host, /sandbox/);
  const [h, p, s] = headers.authorization.replace('bearer ', '').split('.');
  assert.deepEqual([decode(h).alg, decode(h).kid, decode(p).iss], ['ES256', 'K', 'T']);
  assert.ok(verify('sha256', Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')));
  assert.equal(JSON.parse(sent).jobId, 'j1');
});

test('Google: signs in once, then sends', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const calls = [];
  const send = createFcmSender({ project_id: 'p1', client_email: 'x@y', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) }, {
    fetchImpl: async (url, o) => {
      calls.push({ url, ...o });
      if (url.includes('oauth2')) return { ok: true, status: 200, json: async () => ({ access_token: 'AT', expires_in: 3600 }) };
      return { ok: false, status: 404, json: async () => ({ error: { details: [{ errorCode: 'UNREGISTERED' }] } }) };
    },
  });
  assert.equal((await send({ token: 't' }, message)).gone, true);
  await send({ token: 't' }, message);
  assert.equal(calls.filter((c) => c.url.includes('oauth2')).length, 1);
  assert.match(calls[1].url, /projects\/p1\/messages:send$/);
  const [h, p, s] = new URLSearchParams(calls[0].body).get('assertion').split('.');
  assert.ok(createVerify('RSA-SHA256').update(`${h}.${p}`).verify(publicKey, s, 'base64url'));
});
