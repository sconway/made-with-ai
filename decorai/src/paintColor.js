/**
 * Exact paint colors: recolor a selected area (usually the walls) to one
 * chosen color, without a model. Instant, free, and the color is the one
 * picked, not the model's idea of "sage".
 *
 * A wall's pixels are its paint lit by the room. Each pixel's brightness,
 * relative to the wall's typical lit brightness, is the light falling on it
 * (shadow, falloff, a lamp's pool), and its slight color cast relative to the
 * wall's average is the light's tint. The new paint keeps both: where the
 * wall is lit as it typically is, the pixel is exactly the chosen color;
 * in shadow, the same color darker. Worked in linear light, so the shading
 * is physically right.
 *
 * The pure part (paintPixels and friends) is unit-tested in
 * test/unit/paintColor.test.mjs; paintImage needs a browser.
 */

/**
 * Our own swatches: named colors, not a brand's (see the features doc,
 * decision 1). Grouped by family so the grid reads in rows.
 */
export const PAINT_SWATCHES = [
    { name: 'Chalk white', hex: '#F2EFE8' },
    { name: 'Warm white', hex: '#EFE6D6' },
    { name: 'Linen', hex: '#E4DACA' },
    { name: 'Greige', hex: '#CFC6B8' },
    { name: 'Taupe', hex: '#A89B8C' },
    { name: 'Pewter', hex: '#8E9192' },
    { name: 'Sage', hex: '#A3B09A' },
    { name: 'Eucalyptus', hex: '#7E9483' },
    { name: 'Olive', hex: '#6F7350' },
    { name: 'Forest', hex: '#3E5245' },
    { name: 'Sky', hex: '#B9CBD6' },
    { name: 'Slate blue', hex: '#6D8299' },
    { name: 'Teal', hex: '#3F6E70' },
    { name: 'Navy', hex: '#2E3A4F' },
    { name: 'Blush', hex: '#E3C7BE' },
    { name: 'Dusty rose', hex: '#C49A96' },
    { name: 'Terracotta', hex: '#B7684C' },
    { name: 'Clay', hex: '#A57D62' },
    { name: 'Ochre', hex: '#C69A4B' },
    { name: 'Mustard', hex: '#B8943A' },
    { name: 'Lavender', hex: '#B7AFC6' },
    { name: 'Mocha', hex: '#6E5A4C' },
    { name: 'Charcoal', hex: '#3C3D3F' },
    { name: 'Black', hex: '#1F1F20' },
];

