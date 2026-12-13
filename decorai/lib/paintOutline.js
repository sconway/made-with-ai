// The exact outline of a wall for Paint color (src/paintOutline.js).
//
// The browser marks the tapped wall on the photo and asks the image model to
// repaint it in one flat key color; where that color lands is the wall, with
// the model's clean edges. The prompt is fixed here, not sent by the browser,
// so this endpoint can't be used as a free general-purpose image edit.

/** The key colors the model may be asked for. Green unless the wall is already green. */
export const OUTLINE_KEYS = {
  green: { name: 'chroma-key green', hex: '#00FF00' },
  blue: { name: 'chroma-key blue', hex: '#0047FF' },
};

/** The output sizes gpt-image takes; the browser stretches the photo to one, so the framing can't change. */
export const OUTLINE_SIZES = ['1024x1024', '1536x1024', '1024x1536'];

/** Largest image accepted (a 1536px JPEG is well under this). */
export const OUTLINE_IMAGE_MAX = 4 * 1024 * 1024;

export function paintOutlinePrompt(key) {
  const { name, hex } = OUTLINE_KEYS[key] || OUTLINE_KEYS.green;
  return 'This is a photo of a room. One surface or object in it has been marked with a magenta highlight — '
    + 'a translucent magenta tint with a solid magenta outline. The marker is not part of the room; it only shows '
    + 'which thing is meant. '
    + `Repaint the whole of the highlighted target in bright, saturated ${name} matte paint (${hex}): every part of it, `
    + 'including any parts the highlight does not cover, right up to its real edges — its corners, the ceiling line, '
    + 'trim, door and window frames, and the edges of everything in front of it — with clean, sharp edges. Keep the '
    + 'room\'s real light and shadow on the new paint, as real paint would show them, but no pattern or texture. '
    + 'Do not paint anything in front of the target (furniture, lamps, plants, pictures, frames, switches) or anything '
    + 'next to it (ceiling, floor, trim, beams, other walls, doors, windows), and do not let the color reflect onto them. '
    + 'Change nothing else: keep every other part of the photo, and the same framing, camera angle and composition, '
    + 'exactly as they are. Remove the magenta marker completely.';
}

/**
 * Check a request body: { image: data URL, size, key }.
 * @returns {{ ok: true, image, size, key, mime, buf } | { ok: false, error }}
 */
export function readOutlineRequest(body) {
  const { image, size, key = 'green' } = body || {};
  if (typeof image !== 'string') return { ok: false, error: 'image (a data URL) is required' };
  const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(image);
  if (!m) return { ok: false, error: 'image must be a PNG, JPEG or WebP data URL' };
  if (image.length > OUTLINE_IMAGE_MAX) return { ok: false, error: 'Image too large', status: 413 };
  if (!OUTLINE_SIZES.includes(size)) return { ok: false, error: 'Unsupported size' };
  if (!Object.hasOwn(OUTLINE_KEYS, key)) return { ok: false, error: 'Unsupported key color' };
  return { ok: true, image, size, key, mime: m[1], buf: Buffer.from(m[2], 'base64') };
}
