/**
 * Rooms: a room's photo and every version made from it, kept on the account
 * (COMPETITIVE_PLAN.md, Phase 3 item 14, first slice; table sql/rooms.sql).
 *
 * A room stores the original photo and, for each version, the id of the saved
 * design (user_generated_designs) plus what the version needs to carry on:
 * its style, colors, shop pieces. Nothing is stored twice, and a design the
 * library lets go of simply drops out of the room when it's read.
 *
 * Rules this module enforces:
 *   - Every read and write is the owner's: a room id belonging to someone else
 *     answers "not found", and a version may only point at the account's own
 *     designs (anything else is dropped, never linked).
 *   - Saving merges: the browser sends the versions it knows, and versions it
 *     doesn't (a device that only kept the latest few) are never lost.
 *   - Sizes are bounded: the name, the photo, the number of versions and what
 *     each carries. Data URLs never go into the record.
 *
 * Dependencies are injected so test/unit/rooms.test.mjs can run every branch
 * against an in-memory fake. createRoomsRouter() wraps it for Express.
 */
import { randomUUID } from 'crypto';
import { parsePieces } from '../src/shopPieces.js';
import { cleanFengShuiReport, latestFengShuiScore } from '../src/fengShuiReport.js';

const TABLE = 'user_rooms';
const DESIGNS_TABLE = 'user_generated_designs';

export const ROOM_NAME_MAX = 60;
export const ROOM_MAX_VERSIONS = 60;
/** What one version may carry, as JSON. A version's metadata is a few hundred bytes. */
export const ROOM_VERSION_META_MAX = 16 * 1024;
/** The original photo: the app sends a JPEG at most 2048px on its long edge. */
export const ROOM_ORIGINAL_MAX_BYTES = 8 * 1024 * 1024;
export const ROOMS_LIST_MAX = 200;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isRoomId = (value) => typeof value === 'string' && UUID.test(value);

/** A room's name: one line of plain text, or null if there's nothing left. */
export function cleanRoomName(value) {
    const name = String(value ?? '')
        .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, ROOM_NAME_MAX)
        .trim();
    return name || null;
}

/** Strings that are images (data URLs) or far too long come out; the shape stays. */
function stripBulk(value, depth = 0) {
    if (depth > 6) return null;
    if (typeof value === 'string') return value.startsWith('data:') || value.length > 4000 ? null : value;
    if (Array.isArray(value)) return value.slice(0, 50).map((v) => stripBulk(v, depth + 1));
    if (value && typeof value === 'object') {
        const out = {};
        for (const [k, v] of Object.entries(value).slice(0, 50)) out[k] = stripBulk(v, depth + 1);
        return out;
    }
    return typeof value === 'number' || typeof value === 'boolean' || value === null ? value : null;
}

const shortText = (v, max) => (typeof v === 'string' && v ? v.slice(0, max) : null);

/**
 * What a version keeps in its room: known fields only, no images, bounded.
 * @param {unknown} meta  the version's meta from the app (pushDesignHistory)
 */
export function cleanVersionMeta(meta) {
    const m = meta && typeof meta === 'object' ? meta : {};
    const out = {
        prompt: shortText(m.prompt, 4000),
        model: shortText(m.model, 60),
        sourceType: shortText(m.sourceType, 40),
        metadata: m.metadata && typeof m.metadata === 'object' ? stripBulk(m.metadata) : {},
        variation: m.variation && typeof m.variation === 'object' ? stripBulk(m.variation) : null,
    };
    if (Array.isArray(m.pieces)) out.pieces = parsePieces({ pieces: m.pieces });
    // The feng shui report on this version (src/fengShuiReport.js): a few KB.
    const fengShui = cleanFengShuiReport(m.fengShui);
    if (fengShui) out.fengShui = fengShui;
    if (m.hd === true) out.hd = true;
    // Too much to keep: the parts that make the version, without the rest.
    if (JSON.stringify(out).length > ROOM_VERSION_META_MAX) {
        out.prompt = out.prompt ? out.prompt.slice(0, 500) : null;
        out.variation = null;
        out.metadata = { styleName: shortText(out.metadata?.styleName, 80) };
        if (out.fengShui && JSON.stringify(out).length > ROOM_VERSION_META_MAX) delete out.fengShui;
    }
    return out;
}

