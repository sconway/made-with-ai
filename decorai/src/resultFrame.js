/**
 * Every version in the shape of the original photo.
 *
 * The models don't keep a photo's exact shape: Nano Banana rounds it to the
 * nearest of its fixed ratios (3:2, 4:3, 16:9 ...), others return their own
 * sizes. A version in a slightly different shape showed at a different size
 * in the same frame, so the before/after slider didn't line up, the layout
 * re-fitted itself from one version to the next, and each edit (which starts
 * from the last version) drifted further. A result in a different shape is
 * trimmed evenly to the original's shape and drawn at the original's size
 * before it is shown; one already in its shape is left untouched.
 *
 * conformPlan is pure (unit-tested in test/unit/resultFrame.test.mjs);
 * conformToFrame does the drawing in the browser.
 */

/** Ratios this close count as the same shape (rounding, odd pixel counts). */
export const SAME_SHAPE_TOLERANCE = 0.01;
/**
 * The most of a result that may be trimmed away. Beyond it the model returned
 * a different picture (say, a square from a wide photo): cutting a quarter
 * off would lose what it made, so it is left as it is.
 */
export const MAX_TRIM = 0.15;
const JPEG_QUALITY = 0.92;

const validSize = (s) => !!s && Number.isFinite(s.width) && Number.isFinite(s.height) && s.width > 0 && s.height > 0;

/**
 * How to bring a result to the original's shape.
 *
 * @param {{ width: number, height: number }} result  the result's pixel size
 * @param {{ width: number, height: number }} frame   the original photo's
 * @returns {null | { sx: number, sy: number, sw: number, sh: number, width: number, height: number, trim: number }}
 *   null to leave the result as it is (same shape, too different, or a bad
 *   size); otherwise the centred crop of the result (sx, sy, sw, sh) and the
 *   size to draw it at (the original's).
 */
export function conformPlan(result, frame, { tolerance = SAME_SHAPE_TOLERANCE, maxTrim = MAX_TRIM } = {}) {
    if (!validSize(result) || !validSize(frame)) return null;
    const r = result.width / result.height;
    const f = frame.width / frame.height;
    const trim = 1 - Math.min(r, f) / Math.max(r, f);
    if (trim <= tolerance || trim > maxTrim) return null;
    let sw = result.width;
    let sh = result.height;
    if (r > f) sw = result.height * f;   // wider than the original: trim the sides
    else sh = result.width / f;          // taller: trim top and bottom
    sw = Math.round(sw);
    sh = Math.round(sh);
    return {
        sx: Math.round((result.width - sw) / 2),
        sy: Math.round((result.height - sh) / 2),
        sw,
        sh,
        width: Math.round(frame.width),
        height: Math.round(frame.height),
        trim,
    };
}

function loadImage(src) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('image load failed'));
        img.src = src;
    });
}

/** The original's size, read once per photo. */
const frameSizes = new Map();
async function frameSize(frameUrl) {
    if (!frameSizes.has(frameUrl)) {
        const img = await loadImage(frameUrl);
        frameSizes.set(frameUrl, { width: img.naturalWidth, height: img.naturalHeight });
    }
    return frameSizes.get(frameUrl);
}

/**
 * The result in the original's shape and size: a JPEG data URL, or resultUrl
 * itself when nothing needs changing. Never throws: a result the user paid
 * for is shown as it came if anything here fails.
 *
 * @param {string} resultUrl
 * @param {string|null} frameUrl  the original photo
 * @returns {Promise<string>}
 */
export async function conformToFrame(resultUrl, frameUrl) {
    if (!resultUrl || !frameUrl || resultUrl === frameUrl) return resultUrl;
    try {
        const [frame, result] = await Promise.all([frameSize(frameUrl), loadImage(resultUrl)]);
        const plan = conformPlan({ width: result.naturalWidth, height: result.naturalHeight }, frame);
        if (!plan) return resultUrl;
        const canvas = document.createElement('canvas');
        canvas.width = plan.width;
        canvas.height = plan.height;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, plan.width, plan.height);
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(result, plan.sx, plan.sy, plan.sw, plan.sh, 0, 0, plan.width, plan.height);
        return canvas.toDataURL('image/jpeg', JPEG_QUALITY);
    } catch (err) {
        console.warn('[frame] could not match the result to the photo; showing it as it came:', err);
        return resultUrl;
    }
}
