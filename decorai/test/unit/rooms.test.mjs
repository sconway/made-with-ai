// Rooms on the account: who can read and change one, what a save keeps, and
// that a device holding only its latest few versions never loses the rest.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    createRooms, cleanRoomName, cleanVersionMeta, parseVersions, mergeVersions, parseImageDataUrl, isRoomId, nextRoomName,
    ROOM_MAX_VERSIONS, ROOM_NAME_MAX, ROOM_VERSION_META_MAX,
} from '../../lib/rooms.js';
import { captureConsole } from './helpers.mjs';

const ALICE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BOB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const jpeg = (size = 3000) => {
    const b = Buffer.alloc(size, 0x22);
    b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff;
    return `data:image/jpeg;base64,${b.toString('base64')}`;
};

/** In-memory Supabase: the two tables and the bucket, just the calls lib/rooms.js makes. */
function fakeBackend({ tableMissing = false, failInsert = false, failUpload = false } = {}) {
    const tables = { user_rooms: [], user_generated_designs: [] };
    const files = new Map();
    const missing = { message: 'relation "user_rooms" does not exist' };

    function from(name) {
        const q = { op: 'select', filters: [], ins: null, row: null, patch: null, count: false, order: null, limit: Infinity };
        const matches = (r) => q.filters.every((f) => (f.in ? f.in.includes(r[f.k]) : r[f.k] === f.v));
        const run = () => {
            if (tableMissing && name === 'user_rooms') return { data: null, count: null, error: missing };
            const rows = tables[name];
            if (q.op === 'insert') {
                if (failInsert) return { data: null, error: { message: 'insert failed' } };
                rows.push({ created_at: new Date().toISOString(), updated_at: new Date(Date.now() + rows.length).toISOString(), ...q.row });
                return { data: null, error: null };
            }
            if (q.op === 'update') {
                for (const r of rows.filter(matches)) Object.assign(r, q.patch);
                return { data: null, error: null };
            }
            if (q.op === 'delete') {
                const gone = rows.filter(matches);
                for (const r of gone) rows.splice(rows.indexOf(r), 1);
                return { data: null, error: null };
            }
            let found = rows.filter(matches);
            if (q.order) found = [...found].sort((a, b) => (q.order.asc ? 1 : -1) * String(a[q.order.k]).localeCompare(String(b[q.order.k])));
            const data = found.slice(0, q.limit).map((r) => structuredClone(r));
            return q.single ? { data: data[0] || null, error: null } : { data, count: q.count ? found.length : null, error: null };
        };
        const b = {
            select(_cols, opts) { if (opts?.count) q.count = true; return b; },
            insert(row) { q.op = 'insert'; q.row = row; return b; },
            update(patch) { q.op = 'update'; q.patch = patch; return b; },
            delete() { q.op = 'delete'; return b; },
            eq(k, v) { q.filters.push({ k, v }); return b; },
            in(k, list) { q.filters.push({ k, in: list }); return b; },
            order(k, { ascending }) { q.order = { k, asc: ascending }; return b; },
            limit(n) { q.limit = n; return b; },
            maybeSingle() { q.single = true; return b; },
            then(resolve, reject) { return Promise.resolve(run()).then(resolve, reject); },
        };
        return b;
    }
    const supabase = {
        from,
        storage: {
            from: () => ({
                async upload(path, buf) {
                    if (failUpload) return { error: { message: 'upload failed' } };
                    files.set(path, buf);
                    return { error: null };
                },
                async remove(paths) { for (const p of paths) files.delete(p); return { error: null }; },
            }),
        },
    };
    const design = (userId, n) => {
        tables.user_generated_designs.push({ id: uuid(n), user_id: userId, storage_path: `${userId}/${uuid(n)}.png` });
        return uuid(n);
    };
    return { supabase, tables, files, design };
}

const signUrl = async (path) => `https://storage.test/signed/${path}`;
const make = (backend, opts = {}) => createRooms({ supabase: backend.supabase, bucket: 'generated-designs', signUrl, ...opts });
const v = (designId, meta = {}) => ({ designId, meta: { prompt: 'p', metadata: { styleName: 'Japandi' }, ...meta } });

