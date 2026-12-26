import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createPhotos, parseImageRef, resolveImageRefs } from '../../lib/photos.js';
import { fakeHttp } from './helpers.mjs';

const JPG = readFileSync(new URL('../../public/samples/lounge-before.jpg', import.meta.url));
const ID = createHash('sha256').update(JPG).digest('hex');
const JOB = '11111111-2222-4333-8444-555555555555';

function fakeStorage() {
  const files = new Map();
  const counts = { download: 0 };
  const api = {
    async upload(path, body) { files.set(path, { body, at: new Date().toISOString() }); return { error: null }; },
    async download(path) {
      counts.download += 1;
      const f = files.get(path);
      return f ? { data: new Blob([f.body]), error: null } : { data: null, error: { message: 'not found' } };
    },
    async list(folder) {
      const data = [...files].filter(([p]) => p.startsWith(`${folder}/`))
        .map(([p, f]) => ({ name: p.slice(folder.length + 1), id: p, updated_at: f.at }))
        .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
      return { data, error: null };
    },
    async remove(paths) { paths.forEach((p) => files.delete(p)); return { error: null }; },
  };
  return { files, counts, supabase: { storage: { from: () => api } } };
}

test('a photo is kept under its account and read back by id', async () => {
  const s = fakeStorage();
  const photos = createPhotos({ supabase: s.supabase, bucket: 'b' });
  const saved = await photos.save('u1', ID, JPG);
  assert.equal(saved.ok, true);
  assert.ok(saved.width > 0 && saved.height > 0);
  assert.deepEqual([...s.files.keys()], [`u1/photos/${ID}`]);
  const back = await photos.read('u1', ID);
  assert.ok(back.buffer.equals(JPG));
  assert.equal(back.mime, 'image/jpeg');
  assert.equal(s.counts.download, 0, 'a photo just sent is answered from memory');
});

test('another account cannot read it', async () => {
  const s = fakeStorage();
  const photos = createPhotos({ supabase: s.supabase, bucket: 'b' });
  await photos.save('u1', ID, JPG);
  assert.equal(await photos.read('u2', ID), null);
});

test('bytes that are not the photo they claim to be are refused', async () => {
  const photos = createPhotos({ supabase: fakeStorage().supabase, bucket: 'b' });
  assert.equal((await photos.save('u1', 'a'.repeat(64), JPG)).status, 400);
  assert.equal((await photos.save('u1', '../../etc', JPG)).status, 400);
  const html = Buffer.from('<html><script>alert(1)</script></html>');
  assert.equal((await photos.save('u1', createHash('sha256').update(html).digest('hex'), html)).status, 415);
  assert.equal((await photos.save('u1', ID, {})).status, 400);
});

test('old photos go, the one just used stays', async () => {
  const s = fakeStorage();
  const photos = createPhotos({ supabase: s.supabase, bucket: 'b', maxPerUser: 2 });
  for (let i = 0; i < 4; i += 1) s.files.set(`u1/photos/${i}`, { body: JPG, at: `2026-12-0${i + 1}T00:00:00Z` });
  s.files.set('u2/photos/0', { body: JPG, at: '2020-01-01T00:00:00Z' });
  const recent = createPhotos({ supabase: s.supabase, bucket: 'b', maxPerUser: 2, now: () => Date.parse('2026-12-05T00:00:00Z') });
  assert.equal(await recent.prune('u1', '0'), 1);
  assert.deepEqual([...s.files.keys()].sort(), ['u1/photos/0', 'u1/photos/2', 'u1/photos/3', 'u2/photos/0']);
  assert.ok(photos);
});

test('parseImageRef takes only photo and job references', () => {
  assert.deepEqual(parseImageRef(`photo:${ID}`), { kind: 'photo', id: ID });
  assert.deepEqual(parseImageRef(`job:${JOB}`), { kind: 'job', id: JOB });
  for (const v of ['', null, 5, 'photo:', `photo:${ID}:x`, `job:${ID}`, 'photo:../x', 'data:image/png;base64,AAAA', `file:${ID}`]) {
    assert.equal(parseImageRef(v), null, String(v));
  }
});

test('a request with no reference passes through without signing in', async () => {
  let asked = 0;
  const mw = resolveImageRefs(['image'], { getUser: async () => { asked += 1; return null; }, readRef: async () => null });
  const h = fakeHttp({ body: { image: 'data:image/png;base64,AAAA' } });
  await mw(h.req, h.res, h.next);
  assert.equal(h.nextCalls, 1);
  assert.equal(asked, 0);
  assert.equal(h.req.body.image, 'data:image/png;base64,AAAA');
});

test('a reference becomes the data URL the route reads', async () => {
  const mw = resolveImageRefs(['before', 'after'], {
    getUser: async () => ({ id: 'u1' }),
    readRef: async (user, ref) => ({ buffer: Buffer.from(`${user}-${ref.kind}`), mime: 'image/jpeg' }),
  });
  const h = fakeHttp({ body: { before: `photo:${ID}`, after: `job:${JOB}` } });
  await mw(h.req, h.res, h.next);
  assert.equal(h.nextCalls, 1);
  assert.equal(h.req.body.before, `data:image/jpeg;base64,${Buffer.from('u1-photo').toString('base64')}`);
  assert.equal(h.req.body.after, `data:image/jpeg;base64,${Buffer.from('u1-job').toString('base64')}`);
});

test('a photo that is gone asks for it again', async () => {
  const mw = resolveImageRefs(['image'], { getUser: async () => ({ id: 'u1' }), readRef: async () => null });
  const h = fakeHttp({ body: { image: `photo:${ID}` } });
  await mw(h.req, h.res, h.next);
  assert.equal(h.nextCalls, 0);
  assert.equal(h.res.statusCode, 409);
  assert.equal(h.res.body.code, 'PHOTO_MISSING');
});
