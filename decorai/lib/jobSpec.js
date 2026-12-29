/**
 * A native app's request → the run it means: which model, what it's told, and
 * what it costs. The app sends choices ({ kind: 'redesign', styleId, items… });
 * prompts and routing are the web app's own (src/prompts.js), so the same
 * choices give the same picture everywhere.
 *
 * Kinds: redesign, edit, lighting, feng-shui, region, erase, upscale,
 * room-render. What stays on the phone: marking the area on the photo, putting
 * an area edit back into it, trimming to the photo's shape, and paint.
 *
 * Pure. Unit-tested in test/unit/jobSpec.test.mjs.
 */

import {
  ROOM_ITEMS, designPrompts, buildRefinementPrompt, freeRouteAwayFromProplabs, stagingInput, nanoInput,
  getFengShuiNegativePrompt, fengShuiShowable, buildFengShuiGenerationPrompt, roomRenderPrompt, keepFraming,
  trimInstruction, REMOVAL, regionPrompt, regionRemovalPrompt, regionKeepPrompt, regionKeepMarkerPrompt,
} from '../src/prompts.js';
import { findStyle } from '../src/styleCatalog.js';
import { REFERENCE_STYLE, REFERENCE_STYLE_ID } from '../src/referenceStyle.js';
import { resolvePalette, STYLE_PALETTE_ID, CUSTOM_PALETTE_ID, findPreset } from '../src/palettes.js';
import { withRoomKept } from '../src/roomStructure.js';
import { lightingEdit } from '../src/lighting.js';
import { cleanFengShuiReport } from '../src/fengShuiReport.js';
import { UPSCALE_MODEL, upscaleInput } from './upscale.js';
import { parseImageRef } from './photos.js';

export const PROPLABS_MODEL = 'proplabs/virtual-staging:635d607efc6e3a6016ef6d655327cd35f3d792e84b8f110688b04498c6e94cfb';
export const SD35_MODEL = 'stability-ai/stable-diffusion-3.5-large';
export const NANO_BANANA_MODEL = 'google/nano-banana';
export const BRIA_ERASER_MODEL = 'bria/eraser';

/** Longest instruction or refinement taken; the web app's boxes hold far less. */
const MAX_TEXT = 2000;
const ITEM_IDS = new Set(ROOM_ITEMS.map((i) => i.id));
const FURNISHED_OPTIONS = ['keep-existing', 'add-new', 'start-fresh'];