describe('names, versions and photos', () => {
    test('a room name is one short line of plain text', () => {
        assert.equal(cleanRoomName('  Living\n room  '), 'Living room');
        assert.equal(cleanRoomName('<b>Den</b>'), 'b Den /b');
        assert.equal(cleanRoomName('x'.repeat(100)).length, ROOM_NAME_MAX);
        assert.equal(cleanRoomName('   '), null);
        assert.equal(cleanRoomName(null), null);
    });

    test('room ids are UUIDs', () => {
        assert.equal(isRoomId(uuid(1)), true);
        assert.equal(isRoomId('1; drop table'), false);
        assert.equal(isRoomId(undefined), false);
    });

    test('a version keeps what it needs to carry on, never an image', () => {
        const meta = cleanVersionMeta({
            prompt: 'Japandi room',
            model: 'nano-banana',
            sourceType: 'room-design',
            metadata: { styleName: 'Japandi', palette: { colors: [{ hex: '#aabbcc' }] }, photo: 'data:image/png;base64,AAAA' },
            variation: { baseId: 'x', reference: 'data:image/jpeg;base64,BBBB' },
            pieces: [{ type: 'sofa', description: 'grey sofa', x: 0.5, y: 0.5, box: [0.3, 0.4, 0.7, 0.7] }, { bad: true }],
            hd: true,
            designId: uuid(9),
            secret: 'dropped',
        });
        assert.equal(meta.prompt, 'Japandi room');
        assert.equal(meta.metadata.photo, null);
        assert.equal(meta.variation.reference, null);
        assert.equal(meta.metadata.palette.colors[0].hex, '#aabbcc');
        assert.deepEqual(meta.pieces.map((p) => p.type), ['sofa']);
        assert.equal(meta.hd, true);
        assert.equal('secret' in meta, false);
        assert.equal('designId' in meta, false);
    });

    test('a version keeps its feng shui report, cleaned, and the room list its newest score', () => {
        const meta = cleanVersionMeta({
            fengShui: { score: 7, summary: 'Calm <b>room</b>', suggestions: [{ title: 'Add a plant', change: 'area', instruction: 'Add a fig', box: [0.7, 0.2, 0.9, 0.9], applied: true }] },
        });
        assert.equal(meta.fengShui.score, 7);
        assert.doesNotMatch(meta.fengShui.summary, /[<>]/);
        assert.equal(meta.fengShui.suggestions[0].applied, true);
        assert.equal('fengShui' in cleanVersionMeta({ fengShui: { summary: 'no score' } }), false);
    });

    test('a version carrying too much keeps only the parts that make it', () => {
        const meta = cleanVersionMeta({ prompt: 'x'.repeat(4000), metadata: { styleName: 'Boho', notes: Array.from({ length: 50 }, () => 'y'.repeat(3999)) } });
        assert.ok(JSON.stringify(meta).length <= ROOM_VERSION_META_MAX);
        assert.equal(meta.metadata.styleName, 'Boho');
        assert.equal(meta.prompt.length, 500);
    });

    test('parseVersions keeps each design once, in order, and only real ids', () => {
        assert.equal(parseVersions('nope'), null);
        const out = parseVersions([v(uuid(1)), v('not-an-id'), v(uuid(2)), v(uuid(1)), { meta: {} }]);
        assert.deepEqual(out.map((x) => x.designId), [uuid(1), uuid(2)]);
        const many = parseVersions(Array.from({ length: ROOM_MAX_VERSIONS + 5 }, (_, i) => v(uuid(i + 1))));
        assert.equal(many.length, ROOM_MAX_VERSIONS);
        assert.equal(many[0].designId, uuid(6));
    });

    test('mergeVersions keeps what the room had, updates what was sent again, and adds the new', () => {
        const had = [v(uuid(1)), v(uuid(2)), v(uuid(3))];
        // A device that only kept the latest two, with pieces now on one, and a new version.
        const sent = [v(uuid(2), { pieces: [{ type: 'rug' }] }), v(uuid(3)), v(uuid(4))];
        const out = mergeVersions(had, sent);
        assert.deepEqual(out.map((x) => x.designId), [uuid(1), uuid(2), uuid(3), uuid(4)]);
        assert.deepEqual(out[1].meta.pieces, [{ type: 'rug' }]);
        const full = mergeVersions(Array.from({ length: ROOM_MAX_VERSIONS }, (_, i) => v(uuid(i + 1))), [v(uuid(999))]);
        assert.equal(full.length, ROOM_MAX_VERSIONS);
        assert.equal(full.at(-1).designId, uuid(999));
        assert.equal(full[0].designId, uuid(2));
    });

    test('the photo must really be an image, and not too large', () => {
        assert.equal(parseImageDataUrl(jpeg()).contentType, 'image/jpeg');
        assert.equal(parseImageDataUrl(jpeg()).ext, 'jpg');
        // Says JPEG, isn't.
        assert.equal(parseImageDataUrl(`data:image/jpeg;base64,${Buffer.from('hello world').toString('base64')}`), null);
        assert.equal(parseImageDataUrl('data:image/svg+xml;base64,PHN2Zz4='), null);
        assert.equal(parseImageDataUrl(jpeg(5000), 4000), null);
        assert.equal(parseImageDataUrl('https://example.com/a.jpg'), null);
    });
});

