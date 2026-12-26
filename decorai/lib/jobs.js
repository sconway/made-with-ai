/**
 * Generation jobs: the native apps' way to make a picture.
 *
 * The web app holds a request open, or polls, while the page is showing. A
 * phone app is suspended moments after it leaves the screen, so its run has to
 * finish without it: POST /api/jobs answers at once, the server does the
 * work, keeps the result and sends a push, and the app picks it up whenever
 * it is next open.
 *
 *   POST /api/jobs            { clientKey, kind, premium, photo, … } → 202 { job }
 *   GET  /api/jobs            the latest jobs
 *   GET  /api/jobs/:id?wait=25  one job; with `wait`, answers when it's done
 *                             or after that many seconds, so waiting is a
 *                             request or two rather than one every second
 *
 * - `clientKey` is made up by the app for each press of the button. Sent
 *   again (no answer arrived), it returns the same job: never a second
 *   picture or a second charge.
 * - What a run costs and when it's given back match the web app's routes: a
 *   premium token comes back on any failure; a free design only if the
 *   provider never took the run.
 * - A job is kept alive by a heartbeat. When its server goes away (a deploy),
 *   another picks it up after `staleMs`: a Replicate run is followed to its
 *   end; an OpenAI one can't be, so it fails and is refunded.
 *
 * Unit-tested in test/unit/jobs.test.mjs with an in-memory store.
 */

import { randomUUID } from 'node:crypto';
import { readJobRequest, replicateInput } from './jobSpec.js';
import { isJobId, toDataUrl } from './photos.js';

const CLIENT_KEY = /^[A-Za-z0-9_-]{8,64}$/;
export const JOB_WAIT_MAX_S = 25;
const isDone = (row) => row.status === 'succeeded' || row.status === 'failed';
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

class JobError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/** What the person reads when a run fails. The provider's own words go to the log and the row. */
const FAILURES = {
  MODEL_FAILED: 'The image model couldn’t process this picture. Try the backup model, or Premium.',
  PREMIUM_FAILED: 'The premium model couldn’t process this picture. Your generation was returned.',
  TIMEOUT: 'This took too long. Please try again.',
  INTERRUPTED: 'This was interrupted. Please try again.',
  RESULT_LOST: 'The picture was made but couldn’t be kept. Please try again.',
};

/**
 * @param {object} deps
 * @param {ReturnType<import('./jobStore.js').createJobStore>} deps.store
 * @param {object} deps.providers  lib/imageProviders.js
 * @param {(userId, ref) => Promise<{ buffer, mime }|null>} deps.readRef
 * @param {(userId, cost: 'premium'|'free') => Promise<object>} deps.reserve
 *   { ok: true, kind, day?, refund } or { ok: false, status, body }
 * @param {(row: object) => Promise<void>} deps.refundRow  refund from the row alone (its server is gone)
 * @param {(url: string) => Promise<{ buffer, mime }>} deps.fetchImage
 * @param {(path: string, image: { buffer, mime }) => Promise<void>} deps.saveFile
 * @param {(paths: string[]) => Promise<void>} deps.removeFiles
 * @param {(path: string) => Promise<string|null>} deps.signUrl
 * @param {(userId: string, message: object) => Promise<void>} [deps.notify]
 * @param {object} [deps.events]   lib/generationEvents.js
 * @param {(userId: string) => Promise<void>} [deps.countPremium]
 * @param {(model: string) => boolean} [deps.isModelAllowed]
 */
