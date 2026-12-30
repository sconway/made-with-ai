/**
 * What the image models are told, and which free model a run goes to.
 *
 * One copy for every client: the web app builds its prompts here in the
 * browser, and the server builds them here for the native apps
 * (lib/jobs.js), which send what the person chose rather than a prompt. So a
 * wording change reaches the web, iOS and Android together.
 *
 * Pure: no DOM, no network. Unit-tested in test/unit/prompts.test.mjs.
 */

import { FURNISH_EMPTY_ROOM_PROMPT, mapPromptToProplabsStyle, proplabsCanExpressStyle } from './styleCatalog.js';
import { paletteClause } from './palettes.js';

// Room items that can be added to empty rooms
export const ROOM_ITEMS = [
    { id: 'sofa', name: 'Sofa', icon: 'sofa', category: 'furniture' },
    { id: 'coffee-table', name: 'Coffee Table', icon: 'table', category: 'furniture' },
    { id: 'dining-table', name: 'Dining Table', icon: 'table', category: 'furniture' },
    { id: 'chairs', name: 'Chairs', icon: 'chairs', category: 'furniture' },
    { id: 'bed', name: 'Bed', icon: 'bed', category: 'furniture' },
    { id: 'desk', name: 'Desk', icon: 'monitor', category: 'furniture' },
    { id: 'bookshelf', name: 'Bookshelf', icon: 'book-open', category: 'furniture' },
    { id: 'tv', name: 'TV', icon: 'tv', category: 'electronics' },
    { id: 'lamp', name: 'Lamp', icon: 'zap', category: 'lighting' },
    { id: 'floor-lamp', name: 'Floor Lamp', icon: 'zap', category: 'lighting' },
    { id: 'rug', name: 'Rug', icon: 'rug', category: 'decor' },
    { id: 'curtains', name: 'Curtains', icon: 'maximize-2', category: 'decor' },
    { id: 'art', name: 'Art', icon: 'image', category: 'decor' },
    { id: 'mirror', name: 'Mirror', icon: 'eye', category: 'decor' },
    { id: 'plants', name: 'Plants', icon: 'plants', category: 'decor' },
    { id: 'pillows', name: 'Pillows', icon: 'pillows', category: 'decor' },
    { id: 'throw-blanket', name: 'Throw Blanket', icon: 'square', category: 'decor' },
    { id: 'vase', name: 'Vase', icon: 'droplet', category: 'decor' },
    { id: 'candles', name: 'Candles', icon: 'zap', category: 'decor' },
    { id: 'clock', name: 'Clock', icon: 'clock', category: 'decor' }
];

/**
 * The prompts for a redesign, from what was chosen on the configure screen.
 * @param {object} choice
 * @param {'empty'|'furnished'} choice.roomType
 * @param {'keep-existing'|'add-new'|'start-fresh'|null} [choice.furnishedOption]
 * @param {boolean} [choice.photoEmpty]  the photo itself looks empty
 * @param {Set<string>} [choice.items]   ROOM_ITEMS ids
 * @param {string} [choice.style]        the style's promptText
 * @param {object|null} [choice.palette] from resolvePalette (palettes.js)
 */