describe('createRooms', () => {
    test('probe says whether the table exists', async () => {
        assert.equal(await make(fakeBackend()).probe(), true);
        assert.equal(await make(fakeBackend({ tableMissing: true })).probe(), false);
        assert.equal(await createRooms({ supabase: null, bucket: 'b', signUrl }).probe(), false);
    });

    test('a room is made from a photo and the account’s own versions', async () => {
        const be = fakeBackend();
        const mine = be.design(ALICE, 1);
        const theirs = be.design(BOB, 2);
        const rooms = make(be);
        const made = await rooms.createRoom(ALICE, { name: '  Living room ', original: jpeg(), versions: [v(mine), v(theirs)] });
        assert.equal(made.ok, true);
        assert.equal(made.room.name, 'Living room');
        const row = be.tables.user_rooms[0];
        assert.equal(row.user_id, ALICE);
        // Bob's design is never linked into Alice's room.
        assert.deepEqual(row.versions.map((x) => x.designId), [mine]);
        assert.equal(row.original_path, `${ALICE}/rooms/${row.id}/original.jpg`);
        assert.ok(be.files.has(row.original_path));
    });

    test('a room needs a real photo and at least one of the account’s versions', async () => {
        const be = fakeBackend();
        const theirs = be.design(BOB, 2);
        const rooms = make(be);
        assert.equal((await rooms.createRoom(ALICE, { original: 'data:image/png;base64,xx', versions: [] })).status, 400);
        assert.equal((await rooms.createRoom(ALICE, { original: jpeg(), versions: 'x' })).status, 400);
        assert.equal((await rooms.createRoom(ALICE, { original: jpeg(), versions: [v(theirs)] })).status, 400);
        assert.equal(be.tables.user_rooms.length, 0);
        assert.equal(be.files.size, 0);
    });

    test('an unnamed room is called Room, and the cap is per account', async () => {
        const be = fakeBackend();
        const a = be.design(ALICE, 1);
        const b = be.design(BOB, 2);
        const rooms = make(be, { maxRooms: 1 });
        assert.equal((await rooms.createRoom(ALICE, { name: '', original: jpeg(), versions: [v(a)] })).room.name, 'Room');
        const full = await rooms.createRoom(ALICE, { original: jpeg(), versions: [v(be.design(ALICE, 3))] });
        assert.equal(full.status, 409);
        assert.equal(full.code, 'ROOM_LIMIT');
        // Bob's count is his own.
        assert.equal((await rooms.createRoom(BOB, { original: jpeg(), versions: [v(b)] })).ok, true);
    });

    test('a failed record leaves no photo behind; a failed upload leaves no record', async () => {
        await captureConsole(async () => {
            const be = fakeBackend({ failInsert: true });
            const a = be.design(ALICE, 1);
            assert.equal((await make(be).createRoom(ALICE, { original: jpeg(), versions: [v(a)] })).status, 503);
            assert.equal(be.files.size, 0);
            const be2 = fakeBackend({ failUpload: true });
            const a2 = be2.design(ALICE, 1);
            assert.equal((await make(be2).createRoom(ALICE, { original: jpeg(), versions: [v(a2)] })).status, 502);
            assert.equal(be2.tables.user_rooms.length, 0);
        });
    });

    test('only the owner can open, change or delete a room', async () => {
        const be = fakeBackend();
        const a = be.design(ALICE, 1);
        const rooms = make(be);
        const { room } = await rooms.createRoom(ALICE, { name: 'Den', original: jpeg(), versions: [v(a)] });
        assert.equal((await rooms.getRoom(BOB, room.id)).status, 404);
        assert.equal((await rooms.updateRoom(BOB, room.id, { name: 'Mine now' })).status, 404);
        assert.equal((await rooms.deleteRoom(BOB, room.id)).status, 404);
        assert.equal((await rooms.getRoom(ALICE, 'not-a-uuid')).status, 404);
        assert.equal(be.tables.user_rooms[0].name, 'Den');
    });

    test('opening a room gives the photo and the versions still in the library, with how many are gone', async () => {
        const be = fakeBackend();
        const [a, b, c] = [be.design(ALICE, 1), be.design(ALICE, 2), be.design(ALICE, 3)];
        const rooms = make(be);
        const { room } = await rooms.createRoom(ALICE, { name: 'Den', original: jpeg(), versions: [v(a), v(b), v(c)] });
        // The library let the oldest go.
        be.tables.user_generated_designs.splice(0, 1);
        const opened = await rooms.getRoom(ALICE, room.id);
        assert.equal(opened.ok, true);
        assert.deepEqual(opened.room.versions.map((x) => x.designId), [b, c]);
        assert.equal(opened.room.versions[0].imageUrl, `https://storage.test/signed/${ALICE}/${b}.png`);
        assert.equal(opened.room.versions[0].meta.metadata.styleName, 'Japandi');
        assert.equal(opened.room.missing, 1);
        assert.match(opened.room.originalUrl, /rooms\/.+\/original\.jpg$/);
    });

    test('saving adds versions and renames, without losing what the device didn’t send', async () => {
        const be = fakeBackend();
        const [a, b, c] = [be.design(ALICE, 1), be.design(ALICE, 2), be.design(ALICE, 3)];
        const theirs = be.design(BOB, 4);
        const rooms = make(be);
        const { room } = await rooms.createRoom(ALICE, { original: jpeg(), versions: [v(a), v(b)] });
        const saved = await rooms.updateRoom(ALICE, room.id, { name: 'Bedroom', versions: [v(b), v(c), v(theirs)] });
        assert.equal(saved.ok, true);
        assert.equal(saved.room.name, 'Bedroom');
        assert.deepEqual(be.tables.user_rooms[0].versions.map((x) => x.designId), [a, b, c]);
        assert.equal((await rooms.updateRoom(ALICE, room.id, { name: '   ' })).status, 400);
    });

    test('the list is newest first, with each room’s latest picture and version count', async () => {
        const be = fakeBackend();
        const [a, b, c] = [be.design(ALICE, 1), be.design(ALICE, 2), be.design(ALICE, 3)];
        const rooms = make(be);
        await rooms.createRoom(ALICE, { name: 'First', original: jpeg(), versions: [v(a)] });
        await rooms.createRoom(ALICE, { name: 'Second', original: jpeg(), versions: [v(b, { fengShui: { score: 6 } }), v(c)] });
        const list = await rooms.listRooms(ALICE);
        assert.deepEqual(list.rooms.map((r) => r.name), ['Second', 'First']);
        assert.equal(list.rooms[0].versionCount, 2);
        assert.equal(list.rooms[0].fengShuiScore, 6, 'the newest version with a report');
        assert.equal(list.rooms[1].fengShuiScore, null);
        assert.equal(list.rooms[0].coverUrl, `https://storage.test/signed/${ALICE}/${c}.png`);
        assert.deepEqual((await rooms.listRooms(BOB)).rooms, []);
    });

    test('each design can be called what its room is called, for its owner only', async () => {
        const be = fakeBackend();
        const [a, b, c] = [be.design(ALICE, 1), be.design(ALICE, 2), be.design(ALICE, 3)];
        const rooms = make(be);
        const { room } = await rooms.createRoom(ALICE, { name: 'Living room', original: jpeg(), versions: [v(a), v(b)] });
        await rooms.updateRoom(ALICE, room.id, { name: 'Front room' });
        const byDesign = await rooms.designRooms(ALICE);
        const home = { id: room.id, name: 'Front room' };
        assert.deepEqual([...byDesign], [[a, home], [b, home]]);
        assert.equal(byDesign.has(c), false);
        assert.equal((await rooms.designRooms(BOB)).size, 0);
        // Unreadable rooms never stop the designs being listed.
        await captureConsole(async () => {
            assert.equal((await make(fakeBackend({ tableMissing: true })).designRooms(ALICE)).size, 0);
        });
    });

    test('names the app chose are numbered when taken; a typed name is kept exactly', async () => {
        assert.equal(nextRoomName('Den', ['Office']), 'Den');
        assert.equal(nextRoomName('Den', ['den', 'Den 2']), 'Den 3');
        assert.equal(nextRoomName('Room, Nov 27', ['Room, Nov 27']), 'Room, Nov 27 (2)');
        assert.equal(nextRoomName('x'.repeat(60), ['x'.repeat(60)]).length, 60);

        const be = fakeBackend();
        const rooms = make(be);
        const made = [];
        for (const n of [1, 2, 3]) made.push((await rooms.createRoom(ALICE, { name: 'Living room', original: jpeg(), versions: [v(be.design(ALICE, n))] })).room);
        assert.deepEqual(made.map((r) => r.name), ['Living room', 'Living room 2', 'Living room 3']);
        // Someone else's rooms don't count.
        assert.equal((await rooms.createRoom(BOB, { name: 'Living room', original: jpeg(), versions: [v(be.design(BOB, 9))] })).room.name, 'Living room');
        // A better name from the app is numbered too, but not against itself.
        assert.equal((await rooms.updateRoom(ALICE, made[1].id, { name: 'Living room', autoName: true })).room.name, 'Living room 2');
        // Typed: theirs to choose.
        assert.equal((await rooms.updateRoom(ALICE, made[1].id, { name: 'Living room' })).room.name, 'Living room');
    });

    test('a design is only ever in one room: sending it again joins the room it has', async () => {
        const be = fakeBackend();
        const [a, b] = [be.design(ALICE, 1), be.design(ALICE, 2)];
        const rooms = make(be);
        const { room } = await rooms.createRoom(ALICE, { name: 'Living room', original: jpeg(), versions: [v(a)] });
        await rooms.updateRoom(ALICE, room.id, { name: 'Front room' });
        const again = await rooms.createRoom(ALICE, { name: 'Living room', original: jpeg(), versions: [v(a), v(b)] });
        assert.deepEqual(again, { ok: true, room: { id: room.id, name: 'Front room', existing: true } });
        assert.equal(be.tables.user_rooms.length, 1);
        assert.deepEqual(be.tables.user_rooms[0].versions.map((x) => x.designId), [a, b]);
        assert.equal(be.files.size, 1, 'no second photo');
    });

    test('deleting a room removes it and its photo, and leaves its versions in the library', async () => {
        const be = fakeBackend();
        const a = be.design(ALICE, 1);
        const rooms = make(be);
        const { room } = await rooms.createRoom(ALICE, { original: jpeg(), versions: [v(a)] });
        assert.equal((await rooms.deleteRoom(ALICE, room.id)).ok, true);
        assert.equal(be.tables.user_rooms.length, 0);
        assert.equal(be.files.size, 0);
        assert.equal(be.tables.user_generated_designs.length, 1);
    });

    test('without a database every call says so', async () => {
        const rooms = createRooms({ supabase: null, bucket: 'b', signUrl });
        for (const result of [await rooms.listRooms(ALICE), await rooms.getRoom(ALICE, uuid(1)), await rooms.createRoom(ALICE, {}), await rooms.updateRoom(ALICE, uuid(1), {}), await rooms.deleteRoom(ALICE, uuid(1))]) {
            assert.equal(result.status, 503);
        }
    });
});

