import test from 'node:test';
import assert from 'node:assert/strict';
import { createAccountLimiter } from '../../lib/rateLimit.js';
import { fakeHttp } from './helpers.mjs';

const limiter = () => createAccountLimiter({
  windowMs: 60_000, max: 2, ipFactor: 3, ipKey: (r) => r.ip, userKey: (r) => r.user || null, message: 'slow down',
});
const hit = (mw, req) => { const h = fakeHttp(req); mw(h.req, h.res, h.next); return h.nextCalls === 1; };

test('strangers behind one address each get their own allowance', () => {
  const mw = limiter();
  for (const user of ['a', 'b']) {
    assert.deepEqual([1, 2, 3].map(() => hit(mw, { ip: 'carrier', user })), [true, true, false], user);
  }
});

test('one address still has a ceiling, however many accounts it makes', () => {
  const mw = limiter();
  const passed = Array.from({ length: 20 }, (_, i) => hit(mw, { ip: 'x', user: `u${i}` })).filter(Boolean).length;
  assert.equal(passed, 6);
});

test('signed out, the address is the limit, apart from the signed-in ones', () => {
  const mw = limiter();
  hit(mw, { ip: 'x', user: 'a' });
  assert.deepEqual([1, 2, 3].map(() => hit(mw, { ip: 'x' })), [true, true, false]);
});
