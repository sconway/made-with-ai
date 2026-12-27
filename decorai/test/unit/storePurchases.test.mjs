import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { APPLE_ROOT, createAppleVerifier, NotGenuineError } from '../../lib/appleJws.js';
import { createGoogleCallerCheck } from '../../lib/googleAuth.js';
import { createStorePurchases, storeConfig } from '../../lib/storePurchases.js';

const USER = '11111111-2222-4333-8444-555555555555';
const OTHER = '99999999-2222-4333-8444-555555555555';
const NOW = Date.parse('2026-12-26T12:00:00Z');
const DAY = 86_400_000;
const PLAN = 'app.decorait.plan.monthly';
const quiet = () => {};
const code = (c) => (err) => err.code === c;

// ── A stand-in for Apple's certificates, written by hand: Node reads them but can't make them ──

const der = (tag, ...parts) => {
  const body = Buffer.concat(parts);
  const n = body.length;
  return Buffer.concat([Buffer.from(n < 128 ? [tag, n] : n < 256 ? [tag, 0x81, n] : [tag, 0x82, n >> 8, n & 255]), body]);
};
const hex = (h) => Buffer.from(h, 'hex');
const ECDSA = der(0x30, hex('06082a8648ce3d040302'));
const SIGNER = '060a2a864886f76364060b01';
const VOUCHER = '060a2a864886f76364060201';
const name = (cn) => der(0x30, der(0x31, der(0x30, hex('0603550403'), der(0x0c, Buffer.from(cn)))));
const time = (d) => der(0x17, Buffer.from(d));

