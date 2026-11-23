/**
 * Make the photo on each style tile: the sample apartment
 * (public/samples/apartment-before.jpg) furnished in that style with the app's
 * own empty-room prompt, so every tile shows what that style really produces
 * in the same room.
 *
 * Usage:
 *   node scripts/make-style-thumbnails.mjs                 # dry run: what it would make, and the cost
 *   node scripts/make-style-thumbnails.mjs --run           # make the missing ones (paid: Replicate)
 *   node scripts/make-style-thumbnails.mjs --run --only japandi,boho --force   # remake some
 *
 * Reads REPLICATE_API_KEY from .env. Writes public/styles/<id>.jpg (400px,
 * JPEG). Uses macOS `sips` to resize. Runs google/nano-banana, the model the
 * app uses for styles the staging model can't draw (about $0.039 an image).
 */
import 'dotenv/config';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DESIGN_STYLES, FURNISH_EMPTY_ROOM_PROMPT, THUMBNAIL_SOURCE } from '../src/styleCatalog.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'public', 'styles');
const MODEL_URL = 'https://api.replicate.com/v1/models/google/nano-banana/predictions';
const COST_PER_IMAGE = 0.039;
const CONCURRENCY = 3;
const SIZE = 400;

const args = process.argv.slice(2);
const run = args.includes('--run');
const force = args.includes('--force');
const onlyArg = args.find((a) => a.startsWith('--only'));
const only = onlyArg
    ? (onlyArg.includes('=') ? onlyArg.split('=')[1] : args[args.indexOf(onlyArg) + 1] || '').split(',').filter(Boolean)
    : null;

/** The prompt the app sends for an empty room, no items, this style. */
export const thumbnailPrompt = (style) => `${FURNISH_EMPTY_ROOM_PROMPT} Style: ${style.promptText}.`;

const outPath = (style) => join(OUT_DIR, `${style.id}.jpg`);

async function replicate(url, init = {}) {
    const res = await fetch(url, {
        ...init,
        headers: {
            Authorization: `Bearer ${process.env.REPLICATE_API_KEY}`,
            'Content-Type': 'application/json',
            ...init.headers,
        },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Replicate ${res.status}: ${body.detail || body.error || res.statusText}`);
    return body;
}

async function makeOne(style, image, scratch) {
    let prediction = await replicate(MODEL_URL, {
        method: 'POST',
        headers: { Prefer: 'wait=60' },
        body: JSON.stringify({ input: { prompt: thumbnailPrompt(style), image_input: [image], output_format: 'png' } }),
    });
    while (['starting', 'processing'].includes(prediction.status)) {
        await new Promise((r) => setTimeout(r, 2000));
        prediction = await replicate(prediction.urls.get);
    }
    if (prediction.status !== 'succeeded') throw new Error(prediction.error || prediction.status);
    const outputUrl = Array.isArray(prediction.output) ? prediction.output[0] : prediction.output;
    if (!outputUrl) throw new Error('no image in the output');

    const png = join(scratch, `${style.id}.png`);
    const res = await fetch(outputUrl);
    if (!res.ok) throw new Error(`download ${res.status}`);
    writeFileSync(png, Buffer.from(await res.arrayBuffer()));
    execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '70', '-Z', String(SIZE), png, '--out', outPath(style)], { stdio: 'ignore' });
}

async function main() {
    const unknown = (only || []).filter((id) => !DESIGN_STYLES.some((s) => s.id === id));
    if (unknown.length) throw new Error(`Unknown style id: ${unknown.join(', ')}`);

    const todo = DESIGN_STYLES
        .filter((s) => !only || only.includes(s.id))
        .filter((s) => force || !existsSync(outPath(s)));

    console.log(`${todo.length} of ${DESIGN_STYLES.length} styles to make, about $${(todo.length * COST_PER_IMAGE).toFixed(2)}.`);
    if (!todo.length) return;
    if (!run) {
        todo.forEach((s) => console.log(`  ${s.id}`));
        console.log(`\nExample prompt (${todo[0].id}):\n  ${thumbnailPrompt(todo[0])}`);
        console.log('\nDry run: nothing was sent. Add --run to make them.');
        return;
    }
    if (!process.env.REPLICATE_API_KEY) throw new Error('Set REPLICATE_API_KEY in .env first.');

    mkdirSync(OUT_DIR, { recursive: true });
    const image = `data:image/jpeg;base64,${readFileSync(join(ROOT, THUMBNAIL_SOURCE)).toString('base64')}`;
    const scratch = mkdtempSync(join(tmpdir(), 'style-thumbs-'));
    const failed = [];
    const queue = [...todo];
    try {
        await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
            for (let style = queue.shift(); style; style = queue.shift()) {
                try {
                    await makeOne(style, image, scratch);
                    console.log(`  ✓ ${style.id}`);
                } catch (err) {
                    failed.push(style.id);
                    console.log(`  ✗ ${style.id}: ${err.message}`);
                }
            }
        }));
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
    if (failed.length) {
        console.log(`\n${failed.length} failed. Retry with: --run --only ${failed.join(',')}`);
        process.exitCode = 1;
    } else {
        console.log(`\nDone: public/styles/ has every style's photo.`);
    }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    main().catch((err) => { console.error(err.message); process.exit(1); });
}
