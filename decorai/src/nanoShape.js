/**
 * The shape to send a photo to Nano Banana in, when the result is put back
 * into the photo (an area edit).
 *
 * The model only answers in its own fixed sizes. Sent a photo of another
 * shape, it re-frames the room to fit, and a re-framed result can't be put
 * back where it came from: the changed thing lands a little off. Stretched to
 * the model's shape first, the photo gives it no reason to; the result is
 * stretched back to the photo's shape afterwards (main.js, inNanoShape).
 *
 * Premium needs none of this: it takes the photo's own shape (editSize.js).
 *
 * Pure, unit-tested in test/unit/nanoShape.test.mjs.
 */

/** The sizes Nano Banana answers in: 1:1, 3:2, 4:3, 5:4, 16:9, 21:9 and upright, each only roughly its ratio. */
export const NANO_SIZES = [
    [1024, 1024], [1248, 832], [832, 1248], [1184, 864], [864, 1184],
    [1152, 896], [896, 1152], [1344, 768], [768, 1344], [1536, 672],
];

/**
 * @param {number} width   the photo's
 * @param {number} height
 * @returns {{ width: number, height: number } | null} the size to stretch it
 *   to: one side grown, never shrunk, so no detail is lost. null when it is
 *   already in one of the model's shapes, or its size is unknown.
 */
export function nanoInputSize(width, height) {
    if (!(width > 0) || !(height > 0)) return null;
    const ratio = width / height;
    const off = ([w, h]) => Math.abs(Math.log(w / h / ratio));
    const [w, h] = NANO_SIZES.reduce((best, s) => (off(s) < off(best) ? s : best));
    const target = w / h;
    const size = target > ratio
        ? { width: Math.round(height * target), height }
        : { width, height: Math.round(width / target) };
    return size.width === width && size.height === height ? null : size;
}
