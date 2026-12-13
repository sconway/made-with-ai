/**
 * The size to ask the premium image model for: the photo's own shape.
 *
 * It used to be the nearest of square, 3:2 and 2:3. A 4:3 phone photo or a
 * widescreen one came back in another shape, with floor or ceiling made up to
 * fill it, so before and after didn't line up and a change to one selected
 * thing was put back a little off. The model takes any size whose sides are
 * multiples of 16, up to 3:1.
 *
 * Pure, unit-tested in test/unit/editSize.test.mjs; main.js uses it, and
 * server.js checks what it's sent (lib/openaiImage.js).
 */

/** Both sides are multiples of this. */
const STEP = 16;
/** Most pixels asked for: what 1536x1024 has, which keeps the price where it was (4-6 cents at high). */
export const MAX_PIXELS = 1536 * 1024;
/** Fewest: sharp enough, with room to find a close match for any shape. */
export const MIN_PIXELS = 1_200_000;
/** The longest shape the model draws. */
export const MAX_RATIO = 3;

/**
 * @param {number} width   the photo's
 * @param {number} height
 * @returns {string} 'WIDTHxHEIGHT'
 */
export function editSize(width, height) {
    if (!(width > 0) || !(height > 0)) return '1024x1024';
    const ratio = Math.min(MAX_RATIO, Math.max(1 / MAX_RATIO, width / height));
    let best = null;
    for (let w = STEP; w * w <= MAX_PIXELS * MAX_RATIO; w += STEP) {
        const h = Math.round(w / ratio / STEP) * STEP;
        const pixels = w * h;
        if (pixels < MIN_PIXELS || pixels > MAX_PIXELS) continue;
        if (Math.max(w / h, h / w) > MAX_RATIO) continue;
        // Shape first (to a tenth of a percent), then the larger picture.
        const off = Math.round(Math.abs(Math.log(w / h / ratio)) * 1000);
        if (!best || off < best.off || (off === best.off && pixels > best.pixels)) best = { w, h, off, pixels };
    }
    return best ? `${best.w}x${best.h}` : '1024x1024';
}