/**
 * The versions a request sent, in order: each a design id once, with its meta.
 * @returns {Array<{ designId: string, meta: object }>|null} null if it isn't a list
 */
export function parseVersions(raw) {
    if (!Array.isArray(raw)) return null;
    const seen = new Set();
    const out = [];
    for (const v of raw.slice(-ROOM_MAX_VERSIONS * 2)) {
        const id = v?.designId;
        if (!isRoomId(id) || seen.has(id)) continue;
        seen.add(id);
        out.push({ designId: id.toLowerCase(), meta: cleanVersionMeta(v.meta) });
    }
    return out.slice(-ROOM_MAX_VERSIONS);
}

/**
 * The room's versions after a save: what it had, in its order, with newer
 * meta for the versions sent again (shop pieces arrive after a version does),
 * then the new ones. Nothing the browser didn't mention is lost. The oldest
 * go first past the cap.
 */
export function mergeVersions(existing, incoming) {
    const sent = new Map(incoming.map((v) => [v.designId, v]));
    const had = new Set();
    const out = [];
    for (const v of Array.isArray(existing) ? existing : []) {
        if (!isRoomId(v?.designId) || had.has(v.designId)) continue;
        had.add(v.designId);
        out.push(sent.get(v.designId) || v);
    }
    for (const v of incoming) if (!had.has(v.designId)) out.push(v);
    return out.slice(-ROOM_MAX_VERSIONS);
}

/**
 * The name, or the first numbered one no room has: "Living room", "Living room 2".
 * One that ends in a number takes brackets: "Room, Nov 27 (2)".
 */
export function nextRoomName(name, taken) {
    const used = new Set((taken || []).map((t) => String(t).toLowerCase()));
    if (!used.has(name.toLowerCase())) return name;
    for (let n = 2; ; n++) {
        const end = /\d$/.test(name) ? ` (${n})` : ` ${n}`;
        const next = name.slice(0, ROOM_NAME_MAX - end.length).trimEnd() + end;
        if (!used.has(next.toLowerCase())) return next;
    }
}

const IMAGE_TYPES = { jpeg: 'jpg', png: 'png', webp: 'webp' };

/** A data URL that really is a JPEG, PNG or WebP within the cap, as bytes. */
export function parseImageDataUrl(value, maxBytes = ROOM_ORIGINAL_MAX_BYTES) {
    const m = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(typeof value === 'string' ? value : '');
    if (!m) return null;
    const kind = m[1] === 'jpg' ? 'jpeg' : m[1];
    // Cheap size check before decoding: base64 is 4 characters per 3 bytes.
    if (m[2].length * 0.75 > maxBytes + 3) return null;
    const buffer = Buffer.from(m[2], 'base64');
    if (!buffer.length || buffer.length > maxBytes) return null;
    const magic = {
        jpeg: buffer[0] === 0xff && buffer[1] === 0xd8,
        png: buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47,
        webp: buffer.slice(0, 4).toString('latin1') === 'RIFF' && buffer.slice(8, 12).toString('latin1') === 'WEBP',
    };
    if (!magic[kind]) return null;
    return { buffer, contentType: `image/${kind}`, ext: IMAGE_TYPES[kind] };
}

/**
 * @param {object} deps
 * @param {object|null} deps.supabase  service-role client
 * @param {string} deps.bucket          the designs bucket
 * @param {(path: string) => Promise<string|null>} deps.signUrl
 * @param {number} [deps.maxRooms]
 */
