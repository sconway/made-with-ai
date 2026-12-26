/**
 * Rearrange (src/rearrange.js): furniture moved and turned on the photo.
 * Three calls to the premium image model (lib/openaiImage.js):
 *
 *   clear  the room without the pieces being moved, asked for in the
 *          background while the user is still arranging. No token, but only
 *          for someone who could pay for the Apply (server.js), and bounded.
 *   whole  a piece on its own, with what the photo cuts off or hides filled
 *          in, for its 3D copy (lib/pieceModel.js). When someone rotates it.
 *   apply  the pieces drawn at their new places in the cleared room. One
 *          premium token, two takes to choose from.
 *
 * The browser sends pictures and a few facts about each piece; the words the
 * model gets are written here. What comes back is only used where the pieces
 * were and are: the browser keeps the photo's own pixels everywhere else.
 *
 * Tried on two real rooms (2026-12-23), 20 pictures: the right piece in the
 * right place every time, where three other models managed 3 to 6 of 12.
 *
 * Unit-tested in test/unit/rearrange.test.mjs.
 */

import { decodeImage } from './editImages.js';
import { readEditSize } from './openaiImage.js';

export const REARRANGE_TAKES = 2;
/** The same as MAX_MOVES in src/arrangeMask.js. */
export const REARRANGE_MAX_PIECES = 3;
/** Longest data URL taken for one picture; the browser's are well under 1 MB. */
const MAX_IMAGE_CHARS = 6 * 1024 * 1024;

const LABELS = new Set(['sofa', 'chair', 'table', 'bed', 'lamp', 'plant', 'cabinet', 'ottoman', 'stool', 'bench']);
/** The guide's rectangle for each piece, in order (src/rearrange.js draws them). */
const COLORS = ['blue', 'red', 'yellow'];

/** 'on' for everyone, 'preview' for browsers that opened ?rearrange=1 (the default), 'off'. */
export function rearrangeMode(env = process.env) {
    const v = (env.REARRANGE || '').trim().toLowerCase();
    return v === 'on' || v === 'off' ? v : 'preview';
}

function readImage(value, name) {
    if (typeof value !== 'string' || !/^data:image\/(png|jpe?g|webp);base64,/.test(value) || value.length > MAX_IMAGE_CHARS) return null;
    return decodeImage(value, name);
}

function readPieces(list) {
    if (!Array.isArray(list) || !list.length || list.length > REARRANGE_MAX_PIECES) return null;
    const pieces = list.map((p) => (p && LABELS.has(p.label)
        ? { label: p.label, loaded: p.loaded === true, cut: p.cut === true, turned: p.turned === true, close: p.close, whole: p.whole }
        : null));
    return pieces.every(Boolean) ? pieces : null;
}

const ORDINAL = ['first', 'second', 'third'];

/** "sofa with everything on it"; two chairs are "first chair" and "second chair". */
export function pieceNames(pieces) {
    return pieces.map((p, i) => {
        const same = pieces.filter((q) => q.label === p.label);
        const nth = same.length > 1 ? `${ORDINAL[pieces.slice(0, i).filter((q) => q.label === p.label).length]} ` : '';
        return `${nth}${p.label}${p.loaded ? ' with everything on it' : ''}`;
    });
}

const listOf = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/** @returns {{ ok: true, images: object[], size: string, prompt: string } | { ok: false, error: string }} */
export function readClearRequest(body) {
    const size = readEditSize(body?.size);
    if (!size || size === 'auto') return { ok: false, error: 'Unsupported size' };
    const pieces = readPieces(body?.pieces);
    if (!pieces) return { ok: false, error: 'pieces are required' };
    const images = [readImage(body.photo, 'room'), readImage(body.marked, 'marked')];
    if (!images.every(Boolean)) return { ok: false, error: 'photo and marked must be image data URLs' };
    return { ok: true, images, size, prompt: clearPrompt(pieces) };
}

export function clearPrompt(pieces) {
    const names = listOf(pieceNames(pieces).map((n) => `the ${n}`));
    return `Image 1 is a photo of a room. Image 2 is the same photo with the furniture to remove tinted red. `
        + `Edit image 1: remove ${names}, meaning everything tinted red, together with its shadow. `
        + `Show the empty space that is really there: continue the floor, rug, walls and skirting boards behind it naturally, and complete any object it was partly hiding. `
        + `Do not add any new furniture or objects. `
        + `Keep everything that is not tinted red exactly as it is in image 1: same position, framing, camera angle, colors and light. No red tint in the result.`;
}

