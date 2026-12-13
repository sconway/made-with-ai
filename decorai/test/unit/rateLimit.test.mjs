import { test, describe, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createRateLimiter, createSharedRateStore } from '../../lib/rateLimit.js';
import { fakeHttp, fakeSupabase } from './helpers.mjs';

const hit = (limiter, req) => {
  const http = fakeHttp(req);
  limiter(http.req, http.res, http.next);
  return { status: http.res.statusCode, body: http.res.body, headers: http.res.headers, passed: http.nextCalls === 1 };
};

describe('createRateLimiter', () => {
  test('lets `max` requests through per key, then answers 429 with Retry-After', () => {
    const limiter = createRateLimiter({ windowMs: 60_000, max: 3, keyFn: (r) => r.ip, message: 'slow down' });
    const results = Array.from({ length: 5 }, () => hit(limiter, { ip: 'a' }));
    assert.deepEqual(results.map((r) => r.passed), [true, true, true, false, false]);
    assert.equal(results[3].status, 429);
    assert.deepEqual(results[3].body, { error: 'slow down' });
    const retry = Number(results[3].headers['Retry-After']);
    assert.ok(retry > 0 && retry <= 60, `Retry-After within the window, got ${retry}`);
  });

  test('keys are independent', () => {
    const limiter = createRateLimiter({ windowMs: 60_000, max: 1, keyFn: (r) => r.ip });
    assert.equal(hit(limiter, { ip: 'a' }).passed, true);
    assert.equal(hit(limiter, { ip: 'a' }).passed, false);
    assert.equal(hit(limiter, { ip: 'b' }).passed, true);
  });

  test('a request that cannot be keyed is passed on, not counted or blocked', () => {
    const limiter = createRateLimiter({ windowMs: 60_000, max: 1, keyFn: () => null });
    for (let i = 0; i < 10; i++) assert.equal(hit(limiter, {}).passed, true);
  });

  test('the window resets', () => {
    mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
    try {
      const limiter = createRateLimiter({ windowMs: 10_000, max: 2, keyFn: (r) => r.ip });
      assert.deepEqual([1, 2, 3].map(() => hit(limiter, { ip: 'a' }).passed), [true, true, false]);
      mock.timers.tick(10_001);
      assert.equal(hit(limiter, { ip: 'a' }).passed, true);
    } finally {
      mock.timers.reset();
    }
  });

  test('uses a default message', () => {
    const limiter = createRateLimiter({ windowMs: 1000, max: 0, keyFn: () => 'k' });
    assert.deepEqual(hit(limiter, {}).body, { error: 'Too many requests' });
  });
});

// ── Shared across servers ──────────────────────────────────────────────────

/** A database with hit_rate_limit as sql/rate_limits.sql defines it. */
function fakeRateDb({ delayMs = 0, missing = false } = {}) {
  const rows = new Map();
  const db = fakeSupabase({
    async hit_rate_limit({ p_key, p_window_ms }) {
      if (db.missing) throw { message: 'Could not find the function public.hit_rate_limit' };
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      const now = Date.now();
      const start = now - (now % p_window_ms);
      const id = `${p_key}|${start}`;
      rows.set(id, (rows.get(id) || 0) + 1);
      return { hits: rows.get(id), reset_ms: start + p_window_ms };
    },
  });
  db.missing = missing;
  return db;
}

const quiet = { warn: () => {}, log: () => {} };

const hitAsync = async (limiter, req) => {
  const http = fakeHttp(req);
  await limiter(http.req, http.res, http.next);
  return { status: http.res.statusCode, body: http.res.body, headers: http.res.headers, passed: http.nextCalls === 1 };
};

