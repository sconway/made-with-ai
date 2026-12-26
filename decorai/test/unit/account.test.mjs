import test from 'node:test';
import assert from 'node:assert/strict';
import { createAccounts } from '../../lib/account.js';
import { createEntitlements } from '../../lib/entitlements.js';

const USER = '11111111-2222-4333-8444-555555555555';

function setup({ plans = [], cancel = async () => {}, tableErrors = {}, storageError = null, authError = null } = {}) {
  const log = [];
  const tree = {
    [USER]: [{ name: 'design.jpg', id: '1' }, { name: 'photos', id: null }, { name: 'rooms', id: null }],
    [`${USER}/photos`]: [{ name: 'p1', id: '2' }],
    [`${USER}/rooms`]: [{ name: 'r1', id: null }],
    [`${USER}/rooms/r1`]: [{ name: 'original.jpg', id: '3' }],
  };
  const supabase = {
    storage: { from: () => ({
      list: async (folder) => ({ data: tree[folder] || [], error: null }),
      remove: async (paths) => { log.push(['files', paths]); return { error: storageError }; },
    }) },
    from: (table) => ({
      select: () => ({ eq: async () => ({ data: [{ id: 'share1' }], error: null }) }),
      delete: () => ({ eq: async (col, id) => { log.push(['rows', table, col, id]); return { error: tableErrors[table] || null }; } }),
    }),
    auth: { admin: { deleteUser: async (id) => { log.push(['auth', id]); return { error: authError }; } } },
  };
  const accounts = createAccounts({
    supabase, bucket: 'b', entitlements: { active: async () => plans },
    cancelStripe: async (id) => { log.push(['stripe', id]); return cancel(id); },
  });
  return { accounts, log };
}

test('billing stops first, then files, rows and the sign-in', async () => {
  const { accounts, log } = setup({ plans: [{ provider: 'stripe', external_id: 'sub_1' }, { provider: 'apple', external_id: 'a' }] });
  assert.deepEqual(await accounts.deleteAccount(USER), { storeSubscriptions: ['apple'] });
  assert.deepEqual(log[0], ['stripe', 'sub_1']);
  assert.deepEqual(log[1][1], [`${USER}/design.jpg`, `${USER}/photos/p1`, `${USER}/rooms/r1/original.jpg`, 'shared/share1/card.jpg', 'shared/share1/og.jpg']);
  assert.ok(log.filter((l) => l[0] === 'rows').every((l) => l[2] === 'user_id' && l[3] === USER));
  assert.deepEqual(log.at(-1), ['auth', USER]);
});

test('a subscription that will not cancel stops everything', async () => {
  const { accounts, log } = setup({ plans: [{ provider: 'stripe', external_id: 'sub_1' }], cancel: async () => { throw new Error('Stripe is down'); } });
  await assert.rejects(accounts.deleteAccount(USER), (err) => err.step === 'subscription');
  assert.deepEqual(log, [['stripe', 'sub_1']]);
});

test('one already gone at Stripe is no obstacle', async () => {
  const { accounts, log } = setup({ plans: [{ provider: 'stripe', external_id: 'sub_1' }], cancel: async () => { throw Object.assign(new Error('x'), { code: 'resource_missing' }); } });
  await accounts.deleteAccount(USER);
  assert.equal(log.at(-1)[0], 'auth');
});

test('the sign-in survives when files or rows could not go, so they can try again', async () => {
  for (const [over, step] of [[{ storageError: { message: 'x' } }, 'files'], [{ tableErrors: { user_credits: { message: 'x' } } }, 'data']]) {
    const { accounts, log } = setup(over);
    await assert.rejects(accounts.deleteAccount(USER), (err) => err.step === step);
    assert.ok(!log.some((l) => l[0] === 'auth'));
  }
});

test('tables that were never set up are skipped; no id deletes nothing', async () => {
  const { accounts, log } = setup({ tableErrors: { push_devices: { code: 'PGRST205', message: 'no table' } } });
  await accounts.deleteAccount(USER);
  assert.equal(log.at(-1)[0], 'auth');
  const none = setup();
  await assert.rejects(none.accounts.deleteAccount(undefined));
  await assert.rejects(none.accounts.deleteAccount(''));
  assert.deepEqual(none.log, []);
});

const plan = { userId: USER, provider: 'stripe', externalId: 'sub_1', customerId: 'cus_1', status: 'active', isActive: true, periodEnd: '2027-01-01T00:00:00Z' };

test('before the SQL is run, Stripe is written as it always was', async () => {
  const writes = [];
  const e = createEntitlements({
    supabase: {
      rpc: async () => ({ error: { code: 'PGRST202' } }),
      from: (t) => ({ upsert: async (row, o) => { writes.push([t, row, o]); return { error: null }; } }),
    },
    warn: () => {},
  });
  await e.apply(plan);
  assert.deepEqual(writes, [['user_subscriptions', {
    user_id: USER, stripe_subscription_id: 'sub_1', stripe_customer_id: 'cus_1', status: 'active',
    current_period_end: '2027-01-01T00:00:00Z', is_active: true,
  }, { onConflict: 'user_id' }]]);
  await assert.rejects(e.apply({ ...plan, provider: 'apple' }), /Run sql/);
});

test('a database error is thrown so the webhook is sent again; a deleted account is not', async () => {
  const withError = (error) => createEntitlements({ supabase: { rpc: async () => ({ error }) } });
  await assert.rejects(withError({ code: '08006', message: 'down' }).apply(plan));
  await withError({ code: '23503' }).apply(plan);
});
