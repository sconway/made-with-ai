import { createHmac } from 'node:crypto';

/**
 * Fixed-window rate limiting (Express middleware factory), counted in this
 * process or in a store every server shares.
 *
 * Bounds how much a single client can spend on the paid AI providers, or send
 * as email, in a burst. The durable per-account bound on spend is the daily
 * cap in lib/freeDailyCap.js.
 *
 * - Without a store, counts live in this process: they reset on deploy, and
 *   with N servers a client gets N times the limit. Kept for the general
 *   limiter, which sees every request (page files, status polling), where a
 *   database call each time would cost more than it protects.
 * - With a store (createSharedRateStore below), every server counts in one
 *   place, Supabase (sql/rate_limits.sql), so a limit means the same with one
 *   server or ten, and survives a deploy.
 *
 * @param {object} opts
 * @param {number} opts.windowMs
 * @param {number} opts.max
 * @param {(req) => string|null} opts.keyFn  a falsy key means "can't key this
 *   request": it is let through so downstream auth can deal with it.
 * @param {string} [opts.message]
 * @param {string} [opts.name]   names the limiter in the shared store, so two
 *   limiters keyed on the same IP count separately. Required with a store.
 * @param {ReturnType<typeof createSharedRateStore>} [opts.store]
 */
export function createRateLimiter({ windowMs, max, keyFn, message, name, store }) {
  const tooMany = (res, resetAt, now) => {
    const seconds = Math.min(Math.ceil(windowMs / 1000), Math.max(1, Math.ceil((resetAt - now) / 1000)));
    res.set('Retry-After', String(seconds));
    return res.status(429).json({ error: message || 'Too many requests' });
  };

  if (store) {
    if (!name) throw new Error('createRateLimiter: a limiter with a shared store needs a name');
    return async function rateLimit(req, res, next) {
      const key = keyFn(req);
      if (!key) return next();
      const { count, resetAt } = await store.hit(`${name}:${key}`, windowMs);
      if (count > max) return tooMany(res, resetAt, Date.now());
      return next();
    };
  }

  const local = createLocalCounter();
  return function rateLimit(req, res, next) {
    const key = keyFn(req);
    if (!key) return next(); // unkeyable (e.g. no auth header on a user-keyed limiter) — let downstream auth handle it
    const now = Date.now();
    const { count, resetAt } = local.hit(key, windowMs, now);
    if (count > max) return tooMany(res, resetAt, now);
    return next();
  };
}

/**
 * One limit, counted per account when the request is signed in and per IP
 * when it isn't.
 *
 * Phones on one mobile carrier can share an IP address by the thousand, so a
 * per-IP limit sized for a household would lock strangers out for each other.
 * Signed in, the account carries the limit and the address gets a looser one
 * (`ipFactor` times it), which still bounds someone making accounts in bulk.
 *
 * @param {object} opts as createRateLimiter's, with `ipKey` and `userKey` for keyFn
 * @param {number} [opts.ipFactor]
 */
export function createAccountLimiter({ ipKey, userKey, max, name, ipFactor = 5, ...rest }) {
  const named = (suffix) => (name ? { name: `${name}${suffix}` } : {});
  const signedOut = createRateLimiter({ ...rest, ...named(''), max, keyFn: ipKey });
  const account = createRateLimiter({ ...rest, ...named('-account'), max, keyFn: userKey });
  const address = createRateLimiter({ ...rest, ...named('-shared-ip'), max: max * ipFactor, keyFn: ipKey });
  return function accountLimit(req, res, next) {
    if (!userKey(req)) return signedOut(req, res, next);
    return account(req, res, (err) => (err ? next(err) : address(req, res, next)));
  };
}

