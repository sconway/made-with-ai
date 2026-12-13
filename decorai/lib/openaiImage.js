// The OpenAI image model, in one place: premium edits (POST /openai/image-edit)
// and the exact wall for Paint color (POST /api/paint-outline).
//
// gpt-image-2 shuts down on 2027-02-10. On 2.6 the same quality names buy
// different amounts of work: "high" uses the tokens gpt-image-2's "medium"
// did (1,372 for 1536x1024), and "max" the tokens its "high" did (5,488).
// Compared on the sample rooms (2026-12-12) for Paint's walls: 2.6 at high
// took 25-28 s and $0.055 a photo, against 65-74 s and about $0.18, and kept
// door frames and ceiling trim out of the wall where the other two didn't.
// Premium edits (a restyle, an empty room furnished, a sofa changed), 2.6 at
// high against gpt-image-2 at high: as detailed or better, 26-34 s against
// 74-78 s, $0.05 against $0.17.

export const DEFAULT_OPENAI_IMAGE_MODEL = 'gpt-image-2.6-sunburst';

/** OPENAI_IMAGE_MODEL when it names a gpt-image model, else the default. */
export function openaiImageModel(env = process.env, warn = console.warn) {
  const wanted = (env.OPENAI_IMAGE_MODEL || '').trim();
  if (!wanted) return DEFAULT_OPENAI_IMAGE_MODEL;
  if (/^gpt-image-[a-z0-9.-]+$/.test(wanted)) return wanted;
  warn(`[openai] OPENAI_IMAGE_MODEL=${wanted} is not a gpt-image model; using ${DEFAULT_OPENAI_IMAGE_MODEL}.`);
  return DEFAULT_OPENAI_IMAGE_MODEL;
}

/** PAINT_OUTLINE_QUALITY when the model takes it, else high. xhigh and max came after gpt-image-2. */
export function paintOutlineQuality(env = process.env, model = openaiImageModel(env)) {
  const allowed = ['low', 'medium', 'high', ...(/^gpt-image-2(-\d|$)/.test(model) ? [] : ['xhigh', 'max'])];
  return allowed.includes(env.PAINT_OUTLINE_QUALITY) ? env.PAINT_OUTLINE_QUALITY : 'high';
}

/**
 * An output size the model takes (both sides multiples of 16, no longer than
 * 3:1) and no bigger than the app asks for (src/editSize.js): pixels are what
 * a run costs, so a request can't ask for 4K. 'auto' when none was sent.
 * @returns {string|null} null when it isn't one
 */
export function readEditSize(size) {
  if (size === undefined || size === null || size === '' || size === 'auto') return 'auto';
  const m = /^(\d{3,4})x(\d{3,4})$/.exec(String(size));
  if (!m) return null;
  const w = Number(m[1]), h = Number(m[2]);
  if (w % 16 || h % 16 || Math.max(w / h, h / w) > 3) return null;
  return w * h >= 655_360 && w * h <= 1536 * 1024 ? `${w}x${h}` : null;
}