export function designPrompts({ roomType, furnishedOption = null, photoEmpty = false, items = new Set(), style = '', palette = null }) {
    const result = {
        positivePrompt: '',
        negativePrompt: '',
        // Always true now that every combination has a prompt (items are
        // optional). Kept because callers still branch on it.
        shouldGenerate: true
    };

    // Simplified architectural preservation constants
    const ARCHITECTURAL_PRESERVATION_PREFIX = "DO NOT change walls, floor, ceiling, windows, or doors. Only add furniture.";
    const ARCHITECTURAL_PRESERVATION_SUFFIX = "Same style as the original room.";

    // When the user hasn't picked a style, force the model to preserve the room's existing style/materials/colors.
    // When they have picked one, append it as an explicit "Style: ..." instruction.
    const hasStyle = !!(style && String(style).trim());
    // A chosen palette (src/palettes.js) follows the style: colors for the
    // furniture, fabrics and decor, never the walls.
    const styleClause = (hasStyle
        ? ` Style: ${style}.`
        : ' Preserve the existing style, materials, colors, and finishes of the room exactly as they appear in the original image. Do not restyle.')
        + paletteClause(palette);
    const styleNegatives = hasStyle || palette
        ? ''
        : ', restyled, different style, changed style, different materials, different colors, different finishes, repainted, redecorated';

    // Simplified base negative prompt - focused on architectural preservation
    const baseNegativePrompt = "blurry, distorted, out of frame, unrealistic shadows, text, watermark, signature, low quality, pixelated, artifacts, change walls, change windows, change floor, change ceiling, change doors, architectural changes, structural modifications, zoomed in, cropped, close-up, tighter framing, recomposed, cut off, parts of room missing, narrower field of view, different camera distance" + styleNegatives;

    // If the image looks empty but the user picked "furnished", we usually treat it like an empty room
    // (pick items, etc.) — except for "keep existing items", which has its own prompt and no item grid.
    const shouldTreatAsEmpty =
        photoEmpty && roomType === 'furnished' && furnishedOption !== 'keep-existing';

    // Special case: "start fresh" should always generate, even with no items
    if (roomType === 'furnished' && furnishedOption === 'start-fresh') {
        if (items.size === 0) {
            result.positivePrompt = `Given this image of a furnished room, remove all furniture, leaving an empty room. DO NOT change walls, floor, ceiling, windows, or doors.${styleClause}`;
            result.negativePrompt = `${baseNegativePrompt}, furniture, decor, items, objects`;
        } else {
            // Get selected and unselected items
            const selectedItems = ROOM_ITEMS.filter(item => items.has(item.id));
            const unselectedItems = ROOM_ITEMS.filter(item => !items.has(item.id));

            // Build positive prompt with selected items
            const selectedItemNames = selectedItems.map(item => item.name.toLowerCase()).join(', ');
            result.positivePrompt = `DO NOT change walls, floor, ceiling, windows, or doors. Remove all existing furniture, then add ONLY: ${selectedItemNames}. ${ARCHITECTURAL_PRESERVATION_SUFFIX}${styleClause}`;

            // Build negative prompt with unselected items
            const unselectedItemNames = unselectedItems.map(item => item.name.toLowerCase()).join(', ');
            result.negativePrompt = `${baseNegativePrompt}, ${unselectedItemNames}, existing furniture, other furniture`;
        }
    } else if (roomType === 'empty' || shouldTreatAsEmpty) {
        // Empty room: add ONLY selected items, room stays identical (no other changes)
        if (items.size === 0) {
            // Nothing picked: furnish it as a designer would. Items are
            // optional (the picker says so) — refusing here left Generate
            // doing nothing on a first visit until the visitor found the grid.
            // NOTE: no room-kind words (bedroom, office, …) in this text;
            // mapPromptToProplabsRoom reads the prompt for them.
            result.positivePrompt = `${FURNISH_EMPTY_ROOM_PROMPT}${styleClause}`;
            result.negativePrompt = `${baseNegativePrompt}, modified walls, modified floor, modified ceiling, modified windows, modified doors, changed perspective, architectural change, structural change, different room, empty room without furniture`;
        } else {
            const selectedItems = ROOM_ITEMS.filter(item => items.has(item.id));
            // Use prompt-friendly names so the model clearly generates the object (e.g. "television" not just "tv")
            const promptItemNames = selectedItems.map(item => {
                const name = item.name.toLowerCase();
                if (name === 'tv') return 'television';
                if (name === 'art') return 'wall art';
                if (name === 'chairs') return 'chair';
                return name;
            }).join(', ');
            const selectedItemNames = selectedItems.map(item => item.name.toLowerCase()).join(', ');
            const allOtherItems = ROOM_ITEMS.filter(item => !items.has(item.id));
            const allOtherItemNames = allOtherItems.map(item => item.name.toLowerCase()).join(', ');

            // Edit-style instruction: lead with the action, then explicit preservation. Works better with gpt-image-1.
            result.positivePrompt = `Edit the image: add ${promptItemNames} to the room, placed naturally on the floor. Do not change anything else. Keep every wall, the floor, the ceiling, the windows, the doors, the lighting, the wall colors, the floor color, the materials, and the camera perspective exactly as they appear in the original image. The only difference between the input and output should be the newly added ${promptItemNames}.${styleClause}`;

            // Strong negative: no room/lighting changes, no other furniture or decor
            result.negativePrompt = `${baseNegativePrompt}, modified walls, modified floor, modified ceiling, modified windows, modified doors, changed lighting, different lighting, altered lighting, brighter, darker, shadow change, different shadows, changed perspective, changed colors, different materials, architectural change, structural change, ${allOtherItemNames}, other furniture, decor, plants, art, rugs, curtains, accessories, extra objects, style change, different room, empty room without furniture`;
        }
    } else {
        // Furnished room logic (and room is actually furnished)
        if (furnishedOption === 'keep-existing') {
            result.positivePrompt = `Given this image of a furnished room, rearrange the furniture to a different layout. Do not change anything about the structural parts of the room like the walls, floors, ceiling, windows, etc. ${ARCHITECTURAL_PRESERVATION_SUFFIX}${styleClause}`;
            result.negativePrompt = baseNegativePrompt;
        } else if (furnishedOption === 'add-new') {
            if (items.size === 0) {
                // Nothing picked for "add to it": let the model choose what
                // the room is missing, rather than refusing to run.
                result.positivePrompt = `Given this image of a furnished room, keep the existing furniture and add a few complementary pieces of furniture and decor that suit the room and fit the available space. Do not change anything about the structural parts of the room like the walls, floors, ceiling, windows, etc. ${ARCHITECTURAL_PRESERVATION_SUFFIX}${styleClause}`;
                result.negativePrompt = baseNegativePrompt;
            } else {
                // Get selected items to add
                const selectedItems = ROOM_ITEMS.filter(item => items.has(item.id));
                const selectedItemNames = selectedItems.map(item => item.name.toLowerCase()).join(', ');

                result.positivePrompt = `Given this image of a furnished room, add ONLY the following items: ${selectedItemNames}. Do not change anything about the structural parts of the room like the walls, floors, ceiling, windows, etc. ${ARCHITECTURAL_PRESERVATION_SUFFIX}${styleClause}`;
                result.negativePrompt = baseNegativePrompt;
            }
        } else if (furnishedOption === 'start-fresh') {
            if (items.size === 0) {
                result.positivePrompt = `Given this image of a furnished room, remove all furniture before adding ONLY the following items: (empty room). Do not change anything about the structural parts of the room like the walls, floors, ceiling, windows, etc. ${ARCHITECTURAL_PRESERVATION_SUFFIX}${styleClause}`;
                result.negativePrompt = `${baseNegativePrompt}, furniture, decor, items, objects`;
            } else {
                // Get selected items to add
                const selectedItems = ROOM_ITEMS.filter(item => items.has(item.id));
                const selectedItemNames = selectedItems.map(item => item.name.toLowerCase()).join(', ');

                result.positivePrompt = `Given this image of a furnished room, remove all furniture before adding ONLY the following items: ${selectedItemNames}. Do not change anything about the structural parts of the room like the walls, floors, ceiling, windows, etc. ${ARCHITECTURAL_PRESERVATION_SUFFIX}${styleClause}`;
                result.negativePrompt = `${baseNegativePrompt}, furniture, decor, items, objects`;
            }
        }
    }

    return result;
}