describe('createRoomsRouter', () => {
    test('the routes answer as the app expects: signed-in only, 503 until the table exists, statuses passed through', async () => {
        const { default: express } = await import('express');
        const { createRoomsRouter } = await import('../../lib/rooms.js');
        const be = fakeBackend();
        const a = be.design(ALICE, 1);
        const rooms = make(be);
        let ready = false;
        const app = express();
        app.use(express.json({ limit: '10mb' }));
        app.use('/api/rooms', createRoomsRouter({
            express,
            rooms,
            // As server.js's getAuthUser: answers 401 itself when there's no user.
            getAuthUser: async (req, res) => {
                if (req.headers.authorization !== 'Bearer alice') { res.status(401).json({ error: 'Unauthorized' }); return null; }
                return { id: ALICE };
            },
            isReady: async () => ready,
            writeLimiter: (req, res, next) => next(),
        }));
        const server = app.listen(0);
        const base = `http://127.0.0.1:${server.address().port}/api/rooms`;
        const call = (path, method = 'GET', body, auth = 'Bearer alice') => fetch(`${base}${path}`, {
            method,
            headers: { ...(auth ? { Authorization: auth } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
            ...(body ? { body: JSON.stringify(body) } : {}),
        });
        try {
            assert.equal((await call('', 'GET', null, null)).status, 401);
            assert.equal((await call('')).status, 503);
            ready = true;
            const made = await call('', 'POST', { name: 'Den', original: jpeg(), versions: [v(a)] });
            assert.equal(made.status, 201);
            const { id, name } = await made.json();
            assert.equal(name, 'Den');
            assert.deepEqual((await (await call('')).json()).rooms.map((r) => r.name), ['Den']);
            const opened = await (await call(`/${id}`)).json();
            assert.equal(opened.versions.length, 1);
            assert.equal((await call(`/${id}`, 'PATCH', { name: 'Study' })).status, 200);
            assert.equal((await call('', 'POST', { original: 'nope', versions: [] })).status, 400);
            assert.equal((await call('/00000000-0000-4000-8000-999999999999')).status, 404);
            assert.equal((await call(`/${id}`, 'DELETE')).status, 204);
            assert.equal((await call(`/${id}`)).status, 404);
        } finally {
            server.close();
        }
    });
});
