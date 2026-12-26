import test from 'node:test';
import assert from 'node:assert/strict';
import { createJobs } from '../../lib/jobs.js';
import { captureConsole } from './helpers.mjs';

const photo = `photo:${'a'.repeat(64)}`;
const free = { clientKey: 'press-0001', kind: 'edit', instruction: 'blue walls', photo };
const premium = { ...free, premium: true };

function memoryStore() {
  const rows = new Map();
  const active = (r) => r && (r.status === 'queued' || r.status === 'running');
  const copy = (r) => (r ? structuredClone(r) : null);
  return {
    rows,
    async create(row) {
      if ([...rows.values()].some((r) => r.user_id === row.user_id && r.client_key === row.client_key)) return null;
      rows.set(row.id, { created_at: new Date().toISOString(), ...row });
      return copy(rows.get(row.id));
    },
    async byKey(u, k) { return copy([...rows.values()].find((r) => r.user_id === u && r.client_key === k)); },
    async get(u, id) { const r = rows.get(id); return r?.user_id === u ? copy(r) : null; },
    async list(u) { return [...rows.values()].filter((r) => r.user_id === u).map(copy); },
    async countActive(u) { return [...rows.values()].filter((r) => r.user_id === u && active(r)).length; },
    async updateActive(id, patch) { const r = rows.get(id); if (!active(r)) return null; Object.assign(r, patch); return copy(r); },
    async claim(row, at) { const r = rows.get(row.id); if (!active(r) || r.heartbeat_at !== row.heartbeat_at) return null; r.heartbeat_at = at; return copy(r); },
    async stale(before) { return [...rows.values()].filter((r) => active(r) && r.heartbeat_at < before).map(copy); },
    async expired(before) { return [...rows.values()].filter((r) => !active(r) && r.created_at < before).map(copy); },
    async remove(ids) { ids.forEach((id) => rows.delete(id)); },
  };
}

function setup(over = {}) {
  const log = { refunds: 0, reserved: [], pushes: [], started: 0, openai: 0, files: new Map(), rowRefunds: 0, premiumCount: 0 };
  const store = over.store || memoryStore();
  const jobs = createJobs({
    store,
    readRef: async () => ({ buffer: Buffer.from('photo'), mime: 'image/jpeg' }),
    reserve: async (_u, cost) => { log.reserved.push(cost); return { ok: true, kind: cost === 'premium' ? 'credits' : 'free', refund: async () => { log.refunds += 1; } }; },
    refundRow: async () => { log.rowRefunds += 1; },
    fetchImage: async () => ({ buffer: Buffer.from('result'), mime: 'image/jpeg' }),
    saveFile: async (path, image) => { log.files.set(path, image); },
    removeFiles: async (paths) => { paths.forEach((p) => log.files.delete(p)); },
    signUrl: async (path) => `https://signed/${path}`,
    notify: async (_u, message) => { log.pushes.push(message); },
    countPremium: async () => { log.premiumCount += 1; },
    pollMs: 1, waitPollMs: 5,
    ...over,
    providers: {
      openaiEdit: async () => { log.openai += 1; return { buffer: Buffer.from('result'), mime: 'image/jpeg' }; },
      replicateStart: async () => { log.started += 1; return 'prediction1'; },
      replicateGet: async () => ({ status: 'succeeded', url: 'https://replicate.delivery/x.jpg' }),
      ...over.providers,
    },
  });
  return { jobs, store, log };
}
const quiet = (fn) => async () => { await captureConsole(fn); };
const finished = (jobs, id, user = 'u1') => jobs.read(user, id, { waitMs: 2000 });

test('a free job answers at once, then finishes, keeps its picture and pushes', quiet(async () => {
  const { jobs, log } = setup();
  const { status, body } = await jobs.start('u1', free);
  assert.equal(status, 202);
  assert.equal(body.job.status, 'running');
  const job = await finished(jobs, body.job.id);
  assert.equal(job.status, 'succeeded');
  assert.equal(job.image, `job:${job.id}`);
  assert.equal(job.imageUrl, `https://signed/u1/jobs/${job.id}`);
  assert.deepEqual(log.reserved, ['free']);
  assert.equal(log.refunds, 0);
  assert.equal(log.pushes.length, 1);
  assert.equal(log.pushes[0].data.jobId, job.id);
  assert.ok(!/blue|wall/i.test(JSON.stringify(log.pushes[0])), 'the push says nothing about the room');
  assert.equal(await jobs.resultPath('u1', job.id), `u1/jobs/${job.id}`);
}));

test('the same press sent twice, even at once, is one job and one charge', quiet(async () => {
  const { jobs, log } = setup();
  const [a, b] = await Promise.all([jobs.start('u1', premium), jobs.start('u1', premium)]);
  const c = await jobs.start('u1', premium);
  assert.equal(a.body.job.id, b.body.job.id);
  assert.equal(c.body.job.id, a.body.job.id);
  await finished(jobs, a.body.job.id);
  assert.deepEqual([log.reserved.length, log.openai, log.premiumCount], [1, 1, 1]);
}));

test('a premium failure gives the token back once', quiet(async () => {
  const { jobs, log } = setup({ providers: { openaiEdit: async () => { throw new Error('safety system: secret detail'); } } });
  const { body } = await jobs.start('u1', premium);
  const job = await finished(jobs, body.job.id);
  assert.equal(job.error.code, 'PREMIUM_FAILED');
  assert.ok(!job.error.message.includes('secret detail'));
  assert.equal(log.refunds, 1);
}));