function certificate({ cn, by, ca, marks = [], from = '250101000000Z', to = '350101000000Z' }) {
  const keys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const extensions = [
    ...(ca ? [der(0x30, hex('0603551d130101ff'), der(0x04, der(0x30, hex('0101ff'))))] : []),
    ...marks.map((m) => der(0x30, hex(m), der(0x04, hex('0500')))),
  ];
  const body = der(0x30, hex('a003020102'), der(0x02, Buffer.concat([hex('01'), randomBytes(8)])), ECDSA, name(by?.cn || cn),
    der(0x30, time(from), time(to)), name(cn), keys.publicKey.export({ type: 'spki', format: 'der' }),
    ...(extensions.length ? [der(0xa3, der(0x30, ...extensions))] : []));
  const signature = sign('sha256', body, by?.privateKey || keys.privateKey);
  return { cn, privateKey: keys.privateKey, der: der(0x30, body, ECDSA, der(0x03, hex('00'), signature)) };
}
const pem = (c) => `-----BEGIN CERTIFICATE-----\n${c.der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----`;
const root = certificate({ cn: 'Root', ca: true });
const voucher = certificate({ cn: 'Voucher', by: root, ca: true, marks: [VOUCHER] });
const signer = certificate({ cn: 'Signer', by: voucher, marks: [SIGNER] });

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function signed(payload, { chain = [signer, voucher, root], key = chain[0].privateKey, alg = 'ES256' } = {}) {
  const head = `${b64({ alg, x5c: chain.map((c) => c.der.toString('base64')) })}.${b64({ signedDate: NOW, ...payload })}`;
  return `${head}.${sign('sha256', Buffer.from(head), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}
const readApple = createAppleVerifier({ root: pem(root), now: () => NOW });

test('what Apple signed is read, and nothing else is', () => {
  assert.equal(readApple(signed({ a: 1 })).a, 1);
  const refused = {
    'another root': signed({}, { chain: (() => { const r = certificate({ cn: 'Root', ca: true }); const v = certificate({ cn: 'Voucher', by: r, ca: true, marks: [VOUCHER] }); return [certificate({ cn: 'Signer', by: v, marks: [SIGNER] }), v, r]; })() }),
    'a signer without the mark': signed({}, { chain: [certificate({ cn: 'Signer', by: voucher }), voucher, root] }),
    'a voucher without the mark': signed({}, { chain: (() => { const v = certificate({ cn: 'Voucher', by: root, ca: true }); return [certificate({ cn: 'Signer', by: v, marks: [SIGNER] }), v, root]; })() }),
    'a voucher that may not vouch': signed({}, { chain: (() => { const v = certificate({ cn: 'Voucher', by: root, marks: [VOUCHER] }); return [certificate({ cn: 'Signer', by: v, marks: [SIGNER] }), v, root]; })() }),
    'an old certificate': signed({}, { chain: [certificate({ cn: 'Signer', by: voucher, marks: [SIGNER], to: '260101000000Z' }), voucher, root] }),
    'another key': signed({}, { key: root.privateKey }),
    'another method': signed({}, { alg: 'none' }),
    'a short chain': signed({}, { chain: [signer, voucher] }),
    'a date still to come': signed({ signedDate: NOW + DAY }),
    'no date': signed({ signedDate: undefined }),
  };
  for (const [what, jws] of Object.entries(refused)) assert.throws(() => readApple(jws), NotGenuineError, what);
  const [h, , s] = signed({ a: 1 }).split('.');
  assert.throws(() => readApple(`${h}.${b64({ a: 2, signedDate: NOW })}.${s}`), NotGenuineError);
  for (const junk of [undefined, null, '', 'a.b.c', 'x', {}, 'a'.repeat(200_000)]) assert.throws(() => readApple(junk), NotGenuineError);
  assert.throws(() => createAppleVerifier()(signed({})), /not signed by Apple/);
  assert.match(APPLE_ROOT, /BEGIN CERTIFICATE/);
});

// ── The service, with the database's answers made up (the SQL has its own rules) ──

const service = generateKeyPairSync('rsa', { modulusLength: 2048 });
const account = { project_id: 'p', client_email: 'play@p.iam', private_key: service.privateKey.export({ type: 'pkcs8', format: 'pem' }) };

function setup({ answers = {}, play = {}, rows = {}, ...over } = {}) {
  const calls = [];
  const asked = [];
  const supabase = {
    async rpc(fn, args) {
      calls.push([fn, args]);
      const a = answers[fn] ?? (fn === 'credit_store_tokens' ? 'added' : 'ok');
      return a.code ? { data: null, error: a } : { data: a, error: null };
    },
    from: () => {
      const q = { select: () => q, eq: (c, v) => { q[c] = v; return q; }, maybeSingle: async () => ({ data: rows[q.external_id] || null, error: null }), limit: async () => ({ error: over.tableError || null }) };
      return q;
    },
  };
  const fetchImpl = async (url, options = {}) => {
    if (url.includes('oauth2')) return { ok: true, json: async () => ({ access_token: 'T', expires_in: 3600 }) };
    const path = url.split('/purchases/')[1];
    asked.push(`${options.method} ${path}`);
    const body = play[path];
    if (typeof body === 'number') return { ok: false, status: body };
    return body || options.method === 'POST' ? { ok: true, json: async () => body || {} } : { ok: false, status: 404 };
  };
  const store = createStorePurchases({
    supabase, fetchImpl, readApple, now: () => NOW, warn: quiet,
    config: { apple: { bundleId: 'app.decorait' }, google: { packageName: 'app.decorait', account, email: 'push@p.iam', audience: 'https://x/webhook/google' }, testPurchases: false, ...over.config },
  });
  return { store, calls, asked };
}

const pack = (over) => ({ bundleId: 'app.decorait', environment: 'Production', productId: 'app.decorait.tokens.10', transactionId: 't1', originalTransactionId: 't1', appAccountToken: USER, quantity: 1, ...over });
const month = (over) => pack({ productId: PLAN, transactionId: 't9', originalTransactionId: 'o1', expiresDate: NOW + 20 * DAY, ...over });
const fromApp = (t, product = t.productId) => ({ store: 'apple', product, receipt: signed(t) });
const note = (notificationType, t, renewal, over) => signed({
  notificationType, data: { signedTransactionInfo: signed(t), ...(renewal && { signedRenewalInfo: signed(renewal) }) }, ...over,
});

test('Apple: a pack goes to the account it was bought for', async () => {
  const { store, calls } = setup();
  await store.take(USER, fromApp(pack({ quantity: 2, appAccountToken: USER.toUpperCase() })));
  assert.deepEqual(calls, [['credit_store_tokens', { p_user_id: USER, p_provider: 'apple', p_external_id: 't1', p_product: 'app.decorait.tokens.10', p_tokens: 20, p_is_test: false }]]);
  await assert.rejects(store.take(USER, fromApp(pack({ appAccountToken: OTHER }))), code('OTHER_ACCOUNT'));
  assert.equal(calls.length, 1);
});

test('Apple: nothing is added for a purchase that is not what it says', async () => {
  const { store, calls } = setup();
  for (const body of [
    fromApp(pack(), 'app.decorait.tokens.50'), fromApp(pack({ bundleId: 'com.other' })), fromApp(pack({ productId: 'toString' })),
    fromApp(pack({ environment: 'Xcode' })), fromApp(pack({ environment: 'Sandbox' })), fromApp(pack({ revocationDate: NOW })), fromApp(pack({ transactionId: undefined })),
    { store: 'apple', product: 'app.decorait.tokens.10', receipt: 'made up' }, { store: 'apple', product: 'app.decorait.tokens.10' },
  ]) await assert.rejects(store.take(USER, body), code('INVALID_PURCHASE'));
  // Not a code the app knows, so it keeps the purchase and tries again.
  for (const body of [{}, undefined, { store: 'constructor', product: PLAN, receipt: 'x' }]) await assert.rejects(store.take(USER, body), (e) => !e.code);
  assert.deepEqual(calls, []);
});

test('test purchases count only when they are allowed, and are marked', async () => {
  const { store, calls } = setup({ config: { testPurchases: true } });
  await store.take(USER, fromApp(pack({ environment: 'Sandbox' })));
  assert.equal(calls[0][1].p_is_test, true);
});

test('the database has the last word on whose it is, and a fault means try again', async () => {
  for (const [answer, expected] of [['other', 'OTHER_ACCOUNT'], ['refunded', 'INVALID_PURCHASE'], [{ code: '23503' }, 'OTHER_ACCOUNT']]) {
    await assert.rejects(setup({ answers: { credit_store_tokens: answer } }).store.take(USER, fromApp(pack())), code(expected));
  }
  await setup({ answers: { credit_store_tokens: 'already' } }).store.take(USER, fromApp(pack()));
  await assert.rejects(setup({ answers: { credit_store_tokens: { code: '57014', message: 'slow' } } }).store.take(USER, fromApp(pack())), (e) => !e.status);
});

test('Apple: the app can start a plan but never end one', async () => {
  const { store, calls } = setup();
  await store.take(USER, fromApp(month()));
  const [fn, args] = calls[0];
  assert.equal(fn, 'record_store_plan');
  assert.deepEqual([args.p_external_id, args.p_status, args.p_is_active, args.p_period_end], ['o1', 'active', true, new Date(NOW + 20 * DAY).toISOString()]);
  await store.take(USER, fromApp(month({ expiresDate: NOW - DAY })));
  assert.equal(calls.length, 1);
});

test('Apple: renewing, cancelling, failing to pay and refunds', async () => {
  const late = { expiresDate: NOW - DAY };
  const cases = [
    ['DID_RENEW', {}, { autoRenewStatus: 1 }, 'active', true, NOW + 20 * DAY],
    ['DID_CHANGE_RENEWAL_STATUS', {}, { autoRenewStatus: 0 }, 'canceled', true, NOW + 20 * DAY],
    ['DID_FAIL_TO_RENEW', late, { autoRenewStatus: 1, isInBillingRetryPeriod: true, gracePeriodExpiresDate: NOW + 5 * DAY }, 'past_due', true, NOW + 5 * DAY],
    ['DID_FAIL_TO_RENEW', late, { autoRenewStatus: 1, isInBillingRetryPeriod: true }, 'past_due', false, NOW - DAY],
    ['EXPIRED', late, { autoRenewStatus: 0 }, 'expired', false, NOW - DAY],
    ['REFUND', { revocationDate: NOW }, { autoRenewStatus: 0 }, 'canceled', false, NOW + 20 * DAY],
    ['REFUND', { revocationDate: NOW }, { autoRenewStatus: 1 }, 'past_due', false, NOW + 20 * DAY],
  ];
  for (const [type, t, renewal, status, active, end] of cases) {
    const { store, calls } = setup();
    assert.equal(await store.hearApple(note(type, month(t), renewal)), 'ok');
    const a = calls[0][1];
    assert.deepEqual([a.p_status, a.p_is_active, a.p_period_end, a.p_covers, a.p_at], [status, active, new Date(end).toISOString(), new Date(NOW + (t.expiresDate ? -DAY : 20 * DAY)).toISOString(), new Date(NOW).toISOString()], `${type} ${status}`);
  }
});

test('Apple: packs added, refunded in full or part, and a refund reversed', async () => {
  const heard = async (...n) => { const s = setup(); await s.store.hearApple(note(...n)); return s.calls.map(([fn, a]) => [fn, a.p_tokens ?? a.p_refunded]); };
  assert.deepEqual(await heard('ONE_TIME_CHARGE', pack()), [['credit_store_tokens', 10]]);
  assert.deepEqual(await heard('REFUND', pack({ revocationDate: NOW })), [['credit_store_tokens', 10], ['refund_store_tokens', 10]]);
  assert.deepEqual(await heard('REFUND', pack({ revocationDate: NOW, revocationPercentage: 45_000 })), [['credit_store_tokens', 10], ['refund_store_tokens', 5]]);
  assert.deepEqual(await heard('REFUND_REVERSED', pack()), [['credit_store_tokens', 10], ['refund_store_tokens', 0]]);
  assert.deepEqual(await heard('CONSUMPTION_REQUEST', pack()), []);
  assert.deepEqual(await heard('ONE_TIME_CHARGE', pack({ appAccountToken: undefined })), []);
  assert.deepEqual(await heard('ONE_TIME_CHARGE', pack({ bundleId: 'com.other' })), []);
  const { store } = setup();
  assert.equal(await store.hearApple(signed({ notificationType: 'TEST', data: {} })), 'ignored');
  await assert.rejects(store.hearApple('made up'), NotGenuineError);
  // The outside is Apple's but the inside isn't.
  await assert.rejects(store.hearApple(signed({ notificationType: 'REFUND', data: { signedTransactionInfo: 'x.y.z' } })), NotGenuineError);
});

const TOKEN = 'google-purchase-token.1';
const gPack = (over = {}, line = {}) => ({ [`productsv2/tokens/${TOKEN}`]: {
  purchaseStateContext: { purchaseState: 'PURCHASED' }, obfuscatedExternalAccountId: USER,
  productLineItem: [{ productId: 'app.decorait.tokens.20', productOfferDetails: { quantity: 1, refundableQuantity: 1, consumptionState: 'CONSUMPTION_STATE_YET_TO_BE_CONSUMED', ...line } }], ...over,
} });
const gPlan = (over = {}, ends = NOW + 9 * DAY) => ({ [`subscriptionsv2/tokens/${TOKEN}`]: {
  subscriptionState: 'SUBSCRIPTION_STATE_ACTIVE', acknowledgementState: 'ACKNOWLEDGEMENT_STATE_PENDING',
  externalAccountIdentifiers: { obfuscatedExternalAccountId: USER }, lineItems: [{ productId: PLAN, expiryTime: new Date(ends).toISOString() }], ...over,
} });
const play = (product, receipt = TOKEN) => ({ store: 'google', product, receipt });
const pushed = (n) => ({ message: { data: Buffer.from(JSON.stringify({ packageName: 'app.decorait', eventTimeMillis: String(NOW), ...n })).toString('base64') } });

test('Google: a pack is checked, added, and only then used up', async () => {
  const { store, calls, asked } = setup({ play: gPack() });
  await store.take(USER, play('app.decorait.tokens.20'));
  assert.deepEqual([calls[0][1].p_tokens, calls[0][1].p_external_id], [20, TOKEN]);
  assert.deepEqual(asked, [`GET productsv2/tokens/${TOKEN}`, `POST products/app.decorait.tokens.20/tokens/${TOKEN}:consume`]);
  const broken = setup({ play: gPack(), answers: { credit_store_tokens: { code: 'x', message: 'x' } } });
  await assert.rejects(broken.store.take(USER, play('app.decorait.tokens.20')));
  assert.equal(broken.asked.length, 1);
  // Failing to use it up doesn't undo it: the app does that too.
  await setup({ play: { ...gPack(), [`products/app.decorait.tokens.20/tokens/${TOKEN}:consume`]: 500 } }).store.take(USER, play('app.decorait.tokens.20'));
});

test('Google: unpaid, unknown, test, mismatched and other people’s purchases', async () => {
  const cases = [
    [gPack({ purchaseStateContext: { purchaseState: 'PENDING' } }), 'NOT_PAID'], [gPack({ purchaseStateContext: { purchaseState: 'CANCELLED' } }), 'INVALID_PURCHASE'],
    [gPack({ obfuscatedExternalAccountId: OTHER }), 'OTHER_ACCOUNT'], [gPack({ testPurchaseContext: { fopType: 'TEST' } }), 'INVALID_PURCHASE'],
    [gPack({ productLineItem: [{ productId: 'app.decorait.tokens.10' }] }), 'INVALID_PURCHASE'], [{}, 'INVALID_PURCHASE'],
  ];
  for (const [p, expected] of cases) {
    const { store, calls } = setup({ play: p });
    await assert.rejects(store.take(USER, play('app.decorait.tokens.20')), code(expected));
    assert.deepEqual(calls, []);
  }
  const { store, asked } = setup();
  await assert.rejects(store.take(USER, play('app.decorait.tokens.20', '../../x')), code('INVALID_PURCHASE'));
  assert.deepEqual(asked, []);
  // Google being down, or our key being wrong, isn't the buyer's fault.
  for (const status of [500, 401, 403, 429]) {
    await assert.rejects(setup({ play: { [`productsv2/tokens/${TOKEN}`]: status } }).store.take(USER, play('app.decorait.tokens.20')), (e) => !e.code);
  }
});

test('Google: how a plan stands is what Google says now', async () => {
  const states = [['ACTIVE', 'active', true], ['CANCELED', 'canceled', true], ['IN_GRACE_PERIOD', 'past_due', true], ['ON_HOLD', 'past_due', false], ['PAUSED', 'past_due', false], ['EXPIRED', 'expired', false]];
  for (const [state, status, active] of states) {
    const { store, calls, asked } = setup({ play: gPlan({ subscriptionState: `SUBSCRIPTION_STATE_${state}` }) });
    await store.hearGoogle(pushed({ subscriptionNotification: { purchaseToken: TOKEN, notificationType: 2 } }));
    assert.deepEqual([calls[0][1].p_status, calls[0][1].p_is_active], [status, active], state);
    assert.equal(asked.some((a) => a.endsWith(':acknowledge')), active);
  }
  const over = setup({ play: gPlan({ subscriptionState: 'SUBSCRIPTION_STATE_CANCELED' }, NOW - DAY) });
  await over.store.hearGoogle(pushed({ voidedPurchaseNotification: { purchaseToken: TOKEN, productType: 1 } }));
  assert.equal(over.calls[0][1].p_is_active, false);
  const waiting = setup({ play: gPlan({ subscriptionState: 'SUBSCRIPTION_STATE_PENDING' }) });
  await assert.rejects(waiting.store.take(USER, play(PLAN)), code('NOT_PAID'));
  assert.equal(await waiting.store.hearGoogle(pushed({ subscriptionNotification: { purchaseToken: TOKEN } })), 'ignored');
});

test('Google: a plan taken up again belongs to whoever had it, and replaces the old one', async () => {
  const { store, calls } = setup({ play: gPlan({ externalAccountIdentifiers: undefined, linkedPurchaseToken: 'old-token-1' }), rows: { 'old-token-1': { user_id: USER } } });
  await store.hearGoogle(pushed({ subscriptionNotification: { purchaseToken: TOKEN } }));
  assert.deepEqual(calls.map(([, a]) => [a.p_external_id, a.p_user_id, a.p_is_active]), [[TOKEN, USER, true], ['old-token-1', null, false]]);
});

test('Google: refunds, and messages that are not for us', async () => {
  const refunds = async (p, voided) => { const s = setup({ play: p }); await s.store.hearGoogle(pushed({ voidedPurchaseNotification: { purchaseToken: TOKEN, productType: 2, ...voided } })); return s.calls.at(-1)[1].p_refunded; };
  assert.equal(await refunds(gPack({ purchaseStateContext: { purchaseState: 'CANCELLED' } }), { refundType: 1 }), 20);
  assert.equal(await refunds(gPack({}, { quantity: 3, refundableQuantity: 2 }), { refundType: 2 }), 20);
  const { store, calls } = setup({ play: gPack() });
  for (const m of [undefined, {}, { message: { data: '!!' } }, pushed({ packageName: 'com.other', oneTimeProductNotification: { purchaseToken: TOKEN } }), pushed({ testNotification: { version: '1.0' } })]) {
    assert.equal(await store.hearGoogle(m), 'ignored');
  }
  assert.deepEqual(calls, []);
  assert.equal(await store.hearGoogle(pushed({ oneTimeProductNotification: { purchaseToken: TOKEN, notificationType: 1 } })), 'added');
});

test('only Google itself can send Google’s messages', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  let fetches = 0;
  const check = createGoogleCallerCheck({ audience: 'aud', email: 'push@p.iam', now: () => NOW, fetchImpl: async () => { fetches += 1; return { ok: true, json: async () => ({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1' }] }) }; } });
  const good = { aud: 'aud', email: 'push@p.iam', email_verified: true, iss: 'https://accounts.google.com', exp: NOW / 1000 + 60 };
  const bearer = (claims, head = {}, key = privateKey) => {
    const text = `${b64({ alg: 'RS256', kid: 'k1', ...head })}.${b64({ ...good, ...claims })}`;
    return `Bearer ${text}.${sign('RSA-SHA256', Buffer.from(text), key).toString('base64url')}`;
  };
  assert.equal(await check(bearer()), true);
  for (const bad of [bearer({ aud: 'x' }), bearer({ email: 'x' }), bearer({ email_verified: false }), bearer({ iss: 'x' }), bearer({ exp: NOW / 1000 - 120 }), bearer({ exp: undefined }),
    bearer({}, { alg: 'none' }), bearer({}, { kid: 'k2' }), bearer({}, { kid: 'k3' }), bearer({}, {}, service.privateKey), undefined, 'Bearer x', 'Bearer a.b.c']) assert.equal(await check(bad), false);
  assert.equal(fetches, 1);
});

test('a store is on only when everything it needs is there', async () => {
  const env = { GOOGLE_PLAY_PACKAGE_NAME: 'a', GOOGLE_PLAY_SERVICE_ACCOUNT: JSON.stringify(account), GOOGLE_PLAY_PUSH_EMAIL: 'e', GOOGLE_PLAY_PUSH_AUDIENCE: 'u' };
  assert.deepEqual(storeConfig({}, assert.fail), { apple: null, google: null, testPurchases: false });
  assert.equal(storeConfig(env, assert.fail).google.packageName, 'a');
  const said = [];
  assert.equal(storeConfig({ ...env, GOOGLE_PLAY_PUSH_EMAIL: '' }, (w) => said.push(w)).google, null);
  assert.equal(storeConfig({ ...env, GOOGLE_PLAY_SERVICE_ACCOUNT: '{}' }, (w) => said.push(w)).google, null);
  assert.match(said[0], /GOOGLE_PLAY_PUSH_EMAIL/);
  assert.equal(said.length, 2);
  assert.equal(await setup().store.probe(), true);
  assert.equal(await setup({ tableError: { code: 'PGRST205' } }).store.probe(), false);
  assert.deepEqual(setup({ config: { google: null } }).store.stores, ['apple']);
});
