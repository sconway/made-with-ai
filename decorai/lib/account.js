/**
 * Deleting an account, for good (DELETE /api/account). Both app stores
 * require it wherever an account can be made.
 *
 * The order matters, because any step can fail and the person then tries
 * again: stop the billing first (a deleted account must never keep paying),
 * then the files (once the account is gone nothing says whose they are), then
 * the rows, and the sign-in itself last. A failure stops there, says so, and
 * leaves an account that can still sign in and finish the job.
 *
 * Plans bought in the App Store or Google Play can only be cancelled by the
 * person, in the store: the answer lists those so the app can say so.
 *
 * Unit-tested in test/unit/account.test.mjs.
 */

import { isMissing } from './entitlements.js';

/**
 * Everything keyed by user_id. Tables that aren't set up are skipped.
 * `payments` is not here on purpose: it's the record of money taken, and what
 * becomes of it is set by its own foreign key to auth.users (README, "Deleting
 * an account"). If that key forbids the delete, the last step says so.
 */
export const USER_TABLES = [
  'push_devices', 'generation_jobs', 'user_rooms', 'user_generated_designs', 'shared_designs', 'user_layouts',
  'user_saved_layouts', 'user_woodworking_projects', 'free_generation_usage', 'user_credits',
  'subscription_entitlements', 'user_subscriptions',
];

export class DeleteAccountError extends Error {
  constructor(step, cause) { super(`${step}: ${cause?.message || cause}`); this.step = step; }
}

/**
 * @param {object} deps
 * @param {object} deps.supabase service-role client
 * @param {string} deps.bucket
 * @param {{ active: Function }} deps.entitlements
 * @param {(subscriptionId: string) => Promise<unknown>} deps.cancelStripe
 * @param {(userId: string) => void} [deps.forget] drop what this server holds in memory
 */
export function createAccounts({ supabase, bucket, entitlements, cancelStripe, forget = () => {} }) {
  const files = () => supabase.storage.from(bucket);

  /** Every file under a folder, however deep. */
  async function listAll(folder) {
    const out = [];
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await files().list(folder, { limit: 1000, offset });
      if (error) throw error;
      for (const entry of data) {
        const path = `${folder}/${entry.name}`;
        // A folder has no id of its own.
        if (entry.id) out.push(path);
        else out.push(...await listAll(path));
      }
      if (data.length < 1000) return out;
    }
  }

  async function removeAll(paths) {
    for (let i = 0; i < paths.length; i += 500) {
      const { error } = await files().remove(paths.slice(i, i + 500));
      if (error) throw error;
    }
  }

  const step = async (name, fn) => {
    try {
      return await fn();
    } catch (err) {
      throw err instanceof DeleteAccountError ? err : new DeleteAccountError(name, err);
    }
  };

  /** @returns {Promise<{ storeSubscriptions: string[] }>} throws DeleteAccountError */
  async function deleteAccount(userId) {
    if (!/^[0-9a-f-]{36}$/i.test(String(userId))) throw new DeleteAccountError('account', 'no account id');

    const plans = await step('subscription', () => entitlements.active(userId));
    for (const plan of plans.filter((p) => p.provider === 'stripe')) {
      await step('subscription', async () => {
        try {
          await cancelStripe(plan.external_id);
        } catch (err) {
          // Already gone at Stripe: nothing left to bill.
          if (err?.code !== 'resource_missing') throw err;
        }
      });
    }

    await step('files', async () => {
      const paths = await listAll(userId);
      const { data: shared, error } = await supabase.from('shared_designs').select('id').eq('user_id', userId);
      if (error && !isMissing(error)) throw error;
      for (const { id } of shared || []) paths.push(`shared/${id}/card.jpg`, `shared/${id}/og.jpg`);
      await removeAll(paths);
    });

    await step('data', async () => {
      for (const table of USER_TABLES) {
        const { error } = await supabase.from(table).delete().eq('user_id', userId);
        if (error && !isMissing(error)) throw new Error(`${table}: ${error.message || error}`);
      }
    });

    await step('sign-in', async () => {
      const { error } = await supabase.auth.admin.deleteUser(userId);
      if (error) throw error;
    });
    forget(userId);
    return { storeSubscriptions: [...new Set(plans.filter((p) => p.provider !== 'stripe').map((p) => p.provider))] };
  }

  return { deleteAccount };
}
