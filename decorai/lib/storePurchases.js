/**
 * What's bought in the iPhone and Android apps.
 *
 * Two things tell the server about a purchase, in any order and more than
 * once: the app, right after paying (POST /api/purchases), and the store
 * itself (/webhook/apple, /webhook/google), which also reports renewals,
 * cancellations and refunds. Neither is taken at its word: Apple signs what it
 * says, and Google is asked. sql/store_purchases.sql makes each purchase count
 * once.
 *
 * Unit-tested in test/unit/storePurchases.test.mjs.
 */

import { createAppleVerifier } from './appleJws.js';
import { createGoogleCallerCheck, createGoogleSignIn, parseServiceAccount } from './googleAuth.js';
import { isMissing } from './entitlements.js';

const PLAN = 'app.decorait.plan.monthly';
/** Tokens in a pack; 0 for the plan; undefined for anything not sold here. */
export const PRODUCTS = {
  'app.decorait.tokens.10': 10, 'app.decorait.tokens.20': 20, 'app.decorait.tokens.50': 50, [PLAN]: 0,
};
const known = (product) => Object.hasOwn(PRODUCTS, String(product));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The account a purchase was made for, if the store says. */
const accountId = (id) => (UUID.test(id || '') ? id.toLowerCase() : null);
const iso = (ms) => (Number(ms) > 0 ? new Date(Number(ms)).toISOString() : null);

/** Why a purchase wasn't taken. The apps know these codes; anything else they try again later. */
export class PurchaseError extends Error {
  constructor(code) { super(code); this.code = code; this.status = code === 'INVALID_PURCHASE' ? 422 : 409; }
}
const invalid = () => new PurchaseError('INVALID_PURCHASE');

/** Which stores are set up. Half set up counts as not, and says what's missing. */
export function storeConfig(env, warn = console.warn) {
  const get = (name) => env[name]?.trim() || '';
  const names = ['GOOGLE_PLAY_PACKAGE_NAME', 'GOOGLE_PLAY_SERVICE_ACCOUNT', 'GOOGLE_PLAY_PUSH_EMAIL', 'GOOGLE_PLAY_PUSH_AUDIENCE'];
  const missing = names.filter((n) => !get(n));
  const account = parseServiceAccount(get('GOOGLE_PLAY_SERVICE_ACCOUNT'));
  if (missing.length && missing.length < names.length) warn(`[purchases] Google Play is off: ${missing.join(', ')} not set`);
  else if (!missing.length && !account) warn('[purchases] Google Play is off: GOOGLE_PLAY_SERVICE_ACCOUNT is not a service account JSON');
  return {
    apple: get('APPLE_IAP_BUNDLE_ID') ? { bundleId: get('APPLE_IAP_BUNDLE_ID') } : null,
    google: !missing.length && account
      ? { packageName: get(names[0]), account, email: get(names[2]), audience: get(names[3]) } : null,
    testPurchases: get('STORE_TEST_PURCHASES') === 'on',
  };
}

/**
 * @param {object} deps
 * @param {object|null} deps.supabase service-role client
 * @param {typeof fetch} deps.fetchImpl
 * @param {ReturnType<typeof storeConfig>} deps.config
 * @param {(jws: string) => object} [deps.readApple] for tests
 */