/** The configure screen's own words, then what was typed under it. */
export function buildRefinementPrompt(basePrompt, refinementText) {
    const base = (basePrompt || '').trim();
    const refinement = (refinementText || '').trim();
    if (!refinement) return base;
    if (!base) return refinement;
    return `${base} Apply these refinements: ${refinement}`;
}

// ── Which free model ───────────────────────────────────────────────────────

// Map free-form prompt text to proplabs/virtual-staging's `room` enum.
// Order matters — check the most specific names first (e.g. "dining room"
// before "room") so "dining room" doesn't get swallowed by a generic match.
export function mapPromptToProplabsRoom(prompt) {
    const text = (prompt || '').toLowerCase();
    if (/\bdining\b/.test(text)) return 'Dining Room';
    if (/\bbedroom\b|\bbed room\b/.test(text)) return 'Bedroom';
    if (/\bkitchen\b/.test(text)) return 'Kitchen';
    if (/\bbathroom\b|\bbath room\b/.test(text)) return 'Bathroom';
    if (/\boffice\b|\bstudy\b|\bworkspace\b/.test(text)) return 'Office';
    if (/\bbalcony\b/.test(text)) return 'Balcony';
    if (/\bgarden\b|\bbackyard\b|\bpatio\b/.test(text)) return 'Garden';
    if (/\bpool\b/.test(text)) return 'Swimming Pool';
    return 'Living Room';
}

/**
 * Decide whether a free (non-premium) run can use proplabs/virtual-staging.
 *
 * proplabs has no free-form prompt — its schema is a `room` enum and a
 * `furniture_style` enum (see the inputData branch in
 * generateImageWithControlNet). Everything else the user told us is dropped on
 * the floor: selected items have no field at all, refinement text has nowhere
 * to go, a color palette has no field either, and most styles have no
 * faithful enum value.
 *
 * Returns the reason to route elsewhere, or null to keep proplabs.
 */
