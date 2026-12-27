/**
 * Who sold a subscription, and whether it's still paid for
 * (sql/subscription_entitlements.sql). Stripe's webhook writes through here;
 * plans bought in the apps go through sql/store_purchases.sql, which calls the
 * same function.
 *
 * Unit-tested in test/unit/entitlements.test.mjs.
 */

/** Postgres and PostgREST for "there is no such function / table". */
const MISSING = new Set(['42883', '42P01', 'PGRST202', 'PGRST205']);
export const isMissing = (error) => MISSING.has(error?.code);

export function createEntitlements({ supabase, warn = console.warn }) {
  let warned = false;

  /**
   * @param {{ userId: string, provider: 'stripe'|'apple'|'google', externalId: string, customerId?: string|null,
   *           status: string, isActive: boolean, periodEnd: string|null }} e
   * Throws on a database error, so the store's webhook is sent again.
   */
  async function apply(e) {
    const { error } = await supabase.rpc('apply_subscription_entitlement', {
      p_user_id: e.userId,
      p_provider: e.provider,
      p_external_id: e.externalId,
      p_customer_id: e.customerId || null,
      p_status: e.status,
      p_is_active: e.isActive,
      p_period_end: e.periodEnd,
    });
    if (!error) return;
    // The account has been deleted; its plan was cancelled then (lib/account.js)
    // and this is the store saying so. Sending it again wouldn't help.
    if (error.code === '23503') return;
    if (!isMissing(error)) throw new Error(`apply_subscription_entitlement: ${error.message || error}`);
    // Before the SQL is run there are only Stripe subscriptions: one row each, as before.
    if (e.provider !== 'stripe') throw new Error('Run sql/subscription_entitlements.sql before selling plans in the apps');
    if (!warned) {
      warned = true;
      warn('[subscriptions] apply_subscription_entitlement not found — writing user_subscriptions directly. Run sql/subscription_entitlements.sql in Supabase.');
    }
    const { error: writeError } = await supabase.from('user_subscriptions').upsert({
      user_id: e.userId,
      stripe_subscription_id: e.externalId,
      stripe_customer_id: e.customerId,
      status: e.status,
      current_period_end: e.periodEnd,
      is_active: e.isActive,
    }, { onConflict: 'user_id' });
    if (writeError) throw new Error(`user_subscriptions: ${writeError.message || writeError}`);
  }

  /** The account's subscriptions that may still bill: [{ provider, external_id }]. */
  async function active(userId) {
    const { data, error } = await supabase.from('subscription_entitlements')
      .select('provider, external_id, status').eq('user_id', userId);
    if (!error) return data.filter((r) => !['canceled', 'expired', 'incomplete_expired'].includes(r.status));
    if (!isMissing(error)) throw new Error(`subscription_entitlements: ${error.message || error}`);
    const { data: row, error: readError } = await supabase.from('user_subscriptions')
      .select('stripe_subscription_id, status').eq('user_id', userId).maybeSingle();
    if (readError) throw new Error(`user_subscriptions: ${readError.message || readError}`);
    return row?.stripe_subscription_id && row.status !== 'canceled'
      ? [{ provider: 'stripe', external_id: row.stripe_subscription_id }]
      : [];
  }

  return { apply, active };
}
