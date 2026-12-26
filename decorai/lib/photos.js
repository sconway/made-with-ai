/**
 * Photos sent once and then referred to (the native apps' API).
 *
 * The web app sends the room photo inside almost every request, as base64. A
 * phone on mobile data shouldn't: it uploads the photo's bytes once
 * (PUT /api/photos/<sha256 of the bytes>) and from then on writes
 * "photo:<that id>" wherever a request takes an image data URL. A finished
 * generation can be used the same way, as "job:<id>" (lib/jobs.js), so
 * editing a result uploads nothing at all.
 *
 * The id is the hash of the bytes, so the app knows it before uploading, can
 * ask whether the photo is already here (HEAD), and sending it twice is
 * harmless. Files live under <user>/photos/ in the private designs bucket and
 * the path always starts with the signed-in account's id, so a reference can
 * only ever reach that account's own images. They're working copies: the
 * newest `maxPerUser` are kept, for `maxAgeMs`.
 *
 * Unit-tested in test/unit/photos.test.mjs with a fake storage.
 */

import { createHash } from 'node:crypto';
import { imageSize } from './imageSize.js';

export const PHOTO_MAX_BYTES = 8 * 1024 * 1024;
/** The apps bring photos down to 2048 (src/roomPhoto.js) first; this only stops abuse. */
const PHOTO_MAX_EDGE = 6000;

const PHOTO_ID = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const isPhotoId = (v) => typeof v === 'string' && PHOTO_ID.test(v);
export const isJobId = (v) => typeof v === 'string' && UUID.test(v);

/** "photo:<id>" or "job:<id>" → { kind, id }, or null for anything else. */
export function parseImageRef(value) {
  if (typeof value !== 'string' || value.length > 80) return null;
  const [kind, id, extra] = value.split(':');
  if (extra !== undefined) return null;
  if (kind === 'photo' && isPhotoId(id)) return { kind, id };
  if (kind === 'job' && isJobId(id)) return { kind, id };
  return null;
}

/** The type the bytes really are, whatever the request called them. */
export function sniffImage(buf) {
  if (!buf || buf.length < 24) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf[0] === 0x89 && buf.toString('latin1', 1, 4) === 'PNG') return 'image/png';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

export const toDataUrl = ({ buffer, mime }) => `data:${mime};base64,${buffer.toString('base64')}`;

/**
 * @param {object} deps
 * @param {object|null} deps.supabase
 * @param {string} deps.bucket
 * @param {number} [deps.maxPerUser]
 * @param {number} [deps.maxAgeMs]
 * @param {number} [deps.cacheBytes]  photos kept in memory: one is used by
 *   several requests within a minute (outline, generate, check, pieces)
 */