export function freeRouteAwayFromProplabs({ styleObj, itemCount, refinementText, addToFurnished = false, palette = false, reference = false }) {
    if (refinementText) return 'refinement';
    // A second image to read: only the instruction models take one.
    if (reference) return 'reference';
    if (itemCount > 0) return 'items';
    if (palette) return 'palette';
    // "Add to it" on a furnished room is an instruction (keep what's there,
    // add a little). The staging model can't be told that — it would restage.
    if (addToFurnished) return 'add-to-furnished';
    if (!proplabsCanExpressStyle(styleObj)) return 'style';
    return null;
}

// ── What each free model takes ─────────────────────────────────────────────

/**
 * The input for a staging model: 'proplabs-staging', or 'img2img' for the
 * free backup (Stable Diffusion 3.5).
 *
 * proplabs/virtual-staging has no free-form prompt: it takes a room enum and
 * a furniture-style enum, matched here from the prompt's words, with the
 * model's own "Default (AI decides)" when nothing matches.
 */
export function stagingInput(type, { image, prompt, negativePrompt = '', random = Math.random }) {
    if (type === 'proplabs-staging') {
        return {
            image,
            room: mapPromptToProplabsRoom(prompt),
            furniture_style: mapPromptToProplabsStyle(prompt),
        };
    }
    const input = { image, prompt };
    if (negativePrompt && negativePrompt.trim()) input.negative_prompt = negativePrompt;
    if (type === 'img2img') {
        // stability-ai/stable-diffusion-3.5-large takes `cfg` and
        // `prompt_strength`, not the SDXL-style names. Anything else is
        // rejected with 422 "additional property not allowed".
        const isStartFresh = ['completely empty space', 'Remove all furniture', 'empty room', 'COMPLETELY EMPTY ROOM',
            'REMOVE ALL EXISTING FURNITURE', 'EMPTY ROOM ONLY'].some((words) => prompt.includes(words));
        input.cfg = 5;
        input.prompt_strength = isStartFresh ? 0.95 : 0.75;
        input.output_format = 'png';
        input.seed = Math.floor(random() * 1000000);
    }
    return input;
}

/**
 * The input for Nano Banana. The aspect ratio is the photo's shape, rounded
 * to the model's nearest fixed one (its default, stated so it stays): a
 * whole-image result is trimmed to the photo (resultFrame.js), and an area
 * edit is sent in one of its shapes already (nanoShape.js).
 * @param {string[]} images the room, then the reference if there is one
 */
export const nanoInput = (images, prompt, { format = 'png' } = {}) => ({
    prompt,
    image_input: images,
    aspect_ratio: 'match_input_image',
    output_format: format,
});

// ── Feng shui, applied as one picture ──────────────────────────────────────

export function getFengShuiNegativePrompt() {
    return 'blurry, distorted, out of frame, unrealistic shadows, text, watermark, signature, low quality, pixelated, artifacts, change walls, change windows, change floor, change ceiling, change doors, architectural changes, structural modifications, zoomed in, cropped, close-up, tighter framing, recomposed, cut off, parts of room missing, narrower field of view, different camera distance';
}

/** Apply all: the suggestions a picture can show, most important first. */
export function fengShuiShowable(result) {
    const priorityOrder = { high: 0, medium: 1, low: 2 };
    return (result?.suggestions || [])
        .filter((s) => s.change !== 'advice' && (s.instruction || s.why))
        .slice()
        .sort((a, b) => (priorityOrder[a.priority] ?? 2) - (priorityOrder[b.priority] ?? 2));
}

export function buildFengShuiGenerationPrompt(result) {
    const suggestions = fengShuiShowable(result)
        .slice(0, 5)
        .map((s) => (s.instruction ? `${s.instruction}.` : s.why))
        .filter(Boolean);

    if (suggestions.length > 0) return suggestions.join(' ');
    return result?.summary || 'Improve overall feng shui balance and energy flow in the room.';
}

// ── A room rendered from the floor plan ────────────────────────────────────

/**
 * Turn the 3D blockout of a room (room3d/scene.js) into a photograph.
 * `finishes` is what was picked for its floor and walls (finishBrief in room3d/finishes.js), if anything was.
 */