export function createJobs({
  store, providers, readRef, reserve, refundRow, fetchImage, saveFile, removeFiles, signUrl,
  notify = async () => {}, events = null, countPremium = async () => {}, isModelAllowed = () => true, openaiLabel = 'openai',
  maxActive = 3, pollMs = 1500, heartbeatMs = 20_000, staleMs = 90_000, runMaxMs = 6 * 60_000,
  keepMs = 7 * 24 * 3600_000, waitPollMs = 2000, now = Date.now,
}) {
  const iso = (t = now()) => new Date(t).toISOString();
  const waiters = new Map(); // job id → Set of wake-ups, for long polls on this server
  const mine = new Set();    // jobs this server is running

  function wake(id) {
    for (const fn of waiters.get(id) || []) fn();
  }

  // ── Starting ──────────────────────────────────────────────────────────────

  /** @returns {Promise<{ status: number, body: object }>} the answer to send */
  async function start(userId, body) {
    const clientKey = body?.clientKey;
    if (typeof clientKey !== 'string' || !CLIENT_KEY.test(clientKey)) {
      return { status: 400, body: { error: 'clientKey (8 to 64 letters, digits, - or _) is required' } };
    }
    const before = await store.byKey(userId, clientKey);
    if (before) return { status: 200, body: { job: await present(before) } };

    const request = readJobRequest(body);
    if (!request.ok) return { status: 400, body: { error: request.error } };
    const { spec } = request;
    if (spec.provider === 'replicate' && !isModelAllowed(spec.model)) return { status: 400, body: { error: 'Unsupported model' } };
    if (await store.countActive(userId) >= maxActive) {
      return { status: 429, body: { error: 'You already have several designs being made. Wait for one to finish.', code: 'TOO_MANY_ACTIVE' } };
    }

    // Read before anything is spent: a photo that's gone costs nothing.
    const images = {};
    for (const [field, ref] of Object.entries(spec.images)) {
      if (!ref) continue;
      images[field] = await readRef(userId, ref);
      if (!images[field]) {
        return { status: 409, body: { error: 'That photo is no longer here. Send it again.', code: 'PHOTO_MISSING', ref: `${ref.kind}:${ref.id}` } };
      }
    }

    const { images: _refs, ...kept } = spec;
    const row = await store.create({
      id: randomUUID(), user_id: userId, client_key: clientKey, kind: spec.kind, status: 'queued', spec: kept, heartbeat_at: iso(),
    });
    // The same key arrived twice at once: the other request has it.
    if (!row) return { status: 200, body: { job: await present(await store.byKey(userId, clientKey)) } };

    let slot = { ok: true, kind: 'none', refund: async () => {} };
    let running;
    try {
      if (spec.cost !== 'none') slot = await reserve(userId, spec.cost);
      if (!slot.ok) {
        // Nothing ran: the same key can be used again once they can pay.
        await store.remove([row.id]);
        return { status: slot.status, body: slot.body };
      }
      running = await store.updateActive(row.id, { status: 'running', slot_kind: slot.kind, slot_day: slot.day || null, heartbeat_at: iso() });
      if (!running) throw new Error('the job was taken away before it started');
    } catch (err) {
      if (slot.ok) await slot.refund().catch((e) => console.error('[jobs] refund failed:', e?.message || e));
      await store.remove([row.id]).catch(() => {});
      throw err;
    }
    execute(running, images, slot.refund);
    return { status: 202, body: { job: await present(running) } };
  }

  // ── Running ───────────────────────────────────────────────────────────────

  /** Runs in the background; never throws. */
  async function execute(row, images, refund) {
    const { spec } = row;
    mine.add(row.id);
    const beat = setInterval(() => {
      store.updateActive(row.id, { heartbeat_at: iso() }).catch(() => {});
    }, heartbeatMs);
    beat.unref?.();
    let accepted = !!row.provider_id;
    try {
      let image;
      if (spec.provider === 'openai') {
        image = await runOpenAi(row, images);
      } else {
        let predictionId = row.provider_id;
        if (!predictionId) {
          const urls = Object.fromEntries(Object.entries(images).map(([k, v]) => [k, toDataUrl(v)]));
          predictionId = await providers.replicateStart(spec.model, replicateInput(spec, urls));
          accepted = true;
          events?.recordGenerationStarted({ provider: 'replicate', model: spec.model, predictionId, userId: row.user_id });
          await store.updateActive(row.id, { provider_id: predictionId });
        }
        image = await followReplicate(predictionId, Date.parse(row.created_at) || now());
      }
      await succeed(row, image);
    } catch (err) {
      await fail(row, err, { refund: spec.cost === 'premium' || (spec.cost === 'free' && !accepted) ? refund : null })
        // The row still says running: the clean-up finds it once the heartbeat stops.
        .catch((e) => console.error(`[jobs] ${row.id} could not be closed:`, e?.message || e));
    } finally {
      clearInterval(beat);
      mine.delete(row.id);
      wake(row.id);
    }
  }

  async function runOpenAi(row, images) {
    const sentAt = now();
    const record = (outcome, error = null) => events?.recordGenerationComplete({
      provider: 'openai', model: openaiLabel, userId: row.user_id, outcome, durationMs: now() - sentAt, error,
    });
    try {
      const image = await providers.openaiEdit({
        images: [images.photo, images.reference].filter(Boolean), prompt: row.spec.sentPrompt, format: row.spec.format,
      });
      record('succeeded');
      return image;
    } catch (err) {
      const slow = err?.name === 'AbortError' || err?.name === 'TimeoutError';
      record(slow ? 'timeout' : 'failed', err?.message);
      throw new JobError(slow ? 'TIMEOUT' : 'PREMIUM_FAILED', err?.message);
    }
  }

  async function followReplicate(predictionId, since) {
    let misses = 0;
    for (;;) {
      let p = null;
      try {
        p = await providers.replicateGet(predictionId);
        misses = 0;
      } catch (err) {
        // A blip while asking isn't the run failing.
        misses += 1;
        if (misses >= 5) throw new JobError('MODEL_FAILED', err?.message);
      }
      if (p && ['succeeded', 'failed', 'canceled'].includes(p.status)) {
        events?.recordGenerationOutcome({ predictionId, outcome: p.status, durationMs: p.durationMs, error: p.error });
        if (p.status !== 'succeeded' || !p.url) throw new JobError('MODEL_FAILED', p.error || 'no picture came back');
        try {
          return await fetchImage(p.url);
        } catch (err) {
          throw new JobError('RESULT_LOST', err?.message);
        }
      }
      // After looking, so a run picked up late that did finish still counts.
      if (now() - since > runMaxMs) throw new JobError('TIMEOUT', 'the prediction took too long');
      await sleep(pollMs);
    }
  }

  async function succeed(row, image) {
    const path = `${row.user_id}/jobs/${row.id}`;
    try {
      await saveFile(path, image);
    } catch (err) {
      throw new JobError('RESULT_LOST', err?.message);
    }
    const done = await store.updateActive(row.id, { status: 'succeeded', result_path: path, completed_at: iso() });
    if (!done) {
      // Closed elsewhere: that answer stands. Unless it is this same picture, the file goes.
      const kept = await store.get(row.user_id, row.id);
      if (kept?.status !== 'succeeded') await removeFiles([path]).catch(() => {});
      return;
    }
    console.log(`[jobs] ${row.id} ${row.kind} done in ${Math.round((now() - Date.parse(row.created_at)) / 1000)} s`);
    if (row.spec.cost === 'premium') await countPremium(row.user_id).catch(() => {});
    tell(done, { title: 'Your design is ready', body: 'Tap to see it.' });
  }

  async function fail(row, err, { refund }) {
    const code = FAILURES[err?.code] ? err.code : (row.spec.provider === 'openai' ? 'PREMIUM_FAILED' : 'MODEL_FAILED');
    console.warn(`[jobs] ${row.id} ${row.kind} ${code}: ${String(err?.message || '').slice(0, 200)}`);
    const closed = await store.updateActive(row.id, {
      status: 'failed', error_code: code, error_detail: String(err?.message || '').slice(0, 300), completed_at: iso(),
    });
    if (!closed) return; // Someone else closed it, and did the refund.
    if (refund) await refund().catch((e) => console.error(`[jobs] ${row.id} refund failed:`, e?.message || e));
    tell(closed, { title: 'Your design didn’t finish', body: 'Tap to try again.' });
  }

  function tell(row, { title, body }) {
    // An upscale is a tap on something already on screen.
    if (row.kind === 'upscale') return;
    notify(row.user_id, { title, body, data: { type: 'job', jobId: row.id, status: row.status } })
      .catch((err) => console.warn('[jobs] push failed:', err?.message || err));
  }

  // ── Reading ───────────────────────────────────────────────────────────────

  /** A job as the app sees it. */
  async function present(row) {
    const { spec } = row;
    return {
      id: row.id,
      clientKey: row.client_key,
      kind: row.kind,
      status: row.status,
      premium: spec.cost === 'premium',
      prompt: spec.prompt,
      model: spec.model,
      sourceType: spec.sourceType,
      metadata: spec.metadata || {},
      /** Worth asking POST /api/structure-check about (the model could have moved a wall). */
      structureCheck: !!spec.structureCheck,
      image: row.status === 'succeeded' ? `job:${row.id}` : null,
      imageUrl: row.status === 'succeeded' ? await signUrl(row.result_path) : null,
      error: row.status === 'failed' ? { code: row.error_code, message: FAILURES[row.error_code] || FAILURES.MODEL_FAILED } : null,
      createdAt: row.created_at,
      completedAt: row.completed_at || null,
    };
  }

  async function read(userId, id, { waitMs = 0, gone = () => false } = {}) {
    if (!isJobId(id)) return null;
    const until = now() + waitMs;
    for (;;) {
      const row = await store.get(userId, id);
      if (!row) return null;
      const left = until - now();
      if (isDone(row) || left <= 0 || gone()) return present(row);
      await new Promise((resolve) => {
        const set = waiters.get(id) || new Set();
        waiters.set(id, set);
        const wakeUp = () => {
          clearTimeout(timer);
          set.delete(wakeUp);
          if (!set.size) waiters.delete(id);
          resolve();
        };
        // The job may be running on another server, so look again regardless.
        const timer = setTimeout(wakeUp, Math.min(left, waitPollMs));
        set.add(wakeUp);
      });
    }
  }

  const list = async (userId, limit = 20) => Promise.all((await store.list(userId, limit)).map(present));

  /** The picture a finished job made, for "job:<id>" references. */
  async function resultPath(userId, id) {
    const row = isJobId(id) ? await store.get(userId, id) : null;
    return row?.status === 'succeeded' ? row.result_path : null;
  }

  // ── Clean-up ──────────────────────────────────────────────────────────────

  /** Pick up jobs whose server went away, and drop old results. Safe on every server at once. */
  async function sweep() {
    for (const row of await store.stale(iso(now() - staleMs))) {
      if (mine.has(row.id)) continue;
      const claimed = await store.claim(row, iso());
      if (!claimed) continue;
      const giveBack = () => refundRow(claimed);
      if (claimed.provider_id && claimed.spec.provider === 'replicate') {
        console.log(`[jobs] ${row.id} picked up again`);
        execute(claimed, {}, giveBack);
      } else {
        await fail(claimed, new JobError('INTERRUPTED', 'the server stopped during the run'), {
          refund: claimed.slot_kind && claimed.slot_kind !== 'none' ? giveBack : null,
        });
        wake(row.id);
      }
    }
    const old = await store.expired(iso(now() - keepMs));
    if (old.length) {
      const paths = old.map((r) => r.result_path).filter(Boolean);
      if (paths.length) await removeFiles(paths);
      await store.remove(old.map((r) => r.id));
    }
  }

  return { start, read, list, resultPath, sweep };
}