export function createRooms({ supabase, bucket, signUrl, maxRooms = 100 }) {
    const unavailable = { ok: false, status: 503, error: 'Rooms are not available right now.' };
    const notFound = { ok: false, status: 404, error: 'Room not found' };

    /** Is the table there? The app only saves rooms once it is. */
    async function probe() {
        if (!supabase) return false;
        const { error } = await supabase.from(TABLE).select('id').limit(1);
        return !error;
    }

    /** id → storage path, for the ids that are this account's designs. */
    async function ownedDesigns(userId, ids) {
        const unique = [...new Set(ids)].filter(isRoomId);
        if (!unique.length) return new Map();
        const { data, error } = await supabase
            .from(DESIGNS_TABLE)
            .select('id, storage_path')
            .eq('user_id', userId)
            .in('id', unique);
        if (error) throw error;
        return new Map((data || []).map((r) => [r.id, r.storage_path]));
    }

    async function loadRow(userId, id) {
        if (!isRoomId(id)) return { row: null };
        const { data, error } = await supabase
            .from(TABLE)
            .select('id, name, original_path, versions, created_at, updated_at')
            .eq('id', id)
            .eq('user_id', userId)
            .maybeSingle();
        if (error) return { error };
        return { row: data || null };
    }

    /** The account's rooms, most recently worked on first, each with its newest picture. */
    async function listRooms(userId) {
        if (!supabase) return unavailable;
        const { data, error } = await supabase
            .from(TABLE)
            .select('id, name, versions, created_at, updated_at')
            .eq('user_id', userId)
            .order('updated_at', { ascending: false })
            .limit(ROOMS_LIST_MAX);
        if (error) {
            console.error('[rooms] list failed:', error);
            return unavailable;
        }
        const rows = data || [];
        const covers = rows.map((r) => (Array.isArray(r.versions) && r.versions.length ? r.versions[r.versions.length - 1].designId : null));
        let paths;
        try {
            paths = await ownedDesigns(userId, covers.filter(Boolean));
        } catch (err) {
            console.error('[rooms] cover lookup failed:', err);
            paths = new Map();
        }
        const rooms = [];
        for (const [i, r] of rows.entries()) {
            const path = covers[i] && paths.get(covers[i]);
            rooms.push({
                id: r.id,
                name: r.name,
                versionCount: Array.isArray(r.versions) ? r.versions.length : 0,
                fengShuiScore: latestFengShuiScore(r.versions),
                coverUrl: path ? await signUrl(path) : null,
                createdAt: r.created_at,
                updatedAt: r.updated_at,
            });
        }
        return { ok: true, rooms };
    }

    /**
     * Which room each saved design belongs to, so the library's Designs can be
     * called what their room is called, and open in it. Empty when it can't be
     * read: the designs are still worth listing.
     * @returns {Promise<Map<string, { id: string, name: string }>>} by design id
     */
    async function designRooms(userId) {
        const byDesign = new Map();
        if (!supabase) return byDesign;
        const { data, error } = await supabase
            .from(TABLE)
            .select('id, name, versions')
            .eq('user_id', userId)
            .order('updated_at', { ascending: false })
            .limit(ROOMS_LIST_MAX);
        if (error) {
            console.error('[rooms] design lookup failed:', error);
            return byDesign;
        }
        for (const r of data || []) {
            for (const v of Array.isArray(r.versions) ? r.versions : []) {
                if (v?.designId && !byDesign.has(v.designId)) byDesign.set(v.designId, { id: r.id, name: r.name });
            }
        }
        return byDesign;
    }

    /**
     * A name the app chose, told apart from the account's other rooms. If they
     * can't be read it stays as it is: a room is worth keeping either way.
     */
    async function distinctName(userId, name, exceptId = null) {
        const { data, error } = await supabase.from(TABLE).select('id, name').eq('user_id', userId).limit(ROOMS_LIST_MAX);
        if (error) {
            console.error('[rooms] name check failed:', error);
            return name;
        }
        return nextRoomName(name, (data || []).filter((r) => r.id !== exceptId).map((r) => r.name));
    }

    /** One room, ready to open: the photo and the versions still in the library. */
    async function getRoom(userId, id) {
        if (!supabase) return unavailable;
        const { row, error } = await loadRow(userId, id);
        if (error) return unavailable;
        if (!row) return notFound;
        const listed = Array.isArray(row.versions) ? row.versions : [];
        let paths;
        try {
            paths = await ownedDesigns(userId, listed.map((v) => v.designId));
        } catch (err) {
            console.error('[rooms] version lookup failed:', err);
            return unavailable;
        }
        const versions = [];
        for (const v of listed) {
            const path = paths.get(v.designId);
            if (!path) continue;
            const imageUrl = await signUrl(path);
            if (imageUrl) versions.push({ designId: v.designId, imageUrl, meta: v.meta || {} });
        }
        return {
            ok: true,
            room: {
                id: row.id,
                name: row.name,
                originalUrl: await signUrl(row.original_path),
                versions,
                // Versions the library has let go of since (free accounts keep the latest few).
                missing: listed.length - versions.length,
                createdAt: row.created_at,
                updatedAt: row.updated_at,
            },
        };
    }

    /**
     * A new room from a photo and its first versions. A design is only ever in
     * one room: when one of these already has one (signed out and in again, or
     * a save whose answer was lost), they join it, and `existing` says so.
     * @returns {Promise<{ ok: true, room: { id, name, existing? } } | { ok: false, status, error, code? }>}
     */
    async function createRoom(userId, { name, original, versions }) {
        if (!supabase) return unavailable;
        const photo = parseImageDataUrl(original);
        if (!photo) return { ok: false, status: 400, error: 'The room photo was not a JPEG, PNG or WebP image, or was too large.' };
        const sent = parseVersions(versions);
        if (!sent) return { ok: false, status: 400, error: 'versions must be a list' };

        const inRooms = await designRooms(userId);
        const home = sent.map((v) => inRooms.get(v.designId)).find(Boolean);
        if (home) {
            const joined = await updateRoom(userId, home.id, { versions });
            return joined.ok ? { ok: true, room: { id: home.id, name: home.name, existing: true } } : joined;
        }

        const { count, error: countError } = await supabase
            .from(TABLE)
            .select('id', { count: 'exact' })
            .eq('user_id', userId)
            .limit(1);
        if (countError || typeof count !== 'number') {
            console.error('[rooms] count failed:', countError);
            return unavailable;
        }
        if (count >= maxRooms) {
            return { ok: false, status: 409, code: 'ROOM_LIMIT', error: `You have ${maxRooms} rooms, which is the most an account can keep. Delete one to start another.` };
        }

        let owned;
        try {
            owned = await ownedDesigns(userId, sent.map((v) => v.designId));
        } catch (err) {
            console.error('[rooms] version lookup failed:', err);
            return unavailable;
        }
        const kept = sent.filter((v) => owned.has(v.designId));
        if (!kept.length) return { ok: false, status: 400, error: 'A room needs at least one saved version.' };

        const id = randomUUID();
        const path = `${userId}/rooms/${id}/original.${photo.ext}`;
        const { error: uploadError } = await supabase.storage
            .from(bucket)
            .upload(path, photo.buffer, { contentType: photo.contentType, upsert: false });
        if (uploadError) {
            console.error('[rooms] photo upload failed:', uploadError);
            return { ok: false, status: 502, error: 'Could not store the room photo. Please try again.' };
        }
        // The app names a new room; renaming it (updateRoom) is the person's.
        const roomName = await distinctName(userId, cleanRoomName(name) || 'Room');
        const { error: insertError } = await supabase.from(TABLE).insert({
            id, user_id: userId, name: roomName, original_path: path, versions: kept,
        });
        if (insertError) {
            console.error('[rooms] insert failed:', insertError);
            // Never leave a photo behind without a record that can delete it.
            await supabase.storage.from(bucket).remove([path]).catch(() => {});
            return unavailable;
        }
        return { ok: true, room: { id, name: roomName } };
    }

    /**
     * Rename a room and/or add to its versions (see mergeVersions).
     * autoName: the app chose the name, so it may be numbered; a name someone
     * typed is kept exactly, even if another room has it.
     */
    async function updateRoom(userId, id, { name, versions, autoName = false } = {}) {
        if (!supabase) return unavailable;
        const { row, error } = await loadRow(userId, id);
        if (error) return unavailable;
        if (!row) return notFound;
        const patch = { updated_at: new Date().toISOString() };
        if (name !== undefined) {
            const clean = cleanRoomName(name);
            if (!clean) return { ok: false, status: 400, error: 'A room needs a name.' };
            patch.name = autoName ? await distinctName(userId, clean, row.id) : clean;
        }
        if (versions !== undefined) {
            const sent = parseVersions(versions);
            if (!sent) return { ok: false, status: 400, error: 'versions must be a list' };
            let owned;
            try {
                owned = await ownedDesigns(userId, sent.map((v) => v.designId));
            } catch (err) {
                console.error('[rooms] version lookup failed:', err);
                return unavailable;
            }
            patch.versions = mergeVersions(row.versions, sent.filter((v) => owned.has(v.designId)));
        }
        const { error: updateError } = await supabase.from(TABLE).update(patch).eq('id', row.id).eq('user_id', userId);
        if (updateError) {
            console.error('[rooms] update failed:', updateError);
            return unavailable;
        }
        return {
            ok: true,
            room: { id: row.id, name: patch.name || row.name, versionCount: (patch.versions || row.versions || []).length },
        };
    }

    /** Delete a room and its photo. Its versions stay in the library's Designs. */
    async function deleteRoom(userId, id) {
        if (!supabase) return unavailable;
        const { row, error } = await loadRow(userId, id);
        if (error) return unavailable;
        if (!row) return notFound;
        const { error: deleteError } = await supabase.from(TABLE).delete().eq('id', row.id).eq('user_id', userId);
        if (deleteError) {
            console.error('[rooms] delete failed:', deleteError);
            return unavailable;
        }
        const { error: removeError } = await supabase.storage.from(bucket).remove([row.original_path]);
        if (removeError) console.error('[rooms] photo remove failed:', removeError);
        return { ok: true };
    }

    return { probe, listRooms, designRooms, getRoom, createRoom, updateRoom, deleteRoom };
}