/** "#abc", "abc", "#AABBCC" → { r, g, b } (0–255), or null. */
export function parseHex(text) {
    const m = String(text || '').trim().replace(/^#/, '');
    if (/^[0-9a-f]{3}$/i.test(m)) {
        return { r: parseInt(m[0] + m[0], 16), g: parseInt(m[1] + m[1], 16), b: parseInt(m[2] + m[2], 16) };
    }
    if (/^[0-9a-f]{6}$/i.test(m)) {
        return { r: parseInt(m.slice(0, 2), 16), g: parseInt(m.slice(2, 4), 16), b: parseInt(m.slice(4, 6), 16) };
    }
    return null;
}

/** { r, g, b } → "#RRGGBB". */
export function toHex({ r, g, b }) {
    return `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}

/** A swatch's name, or the code itself for a color typed in ("#7A8B6F"). */
export function colorName(hex) {
    const rgb = parseHex(hex);
    if (!rgb) return '';
    const code = toHex(rgb);
    return PAINT_SWATCHES.find((s) => s.hex.toUpperCase() === code)?.name || code;
}

// sRGB ↔ linear light, by table: a photo has millions of pixels.
export const TO_LINEAR = new Float32Array(256);
for (let i = 0; i < 256; i++) {
    const c = i / 255;
    TO_LINEAR[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
const OUT_STEPS = 4096;
const TO_SRGB = new Uint8ClampedArray(OUT_STEPS + 1);
for (let i = 0; i <= OUT_STEPS; i++) {
    const c = i / OUT_STEPS;
    TO_SRGB[i] = Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055));
}
export const toSrgb = (lin) => TO_SRGB[Math.round(Math.min(1, Math.max(0, lin)) * OUT_STEPS)];

export const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** The brightness percentile taken as "the wall as it's typically lit". */
export const REFERENCE_PERCENTILE = 0.6;
/** How far a pixel's own color cast may tint the new paint (a warm lamp, a cool window). */
export const TINT_RANGE = [0.85, 1.18];

/**
 * The selected area's typical lit color, in linear light: the brightness at
 * REFERENCE_PERCENTILE, and the average color of pixels near that brightness.
 * @param {Uint8ClampedArray} data  RGBA
 * @param {ArrayLike<number>} alpha  0–255 per pixel: how selected it is
 * @returns {{ y: number, rgb: [number, number, number] }|null}  null if nothing is selected
 */
export function areaReference(data, alpha) {
    const n = alpha.length;
    // Brightness histogram of the clearly selected pixels.
    const BINS = 1024;
    const hist = new Uint32Array(BINS);
    let count = 0;
    for (let i = 0; i < n; i++) {
        if (alpha[i] < 128) continue;
        const o = i * 4;
        const y = luma(TO_LINEAR[data[o]], TO_LINEAR[data[o + 1]], TO_LINEAR[data[o + 2]]);
        hist[Math.min(BINS - 1, Math.floor(y * BINS))]++;
        count++;
    }
    if (!count) return null;
    let seen = 0, bin = 0;
    const want = count * REFERENCE_PERCENTILE;
    for (; bin < BINS; bin++) { seen += hist[bin]; if (seen >= want) break; }
    const y = (bin + 0.5) / BINS;
    // Average color of the pixels within 10% of that brightness.
    const sum = [0, 0, 0];
    let m = 0;
    for (let i = 0; i < n; i++) {
        if (alpha[i] < 128) continue;
        const o = i * 4;
        const r = TO_LINEAR[data[o]], g = TO_LINEAR[data[o + 1]], b = TO_LINEAR[data[o + 2]];
        if (Math.abs(luma(r, g, b) - y) > y * 0.1 + 1e-4) continue;
        sum[0] += r; sum[1] += g; sum[2] += b; m++;
    }
    const rgb = m ? sum.map((v) => v / m) : [y, y, y];
    return { y: luma(...rgb) || y, rgb };
}

/**
 * Recolor the selected pixels. Returns a new RGBA array; the input is untouched.
 * @param {Uint8ClampedArray} data  RGBA
 * @param {ArrayLike<number>} alpha  0–255 per pixel (soft edges blend)
 * @param {string} hex  the paint color
 * @returns {Uint8ClampedArray|null}  null for a bad color or an empty selection
 */
export function paintPixels(data, alpha, hex) {
    const color = parseHex(hex);
    const ref = areaReference(data, alpha);
    if (!color || !ref) return null;
    const target = [TO_LINEAR[color.r], TO_LINEAR[color.g], TO_LINEAR[color.b]];
    const [lo, hi] = TINT_RANGE;
    const out = new Uint8ClampedArray(data);
    for (let i = 0; i < alpha.length; i++) {
        const a = alpha[i];
        if (!a) continue;
        const o = i * 4;
        const lin = [TO_LINEAR[data[o]], TO_LINEAR[data[o + 1]], TO_LINEAR[data[o + 2]]];
        // The light on this pixel, relative to the wall as typically lit.
        const s = luma(...lin) / ref.y;
        for (let c = 0; c < 3; c++) {
            // Its color cast, relative to the wall's average (1 = none).
            const tint = s > 1e-4 && ref.rgb[c] > 0.01 ? Math.min(hi, Math.max(lo, lin[c] / ref.rgb[c] / s)) : 1;
            const painted = toSrgb(target[c] * s * tint);
            out[o + c] = a === 255 ? painted : Math.round(data[o + c] + ((painted - data[o + c]) * a) / 255);
        }
    }
    return out;
}

/* ── Browser ──────────────────────────────────────────────────────────────── */

function loadImage(src) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Could not load the image to paint'));
        img.src = src;
    });
}

/**
 * The photo with the selected area painted, as a canvas.
 * @param {string|HTMLImageElement} src  the photo
 * @param {(w: number, h: number) => HTMLCanvasElement|null|Promise<HTMLCanvasElement|null>} maskAt
 *   the selection drawn at w × h (opaque = selected)
 * @param {string} hex
 * @param {{ maxSide?: number }} [opts]  scale down for a quick preview
 * @returns {Promise<HTMLCanvasElement|null>}
 */
export async function paintImage(src, maskAt, hex, { maxSide = Infinity } = {}) {
    const img = typeof src === 'string' ? await loadImage(src) : src;
    const k = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * k));
    const h = Math.max(1, Math.round(img.naturalHeight * k));
    const mask = await maskAt(w, h);
    if (!mask) return null;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(mask, 0, 0, w, h);
    const m = ctx.getImageData(0, 0, w, h).data;
    const alpha = new Uint8ClampedArray(w * h);
    for (let i = 0; i < alpha.length; i++) alpha[i] = m[i * 4 + 3];
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const px = ctx.getImageData(0, 0, w, h);
    const painted = paintPixels(px.data, alpha, hex);
    if (!painted) return null;
    px.data.set(painted);
    ctx.putImageData(px, 0, 0);
    return canvas;
}