export function createJobsRouter({ express, jobs, getAuthUser, isReady, limiters = [] }) {
  const router = express.Router();
  const guard = (requireConfirmed, handler) => async (req, res) => {
    try {
      const user = await getAuthUser(req, res, { requireConfirmed });
      if (!user) return;
      if (!(await isReady())) return void res.status(503).json({ error: 'Not available', code: 'JOBS_OFF' });
      await handler(req, res, user);
    } catch (err) {
      console.error('[jobs] request failed:', err?.message || err);
      if (!res.headersSent) res.status(500).json({ error: 'Server error' });
    }
  };
  router.post('/', ...limiters, guard(true, async (req, res, user) => {
    const { status, body } = await jobs.start(user.id, req.body);
    res.status(status).json(body);
  }));
  router.get('/', guard(false, async (req, res, user) => {
    res.json({ jobs: await jobs.list(user.id) });
  }));
  router.get('/:id', guard(false, async (req, res, user) => {
    const seconds = Math.min(JOB_WAIT_MAX_S, Math.max(0, Number(req.query.wait) || 0));
    let closed = false;
    res.on('close', () => { closed = true; });
    const job = await jobs.read(user.id, req.params.id, { waitMs: seconds * 1000, gone: () => closed });
    if (closed) return;
    if (!job) return void res.status(404).json({ error: 'Not found' });
    res.json({ job });
  }));
  return router;
}
