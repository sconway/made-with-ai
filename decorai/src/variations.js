/**
 * Upscale and "Another take" for the version on screen (COMPETITIVE_PLAN.md,
 * Phase 2 item 12: "expose variations + the existing real-esrgan upscale per
 * result").
 *
 * Another take re-runs what made a version: the same starting image, prompt
 * and route, so it's a sibling of that version rather than an edit of it.
 * (An empty "New version" used to re-apply the latest prompt to the image on
 * screen, which restyled a restyle and drifted further each time.) Each
 * version records what made it in meta.variation; these functions read it.
 *
 * Plain data, unit-tested in test/unit/variations.test.mjs; main.js uses it.
 */

/** Long side, in pixels, from which a version counts as HD already. */
export const HD_MIN_LONG_SIDE = 2000;

/**
 * What to remember about a run so it can be taken again.
 * @param {{ base: { id: string, isOriginal?: boolean }|null, route: string|null, negativePrompt?: string, reference?: string|null }} run
 *   reference: the "Your photo" image the run matched (src/referenceStyle.js), if any
 * @returns {{ baseId: string, baseIsOriginal: boolean, route: string|null, negativePrompt: string, reference?: string }|null}
 *   null when there's no base to start again from
 */
export function variationMeta({ base, route, negativePrompt = '', reference = null }) {
    if (!base?.id) return null;
    return {
        baseId: base.id,
        baseIsOriginal: !!base.isOriginal,
        route: route || null,
        negativePrompt: negativePrompt || '',
        ...(reference ? { reference } : {}),
    };
}

/**
 * The version a take of `entry` starts from, or null if it can't be taken
 * again: the original, a region edit (no meta.variation), or a base that's
 * gone. History ids are new after a session is restored from this device, so
 * a base that was the original photo is found as the original.
 * @param {Array<{ id: string, isOriginal?: boolean }>} history
 * @param {{ isOriginal?: boolean, meta?: { prompt?: string, variation?: object|null } }|null} entry
 */
export function variationBase(history, entry) {
    const v = entry?.meta?.variation;
    if (!entry || entry.isOriginal || !v || !entry.meta?.prompt) return null;
    const list = Array.isArray(history) ? history : [];
    return list.find((h) => h.id === v.baseId)
        || (v.baseIsOriginal ? list.find((h) => h.isOriginal) : null)
        || null;
}

/**
 * Whether the version on screen is HD: upscaled here, or big enough already.
 * @param {{ meta?: { hd?: boolean } }|null} entry
 * @param {{ width?: number, height?: number }} [size] the image's natural size, if loaded
 */
export function isHd(entry, size = {}) {
    if (entry?.meta?.hd) return true;
    return Math.max(size.width || 0, size.height || 0) >= HD_MIN_LONG_SIDE;
}