/**
 * /api/rooms for Express. Every route needs a signed-in account; writes are
 * rate limited. `isReady` says whether the table exists (else 503).
 */
export function createRoomsRouter({ express, rooms, getAuthUser, isReady, writeLimiter }) {
    const router = express.Router();
    const send = (res, result, okStatus = 200, body = null) => {
        if (!result.ok) return res.status(result.status).json({ error: result.error, ...(result.code ? { code: result.code } : {}) });
        return res.status(okStatus).json(body ?? result);
    };
    const guard = (handler) => async (req, res) => {
        try {
            const user = await getAuthUser(req, res);
            if (!user) return;
            if (!(await isReady())) return res.status(503).json({ error: 'Rooms are not available right now.' });
            await handler(user, req, res);
        } catch (err) {
            console.error(`[rooms] ${req.method} ${req.path} error:`, err);
            if (!res.headersSent) res.status(500).json({ error: 'Server error' });
        }
    };

    router.get('/', guard(async (user, req, res) => {
        const result = await rooms.listRooms(user.id);
        send(res, result, 200, result.ok ? { rooms: result.rooms } : null);
    }));
    router.get('/:id', guard(async (user, req, res) => {
        const result = await rooms.getRoom(user.id, req.params.id);
        send(res, result, 200, result.ok ? result.room : null);
    }));
    router.post('/', writeLimiter, guard(async (user, req, res) => {
        const { name, original, versions } = req.body || {};
        const result = await rooms.createRoom(user.id, { name, original, versions });
        send(res, result, 201, result.ok ? result.room : null);
    }));
    router.patch('/:id', writeLimiter, guard(async (user, req, res) => {
        const { name, versions, autoName } = req.body || {};
        const result = await rooms.updateRoom(user.id, req.params.id, { name, versions, autoName: autoName === true });
        send(res, result, 200, result.ok ? result.room : null);
    }));
    router.delete('/:id', writeLimiter, guard(async (user, req, res) => {
        const result = await rooms.deleteRoom(user.id, req.params.id);
        if (result.ok) return res.status(204).send();
        send(res, result);
    }));
    return router;
}
