/**
 * How far a scan or photo of a plan is off level, read from the lines in it.
 * Plain pixels in and degrees out, tested in test/unit/straighten.test.mjs.
 */

const MOST_POINTS = 20000;
/** How much sharper the lines have to fall into rows at the best angle than at a usual one. */
const CLEAR = 1.6;

/** Degrees from the nearest level or upright, clockwise, between -45 and 45. */
export const offLevel = (degrees) => degrees - Math.round(degrees / 90) * 90;

/** Where the picture goes from light to dark or back: [x, y, x, y, ...] from its middle. */
function edgesOf({ data, width, height }) {
    const gray = new Float32Array(width * height);
    for (let i = 0; i < gray.length; i++) gray[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
    // Each spot with its neighbours, across then down, so grain evens out and lines don't
    for (const step of [1, width]) {
        const from = gray.slice();
        for (let i = step; i < gray.length - step; i++) gray[i] = (from[i - step] + from[i] + from[i + step]) / 3;
    }
    const strength = new Float32Array(width * height), steps = new Uint32Array(256);
    // Not the picture's own border, which is always level
    const rim = Math.max(2, Math.round(Math.min(width, height) * 0.01));
    for (let y = rim; y < height - rim; y++) {
        for (let x = rim; x < width - rim; x++) {
            const i = y * width + x;
            const s = Math.min(255, Math.hypot(gray[i + 1] - gray[i - 1], gray[i + width] - gray[i - width]));
            strength[i] = s;
            steps[s | 0]++;
        }
    }
    // The strongest few, as long as they're more than the paper's grain
    let least = 255;
    for (let seen = 0; least > 24 && seen < gray.length * 0.04; least--) seen += steps[least];
    const spots = [];
    for (let i = 0; i < strength.length; i++) if (strength[i] > least) spots.push(i);
    const every = Math.max(1, spots.length / MOST_POINTS), out = [];
    for (let n = 0; n < spots.length; n += every) {
        const i = spots[Math.floor(n)];
        out.push(i % width - width / 2, Math.floor(i / width) - height / 2);
    }
    return out;
}

/**
 * The turn between -45 and 45 degrees that most of the straight lines share, clockwise. Null if there are none to go by.
 * @param {{ data: Uint8ClampedArray, width: number, height: number }} picture as getImageData gives it; about 900 pixels across is plenty
 */
export function findTilt(picture) {
    const points = edgesOf(picture);
    if (points.length < 400) return null;
    const reach = Math.ceil(Math.hypot(picture.width, picture.height) / 2) + 2;
    const rows = new Float32Array(reach * 2), columns = new Float32Array(reach * 2);
    // Turned back by the right angle, points on a wall all fall in one row or column
    const sharpness = (degrees) => {
        const cos = Math.cos(degrees * Math.PI / 180), sin = Math.sin(degrees * Math.PI / 180);
        rows.fill(0); columns.fill(0);
        for (let i = 0; i < points.length; i += 2) {
            const u = points[i] * cos + points[i + 1] * sin + reach, v = points[i + 1] * cos - points[i] * sin + reach;
            // Shared between the two nearest, so the score doesn't jump about
            const a = Math.floor(u), b = Math.floor(v);
            columns[a] += 1 - (u - a); columns[a + 1] += u - a;
            rows[b] += 1 - (v - b); rows[b + 1] += v - b;
        }
        let sum = 0;
        for (let i = 0; i < rows.length; i++) sum += rows[i] ** 2 + columns[i] ** 2;
        return sum;
    };
    const scores = Array.from({ length: 180 }, (_, i) => ({ at: -45 + i / 2, score: sharpness(-45 + i / 2) }));
    const usual = [...scores].sort((a, b) => a.score - b.score)[90].score;
    let best = scores.reduce((a, b) => (b.score > a.score ? b : a));
    for (const step of [0.1, 0.02]) {
        const middle = best.at;
        for (let n = -6; n <= 6; n++) {
            const at = middle + n * step, score = sharpness(at);
            if (score > best.score) best = { at, score };
        }
    }
    return best.score < usual * CLEAR ? null : offLevel(best.at);
}
