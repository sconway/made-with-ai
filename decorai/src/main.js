import feather from 'feather-icons';
import { createClient } from '@supabase/supabase-js';
import './woodworking/styles.css';
import {
    start as startRouter,
    navigate,
    syncUrl,
    authParam,
    setAuthParam,
    current as currentRoute,
    isApplying as routeIsApplying,
    parse as parseRoute,
} from './router.js';
import { initSheets, trapFocus } from './sheets.js';
import { initWaitState, waitStateMarkup } from './waitState.js';
import { initCompare, enhanceCompare, onCompareEnhanced, setCompareLabels } from './compare.js';
import { showToast } from './toast.js';
import { placeholderMarkup, watchImage } from './placeholders.js';
import { useSavedEmpty, emptyStateElement } from './emptyStates.js';
import { MaskEditor, compositeMaskedResult, compositeRegionEdit, buildRegionMarkup, buildRegionLookup } from './maskEditor.js';
import { normalizeRoomPhoto, looksLikeImageFile } from './roomPhoto.js';
import { REFERENCE_STYLE, REFERENCE_STYLE_ID, REFERENCE_MAX_EDGE, isReferenceStyle, hasReferenceStyle, runImages, dominantColors } from './referenceStyle.js';
import {
    SAMPLE_ROOMS, pickDroppedFile, dragLooksWrong, notAPhoto, couldNotOpen, sampleFailed,
    cameraProblem, PROBLEM_ACTION_LABELS,
} from './uploadStates.js';
import { track, flushAnalytics } from './analytics.js';
import { initErrorReporting, reportError } from './errorReporting.js';
import { initShareDialog, openShareDialog } from './shareDialog.js';
import { closePlanShare, initPlanShare, openPlanShare, planLinks, stopPlanLink } from './planShareDialog.js';
import {
    describeGate, formatPrice, saveUpgradeReturn, takeUpgradeReturn, DEFAULT_SUBSCRIPTION, DEFAULT_SAVED_DESIGNS,
} from './upgrade.js';
import { buildShopList, hasAffiliateLinks, shopHint } from './shop.js';
import { buildPieceList, parsePieces, PIECES_HINT, imageContentRect, markerPosition, spreadMarkers, pieceEditBox, boxStrokes, swapIdeas, swapInstruction } from './shopPieces.js';
import { sheetContent, imagePdf } from './designSheet.js';
import { drawDesignSheet } from './designSheetCanvas.js';
import { loadImage } from './shareImage.js';
import { cleanSegments, groupSegments, cutFromSurfaces, isSurface, isFurniture, isOpening, selectionText } from './segments.js';
import { RoomRearranger, hasPieces } from './rearrange.js';
import { fitSurface, squareOpening } from './refineMask.js';
import { requestExactWall, paintExactWall } from './paintOutline.js';
import { editSize } from './editSize.js';
import { nanoInputSize } from './nanoShape.js';
import { PAINT_SWATCHES, paintImage, parseHex, toHex, colorName } from './paintColor.js';
import { LIGHTING_PRESETS, lightingEdit } from './lighting.js';
import { conformToFrame } from './resultFrame.js';
import { parseAuthReturnError, authReturnMessage, isFirstSignIn } from './authReturn.js';
import { withRoomKept, parseStructureCheck, structureNoteText } from './roomStructure.js';
import { cleanFengShuiReport, fengShuiApplyPlan, markApplied, scoreBand, scoreOf, FENG_SHUI_MEASURES } from './fengShuiReport.js';
import { suggestRoomName, roomCardMeta, roomVersions, tidyRoomName, designFileName, saveState } from './rooms.js';
import { foldedHistoryIds, HISTORY_GRID_CELLS } from './historyFold.js';
import { variationMeta, variationBase, isHd } from './variations.js';
import {
    ROOM_ITEMS as roomItems, designPrompts, buildRefinementPrompt, freeRouteAwayFromProplabs,
    getFengShuiNegativePrompt, fengShuiShowable, buildFengShuiGenerationPrompt, roomRenderPrompt, keepFraming, stagingInput, nanoInput,
    trimInstruction, REMOVAL, regionInstructionKind, regionPrompt, regionRemovalPrompt, regionKeepPrompt, regionKeepMarkerPrompt,
} from './prompts.js';
import { DESIGN_STYLES, popularStyles, stylesByGroup, findStyle, styleThumbnail } from './styleCatalog.js';
import {
    PRESET_PALETTES, STYLE_PALETTE_ID, CUSTOM_PALETTE_ID, MAX_CUSTOM_COLORS, nextCustomColor,
    resolvePalette, paletteSummary, nameForHex, normaliseHex, hasPaletteClause,
} from './palettes.js';
import {
    LIBRARY_TABS, TAB_LABELS, normaliseTab, shouldShowSearch, filterLibraryItems, designsStatus, emptyState,
} from './library.js';

// First thing: errors thrown while the rest of this module sets up are exactly
// the ones that leave a visitor looking at a dead page.
initErrorReporting();
import {
    saveRedesignSession,
    loadRedesignSession,
    clearRedesignSession,
    toDurableImage,
    imageStillLoads,
    MAX_STORED_VERSIONS,
    shouldRestoreOnLoad,
} from './sessionStore.js';

// The URL the page opened on, before the router redirects (a /result with
// nothing loaded goes home) or sign-in strips its tokens from the hash:
// restoreRedesignSession() decides from where the visit actually landed.
const LANDING_URL = {
    route: parseRoute(window.location.pathname).name,
    hash: window.location.hash,
    search: window.location.search,
};

// Same-origin API routes (Vite dev proxies /api to the backend; production serves both).
const PROXY_SERVER_URL = '';

// Supabase client and auth state (initialized in initializeApp)
let supabase = null;
let authInitError = null;
/** False until the first auth/config check in initializeApp() finishes. */
let authReady = false;
/** True once sign-in is known and the address has been read (finishStarting). */
let appStarted = false;
let appConfig = null;
let currentUser = null;
let currentSession = null;

// Token state
let userTokens = 0;
// Subscription state
let userHasSubscription = false;
// Subscriber monthly image-generation usage: { used, limit, remaining }
let subscriptionUsage = { used: 0, limit: 50, remaining: 50 };
// Fetched layout state: restored once when user opens the layout editor after sign-in/load
let savedLayoutState = null;
let savedLayoutId = null;
let savedLayoutName = null;

// DOM Elements
const uploadContainer = document.getElementById('upload-container');
const wizardContainer = document.getElementById('wizard-container');
const roomPreview = document.getElementById('room-preview');
const roomUpload = document.getElementById('room-upload');
const cameraBtn = document.getElementById('camera-btn');
const roomCapture = document.getElementById('room-capture');
const changeImageBtn = document.getElementById('change-image-btn');
const generateBtn = document.getElementById('generate-btn');
const defaultModelToggle = document.getElementById('default-model-toggle');
const defaultModelToggleResults = document.getElementById('default-model-toggle-results');
const resultsSection = document.getElementById('results-section');
const loadingIndicator = document.getElementById('loading-indicator');
const designCarousel = document.getElementById('design-carousel');
const backToOptionsBtn = document.getElementById('back-to-options-btn');
const regenerateBtn = document.getElementById('regenerate-btn');
const saveDesignBtn = document.getElementById('save-design-btn');
const upscaleBtn = document.getElementById('results-upscale-btn');
const refinementInput = document.getElementById('refinement-input');

// ===== REGION EDITING =====
// "Paint, then choose": brush over one thing in the photo, then pick what to
// do with it from a small menu beside the strokes — Remove it, or Change it…
// with a short instruction. Typed edits in the composer / refine box are for
// the whole image; a region only ever comes from this menu, so the two can't
// be confused.
//
// Quick Edit's photo is paintable the whole time the panel is open. A result
// needs "Edit one thing" first: dragging on it moves the compare divider.
// One editor is live at a time; it belongs to the image it was painted on and
// is torn down if that image is replaced.
let maskEditor = null;
let maskScope = null; // 'configure' | 'results'
let regionMenu = null;
/**
 * A paint that was asked for and is waiting for its edges: { editor, label }.
 * It can take a minute, so what would change the selection or start another
 * version is off until it's done or cancelled (syncEditLocks).
 */
let paintWait = null;
/** Rearrange, while it's open on the result (src/rearrange.js): { token, source, container, arranger, bar, status, applying }. */
let rearrange = null;

const MASK_TARGETS = {
    configure: () => {
        const container = document.querySelector('.configure-photo .image-preview-wrapper');
        return { container, img: container?.querySelector('#room-preview') };
    },
    results: () => {
        const container = designCarousel?.querySelector('.design-card .image-reveal-container');
        return { container, img: container?.querySelector('.generated-image') };
    },
};

// Brush sizes in on-screen px (the editor scales strokes to the image).
const BRUSH_SIZES = { s: 24, m: 48, l: 96 };
let brushSizeKey = 'm';

/**
 * The live editor for a scope, but only while its image is still the one it
 * was painted on. Anything stale is torn down here, so no caller can act on a
 * mask that no longer matches the pixels.
 */
function activeMask(scope) {
    if (!maskEditor || maskScope !== scope) return null;
    if (!maskEditor.isValid()) { destroyMaskEditor(); return null; }
    return maskEditor;
}

function resultsRegionEls() {
    return {
        button: document.querySelector('.results-header .region-select-btn'),
        hint: document.querySelector('.results-header-hint'),
        live: document.querySelector('.results-live-hint'),
    };
}

// ── Phone editor ──────────────────────────────────────────────────────────────
// On a phone, "Edit one thing" opens the result in a full-screen editor, the
// way phone photo editors do: nothing else on screen, the page can't scroll
// under a finger, the photo as large as it will go (pinch to zoom in for
// detail), and the tools in a sheet that stays at the bottom. Quick Edit's
// photo gets the same stage (the phone styles for .is-quick-edit).
const PHONE_EDITOR = window.matchMedia('(max-width: 767px)');
/** A mouse and a real keyboard: focusing a text box doesn't bring up a keyboard over the photo. */
const DESKTOP_COMPOSER = window.matchMedia('(min-width: 768px) and (hover: hover) and (pointer: fine)');
// ── The combined composer ─────────────────────────────────────────────────────
// On a result, the photo is always ready to select from: a tap selects what's
// under it, and "What would you change?" then changes just that (with Remove,
// Paint and the brush beside it), not the whole room. ✕ lets go and it's the
// compare view again. ?composer=classic brings back the "Edit one thing"
// button and its floating menu, to compare the two (?composer=combined undoes it).
const COMPOSER_PREF_KEY = 'decorait:composer';
const COMBINED_COMPOSER = (() => {
    try {
        const asked = new URLSearchParams(window.location.search).get('composer');
        if (asked === 'classic') localStorage.setItem(COMPOSER_PREF_KEY, 'classic');
        else if (asked === 'combined') localStorage.removeItem(COMPOSER_PREF_KEY);
        return localStorage.getItem(COMPOSER_PREF_KEY) !== 'classic';
    } catch {
        return true;
    }
})();
document.documentElement.classList.toggle('combined-composer', COMBINED_COMPOSER);

/** Is the region menu part of the results' composer (rather than floating by the photo)? */
function inlineRegionMenu() {
    return COMBINED_COMPOSER && maskScope === 'results';
}

/** Are the results a screen of their own over the page (a phone, either way up)? Matches the CSS. */
const RESULTS_SCREEN = window.matchMedia('(max-width: 767px), (orientation: landscape) and (max-height: 500px) and (pointer: coarse)');

/** Is the live editor the phone's full-screen one? */
function isFocusEditor() {
    return maskScope === 'results' && PHONE_EDITOR.matches && !COMBINED_COMPOSER;
}

/** The phone editor's top bar: close, what it is, and how far in the photo is zoomed. */
let focusBar = null;
function ensureFocusBar() {
    if (focusBar || !resultsSection) return focusBar;
    focusBar = document.createElement('div');
    focusBar.className = 'focus-bar';
    focusBar.innerHTML = `
        <button type="button" class="focus-bar-btn focus-bar-close" aria-label="Close the editor">
            <i data-feather="x" aria-hidden="true"></i>
        </button>
        <span class="focus-bar-title">Edit one thing</span>
        <button type="button" class="focus-bar-zoom" aria-label="Zoom out to the whole photo" hidden>
            <i data-feather="minimize-2" aria-hidden="true"></i>
            <span class="focus-bar-zoom-level"></span>
        </button>
        <button type="button" class="focus-bar-done">Done</button>`;
    focusBar.querySelector('.focus-bar-close').addEventListener('click', () => { if (maskScope === 'results') destroyMaskEditor(); });
    focusBar.querySelector('.focus-bar-done').addEventListener('click', () => { if (maskScope === 'results') destroyMaskEditor(); });
    focusBar.querySelector('.focus-bar-zoom').addEventListener('click', () => maskEditor?.resetZoom());
    resultsSection.prepend(focusBar);
    feather.replace();
    return focusBar;
}

/** The zoom readout: hidden at the whole photo, else "2.4×", which zooms back out. */
function showZoomLevel(z) {
    for (const btn of document.querySelectorAll('.focus-bar-zoom, .qe-zoom')) {
        btn.hidden = !(z > 1.01);
        const level = btn.querySelector('.focus-bar-zoom-level, .qe-zoom-level');
        if (level) level.textContent = `${z.toFixed(z < 10 ? 1 : 0)}×`;
    }
}

/** The phone editor on or off, following the screen (a phone turned into a tablet's width, or back). */
function syncFocusEditor() {
    const on = isFocusEditor();
    document.documentElement.classList.toggle('editor-focus', on);
    if (on) ensureFocusBar();
    if (maskEditor) maskEditor.allowPageScroll = !(on || (maskScope === 'configure' && PHONE_EDITOR.matches));
    // The sheet follows: always up in the phone editor, beside the strokes elsewhere.
    if (maskEditor && (on || regionMenu)) updateRegionMenu();
}
PHONE_EDITOR.addEventListener?.('change', syncFocusEditor);
document.querySelector('.qe-zoom')?.addEventListener('click', () => maskEditor?.resetZoom());

/**
 * "Edit one thing" reads "Done" while painting is on, and the header's
 * subtitle (which normally explains the compare divider) says how to paint.
 */
function setResultsRegionUi(on) {
    const { button, live } = resultsRegionEls();
    if (button) {
        button.setAttribute('aria-pressed', String(on));
        const label = button.querySelector('span');
        if (label) label.textContent = on ? 'Done' : 'Edit one thing';
    }
    // What's going on is said on the photo. The header's own line keeps its
    // words, so nothing on the page moves when something is selected.
    if (live) live.textContent = on ? regionHintText() : '';
    resultsSection?.classList.toggle('is-region-editing', on);
    syncFocusEditor();
}

/** Tear the live editor down, with its menu. */
function destroyMaskEditor() {
    const scope = maskScope;
    paintWait = null; // Back, Done, another photo: a waiting paint goes too.
    if (maskEditor) maskEditor.destroy();
    maskEditor = null;
    maskScope = null;
    clearTimeout(regionStatus?.timer);
    regionStatus = null;
    resetRegionMenu();
    syncPhotoTools();
    document.querySelectorAll('.masking').forEach((el) => el.classList.remove('masking'));
    if (scope === 'results') setResultsRegionUi(false);
    showZoomLevel(1);
    syncEditLocks();
}

/** Make a scope's image paintable. False when there's no image to paint on. */
function startRegionEditor(scope) {
    destroyMaskEditor();
    const { container, img } = MASK_TARGETS[scope]();
    if (!container || !img || !img.getAttribute('src')) return false;
    // .masking shows the whole photo instead of a cropped thumbnail and moves
    // overlays out of the way. Set it before the editor measures.
    container.classList.add('masking');
    maskEditor = new MaskEditor(container, img);
    maskScope = scope;
    maskEditor.setMode('change');
    maskEditor.setBrushSize(BRUSH_SIZES[brushSizeKey]);
    maskEditor.onChange = updateRegionMenu;
    // Out of the way of the brush, except the phone editor's sheet, which
    // has its own place under the photo (it would flicker with every stroke).
    maskEditor.onStrokeStart = () => {
        composerFocusDue = true;
        if (isFocusEditor()) maskEditor?.setPreview(null);
        else hideRegionMenu();
    };
    maskEditor.onLayout = positionRegionMenu;
    maskEditor.onZoom = showZoomLevel;
    // On a phone the editor is the whole screen: a finger never scrolls the page.
    maskEditor.allowPageScroll = !PHONE_EDITOR.matches;
    showZoomLevel(1);
    maskEditor.onPick = (seg) => track('tap_select', { label: seg.label, group: !!seg.group, scope });
    maskEditor.onMiss = () => showRegionStatus(TAP_MISS_TEXT);
    maskEditor.onBusy = () => {
        refreshRegionHint();
        // In the composer, a tap being worked on holds its button too.
        if (maskEditor?.hasMask() || inlineRegionMenu()) updateRegionMenu();
    };
    attachSegments(maskEditor);
    maskEditor.onSourceChanged = () => {
        destroyMaskEditor();
        // Quick Edit's photo stays paintable when it's swapped for another.
        if (scope === 'configure' && isQuickEditMode()) {
            setTimeout(() => { if (isQuickEditMode() && !maskEditor) startRegionEditor('configure'); }, 0);
        }
    };
    return true;
}

// ── Tap to select (src/segments.js, lib/segment.js) ──────────────────────────
// When a photo becomes paintable, its outlines are asked for in the
// background: the wall, floor and ceiling first (a second or two), then the
// furniture (the model runs one kind at a time). A tap made meanwhile waits
// for them; after, a tap selects the thing under it.

/** Outlines per image, so reopening the editor on the same image asks once. */
const segmentCache = new Map();
const SEGMENT_CACHE_MAX = 12;
const SEGMENT_GRID = 200; // hit-test grid width; the height follows the photo

/**
 * The photo's outlines, decoded for hit-testing (not yet cleaned). Rejects on
 * failure (not cached).
 * @param {'surfaces'|'things'|'arrange'} set
 */
function segmentsFor(src, set) {
    const cacheKey = `${set}:${src}`;
    if (segmentCache.has(cacheKey)) return segmentCache.get(cacheKey);
    const job = (async () => {
        const t0 = performance.now();
        const image = await piecesImage(durableImageCache.get(src) || src);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 40_000);
        let body;
        try {
            const resp = await fetch(SEGMENT_URL, {
                method: 'POST',
                credentials: 'include',
                headers: {
                    'Content-Type': 'application/json',
                    ...(currentSession ? { 'Authorization': `Bearer ${currentSession.access_token}` } : {}),
                },
                body: JSON.stringify({ image, set }),
                signal: controller.signal,
            });
            if (!resp.ok) throw Object.assign(new Error(`HTTP ${resp.status}`), { status: resp.status });
            body = await resp.json();
        } finally {
            clearTimeout(timer);
        }
        const decoded = [];
        for (const [i, m] of (body?.masks || []).entries()) {
            if (typeof m?.png !== 'string' || !m.png.startsWith('data:image/png;base64,')) continue;
            const img = await loadImage(m.png).catch(() => null);
            if (!img?.naturalWidth) continue;
            const gw = SEGMENT_GRID;
            const gh = Math.max(1, Math.round(SEGMENT_GRID * img.naturalHeight / img.naturalWidth));
            const c = document.createElement('canvas');
            c.width = gw;
            c.height = gh;
            const cx = c.getContext('2d', { willReadFrequently: true });
            cx.drawImage(img, 0, 0, gw, gh);
            const { data } = cx.getImageData(0, 0, gw, gh);
            const bits = new Uint8Array(gw * gh);
            for (let k = 0; k < bits.length; k++) bits[k] = data[k * 4] > 127 ? 1 : 0;
            decoded.push({ id: `${m.label}-${i}`, label: String(m.label || 'area'), png: m.png, bits, gw, gh });
        }
        track('segments_ready', { set, count: decoded.length, ms: Math.round(performance.now() - t0) });
        return decoded;
    })();
    segmentCache.set(cacheKey, job);
    job.catch(() => segmentCache.delete(cacheKey));
    if (segmentCache.size > SEGMENT_CACHE_MAX) segmentCache.delete(segmentCache.keys().next().value);
    return job;
}

/** The photo's pixels at w × h, for snapping outlines to its edges. Cached per editor and size. */
function photoPixels(editor, w, h) {
    editor._photoPx ||= new Map();
    const key = `${w}x${h}`;
    if (!editor._photoPx.has(key)) {
        editor._photoPx.set(key, (async () => {
            const img = await loadImage(durableImageCache.get(editor.sourceSrc) || editor.sourceSrc);
            const c = document.createElement('canvas');
            c.width = w;
            c.height = h;
            const cx = c.getContext('2d', { willReadFrequently: true });
            cx.drawImage(img, 0, 0, w, h);
            return cx.getImageData(0, 0, w, h).data;
        })());
    }
    return editor._photoPx.get(key);
}

/** The longest side a wall is fitted at (src/refineMask.js fitSurface): about a third of a second. */
const SURFACE_FIT_MAX = 2048;

/** The size to fit a surface at: the photo's own, at most SURFACE_FIT_MAX, in the outline's shape. */
function surfaceFitSize(editor, mask) {
    const nat = editor.sourceImg;
    const pw = nat?.naturalWidth || mask.naturalWidth, ph = nat?.naturalHeight || mask.naturalHeight;
    const k = Math.min(1, SURFACE_FIT_MAX / Math.max(pw, ph));
    return { w: Math.max(1, Math.round(pw * k)), h: Math.max(1, Math.round(ph * k)) };
}

/**
 * Where anything was outlined, at w × h (nonzero = something's there); or
 * only furniture, or only things (not a wall, floor or ceiling). Cached per
 * set of outlines.
 */
const outlinedCache = new WeakMap();
function outlinedAt(all, w, h, { furnitureOnly = false, thingsOnly = false } = {}) {
    const key = `${w}x${h}${furnitureOnly ? '|furniture' : ''}${thingsOnly ? '|things' : ''}`;
    let bySize = outlinedCache.get(all);
    if (!bySize) outlinedCache.set(all, (bySize = new Map()));
    if (!bySize.has(key)) {
        bySize.set(key, (async () => {
            const c = document.createElement('canvas');
            c.width = w;
            c.height = h;
            const cx = c.getContext('2d', { willReadFrequently: true });
            cx.fillStyle = '#000';
            cx.fillRect(0, 0, w, h);
            cx.globalCompositeOperation = 'lighten';
            for (const s of all) {
                if (s.group || !s.png || (furnitureOnly && !isFurniture(s.label)) || (thingsOnly && isSurface(s.label))) continue;
                const img = await loadImage(s.png).catch(() => null);
                if (img) cx.drawImage(img, 0, 0, w, h);
            }
            const { data } = cx.getImageData(0, 0, w, h);
            const out = new Uint8Array(w * h);
            for (let k = 0; k < out.length; k++) out[k] = data[k * 4] > 127 ? 1 : 0;
            return out;
        })());
    }
    return bySize.get(key);
}

/**
 * An outline as a canvas at the mask's full size: opaque inside, clear outside.
 * A wall, floor or ceiling is what gets painted, so it's made to fit
 * (src/refineMask.js): it loses what was found in front of it (seg.cut),
 * grows into the parts of it the model missed (up to the beam, behind the
 * chair), and has its edges snapped to the photo's.
 */
function segmentAlpha(seg, all, editor) {
    seg._alpha ||= (async () => {
        // A group ("All pillows") or a thing with what's on it: the union of its parts.
        if (seg.members) {
            const members = await Promise.all(seg.members.map((id) => all.find((s) => s.id === id)).filter(Boolean).map((m) => segmentAlpha(m, all, editor)));
            const first = members.find(Boolean);
            if (!first) return null;
            const c = document.createElement('canvas');
            c.width = first.width;
            c.height = first.height;
            const cx = c.getContext('2d');
            for (const m of members) if (m) cx.drawImage(m, 0, 0, c.width, c.height);
            return c;
        }
        const img = await loadImage(seg.png);
        const c = document.createElement('canvas');
        // A surface is fitted at the photo's own size (up to SURFACE_FIT_MAX):
        // an edge made at the outline's size and scaled up would be soft.
        const size = isSurface(seg.label) && editor ? surfaceFitSize(editor, img) : { w: img.naturalWidth, h: img.naturalHeight };
        c.width = size.w;
        c.height = size.h;
        const cx = c.getContext('2d', { willReadFrequently: true });
        cx.drawImage(img, 0, 0, c.width, c.height);
        const px = cx.getImageData(0, 0, c.width, c.height);
        const d = px.data;
        for (let k = 0; k < d.length; k += 4) {
            d[k + 3] = d[k]; // white inside → opaque
            d[k] = d[k + 1] = d[k + 2] = 0;
        }
        cx.putImageData(px, 0, 0);
        if (!isSurface(seg.label)) return c;
        // What's in front of the wall (the doors, a print) is not the wall.
        cx.globalCompositeOperation = 'destination-out';
        for (const id of seg.cut || []) {
            const thing = all.find((s) => s.id === id);
            const cutOut = thing && await segmentAlpha(thing, all, editor).catch(() => null);
            if (cutOut) cx.drawImage(cutOut, 0, 0, c.width, c.height);
        }
        cx.globalCompositeOperation = 'source-over';
        if (editor) {
            try {
                const photo = await photoPixels(editor, c.width, c.height);
                const blocked = Uint8Array.from(await outlinedAt(all, c.width, c.height));
                const furniture = await outlinedAt(all, c.width, c.height, { furnitureOnly: true });
                const objects = Uint8Array.from(await outlinedAt(all, c.width, c.height, { thingsOnly: true }));
                const cut = cx.getImageData(0, 0, c.width, c.height);
                const a = new Uint8ClampedArray(c.width * c.height);
                // The outline scaled up: in or out, decided at half.
                for (let k = 0; k < a.length; k++) a[k] = cut.data[k * 4 + 3] >= 128 ? 255 : 0;
                // Windows, doors and their frames come out as the clean shapes they are.
                for (const shape of await openingShapes(seg, all, editor, c.width, c.height)) {
                    for (let k = 0; k < a.length; k++) if (shape[k]) { a[k] = 0; blocked[k] = 1; objects[k] = 1; }
                }
                const fitted = fitSurface(photo, a, blocked, c.width, c.height, { furniture, objects });
                for (let k = 0; k < a.length; k++) cut.data[k * 4 + 3] = fitted[k];
                cx.putImageData(cut, 0, 0);
            } catch (err) {
                // A photo the canvas can't read: the model's own edge will do.
                console.warn('[segment] could not snap the outline to the photo:', err?.message || err);
            }
        }
        return c;
    })();
    seg._alpha.catch(() => { seg._alpha = null; });
    return seg._alpha;
}

/**
 * The windows, doors and frames on a wall, each as a four-sided shape at
 * w × h (squareOpening): the ones cut from it, and the ones beside it (a
 * frame the model left off the wall's outline but drew only in part). Not
 * one that covers most of the wall (cutFromSurfaces leaves those: a "door"
 * that's the wall itself).
 */
async function openingShapes(seg, all, editor, w, h) {
    const shapes = [];
    for (const t of all) {
        if (t.group || !t.png || !isOpening(t.label)) continue;
        let beside = !(seg.cut || []).includes(t.id);
        if (beside) {
            if (t.gw !== seg.gw || t.gh !== seg.gh) continue;
            let both = 0;
            for (let i = 0; i < t.bits.length; i++) if (t.bits[i] && seg.bits[i]) both++;
            if (both) continue;
        }
        const img = await segmentAlpha(t, all, editor).catch(() => null);
        if (!img) continue;
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const cx = c.getContext('2d', { willReadFrequently: true });
        cx.drawImage(img, 0, 0, w, h);
        const d = cx.getImageData(0, 0, w, h).data;
        const m = new Uint8Array(w * h);
        for (let k = 0; k < m.length; k++) if (d[k * 4 + 3] >= 128) m[k] = 1;
        const shape = squareOpening(m, w, h);
        if (shape) shapes.push(shape);
    }
    return shapes;
}

/**
 * Give a new editor its photo's outlines when they arrive (if it's still the
 * live one). Without them a tap only marks a dab, so the hint under the photo
 * says why and what to do instead (sign in, or brush over the whole thing).
 */
function attachSegments(editor) {
    const live = () => maskEditor === editor && editor.isValid();
    const show = (raw) => {
        const segs = groupSegments(cutFromSurfaces(cleanSegments(raw)));
        editor.outlines = segs.length ? 'ready' : 'none';
        if (segs.length) {
            editor.setSegments(segs, (seg) => segmentAlpha(seg, segs, editor));
            // Get the walls' masks ready while nobody's tapping: snapping takes a moment.
            const walls = segs.filter((s) => isSurface(s.label) && !s.group);
            const warm = () => { const s = walls.shift(); if (s && live()) segmentAlpha(s, segs, editor).catch(() => {}).finally(() => setTimeout(warm, 0)); };
            setTimeout(warm, 50);
        }
        refreshRegionHint();
        updateRegionMenuNote();
    };
    editor.outlines = 'loading';
    editor.setOutlinesPending(true);
    refreshRegionHint();
    (async () => {
        const surfaces = await segmentsFor(editor.sourceSrc, 'surfaces');
        if (!live()) return;
        // An older server answers with everything at once: nothing more to ask.
        if (surfaces.some((s) => !isSurface(s.label))) {
            show(surfaces);
            editor.setOutlinesPending(false);
            return;
        }
        show(surfaces);
        const things = await segmentsFor(editor.sourceSrc, 'things').catch((err) => {
            console.warn('[segment] no furniture outlines; walls still work:', err?.message || err);
            return null;
        });
        if (!live()) return;
        // Taps still waiting are resolved with everything; any left are dabs.
        if (things) show([...surfaces, ...things]);
        editor.setOutlinesPending(false);
    })().catch((err) => {
        console.warn('[segment] no outlines for this photo; brushing still works:', err?.message || err);
        if (maskEditor !== editor) return;
        editor.setOutlinesPending(false);
        editor.outlines = err?.status === 401 ? 'signin' : 'failed';
        refreshRegionHint();
        updateRegionMenuNote();
    });
}

const REGION_HINTS = {
    loading: 'Finding the walls and furniture… tap now and it selects as soon as they’re found, or brush over anything.',
    ready: 'Tap anything to select it, or brush over it. Then remove, change or paint it.',
    signin: 'Sign in to select a whole wall or piece with one tap. Until then, brush over all of what you want to change.',
    failed: "Couldn't outline this photo, so brush over all of what you want to change.",
    none: "Couldn't outline this photo, so brush over all of what you want to change.",
};
const REGION_HINT_DEFAULT = 'Tap or brush over anything to remove, change or paint it.';

const TAP_MISS_TEXT = 'Nothing’s outlined there, so nothing was selected. Brush over it instead.';
// A note in place of the hint for a few seconds (a tap that found nothing).
let regionStatus = null;

/** Say something in the hint's place for a few seconds, then back to the hint. */
function showRegionStatus(text, ms = 4000) {
    clearTimeout(regionStatus?.timer);
    regionStatus = { text, timer: setTimeout(() => { regionStatus = null; refreshRegionHint(); }, ms) };
    refreshRegionHint();
}

/** What the hint under the photo says, for the live editor's outlines (and a tap being worked on). */
function regionHintText() {
    if (paintWait) return 'Painting… this can take up to a minute. To change the color, cancel first.';
    if (maskEditor?.busy()) {
        return maskEditor.hasPendingTap()
            ? 'Finding the walls and furniture… your tap will select as soon as they’re found.'
            : 'Selecting…';
    }
    if (regionStatus) return regionStatus.text;
    return REGION_HINTS[maskEditor?.outlines] || REGION_HINT_DEFAULT;
}

/** Keep the live editor's hint (Quick edit's line, or the results header) current. */
function refreshRegionHint() {
    if (maskScope === 'configure') {
        const span = document.querySelector('.quick-edit-region-hint span');
        if (span) span.textContent = regionHintText();
        fitQuickEdit();
    } else if (maskScope === 'results') {
        const { live } = resultsRegionEls();
        if (live) live.textContent = regionHintText();
    }
    const empty = regionMenu?.querySelector('.region-menu-empty-text');
    if (empty) empty.textContent = regionHintText();
}

/**
 * The line in Paint color… that says what will be painted: when nothing was
 * tap-selected, only what's marked, so a single tap doesn't paint a dot and
 * look broken.
 */
function updateRegionMenuNote() {
    const note = regionMenu?.querySelector('.region-menu-paint-note');
    if (!note) return;
    const tapped = !!maskEditor?.selectedLabels().length;
    const text = tapped ? exactWallNote() : maskEditor?.outlines === 'signin'
        ? 'Only what you\'ve marked gets painted. Brush over all of it, or sign in to tap a whole wall.'
        : maskEditor?.outlines === 'loading'
            ? 'Only what you\'ve marked gets painted. Brush over all of it, or tap again in a moment to select the whole thing.'
            : 'Only what you\'ve marked gets painted. Brush over all of it.';
    note.hidden = !text;
    note.textContent = text;
    regionMenu.querySelector('.region-menu-paint-apply').textContent = paintWait?.label || paintApplyLabel();
}

/** "Edit one thing" on a result: on, or back to the compare view. */
function toggleResultsRegion() {
    if (maskScope === 'results') { destroyMaskEditor(); return; }
    if (!startRegionEditor('results')) {
        showToastMessage('Generate a design first, then pick something to edit.', 'info');
        return;
    }
    setResultsRegionUi(true);
}

function buildRegionMenu() {
    const el = document.createElement('div');
    el.className = 'region-menu hidden';
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', 'Edit what you painted');
    el.tabIndex = -1;
    el.innerHTML = `
        <div class="region-menu-empty">
            <p class="region-menu-empty-text"></p>
            <p class="region-menu-empty-zoom">Pinch to zoom in for detail.</p>
        </div>
        <p class="region-menu-picked" hidden></p>
        <div class="region-menu-actions">
            <button type="button" class="region-menu-btn is-primary" data-act="remove">
                <i data-feather="trash-2"></i><span>Remove<span class="region-menu-wordy"> it</span></span>
            </button>
            <button type="button" class="region-menu-btn" data-act="change" aria-expanded="false">
                <i data-feather="edit-2"></i><span>Change it…</span>
            </button>
            <button type="button" class="region-menu-btn" data-act="paint" aria-expanded="false">
                <i data-feather="droplet"></i><span>Paint<span class="region-menu-long"> color</span><span class="region-menu-wordy">…</span></span>
            </button>
        </div>
        <form class="region-menu-paint hidden">
            <p class="region-menu-paint-label"><span class="region-menu-kicker">Paint color</span> <strong class="region-menu-paint-name">Pick one</strong></p>
            <p class="region-menu-paint-note" hidden></p>
            <div class="region-menu-swatches" role="radiogroup" aria-label="Paint colors">
                ${PAINT_SWATCHES.map((c) => `
                    <button type="button" class="region-menu-swatch" role="radio" aria-checked="false"
                        data-hex="${c.hex}" aria-label="${c.name}" title="${c.name}" style="--swatch: ${c.hex}"></button>`).join('')}
            </div>
            <div class="region-menu-paint-row">
                <input type="color" class="region-menu-picker" value="#a3b09a" aria-label="Any color" title="Any color">
                <input type="text" class="region-menu-hex" placeholder="#A3B09A" aria-label="Color code" maxlength="7" autocomplete="off" spellcheck="false">
                <button type="submit" class="region-menu-apply region-menu-paint-apply" disabled>Paint</button>
            </div>
        </form>
        <form class="region-menu-change hidden">
            <!-- A one-line textarea, not an input: iOS hangs its AutoFill bar
                 (passwords, cards, addresses) over the photo for a text input. -->
            <textarea class="region-menu-input" rows="1" placeholder="Make it green velvet" aria-label="How should it change?" maxlength="300" autocomplete="off" autocorrect="on" enterkeyhint="go"></textarea>
            <button type="submit" class="region-menu-apply">Apply</button>
        </form>
        <div class="region-menu-tools">
            <div class="region-menu-sizes" role="radiogroup" aria-label="Brush size">
                ${Object.keys(BRUSH_SIZES).map((k) => `
                    <button type="button" class="region-menu-size" role="radio" data-size="${k}"
                        aria-checked="${k === brushSizeKey}"
                        aria-label="${{ s: 'Small', m: 'Medium', l: 'Large' }[k]} brush"
                        title="${{ s: 'Small', m: 'Medium', l: 'Large' }[k]} brush"><span class="region-menu-dot"></span></button>`).join('')}
            </div>
            <div class="region-menu-edits">
                <button type="button" class="region-menu-tool region-menu-erase" data-act="erase" aria-pressed="false"
                    title="Brush over what shouldn't be selected">
                    <i data-feather="minus-circle"></i><span>Erase</span>
                </button>
                <button type="button" class="region-menu-tool" data-act="undo" aria-label="Undo last stroke" title="Undo">
                    <i data-feather="corner-up-left"></i>
                </button>
                <button type="button" class="region-menu-tool" data-act="clear" aria-label="Clear selection" title="Clear">
                    <i data-feather="x"></i>
                </button>
            </div>
        </div>
        <div class="region-menu-progress" hidden>
            <span class="region-menu-progress-text" role="status"></span>
            <button type="button" class="region-menu-cancel">Cancel</button>
        </div>`;
    document.body.appendChild(el);

    const form = el.querySelector('.region-menu-change');
    const input = el.querySelector('.region-menu-input');
    const changeBtn = el.querySelector('[data-act="change"]');
    el.querySelector('[data-act="remove"]').addEventListener('click', runRegionRemove);
    changeBtn.addEventListener('click', () => {
        const open = form.classList.toggle('hidden') === false;
        changeBtn.setAttribute('aria-expanded', String(open));
        positionRegionMenu();
        if (open) input.focus();
    });
    form.addEventListener('submit', (e) => {
        e.preventDefault();
        runRegionChange(input.value);
    });
    input.addEventListener('keydown', (e) => {
        // One line: Enter applies, as it did when this was an input.
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
            e.preventDefault();
            form.requestSubmit();
            return;
        }
        if (e.key !== 'Escape') return;
        form.classList.add('hidden');
        changeBtn.setAttribute('aria-expanded', 'false');
        changeBtn.focus();
        positionRegionMenu();
    });
    // Paint color… (src/paintColor.js): pick a color, see it on the photo
    // at once, Paint makes the version. No model, so it's instant and free.
    const paintForm = el.querySelector('.region-menu-paint');
    const paintBtn = el.querySelector('[data-act="paint"]');
    const hexInput = el.querySelector('.region-menu-hex');
    const picker = el.querySelector('.region-menu-picker');
    paintBtn.addEventListener('click', () => {
        const open = paintForm.classList.toggle('hidden') === false;
        paintBtn.setAttribute('aria-expanded', String(open));
        if (open) {
            form.classList.add('hidden');
            changeBtn.setAttribute('aria-expanded', 'false');
            const key = exactWallKey(maskEditor);
            if (key && exactWalls.get(key)?.status === 'failed' && exactWalls.get(key).retry) exactWalls.delete(key);
            previewPaint();
            scheduleExactWall({ now: true });
            updateRegionMenuNote();
        } else {
            maskEditor?.setPreview(null);
        }
        positionRegionMenu();
    });
    changeBtn.addEventListener('click', () => {
        if (form.classList.contains('hidden')) return;
        paintForm.classList.add('hidden');
        paintBtn.setAttribute('aria-expanded', 'false');
        maskEditor?.setPreview(null);
    });
    el.querySelectorAll('.region-menu-swatch').forEach((b) => b.addEventListener('click', () => choosePaint(b.dataset.hex)));
    picker.addEventListener('input', () => choosePaint(picker.value));
    hexInput.addEventListener('input', () => { if (parseHex(hexInput.value)) choosePaint(hexInput.value, { typed: true }); });
    paintForm.addEventListener('submit', (e) => {
        e.preventDefault();
        if (parseHex(hexInput.value)) paintChoice = toHex(parseHex(hexInput.value));
        runRegionPaint();
    });
    // Erase: brushing takes away from the selection (a tap that took in a
    // little too much: the skirting board, a corner of the ceiling).
    const eraseBtn = el.querySelector('[data-act="erase"]');
    eraseBtn.addEventListener('click', () => {
        const on = eraseBtn.getAttribute('aria-pressed') !== 'true';
        eraseBtn.setAttribute('aria-pressed', String(on));
        maskEditor?.setErasing(on);
    });
    el.querySelector('.region-menu-cancel').addEventListener('click', () => {
        endPaintWait();
        el.querySelector('.region-menu-paint-apply').focus();
    });
    el.querySelector('[data-act="undo"]').addEventListener('click', () => maskEditor?.undo());
    // In the composer, ✕ lets go of the selection and leaves the editor: back to comparing.
    el.querySelector('[data-act="clear"]').addEventListener('click', () => {
        if (inlineRegionMenu()) closeResultsEditor();
        else maskEditor?.clear();
    });
    el.querySelectorAll('.region-menu-size').forEach((btn) => {
        btn.addEventListener('click', () => {
            brushSizeKey = btn.dataset.size;
            maskEditor?.setBrushSize(BRUSH_SIZES[brushSizeKey]);
            el.querySelectorAll('.region-menu-size').forEach((b) => {
                b.setAttribute('aria-checked', String(b === btn));
            });
        });
    });
    feather.replace();
    return el;
}

/** One thing at a time: a version is being made, a paint is waiting to be, or the furniture is being moved. */
function isEditBusy() {
    return isDesignGenerationInProgress() || !!paintWait || !!rearrange;
}

const WHOLE_ROOM_LOCKED = 'Clear the selection to change the whole room.';

/** Is something selected or brushed on this view's photo? */
function hasSelectionIn(scope) {
    return maskScope === scope && !!maskEditor?.hasMask();
}

/**
 * What the rest of the page may do while one thing is being edited.
 * - A paint is waiting: nothing that changes the selection or the picture
 *   under it, or starts another version. Cancel, Back, Done, and what only
 *   reads the picture (Save, Share, Feng Shui) stay. Colors are off too:
 *   Paint means this color, and one only being tried (or a code half typed:
 *   #123 of #123456) mustn't be what gets painted when the edges are ready.
 * - Something is selected: the one-click whole-room actions (Light, Another
 *   take) would throw the selection away. They stay clickable to say so
 *   (aria-disabled), since a phone has no tooltip.
 */
function syncEditLocks() {
    const painting = !!paintWait || !!rearrange;
    const generating = isDesignGenerationInProgress();
    const wait = rearrange ? 'Finish rearranging first: Apply or Cancel' : painting ? 'Wait for the paint to finish, or cancel it' : '';
    maskEditor?.setLocked(painting);

    const lock = (el, { disabled = painting, selected = false, title = '' } = {}) => {
        if (!el) return;
        el.disabled = disabled;
        const held = selected && !disabled;
        if (held) el.setAttribute('aria-disabled', 'true');
        else el.removeAttribute('aria-disabled');
        el.dataset.freeTitle ??= el.title;
        el.title = disabled ? title || wait : held ? WHOLE_ROOM_LOCKED : el.dataset.freeTitle;
    };
    const onResult = hasSelectionIn('results');
    lock(document.getElementById('results-light-btn'), { selected: onResult });
    // Rearrange closes itself with the same button, until its two versions are being made.
    lock(document.getElementById('results-rearrange-btn'), {
        disabled: generating || !!paintWait || !!rearrange?.applying,
        selected: onResult,
        title: generating ? 'Wait for image generation to finish' : rearrange ? 'Wait for the new versions' : '',
    });
    // With words in the box it's a change to the whole room, asked for in words: that stays.
    // In the composer the button changes what's selected, so it's never held,
    // but it waits for a tap that's still selecting.
    lock(regenerateBtn, {
        disabled: generating || painting || (inlineRegionMenu() && !!maskEditor?.busy()),
        selected: !COMBINED_COMPOSER && onResult && !refinementInput?.value.trim(),
        title: generating ? 'Wait for image generation to finish' : '',
    });
    for (const el of [refinementInput, quickEditInput, document.getElementById('refinement-base-latest'),
        ...document.querySelectorAll('.design-history-thumb')]) lock(el);
    if (quickEditApplyBtn) quickEditApplyBtn.disabled = painting || !(quickEditInput?.value || '').trim();
    const label = document.querySelector('.refinement-label span');
    if (label) {
        label.dataset.defaultText ||= label.textContent;
        label.textContent = onResult && !COMBINED_COMPOSER ? 'Or change the whole room' : label.dataset.defaultText;
    }
    syncComposerSelection();
}

/** What's selected on the result, when the composer is changing just that: { names, brushed }. */
function composerSelection() {
    if (!inlineRegionMenu() || !maskEditor?.hasMask()) return null;
    return { names: selectionText(maskEditor.selectedLabels()), brushed: maskEditor.hasBrushed() };
}

/** The selection as the composer names it ("sofa"), or '' for a brushed or long one. */
function composerSelectionName(sel = composerSelection()) {
    const what = sel?.names && !sel.brushed ? sel.names.toLowerCase() : '';
    return what.length <= 18 ? what : '';
}

/** The composer's button: what it will do with the selection, the words typed, or neither. */
function refineButtonLabel() {
    // Something selected: the chip says what, so the button is one word.
    if (composerSelection()) return 'Apply';
    return refinementInput?.value.trim() ? 'Apply change' : takeableVersion() ? 'Another take' : 'New version';
}

/** The composer follows the selection: its question and its button. */
function syncComposerSelection() {
    if (!refinementInput) return;
    refinementInput.dataset.defaultPlaceholder ??= refinementInput.placeholder;
    const sel = composerSelection();
    const what = sel && composerSelectionName(sel);
    refinementInput.placeholder = !sel
        ? refinementInput.dataset.defaultPlaceholder
        : what ? `How should the ${what} change? e.g. green velvet` : 'How should it change? e.g. green velvet';
    resultsSection?.classList.toggle('has-selection', !!sel);
    const label = regenerateBtn?.querySelector('span');
    if (label) label.textContent = refineButtonLabel();
}

/** The photo was pressed, and what that selects hasn't been answered with the text box yet. */
let composerFocusDue = false;

/**
 * On desktop, once a tap or a stroke has selected something, the cursor goes
 * to the text box: that's where to say what should change. Only after a press
 * on the photo (Undo, Erase and the like keep the keyboard where it is), and
 * not while a paint color is being chosen.
 */
function focusComposerWhenPicked() {
    if (!composerFocusDue || !maskEditor || maskEditor.stroking() || maskEditor.busy()) return;
    composerFocusDue = false;
    if (!composerSelection() || !DESKTOP_COMPOSER.matches || paintPanelOpen() || paintWait) return;
    refinementInput?.focus({ preventScroll: true });
}

/** A whole-room action pressed while something's selected: say why not. */
function wholeRoomHeld(scope) {
    if (!hasSelectionIn(scope)) return false;
    showToastMessage(WHOLE_ROOM_LOCKED, 'info');
    return true;
}

/** Paint was pressed: hold everything else until it's made or cancelled. */
function beginPaintWait(editor) {
    paintWait = { editor, label: 'Painting…' };
    // Paint is about to be disabled: keep the keyboard in the menu. Not on Cancel, or a second Enter would cancel.
    if (regionMenu.querySelector('.region-menu-paint').contains(document.activeElement)) regionMenu.focus({ preventScroll: true });
    updateRegionMenu();
    refreshRegionHint();
    return paintWait;
}

/** The paint is going ahead, or was cancelled. The selection, the color and the edges being fitted all stay. */
function endPaintWait() {
    if (!paintWait) return;
    paintWait = null;
    updateRegionMenu();
    refreshRegionHint();
}

/** Paint's button, and the line that stands in for the brush tools while a paint is waiting. */
function updatePaintControls() {
    if (!regionMenu) return;
    const painting = !!paintWait;
    regionMenu.querySelector('.region-menu-paint-apply').disabled = !paintChoice || isEditBusy() || !!maskEditor?.busy();
    regionMenu.querySelectorAll('[data-act="change"], [data-act="paint"], .region-menu-input, .region-menu-swatch, .region-menu-picker, .region-menu-hex').forEach((b) => { b.disabled = painting; });
    regionMenu.querySelector('.region-menu-tools').hidden = painting;
    regionMenu.querySelector('.region-menu-progress').hidden = !painting;
    regionMenu.querySelector('.region-menu-progress-text').textContent = painting && paintChoice ? `Painting it ${colorName(paintChoice)}…` : '';
}

/** Show the menu while something is painted; hide it otherwise. */
function updateRegionMenu() {
    syncEditLocks();
    focusComposerWhenPicked();
    if (!maskEditor || !maskEditor.hasMask()) {
        // Nothing left to erase: back to selecting, or the next tap would do nothing.
        maskEditor?.setErasing(false);
        regionMenu?.querySelector('[data-act="erase"]')?.setAttribute('aria-pressed', 'false');
        if (maskEditor && (isFocusEditor() || inlineRegionMenu())) { showEmptyRegionMenu(); return; }
        hideRegionMenu();
        return;
    }
    regionMenu ||= buildRegionMenu();
    placeRegionMenu();
    regionMenu.classList.remove('is-empty');
    regionMenu.querySelectorAll('[data-act="undo"], [data-act="clear"], [data-act="erase"]').forEach((b) => { b.disabled = false; });
    // What a tap selected, by name ("Selected: sofa and wall").
    const picked = regionMenu.querySelector('.region-menu-picked');
    const inline = inlineRegionMenu();
    // In the composer there's always a chip (and its ✕): what was brushed has no name of its own.
    const names = selectionText(maskEditor.selectedLabels()) || (inline ? 'Brushed area' : '');
    if (picked) {
        picked.hidden = !names;
        // Just the name, as the sheet's title. Read (and as text) still
        // "Selected: sofa".
        const kicker = document.createElement('span');
        kicker.className = 'visually-hidden';
        kicker.textContent = 'Selected: ';
        const name = document.createElement('span');
        name.className = 'region-menu-picked-name';
        const tapped = maskEditor.selectedLabels().length > 0;
        name.textContent = names ? `${names}${tapped && maskEditor.hasBrushed() ? (inline ? ' + brush' : ', plus what you brushed') : ''}` : '';
        // The composer's chip cuts a long one short.
        if (inline) name.title = name.textContent;
        // In the composer the chip ends in ✕, which lets go and leaves the editor.
        const unpick = inline ? regionMenuUnpick() : null;
        if (names) picked.replaceChildren(...[kicker, name, unpick].filter(Boolean));
        else picked.replaceChildren();
    }
    // Not while a design is being made, or while a tap is still selecting (the selection isn't what it will be).
    const busy = isEditBusy() || maskEditor.busy();
    regionMenu.setAttribute('aria-busy', String(maskEditor.busy() || !!paintWait));
    regionMenu.querySelectorAll('[data-act="remove"], .region-menu-apply').forEach((b) => { b.disabled = busy; });
    updatePaintControls();
    updateRegionMenuNote();
    // The selection changed: a color being tried follows it, and its exact wall is fitted.
    if (paintPanelOpen()) {
        previewPaint();
        scheduleExactWall();
    }
    regionMenu.classList.remove('hidden');
    positionRegionMenu();
    syncPhotoTools();
}

/**
 * The phone editor's sheet with nothing selected: how to select, and the
 * brush sizes, so a size can be picked before the first stroke. It keeps its
 * place, so the photo above it never moves.
 */
function showEmptyRegionMenu() {
    regionMenu ||= buildRegionMenu();
    placeRegionMenu();
    // A paint color being tried was for the selection that's gone.
    if (paintPanelOpen()) resetRegionMenu();
    regionMenu.classList.add('is-empty');
    // Nothing selected: no name left over from the last selection either.
    const picked = regionMenu.querySelector('.region-menu-picked');
    picked.hidden = true;
    picked.replaceChildren();
    regionMenu.querySelectorAll('[data-act="undo"], [data-act="clear"], [data-act="erase"]').forEach((b) => { b.disabled = true; });
    // In the composer, ✕ is how you leave: it stays on.
    if (inlineRegionMenu()) regionMenu.querySelector('[data-act="clear"]').disabled = false;
    regionMenu.querySelector('.region-menu-empty-text').textContent = regionHintText();
    regionMenu.querySelector('.region-menu-tools').hidden = false;
    regionMenu.querySelector('.region-menu-progress').hidden = true;
    regionMenu.classList.remove('hidden');
    positionRegionMenu();
    syncPhotoTools();
}

// ── The photo's brush tools (combined composer) ──────────────────────────────
// While something is being selected on a result, Brush or Erase, the brush's
// size and Undo float on the photo, where the brushing happens, rather than
// in the composer's row.
let photoTools = null;

function buildPhotoTools() {
    const el = document.createElement('div');
    el.className = 'photo-tools';
    el.setAttribute('role', 'toolbar');
    el.setAttribute('aria-label', 'Brush tools');
    const sizeNames = { s: 'Small', m: 'Medium', l: 'Large' };
    el.innerHTML = `
        <div class="photo-tools-modes" role="group" aria-label="What a drag does">
            <button type="button" class="photo-tool" data-tool="brush" aria-pressed="true" title="Brush: drag over what to change">
                <i data-feather="edit-3" aria-hidden="true"></i><span class="visually-hidden">Brush</span>
            </button>
            <button type="button" class="photo-tool" data-tool="erase" aria-pressed="false" title="Erase: drag over what shouldn't be selected">
                <i data-feather="minus-circle" aria-hidden="true"></i><span class="visually-hidden">Erase</span>
            </button>
        </div>
        <span class="photo-tools-sep" aria-hidden="true"></span>
        <div class="photo-tools-sizes" role="radiogroup" aria-label="Brush size">
            ${Object.keys(BRUSH_SIZES).map((k) => `
                <button type="button" class="photo-tool photo-tool-size" role="radio" data-size="${k}"
                    aria-checked="${k === brushSizeKey}" aria-label="${sizeNames[k]} brush" title="${sizeNames[k]} brush">
                    <span class="region-menu-dot"></span>
                </button>`).join('')}
        </div>
        <span class="photo-tools-sep" aria-hidden="true"></span>
        <button type="button" class="photo-tool" data-tool="undo" title="Undo the last stroke or tap">
            <i data-feather="corner-up-left" aria-hidden="true"></i><span class="visually-hidden">Undo</span>
        </button>`;
    el.querySelectorAll('[data-tool="brush"], [data-tool="erase"]').forEach((btn) => {
        btn.addEventListener('click', () => {
            maskEditor?.setErasing(btn.dataset.tool === 'erase');
            syncPhotoTools();
        });
    });
    el.querySelectorAll('.photo-tool-size').forEach((btn) => {
        btn.addEventListener('click', () => {
            brushSizeKey = btn.dataset.size;
            maskEditor?.setBrushSize(BRUSH_SIZES[brushSizeKey]);
            regionMenu?.querySelectorAll('.region-menu-size').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.size === brushSizeKey)));
            syncPhotoTools();
        });
    });
    el.querySelector('[data-tool="undo"]').addEventListener('click', () => maskEditor?.undo());
    // Its presses are its own: not a stroke, a tap, or the divider.
    el.addEventListener('pointerdown', (e) => e.stopPropagation());
    return el;
}

/** On the photo while a result is being selected from (not while a paint waits); gone otherwise. */
function syncPhotoTools() {
    const editor = inlineRegionMenu() && !paintWait ? maskEditor : null;
    if (!editor) {
        photoTools?.remove();
        return;
    }
    if (!photoTools) {
        photoTools = buildPhotoTools();
        // Built off the page: its icons are drawn once it's in.
        requestAnimationFrame(() => feather.replace({ 'aria-hidden': 'true' }));
    }
    if (photoTools.parentElement !== editor.container) editor.container.appendChild(photoTools);
    const has = editor.hasMask();
    // Nothing to take away yet: back to brushing.
    if (!has && editor.erasing) editor.setErasing(false);
    photoTools.querySelector('[data-tool="brush"]').setAttribute('aria-pressed', String(!editor.erasing));
    const erase = photoTools.querySelector('[data-tool="erase"]');
    erase.setAttribute('aria-pressed', String(editor.erasing));
    erase.disabled = !has;
    photoTools.querySelector('[data-tool="undo"]').disabled = !editor.strokes.length;
    photoTools.querySelectorAll('.photo-tool-size').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.size === brushSizeKey)));
}

/**
 * Where the menu lives: in the results' composer (the combined composer), or
 * on its own, floating by the photo or docked as the phone's sheet.
 */
function placeRegionMenu() {
    if (!regionMenu) return;
    const inline = inlineRegionMenu();
    regionMenu.classList.toggle('is-inline', inline);
    const area = refinementInput?.closest('.refinement-area');
    if (inline && area) {
        // Under the heading, over the words: what the words will change.
        if (regionMenu.parentElement !== area) area.insertBefore(regionMenu, area.querySelector('.refinement-base') || refinementInput);
        regionMenu.setAttribute('aria-label', 'What you selected');
    } else if (regionMenu.parentElement !== document.body) {
        document.body.appendChild(regionMenu);
        regionMenu.setAttribute('aria-label', 'Edit what you painted');
    }
}

/** The chip's ✕ (made once, kept across selections). */
let unpickBtn = null;
function regionMenuUnpick() {
    if (!unpickBtn) {
        unpickBtn = document.createElement('button');
        unpickBtn.type = 'button';
        unpickBtn.className = 'region-menu-unpick';
        unpickBtn.setAttribute('aria-label', 'Clear selection');
        unpickBtn.title = 'Clear selection';
        unpickBtn.innerHTML = '<i data-feather="x" aria-hidden="true"></i>';
        unpickBtn.addEventListener('click', closeResultsEditor);
        feather.replace({ 'aria-hidden': 'true' });
    }
    if (!unpickBtn.querySelector('svg')) {
        // feather.replace only finds it in the page.
        queueMicrotask(() => feather.replace({ 'aria-hidden': 'true' }));
    }
    return unpickBtn;
}

/** Leave the result's editor: nothing selected, and the compare view back. */
function closeResultsEditor() {
    if (maskScope !== 'results') return;
    destroyMaskEditor();
    // Not on phones and tablets: it would bring the keyboard up over the photo.
    if (DESKTOP_COMPOSER.matches) refinementInput?.focus({ preventScroll: true });
}

/**
 * The combined composer: a press on the result (not on the divider, not on a
 * marker) opens the editor, and the press carries on in it: a tap selects
 * what's under it, a drag brushes. A press that comes to nothing (a flick
 * that scrolled the page) closes it again.
 */
function startResultsEditorFromPress(e) {
    const container = e.target.closest('.image-reveal-container');
    if (!container || container.classList.contains('is-dragging') || e.button > 0) return;
    if (e.target.closest('.compare-handle, .compare-label, .compare-pick, .piece-marker, .mask-canvas, button, a')) return;
    if (maskScope === 'results' || isEditBusy() || container.classList.contains('reveal-loading')) return;
    const img = container.querySelector('.generated-image');
    const r = img?.getBoundingClientRect();
    if (!r?.width || !r.height || !img.naturalWidth) return;
    // On the photo itself, not the bands beside it (through object-fit, as
    // the editor measures; the photo is centred in its box).
    const fit = getComputedStyle(img).objectFit;
    let sx = r.width / img.naturalWidth;
    let sy = r.height / img.naturalHeight;
    if (fit === 'contain') sx = sy = Math.min(sx, sy);
    else if (fit === 'cover') sx = sy = Math.max(sx, sy);
    const w = img.naturalWidth * sx;
    const h = img.naturalHeight * sy;
    const x = (e.clientX - r.left - (r.width - w) / 2) / w;
    const y = (e.clientY - r.top - (r.height - h) / 2) / h;
    if (x < 0 || x > 1 || y < 0 || y > 1) return;
    // Not the browser's own drag of the image, or a text selection.
    e.preventDefault();
    if (!startRegionEditor('results')) return;
    const editor = maskEditor;
    setResultsRegionUi(true);
    track('tap_to_edit', { pointer: e.pointerType });
    editor.continueGesture(e);
    updateRegionMenu();
    const done = (end) => {
        if (end.pointerId !== e.pointerId) return;
        window.removeEventListener('pointerup', done, true);
        window.removeEventListener('pointercancel', done, true);
        // After the editor has handled the end of it.
        setTimeout(() => {
            if (maskEditor === editor && !editor.hasMask() && !editor.busy()) destroyMaskEditor();
        }, 0);
    };
    window.addEventListener('pointerup', done, true);
    window.addEventListener('pointercancel', done, true);
}

function hideRegionMenu() {
    regionMenu?.classList.add('hidden');
    // A new stroke is starting, or the selection is gone: the preview was of the old one.
    if (maskEditor?.hasPreview()) maskEditor.setPreview(null);
}

/** Hide the menu and forget a half-typed change. */
function resetRegionMenu() {
    if (!regionMenu) return;
    hideRegionMenu();
    const picked = regionMenu.querySelector('.region-menu-picked');
    if (picked) { picked.hidden = true; picked.replaceChildren(); }
    regionMenu.querySelector('.region-menu-change')?.classList.add('hidden');
    regionMenu.querySelector('[data-act="change"]')?.setAttribute('aria-expanded', 'false');
    const input = regionMenu.querySelector('.region-menu-input');
    if (input) input.value = '';
    regionMenu.querySelector('.region-menu-paint')?.classList.add('hidden');
    regionMenu.querySelector('[data-act="paint"]')?.setAttribute('aria-expanded', 'false');
    regionMenu.querySelector('[data-act="erase"]')?.setAttribute('aria-pressed', 'false');
    maskEditor?.setErasing(false);
    choosePaint(null);
}

// ── Paint color (src/paintColor.js) ──────────────────────────────────────────

/** The color chosen in Paint color… ("#A3B09A"), or null. */
let paintChoice = null;
let paintPreviewRun = 0;

/** Choose a color: mark its swatch, name it, and show it on the photo. */
function choosePaint(hex, { typed = false } = {}) {
    const rgb = parseHex(hex);
    paintChoice = rgb ? toHex(rgb) : null;
    if (!regionMenu) return;
    regionMenu.querySelectorAll('.region-menu-swatch').forEach((b) => {
        b.setAttribute('aria-checked', String(b.dataset.hex.toUpperCase() === paintChoice));
    });
    regionMenu.querySelector('.region-menu-paint-name').textContent = paintChoice ? colorName(paintChoice) : 'Pick one';
    const hexInput = regionMenu.querySelector('.region-menu-hex');
    if (!typed) hexInput.value = paintChoice || '';
    if (paintChoice) regionMenu.querySelector('.region-menu-picker').value = paintChoice.toLowerCase();
    updatePaintControls();
    if (paintChoice) previewPaint();
    else maskEditor?.setPreview(null);
}

/** The photo with the chosen color, drawn over it at screen size. The latest choice wins. */
async function previewPaint() {
    const editor = maskEditor;
    const hex = paintChoice;
    if (!editor || !hex || !editor.hasMask()) { editor?.setPreview(null); return; }
    const run = ++paintPreviewRun;
    const shown = editor.canvas.getBoundingClientRect();
    const maxSide = Math.min(1600, Math.round(Math.max(shown.width, shown.height) * (window.devicePixelRatio || 1)) || 1024);
    try {
        const src = durableImageCache.get(editor.sourceSrc) || editor.sourceSrc;
        // The exact wall once it's back (src/paintOutline.js); until then, the tap's outline.
        const wall = exactWallFor(editor);
        const canvas = wall?.status === 'ready'
            ? paintExactWall(wall, hex)
            : await paintImage(src, (w, h) => editor.selectionCanvas(w, h), hex, { maxSide });
        if (run !== paintPreviewRun || maskEditor !== editor || paintChoice !== hex) return;
        editor.setPreview(canvas);
    } catch (err) {
        console.warn('[paint] preview failed:', err?.message || err);
    }
}

/** Paint: the chosen color on the selection, as a new version. Waits for the exact wall if it's on its way. */
async function runRegionPaint() {
    const scope = maskScope;
    const editor = activeMask(scope);
    if (!editor?.hasMask() || !paintChoice || isEditBusy()) return;
    const wait = beginPaintWait(editor);
    const going = () => paintWait === wait;
    const step = (label) => { wait.label = label; updateRegionMenuNote(); };
    let wall = null;
    let waited = false;
    do {
        // A wall whose outline is still coming or being redrawn (a door being cut out of it) is painted as it will be.
        if (editor.outlinesPending()) step('Finishing outline…');
        await editor.settled();
        if (!going()) return;
        // Not started yet (the outlines were still coming, or the selection just changed): start it now, and wait.
        wall = ensureExactWall(editor);
        if (wall?.status === 'loading') {
            waited = true;
            step('Fitting edges…');
            await wall.promise;
            if (!going()) return;
        }
        // The furniture's outlines came in meanwhile and cut the wall: fit that one.
    } while (exactWallFor(editor) !== wall);
    endPaintWait();
    // Off to another screen meanwhile (Floor Plan, home): don't pull them back with a new version.
    if (activeMask(scope) !== editor || !editor.hasMask() || !paintChoice || !editor.canvas.getClientRects().length) return;
    // It couldn't be fitted: say so, and paint the rough outline only if asked again ("Paint as selected").
    if (waited && wall.status === 'failed') {
        showToastMessage(wall.message || EXACT_WALL_FAILED, 'info');
        return;
    }
    const what = selectionText(editor.selectedLabels());
    const ready = wall?.status === 'ready';
    generateDesigns({
        regionPaint: {
            scope,
            hex: paintChoice,
            name: colorName(paintChoice),
            what: what && !editor.hasBrushed() ? what.charAt(0).toLowerCase() + what.slice(1) : '',
            // The exact wall (src/paintOutline.js): painted by paintExactWall; its mask is the area.
            exactWall: ready ? wall : null,
            stroke: ready ? wall.mask.toDataURL('image/png') : null,
        },
    });
}

// ── Exact wall for Paint color (src/paintOutline.js) ─────────────────────────
// A tapped selection is close, never exact. With Paint open on one, the image
// model repaints that wall in a key color (about half a minute; one of today's free
// designs), and every color is then painted on that version, through its
// outline: edges as clean as the model draws them, and the color exact.
// Until it's back, the preview uses the tap's outline. Brushed or erased
// selections are painted as marked: the model would paint the whole wall.

const PAINT_OUTLINE_URL = `${PROXY_SERVER_URL}/api/paint-outline`;
/** Per photo and selection: { status: 'loading'|'ready'|'failed', promise, base, mask, message }. */
const exactWalls = new Map();
const EXACT_WALLS_MAX = 8;
const EXACT_WALL_FAILED = 'The edges couldn\u2019t be fitted exactly, so Paint uses your selection as it is.';
let exactWallTimer = null;

function exactWallKey(editor) {
    return editor?.hasMask() && editor.isTapOnly() ? `${editor.sourceSrc}|${editor.selectionKey()}` : null;
}

function exactWallFor(editor) {
    const key = exactWallKey(editor);
    return key ? exactWalls.get(key) || null : null;
}

function paintPanelOpen() {
    return !!regionMenu && !regionMenu.querySelector('.region-menu-paint')?.classList.contains('hidden');
}

/** What the Paint panel says about the exact wall, for a tapped selection. */
function exactWallNote() {
    const editor = maskEditor;
    if (!editor?.hasMask()) return '';
    if (!editor.isTapOnly()) return 'What you brushed or erased is painted as you marked it.';
    if (!currentUser) return '';
    const wall = exactWallFor(editor);
    if (wall?.status === 'ready') return 'Edges fitted exactly.';
    if (wall?.status === 'failed') return wall.message || EXACT_WALL_FAILED;
    if (paintWait) return 'Fitting the edges exactly, about half a minute. Then it\u2019s painted in this color.';
    return 'Fitting the edges exactly, about half a minute. Try colors meanwhile: this preview is approximate until then.';
}

/** Fit the exact wall for the current selection, once the selection has settled (taps and outlines still arriving). */
function scheduleExactWall({ now = false } = {}) {
    clearTimeout(exactWallTimer);
    const editor = maskEditor;
    exactWallTimer = setTimeout(() => startExactWall(editor), now ? 0 : 1200);
}

async function startExactWall(editor) {
    if (!editor || editor !== maskEditor || !paintPanelOpen() || !currentUser) return;
    // The furniture's outlines refine the wall when they arrive: wait for them.
    if (editor.outlines === 'loading') { scheduleExactWall(); return; }
    await editor.settled();
    if (editor !== maskEditor || !paintPanelOpen()) return;
    if (ensureExactWall(editor)) updateRegionMenuNote();
}

/** The exact wall for this selection: fitted, being fitted, or started now. Null when it can't be (signed out, brushed). */
function ensureExactWall(editor) {
    if (!editor || !currentUser) return null;
    const key = exactWallKey(editor);
    if (!key) return null;
    if (exactWalls.has(key)) return exactWalls.get(key);
    const entry = { status: 'loading' };
    exactWalls.set(key, entry);
    if (exactWalls.size > EXACT_WALLS_MAX) exactWalls.delete(exactWalls.keys().next().value);
    const stroke = editor.toStrokeMaskDataUrl();
    const src = durableImageCache.get(editor.sourceSrc) || editor.sourceSrc;
    entry.promise = (async () => {
        const marked = await buildRegionMarkup(src, stroke);
        return requestExactWall({
            src,
            marked,
            stroke,
            post: postPaintOutline,
        });
    })().then((wall) => {
        Object.assign(entry, wall ? { status: 'ready', ...wall } : { status: 'failed', message: EXACT_WALL_FAILED, retry: true });
        if (!wall) console.warn('[paint] exact wall: the model\u2019s repaint didn\u2019t match the selection');
    }, (err) => {
        console.warn('[paint] exact wall failed:', err?.message || err);
        // A fault (not today's limit) is tried again the next time Paint color… is opened.
        Object.assign(entry, { status: 'failed', message: err?.userMessage || EXACT_WALL_FAILED, retry: !err?.userMessage });
    }).then(() => {
        if (exactWallFor(maskEditor) !== entry) return;
        // The highlight becomes the fitted outline: what's shown selected is what gets painted.
        if (entry.status === 'ready') maskEditor.setFitted(entry.mask, maskEditor.selectionKey());
        updateRegionMenuNote();
        if (paintPanelOpen()) previewPaint();
    });
    return entry;
}

/** Paint's button: "Paint as selected" once the exact fit has failed, so the rough outline is never a surprise. */
function paintApplyLabel(editor = maskEditor) {
    return exactWallFor(editor)?.status === 'failed' ? 'Paint as selected' : 'Paint';
}

async function postPaintOutline(body) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 180_000);
    try {
        const resp = await fetch(PAINT_OUTLINE_URL, {
            method: 'POST',
            credentials: 'include',
            headers: {
                'Content-Type': 'application/json',
                ...(currentSession ? { 'Authorization': `Bearer ${currentSession.access_token}` } : {}),
            },
            body: JSON.stringify(body),
            signal: controller.signal,
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || typeof data.image !== 'string') {
            throw Object.assign(new Error(data.error || `HTTP ${resp.status}`), {
                // Today's free designs used up: say so, it's not a fault.
                userMessage: resp.status === 429 && data.error ? data.error : null,
            });
        }
        return data.image;
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Level with the strokes, and off the image where there's room, so it never
 * covers what you're painting: right of the image, else left of it, else
 * inside it beside the strokes. Document coordinates, so it scrolls with the
 * page. With no room for any of those (phones), it becomes a bottom sheet —
 * placed by CSS, always in reach — that stands in for the composer.
 */
function positionRegionMenu() {
    if (!regionMenu || regionMenu.classList.contains('hidden') || !maskEditor) return;
    if (regionMenu.classList.contains('is-inline')) {
        regionMenu.classList.remove('is-docked');
        regionMenu.style.left = '';
        regionMenu.style.top = '';
        return;
    }
    if (isFocusEditor()) {
        regionMenu.classList.add('is-docked');
        regionMenu.style.left = '';
        regionMenu.style.top = '';
        return;
    }
    // What's on screen of the photo: zoomed in, the canvas is bigger than its frame.
    const shown = maskEditor.canvas.getBoundingClientRect();
    const frame = maskEditor.container.getBoundingClientRect();
    const photo = {
        left: Math.max(shown.left, frame.left),
        right: Math.min(shown.right, frame.right),
        top: Math.max(shown.top, frame.top),
        bottom: Math.min(shown.bottom, frame.bottom),
    };
    photo.width = Math.max(0, photo.right - photo.left);
    const box = maskEditor.selectionRect();
    if (!box || !photo.width) { hideRegionMenu(); return; }
    const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));
    const gap = 12;
    const edge = 8;
    const vw = document.documentElement.clientWidth;

    regionMenu.classList.remove('is-docked');
    const m = regionMenu.getBoundingClientRect();
    const candidates = window.innerWidth < 640 ? [] : [
        photo.right + gap,                 // right of the image
        photo.left - gap - m.width,        // left of the image
        box.right + gap,                   // inside, right of the strokes
        box.left - gap - m.width,          // inside, left of the strokes
    ];
    const fits = (x, i) => (i < 2
        ? x >= edge && x + m.width <= vw - edge
        : x >= photo.left + edge && x + m.width <= photo.right - edge);
    const at = candidates.findIndex(fits);

    if (at === -1) {
        regionMenu.classList.add('is-docked');
        regionMenu.style.left = '';
        regionMenu.style.top = '';
        return;
    }
    const left = candidates[at];
    const top = clamp(box.top + box.height / 2 - m.height / 2, photo.top, photo.bottom - m.height);
    regionMenu.style.left = `${Math.round(left + window.scrollX)}px`;
    regionMenu.style.top = `${Math.round(top + window.scrollY)}px`;
}

function runRegionRemove() {
    if (!activeMask(maskScope)?.hasMask()) return;
    generateDesigns({ regionRemove: { scope: maskScope } });
}

function runRegionChange(text) {
    const scope = maskScope;
    const editor = activeMask(scope);
    const ask = String(text || '').trim();
    if (!editor?.hasMask() || editor.busy()) return;
    const inline = inlineRegionMenu();
    const input = inline ? refinementInput : regionMenu?.querySelector('.region-menu-input');
    if (!ask) { input?.focus(); return; }
    const kind = regionInstructionKind(ask);
    // "Remove this" typed into Change it… is a Remove it.
    if (kind === 'erase') { runRegionRemove(); return; }
    const usePremium = scope === 'configure'
        ? !!quickEditPremiumToggle?.checked
        : getEffectiveDefaultModelPref() === 'premium';
    const versions = designHistory.length;
    const made = generateDesigns({
        quickEdit: {
            prompt: ask,
            label: usePremium ? 'Quick edit (premium)' : 'Quick edit',
            description: ask,
        },
        imageSource: scope === 'configure' ? currentUploadedImage : editor.sourceSrc,
        usePremium,
        regionScope: scope,
        regionMode: kind,
    });
    // The composer's words are in the picture now: asking again would apply them twice.
    if (inline) {
        Promise.resolve(made).then(() => {
            if (designHistory.length > versions && refinementInput?.value.trim() === ask) {
                refinementInput.value = '';
                updateRefinementState();
            }
        }).catch(() => {});
    }
}

/**
 * On phones the results view is exactly one window tall (see the
 * #results-section phone styles). It starts below the header and main's top
 * padding, which differ by screen, so that offset is measured.
 */
function fitResultsEditor() {
    const main = document.querySelector('main');
    if (!main) return;
    const top = main.getBoundingClientRect().top + window.scrollY
        + (parseFloat(getComputedStyle(main).paddingTop) || 0);
    document.documentElement.style.setProperty('--re-top', `${Math.round(top)}px`);
}

/**
 * iPad results layout: one screen, with a frame that hugs the photo, so it
 * isn't flanked by empty bands. The height the photo doesn't need goes to the
 * versions under it and the refine box. The CSS says which way up the iPad is
 * through --re-fit (unset everywhere else):
 *   landscape — the panel is as wide as the photo leaves room for, the
 *               versions take the height under it, and what's still left is
 *               margin below both columns (--re-spare). On a big iPad the
 *               panel ends with the photo (.re-roomy);
 *   portrait  — the image row is the photo's height, and with enough to spare
 *               the refine box spreads out (.re-roomy).
 */
const RE_STRIP = { min: 72, max: 96 };    // the versions, with their labels
const RE_PANEL = { min: 300, max: 420 };  // landscape: tools and refine box
const RE_COLUMN_MIN = 440;                // landscape: the least those two need
const RE_COLUMN_ROOMY = 540;              // ...and enough not to need the versions' height too

function fitResultsPhoto() {
    const section = resultsSection;
    if (!section || section.classList.contains('hidden')) return;
    // Measured with transitions off: anything transitioning (the grid's rows,
    // the header's size; under reduced motion, everything, for 0.01ms) still
    // reports its old size right after a change, so the fit decided on the
    // previous layout and came out differently from one version to the next.
    section.classList.add('re-fitting');
    try {
        fitResultsPhotoNow(section);
        // Laid out before transitions are back, or the photo slides from the
        // default size to the fitted one every time a version loads.
        void section.offsetWidth;
    } finally {
        section.classList.remove('re-fitting');
    }
    // The versions changed size: keep the one on screen in view.
    const strip = document.getElementById('design-history-strip');
    if (strip) revealActiveThumb(strip);
}

function fitResultsPhotoNow(section) {
    for (const v of ['--re-image-row', '--re-composer-row', '--re-panel-w', '--re-strip-h', '--re-spare', '--re-tile-h']) section.style.removeProperty(v);
    section.classList.remove('re-roomy');
    const mode = getComputedStyle(section).getPropertyValue('--re-fit').trim();
    if (!mode) return;
    // Fitted to the original photo, not the version on screen: every version
    // shows in the same frame, so the view doesn't move between versions.
    const card = section.querySelector('.design-card');
    const original = card?.querySelector('.original-image');
    const photo = original?.naturalWidth ? original : card?.querySelector('.generated-image');
    if (!photo?.naturalWidth) return; // refits when it loads
    const ratio = photo.naturalWidth / photo.naturalHeight;
    const display = section.querySelector('.results-display');
    const slot = display?.getBoundingClientRect();
    if (!slot?.width || !slot.height) return;
    const clamp = (n, lo, hi) => Math.round(Math.min(hi, Math.max(lo, n)));
    const set = (name, px) => section.style.setProperty(name, `${px}px`);

    if (mode === 'portrait') {
        const photoHeight = Math.round(slot.width / ratio);
        const spare = slot.height - photoHeight;
        // A tall photo takes everything the compact controls leave.
        if (spare < 0) return;
        set('--re-image-row', photoHeight);
        if (spare > 56) {
            // The refine box spreads out (~40px more), and the versions grow
            // with part of the rest. Capped: past that it's an empty box.
            section.classList.add('re-roomy');
            section.style.setProperty('--re-composer-row', 'minmax(auto, 20rem)');
            set('--re-strip-h', clamp(RE_STRIP.min + (spare - 56) * 0.25, RE_STRIP.min, RE_STRIP.max));
        } else {
            // A little over: the versions take it, then the tools.
            const strip = clamp(RE_STRIP.min + spare, RE_STRIP.min, RE_STRIP.max);
            set('--re-strip-h', strip);
            set('--re-tile-h', Math.floor(60 + RE_STRIP.min + spare - strip));
        }
    } else if (mode === 'landscape') {
        const style = getComputedStyle(section);
        const gap = parseFloat(style.rowGap) || 0;
        const width = section.clientWidth - (parseFloat(style.columnGap) || 0);
        // The left column: the photo, a gap, the versions.
        const column = slot.height + gap + RE_STRIP.min;
        const panel = clamp(width - slot.height * ratio, RE_PANEL.min, RE_PANEL.max);
        const photoHeight = Math.min(slot.height, Math.round((width - panel) / ratio));
        const strip = clamp(column - gap - photoHeight, RE_STRIP.min, RE_STRIP.max);
        set('--re-panel-w', panel);
        set('--re-strip-h', strip);
        section.classList.toggle('re-roomy', photoHeight >= RE_COLUMN_ROOMY);
        set('--re-spare', Math.max(0, Math.floor(Math.min(column - gap - photoHeight - strip, column - RE_COLUMN_MIN))));
    }
}

function initMaskControls() {
    resultsRegionEls().button?.addEventListener('click', toggleResultsRegion);
    if (COMBINED_COMPOSER && designCarousel) {
        // No "Edit one thing": the photo is always ready to select from.
        const { button } = resultsRegionEls();
        if (button) button.hidden = true;
        // compare.js leaves the photo alone here: only the handle and the line move the divider.
        designCarousel.dataset.tapSelect = '';
        designCarousel.addEventListener('pointerdown', startResultsEditorFromPress);
        const { hint } = resultsRegionEls();
        if (hint) hint.textContent = 'Tap or brush over anything to change it. Drag the line to compare.';
        // Phones don't show that line: the empty box says it.
        if (refinementInput) {
            refinementInput.placeholder = 'Describe a change, or tap anything in the photo to change just that…';
            refinementInput.dataset.defaultPlaceholder = refinementInput.placeholder;
        }
        document.addEventListener('keydown', (e) => {
            if (e.key !== 'Escape' || e.defaultPrevented || !inlineRegionMenu() || paintWait) return;
            // Not one meant for a dialog or menu open over the page.
            if (e.target.closest?.('dialog, [role="dialog"], [role="menu"], .modal')) return;
            closeResultsEditor();
        });
    }
    window.addEventListener('resize', positionRegionMenu);
    // Measured when the view is shown: main's padding differs on the upload
    // landing page, so a measurement taken there is off.
    if (resultsSection) {
        // Only on show/hide: fitResultsPhoto changes this element's classes
        // itself, and reacting to those would loop.
        let wasHidden = resultsSection.classList.contains('hidden');
        new MutationObserver(() => {
            const hidden = resultsSection.classList.contains('hidden');
            if (hidden === wasHidden) return;
            wasHidden = hidden;
            if (hidden) return;
            fitResultsEditor();
            fitResultsPhoto();
        }).observe(resultsSection, { attributes: true, attributeFilter: ['class'] });
        // A new result or history version can have a different shape.
        designCarousel?.addEventListener('load', (e) => {
            if (e.target instanceof HTMLImageElement) fitResultsPhoto();
        }, true);
    }
    window.addEventListener('resize', fitResultsEditor);
    window.addEventListener('resize', fitResultsPhoto);

}

/**
 * Region plumbing shared by every path that runs a model for a design — the
 * first generation and each recovery path (retry, free backup, premium
 * upgrade). Without it, a failed region edit "recovers" into a whole-image
 * edit: the one thing the user said not to do.
 *
 * design.region = { mode, stroke, composite, eraseMask, source } is set when
 * the run starts. mode is 'change' | 'keep' | 'remove'.
 *
 * Returns { input, edit }. `input` is the clean photo, for the staging model,
 * which can't be told about a region. `edit` is what the instruction models
 * (Nano Banana, gpt-image) get: { image, prompt(instruction) }, or null.
 */
async function regionModelInput(design, instruction = '') {
    const r = design?.region;
    if (!r) return { input: design.sourceImage, edit: null };
    // The model always gets the FULL photo: with the target marked it can
    // find it, and it can see the whole object. (A crop around the brush
    // strokes cut a half-painted sofa in two.)
    // "Keep this, change the rest": name what to protect so the model leaves
    // it alone; the composite then restores the painted area exactly.
    if (r.mode === 'keep') {
        const target = await identifyRegionTarget(r);
        if (target) {
            return { input: r.source, edit: { image: r.source, prompt: (text) => regionKeepPrompt(text, target) } };
        }
        const marked = await buildRegionMarkup(r.source, r.stroke).catch(() => null);
        return { input: r.source, edit: marked ? { image: marked, prompt: regionKeepMarkerPrompt } : null };
    }
    if (r.mode !== 'change') return { input: r.source, edit: null };

    // A removal on the marked photo failed on both tiers: the models removed
    // the marker and kept the object. Told what to remove by name, on the
    // clean photo, they do it — so name it first. The composite still keeps
    // only changes touching the strokes.
    if (REMOVAL.test(trimInstruction(instruction))) {
        const target = await identifyRegionTarget(r);
        if (target) {
            return {
                input: r.source,
                edit: { image: r.source, prompt: (text) => regionRemovalPrompt(text, target) },
            };
        }
    }

    let marked = null;
    try {
        marked = await buildRegionMarkup(r.source, r.stroke);
    } catch (err) {
        console.warn('[mask] could not mark the target on the photo:', err);
    }
    return { input: r.source, edit: marked ? { image: marked, prompt: regionPrompt } : null };
}

/**
 * Ask a vision model what the strokes are on ("the grey sofa under the
 * window"). Cached on the region, so a retry or premium upgrade doesn't ask
 * again. Null on any failure — the caller falls back to the marker.
 */
function identifyRegionTarget(region) {
    if (!region.targetLookup) {
        region.targetLookup = (async () => {
            try {
                const lookup = await buildRegionLookup(region.source, region.stroke);
                if (!lookup) return null;
                const controller = new AbortController();
                const timer = setTimeout(() => controller.abort(), 20000);
                try {
                    const resp = await fetch(IDENTIFY_REGION_URL, {
                        method: 'POST',
                        credentials: 'include',
                        headers: {
                            'Content-Type': 'application/json',
                            ...(currentSession ? { 'Authorization': `Bearer ${currentSession.access_token}` } : {}),
                        },
                        body: JSON.stringify({ markedImage: lookup.marked, cropImage: lookup.crop }),
                        signal: controller.signal,
                    });
                    if (!resp.ok) return null;
                    const { target } = await resp.json();
                    console.log('[mask] selection identified as:', target);
                    return typeof target === 'string' && target ? target : null;
                } finally {
                    clearTimeout(timer);
                }
            } catch (err) {
                console.warn('[mask] could not identify the selection:', err);
                return null;
            }
        })();
        // Don't cache a failure: the next attempt may succeed.
        region.targetLookup.then((t) => { if (!t) region.targetLookup = null; });
    }
    return region.targetLookup;
}

/**
 * "Keep this and remove everything else" on the free model removes the small
 * things but tends to leave wall art, TVs and larger furniture; premium
 * empties the room. Say so once the result is on screen, with a one-tap
 * premium run of the same edit (same area, same instruction).
 */
function suggestPremiumForEmptyRoom(design) {
    if (!currentUser) return; // a signed-out visitor can't run premium yet
    if (design?.region?.mode !== 'keep' || design.modelUsed !== 'nano-banana') return;
    if (!REMOVAL.test(trimInstruction(design.nanoPrompt || design.prompt))) return;
    showToastMessage(
        'For a fully empty room, try Premium. Standard can leave wall art and large furniture behind.',
        'info',
        { actionLabel: 'Try Premium', onAction: () => regenerateWithPremiumModel(generatedDesigns.indexOf(design)) },
    );
}

/**
 * A result, ready to show: in the original photo's shape (src/resultFrame.js),
 * then put back into the photo if only an area was edited.
 */
async function finishResult(design, imageUrl) {
    const frame = design?.originalImageUrl || currentUploadedImage;
    return applyRegion(design, await conformToFrame(imageUrl, frame));
}

async function applyRegion(design, imageUrl) {
    const r = design?.region;
    if (!r || !imageUrl) return imageUrl;
    // A paint changed only the selection, at full size: nothing to put back.
    if (r.mode === 'paint') return imageUrl;
    // A shop piece's keep has no exact mask (its box holds wall and floor
    // too): the model, told what to keep by name, keeps it.
    if (r.mode === 'keep') return r.composite ? compositeMaskedResult(r.source, imageUrl, r.composite) : imageUrl;
    if (r.mode === 'remove') {
        // The eraser returns a downscaled copy of the whole photo. Keep what it
        // erased (the object, plus the shadow it cast just past the strokes)
        // and restore everything else at full resolution.
        const { url, strokeChanged } = await compositeRegionEdit(r.source, imageUrl, r.stroke);
        if (strokeChanged < 0.15) {
            showToastMessage('That area barely changed. Try painting over all of the item, including its edges.', 'info');
        }
        return url;
    }
    const { url, strokeChanged, markerLeft } = await compositeRegionEdit(r.source, imageUrl, r.stroke);
    if (markerLeft > 0.1) {
        // The model returned the marked photo instead of editing it.
        console.warn(`[mask] ${Math.round(markerLeft * 100)}% of the marked area still shows the marker`);
        showToastMessage('The model left the highlight in place. Try again, or describe the item — e.g. "remove the floor lamp".', 'info');
    } else if (strokeChanged < 0.15) {
        // Say so, rather than presenting an unchanged room as a result.
        showToastMessage('The marked area barely changed. Try naming the item — e.g. "remove the floor lamp".', 'info');
    }
    return url;
}

const itemsSelectionError = document.getElementById('items-selection-error');
const wizardFengShuiBtn = document.getElementById('wizard-feng-shui-btn');
const resultsFengShuiBtn = document.getElementById('results-feng-shui-btn');
const roomFengShuiModal = document.getElementById('room-feng-shui-modal');
const roomFengShuiBody = document.getElementById('room-feng-shui-body');
const roomFengShuiTitle = document.getElementById('room-feng-shui-title');
const roomFengShuiCloseBtn = document.getElementById('room-feng-shui-close');
const roomFengShuiFooter = document.getElementById('room-feng-shui-footer');
const fengShuiApplyBtn = document.getElementById('feng-shui-apply-btn');
const fengShuiContinueWizardBtn = document.getElementById('feng-shui-continue-wizard-btn');
const fengShuiApplyPremiumToggle = document.getElementById('feng-shui-apply-premium-toggle');
const wizardQuickEditBtn = document.getElementById('wizard-quick-edit-btn');
const quickEditPanel = document.getElementById('quick-edit-panel');
const quickEditInput = document.getElementById('quick-edit-input');
const quickEditApplyBtn = document.getElementById('quick-edit-apply');
const quickEditBackBtn = document.getElementById('quick-edit-back');
const quickEditPremiumToggle = document.getElementById('quick-edit-premium-toggle');

// (The per-step Next/Back buttons are gone — the 4-pane wizard is now a single
// configure view with one sticky primary action.)

// Auth elements
const loginBtn = document.getElementById('login-btn');
const authModal = document.getElementById('auth-modal');
const closeModalBtn = document.getElementById('close-modal-btn');
const loginForm = document.getElementById('login-form');
const signupForm = document.getElementById('signup-form');
const loginError = document.getElementById('login-error');
const loginResendBlock = document.getElementById('login-resend-block');
const loginResendBtn = document.getElementById('login-resend-btn');
const loginResendMessage = document.getElementById('login-resend-message');
const signupError = document.getElementById('signup-error');
const authModalTitle = document.getElementById('auth-modal-title');
const authSwitchBtn = document.getElementById('auth-switch-btn');
const authSwitchText = document.getElementById('auth-switch-text');
const signupSuccess = document.getElementById('signup-success');
const signupSuccessEmail = document.getElementById('signup-success-email');
const successCloseBtn = document.getElementById('success-close-btn');
const signupEmailExists = document.getElementById('signup-email-exists');
const signupEmailExistsMessage = document.getElementById('signup-email-exists-message');
const emailExistsSigninBtn = document.getElementById('email-exists-signin-btn');
const emailExistsResendBtn = document.getElementById('email-exists-resend-btn');
const emailExistsMagicLinkBtn = document.getElementById('email-exists-magic-link-btn');
const authFormsSection = document.getElementById('auth-forms-section');
const confirmEmailRequired = document.getElementById('confirm-email-required');
const confirmEmailFeatureName = document.getElementById('confirm-email-feature-name');
const confirmEmailAddress = document.getElementById('confirm-email-address');
const confirmEmailMessage = document.getElementById('confirm-email-message');
const confirmEmailResendBtn = document.getElementById('confirm-email-resend-btn');
const confirmEmailCloseBtn = document.getElementById('confirm-email-close-btn');
const authButtons = document.getElementById('auth-buttons');
const userMenu = document.getElementById('user-menu');
const userMenuBtn = document.getElementById('user-menu-btn');
const userDropdown = document.getElementById('user-dropdown');
const userEmailDisplay = document.getElementById('user-email-display');
const logoutBtn = document.getElementById('logout-btn');

// Token / payment elements
const tokensDisplay = document.getElementById('tokens-display');
const tokensCount = document.getElementById('tokens-count');
const subscriptionUsageDisplay = document.getElementById('subscription-usage-display');
const subscriptionUsageRemaining = document.getElementById('subscription-usage-remaining');
const subscriptionUsageLimit = document.getElementById('subscription-usage-limit');
const buyTokensBtn = document.getElementById('buy-tokens-btn');
const buyTokensModal = document.getElementById('buy-tokens-modal');
const closeBuyTokensModalBtn = document.getElementById('close-buy-tokens-modal-btn');
const modalTokensCount = document.getElementById('modal-tokens-count');
const tokenPacksContainer = document.getElementById('token-packs');

// Generic alert modal elements
const alertModal = document.getElementById('alert-modal');
const alertModalTitle = document.getElementById('alert-modal-title');
const alertModalMessage = document.getElementById('alert-modal-message');
const alertModalCloseBtn = document.getElementById('alert-modal-close');
const alertModalOkBtn = document.getElementById('alert-modal-ok');

// Generic confirm modal elements
const confirmModal = document.getElementById('confirm-modal');
const confirmModalTitle = document.getElementById('confirm-modal-title');
const confirmModalMessage = document.getElementById('confirm-modal-message');
const confirmModalCloseBtn = document.getElementById('confirm-modal-close');
const confirmModalCancelBtn = document.getElementById('confirm-modal-cancel');
const confirmModalConfirmBtn = document.getElementById('confirm-modal-confirm');

// Error message management
function showItemsSelectionError() {
    if (!itemsSelectionError) return;
    itemsSelectionError.classList.remove('hidden');

    // On mobile the Items section is a collapsed row, so revealing an error
    // inside it would be invisible — pressing Generate would appear to do
    // nothing at all. Open the section and scroll the error into view.
    const section = document.getElementById('configure-items');
    if (section) {
        if (typeof setConfigureSectionOpen === 'function') {
            setConfigureSectionOpen(section, true);
        }
        requestAnimationFrame(() => {
            itemsSelectionError.scrollIntoView({ behavior: 'smooth', block: 'center' });
        });
    }
}

function hideItemsSelectionError() {
    if (itemsSelectionError) {
        itemsSelectionError.classList.add('hidden');
    }
}
const apiKeyInput = document.getElementById('api-key');
const toggleKeyVisibilityBtn = document.getElementById('toggle-key-visibility-btn');
const replicateApiKeyInput = document.getElementById('replicate-api-key');
const toggleReplicateKeyVisibilityBtn = document.getElementById('toggle-replicate-key-visibility-btn');
const authActionBtn = document.getElementById('auth-action-btn');

// State variables
let currentUploadedImage = null;
let lastGeneratedImageUrl = null; // Most recently successfully generated image
let currentRoomType = null;
let generatedDesigns = [];

// Design history: ordered list of every image the user has seen as a "design"
// in the current session — starting with the original upload, then each
// successful generation. Users click a thumbnail to revisit one and use it
// as the source for the next regenerate.
//   { id, imageUrl, label, isOriginal }
let designHistory = [];
/** When the in-flight generation began — for generation_succeeded's duration. */
let generationStartedAt = 0;

/**
 * What to tell the user when the server answers 429.
 * Only the monthly premium cap reports a `limit`. Every other 429 — the daily
 * free-design cap, a burst rate limit — carries its own explanation, and
 * calling those a "monthly limit" told users something untrue.
 */
function quotaErrorMessage(error) {
    const body = error?.quota;
    if (body && body.limit == null && typeof body.error === 'string' && body.error) {
        return body.error;
    }
    const limit = body?.limit ?? subscriptionUsage.limit ?? 50;
    return `You've reached your monthly limit of ${limit} image generations. ` +
        `Your quota will reset at the start of next month.`;
}

/** Mark the start of a generation attempt for the funnel. */
function trackGenerationStarted(kind, tier) {
    generationStartedAt = Date.now();
    track('generation_started', { kind, tier, signed_in: !!currentUser });
}

/** Record a failed generation. `error.code` is a short app code, never user text. */
function trackGenerationFailed(kind, error) {
    generationStartedAt = 0;
    track('generation_failed', { kind, reason: error?.code || 'ERROR', signed_in: !!currentUser });
}

let selectedHistoryId = null; // explicit user pick; null = use the latest entry
let compareWithId = null; // the version on the slider's before side; null = the original photo
let historyExpanded = false; // "+N more" opened in the versions grid
let upscalingId = null; // the version being upscaled, while it runs
let selectedRoomItems = new Set(); // Track selected room items
let furnishedOption = null; // Track furnished room option - no default selection
let selectedDesignStyle = null; // Track selected interior design style (null = no style change requested)
// "Your photo" (src/referenceStyle.js): the room whose look to match, as a
// small JPEG data URL, and four colors from it for the Colors section.
let referencePhoto = null;
let referencePhotoColors = [];

/** The chosen style: a catalogue style, or "Your photo" once one is picked. */
function currentStyleObj() {
    if (selectedDesignStyle === REFERENCE_STYLE_ID) return referencePhoto ? REFERENCE_STYLE : null;
    return findStyle(selectedDesignStyle);
}
// Colors (src/palettes.js): "From the style", a preset id, or "custom".
let selectedPaletteId = STYLE_PALETTE_ID;
let customPaletteHexes = [];
// "All styles" opened on the configure screen (otherwise only the popular ones).
let allStylesShown = false;
let isRoomActuallyEmpty = true; // Track if the uploaded room is actually empty

// Cached feng shui analyses keyed by image source (data URI or URL).
const fengShuiAnalysisCache = new Map();
// Active analysis shown in the modal (for apply action).
let currentFengShuiContext = null;
/** The report being asked for, so a late answer doesn't replace a newer one. */
let currentFengShuiRequest = null;

// Confirm dialog state
let confirmResolve = null;
// Wizard step (1–4). Step 0 = upload screen (no image yet).
let currentWizardStep = 0;

// API is now handled server-side - no client keys needed

// Example design - in a real implementation, this would be an AI-generated version of the user's uploaded room
// NOTE: In an actual implementation, this would be the same room with a new furniture layout
// For this demo, we're using a sample image to simulate the concept
const sampleAIGeneratedImages = {
    empty: [
        'https://images.unsplash.com/photo-1600607687920-4e2a09cf159d?q=80&w=2070',
        'https://images.unsplash.com/photo-1598928506311-c55ded91a20c?q=80&w=2070',
        'https://images.unsplash.com/photo-1615529328331-f8917597711f?q=80&w=2070'
    ],
    furnished: [
        'https://images.unsplash.com/photo-1616594039964-ae9021a400a0?q=80&w=2070',
        'https://images.unsplash.com/photo-1583847268964-b28dc8f51f92?q=80&w=2087',
        'https://images.unsplash.com/photo-1531973576160-7125cd663d86?q=80&w=2070'
    ]
};

// Design style names based on room type
const designStyles = {
    empty: [
        "Modern Minimalist",
        "Cozy Scandinavian",
        "Contemporary Industrial"
    ],
    furnished: [
        "Optimized Layout",
        "Added Accent Pieces",
        "Complete Makeover"
    ]
};

// Design descriptions based on room type
const designDescriptions = {
    empty: [
        "Clean lines with essential furniture pieces. Neutral color palette with subtle accent colors.",
        "Warm and inviting space with natural wood elements and soft textures.",
        "Bold contrast with metal accents, exposed elements, and functional furniture."
    ],
    furnished: [
        "Rearranged existing furniture for better flow and functionality. Optimized for your space.",
        "Kept your core furniture pieces and added strategic accent items to enhance the look.",
        "Comprehensive redesign with new furniture arrangement and style elements."
    ]
};

// Custom inline SVG icons for items that don't have a good Feather equivalent.
// Each is a 24x24 stroke-based icon (matches Feather's visual weight).
const customItemSvgs = {
    sofa: `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 14v-3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v3"/><path d="M17 14v-3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v3"/><path d="M3 14h18v4a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/><path d="M7 14v-3a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v3"/><path d="M5 19v2"/><path d="M19 19v2"/></svg>`,
    chairs: `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 4v10"/><path d="M17 4v10"/><path d="M5 14h14"/><path d="M7 18l-1 3"/><path d="M17 18l1 3"/><path d="M7 14v4h10v-4"/></svg>`,
    bed: `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 18V8"/><path d="M21 18v-5a3 3 0 0 0-3-3H9v6"/><path d="M3 14h18"/><path d="M3 18h18"/><rect x="5" y="10" width="3" height="3" rx="1"/></svg>`,
    rug: `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="6" width="18" height="12" rx="2"/><path d="M3 9h18"/><path d="M3 15h18"/><path d="M6 6v-2"/><path d="M18 6v-2"/><path d="M6 20v-2"/><path d="M18 20v-2"/></svg>`,
    plants: `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22v-9"/><path d="M12 13c0-3 2-6 5-6-1 3-2 6-5 6z"/><path d="M12 13c0-3-2-6-5-6 1 3 2 6 5 6z"/><path d="M12 9c0-2 1-4 3-4-0 2-1 4-3 4z"/><path d="M7 22h10l-1-5H8z"/></svg>`,
    pillows: `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 7c0-1 1-2 2-2h10c1 0 2 1 2 2v10c0 1-1 2-2 2H7c-1 0-2-1-2-2z"/><path d="M7 5l-1-1"/><path d="M17 5l1-1"/><path d="M7 19l-1 1"/><path d="M17 19l1 1"/></svg>`
};


// Interior design styles (src/styleCatalog.js): the grid on the configure
// screen, and what each one tells the model.
const interiorDesignStyles = DESIGN_STYLES;

// AI prompt templates for different room types - simplified for clarity
const aiPrompts = {
    empty: "Add furniture to this room. Match the style: ",
    furnished: "Rearrange furniture in this room. Match the style: "
};

// Fallback images for when API calls fail
const fallbackImages = {
    empty: [
        'https://images.unsplash.com/photo-1600607687920-4e2a09cf159d?q=80&w=2070',
        'https://images.unsplash.com/photo-1598928506311-c55ded91a20c?q=80&w=2070',
        'https://images.unsplash.com/photo-1615529328331-f8917597711f?q=80&w=2070'
    ],
    furnished: [
        'https://images.unsplash.com/photo-1616594039964-ae9021a400a0?q=80&w=2070',
        'https://images.unsplash.com/photo-1583847268964-b28dc8f51f92?q=80&w=2087',
        'https://images.unsplash.com/photo-1531973576160-7125cd663d86?q=80&w=2070'
    ]
};

// Replicate API constants (PROXY_SERVER_URL defined at top)
const REPLICATE_API_URL = `${PROXY_SERVER_URL}/replicate/predictions`;
const REPLICATE_POLL_URL = `${PROXY_SERVER_URL}/replicate/poll`;
const OPENAI_IMAGE_EDIT_URL = `${PROXY_SERVER_URL}/openai/image-edit`;
const FENG_SHUI_API_URL = `${PROXY_SERVER_URL}/api/feng-shui`;
const IDENTIFY_REGION_URL = `${PROXY_SERVER_URL}/api/identify-region`;
const SHOP_PIECES_URL = `${PROXY_SERVER_URL}/api/shop/pieces`;
const STRUCTURE_CHECK_URL = `${PROXY_SERVER_URL}/api/structure-check`;
const SEGMENT_URL = `${PROXY_SERVER_URL}/api/segment`;
const REPLICATE_MODEL_VERSION = 'stability-ai/stable-diffusion-3.5-large'; // Example version, check replicate for latest/best

function setHeaderActionsEnabled(enabled) {
    for (const id of ['layout-editor-btn', 'woodworking-editor-btn', 'login-btn']) {
        const el = document.getElementById(id);
        if (!el) continue;
        el.disabled = !enabled;
        if (enabled) el.removeAttribute('aria-busy');
        else el.setAttribute('aria-busy', 'true');
    }
}

function setupProtectedHeaderActions() {
    const layoutEditorBtn = document.getElementById('layout-editor-btn');
    if (layoutEditorBtn) {
        layoutEditorBtn.addEventListener('click', (e) => {
            if (!requireEmailConfirmedForFeature('the layout editor')) {
                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation();
            }
        }, true);
    }
    const woodworkingBtn = document.getElementById('woodworking-editor-btn');
    if (woodworkingBtn) {
        woodworkingBtn.addEventListener('click', (e) => {
            if (!requireEmailConfirmedForFeature('the woodworking editor')) {
                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation();
            }
        }, true);
    }
}

/** Load GA4 when a Measurement ID is configured (via /api/config). No-op if unset. */
function initGoogleAnalytics(measurementId) {
    const id = typeof measurementId === 'string' ? measurementId.trim() : '';
    if (!id || !/^G-[A-Z0-9]+$/i.test(id) || typeof window.gtag === 'function') return;

    window.dataLayer = window.dataLayer || [];
    window.gtag = function gtag() {
        window.dataLayer.push(arguments);
    };
    window.gtag('js', new Date());
    window.gtag('config', id);
    flushAnalytics();

    const script = document.createElement('script');
    script.async = true;
    script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(id)}`;
    document.head.appendChild(script);
}

// ── Starting fast: what the last visit knew ─────────────────────────────────
// /api/config is public (the Supabase URL and anon key, prices, switches) and
// rarely changes, so the last copy starts the sign-in client at once; a fresh
// copy replaces it when the server answers. Credits and plan from the last
// visit fill the header until the server confirms them.

const APP_CONFIG_CACHE_KEY = 'decorait:app-config';
const ACCOUNT_CACHE_KEY = 'decorait:account';

function readCache(key) {
    try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; }
}
function writeCache(key, value) {
    try {
        if (value == null) localStorage.removeItem(key);
        else localStorage.setItem(key, JSON.stringify(value));
    } catch { /* private mode or full: the next load just waits for the server */ }
}

/** Put a config (cached or fresh) to work. Safe to run more than once. */
function applyAppConfig(config) {
    appConfig = config;
    initGoogleAnalytics(appConfig.gaMeasurementId);
    initOAuthButtons(appConfig.oauthProviders);
    // Populate purchase UI from config
    renderTokenPacks(appConfig.tokenPacks);
    syncRearrangeAvailable();
    // A restored result may already be on screen; give it the store links.
    renderShopLook();
}

async function fetchAppConfig() {
    const response = await fetch(`${PROXY_SERVER_URL}/api/config`);
    if (!response.ok) throw Object.assign(new Error(`Config fetch failed (${response.status})`), { status: response.status });
    return response.json();
}

/** Credits and plan, as the server last said, for this account only. */
function rememberAccount() {
    if (!currentUser) return writeCache(ACCOUNT_CACHE_KEY, null);
    writeCache(ACCOUNT_CACHE_KEY, { userId: currentUser.id, tokens: userTokens, subscriber: userHasSubscription });
}

/** True once the server has said this account's credits and plan (or the last visit did). */
let accountKnown = false;

function prefillAccountFromCache() {
    const cached = readCache(ACCOUNT_CACHE_KEY);
    if (!cached || cached.userId !== currentUser?.id) return;
    userTokens = Number(cached.tokens) || 0;
    userHasSubscription = cached.subscriber === true;
    window.__decoraitHasSubscription = userHasSubscription;
    accountKnown = true;
}

/** Credits and plan, together; the saved floor plan is read alongside without holding anything up. */
async function loadAccountDetails() {
    fetchSavedLayout();
    await Promise.all([fetchUserTokens(), fetchUserSubscription()]);
    accountKnown = true;
    rememberAccount();
    updateAuthUI();
}

// Initialize app: config, Supabase client, and auth state. The header shows
// who's signed in as soon as the stored session is read (no network); credits
// and plan follow. The returned promise settles once those are known too,
// since Generate's gate needs them.
async function initializeApp() {
    authInitError = null;
    authReady = false;
    setHeaderActionsEnabled(false);
    try {
        const configRequest = fetchAppConfig();
        const cached = readCache(APP_CONFIG_CACHE_KEY);
        if (cached?.supabaseUrl && cached?.supabaseAnonKey) {
            applyAppConfig(cached);
            configRequest.then((fresh) => {
                writeCache(APP_CONFIG_CACHE_KEY, fresh);
                // The sign-in client keeps the keys it started with; new ones apply next load.
                applyAppConfig(fresh);
            }).catch((err) => console.warn('[config] refresh failed; using the last copy:', err));
        } else {
            let fresh;
            try {
                fresh = await configRequest;
            } catch (err) {
                authInitError = 'Could not load app configuration. Make sure the server is running, then refresh.';
                throw err;
            }
            writeCache(APP_CONFIG_CACHE_KEY, fresh);
            applyAppConfig(fresh);
        }

        if (!appConfig.supabaseUrl || !appConfig.supabaseAnonKey) {
            authInitError = 'Sign-in is not configured on the server (missing Supabase keys).';
            console.error('[auth] /api/config did not return supabaseUrl and supabaseAnonKey');
            return;
        }

        supabase = createClient(appConfig.supabaseUrl, appConfig.supabaseAnonKey, {
            auth: { detectSessionInUrl: takeSignInFromAddress },
        });
        if (supabase) {
            // Expose for isolated modules (e.g. woodworking editor) that need auth without coupling to main.js internals.
            window.__decoraitSupabase = supabase;
            const { data: { session } } = await supabase.auth.getSession();
            if (session) {
                currentUser = session.user;
                currentSession = session;
                prefillAccountFromCache();
            }
            // Who's signed in is known: the header says so now.
            authReady = true;
            updateAuthUI();
            if (session) {
                noteOAuthReturn(session.user);
                await loadAccountDetails();
            } else {
                rememberAccount(); // signed out: forget the last account's credits
                // Back from a sign-in that didn't finish: say so.
                noteOAuthReturn(null);
                // Signed out: find out whether this device still has its
                // pre-signup generation. Also issues the device cookie, so the
                // id is already stable by the time they press Generate.
                if (appConfig.anonGenerationsEnabled) await refreshAnonStatus();
            }
            supabase.auth.onAuthStateChange(async (event, session) => {
                // The session just read above, announced again on subscribing.
                if (event === 'INITIAL_SESSION') return;
                const sameUser = !!session && session.user?.id === currentUser?.id;
                currentUser = session?.user ?? null;
                currentSession = session ?? null;
                // A refreshed token changes nothing the header shows.
                if (event === 'TOKEN_REFRESHED' && sameUser) return;
                if (!sameUser) endEditorSessions();
                if (session) {
                    anonGenerationsRemaining = 0;
                    if (!sameUser) {
                        accountKnown = false;
                        prefillAccountFromCache();
                    }
                    updateAuthUI(); // signed in: the header says so before the details arrive
                    await loadAccountDetails();
                    // Signed in with the editor open: tap to select works now.
                    if (maskEditor && !maskEditor.hasSegments() && maskEditor.outlines !== 'loading') attachSegments(maskEditor);
                } else {
                    userTokens = 0;
                    userHasSubscription = false;
                    window.__decoraitHasSubscription = false;
                    accountKnown = false;
                    rememberAccount();
                    if (appConfig?.anonGenerationsEnabled) await refreshAnonStatus();
                }
                updateAuthUI();
            });
            window.__decoraitGetLayoutStateToRestore = function () {
                const s = savedLayoutState;
                const id = savedLayoutId;
                const name = savedLayoutName;
                savedLayoutState = null;
                savedLayoutId = null;
                savedLayoutName = null;
                if (s == null) return null;
                return { state: s, layoutId: id || undefined, name: name || 'Untitled layout' };
            };

            // Handle Stripe payment redirect
            const urlParams = new URLSearchParams(window.location.search);
            const paymentStatus = urlParams.get('payment');
            if (paymentStatus === 'success') {
                const sessionId = urlParams.get('session_id');
                // Strip the params before any async work so a refresh can't re-trigger.
                window.history.replaceState({}, document.title, window.location.pathname);
                verifyCheckoutAndCredit(sessionId);
            } else if (paymentStatus === 'cancelled') {
                takeUpgradeReturn(); // nothing to resume
                showToastMessage('Payment cancelled. Nothing was charged.', 'info');
                window.history.replaceState({}, document.title, window.location.pathname);
            }

            // Handle subscription redirect
            const subscriptionStatus = urlParams.get('subscription');
            if (subscriptionStatus === 'success') {
                // Poll until the webhook has activated the subscription
                let attempts = 0;
                const checkSub = async () => {
                    attempts++;
                    await fetchUserSubscription();
                    if (userHasSubscription) {
                        track('purchase', { item: 'subscription' });
                        await fetchSubscriptionUsage();
                        syncDefaultModelToggles();
                        resumeAfterUpgrade('Your plan is active.');
                    } else if (attempts < 6) {
                        setTimeout(checkSub, 2000);
                    } else {
                        // Paid, but the webhook hasn't landed yet. Still a
                        // purchase — and worth seeing how often this happens.
                        track('purchase', { item: 'subscription', activation: 'pending' });
                        showToastMessage('Subscription received! Access may take a moment to activate.', 'info');
                    }
                };
                setTimeout(checkSub, 1000);
                window.history.replaceState({}, document.title, window.location.pathname);
            } else if (subscriptionStatus === 'cancelled') {
                takeUpgradeReturn(); // nothing to resume
                showToastMessage('Checkout cancelled. Nothing was charged.', 'info');
                window.history.replaceState({}, document.title, window.location.pathname);
            }
        }
    } catch (err) {
        console.error('Error initializing app:', err);
        reportError(err);
        if (!authInitError) {
            authInitError = 'Could not start sign-in. Please refresh and try again.';
        }
    } finally {
        authReady = true;
        updateAuthUI();
    }
}

// ── Token helpers ──────────────────────────────────────────────────────────────

async function fetchUserTokens() {
    if (!currentUser || !currentSession) return;
    try {
        const res = await fetch(`${PROXY_SERVER_URL}/api/credits`, {
            headers: { Authorization: `Bearer ${currentSession.access_token}` }
        });
        if (res.ok) {
            const data = await res.json();
            userTokens = data.credits;
            updateTokensDisplay();
        }
    } catch (err) {
        console.error('fetchUserTokens error:', err);
    }
}

async function fetchUserSubscription() {
    if (!currentUser || !currentSession) return;
    try {
        const res = await fetch(`${PROXY_SERVER_URL}/api/subscription`, {
            headers: { Authorization: `Bearer ${currentSession.access_token}` }
        });
        if (res.ok) {
            const data = await res.json();
            userHasSubscription = data.isActive === true;
        }
    } catch (err) {
        console.error('fetchUserSubscription error:', err);
    }
    // Expose to the floor plan editor via the window bridge
    window.__decoraitHasSubscription = userHasSubscription;

    // Pull monthly usage so the badge can render up-to-date counts.
    if (userHasSubscription) {
        await fetchSubscriptionUsage();
    } else {
        updateSubscriptionUsageDisplay();
    }
}

/** Fetch the current month's image-generation usage for subscribers. */
async function fetchSubscriptionUsage() {
    if (!currentUser || !currentSession) return;
    try {
        const res = await fetch(`${PROXY_SERVER_URL}/api/subscription/usage`, {
            headers: { Authorization: `Bearer ${currentSession.access_token}` }
        });
        if (res.ok) {
            const data = await res.json();
            subscriptionUsage = {
                used: data.used ?? 0,
                limit: data.limit ?? 50,
                remaining: data.remaining ?? 0,
            };
            updateSubscriptionUsageDisplay();
        }
    } catch (err) {
        console.error('fetchSubscriptionUsage error:', err);
    }
}

function updateTokensDisplay() {
    if (tokensCount) tokensCount.textContent = userTokens;
    if (modalTokensCount) modalTokensCount.textContent = userTokens;
    // Turn badge red when running low
    if (tokensDisplay) {
        tokensDisplay.classList.toggle('tokens-low', userTokens === 0);
    }
    syncDefaultModelToggles();
}

/** Render the subscriber monthly usage badge. Hidden for non-subscribers. */
function updateSubscriptionUsageDisplay() {
    if (!subscriptionUsageDisplay) return;
    if (!userHasSubscription) {
        subscriptionUsageDisplay.classList.add('hidden');
        return;
    }
    subscriptionUsageDisplay.classList.remove('hidden');
    const { used, limit, remaining } = subscriptionUsage;
    if (subscriptionUsageRemaining) subscriptionUsageRemaining.textContent = remaining;
    if (subscriptionUsageLimit) subscriptionUsageLimit.textContent = limit;
    // Purchased token packs act as overflow once the monthly quota is spent.
    let extraEl = document.getElementById('subscription-usage-extra');
    if (userTokens > 0) {
        if (!extraEl) {
            extraEl = document.createElement('span');
            extraEl.id = 'subscription-usage-extra';
            extraEl.className = 'subscription-usage-extra';
            subscriptionUsageDisplay.appendChild(extraEl);
        }
        extraEl.textContent = `+${userTokens}`;
    } else if (extraEl) {
        extraEl.remove();
    }
    // Only "empty" when the monthly quota AND any purchased overflow are gone.
    const fullyEmpty = remaining <= 0 && userTokens <= 0;
    subscriptionUsageDisplay.classList.toggle('subscription-usage-empty', fullyEmpty);
    subscriptionUsageDisplay.classList.toggle('subscription-usage-low', !fullyEmpty && remaining > 0 && remaining < 10);
    const extraNote = userTokens > 0 ? ` (+${userTokens} purchased)` : '';
    subscriptionUsageDisplay.title = `${used} of ${limit} image generations used this month${extraNote} — click to buy more`;
    syncDefaultModelToggles();
}

/**
 * Check whether the user has tokens available before starting generation.
 * Returns true if generation may proceed, false otherwise (shows buy modal).
 */
/**
 * The action a user was attempting when a gate interrupted them. Replayed once
 * they finish signing in, so the gate costs them a form — not their work.
 */
let pendingGatedAction = null;

export function setPendingGatedAction(fn) {
    pendingGatedAction = typeof fn === 'function' ? fn : null;
}

/** Run whatever the user was trying to do before auth interrupted them. */
function resumePendingGatedAction() {
    if (!pendingGatedAction) return;
    const action = pendingGatedAction;
    pendingGatedAction = null;
    // Let auth state settle before replaying the action.
    setTimeout(() => { try { action(); } catch (err) { console.error(err); } }, 150);
}

// How many pre-signup generations this device has left, per the server.
// Refreshed from /api/anon-status at init and after each anonymous run; the
// server is authoritative, this is only for deciding whether to show the gate.
let anonGenerationsRemaining = 0;

/** Ask the server how many pre-signup generations this device has left. */
async function refreshAnonStatus() {
    if (currentUser) { anonGenerationsRemaining = 0; return; }
    try {
        const res = await fetch(`${PROXY_SERVER_URL}/api/anon-status`, { credentials: 'same-origin' });
        if (!res.ok) { anonGenerationsRemaining = 0; return; }
        const data = await res.json();
        anonGenerationsRemaining = data.enabled ? (data.remaining || 0) : 0;
    } catch {
        // Offline or server down — fall back to the normal sign-up gate.
        anonGenerationsRemaining = 0;
    }
}

/** True when this run can proceed without an account. */
const canGenerateAnonymously = () => !currentUser && anonGenerationsRemaining > 0;

// Lightweight gate for free-model runs: just verify the user is signed in.
// Free generations don't touch the monthly limit so we don't check tokens.
function ensureLoggedIn() {
    if (!currentUser || !currentSession) {
        // A first-time visitor gets one generation before we ask for anything:
        // the product has to prove itself before it can ask for an account.
        if (canGenerateAnonymously()) return true;
        // Someone hitting this gate has almost always never had an account —
        // showing them a Sign In form for an account they don't have was the
        // single worst moment in the funnel.
        showAuthModal('signup');
        return false;
    }
    return true;
}

function hasTokensAvailable() {
    if (!currentUser || !currentSession) {
        showAuthModal('signup');
        return false;
    }
    if (userHasSubscription) {
        // Subscribers are capped at SUBSCRIPTION_MONTHLY_LIMIT (default 50)
        // generations per calendar month. Once that's spent, purchased token
        // packs act as overflow. Block early when both are gone so we don't
        // make the user wait for a server 429.
        if (subscriptionUsage.remaining > 0) return true;
        if (userTokens > 0) return true;
        openUpgrade('monthly-limit');
        return false;
    }
    if (userTokens <= 0) {
        openUpgrade('premium');
        return false;
    }
    return true;
}

/** Which gate a blocked premium action hits: out of tokens, or out of this month's plan. */
function premiumGate() {
    return userHasSubscription ? 'monthly-limit' : 'premium';
}

/** Whether the user can still run a premium (OpenAI) image generation. */
function hasPremiumGenerationsAvailable() {
    if (!currentUser || !currentSession) return false;
    if (userHasSubscription && subscriptionUsage.remaining > 0) return true;
    return userTokens > 0;
}

function showSubscriptionLimitMessage() {
    openUpgrade('monthly-limit');
}

/**
 * Deduct one token after a SUCCESSFUL image generation.
 * Only called on success — failed generations do not consume a token.
 */
async function useTokenAfterSuccess() {
    // Quota is now reserved server-side at the start of each generation
    // request (with refund on failure), so this is a refresh-only call: the
    // server returns the latest counts and the UI updates the badges.
    if (!currentUser || !currentSession) return;
    try {
        const res = await fetch(`${PROXY_SERVER_URL}/api/credits/use`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${currentSession.access_token}`,
                'Content-Type': 'application/json'
            }
        });
        if (res.ok) {
            const data = await res.json();
            if (data.subscription) {
                subscriptionUsage = {
                    used: data.monthlyUsage ?? 0,
                    limit: data.monthlyLimit ?? 50,
                    remaining: data.remaining ?? 0,
                };
                // When the monthly quota is spent, the generation may have been
                // billed to a purchased token pack — refresh that balance too.
                if (subscriptionUsage.remaining <= 0) await fetchUserTokens();
                updateSubscriptionUsageDisplay();
            } else {
                userTokens = data.credits;
                updateTokensDisplay();
            }
        } else {
            // Stale local state — refresh both from server.
            await fetchUserTokens();
            if (userHasSubscription) await fetchSubscriptionUsage();
        }
    } catch (err) {
        console.error('useTokenAfterSuccess error:', err);
        await fetchUserTokens();
        if (userHasSubscription) await fetchSubscriptionUsage();
    }
}

// Fallback packs if /api/config hasn't loaded yet.
const DEFAULT_TOKEN_PACKS = [
    { id: '10', tokens: 10, amount: 499 },
    { id: '20', tokens: 20, amount: 999 },
    { id: '50', tokens: 50, amount: 1999 },
];

/** Render the selectable token-pack cards into the buy-tokens modal. */
function renderTokenPacks(packs) {
    if (!tokenPacksContainer) return;
    const list = (packs && packs.length) ? packs : DEFAULT_TOKEN_PACKS;
    tokenPacksContainer.innerHTML = '';
    list.forEach((pack) => {
        const price = `$${(pack.amount / 100).toFixed(2)}`;
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'token-pack';
        card.dataset.pack = pack.id;
        card.innerHTML =
            `<span class="token-pack-amount">${pack.tokens}</span>` +
            `<span class="token-pack-label">tokens</span>` +
            `<span class="token-pack-price">${price}</span>`;
        card.addEventListener('click', () => handleCheckout(pack.id, card));
        tokenPacksContainer.appendChild(card);
    });
}

async function refreshBuyTokensModalCounts() {
    // Pull the latest counts so the breakdown reflects post-generation state,
    // not the snapshot from when the app loaded. Run both fetches in parallel
    // since they hit unrelated endpoints.
    const tasks = [fetchUserTokens()];
    if (userHasSubscription) tasks.push(fetchSubscriptionUsage());
    try { await Promise.all(tasks); }
    catch (err) { console.error('refreshBuyTokensModalCounts error:', err); }
    renderBuyTokensModalCounts();
}

function renderBuyTokensModalCounts() {
    const monthlyRemaining = userHasSubscription ? (subscriptionUsage?.remaining ?? 0) : 0;
    const purchasedRemaining = userTokens || 0;
    const totalRemaining = monthlyRemaining + purchasedRemaining;
    const countEl = document.getElementById('modal-tokens-count');
    if (countEl) countEl.textContent = totalRemaining;
    const tokensCurrentEl = buyTokensModal?.querySelector('.tokens-current');
    if (!tokensCurrentEl) return;
    tokensCurrentEl.hidden = !currentUser;
    if (userHasSubscription) {
        tokensCurrentEl.innerHTML =
            `You have <strong id="modal-tokens-count">${totalRemaining}</strong> generation${totalRemaining === 1 ? '' : 's'} remaining ` +
            `<span class="tokens-current-breakdown">(${monthlyRemaining} from this month's plan` +
            (purchasedRemaining > 0 ? ` + ${purchasedRemaining} purchased` : '') +
            `).</span>`;
    } else {
        tokensCurrentEl.innerHTML =
            `You have <strong id="modal-tokens-count">${purchasedRemaining}</strong> token${purchasedRemaining === 1 ? '' : 's'} remaining.`;
    }
}

/** The gate the upgrade sheet is showing, while it's open. */
let activeUpgradeGate = null;

/**
 * Open the upgrade sheet for a gate (src/upgrade.js lists them). It says what
 * was blocked, what it costs and what happens after checkout, and shows only
 * the options that unblock it. Signed-out visitors see prices too; buying
 * asks them to make an account first.
 */
function openUpgrade(gate = 'plans') {
    if (typeof gate !== 'string') gate = 'plans'; // when bound straight to a click
    const packs = (appConfig?.tokenPacks && appConfig.tokenPacks.length) ? appConfig.tokenPacks : DEFAULT_TOKEN_PACKS;
    const subscription = appConfig?.subscription || DEFAULT_SUBSCRIPTION;
    const savedDesigns = appConfig?.savedDesigns || DEFAULT_SAVED_DESIGNS;
    const copy = describeGate(gate, { packs, subscription, savedDesigns, isSubscriber: userHasSubscription });
    activeUpgradeGate = copy.gate;
    track('upgrade_shown', { gate: copy.gate, signed_in: !!currentUser });

    if (!buyTokensModal) return;
    const setText = (id, text) => {
        const el = document.getElementById(id);
        if (!el) return;
        const target = el.querySelector('span') || el;
        target.textContent = text || '';
        el.hidden = !text;
    };
    setText('upgrade-title', copy.title);
    setText('upgrade-blocked', copy.blocked);
    setText('upgrade-cost', copy.cost);
    setText('upgrade-next', copy.next);

    const tokensOption = buyTokensModal.querySelector('[data-option="tokens"]');
    const planOption = buyTokensModal.querySelector('[data-option="subscription"]');
    if (tokensOption) tokensOption.hidden = !copy.showTokens;
    if (planOption) planOption.hidden = !copy.showSubscription;
    // The option that unblocks this action comes first, and says so when
    // there is a choice. With nothing blocked (the pricing page) there's no
    // "this" to be best for, so no badge.
    const both = copy.showTokens && copy.showSubscription && !!copy.blocked;
    for (const option of [tokensOption, planOption]) {
        if (!option) continue;
        const recommended = option.dataset.option === copy.recommend;
        option.classList.toggle('is-recommended', recommended && both);
        option.style.order = recommended ? '0' : '1';
        const badge = option.querySelector('.upgrade-recommended');
        if (badge) badge.hidden = !(recommended && both);
    }

    const price = document.getElementById('upgrade-plan-price');
    if (price) price.textContent = formatPrice(subscription.amount);
    const points = document.getElementById('upgrade-plan-points');
    if (points) {
        points.innerHTML = '';
        for (const text of copy.subscriptionPoints) {
            const li = document.createElement('li');
            li.textContent = text;
            points.appendChild(li);
        }
    }
    resetSubscribeButton();

    updateTokensDisplay();
    renderBuyTokensModalCounts();
    if (currentUser) refreshBuyTokensModalCounts();
    renderTokenPacks(appConfig?.tokenPacks);

    buyTokensModal.classList.remove('hidden');
    buyTokensModal.classList.add('show');
    buyTokensModal.style.opacity = '1';
    buyTokensModal.style.visibility = 'visible';
    if (typeof feather !== 'undefined') feather.replace();
}

/** The token balance in the header, and other "buy more" entry points. */
function showBuyTokensModal() {
    openUpgrade('tokens');
}

function hideBuyTokensModal() {
    if (buyTokensModal) {
        buyTokensModal.classList.remove('show');
        buyTokensModal.style.opacity = '';
        buyTokensModal.style.visibility = '';
        buyTokensModal.classList.add('hidden');
    }
    activeUpgradeGate = null;
    // /upgrade is the sheet; closing it there leaves for the home page
    // rather than an empty page with a pricing URL.
    if (currentRoute().name === 'upgrade') {
        navigate('home', {}, { replace: true });
    }
}

/**
 * Note where checkout should bring them back to, and what to pick up there.
 * Returns the path for the server's return address.
 */
function rememberUpgradeReturn() {
    // Paying from /upgrade itself lands on the home page, not the sheet again.
    const path = window.location.pathname === '/upgrade' ? '/' : window.location.pathname;
    saveUpgradeReturn({
        gate: activeUpgradeGate || 'plans',
        path,
        refinement: refinementInput?.value || '',
    });
    return path;
}

/** Signed out at checkout: make the account, then carry on to checkout. */
function requireAccountForCheckout(resume) {
    hideBuyTokensModal();
    setPendingGatedAction(resume);
    showAuthModal('signup');
}

async function handleCheckout(pack, cardEl) {
    if (!pack) return;
    if (!currentUser || !currentSession) {
        const gate = activeUpgradeGate;
        requireAccountForCheckout(() => { openUpgrade(gate || 'tokens'); });
        return;
    }
    const cards = tokenPacksContainer ? Array.from(tokenPacksContainer.children) : [];
    try {
        cards.forEach((c) => { c.disabled = true; });
        if (cardEl) cardEl.classList.add('token-pack--loading');
        track('begin_checkout', { item: `token-pack-${pack}`, gate: activeUpgradeGate || 'plans' });
        const returnTo = rememberUpgradeReturn();
        const res = await fetch(`${PROXY_SERVER_URL}/api/checkout`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${currentSession.access_token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ pack, return_to: returnTo })
        });
        if (res.ok) {
            const { url } = await res.json();
            window.location.href = url;
        } else {
            const body = await res.json().catch(() => ({}));
            throw new Error(body.detail || 'Failed to create checkout session');
        }
    } catch (err) {
        console.error('handleCheckout error:', err);
        showToastMessage(err.message || 'Error starting checkout. Please try again.', 'error');
        cards.forEach((c) => { c.disabled = false; });
        if (cardEl) cardEl.classList.remove('token-pack--loading');
    }
}

/**
 * Deterministically confirm a completed purchase and credit tokens via the
 * server, independent of Stripe webhook timing. Idempotent on the server, so
 * this is safe even if the webhook also fires. Retries while the payment is
 * still settling or the server is cold-starting.
 */
async function verifyCheckoutAndCredit(sessionId) {
    if (!currentUser || !currentSession) return;
    if (!sessionId) {
        // No session id (older checkout link). Fall back to a balance refresh.
        await fetchUserTokens();
        if (userHasSubscription) { await fetchSubscriptionUsage(); }
        showToastMessage('Payment received! Tokens may take a moment to appear.', 'info');
        return;
    }

    showToastMessage('Confirming your purchase…', 'info');

    const maxAttempts = 6;
    let attempt = 0;
    const attemptVerify = async () => {
        attempt++;
        try {
            const res = await fetch(`${PROXY_SERVER_URL}/api/verify-checkout`, {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${currentSession.access_token}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ session_id: sessionId })
            });

            if (res.ok) {
                const data = await res.json();
                userTokens = data.credits;
                updateTokensDisplay();
                if (userHasSubscription) updateSubscriptionUsageDisplay();
                if (data.tokensAdded) track('purchase', { item: 'token-pack', tokens: data.tokensAdded });
                syncDefaultModelToggles();
                resumeAfterUpgrade(`${data.tokensAdded} premium design${data.tokensAdded === 1 ? '' : 's'} added.`);
                return;
            }

            // 409 = payment still settling; retry with backoff.
            if (res.status === 409 && attempt < maxAttempts) {
                setTimeout(attemptVerify, 2000);
                return;
            }

            const body = await res.json().catch(() => ({}));
            throw new Error(body.error || `verify failed (${res.status})`);
        } catch (err) {
            if (attempt < maxAttempts) {
                setTimeout(attemptVerify, 2000);
                return;
            }
            console.error('verifyCheckoutAndCredit error:', err);
            // Last resort: the webhook backup may still credit shortly. Refresh
            // what we can and tell the user how to recover.
            await fetchUserTokens();
            if (userHasSubscription) updateSubscriptionUsageDisplay();
            showToastMessage('Payment received. Your tokens will appear shortly — refresh if they don’t.', 'info');
        }
    };
    attemptVerify();
}

/**
 * Resolves once the photo and versions from the last visit are back on screen
 * (or there were none). Checkout returns with a page load, so anything that
 * resumes work after paying waits for this first.
 */
let markSessionRestored = () => {};
const sessionRestored = new Promise((resolve) => { markSessionRestored = resolve; });

/**
 * Back from a successful checkout: pick up what the gate interrupted. The
 * page they paid from has been reloaded with their design restored; this
 * puts the rest back (premium on, the change they'd typed) and offers to run
 * it with one tap. It doesn't start a paid run on its own: they should see
 * the design come back before spending what they just bought.
 * @param {string} confirmation  what the purchase added, e.g. "10 premium designs added."
 */
async function resumeAfterUpgrade(confirmation) {
    const pending = takeUpgradeReturn();
    if (!pending) {
        showToastMessage(`Payment successful. ${confirmation}`, 'success');
        return;
    }
    track('upgrade_resumed', { gate: pending.gate });
    await sessionRestored;

    switch (pending.gate) {
        case 'premium':
        case 'monthly-limit': {
            if (hasPremiumGenerationsAvailable()) setDefaultModelPref('premium');
            syncDefaultModelToggles();
            if (pending.refinement && refinementInput && !refinementInput.value.trim()) {
                refinementInput.value = pending.refinement;
                refinementInput.dispatchEvent(new Event('input'));
            }
            const onResults = resultsSection && !resultsSection.classList.contains('hidden');
            const onDesign = wizardContainer && !wizardContainer.classList.contains('hidden');
            if (!onResults && !onDesign) {
                showToastMessage(`${confirmation} Premium is on.`, 'success');
                return;
            }
            const hasChange = !!refinementInput?.value.trim();
            showToastMessage(`${confirmation} Premium is on.`, 'success', {
                actionLabel: onResults ? (hasChange ? 'Apply change' : 'New version') : 'Generate',
                onAction: () => (onResults ? regenerateDesigns() : generateDesigns()),
                duration: 15000,
            });
            return;
        }
        case 'library':
            showToastMessage(`${confirmation} Your library now keeps up to ${(appConfig?.savedDesigns || DEFAULT_SAVED_DESIGNS).subscriber} designs.`, 'success', {
                actionLabel: 'Open library',
                onAction: () => openLibrary('designs'),
                duration: 12000,
            });
            return;
        case 'floor-plan':
            showToastMessage(`${confirmation} The full floor plan editor is unlocked.`, 'success');
            return;
        default:
            showToastMessage(`Payment successful. ${confirmation}`, 'success');
    }
}

// ── Subscription ───────────────────────────────────────────────────────────

/** Anything that just shows the options, gate unnamed. */
function showSubscribeModal(gate = 'plans') {
    openUpgrade(typeof gate === 'string' ? gate : 'plans');
}

function resetSubscribeButton() {
    const btn = document.getElementById('tokens-modal-subscribe-btn');
    if (!btn) return;
    const amount = (appConfig?.subscription || DEFAULT_SUBSCRIPTION).amount;
    btn.disabled = false;
    btn.innerHTML = `<span>Subscribe for ${formatPrice(amount)} a month</span>`;
}

async function handleSubscribeCheckout() {
    if (!currentUser || !currentSession) {
        const gate = activeUpgradeGate;
        requireAccountForCheckout(() => { openUpgrade(gate || 'plans'); });
        return;
    }
    const subscribeBtn = document.getElementById('tokens-modal-subscribe-btn');
    try {
        if (subscribeBtn) {
            subscribeBtn.disabled = true;
            subscribeBtn.innerHTML = '<span>Processing...</span>';
        }
        track('begin_checkout', { item: 'subscription', gate: activeUpgradeGate || 'plans' });
        const returnTo = rememberUpgradeReturn();
        const res = await fetch(`${PROXY_SERVER_URL}/api/subscribe`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${currentSession.access_token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ return_to: returnTo })
        });
        if (res.ok) {
            const { url } = await res.json();
            window.location.href = url;
        } else {
            const body = await res.json().catch(() => ({}));
            throw new Error(body.detail || 'Failed to create subscription session');
        }
    } catch (err) {
        console.error('handleSubscribeCheckout error:', err);
        showToastMessage(err.message || 'Error starting subscription. Please try again.', 'error');
        resetSubscribeButton();
    }
}

// Exposed so floorPlanEditor can open the modal
window.__decoraitShowSubscribeModal = () => openUpgrade('floor-plan');
window.__decoraitGetUserId = () => currentUser?.id || null;
window.__decoraitGetAccessToken = () => currentSession?.access_token || null;
/** For the editors' "Sign in" toast buttons. */
window.__decoraitShowAuth = (mode = 'login') => showAuthModal(mode);

/** The shared toast (src/toast.js); the editors use the same one. */
function showToastMessage(message, type, opts) {
    return showToast(message, type, opts);
}

// ── End token helpers ──────────────────────────────────────────────────────────

// ── Feedback widget ────────────────────────────────────────────────────────────
function initFeedbackWidget() {
    const fab = document.getElementById('feedback-fab');
    const modal = document.getElementById('feedback-modal');
    const form = document.getElementById('feedback-form');
    const messageInput = document.getElementById('feedback-message');
    const emailInput = document.getElementById('feedback-email');
    const honeypotInput = document.getElementById('feedback-website');
    const errorEl = document.getElementById('feedback-error');
    const submitBtn = document.getElementById('feedback-submit-btn');
    const successEl = document.getElementById('feedback-success');
    if (!fab || !modal || !form) return;

    const openModal = () => {
        form.classList.remove('hidden');
        successEl.classList.add('hidden');
        errorEl.classList.add('hidden');
        modal.classList.add('show');
        messageInput.focus();
    };
    const closeModal = () => modal.classList.remove('show');

    fab.addEventListener('click', openModal);
    document.getElementById('feedback-close-btn')?.addEventListener('click', closeModal);
    document.getElementById('feedback-done-btn')?.addEventListener('click', closeModal);
    modal.addEventListener('click', (e) => {
        if (e.target === modal) closeModal();
    });

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        errorEl.classList.add('hidden');
        submitBtn.disabled = true;
        submitBtn.textContent = 'Sending…';
        try {
            const headers = { 'Content-Type': 'application/json' };
            if (currentSession?.access_token) headers.Authorization = `Bearer ${currentSession.access_token}`;
            const res = await fetch(`${PROXY_SERVER_URL}/api/feedback`, {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    message: messageInput.value,
                    email: emailInput.value,
                    page: window.location.href,
                    website: honeypotInput?.value || '',
                }),
            });
            if (!res.ok) {
                const data = await res.json().catch(() => ({}));
                throw new Error(data.error || 'Failed to send feedback. Please try again.');
            }
            form.reset();
            form.classList.add('hidden');
            successEl.classList.remove('hidden');
            if (typeof feather !== 'undefined') feather.replace();
        } catch (err) {
            errorEl.textContent = err.message;
            errorEl.classList.remove('hidden');
        } finally {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Send Feedback';
        }
    });
}

/** Another account, or none: nothing of the last one's plans and projects stays in the editors. */
function endEditorSessions() {
    savedLayoutState = null;
    savedLayoutId = null;
    savedLayoutName = null;
    closePlanShare();
    planCompareTurn++;
    closePlanCompare?.();
    FloorPlanEditor?.endSession();
    WoodworkingEditor?.endSession();
    const panel = document.getElementById('my-layouts-panel');
    panel?.classList.remove('show');
    panel?.classList.add('hidden');
    document.getElementById('my-layouts-list')?.replaceChildren();
    layoutsLastCount = 0;
}

async function fetchSavedLayout() {
    if (!currentSession?.access_token) return;
    const userId = currentUser?.id;
    try {
        const res = await fetch(`${PROXY_SERVER_URL}/api/layout`, {
            headers: { Authorization: `Bearer ${currentSession.access_token}` }
        });
        if (res.ok) {
            const data = await res.json();
            if (data.state != null && currentUser?.id === userId) {
                savedLayoutState = data.state;
                savedLayoutId = data.id || null;
                savedLayoutName = data.name || null;
            }
        }
    } catch (e) {
        console.error('Failed to fetch saved layout:', e);
    }
}

/** @returns {Promise<boolean>} whether it was saved; a failure has been shown */
async function handleSaveLayout() {
    if (!currentUser?.email_confirmed_at || !currentSession?.access_token) return false;
    const name = getLayoutNameDisplay();
    await loadFloorPlanEditor();
    // `plan` is the one open now: the save lands on it even if another is opened meanwhile
    const { state, plan } = FloorPlanEditor.getPlan();
    const headers = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${currentSession.access_token}`
    };

    try {
        let targetId = plan.id;
        // A new plan, or a new name: it may be taken
        if (!plan.id || plan.name !== name) {
            const byNameRes = await fetch(
                `${PROXY_SERVER_URL}/api/layouts/by-name?name=${encodeURIComponent(name)}`,
                { headers }
            );
            if (!byNameRes.ok && byNameRes.status !== 404) throw new Error('Failed to save');
            const taken = byNameRes.ok ? (await byNameRes.json().catch(() => null))?.id : null;
            if (taken && taken !== plan.id) {
                const proceed = await showConfirmDialog(
                    `Another layout named "${name}" already exists. Overwrite it? The current saved version will be replaced.`,
                    'Overwrite layout',
                    'Overwrite',
                    'Cancel'
                );
                if (!proceed) return false;
                targetId = taken;
            }
        }

        let previewDataUrl = null;
        if (typeof FloorPlanEditor.getPreviewDataURL === 'function') {
            try {
                previewDataUrl = await FloorPlanEditor.getPreviewDataURL(120);
            } catch (_) {}
        }

        const body = JSON.stringify({ name, state, preview_data_url: previewDataUrl });
        const create = () => fetch(`${PROXY_SERVER_URL}/api/layouts`, { method: 'POST', headers, body });
        let res = targetId
            ? await fetch(`${PROXY_SERVER_URL}/api/layouts/${targetId}`, { method: 'PUT', headers, body })
            : await create();
        // Deleted since it was opened (on another device, say): save it as a new one
        if (targetId && res.status === 404) res = await create();
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Failed to save');
        showLayoutSaveToast('Layout saved.');
        FloorPlanEditor.markSaved(state, plan, { id: data.id || targetId, name });
        refreshLayoutsList(true);
        return true;
    } catch (e) {
        showLayoutSaveToast(`Couldn\u2019t save your layout${e?.message && e.message !== 'Failed to save' ? `: ${e.message}` : '.'}`, true, () => handleSaveLayout());
        return false;
    }
}

function closeMyLayouts() {
    const panel = document.getElementById('my-layouts-panel');
    panel?.classList.remove('show');
    panel?.classList.add('hidden');
}

/** Save the plan as it is, then carry on in a copy of it, to try something else. */
async function copyPlanAsOption() {
    if (!currentUser?.email_confirmed_at || !currentSession?.access_token) return;
    if (window.__decoraitHasSubscription !== true) { openUpgrade('floor-plan'); return; }
    const button = document.getElementById('plan-option-btn'), userId = currentUser.id;
    button.disabled = true;
    try {
        await loadFloorPlanEditor();
        if (!FloorPlanEditor.getPlan().state.walls.length && !FloorPlanEditor.getPlan().state.floors) { showLayoutSaveToast('Draw something first, then copy it.', true); return; }
        const { plan } = FloorPlanEditor.getPlan();
        const renamed = plan.name !== getLayoutNameDisplay();
        if ((!FloorPlanEditor.isSaved() || renamed) && !await handleSaveLayout()) return; // it said why, or they chose not to
        const layouts = await fetchLayouts(true), { optionName } = await import('./planCompare.js');
        const { state } = FloorPlanEditor.getPlan(), from = plan.name, name = optionName(from, layouts.map((l) => l.name), MAX_LAYOUT_NAME_LENGTH);
        const preview = await FloorPlanEditor.getPreviewDataURL(120).catch(() => null);
        if (currentUser?.id !== userId) return; // signed out meanwhile
        const res = await fetch(`${PROXY_SERVER_URL}/api/layouts`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${currentSession.access_token}` },
            body: JSON.stringify({ name, state, preview_data_url: preview }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const { id } = await res.json();
        if (currentUser?.id !== userId) return;
        refreshLayoutsList(true);
        // Drawing went on, or another plan was opened: leave what's on screen
        if (FloorPlanEditor.getPlan().plan !== plan || !FloorPlanEditor.isSaved()) { showLayoutSaveToast(`Copied as “${name}”. It’s in My layouts.`); return; }
        FloorPlanEditor.loadState(state, { id, name });
        setLayoutNameDisplay(name);
        closeMyLayouts();
        showToast(`You’re now in “${name}”. “${from}” stays as it was.`, 'success', { actionLabel: 'Compare', onAction: () => comparePlans(plan.id) });
    } catch (err) {
        console.error('The plan was not copied:', err);
        showLayoutSaveToast('Couldn’t copy the plan.', true, copyPlanAsOption);
    } finally {
        button.disabled = false;
    }
}

let planCompareTurn = 0, closePlanCompare = null;
/** The plan that's open beside another: `otherId`, or an option of the same plan, or the latest. */
async function comparePlans(otherId = null) {
    if (!currentSession?.access_token) return;
    const mine = ++planCompareTurn;
    try {
        const [layouts, { openCompare }] = await Promise.all([fetchLayouts(true), import('./planCompareDialog.js'), loadFloorPlanEditor()]);
        if (mine !== planCompareTurn) return; // signed out, or asked again
        const { plan, state } = FloorPlanEditor.getPlan(), OPEN = plan.id || 'open', name = getLayoutNameDisplay();
        const drawn = state.walls.length > 0 || !!state.floors;
        const plans = [...(drawn ? [{ id: OPEN, name }] : []), ...layouts.filter((l) => !drawn || l.id !== OPEN).map((l) => ({ id: l.id, name: l.name || 'Unnamed' }))];
        if (plans.length < 2) { showLayoutSaveToast('Comparing takes two plans. Press “Try another version” to make a copy, then change the copy.', true); return; }
        const family = (n) => n.replace(/ – Option [A-Z0-9]+$/, ''), rest = plans.slice(1);
        const other = rest.find((p) => p.id === otherId) || rest.find((p) => family(p.name) === family(plans[0].name)) || rest[0];
        closeMyLayouts();
        closePlanCompare?.();
        closePlanCompare = openCompare({
            plans, openId: drawn ? OPEN : null,
            // An option after the plan it came from
            first: / – Option /.test(plans[0].name) && family(other.name) === family(plans[0].name) && other.name < plans[0].name ? [other.id, plans[0].id] : [plans[0].id, other.id],
            load: async (id) => {
                if (drawn && id === OPEN) return state;
                const res = await fetch(`${PROXY_SERVER_URL}/api/layouts/${id}`, { headers: { Authorization: `Bearer ${currentSession?.access_token}` } });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                return (await res.json()).state;
            },
            open: loadLayoutById,
        });
        track('plans_compared');
    } catch (err) {
        console.error('The comparison did not open:', err);
        showLayoutSaveToast('Couldn’t open the comparison. Try again in a moment.', true);
    }
}

const DEFAULT_LAYOUT_NAME = 'Untitled layout';
const MAX_LAYOUT_NAME_LENGTH = 80;

function getLayoutNameDisplay() {
    const el = document.getElementById('layout-name-display');
    if (!el) return DEFAULT_LAYOUT_NAME;
    let t = (el.textContent || '').trim();
    if (!t) return DEFAULT_LAYOUT_NAME;
    if (t.length > MAX_LAYOUT_NAME_LENGTH) {
        t = t.slice(0, MAX_LAYOUT_NAME_LENGTH);
        el.textContent = t;
    }
    return t;
}

function setLayoutNameDisplay(name) {
    const el = document.getElementById('layout-name-display');
    if (!el) return;
    let value = (name && String(name).trim()) || '';
    if (value === DEFAULT_LAYOUT_NAME) value = '';
    if (value.length > MAX_LAYOUT_NAME_LENGTH) {
        value = value.slice(0, MAX_LAYOUT_NAME_LENGTH);
    }
    el.textContent = value;
}

window.__decoraitOnLayoutEditorShown = function (opts) {
    setLayoutNameDisplay(opts?.name || DEFAULT_LAYOUT_NAME);
};

/**
 * Floor plan editor messages use the shared toast (src/toast.js), so a save
 * here looks the same as one anywhere else. A failure can offer "Try again".
 */
function showLayoutSaveToast(message, isError = false, retry = null) {
    showToast(message, isError ? 'error' : 'success', retry ? { actionLabel: 'Try again', onAction: retry } : {});
}

async function fetchLayouts(bustCache = false) {
    if (!currentSession?.access_token) return [];
    try {
        const url = `${PROXY_SERVER_URL}/api/layouts` + (bustCache ? `?_=${Date.now()}` : '');
        const res = await fetch(url, {
            headers: { Authorization: `Bearer ${currentSession.access_token}` },
            ...(bustCache && { cache: 'no-store' })
        });
        if (!res.ok) return [];
        const data = await res.json();
        const layouts = data.layouts;
        return Array.isArray(layouts) ? layouts : (layouts ? [layouts] : []);
    } catch (e) {
        console.error('Failed to fetch layouts:', e);
        return [];
    }
}

/** Small gray placeholder image as data URL when layout has no preview. */
function getLayoutPreviewPlaceholder() {
    const w = 56;
    const h = 42;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#e5e7eb';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#9ca3af';
    ctx.font = '14px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Preview', w / 2, h / 2);
    return canvas.toDataURL('image/jpeg', 0.8);
}

function formatLayoutDate(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    const now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    if (sameDay) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: d.getFullYear() !== now.getFullYear() ? 'numeric' : undefined });
}

/** How many layouts the list showed last, so the placeholders match. */
let layoutsLastCount = 0;

function refreshLayoutsList(bustCache = false) {
    const listEl = document.getElementById('my-layouts-list');
    if (!listEl) return;
    listEl.innerHTML = placeholderMarkup('layout-row', { count: layoutsLastCount, label: 'Loading your layouts…' });
    const userId = currentUser?.id;
    const links = planLinks().catch(() => new Map()); // the list is no worse without them
    Promise.all([fetchLayouts(bustCache), links]).then(([layouts, shared]) => {
        if (currentUser?.id !== userId) return; // signed out meanwhile
        layoutsLastCount = layouts.length;
        listEl.innerHTML = '';
        if (layouts.length === 0) {
            listEl.innerHTML = '<p class="my-layouts-empty">No saved layouts yet. Use Save to create one.</p>';
            return;
        }
        layouts.forEach(layout => {
            const row = document.createElement('div');
            row.className = 'my-layouts-item';
            row.dataset.layoutId = layout.id;
            const topRow = document.createElement('div');
            topRow.className = 'my-layouts-item-top';
            const nameCell = document.createElement('div');
            nameCell.className = 'my-layouts-item-name-cell';
            const name = document.createElement('span');
            name.className = 'my-layouts-item-name';
            name.textContent = layout.name || 'Unnamed';
            const meta = document.createElement('span');
            meta.className = 'my-layouts-item-meta';
            meta.textContent = formatLayoutDate(layout.updated_at);
            nameCell.append(name, meta);
            const previewCell = document.createElement('div');
            previewCell.className = 'my-layouts-item-preview-cell';
            const img = document.createElement('img');
            img.className = 'my-layouts-item-preview';
            img.alt = '';
            img.loading = 'lazy';
            if (layout.preview_data_url && layout.preview_data_url.startsWith('data:')) {
                img.src = layout.preview_data_url;
            } else {
                img.src = getLayoutPreviewPlaceholder();
            }
            img.onerror = function () {
                this.src = getLayoutPreviewPlaceholder();
            };
            previewCell.appendChild(img);
            topRow.append(nameCell, previewCell);
            const actions = document.createElement('div');
            actions.className = 'my-layouts-item-actions';
            const loadBtn = document.createElement('button');
            loadBtn.type = 'button';
            loadBtn.className = 'my-layouts-load-btn';
            loadBtn.textContent = 'Load';
            loadBtn.setAttribute('aria-label', 'Load this floor plan into the editor');
            loadBtn.addEventListener('click', () => loadLayoutById(layout.id));
            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'my-layouts-delete-btn';
            delBtn.textContent = 'Delete';
            delBtn.setAttribute('aria-label', 'Remove this layout from your saved layouts');
            delBtn.addEventListener('click', () => deleteLayoutById(layout.id));
            actions.append(loadBtn, delBtn);
            const share = shared.get(layout.id);
            if (share) {
                const line = document.createElement('div');
                line.append(`Shared, ${share.views} view${share.views === 1 ? '' : 's'} · `);
                const stopBtn = document.createElement('button');
                stopBtn.type = 'button';
                stopBtn.className = 'text-btn share-stop-btn';
                stopBtn.textContent = 'Stop sharing';
                stopBtn.setAttribute('aria-label', `Turn off the link to ${layout.name || 'this layout'}`);
                stopBtn.addEventListener('click', async () => {
                    stopBtn.disabled = true;
                    try { await stopPlanLink(share.id); refreshLayoutsList(); } catch (err) { stopBtn.disabled = false; showLayoutSaveToast(err.message, true); }
                });
                line.append(stopBtn);
                meta.append(line);
            }
            row.append(topRow, actions);
            listEl.appendChild(row);
        });
        if (typeof feather !== 'undefined') feather.replace();
    }).catch(() => {
        listEl.innerHTML = '<p class="my-layouts-empty">Couldn\u2019t load your layouts. Try again in a moment.</p>';
    });
}

async function loadLayoutById(id) {
    if (!currentSession?.access_token) return;
    const userId = currentUser?.id;
    try {
        const res = await fetch(`${PROXY_SERVER_URL}/api/layouts/${id}`, {
            headers: { Authorization: `Bearer ${currentSession.access_token}` }
        });
        if (!res.ok) throw new Error('Failed to load layout');
        const data = await res.json();
        await loadFloorPlanEditor();
        if (!await FloorPlanEditor.confirmReplace()) return;
        if (currentUser?.id !== userId) return; // signed out meanwhile
        FloorPlanEditor.loadState(data.state, { id, name: data.name || DEFAULT_LAYOUT_NAME });
        setLayoutNameDisplay(data.name || DEFAULT_LAYOUT_NAME);
        showLayoutSaveToast('Layout loaded.');
        const panel = document.getElementById('my-layouts-panel');
        panel?.classList.remove('show');
        panel?.classList.add('hidden');
    } catch (e) {
        showLayoutSaveToast('Couldn\u2019t open that layout. Check your connection and try again.', true, () => loadLayoutById(id));
    }
}

/** An empty plan to draw in. The saved ones stay as they are. */
async function startNewLayout() {
    await loadFloorPlanEditor();
    if (await FloorPlanEditor.startNew()) closeMyLayouts();
}

async function deleteLayoutById(id) {
    if (!currentSession?.access_token) return;
    const proceed = await showConfirmDialog(
        'Delete this saved layout, and any renders of it kept on this device? This cannot be undone.',
        'Delete layout',
        'Delete',
        'Cancel'
    );
    if (!proceed) return;
    try {
        const res = await fetch(`${PROXY_SERVER_URL}/api/layouts/${id}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${currentSession.access_token}` }
        });
        if (!res.ok) throw new Error('Failed to delete');
        if (FloorPlanEditor) FloorPlanEditor.forgetSaved(id);
        else import('./room3d/renders.js').then(({ planKeyOf, removeRenders }) => removeRenders(planKeyOf(currentUser?.id, id))).catch(() => {});
        refreshLayoutsList();
        showLayoutSaveToast('Layout deleted.');
        return true;
    } catch (e) {
        showLayoutSaveToast('Couldn\u2019t delete that layout. Try again in a moment.', true);
        return false;
    }
}

// ===== SAVED GENERATED DESIGNS (every signed-in account; the server caps how many) =====

const DESIGN_SOURCE_LABELS = {
    'room-design': 'Room design',
    'quick-edit': 'Quick edit',
    'feng-shui': 'Feng shui',
    'room3d': '3D room render',
};

const DESIGN_EDIT_FLOW_LABELS = {
    'room-design': 'Design Wizard',
    'quick-edit': 'Quick Edit',
    'feng-shui': 'Feng Shui Analysis',
    'room3d': '3D Room Render',
};

const DESIGN_MODEL_LABELS = {
    openai: 'Premium (GPT Image)',
    'proplabs-staging': 'PropLabs Virtual Staging',
    img2img: 'SD 3.5 Large',
    'nano-banana': 'Nano Banana',
    'bria-eraser': 'Bria Eraser',
};

const DESIGN_ROOM_TYPE_LABELS = {
    empty: 'Empty room',
    furnished: 'Furnished room',
};

/**
 * Keep one version in the account's library. Only Save → "Save to my designs"
 * calls this (saveSelectedVersion): generating keeps versions on this device
 * (persistRedesignSession), so the library holds only what was chosen, and
 * the renders of floor plans (__decoraitSaveRender).
 */
async function saveDesignToLibrary(imageUrl, details) {
    const { id = null, code } = await postDesign(imageUrl, details);
    // Not kept (an account over its limit). The library explains it.
    designSaveRefused = !!code;
    return id;
}

/** Send a design to the library: { id }, or { code } if it was turned away (409), or {} if it was lost on the way. */
async function postDesign(imageUrl, {
    prompt = null,
    model = null,
    sourceType = 'room-design',
    metadata = {},
    onlyIfRoom = false,
} = {}) {
    // Every signed-in account keeps its designs; the server applies the limit.
    if (!currentUser || !currentSession?.access_token || !imageUrl) return {};
    try {
        const res = await fetch(`${PROXY_SERVER_URL}/api/designs`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${currentSession.access_token}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ imageUrl, prompt, model, sourceType, metadata, ...(onlyIfRoom ? { onlyIfRoom } : {}) }),
        });
        if (res.status === 409) return { code: (await res.json().catch(() => ({}))).code || 'not_saved' };
        if (!res.ok) {
            console.warn('postDesign failed:', res.status);
            return {};
        }
        const data = await res.json();
        if (data.replaced?.length) forgetSavedRenders(data.replaced);
        return { id: data.id || null };
    } catch (err) {
        console.warn('postDesign error:', err);
        return {};
    }
}

/** These designs are gone from the library, so a floor plan render that was one of them can be saved again. */
function forgetSavedRenders(ids) {
    import('./room3d/renders.js').then(({ forgetDesigns }) => forgetDesigns(ids)).catch(() => {});
}

/** The library has a new design: it re-reads its list next time, and "use a saved design" appears. */
function designsChanged() {
    libraryState.items.designs = null;
    invalidateUseSavedAvailability();
    refreshUseSavedAvailability();
}

/**
 * Put a floor plan's render in the library: { id }, or { why } it isn't there
 * ('full', 'over', 'failed'). Nobody picked Save for it, so unless `replace` it
 * goes in only if no other design has to make way.
 */
window.__decoraitSaveRender = async function (render, { planName = '', replace = false } = {}) {
    const { id, code } = await postDesign(await toDurableImage(render.url), {
        model: 'openai',
        sourceType: 'room3d',
        metadata: { styleName: render.styleLabel, roomName: render.roomName || null, planName: planName || null },
        onlyIfRoom: !replace,
    });
    if (!id) return { why: { library_full: 'full', over_limit: 'over' }[code] || 'failed' };
    track('design_saved', { source_type: 'room3d' });
    designsChanged();
    return { id };
};

/**
 * @param {string} imageUrl
 * @param {object} saveMeta  saved with the design
 * @param {{ structureCheck?: { source: string, instruction: string }|null }} [extras]
 *   structureCheck: compare the new version with the image it started from
 *   (src/roomStructure.js); not saved, so the source image isn't uploaded
 */
async function onGenerationSuccess(imageUrl, saveMeta = {}, { structureCheck = null } = {}) {
    track('generation_succeeded', {
        model: saveMeta.model,
        source_type: saveMeta.sourceType || 'room-design',
        signed_in: !!currentUser,
        version: designHistory.filter(h => !h.isOriginal).length + 1,
        duration_ms: generationStartedAt ? Date.now() - generationStartedAt : undefined,
    });
    generationStartedAt = 0;
    const entry = pushDesignHistory(imageUrl, {
        prompt: saveMeta.prompt || '',
        model: saveMeta.model || null,
        sourceType: saveMeta.sourceType || 'room-design',
        metadata: saveMeta.metadata && typeof saveMeta.metadata === 'object' ? saveMeta.metadata : {},
        variation: saveMeta.variation || null,
        // A paint moved no furniture: it has the pieces of the version it was painted on.
        ...(Array.isArray(saveMeta.pieces) ? { pieces: saveMeta.pieces } : {}),
    });
    // In the background: the picture is already on screen.
    if (entry && structureCheck) requestStructureCheck(entry, structureCheck);
    // Kept on this device (persistRedesignSession), not on the account: a
    // version goes to the library and its room only from Save (saveSelectedVersion).
    renderSaveMenu();
}

/** Saved designs come a page at a time; the next is asked for near the end of the list. */
const DESIGNS_PAGE_SIZE = 24;

/** One page of saved designs, newest first, plus how many the account keeps. */
async function fetchSavedDesignsPage({ offset = 0, limit = DESIGNS_PAGE_SIZE, bustCache = false } = {}) {
    if (!currentSession?.access_token) return { designs: [], total: 0, limit: 0, subscriber: false };
    await roomRename; // so the list has the name just typed
    const url = `${PROXY_SERVER_URL}/api/designs?limit=${limit}&offset=${offset}` + (bustCache ? `&_=${Date.now()}` : '');
    const res = await fetch(url, { headers: { Authorization: `Bearer ${currentSession.access_token}` } });
    if (!res.ok) throw new Error(`designs ${res.status}`);
    const data = await res.json();
    const designs = Array.isArray(data.designs) ? data.designs : [];
    return {
        designs,
        total: Number.isFinite(data.total) ? data.total : designs.length,
        limit: data.limit || (appConfig?.savedDesigns || DEFAULT_SAVED_DESIGNS)[data.subscriber ? 'subscriber' : 'free'],
        subscriber: !!data.subscriber,
    };
}

/**
 * The saved designs as far as they've been read: `items` grows a page at a
 * time (loadNextDesigns). One for the library, one for "Use a saved design".
 */
function designPager() {
    return { items: [], meta: null, loading: null, done: false, failed: false };
}

/** Read the next page into the pager. Resolves to the designs it added. */
function loadNextDesigns(pager, { bustCache = false } = {}) {
    if (pager.loading) return pager.loading;
    if (pager.done) return Promise.resolve([]);
    pager.failed = false;
    pager.loading = (async () => {
        try {
            const page = await fetchSavedDesignsPage({ offset: pager.items.length, bustCache });
            // A design saved meanwhile shifts the pages by one: never show one twice.
            const have = new Set(pager.items.map((d) => d.id));
            const added = page.designs.filter((d) => !have.has(d.id));
            pager.items.push(...added);
            pager.meta = page;
            pager.done = page.designs.length < DESIGNS_PAGE_SIZE || pager.items.length >= page.total;
            return added;
        } catch (err) {
            pager.failed = true;
            throw err;
        } finally {
            pager.loading = null;
        }
    })();
    return pager.loading;
}

/** The box `el` scrolls in (the sheet's body), or null for the page. */
function scrollBoxOf(el) {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        if (/(auto|scroll)/.test(getComputedStyle(p).overflowY)) return p;
    }
    return null;
}

/**
 * Call `onNear` whenever `sentinel` comes within a screen of the visible
 * part of the box it scrolls in. Returns { recheck, stop }: recheck after
 * adding to the list, since a sentinel still in reach doesn't fire again.
 */
function watchListEnd(sentinel, onNear) {
    if (typeof IntersectionObserver === 'undefined') return { recheck() { onNear(); }, stop() {} };
    const root = scrollBoxOf(sentinel);
    const io = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) onNear();
    }, { root, rootMargin: '0px 0px 100% 0px' });
    io.observe(sentinel);
    return {
        recheck() { io.unobserve(sentinel); io.observe(sentinel); },
        stop() { io.disconnect(); },
    };
}

/** Placeholder cards shown while the next page is on its way. */
function addMoreSkeletons(grid, before, make, count = 3) {
    const made = [];
    for (let i = 0; i < count; i++) {
        const sk = make();
        sk.dataset.more = '';
        grid.insertBefore(sk, before);
        made.push(sk);
    }
    return () => made.forEach((el) => el.remove());
}

/** How many designs the account keeps, from a one-design page. */
async function fetchSavedDesignCount() {
    if (!currentSession?.access_token) return { total: 0 };
    const res = await fetch(`${PROXY_SERVER_URL}/api/designs?limit=1`, {
        headers: { Authorization: `Bearer ${currentSession.access_token}` },
    });
    if (!res.ok) throw new Error(`designs ${res.status}`);
    const data = await res.json();
    const designs = Array.isArray(data.designs) ? data.designs : [];
    return { total: Number.isFinite(data.total) ? data.total : designs.length };
}

function formatDesignSourceLabel(sourceType) {
    return DESIGN_SOURCE_LABELS[sourceType] || 'Generated design';
}

function formatDesignTitle(design) {
    // styleName is the short name ("Scandinavian"); older designs only have
    // the style's prompt text, which is too long for a title.
    const styleName = design?.metadata?.styleName;
    if (typeof styleName === 'string' && styleName.trim()) return styleName.trim();
    const style = design?.metadata?.style;
    if (typeof style === 'string' && style.trim()) return style.trim();
    return formatDesignSourceLabel(design?.sourceType);
}

/** The room a design is of: one of the account's rooms, or for a render the one on its floor plan. */
function designRoomName(design) {
    return design?.roomName || (design?.sourceType === 'room3d' && design.metadata?.roomName) || '';
}

/** What the library calls a design: its room's name, or else its style. */
function designName(design) {
    return designRoomName(design) || formatDesignTitle(design);
}

function formatDesignDate(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleDateString(undefined, { month: 'numeric', day: 'numeric', year: 'numeric' });
}

function getDesignStyleLabel(design) {
    const styleText = design?.metadata?.style?.trim();
    if (styleText) {
        const match = [...interiorDesignStyles, REFERENCE_STYLE].find(s => s.promptText === styleText);
        return match?.name || styleText;
    }
    const stylePrompt = design?.metadata?.stylePrompt?.trim();
    return stylePrompt || design?.metadata?.styleName || null;
}

function buildDesignPreviewRows(design) {
    const rows = [
        {
            label: 'Edit flow',
            value: DESIGN_EDIT_FLOW_LABELS[design.sourceType] || formatDesignSourceLabel(design.sourceType),
        },
        { label: 'Date', value: formatDesignDate(design.createdAt) },
    ];

    if (design.model) {
        rows.push({
            label: 'Model',
            value: DESIGN_MODEL_LABELS[design.model] || design.model,
        });
    }

    const roomType = design.metadata?.roomType;
    if (roomType) {
        rows.push({
            label: 'Room type',
            value: DESIGN_ROOM_TYPE_LABELS[roomType] || roomType,
        });
    }

    const styleLabel = getDesignStyleLabel(design);
    if (styleLabel) {
        rows.push({ label: 'Style', value: styleLabel });
    }

    const planName = design.metadata?.planName;
    if (typeof planName === 'string' && planName.trim()) {
        rows.push({ label: 'Floor plan', value: planName.trim() });
    }

    // Colors asked for (src/palettes.js); none means the style's own.
    const paletteName = design?.metadata?.palette?.name;
    if (typeof paletteName === 'string' && paletteName.trim()) {
        rows.push({ label: 'Colors', value: paletteName.trim() });
    }

    return rows;
}

function renderDesignPreviewDetails(design) {
    const detailsEl = document.getElementById('my-designs-preview-details');
    const promptWrap = document.getElementById('my-designs-preview-prompt-wrap');
    const promptEl = document.getElementById('my-designs-preview-prompt');
    if (!detailsEl) return;

    detailsEl.innerHTML = '';
    buildDesignPreviewRows(design).forEach(row => {
        const rowEl = document.createElement('div');
        rowEl.className = 'my-designs-detail-row';
        rowEl.setAttribute('role', 'listitem');

        const label = document.createElement('span');
        label.className = 'my-designs-detail-label';
        label.textContent = row.label;

        const value = document.createElement('span');
        value.className = 'my-designs-detail-value';
        value.textContent = row.value;

        rowEl.append(label, value);
        detailsEl.appendChild(rowEl);
    });

    const prompt = design.prompt?.trim();
    if (promptWrap && promptEl) {
        if (prompt) {
            promptEl.textContent = prompt;
            promptWrap.classList.remove('hidden');
        } else {
            promptEl.textContent = '';
            promptWrap.classList.add('hidden');
        }
    }
}

// ===== LIBRARY (/library/{designs,plans,builds}) =====
// One place for everything an account keeps. The words and rules live in
// src/library.js; this draws them. The floor plan and woodworking editors keep
// their own quick switchers ("My layouts", "Projects") for use mid-edit.

const libraryState = {
    tab: 'designs',
    // null = not loaded yet, 'error' = failed, otherwise an array
    items: { rooms: null, designs: null, plans: null, builds: null },
    designsMeta: null,
    /** The designs read so far (items.designs is its list), a page at a time. */
    designsPager: null,
    /** Watches the end of the designs grid for the next page. */
    designsEnd: null,
    query: '',
    // true when opening the library added a history entry, so closing can go back
    pushedUrl: false,
    previewFrom: null,
    openedFrom: null,
};

const LIBRARY_SKELETON_COUNT = 6;

function libraryPanel() {
    return document.getElementById('library-panel');
}

function isLibraryOpen() {
    return !!libraryPanel()?.classList.contains('show');
}

function libraryItemText(tab, item) {
    if (tab === 'designs') {
        return [
            designRoomName(item),
            item.metadata?.planName,
            formatDesignTitle(item),
            item.prompt,
            formatDesignSourceLabel(item.sourceType),
            item.metadata?.roomType && DESIGN_ROOM_TYPE_LABELS[item.metadata.roomType],
        ].filter(Boolean).join(' ');
    }
    return item.name || '';
}

function openLibrary(tab = 'designs', { focus = true } = {}) {
    const panel = libraryPanel();
    if (!panel) return;
    const wasOpen = isLibraryOpen();
    const nextTab = normaliseTab(tab);
    if (!wasOpen) {
        libraryState.openedFrom = document.activeElement;
        panel.classList.remove('hidden');
        panel.classList.add('show');
        // A route being applied already owns the URL; anything else pushes one,
        // so Back closes the library.
        libraryState.pushedUrl = !routeIsApplying() && currentRoute().name !== 'library';
        if (libraryState.pushedUrl) syncUrl('library', { tab: nextTab });
        track('library_opened', { tab: nextTab, signed_in: !!currentUser });
    }
    selectLibraryTab(nextTab);
    // Focus moves into the sheet (not onto a tab, which would draw a focus
    // ring for a mouse click); Tab then reaches the tabs.
    if (focus && !wasOpen) panel.querySelector('.library-sheet')?.focus({ preventScroll: true });
    if (typeof feather !== 'undefined') feather.replace();
}

/**
 * @param {object} [opts]
 * @param {boolean} [opts.leaveUrl] another navigation follows (opening a
 *   design or an editor), so don't touch history here
 */
function closeLibrary({ leaveUrl = false } = {}) {
    const panel = libraryPanel();
    if (!panel || !isLibraryOpen()) return;
    closeSavedDesignPreview();
    panel.classList.remove('show');
    panel.classList.add('hidden');
    if (!leaveUrl && currentRoute().name === 'library') {
        if (libraryState.pushedUrl) window.history.back();
        else navigate('home', {}, { replace: true });
    }
    libraryState.pushedUrl = false;
    const back = libraryState.openedFrom;
    libraryState.openedFrom = null;
    if (!leaveUrl && back && document.contains(back) && back.offsetParent !== null) back.focus();
}

function selectLibraryTab(tab, { focusTab = false } = {}) {
    // Rooms only once the server keeps them (sql/rooms.sql).
    const t = normaliseTab(tab) === 'rooms' && !appConfig?.roomsEnabled ? 'designs' : normaliseTab(tab);
    const changed = t !== libraryState.tab;
    libraryState.tab = t;
    if (changed) {
        libraryState.query = '';
        const search = document.getElementById('library-search');
        if (search) search.value = '';
    }
    closeSavedDesignPreview();
    document.querySelectorAll('#library-panel .library-tab').forEach((btn) => {
        const on = btn.dataset.tab === t;
        btn.setAttribute('aria-selected', on ? 'true' : 'false');
        btn.tabIndex = on ? 0 : -1;
        if (on && focusTab) btn.focus();
    });
    document.getElementById('library-tabpanel')?.setAttribute('aria-labelledby', `library-tab-${t}`);
    const search = document.getElementById('library-search');
    if (search) search.placeholder = `Search ${TAB_LABELS[t].toLowerCase()}`;
    // Keep the address on the tab being shown, without adding history per tab.
    if (currentRoute().name === 'library' && currentRoute().params?.tab !== t && !routeIsApplying()) {
        navigate('library', { tab: t }, { replace: true, silent: true });
    }
    renderLibrary();
    if (currentUser && libraryState.items[t] === null) loadLibraryTab(t);
}

async function fetchBuilds() {
    if (!currentSession?.access_token) return [];
    const res = await fetch(`${PROXY_SERVER_URL}/api/woodworking-projects`, {
        headers: { Authorization: `Bearer ${currentSession.access_token}` },
    });
    if (!res.ok) throw new Error(`builds ${res.status}`);
    const data = await res.json();
    return Array.isArray(data.projects) ? data.projects : [];
}

async function fetchPlansStrict(bustCache) {
    if (!currentSession?.access_token) return [];
    const url = `${PROXY_SERVER_URL}/api/layouts` + (bustCache ? `?_=${Date.now()}` : '');
    const res = await fetch(url, {
        headers: { Authorization: `Bearer ${currentSession.access_token}` },
        ...(bustCache && { cache: 'no-store' }),
    });
    if (!res.ok) throw new Error(`layouts ${res.status}`);
    const data = await res.json();
    const layouts = data.layouts;
    return Array.isArray(layouts) ? layouts : (layouts ? [layouts] : []);
}

let libraryLoadSeq = 0;

async function loadLibraryTab(tab, bustCache = false) {
    const t = normaliseTab(tab);
    if (!currentUser) { renderLibrary(); return; }
    const seq = ++libraryLoadSeq;
    libraryState.items[t] = null;
    if (t === libraryState.tab) renderLibrary();
    try {
        if (t === 'rooms') {
            libraryState.items.rooms = await fetchRooms();
        } else if (t === 'designs') {
            // The first page shows at once; the rest come as the grid is scrolled.
            const pager = designPager();
            await loadNextDesigns(pager, { bustCache });
            libraryState.designsPager = pager;
            libraryState.items.designs = pager.items;
            libraryState.designsMeta = pager.meta;
        } else if (t === 'plans') {
            libraryState.items.plans = await fetchPlansStrict(bustCache);
        } else {
            libraryState.items.builds = await fetchBuilds();
        }
    } catch (err) {
        console.warn(`Library: ${t} failed to load`, err);
        libraryState.items[t] = 'error';
    }
    if (seq === libraryLoadSeq || t === libraryState.tab) renderLibrary();
}

function libraryCountLabel(tab) {
    const items = libraryState.items[tab];
    if (!Array.isArray(items)) return '';
    if (tab === 'designs' && libraryState.designsMeta) return String(libraryState.designsMeta.total);
    return String(items.length);
}

function renderLibrary() {
    const tab = libraryState.tab;
    const grid = document.getElementById('library-grid');
    const empty = document.getElementById('library-empty');
    const status = document.getElementById('library-status');
    const statusText = document.getElementById('library-status-text');
    const upsell = document.getElementById('library-status-upsell');
    const searchWrap = document.getElementById('library-search-wrap');
    if (!grid || !empty) return;

    document.querySelectorAll('#library-panel .library-tab').forEach((btn) => {
        btn.hidden = btn.dataset.tab === 'rooms' && !appConfig?.roomsEnabled;
        const count = btn.querySelector('.library-tab-count');
        const label = currentUser ? libraryCountLabel(btn.dataset.tab) : '';
        if (count) count.textContent = label ? ` ${label}` : '';
    });

    libraryState.designsEnd?.stop();
    libraryState.designsEnd = null;
    grid.innerHTML = '';
    grid.dataset.tab = tab;
    status?.classList.add('hidden');
    searchWrap?.classList.add('hidden');
    empty.classList.add('hidden');
    grid.setAttribute('aria-busy', 'false');

    if (!currentUser) {
        showLibraryEmpty(emptyState(tab, { signedIn: false }));
        return;
    }

    const items = libraryState.items[tab];
    if (items === null) {
        grid.setAttribute('aria-busy', 'true');
        for (let i = 0; i < LIBRARY_SKELETON_COUNT; i++) {
            const sk = document.createElement('div');
            sk.className = 'library-card library-card--skeleton';
            sk.setAttribute('aria-hidden', 'true');
            sk.innerHTML = '<span class="library-card-thumb"></span><span class="library-skeleton-line"></span><span class="library-skeleton-line library-skeleton-line--short"></span>';
            grid.appendChild(sk);
        }
        return;
    }
    if (items === 'error') {
        showLibraryEmpty(emptyState(tab, { signedIn: true, failed: true }));
        return;
    }

    if (tab === 'designs' && libraryState.designsMeta && status && statusText) {
        const line = designsStatus(libraryState.designsMeta);
        if (line) {
            statusText.textContent = line.text;
            status.classList.remove('hidden');
            status.classList.toggle('is-full', line.full);
            upsell?.classList.toggle('hidden', !line.upsell);
        }
    }
    // Designs count all the account keeps, not only the pages read so far.
    const pager = tab === 'designs' ? libraryState.designsPager : null;
    const count = pager?.meta ? Math.max(pager.meta.total, items.length) : items.length;
    if (shouldShowSearch(count)) searchWrap?.classList.remove('hidden');
    // Search looks through every design: read the rest first, then draw again.
    if (pager && libraryState.query && !pager.done) {
        loadAllLibraryDesigns();
        grid.setAttribute('aria-busy', 'true');
    }

    const shown = filterLibraryItems(items, libraryState.query, (item) => libraryItemText(tab, item));
    if (!shown.length) {
        if (pager && libraryState.query && !pager.done) return; // still reading
        showLibraryEmpty(emptyState(tab, { signedIn: true, query: items.length ? libraryState.query : '' }));
        return;
    }
    for (const item of shown) {
        grid.appendChild(tab === 'designs' ? designCard(item)
            : tab === 'rooms' ? roomCard(item)
                : tab === 'plans' ? planCard(item) : buildCard(item));
    }
    if (pager && !libraryState.query) watchLibraryDesignsEnd(grid, pager);
    if (typeof feather !== 'undefined') feather.replace();
}

function librarySkeletonCard() {
    const sk = document.createElement('div');
    sk.className = 'library-card library-card--skeleton';
    sk.setAttribute('aria-hidden', 'true');
    sk.innerHTML = '<span class="library-card-thumb"></span><span class="library-skeleton-line"></span><span class="library-skeleton-line library-skeleton-line--short"></span>';
    return sk;
}

/** Near the end of the designs grid: the next page, added to the end (nothing redrawn). */
function watchLibraryDesignsEnd(grid, pager) {
    if (pager.done) return;
    const sentinel = document.createElement('div');
    sentinel.className = 'list-end';
    sentinel.setAttribute('aria-hidden', 'true');
    grid.appendChild(sentinel);
    const more = async () => {
        if (pager.loading || pager.done || pager.failed) return;
        const unskeleton = addMoreSkeletons(grid, sentinel, librarySkeletonCard);
        grid.setAttribute('aria-busy', 'true');
        let added = [];
        try {
            added = await loadNextDesigns(pager);
        } catch (err) {
            console.warn('Library: more designs failed to load', err);
        }
        unskeleton();
        // Redrawn meanwhile (another tab, a search): that drawing has it.
        if (!sentinel.isConnected) return;
        grid.setAttribute('aria-busy', 'false');
        for (const d of added) grid.insertBefore(designCard(d), sentinel);
        if (pager.failed) return showListEndRetry(sentinel, () => { pager.failed = false; more(); });
        if (pager.done) { end.stop(); sentinel.remove(); return; }
        end.recheck();
    };
    const end = watchListEnd(sentinel, more);
    libraryState.designsEnd = end;
}

/** The next page didn't load: say so where it would have been, with Try again. */
function showListEndRetry(sentinel, retry) {
    sentinel.removeAttribute('aria-hidden');
    sentinel.classList.add('list-end--failed');
    sentinel.innerHTML = '<span>Couldn’t load more designs.</span>';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'secondary-btn';
    btn.textContent = 'Try again';
    btn.addEventListener('click', () => {
        sentinel.classList.remove('list-end--failed');
        sentinel.setAttribute('aria-hidden', 'true');
        sentinel.innerHTML = '';
        retry();
    });
    sentinel.appendChild(btn);
}

/** Search: every remaining page, then the grid again. */
let loadingAllDesigns = null;
function loadAllLibraryDesigns() {
    const pager = libraryState.designsPager;
    if (!pager || pager.done || loadingAllDesigns) return loadingAllDesigns;
    loadingAllDesigns = (async () => {
        try {
            while (!pager.done && libraryState.designsPager === pager) await loadNextDesigns(pager);
        } catch (err) {
            console.warn('Library: designs failed to load for search', err);
        } finally {
            loadingAllDesigns = null;
        }
        if (libraryState.designsPager === pager && libraryState.tab === 'designs' && isLibraryOpen()) renderLibrary();
    })();
    return loadingAllDesigns;
}

function showLibraryEmpty(state) {
    const empty = document.getElementById('library-empty');
    const icon = document.getElementById('library-empty-icon');
    const title = document.getElementById('library-empty-title');
    const text = document.getElementById('library-empty-text');
    const actions = document.getElementById('library-empty-actions');
    if (!empty) return;
    if (icon) {
        // feather.replace() swaps the <i> for an <svg>; put a fresh <i> back.
        const fresh = document.createElement('i');
        fresh.id = 'library-empty-icon';
        fresh.setAttribute('data-feather', state.icon);
        icon.replaceWith(fresh);
    }
    if (title) title.textContent = state.title;
    if (text) text.textContent = state.text;
    if (actions) {
        actions.innerHTML = '';
        for (const a of state.actions) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = a.primary ? 'primary-btn' : 'secondary-btn';
            b.textContent = a.label;
            b.dataset.libraryAction = a.id;
            actions.appendChild(b);
        }
    }
    empty.classList.remove('hidden');
    if (typeof feather !== 'undefined') feather.replace();
}

function onLibraryEmptyAction(id) {
    switch (id) {
        case 'signin':
            showAuthModal('login');
            break;
        case 'signup':
            showAuthModal('signup');
            break;
        case 'retry':
            loadLibraryTab(libraryState.tab, true);
            break;
        case 'clear-search': {
            libraryState.query = '';
            const search = document.getElementById('library-search');
            if (search) { search.value = ''; search.focus(); }
            renderLibrary();
            break;
        }
        case 'new-design':
            closeLibrary({ leaveUrl: true });
            navigate('home');
            break;
        case 'open-plan':
            closeLibrary({ leaveUrl: true });
            openEditor('plan');
            break;
        case 'open-build':
            closeLibrary({ leaveUrl: true });
            openEditor('build');
            break;
        default:
            break;
    }
}

function designCard(design) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'library-card';
    card.dataset.designId = design.id;
    // Versions of one room share its name, so the style tells them apart.
    const meta = designRoomName(design) ? design.metadata?.styleName : null;
    card.setAttribute('aria-label', `${[designName(design), meta, formatLayoutDate(design.createdAt)].filter(Boolean).join(', ')}. View details`);
    const thumb = document.createElement('span');
    thumb.className = 'library-card-thumb';
    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    watchImage(img);
    img.src = design.imageUrl || '';
    img.onerror = function () { this.remove(); };
    thumb.appendChild(img);
    const title = document.createElement('span');
    title.className = 'library-card-title';
    title.textContent = designName(design);
    const metaLine = document.createElement('span');
    metaLine.className = 'library-card-meta';
    metaLine.textContent = [meta, formatLayoutDate(design.createdAt)].filter(Boolean).join(' · ');
    card.append(thumb, title, metaLine);
    card.addEventListener('click', () => openSavedDesignPreview(design));
    return card;
}

/** A floor plan or build: open on the main part, delete on the side. */
function itemCard({ name, updatedAt, meta: metaText = null, thumbSrc, icon, openLabel, onOpen, onDelete }) {
    const card = document.createElement('div');
    card.className = 'library-card';
    const main = document.createElement('button');
    main.type = 'button';
    main.className = 'library-card-main';
    main.setAttribute('aria-label', `${openLabel} ${name}`);
    const thumb = document.createElement('span');
    thumb.className = 'library-card-thumb';
    if (thumbSrc) {
        const img = document.createElement('img');
        img.alt = '';
        img.loading = 'lazy';
        img.src = thumbSrc;
        img.onerror = function () { this.remove(); };
        thumb.appendChild(img);
    } else {
        const i = document.createElement('i');
        i.setAttribute('data-feather', icon);
        i.setAttribute('aria-hidden', 'true');
        thumb.appendChild(i);
    }
    const text = document.createElement('span');
    text.className = 'library-card-text';
    const title = document.createElement('span');
    title.className = 'library-card-title';
    title.textContent = name;
    const meta = document.createElement('span');
    meta.className = 'library-card-meta';
    meta.textContent = metaText ?? (updatedAt ? `Updated ${formatLayoutDate(updatedAt)}` : '');
    text.append(title, meta);
    main.append(thumb, text);
    main.addEventListener('click', onOpen);
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'library-card-delete';
    del.setAttribute('aria-label', `Delete ${name}`);
    del.innerHTML = '<i data-feather="trash-2" aria-hidden="true"></i>';
    del.addEventListener('click', onDelete);
    card.append(main, del);
    return card;
}

function planCard(layout) {
    const name = layout.name || 'Unnamed floor plan';
    const preview = typeof layout.preview_data_url === 'string' && layout.preview_data_url.startsWith('data:image/')
        ? layout.preview_data_url
        : null;
    return itemCard({
        name,
        updatedAt: layout.updated_at,
        thumbSrc: preview,
        icon: 'grid',
        openLabel: 'Open floor plan',
        onOpen: () => openPlanFromLibrary(layout.id),
        onDelete: async () => {
            if (await deleteLayoutById(layout.id)) {
                showToastMessage('Floor plan deleted.', 'success');
                loadLibraryTab('plans', true);
            }
        },
    });
}

function buildCard(project) {
    const name = project.name || 'Untitled project';
    return itemCard({
        name,
        updatedAt: project.updated_at,
        thumbSrc: null,
        icon: 'box',
        openLabel: 'Open build',
        onOpen: () => openBuildFromLibrary(project.id),
        onDelete: () => deleteBuildFromLibrary(project.id, name),
    });
}

async function openPlanFromLibrary(id) {
    closeLibrary({ leaveUrl: true });
    await openEditor('plan');
    const screen = document.getElementById('layout-editor-screen');
    if (screen && !screen.classList.contains('hidden')) await loadLayoutById(id);
}

async function openBuildFromLibrary(id) {
    closeLibrary({ leaveUrl: true });
    await openEditor('build');
    const screen = document.getElementById('woodworking-editor-screen');
    if (screen && !screen.classList.contains('hidden')) await WoodworkingEditor?.openProject?.(id);
}

async function deleteBuildFromLibrary(id, name) {
    if (!currentSession?.access_token) return;
    const ok = await showConfirmDialog(`Delete “${name}”? This can’t be undone.`, 'Delete build', 'Delete', 'Cancel');
    if (!ok) return;
    try {
        const res = await fetch(`${PROXY_SERVER_URL}/api/woodworking-projects/${id}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${currentSession.access_token}` },
        });
        if (!res.ok && res.status !== 204) throw new Error(`HTTP ${res.status}`);
        WoodworkingEditor?.projectDeleted?.(id);
        showToastMessage('Build deleted.', 'success');
        loadLibraryTab('builds', true);
    } catch (err) {
        console.warn('Library: delete build failed', err);
        showToastMessage('That build wasn’t deleted. Try again in a moment.', 'error');
    }
}

/** Sign-in, sign-out or a new plan: what the library shows has changed. */
let libraryAuthKey = null;
function onLibraryAuthChange() {
    onRoomAuthChange();
    const key = `${currentUser?.id || 'anon'}:${userHasSubscription ? 'sub' : 'free'}`;
    if (key === libraryAuthKey) return;
    libraryAuthKey = key;
    libraryState.items = { rooms: null, designs: null, plans: null, builds: null };
    libraryState.designsMeta = null;
    if (isLibraryOpen()) selectLibraryTab(libraryState.tab);
}

function initLibrary() {
    const panel = libraryPanel();
    if (!panel) return;
    document.getElementById('library-close')?.addEventListener('click', () => closeLibrary());
    document.getElementById('my-designs-preview-close')?.addEventListener('click', closeSavedDesignPreview);
    panel.addEventListener('click', (e) => {
        if (e.target === panel) closeLibrary();
        const action = e.target.closest?.('[data-library-action]');
        if (action) onLibraryEmptyAction(action.dataset.libraryAction);
    });
    document.getElementById('library-status-upsell')?.addEventListener('click', () => {
        track('library_upsell_clicked', { full: !!document.getElementById('library-status')?.classList.contains('is-full') });
        openUpgrade('library');
    });
    const tabs = Array.from(panel.querySelectorAll('.library-tab'));
    tabs.forEach((btn) => {
        btn.addEventListener('click', () => selectLibraryTab(btn.dataset.tab));
        // Arrow keys move along the tabs shown (WAI-ARIA tabs pattern).
        btn.addEventListener('keydown', (e) => {
            const shown = tabs.filter((t) => !t.hidden);
            const i = shown.indexOf(btn);
            let next = null;
            if (e.key === 'ArrowRight') next = shown[(i + 1) % shown.length];
            else if (e.key === 'ArrowLeft') next = shown[(i - 1 + shown.length) % shown.length];
            else if (e.key === 'Home') next = shown[0];
            else if (e.key === 'End') next = shown[shown.length - 1];
            if (!next) return;
            e.preventDefault();
            selectLibraryTab(next.dataset.tab, { focusTab: true });
        });
    });
    const search = document.getElementById('library-search');
    search?.addEventListener('input', () => {
        libraryState.query = search.value;
        renderLibrary();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' || !isLibraryOpen()) return;
        // A sheet opened over the library (sign-in, upgrade, a confirm) closes first.
        const above = document.querySelector('.modal.show:not(#library-panel), .confirm-dialog.show, .custom-dialog.show');
        if (above) return;
        const preview = document.getElementById('my-designs-preview');
        if (preview && !preview.classList.contains('hidden')) closeSavedDesignPreview();
        else closeLibrary();
    });
}

function openSavedDesignPreview(design) {
    const panel = document.getElementById('my-designs-preview');
    const img = document.getElementById('my-designs-preview-img');
    const openBtn = document.getElementById('my-designs-open-btn');
    const deleteBtn = document.getElementById('my-designs-delete-btn');
    if (!panel || !img) return;

    img.src = design.imageUrl || '';
    img.alt = designName(design);
    document.getElementById('my-designs-preview-name').textContent = designName(design);
    renderDesignPreviewDetails(design);
    panel.dataset.designId = design.id;
    panel.classList.remove('hidden');
    document.getElementById('library-browse')?.classList.add('hidden');
    libraryState.previewFrom = document.activeElement;
    document.getElementById('my-designs-preview-close')?.focus();

    if (openBtn) {
        openBtn.onclick = () => openSavedDesign(design);
    }
    if (deleteBtn) {
        deleteBtn.onclick = () => deleteSavedDesignById(design.id);
    }
    if (typeof feather !== 'undefined') feather.replace();
}

function closeSavedDesignPreview() {
    const panel = document.getElementById('my-designs-preview');
    if (!panel || panel.classList.contains('hidden')) return;
    panel.classList.add('hidden');
    document.getElementById('library-browse')?.classList.remove('hidden');
    const back = libraryState.previewFrom;
    libraryState.previewFrom = null;
    if (back && document.contains(back)) back.focus();
}

/**
 * "Open in results" for one saved design: its room, with that version on
 * screen. One with no room (made before rooms, or its room was deleted) opens
 * alone, as its own starting photo: whatever photo was loaded isn't its room.
 * Opening never saves anything (see syncRoom).
 */
async function openSavedDesign(design) {
    if (!design?.imageUrl) return;
    if (design.roomId && roomsAvailable()) {
        const opened = await openRoom(design.roomId, { designId: design.id });
        if (opened !== 'gone') return;
    }
    const picture = await toDurableImage(design.imageUrl);
    currentUploadedImage = typeof picture === 'string' && picture.startsWith('data:') ? picture : null;
    clearFengShuiCache();
    if (roomPreview) roomPreview.src = currentUploadedImage || '';
    isRoomActuallyEmpty = design.metadata?.roomType === 'empty';
    applyDetectedRoomType();
    await loadSavedDesignIntoResults(design);
}

async function loadSavedDesignIntoResults(design) {
    if (!design?.imageUrl) return;
    closeSavedDesignPreview();
    closeLibrary({ leaveUrl: true });

    if (wizardContainer) wizardContainer.classList.add('hidden');
    if (wizardProgress) wizardProgress.classList.add('hidden');
    const uploadSection = document.getElementById('upload-section');
    if (uploadSection) uploadSection.classList.add('hidden');
    if (resultsSection) resultsSection.classList.remove('hidden');
    if (backToOptionsBtn) backToOptionsBtn.classList.remove('hidden');
    syncUrl('result', { id: design.id });

    lastGeneratedImageUrl = design.imageUrl;
    resetDesignHistory();
    if (currentUploadedImage) seedDesignHistoryWithOriginal();
    pushDesignHistory(design.imageUrl, {
        prompt: design.prompt || '',
        model: design.model || null,
        sourceType: design.sourceType || 'room-design',
        metadata: design.metadata && typeof design.metadata === 'object' ? design.metadata : {},
        // Already in the library: never saved to it again.
        ...(design.id ? { designId: design.id, fromLibrary: true } : {}),
    });

    const savedDesign = {
        id: 'design-saved',
        title: formatDesignTitle(design),
        description: design.prompt ? design.prompt.slice(0, 200) : 'Previously generated design',
        imageUrl: design.imageUrl,
        originalImageUrl: currentUploadedImage || design.imageUrl,
        prompt: design.prompt || '',
        loading: false,
        isFallback: false,
        modelUsed: design.model || null,
        sourceImage: currentUploadedImage || design.imageUrl,
    };
    generatedDesigns = [savedDesign];
    displayDesigns(generatedDesigns);
    updateResultsFengShuiButtonState();
}

async function deleteSavedDesignById(id) {
    if (!currentSession?.access_token || !id) return;
    const proceed = await showConfirmDialog(
        'Delete this saved design? This cannot be undone.',
        'Delete design',
        'Delete',
        'Cancel'
    );
    if (!proceed) return;
    try {
        const res = await fetch(`${PROXY_SERVER_URL}/api/designs/${id}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${currentSession.access_token}` },
        });
        if (!res.ok) throw new Error('Failed to delete');
        forgetSavedRenders([id]);
        closeSavedDesignPreview();
        loadLibraryTab('designs', true);
        invalidateUseSavedAvailability();
        refreshUseSavedAvailability();
    } catch (e) {
        showAlertDialog(e?.message || 'Failed to delete design');
    }
}


function updateAuthUI() {
    if (!authButtons || !userMenu) return;
    setHeaderActionsEnabled(authReady);
    if (!authReady) return;
    if (currentUser) {
        authButtons.classList.add('hidden');
        userMenu.classList.remove('hidden');
        // Subscribers see the monthly-usage badge; everyone else sees tokens,
        // once known (no "0 tokens" while the server is asked).
        if (tokensDisplay) tokensDisplay.classList.toggle('hidden', userHasSubscription || !accountKnown);
        if (userEmailDisplay) userEmailDisplay.textContent = currentUser.email?.split('@')[0] || 'Account';
        updateTokensDisplay();
        updateSubscriptionUsageDisplay();
        const subscribeDropdownBtn = document.getElementById('subscribe-dropdown-btn');
        if (subscribeDropdownBtn) subscribeDropdownBtn.classList.toggle('hidden', userHasSubscription);
    } else {
        authButtons.classList.remove('hidden');
        userMenu.classList.add('hidden');
        if (tokensDisplay) tokensDisplay.classList.add('hidden');
        if (subscriptionUsageDisplay) subscriptionUsageDisplay.classList.add('hidden');
        syncDefaultModelToggles();
    }
    // Reveal/hide the "use a saved design" entry points as auth state changes.
    refreshUseSavedAvailability();
    onLibraryAuthChange();
    if (typeof feather !== 'undefined') feather.replace();
}

function submitAuthForm(form) {
    if (!form || form.classList.contains('hidden')) return;
    const submitBtn = form.querySelector('button[type="submit"], input[type="submit"]');
    if (submitBtn) {
        submitBtn.click();
        return;
    }
    if (typeof form.requestSubmit === 'function') {
        form.requestSubmit();
        return;
    }
    form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
}

/** Enter advances through empty fields; submits once all fields are filled. */
function setupAuthFormEnterToSubmit(form) {
    if (!form) return;
    form.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || e.isComposing) return;
        if (form.classList.contains('hidden')) return;

        const inputs = Array.from(form.querySelectorAll('input:not([type="hidden"])'));
        const index = inputs.indexOf(e.target);
        if (index === -1) return;

        const allFilled = inputs.every((input) => input.value.trim() !== '');
        if (allFilled) {
            e.preventDefault();
            submitAuthForm(form);
            return;
        }

        if (index < inputs.length - 1) {
            e.preventDefault();
            inputs[index + 1].focus();
        }
    });
}

function showAuthModal(mode = 'login') {
    if (!authModal) return;
    track('signup_prompt_shown', {
        mode: mode === 'signup' ? 'signup' : 'signin',
        // Had they already seen a result? Separates "asked too early" from
        // "asked after the product proved itself".
        has_result: designHistory.some(h => !h.isOriginal),
    });
    authModal.classList.add('show');
    // Auth is an overlay, not a route — the URL records it without navigating,
    // so the view (and the user's in-progress work) survives underneath.
    setAuthParam(mode === 'signup' ? 'signup' : 'signin');
    // Ensure visibility/opacity are explicitly set so CSS transitions always apply
    authModal.style.opacity = '1';
    authModal.style.visibility = 'visible';
    if (loginError) loginError.classList.add('hidden');
    if (signupError) signupError.classList.add('hidden');
    document.getElementById('oauth-error')?.classList.add('hidden');
    hideLoginResendBlock();
    showAuthReturnNotice();
    if (mode === 'login') {
        if (authModalTitle) authModalTitle.textContent = 'Sign in';
        if (loginForm) loginForm.classList.remove('hidden');
        if (signupForm) signupForm.classList.add('hidden');
        if (authSwitchText) authSwitchText.textContent = 'New here?';
        if (authSwitchBtn) authSwitchBtn.textContent = 'Create an account';
    } else {
        if (authModalTitle) authModalTitle.textContent = 'Create an account';
        if (loginForm) loginForm.classList.add('hidden');
        if (signupForm) signupForm.classList.remove('hidden');
        if (authSwitchText) authSwitchText.textContent = 'Already have an account?';
        if (authSwitchBtn) authSwitchBtn.textContent = 'Sign in';
    }
    if (signupSuccess) signupSuccess.classList.add('hidden');
    if (signupEmailExists) signupEmailExists.classList.add('hidden');
    if (confirmEmailRequired) confirmEmailRequired.classList.add('hidden');
    if (authFormsSection) authFormsSection.classList.remove('hidden');
    if (typeof feather !== 'undefined') feather.replace();
}

function hideAuthModal() {
    authReturnNotice = null;
    if (authModal) {
        authModal.classList.remove('show');
        authModal.style.opacity = '';
        authModal.style.visibility = '';
    }
    setAuthParam(null);
    setLoginSubmitLoading(false);
    if (loginForm) loginForm.reset();
    if (signupForm) signupForm.reset();
    if (loginError) { loginError.classList.add('hidden'); loginError.textContent = ''; }
    if (signupError) { signupError.classList.add('hidden'); signupError.textContent = ''; }
    hideLoginResendBlock();
    if (signupSuccess) signupSuccess.classList.add('hidden');
    if (signupEmailExists) { signupEmailExists.classList.add('hidden'); clearEmailExistsMessage(); }
    if (confirmEmailRequired) { confirmEmailRequired.classList.add('hidden'); clearConfirmEmailMessage(); }
    if (authFormsSection) authFormsSection.classList.remove('hidden');
}

function isEmailNotConfirmedError(err) {
    const msg = (err?.message || '').toLowerCase();
    return msg.includes('email not confirmed') || msg.includes('email_not_confirmed');
}

function showLoginResendBlock() {
    if (loginResendBlock) loginResendBlock.classList.remove('hidden');
    if (loginResendMessage) { loginResendMessage.classList.add('hidden'); loginResendMessage.textContent = ''; loginResendMessage.classList.remove('success', 'error'); }
}

function hideLoginResendBlock() {
    if (loginResendBlock) loginResendBlock.classList.add('hidden');
    if (loginResendMessage) { loginResendMessage.classList.add('hidden'); loginResendMessage.textContent = ''; }
}

function setLoginSubmitLoading(loading) {
    const btn = document.getElementById('login-submit-btn');
    if (!btn) return;
    if (loading) {
        if (!btn.dataset.defaultLabel) btn.dataset.defaultLabel = btn.textContent.trim();
        btn.disabled = true;
        btn.classList.add('auth-submit-btn--loading');
        btn.setAttribute('aria-busy', 'true');
        btn.innerHTML = '<span class="auth-submit-spinner" aria-hidden="true"></span><span>Signing in…</span>';
    } else {
        btn.disabled = false;
        btn.classList.remove('auth-submit-btn--loading');
        btn.removeAttribute('aria-busy');
        btn.textContent = btn.dataset.defaultLabel || 'Sign in';
    }
}

// ── One-tap sign-in (Google / Apple) ─────────────────────────────────────────

/** Set just before leaving for the provider, read on the way back. */
const OAUTH_PENDING_KEY = 'decorait-oauth-pending';

/**
 * A sign-in that didn't finish (src/authReturn.js), read as the page loads and
 * taken out of the address at once, before the router rewrites it;
 * initializeApp() reopens the sign-in sheet and says what happened.
 */
const authReturnError = (() => {
    const err = parseAuthReturnError(window.location.href);
    if (err) window.history.replaceState(window.history.state, '', err.cleanUrl);
    return err;
})();

/**
 * Supabase asks this whether the address holds a sign-in, having already read
 * the tokens out of it. Take them out of the address here, in place: Supabase
 * does it with `location.hash = ''`, which adds a history entry and leaves the
 * tokens in the one behind it, a Back press away (and does nothing at all when
 * the sign-in fails).
 */
function takeSignInFromAddress(_url, params) {
    if (params.access_token) {
        window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    }
    return Boolean(params.access_token || params.error_description); // Supabase's own rule
}

/** Show a button for each provider the server says is configured. */
function initOAuthButtons(providers) {
    const wrap = document.getElementById('oauth-buttons');
    if (!wrap) return;
    const enabled = new Set(Array.isArray(providers) ? providers : []);
    let any = false;
    wrap.querySelectorAll('[data-oauth-provider]').forEach((btn) => {
        const on = enabled.has(btn.dataset.oauthProvider);
        btn.hidden = !on;
        any = any || on;
        if (on && !btn.dataset.bound) {
            btn.dataset.bound = '1';
            btn.addEventListener('click', () => handleOAuthSignIn(btn.dataset.oauthProvider, btn));
        }
    });
    wrap.classList.toggle('hidden', !any);
    // The "or" above the buttons only makes sense with a button under it.
    wrap.closest('#auth-forms-section')?.querySelector('.auth-divider')?.classList.toggle('hidden', !any);
}

// Pressing Back on the provider's page can restore this page from the
// back/forward cache with the tapped button still disabled.
window.addEventListener('pageshow', (e) => {
    if (!e.persisted) return;
    document.querySelectorAll('#oauth-buttons [data-oauth-provider]').forEach((btn) => { btn.disabled = false; });
});

/**
 * Hand off to the provider. The browser leaves the app and comes back signed
 * in; the photo and any results are put back by restoreRedesignSession(), so
 * the round-trip costs the visitor nothing they had made.
 */
async function handleOAuthSignIn(provider, btn) {
    const errorEl = document.getElementById('oauth-error');
    errorEl?.classList.add('hidden');
    if (!supabase) {
        if (errorEl) {
            errorEl.textContent = authInitError || 'Sign-in is unavailable right now. Please refresh and try again.';
            errorEl.classList.remove('hidden');
        }
        return;
    }
    btn.disabled = true;
    track('oauth_started', { method: provider, has_result: designHistory.some(h => !h.isOriginal) });
    try {
        sessionStorage.setItem(OAUTH_PENDING_KEY, provider);
    } catch (_) { /* private mode: only the analytics event is lost */ }
    try {
        // Make sure the latest result is on disk before the page unloads.
        await sessionPersistChain;
        const { error } = await supabase.auth.signInWithOAuth({
            provider,
            // Come back to the view they left, minus the ?auth= overlay param.
            options: { redirectTo: window.location.origin + window.location.pathname },
        });
        if (error) throw error;
    } catch (err) {
        try { sessionStorage.removeItem(OAUTH_PENDING_KEY); } catch (_) { /* ignore */ }
        btn.disabled = false;
        if (errorEl) {
            errorEl.textContent = err?.message || 'Could not start sign-in. Please try again.';
            errorEl.classList.remove('hidden');
        }
    }
}

/**
 * Back from a provider (or an emailed link): count it once, as a sign-up for
 * a new account, and if it didn't work reopen the sign-in sheet and say why.
 */
function noteOAuthReturn(user) {
    let provider = null;
    try {
        provider = sessionStorage.getItem(OAUTH_PENDING_KEY);
        if (provider) sessionStorage.removeItem(OAUTH_PENDING_KEY);
    } catch (_) { /* ignore */ }
    if (user) {
        if (provider) track(isFirstSignIn(user) ? 'sign_up' : 'login', { method: provider });
        return;
    }
    if (!authReturnError) return;
    console.warn('[auth] sign-in came back with an error:', authReturnError.code, authReturnError.description);
    if (provider) track('oauth_failed', { method: provider, code: authReturnError.code || 'unknown' });
    // Beside the provider buttons when one was used; on the email form otherwise.
    authReturnNotice = {
        box: provider ? document.getElementById('oauth-error') : loginError,
        text: authReturnMessage(authReturnError, provider),
    };
    showAuthModal('login');
}

/**
 * The message about a sign-in that didn't finish. Kept until the sheet is
 * closed, because start-up opens the sheet a second time (the router reads
 * the ?auth=signin it sets) and each opening clears the old errors.
 */
let authReturnNotice = null;
function showAuthReturnNotice() {
    if (!authReturnNotice?.box) return;
    authReturnNotice.box.textContent = authReturnNotice.text;
    authReturnNotice.box.classList.remove('hidden');
}

async function handleLogin(e) {
    e.preventDefault();
    const email = document.getElementById('login-email')?.value?.trim();
    const password = document.getElementById('login-password')?.value ?? '';
    if (!email || !password) {
        if (loginError) {
            loginError.textContent = 'Please enter your email and password.';
            loginError.classList.remove('hidden');
        }
        return;
    }
    if (!supabase) {
        if (loginError) {
            loginError.textContent = authInitError
                || 'Sign-in is unavailable right now. Please refresh and try again.';
            loginError.classList.remove('hidden');
        }
        return;
    }
    if (loginError) loginError.classList.add('hidden');
    hideLoginResendBlock();
    setLoginSubmitLoading(true);
    try {
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
        track('login', { method: 'email' });
        hideAuthModal();
        // Replay whatever the gate interrupted, so signing in costs a form and
        // not the work they'd already done.
        resumePendingGatedAction();
    } catch (err) {
        if (loginError) { loginError.textContent = err.message; loginError.classList.remove('hidden'); }
        if (isEmailNotConfirmedError(err)) showLoginResendBlock();
    } finally {
        setLoginSubmitLoading(false);
    }
}

async function handleLoginResendClick() {
    if (!supabase) return;
    const email = document.getElementById('login-email')?.value;
    if (!email) return;
    if (loginResendBtn) { loginResendBtn.disabled = true; loginResendBtn.textContent = 'Sending…'; }
    if (loginResendMessage) { loginResendMessage.classList.add('hidden'); loginResendMessage.textContent = ''; loginResendMessage.classList.remove('success', 'error'); }
    try {
        const { error } = await supabase.auth.resend({
            type: 'signup',
            email,
            options: { emailRedirectTo: window.location.origin }
        });
        if (error) throw error;
        if (loginResendMessage) {
            loginResendMessage.textContent = 'Verification email sent. Check your inbox and spam folder.';
            loginResendMessage.classList.add('success');
            loginResendMessage.classList.remove('hidden');
        }
    } catch (err) {
        if (loginResendMessage) {
            loginResendMessage.textContent = err?.message || 'Failed to resend email.';
            loginResendMessage.classList.add('error');
            loginResendMessage.classList.remove('hidden');
        }
    }
    if (loginResendBtn) { loginResendBtn.disabled = false; loginResendBtn.textContent = 'Resend verification email'; }
}

let lastSignupEmailForResend = null;

function showEmailExistsState(email) {
    lastSignupEmailForResend = email;
    if (loginForm) loginForm.classList.add('hidden');
    if (signupForm) signupForm.classList.add('hidden');
    if (authFormsSection) authFormsSection.classList.add('hidden');
    if (signupSuccess) signupSuccess.classList.add('hidden');
    if (signupError) signupError.classList.add('hidden');
    clearEmailExistsMessage();
    if (signupEmailExists) signupEmailExists.classList.remove('hidden');
    if (authModalTitle) authModalTitle.textContent = 'Account already exists';
    if (typeof feather !== 'undefined') feather.replace();
}

function hideEmailExistsState() {
    lastSignupEmailForResend = null;
    if (signupEmailExists) signupEmailExists.classList.add('hidden');
    clearEmailExistsMessage();
}

function clearEmailExistsMessage() {
    if (!signupEmailExistsMessage) return;
    signupEmailExistsMessage.classList.add('hidden');
    signupEmailExistsMessage.textContent = '';
    signupEmailExistsMessage.classList.remove('success', 'error');
}

function setEmailExistsMessage(text, type) {
    if (!signupEmailExistsMessage) return;
    signupEmailExistsMessage.textContent = text;
    signupEmailExistsMessage.classList.remove('success', 'error');
    if (type) signupEmailExistsMessage.classList.add(type);
    signupEmailExistsMessage.classList.remove('hidden');
}

function isEmailAlreadyRegisteredError(error, data) {
    if (error) {
        const msg = (error.message || '').toLowerCase();
        return msg.includes('already registered') || msg.includes('already exists') || msg.includes('user already');
    }
    if (data?.user && Array.isArray(data.user.identities)) {
        return data.user.identities.length === 0;
    }
    return false;
}

async function handleSignup(e) {
    e.preventDefault();
    if (!supabase) return;
    const email = document.getElementById('signup-email')?.value;
    const password = document.getElementById('signup-password')?.value;
    const confirmPassword = document.getElementById('signup-confirm-password')?.value;
    if (signupError) signupError.classList.add('hidden');
    if (password !== confirmPassword) {
        if (signupError) { signupError.textContent = 'Passwords do not match'; signupError.classList.remove('hidden'); }
        return;
    }
    try {
        const { data, error } = await supabase.auth.signUp({
            email,
            password,
            options: {
                emailRedirectTo: window.location.origin
            }
        });
        if (isEmailAlreadyRegisteredError(error, data)) {
            showEmailExistsState(email);
            return;
        }
        if (error) throw error;
        track('sign_up', { method: 'email', has_result: designHistory.some(h => !h.isOriginal) });
        if (data?.user && !data?.session) {
            showSignupSuccess(email);
        } else {
            hideAuthModal();
        }
    } catch (err) {
        if (signupError) { signupError.textContent = err.message; signupError.classList.remove('hidden'); }
    }
}

async function handleResendVerificationEmail() {
    if (!supabase || !lastSignupEmailForResend) return;
    if (emailExistsResendBtn) {
        emailExistsResendBtn.disabled = true;
        emailExistsResendBtn.textContent = 'Sending…';
    }
    clearEmailExistsMessage();
    try {
        const { error } = await supabase.auth.resend({
            type: 'signup',
            email: lastSignupEmailForResend,
            options: {
                emailRedirectTo: window.location.origin
            }
        });
        if (error) throw error;
        setEmailExistsMessage(
            'If a verification email was sent, it may take a minute to arrive. Check your spam folder. Resend is rate-limited (about 4 per hour on free tiers).',
            'success'
        );
    } catch (err) {
        setEmailExistsMessage(err.message || 'Failed to resend email.', 'error');
    }
    if (emailExistsResendBtn) {
        emailExistsResendBtn.disabled = false;
        emailExistsResendBtn.textContent = 'Resend verification email';
    }
}

async function handleEmailMagicLink() {
    if (!supabase || !lastSignupEmailForResend) return;
    if (emailExistsMagicLinkBtn) {
        emailExistsMagicLinkBtn.disabled = true;
        emailExistsMagicLinkBtn.textContent = 'Sending…';
    }
    clearEmailExistsMessage();
    try {
        const { error } = await supabase.auth.signInWithOtp({
            email: lastSignupEmailForResend,
            options: {
                shouldCreateUser: false,
                emailRedirectTo: window.location.origin
            }
        });
        if (error) throw error;
        setEmailExistsMessage('Check your email for a sign-in link. It may take a minute; check spam if you don’t see it.', 'success');
    } catch (err) {
        setEmailExistsMessage(err.message || 'Failed to send sign-in link.', 'error');
    }
    if (emailExistsMagicLinkBtn) {
        emailExistsMagicLinkBtn.disabled = false;
        emailExistsMagicLinkBtn.textContent = 'Email me a sign-in link';
    }
}

function requireEmailConfirmedForFeature(featureName) {
    if (!authReady) return false;
    if (!supabase) return true;
    if (!currentUser) {
        showAuthModal('login');
        return false;
    }
    if (!currentUser.email_confirmed_at) {
        showConfirmEmailRequired(featureName);
        return false;
    }
    return true;
}

function showConfirmEmailRequired(featureName) {
    if (!authModal) return;
    authModal.classList.add('show');
    if (authModalTitle) authModalTitle.textContent = 'Confirm your email';
    if (loginForm) loginForm.classList.add('hidden');
    if (signupForm) signupForm.classList.add('hidden');
    if (signupSuccess) signupSuccess.classList.add('hidden');
    if (signupEmailExists) signupEmailExists.classList.add('hidden');
    if (authFormsSection) authFormsSection.classList.add('hidden');
    if (confirmEmailFeatureName) confirmEmailFeatureName.textContent = featureName;
    if (confirmEmailAddress && currentUser?.email) confirmEmailAddress.textContent = currentUser.email;
    clearConfirmEmailMessage();
    if (confirmEmailRequired) confirmEmailRequired.classList.remove('hidden');
    if (typeof feather !== 'undefined') feather.replace();
}

function hideConfirmEmailRequired() {
    if (confirmEmailRequired) confirmEmailRequired.classList.add('hidden');
    clearConfirmEmailMessage();
}

function clearConfirmEmailMessage() {
    if (!confirmEmailMessage) return;
    confirmEmailMessage.classList.add('hidden');
    confirmEmailMessage.textContent = '';
    confirmEmailMessage.classList.remove('success', 'error');
}

function setConfirmEmailMessage(text, type) {
    if (!confirmEmailMessage) return;
    confirmEmailMessage.textContent = text;
    confirmEmailMessage.classList.remove('success', 'error');
    if (type) confirmEmailMessage.classList.add(type);
    confirmEmailMessage.classList.remove('hidden');
}

async function handleConfirmEmailResend() {
    if (!supabase || !currentUser?.email) return;
    if (confirmEmailResendBtn) {
        confirmEmailResendBtn.disabled = true;
        confirmEmailResendBtn.textContent = 'Sending…';
    }
    clearConfirmEmailMessage();
    try {
        const { error } = await supabase.auth.resend({
            type: 'signup',
            email: currentUser.email,
            options: { emailRedirectTo: window.location.origin }
        });
        if (error) throw error;
        setConfirmEmailMessage('Verification email sent. Check your inbox and spam folder.', 'success');
    } catch (err) {
        setConfirmEmailMessage(err.message || 'Failed to resend email.', 'error');
    }
    if (confirmEmailResendBtn) {
        confirmEmailResendBtn.disabled = false;
        confirmEmailResendBtn.textContent = 'Resend verification email';
    }
}

function handleEmailExistsSignIn() {
    const email = lastSignupEmailForResend;
    hideEmailExistsState();
    showAuthModal('login');
    const loginEmailInput = document.getElementById('login-email');
    if (loginEmailInput && email) loginEmailInput.value = email;
    if (typeof feather !== 'undefined') feather.replace();
}

function showSignupSuccess(email) {
    if (loginForm) loginForm.classList.add('hidden');
    if (signupForm) signupForm.classList.add('hidden');
    if (authFormsSection) authFormsSection.classList.add('hidden');
    if (authModalTitle) authModalTitle.textContent = 'Account Created';
    if (signupSuccessEmail) signupSuccessEmail.textContent = email;
    if (signupSuccess) signupSuccess.classList.remove('hidden');
    if (typeof feather !== 'undefined') feather.replace();
}

async function handleLogout() {
    if (supabase) await supabase.auth.signOut();
    if (userDropdown) userDropdown.classList.add('hidden');
    // Signing out on a shared device shouldn't leave the room photo behind
    // for whoever opens the app next.
    clearRedesignSession();
}

// Event Listeners
function showAlertDialog(message, title = 'Notice') {
    if (!alertModal || !alertModalMessage) {
        console.error('Alert modal not initialized:', message);
        return;
    }
    if (alertModalTitle) alertModalTitle.textContent = title;
    alertModalMessage.textContent = message;
    alertModal.classList.add('show');
    alertModal.style.opacity = '1';
    alertModal.style.visibility = 'visible';
    if (typeof feather !== 'undefined') feather.replace();
}

function hideAlertDialog() {
    if (alertModal) {
        alertModal.classList.remove('show');
        alertModal.style.opacity = '';
        alertModal.style.visibility = '';
    }
}

// Expose to other scripts (e.g. floorPlanEditor)
window.showAlertDialog = showAlertDialog;

function showConfirmDialog(message, title = 'Confirm', confirmLabel = 'OK', cancelLabel = 'Cancel') {
    if (!confirmModal || !confirmModalMessage) {
        console.error('Confirm modal not initialized:', message);
        return Promise.resolve(false);
    }
    if (confirmModalTitle) confirmModalTitle.textContent = title;
    confirmModalMessage.textContent = message;
    if (confirmModalConfirmBtn) {
        confirmModalConfirmBtn.textContent = confirmLabel;
        confirmModalConfirmBtn.classList.toggle('is-danger', /^(delete|remove)\b/i.test(confirmLabel));
    }
    if (confirmModalCancelBtn) confirmModalCancelBtn.textContent = cancelLabel;
    confirmModal.classList.add('show');
    confirmModal.style.opacity = '1';
    confirmModal.style.visibility = 'visible';
    if (typeof feather !== 'undefined') feather.replace();
    if (confirmResolve) {
        confirmResolve(false);
        confirmResolve = null;
    }
    return new Promise(resolve => {
        confirmResolve = resolve;
    });
}

function resolveConfirmDialog(result) {
    if (confirmModal) {
        confirmModal.classList.remove('show');
        confirmModal.style.opacity = '';
        confirmModal.style.visibility = '';
    }
    if (confirmResolve) {
        confirmResolve(result);
        confirmResolve = null;
    }
}

// Expose confirm globally
window.showConfirmDialog = showConfirmDialog;
window.__decoraitRequireEmailConfirmed = requireEmailConfirmedForFeature;

/**
 * Register the app-shell service worker — production only.
 *
 * In dev it would cache Vite's module graph and serve yesterday's code back at
 * you, so dev instead *unregisters* anything already installed. That matters
 * for anyone who ran a production build on localhost once: the worker would
 * otherwise outlive it and quietly shadow the dev server.
 */
function initServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    if (!import.meta.env.PROD) {
        // Unregistering alone isn't enough: the page stays controlled until every tab closes,
        // and the worker's caches survive, so modules keep coming from yesterday's cache.
        // Drop the caches too, and reload once if a worker still controls this page.
        (async () => {
            try {
                const regs = await navigator.serviceWorker.getRegistrations();
                await Promise.all(regs.map((r) => r.unregister()));
                const keys = await caches.keys();
                await Promise.all(keys.filter((k) => k.startsWith('decorait-')).map((k) => caches.delete(k)));
                if (navigator.serviceWorker.controller && !sessionStorage.getItem('decorait-sw-dev-reload')) {
                    sessionStorage.setItem('decorait-sw-dev-reload', '1');
                    location.reload();
                }
            } catch { /* private mode, storage blocked: nothing to clean */ }
        })();
        return;
    }
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('/sw.js').catch((err) => {
            // Never fatal — the app works fine without it.
            console.warn('[sw] registration failed:', err);
        });
    });
}

document.addEventListener('DOMContentLoaded', async () => {
    initServiceWorker();
    trackOnScreenKeyboard();
    initMaskControls();
    setupProtectedHeaderActions();
    initFeedbackWidget();
    // Who's signed in comes from the server, which can be slow to answer. Ask
    // now, and set up the page meanwhile: choosing a photo needs no account.
    const signInKnown = initializeApp();
    holdUntilStarted();

    // Populate design style grids on load
    initStyleAndPaletteControls();
    populateDesignStyles();

    // Event Listeners (Add null checks for safety)
    if (roomUpload) roomUpload.addEventListener('change', handleImageUpload);
    if (roomCapture) roomCapture.addEventListener('change', handleImageUpload);
    if (cameraBtn) cameraBtn.addEventListener('click', openCamera);
    initUploadProblem();
    initSampleRooms();
    hideCameraWithoutOne();

    // "Use a saved design" — offered wherever an image can be chosen: the
    // upload drop zone and the change-image overlay in the configure view.
    document.getElementById('use-saved-btn')?.addEventListener('click', openUseSavedPicker);
    document.getElementById('use-saved-overlay-btn')?.addEventListener('click', openUseSavedPicker);
    document.getElementById('use-saved-close')?.addEventListener('click', closeUseSavedPicker);
    if (changeImageBtn) changeImageBtn.addEventListener('click', openFileSelector);
    if (generateBtn) generateBtn.addEventListener('click', generateDesigns);
    if (backToOptionsBtn) backToOptionsBtn.addEventListener('click', goBackToPreview);
    if (regenerateBtn) regenerateBtn.addEventListener('click', regenerateDesigns);
    upscaleBtn?.addEventListener('click', upscaleSelectedVersion);
    // Whether a version is HD already depends on its size, known once it loads.
    designCarousel?.addEventListener('load', (e) => {
        if (e.target instanceof HTMLImageElement && e.target.classList.contains('generated-image')) updateUpscaleButton();
    }, true);
    if (saveDesignBtn) saveDesignBtn.addEventListener('click', saveCurrentDesign);
    document.getElementById('save-status-retry')?.addEventListener('click', retrySave);
    document.getElementById('share-design-btn')?.addEventListener('click', shareCurrentDesign);
    document.getElementById('sheet-design-btn')?.addEventListener('click', downloadDesignSheet);
    initSaveMenu();
    initShareDialog({
        apiBase: PROXY_SERVER_URL,
        host: window.location.host,
        origin: window.location.origin,
        getAccessToken: () => currentSession?.access_token || null,
        linksEnabled: () => !!appConfig?.shareLinksEnabled,
        requireAccount: (resume) => {
            setPendingGatedAction(resume);
            showAuthModal('signup');
        },
        track,
        toast: showToastMessage,
        reportError,
    });
    initPlanShare({
        apiBase: PROXY_SERVER_URL,
        getAccessToken: () => currentSession?.access_token || null,
        enabled: () => !!appConfig?.planLinksEnabled,
        currentPlan: () => ({ id: FloorPlanEditor.getPlan().plan.id, saved: FloorPlanEditor.isSaved() }),
        save: handleSaveLayout,
        upgrade: () => openUpgrade('floor-plan'),
        toast: showToastMessage,
        track,
    });
    document.getElementById('share-plan-btn').addEventListener('click', openPlanShare);
    document.getElementById('plan-option-btn').addEventListener('click', copyPlanAsOption);
    document.getElementById('plan-compare-btn').addEventListener('click', () => comparePlans());
    for (const id of ['new-layout-btn', 'my-layouts-new-btn']) document.getElementById(id).addEventListener('click', startNewLayout);
    document.getElementById('plan-starters-btn').addEventListener('click', async () => { await loadFloorPlanEditor(); closeMyLayouts(); FloorPlanEditor.showStarters(); });
    // Settings arrive after the page does, so whether links are offered is looked up as the menu opens
    document.getElementById('layout-export-btn').addEventListener('click', () => {
        document.getElementById('share-plan-row').hidden = !appConfig?.planLinksEnabled;
    });
    if (wizardFengShuiBtn) {
        wizardFengShuiBtn.addEventListener('click', () => {
            if (!currentUploadedImage) return;
            startRoomFengShuiAnalysis(currentUploadedImage, { label: 'Uploaded photo' });
        });
    }
    if (resultsFengShuiBtn) {
        resultsFengShuiBtn.addEventListener('click', () => {
            const target = getFengShuiAnalysisTarget();
            if (!target) return;
            startRoomFengShuiAnalysis(target.src, { label: target.label, entry: target.entry });
        });
    }
    if (wizardQuickEditBtn) {
        wizardQuickEditBtn.addEventListener('click', () => {
            if (!currentUploadedImage) return;
            if (isQuickEditMode()) exitQuickEdit();
            else enterQuickEdit();
        });
    }
    if (quickEditBackBtn) quickEditBackBtn.addEventListener('click', exitQuickEdit);
    // Locked users can't flip the premium switch (it's disabled), so a tap on
    // the chip opens the way to unlock it instead. The results switch does the
    // same: on phones there's no room for the sign-in note beside it.
    defaultModelToggleResults?.closest('label')?.addEventListener('click', (e) => {
        if (!defaultModelToggleResults.disabled) return;
        e.preventDefault();
        if (!currentUser) showAuthModal('login');
        else openUpgrade(premiumGate());
    });
    quickEditPremiumToggle?.closest('label')?.addEventListener('click', (e) => {
        if (!quickEditPremiumToggle.disabled) return;
        e.preventDefault();
        if (!currentUser) showAuthModal('login');
        else openUpgrade(premiumGate());
    });
    const shortcutHint = document.querySelector('.quick-edit-shortcut');
    if (shortcutHint && !/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)) {
        shortcutHint.textContent = ' Ctrl + Enter to apply.';
    }
    if (quickEditApplyBtn) quickEditApplyBtn.addEventListener('click', applyQuickEdit);
    if (quickEditPremiumToggle) {
        quickEditPremiumToggle.addEventListener('change', () => {
            if (quickEditPremiumToggle.checked && !hasPremiumGenerationsAvailable()) {
                quickEditPremiumToggle.checked = false;
                openUpgrade(premiumGate());
            }
        });
    }
    if (quickEditInput) {
        quickEditInput.addEventListener('input', updateQuickEditApplyState);
        // Cmd/Ctrl+Enter applies; plain Enter inserts a newline.
        quickEditInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                if (!quickEditApplyBtn?.disabled) applyQuickEdit();
            }
        });
    }
    if (roomFengShuiCloseBtn) roomFengShuiCloseBtn.addEventListener('click', hideRoomFengShuiModal);
    if (fengShuiApplyBtn) fengShuiApplyBtn.addEventListener('click', applyFengShuiFromAnalysis);
    // Each suggestion's own Apply.
    roomFengShuiBody?.addEventListener('click', (e) => {
        const btn = e.target.closest?.('.fsr-apply');
        if (btn) applyFengShuiSuggestion(btn.dataset.id);
    });
    if (fengShuiContinueWizardBtn) {
        fengShuiContinueWizardBtn.addEventListener('click', hideRoomFengShuiModal);
    }
    if (fengShuiApplyPremiumToggle) {
        fengShuiApplyPremiumToggle.addEventListener('change', () => {
            if (fengShuiApplyPremiumToggle.checked && !hasPremiumGenerationsAvailable()) {
                fengShuiApplyPremiumToggle.checked = false;
                openUpgrade(premiumGate());
                syncDefaultModelToggles();
            }
        });
    }
    if (roomFengShuiModal) {
        roomFengShuiModal.addEventListener('click', (e) => {
            if (e.target === roomFengShuiModal) hideRoomFengShuiModal();
        });
    }

    // Token / payment listeners
    if (buyTokensBtn) buyTokensBtn.addEventListener('click', showBuyTokensModal);
    if (closeBuyTokensModalBtn) closeBuyTokensModalBtn.addEventListener('click', hideBuyTokensModal);
    const tokensModalSubscribeBtn = document.getElementById('tokens-modal-subscribe-btn');
    if (tokensModalSubscribeBtn) tokensModalSubscribeBtn.addEventListener('click', handleSubscribeCheckout);
    const subscribeDropdownBtn = document.getElementById('subscribe-dropdown-btn');
    if (subscribeDropdownBtn) subscribeDropdownBtn.addEventListener('click', () => { userDropdown?.classList.add('hidden'); openUpgrade('plans'); });
    // Subscribers can click their monthly-usage badge to buy overflow token packs.
    if (subscriptionUsageDisplay) subscriptionUsageDisplay.addEventListener('click', showBuyTokensModal);
    // Close modal when clicking outside
    if (buyTokensModal) {
        buyTokensModal.addEventListener('click', (e) => {
            if (e.target === buyTokensModal) hideBuyTokensModal();
        });
    }

    // Auth event listeners
    if (loginBtn) loginBtn.addEventListener('click', () => showAuthModal('login'));
    if (closeModalBtn) closeModalBtn.addEventListener('click', hideAuthModal);
    if (authModal) {
        authModal.addEventListener('click', (event) => {
            if (event.target === authModal) hideAuthModal();
        });
    }

    // Alert modal listeners
    if (alertModalCloseBtn) alertModalCloseBtn.addEventListener('click', hideAlertDialog);
    if (alertModalOkBtn) alertModalOkBtn.addEventListener('click', hideAlertDialog);
    if (alertModal) {
        alertModal.addEventListener('click', (event) => {
            if (event.target === alertModal) hideAlertDialog();
        });
    }

    // Confirm modal listeners
    if (confirmModalCloseBtn) confirmModalCloseBtn.addEventListener('click', () => resolveConfirmDialog(false));
    if (confirmModalCancelBtn) confirmModalCancelBtn.addEventListener('click', () => resolveConfirmDialog(false));
    if (confirmModalConfirmBtn) confirmModalConfirmBtn.addEventListener('click', () => resolveConfirmDialog(true));
    if (confirmModal) {
        confirmModal.addEventListener('click', (event) => {
            if (event.target === confirmModal) resolveConfirmDialog(false);
        });
    }
    if (loginForm) loginForm.addEventListener('submit', handleLogin);
    setupAuthFormEnterToSubmit(loginForm);
    if (loginResendBtn) loginResendBtn.addEventListener('click', handleLoginResendClick);
    if (signupForm) signupForm.addEventListener('submit', handleSignup);
    setupAuthFormEnterToSubmit(signupForm);
    if (authSwitchBtn) {
        authSwitchBtn.addEventListener('click', () => {
            const isLogin = loginForm && !loginForm.classList.contains('hidden');
            showAuthModal(isLogin ? 'signup' : 'login');
        });
    }
    if (successCloseBtn) successCloseBtn.addEventListener('click', hideAuthModal);
    if (emailExistsSigninBtn) emailExistsSigninBtn.addEventListener('click', handleEmailExistsSignIn);
    if (emailExistsMagicLinkBtn) emailExistsMagicLinkBtn.addEventListener('click', handleEmailMagicLink);
    if (emailExistsResendBtn) emailExistsResendBtn.addEventListener('click', handleResendVerificationEmail);
    if (confirmEmailResendBtn) confirmEmailResendBtn.addEventListener('click', handleConfirmEmailResend);
    if (confirmEmailCloseBtn) confirmEmailCloseBtn.addEventListener('click', hideAuthModal);
    if (logoutBtn) logoutBtn.addEventListener('click', handleLogout);
    // Enforce max length for layout name editable field
    const layoutNameDisplayEl = document.getElementById('layout-name-display');
    if (layoutNameDisplayEl) {
        layoutNameDisplayEl.addEventListener('input', () => {
            let text = (layoutNameDisplayEl.textContent || '').replace(/\n/g, ' ').trimStart();
            if (text.length > MAX_LAYOUT_NAME_LENGTH) {
                text = text.slice(0, MAX_LAYOUT_NAME_LENGTH);
                layoutNameDisplayEl.textContent = text;
                const range = document.createRange();
                const sel = window.getSelection();
                range.selectNodeContents(layoutNameDisplayEl);
                range.collapse(false);
                sel.removeAllRanges();
                sel.addRange(range);
            }
        });
        layoutNameDisplayEl.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                layoutNameDisplayEl.blur();
                handleSaveLayout();
            }
        });
    }
    const layoutSaveBtn = document.getElementById('layout-save-btn');
    if (layoutSaveBtn) layoutSaveBtn.addEventListener('click', () => {
        if (layoutSaveBtn.getAttribute('data-subscription-locked') === '1') {
            openUpgrade('floor-plan');
            return;
        }
        handleSaveLayout();
    });
    const myLayoutsToggle = document.getElementById('my-layouts-toggle');
    const myLayoutsPanel = document.getElementById('my-layouts-panel');
    const myLayoutsClose = document.getElementById('my-layouts-close');
    const openLayoutsModal = () => {
        myLayoutsPanel.classList.remove('hidden');
        myLayoutsPanel.classList.add('show');
        refreshLayoutsList();
        feather.replace();
    };
    const closeLayoutsModal = () => {
        myLayoutsPanel.classList.remove('show');
        myLayoutsPanel.classList.add('hidden');
    };
    if (myLayoutsToggle && myLayoutsPanel) {
        myLayoutsToggle.addEventListener('click', openLayoutsModal);
        myLayoutsClose?.addEventListener('click', closeLayoutsModal);
        myLayoutsPanel.addEventListener('click', (e) => {
            if (e.target === myLayoutsPanel) closeLayoutsModal();
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && myLayoutsPanel.classList.contains('show')) closeLayoutsModal();
        });
    }
    const myDesignsBtn = document.getElementById('my-designs-btn');
    if (myDesignsBtn) myDesignsBtn.addEventListener('click', () => {
        if (userDropdown) userDropdown.classList.add('hidden');
        openLibrary('designs');
    });
    initLibrary();
    initShopLook();
    if (userMenuBtn && userDropdown) {
        userMenuBtn.addEventListener('click', () => userDropdown.classList.toggle('hidden'));
        // Privacy and Terms open in a new tab; close the menu left behind here.
        userDropdown.querySelectorAll('a.dropdown-item').forEach((link) => {
            link.addEventListener('click', () => userDropdown.classList.add('hidden'));
        });
    }
    document.addEventListener('click', (e) => {
        if (userMenu && !userMenu.contains(e.target)) {
            if (userDropdown) userDropdown.classList.add('hidden');
        }
    });

    // Room type is detected, not asked, and not user-correctable.

    // Approach (furnished rooms only) — also reveals/hides the items section.
    const furnishedOptionRadios = document.querySelectorAll('input[name="furnished-option"]');
    furnishedOptionRadios.forEach(radio => {
        radio.addEventListener('change', (e) => {
            furnishedOption = e.target.value;
            updateConfigureSections();
        });
    });

    // Back out of configure to the upload view.
    document.getElementById('return-to-results')?.addEventListener('click', returnToResults);
    document.getElementById('configure-back-btn')?.addEventListener('click', () => {
        if (isQuickEditMode()) exitQuickEdit();
        else goBackToUpload();
    });

    initPhotoDrop();

    initializeAppUI();
    takeEarlyPhoto();

    await signInKnown;
    finishStarting();
});

// ── The on-screen keyboard ───────────────────────────────────────────────────
// Sheets docked to the bottom of a phone's screen (Change it…, the Quick Edit
// box, the results' refine box) are position: fixed, and the page under them
// can't scroll. When the keyboard opens, iOS sometimes slides the screen up to
// show the field and sometimes doesn't; Android leaves fixed things where they
// are. So: --keyboard-inset on <html> is how much of the bottom of the window
// the keyboard covers right now, and the docked sheets sit that far up. When
// the browser did slide the screen up, the cover is 0 and nothing moves twice.

function isTypingField(el) {
    if (!el || el.disabled || el.readOnly) return false;
    if (el.isContentEditable) return true;
    if (el.tagName === 'TEXTAREA') return true;
    return el.tagName === 'INPUT' && !/^(button|checkbox|radio|range|color|file|submit|reset|image|hidden)$/i.test(el.type);
}

/** What's docked to the bottom of the screen and holds the focused field. */
function dockedSheetOf(el) {
    return el?.closest?.('.region-menu.is-docked, .piece-menu.is-docked, .quick-edit-composer, #results-section .refinement-area') || null;
}

function trackOnScreenKeyboard() {
    const vv = window.visualViewport;
    if (!vv) return;
    const root = document.documentElement;
    // Where `bottom: 0` puts a fixed thing, measured, not worked out: Safari's
    // toolbar changes size as the keyboard comes and goes, so the window's
    // height alone puts the sheet short of the keyboard.
    const probe = document.createElement('div');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText = 'position:fixed;left:0;bottom:0;width:0;height:0;visibility:hidden;pointer-events:none;';
    document.body.appendChild(probe);
    let lastInset = -1;
    let lastDock = -1;
    const update = () => {
        const field = document.activeElement;
        const typing = isTypingField(field) && vv.scale < 1.05;
        const covered = probe.getBoundingClientRect().top - (vv.offsetTop + vv.height);
        // Small differences are browser bars, not a keyboard.
        const inset = typing && covered > 80 ? Math.round(covered) : 0;
        if (inset !== lastInset) {
            lastInset = inset;
            root.style.setProperty('--keyboard-inset', `${inset}px`);
            root.classList.toggle('keyboard-open', inset > 0);
        }
        // The sheet's height, so the photo can shrink into the space above
        // it rather than sit behind it. Measured after the sheet has its
        // keyboard layout (the brush row goes).
        requestAnimationFrame(() => {
            const dock = inset ? dockedSheetOf(field) : null;
            const h = dock ? Math.ceil(dock.getBoundingClientRect().height) : 0;
            if (h === lastDock) return;
            lastDock = h;
            root.style.setProperty('--keyboard-dock-h', `${h}px`);
        });
    };
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    document.addEventListener('focusin', () => { update(); setTimeout(update, 350); });
    // Focus moving between two fields closes nothing: wait to see where it went.
    document.addEventListener('focusout', () => setTimeout(update, 100));
    // The sheet can grow while the keyboard is up (a second line of text).
    document.addEventListener('input', () => { if (lastInset > 0) update(); });
}

// ── While the app is starting ────────────────────────────────────────────────
// Everything on the page works before the server has said who's signed in,
// except what depends on it. Pressing one of those shows it's busy, and it
// runs when the answer is in.

/** The control pressed while starting: { el, label, text }. */
let heldControl = null;

const NEEDS_SIGN_IN_KNOWN = '#generate-btn, #wizard-quick-edit-btn, #wizard-feng-shui-btn, .model-pref-toggle';

function holdControl(e) {
    const el = e.target.closest?.(NEEDS_SIGN_IN_KNOWN);
    if (!el) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (heldControl?.el === el) return;
    dropHeldControl(); // the last one pressed is the one they want
    const label = el.matches('button') ? el.querySelector('span') : null;
    heldControl = { el, label, text: label?.textContent };
    if (label) label.textContent = 'Getting ready…';
    el.setAttribute('aria-busy', 'true');
}

function holdUntilStarted() {
    document.addEventListener('click', holdControl, true);
}

/** Forget what was pressed while starting. @returns {HTMLElement|null} it */
function dropHeldControl() {
    if (!heldControl) return null;
    const { el, label, text } = heldControl;
    heldControl = null;
    if (label) label.textContent = text;
    el.removeAttribute('aria-busy');
    return el;
}

/** Sign-in is known: open what the address asks for, and run what was pressed. */
function finishStarting() {
    appStarted = true;
    syncDefaultModelToggles();
    // Already past the home page with a photo: the address catches up.
    if (wizardContainer && !wizardContainer.classList.contains('hidden')) syncUrl('design');
    startRouter(applyRoute);
    openAuthFromUrl();
    restoreRedesignSession().finally(markSessionRestored);
    document.removeEventListener('click', holdControl, true);
    const held = dropHeldControl();
    if (held?.offsetParent) held.click();
}

// Functions
function initializeAppUI() {
    feather.replace();
    initSheets();
    initWaitState();
    initCompare();
    initComparePicker();
    initLighting();
    initRearrange();
    initShell();
    initRefinement();
    initStructureFlag();
}

/**
 * A photo picked before this script had loaded: the upload button works as soon
 * as the page shows. The file is still in its box, so use it now.
 */
function takeEarlyPhoto() {
    const input = [roomUpload, roomCapture].find((el) => el?.files?.length);
    if (input) handleImageUpload({ target: input });
}

// ── App shell: workspace switcher + mobile tab bar ───────────────────────────

/** Which workspace is on screen right now. */
function activeWorkspace() {
    const plan = document.getElementById('layout-editor-screen');
    const build = document.getElementById('woodworking-editor-screen');
    if (plan && !plan.classList.contains('hidden')) return 'plan';
    if (build && !build.classList.contains('hidden')) return 'build';
    return 'redesign';
}

/** Reflect the current workspace in the header switcher. */
function updateWorkspaceUI() {
    const active = activeWorkspace();
    document.querySelectorAll('.workspace-tab').forEach(el => {
        const isActive = el.dataset.workspace === active;
        el.classList.toggle('is-active', isActive);
        if (isActive) el.setAttribute('aria-current', 'page');
        else el.removeAttribute('aria-current');
    });
}

// ── Editors load on demand ───────────────────────────────────────────────────
// The floor plan and woodworking editors (and three.js with them) were imported
// up front, so every visitor to the redesign flow downloaded and parsed well
// over half the bundle for tools most never open. They are separate chunks now,
// fetched the first time one is opened. Each module binds its own handlers to
// its header button when it initialises; until then the handlers in initShell
// do the opening.

/** The editor modules, null until loaded. */
let FloorPlanEditor = null;
let WoodworkingEditor = null;
const editorLoads = { plan: null, build: null };

function loadEditor(kind) {
    if (!editorLoads[kind]) {
        const pending = kind === 'plan'
            ? import('./floorPlanEditor.js').then((m) => (FloorPlanEditor = m.default))
            : import('./woodworking/editor.js').then((m) => (WoodworkingEditor = m.default));
        // A failed download (offline, or a deploy replaced the chunk) must be
        // retryable rather than cached as a permanent failure.
        editorLoads[kind] = pending.catch((err) => {
            editorLoads[kind] = null;
            throw err;
        });
    }
    return editorLoads[kind];
}
const loadFloorPlanEditor = () => loadEditor('plan');

/** Load an editor if needed, open it, and bring the URL and shell in line. */
/**
 * Stand-in for an editor while its download runs: a toolbar and an empty
 * canvas, so the click visibly did something. Shown only if the download
 * takes long enough to notice, so a cached editor opens without a flash.
 * @returns {() => void} hide
 */
function showEditorLoading(kind) {
    const timer = setTimeout(() => {
        const el = document.createElement('div');
        el.className = 'editor-loading';
        el.id = 'editor-loading';
        el.innerHTML = `
            <div class="editor-loading-bar" aria-hidden="true">
                <span class="ph"></span><span class="ph-line"></span><span class="ph-spacer"></span>
                <span class="ph"></span><span class="ph"></span><span class="ph ph-button"></span>
            </div>
            <div class="editor-loading-canvas">
                <p class="editor-loading-text" role="status">Opening the ${kind === 'plan' ? 'floor plan' : 'woodworking'} editor…</p>
            </div>`;
        document.body.appendChild(el);
    }, EDITOR_LOADING_DELAY_MS);
    return () => {
        clearTimeout(timer);
        document.getElementById('editor-loading')?.remove();
    };
}
const EDITOR_LOADING_DELAY_MS = 150;

async function openEditor(kind) {
    const btn = document.getElementById(kind === 'plan' ? 'layout-editor-btn' : 'woodworking-editor-btn');
    btn?.setAttribute('aria-busy', 'true');
    const loaded = kind === 'plan' ? FloorPlanEditor : WoodworkingEditor;
    const hideLoading = loaded ? () => {} : showEditorLoading(kind);
    try {
        const editor = await loadEditor(kind);
        hideLoading();
        editor.show?.();
        const screen = document.getElementById(kind === 'plan' ? 'layout-editor-screen' : 'woodworking-editor-screen');
        // show() declines for an unconfirmed account — only claim the URL if it opened.
        if (screen && !screen.classList.contains('hidden')) syncUrl(kind);
    } catch (err) {
        console.error(`Could not load the ${kind} editor:`, err);
        showToastMessage("That tool didn't load. Check your connection and try again.", 'error', {
            actionLabel: 'Try again',
            onAction: () => openEditor(kind),
        });
    } finally {
        hideLoading();
        btn?.removeAttribute('aria-busy');
        updateWorkspaceUI();
    }
}

/** Header-button click: open via the module's own handler once it exists. */
function onEditorButtonClick(kind) {
    const loaded = kind === 'plan' ? FloorPlanEditor : WoodworkingEditor;
    if (loaded) {
        // The editor bound show() to this button itself; just record the URL
        // afterwards so the DOM stays the source of truth and nothing double-fires.
        setTimeout(() => { syncUrl(kind); updateWorkspaceUI(); }, 0);
    } else {
        openEditor(kind);
    }
}

function initShell() {
    // Redesign is home.
    document.getElementById('workspace-redesign-btn')?.addEventListener('click', () => {
        goToRedesign();
    });

    for (const [id, kind] of [['layout-editor-btn', 'plan'], ['woodworking-editor-btn', 'build']]) {
        const btn = document.getElementById(id);
        if (!btn) continue;
        btn.addEventListener('click', () => onEditorButtonClick(kind));
        // Start the download when the intent shows, so the click feels instant.
        const warm = () => { loadEditor(kind).catch(() => {}); };
        btn.addEventListener('pointerenter', warm, { once: true });
        btn.addEventListener('focus', warm, { once: true });
    }

    // An editor announces when it has really closed. Its back button is too
    // early to go by: with unsaved changes it asks first, and may stay open.
    window.addEventListener('decorait:editor-closed', () => {
        if (['plan', 'build'].includes(parseRoute(window.location.pathname).name)) syncUrl('home');
        updateWorkspaceUI();
    });

    updateWorkspaceUI();
}

/** Close any editor and return to the redesign workspace. */
function goToRedesign() {
    const plan = document.getElementById('layout-editor-screen');
    const build = document.getElementById('woodworking-editor-screen');
    if (plan && !plan.classList.contains('hidden')) {
        document.getElementById('layout-editor-back-btn')?.click();
    }
    if (build && !build.classList.contains('hidden')) {
        document.querySelector('#woodworking-editor-screen [data-action="back"]')?.click();
    }
    updateWorkspaceUI();
}

// ── Routing ──────────────────────────────────────────────────────────────────

/**
 * Move the app to match a route. Primarily drives Back/Forward: forward
 * navigation happens through the existing handlers, which call syncUrl().
 */
function applyRoute(route) {
    const uploadSection = document.getElementById('upload-section');
    const plan = document.getElementById('layout-editor-screen');
    const build = document.getElementById('woodworking-editor-screen');
    const planOpen = plan && !plan.classList.contains('hidden');
    const buildOpen = build && !build.classList.contains('hidden');

    switch (route.name) {
        case 'plan':
            if (!planOpen) openEditor('plan');
            break;

        case 'build':
            if (!buildOpen) openEditor('build');
            break;

        case 'upgrade':
            goToRedesign();
            openUpgrade('plans');
            break;

        case 'library':
            goToRedesign();
            openLibrary(route.params?.tab);
            break;

        case 'result':
            goToRedesign();
            // Only meaningful with a generated design in hand; otherwise fall
            // back to the start rather than showing an empty results shell.
            if (generatedDesigns.length || lastGeneratedImageUrl) {
                if (uploadSection) uploadSection.classList.add('hidden');
                resultsSection?.classList.remove('hidden');
            } else {
                navigate('home', {}, { replace: true, silent: true });
                showHomeView();
            }
            break;

        case 'design':
            goToRedesign();
            // /design without a photo is meaningless — send them to upload.
            if (!currentUploadedImage) {
                navigate('home', {}, { replace: true, silent: true });
                showHomeView();
            } else {
                const fromResults = !!resultsSection && !resultsSection.classList.contains('hidden');
                closeRearrange();
                resultsSection?.classList.add('hidden');
                if (uploadSection) uploadSection.classList.remove('hidden');
                if (uploadContainer) uploadContainer.classList.add('hidden');
                if (wizardContainer) wizardContainer.classList.remove('hidden');
                // Back from a phone's full-screen results: the top, as the Back button does.
                if (fromResults && RESULTS_SCREEN.matches) window.scrollTo({ top: 0 });
            }
            break;

        case 'home':
        default:
            goToRedesign();
            showHomeView();
            // Back to the home page with a design under way: offer it back.
            offerResume();
            break;
    }

    updateWorkspaceUI();
}

/** Reset the redesign workspace to the upload view. */
function showHomeView() {
    const uploadSection = document.getElementById('upload-section');
    closeRearrange();
    resultsSection?.classList.add('hidden');
    if (uploadSection) uploadSection.classList.remove('hidden');
    if (wizardContainer) wizardContainer.classList.add('hidden');
    if (uploadContainer) uploadContainer.classList.remove('hidden');
}

/** Open the auth overlay if the URL asks for it (?auth=signin|signup). */
function openAuthFromUrl() {
    const mode = authParam();
    if (mode) showAuthModal(mode === 'signup' ? 'signup' : 'login');
}

// ── Wizard navigation ────────────────────────────────────────────────────────

const wizardProgress = document.getElementById('wizard-progress');

/** Show the configure view, hiding the upload drop zone. */
function showWizard() {
    if (uploadContainer) uploadContainer.classList.add('hidden');
    if (wizardContainer) wizardContainer.classList.remove('hidden');
    applyConfigureDefaults();
    updateConfigureSections();
    scrollPageToTop();
    // Not while starting: the address may still hold a sign-in to be read
    // (finishStarting sets it).
    if (appStarted) syncUrl('design');
}

/** Hide the configure view, show the upload drop zone, and fully reset state. */
function hideWizard() {
    if (wizardContainer) wizardContainer.classList.add('hidden');
    if (uploadContainer) uploadContainer.classList.remove('hidden');
    resetWizardState();
}

/**
 * Pre-select sensible defaults so "Generate" is live the instant a photo lands.
 * This is the mechanical expression of the brief's first principle — proof
 * before configuration. Every default remains changeable.
 */
function applyConfigureDefaults() {
    // Room type comes from detection — it is never asked.
    if (!currentRoomType) {
        currentRoomType = isRoomActuallyEmpty ? 'empty' : 'furnished';
        const radio = document.getElementById(
            currentRoomType === 'empty' ? 'empty-room' : 'furnished-room'
        );
        if (radio) radio.checked = true;
    }

    // Approach: furnished rooms default to enhancing what's already there.
    if (currentRoomType === 'furnished' && !furnishedOption) {
        furnishedOption = 'add-new';
        const radio = document.getElementById('add-new');
        if (radio) radio.checked = true;
    }

    // Style: default to the first available so the grid is never empty-handed.
    if (!selectedDesignStyle && Array.isArray(interiorDesignStyles) && interiorDesignStyles.length) {
        selectedDesignStyle = interiorDesignStyles[0].id;
    }
}

/** Breakpoint at which configure sections collapse into disclosure rows. */
const CONFIGURE_COLLAPSE_QUERY = '(max-width: 899px)';

function configureIsCollapsible() {
    return window.matchMedia(CONFIGURE_COLLAPSE_QUERY).matches;
}

/**
 * Human-readable summary of each section's current selection, shown on the
 * collapsed row. Defaults are pre-applied, so these are never empty — the
 * point is that you can see every choice already made without opening
 * anything, and without scrolling to discover the options exist.
 */
function configureSectionSummary(section) {
    switch (section) {
        case 'style': {
            const style = currentStyleObj();
            return style ? style.name : 'Any';
        }
        case 'palette': {
            const palette = currentPalette();
            return !palette && isReferenceStyle(currentStyleObj()) ? 'From your photo' : paletteSummary(palette);
        }
        case 'approach':
            return {
                'keep-existing': 'Rearrange',
                'add-new': 'Add to it',
                'start-fresh': 'Start over',
            }[furnishedOption] || 'Not set';
        case 'items': {
            const n = selectedRoomItems.size;
            // With nothing picked the model chooses — except "Start over",
            // where no items really does mean an emptied room.
            if (!n) {
                return currentRoomType === 'furnished' && furnishedOption === 'start-fresh'
                    ? 'None'
                    : "Designer's choice";
            }
            return n === 1 ? '1 item' : `${n} items`;
        }
        default:
            return '';
    }
}

/** Refresh the summary text on every collapsed row. */
function updateConfigureSummaries() {
    document.querySelectorAll('.configure-section[data-section]').forEach(sectionEl => {
        const valueEl = sectionEl.querySelector('[data-section-value]');
        if (valueEl) valueEl.textContent = configureSectionSummary(sectionEl.dataset.section);
    });
}

/** Open one section; on mobile this closes the others (single-open accordion). */
function setConfigureSectionOpen(sectionEl, open, { exclusive = true } = {}) {
    const toggle = sectionEl.querySelector('.configure-section-toggle');
    const body = sectionEl.querySelector('.configure-section-body');
    if (!toggle || !body) return;

    if (open && exclusive && configureIsCollapsible()) {
        document.querySelectorAll('.configure-section[data-section]').forEach(other => {
            if (other === sectionEl) return;
            other.classList.remove('is-open');
            other.querySelector('.configure-section-toggle')?.setAttribute('aria-expanded', 'false');
        });
    }

    sectionEl.classList.toggle('is-open', open);
    toggle.setAttribute('aria-expanded', String(open));
}

/** Wire the disclosure rows. Desktop keeps everything expanded. */
function initConfigureDisclosure() {
    document.querySelectorAll('.configure-section[data-section]').forEach(sectionEl => {
        const toggle = sectionEl.querySelector('.configure-section-toggle');
        if (!toggle || toggle.dataset.bound === 'true') return;
        toggle.dataset.bound = 'true';
        toggle.addEventListener('click', () => {
            const isOpen = sectionEl.classList.contains('is-open');
            // The row tapped stays where it is on screen and its section opens
            // downward. Without this, closing the open section above it (one
            // open at a time on phones) shortens the page and the row jumps up,
            // leaving you at the bottom of what just opened.
            const before = toggle.getBoundingClientRect().top;
            setConfigureSectionOpen(sectionEl, !isOpen);
            const moved = toggle.getBoundingClientRect().top - before;
            if (Math.abs(moved) >= 1) window.scrollBy({ top: moved, behavior: 'instant' });
        });
    });

    applyConfigureDisclosureMode();
    window.matchMedia(CONFIGURE_COLLAPSE_QUERY)
        .addEventListener('change', applyConfigureDisclosureMode);
}

/**
 * Collapsed rows on mobile; everything open on desktop, where there's room to
 * show it all at once and collapsing would only add clicks.
 */
function applyConfigureDisclosureMode() {
    const collapsible = configureIsCollapsible();
    document.querySelectorAll('.configure-section[data-section]').forEach(sectionEl => {
        setConfigureSectionOpen(sectionEl, !collapsible, { exclusive: false });
    });
}

/**
 * Reveal configure sections by relevance. Replaces step-based pane switching:
 * nothing is sequenced, sections simply appear when they apply.
 */
function updateConfigureSections() {
    const approachSection = document.getElementById('configure-approach');
    const itemsSection = document.getElementById('configure-items');

    // "How should we redesign it?" only applies to furnished rooms.
    const showApproach = currentRoomType === 'furnished';
    approachSection?.classList.toggle('hidden', !showApproach);

    // Items are irrelevant when keeping the existing furniture as-is.
    const showItems = !(currentRoomType === 'furnished' && furnishedOption === 'keep-existing');
    itemsSection?.classList.toggle('hidden', !showItems);

    if (showItems) {
        const ctx = currentRoomType === 'empty'
            ? 'empty'
            : (furnishedOption === 'add-new' ? 'add-new' : 'start-fresh');
        updateItemsSelectionUI(ctx);
        populateRoomItems();
    } else {
        selectedRoomItems.clear();
    }

    populateDesignStyles();
    hideItemsSelectionError();
    initConfigureDisclosure();
    updateConfigureSummaries();
    feather.replace();
}

/**
 * Kept for compatibility with older callers. The configure view is a single
 * surface now, so "going to a step" means scrolling to that section.
 */
function goToWizardStep(step) {
    currentWizardStep = step;
    const sectionId = {
        1: 'configure-room-type',
        2: 'configure-approach',
        3: 'configure-items',
        4: 'configure-style',
    }[step];
    if (!sectionId) return;
    const el = document.getElementById(sectionId);
    if (el && !el.classList.contains('hidden')) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
}

/** Kept for compatibility — section visibility is now derived, not sequenced. */
function wizardNext() {
    updateConfigureSections();
}

function scrollPageToTop() {
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

/** Scroll the viewport to a design card's loading placeholder. */
function scrollToDesignLoader(cardOrIndex) {
    requestAnimationFrame(() => {
        let card = cardOrIndex;
        if (typeof cardOrIndex === 'number') {
            card = designCarousel.querySelector(`[data-design-id="design-${cardOrIndex}"]`);
        } else if (typeof cardOrIndex === 'string') {
            card = designCarousel.querySelector(`[data-design-id="${cardOrIndex}"]`);
        }
        if (!card) return;
        const target = card.querySelector('.image-loader') || card.querySelector('.design-image-container');
        target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
}

function showMobileOptionsScreen() { /* no-op — replaced by wizard */ }
function hideMobileOptionsScreen() { /* no-op — replaced by wizard */ }

/** Reset all wizard selections (room type, furnished option, items). */
function resetWizardState() {
    currentRoomType = null;
    furnishedOption = null;
    selectedRoomItems.clear();
    currentWizardStep = 0;

    // Clear the hidden room-type state and the approach choice
    document.querySelectorAll('input[name="room-type"]').forEach(r => { r.checked = false; });
    document.querySelectorAll('input[name="furnished-option"]').forEach(r => { r.checked = false; });
    hideItemsSelectionError();
}

function resetRoomTypeSelection() {
    // Alias kept for callers in the results / goBackToPreview flow
    resetWizardState();
}

function goBackToUpload() {
    // Versions made from this photo stay on this device, and the home page
    // offers them back ("Continue your last design"). Nothing goes to the account.
    const kept = hasOwnVersions();
    const written = kept ? persistRedesignSession({ final: true }) : null;
    // The next photo starts on the redesign options.
    dropHeldControl();
    exitQuickEdit();
    hideWizard();
    resetImageUpload({ keepSession: kept });
    written?.then(() => offerResume());
}

/** Versions of this photo on screen (not only the photo). */
function hasOwnVersions() {
    return designHistory.some((h) => !h.isOriginal);
}

/**
 * The options screen, back from the results: the versions are still here.
 * "Back to your designs" shows them, with a thumbnail of the one last on screen.
 */
function renderReturnToResults() {
    const btn = document.getElementById('return-to-results');
    if (!btn) return;
    const versions = designHistory.filter((h) => !h.isOriginal);
    btn.hidden = !versions.length;
    if (!versions.length) return;
    const selected = getSelectedHistoryEntry();
    const shown = selected && !selected.isOriginal ? selected : versions[versions.length - 1];
    const thumb = document.getElementById('return-to-results-thumb');
    if (thumb && thumb.getAttribute('src') !== shown.imageUrl) thumb.src = shown.imageUrl;
    const meta = document.getElementById('return-to-results-meta');
    const words = `${versions.length} ${versions.length === 1 ? 'version' : 'versions'}`;
    if (meta && meta.textContent !== words) meta.textContent = words;
}

/** "Back to your designs": the results as they were left, nothing generated. */
function returnToResults() {
    if (!hasOwnVersions() || !resultsSection) return;
    if (isQuickEditMode()) exitQuickEdit();
    document.getElementById('upload-section')?.classList.add('hidden');
    resultsSection.classList.remove('hidden');
    backToOptionsBtn?.classList.remove('hidden');
    syncUrl('result');
    window.scrollTo({ top: 0 });
    track('results_returned', { versions: designHistory.filter((h) => !h.isOriginal).length });
    document.getElementById('back-to-options-btn')?.focus({ preventScroll: true });
}

function toggleKeyVisibility() { /* no-op */ }
function toggleReplicateKeyVisibility() { /* no-op */ }
function saveApiKeys() { /* no-op */ }

// ── Use a saved design as the source photo ───────────────────────────────────

/**
 * Adopt a previously generated design as the new source image, so a user can
 * keep iterating on a result they liked instead of starting from a fresh photo.
 *
 * The saved image is fetched and converted to a data URL rather than passed
 * along as its signed Supabase URL, for two reasons:
 *   1. The server's SSRF allowlist (IMAGE_FETCH_ALLOWED_HOSTS) only permits
 *      replicate.delivery / replicate.com, so a Supabase URL would be rejected
 *      with "Image URL host not allowed".
 *   2. Signed URLs expire; a data URL cannot go stale mid-session.
 *
 * Converting also makes this indistinguishable from a real upload downstream,
 * so room detection, feng shui, quick edit and generation all behave normally.
 */
async function useSavedDesignAsSource(design) {
    if (!design?.imageUrl) return;

    const grid = document.getElementById('use-saved-grid');
    if (grid) grid.setAttribute('aria-busy', 'true');

    try {
        const resp = await fetch(design.imageUrl, { mode: 'cors' });
        if (!resp.ok) throw new Error(`Failed to load image (${resp.status})`);
        const blob = await resp.blob();

        const dataUrl = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(new Error('Could not read the saved image'));
            reader.readAsDataURL(blob);
        });

        closeUseSavedPicker();

        // From here this is exactly the upload path.
        clearFengShuiCache();
        currentUploadedImage = dataUrl;
        if (roomPreview) roomPreview.src = currentUploadedImage;
        // Selecting a different starting image invalidates the previous run's
        // choices — reset so detection and defaults apply to the new picture.
        resetWizardState();
        isRoomActuallyEmpty = await detectEmptyRoom(currentUploadedImage);
        applyDetectedRoomType();
        resetDesignHistory();
        lastGeneratedImageUrl = null;
        resultsSection?.classList.add('hidden');
        document.getElementById('upload-section')?.classList.remove('hidden');
        showWizard();
        persistRedesignSession();
    } catch (err) {
        console.error('Could not use saved design as source:', err);
        showAlertDialog('Could not load that design. Please try again.');
    } finally {
        if (grid) grid.removeAttribute('aria-busy');
    }
}

function openUseSavedPicker() {
    const modal = document.getElementById('use-saved-modal');
    if (!modal) return;
    modal.classList.remove('hidden');
    modal.classList.add('show');
    renderUseSavedGrid();
}

function closeUseSavedPicker() {
    const modal = document.getElementById('use-saved-modal');
    if (!modal) return;
    modal.classList.remove('show');
    modal.classList.add('hidden');
}

/** How many designs the picker showed last, so the placeholders match. */
let useSavedLastCount = 0;

/** The picker's designs, a page at a time, and what watches its end. */
let useSavedPager = null;
let useSavedEnd = null;

function renderUseSavedGrid() {
    const grid = document.getElementById('use-saved-grid');
    if (!grid) return;
    useSavedEnd?.stop();
    useSavedEnd = null;
    grid.setAttribute('aria-busy', 'true');
    grid.innerHTML = placeholderMarkup('tile', { count: Math.min(useSavedLastCount, DESIGNS_PAGE_SIZE), label: 'Loading your designs…' });

    // The first page shows at once; the rest come as the grid is scrolled.
    // The fetch throws on a failure, so "didn't load" isn't shown as "nothing saved".
    const pager = designPager();
    useSavedPager = pager;
    loadNextDesigns(pager).then((designs) => {
        if (useSavedPager !== pager) return;
        grid.removeAttribute('aria-busy');
        useSavedLastCount = pager.meta?.total ?? designs.length;
        grid.innerHTML = '';
        if (!designs.length) {
            showUseSavedEmpty(useSavedEmpty({ signedIn: !!currentUser }));
            return;
        }
        designs.forEach((design) => grid.appendChild(useSavedCard(design)));
        watchUseSavedEnd(grid, pager);
    }).catch(() => {
        if (useSavedPager !== pager) return;
        grid.removeAttribute('aria-busy');
        showUseSavedEmpty(useSavedEmpty({ failed: true }));
    });
}

/** Near the end of the picker's grid: the next page, added to the end. */
function watchUseSavedEnd(grid, pager) {
    if (pager.done) return;
    const sentinel = document.createElement('div');
    sentinel.className = 'list-end';
    sentinel.setAttribute('aria-hidden', 'true');
    grid.appendChild(sentinel);
    const tile = () => {
        const holder = document.createElement('div');
        holder.innerHTML = placeholderMarkup('tile', { count: 1, label: '' });
        const el = holder.lastElementChild || document.createElement('div'); // after its status line
        el.setAttribute('aria-hidden', 'true');
        return el;
    };
    const more = async () => {
        if (pager.loading || pager.done || pager.failed) return;
        const unskeleton = addMoreSkeletons(grid, sentinel, tile, 2);
        let added = [];
        try {
            added = await loadNextDesigns(pager);
        } catch (err) {
            console.warn('Use a saved design: more designs failed to load', err);
        }
        unskeleton();
        if (!sentinel.isConnected || useSavedPager !== pager) return;
        for (const d of added) grid.insertBefore(useSavedCard(d), sentinel);
        if (pager.failed) return showListEndRetry(sentinel, () => { pager.failed = false; more(); });
        if (pager.done) { end.stop(); sentinel.remove(); return; }
        end.recheck();
    };
    const end = watchListEnd(sentinel, more);
    useSavedEnd = end;
}

/** One design in "Use a saved design". */
function useSavedCard(design) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'use-saved-card';
    card.setAttribute('aria-label', `Use ${designName(design)} as the starting photo`);

    const img = document.createElement('img');
    img.className = 'use-saved-card-img';
    img.alt = '';
    img.loading = 'lazy';
    watchImage(img);
    img.src = design.imageUrl || '';
    img.onerror = function () { this.style.visibility = 'hidden'; };

    const label = document.createElement('span');
    label.className = 'use-saved-card-label';
    label.textContent = designName(design);

    card.append(img, label);
    card.addEventListener('click', () => useSavedDesignAsSource(design));
    return card;
}

function showUseSavedEmpty(state) {
    const grid = document.getElementById('use-saved-grid');
    if (!grid) return;
    grid.innerHTML = '';
    grid.appendChild(emptyStateElement(state, (id) => {
        if (id === 'retry') return renderUseSavedGrid();
        closeUseSavedPicker();
        if (id === 'signin') showAuthModal('login');
    }));
    if (typeof feather !== 'undefined') feather.replace();
}

/**
 * Show the "use a saved design" entry points only when the user actually has
 * saved designs. A new account has none, and offering an empty list is a
 * promise the app can't keep — better absent than teasing.
 */
let useSavedAvailabilityKey = null;

async function refreshUseSavedAvailability() {
    const triggers = document.querySelectorAll('.use-saved-btn');

    // updateAuthUI() runs on every auth change; without this guard each one
    // would fire a fresh /api/designs request just to decide button visibility.
    const key = `${currentUser?.id || 'anon'}`;
    if (key === useSavedAvailabilityKey) return;
    useSavedAvailabilityKey = key;

    let available = false;
    if (currentUser && currentSession) {
        try {
            // One is enough to know; the total sizes the picker's placeholders.
            const { total } = await fetchSavedDesignCount();
            available = total > 0;
            useSavedLastCount = Math.min(total, 12);
        } catch {
            available = false;
        }
    }

    triggers.forEach(el => el.classList.toggle('hidden', !available));
}

/** Force the next availability check to re-query (e.g. after a new save). */
function invalidateUseSavedAvailability() {
    useSavedAvailabilityKey = null;
}

async function handleImageUpload(e) {
    const file = e.target.files[0];
    // Clear the input so picking the same file again still fires `change`.
    e.target.value = '';
    if (file) await loadRoomPhotoFile(file, 'upload');
}

/**
 * Take a picked or dropped file as the room photo. The photo is downscaled
 * before anything else touches it (see src/roomPhoto.js) — the original phone
 * image is never held, sent, or stored.
 * @param {File} file
 * @param {'upload'|'drop'} source How the photo arrived, for analytics.
 */
async function loadRoomPhotoFile(file, source) {
    if (!looksLikeImageFile(file)) {
        showUploadProblem(notAPhoto(file));
        return;
    }
    let photo;
    try {
        photo = await normalizeRoomPhoto(file);
    } catch (err) {
        console.warn('Could not open the selected photo:', err);
        showUploadProblem(couldNotOpen());
        return;
    }
    await acceptRoomPhoto(photo, source);
}

/** Make an already-normalised photo the current room and open the configure view. */
async function acceptRoomPhoto(photo, source) {
    hideUploadProblem();
    hideResumeOffer();
    clearFengShuiCache();
    dropHeldControl();
    currentUploadedImage = photo;
    // Another photo is another room: the last one keeps its versions.
    resetDesignHistory();
    lastGeneratedImageUrl = null;
    if (roomPreview) roomPreview.src = currentUploadedImage;
    isRoomActuallyEmpty = await detectEmptyRoom(currentUploadedImage);
    track('photo_added', { source, room_empty: isRoomActuallyEmpty });
    applyDetectedRoomType();
    showWizard();
    persistRedesignSession();
}

// ── Home screen states (TASKS.md C1) ──────────────────────────────────────
// Words and rules live in src/uploadStates.js; this draws them.

/** The home screen (not the configure view, results, or another route). */
function isHomeVisible() {
    return !!uploadContainer
        && !uploadContainer.classList.contains('hidden')
        && uploadContainer.offsetParent !== null;
}

/** A phone or tablet: no drag and drop, and a camera app to fall back on. */
function isTouchDevice() {
    return window.matchMedia?.('(pointer: coarse)').matches ?? false;
}

let uploadProblemAction = null;

/**
 * Say what went wrong with a photo or the camera. On the home screen it sits
 * under the buttons, so the way round it is right there; anywhere else (the
 * configure view's "Change image") it's the alert dialog.
 * @param {{ title: string, text: string, action?: 'upload'|'camera-app'|'retry' }} problem
 */
function showUploadProblem(problem) {
    const box = document.getElementById('upload-problem');
    if (!box || !isHomeVisible()) {
        showAlertDialog(problem.text, problem.title);
        return;
    }
    document.getElementById('upload-problem-title').textContent = problem.title;
    document.getElementById('upload-problem-text').textContent = problem.text;
    const action = document.getElementById('upload-problem-action');
    uploadProblemAction = problem.action || null;
    action.textContent = PROBLEM_ACTION_LABELS[problem.action] || '';
    action.hidden = !problem.action;
    // Re-announce even when the same problem happens twice in a row.
    box.hidden = true;
    requestAnimationFrame(() => { box.hidden = false; });
}

function hideUploadProblem() {
    const box = document.getElementById('upload-problem');
    if (box) box.hidden = true;
    uploadProblemAction = null;
}

function initUploadProblem() {
    document.getElementById('upload-problem-close')?.addEventListener('click', hideUploadProblem);
    document.getElementById('upload-problem-action')?.addEventListener('click', () => {
        const action = uploadProblemAction;
        hideUploadProblem();
        if (action === 'upload') roomUpload?.click();
        else if (action === 'camera-app') roomCapture?.click();
        else if (action === 'retry') openCamera();
    });
}

/**
 * Dropping a photo anywhere on the page while the home screen shows. Counting
 * enters and leaves keeps the highlight steady as the pointer crosses child
 * elements, which each fire their own dragleave.
 */
function initPhotoDrop() {
    if (!uploadContainer) return;
    let depth = 0;
    const carriesFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
    const clear = () => {
        depth = 0;
        uploadContainer.classList.remove('is-drag-over', 'is-drag-invalid');
    };
    document.addEventListener('dragenter', (e) => {
        if (!carriesFiles(e) || !isHomeVisible()) return;
        e.preventDefault();
        depth += 1;
        hideUploadProblem();
        uploadContainer.classList.add('is-drag-over');
        uploadContainer.classList.toggle('is-drag-invalid', dragLooksWrong(e.dataTransfer.items));
    });
    document.addEventListener('dragover', (e) => {
        if (!carriesFiles(e) || !isHomeVisible()) return;
        e.preventDefault(); // without this the browser opens the file instead
        e.dataTransfer.dropEffect = dragLooksWrong(e.dataTransfer.items) ? 'none' : 'copy';
    });
    document.addEventListener('dragleave', (e) => {
        if (!carriesFiles(e) || !isHomeVisible()) return;
        depth = Math.max(0, depth - 1);
        if (depth === 0) clear();
    });
    document.addEventListener('drop', (e) => {
        if (!carriesFiles(e) || !isHomeVisible()) return;
        e.preventDefault();
        clear();
        const { file, rejected } = pickDroppedFile(e.dataTransfer.files);
        if (file) loadRoomPhotoFile(file, 'drop');
        else if (rejected) showUploadProblem(notAPhoto(rejected));
    });
    window.addEventListener('dragend', clear);
    window.addEventListener('blur', clear);
}

/** The sample rooms under the before/after: tap one to start with it. */
function initSampleRooms() {
    const list = document.getElementById('upload-samples-list');
    if (!list) return;
    list.replaceChildren(...SAMPLE_ROOMS.map((room) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'upload-sample';
        btn.dataset.sample = room.id;
        const img = document.createElement('img');
        img.src = room.src;
        img.alt = '';
        img.loading = 'lazy';
        img.decoding = 'async';
        const caption = document.createElement('span');
        caption.className = 'upload-sample-caption';
        caption.setAttribute('aria-hidden', 'true');
        const kind = document.createElement('span');
        kind.className = 'upload-sample-kind';
        kind.textContent = room.kind;
        const name = document.createElement('span');
        name.className = 'upload-sample-name';
        name.textContent = room.name;
        caption.append(kind, name);
        btn.setAttribute('aria-label', `Try the sample ${room.label.toLowerCase()}: ${room.alt}`);
        btn.append(img, caption);
        btn.addEventListener('click', () => useSampleRoom(room, btn));
        return btn;
    }));
}

async function useSampleRoom(room, btn) {
    if (btn.getAttribute('aria-busy') === 'true') return;
    btn.setAttribute('aria-busy', 'true');
    hideUploadProblem();
    try {
        const res = await fetch(room.src);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const photo = await normalizeRoomPhoto(await res.blob());
        track('sample_room_used', { sample: room.id });
        await acceptRoomPhoto(photo, 'sample');
    } catch (err) {
        console.warn('Sample room failed to load:', err);
        showUploadProblem(sampleFailed());
    } finally {
        btn.removeAttribute('aria-busy');
    }
}

/**
 * A laptop or desktop with no camera at all: "Take a photo" would only ever
 * fail, so it goes. Phones keep it — before permission some list no devices,
 * and the camera app is there regardless.
 */
async function hideCameraWithoutOne() {
    if (!cameraBtn || isTouchDevice() || !navigator.mediaDevices?.enumerateDevices) return;
    try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        if (!devices.some((d) => d.kind === 'videoinput')) cameraBtn.hidden = true;
    } catch (_) { /* leave it: the click explains any problem */ }
}

function openCamera() {
    hideUploadProblem();
    const phone = isTouchDevice();
    if (!navigator.mediaDevices?.getUserMedia) {
        // An older browser, or a page not served over HTTPS. The camera app
        // (or, on a computer, the file picker) still works.
        roomCapture?.click();
        return;
    }

    const cameraView = document.createElement('div');
    cameraView.classList.add('camera-view');
    cameraView.setAttribute('role', 'dialog');
    cameraView.setAttribute('aria-modal', 'true');
    cameraView.setAttribute('aria-label', 'Camera');

    const video = document.createElement('video');
    video.setAttribute('autoplay', '');
    video.setAttribute('playsinline', '');
    video.muted = true;

    const status = document.createElement('p');
    status.className = 'camera-status';
    status.setAttribute('role', 'status');
    status.textContent = 'Opening the camera…';

    const captureBtn = document.createElement('button');
    captureBtn.type = 'button';
    captureBtn.classList.add('capture-btn');
    captureBtn.setAttribute('aria-label', 'Take the photo');
    captureBtn.disabled = true;
    captureBtn.innerHTML = '<i data-feather="camera" aria-hidden="true"></i>';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.classList.add('cancel-btn');
    cancelBtn.setAttribute('aria-label', 'Close the camera');
    cancelBtn.innerHTML = '<i data-feather="x" aria-hidden="true"></i>';

    cameraView.append(video, status, captureBtn, cancelBtn);
    document.body.appendChild(cameraView);
    feather.replace();
    const returnFocus = document.activeElement;
    cancelBtn.focus();

    let stream = null;
    const close = () => {
        stream?.getTracks().forEach((t) => t.stop());
        document.removeEventListener('keydown', onKey);
        cameraView.remove();
        if (returnFocus instanceof HTMLElement && returnFocus.isConnected) returnFocus.focus();
    };
    const onKey = (e) => {
        if (e.key === 'Escape') close();
        else if (e.key === 'Tab') trapFocus(e, cameraView);
    };
    document.addEventListener('keydown', onKey);
    cancelBtn.addEventListener('click', close);

    captureBtn.addEventListener('click', async () => {
        if (!video.videoWidth || !video.videoHeight) return; // not streaming yet
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
        close();
        await acceptRoomPhoto(await normalizeRoomPhoto(canvas), 'camera');
    });

    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
        .then((s) => {
            stream = s;
            if (!cameraView.isConnected) { s.getTracks().forEach((t) => t.stop()); return; } // closed while asking
            video.srcObject = s;
            video.addEventListener('loadedmetadata', () => {
                status.textContent = '';
                captureBtn.disabled = false;
                captureBtn.focus();
            }, { once: true });
            video.play().catch(() => {});
        })
        .catch((error) => {
            console.warn('Camera unavailable:', error?.name || error);
            close();
            showUploadProblem(cameraProblem(error, { phone }));
        });
}

function openFileSelector() {
    // Directly trigger the file input dialog
    if (roomUpload) {
        roomUpload.click();
    }
}

/** @param {{ keepSession?: boolean }} [opts] keepSession: leave this device's copy, to be continued */
function resetImageUpload({ keepSession = false } = {}) {
    if (!keepSession) clearRedesignSession();
    currentUploadedImage = null;
    lastGeneratedImageUrl = null;
    isRoomActuallyEmpty = true;
    clearFengShuiCache();
    resetDesignHistory();
    if (roomPreview) roomPreview.src = '';
    if (roomUpload) roomUpload.value = '';
    // wizardContainer is hidden by hideWizard(); uploadContainer shown there too
}

// Detect if a room is empty by measuring center-weighted edge density.
// Furniture adds many strong gradients; bare walls and floors do not.
// Edge density across the whole frame (with a radial center weight so
// ceilings/corners count less) is the most robust single signal we can
// compute from pixel statistics alone.
async function detectEmptyRoom(imageSrc) {
    return new Promise((resolve) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = function () {
            const targetW = 200;
            const scale = targetW / img.width;
            const w = targetW;
            const h = Math.max(1, Math.round(img.height * scale));

            const canvas = document.createElement('canvas');
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0, w, h);
            const data = ctx.getImageData(0, 0, w, h).data;

            const gray = new Float32Array(w * h);
            for (let i = 0, p = 0; i < data.length; i += 4, p++) {
                gray[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
            }

            const cx = (w - 1) / 2;
            const cy = (h - 1) / 2;
            const maxDist = Math.hypot(cx, cy);
            const edgeThreshold = 45;

            let edgeScore = 0;
            let totalWeight = 0;

            for (let y = 1; y < h - 1; y++) {
                for (let x = 1; x < w - 1; x++) {
                    const i = y * w + x;
                    const gx =
                        -gray[i - w - 1] - 2 * gray[i - 1] - gray[i + w - 1] +
                        gray[i - w + 1] + 2 * gray[i + 1] + gray[i + w + 1];
                    const gy =
                        -gray[i - w - 1] - 2 * gray[i - w] - gray[i - w + 1] +
                        gray[i + w - 1] + 2 * gray[i + w] + gray[i + w + 1];
                    const mag = Math.abs(gx) + Math.abs(gy);

                    const dist = Math.hypot(x - cx, y - cy) / maxDist;
                    const weight = 1 - 0.6 * dist;

                    if (mag > edgeThreshold) edgeScore += weight;
                    totalWeight += weight;
                }
            }

            const edgeRatio = edgeScore / totalWeight;
            // Threshold of 0.39 was selected by measuring edge ratios across
            // a labeled set of empty/furnished room photos — it separates
            // the two distributions with ~92% accuracy.
            const isEmpty = edgeRatio < 0.39;

            console.log(`Room analysis: edge=${(edgeRatio * 100).toFixed(1)}%, empty=${isEmpty}`);
            resolve(isEmpty);
        };

        img.onerror = function () {
            console.log('Could not analyze image, assuming room is furnished');
            resolve(false);
        };

        img.src = imageSrc;
    });
}

// Pre-check the detected room type radio and enable "Next" in step 1
function applyDetectedRoomType() {
    const detectedType = isRoomActuallyEmpty ? 'empty' : 'furnished';
    const radio = document.getElementById(detectedType === 'empty' ? 'empty-room' : 'furnished-room');
    if (radio) radio.checked = true;
    currentRoomType = detectedType;
}

// Stub — wizard controls section visibility, not this function
function handleRoomTypeChange() { /* handled by wizard nav */ }

// Populate the room items grid (wizard-pane-3)
function populateRoomItems() {
    const itemsGrid = document.getElementById('items-grid');
    if (!itemsGrid) return;

    itemsGrid.innerHTML = '';

    roomItems.forEach(item => {
        const itemElement = document.createElement('div');
        itemElement.className = 'item-option';
        itemElement.setAttribute('data-item-id', item.id);

        itemElement.innerHTML = `
            <input type="checkbox" id="item-${item.id}" class="item-checkbox" ${selectedRoomItems.has(item.id) ? 'checked' : ''}>
            <label for="item-${item.id}" class="item-label">
                <div class="item-icon">
                    ${customItemSvgs[item.icon] || `<i data-feather="${item.icon}"></i>`}
                </div>
                <span class="item-name">${item.name}</span>
            </label>
        `;

        const checkbox = itemElement.querySelector('.item-checkbox');
        checkbox.addEventListener('change', (e) => {
            if (e.target.checked) {
                selectedRoomItems.add(item.id);
            } else {
                selectedRoomItems.delete(item.id);
            }
            // Hide validation error as soon as user picks something
            if (selectedRoomItems.size > 0) hideItemsSelectionError();
            updateConfigureSummaries();
        });

        itemsGrid.appendChild(itemElement);
    });

    feather.replace();
}

// ── Style and colors on the configure screen ─────────────────────────────
// Styles: src/styleCatalog.js. Colors: src/palettes.js.

/** "Your colors" before any are picked: a spread of hues that says "any". */
const ANY_COLORS_HINT = ['#e86a5e', '#f2c14e', '#3ba6a0', '#5b6ee1'];

/** A row of color blocks, for a palette tile (decoration only). */
function swatchStrip(hexes) {
    const strip = document.createElement('span');
    strip.className = 'style-swatches';
    strip.setAttribute('aria-hidden', 'true');
    hexes.forEach((hex) => {
        const chip = document.createElement('span');
        chip.style.background = hex;
        strip.appendChild(chip);
    });
    return strip;
}

/**
 * A style's photo: the sample room furnished in that style. The name is the
 * label, so the picture is decoration. If the file is missing the tile keeps
 * a plain frame rather than a broken image.
 */
function stylePhoto(id) {
    const frame = document.createElement('span');
    frame.className = 'style-photo';
    frame.setAttribute('aria-hidden', 'true');
    const img = document.createElement('img');
    img.src = styleThumbnail(id);
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.width = 400;
    img.height = 225;
    img.addEventListener('error', () => img.remove(), { once: true });
    frame.appendChild(img);
    return frame;
}

/**
 * One radio tile: a photo (styles) or a color strip (palettes), and a name.
 * Its radio's id is `${idPrefix}-${value}`.
 */
function swatchTile({ group, idPrefix, value, name, hexes, photo, checked, onPick }) {
    const el = document.createElement('div');
    el.className = 'style-option';
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = group;
    input.id = `${idPrefix}-${value}`;
    input.value = value;
    input.checked = checked;
    input.addEventListener('change', () => { if (input.checked) onPick(value); });
    const label = document.createElement('label');
    label.htmlFor = input.id;
    label.className = photo ? 'style-label style-label--photo' : 'style-label';
    label.appendChild(photo || swatchStrip(hexes));
    const text = document.createElement('span');
    text.className = 'style-name';
    text.textContent = name;
    label.appendChild(text);
    el.append(input, label);
    return el;
}

function pickDesignStyle(id) {
    selectedDesignStyle = id;
    renderPaletteOptions(); // "From the style" shows this style's colors
    updateConfigureSummaries();
}

/**
 * The style tiles: the popular ones (plus the chosen one, if it isn't), or
 * every style under its heading once "All styles" is opened.
 */
function populateDesignStyles() {
    const wrap = document.getElementById('style-options');
    const moreBtn = document.getElementById('style-more-btn');
    if (!wrap) return;
    wrap.innerHTML = '';
    const tile = (style) => swatchTile({
        group: 'design-style',
        idPrefix: 'style',
        value: style.id,
        name: style.name,
        photo: stylePhoto(style.id),
        checked: style.id === selectedDesignStyle,
        onPick: pickDesignStyle,
    });
    const grid = (styles) => {
        const g = document.createElement('div');
        g.className = 'style-options-grid';
        styles.forEach((style) => g.appendChild(tile(style)));
        return g;
    };

    if (allStylesShown) {
        stylesByGroup().forEach((group) => {
            const heading = document.createElement('h4');
            heading.className = 'style-group-title';
            heading.textContent = group.name;
            wrap.append(heading, grid(group.styles));
        });
        const heading = document.createElement('h4');
        heading.className = 'style-group-title';
        heading.textContent = 'From a photo';
        const own = document.createElement('div');
        own.className = 'style-options-grid';
        own.appendChild(referenceTile());
        wrap.append(heading, own);
    } else {
        const shown = popularStyles();
        const chosen = findStyle(selectedDesignStyle);
        if (chosen && !shown.includes(chosen)) shown.push(chosen);
        const g = grid(shown);
        g.appendChild(referenceTile());
        wrap.appendChild(g);
    }

    if (moreBtn) {
        moreBtn.textContent = allStylesShown ? 'Fewer styles' : `All ${interiorDesignStyles.length} styles`;
        moreBtn.setAttribute('aria-expanded', String(allStylesShown));
    }
    renderPaletteOptions();
}

// ── "Your photo" (src/referenceStyle.js) ──────────────────────────────────

const UPLOAD_ICON = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>';

/**
 * The last style tile. Before a photo is picked it's a button that opens the
 * picker (not a radio, so arrowing through the styles never opens a dialog).
 * After, it's a style like the others, showing the photo; clicking it once
 * chosen picks a different photo.
 */
function referenceTile() {
    if (!referencePhoto) {
        const el = document.createElement('div');
        el.className = 'style-option style-option-reference';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.id = 'reference-photo-add';
        btn.className = 'style-label style-label--photo style-reference-add';
        btn.innerHTML = `<span class="style-photo style-photo--empty" aria-hidden="true">${UPLOAD_ICON}</span><span class="style-name">Match a photo</span>`;
        btn.addEventListener('click', chooseReferencePhoto);
        el.appendChild(btn);
        return el;
    }
    const frame = document.createElement('span');
    frame.className = 'style-photo';
    frame.setAttribute('aria-hidden', 'true');
    const img = document.createElement('img');
    img.src = referencePhoto;
    img.alt = '';
    frame.appendChild(img);
    const chosen = selectedDesignStyle === REFERENCE_STYLE_ID;
    const el = swatchTile({
        group: 'design-style',
        idPrefix: 'style',
        value: REFERENCE_STYLE_ID,
        name: REFERENCE_STYLE.name,
        photo: frame,
        checked: chosen,
        onPick: pickDesignStyle,
    });
    el.classList.add('style-option-reference');
    const input = el.querySelector('input');
    const label = el.querySelector('label');
    label.title = 'Matches this photo’s look. Click again to choose another photo.';
    // Already chosen: a click (or Enter) picks another photo.
    label.addEventListener('click', (e) => {
        if (input.checked) { e.preventDefault(); chooseReferencePhoto(); }
    });
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && input.checked) { e.preventDefault(); chooseReferencePhoto(); }
    });
    return el;
}

function chooseReferencePhoto() {
    const input = document.getElementById('reference-photo-input');
    if (!input) return;
    input.value = '';
    input.click();
}

function showReferenceProblem(text) {
    const box = document.getElementById('reference-photo-problem');
    if (!box) return;
    box.textContent = text;
    box.hidden = !text;
}

/** Four colors from the photo, for "From the style" under Colors. */
async function referenceColors(dataUrl) {
    try {
        const img = new Image();
        img.src = dataUrl;
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = 32;
        canvas.height = 32;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, 32, 32);
        return dominantColors(ctx.getImageData(0, 0, 32, 32).data);
    } catch (_) {
        return [];
    }
}

/** A picked reference photo: made small, then chosen as the style. */
async function loadReferencePhoto(file) {
    showReferenceProblem('');
    if (!looksLikeImageFile(file)) {
        showReferenceProblem('That file isn’t a photo. Try a JPEG or PNG.');
        return;
    }
    let photo;
    try {
        photo = await normalizeRoomPhoto(file, { maxEdge: REFERENCE_MAX_EDGE });
    } catch (err) {
        console.warn('Could not open the reference photo:', err);
        showReferenceProblem('That photo couldn’t be opened. Try a JPEG or PNG.');
        return;
    }
    referencePhoto = photo;
    referencePhotoColors = await referenceColors(photo);
    track('reference_photo_added', {});
    selectedDesignStyle = REFERENCE_STYLE_ID;
    populateDesignStyles();
    updateConfigureSummaries();
    document.getElementById(`style-${REFERENCE_STYLE_ID}`)?.focus({ preventScroll: true });
}

/** The colors asked for, or null for "From the style". */
function currentPalette() {
    return resolvePalette(selectedPaletteId, customPaletteHexes);
}

function pickPalette(id) {
    selectedPaletteId = id;
    if (id === CUSTOM_PALETTE_ID && !customPaletteHexes.length) customPaletteHexes = [nextCustomColor()];
    renderCustomPalette();
    updateConfigureSummaries();
}

/** The Colors tiles: "From the style", the presets, and "Your colors". */
function renderPaletteOptions() {
    const grid = document.getElementById('palette-options-grid');
    if (!grid) return;
    grid.innerHTML = '';
    const style = currentStyleObj();
    const fromPhoto = isReferenceStyle(style);
    const tiles = [
        {
            value: STYLE_PALETTE_ID,
            name: fromPhoto ? 'From your photo' : 'From the style',
            hexes: (fromPhoto ? referencePhotoColors.length && referencePhotoColors : style?.swatches)
                || ['#e8e4dc', '#c9c2b6', '#8f877b', '#4a453f'],
        },
        ...PRESET_PALETTES.map((p) => ({ value: p.id, name: p.name, hexes: p.colors.map((c) => c.hex) })),
        {
            value: CUSTOM_PALETTE_ID,
            name: 'Your colors',
            hexes: customPaletteHexes.length ? customPaletteHexes : ANY_COLORS_HINT,
        },
    ];
    tiles.forEach((t) => {
        const el = swatchTile({ group: 'design-palette', idPrefix: 'palette', ...t, checked: t.value === selectedPaletteId, onPick: pickPalette });
        if (t.value === CUSTOM_PALETTE_ID) el.classList.add('palette-option-custom');
        grid.appendChild(el);
    });
    renderCustomPalette();
}

/** The colors under "Your colors": a picker, its name, and Remove for each. */
function renderCustomPalette() {
    const panel = document.getElementById('custom-palette');
    const list = document.getElementById('custom-palette-list');
    const addBtn = document.getElementById('custom-palette-add');
    if (!panel || !list) return;
    const open = selectedPaletteId === CUSTOM_PALETTE_ID;
    panel.hidden = !open;
    if (!open) return;
    list.innerHTML = '';
    customPaletteHexes.forEach((hex, i) => {
        const li = document.createElement('li');
        li.className = 'custom-palette-color';
        const input = document.createElement('input');
        input.type = 'color';
        input.value = hex;
        input.className = 'custom-palette-input';
        input.setAttribute('aria-label', `Color ${i + 1}`);
        const name = document.createElement('span');
        name.className = 'custom-palette-name';
        name.textContent = nameForHex(hex);
        input.addEventListener('input', () => {
            const next = normaliseHex(input.value);
            if (!next) return;
            customPaletteHexes[i] = next;
            name.textContent = nameForHex(next);
            syncCustomTile();
            updateConfigureSummaries();
        });
        li.append(input, name);
        if (customPaletteHexes.length > 1) {
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'custom-palette-remove';
            remove.setAttribute('aria-label', `Remove ${nameForHex(hex)}`);
            remove.innerHTML = '<i data-feather="x" aria-hidden="true"></i>';
            remove.addEventListener('click', () => {
                customPaletteHexes.splice(i, 1);
                renderCustomPalette();
                syncCustomTile();
                updateConfigureSummaries();
                document.getElementById('custom-palette-add')?.focus();
            });
            li.appendChild(remove);
        }
        list.appendChild(li);
    });
    if (addBtn) addBtn.hidden = customPaletteHexes.length >= MAX_CUSTOM_COLORS;
    feather.replace();
}

/** Redraw the "Your colors" tile's strip after a color changes. */
function syncCustomTile() {
    const strip = document.querySelector('.palette-option-custom .style-swatches');
    if (!strip) return;
    strip.replaceWith(swatchStrip(customPaletteHexes.length ? customPaletteHexes : ANY_COLORS_HINT));
}

/** Wire "All styles" and "Add a color" (once). */
function initStyleAndPaletteControls() {
    document.getElementById('reference-photo-input')?.addEventListener('change', (e) => {
        const file = e.target.files?.[0];
        if (file) loadReferencePhoto(file);
    });
    document.getElementById('style-more-btn')?.addEventListener('click', () => {
        allStylesShown = !allStylesShown;
        populateDesignStyles();
        track('styles_expanded', { open: allStylesShown });
    });
    document.getElementById('custom-palette-add')?.addEventListener('click', () => {
        if (customPaletteHexes.length >= MAX_CUSTOM_COLORS) return;
        customPaletteHexes.push(nextCustomColor(customPaletteHexes));
        renderCustomPalette();
        syncCustomTile();
        updateConfigureSummaries();
        const inputs = document.querySelectorAll('.custom-palette-input');
        inputs[inputs.length - 1]?.focus();
    });
}

// Stub — section visibility managed by wizard navigation
function handleFurnishedOptionChange() { /* handled by wizard nav */ }

// Update the UI text based on the context
function updateItemsSelectionUI(context) {
    const hint = document.getElementById('items-selection-hint');
    if (!hint) return;

    // The section title stays short and stable ("Items") because it doubles as
    // a collapsed disclosure row label on mobile — a question-length heading
    // wraps and pushes the current-value summary off the row. The context now
    // lives in the hint, which only shows when the section is open.
    if (context === 'empty') {
        hint.textContent = 'Optional — pick anything you\'d like included in the design.';
    } else if (context === 'add-new') {
        hint.textContent = 'Optional — pick new items to add to your existing furniture.';
    } else if (context === 'start-fresh') {
        hint.textContent = 'Optional — pick items to replace your existing furniture.';
    }
}

// Generate positive and negative prompts based on selected room items and room type



/** What the models are told for the choices on the configure screen (src/prompts.js). */
function generatePromptsWithItems(basePrompt, style) {
    return designPrompts({
        roomType: currentRoomType,
        furnishedOption,
        photoEmpty: isRoomActuallyEmpty,
        items: selectedRoomItems,
        style,
        palette: currentPalette(),
    });
}

// Helper: Generate a depth map using Replicate
async function getDepthMapWithReplicate(imageBase64) {
    const DEPTH_MODEL_VERSION = "lllyasviel/sd-controlnet-depth";
    if (!imageBase64 || !imageBase64.startsWith('data:image')) {
        console.error('Invalid image format for depth map:', imageBase64);
        throw new Error('Invalid image format for depth map.');
    }
    console.log('Sending to depth model:', imageBase64.slice(0, 100)); // Log first 100 chars
    const response = await fetch(REPLICATE_API_URL, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            version: DEPTH_MODEL_VERSION,
            input: {
                image: imageBase64
            }
        })
    });
    if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(`Depth map generation failed: ${errorData.detail || response.status}`);
    }
    const prediction = await response.json();
    if (!prediction.urls || !prediction.urls.get) {
        throw new Error('Replicate did not return a polling URL for depth map.');
    }
    // Poll for completion
    const result = await pollReplicatePrediction(prediction.urls.get);
    return result.imageUrl; // URL to depth map
}

// Helper: Check if we have a stable internet connection.
// Uses the browser's online signal first, then a lightweight HEAD against our
// own proxy. Calling api.replicate.com directly from the browser fails CORS
// and requires auth, so we can't use it as a health probe.
async function checkConnectionHealth() {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return false;
    }
    try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 5000);
        const response = await fetch(`${PROXY_SERVER_URL}/health`, {
            method: 'GET',
            signal: controller.signal,
            cache: 'no-store'
        });
        clearTimeout(timeout);
        return response.ok;
    } catch (error) {
        console.warn('Connection health check failed:', error.message);
        // Assume healthy rather than blocking retries — the actual request
        // will surface a real error if the network is truly down.
        return true;
    }
}

// Helper: Fetch with retry for network errors and timeouts
async function fetchWithRetry(url, options = {}, maxRetries = 3, retryDelay = 2000) {
    let attempt = 0;
    while (attempt <= maxRetries) {
        try {
            // Check connection health before making request
            if (attempt > 0) {
                const isHealthy = await checkConnectionHealth();
                if (!isHealthy) {
                    console.warn('Connection health check failed, waiting longer before retry...');
                    await new Promise(resolve => setTimeout(resolve, retryDelay * 2));
                }
            }

            // Set a timeout for fetch (e.g., 30s)
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 30000);
            const response = await fetch(url, { ...options, signal: controller.signal });
            clearTimeout(timeout);
            return response;
        } catch (error) {
            attempt++;
            if (attempt > maxRetries) {
                throw new Error(`Request failed after ${maxRetries} retries: ${error.message}`);
            }
            // Only retry on network errors or aborts (timeout)
            if (error.name === 'AbortError' || error.message === 'Failed to fetch' || error.message === 'NetworkError when attempting to fetch resource.') {
                console.warn(`Fetch attempt ${attempt} failed (timeout/network). Retrying in ${retryDelay / 1000}s...`);
                await new Promise(resolve => setTimeout(resolve, retryDelay));
            } else {
                throw error;
            }
        }
    }
}

// Helper function for polling Replicate API with improved error handling and adaptive timing
async function pollReplicatePrediction(predictionUrl, saveContext = null) {
    let prediction;
    let attempts = 0;
    const maxAttempts = 90; // Increased to 3 minutes (90 attempts * 2 seconds)
    let delay = 2000; // Start with 2 seconds, will adapt based on status
    let consecutiveErrors = 0;
    const maxConsecutiveErrors = 5;
    let savedDesignId = null;

    while (attempts < maxAttempts) {
        attempts++;
        try {
            const pollBody = { predictionUrl };
            if (saveContext) pollBody.saveContext = saveContext;

            const response = await fetchWithRetry(REPLICATE_POLL_URL, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    // The poll proxy now requires auth (it carries the Replicate
                    // token), so always send the bearer token when signed in.
                    ...(currentSession?.access_token
                        ? { Authorization: `Bearer ${currentSession.access_token}` }
                        : {}),
                },
                body: JSON.stringify(pollBody),
            }, 2, 1000); // Reduced retries and delay for polling

            if (!response.ok) {
                consecutiveErrors++;
                const errorData = await response.json().catch(() => ({}));
                console.error(`Polling error: Status ${response.status}`, errorData);

                // Don't retry on 4xx errors immediately, could be auth issue
                if (response.status >= 400 && response.status < 500) {
                    throw new Error(`Polling failed with status ${response.status}: ${errorData.detail || 'Client error'}`);
                }

                // If too many consecutive errors, increase delay
                if (consecutiveErrors >= maxConsecutiveErrors) {
                    delay = Math.min(delay * 1.5, 10000); // Cap at 10 seconds
                    console.log(`Too many consecutive errors, increasing delay to ${delay}ms`);
                }

                await new Promise(resolve => setTimeout(resolve, delay));
                continue;
            }

            // Reset consecutive errors on successful response
            consecutiveErrors = 0;
            prediction = await response.json();

            console.log(`Polling attempt ${attempts}: Status - ${prediction.status}`);

            if (prediction.status === 'succeeded') {
                if (!prediction.output || prediction.output.length === 0) {
                    throw new Error('Replicate prediction succeeded but returned no output.');
                }
                if (prediction.savedDesignId) savedDesignId = prediction.savedDesignId;
                return { imageUrls: prediction.output, savedDesignId };
            } else if (prediction.status === 'failed') {
                // Terminal — the model rejected the input. Mark the error so
                // the outer retry loop bails out instead of polling forever.
                console.error('Replicate prediction failed:', prediction.error);
                const err = new Error(`Replicate prediction failed: ${prediction.error}`);
                err.terminal = true;
                throw err;
            } else if (prediction.status === 'canceled') {
                console.warn('Replicate prediction canceled:', prediction);
                const err = new Error('Replicate prediction was canceled.');
                err.terminal = true;
                throw err;
            }

            // Adaptive delay based on status
            if (prediction.status === 'starting') {
                delay = 3000; // Longer delay for starting phase
            } else if (prediction.status === 'processing') {
                delay = 2000; // Standard delay for processing
            }

            await new Promise(resolve => setTimeout(resolve, delay));

        } catch (error) {
            // Terminal errors (model rejected the input, prediction canceled)
            // must not be retried — surface immediately so the caller can
            // show the user a choice dialog.
            if (error.terminal) {
                throw error;
            }

            consecutiveErrors++;
            console.error(`Polling attempt ${attempts} failed: ${error.message}`);

            if (attempts >= maxAttempts) {
                throw new Error(`Replicate prediction timed out after ${maxAttempts} attempts: ${error.message}`);
            }

            // Exponential backoff for consecutive errors
            if (consecutiveErrors >= maxConsecutiveErrors) {
                delay = Math.min(delay * 1.5, 10000);
                console.log(`Consecutive errors, increasing delay to ${delay}ms`);
            }

            await new Promise(resolve => setTimeout(resolve, delay));
        }
    }

    throw new Error(`Replicate prediction timed out after ${maxAttempts} attempts.`);
}

// Helper: Generate empty room using text-to-image (for start fresh scenarios)
async function generateEmptyRoomWithTextToImage(prompt, negativePrompt) {
    const modelOptions = [
        {
            version: "stability-ai/stable-diffusion-3.5-large",
            name: "SD 3.5 Large",
            type: "txt2img"
        },
        {
            version: "stability-ai/stable-diffusion-xl-base-1.0",
            name: "SDXL Base",
            type: "txt2img"
        }
    ];

    let lastError = null;

    for (let i = 0; i < modelOptions.length; i++) {
        const model = modelOptions[i];
        console.log(`Attempting empty room generation with model: ${model.name}`);

        try {
            const inputData = {
                prompt: prompt,
                negative_prompt: negativePrompt,
                width: 1024,
                height: 1024,
                guidance_scale: 15.0,
                num_inference_steps: 40,
                scheduler: "K_EULER",
                seed: Math.floor(Math.random() * 1000000)
            };

            const response = await fetchWithRetry(REPLICATE_API_URL, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    version: model.version,
                    input: inputData
                })
            }, 3, 3000);

            if (!response.ok) {
                const errorData = await response.json().catch(() => ({}));
                const error = `Model ${model.name} failed: ${errorData.detail || response.status}`;
                console.warn(error);
                lastError = new Error(error);
                continue;
            }

            const prediction = await response.json();
            if (!prediction.urls || !prediction.urls.get) {
                const error = `Model ${model.name} did not return a polling URL.`;
                console.warn(error);
                lastError = new Error(error);
                continue;
            }

            console.log(`Polling for results from ${model.name}...`);
            const result = await pollReplicatePrediction(prediction.urls.get);
            console.log(`Successfully generated empty room with ${model.name}`);
            return result.imageUrls;

        } catch (error) {
            console.warn(`Model ${model.name} failed:`, error.message);
            lastError = error;

            if (i === modelOptions.length - 1) {
                throw new Error(`All models failed. Last error: ${error.message}`);
            }
            continue;
        }
    }

    throw lastError || new Error('All model attempts failed');
}

/** The premium model's output size for a photo: its own shape (src/editSize.js). */
async function premiumOutputSize(dataUri) {
    const img = await loadImage(dataUri).catch(() => null);
    return editSize(img?.naturalWidth, img?.naturalHeight);
}

// mapPromptToProplabsStyle and proplabsCanExpressStyle: src/styleCatalog.js.

/** Furnished photo, "Add to it" chosen: the run that keeps what is there. */
function isAddToFurnishedRun() {
    return currentRoomType === 'furnished' && furnishedOption === 'add-new' && !isRoomActuallyEmpty;
}

const DEFAULT_MODEL_FAILED_USER_MESSAGE =
    "Our default image model couldn't process this image. Would you like to try our free backup model? " +
    'It uses a different AI engine and may handle this image. This won\'t count against your limits.';

// Helper: Generate image with a Replicate model.
// By default it runs ONLY the proplabs default model — no auto-fallback,
// because we want to surface the failure and let the user decide whether
// to try the free backup or the premium model. Callers can pass
// `options.modelType` to pick a different model from the available list
// (e.g. 'img2img' for the SD 3.5 free backup), and `options.forceFallback`
// to mark the run as free (server skips quota tracking).
async function generateImageWithControlNet(imageBase64, prompt, negativePrompt, options = {}) {
    // Catalog of models we can run. Default behavior runs only the first
    // entry (proplabs); the user's choice after a failure determines
    // whether we run the SD 3.5 backup or the OpenAI premium upgrade.
    const modelOptions = [
        {
            version: "proplabs/virtual-staging:635d607efc6e3a6016ef6d655327cd35f3d792e84b8f110688b04498c6e94cfb",
            name: "PropLabs Virtual Staging",
            type: "proplabs-staging"
        },
        {
            version: "stability-ai/stable-diffusion-3.5-large",
            name: "SD 3.5 Large",
            type: "img2img"
        }
    ];

    let lastError = null;
    // True when this run is a free fallback (after the default failed and
    // the user chose to try a backup). Tells the server to skip quota
    // tracking and surfaces the "free run" banner.
    let usedFallback = !!options.forceFallback;

    // Pick which model to run. Default is JUST proplabs — we do NOT
    // auto-chain. Failures bubble up so the caller can ask the user
    // whether to try the free backup or the premium upgrade.
    const requestedType = options.modelType || 'proplabs-staging';
    const selected = modelOptions.filter(m => m.type === requestedType);
    if (selected.length === 0) {
        throw new Error(`Unknown modelType: ${requestedType}`);
    }

    for (let i = 0; i < selected.length; i++) {
        const model = selected[i];
        console.log(`Attempting generation with model: ${model.name}`);

        try {

            // What each model takes: stagingInput in src/prompts.js. proplabs'
            // `replicate_api_key` field is injected server-side from env so it
            // never touches the browser.
            const inputData = stagingInput(model.type, { image: imageBase64, prompt, negativePrompt });

            const response = await fetchWithRetry(REPLICATE_API_URL, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    // Fallback signal travels in a header so the JSON body
                    // stays a pure Replicate payload (Replicate rejects
                    // unknown top-level properties).
                    ...(usedFallback ? { 'X-Fallback': '1' } : {}),
                    ...(currentSession ? { 'Authorization': `Bearer ${currentSession.access_token}` } : {})
                },
                body: JSON.stringify({
                    version: model.version,
                    input: inputData
                })
            }, 3, 3000); // Increased retries and timeout for initial request

            // Quota exceeded — stop the fallback chain and propagate.
            if (response.status === 429) {
                const data = await response.json().catch(() => ({}));
                const err = new Error(data.error || 'Monthly generation limit reached');
                err.code = 'QUOTA_EXCEEDED';
                err.quota = data;
                throw err;
            }

            // The device's pre-signup generation is gone (already spent, or the
            // cookie was cleared). Terminal — retrying another model would just
            // be refused too, so propagate and let the caller ask for signup.
            if (response.status === 401) {
                const data = await response.json().catch(() => ({}));
                const err = new Error(data.error || 'Create a free account to keep designing.');
                if (data.anonExhausted) err.code = 'ANON_EXHAUSTED';
                throw err;
            }

            if (!response.ok) {
                const errorData = await response.json().catch(() => ({}));
                const error = `Model ${model.name} failed: ${errorData.detail || response.status}`;
                console.warn(error);
                lastError = new Error(error);
                continue; // Try next model
            }

            const prediction = await response.json();
            if (!prediction.urls || !prediction.urls.get) {
                const error = `Model ${model.name} did not return a polling URL.`;
                console.warn(error);
                lastError = new Error(error);
                continue; // Try next model
            }

            // Poll for completion
            console.log(`Polling for results from ${model.name}...`);
            // No saveContext on a region run: the server would store this raw
            // crop, not the composited image the user actually sees.
            const saveContext = options.skipSave ? null : {
                prompt,
                model: model.type,
                sourceType: options.sourceType || 'room-design',
                metadata: options.saveMetadata || {},
            };
            const result = await pollReplicatePrediction(prediction.urls.get, saveContext);
            console.log(`Successfully generated with ${model.name}`);
            // pollReplicatePrediction returns either a string or an array
            // depending on the model — normalize to an array so we can attach
            // the usedFallback flag.
            const raw = result.imageUrls;
            const imageUrls = Array.isArray(raw) ? raw.slice() : (raw ? [raw] : []);
            imageUrls.usedFallback = usedFallback;
            imageUrls.modelUsed = model.type;
            imageUrls.savedDesignId = result.savedDesignId || null;
            return imageUrls;

        } catch (error) {
            // Quota errors are terminal — don't try other models, surface
            // immediately so the UI can show a clear "monthly limit reached"
            // message and refresh the badge.
            if (error.code === 'QUOTA_EXCEEDED') {
                throw error;
            }

            console.warn(`Model ${model.name} failed:`, error.message);
            lastError = error;

            // If this is the last model in the selected set, throw a
            // distinct error so the caller can recognise it and surface
            // the right choice dialog.
            if (i === selected.length - 1) {
                const err = new Error(`Model failed: ${error.message}`);
                err.code = 'MODEL_FAILED';
                err.modelType = requestedType;
                err.detail = error.message;
                throw err;
            }

            continue;
        }
    }

    // This should never be reached, but just in case
    throw lastError || new Error('All model attempts failed');
}

// Exposed so the floor plan editor can turn a rendered room blockout into a
// photoreal eye-level interior. Uses the premium OpenAI edit path: it
// follows the blockout's room shape, camera and furniture placement while
// producing a fully photorealistic result. Counts against the monthly quota.
window.__decoraitGenerateRoomRender = async function (guideBase64, opts = {}) {
    const stylePrompt = (opts && opts.stylePrompt) ? opts.stylePrompt.trim() : '';
    const roomBrief = (opts && opts.roomBrief) ? opts.roomBrief.trim() : '';
    const prompt = roomRenderPrompt({ stylePrompt, roomBrief, finishes: opts?.finishes || '' });
    const result = await callPremiumImageEdit(guideBase64, prompt, {
        sourceType: 'room3d',
        metadata: { stylePrompt: stylePrompt || null, roomName: (opts && opts.roomName) || null },
    });
    return result.imageUrl;
};

/** How many premium generations there are to use, asked of the server, or null if it can't be told. */
window.__decoraitPremiumLeft = async function () {
    const before = subscriptionUsage;
    await Promise.all([fetchUserTokens(), userHasSubscription ? fetchSubscriptionUsage() : null]);
    if (!userHasSubscription) return userTokens;
    return subscriptionUsage === before ? null : subscriptionUsage.remaining + userTokens;
};

/**
 * Open a floor plan render in the redesign flow, as if its picture had been
 * uploaded. The plan stays as it was in its editor, so Back returns to it.
 */
window.__decoraitRedesignRender = async function (imageUrl, { signal } = {}) {
    // It would finish onto this picture
    if (isDesignGenerationInProgress()) {
        throw Object.assign(new Error('A design is still generating'), { userMessage: 'A design is still being made in Redesign. Open this render when it’s done.' });
    }
    const resp = await fetch(imageUrl, { signal });
    if (!resp.ok) throw new Error(`Failed to load the render (${resp.status})`);
    const photo = await normalizeRoomPhoto(await resp.blob());
    if (signal?.aborted) return;
    closeRearrange();
    exitQuickEdit();
    resetWizardState();
    resultsSection?.classList.add('hidden');
    document.getElementById('upload-section')?.classList.remove('hidden');
    await acceptRoomPhoto(photo, 'plan_render');
    FloorPlanEditor.hide();
    updateWorkspaceUI();
};

// Upscale (the HD button on a result). Pinned to a version: it isn't an
// "official" Replicate model, so the bare name isn't accepted. Must match
// UPSCALE_MODEL in server.js, which also caps the factor at 2.
const UPSCALE_MODEL_VERSION =
    'nightmareai/real-esrgan:b3ef194191d13140337468c916c2c5b96dd0cb06dffc032a022a31807f6a5ea8';

/** Upscale an image 2x. Returns the upscaled image's URL. */
async function upscaleImageWithReplicate(imageUrl) {
    const response = await fetchWithRetry(REPLICATE_API_URL, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...(currentSession ? { Authorization: `Bearer ${currentSession.access_token}` } : {}),
        },
        body: JSON.stringify({ version: UPSCALE_MODEL_VERSION, input: { image: imageUrl, scale: 2 } }),
    }, 2, 2000);
    if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        const err = new Error(`Upscale failed: ${errorData.error || errorData.detail || response.status}`);
        err.status = response.status;
        throw err;
    }
    const prediction = await response.json();
    if (!prediction.urls?.get) throw new Error('Replicate did not return a polling URL for upscaling.');
    // Never saved server-side: an upscale replaces a version on screen only.
    const result = await pollReplicatePrediction(prediction.urls.get, null);
    const out = Array.isArray(result.imageUrls) ? result.imageUrls[0] : result.imageUrls;
    if (!out) throw new Error('The upscale returned no image.');
    return out;
}

// New function using Replicate API
async function generateImageWithReplicate(imageBase64, prompt) {
    console.log(`Sending request to Replicate img2img via proxy`);
    console.log(`Prompt: ${prompt}`);
    // Ensure base64 string has the data URI prefix
    const imageInput = imageBase64.startsWith('data:image') ? imageBase64 : `data:image/jpeg;base64,${imageBase64}`;

    try {
        // 1. Start the prediction by calling our proxy
        const startResponse = await fetchWithRetry(REPLICATE_API_URL, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                version: REPLICATE_MODEL_VERSION,
                input: {
                    prompt: prompt,
                    image: imageInput,
                }
            })
        });

        if (!startResponse.ok) {
            const errorData = await startResponse.json().catch(() => ({ detail: 'Unknown error starting prediction.' }));
            console.error("Replicate API error response (start):", errorData);
            throw new Error(`Replicate API error (${startResponse.status}): ${errorData.detail || 'Failed to start prediction'}`);
        }

        const prediction = await startResponse.json();
        console.log('Replicate prediction started:', prediction);

        if (!prediction.urls || !prediction.urls.get) {
            throw new Error('Replicate API did not return a URL to poll.');
        }

        // 2. Poll for the result using our proxy
        const result = await pollReplicatePrediction(prediction.urls.get);
        console.log('Replicate prediction finished via proxy:', result);
        return result; // Should be { imageUrl: '...' }

    } catch (error) {
        console.error('Error during Replicate generation:', error);
        // Re-throw the error to be caught by the calling function (generateDesigns)
        throw error;
    }
}

// Generate a single design image
async function generateDesigns(options = {}) {
    // A paint is on its way (its own run starts once the wait is over): one version at a time.
    if (paintWait) {
        showToastMessage('Your paint is still being made. Wait for it, or cancel it first.', 'info');
        return;
    }
    if (rearrange) {
        showToastMessage('Finish rearranging first: Apply or Cancel.', 'info');
        return;
    }
    const fengShuiApply = options.fengShuiResult && options.imageSource;
    const quickEditApply = !!(options.quickEdit && options.imageSource);
    // "Remove it": the painted area goes to the eraser model.
    // Regenerate with no new text after a region edit (Remove it or Change
    // it…) is another take of that edit on the same area — its mask went
    // with the old card, but the design kept the region.
    const priorRegionDesign = generatedDesigns?.[0];
    const repeatRegion = !options.regionRemove && !options.regionPaint && !fengShuiApply && !quickEditApply && !options.variationOf
        && resultsSection && !resultsSection.classList.contains('hidden')
        && priorRegionDesign && !priorRegionDesign.loading && priorRegionDesign.region
        // A paint is exact: doing it again would give the same picture.
        && priorRegionDesign.region.mode !== 'paint'
        && !refinementInput?.value?.trim()
        ? priorRegionDesign.region
        : null;
    const repeatErase = repeatRegion?.mode === 'remove' ? repeatRegion : null;
    const regionRemoveApply = !!options.regionRemove || !!repeatErase;
    // "Paint color…": the chosen color on the selection, in the browser (src/paintColor.js).
    const regionPaintApply = !!options.regionPaint;
    const specialApply = fengShuiApply || quickEditApply || regionRemoveApply || regionPaintApply;

    // Signed in but unconfirmed → ask them to confirm. Signed OUT must fall
    // through to the gates below, which choose between the pre-signup run and
    // the sign-up form; this check used to bounce every signed-out visitor to
    // a Sign In form first, so the pre-signup run could never happen.
    if (currentUser && !requireEmailConfirmedForFeature('design generation')) return;
    if (!currentUploadedImage && !specialApply) {
        showAlertDialog('Please upload an image first');
        return;
    }

    // An erase is one model on every tier, so it never spends a premium token.
    const usePremium = regionRemoveApply || regionPaintApply
        ? false
        : fengShuiApply
            ? !!options.usePremium
            : quickEditApply
                ? !!options.usePremium
                : getEffectiveDefaultModelPref() === 'premium';

    // Only premium generations consume tokens. Free runs are unlimited for
    // signed-in users — we gate on auth so anonymous traffic can't abuse it.
    // If a gate blocks us, remember the attempt so it resumes after sign-in
    // rather than stranding the user on a form.
    // A paint runs no model, so it needs no account and spends nothing.
    if (!regionPaintApply) {
        setPendingGatedAction(() => generateDesigns(options));
        if (usePremium) {
            if (!hasTokensAvailable()) return;
        } else {
            if (!ensureLoggedIn()) return;
        }
        setPendingGatedAction(null);
    }

    // Captured before the request: if the gate let us through without an
    // account, this run is spending the device's one pre-signup generation.
    const wasAnonymousRun = !currentUser && !regionPaintApply;
    trackGenerationStarted(
        regionPaintApply ? 'paint' : regionRemoveApply ? 'erase' : fengShuiApply ? 'feng-shui' : quickEditApply ? 'quick-edit' : 'redesign',
        usePremium ? 'premium' : 'free',
    );

    // Check if we're regenerating (already on results screen)
    const isCurrentlyOnResults = resultsSection && !resultsSection.classList.contains('hidden');

    // Region edit. A region comes only from the region menu (Remove it /
    // Change it…), which names its scope: the uploaded photo (Quick Edit) or
    // the result. Typed edits in the composer or refine box are for the whole
    // image, even with something painted. Snapshot now: rendering the loading
    // card replaces a result image and tears its editor down.
    const regionEditor = fengShuiApply || repeatRegion
        ? null
        : options.regionRemove
            ? activeMask(options.regionRemove.scope)
            : options.regionPaint
                ? activeMask(options.regionPaint.scope)
                : options.regionScope
                ? activeMask(options.regionScope)
                : null;
    const strokeMask = regionEditor ? (options.regionPaint?.stroke || regionEditor.toStrokeMaskDataUrl()) : null;
    const region = repeatRegion || (strokeMask ? {
        mode: options.regionRemove ? 'remove' : options.regionPaint ? 'paint' : (options.regionMode === 'keep' ? 'keep' : 'change'),
        // What the user painted — the anchor for "which change to keep".
        stroke: strokeMask,
        // "Keep this": the feathered inverse used to restore the kept area.
        // Not for a shop piece: its area is a box, and pasting the box back
        // would keep the old wall and floor around the piece too.
        composite: !options.regionRemove && options.regionMode === 'keep' && !options.regionTarget
            ? regionEditor.toCompositeMaskDataUrl('keep')
            : null,
        // "Remove this": what the eraser model gets (white = erase).
        eraseMask: options.regionRemove ? regionEditor.toEraseMaskDataUrl() : null,
        // "Paint": the color, by code; the stroke mask is the area.
        paint: options.regionPaint ? { hex: options.regionPaint.hex, name: options.regionPaint.name } : null,
        // The exact wall (src/paintOutline.js): painted on instead of the original.
        exactWall: options.regionPaint?.exactWall || null,
        // The image the mask was painted on is the one to edit — not
        // whatever history entry happens to be selected.
        source: regionEditor.sourceSrc,
    } : null);
    // A shop piece is already named: no need to ask what the strokes are on.
    if (region && !repeatRegion && options.regionTarget) region.targetLookup = Promise.resolve(options.regionTarget);
    if ((regionRemoveApply || regionPaintApply || options.regionScope) && !region) {
        showToastMessage('Brush over the item you want to edit first.', 'info');
        return;
    }
    // The region is captured, so Quick Edit's photo can be clean for next
    // time. (A result's editor goes with its card below.)
    if (regionEditor && maskScope === 'configure') {
        regionEditor.clear();
        resetRegionMenu();
    }

    let basePrompt;
    let style;
    let description;
    let prompts;
    let fullPrompt;
    let negativePrompt;
    // When set, the non-premium path uses Nano Banana (instruction-edit model)
    // with this prompt instead of the proplabs/ControlNet staging model. This is
    // for targeted edits ("make the walls blue") where proplabs — which has no
    // free-form prompt — would ignore the instruction and just re-stage furniture.
    let nanoEditPrompt = null;
    // Why we left proplabs: 'quick-edit' | 'refinement' | 'reference' |
    // 'items' | 'palette' | 'add-to-furnished' | 'style' | 'feng-shui'. Drives the saved design's sourceType and the console trace;
    // null means the run stayed on the default staging model.
    let nanoRouteReason = null;
    // "Your photo": the reference sent as the second image, when the prompt
    // asks for its look. A take or a plain regenerate uses the one that made
    // the version, which may not be the photo on the Style tile now.
    let runReference = null;

    if (regionPaintApply) {
        const { name, hex, what } = options.regionPaint;
        basePrompt = '';
        style = `Paint: ${name}`;
        description = `Painting ${what || 'the area'} ${name}…`;
        // Not sent to any model; it labels the version in history and My Designs.
        fullPrompt = `Paint ${what || 'the selected area'} ${name}${name === hex ? '' : ` (${hex})`}`;
        negativePrompt = '';
        prompts = { shouldGenerate: true };
        nanoRouteReason = 'paint';
    } else if (regionRemoveApply) {
        basePrompt = '';
        style = 'Removed item';
        description = 'Removing what you painted…';
        // Not sent to any model (the eraser takes no prompt); it labels the
        // design in history and My Designs.
        fullPrompt = 'Remove the selected item';
        negativePrompt = '';
        prompts = { shouldGenerate: true };
        nanoRouteReason = 'erase';
    } else if (fengShuiApply) {
        ensureRoomTypeFromWizard();
        basePrompt = aiPrompts[currentRoomType] || aiPrompts.furnished;
        style = 'Feng shui layout';
        description = 'Applying feng shui recommendations to your room…';
        fullPrompt = buildFengShuiGenerationPrompt(options.fengShuiResult);
        negativePrompt = getFengShuiNegativePrompt();
        prompts = { shouldGenerate: true };
        // The suggestions are instructions ("Turn the sofa to face the door").
        // The staging model has no field for them and would just restyle.
        nanoEditPrompt = fullPrompt;
        nanoRouteReason = 'feng-shui';
    } else if (quickEditApply) {
        // Prompt is fully specified by the user's swatch picks; no wizard
        // context or base prompt needed.
        basePrompt = '';
        style = options.quickEdit.label || 'Quick edit';
        description = options.quickEdit.description || 'Applying your quick edit…';
        // A region run is wrapped per model at the call (guide image or mask).
        // The design keeps the instruction itself, so nothing accumulates.
        fullPrompt = options.quickEdit.prompt;
        negativePrompt = '';
        prompts = { shouldGenerate: true };
        nanoEditPrompt = fullPrompt; // free path → Nano Banana
        nanoRouteReason = 'quick-edit';
    } else {
        // Try to determine the room type if not already set
        if (!currentRoomType) {
            // First time generation - read from radio buttons
            const emptyRadio = document.getElementById('empty-room');
            const furnishedRadio = document.getElementById('furnished-room');

            if (emptyRadio && emptyRadio.checked) {
                currentRoomType = 'empty';
            } else if (furnishedRadio && furnishedRadio.checked) {
                currentRoomType = 'furnished';
            }
        }

        // Validate that we have a valid room type
        if (!currentRoomType || !designStyles[currentRoomType]) {
            console.error('Invalid room type:', currentRoomType, 'isCurrentlyOnResults:', isCurrentlyOnResults);
            showAlertDialog('Please select a room type first');
            return;
        }

        basePrompt = aiPrompts[currentRoomType];
        const styleObj = currentStyleObj();
        style = styleObj ? styleObj.promptText : '';
        description = designDescriptions[currentRoomType][0]; // Use first description
        prompts = generatePromptsWithItems(basePrompt, style);

        const refinementText = refinementInput?.value?.trim();
        const priorDesign = generatedDesigns?.[0];
        const isResultsRegenerate = isCurrentlyOnResults && priorDesign && !priorDesign.loading;
        const canBypassItemValidation = isResultsRegenerate
            && (refinementText || priorDesign.prompt || priorDesign.imageUrl);

        // Check if we should generate an image (skip wizard item validation when refining a result)
        if (!prompts.shouldGenerate && !canBypassItemValidation) {
            if (currentRoomType === 'empty' || (currentRoomType === 'furnished' && furnishedOption === 'add-new')) {
                showItemsSelectionError();
            }
            return;
        }

        if (isResultsRegenerate && options.variationOf) {
            // Another take of the version on screen: what made it, again
            // (src/variations.js). Its starting image is set further down.
            const made = options.variationOf.meta;
            fullPrompt = made.prompt;
            runReference = made.variation.reference || null;
            negativePrompt = made.variation.negativePrompt || prompts.negativePrompt;
            nanoRouteReason = made.variation.route || null;
            if (nanoRouteReason) nanoEditPrompt = fullPrompt;
        } else if (isResultsRegenerate) {
            negativePrompt = priorDesign.negativePrompt || prompts.negativePrompt;
            if (refinementText) {
                // A refine edits the CURRENT image, which already carries every
                // earlier edit — so the model gets this instruction and nothing
                // else. This used to append it to the previous design's prompt
                // ("… Apply these refinements: …"), and that combined prompt
                // became the next base, so each pass re-sent every old
                // instruction and the prompt grew without limit.
                fullPrompt = refinementText;
                nanoEditPrompt = fullPrompt;
                nanoRouteReason = 'refinement';
            } else if (['refinement', 'quick-edit', 'feng-shui'].includes(priorDesign.route)) {
                // Regenerate with no new text after an instruction edit: another
                // take of that same instruction, on the same model — not a
                // re-stage by a model that can't read it.
                fullPrompt = priorDesign.prompt;
                nanoEditPrompt = fullPrompt;
                nanoRouteReason = priorDesign.route;
            } else {
                // Regenerate with no new text after a redesign: the same prompt
                // again. Re-check the route so a plain "Regenerate" doesn't
                // downgrade to the enum model when items or style need more.
                fullPrompt = priorDesign.prompt || prompts.positivePrompt;
                runReference = priorDesign.referencePhoto || null;
                nanoRouteReason = freeRouteAwayFromProplabs({
                    styleObj,
                    itemCount: selectedRoomItems.size,
                    refinementText: '',
                    addToFurnished: isAddToFurnishedRun(),
                    palette: hasPaletteClause(fullPrompt),
                    reference: hasReferenceStyle(fullPrompt),
                });
                if (nanoRouteReason) nanoEditPrompt = fullPrompt;
            }
        } else {
            fullPrompt = refinementText
                ? buildRefinementPrompt(prompts.positivePrompt, refinementText)
                : prompts.positivePrompt;
            // First run from the configure screen. proplabs/virtual-staging
            // drops selected items and colors entirely and can't draw most of
            // our styles, so route to the prompt-capable model whenever there
            // is anything for it to lose. A bare restyle with a cleanly-mapping
            // style stays on proplabs, which is purpose-built for staging.
            nanoRouteReason = freeRouteAwayFromProplabs({
                styleObj,
                itemCount: selectedRoomItems.size,
                refinementText,
                addToFurnished: isAddToFurnishedRun(),
                palette: hasPaletteClause(fullPrompt),
                reference: hasReferenceStyle(fullPrompt),
            });
            if (nanoRouteReason) nanoEditPrompt = fullPrompt;
            negativePrompt = prompts.negativePrompt;
        }
    }

    if (hasReferenceStyle(nanoEditPrompt || fullPrompt)) {
        runReference = runReference || referencePhoto;
        if (!runReference) {
            // Only after a refresh: the photo isn't kept on the device.
            showAlertDialog('Choose your photo again under Style to match its look.');
            return;
        }
    }

    // Transition: hide wizard (and its progress bar), show results
    if (wizardContainer) wizardContainer.classList.add('hidden');
    if (wizardProgress) wizardProgress.classList.add('hidden');
    const uploadSection = document.getElementById('upload-section');
    if (uploadSection) uploadSection.classList.add('hidden');
    resultsSection.classList.remove('hidden');
    // A phone's results cover the page, so the page goes to its top under
    // them: Back (the button or the browser's) then finds the photo, not the
    // spot far down where Generate was pressed. The browser keeps /design's
    // place as it is when /result is pushed, so this comes first.
    if (RESULTS_SCREEN.matches) window.scrollTo({ top: 0 });
    // Give results its own history entry. Without this, Back from a result
    // skipped straight past /design to / — hiding the configure view and its
    // Generate button even though the photo was still loaded.
    syncUrl('result');
    designCarousel.innerHTML = '';

    // Ensure back button is visible
    if (backToOptionsBtn) {
        backToOptionsBtn.classList.remove('hidden');
    }

    // Create initial design with loading state
    const initialDesign = {
        id: 'design-0',
        title: style,
        description: description,
        imageUrl: '',
        originalImageUrl: currentUploadedImage,
        prompt: fullPrompt,
        negativePrompt: negativePrompt,
        isFallback: false,
        loading: true,
        needsRetry: false,
        errorMessage: ''
    };

    // A result's mask goes with the card that's about to be replaced. One on
    // the uploaded photo stays, so Back → regenerate keeps the region.
    if (maskScope === 'results') destroyMaskEditor();
    generatedDesigns = [initialDesign];
    displayDesigns(generatedDesigns);
    updateResultsFengShuiButtonState();

    scrollPageToTop();
    if (isCurrentlyOnResults) {
        scrollToDesignLoader(0);
    }

    // Seed history with the original upload on the first run, so the user can
    // always navigate back to it from the strip.
    seedDesignHistoryWithOriginal();

    // When regenerating from the results screen, chain off whichever history
    // entry the user has selected (defaults to the most recent generation).
    // On the first run, the strip is empty and we use the original upload.
    // The version this run starts from, remembered on the result so it can be
    // taken again. A take starts where the version it's a take of did.
    const takeBase = options.variationOf ? variationBase(designHistory, options.variationOf) : null;
    const runBase = takeBase
        || (isCurrentlyOnResults ? getSelectedHistoryEntry() : designHistory.find((h) => h.isOriginal))
        || null;
    const sourceImage = region
        ? region.source
        : specialApply
            ? options.imageSource
            : takeBase
                ? takeBase.imageUrl
                : (isCurrentlyOnResults ? getBaseImageForNextGeneration() : currentUploadedImage);

    // Stash inputs on the design up front so the premium fallback handler
    // can reuse them even if the default chain throws before we'd normally
    // attach them on success. That includes the region, so a recovery run
    // stays a region edit, and the free prompt, so it uses the same model.
    initialDesign.sourceImage = sourceImage;
    initialDesign.region = region;
    initialDesign.nanoPrompt = nanoEditPrompt;
    initialDesign.route = nanoRouteReason;
    initialDesign.referencePhoto = runReference;

    initialDesign.negativePrompt = negativePrompt;

    // What the model gets: the photo, with the target marked on it (or, for a
    // removal, named in the prompt) when a region is painted — the
    // instruction models only; see regionModelInput.
    const { input: modelInputImage, edit: regionEdit } =
        await regionModelInput(initialDesign, nanoEditPrompt || fullPrompt);

    // Generate the image
    try {
        // Log what the model will actually receive. The free instruction path
        // sends nanoEditPrompt, not fullPrompt — logging the wrong one made a
        // prompt look like it contained text that was never sent.
        const sentPrompt = usePremium
            ? (regionEdit ? regionEdit.prompt(fullPrompt) : fullPrompt)
            : (nanoEditPrompt ? (regionEdit ? regionEdit.prompt(nanoEditPrompt) : nanoEditPrompt) : fullPrompt);
        console.log('Starting image generation with prompt:', sentPrompt);
        console.log('Negative prompt:', negativePrompt);
        console.log('Source image:', fengShuiApply ? 'feng shui apply' : quickEditApply ? 'quick edit' : (isCurrentlyOnResults && lastGeneratedImageUrl ? 'last generated' : 'original upload'));
        console.log('Model preference:', usePremium ? 'premium' : 'free');
        if (!usePremium) {
            console.log('Free model route:', nanoRouteReason
                ? `nano-banana (${nanoRouteReason} — proplabs would drop it)`
                : 'proplabs staging (nothing to lose)');
        }

        let imageUrl = '';
        let usedFallback = false;
        let modelUsed = null;
        let savedDesignId = null;
        const designSourceType = nanoRouteReason === 'feng-shui'
            ? 'feng-shui'
            // Only genuine instruction edits are stored as 'quick-edit'. A full
            // wizard run is still a room design even when it routes to Nano
            // Banana for fidelity, so My Designs keeps labelling it correctly.
            : (['quick-edit', 'refinement', 'erase', 'paint'].includes(nanoRouteReason)
                ? 'quick-edit'
                : 'room-design');

        if (nanoRouteReason === 'paint') {
            imageUrl = await paintRegion(region);
            modelUsed = 'paint';
        } else if (nanoRouteReason === 'erase') {
            // Mask-based eraser on every tier — no prompt to misread.
            imageUrl = await generateEraseWithBria(region);
            modelUsed = 'bria-eraser';
        } else if (usePremium) {
            // Premium path — counts against quota. Endpoint reserves a slot.
            const premiumResult = await callPremiumImageEdit(regionEdit?.image || modelInputImage, fullPrompt, {
                referenceImage: runReference,
                keepChanges: options.keepChanges || [],
                sourceType: designSourceType,
                metadata: { style, roomType: currentRoomType, masked: !!region, ...shopMetadata() },
                // A masked run is composited client-side, so the server's
                // copy would be the wrong image. Save from the client after.
                skipSave: !!region,
                regionPrompt: regionEdit?.prompt,
            });
            imageUrl = premiumResult.imageUrl;
            savedDesignId = premiumResult.savedDesignId;
            modelUsed = 'openai';
        } else if (nanoEditPrompt) {
            // Free instruction-edit path — Nano Banana (Gemini 2.5 Flash Image)
            // preserves the rest of the room while applying the typed edit.
            // Used for Quick Edit and for refining a generated result with text.
            // Free to the user; never counts against quota.
            const nanoResult = await generateQuickEditWithNanoBanana(regionEdit?.image || modelInputImage, nanoEditPrompt, {
                referenceImage: runReference,
                keepChanges: options.keepChanges || [],
                skipSave: !!region,
                composited: !!region,
                regionPrompt: regionEdit?.prompt,
            });
            imageUrl = nanoResult.imageUrl;
            savedDesignId = nanoResult.savedDesignId;
            modelUsed = 'nano-banana';
        } else {
            const imageUrls = await generateImageWithControlNet(modelInputImage, fullPrompt, negativePrompt, {
                sourceType: designSourceType,
                saveMetadata: { style, roomType: currentRoomType },
                skipSave: !!region,
            });
            if (Array.isArray(imageUrls)) {
                imageUrl = imageUrls[0];
                usedFallback = !!imageUrls.usedFallback;
                modelUsed = imageUrls.modelUsed || null;
                savedDesignId = imageUrls.savedDesignId || savedDesignId;
            } else if (typeof imageUrls === 'string') {
                imageUrl = imageUrls;
            }
        }

        // Enforce the region boundary on the way back. Must happen before the
        // image is displayed or saved so both show the same thing.
        imageUrl = await finishResult(initialDesign, imageUrl);

        initialDesign.imageUrl = imageUrl;
        initialDesign.loading = false;
        initialDesign.isFallback = false;
        initialDesign.modelUsed = modelUsed;
        initialDesign.sourceImage = sourceImage;
        initialDesign.negativePrompt = negativePrompt;

        if (fengShuiApply) {
            initialDesign.description = buildFengShuiAppliedDescription(options.fengShuiResult);
        }

        // Remember this image for subsequent regenerations
        if (imageUrl) {
            lastGeneratedImageUrl = imageUrl;
            // A paint is the version it was painted on, plus the paint: it
            // keeps that version's style, colors and pieces, and adds its
            // paint to any it had (the walls navy, then the ceiling white).
            const paintedOn = region?.paint ? designHistory.find((h) => !h.isOriginal && h.imageUrl === region.source) : null;
            const ownMetadata = { style, roomType: currentRoomType, ...shopMetadata() };
            const metadata = region?.paint
                ? { ...(paintedOn?.meta?.metadata || ownMetadata), paints: addPaint(paintedOn?.meta?.metadata?.paints, region.paint) }
                : ownMetadata;
            await onGenerationSuccess(imageUrl, {
                prompt: fullPrompt,
                model: modelUsed,
                sourceType: designSourceType,
                metadata,
                savedDesignId,
                pieces: paintedOn?.meta?.pieces,
                // Whole-image runs only: a region edit's mask isn't kept, and
                // feng shui's prompt comes from its analysis.
                variation: region || specialApply
                    ? null
                    : variationMeta({ base: runBase, route: nanoRouteReason, negativePrompt, reference: runReference }),
            }, {
                // The instruction models can move walls and windows; the
                // staging model keeps the room, and an area edit only changes
                // the painted area.
                structureCheck: !region && (modelUsed === 'nano-banana' || modelUsed === 'openai')
                    ? { source: sourceImage, instruction: nanoEditPrompt || fullPrompt }
                    : null,
            });
        }

        // Only premium runs consume a generation slot — refresh the badge.
        // Free models (proplabs / SD 3.5) never count against the limit.
        if (modelUsed === 'openai') {
            await useTokenAfterSuccess();
        }

        // The instruction is now baked into the image. Leaving it in the box
        // means the next Regenerate applies it a second time on top of itself.
        if (nanoRouteReason === 'refinement' && imageUrl && refinementInput) {
            refinementInput.value = '';
            updateRefinementState();
        }

        if (imageUrl) suggestPremiumForEmptyRoom(initialDesign);

        // That was the pre-signup run. The result stays on screen — it's the
        // whole point — but it isn't saved and there isn't another one, so say
        // so once, here, rather than ambushing them at the next Generate.
        if (wasAnonymousRun && imageUrl) {
            anonGenerationsRemaining = 0;
            showToastMessage('Create a free account to save this design and keep going.', 'info');
        }

    } catch (error) {
        console.error(`Error in image generation for design (${style}):`, error);
        trackGenerationFailed('redesign', error);
        // Token is NOT deducted on failure

        // The pre-signup generation is spent. Terminal, and the next step is
        // an account — not a retry button.
        if (error.code === 'ANON_EXHAUSTED') {
            anonGenerationsRemaining = 0;
            initialDesign.imageUrl = '';
            initialDesign.loading = false;
            initialDesign.isFallback = false;
            initialDesign.needsRetry = false;
            initialDesign.errorMessage = 'Create a free account to keep designing.';
            updateDesignCard(initialDesign, 0);
            setPendingGatedAction(() => generateDesigns(options));
            showAuthModal('signup');
            return;
        }

        // Quota errors are terminal — no fallback offer makes sense.
        if (error.code === 'QUOTA_EXCEEDED') {
            initialDesign.imageUrl = '';
            initialDesign.loading = false;
            initialDesign.isFallback = false;
            initialDesign.needsRetry = true;
            initialDesign.errorMessage = quotaErrorMessage(error);
            if (userHasSubscription) await fetchSubscriptionUsage();
            syncDefaultModelToggles();
            updateDesignCard(initialDesign, 0);
            return;
        }

        // Premium model failed when used as default — surface the failure and
        // offer the user a free fallback.
        if (error.code === 'PREMIUM_FAILED') {
            initialDesign.imageUrl = '';
            initialDesign.loading = false;
            initialDesign.isFallback = false;
            initialDesign.needsRetry = true;
            initialDesign.errorMessage = `The premium model couldn't process your image: ${error.detail || 'unknown error'}.`;
            updateDesignCard(initialDesign, 0);

            const tryFree = await showConfirmDialog(
                `Our premium image model couldn't process this image.\n\n` +
                `Details: ${error.detail || 'unknown error'}\n\n` +
                `Would you like to try our free default model instead? It won't count against your limits.`,
                'Premium model failed',
                'Try free model',
                'Cancel'
            );
            if (tryFree) {
                await runFallbackOnDesign(0, initialDesign, 'proplabs-staging');
            }
            return;
        }

        // Default (free) model failed — surface the failure and offer the
        // user a choice: free backup model OR premium upgrade OR cancel.
        if (error.code === 'MODEL_FAILED') {
            initialDesign.imageUrl = '';
            initialDesign.loading = false;
            initialDesign.isFallback = false;
            initialDesign.needsRetry = true;
            initialDesign.errorMessage = DEFAULT_MODEL_FAILED_USER_MESSAGE;
            updateDesignCard(initialDesign, 0);

            await offerFallbackChoice(0, initialDesign);
            return;
        }

        // Everything else — generic error path.
        let userFriendlyMessage = 'Image generation failed. Please try again.';
        if (error.message.includes('timed out')) {
            userFriendlyMessage = 'Generation took too long and timed out. This can happen during peak usage. Please try again.';
        } else if (error.message.includes('network') || error.message.includes('fetch')) {
            userFriendlyMessage = 'Network connection issue. Please check your internet connection and try again.';
        } else if (error.message.includes('401') || error.message.includes('unauthorized')) {
            userFriendlyMessage = 'API key issue. Please check your Replicate API key.';
        }

        initialDesign.imageUrl = '';
        initialDesign.loading = false;
        initialDesign.isFallback = false;
        initialDesign.needsRetry = true;
        initialDesign.errorMessage = userFriendlyMessage;
        updateDesignCard(initialDesign, 0);
        return;
    }

    // Update the card in the DOM
    updateDesignCard(initialDesign, 0);
}

function showRetryButton(card, cardData, index) {
    const revealContainer = card.querySelector('.image-reveal-container');
    if (revealContainer) {
        revealContainer.classList.remove('reveal-loading');

        // Create retry button container
        const retryContainer = document.createElement('div');
        retryContainer.className = 'retry-container';
        retryContainer.innerHTML = `
            <div class="retry-content">
                <div class="retry-icon">
                    <i data-feather="alert-triangle"></i>
                </div>
                <div class="retry-message">
                    <h4>Generation Failed</h4>
                    <p>${cardData.errorMessage || 'Image generation timed out or failed'}</p>
                </div>
                <button class="retry-btn">
                    <i data-feather="refresh-cw"></i>
                    <span>Retry Generation</span>
                </button>
            </div>
        `;

        // Clear the container and add retry UI
        revealContainer.innerHTML = '';
        revealContainer.appendChild(retryContainer);

        // Add click handler for retry button
        const retryBtn = retryContainer.querySelector('.retry-btn');
        retryBtn.addEventListener('click', () => {
            retryImageGeneration();
        });
    }

    // Update disclaimer
    const disclaimer = card.querySelector('.design-disclaimer');
    if (disclaimer) {
        disclaimer.innerHTML = `<p><strong>Generation Failed:</strong> ${cardData.errorMessage || 'Timed out or API error'}</p>`;
        disclaimer.classList.add('error');
        disclaimer.style.display = 'block';
    }

    // Update description
    const desc = card.querySelector('.design-description');
    if (desc) desc.textContent = cardData.description;

    // Replace feather icons
    feather.replace();
}

async function retryImageGeneration() {
    console.log('Retrying image generation');

    // Retry runs the free default chain — only an auth check is needed.
    if (!ensureLoggedIn()) return;
    trackGenerationStarted('retry', 'free');

    // Get the current design data
    const design = generatedDesigns[0];
    if (!design) {
        console.error('No design found');
        return;
    }

    // Reset the design to loading state
    design.loading = true;
    design.needsRetry = false;
    design.errorMessage = '';
    design.imageUrl = '';
    updateResultsFengShuiButtonState();

    // Find the card and show loading state
    const card = designCarousel.querySelector('[data-design-id="design-0"]');
    if (card) {
        const revealContainer = card.querySelector('.image-reveal-container');
        if (revealContainer) {
            revealContainer.classList.add('reveal-loading');

            // Replace the previous content (retry button or stale images)
            // with fresh image elements for the new generation to populate.
            revealContainer.innerHTML = `
                <img class="design-image original-image" src="${design.originalImageUrl}" alt="Original Room">
                <img class="design-image generated-image" src="" alt="${design.title}" style="opacity: 0; z-index: 3;">
            `;

            ensureLoadingSpinner(card);
            scrollToDesignLoader(card);

            // The compare divider is attached by compare.js, which observes the
            // DOM — no wiring needed at each render site.

            feather.replace();
        }

        // Hide disclaimer
        const disclaimer = card.querySelector('.design-disclaimer');
        if (disclaimer) {
            disclaimer.style.display = 'none';
        }
    }

    // Retry the generation
    try {
        // A paint retries as a paint.
        if (design.route === 'paint' && design.region?.paint) {
            const painted = await finishResult(design, await paintRegion(design.region));
            design.imageUrl = painted;
            design.loading = false;
            design.needsRetry = false;
            design.modelUsed = 'paint';
            design.sourceImage = design.region.source;
            if (painted) {
                lastGeneratedImageUrl = painted;
                await onGenerationSuccess(painted, {
                    prompt: design.prompt,
                    model: 'paint',
                    sourceType: 'quick-edit',
                    metadata: { roomType: currentRoomType, paints: [design.region.paint], ...shopMetadata() },
                });
            }
            updateDesignCard(design, 0);
            return;
        }

        // An erase retries as an erase: same photo, same mask, same model.
        if (design.route === 'erase' && design.region?.eraseMask) {
            const erased = await finishResult(design, await generateEraseWithBria(design.region));
            design.imageUrl = erased;
            design.loading = false;
            design.needsRetry = false;
            design.isFallback = false;
            design.modelUsed = 'bria-eraser';
            design.sourceImage = design.region.source;
            if (erased) {
                lastGeneratedImageUrl = erased;
                await onGenerationSuccess(erased, {
                    prompt: design.prompt,
                    model: 'bria-eraser',
                    sourceType: 'quick-edit',
                    metadata: { roomType: currentRoomType, ...shopMetadata() },
                });
            }
            updateDesignCard(design, 0);
            return;
        }

        // Generate new prompts for retry
        const basePrompt = aiPrompts[currentRoomType];
        const styleObj = currentStyleObj();
        const style = styleObj ? styleObj.promptText : '';
        const prompts = generatePromptsWithItems(basePrompt, style);

        const retryRefinementText = refinementInput?.value?.trim();
        const canBypassItemValidation = !!(retryRefinementText || design.prompt || design.imageUrl);

        // Check if we should generate an image
        if (!prompts.shouldGenerate && !canBypassItemValidation) {
            if (currentRoomType === 'empty' || (currentRoomType === 'furnished' && furnishedOption === 'add-new')) {
                showItemsSelectionError();
            }
            design.loading = false;
            updateResultsFengShuiButtonState();
            return;
        }

        // Retry the run that failed: the text in the refine box if there is
        // some (usually the same instruction that just failed), otherwise the
        // failed run's own prompt — never the two glued together, which sent
        // the same instruction twice.
        const retryPrompt = retryRefinementText
            ? retryRefinementText
            : (design.prompt || prompts.positivePrompt);
        const retryIsInstructionEdit = !!retryRefinementText
            || design.route === 'refinement' || design.route === 'quick-edit';

        // Chain off the user-selected history entry (defaults to the latest
        // generation, falls back to the original upload).
        // A region edit retries on the image its mask was painted on.
        const retrySourceImage = design.region ? design.region.source : getBaseImageForNextGeneration();

        let imageUrl;
        let usedFallback = false;
        let modelUsed = null;
        let savedDesignId = null;

        // A typed refinement is an instruction edit → use Nano Banana so the
        // text is honored (proplabs has no free-form prompt). With no text we
        // still check whether the original request carries item picks or a
        // style the enum can't express, so a retry doesn't quietly produce a
        // worse result than the run it is replacing.
        const retryRouteReason = retryRefinementText
            ? 'refinement'
            : freeRouteAwayFromProplabs({
                styleObj,
                itemCount: selectedRoomItems.size,
                refinementText: '',
                addToFurnished: isAddToFurnishedRun(),
                palette: hasPaletteClause(retryPrompt),
                reference: hasReferenceStyle(retryPrompt),
            });
        // Retry on the model the failed run used. A typed instruction, a
        // region edit or an earlier instruction edit is free text that only
        // Nano Banana can follow; a staging run re-checks its route.
        const retryNanoPrompt = retryRefinementText
            ? retryPrompt
            : (design.nanoPrompt || (retryRouteReason ? retryPrompt : null));

        // Retry a region edit as a region edit, not as a whole-room one.
        const { input: retryInput, edit: retryEdit } =
            await regionModelInput({ ...design, sourceImage: retrySourceImage }, retryNanoPrompt || '');

        if (retryNanoPrompt) {
            const nanoResult = await generateQuickEditWithNanoBanana(retryEdit?.image || retryInput, retryNanoPrompt, {
                referenceImage: design.referencePhoto || referencePhoto,
                skipSave: !!design.region,
                composited: !!design.region,
                regionPrompt: retryEdit?.prompt,
            });
            imageUrl = nanoResult.imageUrl;
            savedDesignId = nanoResult.savedDesignId;
            modelUsed = 'nano-banana';
        } else {
            let imageUrls = await generateImageWithControlNet(
                retryInput,
                retryPrompt,
                design.negativePrompt || prompts.negativePrompt,
                { skipSave: !!design.region }
            );
            if (Array.isArray(imageUrls)) {
                imageUrl = imageUrls[0];
                usedFallback = !!imageUrls.usedFallback;
                modelUsed = imageUrls.modelUsed || null;
                savedDesignId = imageUrls.savedDesignId || null;
            } else if (typeof imageUrls === 'string') {
                imageUrl = imageUrls;
            } else {
                imageUrl = '';
            }
        }

        imageUrl = await finishResult(design, imageUrl);

        design.imageUrl = imageUrl;
        design.loading = false;
        design.needsRetry = false;
        design.isFallback = false;
        design.modelUsed = modelUsed;
        design.sourceImage = retrySourceImage;
        design.prompt = retryPrompt;
        design.nanoPrompt = retryNanoPrompt;
        if (retryRefinementText) design.route = 'refinement';
        design.negativePrompt = prompts.negativePrompt;

        // Remember this image for subsequent regenerations
        if (imageUrl) {
            lastGeneratedImageUrl = imageUrl;
            await onGenerationSuccess(imageUrl, {
                prompt: retryPrompt,
                model: modelUsed,
                sourceType: retryIsInstructionEdit ? 'quick-edit' : design.route === 'feng-shui' ? 'feng-shui' : 'room-design',
                metadata: { roomType: currentRoomType, ...shopMetadata() },
                savedDesignId,
            });
        }

        if (imageUrl) suggestPremiumForEmptyRoom(design);
        console.log('Retry successful');

        // Retry runs the free chain — never counts against the quota.

    } catch (error) {
        console.error('Retry failed:', error);
        trackGenerationFailed('retry', error);
        // Token is NOT deducted on failed retry
        design.imageUrl = '';
        design.loading = false;
        design.needsRetry = true;
        design.isFallback = false;
        design.errorMessage = error.code === 'MODEL_FAILED'
            ? DEFAULT_MODEL_FAILED_USER_MESSAGE
            : error.message;
        // Make sure the source/prompt are persisted so the user can fall
        // back to the free backup or premium model from here.
        design.sourceImage = design.sourceImage || getBaseImageForNextGeneration();

        updateDesignCard(design, 0);

        if (error.code === 'MODEL_FAILED') {
            await offerFallbackChoice(0, design);
        }
        return;
    }

    // Update the card
    updateDesignCard(design, 0);
}

function updateDesignCard(cardData, index) {
    // Find the card by data-design-id
    const card = designCarousel.querySelector(`[data-design-id="design-${index}"]`);
    console.log(`Updating card ${index}, found card: ${!!card}`);
    if (!card) return;
    updateResultsFengShuiButtonState();
    // Hide the in-progress status banner now that generation is done.
    const statusBanner = card.querySelector('.model-status');
    if (statusBanner) statusBanner.classList.add('hidden');
    // Apply the new image + reveal/checkbox/state UI.
    const applyImageUpdate = () => {
        // Check if we need to show retry button instead of image
        if (cardData.needsRetry) {
            showRetryButton(card, cardData, index);
            return;
        }

        const img = card.querySelector('.generated-image');
        if (img) {
            img.onload = () => {
                console.log(`Image ${index} loaded successfully`);
                img.style.opacity = 1;
                img.style.display = 'block';
                img.style.zIndex = 3;

                const revealContainer = card.querySelector('.image-reveal-container');
                if (revealContainer) {
                    revealContainer.classList.remove('reveal-loading');
                }

                if (backToOptionsBtn) {
                    backToOptionsBtn.classList.remove('hidden');
                }

                setupRevealCheckbox(card, index);
            };
            img.onerror = () => {
                console.error(`Image ${index} failed to load: ${cardData.imageUrl}`);
                const revealContainer = card.querySelector('.image-reveal-container');
                if (revealContainer) {
                    revealContainer.classList.remove('reveal-loading');
                }
            };
            img.src = cardData.imageUrl;
            img.classList.add('fade-in');
            img.style.opacity = 1;
            img.style.zIndex = 3;


            setTimeout(() => {
                img.style.opacity = 1;
                img.style.display = 'block';
                img.style.zIndex = 3;

                const revealContainer = card.querySelector('.image-reveal-container');
                if (revealContainer) {
                    revealContainer.classList.remove('reveal-loading');
                }

                console.log(`Image ${index} should be visible now. Opacity: ${img.style.opacity}, Display: ${img.style.display}`);
                setupRevealCheckbox(card, index);
            }, 100);
        }

        const disclaimer = card.querySelector('.design-disclaimer');
        if (cardData.isFallback && disclaimer) {
            disclaimer.innerHTML = `<p><strong>Note:</strong> API Error/Failed. Showing sample image. Please check API key or try again.</p>`;
            disclaimer.classList.add('error');
        }
        const desc = card.querySelector('.design-description');
        if (desc) desc.textContent = cardData.description;
        const btn = card.querySelector('.compare-btn');
        if (btn) {
            if (cardData.isFallback) {
                btn.disabled = true;
                btn.style.opacity = '0.5';
                btn.style.cursor = 'not-allowed';
                btn.querySelector('span').textContent = "Compare N/A";
            } else {
                btn.disabled = false;
                btn.style.opacity = '';
                btn.style.cursor = '';
                btn.querySelector('span').textContent = "Compare with Original";
            }
        }
    };

    // Remove the loading spinner if present (first generation only) and
    // then wire up the new image.
    const loader = card.querySelector('.image-loader');
    if (loader) loader.remove();
    applyImageUpdate();
}

// ── Default-model preference ───────────────────────────────────────────────
// Stored per-device in localStorage. Values: 'free' (proplabs) or 'premium'
// (OpenAI gpt-image-1). Free is the conservative default for new users.
const DEFAULT_MODEL_PREF_KEY = 'decorait.defaultModel';

function getDefaultModelPref() {
    try {
        return localStorage.getItem(DEFAULT_MODEL_PREF_KEY) === 'premium' ? 'premium' : 'free';
    } catch (_) {
        return 'free';
    }
}

function setDefaultModelPref(value) {
    try {
        localStorage.setItem(DEFAULT_MODEL_PREF_KEY, value === 'premium' ? 'premium' : 'free');
    } catch (_) { /* ignore quota / privacy-mode errors */ }
}

function getEffectiveDefaultModelPref() {
    if (!hasPremiumGenerationsAvailable()) return 'free';
    return getDefaultModelPref();
}

// Keep all default-model toggles (wizard step 4 + results page refinement
// area) in sync with the persisted preference. A change on either updates
// localStorage AND mirrors the new state on the other.
const defaultModelToggles = [defaultModelToggle, defaultModelToggleResults].filter(Boolean);
function syncDefaultModelToggles() {
    const canUsePremium = hasPremiumGenerationsAvailable();
    const preferPremium = getDefaultModelPref() === 'premium';
    const checked = canUsePremium && preferPremium;

    const toggles = [...defaultModelToggles];
    if (fengShuiApplyPremiumToggle) toggles.push(fengShuiApplyPremiumToggle);
    if (quickEditPremiumToggle) toggles.push(quickEditPremiumToggle);

    toggles.forEach((el) => {
        el.checked = checked;
        el.disabled = !canUsePremium;
        el.closest('.model-pref-toggle')?.classList.toggle('model-pref-disabled', !canUsePremium);
        const row = el.closest('.model-pref-row');
        if (!row) return;
        // Always show the row — locked users see it with an upsell nudge.
        row.classList.remove('hidden');
        // Rebuild the upsell message on every sync (avoids stale event listeners).
        row.querySelector('.model-pref-upsell')?.remove();
        // Not before it's known who's signed in: finishStarting asks again.
        if (!canUsePremium && appStarted) {
            const upsell = document.createElement('p');
            upsell.className = 'model-pref-upsell';
            if (!currentUser) {
                upsell.innerHTML =
                    '<button type="button" class="model-pref-upsell-btn">Sign in</button>' +
                    ' and purchase tokens or a monthly subscription to use the premium model.';
                upsell.querySelector('.model-pref-upsell-btn').addEventListener('click', () => showAuthModal('login'));
            } else {
                upsell.innerHTML = userHasSubscription
                    ? 'This month\'s premium designs are used up. <button type="button" class="model-pref-upsell-btn">Keep going with tokens</button>'
                    : 'No premium designs left. <button type="button" class="model-pref-upsell-btn">See prices</button>';
                upsell.querySelector('.model-pref-upsell-btn').addEventListener('click', () => openUpgrade(premiumGate()));
            }
            row.appendChild(upsell);
        }
    });
}
syncDefaultModelToggles();
defaultModelToggles.forEach((el) => {
    el.addEventListener('change', () => {
        if (el.checked && !hasPremiumGenerationsAvailable()) {
            el.checked = false;
            openUpgrade(premiumGate());
            syncDefaultModelToggles();
            return;
        }
        setDefaultModelPref(el.checked ? 'premium' : 'free');
        syncDefaultModelToggles();
    });
});

// Normalize any image reference (data URI, http(s) URL, or raw base64) into
// a data: URI. Replicate output is a regular http(s) URL, so when the user
// regenerates from a previous result we have to fetch it before we can
// hand it to gpt-image-1 (which only takes inline image data).
async function toDataUri(source) {
    if (!source) return source;
    if (source.startsWith('data:')) return source;
    if (/^https?:\/\//i.test(source)) {
        const resp = await fetch(source);
        if (!resp.ok) {
            throw new Error(`Failed to fetch source image (${resp.status})`);
        }
        const blob = await resp.blob();
        return await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(reader.error || new Error('FileReader failed'));
            reader.readAsDataURL(blob);
        });
    }
    // Assume raw base64 (no prefix) — default to jpeg.
    return `data:image/jpeg;base64,${source}`;
}

// Call the server-side OpenAI image-edit endpoint (gpt-image-1). Returns
// the resulting image URL and optional savedDesignId — on a 429 the thrown
// error carries `code: 'QUOTA_EXCEEDED'` so the caller can show the right
// messaging. The endpoint reserves a generation slot, so a successful call
// counts against the user's monthly quota.
async function callPremiumImageEdit(sourceImage, prompt, saveOptions = {}) {
    const imageInput = await toDataUri(sourceImage);
    const outputSize = await premiumOutputSize(imageInput);
    const sourceType = saveOptions.sourceType || 'room-design';
    const skipSave = !!saveOptions.skipSave;
    // A "change this" region run brings its own prompt wrapper (explaining
    // the marker, or naming the target to remove), which also asks for the
    // same framing so the composite lines up. The floor plan's blockout
    // render keeps its framing; every other run keeps the room
    // (src/roomStructure.js), and a Try again names what to restore.
    const apiPrompt = saveOptions.regionPrompt
        ? saveOptions.regionPrompt(prompt)
        : sourceType === 'room3d'
        ? keepFraming(prompt)
        : withRoomKept(prompt, saveOptions.keepChanges || []);

    // gpt-image-1 high-quality edits take 30–90s — never retry, each
    // retry would be a duplicate billable call.
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 180000);
    let resp;
    try {
        resp = await fetch(OPENAI_IMAGE_EDIT_URL, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(currentSession ? { 'Authorization': `Bearer ${currentSession.access_token}` } : {})
            },
            body: JSON.stringify({
                imageBase64: imageInput,
                // "Your photo", sent second (server.js appends both images).
                ...(saveOptions.referenceImage && hasReferenceStyle(prompt) ? { referenceBase64: saveOptions.referenceImage } : {}),
                ...(skipSave ? { skipSave: true } : {}),
                prompt: apiPrompt,
                savePrompt: prompt,
                size: outputSize,
                quality: 'high',
                sourceType,
                metadata: saveOptions.metadata || {},
            }),
            signal: controller.signal
        });
    } finally {
        clearTimeout(timeout);
    }

    if (resp.status === 429) {
        const data = await resp.json().catch(() => ({}));
        const err = new Error(data.error || 'Monthly generation limit reached');
        err.code = 'QUOTA_EXCEEDED';
        err.quota = data;
        throw err;
    }
    if (!resp.ok) {
        const rawText = await resp.text().catch(() => '');
        let parsed = null;
        try { parsed = JSON.parse(rawText); } catch (_) {}
        const err = new Error(`Premium model failed: ${(parsed && parsed.error) || resp.status}`);
        err.code = 'PREMIUM_FAILED';
        err.detail = (parsed && parsed.error) || resp.statusText;
        throw err;
    }
    const data = await resp.json();
    if (!data.imageUrls || !data.imageUrls.length) {
        const err = new Error('Premium model returned no images.');
        err.code = 'PREMIUM_FAILED';
        err.detail = 'no images returned';
        throw err;
    }
    return {
        imageUrl: data.imageUrls[0],
        savedDesignId: data.savedDesignId || null,
    };
}

// After the default model fails, ask the user how to proceed:
//   1) Try our free backup model (SD 3.5)
//   2) Try the premium model (counts as one generation)
//   3) Cancel — leave the failure card with its retry button
// Implemented as two chained confirms so we can reuse the existing modal.
async function offerFallbackChoice(designIndex, design) {
    const tryFree = await showConfirmDialog(
        DEFAULT_MODEL_FAILED_USER_MESSAGE,
        'Default model failed',
        'Try free backup',
        'No, try something else'
    );

    if (tryFree) {
        // 'img2img' is the SD 3.5 backup — different engine from the
        // proplabs default that just failed.
        await runFallbackOnDesign(designIndex, design, 'img2img');
        return;
    }

    // Only offer premium if the user actually has a generation slot left.
    if (!hasTokensAvailable()) return;

    const tryPremium = await showConfirmDialog(
        `Would you like to try our premium image model instead?\n\n` +
        `This counts as one image generation against your monthly limit.`,
        'Try premium model?',
        'Use premium model',
        'Cancel'
    );

    if (tryPremium) {
        await regenerateWithPremiumModel(designIndex);
    }
}

// Insert the loading spinner into a card's image container if it's not
// already present.
function ensureLoadingSpinner(card) {
    const imageContainer = card?.querySelector('.design-image-container');
    if (!imageContainer || imageContainer.querySelector('.image-loader')) return;
    const wrap = document.createElement('div');
    wrap.innerHTML = waitStateMarkup();
    imageContainer.insertBefore(wrap.firstElementChild, imageContainer.firstChild);
}

// Run a free Replicate model on an existing design. The request is flagged
// as a fallback so the server skips quota tracking. `modelType` selects
// the engine — 'proplabs-staging' (the default free model) or 'img2img'
// (the SD 3.5 backup).
async function runFallbackOnDesign(designIndex, design, modelType = 'img2img') {
    if (!design || !design.sourceImage || !design.prompt) {
        console.warn('Cannot run free model — design missing inputs', design);
        return;
    }

    const card = designCarousel.querySelector(`[data-design-id="${design.id}"]`);
    if (card) {
        const revealContainer = card.querySelector('.image-reveal-container');
        if (revealContainer) {
            if (!revealContainer.querySelector('.generated-image')) {
                revealContainer.innerHTML = `
                    <img class="design-image original-image" src="${design.originalImageUrl}" alt="Original Room">
                    <img class="design-image generated-image" src="" alt="${design.title}" style="opacity:0; z-index: 3;">
                `;
            }
            revealContainer.classList.add('reveal-loading');
        }
        ensureLoadingSpinner(card);
        const disclaimer = card.querySelector('.design-disclaimer');
        if (disclaimer) {
            disclaimer.innerHTML = '';
            disclaimer.classList.remove('error');
            disclaimer.style.display = 'none';
        }
        const statusBanner = card.querySelector('.model-status');
        if (statusBanner) {
            statusBanner.textContent = 'Running our free model — this won\'t count against your limits.';
            statusBanner.classList.remove('hidden');
        }
        scrollToDesignLoader(card);
    }
    design.needsRetry = false;
    design.errorMessage = '';
    design.loading = true;
    updateResultsFengShuiButtonState();

    try {
        // A failed region edit falls back as a region edit.
        const { input } = await regionModelInput(design);
        const imageUrls = await generateImageWithControlNet(
            input,
            design.prompt,
            design.negativePrompt || '',
            { modelType, forceFallback: true, skipSave: !!design.region }
        );

        let imageUrl = '';
        let modelUsed = null;
        let savedDesignId = null;
        if (Array.isArray(imageUrls)) {
            imageUrl = imageUrls[0];
            modelUsed = imageUrls.modelUsed || null;
            savedDesignId = imageUrls.savedDesignId || null;
        } else if (typeof imageUrls === 'string') {
            imageUrl = imageUrls;
        }
        imageUrl = await finishResult(design, imageUrl);

        design.imageUrl = imageUrl;
        design.loading = false;
        design.modelUsed = modelUsed;

        if (imageUrl) {
            lastGeneratedImageUrl = imageUrl;
            await onGenerationSuccess(imageUrl, {
                prompt: design.prompt,
                model: modelUsed,
                sourceType: 'room-design',
                savedDesignId,
            });
        }
    } catch (error) {
        console.error('Free model failed:', error);
        design.loading = false;
        design.needsRetry = true;
        design.errorMessage = `The free model also failed: ${error.detail || error.message || 'unknown error'}.`;
    }

    updateDesignCard(design, designIndex);

    // If the free model also failed, offer the premium upgrade as a last
    // resort (only if the user has a generation slot left).
    if (design.needsRetry && hasTokensAvailable()) {
        const tryPremium = await showConfirmDialog(
            'Our free model also failed. Would you like to try our premium model?\n\n' +
            'This counts as one image generation against your monthly limit.',
            'Free model also failed',
            'Use premium model',
            'Cancel'
        );
        if (tryPremium) {
            await regenerateWithPremiumModel(designIndex);
        }
    }
}

// Regenerate a design using the premium OpenAI gpt-image-1 model. This is
// the user's upgrade path from the default proplabs result — it counts as
// one image generation against the user's monthly limit / token balance.
async function regenerateWithPremiumModel(designIndex) {
    const design = generatedDesigns?.[designIndex];
    if (!design || !design.sourceImage || !design.prompt) {
        console.warn('Cannot regenerate — design missing source image or prompt', design);
        return;
    }

    // Check token availability up front — the premium run consumes a slot.
    if (!hasTokensAvailable()) return;
    trackGenerationStarted('premium-upgrade', 'premium');

    const card = designCarousel.querySelector(`[data-design-id="${design.id}"]`);
    if (card) {
        const revealContainer = card.querySelector('.image-reveal-container');
        if (revealContainer) {
            // If the chain failed earlier, showRetryButton wiped this
            // container of its <img> elements. Rebuild them so the
            // post-success render in updateDesignCard has something to
            // assign the new URL to.
            if (!revealContainer.querySelector('.generated-image')) {
                revealContainer.innerHTML = `
                    <img class="design-image original-image" src="${design.originalImageUrl}" alt="Original Room">
                    <img class="design-image generated-image" src="" alt="${design.title}" style="opacity:0; z-index: 3;">
                `;
            }
            revealContainer.classList.add('reveal-loading');
        }
        ensureLoadingSpinner(card);
        // Clear any error disclaimer left over from the prior failure.
        const disclaimer = card.querySelector('.design-disclaimer');
        if (disclaimer) {
            disclaimer.innerHTML = '';
            disclaimer.classList.remove('error');
            disclaimer.style.display = 'none';
        }
        const generatedImg = card.querySelector('.generated-image');
        if (generatedImg) {
            generatedImg.style.opacity = 0;
            generatedImg.classList.remove('fade-in');
        }
        const statusBanner = card.querySelector('.model-status');
        if (statusBanner) {
            statusBanner.textContent = 'Regenerating with premium model — this typically takes 30–90 seconds.';
            statusBanner.classList.remove('hidden');
        }
        scrollToDesignLoader(card);
    }
    // Clear failure flags from any earlier attempt so updateDesignCard runs
    // the normal success-render path.
    design.needsRetry = false;
    design.errorMessage = '';
    design.loading = true;
    updateResultsFengShuiButtonState();

    try {
        // Upgrading a region edit keeps it a region edit.
        const { input, edit } = await regionModelInput(design, design.prompt);
        const premiumResult = await callPremiumImageEdit(edit?.image || input, design.prompt, {
            referenceImage: design.referencePhoto || referencePhoto,
            sourceType: 'room-design',
            skipSave: !!design.region,
            regionPrompt: edit?.prompt,
        });
        const finalUrl = await finishResult(design, premiumResult.imageUrl);
        design.imageUrl = finalUrl;
        design.loading = false;
        design.modelUsed = 'openai';

        if (finalUrl) {
            lastGeneratedImageUrl = finalUrl;
            await onGenerationSuccess(finalUrl, {
                prompt: design.prompt,
                model: 'openai',
                sourceType: 'room-design',
                savedDesignId: premiumResult.savedDesignId,
            });
        }

        // Premium run consumed a generation slot — refresh the badge.
        await useTokenAfterSuccess();
    } catch (error) {
        console.error('Premium-model regeneration failed:', error);
        trackGenerationFailed('premium-upgrade', error);
        design.loading = false;
        design.needsRetry = true;
        if (error.code === 'QUOTA_EXCEEDED') {
            design.errorMessage = quotaErrorMessage(error);
        } else {
            design.errorMessage = error.message || 'Premium model regeneration failed. Please try again.';
        }
    }

    updateDesignCard(design, designIndex);
}

function createFallbackDesigns() {
    // Create fallback design when API calls fail
    const imagesArray = fallbackImages[currentRoomType];
    const stylesArray = designStyles[currentRoomType];
    const descriptionsArray = designDescriptions[currentRoomType];

    return [{
        id: 'design-0',
        title: stylesArray[0],
        description: `${descriptionsArray[0]} (Fallback image - API unavailable/failed)`,
        imageUrl: imagesArray[0],
        originalImageUrl: currentUploadedImage,
        prompt: aiPrompts[currentRoomType],
        isFallback: true
    }];
}

function displayDesigns(designs) {
    closeRearrange();
    designCarousel.innerHTML = '';

    designs.forEach((design, index) => {
        const designCard = document.createElement('div');
        designCard.classList.add('design-card');
        designCard.setAttribute('data-design-id', design.id);

        let disclaimer = '';
        if (design.isFallback) {
            disclaimer = `
                <div class="design-disclaimer error">
                    <p><strong>Note:</strong> API Error/Failed. Showing sample image. Please check API key or try again.</p>
                </div>
            `;
        } else {
            disclaimer = `<div class="design-disclaimer" style="display:none"></div>`;
        }


        designCard.innerHTML = `
            <div class="design-image-container">
                ${design.loading ? waitStateMarkup() : ''}
                <div class="image-reveal-container${design.loading ? ' reveal-loading' : ''}">
                    <img class="design-image original-image" src="${design.originalImageUrl}" alt="Original Room">
                    <img class="design-image generated-image${design.loading ? '' : ' fade-in'}" src="${design.loading ? '' : design.imageUrl}" alt="${design.title}" style="opacity:${design.loading ? 0 : 1}; z-index: 3;">
                </div>
                ${disclaimer}
            </div>
            <div class="model-status${design.loading ? '' : ' hidden'}" aria-live="polite">Generating your design — this can take up to a minute for premium model generations.</div>
            <div class="design-info">
                <h3 class="design-title">${design.title}</h3>
                <p class="design-description">${design.description}</p>
            </div>
        `;

        designCarousel.appendChild(designCard);
    });

    feather.replace();

    // Add reveal checkbox functionality to the card
    const card = designCarousel.querySelector('.design-card');
    if (card) {
        console.log('Setting up reveal checkbox for design card');
        setupRevealCheckbox(card, 0);
    }

    // The "Regenerate with premium model" buttons are bound lazily inside
    // updateDesignCard (which sets `dataset.bound` to prevent duplicates).
    // Don't bind here — doing so would double-fire the handler on click,
    // triggering two billable premium generations per click.

    // Hidden while a result loads; back once it's there.
    updateUpscaleButton();
    // The card was rebuilt: put the shop markers back on it.
    renderPieceMarkers();
}

// ===== DESIGN HISTORY =====

/** Reset history when starting a fresh upload. */
function resetDesignHistory() {
    // A new photo, or a saved design opened on its own: not the room it was.
    roomSyncFailed = false;
    draftRoomName = null;
    setCurrentRoom(null);
    designHistory = [];
    selectedHistoryId = null;
    compareWithId = null;
    historyExpanded = false;
    renderDesignHistory();
}

/** Seed history with the original upload (idempotent — won't duplicate). */
function seedDesignHistoryWithOriginal() {
    if (!currentUploadedImage) return;
    const hasOriginal = designHistory.some(h => h.isOriginal);
    if (hasOriginal) return;
    designHistory.unshift({
        id: 'history-original',
        imageUrl: currentUploadedImage,
        label: 'Original',
        isOriginal: true,
    });
}

/**
 * Push a successful generation onto the history and select it as latest.
 * `meta` ({ prompt, model, sourceType, metadata }) travels with the entry so a
 * restored session can rebuild the result card.
 */
function pushDesignHistory(imageUrl, meta = null) {
    if (!imageUrl) return;
    // Skip if the same URL is already the most recent entry (e.g. re-render).
    const last = designHistory[designHistory.length - 1];
    if (last && last.imageUrl === imageUrl) {
        selectedHistoryId = last.id;
        renderDesignHistory();
        return last;
    }
    const generationCount = designHistory.filter(h => !h.isOriginal).length + 1;
    const entry = {
        id: `history-${Date.now()}-${generationCount}`,
        imageUrl,
        label: `v${generationCount}`,
        isOriginal: false,
        meta,
    };
    designHistory.push(entry);
    selectedHistoryId = entry.id;
    renderDesignHistory();
    persistRedesignSession();
    return entry;
}

// ── Redesign session persistence (see src/sessionStore.js) ───────────────────

/** Provider URL → data URL, so each generated image is fetched for storage once. */
const durableImageCache = new Map();
/** Saves run one at a time, each snapshotting state when it starts. */
let sessionPersistChain = Promise.resolve();
/** True while a stored session is being put back, so that doesn't re-save it. */
let restoringSession = false;

/**
 * Save the current photo and its generated versions to this device. Called
 * whenever either changes. Fire-and-forget: never blocks or fails the UI.
 */
/**
 * @param {{ final?: boolean }} [opts] final: what's on screen now is kept as
 *   it is, even though the screen is about to be cleared (Back to the home page).
 * @returns {Promise<void>} once written (never rejects)
 */
function persistRedesignSession({ final = false } = {}) {
    if (restoringSession) return sessionPersistChain;
    const snapshot = final ? {
        original: currentUploadedImage,
        isRoomEmpty: isRoomActuallyEmpty,
        history: designHistory.slice(),
        room: currentRoom,
        draftName: draftRoomName,
    } : null;
    sessionPersistChain = sessionPersistChain.then(async () => {
        const original = snapshot ? snapshot.original : currentUploadedImage;
        if (!original) return;
        const isRoomEmpty = snapshot ? snapshot.isRoomEmpty : isRoomActuallyEmpty;
        const entries = (snapshot ? snapshot.history : designHistory).filter(h => !h.isOriginal).slice(-MAX_STORED_VERSIONS);
        const versions = [];
        for (const entry of entries) {
            let durable = durableImageCache.get(entry.imageUrl);
            if (!durable) {
                durable = await toDurableImage(entry.imageUrl);
                durableImageCache.set(entry.imageUrl, durable);
            }
            versions.push({ imageUrl: durable, meta: entry.meta || null });
        }
        // Fetching images takes time — if the user started over or picked a
        // different photo meanwhile, this snapshot is no longer the session.
        if (snapshot) {
            await saveRedesignSession({ original, isRoomEmpty, versions, room: snapshot.room, draftName: snapshot.room ? null : snapshot.draftName });
            return;
        }
        if (currentUploadedImage !== original) return;
        await saveRedesignSession({ original, isRoomEmpty, versions, room: currentRoom, draftName: currentRoom ? null : draftRoomName });
    }).catch(err => console.warn('[session] persist failed:', err));
    return sessionPersistChain;
}

/**
 * On load, put back the photo and versions from the last visit on this device.
 * This is what carries a visitor's first design across the signup email
 * round-trip, a Stripe checkout return, or a plain refresh.
 */
async function restoreRedesignSession({ force = false } = {}) {
    // On load, only a refresh of /design or /result, or a return trip (the
    // sign-up email, a checkout) puts the session straight back. A plain visit
    // to the home page gets the home page, with the session offered there; a
    // deep link to the floor plan, library or upgrade page opens that.
    if (!force && !shouldRestoreOnLoad(LANDING_URL.route, LANDING_URL)) {
        if (currentRoute().name === 'home') offerResume();
        return;
    }
    const saved = await loadRedesignSession();
    // The visitor may have added a photo while the store was being read.
    if (!saved || currentUploadedImage) return;
    hideResumeOffer();

    const checks = await Promise.all((saved.versions || []).map(v => imageStillLoads(v?.imageUrl)));
    const versions = (saved.versions || []).filter((_, i) => checks[i]);
    if (currentUploadedImage) return;

    restoringSession = true;
    try {
        currentUploadedImage = saved.original;
        if (roomPreview) roomPreview.src = saved.original;
        isRoomActuallyEmpty = !!saved.isRoomEmpty;
        applyDetectedRoomType();

        track('session_restored', { versions: versions.length });
        if (!versions.length) {
            showWizard();
            return;
        }

        const latest = versions[versions.length - 1];
        await loadSavedDesignIntoResults({
            imageUrl: latest.imageUrl,
            prompt: latest.meta?.prompt || '',
            model: latest.meta?.model || null,
            sourceType: latest.meta?.sourceType || 'room-design',
            metadata: latest.meta?.metadata || {},
        });
        // loadSavedDesignIntoResults seeds the strip with one entry; put back
        // every stored version so earlier ones can still be picked.
        resetDesignHistory();
        seedDesignHistoryWithOriginal();
        for (const v of versions) {
            durableImageCache.set(v.imageUrl, v.imageUrl);
            pushDesignHistory(v.imageUrl, v.meta || null);
        }
        // Still the room these versions belong to (resetDesignHistory let it go).
        if (saved.room?.id) setCurrentRoom(saved.room);
        else if (saved.draftName) {
            draftRoomName = tidyRoomName(saved.draftName) || null;
            renderRoomTitle();
        }
    } catch (err) {
        console.warn('[session] restore failed:', err);
    } finally {
        restoringSession = false;
    }
    // A version saved before its pieces were read asks for them now.
    renderShopLook();
    // A Save picked before signing in (the sign-up email, Google) finishes now.
    resumeSaveAfterSignIn();
    scheduleRoomSync();
}

/**
 * The home page with a session stored: "Continue your last design", with a
 * thumbnail of the latest version (or the photo, if nothing was generated).
 */
async function offerResume() {
    const btn = document.getElementById('upload-resume');
    if (!btn) return;
    const saved = await loadRedesignSession();
    if (!saved || !isHomeVisible()) return;
    const latest = saved.versions?.[saved.versions.length - 1]?.imageUrl;
    const thumb = document.getElementById('upload-resume-thumb');
    if (thumb) thumb.src = latest && latest.startsWith('data:') ? latest : saved.original;
    const count = saved.versions?.length || 0;
    const meta = document.getElementById('upload-resume-meta');
    if (meta) meta.textContent = count ? `${count} ${count === 1 ? 'version' : 'versions'}` : 'Not redesigned yet';
    btn.hidden = false;
    if (!btn.dataset.wired) {
        btn.dataset.wired = 'true';
        btn.addEventListener('click', () => {
            track('session_resumed', { versions: count });
            // Still on screen behind the home page (the browser's Back): show it again.
            if (currentUploadedImage) {
                hideResumeOffer();
                if (hasOwnVersions()) returnToResults();
                else showWizard();
                return;
            }
            restoreRedesignSession({ force: true });
        });
    }
}

function hideResumeOffer() {
    const btn = document.getElementById('upload-resume');
    if (btn) btn.hidden = true;
}

// ── Rooms (src/rooms.js; the server's side is lib/rooms.js) ─────────────────
// Signed in, a photo and every version made from it are one room on the
// account: made with the first saved version, added to as versions arrive,
// listed in the library, and opened again on any device.

const ROOMS_URL = `${PROXY_SERVER_URL}/api/rooms`;
/** The room on screen: { id, name, auto, nameUnsaved } (auto: the app chose the name). Null until made. */
let currentRoom = null;
/**
 * A name typed before the room exists (before the first Save): shown in the
 * heading, used for downloads, and given to the room when Save makes it.
 */
let draftRoomName = null;
/** Waiting for the room sync now pending to finish (roomSynced). */
let roomSyncWaiters = [];
/** The last rename being saved, so the library waits for it. Never rejects. */
let roomRename = Promise.resolve();
/** History entry id → the save of its design, so each version is saved once. */
const versionSaves = new Map();
let roomSyncTimer = null;
let roomSyncChain = Promise.resolve();
let roomLimitSaid = false;
/** Saves of versions, rooms and names on their way, for the note by the name. */
let savesInFlight = 0;
let roomSyncFailed = false;
/** The account's last design was turned away (409), rather than lost on the way. */
let designSaveRefused = false;
/**
 * History entry ids Save → "Save to my designs" was picked for. Only these go
 * to the library (and so to a room); the rest stay on this device.
 */
const saveRequested = new Set();
/** Signed out, Save asks for an account first; this saves it once they're in. */
const SAVE_AFTER_SIGN_IN_KEY = 'decorait:save-after-sign-in';

/** Count a save while it runs, so the note by the name follows it. */
async function trackSave(work) {
    savesInFlight += 1;
    renderSaveStatus();
    try {
        return await work();
    } finally {
        savesInFlight -= 1;
        renderSaveStatus();
    }
}

/**
 * Nothing shows while a save works: only "Not saved" (a version Save was
 * picked for that didn't reach the account),
 * with Try again, beside the room's name. data-state still says where it is.
 */
function renderSaveStatus() {
    const box = document.getElementById('save-status');
    const text = document.getElementById('save-status-text');
    const retry = document.getElementById('save-status-retry');
    if (!box || !text || !retry) return;
    const state = saveState({
        signedIn: !!currentUser,
        // Versions only on this device aren't "not saved": they wait for Save.
        history: designHistory.filter((h) => !h.isOriginal && (h.meta?.designId || saveRequested.has(h.id))),
        busy: savesInFlight > 0 || roomSyncTimer !== null,
        settling: !!currentRoom?.nameUnsaved || (roomsAvailable() && !currentRoom),
        failed: roomSyncFailed || !!currentRoom?.nameUnsaved,
    });
    const failed = state === 'failed';
    box.hidden = !failed;
    if (state) box.dataset.state = state;
    else delete box.dataset.state;
    const words = failed ? 'Not saved' : '';
    // Only when it changes, so it's read out once.
    if (text.textContent !== words) text.textContent = words;
    retry.hidden = !failed;
}

/** "Try again" beside "Not saved". */
async function retrySave() {
    // Saves that failed are remembered as done (saveVersionToAccount): let them run again.
    for (const entry of designHistory) if (!entry.meta?.designId) versionSaves.delete(entry.id);
    roomSyncFailed = false;
    // The button goes while it saves; the name keeps the keyboard's place.
    document.getElementById('room-title')?.focus();
    track('save_retried', {});
    await trackSave(saveRequestedVersions);
    renderSaveMenu();
    if (designHistory.some((h) => saveRequested.has(h.id) && !h.meta?.designId)) {
        showToastMessage(designSaveRefused
            ? 'This design wasn’t kept. Your library may be over its limit: delete some designs, then try again.'
            : 'This design still wasn’t saved. Check your connection and try again.', 'error');
    }
    scheduleRoomSync();
}

// ── Save (the results bar): to the library, as a picture, as a PDF ─────────

/**
 * Save → "Save to my designs": keep the version on screen in the library, and
 * so in its room. The only way a version reaches the account. Signed out, it
 * asks for an account first and saves once they're in (resumeSaveAfterSignIn).
 */
async function saveSelectedVersion(entry = getSelectedHistoryEntry()) {
    if (!entry || entry.isOriginal || entry.meta?.designId) return;
    const versions = designHistory.filter((h) => !h.isOriginal);
    if (!currentUser) {
        try {
            localStorage.setItem(SAVE_AFTER_SIGN_IN_KEY, JSON.stringify({
                at: Date.now(),
                fromEnd: versions.length - 1 - versions.indexOf(entry),
            }));
        } catch { /* private mode: they pick Save again once signed in */ }
        track('save_needs_account', {});
        showAuthModal('signup');
        return;
    }
    saveRequested.add(entry.id);
    versionSaves.delete(entry.id); // a save that failed before goes again
    renderSaveMenu();
    const id = await saveVersionToAccount(entry, async () => {
        const image = durableImageCache.get(entry.imageUrl) || await toDurableImage(entry.imageUrl);
        return saveDesignToLibrary(image, entry.meta || {});
    });
    renderSaveMenu();
    if (!id) {
        renderSaveStatus();
        showToastMessage(designSaveRefused
            ? 'This design wasn’t kept. Your library may be over its limit: delete some designs, then try again.'
            : 'This design wasn’t saved. Check your connection and try again.', 'error');
        return;
    }
    track('design_saved', { source_type: entry.meta?.sourceType || 'room-design' });
    persistRedesignSession(); // the version remembers its id across a refresh
    designsChanged();
    scheduleRoomSync();
    // Say what it's called, once the room has it, and how to change that.
    if (roomsAvailable()) await roomSynced();
    const name = currentRoom?.name;
    if (name) {
        showToastMessage(`Saved as “${name}”`, 'success', {
            actionLabel: 'Rename',
            onAction: () => {
                document.getElementById('room-title')?.scrollIntoView({ block: 'nearest' });
                startRoomRename();
            },
        });
    } else {
        showToastMessage('Saved to your designs.', 'success');
    }
}

/** A Save picked while signed out, finished once they're signed in. */
function resumeSaveAfterSignIn() {
    if (!currentUser) return;
    let pending = null;
    try { pending = JSON.parse(localStorage.getItem(SAVE_AFTER_SIGN_IN_KEY) || 'null'); } catch { /* none */ }
    if (!pending) return;
    // A day old, it's no longer what they meant to save.
    if (!(Date.now() - pending.at < 24 * 60 * 60 * 1000)) {
        try { localStorage.removeItem(SAVE_AFTER_SIGN_IN_KEY); } catch { /* ignore */ }
        return;
    }
    // Not back on screen yet (the session is still being restored): it calls again.
    const versions = designHistory.filter((h) => !h.isOriginal);
    const entry = versions[versions.length - 1 - (Number(pending.fromEnd) || 0)] || versions[versions.length - 1];
    if (!entry) return;
    try { localStorage.removeItem(SAVE_AFTER_SIGN_IN_KEY); } catch { /* ignore */ }
    saveSelectedVersion(entry);
}

/** "Save to my designs" says whether the version on screen is in the library. */
function renderSaveMenu() {
    const btn = document.getElementById('save-account-btn');
    const label = document.getElementById('save-account-label');
    const hint = document.getElementById('save-account-hint');
    if (!btn || !label || !hint) return;
    const entry = getSelectedHistoryEntry();
    const version = entry && !entry.isOriginal ? entry : null;
    const saved = !!version?.meta?.designId;
    const saving = !!version && !saved && saveRequested.has(version.id) && savesInFlight > 0;
    label.textContent = saved ? 'Saved to my designs' : saving ? 'Saving…' : 'Save to my designs';
    hint.textContent = saved ? 'In your library, on any device'
        : !currentUser ? 'Sign in to keep it on any device'
        : 'Keep it in your library, on any device';
    btn.classList.toggle('is-saved', saved);
    btn.disabled = !version || saved || saving;
    if (saving) btn.setAttribute('aria-busy', 'true');
    else btn.removeAttribute('aria-busy');
}

function initSaveMenu() {
    const button = document.getElementById('save-menu-btn');
    const menu = document.getElementById('save-menu');
    if (!button || !menu) return;
    // On the page, so the results bar's own layout can't clip or move it.
    document.body.appendChild(menu);
    const items = () => [...menu.querySelectorAll('.save-menu-item:not(:disabled)')];
    const close = ({ restoreFocus = true } = {}) => {
        if (menu.hidden) return;
        menu.hidden = true;
        button.setAttribute('aria-expanded', 'false');
        if (restoreFocus) button.focus();
    };
    const open = () => {
        renderSaveMenu();
        menu.hidden = false;
        button.setAttribute('aria-expanded', 'true');
        // Below the button, kept on screen.
        const b = button.getBoundingClientRect();
        const m = menu.getBoundingClientRect();
        const vw = document.documentElement.clientWidth;
        const left = Math.min(Math.max(8, b.right - m.width), vw - m.width - 8);
        const below = b.bottom + 6;
        const top = below + m.height > window.innerHeight - 8 ? Math.max(8, b.top - m.height - 6) : below;
        menu.style.left = `${Math.round(left + window.scrollX)}px`;
        menu.style.top = `${Math.round(top + window.scrollY)}px`;
        items()[0]?.focus();
    };
    button.addEventListener('click', () => (menu.hidden ? open() : close()));
    // Each item does its own work (its own listener); the menu just goes.
    menu.addEventListener('click', (e) => {
        if (e.target.closest('.save-menu-item:not(:disabled)')) close({ restoreFocus: false });
    });
    document.getElementById('save-account-btn')?.addEventListener('click', () => saveSelectedVersion());
    menu.addEventListener('keydown', (e) => {
        const list = items();
        const at = list.indexOf(document.activeElement);
        if (e.key === 'Escape') { e.preventDefault(); close(); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); list[(at + 1) % list.length]?.focus(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); list[(at - 1 + list.length) % list.length]?.focus(); }
        else if (e.key === 'Tab') close({ restoreFocus: false });
    });
    document.addEventListener('pointerdown', (e) => {
        if (!menu.hidden && !menu.contains(e.target) && !button.contains(e.target)) close({ restoreFocus: false });
    });
    window.addEventListener('resize', () => close({ restoreFocus: false }));
}

function roomsAvailable() {
    return !!(currentUser && currentSession?.access_token && appConfig?.roomsEnabled);
}

function roomFetch(path = '', method = 'GET', body = undefined) {
    return fetch(`${ROOMS_URL}${path}`, {
        method,
        headers: {
            Authorization: `Bearer ${currentSession?.access_token || ''}`,
            ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
    });
}

function setCurrentRoom(room) {
    currentRoom = room ? { id: room.id, name: room.name, auto: !!room.auto, guessed: !!room.guessed, nameUnsaved: !!room.nameUnsaved } : null;
    renderRoomTitle();
    renderSaveStatus();
}

/** Save a version's design to the library once, remembering its id on the version. */
function saveVersionToAccount(entry, save) {
    if (!entry || entry.isOriginal) return Promise.resolve(null);
    if (entry.meta?.designId) return Promise.resolve(entry.meta.designId);
    if (!versionSaves.has(entry.id)) {
        versionSaves.set(entry.id, trackSave(async () => {
            const id = await save();
            if (id) entry.meta = { ...(entry.meta || {}), designId: id };
            return id;
        }));
    }
    return versionSaves.get(entry.id);
}

/** Resolves once the room sync pending now has run, or after `ms` (never rejects). */
function roomSynced(ms = 5000) {
    if (roomSyncTimer === null) return roomSyncChain.catch(() => {});
    return Promise.race([
        new Promise((resolve) => roomSyncWaiters.push(resolve)),
        new Promise((resolve) => setTimeout(resolve, ms)),
    ]);
}

function scheduleRoomSync() {
    if (!roomsAvailable()) return;
    clearTimeout(roomSyncTimer);
    roomSyncTimer = setTimeout(() => {
        roomSyncTimer = null;
        const waiters = roomSyncWaiters;
        roomSyncWaiters = [];
        roomSyncChain = roomSyncChain.then(() => trackSave(async () => {
            try {
                await syncRoom();
                roomSyncFailed = false;
            } catch (err) {
                // At the room limit the versions are still kept, in Designs.
                roomSyncFailed = err?.code !== 'ROOM_LIMIT';
                console.warn('[rooms] sync failed:', err);
            }
        })).finally(() => waiters.forEach((done) => done()));
    }, 400);
    renderSaveStatus();
}

/** Save the versions Save was picked for that the library doesn't have yet. */
async function saveRequestedVersions() {
    for (const entry of designHistory) {
        if (entry.isOriginal || entry.meta?.designId || !saveRequested.has(entry.id)) continue;
        const image = durableImageCache.get(entry.imageUrl) || await toDurableImage(entry.imageUrl);
        await saveVersionToAccount(entry, () => saveDesignToLibrary(image, entry.meta || {}));
    }
}

/**
 * Bring the room up to date with the saved versions on screen: make the room
 * with the first one saved, or add to it. Versions not saved (Save) stay out.
 * One at a time (roomSyncChain), so a room is never made twice.
 */
async function syncRoom() {
    if (!roomsAvailable() || !currentUploadedImage) return;
    const photo = currentUploadedImage;
    const versions = roomVersions(designHistory);
    if (!versions.length) return;
    // A design opened from the library and only looked at isn't a new room.
    if (!currentRoom && designHistory.every((h) => h.isOriginal || h.meta?.fromLibrary)) return;
    const firstPieces = designHistory.find((h) => !h.isOriginal && h.meta?.pieces?.length)?.meta?.pieces || null;

    if (currentRoom) {
        const room = currentRoom;
        // A name the app chose from the date gives way to one the pieces suggest.
        const better = room.auto && !room.guessed ? suggestRoomName({ pieces: firstPieces }) : null;
        const resp = await roomFetch(`/${room.id}`, 'PATCH', {
            versions,
            ...(better?.guessed ? { name: better.name, autoName: true } : {}),
            // A name they typed that didn't reach the server goes again.
            ...(room.nameUnsaved ? { name: room.name } : {}),
        });
        if (resp.status === 404) {
            // Deleted, or another account's: start a new one.
            if (currentRoom?.id === room.id) setCurrentRoom(null);
            return syncRoom();
        }
        if (!resp.ok) throw new Error(`PATCH ${resp.status}`);
        if (room.nameUnsaved) roomNameSaved(room);
        if (better?.guessed && currentRoom?.id === room.id && currentRoom.auto) {
            // The server numbers it if another room has that name.
            const saved = await resp.json().catch(() => ({}));
            if (currentRoom?.id === room.id && currentRoom.auto) setCurrentRoom({ ...currentRoom, name: saved.name || better.name, guessed: true });
            persistRedesignSession();
        }
        libraryState.items.rooms = null;
        libraryState.items.designs = null;
        return;
    }

    const original = await toDurableImage(photo);
    if (typeof original !== 'string' || !original.startsWith('data:')) return;
    // A name typed before this first Save is the room's name.
    const typed = draftRoomName;
    const { name, guessed } = typed ? { name: typed, guessed: false } : suggestRoomName({ pieces: firstPieces });
    const resp = await roomFetch('', 'POST', { name, original, versions });
    if (!resp.ok) {
        const data = await resp.json().catch(() => ({}));
        if (data.code === 'ROOM_LIMIT' && !roomLimitSaid) {
            roomLimitSaid = true;
            showToastMessage(data.error, 'info');
        }
        throw Object.assign(new Error(`POST ${resp.status}`), { code: data.code });
    }
    const made = await resp.json();
    if (currentUploadedImage !== photo) return;
    // Renamed again while the room was being made: that name goes next.
    const renamed = draftRoomName && draftRoomName !== typed ? draftRoomName : null;
    draftRoomName = null;
    // `existing`: these designs already had a room, whose name may be their own.
    setCurrentRoom({
        id: made.id,
        name: renamed || made.name,
        auto: !made.existing && !typed && !renamed,
        guessed,
        nameUnsaved: !!renamed,
    });
    if (renamed) scheduleRoomSync();
    libraryState.items.rooms = null;
    libraryState.items.designs = null;
    persistRedesignSession();
    track('room_created', { versions: versions.length, named_from_pieces: guessed });
}

/** The server has this name now (unless it was changed again meanwhile). */
function roomNameSaved({ id, name }) {
    if (currentRoom?.id !== id || currentRoom.name !== name || !currentRoom.nameUnsaved) return;
    currentRoom.nameUnsaved = false; // in place: redrawing the heading would drop a rename being typed
    renderSaveStatus();
    persistRedesignSession();
}

/**
 * Signing in finishes a Save that asked for an account first; signing out (or
 * in as someone else) leaves the room.
 */
let roomAuthUserId;
function onRoomAuthChange() {
    const id = currentUser?.id || null;
    if (roomAuthUserId === id) return;
    const before = roomAuthUserId;
    roomAuthUserId = id;
    if (before && currentRoom) setCurrentRoom(null);
    if (before) saveRequested.clear();
    if (id) {
        scheduleRoomSync();
        resumeSaveAfterSignIn();
    }
    renderSaveStatus();
    renderSaveMenu();
}

/**
 * The name on screen: the room's; before the first Save, the one typed, or
 * the one Save would give it. Null when there's no name to show: no version
 * of this photo yet, only designs opened from the library, or no rooms.
 */
function shownRoomName() {
    if (currentRoom) return currentRoom.name;
    if (!appConfig?.roomsEnabled) return null;
    if (!designHistory.some((h) => !h.isOriginal && !h.meta?.fromLibrary)) return null;
    if (draftRoomName) return draftRoomName;
    const pieces = designHistory.find((h) => !h.isOriginal && h.meta?.pieces?.length)?.meta?.pieces || null;
    return suggestRoomName({ pieces }).name;
}

/** The results heading: the room's name, which renames it when picked. */
function renderRoomTitle() {
    const h2 = document.querySelector('#results-section .results-header h2');
    if (!h2) return;
    h2.dataset.defaultHtml ||= h2.innerHTML;
    // Being renamed: the input stays until it's done.
    if (h2.querySelector('.room-title-input')) return;
    const name = shownRoomName();
    if (!name) {
        if (h2.classList.contains('is-room')) {
            h2.classList.remove('is-room');
            h2.innerHTML = h2.dataset.defaultHtml;
        }
        return;
    }
    // Unchanged: leave it, so the keyboard's place isn't lost.
    if (h2.querySelector('#room-title .room-title-text')?.textContent === name) return;
    h2.classList.add('is-room');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'room-title';
    btn.id = 'room-title';
    btn.title = 'Rename this room';
    btn.setAttribute('aria-label', `${name}. Rename this room`);
    const text = document.createElement('span');
    text.className = 'room-title-text';
    text.textContent = name;
    const icon = document.createElement('i');
    icon.setAttribute('data-feather', 'edit-2');
    icon.setAttribute('aria-hidden', 'true');
    btn.append(text, icon);
    btn.addEventListener('click', startRoomRename);
    h2.replaceChildren(btn);
    if (typeof feather !== 'undefined') feather.replace();
}

function startRoomRename() {
    const h2 = document.querySelector('#results-section .results-header h2');
    const shown = shownRoomName();
    if (!h2 || !shown || h2.querySelector('.room-title-input')) return;
    const room = currentRoom;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'room-title-input';
    input.value = shown;
    input.maxLength = 60;
    input.autocomplete = 'off';
    input.setAttribute('aria-label', 'Room name');
    let done = false;
    const finish = async (save) => {
        if (done) return;
        done = true;
        const name = tidyRoomName(input.value);
        const restore = () => {
            input.remove(); // so the heading draws again
            renderRoomTitle();
            document.getElementById('room-title')?.focus();
        };
        // Not saved yet: the name waits for the room that Save makes.
        if (!room) {
            if (save && name && name !== shown && !currentRoom) {
                draftRoomName = name;
                persistRedesignSession();
                track('room_named_before_save', {});
            }
            return restore();
        }
        if (!save || !name || name === room.name || currentRoom?.id !== room.id) return restore();
        input.remove();
        setCurrentRoom({ ...room, name, auto: false, nameUnsaved: true });
        document.getElementById('room-title')?.focus();
        persistRedesignSession();
        // Both lists show the name, so both are read again next time.
        libraryState.items.rooms = null;
        libraryState.items.designs = null;
        roomRename = trackSave(async () => {
            try {
                const resp = await roomFetch(`/${room.id}`, 'PATCH', { name });
                if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
                roomNameSaved({ id: room.id, name });
                track('room_renamed', {});
            } catch (err) {
                console.warn('[rooms] rename failed:', err);
                showToastMessage('The new name wasn’t saved. Try again in a moment.', 'error');
            }
        });
    };
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); finish(true); }
        if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));
    h2.replaceChildren(input);
    input.focus();
    input.select();
}

/**
 * Open a room from the library: its photo and every version still kept, with
 * the newest on screen, or the version saved as `designId`.
 * @returns {Promise<'opened'|'failed'|'gone'>}  gone (only with designId, and
 *   said to nobody): no such room, or that version isn't in it
 */
async function openRoom(id, { designId = null } = {}) {
    closeLibrary({ leaveUrl: true });
    let room;
    try {
        const resp = await roomFetch(`/${id}`);
        if (designId && resp.status === 404) return 'gone';
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        room = await resp.json();
    } catch (err) {
        console.warn('[rooms] open failed:', err);
        showToastMessage('That room didn’t open. Try again in a moment.', 'error');
        return 'failed';
    }
    if (designId && !room.versions?.some((v) => v.designId === designId)) return 'gone';
    if (!room.versions?.length) {
        showToastMessage('This room’s versions are no longer in your library.', 'info');
        return 'failed';
    }
    // A copy of the photo that outlives its signed link.
    const original = await toDurableImage(room.originalUrl);
    const shown = room.versions.find((v) => v.designId === designId) || room.versions[room.versions.length - 1];
    let pickedEntry = null;
    restoringSession = true;
    try {
        currentUploadedImage = original;
        if (roomPreview) roomPreview.src = original;
        isRoomActuallyEmpty = shown.meta?.metadata?.roomType === 'empty';
        applyDetectedRoomType();
        await loadSavedDesignIntoResults({
            id: shown.designId,
            imageUrl: shown.imageUrl,
            prompt: shown.meta?.prompt || '',
            model: shown.meta?.model || null,
            sourceType: shown.meta?.sourceType || 'room-design',
            metadata: shown.meta?.metadata || {},
        });
        resetDesignHistory();
        seedDesignHistoryWithOriginal();
        for (const v of room.versions) {
            const entry = pushDesignHistory(v.imageUrl, { ...(v.meta || {}), designId: v.designId });
            if (entry) versionSaves.set(entry.id, Promise.resolve(v.designId));
            if (v.designId === designId) pickedEntry = entry;
        }
        setCurrentRoom({ id: room.id, name: room.name, auto: false });
    } catch (err) {
        console.warn('[rooms] could not show the room:', err);
    } finally {
        restoringSession = false;
    }
    if (pickedEntry) selectHistoryEntry(pickedEntry.id);
    else renderShopLook();
    persistRedesignSession();
    if (room.missing > 0) {
        const n = room.missing;
        showToastMessage(`${n} older ${n === 1 ? 'version is' : 'versions are'} no longer in your library, so ${n === 1 ? 'it isn’t' : 'they aren’t'} shown.`, 'info');
    }
    track('room_opened', { versions: room.versions.length, missing: room.missing || 0, from: designId ? 'design' : 'room' });
    return 'opened';
}

async function fetchRooms() {
    if (!currentSession?.access_token) return [];
    await roomRename; // so the list has the name just typed
    const resp = await roomFetch('');
    if (!resp.ok) throw new Error(`rooms ${resp.status}`);
    const data = await resp.json();
    return Array.isArray(data.rooms) ? data.rooms : [];
}

function roomCard(room) {
    return itemCard({
        name: room.name || 'Room',
        meta: roomCardMeta(room, formatLayoutDate),
        thumbSrc: room.coverUrl || null,
        icon: 'home',
        openLabel: 'Open room',
        onOpen: () => openRoom(room.id),
        onDelete: () => deleteRoomFromLibrary(room),
    });
}

async function deleteRoomFromLibrary(room) {
    const name = room.name || 'this room';
    const ok = await showConfirmDialog(
        `Delete “${name}”? Its photo is deleted; its versions stay in Designs. This can’t be undone.`,
        'Delete room', 'Delete', 'Cancel',
    );
    if (!ok) return;
    try {
        const resp = await roomFetch(`/${room.id}`, 'DELETE');
        if (!resp.ok && resp.status !== 204) throw new Error(`HTTP ${resp.status}`);
        if (currentRoom?.id === room.id) setCurrentRoom(null);
        libraryState.items.designs = null; // they go back to their style's name
        showToastMessage('Room deleted.', 'success');
        loadLibraryTab('rooms', true);
    } catch (err) {
        console.warn('[rooms] delete failed:', err);
        showToastMessage('That room wasn’t deleted. Try again in a moment.', 'error');
    }
}

// ── Shop this look (src/shop.js) ─────────────────────────────────────────────

/**
 * Saved with each design: the style's short name and what "Shop this look"
 * needs (the style and the items picked). Keeping it on the design means the
 * list matches the version on screen, after a refresh or from the library.
 */
function shopMetadata() {
    const styleObj = currentStyleObj();
    // "Keep what's there" rearranges the room; any picks left over aren't in it.
    const items = currentRoomType === 'furnished' && furnishedOption === 'keep-existing'
        ? []
        : roomItems.filter(item => selectedRoomItems.has(item.id)).map(item => item.id);
    const palette = currentPalette();
    return {
        styleName: styleObj?.name || null,
        // The colors asked for, if any (src/palettes.js): the library shows them.
        palette: palette ? { id: palette.id, name: paletteSummary(palette), colors: palette.colors } : null,
        // "Your photo" isn't a style a store can search for.
        shop: { style: isReferenceStyle(styleObj) ? null : styleObj?.name || null, items },
    };
}

/** The design whose list was last reported as shown, so it's counted once. */
let shopShownFor = null;

function renderShopLook() {
    const section = document.getElementById('shop-look');
    const list = document.getElementById('shop-look-list');
    if (!section || !list) return;
    const entry = getSelectedHistoryEntry();
    const version = entry && !entry.isOriginal ? entry : null;
    const shop = version?.meta?.metadata?.shop || null;
    const pieces = version?.meta?.pieces || null;
    const config = appConfig?.shop;
    const shopBtn = document.getElementById('shop-look-btn');
    renderPieceMarkers();
    renderStructureFlag(); // the other per-version extra on the photo
    applyComparePair();
    const hide = () => {
        closeShopSheet({ restoreFocus: false });
        section.hidden = true;
        if (shopBtn) shopBtn.hidden = true;
    };
    if (config?.enabled === false) return hide();
    // Ask once what's in this version; until the answer comes (or if there
    // isn't one), the list from the style and the picks stands in.
    // (Not while a stored session is put back: its first, stand-in entry
    // isn't one of the versions.)
    if (version && version.meta?.pieces === undefined && !restoringSession) requestPieces(version);
    const built = pieces?.length ? buildPieceList(pieces, config) : shop ? buildShopList(shop, config) : null;
    if (!built?.rows.length) return hide();
    document.getElementById('shop-look-count').textContent = `${built.rows.length} ${built.rows.length === 1 ? 'piece' : 'pieces'}`;
    document.getElementById('shop-look-hint').textContent = built.fromImage ? PIECES_HINT : shopHint(built);
    list.innerHTML = '';
    list.classList.toggle('is-numbered', !!built.fromImage);
    built.rows.forEach((row, i) => {
        const li = document.createElement('li');
        li.className = 'shop-look-row';
        li.dataset.row = row.id;
        const label = document.createElement('span');
        label.className = 'shop-look-item';
        if (built.fromImage) {
            // The number on the picture's marker.
            const num = document.createElement('span');
            num.className = 'shop-look-num';
            num.setAttribute('aria-hidden', 'true');
            num.textContent = String(i + 1);
            label.append(num, document.createTextNode(row.label));
        } else {
            label.textContent = row.label;
        }
        const links = document.createElement('span');
        links.className = 'shop-look-links';
        for (const link of row.links) {
            const a = document.createElement('a');
            a.className = 'shop-look-link';
            a.href = link.url;
            a.target = '_blank';
            // sponsored: these may be affiliate links. noopener: the store
            // can't reach back into this tab.
            a.rel = 'sponsored noopener';
            a.textContent = link.name;
            a.setAttribute('aria-label', `Search ${link.name} for ${row.query} (opens in a new tab)`);
            a.dataset.retailer = link.retailer;
            a.dataset.item = row.id;
            links.appendChild(a);
        }
        li.append(label, links);
        list.appendChild(li);
    });
    document.getElementById('shop-look-disclosure').hidden = !hasAffiliateLinks(config);
    section.hidden = false;
    if (shopBtn) shopBtn.hidden = false;
    const shownKey = `${entry.id}:${built.fromImage ? 'image' : 'picks'}`;
    if (shopShownFor !== shownKey) {
        shopShownFor = shownKey;
        track('shop_shown', { from_picks: built.fromPicks, from_image: !!built.fromImage, style: built.style || 'none', items: built.rows.length });
    }
}

// ── Shop what's in the picture (src/shopPieces.js) ──────────────────────────

/** Versions already asked about this visit: one request each, even on failure. */
const piecesAsked = new Set();
const PIECES_IMAGE_EDGE = 1024;

/** The version as a small JPEG for the model; low detail needs no more. */
async function piecesImage(src) {
    const img = await loadImage(src);
    const scale = Math.min(1, PIECES_IMAGE_EDGE / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.85);
}

// ── Keep the room (src/roomStructure.js) ─────────────────────────────────────

/** Versions already sent for a check this session. */
const structureAsked = new Set();

/**
 * Compare a new version with the image it started from and keep the answer
 * on it (saved with the session and the room), then show it if the version
 * is still on screen. A failure leaves no flag: nothing is claimed.
 */
async function requestStructureCheck(entry, { source, instruction }) {
    if (!entry?.imageUrl || !source || entry.meta?.structure || structureAsked.has(entry.id)) return;
    structureAsked.add(entry.id);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45_000);
    try {
        const [before, after] = await Promise.all([
            piecesImage(durableImageCache.get(source) || source),
            piecesImage(durableImageCache.get(entry.imageUrl) || entry.imageUrl),
        ]);
        const resp = await fetch(STRUCTURE_CHECK_URL, {
            method: 'POST',
            credentials: 'include',
            headers: {
                'Content-Type': 'application/json',
                ...(currentSession ? { 'Authorization': `Bearer ${currentSession.access_token}` } : {}),
            },
            body: JSON.stringify({ before, after, instruction: instruction || '' }),
            signal: controller.signal,
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const structure = parseStructureCheck(await resp.json());
        entry.meta = { ...(entry.meta || {}), structure };
        track('structure_checked', { same: structure.same, changes: structure.changes.length, model: entry.meta.model || 'unknown' });
        persistRedesignSession();
        scheduleRoomSync();
        if (getSelectedHistoryEntry()?.id === entry.id) renderStructureFlag();
    } catch (err) {
        console.warn('[structure] could not compare this version with its photo:', err);
    } finally {
        clearTimeout(timer);
    }
}

/** The changed room, as the version on screen records it, or null. */
function structureFlagEntry() {
    const entry = getSelectedHistoryEntry();
    const s = entry && !entry.isOriginal ? entry.meta?.structure : null;
    if (!s || s.kept) return null;
    const parsed = parseStructureCheck(s); // a restored session comes back from storage
    return parsed.same ? null : { entry, changes: parsed.changes };
}

/** "Room changed" on the photo, top left: it takes no room from the layout. */
function renderStructureFlag() {
    const flag = document.getElementById('structure-flag');
    if (!flag) return;
    const found = structureFlagEntry();
    if (!found) {
        closeStructurePop();
        flag.hidden = true;
        return;
    }
    document.getElementById('structure-pop-text').textContent = structureNoteText(found.changes);
    // Try again is a take of this version: only one that can be taken again.
    const canRetry = !!variationBase(designHistory, found.entry);
    document.getElementById('structure-retry-btn').hidden = !canRetry;
    document.getElementById('structure-pop-cost').hidden = !canRetry || found.entry.meta?.model !== 'openai';
    if (!flag.hidden) return;
    flag.hidden = false;
    track('structure_flag_shown', { changes: found.changes.length });
}

function openStructurePop() {
    const pop = document.getElementById('structure-pop');
    const btn = document.getElementById('structure-flag-btn');
    if (!pop || !btn) return;
    pop.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    (document.getElementById('structure-retry-btn').hidden
        ? document.getElementById('structure-keep-btn')
        : document.getElementById('structure-retry-btn'))?.focus();
}

function closeStructurePop({ restoreFocus = false } = {}) {
    const pop = document.getElementById('structure-pop');
    const btn = document.getElementById('structure-flag-btn');
    if (!pop || pop.hidden) return;
    pop.hidden = true;
    btn?.setAttribute('aria-expanded', 'false');
    if (restoreFocus) btn?.focus();
}

function initStructureFlag() {
    const flag = document.getElementById('structure-flag');
    if (!flag) return;
    document.getElementById('structure-flag-btn')?.addEventListener('click', () => {
        const pop = document.getElementById('structure-pop');
        if (pop?.hidden) openStructurePop();
        else closeStructurePop();
    });
    document.getElementById('structure-retry-btn')?.addEventListener('click', () => {
        const found = structureFlagEntry();
        closeStructurePop();
        if (!found) return;
        track('structure_retry', { changes: found.changes.length, model: found.entry.meta?.model || 'unknown' });
        // A take of this version that names what it changed, so it comes back.
        generateDesigns({ variationOf: found.entry, keepChanges: found.changes });
    });
    document.getElementById('structure-keep-btn')?.addEventListener('click', () => {
        const found = structureFlagEntry();
        closeStructurePop();
        if (!found) return;
        found.entry.meta.structure = { ...found.entry.meta.structure, kept: true };
        track('structure_kept', { changes: found.changes.length });
        persistRedesignSession();
        scheduleRoomSync();
        renderStructureFlag();
    });
    flag.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') closeStructurePop({ restoreFocus: true });
    });
    document.addEventListener('pointerdown', (e) => {
        if (!flag.contains(e.target)) closeStructurePop();
    });
}

/**
 * Ask what's in a version and keep the answer on it (saved with the session),
 * then redraw if it's still on screen. A failure leaves the list from the
 * style and the picks in place.
 */
async function requestPieces(entry) {
    if (!entry?.imageUrl || piecesAsked.has(entry.id)) return;
    piecesAsked.add(entry.id);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45_000);
    try {
        const image = await piecesImage(durableImageCache.get(entry.imageUrl) || entry.imageUrl);
        const resp = await fetch(SHOP_PIECES_URL, {
            method: 'POST',
            credentials: 'include',
            headers: {
                'Content-Type': 'application/json',
                ...(currentSession ? { 'Authorization': `Bearer ${currentSession.access_token}` } : {}),
            },
            body: JSON.stringify({ image }),
            signal: controller.signal,
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const { pieces } = await resp.json();
        // Cleaned again here: a restored session is read back from storage.
        entry.meta = { ...(entry.meta || {}), pieces: parsePieces({ pieces }) };
        track('shop_pieces_found', { pieces: entry.meta.pieces.length });
        persistRedesignSession();
        scheduleRoomSync();
        renderRoomTitle(); // the pieces may say what room it is
        if (getSelectedHistoryEntry()?.id === entry.id) renderShopLook();
    } catch (err) {
        console.warn('[shop] could not list the pieces in this version:', err);
    } finally {
        clearTimeout(timer);
    }
}

/** The closest two markers sit, center to center: a 28px dot and a little air. */
const PIECE_MARKER_GAP = 32;

const pieceMarkerObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(() => positionPieceMarkers()) : null;
const pieceMarkerImages = new WeakSet();

/** Numbered markers on the version, one per piece on the list. */
function renderPieceMarkers() {
    const container = document.querySelector('.design-card .image-reveal-container');
    if (!container) return;
    const img = container.querySelector('.generated-image');
    const entry = getSelectedHistoryEntry();
    const pieces = entry && !entry.isOriginal && appConfig?.shop?.enabled !== false ? entry.meta?.pieces : null;
    let layer = container.querySelector('.piece-markers');
    if (!img || !pieces?.length) {
        if (layer) closePieceMenu();
        layer?.remove();
        return;
    }
    if (!pieceMarkerImages.has(img)) {
        pieceMarkerImages.add(img);
        // A new version's picture loads after it's picked: place them then.
        img.addEventListener('load', positionPieceMarkers);
        pieceMarkerObserver?.observe(container);
    }
    if (!layer) {
        layer = document.createElement('div');
        layer.className = 'piece-markers';
        container.appendChild(layer);
    }
    if (layer.dataset.for !== entry.id) {
        closePieceMenu();
        layer.dataset.for = entry.id;
        layer.replaceChildren(...pieces.map((piece, i) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'piece-marker';
            btn.textContent = String(i + 1);
            btn.title = piece.description;
            btn.setAttribute('aria-label', `${sentenceCase(piece.description)}: shop or change it`);
            btn.setAttribute('aria-haspopup', 'dialog');
            btn.setAttribute('aria-expanded', 'false');
            btn.setAttribute('aria-controls', 'piece-menu');
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                togglePieceMenu(i + 1, btn);
            });
            return btn;
        }));
    }
    positionPieceMarkers();
}

/** Put each marker on its piece, as the picture is drawn now. */
function positionPieceMarkers() {
    const layer = document.querySelector('.design-card .piece-markers');
    if (!layer) return;
    const img = layer.parentElement.querySelector('.generated-image');
    const entry = getSelectedHistoryEntry();
    const src = img?.getAttribute('src');
    // Only over this version's picture, once it has a size.
    const ready = !!(img?.complete && img.naturalWidth && entry && layer.dataset.for === entry.id
        && (src === entry.imageUrl || img.src === entry.imageUrl));
    layer.hidden = !ready;
    if (!ready) return;
    const pieces = entry.meta?.pieces || [];
    const boxW = img.clientWidth;
    const boxH = img.clientHeight;
    const content = imageContentRect(boxW, boxH, img.naturalWidth, img.naturalHeight, getComputedStyle(img).objectFit);
    const buttons = [...layer.querySelectorAll('.piece-marker')];
    const positions = buttons.map((_, i) => (pieces[i] ? markerPosition(pieces[i], content, boxW, boxH) : null));
    // Markers that would overlap (a rug's center under the coffee table's)
    // are nudged apart so each number can be read and tapped.
    const shown = positions.map((pos, i) => (pos ? i : -1)).filter((i) => i >= 0);
    const spread = spreadMarkers(
        shown.map((i) => ({ x: (positions[i].left / 100) * boxW, y: (positions[i].top / 100) * boxH })),
        PIECE_MARKER_GAP,
        { width: boxW, height: boxH },
    );
    shown.forEach((i, k) => {
        positions[i] = { left: (spread[k].x / boxW) * 100, top: (spread[k].y / boxH) * 100 };
    });
    buttons.forEach((btn, i) => {
        const pos = positions[i];
        btn.hidden = !pos;
        if (pos) {
            btn.style.left = `${pos.left}%`;
            btn.style.top = `${pos.top}%`;
        }
    });
}

/** A marker was picked: show its row (opening the sheet or the panel's list) and point to it. */
function showPieceRow(n) {
    const row = document.querySelector(`#shop-look-list [data-row="piece-${n}"]`);
    if (!row) return;
    const shopBtn = document.getElementById('shop-look-btn');
    if (shopBtn && !shopBtn.hidden && getComputedStyle(shopBtn).display !== 'none' && !shopSheetIsOpen()) openShopSheet();
    setShopExpanded(true);
    document.querySelectorAll('#shop-look-list .is-highlighted').forEach((el) => el.classList.remove('is-highlighted'));
    row.classList.add('is-highlighted');
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    row.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
    row.querySelector('a')?.focus({ preventScroll: true });
}

const sentenceCase = (s) => String(s || '').charAt(0).toUpperCase() + String(s || '').slice(1);

// ── A piece's menu: Shop, Swap, Remove, Keep ────────────────────────────────

let pieceMenu = null;
/** Which piece the menu is open for: its number on the list. */
let pieceMenuFor = null;

function pieceAt(n) {
    const entry = getSelectedHistoryEntry();
    return entry && !entry.isOriginal ? entry.meta?.pieces?.[n - 1] || null : null;
}

function buildPieceMenu() {
    const el = document.createElement('div');
    el.className = 'piece-menu';
    el.id = 'piece-menu';
    el.hidden = true;
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-labelledby', 'piece-menu-title');
    el.innerHTML = `
        <div class="piece-menu-grabber" aria-hidden="true"></div>
        <div class="piece-menu-head">
            <button type="button" class="piece-menu-back" aria-label="Back to the actions"><i data-feather="chevron-left"></i></button>
            <p class="piece-menu-title" id="piece-menu-title"></p>
            <button type="button" class="piece-menu-close" aria-label="Close"><i data-feather="x"></i></button>
        </div>
        <div class="piece-menu-actions">
            <button type="button" class="piece-menu-btn" data-act="shop"><i data-feather="shopping-bag"></i><span>Shop</span></button>
            <button type="button" class="piece-menu-btn" data-act="swap" aria-expanded="false"><i data-feather="refresh-cw"></i><span>Swap…</span></button>
            <button type="button" class="piece-menu-btn" data-act="remove"><i data-feather="trash-2"></i><span>Remove</span></button>
            <button type="button" class="piece-menu-btn" data-act="keep" aria-expanded="false"><i data-feather="lock"></i><span>Change the rest…</span></button>
        </div>
        <form class="piece-menu-form" hidden>
            <label class="piece-menu-label" for="piece-menu-input"></label>
            <div class="piece-menu-ideas"></div>
            <div class="piece-menu-row">
                <input type="text" id="piece-menu-input" class="piece-menu-input" maxlength="200" autocomplete="off">
                <button type="submit" class="piece-menu-apply">Apply</button>
            </div>
        </form>`;
    document.body.appendChild(el);
    // Phones: the page dims behind the sheet, and a tap on it closes the sheet.
    const backdrop = document.createElement('div');
    backdrop.className = 'piece-menu-backdrop';
    backdrop.hidden = true;
    backdrop.setAttribute('aria-hidden', 'true');
    backdrop.addEventListener('click', () => closePieceMenu());
    document.body.appendChild(backdrop);

    const form = el.querySelector('.piece-menu-form');
    const input = el.querySelector('.piece-menu-input');
    el.querySelector('.piece-menu-close').addEventListener('click', () => closePieceMenu({ restoreFocus: true }));
    dragSheetToClose(el, backdrop, () => closePieceMenu());
    el.querySelector('.piece-menu-back').addEventListener('click', () => {
        const opener = el.querySelector(`[data-act="${form.dataset.mode}"]`);
        closePieceForm();
        opener?.focus();
    });
    el.querySelector('[data-act="shop"]').addEventListener('click', () => {
        const n = pieceMenuFor;
        closePieceMenu();
        showPieceRow(n);
        track('shop_piece_action', { action: 'shop' });
    });
    el.querySelector('[data-act="remove"]').addEventListener('click', () => runPieceEdit(pieceMenuFor, 'remove'));
    for (const mode of ['swap', 'keep']) {
        el.querySelector(`[data-act="${mode}"]`).addEventListener('click', () => openPieceForm(mode));
    }
    form.addEventListener('submit', (e) => {
        e.preventDefault();
        const text = input.value.trim();
        if (!text) { input.focus(); return; }
        runPieceEdit(pieceMenuFor, form.dataset.mode, text);
    });
    el.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        if (!form.hidden) {
            const opener = el.querySelector(`[data-act="${form.dataset.mode}"]`);
            closePieceForm();
            opener?.focus();
        } else {
            closePieceMenu({ restoreFocus: true });
        }
    });
    // Anywhere else closes it (a marker toggles it itself).
    // (The phone's backdrop closes it on its click, so the tap isn't passed on.)
    document.addEventListener('pointerdown', (e) => {
        if (el.hidden || el.contains(e.target) || e.target.closest?.('.piece-marker, .piece-menu-backdrop')) return;
        closePieceMenu();
    });
    // A new width moves the markers; the keyboard opening only changes the height.
    let width = window.innerWidth;
    window.addEventListener('resize', () => {
        if (window.innerWidth === width) return;
        width = window.innerWidth;
        closePieceMenu();
    });
    feather.replace();
    return el;
}

/**
 * Phones: drag the sheet down by its grabber or title to close it, as every
 * other sheet does (src/sheets.js does it for .modal).
 */
function dragSheetToClose(sheet, scrim, close) {
    let startY = 0;
    let startTime = 0;
    let dy = 0;
    let dragging = false;
    const reset = () => {
        sheet.style.transform = '';
        sheet.style.transition = '';
        scrim?.style.removeProperty('--sheet-drag-progress');
    };
    sheet.addEventListener('pointerdown', (e) => {
        if (!sheet.classList.contains('is-docked')) return;
        if (!e.target.closest('.piece-menu-grabber, .piece-menu-head') || e.target.closest('button, a, input, textarea')) return;
        dragging = true;
        startY = e.clientY;
        startTime = performance.now();
        dy = 0;
        sheet.style.transition = 'none';
        sheet.setPointerCapture?.(e.pointerId);
    });
    sheet.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        dy = Math.max(0, e.clientY - startY);
        sheet.style.transform = `translateY(${dy}px)`;
        scrim?.style.setProperty('--sheet-drag-progress', String(1 - Math.min(1, dy / sheet.offsetHeight) * 0.6));
    });
    const up = () => {
        if (!dragging) return;
        dragging = false;
        sheet.style.transition = '';
        const fast = dy / Math.max(1, performance.now() - startTime) > 0.5;
        if (dy > sheet.offsetHeight * 0.3 || (fast && dy > 10)) {
            sheet.style.transform = `translateY(${sheet.offsetHeight}px)`;
            setTimeout(() => { close(); reset(); }, 200);
        } else {
            reset();
        }
    };
    sheet.addEventListener('pointerup', up);
    sheet.addEventListener('pointercancel', up);
}

function closePieceForm() {
    if (!pieceMenu) return;
    const form = pieceMenu.querySelector('.piece-menu-form');
    form.hidden = true;
    pieceMenu.classList.remove('is-form');
    pieceMenu.querySelectorAll('[aria-expanded]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
    pieceMenu.querySelector('.piece-menu-input').value = '';
    positionPieceMenu();
}

/** Swap… or Change the rest…: what to swap it for, or what to do around it. */
function openPieceForm(mode) {
    const piece = pieceAt(pieceMenuFor);
    if (!piece || !pieceMenu) return;
    const form = pieceMenu.querySelector('.piece-menu-form');
    const label = pieceMenu.querySelector('.piece-menu-label');
    const input = pieceMenu.querySelector('.piece-menu-input');
    const ideas = pieceMenu.querySelector('.piece-menu-ideas');
    form.dataset.mode = mode;
    form.hidden = false;
    // Phones: the form takes the actions' place (Back returns to them).
    pieceMenu.classList.add('is-form');
    pieceMenu.querySelectorAll('[data-act="swap"], [data-act="keep"]').forEach((b) => {
        b.setAttribute('aria-expanded', String(b.dataset.act === mode));
    });
    ideas.replaceChildren();
    if (mode === 'swap') {
        label.textContent = `Swap the ${piece.type} for`;
        const list = swapIdeas(piece);
        input.placeholder = 'Or type your own';
        for (const idea of list) {
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = 'piece-menu-idea';
            chip.textContent = sentenceCase(idea);
            chip.disabled = isEditBusy();
            chip.addEventListener('click', () => runPieceEdit(pieceMenuFor, 'swap', idea));
            ideas.appendChild(chip);
        }
    } else {
        label.textContent = `Keep the ${piece.type}. Change the rest:`;
        input.placeholder = 'e.g. make it Scandinavian, paint the walls sage';
    }
    ideas.hidden = !ideas.childElementCount;
    positionPieceMenu();
    // With a mouse, straight to typing. On touch the keyboard would cover the
    // one-tap ideas, so it waits for a tap on the box.
    if (window.matchMedia('(pointer: fine)').matches) input.focus({ preventScroll: true });
    else (ideas.querySelector('button') || input).focus({ preventScroll: true, focusVisible: false });
}

function togglePieceMenu(n, marker) {
    if (pieceMenu && !pieceMenu.hidden && pieceMenuFor === n) {
        closePieceMenu();
        return;
    }
    const piece = pieceAt(n);
    if (!piece) return;
    pieceMenu ||= buildPieceMenu();
    closePieceForm();
    pieceMenuFor = n;
    pieceMenu.querySelector('.piece-menu-title').textContent = sentenceCase(piece.description);
    // One run at a time: Shop still works while a version is being made.
    const busy = isEditBusy();
    pieceMenu.querySelectorAll('[data-act="swap"], [data-act="remove"], [data-act="keep"], .piece-menu-apply')
        .forEach((b) => { b.disabled = busy; });
    document.querySelectorAll('.design-card .piece-marker').forEach((b) => {
        b.setAttribute('aria-expanded', String(b === marker));
    });
    pieceMenu.hidden = false;
    positionPieceMenu();
    pieceMenu.querySelector('[data-act="shop"]').focus({ preventScroll: true });
    track('shop_piece_marker', { piece: n });
}

function closePieceMenu({ restoreFocus = false } = {}) {
    if (!pieceMenu || pieceMenu.hidden) return;
    const n = pieceMenuFor;
    pieceMenu.hidden = true;
    pieceMenuFor = null;
    document.querySelector('.piece-menu-backdrop')?.setAttribute('hidden', '');
    document.documentElement.style.removeProperty('--docked-sheet-h');
    const markers = document.querySelectorAll('.design-card .piece-marker');
    markers.forEach((b) => b.setAttribute('aria-expanded', 'false'));
    if (restoreFocus && n) markers[n - 1]?.focus();
}

/**
 * Beside its marker, on whichever side has room, in document coordinates so
 * it scrolls with the page. Phones: a sheet at the bottom (CSS), in reach.
 */
function positionPieceMenu() {
    if (!pieceMenu || pieceMenu.hidden || !pieceMenuFor) return;
    const marker = document.querySelectorAll('.design-card .piece-marker')[pieceMenuFor - 1];
    const docked = window.innerWidth < 640 || !marker;
    pieceMenu.classList.toggle('is-docked', docked);
    document.querySelector('.piece-menu-backdrop')?.toggleAttribute('hidden', !docked);
    if (docked) {
        pieceMenu.style.left = '';
        pieceMenu.style.top = '';
        // Toasts rise above the sheet instead of covering its buttons.
        document.documentElement.style.setProperty('--docked-sheet-h', `${pieceMenu.offsetHeight}px`);
        return;
    }
    document.documentElement.style.removeProperty('--docked-sheet-h');
    const at = marker.getBoundingClientRect();
    const m = pieceMenu.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const gap = 12;
    const edge = 8;
    let left = at.right + gap;
    if (left + m.width > vw - edge) left = at.left - gap - m.width;
    left = Math.max(edge, Math.min(left, vw - edge - m.width));
    const top = Math.max(edge, Math.min(at.top + at.height / 2 - m.height / 2, vh - edge - m.height));
    pieceMenu.style.left = `${Math.round(left + window.scrollX)}px`;
    pieceMenu.style.top = `${Math.round(top + window.scrollY)}px`;
}

/**
 * Swap, Remove or Keep a piece: its box becomes the painted area of "Edit
 * one thing" (src/maskEditor.js), and the run goes the way a brushed one
 * does, with the piece named so nothing has to work out what it is. The
 * box stays painted if a sign-up or token gate stops the run, so it can go
 * on from there.
 */
function runPieceEdit(n, action, text = '') {
    const piece = pieceAt(n);
    if (!piece || isEditBusy()) return;
    closePieceMenu();
    if (!startRegionEditor('results')) return;
    setResultsRegionUi(true);
    const img = maskEditor.sourceImg;
    const aspect = img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : 4 / 3;
    maskEditor.paint(boxStrokes(pieceEditBox(piece, aspect), aspect));
    track('shop_piece_action', { action });
    if (action === 'remove') {
        generateDesigns({ regionRemove: { scope: 'results' } });
        return;
    }
    const usePremium = getEffectiveDefaultModelPref() === 'premium';
    const swap = action === 'swap';
    generateDesigns({
        quickEdit: {
            prompt: swap ? swapInstruction(piece, text) : text,
            label: usePremium ? 'Quick edit (premium)' : 'Quick edit',
            description: swap ? `The ${piece.type}, swapped for ${text}` : `Kept the ${piece.type}: ${text}`,
        },
        imageSource: maskEditor.sourceSrc,
        usePremium,
        regionScope: 'results',
        regionMode: swap ? 'change' : 'keep',
        regionTarget: `the ${piece.description}`,
    });
}

/** Phones and tablets: the list is a sheet over the one-screen results view. */
function shopSheetIsOpen() {
    return !!document.getElementById('shop-look')?.classList.contains('is-open');
}

function openShopSheet() {
    const section = document.getElementById('shop-look');
    if (!section || section.hidden) return;
    section.classList.add('is-open');
    section.setAttribute('role', 'dialog');
    section.setAttribute('aria-modal', 'true');
    document.getElementById('shop-look-backdrop').hidden = false;
    document.getElementById('shop-look-btn')?.setAttribute('aria-expanded', 'true');
    document.getElementById('shop-look-close')?.focus({ preventScroll: true });
    track('shop_opened', {});
}

function closeShopSheet({ restoreFocus = true } = {}) {
    const section = document.getElementById('shop-look');
    if (!section?.classList.contains('is-open')) return;
    section.classList.remove('is-open');
    section.removeAttribute('role');
    section.removeAttribute('aria-modal');
    document.getElementById('shop-look-backdrop').hidden = true;
    const btn = document.getElementById('shop-look-btn');
    btn?.setAttribute('aria-expanded', 'false');
    if (restoreFocus && btn && !btn.hidden) btn.focus({ preventScroll: true });
}

/**
 * Desktop: the panel shows one line until it's opened (styles.css). It stays
 * as they left it from version to version. Phones and tablets use the sheet.
 */
function setShopExpanded(open) {
    document.getElementById('shop-look')?.classList.toggle('is-expanded', open);
    document.getElementById('shop-look-toggle')?.setAttribute('aria-expanded', String(open));
}

function initShopLook() {
    document.getElementById('shop-look-toggle')?.addEventListener('click', (e) => {
        const open = e.currentTarget.getAttribute('aria-expanded') !== 'true';
        setShopExpanded(open);
        if (open) track('shop_opened', {});
    });
    document.getElementById('shop-look-btn')?.addEventListener('click', () => {
        if (shopSheetIsOpen()) closeShopSheet();
        else openShopSheet();
    });
    document.getElementById('shop-look-close')?.addEventListener('click', () => closeShopSheet());
    document.getElementById('shop-look-backdrop')?.addEventListener('click', () => closeShopSheet());
    document.addEventListener('keydown', (e) => {
        if (!shopSheetIsOpen()) return;
        if (e.key === 'Escape') closeShopSheet();
        // A sheet on phones and tablets: Tab stays in it until it's closed.
        else trapFocus(e, document.getElementById('shop-look'));
    });
    document.getElementById('shop-look-list')?.addEventListener('click', (e) => {
        const a = e.target.closest?.('a.shop-look-link');
        if (!a) return;
        const style = getSelectedHistoryEntry()?.meta?.metadata?.shop?.style;
        track('shop_click', {
            retailer: a.dataset.retailer,
            item: a.dataset.item,
            style: style || 'none',
            affiliate: hasAffiliateLinks(appConfig?.shop),
        });
    });
}

/** Returns the user-selected history entry, or the latest if none picked. */
function getSelectedHistoryEntry() {
    if (!designHistory.length) return null;
    if (selectedHistoryId) {
        const found = designHistory.find(h => h.id === selectedHistoryId);
        if (found) return found;
    }
    return designHistory[designHistory.length - 1];
}

/** Source image for the NEXT generation: user pick > latest > original upload. */
function getBaseImageForNextGeneration() {
    const sel = getSelectedHistoryEntry();
    return sel?.imageUrl || lastGeneratedImageUrl || currentUploadedImage;
}

/** Render the history strip; hide it until there's at least one generation. */
function renderDesignHistory() {
    renderRoomTitle();
    renderReturnToResults();
    renderSaveStatus();
    const container = document.getElementById('design-history');
    const strip = document.getElementById('design-history-strip');
    if (!container || !strip) return;

    // Hide until the user has at least one generated design (original + 1 gen = 2 entries).
    if (designHistory.length < 2) {
        container.classList.add('hidden');
        strip.innerHTML = '';
        updateRefinementBase();
        renderShopLook();
        updateUpscaleButton();
        return;
    }

    container.classList.remove('hidden');
    const activeId = getSelectedHistoryEntry()?.id;
    const folded = historyExpanded ? new Set() : foldedHistoryIds(designHistory, activeId);

    strip.innerHTML = designHistory.map(entry => `
        <button type="button"
                class="design-history-thumb${entry.id === activeId ? ' active' : ''}${folded.has(entry.id) ? ' is-folded' : ''}"
                data-history-id="${entry.id}"
                role="listitem"
                aria-pressed="${entry.id === activeId}"
                aria-label="${entry.isOriginal ? 'Original photo' : 'Version ' + entry.label.replace('v', '')}">
            <img src="${entry.imageUrl}" alt="">
            <span class="design-history-thumb-label">${entry.label}</span>
        </button>
    `).join('') + (folded.size || historyExpanded && designHistory.length > HISTORY_GRID_CELLS ? `
        <button type="button" class="design-history-more" role="listitem" aria-expanded="${historyExpanded}">
            ${historyExpanded
                ? '<span class="design-history-more-label">Show fewer</span>'
                : `<span class="design-history-more-count">+${folded.size}</span><span class="design-history-more-label">more</span>`}
        </button>` : '');
    updateRefinementBase();
    renderShopLook();

    strip.querySelectorAll('.design-history-thumb').forEach(btn => {
        btn.addEventListener('click', () => {
            const id = btn.getAttribute('data-history-id');
            selectHistoryEntry(id);
        });
    });
    revealActiveThumb(strip);
    updateRefinementState();
    updateUpscaleButton();
    strip.querySelector('.design-history-more')?.addEventListener('click', () => {
        historyExpanded = !historyExpanded;
        renderDesignHistory();
        // Keep focus on the toggle, which was redrawn.
        strip.querySelector('.design-history-more')?.focus();
    });
}

/**
 * Where the versions are one sideways strip (phones), scroll it so the
 * version on screen shows: the newest is at the far end, past the edge once
 * there are a few.
 */
function revealActiveThumb(strip) {
    const active = strip.querySelector('.design-history-thumb.active');
    if (!active || strip.scrollWidth <= strip.clientWidth) return;
    const s = strip.getBoundingClientRect();
    const a = active.getBoundingClientRect();
    if (a.left < s.left) strip.scrollLeft -= s.left - a.left + 4;
    else if (a.right > s.right) strip.scrollLeft += a.right - s.right + 4;
}

/** User clicked a thumbnail: swap the visible design + remember as next base. */
function selectHistoryEntry(id) {
    const entry = designHistory.find(h => h.id === id);
    if (!entry) return;
    selectedHistoryId = id;
    renderShopLook();

    // Swap the currently displayed generated image to this entry.
    const generatedImg = document.querySelector('.design-card .design-image.generated-image');
    if (generatedImg) {
        generatedImg.src = entry.imageUrl;
    }
    // Update model-status copy to reflect what's shown.
    const modelStatus = document.querySelector('.design-card .model-status');
    if (modelStatus) {
        modelStatus.classList.add('hidden');
    }

    renderDesignHistory();
    updateResultsFengShuiButtonState();
}

// ── Compare any two versions ────────────────────────────────────────────────
// The slider's before side is the original photo unless another version is
// picked from its label (src/compare.js). The pick holds while flipping
// through versions; showing the picked version itself compares it with the
// original.

/** The entry on the before side, or null for the original photo. */
function compareBeforeEntry() {
    const shown = getSelectedHistoryEntry();
    const picked = compareWithId ? designHistory.find((h) => h.id === compareWithId) : null;
    return picked && picked.id !== shown?.id && !picked.isOriginal ? picked : null;
}

const versionName = (entry) => (entry?.isOriginal ? 'Original' : entry?.label || 'After');

/** Put the pair on the photo: the before image and both labels. Safe to call any time. */
function applyComparePair(container = designCarousel?.querySelector('.design-card .image-reveal-container')) {
    if (!container) return;
    const shown = getSelectedHistoryEntry();
    const before = compareBeforeEntry();
    const img = container.querySelector('.original-image');
    const want = before ? before.imageUrl : (generatedDesigns?.[0]?.originalImageUrl || currentUploadedImage);
    if (img && want && img.getAttribute('src') !== want) img.src = want;
    // Something to pick: another version besides the one shown and the original.
    const canPick = designHistory.filter((h) => !h.isOriginal && h.id !== shown?.id).length > 0;
    setCompareLabels(container, before
        ? { before: versionName(before), after: versionName(shown), canPick, pickLabel: `Comparing with ${versionName(before)}. Compare with another version` }
        : { before: 'Before', after: shown?.isOriginal ? 'Original' : 'After', canPick, pickLabel: canPick ? 'Compare with another version' : undefined });
}

let compareMenu = null;

function initComparePicker() {
    // A rebuilt card gets the pair back as soon as it's a compare control again.
    onCompareEnhanced((container) => {
        if (container.closest('.design-card')) applyComparePair(container);
    });
    document.addEventListener('compare-pick', (e) => {
        if (!e.target.closest?.('.design-card')) return;
        openCompareMenu(e.detail.button);
    });
}

/** The versions the before side can show, as a menu by the label. */
function openCompareMenu(button) {
    if (compareMenu && !compareMenu.hidden && compareMenu._button === button) { closeCompareMenu(); return; }
    compareMenu ||= buildCompareMenu();
    const shown = getSelectedHistoryEntry();
    const current = compareBeforeEntry();
    const choices = designHistory.filter((h) => h.id !== shown?.id);
    compareMenu.innerHTML = `
        <p class="compare-menu-title" id="compare-menu-title">Compare ${versionName(shown)} with</p>
        ${choices.map((h) => {
            const on = current ? h.id === current.id : h.isOriginal;
            return `
            <button type="button" class="compare-menu-item" role="menuitemradio" aria-checked="${on}" data-id="${h.id}">
                <img src="${h.imageUrl}" alt="">
                <span>${h.isOriginal ? 'Original photo' : `Version ${h.label.replace('v', '')}`}</span>
            </button>`;
        }).join('')}`;
    compareMenu._button = button;
    compareMenu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    // Above the label, inside the photo.
    const b = button.getBoundingClientRect();
    const m = compareMenu.getBoundingClientRect();
    const left = Math.min(Math.max(8, b.left), document.documentElement.clientWidth - m.width - 8);
    const top = Math.max(8, b.top - m.height - 8);
    compareMenu.style.left = `${Math.round(left + window.scrollX)}px`;
    compareMenu.style.top = `${Math.round(top + window.scrollY)}px`;
    (compareMenu.querySelector('[aria-checked="true"]') || compareMenu.querySelector('.compare-menu-item'))?.focus();
}

function buildCompareMenu() {
    const el = document.createElement('div');
    el.className = 'compare-menu';
    el.setAttribute('role', 'menu');
    el.setAttribute('aria-labelledby', 'compare-menu-title');
    el.hidden = true;
    document.body.appendChild(el);
    el.addEventListener('click', (e) => {
        const item = e.target.closest('.compare-menu-item');
        if (!item) return;
        const entry = designHistory.find((h) => h.id === item.dataset.id);
        compareWithId = entry && !entry.isOriginal ? entry.id : null;
        track('compare_pair', { with: entry?.isOriginal ? 'original' : 'version', versions: designHistory.length - 1 });
        closeCompareMenu();
        applyComparePair();
    });
    el.addEventListener('keydown', (e) => {
        const items = [...el.querySelectorAll('.compare-menu-item')];
        const at = items.indexOf(document.activeElement);
        if (e.key === 'Escape') { e.preventDefault(); closeCompareMenu(); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); items[(at + 1) % items.length]?.focus(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); items[(at - 1 + items.length) % items.length]?.focus(); }
        else if (e.key === 'Tab') closeCompareMenu({ restoreFocus: false });
    });
    document.addEventListener('pointerdown', (e) => {
        if (!el.hidden && !el.contains(e.target) && !el._button?.contains(e.target)) closeCompareMenu({ restoreFocus: false });
    });
    return el;
}

function closeCompareMenu({ restoreFocus = true } = {}) {
    if (!compareMenu || compareMenu.hidden) return;
    compareMenu.hidden = true;
    const button = compareMenu._button;
    button?.setAttribute('aria-expanded', 'false');
    if (restoreFocus && button?.isConnected) button.focus();
}

// ── Upscale: the version on screen in HD ────────────────────────────────────

/**
 * The HD button on the photo: Upscale for a generated version, HD (done) once
 * it is, Upscaling… while it runs. Hidden on the original photo and while a
 * result is loading.
 */
function updateUpscaleButton() {
    if (!upscaleBtn) return;
    const entry = getSelectedHistoryEntry();
    const loading = !!generatedDesigns?.[0]?.loading;
    const img = document.querySelector('.design-card .design-image.generated-image');
    const size = img?.complete && img.naturalWidth ? { width: img.naturalWidth, height: img.naturalHeight } : {};
    upscaleBtn.hidden = !entry || entry.isOriginal || loading || designHistory.length < 2;
    if (upscaleBtn.hidden) return;
    const busy = upscalingId === entry.id;
    const done = !busy && isHd(entry, size);
    upscaleBtn.dataset.state = busy ? 'busy' : done ? 'done' : 'idle';
    upscaleBtn.disabled = busy || done || (!!upscalingId && !busy);
    upscaleBtn.setAttribute('aria-busy', String(busy));
    const label = upscaleBtn.querySelector('span');
    if (label) label.textContent = busy ? 'Upscaling…' : done ? 'HD' : 'Upscale';
    upscaleBtn.setAttribute('aria-label', busy
        ? `Upscaling ${entry.label} to HD`
        : done ? `${entry.label} is in HD` : `Upscale ${entry.label} to HD`);
    upscaleBtn.title = done ? 'In HD: Save downloads it at full size' : busy ? '' : 'Sharpen this version to twice the size';
}

/** Upscale the version on screen 2x, in place: same version, sharper image. */
async function upscaleSelectedVersion() {
    const entry = getSelectedHistoryEntry();
    if (!entry || entry.isOriginal || upscalingId || isHd(entry)) return;
    // An account, not the pre-signup run: upscales aren't on the anonymous list.
    if (!currentUser || !currentSession) {
        setPendingGatedAction(() => upscaleSelectedVersion());
        showAuthModal('signup');
        return;
    }
    if (!requireEmailConfirmedForFeature('upscaling')) return;

    upscalingId = entry.id;
    updateUpscaleButton();
    track('upscale_started', { version: entry.label });
    const startedAt = Date.now();
    try {
        // A provider URL expires after an hour; the copy kept for this
        // device's session doesn't.
        const input = durableImageCache.get(entry.imageUrl) || entry.imageUrl;
        const hdUrl = await upscaleImageWithReplicate(await toDataUri(input));
        const wasLatest = designHistory[designHistory.length - 1]?.id === entry.id;
        entry.imageUrl = hdUrl;
        entry.meta = { ...(entry.meta || {}), hd: true };
        if (wasLatest) {
            lastGeneratedImageUrl = hdUrl;
            if (generatedDesigns?.[0] && !generatedDesigns[0].loading) generatedDesigns[0].imageUrl = hdUrl;
        }
        if (getSelectedHistoryEntry()?.id === entry.id) {
            const shown = document.querySelector('.design-card .design-image.generated-image');
            if (shown) shown.src = hdUrl;
        }
        track('upscale_succeeded', { version: entry.label, duration_ms: Date.now() - startedAt });
        showToastMessage(`${entry.label} is in HD now. Save downloads it at full size.`, 'success');
        persistRedesignSession();
    } catch (err) {
        console.warn('Upscale failed:', err);
        track('upscale_failed', { status: err?.status || 0 });
        showToastMessage(err?.status === 429
            ? 'Too many requests just now. Try again in a few minutes.'
            : 'That version couldn’t be upscaled. Try again.', 'error');
    } finally {
        upscalingId = null;
        renderDesignHistory();
    }
}

function hideHintArrows(card) {
    const hintArrows = card.querySelector('.slider-hint-arrows');
    if (hintArrows) {
        hintArrows.classList.add('hidden');
        // Remove the arrows from DOM after animation
        setTimeout(() => {
            if (hintArrows.parentNode) {
                hintArrows.parentNode.removeChild(hintArrows);
            }
        }, 300);
    }
}

/**
 * Prepare a design card's two images for the compare divider and attach it.
 * (Formerly wired a "Show Original Image" checkbox — replaced by direct
 * manipulation. Name kept because several render paths still call it.)
 */
function setupRevealCheckbox(card, index) {
    const revealContainer = card?.querySelector('.image-reveal-container');
    const generatedImage = card?.querySelector('.generated-image');
    if (!revealContainer || !generatedImage) return;

    // Both images are stacked to fill the frame so the divider can clip the
    // generated layer over the original. The stylesheet does the stacking
    // (.image-reveal-container .original-image / .generated-image). Don't set
    // position or size inline here: inline styles beat the "Edit a region"
    // rules that put the image back in flow, so the box collapsed to zero
    // height and the image vanished.
    const originalImage = card.querySelector('.original-image');
    [originalImage, generatedImage].forEach((img, i) => {
        if (!img) return;
        img.style.display = 'block';
        img.style.opacity = 1;
        img.style.zIndex = i === 0 ? 2 : 3;
    });
    generatedImage.classList.remove('fade-in');

    enhanceCompare(revealContainer);
}

function goBackToPreview() {
    endPaintWait();
    closeRearrange();
    resultsSection.classList.add('hidden');
    const uploadSection = document.getElementById('upload-section');
    if (uploadSection) uploadSection.classList.remove('hidden');
    // The drop zone must stay hidden — the configure view owns this screen.
    if (uploadContainer) uploadContainer.classList.add('hidden');
    if (wizardContainer) wizardContainer.classList.remove('hidden');
    if (wizardProgress) wizardProgress.classList.remove('hidden');
    syncUrl('design');
    if (RESULTS_SCREEN.matches) {
        // A phone's results were a screen of their own over the page, which
        // stayed scrolled where Generate was pressed: start back at the top,
        // with the photo, rather than down at the style list.
        currentWizardStep = 4;
        window.scrollTo({ top: 0 });
    } else {
        goToWizardStep(4);
    }

    // Clear refinement text so it doesn't bleed into the next generation
    if (refinementInput) refinementInput.value = '';
    updateRefinementState();
}

function regenerateDesigns() {
    // The combined composer with something selected: change just that.
    if (inlineRegionMenu() && hasSelectionIn('results')) {
        runRegionChange(refinementInput?.value);
        return;
    }
    if (!refinementInput?.value.trim() && wholeRoomHeld('results')) return;
    // Typed text is a change to the version on screen. With the box empty,
    // the button is Another take of that version when it can be taken again.
    const entry = takeableVersion();
    if (entry) {
        track('variation_started', { version: entry.label });
        generateDesigns({ variationOf: entry });
        return;
    }
    // A rearranged version has no prompt to run again: doing the room over from
    // it isn't what an empty box asks for.
    if (getSelectedHistoryEntry()?.meta?.model === 'rearrange' && !refinementInput?.value.trim()) {
        showToastMessage('Say what to change first, or use Rearrange to move the furniture again.', 'info');
        refinementInput?.focus();
        return;
    }
    generateDesigns();
}

/** The version on screen, if the box is empty and it can be taken again. */
function takeableVersion() {
    if (refinementInput?.value?.trim()) return null;
    const entry = getSelectedHistoryEntry();
    return variationBase(designHistory, entry) ? entry : null;
}

// ── Refinement: the next step after a result ─────────────────────────────────

/** Keep the button's wording in step with the box. */
function updateRefinementState() {
    const label = regenerateBtn?.querySelector('span');
    if (label) label.textContent = refineButtonLabel();
    syncEditLocks();
}

/**
 * When an earlier version is picked, say that the next change starts from it,
 * with a way back to the latest. Hidden while the latest is shown.
 */
function updateRefinementBase() {
    const note = document.getElementById('refinement-base');
    if (!note) return;
    const selected = getSelectedHistoryEntry();
    const latest = designHistory[designHistory.length - 1];
    const show = !!(selected && latest && selected.id !== latest.id);
    note.hidden = !show;
    if (!show) return;
    const text = note.querySelector('.refinement-base-text');
    if (text) {
        text.textContent = selected.isOriginal
            ? 'Your next change starts again from your original photo.'
            : `Your next change builds on ${selected.label}, not the latest.`;
    }
    // What phones and iPads show (styles.css); the sentence above stays for
    // screen readers.
    const short = note.querySelector('.refinement-base-short');
    if (short) short.textContent = selected.isOriginal ? 'From original' : `From ${selected.label}`;
}

function initRefinement() {
    refinementInput?.addEventListener('input', updateRefinementState);
    document.getElementById('refinement-base-latest')?.addEventListener('click', () => {
        const latest = designHistory[designHistory.length - 1];
        if (latest) selectHistoryEntry(latest.id);
    });
    updateRefinementState();
}

// ── Room photo Feng Shui analysis ───────────────────────────────────────────

function clearFengShuiCache() {
    fengShuiAnalysisCache.clear();
}

function getCachedFengShuiAnalysis(imageSource) {
    if (!imageSource) return null;
    return fengShuiAnalysisCache.get(imageSource) || null;
}

function setCachedFengShuiAnalysis(imageSource, entry) {
    if (!imageSource) return;
    fengShuiAnalysisCache.set(imageSource, entry);
}

function getFengShuiAnalysisTarget() {
    if (isDesignGenerationInProgress()) return null;

    // Prefer the history-strip selection — it drives the visible generated image on results.
    const historyEntry = getSelectedHistoryEntry();
    if (historyEntry?.imageUrl) {
        const label = historyEntry.isOriginal
            ? 'original photo'
            : (historyEntry.label || 'selected design');
        // The entry keeps the report, so it's asked once per version.
        return { src: historyEntry.imageUrl, label, entry: historyEntry };
    }

    const design = generatedDesigns?.[0];
    if (design?.imageUrl && !design.loading && !design.needsRetry) {
        const entry = designHistory.find((h) => h.imageUrl === design.imageUrl) || null;
        return { src: design.imageUrl, label: 'generated design', entry };
    }
    if (currentUploadedImage) {
        return { src: currentUploadedImage, label: 'uploaded photo' };
    }
    return null;
}

function isDesignGenerationInProgress() {
    return generatedDesigns.some((d) => d.loading);
}

function updateResultsFengShuiButtonState() {
    const generating = isDesignGenerationInProgress();

    if (wizardFengShuiBtn) {
        wizardFengShuiBtn.disabled = generating;
        wizardFengShuiBtn.title = generating ? 'Wait for image generation to finish' : '';
    }

    // So do Another take, and the region menu's Remove and Apply.
    if (maskEditor) updateRegionMenu();
    else syncEditLocks();

    if (!resultsFengShuiBtn) return;
    const target = getFengShuiAnalysisTarget();
    const canAnalyze = !generating && !!target;
    resultsFengShuiBtn.disabled = !canAnalyze;
    // Once the version on screen has a report, the button carries its score.
    const score = target ? fengShuiScoreFor(target) : null;
    const chip = document.getElementById('results-feng-shui-score');
    const text = resultsFengShuiBtn.querySelector('.feng-shui-btn-text');
    if (chip) {
        chip.hidden = score === null;
        chip.textContent = score === null ? '' : String(score);
        chip.dataset.band = score === null ? '' : scoreBand(score);
    }
    if (text) text.textContent = score === null ? 'Feng Shui Analysis' : 'Feng shui';
    resultsFengShuiBtn.setAttribute('aria-label', score === null ? 'Feng Shui Analysis' : `Feng shui report: ${score} out of 10`);
    if (generating) {
        resultsFengShuiBtn.title = 'Wait for image generation to finish';
    } else if (score !== null) {
        resultsFengShuiBtn.title = `Feng shui ${score}/10: open the report`;
    } else if (target) {
        resultsFengShuiBtn.title = `Analyze feng shui for your ${target.label.toLowerCase()}`;
    } else {
        resultsFengShuiBtn.title = 'Generate a design first to analyze feng shui';
    }
}

/** The score of a report already made for this image, or null. */
function fengShuiScoreFor(target) {
    return scoreOf(target.entry?.meta?.fengShui?.score)
        ?? scoreOf(getCachedFengShuiAnalysis(target.src)?.result?.score);
}

function showRoomFengShuiModal(label) {
    if (!roomFengShuiModal) return;
    if (roomFengShuiTitle) {
        roomFengShuiTitle.textContent = label ? `Feng Shui — ${label}` : 'Feng Shui Analysis';
    }
    roomFengShuiModal.classList.add('show');
    roomFengShuiModal.style.opacity = '1';
    roomFengShuiModal.style.visibility = 'visible';
    if (typeof feather !== 'undefined') feather.replace();
}

function hideRoomFengShuiModal() {
    if (!roomFengShuiModal) return;
    roomFengShuiModal.classList.remove('show');
    roomFengShuiModal.style.opacity = '';
    roomFengShuiModal.style.visibility = '';
    if (roomFengShuiFooter) roomFengShuiFooter.classList.add('hidden');
}

function showRoomFengShuiLoading() {
    if (!roomFengShuiBody) return;
    if (roomFengShuiFooter) roomFengShuiFooter.classList.add('hidden');
    currentFengShuiContext = null;
    roomFengShuiBody.innerHTML = `
        <div class="feng-shui-loading">
            <div class="feng-shui-spinner"></div>
            <p>Analyzing your room…</p>
            <small>This usually takes 5-10 seconds.</small>
        </div>
    `;
}

function showRoomFengShuiError(message) {
    if (!roomFengShuiBody) return;
    if (roomFengShuiFooter) roomFengShuiFooter.classList.add('hidden');
    currentFengShuiContext = null;
    roomFengShuiBody.innerHTML = `
        <div class="feng-shui-error">
            <p>${message}</p>
        </div>
    `;
}

function formatFengShuiCategory(category) {
    if (!category) return 'Recommendation';
    return category.charAt(0).toUpperCase() + category.slice(1);
}

function ensureRoomTypeFromWizard() {
    if (currentRoomType && designStyles[currentRoomType]) return;

    const emptyRadio = document.getElementById('empty-room');
    const furnishedRadio = document.getElementById('furnished-room');
    if (emptyRadio?.checked) {
        currentRoomType = 'empty';
    } else if (furnishedRadio?.checked) {
        currentRoomType = 'furnished';
    } else {
        currentRoomType = isRoomActuallyEmpty ? 'empty' : 'furnished';
    }
}

/** User-facing copy for the results card after a feng shui apply generation completes. */
function buildFengShuiAppliedDescription(result) {
    const applied = fengShuiShowable(result)
        .slice(0, 3)
        .map((s) => s.title)
        .filter(Boolean);

    if (applied.length > 0) {
        return `Feng shui applied: ${applied.join('; ')}.`;
    }

    const strengths = (result?.strengths || []).filter(Boolean);
    if (strengths.length > 0) {
        return `This layout preserves ${strengths[0].charAt(0).toLowerCase()}${strengths[0].slice(1)} while improving overall balance and energy flow.`;
    }

    const score = Number(result?.overallScore);
    if (score >= 8) {
        return 'This layout maintains strong feng shui harmony with open flow and balanced energy throughout the space.';
    }

    return 'This layout has been updated to improve feng shui balance, energy flow, and harmony in the room.';
}

function isWizardVisible() {
    return wizardContainer && !wizardContainer.classList.contains('hidden');
}

function updateFengShuiApplyFooter() {
    if (!roomFengShuiFooter) return;

    const wizardVisible = isWizardVisible();
    if (fengShuiContinueWizardBtn) {
        fengShuiContinueWizardBtn.classList.toggle('hidden', !wizardVisible);
    }

    if (fengShuiApplyPremiumToggle) {
        fengShuiApplyPremiumToggle.checked = getEffectiveDefaultModelPref() === 'premium';
    }
    // Apply all, when more than one suggestion can be shown (one has its own
    // Apply in the report).
    const showable = fengShuiShowable(currentFengShuiContext?.result).length;
    const perSuggestion = !!currentFengShuiContext?.entry && !wizardVisible;
    if (fengShuiApplyBtn) fengShuiApplyBtn.hidden = showable === 0 || (perSuggestion && showable < 2);
    const applyText = fengShuiApplyBtn?.querySelector('span');
    if (applyText) applyText.textContent = perSuggestion ? 'Apply all to my room' : 'Apply feng shui to my room';

    roomFengShuiFooter.classList.remove('hidden');
    if (typeof feather !== 'undefined') feather.replace();
}

const FIVE_ELEMENTS = ['wood', 'fire', 'earth', 'metal', 'water'];

const ELEMENT_META = {
    wood: {
        label: 'Wood',
        color: '#16a34a',
        bg: '#dcfce7',
        icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22V12"/><path d="M12 12C12 8 8 4 4 4c0 4 4 8 8 8z"/><path d="M12 12c0-4 4-8 8-8 0 4-4 8-8 8z"/></svg>',
    },
    fire: {
        label: 'Fire',
        color: '#ea580c',
        bg: '#ffedd5',
        icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.5-1.5-3-3-5-1.5 2-3 4-3 6a6 6 0 1 0 12 0c0-2-1.5-4-3-6-1.5 2-3 3.5-3 5a2.5 2.5 0 0 0 2.5 2.5z"/></svg>',
    },
    earth: {
        label: 'Earth',
        color: '#a16207',
        bg: '#fef9c3',
        icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 20h20"/><path d="M5 20V10l7-6 7 6v10"/><path d="M9 20v-6h6v6"/></svg>',
    },
    metal: {
        label: 'Metal',
        color: '#64748b',
        bg: '#f1f5f9',
        icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/></svg>',
    },
    water: {
        label: 'Water',
        color: '#2563eb',
        bg: '#dbeafe',
        icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0L12 2.69z"/></svg>',
    },
};

const ELEMENT_LEVEL_LABELS = {
    low: 'Low',
    balanced: 'Balanced',
    strong: 'Strong',
};

function inferElementLevelFromText(text) {
    const t = String(text).toLowerCase();
    if (/\b(low|lacking|weak|missing|deficient|insufficient|absent|underrepresented)\b/.test(t)) return 'low';
    if (/\b(strong|excessive|dominant|abundant|overpowering|heavy|overrepresented)\b/.test(t)) return 'strong';
    return 'balanced';
}

function normalizeFengShuiElement(raw) {
    if (!raw) return null;
    if (typeof raw === 'string') {
        const summary = raw.trim();
        if (!summary) return null;
        const level = inferElementLevelFromText(summary);
        const score = level === 'low' ? 3 : level === 'strong' ? 9 : 6;
        return { level, score, summary, present: [], add: [] };
    }
    if (typeof raw === 'object') {
        const summary = (raw.summary || '').trim();
        const level = raw.level || (summary ? inferElementLevelFromText(summary) : 'balanced');
        let score = Number(raw.score);
        if (!Number.isFinite(score) || score < 1 || score > 10) {
            score = level === 'low' ? 3 : level === 'strong' ? 9 : 6;
        }
        return {
            level,
            score,
            summary,
            present: Array.isArray(raw.present) ? raw.present.filter(Boolean) : [],
            add: Array.isArray(raw.add) ? raw.add.filter(Boolean) : [],
        };
    }
    return null;
}

function normalizeFengShuiElements(rawElements) {
    if (!rawElements || typeof rawElements !== 'object') return {};
    const normalized = {};
    FIVE_ELEMENTS.forEach((key) => {
        const entry = normalizeFengShuiElement(rawElements[key]);
        if (entry) normalized[key] = entry;
    });
    return normalized;
}

function buildElementsBalanceSummary(elements, apiSummary) {
    if (apiSummary && String(apiSummary).trim()) return String(apiSummary).trim();

    const low = [];
    const strong = [];
    FIVE_ELEMENTS.forEach((key) => {
        const el = elements[key];
        if (!el) return;
        if (el.level === 'low') low.push(ELEMENT_META[key].label);
        if (el.level === 'strong') strong.push(ELEMENT_META[key].label);
    });

    const parts = [];
    if (low.length > 0) parts.push(`${formatElementList(low)} could use more support`);
    if (strong.length > 0) parts.push(`${formatElementList(strong)} ${strong.length === 1 ? 'is' : 'are'} well represented`);
    if (parts.length === 0) return 'The five elements appear reasonably balanced in this room.';
    return `${parts.join('; ')}.`;
}

function formatElementList(items) {
    if (items.length === 1) return items[0];
    if (items.length === 2) return `${items[0]} and ${items[1]}`;
    return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;
}

function renderRoomFengShuiElementsSection(result) {
    const elements = normalizeFengShuiElements(result.elements);
    if (Object.keys(elements).length === 0) return '';

    const summary = buildElementsBalanceSummary(elements, result.elementsSummary);
    let html = `
        <div class="room-feng-shui-elements">
            <h4>Five elements</h4>
            <p class="fs-elements-summary">${summary}</p>
            <div class="fs-elements-list">
    `;

    FIVE_ELEMENTS.forEach((key) => {
        const el = elements[key];
        if (!el) return;
        const meta = ELEMENT_META[key];
        const level = el.level || 'balanced';
        const levelLabel = ELEMENT_LEVEL_LABELS[level] || ELEMENT_LEVEL_LABELS.balanced;
        const meterPct = Math.max(10, Math.min(100, el.score * 10));

        html += `
            <div class="fs-element-row fs-element-row--${level}">
                <div class="fs-element-header">
                    <span class="fs-element-icon" style="background:${meta.bg};color:${meta.color}">${meta.icon}</span>
                    <span class="fs-element-name">${meta.label}</span>
                    <span class="fs-element-level fs-element-level--${level}">${levelLabel}</span>
                    <span class="fs-element-score">${el.score}/10</span>
                </div>
                <div class="fs-element-meter" aria-hidden="true">
                    <div class="fs-element-meter-fill" style="width:${meterPct}%;background:${meta.color}"></div>
                </div>
        `;

        if (el.summary) {
            html += `<p class="fs-element-summary">${el.summary}</p>`;
        }

        if (el.present.length > 0) {
            html += `
                <div class="fs-element-detail">
                    <span class="fs-element-detail-label">Present</span>
                    <span class="fs-element-detail-value">${el.present.join(', ')}</span>
                </div>
            `;
        }

        if (el.add.length > 0) {
            html += `
                <div class="fs-element-detail fs-element-detail--add">
                    <span class="fs-element-detail-label">To strengthen</span>
                    <span class="fs-element-detail-value">${el.add.join('; ')}</span>
                </div>
            `;
        }

        html += `</div>`;
    });

    html += `</div></div>`;
    return html;
}

/** Text from the report, made safe for innerHTML (it's cleaned, but never trusted). */
function fsText(value) {
    return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const FS_PRIORITY_LABELS = { high: 'High', medium: 'Medium', low: 'Low' };

/**
 * The report (src/fengShuiReport.js): the score, five measures, what works,
 * the elements, and the suggestions. On a version in the results, each
 * suggestion a picture can show has its own Apply: one spot goes through
 * "Edit one thing" with its area painted, the rest as a whole-image edit.
 */
function displayRoomFengShuiResults(result, imageDisplaySrc, label, imageSource, entry = null) {
    if (!roomFengShuiBody) return;

    currentFengShuiContext = { result, imageDisplaySrc, label, imageSource, entry };
    const perSuggestion = !!entry && !isWizardVisible();

    const score = scoreOf(result.score) ?? 0;
    const band = scoreBand(score);
    let html = '';

    // A version's report sits over its picture, so the photo is shown only
    // for the uploaded one (before anything is generated).
    if (imageDisplaySrc && !entry) {
        html += `<img class="room-feng-shui-photo" src="${fsText(imageDisplaySrc)}" alt="${fsText(label || 'Room')}">`;
    }

    html += `
        <div class="fsr-head fsr-band--${band}">
            <div class="fsr-ring" style="--fsr-pct:${score * 10}" role="img" aria-label="Feng shui score ${score} out of 10">
                <span class="fsr-ring-num">${score}</span><span class="fsr-ring-of">/10</span>
            </div>
            <p class="fsr-summary">${fsText(result.summary || 'Analysis complete.')}</p>
        </div>
    `;

    const measures = FENG_SHUI_MEASURES.filter((m) => result.scores?.[m.key]);
    if (measures.length) {
        html += '<ul class="fsr-measures" aria-label="Scores">';
        for (const m of measures) {
            const n = result.scores[m.key];
            html += `
                <li class="fsr-measure fsr-band--${scoreBand(n)}">
                    <span class="fsr-measure-name">${fsText(m.label)}</span>
                    <span class="fsr-measure-bar" aria-hidden="true"><span style="width:${n * 10}%"></span></span>
                    <span class="fsr-measure-num">${n}<span class="visually-hidden"> out of 10</span></span>
                </li>`;
        }
        html += '</ul>';
    }

    const suggestions = Array.isArray(result.suggestions) ? result.suggestions : [];
    if (suggestions.length > 0) {
        html += '<section class="fsr-suggestions" aria-labelledby="fsr-suggestions-title"><h4 id="fsr-suggestions-title">Suggestions</h4><ol>';
        for (const s of suggestions) {
            const plan = fengShuiApplyPlan(s);
            const priority = FS_PRIORITY_LABELS[s.priority] || FS_PRIORITY_LABELS.medium;
            let action = '';
            if (plan && perSuggestion) {
                const where = plan.kind === 'area' ? 'Changes one spot' : 'Changes the room';
                action = `
                    <div class="fsr-suggestion-actions">
                        ${s.applied ? '<span class="fsr-applied"><i data-feather="check"></i>Applied</span>' : ''}
                        <span class="fsr-where">${where}</span>
                        <button type="button" class="secondary-btn fsr-apply" data-id="${fsText(s.id)}" aria-label="${s.applied ? 'Apply again' : 'Apply'}: ${fsText(s.title)}">
                            <i data-feather="${plan.kind === 'area' ? 'edit-3' : 'zap'}"></i><span>${s.applied ? 'Apply again' : 'Apply'}</span>
                        </button>
                    </div>`;
            } else if (!plan) {
                action = '<div class="fsr-suggestion-actions"><span class="fsr-where">A habit to keep: nothing to change in the picture</span></div>';
            }
            html += `
                <li class="fsr-suggestion" data-id="${fsText(s.id)}">
                    <div class="fsr-suggestion-head">
                        <span class="fsr-priority fsr-priority--${fsText(s.priority)}">${priority}</span>
                        <span class="fsr-suggestion-title">${fsText(s.title)}</span>
                    </div>
                    ${s.why ? `<p class="fsr-why">${fsText(s.why)}</p>` : ''}
                    ${s.principle ? `<p class="fsr-principle">${fsText(s.principle)}</p>` : ''}
                    ${action}
                </li>`;
        }
        html += '</ol></section>';
    } else if (score >= 8) {
        html += '<p class="feng-shui-no-suggestions">Your room has good feng shui! No major changes suggested.</p>';
    }

    if (Array.isArray(result.strengths) && result.strengths.length > 0) {
        html += `
            <div class="room-feng-shui-strengths">
                <h4>What's working well</h4>
                <ul>${result.strengths.map((item) => `<li>${fsText(item)}</li>`).join('')}</ul>
            </div>
        `;
    }

    html += renderRoomFengShuiElementsSection(result);

    roomFengShuiBody.innerHTML = html;
    roomFengShuiBody.scrollTop = 0;
    updateFengShuiApplyFooter();
}

/**
 * Apply one suggestion to the version the report is for. It's marked
 * Applied on the report once the new version is made.
 */
async function applyFengShuiSuggestion(id) {
    const ctx = currentFengShuiContext;
    const suggestion = ctx?.result?.suggestions?.find((s) => s.id === id);
    const plan = fengShuiApplyPlan(suggestion);
    const entry = ctx?.entry;
    if (!plan || !entry || isDesignGenerationInProgress()) return;
    const usePremium = fengShuiApplyPremiumToggle?.checked ?? (getEffectiveDefaultModelPref() === 'premium');
    hideRoomFengShuiModal();
    // The report's version is the one edited: put it on screen.
    if (getSelectedHistoryEntry()?.id !== entry.id && designHistory.some((h) => h.id === entry.id)) selectHistoryEntry(entry.id);
    track('feng_shui_apply', { change: plan.kind, priority: suggestion.priority, premium: usePremium });
    const quickEdit = {
        prompt: plan.instruction,
        label: usePremium ? 'Feng shui (premium)' : 'Feng shui',
        description: `Feng shui: ${suggestion.title}.`,
    };
    const before = designHistory.length;
    if (plan.kind === 'area') {
        // The spot becomes the painted area of "Edit one thing", the way a
        // shop piece's Swap does.
        if (!startRegionEditor('results')) return;
        setResultsRegionUi(true);
        const img = maskEditor.sourceImg;
        const aspect = img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : 4 / 3;
        maskEditor.paint(boxStrokes(pieceEditBox({ box: plan.box }, aspect), aspect));
        await generateDesigns({
            quickEdit,
            imageSource: maskEditor.sourceSrc,
            usePremium,
            regionScope: 'results',
            regionMode: 'change',
            regionTarget: plan.target,
        });
    } else {
        await generateDesigns({ quickEdit, imageSource: entry.imageUrl, usePremium });
    }
    // A gate (sign-in, tokens) or a failure adds no version: nothing applied.
    if (designHistory.length > before && entry.meta?.fengShui) {
        entry.meta = { ...entry.meta, fengShui: markApplied(entry.meta.fengShui, id) };
        persistRedesignSession();
        scheduleRoomSync();
    }
}

// ── Quick Edit (Option A: prompt-only simple edits) ──────────────────────────
// A lightweight path for simple changes (wall color, flooring, finishes) without
// the full design wizard. The user types a plain-language instruction; we wrap it
// with "keep everything else the same" guardrails and send it to the premium
// image-edit model, which preserves the rest of the photo.

// Nano Banana = Google's Gemini 2.5 Flash Image on Replicate — a cheap
// instruction-edit model. Runs through the existing Replicate proxy/poll;
// a bare "owner/name" slug routes to Replicate's official-model endpoint.
const NANO_BANANA_MODEL = 'google/nano-banana';

const BRIA_ERASER_MODEL = 'bria/eraser';

/**
 * "Remove this": erase the painted area with a mask-based object-removal
 * model, the way phone photo erasers work. It takes the photo and a mask
 * (white = erase) and no prompt. Returns the raw result URL; the caller
 * pastes it back through the region (applyRegion). Errors are plain, so a
 * failure offers Retry rather than the staging-model fallbacks.
 */
/** A version's paints with one more: the latest last, a color once, four at most. */
function addPaint(paints, paint) {
    const before = Array.isArray(paints) ? paints.filter((p) => p?.hex && p.hex !== paint.hex) : [];
    return [...before, paint].slice(-4);
}

/** The region's photo with its area painted the chosen color, as a JPEG data URL. */
async function paintRegion(region) {
    if (region.exactWall) {
        const exact = paintExactWall(region.exactWall, region.paint.hex);
        if (!exact) throw new Error('Nothing to paint');
        return exact.toDataURL('image/jpeg', 0.92);
    }
    const mask = await loadImage(region.stroke);
    const src = durableImageCache.get(region.source) || region.source;
    const canvas = await paintImage(src, () => mask, region.paint.hex);
    if (!canvas) throw new Error('Nothing to paint');
    return canvas.toDataURL('image/jpeg', 0.92);
}

async function generateEraseWithBria(region) {
    const image = await toDataUri(region.source);
    const startResponse = await fetchWithRetry(REPLICATE_API_URL, {
        method: 'POST',
        credentials: 'include',
        headers: {
            'Content-Type': 'application/json',
            ...(currentSession ? { 'Authorization': `Bearer ${currentSession.access_token}` } : {}),
        },
        body: JSON.stringify({
            version: BRIA_ERASER_MODEL,
            input: { image, mask: region.eraseMask },
        }),
    }, 3, 3000);

    if (startResponse.status === 401) {
        const data = await startResponse.json().catch(() => ({}));
        const err = new Error(data.error || 'Create a free account to keep designing.');
        if (data.anonExhausted) err.code = 'ANON_EXHAUSTED';
        throw err;
    }
    if (!startResponse.ok) {
        const data = await startResponse.json().catch(() => ({}));
        throw new Error(`Remove failed: ${data.error || data.detail || startResponse.status}`);
    }
    const prediction = await startResponse.json();
    if (!prediction.urls?.get) throw new Error('The eraser did not return a polling URL.');
    // Never saved server-side: the composited image is saved from here.
    const result = await pollReplicatePrediction(prediction.urls.get, null);
    const raw = result.imageUrls;
    const imageUrl = Array.isArray(raw) ? raw[0] : raw;
    if (!imageUrl) throw new Error('The eraser returned no image.');
    return imageUrl;
}

/**
 * An image for an area edit, stretched to a shape Nano Banana answers in, so
 * it has no reason to re-frame the room (src/nanoShape.js). back(url)
 * stretches the result to the image's own size again. Never throws: on a
 * failure the image is sent, or the result used, as it is.
 */
async function inNanoShape(image) {
    const same = { image, back: async (url) => url };
    const draw = (img, width, height) => {
        const canvas = Object.assign(document.createElement('canvas'), { width, height });
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, width, height);
        return canvas.toDataURL('image/jpeg', 0.92);
    };
    try {
        const img = await loadImage(image);
        const { naturalWidth: width, naturalHeight: height } = img;
        const size = nanoInputSize(width, height);
        if (!size) return same;
        return {
            image: draw(img, size.width, size.height),
            back: async (url) => {
                try {
                    return draw(await loadImage(url), width, height);
                } catch (err) {
                    console.warn('[region] could not stretch the result back to the photo:', err);
                    return url;
                }
            },
        };
    } catch (err) {
        console.warn("[region] could not fit the photo to the model's shape:", err);
        return same;
    }
}

/**
 * Run a free Quick Edit through Nano Banana. Returns the result image URL.
 * composited: the result is put back into the photo, so it must line up.
 */
async function generateQuickEditWithNanoBanana(sourceImage, prompt, { skipSave = false, composited = false, regionPrompt: wrapRegion = null, referenceImage = null, keepChanges = [] } = {}) {
    const photo = await toDataUri(sourceImage);
    const shaped = composited ? await inNanoShape(photo) : null;
    const imageInput = shaped ? shaped.image : photo;
    // A region run wraps the instruction so the model can find the target
    // (see regionModelInput). A whole-image run is told to keep the room
    // (src/roomStructure.js); keepChanges names what a Try again restores.
    const sentPrompt = wrapRegion ? wrapRegion(prompt) : withRoomKept(prompt, keepChanges);
    const startResponse = await fetchWithRetry(REPLICATE_API_URL, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...(currentSession ? { 'Authorization': `Bearer ${currentSession.access_token}` } : {})
        },
        body: JSON.stringify({
            version: NANO_BANANA_MODEL,
            // The room, then "Your photo" when the prompt asks for its look.
            input: nanoInput(runImages(imageInput, referenceImage, prompt), sentPrompt),
        }),
    }, 3, 3000);

    if (startResponse.status === 429) {
        const data = await startResponse.json().catch(() => ({}));
        const err = new Error(data.error || 'Monthly generation limit reached');
        err.code = 'QUOTA_EXCEEDED';
        err.quota = data;
        throw err;
    }
    if (startResponse.status === 401) {
        const data = await startResponse.json().catch(() => ({}));
        const err = new Error(data.error || 'Create a free account to keep designing.');
        if (data.anonExhausted) err.code = 'ANON_EXHAUSTED';
        throw err;
    }
    if (!startResponse.ok) {
        const data = await startResponse.json().catch(() => ({}));
        throw new Error(`Quick edit failed: ${data.error || data.detail || startResponse.status}`);
    }
    const prediction = await startResponse.json();
    if (!prediction.urls || !prediction.urls.get) {
        throw new Error('Quick edit model did not return a polling URL.');
    }
    // Region runs save the composited image from the client instead.
    const saveContext = skipSave ? null : {
        prompt,
        model: 'nano-banana',
        sourceType: 'quick-edit',
    };
    const result = await pollReplicatePrediction(prediction.urls.get, saveContext);
    const raw = result.imageUrls;
    const imageUrl = Array.isArray(raw) ? raw[0] : raw;
    if (!imageUrl) throw new Error('Quick edit model returned no image.');
    return { imageUrl: shaped ? await shaped.back(imageUrl) : imageUrl, savedDesignId: result.savedDesignId || null };
}

/** Return the user's quick-edit text as-is — no guardrail wrapping. */
function buildQuickEditPrompt(text) {
    const edit = (text || '').trim();
    if (!edit) return null;
    return { prompt: edit, label: edit };
}

/**
 * Enable/disable Apply based on whether there's any text, and grow the box to
 * fit. Not on a phone: there the box keeps two lines and scrolls, so the photo
 * above it never changes size as you type.
 */
function updateQuickEditApplyState() {
    syncEditLocks();
    if (quickEditInput) {
        quickEditInput.style.height = 'auto';
        if (quickEditInput.value && !PHONE_EDITOR.matches) {
            quickEditInput.style.height = `${Math.min(quickEditInput.scrollHeight + 2, 160)}px`;
        }
    }
    // A taller composer leaves less room for the photo.
    fitQuickEdit();
}

function clearQuickEditInput() {
    if (quickEditInput) quickEditInput.value = '';
    updateQuickEditApplyState();
}

/** Is the configure view in Quick Edit mode? */
function isQuickEditMode() {
    return !!wizardContainer?.classList.contains('is-quick-edit');
}

/**
 * Quick Edit is a focused mode of the configure view, not a modal: a targeted
 * change has nothing to do with style, furniture or approach, so those
 * sections go away and an edit panel takes their place. The photo stays put,
 * which is what lets the region tools paint straight onto it.
 */
function enterQuickEdit() {
    // Signed-out visitors go through: Apply runs the same gates as Generate,
    // which decide between the pre-signup run and the sign-up form.
    if (currentUser && !requireEmailConfirmedForFeature('quick edit')) return;
    clearQuickEditInput();
    // Default to the free model every time — premium is an explicit opt-in.
    // syncDefaultModelToggles manages row visibility and the upsell message.
    if (quickEditPremiumToggle) quickEditPremiumToggle.checked = false;
    wizardContainer?.classList.add('is-quick-edit');
    quickEditPanel?.classList.remove('hidden');
    wizardQuickEditBtn?.setAttribute('aria-pressed', 'true');
    feather.replace();
    // The photo is paintable for as long as Quick Edit is open: brushing on
    // it is how you pick one thing to change.
    if (maskScope !== 'configure') startRegionEditor('configure');
    // The layout changes completely, so start from the top with the photo in
    // view, sized to fit the window.
    window.scrollTo({ top: 0 });
    fitQuickEdit();
    // Only autofocus with a real keyboard; on phones it would pop the
    // on-screen keyboard over the photo.
    if (window.matchMedia('(min-width: 900px) and (pointer: fine)').matches) {
        requestAnimationFrame(() => quickEditInput?.focus());
    }
}

/**
 * Quick Edit is exactly one window tall, so the page never scrolls (see the
 * .is-quick-edit styles). CSS can't know two of the sizes involved, so they
 * are measured: where the view starts (the header differs by screen) and the
 * docked composer's height (it grows as you type). Then the photo is capped
 * to the height its column ends up with.
 */
let quickEditFitObserver = null;
function fitQuickEdit() {
    if (!wizardContainer || !isQuickEditMode()) return;
    const composer = document.querySelector('.quick-edit-composer');
    const top = wizardContainer.getBoundingClientRect().top + window.scrollY;
    wizardContainer.style.setProperty('--qe-top', `${Math.round(top)}px`);
    wizardContainer.style.setProperty('--qe-composer-h', `${Math.ceil(composer?.getBoundingClientRect().height || 0)}px`);

    // The photo column is sized by the layout alone (flex: 1 1 0), so reading
    // it here doesn't depend on the photo it's about to cap.
    const column = wizardContainer.querySelector('.configure-photo');
    const hint = column?.querySelector('.quick-edit-region-hint');
    if (!column) return;
    const hintStyle = hint && getComputedStyle(hint);
    const hintSpace = hint
        ? hint.getBoundingClientRect().height + (parseFloat(hintStyle.marginTop) || 0) + (parseFloat(hintStyle.marginBottom) || 0)
        : 0;
    const photoMax = Math.max(160, Math.floor(column.clientHeight - hintSpace));
    wizardContainer.style.setProperty('--qe-photo-max', `${photoMax}px`);

    if (!quickEditFitObserver && typeof ResizeObserver === 'function') {
        quickEditFitObserver = new ResizeObserver(() => fitQuickEdit());
        if (composer) quickEditFitObserver.observe(composer);
        quickEditFitObserver.observe(column);
        window.addEventListener('resize', fitQuickEdit);
    }
}

/** Back to the full redesign options. Idempotent. */
function exitQuickEdit() {
    // A region painted for an edit must not ride along on a redesign.
    if (maskScope === 'configure') destroyMaskEditor();
    wizardContainer?.classList.remove('is-quick-edit');
    quickEditPanel?.classList.add('hidden');
    wizardQuickEditBtn?.setAttribute('aria-pressed', 'false');
}

/** Apply the typed quick edit through the shared generation pipeline. */
async function applyQuickEdit() {
    if (!currentUploadedImage) {
        showAlertDialog('Please upload an image first.');
        return;
    }
    const built = buildQuickEditPrompt(quickEditInput?.value);
    if (!built) return;
    const usePremium = !!quickEditPremiumToggle?.checked;
    // Default: free Nano Banana (cheap instruction-edit model, no token).
    // Premium opt-in: the OpenAI image model (higher fidelity, counts as one generation).
    // generateDesigns handles token gating and the buy/limit modal.
    await generateDesigns({
        quickEdit: {
            prompt: built.prompt,
            label: usePremium ? 'Quick edit (premium)' : 'Quick edit',
            description: built.label,
        },
        imageSource: currentUploadedImage,
        usePremium,
    });
}

// ── Lighting and time of day (src/lighting.js) ──────────────────────────────

/**
 * The photo (Quick edit) or the version on screen (results) in another light:
 * a whole-image edit, told to keep the room and change only the light, and
 * checked for a moved room like any other.
 */
/**
 * Light (the results screen's menu): the version on screen in another light,
 * as a new version. Results only: in Quick Edit a row of presets that each
 * started a generation on a tap was more confusing than useful.
 */
function runLighting(key) {
    const scope = 'results';
    if (isEditBusy() || wholeRoomHeld(scope)) return;
    const premium = getEffectiveDefaultModelPref() === 'premium';
    const edit = lightingEdit(key, { premium });
    const source = getSelectedHistoryEntry()?.imageUrl;
    if (!edit || !source) return;
    track('lighting', { preset: key, scope, premium });
    // The light is for the whole photo: done picking one thing to edit.
    if (maskScope === 'results') destroyMaskEditor();
    generateDesigns({ quickEdit: edit, imageSource: source, usePremium: premium });
}

let lightMenu = null;

// ── Rearrange (src/rearrange.js, lib/rearrange.js) ──────────────────────────
// Drag the furniture on the version on screen. The place a piece leaves is
// cleared in the background; Apply spends one premium token and adds two
// versions with everything else in the room as it was.

const REARRANGE_CLEAR_URL = `${PROXY_SERVER_URL}/api/rearrange/clear`;
const REARRANGE_MODEL_URL = `${PROXY_SERVER_URL}/api/rearrange/model`;
const REARRANGE_APPLY_URL = `${PROXY_SERVER_URL}/api/rearrange/apply`;
/** While the server has it in preview, only a browser that has opened ?rearrange=1 shows it (?rearrange=0 undoes that). */
const REARRANGE_PREVIEW_KEY = 'decorait:rearrange';
const REARRANGE_PREVIEW = (() => {
    try {
        const asked = new URLSearchParams(window.location.search).get('rearrange');
        if (asked === '1') localStorage.setItem(REARRANGE_PREVIEW_KEY, '1');
        else if (asked === '0') localStorage.removeItem(REARRANGE_PREVIEW_KEY);
        return localStorage.getItem(REARRANGE_PREVIEW_KEY) === '1';
    } catch {
        return false;
    }
})();
/** What was cleared and copied on a version, so closing and reopening doesn't do (and pay for) it again. */
const rearrangeCleared = new Map();
const REARRANGE_CLEARED_MAX = 6;

function syncRearrangeAvailable() {
    const btn = document.getElementById('results-rearrange-btn');
    const mode = appConfig?.rearrange;
    if (btn) btn.hidden = !(mode === 'on' || (mode === 'preview' && REARRANGE_PREVIEW));
}

function initRearrange() {
    document.getElementById('results-rearrange-btn')?.addEventListener('click', () => {
        if (rearrange) closeRearrange({ restoreFocus: true });
        else startRearrange();
    });
}

async function rearrangeRequest(url, payload) {
    const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${currentSession?.access_token || ''}` },
        body: JSON.stringify(payload),
        // The 3D copy is two models, one after the other.
        signal: AbortSignal.timeout(url === REARRANGE_MODEL_URL ? 340_000 : 200_000),
    });
    const body = await resp.json().catch(() => ({}));
    if (!resp.ok) throw Object.assign(new Error(body.error || `HTTP ${resp.status}`), { status: resp.status, said: body.error, quota: body });
    return body;
}

async function startRearrange() {
    if (isEditBusy() || wholeRoomHeld('results')) return;
    // Clearing the room costs us before Apply costs the user: only for someone who can go on to Apply.
    setPendingGatedAction(() => startRearrange());
    if (!hasTokensAvailable()) return;
    setPendingGatedAction(null);
    if (!requireEmailConfirmedForFeature('rearranging furniture')) return;
    const source = getSelectedHistoryEntry()?.imageUrl;
    const { container, img } = MASK_TARGETS.results();
    if (!source || !container || !img?.getAttribute('src')) return;
    if (maskScope === 'results') destroyMaskEditor();
    closeLightMenu({ restoreFocus: false });
    track('rearrange_open', {});

    const token = {};
    rearrange = { token, container, source, arranger: null, applying: false };
    container.classList.add('masking', 'rearranging');
    resultsSection?.classList.add('is-rearranging');
    document.getElementById('results-rearrange-btn')?.setAttribute('aria-pressed', 'true');
    buildRearrangeBar(container);
    setRearrangeStatus('Finding the furniture…', { busy: true });
    syncEditLocks();
    syncRearrangeBar();
    try {
        const sets = await Promise.all([
            // Without the walls and floor it still works, a little less exactly.
            segmentsFor(source, 'surfaces').catch(() => []),
            segmentsFor(source, 'things'),
            segmentsFor(source, 'arrange').catch(() => []),
        ]);
        // Ids are per request: two sets can both have a "sofa-0".
        const segs = cleanSegments(sets.flatMap((list, k) => list.map((s) => ({ ...s, id: `${k}:${s.id}` }))));
        if (rearrange?.token !== token) return;
        if (!hasPieces(segs)) {
            closeRearrange();
            showToastMessage("Couldn't find furniture to move in this photo.", 'info');
            return;
        }
        const [photo, ...masks] = await Promise.all([loadImage(durableImageCache.get(source) || source), ...segs.map((s) => loadImage(s.png))]);
        if (rearrange?.token !== token) return;
        const arranger = new RoomRearranger({
            container,
            shown: img,
            photo,
            segs: segs.map((s, i) => ({ ...s, img: masks[i] })),
            clear: async (payload) => (await rearrangeRequest(REARRANGE_CLEAR_URL, payload)).image,
            copy: (payload) => rearrangeRequest(REARRANGE_MODEL_URL, payload),
            saved: rearrangeCleared.get(source),
        });
        rearrange.arranger = arranger;
        if (!arranger.pieces.length) {
            closeRearrange();
            showToastMessage("Couldn't find furniture to move in this photo.", 'info');
            return;
        }
        arranger.onChange = () => {
            if (rearrange) rearrange.failed = '';
            syncRearrangeBar();
        };
        arranger.onTurn = (turn) => { rearrange?.bar?.querySelector('.rearrange-angle')?.replaceChildren(`${Math.round(turn)}°`); };
        arranger.onAnnounce = (text) => setRearrangeStatus(text);
        // The toolbar stays above the photo.
        container.append(rearrange.status, rearrange.bar);
        syncRearrangeBar();
        arranger.canvas.focus({ preventScroll: true });
    } catch (err) {
        if (rearrange?.token !== token) return;
        console.warn('[rearrange] could not start:', err?.message || err);
        closeRearrange();
        showToastMessage("Couldn't find the furniture in this photo. Try again.", 'error');
    }
}

function buildRearrangeBar(container) {
    const bar = document.createElement('div');
    bar.className = 'rearrange-tools';
    bar.innerHTML = `
        <div class="photo-tools rearrange-turn" role="group" aria-label="Rotate" hidden>
            <button type="button" class="photo-tool" data-act="left" aria-label="Rotate 15 degrees left" title="15° left"><i data-feather="rotate-ccw" aria-hidden="true"></i></button>
            <span class="rearrange-angle" aria-live="polite">0°</span>
            <button type="button" class="photo-tool" data-act="right" aria-label="Rotate 15 degrees right" title="15° right"><i data-feather="rotate-cw" aria-hidden="true"></i></button>
            <button type="button" class="photo-tool photo-tool-text" data-act="straight">As it was</button>
        </div>
        <div class="photo-tools rearrange-bar" role="toolbar" aria-label="Rearrange">
            <button type="button" class="photo-tool photo-tool-text" data-act="turn" aria-expanded="false" title="Rotate the piece you picked"><i data-feather="rotate-cw" aria-hidden="true"></i><span>Rotate</span></button>
            <button type="button" class="photo-tool" data-act="undo" aria-label="Undo" title="Undo"><i data-feather="corner-up-left" aria-hidden="true"></i></button>
            <span class="photo-tools-sep" aria-hidden="true"></span>
            <button type="button" class="photo-tool photo-tool-text" data-act="cancel">Cancel</button>
            <button type="button" class="photo-tool photo-tool-text photo-tool-primary" data-act="apply" title="Makes two versions. Uses one premium token.">Apply<span class="rearrange-cost"> · 1 token</span></button>
        </div>`;
    bar.addEventListener('pointerdown', (e) => e.stopPropagation());
    bar.addEventListener('click', (e) => {
        e.stopPropagation();
        const btn = e.target.closest('button');
        const a = rearrange?.arranger;
        if (!btn || btn.disabled) return;
        const { act } = btn.dataset;
        if (act === 'cancel') closeRearrange({ restoreFocus: true });
        else if (act === 'undo') a?.undo();
        else if (act === 'turn') toggleRotate();
        else if (act === 'left') a?.turnTo(a.selectedPiece.turn - 15);
        else if (act === 'right') a?.turnTo(a.selectedPiece.turn + 15);
        else if (act === 'straight') a?.turnTo(0);
        else if (act === 'apply') applyRearrange();
    });
    const status = document.createElement('div');
    status.className = 'rearrange-status';
    status.setAttribute('role', 'status');
    container.append(status, bar);
    rearrange.bar = bar;
    rearrange.status = status;
    feather.replace({ 'aria-hidden': 'true' });
}

/** Rotate, on the piece that's picked. The first time, its 3D copy has to be made. */
function toggleRotate() {
    const a = rearrange?.arranger;
    const p = a?.selectedPiece;
    if (!p) return;
    // Pressed again puts the ring away; or, if the copy failed, tries again.
    rearrange.turning = rearrange.turning === p && p.copy?.state === 'ready' ? null : p;
    if (rearrange.turning && p.copy?.state !== 'ready') {
        track('rearrange_rotate', {});
        a.makeCopy(p);
    }
    syncRearrangeBar();
}

function setRearrangeStatus(text, { busy = false } = {}) {
    if (!rearrange?.status) return;
    rearrange.status.textContent = text;
    rearrange.status.classList.toggle('is-busy', busy);
}

function syncRearrangeBar() {
    if (!rearrange?.bar) return;
    const { arranger: a, bar, applying } = rearrange;
    const q = (act) => bar.querySelector(`[data-act="${act}"]`);
    const picked = a?.selectedPiece;
    // Rotate belongs to the piece it was pressed for.
    if (rearrange.turning !== picked) rearrange.turning = null;
    const rotating = !!rearrange.turning && picked.copy?.state === 'ready' && !applying;
    q('turn').disabled = !picked || applying;
    q('turn').setAttribute('aria-expanded', String(rotating));
    q('undo').disabled = !a?.canUndo() || applying;
    q('cancel').disabled = applying;
    q('apply').disabled = !a?.hasMoves() || applying;
    bar.querySelector('.rearrange-turn').hidden = !rotating;
    if (rotating) bar.querySelector('.rearrange-angle').textContent = `${Math.round(picked.turn)}°`;
    q('straight').disabled = !picked?.turn;
    a?.setRotating(rotating, bar.offsetHeight + 12);
    if (!a || applying) return;
    const waiting = a.clearingPieces().map((p) => p.name.toLowerCase());
    if (rearrange.failed) setRearrangeStatus(rearrange.failed);
    else if (a.clearFailed && waiting.length) setRearrangeStatus("Couldn't clear the old spot yet. Apply tries again.");
    else if (picked?.copy?.state === 'making') setRearrangeStatus(`Making a 3D copy of ${/\d$/.test(picked.name) ? picked.name.toLowerCase() : `the ${picked.name.toLowerCase()}`}, about a minute. You can keep moving things.`, { busy: true });
    else if (picked?.copy?.state === 'failed') setRearrangeStatus(picked.copy.status === 429 ? "You've rotated a lot of furniture today. Rotate is back tomorrow." : "Couldn't make a 3D copy of this one. You can still move it, or press Rotate to try again.");
    else if (rotating && !picked.turn) setRearrangeStatus('Drag the ring to rotate.');
    else if (waiting.length) setRearrangeStatus('Clearing the old spot. Keep going.', { busy: true });
    else if (a.hasMoves()) setRearrangeStatus('Apply makes two versions for 1 premium token.');
    else if (picked) setRearrangeStatus(`${picked.name}: drag it, or press Rotate.`);
    else setRearrangeStatus('Drag any piece of furniture.');
}

/** Two versions of the new layout, for one premium token. */
async function applyRearrange() {
    const session = rearrange;
    const a = session?.arranger;
    if (!a?.hasMoves() || session.applying || !hasTokensAvailable()) return;
    const original = designHistory[0]?.id;
    const photoNow = currentUploadedImage;
    session.applying = true;
    a.setLocked(true);
    syncEditLocks();
    syncRearrangeBar();
    let spent = false;
    trackGenerationStarted('rearrange', 'premium');
    try {
        if (a.clearingPieces().length) setRearrangeStatus('Clearing the old spot first…', { busy: true });
        await a.whenCleared();
        // Closed while that ran: nothing has been spent, so stop here.
        if (rearrange !== session) return;
        const job = a.job();
        setRearrangeStatus('Making two versions. About 40 seconds.', { busy: true });
        const { images } = await rearrangeRequest(REARRANGE_APPLY_URL, job.payload);
        spent = true;
        const made = [];
        for (const image of images) made.push(await job.finish(image));
        // Another photo was started meanwhile: these don't belong to it.
        if (currentUploadedImage !== photoNow || designHistory[0]?.id !== original) return;
        // The fuller one last: that's the one shown.
        made.sort((x, y) => x.share - y.share);
        // The pieces are the same ones: no paying again to rotate them there.
        for (const { url } of made) rearrangeCleared.set(url, { layers: [], copies: job.copies });
        showRearranged(made, job.names, rearrange === session);
        track('rearrange_done', { pieces: job.names.length, versions: made.length });
    } catch (err) {
        console.warn('[rearrange] apply failed:', err?.message || err);
        trackGenerationFailed('rearrange', err);
        const text = err?.status === 429 ? quotaErrorMessage(err)
            : err?.status === 402 ? "You're out of premium tokens."
                : spent ? "The new versions couldn't be put together. Please try again."
                    : "That didn't work, and no token was used. Your layout is still here: try Apply again.";
        if (rearrange !== session) showToastMessage(text, 'error');
        else {
            // On the photo, not a toast: that would cover the Apply it says to press.
            session.failed = text;
            session.applying = false;
            a.setLocked(false);
            syncEditLocks();
            syncRearrangeBar();
        }
        if (err?.status === 402) openUpgrade(premiumGate());
    } finally {
        if (spent) useTokenAfterSuccess();
    }
}

/** Add the takes as versions and show the last one. */
function showRearranged(made, names, onScreen) {
    // "the sofa", but "chair 2".
    const the = names.map((n) => (/\d$/.test(n) ? n : `the ${n}`));
    const what = the.length < 2 ? the[0] : `${the.slice(0, -1).join(', ')} and ${the[the.length - 1]}`;
    const base = getSelectedHistoryEntry();
    const from = base?.meta;
    const prompt = `Rearranged: ${what}`;
    if (onScreen) closeRearrange();
    for (const { url } of made) {
        onGenerationSuccess(url, {
            prompt,
            model: 'rearrange',
            sourceType: 'quick-edit',
            // The same room, style and pieces, in other places.
            metadata: from?.metadata || { roomType: currentRoomType },
        });
    }
    const { url } = made[made.length - 1];
    lastGeneratedImageUrl = url;
    generatedDesigns = [{
        id: 'design-0', title: 'Rearranged', description: `Moved ${what}.`, imageUrl: url,
        originalImageUrl: generatedDesigns?.[0]?.originalImageUrl || currentUploadedImage,
        prompt, negativePrompt: '', isFallback: false, loading: false, needsRetry: false, errorMessage: '', modelUsed: 'rearrange', sourceImage: base?.imageUrl,
    }];
    if (onScreen) displayDesigns(generatedDesigns);
    updateResultsFengShuiButtonState();
    const latest = designHistory[designHistory.length - 1]?.label;
    const other = designHistory[designHistory.length - 2]?.label;
    if (made[made.length - 1].share < 0.25) showToastMessage('A piece may be missing from these. Check them, and try again from the version before if so.', 'info');
    else if (made.length > 1) showToastMessage(`Two versions made: this is ${latest}. ${other} is the other one.`, 'success');
}

function closeRearrange({ restoreFocus = false } = {}) {
    if (!rearrange) return;
    const { arranger, container, bar, status, source } = rearrange;
    rearrange = null;
    if (arranger) {
        rearrangeCleared.delete(source);
        rearrangeCleared.set(source, arranger.kept());
        if (rearrangeCleared.size > REARRANGE_CLEARED_MAX) rearrangeCleared.delete(rearrangeCleared.keys().next().value);
        arranger.destroy();
    }
    bar?.remove();
    status?.remove();
    container?.classList.remove('rearranging', 'masking');
    resultsSection?.classList.remove('is-rearranging');
    const btn = document.getElementById('results-rearrange-btn');
    btn?.setAttribute('aria-pressed', 'false');
    syncEditLocks();
    if (restoreFocus) btn?.focus();
}

function initLighting() {
    const btn = document.getElementById('results-light-btn');
    btn?.addEventListener('click', () => toggleLightMenu(btn));
}

function toggleLightMenu(button) {
    if (lightMenu && !lightMenu.hidden) { closeLightMenu(); return; }
    if (wholeRoomHeld('results')) return;
    if (!lightMenu) {
        lightMenu = document.createElement('div');
        lightMenu.className = 'compare-menu light-menu';
        lightMenu.setAttribute('role', 'menu');
        lightMenu.setAttribute('aria-labelledby', 'light-menu-title');
        lightMenu.innerHTML = `
            <p class="compare-menu-title" id="light-menu-title">See it in another light</p>
            ${LIGHTING_PRESETS.map((p) => `
                <button type="button" class="compare-menu-item light-menu-item" role="menuitem" data-light="${p.key}">
                    <span class="light-menu-swatch light-menu-swatch--${p.key}" aria-hidden="true"></span>
                    <span class="light-menu-text"><span class="light-menu-name">${p.label}</span><span class="light-menu-hint">${p.hint}</span></span>
                </button>`).join('')}`;
        document.body.appendChild(lightMenu);
        lightMenu.addEventListener('click', (e) => {
            const item = e.target.closest('.light-menu-item');
            if (!item) return;
            closeLightMenu({ restoreFocus: false });
            runLighting(item.dataset.light);
        });
        lightMenu.addEventListener('keydown', (e) => {
            const items = [...lightMenu.querySelectorAll('.light-menu-item')];
            const at = items.indexOf(document.activeElement);
            if (e.key === 'Escape') { e.preventDefault(); closeLightMenu(); }
            else if (e.key === 'ArrowDown') { e.preventDefault(); items[(at + 1) % items.length]?.focus(); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); items[(at - 1 + items.length) % items.length]?.focus(); }
            else if (e.key === 'Tab') closeLightMenu({ restoreFocus: false });
        });
        document.addEventListener('pointerdown', (e) => {
            if (!lightMenu.hidden && !lightMenu.contains(e.target) && !button.contains(e.target)) closeLightMenu({ restoreFocus: false });
        });
    }
    lightMenu.querySelectorAll('.light-menu-item').forEach((b) => { b.disabled = isEditBusy(); });
    lightMenu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    // Below the button, kept on screen.
    const b = button.getBoundingClientRect();
    const m = lightMenu.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const left = Math.min(Math.max(8, b.right - m.width), vw - m.width - 8);
    const below = b.bottom + 6;
    const top = below + m.height > window.innerHeight - 8 ? Math.max(8, b.top - m.height - 6) : below;
    lightMenu.style.left = `${Math.round(left + window.scrollX)}px`;
    lightMenu.style.top = `${Math.round(top + window.scrollY)}px`;
    lightMenu.querySelector('.light-menu-item')?.focus();
}

function closeLightMenu({ restoreFocus = true } = {}) {
    if (!lightMenu || lightMenu.hidden) return;
    lightMenu.hidden = true;
    const button = document.getElementById('results-light-btn');
    button?.setAttribute('aria-expanded', 'false');
    if (restoreFocus) button?.focus();
}

async function applyFengShuiFromAnalysis() {
    const ctx = currentFengShuiContext;
    if (!ctx?.imageSource || !ctx?.result) return;

    const usePremium = fengShuiApplyPremiumToggle?.checked ?? (getEffectiveDefaultModelPref() === 'premium');
    hideRoomFengShuiModal();

    await generateDesigns({
        fengShuiResult: ctx.result,
        imageSource: ctx.imageSource,
        usePremium,
    });
}

async function startRoomFengShuiAnalysis(imageSource, { label = 'Room', entry = null } = {}) {
    if (!requireEmailConfirmedForFeature('feng shui analysis')) return;
    if (!imageSource) {
        showAlertDialog('No image available to analyze.');
        return;
    }

    showRoomFengShuiModal(label);

    // A version keeps its report (saved with the session and the room).
    const kept = cleanFengShuiReport(entry?.meta?.fengShui);
    const cached = kept ? null : getCachedFengShuiAnalysis(imageSource);
    if (kept || cached) {
        const shown = durableImageCache.get(imageSource) || imageSource;
        displayRoomFengShuiResults(kept || cached.result, cached?.imageDisplaySrc || shown, label, imageSource, entry);
        return;
    }

    showRoomFengShuiLoading();
    const asked = { imageSource, entryId: entry?.id || null };
    currentFengShuiRequest = asked;

    try {
        if (!currentSession?.access_token) {
            showAuthModal('login');
            hideRoomFengShuiModal();
            return;
        }
        // A ~1024px JPEG: all the model needs, and a fraction of the upload.
        const image = await piecesImage(durableImageCache.get(imageSource) || imageSource);
        const resp = await fetch(FENG_SHUI_API_URL, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${currentSession.access_token}`,
            },
            body: JSON.stringify({
                imageBase64: image,
                analysisType: 'room-photo',
            }),
        });

        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
            throw new Error(data.error || `Analysis failed (${resp.status})`);
        }
        const report = cleanFengShuiReport(data);
        if (!report) throw new Error('Could not read this room. Try again, or try another photo.');

        setCachedFengShuiAnalysis(imageSource, { result: report, imageDisplaySrc: image, label });
        if (entry) {
            entry.meta = { ...(entry.meta || {}), fengShui: report };
            persistRedesignSession();
            scheduleRoomSync();
        }
        track('feng_shui_report', {
            score: report.score,
            suggestions: report.suggestions.length,
            on: entry && !entry.isOriginal ? 'version' : 'photo',
        });
        updateResultsFengShuiButtonState();
        // Closed, or another report asked for since: keep it, show nothing.
        if (currentFengShuiRequest !== asked || !roomFengShuiModal?.classList.contains('show')) return;
        displayRoomFengShuiResults(report, image, label, imageSource, entry);
    } catch (error) {
        console.error('Feng shui analysis failed:', error);
        if (currentFengShuiRequest !== asked) return;
        showRoomFengShuiError(error.message || 'Unable to analyze this room. Please try again.');
    }
}

/**
 * Open the Share dialog for the design on screen (src/shareDialog.js): send it
 * as a before/after image, or publish it as a link.
 */
function shareCurrentDesign() {
    // Share what the user is looking at: the version picked in the history
    // strip, or the latest. Picking "Original" there falls back to the latest
    // design — sharing the untouched photo is not what the button is for.
    const picked = getSelectedHistoryEntry();
    const shown = picked && !picked.isOriginal ? picked.imageUrl : lastGeneratedImageUrl;
    if (!shown) {
        showToastMessage('Generate a design first, then share it.', 'info');
        return;
    }
    // Prefer the copy already fetched for the local session store: a data URL
    // can always be drawn, a provider URL needs CORS approval.
    const after = durableImageCache.get(shown) || shown;
    // A design opened from the library has no original photo with it.
    const before = currentUploadedImage && currentUploadedImage !== shown ? currentUploadedImage : null;
    // A passing notice (e.g. the "create a free account" nudge after a first
    // design) sits above dialogs and, on a phone, right on top of this one's
    // buttons — taps landed on the notice instead. Opening the dialog
    // supersedes it.
    document.querySelectorAll('.toast').forEach((toast) => toast.remove());
    openShareDialog({ before, after });
}

/** The style a version was made with, from its saved metadata (catalogue or "Your photo"). */
function styleForMetadata(metadata) {
    const text = metadata?.style?.trim();
    const all = [...interiorDesignStyles, REFERENCE_STYLE];
    return (text && all.find((s) => s.promptText === text))
        || (metadata?.styleName && all.find((s) => s.name === metadata.styleName))
        || null;
}

/**
 * The design sheet (src/designSheet.js): a one-page PDF of the version on
 * screen, made here from what it saved. Picking "Original" falls back to the
 * latest version, as Share does.
 */
async function downloadDesignSheet() {
    const picked = getSelectedHistoryEntry();
    const entry = picked && !picked.isOriginal
        ? picked
        : [...designHistory].reverse().find((h) => !h.isOriginal) || null;
    const shown = entry?.imageUrl || lastGeneratedImageUrl;
    if (!shown) {
        showToastMessage('Generate a design first, then download its sheet.', 'info');
        return;
    }
    const btn = document.getElementById('sheet-design-btn');
    if (btn?.getAttribute('aria-busy') === 'true') return;
    btn?.setAttribute('aria-busy', 'true');
    try {
        const metadata = entry?.meta?.metadata || null;
        const style = styleForMetadata(metadata);
        const config = appConfig?.shop;
        const pieces = entry?.meta?.pieces;
        const shopList = config?.enabled === false ? null
            : pieces?.length ? buildPieceList(pieces, config)
                : metadata?.shop ? buildShopList(metadata.shop, config) : null;
        const content = sheetContent({ metadata, style, shopList, date: new Date() });
        const styleImage = isReferenceStyle(style)
            ? entry?.meta?.variation?.reference || referencePhoto || null
            : style ? styleThumbnail(style.id) : null;
        // A data URL can always be drawn; a provider URL needs CORS approval.
        const after = durableImageCache.get(shown) || shown;
        const before = currentUploadedImage && currentUploadedImage !== shown ? currentUploadedImage : null;
        const page = await drawDesignSheet({ content, after, before, styleImage, siteUrl: window.location.origin });
        const pdf = imagePdf({
            jpeg: new Uint8Array(await page.blob.arrayBuffer()),
            width: page.width,
            height: page.height,
            links: page.links,
            title: content.styleName ? `DecorAIt design: ${content.styleName}` : 'DecorAIt design',
        });
        const url = URL.createObjectURL(new Blob([pdf], { type: 'application/pdf' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = designFileName(currentDesignName(), 'pdf', content.filename);
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
        track('design_sheet_downloaded', { style: content.styleName || 'none', shop_rows: content.shopping.length });
    } catch (err) {
        console.error('Design sheet failed:', err);
        showToastMessage('The design sheet couldn’t be made. Try again in a moment.', 'error');
    } finally {
        btn?.removeAttribute('aria-busy');
    }
}

/** The name of what's on screen, for its files. Null when it has none. */
function currentDesignName() {
    return shownRoomName();
}

function saveCurrentDesign() {
    // Find the currently visible design card (first one in mobile view)
    const selectedDesign = document.querySelector('.design-card');
    if (selectedDesign) {
        const designImage = selectedDesign.querySelector('.design-image.generated-image');
        if (designImage && designImage.src) {
            const link = document.createElement('a');
            link.download = designFileName(currentDesignName(), 'jpg', 'decorait-design.jpg');

            // Create a temporary canvas to convert the image to downloadable format
            const canvas = document.createElement('canvas');
            const ctx = canvas.getContext('2d');
            const img = new Image();

            img.crossOrigin = 'anonymous'; // Enable cross-origin image downloading

            img.onload = function () {
                canvas.width = img.width;
                canvas.height = img.height;
                ctx.drawImage(img, 0, 0);

                try {
                    link.href = canvas.toDataURL('image/jpeg');
                    link.click();
                } catch (error) {
                    console.error('Error saving image:', error);

                    // Fallback: open image in new tab
                    window.open(designImage.src, '_blank');
                }
            };

            img.onerror = function () {
                console.error('Error loading image for download');
                // Fallback: open in new tab
                window.open(designImage.src, '_blank');
            };

            img.src = designImage.src;
        }
    }
}

// CSS styles have been moved to styles.css file

// Floor Plan Editor is in a separate file: floorPlanEditor.js