/** Counts per key in a Map; windows start at a key's first hit. */
function createLocalCounter() {
  const hits = new Map(); // key -> { count, resetAt }
  let lastSweep = 0;
  return {
    hit(key, windowMs, now = Date.now()) {
      if (now - lastSweep > Math.min(windowMs, 10 * 60_000)) {
        for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
        lastSweep = now;
      }
      let entry = hits.get(key);
      if (!entry || entry.resetAt <= now) {
        entry = { count: 0, resetAt: now + windowMs };
        hits.set(key, entry);
      }
      entry.count += 1;
      return { count: entry.count, resetAt: entry.resetAt };
    },
  };
}

/**
 * Counters every server shares, in Supabase (sql/rate_limits.sql:
 * hit_rate_limit, an atomic upsert). Windows are fixed and aligned to the
 * database's clock, so every server agrees where one ends.
 *
 * Never blocks traffic on the database. If the call fails, or takes longer
 * than timeoutMs, this server counts in memory instead (per server, as
 * before) and tries the database again after retryMs. So until
 * sql/rate_limits.sql is run, limits work exactly as they did; once it is,
 * they are shared within a minute, with no restart.
 *
 * Keys are HMACed before they leave the server: the table holds no IP
 * addresses or account ids.
 *
 * @param {object} deps
 * @param {object|null} deps.supabase   service-role client, or null (memory only)
 * @param {string} [deps.secret]        HMAC key for the stored keys
 * @param {number} [deps.timeoutMs]
 * @param {number} [deps.retryMs]       how long to count in memory after a failure
 * @param {(msg: string, detail?: unknown) => void} [deps.warn]
 * @param {(msg: string) => void} [deps.log]
 */
export function createSharedRateStore({
  supabase,
  secret = '',
  timeoutMs = 500,
  retryMs = 60_000,
  warn = (msg, detail) => console.warn(msg, detail ?? ''),
  log = (msg) => console.log(msg),
}) {
  const local = createLocalCounter();
  let downUntil = supabase ? 0 : Infinity;
  let state = 'unknown'; // 'shared' | 'local' — logged when it changes

  const hashKey = (key) => createHmac('sha256', secret || 'decorait-rate-limit').update(key).digest('base64url').slice(0, 32);

  function useLocal(key, windowMs, why, detail) {
    downUntil = Date.now() + retryMs;
    if (state !== 'local') {
      state = 'local';
      warn(`[rate-limit] ${why} — counting on this server only for now. If sql/rate_limits.sql has not been run in Supabase, run it.`, detail);
    }
    return { ...local.hit(key, windowMs), shared: false };
  }

  /**
   * Count one hit on key in the current window.
   * @returns {Promise<{ count: number, resetAt: number, shared: boolean }>}
   */
  async function hit(key, windowMs) {
    if (Date.now() < downUntil) return { ...local.hit(key, windowMs), shared: false };
    let timer;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    try {
      let query = supabase.rpc('hit_rate_limit', { p_key: hashKey(key), p_window_ms: Math.round(windowMs) });
      if (controller && typeof query?.abortSignal === 'function') query = query.abortSignal(controller.signal);
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => { controller?.abort(); resolve({ timedOut: true }); }, timeoutMs);
      });
      const result = await Promise.race([Promise.resolve(query), timeout]);
      if (result?.timedOut) return useLocal(key, windowMs, `the database took over ${timeoutMs}ms`);
      const { data, error } = result || {};
      const count = Number(data?.hits);
      const resetAt = Number(data?.reset_ms);
      if (error || !Number.isFinite(count) || !Number.isFinite(resetAt)) {
        return useLocal(key, windowMs, 'hit_rate_limit is not available', error?.message || error || data);
      }
      if (state !== 'shared') {
        state = 'shared';
        log('[rate-limit] Rate limits are counted in Supabase, shared by every server');
      }
      return { count, resetAt, shared: true };
    } catch (err) {
      return useLocal(key, windowMs, 'hit_rate_limit failed', err?.message || err);
    } finally {
      clearTimeout(timer);
    }
  }

  return { hit };
}