export function roomRenderPrompt({ stylePrompt = '', roomBrief = '', finishes = '' } = {}) {
    return [
        `This image is a plain 3D blockout of one room in a home, seen at eye level: ${finishes ? 'a floor, walls and a ceiling' : 'a wood-colored floor, blank walls and ceiling'}, openings for doors and windows, and colored boxes that mark where furniture goes.`,
        'Turn it into a photorealistic interior photograph of the same room from the same camera position, with the same wide-angle lens and framing.',
        'Keep everything that is in the blockout in the frame: do not crop, zoom in or move the camera closer.',
        roomBrief ? `The room: ${roomBrief}` : '',
        "Keep the room's shape, every wall, door and window opening, and the position, footprint and orientation of every furniture block — replace each colored box with a realistic, well-designed piece of the matching type standing in that exact spot.",
        'Bright panes set in a wall, with wall below them, are windows with natural daylight. A brown panel with a dark knob is a closed solid door: give it a finish that suits the style, and no glass.',
        'Whatever reaches the floor is a door or a doorway, never a window, unless the room is described as having a floor to ceiling window there. Doorways can show glimpses of the neighboring rooms; keep them consistent with the same home but quieter than the main room.',
        `Style: ${stylePrompt || 'tasteful contemporary interior'}.`,
        finishes ? `The owner has chosen finishes for this room: ${finishes}. Use exactly these, as they are in the blockout, even where the style suggests something else.` : '',
        'Realistic materials and textures, soft natural daylight, subtle shadows. Architectural interior photography, high detail, no people, no text or labels.'
    ].filter(Boolean).join(' ');
}

/** Keeps a blockout render's camera: it has no walls of its own to be told about. */
export const keepFraming = (prompt) => `${prompt} Keep the exact same camera framing, field of view, zoom level, and composition as the input image — do not crop, zoom in, or recompose. The output must show the entire original scene with no parts of the room cut off.`;

// ── Region edits ───────────────────────────────────────────────────────────

export const trimInstruction = (text) => String(text || '').trim().replace(/[.!\s]+$/, '');

export const REMOVAL = /\b(remove|delete|erase|get rid of|take (?:out|away)|clear (?:out|away))\b/i;

// What "this" can be called in an instruction about the painted area.
const DEIXIS = String.raw`(?:this|these|that|those|it|them|the (?:selected|marked|highlighted|painted) (?:area|item|thing|part)s?)`;

// The instruction is about the REST of the photo, and the painted thing is
// what to protect: "keep this and remove everything else", "restyle
// everything except this", "don't touch it, paint the walls". These used to
// be read as removing (or changing) the painted thing — "remove" was the only
// word that mattered.
const INVERSE = new RegExp([
    String.raw`\b(?:everything|anything|all)\s+(?:else|but|except|apart|other)\b`,
    String.raw`\b(?:the\s+)?rest of (?:the )?(?:room|photo|picture|image|space)\b`,
    String.raw`\b(?:change|edit|remove|clear|empty|restyle|redo|paint)\s+the rest\b`,
    String.raw`\b(?:except|but not|other than|apart from|besides|aside from|excluding|save for)\s+(?:for\s+)?${DEIXIS}`,
    // "keep this" as its own clause — not "keep it green", which changes it.
    String.raw`\b(?:keep|leave|preserve|protect|save|retain)\s+(?:only\s+|just\s+)?${DEIXIS}(?=\s*(?:$|[,.;]|and\b|but\b|as (?:it )?is\b|the same\s*(?:$|[,.;]|and\b)|unchanged\b|untouched\b|intact\b|alone\b|exactly\b|where\b|in place\b))`,
    String.raw`\b(?:only|just)\s+keep\b`,
    String.raw`\b(?:don'?t|do not|never|without)\s+(?:change|changing|touch|touching|edit|editing|alter|altering|move|moving|remove|removing)\s+${DEIXIS}`,
    String.raw`\b(?:around|surrounding)\s+${DEIXIS}`,
].join('|'), 'i');

// Nothing but "remove this": the eraser does that better than any
// instruction model. "Remove this and add a lamp" is not one.
const PURE_REMOVAL = new RegExp(String.raw`^(?:please\s+)?(?:(?:remove|delete|erase|get rid of|take (?:out|away)|clear (?:out|away))(?:\s+${DEIXIS})?|(?:take|get|clear)\s+${DEIXIS}\s+(?:out|away))(?:\s+(?:from|out of) (?:the )?(?:room|photo|picture|image))?$`, 'i');

/**
 * What a "Change it…" instruction wants done with the painted area:
 * 'keep'  — protect it, apply the instruction to everything else;
 * 'erase' — just remove it (the eraser model);
 * 'change' — apply the instruction to it.
 */