describe('createSharedRateStore', () => {
  test('two servers sharing the database share one limit', async () => {
    const db = fakeRateDb();
    const server = () => createRateLimiter({
      name: 'gen-ip', windowMs: 60_000, max: 3, keyFn: (r) => r.ip,
      store: createSharedRateStore({ supabase: db, secret: 's', ...quiet }),
    });
    const [a, b] = [server(), server()];
    const passed = [];
    for (const limiter of [a, b, a, b, a]) passed.push((await hitAsync(limiter, { ip: '1.2.3.4' })).passed);
    assert.deepEqual(passed, [true, true, true, false, false]);
  });

  test('stored keys are hashed, and each limiter counts on its own', async () => {
    const db = fakeRateDb();
    const store = createSharedRateStore({ supabase: db, secret: 's', ...quiet });
    const gen = createRateLimiter({ name: 'gen-ip', store, windowMs: 60_000, max: 1, keyFn: (r) => `ip:${r.ip}` });
    const feedback = createRateLimiter({ name: 'feedback', store, windowMs: 60_000, max: 1, keyFn: (r) => `ip:${r.ip}` });
    assert.equal((await hitAsync(gen, { ip: '1.2.3.4' })).passed, true);
    assert.equal((await hitAsync(feedback, { ip: '1.2.3.4' })).passed, true);
    assert.equal((await hitAsync(gen, { ip: '1.2.3.4' })).passed, false);
    const keys = db.calls.map((c) => c.args.p_key);
    assert.ok(keys.every((k) => !k.includes('1.2.3.4') && !k.includes('ip:') && k.length <= 128), 'no IP leaves the server');
    assert.equal(keys[0], keys[2], 'the same limiter and IP give the same key');
    assert.notEqual(keys[0], keys[1]);
    assert.equal(db.calls[0].args.p_window_ms, 60_000);
  });

  test('the 429 says when the shared window ends', async () => {
    mock.timers.enable({ apis: ['Date'], now: 1_000_000 + 30_000 });
    try {
      const store = createSharedRateStore({ supabase: fakeRateDb(), ...quiet });
      const limiter = createRateLimiter({ name: 't', store, windowMs: 60_000, max: 0, keyFn: () => 'k', message: 'wait' });
      const r = await hitAsync(limiter, {});
      assert.equal(r.status, 429);
      assert.deepEqual(r.body, { error: 'wait' });
      // Windows align to the clock: 1,030,000 is 10s into the window ending at 1,080,000.
      assert.equal(r.headers['Retry-After'], '50');
    } finally {
      mock.timers.reset();
    }
  });

  test('until the SQL is run, it counts in memory, says so once, and switches over without a restart', async () => {
    const db = fakeRateDb({ missing: true });
    const warnings = [];
    const logs = [];
    const store = createSharedRateStore({ supabase: db, retryMs: 40, warn: (m) => warnings.push(m), log: (m) => logs.push(m) });
    const limiter = createRateLimiter({ name: 't', store, windowMs: 60_000, max: 2, keyFn: () => 'k' });
    const passed = [];
    for (let i = 0; i < 3; i++) passed.push((await hitAsync(limiter, {})).passed);
    assert.deepEqual(passed, [true, true, false]);
    assert.equal(db.calls.length, 1, 'after a failure the database is left alone for a while');
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /sql\/rate_limits\.sql/);

    db.missing = false; // the SQL is run
    await new Promise((r) => setTimeout(r, 50));
    const r = await store.hit('t:k', 60_000);
    assert.equal(r.shared, true);
    assert.equal(r.count, 1, 'counting starts fresh in the database');
    assert.equal(logs.length, 1);
    assert.match(logs[0], /counted in Supabase/);
  });

  test('a slow database never holds a request: it counts in memory after the timeout', async () => {
    const warnings = [];
    const store = createSharedRateStore({ supabase: fakeRateDb({ delayMs: 300 }), timeoutMs: 20, warn: (m) => warnings.push(m), log: () => {} });
    const started = Date.now();
    const r = await store.hit('t:k', 60_000);
    assert.ok(Date.now() - started < 200, `answered in ${Date.now() - started}ms`);
    assert.equal(r.shared, false);
    assert.equal(r.count, 1);
    assert.match(warnings[0], /took over 20ms/);
  });

  test('a database error or a thrown call falls back the same way', async () => {
    const throwing = { rpc: () => { throw new Error('socket hang up'); } };
    const r = await createSharedRateStore({ supabase: throwing, ...quiet }).hit('t:k', 60_000);
    assert.deepEqual([r.count, r.shared], [1, false]);
    const odd = fakeSupabase({ hit_rate_limit: () => ({ nope: true }) });
    const r2 = await createSharedRateStore({ supabase: odd, ...quiet }).hit('t:k', 60_000);
    assert.deepEqual([r2.count, r2.shared], [1, false]);
  });

  test('without a database it only counts in memory', async () => {
    const store = createSharedRateStore({ supabase: null, ...quiet });
    assert.deepEqual([(await store.hit('k', 1000)).count, (await store.hit('k', 1000)).count], [1, 2]);
  });

  test('a limiter with a store needs a name', () => {
    const store = createSharedRateStore({ supabase: null, ...quiet });
    assert.throws(() => createRateLimiter({ store, windowMs: 1000, max: 1, keyFn: () => 'k' }), /needs a name/);
  });
});
