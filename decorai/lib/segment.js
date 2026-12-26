/**
 * Tap to select (POST /api/segment): outlines of the walls, floor, ceiling and
 * furniture in a photo, so a tap can select exactly one thing.
 *
 * SAM 3 finds every instance of a named thing ("wall" → each wall panel) from
 * a text prompt. One prediction per prompt, all at once: each takes about
 * 0.1 s of GPU and the set comes back in a few seconds, as PNG masks in a zip
 * (white = the thing), 1–2 KB each. A tapped point would not do: SAM 3 treats
 * a point as an example and returns every similar thing (all the pillows).
 *
 * Unit-tested in test/unit/segment.test.mjs with a fake fetch.
 */

import { inflateRawSync } from 'node:zlib';

/**
 * mattsays/sam3-image (Meta's SAM 3 under the SAM License, which allows
 * commercial use). A community model, so pinned to a version: its
 * latest_version.id from GET /v1/models/mattsays/sam3-image (2026-01-03).
 */
export const SEGMENT_MODEL_VERSION = 'd73db077226443ba4fafd34e233b3626b552eac2a433f90c7c32a9ac89bd9e72';

/**
 * What to look for, surfaces first. The order is also the tie-break when two
 * prompts outline the same thing (a cabinet door found as "door" and as
 * "cabinet"): the earlier label is kept (src/segments.js).
 *
 * The door and window frames are cut out of the wall they're on, so a white
 * casing on a white wall isn't selected (or painted) as wall, and can be
 * tapped on its own. Tried and left out (2026-12-07, the sample rooms):
 * "molding" also outlined beams, a mantel and shelves; "baseboard" outlined
 * the bottoms of an armchair and ottomans.
 */
export const SURFACE_PROMPTS = ['wall', 'floor', 'ceiling'];
export const THING_PROMPTS = [
    'window', 'door', 'door frame', 'window frame', 'rug', 'curtain', 'cabinet', 'countertop', 'fireplace',
    'sofa', 'chair', 'table', 'bed', 'lamp', 'plant', 'pillow', 'artwork', 'shelf', 'mirror',
];
export const SEGMENT_PROMPTS = [...SURFACE_PROMPTS, ...THING_PROMPTS];
/**
 * More for Rearrange (src/rearrange.js), asked for when it opens: other things
 * that move, what lies on them, and small things to leave alone when a piece
 * beside them is cleared.
 */
export const ARRANGE_PROMPTS = ['ottoman', 'stool', 'bench', 'blanket', 'vase', 'books', 'tray', 'sculpture'];

/**
 * The model runs one prompt at a time (about 0.4 s each, queued on one
 * machine), so all twenty-two take 8–20 s. The client asks for the surfaces
 * first (a wall is what people tap to paint, back in a second or two), then
 * the things.
 * @param {unknown} set  'surfaces' | 'things' | 'arrange' | anything else for all
 */
export function promptsFor(set) {
    if (set === 'surfaces') return SURFACE_PROMPTS;
    if (set === 'things') return THING_PROMPTS;
    if (set === 'arrange') return ARRANGE_PROMPTS;
    return SEGMENT_PROMPTS;
}

/** At most this many masks per prompt (a wall of framed photos can return dozens). */
export const MAX_MASKS_PER_PROMPT = 12;

/** Confidence below which SAM 3 drops a find. Lower than its 0.5 default: walls score low. */
export const SEGMENT_THRESHOLD = 0.4;

/**
 * The files in a zip, decompressed. Reads the local file headers in order,
 * which is how the model writes them (no data descriptors). Stored and
 * deflated entries only; anything else is skipped.
 * @param {Buffer} buf
 * @returns {Array<{ name: string, data: Buffer }>}
 */
export function readZip(buf) {
    const out = [];
    let i = 0;
    while (i + 30 <= buf.length && buf.readUInt32LE(i) === 0x04034b50) {
        const flags = buf.readUInt16LE(i + 6);
        const method = buf.readUInt16LE(i + 8);
        const size = buf.readUInt32LE(i + 18);
        const nameLen = buf.readUInt16LE(i + 26);
        const extraLen = buf.readUInt16LE(i + 28);
        const name = buf.toString('utf8', i + 30, i + 30 + nameLen);
        const start = i + 30 + nameLen + extraLen;
        // Sizes after the data (bit 3) can't be read this way: stop rather than misread.
        if (flags & 0x08) break;
        const raw = buf.subarray(start, start + size);
        if (method === 0) out.push({ name, data: Buffer.from(raw) });
        else if (method === 8) {
            try { out.push({ name, data: inflateRawSync(raw) }); } catch { /* a broken entry is skipped */ }
        }
        i = start + size;
    }
    return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * One prompt: start the prediction, wait for it, download its zip.
 * @returns {Promise<Buffer[]>} the mask PNGs (empty when nothing was found)
 */
async function segmentOne({ image, prompt, apiKey, fetchImpl, deadline }) {
    const headers = { Authorization: `Token ${apiKey}`, 'Content-Type': 'application/json' };
    const started = await fetchImpl('https://api.replicate.com/v1/predictions', {
        method: 'POST',
        headers: { ...headers, Prefer: 'wait=10' },
        body: JSON.stringify({
            version: SEGMENT_MODEL_VERSION,
            input: { image, prompt, mask_only: true, return_zip: true, threshold: SEGMENT_THRESHOLD },
        }),
    });
    if (!started.ok) throw new Error(`start ${started.status}`);
    let p = await started.json();
    while (!['succeeded', 'failed', 'canceled'].includes(p.status)) {
        if (Date.now() > deadline || !p.urls?.get) throw new Error('timed out');
        await sleep(400);
        const r = await fetchImpl(p.urls.get, { headers });
        if (!r.ok) throw new Error(`poll ${r.status}`);
        p = await r.json();
    }
    if (p.status !== 'succeeded') throw new Error(p.error || p.status);
    if (typeof p.output !== 'string' || !p.output.startsWith('https://')) return [];
    const zip = await fetchImpl(p.output);
    if (!zip.ok) throw new Error(`download ${zip.status}`);
    const files = readZip(Buffer.from(await zip.arrayBuffer()))
        .filter((f) => /\.png$/i.test(f.name))
        .sort((a, b) => a.name.localeCompare(b.name));
    return files.slice(0, MAX_MASKS_PER_PROMPT).map((f) => f.data);
}

/**
 * Every prompt at once. A prompt that fails is left out; the rest still come
 * back, so one slow or broken prompt costs only its own things.
 * @param {{ image: string, apiKey: string, fetchImpl?: typeof fetch, prompts?: string[], timeoutMs?: number }} args
 *   image: a data URL (or https URL) of the photo, about 1024 px
 * @returns {Promise<{ masks: Array<{ label: string, png: string }>, failed: string[] }>}
 *   png: a data URL of the mask, white where the thing is
 */
export async function segmentImage({ image, apiKey, fetchImpl = fetch, prompts = SEGMENT_PROMPTS, timeoutMs = 25_000 }) {
    const deadline = Date.now() + timeoutMs;
    const results = await Promise.allSettled(prompts.map((prompt) => segmentOne({ image, prompt, apiKey, fetchImpl, deadline })));
    const masks = [];
    const failed = [];
    results.forEach((r, k) => {
        if (r.status !== 'fulfilled') { failed.push(prompts[k]); return; }
        for (const png of r.value) masks.push({ label: prompts[k], png: `data:image/png;base64,${png.toString('base64')}` });
    });
    return { masks, failed };
}