const text = (v, max = MAX_TEXT) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
/** What a vision model (or the app) called the selected thing: it goes into a prompt. */
const targetText = (v) => text(v, 160).replace(/[\r\n"`<>{}]/g, ' ').replace(/\s+/g, ' ').trim();

class BadRequest extends Error {}
const bad = (message) => { throw new BadRequest(message); };

function imageField(body, field, { required = true } = {}) {
  const value = body[field];
  if (value === undefined || value === null || value === '') {
    if (required) bad(`${field} is required`);
    return null;
  }
  const ref = parseImageRef(value);
  if (!ref) bad(`${field} must be "photo:<id>" or "job:<id>"`);
  return ref;
}

/** An instruction the prompt-reading models run on the whole picture. */
function wholeImage({ prompt, premium, keepChanges, route, ...rest }) {
  return {
    prompt,
    sentPrompt: withRoomKept(prompt, keepChanges),
    route,
    ...(premium ? { provider: 'openai', model: 'openai', cost: 'premium' } : { provider: 'replicate', model: NANO_BANANA_MODEL, cost: 'free' }),
    format: 'jpg',
    structureCheck: true,
    ...rest,
  };
}

const KINDS = {
  redesign(body, premium) {
    const roomType = body.roomType;
    if (roomType !== 'empty' && roomType !== 'furnished') bad('roomType must be "empty" or "furnished"');
    const furnishedOption = roomType === 'furnished' ? body.furnishedOption : null;
    if (roomType === 'furnished' && !FURNISHED_OPTIONS.includes(furnishedOption)) bad(`furnishedOption must be one of: ${FURNISHED_OPTIONS.join(', ')}`);
    const photoEmpty = body.photoEmpty === true;

    const ids = body.items ?? [];
    if (!Array.isArray(ids) || ids.some((id) => !ITEM_IDS.has(id))) bad('items must be a list of known item ids');
    const items = new Set(ids);

    let style = null;
    if (body.styleId === REFERENCE_STYLE_ID) style = REFERENCE_STYLE;
    else if (body.styleId) style = findStyle(body.styleId) || bad('Unknown styleId');
    const reference = style === REFERENCE_STYLE ? imageField(body, 'reference') : null;

    const paletteId = body.palette?.id || STYLE_PALETTE_ID;
    if (paletteId !== STYLE_PALETTE_ID && paletteId !== CUSTOM_PALETTE_ID && !findPreset(paletteId)) bad('Unknown palette');
    const palette = resolvePalette(paletteId, body.palette?.colors);

    const refinement = text(body.refinement);
    const styleText = style?.promptText || '';
    const { positivePrompt, negativePrompt } = designPrompts({ roomType, furnishedOption, photoEmpty, items, style: styleText, palette });
    const prompt = refinement ? buildRefinementPrompt(positivePrompt, refinement) : positivePrompt;
    const common = {
      images: { photo: imageField(body, 'photo'), reference },
      negativePrompt,
      sourceType: 'room-design',
      metadata: { style: styleText, roomType, styleName: style?.name || null },
    };

    // The free backup, offered after the staging model fails.
    if (body.backup === true) {
      return { ...common, prompt, sentPrompt: prompt, route: 'backup', provider: 'replicate', model: SD35_MODEL, cost: 'free', format: 'png', structureCheck: false };
    }
    const route = freeRouteAwayFromProplabs({
      styleObj: style,
      itemCount: items.size,
      refinementText: refinement,
      addToFurnished: roomType === 'furnished' && furnishedOption === 'add-new' && !photoEmpty,
      palette: !!palette,
      reference: !!reference,
    });
    if (premium || route) return wholeImage({ ...common, prompt, premium, keepChanges: body.keepChanges, route });
    return { ...common, prompt, sentPrompt: prompt, route: null, provider: 'replicate', model: PROPLABS_MODEL, cost: 'free', format: 'png', structureCheck: false };
  },

  /** Typed: Quick Edit on the photo, or a refine of a version. */
  edit(body, premium) {
    const instruction = text(body.instruction) || bad('instruction is required');
    return wholeImage({
      images: { photo: imageField(body, 'photo') },
      prompt: instruction, premium, keepChanges: body.keepChanges, route: 'quick-edit', sourceType: 'quick-edit', metadata: {},
    });
  },

  lighting(body, premium) {
    const edit = lightingEdit(body.preset, { premium }) || bad('Unknown lighting preset');
    return wholeImage({
      images: { photo: imageField(body, 'photo') },
      prompt: edit.prompt, premium, keepChanges: body.keepChanges, route: 'quick-edit', sourceType: 'quick-edit',
      metadata: { style: edit.label },
    });
  },

  /** Apply all of a report's suggestions. One suggestion on its own is an edit or a region. */
  'feng-shui'(body, premium) {
    const report = cleanFengShuiReport(body.report) || bad('report is required');
    if (!fengShuiShowable(report).length) bad('That report has nothing a picture can show');
    return wholeImage({
      images: { photo: imageField(body, 'photo') },
      prompt: buildFengShuiGenerationPrompt(report), premium, keepChanges: body.keepChanges,
      negativePrompt: getFengShuiNegativePrompt(), route: 'feng-shui', sourceType: 'feng-shui', metadata: { style: 'Feng shui layout' },
    });
  },

  /**
   * Change (or keep) one area. `photo` is the clean picture and `marked` the
   * same with the area in magenta; `target` names the thing when it's known
   * (POST /api/identify-region, or a shop piece). Which picture the model
   * sees depends on the instruction, as on the web (main.js regionModelInput).
   */
  region(body, premium) {
    const instruction = text(body.instruction) || bad('instruction is required');
    if (body.mode !== 'change' && body.mode !== 'keep') bad('mode must be "change" or "keep"');
    const target = targetText(body.target);
    const photo = imageField(body, 'photo');
    let sentPrompt;
    let source = photo;
    if (target && body.mode === 'keep') {
      sentPrompt = regionKeepPrompt(instruction, target);
    } else if (target && REMOVAL.test(trimInstruction(instruction))) {
      sentPrompt = regionRemovalPrompt(instruction, target);
    } else {
      source = imageField(body, 'marked');
      sentPrompt = body.mode === 'keep' ? regionKeepMarkerPrompt(instruction) : regionPrompt(instruction);
    }
    return {
      ...wholeImage({ images: { photo: source }, prompt: instruction, premium, route: 'quick-edit', sourceType: 'quick-edit', metadata: {} }),
      sentPrompt,
      // Put back into the photo on the phone: exact pixels, and nothing else moves.
      format: 'png',
      structureCheck: false,
    };
  },

  /** "Remove this": a mask (white = erase), no words. */
  erase(body) {
    return {
      images: { photo: imageField(body, 'photo'), mask: imageField(body, 'mask') },
      prompt: 'Remove the selected item', sentPrompt: '', route: 'erase', provider: 'replicate', model: BRIA_ERASER_MODEL,
      cost: 'free', format: 'png', sourceType: 'quick-edit', metadata: { style: 'Removed item' }, structureCheck: false,
    };
  },

  upscale(body) {
    return {
      images: { photo: imageField(body, 'photo') },
      prompt: 'Upscale', sentPrompt: '', route: 'upscale', provider: 'replicate', model: UPSCALE_MODEL,
      cost: 'none', format: 'png', sourceType: 'upscale', metadata: {}, structureCheck: false,
    };
  },

  /** A room of the floor plan, from its 3D blockout. Premium only. */
  'room-render'(body) {
    const stylePrompt = text(body.stylePrompt, 400);
    const prompt = roomRenderPrompt({ stylePrompt, roomBrief: text(body.roomBrief), finishes: text(body.finishes, 300) });
    return {
      images: { photo: imageField(body, 'photo') },
      prompt, sentPrompt: keepFraming(prompt), route: 'room3d', provider: 'openai', model: 'openai', cost: 'premium',
      format: 'jpg', sourceType: 'room3d', metadata: { stylePrompt: stylePrompt || null, roomName: text(body.roomName, 80) || null },
      structureCheck: false,
    };
  },
};

/**
 * @param {unknown} body the request
 * @returns {{ ok: true, spec: object }|{ ok: false, error: string }}
 */
export function readJobRequest(body) {
  const b = body && typeof body === 'object' ? body : {};
  if (!Object.hasOwn(KINDS, b.kind)) return { ok: false, error: `kind must be one of: ${Object.keys(KINDS).join(', ')}` };
  try {
    const spec = KINDS[b.kind](b, b.premium === true);
    return { ok: true, spec: { kind: b.kind, negativePrompt: '', ...spec } };
  } catch (err) {
    if (err instanceof BadRequest) return { ok: false, error: err.message };
    throw err;
  }
}

/**
 * The Replicate input for a spec, once its images are read.
 * @param {object} spec
 * @param {{ photo: string, reference?: string, mask?: string }} images data URLs
 */
export function replicateInput(spec, images) {
  switch (spec.model) {
    case PROPLABS_MODEL: return stagingInput('proplabs-staging', { image: images.photo, prompt: spec.sentPrompt });
    case SD35_MODEL: return stagingInput('img2img', { image: images.photo, prompt: spec.sentPrompt, negativePrompt: spec.negativePrompt });
    case NANO_BANANA_MODEL:
      return nanoInput(images.reference ? [images.photo, images.reference] : [images.photo], spec.sentPrompt, { format: spec.format });
    case BRIA_ERASER_MODEL: return { image: images.photo, mask: images.mask };
    case UPSCALE_MODEL: return upscaleInput({ image: images.photo });
    default: throw new Error(`No input for ${spec.model}`);
  }
}
