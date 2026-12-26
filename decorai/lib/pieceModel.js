/**
 * Rearrange's Rotate: a 3D copy of a piece, made from one picture of it by
 * TRELLIS on Replicate (about $0.04 and half a minute).
 *
 * The picture has to show the whole piece. Straight from a photo, where it's
 * cut off or half hidden, the copy comes out bent or stretched, so
 * lib/rearrange.js has the image model complete it first.
 *
 * Unit-tested in test/unit/pieceModel.test.mjs.
 */

export const PIECE_MODEL = 'firtoz/trellis';
export const PIECE_MODEL_VERSION = 'e8f6c45206993f297372f5436b90350817bd9b4a0d52d2a76df50c1c8afa2b3c';
/** The copies are 1 to 2 MB. */
const MAX_MODEL_BYTES = 12 * 1024 * 1024;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {{ picture: string, apiKey: string, fetchImpl?: typeof fetch, timeoutMs?: number, pollMs?: number }} args
 *   picture: a data URL of the whole piece on white
 * @returns {Promise<string>} the model, a GLB as a data URL
 */
export async function makePieceModel({ picture, apiKey, fetchImpl = fetch, timeoutMs = 150_000, pollMs = 1500 }) {
    const deadline = Date.now() + timeoutMs;
    const headers = { Authorization: `Token ${apiKey}`, 'Content-Type': 'application/json' };
    const started = await fetchImpl('https://api.replicate.com/v1/predictions', {
        method: 'POST',
        headers,
        body: JSON.stringify({
            version: PIECE_MODEL_VERSION,
            input: { images: [picture], generate_model: true, generate_color: false, texture_size: 1024, mesh_simplify: 0.95, randomize_seed: false, seed: 1 },
        }),
    });
    if (!started.ok) throw new Error(`start ${started.status}`);
    let p = await started.json();
    while (!['succeeded', 'failed', 'canceled'].includes(p.status)) {
        if (!p.urls?.get) throw new Error('no prediction');
        if (Date.now() > deadline) {
            // Not wanted any more, so not worth paying for the rest of.
            if (p.urls.cancel) await fetchImpl(p.urls.cancel, { method: 'POST', headers }).catch(() => {});
            throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
        }
        await sleep(pollMs);
        const r = await fetchImpl(p.urls.get, { headers });
        if (!r.ok) throw new Error(`poll ${r.status}`);
        p = await r.json();
    }
    if (p.status !== 'succeeded') throw new Error(p.error || p.status);
    const url = p.output?.model_file;
    if (typeof url !== 'string' || !url.startsWith('https://')) throw new Error('no model');
    const file = await fetchImpl(url);
    if (!file.ok) throw new Error(`download ${file.status}`);
    const buf = Buffer.from(await file.arrayBuffer());
    if (buf.length > MAX_MODEL_BYTES || buf.subarray(0, 4).toString('latin1') !== 'glTF') throw new Error('not a model');
    return `data:model/gltf-binary;base64,${buf.toString('base64')}`;
}