export function createPhotos({
  supabase, bucket, maxPerUser = 60, maxAgeMs = 7 * 24 * 3600_000, cacheBytes = 64 * 1024 * 1024, now = Date.now,
}) {
  const cache = new Map(); // path → { buffer, mime }
  let cached = 0;

  const folder = (userId) => `${userId}/photos`;
  const pathOf = (userId, id) => `${folder(userId)}/${id}`;

  function forget(path) {
    const hit = cache.get(path);
    if (!hit) return;
    cached -= hit.buffer.length;
    cache.delete(path);
  }

  function remember(path, photo) {
    forget(path);
    if (photo.buffer.length > cacheBytes / 4) return;
    cache.set(path, photo);
    cached += photo.buffer.length;
    while (cached > cacheBytes) forget(cache.keys().next().value);
  }

  /** @returns {Promise<{ ok: true, id, width, height }|{ ok: false, status, error }>} */
  async function save(userId, id, body) {
    if (!supabase) return { ok: false, status: 503, error: 'Not available' };
    if (!isPhotoId(id)) return { ok: false, status: 400, error: 'The photo id must be the SHA-256 of its bytes, in lowercase hex' };
    if (!Buffer.isBuffer(body) || !body.length) return { ok: false, status: 400, error: 'Send the photo as the request body, with an image Content-Type' };
    const mime = sniffImage(body);
    const size = mime && imageSize(body);
    if (!size) return { ok: false, status: 415, error: 'That is not a JPEG, PNG or WebP photo' };
    if (Math.max(size.width, size.height) > PHOTO_MAX_EDGE) return { ok: false, status: 413, error: 'That photo is too large. Send it at 2048 pixels or less.' };
    if (createHash('sha256').update(body).digest('hex') !== id) return { ok: false, status: 400, error: 'The photo does not match its id' };

    const path = pathOf(userId, id);
    // upsert: sending it again also makes it new again for the clean-up.
    const { error } = await supabase.storage.from(bucket).upload(path, body, { contentType: mime, upsert: true });
    if (error) {
      console.error('[photos] upload failed:', error.message || error);
      return { ok: false, status: 502, error: 'Could not keep the photo. Try again.' };
    }
    remember(path, { buffer: body, mime });
    prune(userId, id).catch((err) => console.warn('[photos] clean-up failed:', err?.message || err));
    return { ok: true, id, ...size };
  }

  /** The bytes, or null when the account has no such photo (any more). */
  async function read(userId, id) {
    if (!supabase || !isPhotoId(id)) return null;
    const path = pathOf(userId, id);
    const hit = cache.get(path);
    if (hit) return hit;
    const { data, error } = await supabase.storage.from(bucket).download(path);
    if (error || !data) return null;
    const buffer = Buffer.from(await data.arrayBuffer());
    const mime = sniffImage(buffer);
    if (!mime) return null;
    const photo = { buffer, mime };
    remember(path, photo);
    return photo;
  }

  /** Drop photos past their age, and the oldest past the count. Never `keepId`. */
  async function prune(userId, keepId = null) {
    const { data, error } = await supabase.storage.from(bucket)
      .list(folder(userId), { limit: 1000, sortBy: { column: 'updated_at', order: 'desc' } });
    if (error || !Array.isArray(data)) return 0;
    const cutoff = now() - maxAgeMs;
    const old = data.filter((f, i) => f.name !== keepId
      && (i >= maxPerUser || Date.parse(f.updated_at || f.created_at || '') < cutoff));
    if (!old.length) return 0;
    const paths = old.map((f) => `${folder(userId)}/${f.name}`);
    paths.forEach(forget);
    await supabase.storage.from(bucket).remove(paths);
    return paths.length;
  }

  /** Everything of this account's still in memory (the account is being deleted). */
  function forgetUser(userId) {
    for (const path of [...cache.keys()]) if (path.startsWith(`${userId}/`)) forget(path);
  }

  return { save, read, prune, forgetUser };
}

/**
 * Express middleware: replaces an image reference in the named body fields
 * with the image itself, as the data URL the route already reads. A request
 * with no reference (the web app's) passes straight through, untouched.
 *
 * @param {string[]} fields
 * @param {object} deps
 * @param {(req, res) => Promise<{ id: string }|null>} deps.getUser  answers the request itself when it returns null
 * @param {(userId: string, ref: { kind: string, id: string }) => Promise<{ buffer: Buffer, mime: string }|null>} deps.readRef
 */
export function resolveImageRefs(fields, { getUser, readRef }) {
  return async function imageRefs(req, res, next) {
    try {
      const body = req.body || {};
      const refs = fields.map((field) => ({ field, ref: parseImageRef(body[field]) })).filter((r) => r.ref);
      if (!refs.length) return next();
      const user = await getUser(req, res);
      if (!user) return undefined;
      for (const { field, ref } of refs) {
        const image = await readRef(user.id, ref);
        if (!image) {
          // The app still has the photo: this tells it to upload and ask again.
          return res.status(409).json({ error: 'That photo is no longer here. Send it again.', code: 'PHOTO_MISSING', field });
        }
        body[field] = toDataUrl(image);
      }
      return next();
    } catch (err) {
      return next(err);
    }
  };
}