/** @returns {{ ok: true, images: object[], size: string, prompt: string } | { ok: false, error: string }} */
export function readApplyRequest(body) {
    const size = readEditSize(body?.size);
    if (!size || size === 'auto') return { ok: false, error: 'Unsupported size' };
    const pieces = readPieces(body?.pieces);
    if (!pieces) return { ok: false, error: 'pieces are required' };
    const images = [
        readImage(body.room, 'room'),
        ...pieces.flatMap((p, i) => [readImage(p.close, `piece-${i + 1}`), ...(p.turned ? [readImage(p.whole, `piece-${i + 1}-whole`)] : [])]),
        readImage(body.guide, 'guide'),
    ];
    if (!images.every(Boolean)) return { ok: false, error: 'room, guide and each piece must be image data URLs' };
    return { ok: true, images, size, prompt: applyPrompt(pieces) };
}

/** @returns {{ ok: true, images: object[], size: string, prompt: string } | { ok: false, error: string }} */
export function readWholeRequest(body) {
    const [piece] = readPieces([body?.piece]) || [];
    if (!piece) return { ok: false, error: 'piece is required' };
    const images = [readImage(body.close, 'close'), readImage(body.cutout, 'cutout')];
    if (!images.every(Boolean)) return { ok: false, error: 'close and cutout must be image data URLs' };
    return { ok: true, images, size: '1024x1024', prompt: wholePrompt(piece) };
}

export function wholePrompt(piece) {
    const [name] = pieceNames([piece]);
    const why = piece.cut ? 'It is cut off by the edge of the photo.' : 'Part of it may be hidden behind other things in the photo.';
    return `Image 1 is a close-up from a photo of a room. Image 2 is the ${name} cut out of it. ${why} `
        + `Show this very same ${name}, complete and undamaged, on a plain white background, seen from exactly the same camera angle and facing the same way as in image 1. `
        + `Complete the missing parts to match what is visible: same shape, proportions, fabric, color and base. Do not add feet or legs that the photo does not show signs of. `
        + `The whole piece is in view and centered, with white space all around. Even, soft light, no shadow on the ground, nothing else in the picture.`;
}

export function applyPrompt(pieces) {
    const names = pieceNames(pieces);
    const many = pieces.length > 1;
    // Images: the room, each piece's close-up (then the whole of it, if it's turned), the guide.
    let next = 2;
    const at = pieces.map((p) => ({ close: next++, whole: p.turned ? next++ : null }));
    const guide = next;
    const flat = pieces.some((p) => !p.turned), turned = pieces.some((p) => p.turned);
    const steps = pieces.map((p, i) => {
        if (p.turned) {
            return `add the ${names[i]} exactly where the rough 3D model of it stands in image ${guide}, at the same size and turned to exactly the same angle, so that its outline matches the 3D model's. `
                + `If the 3D model shows its back or side, show its back or side. Take its real fabric, color, base and details from images ${at[i].close} and ${at[i].whole}, not from the 3D model.`;
        }
        const cut = p.cut ? ' In its close-up it is cut off by the edge of the photo: where more of it is in view now, complete it to match.' : '';
        return `add the ${names[i]} from image ${at[i].close} so that it fills the ${COLORS[i]} rectangle, standing on the floor. It keeps the way it faces in its close-up.${cut}`;
    });
    const shows = names.map((n, i) => `Image ${at[i].close} is a close-up, from the same room, of the ${n}.${at[i].whole ? ` Image ${at[i].whole} shows the same ${n} complete.` : ''}`).join(' ');
    const marks = [
        flat ? 'colored rectangles marking where pieces go, with a faint preview at the right size' : '',
        turned ? `rough 3D models standing in their new places: they show the exact position, size and angle, but their colors and surfaces are only approximate` : '',
    ].filter(Boolean).join(', and ');
    return `Image 1 is a photo of a room. ${shows} `
        + `Image ${guide} is image 1 with ${marks}.\n`
        + `Edit image 1: ${steps.join(' Also ')}\n`
        + `${many ? 'Each' : 'It'} must be recognisably the very same piece: same shape, proportions, fabric, color, base, and the same things on it. `
        + `Draw ${many ? 'them' : 'it'} as a sharp, real photograph taken with the same camera, in the correct perspective, lit by the room's own light, with natural contact shadows. Objects nearer the camera stay in front.\n`
        + `Change nothing else. Keep the framing, camera angle, walls, floor, rug and all other objects of image 1 exactly as they are.${flat ? ' Do not draw the rectangles.' : ''}`;
}
