/**
 * "Your photo": match the look of a room someone likes (COMPETITIVE_PLAN.md,
 * Phase 2 item 12: "reference-image style transfer").
 *
 * The photo is a style, chosen on the Style tiles like any other. The model
 * gets two images, the room first and the reference second, and the style
 * text below tells it to take the second image's look and nothing else: not
 * its walls, windows or layout. Only the models that read two images run it
 * (Nano Banana free, gpt-image premium); the staging model can't.
 *
 * Plain data, unit-tested in test/unit/referenceStyle.test.mjs; main.js uses it.
 */

export const REFERENCE_STYLE_ID = 'from-photo';

/** Long side, in pixels, the reference is brought down to. A style cue needs less than the room. */
export const REFERENCE_MAX_EDGE = 1024;

/** Marks a prompt that needs the reference photo sent with it. */
const REFERENCE_MARKER = 'the second image (the reference photo)';

/**
 * Stands in for a catalogue style (src/styleCatalog.js) when the photo is
 * chosen: the same fields the rest of the app reads. Its prompt text never
 * changes, so saved designs are labelled "Your photo" by it.
 */
export const REFERENCE_STYLE = Object.freeze({
    id: REFERENCE_STYLE_ID,
    name: 'Your photo',
    group: null,
    popular: false,
    swatches: null,
    promptText: `the interior design style of ${REFERENCE_MARKER}: match its furniture styles, materials, finishes, colors, patterns, light fixtures and overall mood. Use it only as a style reference: do not copy its room, layout, walls, windows, floor or architecture, and do not paste in its exact pieces`,
});

export const isReferenceStyle = (style) => style?.id === REFERENCE_STYLE_ID;

/** Whether this prompt asks for the reference look, so the photo must go with it. */
export function hasReferenceStyle(prompt) {
    return typeof prompt === 'string' && prompt.includes(REFERENCE_MARKER);
}

/**
 * The images a run sends: the room, then the reference when the prompt asks
 * for its look and there is one. Never the reference alone.
 * @param {string} room
 * @param {string|null|undefined} reference
 * @param {string} prompt
 */
export function runImages(room, reference, prompt) {
    return reference && hasReferenceStyle(prompt) ? [room, reference] : [room];
}

/**
 * Four colors that read as the photo, for its "From the style" tile under
 * Colors: the most common color families in it, skipping near-duplicates.
 * Decoration only; nothing here is sent.
 * @param {Uint8ClampedArray|number[]} rgba pixels of a small copy of the photo
 * @param {number} [count]
 * @returns {string[]} hex colors, most common first ([] for no pixels)
 */
export function dominantColors(rgba, count = 4) {
    const buckets = new Map();
    for (let i = 0; i + 3 < rgba.length; i += 4) {
        if (rgba[i + 3] < 128) continue;
        // 4 bits a channel: close shades share a bucket.
        const key = ((rgba[i] >> 4) << 8) | ((rgba[i + 1] >> 4) << 4) | (rgba[i + 2] >> 4);
        const b = buckets.get(key) || { n: 0, r: 0, g: 0, b: 0 };
        b.n += 1; b.r += rgba[i]; b.g += rgba[i + 1]; b.b += rgba[i + 2];
        buckets.set(key, b);
    }
    const ranked = [...buckets.values()]
        .sort((a, b) => b.n - a.n)
        .map((b) => [b.r / b.n, b.g / b.n, b.b / b.n]);
    const picked = [];
    const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    for (const minGap of [48, 24, 0]) {
        for (const c of ranked) {
            if (picked.length >= count) break;
            if (picked.some((p) => distance(p, c) < minGap || p === c)) continue;
            picked.push(c);
        }
    }
    const hex = (v) => Math.round(v).toString(16).padStart(2, '0');
    return picked.map(([r, g, b]) => `#${hex(r)}${hex(g)}${hex(b)}`);
}