export function createStorePurchases({ supabase, fetchImpl, config, readApple = createAppleVerifier(), now = Date.now, warn = console.warn }) {
  const { apple, google, testPurchases } = config;

  async function rpc(name, args) {
    const { data, error } = await supabase.rpc(name, args);
    // The account is gone. Nothing to add to, and asking again won't help.
    if (error?.code === '23503') return 'other';
    if (error) throw new Error(`${name}: ${error.message || error}`);
    return data;
  }

  const credit = (provider, p) => rpc('credit_store_tokens', {
    p_user_id: p.userId, p_provider: provider, p_external_id: p.id, p_product: p.product, p_tokens: p.tokens, p_is_test: p.test,
  });
  const plan = (provider, p) => rpc('record_store_plan', {
    p_user_id: p.userId, p_provider: provider, p_external_id: p.id, p_product: PLAN, p_status: p.status,
    p_is_active: p.isActive, p_period_end: p.periodEnd, p_covers: p.covers ?? null, p_at: p.at, p_is_test: p.test,
  });
  /** The first news of a purchase can be its refund: it's added first, so that a reversal has something to give back. */
  async function refund(provider, p, refunded, at) {
    if (p.userId) await credit(provider, p);
    return rpc('refund_store_tokens', { p_provider: provider, p_external_id: p.id, p_refunded: refunded, p_at: at });
  }

  /** For the app: the wrong account, or a refunded purchase, isn't added. */
  function answer(result) {
    if (result === 'other') throw new PurchaseError('OTHER_ACCOUNT');
    if (result === 'refunded' || result === 'unknown') throw invalid();
  }
  function ownedBy(userId, buyer) {
    if (buyer && buyer !== userId.toLowerCase()) throw new PurchaseError('OTHER_ACCOUNT');
  }

  // ── Apple ─────────────────────────────────────────────────────────────────

  /** A signed transaction from this app, or null if it isn't one to act on. */
  function appleTransaction(t) {
    const test = t.environment === 'Sandbox';
    if (t.bundleId !== apple.bundleId || !known(t.productId) || (!test && t.environment !== 'Production')) return null;
    if (test && !testPurchases) return null;
    return {
      product: t.productId,
      id: String((t.productId === PLAN ? t.originalTransactionId : t.transactionId) || ''),
      userId: accountId(t.appAccountToken),
      tokens: PRODUCTS[t.productId] * Math.max(1, Number(t.quantity) || 1),
      revoked: Boolean(t.revocationDate),
      expires: Number(t.expiresDate) || 0,
      test,
    };
  }

  /** How a plan stands, from its latest transaction and what Apple says of its renewal. */
  function applePlan(t, renewal, at) {
    const grace = Number(renewal?.gracePeriodExpiresDate) || 0;
    const until = t.revoked ? t.expires : Math.max(t.expires, grace);
    const isActive = !t.revoked && until > now();
    const renews = renewal?.autoRenewStatus !== 0;
    // 'canceled' means it won't bill again; they keep what they've paid for.
    const status = isActive && t.expires > now() ? (renews ? 'active' : 'canceled')
      : isActive || (renews && (renewal?.isInBillingRetryPeriod || t.revoked)) ? 'past_due'
        : t.revoked ? 'canceled' : 'expired';
    return { ...t, status, isActive, periodEnd: iso(until), covers: iso(t.expires), at: iso(at) };
  }

  async function takeApple(userId, product, receipt) {
    let signed;
    try { signed = readApple(receipt); } catch (err) {
      warn(`[purchases] not taken from Apple: ${err.message}`);
      throw invalid();
    }
    const t = appleTransaction(signed);
    if (!t?.id || t.product !== product || t.revoked) throw invalid();
    ownedBy(userId, t.userId);
    if (product !== PLAN) return answer(await credit('apple', { ...t, userId }));
    // An ended period, sent late: paid for, over, and nothing to add. Only
    // Apple itself says when a plan ends (it may be in its grace period).
    if (t.expires <= now()) return undefined;
    return answer(await plan('apple', applePlan({ ...t, userId }, null, signed.signedDate)));
  }

  /** An App Store Server Notification (version 2). Throws NotGenuineError, or anything else to have it sent again. */
  async function hearApple(signedPayload) {
    const note = readApple(signedPayload);
    if (!note.data?.signedTransactionInfo) return 'ignored';
    const t = appleTransaction(readApple(note.data.signedTransactionInfo));
    if (!t?.id) return 'ignored';
    if (t.product === PLAN) {
      const renewal = note.data.signedRenewalInfo ? readApple(note.data.signedRenewalInfo) : null;
      return plan('apple', applePlan(t, renewal, note.signedDate));
    }
    if (note.notificationType === 'ONE_TIME_CHARGE') return t.userId ? credit('apple', t) : 'ignored';
    if (note.notificationType === 'REFUND') {
      const share = Number(readApple(note.data.signedTransactionInfo).revocationPercentage) || 100_000;
      return refund('apple', t, Math.ceil((t.tokens * Math.min(share, 100_000)) / 100_000), iso(note.signedDate));
    }
    if (note.notificationType === 'REFUND_REVERSED') return refund('apple', t, 0, iso(note.signedDate));
    return 'ignored';
  }

  // ── Google ────────────────────────────────────────────────────────────────

  const signIn = google && createGoogleSignIn(google.account, 'https://www.googleapis.com/auth/androidpublisher', { fetchImpl, now });
  const fromGoogle = google && createGoogleCallerCheck({ audience: google.audience, email: google.email, fetchImpl, now });

  /** @returns {Promise<object|null>} null when Google knows no such purchase */
  async function play(path, method = 'GET') {
    const response = await fetchImpl(`https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(google.packageName)}/purchases/${path}`, {
      method,
      headers: { Authorization: `Bearer ${await signIn()}`, 'Content-Type': 'application/json' },
      ...(method === 'POST' ? { body: '{}' } : {}),
    });
    if (response.ok) return response.json().catch(() => ({}));
    // Nonsense, not found, or too long ago.
    if ([400, 404, 410].includes(response.status)) {
      warn(`[purchases] Google Play doesn't know a purchase (HTTP ${response.status}). If this keeps happening, check GOOGLE_PLAY_PACKAGE_NAME.`);
      return null;
    }
    throw new Error(`Google Play: HTTP ${response.status}`);
  }

  /** Google refunds what isn't finished in three days. The app does this too, so failing here only costs a warning. */
  const finish = (path) => play(path, 'POST').catch((err) => warn(`[purchases] not finished at Google Play: ${err.message}`));

  /** Tokens, as Google has them now. */
  async function googlePack(token) {
    const p = await play(`productsv2/tokens/${encodeURIComponent(token)}`);
    const line = p?.productLineItem?.find((l) => PRODUCTS[l.productId] > 0);
    if (!line) return null;
    const test = Boolean(p.testPurchaseContext);
    if (test && !testPurchases) return null;
    const { quantity, refundableQuantity, consumptionState } = line.productOfferDetails || {};
    return {
      id: token, product: line.productId, userId: accountId(p.obfuscatedExternalAccountId), test,
      state: p.purchaseStateContext?.purchaseState,
      tokens: PRODUCTS[line.productId] * (quantity || 1),
      refundable: PRODUCTS[line.productId] * (refundableQuantity ?? quantity ?? 1),
      open: consumptionState !== 'CONSUMPTION_STATE_CONSUMED',
    };
  }

  async function creditGoogle(p) {
    const result = await credit('google', p);
    if (p.open && (result === 'added' || result === 'already')) {
      await finish(`products/${p.product}/tokens/${encodeURIComponent(p.id)}:consume`);
    }
    return result;
  }

  /** The plan, as Google has it now. */
  async function googlePlan(token) {
    const at = new Date(now()).toISOString();
    const p = await play(`subscriptionsv2/tokens/${encodeURIComponent(token)}`);
    const line = p?.lineItems?.find((l) => l.productId === PLAN);
    const test = Boolean(p?.testPurchase);
    if (!line || (test && !testPurchases)) return null;
    const state = String(p.subscriptionState).replace('SUBSCRIPTION_STATE_', '');
    const ends = Date.parse(line.expiryTime) || 0;
    const status = { ACTIVE: 'active', CANCELED: 'canceled', IN_GRACE_PERIOD: 'past_due', ON_HOLD: 'past_due', PAUSED: 'past_due' }[state] || 'expired';
    return {
      id: token, test, status, at,
      waiting: state === 'PENDING',
      userId: accountId(p.externalAccountIdentifiers?.obfuscatedExternalAccountId),
      isActive: ['ACTIVE', 'CANCELED', 'IN_GRACE_PERIOD'].includes(state) && ends > now(),
      periodEnd: iso(ends),
      // Bought again, in the app or in Play itself: the plan this one follows.
      follows: p.linkedPurchaseToken || p.outOfAppPurchaseContext?.expiredPurchaseToken || null,
      open: p.acknowledgementState === 'ACKNOWLEDGEMENT_STATE_PENDING',
    };
  }

  async function recordGooglePlan(p) {
    let { userId } = p;
    if (!userId && p.follows) {
      const { data, error } = await supabase.from('store_purchases').select('user_id')
        .eq('provider', 'google').eq('external_id', p.follows).maybeSingle();
      if (error) throw new Error(`store_purchases: ${error.message || error}`);
      userId = data?.user_id || null;
    }
    const result = await plan('google', { ...p, userId });
    if (result !== 'ok') return result;
    if (p.follows) {
      await plan('google', { id: p.follows, userId: null, status: 'expired', isActive: false, periodEnd: p.at, at: p.at, test: p.test });
    }
    if (p.open && p.isActive) await finish(`subscriptions/${PLAN}/tokens/${encodeURIComponent(p.id)}:acknowledge`);
    return result;
  }

  async function takeGoogle(userId, product, token) {
    if (!/^[\w.:-]{10,1000}$/.test(token)) throw invalid();
    if (product === PLAN) {
      const p = await googlePlan(token);
      if (!p) throw invalid();
      if (p.waiting) throw new PurchaseError('NOT_PAID');
      ownedBy(userId, p.userId);
      return answer(await recordGooglePlan({ ...p, userId }));
    }
    const p = await googlePack(token);
    if (!p || p.product !== product) throw invalid();
    if (p.state === 'PENDING') throw new PurchaseError('NOT_PAID');
    if (p.state !== 'PURCHASED') throw invalid();
    ownedBy(userId, p.userId);
    return answer(await creditGoogle({ ...p, userId }));
  }

  /** A real-time developer notification. Only says that something changed: Google is asked what. */
  async function hearGoogle(message) {
    let note;
    try { note = JSON.parse(Buffer.from(message?.message?.data || '', 'base64').toString()); } catch { return 'ignored'; }
    if (note?.packageName !== google.packageName) return 'ignored';

    const voided = note.voidedPurchaseNotification;
    const planToken = note.subscriptionNotification?.purchaseToken || (voided?.productType === 1 && voided.purchaseToken);
    if (planToken) {
      const p = await googlePlan(planToken);
      return p && !p.waiting ? recordGooglePlan(p) : 'ignored';
    }
    const packToken = note.oneTimeProductNotification?.purchaseToken || voided?.purchaseToken;
    if (!packToken) return 'ignored';
    const p = await googlePack(packToken);
    if (!p) return 'ignored';
    if (voided) {
      return refund('google', p, voided.refundType === 2 ? p.tokens - p.refundable : p.tokens, iso(note.eventTimeMillis) || new Date(now()).toISOString());
    }
    return p.state === 'PURCHASED' && p.userId ? creditGoogle(p) : 'ignored';
  }

  // ── Both ──────────────────────────────────────────────────────────────────

  /** From the app. Returns once it's recorded; throws PurchaseError if it can't be, or anything else to try again. */
  async function take(userId, { store, product, receipt } = {}) {
    const how = store === 'apple' && apple ? takeApple : store === 'google' && google ? takeGoogle : null;
    if (!how) throw new Error('that store is not set up');
    if (!known(product) || typeof receipt !== 'string' || !receipt) throw invalid();
    await how(userId, product, receipt);
  }

  /** Whether the tables are there. */
  async function probe() {
    if (!supabase || (!apple && !google)) return false;
    const { error } = await supabase.from('store_purchases').select('provider').limit(1);
    if (error && !isMissing(error)) throw new Error(error.message);
    return !error;
  }

  return {
    take, probe, hearApple, hearGoogle, fromGoogle,
    stores: [apple && 'apple', google && 'google'].filter(Boolean),
  };
}
