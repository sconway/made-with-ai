/**
 * Upscale (the HD button on a result): which model, and what the proxy lets
 * through. Used by /replicate/predictions in server.js; tested in
 * test/unit/upscale.test.mjs.
 */

/**
 * real-esrgan isn't an "official" Replicate model, so it must be pinned to a
 * version: the bare "owner/name" form only works for official models. This is
 * the model's latest_version.id from GET /v1/models/nightmareai/real-esrgan
 * (created 2025-10-27). Use that id: fetching this version returns a
 * different internal "id" (e1f4a208…) that predictions reject as "version
 * does not exist". src/main.js sends the same string.
 */
export const UPSCALE_MODEL =
  'nightmareai/real-esrgan:b3ef194191d13140337468c916c2c5b96dd0cb06dffc032a022a31807f6a5ea8';

/**
 * Largest factor forwarded. The model takes up to 10x; 2x makes a 1024px
 * design 2048px, plenty for a download, and keeps the cost and output small.
 */
export const UPSCALE_MAX_SCALE = 2;

/** Whether a prediction for this model version is an upscale. */
export const isUpscale = (version) => version === UPSCALE_MODEL;

/**
 * The input sent on for an upscale. Only the image comes from the browser;
 * the factor is capped and face enhancement (a second model) stays off.
 * @param {unknown} input the request's `input`
 */
export function upscaleInput(input) {
  const src = input && typeof input === 'object' ? input : {};
  const scale = Number(src.scale);
  return {
    image: src.image,
    scale: Number.isFinite(scale) && scale > 0 ? Math.min(scale, UPSCALE_MAX_SCALE) : UPSCALE_MAX_SCALE,
    face_enhance: false,
  };
}
