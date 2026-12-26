/**
 * Generation jobs in Supabase (sql/generation_jobs.sql). Only the server
 * reads or writes the table. Every change to a running job is conditional on
 * it still running, so when two servers reach for the same job (a deploy, a
 * clean-up) exactly one of them finishes it, and only that one refunds.
 */

const TABLE = 'generation_jobs';
const ACTIVE = ['queued', 'running'];
const UNIQUE_VIOLATION = '23505';

export function createJobStore({ supabase }) {
  const run = async (query, what) => {
    const { data, error } = await query;
    if (error) throw Object.assign(new Error(`generation_jobs ${what}: ${error.message || error}`), { code: error.code });
    return data;
  };
  const table = () => supabase.from(TABLE);

  return {
    /** Whether the table exists (the SQL has been run). */
    async probe() {
      if (!supabase) return false;
      const { error } = await table().select('id').limit(1);
      return !error;
    },
    /** @returns {Promise<object|null>} null when this client_key already has a job */
    async create(row) {
      try {
        return await run(table().insert(row).select('*').single(), 'insert');
      } catch (err) {
        if (err.code === UNIQUE_VIOLATION) return null;
        throw err;
      }
    },
    byKey: (userId, clientKey) => run(table().select('*').eq('user_id', userId).eq('client_key', clientKey).maybeSingle(), 'read'),
    get: (userId, id) => run(table().select('*').eq('user_id', userId).eq('id', id).maybeSingle(), 'read'),
    list: (userId, limit) => run(table().select('*').eq('user_id', userId).order('created_at', { ascending: false }).limit(limit), 'list'),
    async countActive(userId) {
      return (await run(table().select('id').eq('user_id', userId).in('status', ACTIVE).limit(20), 'count')).length;
    },
    /** Change a job that is still going. @returns {Promise<object|null>} null when it no longer is */
    async updateActive(id, patch) {
      const rows = await run(table().update(patch).eq('id', id).in('status', ACTIVE).select('*'), 'update');
      return rows?.[0] || null;
    },
    /** Take over a job whose server went quiet. Only one taker wins. */
    async claim(row, at) {
      const rows = await run(table().update({ heartbeat_at: at }).eq('id', row.id).eq('heartbeat_at', row.heartbeat_at)
        .in('status', ACTIVE).select('*'), 'claim');
      return rows?.[0] || null;
    },
    stale: (before, limit = 20) => run(table().select('*').in('status', ACTIVE).lt('heartbeat_at', before).limit(limit), 'stale'),
    expired: (before, limit = 50) => run(table().select('id, result_path').lt('created_at', before)
      .in('status', ['succeeded', 'failed']).limit(limit), 'expired'),
    remove: (ids) => run(table().delete().in('id', ids), 'delete'),
  };
}