export function regionInstructionKind(text) {
    const ask = trimInstruction(text);
    if (INVERSE.test(ask)) return 'keep';
    if (PURE_REMOVAL.test(ask)) return 'erase';
    return 'change';
}

/**
 * What to do with the target, spelled out. "remove this" on its own failed on
 * the real model even with the target highlighted: "this" still had to be
 * linked to the highlight, and nothing said a removal means the legs and
 * shadow too, or what goes in the gap.
 */
function regionIntent(instruction, target) {
    const ask = trimInstruction(instruction);
    const deixis = `Words like "this", "these", "it" or "here" refer to ${target}.`;
    if (REMOVAL.test(ask)) {
        return `Instruction: ${ask}. ${deixis} Remove ${target} entirely — every part of it, `
            + 'including legs, base, cords and the shadow it casts — and fill the space naturally '
            + 'with whatever would be behind it (floor, rug, wall or furniture).';
    }
    return `Instruction: ${ask}. ${deixis} Apply it to the whole of ${target}, including any parts `
        + 'the highlight does not cover. If the instruction adds something, place it in the highlighted area.';
}

const REGION_FRAME = 'Do not change anything else. Keep the same framing, camera angle and composition, '
    + 'and keep the lighting and perspective consistent with the rest of the room.';

/**
 * Wrap an instruction for a model editing the marked photo (every tier).
 * The instruction alone ("remove this") points at nothing the model can see,
 * and the marker itself must not survive into the result.
 */
export function regionPrompt(instruction) {
    return 'This is a photo of a room. One object or area has been marked on it with a magenta '
        + 'highlight — a translucent magenta tint with a solid magenta outline. That marker is not '
        + 'part of the room; it was drawn on top of the photo to show which thing the instruction is about. '
        + `${regionIntent(instruction, 'the highlighted target')} ${REGION_FRAME} `
        + 'Remove the marker completely: the result must contain no magenta tint or outline anywhere, '
        + 'and the target must show its real colors wherever it is not being changed.';
}

/**
 * A removal on the CLEAN photo, with the target named by identifyRegionTarget.
 * Keeps the user's words so anything else they asked for still happens.
 */
export function regionRemovalPrompt(instruction, target) {
    const ask = trimInstruction(instruction);
    return `Remove ${target} from this photo of a room. `
        + `The user's instruction was: "${ask}". Words like "this", "these", "it" or "here" refer to ${target}. `
        + `Remove every part of ${target}, including legs, base, cords and the shadow it casts, `
        + 'and fill the space naturally with whatever would be behind it (floor, rug, wall or furniture). '
        + REGION_FRAME;
}

/**
 * The part of a "keep this, change the rest" prompt that's the same with or
 * without a name for the target. "Remove everything else" has to be told
 * what "everything" means, or the walls and floor go too.
 */
function regionKeepBody(ask, target) {
    return `Keep ${target} exactly as it is: the same position, size, shape, colors and texture. `
        + `Apply this instruction to the rest of the photo only: "${ask}". `
        + `Words like "this", "these", "it" or "here" refer to ${target}, so "everything else" and "the rest" mean everything except ${target}. `
        + (REMOVAL.test(ask)
            ? 'Removing everything else means taking out every other object: all furniture, storage units, '
                + 'lamps, rugs, tables, plants, wall art, mirrors, TVs and other electronics, and decor. Keep only '
                + 'the building itself — walls, floor, ceiling, windows, doors and built-in cabinetry. Fill the space '
                + 'they leave naturally, so it looks like an empty room. '
            : '')
        + 'Keep the same framing, camera angle and composition, and keep the lighting and perspective consistent.';
}

/** "Keep this, change the rest" on the clean photo, with the target named. */
export function regionKeepPrompt(instruction, target) {
    return `This is a photo of a room. ${regionKeepBody(trimInstruction(instruction), target)}`;
}

/** The same, when the target couldn't be named: it's marked on the photo instead. */
export function regionKeepMarkerPrompt(instruction) {
    return 'This is a photo of a room. One object or area has been marked on it with a magenta '
        + 'highlight — a translucent magenta tint with a solid magenta outline. That marker is not part '
        + 'of the room; it shows what to keep. '
        + `${regionKeepBody(trimInstruction(instruction), 'the highlighted target')} `
        + 'Remove the marker completely: the result must contain no magenta tint or outline anywhere.';
}