test('a free design comes back only if the provider never took the run', quiet(async () => {
  const refused = setup({ providers: { replicateStart: async () => { throw new Error('422'); } } });
  await finished(refused.jobs, (await refused.jobs.start('u1', free)).body.job.id);
  assert.equal(refused.log.refunds, 1);

  const failed = setup({ providers: { replicateGet: async () => ({ status: 'failed', error: 'NSFW' }) } });
  const job = await finished(failed.jobs, (await failed.jobs.start('u1', free)).body.job.id);
  assert.equal(job.error.code, 'MODEL_FAILED');
  assert.equal(failed.log.refunds, 0);
}));

test('someone who cannot pay gets the reason, no job, and can use the key again', quiet(async () => {
  let broke = true;
  const { jobs, store } = setup({
    reserve: async () => (broke ? { ok: false, status: 402, body: { error: 'No tokens remaining' } } : { ok: true, kind: 'credits', refund: async () => {} }),
  });
  assert.equal((await jobs.start('u1', premium)).status, 402);
  assert.equal(store.rows.size, 0);
  broke = false;
  assert.equal((await jobs.start('u1', premium)).status, 202);
}));

test('a missing photo costs nothing', quiet(async () => {
  const { jobs, log, store } = setup({ readRef: async () => null });
  const r = await jobs.start('u1', premium);
  assert.deepEqual([r.status, r.body.code, r.body.ref], [409, 'PHOTO_MISSING', photo]);
  assert.deepEqual([log.reserved.length, store.rows.size], [0, 0]);
}));

test('only so many at once', quiet(async () => {
  const { jobs } = setup({ maxActive: 2, providers: { replicateGet: async () => ({ status: 'processing' }) }, runMaxMs: 50 });
  await jobs.start('u1', free);
  await jobs.start('u1', { ...free, clientKey: 'press-0002' });
  assert.equal((await jobs.start('u1', { ...free, clientKey: 'press-0003' })).body.code, 'TOO_MANY_ACTIVE');
  assert.equal((await jobs.start('u2', free)).status, 202);
  const [one] = await jobs.list('u1');
  assert.equal((await finished(jobs, one.id)).error.code, 'TIMEOUT');
}));

test('one account cannot see another\'s job', quiet(async () => {
  const { jobs } = setup();
  const { body } = await jobs.start('u1', free);
  await finished(jobs, body.job.id);
  assert.equal(await jobs.read('u2', body.job.id), null);
  assert.equal(await jobs.resultPath('u2', body.job.id), null);
  assert.equal(await jobs.read('u1', "x' or 1=1"), null);
}));

const orphan = (over) => ({
  id: '11111111-2222-4333-8444-555555555555', user_id: 'u1', client_key: 'press-0009', kind: 'edit', status: 'running',
  heartbeat_at: '2020-01-01T00:00:00.000Z', created_at: new Date().toISOString(), slot_kind: 'credits',
  spec: { provider: 'openai', model: 'openai', cost: 'premium', prompt: 'x', format: 'jpg' }, ...over,
});

test('a premium job whose server went away fails and is refunded once, however many servers look', quiet(async () => {
  const store = memoryStore();
  const row = orphan();
  store.rows.set(row.id, row);
  const a = setup({ store });
  const b = setup({ store });
  await Promise.all([a.jobs.sweep(), b.jobs.sweep()]);
  assert.equal(a.log.rowRefunds + b.log.rowRefunds, 1);
  assert.equal(store.rows.get(row.id).error_code, 'INTERRUPTED');
}));

test('a Replicate job whose server went away is followed to its end, not run again', quiet(async () => {
  const store = memoryStore();
  const row = orphan({ provider_id: 'prediction1', slot_kind: 'free', spec: { provider: 'replicate', model: 'google/nano-banana', cost: 'free', prompt: 'x', format: 'jpg' } });
  store.rows.set(row.id, row);
  const { jobs, log } = setup({ store });
  await jobs.sweep();
  assert.equal((await finished(jobs, row.id)).status, 'succeeded');
  assert.deepEqual([log.started, log.rowRefunds], [0, 0]);
}));

test('a server that comes back late neither overwrites the answer nor refunds again', quiet(async () => {
  let release;
  const { jobs, store, log } = setup({ providers: { openaiEdit: () => new Promise((r) => { release = () => r({ buffer: Buffer.from('late'), mime: 'image/jpeg' }); }) } });
  const { body } = await jobs.start('u1', premium);
  Object.assign(store.rows.get(body.job.id), { status: 'failed', error_code: 'INTERRUPTED' });
  release();
  await new Promise((r) => { setTimeout(r, 20); });
  assert.equal(store.rows.get(body.job.id).status, 'failed');
  assert.deepEqual([log.files.size, log.premiumCount, log.refunds], [0, 0, 0]);
}));

test('old jobs and their pictures are dropped', quiet(async () => {
  const store = memoryStore();
  const row = orphan({ status: 'succeeded', created_at: '2020-01-01T00:00:00.000Z', result_path: 'u1/jobs/old' });
  store.rows.set(row.id, row);
  const { jobs, log } = setup({ store });
  log.files.set('u1/jobs/old', {});
  await jobs.sweep();
  assert.deepEqual([store.rows.size, log.files.size], [0, 0]);
}));
