import { arrangeRoom, belongTogether, gapToPartner, moveRugs, tucksUnder } from './arrangeRoom.js';
import feather from 'feather-icons';
import { askText } from './textDialog.js';
import { showToast } from './toast.js';
import { furnitureEmpty, emptyStateElement } from './emptyStates.js';
import { searchFurniture } from './furnitureSearch.js';
import {
    CEILING_RANGE, DOOR_KINDS, LEAST_HEIGHT, buildingSize, ceilingHeight, carryRoomFinishes, carryRoomNames, clearSpot, doorKind, doorShape, dropLostRoomNames, findRooms, findSolids, formatArea, formatLength,
    boxesMeet, doorBoxes, edgeCrosses, fromFeet, furnitureBox, furnitureFootprint, gridStepFeet, holdOpenings, moveWithin, openingHeights, parseHeight, planIn3D, savedFloors, interiorPoint, isOutOfTheWay, isRug, joinWalls, mergeDuplicateWalls,
    openingBetween, openingSpot, outerWalls, overallLines, parseLength, placeFreeOpenings, pointInPolygon, resizeWall, scaleByDoors, scaleImageTo, splitWall,
    alongWall, bendOf, bendWall, isDownStairs, nearestOnWall, openingOn, roundCorner, slideOpening, wallPieces, pieceInBox, roomTextSpot, widenOpening, stairsOver, stairsShape, standardOpeningFeet, toFeet, wallEdges, wallPoints,
} from './planGeometry.js';
import { FLOORS, WALLS, floorOf, floorPicture, paintOf } from './room3d/finishes.js';
import { planDrafts } from './drafts.js';
import { loadRenders, moveRenders, planKeyOf, removeRenders, renderKeyOf, rendersFor } from './room3d/renders.js';
import { mirroredPiece, turnPlan } from './planTurn.js';
import { boxOf, gapsFor, lineUp, linesFor } from './lineUp.js';
import { FURNITURE_SETS, layOut, setPicture } from './furnitureSets.js';
import { findPlace } from './placeFurniture.js';
import { ROOM_KINDS, furnishRoom, guessKind, kindsOf } from './furnishRoom.js';
import { finishesFor, styleOf } from './homeStyles.js';
import { findTilt, offLevel } from './straighten.js';
import { canFlatten, flattenPixels, roomAround, trueRatio } from './flatten.js';
import { findCorners } from './findCorners.js';
import { findWalls } from './findWalls.js';
import { feetPerPixel, longestSide } from './planDetails.js';

// ==========================================
// FLOOR PLAN EDITOR
// ==========================================

// Base URL for furniture assets (works in dev and deployed builds; public/furniture is copied to dist)
const FURNITURE_BASE = `${(import.meta.env.BASE_URL || '/').replace(/\/?$/, '/')}furniture/`;
function furnitureAssetUrl(id) {
    return `${FURNITURE_BASE}${id}.svg`;
}

const FloorPlanEditor = (() => {
    // DOM Elements
    let svg, wallsLayer, roomsLayer, furnitureLayer, labelsLayer, dimensionsLayer, cornersLayer, imageLayer, guideLayer;
    let layoutEditorScreen, layoutEditorBtn;
    
    // State
    let corners = [];
    let walls = [];
    let furniture = [];
    let labels = [];
    let freeformOpenings = []; // Doors/windows not attached to walls
    let referenceImages = [];
    let importedElements = []; // Track imported SVG elements for selection/deletion
    let roomNames = {}; // room face key -> display name
    let homeStyle = ''; // the style picked for the whole home, from homeStyles.js
    let roomFinishes = {}; // room face key -> { floor, wall } (see room3d/finishes.js)
    let ceiling = null; // how high this floor's ceiling is, or null for the usual
    let chosenRoom = null; // the key of the room whose floor and walls are open in the panel
    let lastRooms = []; // the rooms as last drawn, so names can follow them when walls move
    /**
     * Lowest first. The one on screen is in corners, walls and the rest above;
     * the others wait here as they were saved (`plan`).
     */
    const ONE_FLOOR = { id: 'floor-1', name: '1st floor', plan: null };
    let floors = [{ ...ONE_FLOOR }];
    let floorId = ONE_FLOOR.id; // the one on screen
    /** Saved where a plan with one floor has it, so an app that shows one floor shows this one. */
    let mainFloorId = ONE_FLOOR.id;
    /** Corners of the floor drawn faintly underneath, to line up with. */
    let guideCorners = [];
    let undoStack = [];
    let redoStack = [];
    let hasUnsavedChanges = false;
    // Current tool and drawing state
    let currentTool = 'select';
    let isDrawing = false;
    let drawingStartCorner = null;
    let curvePendingFirstPick = null;
    let wallDragSnapshot = null;
    /** First wall click on empty space: store {x,y} until second click commits both corners + wall (so undo removes the whole segment). */
    let wallDrawPendingStart = null;
    /** Marking a known length on a traced image: { image, from, to, press }, all but the image filled in as it goes. */
    let measuring = null;
    /** Dragging four corners to flatten a photo: { image, corners, drag }. */
    let flattening = null;
    /** Checking what was found in an image: { image, walls, names, pieces, press }, and how far reading the rest of it is. */
    let suggesting = null;
    /** Which way the wall being drawn runs, as a unit vector, and where it ends now. */
    let wallAim = null;
    let wallEnd = null;
    /** Where the pointer was when an arrow key set the direction: a nudge of the mouse doesn't undo that. */
    let wallAimHeld = null;
    let pointerAt = null;
    let previewLine = null;
    let selectedElement = null;
    let selectedElements = []; // For multi-selection
    let isDragging = false;
    let dragOffset = { x: 0, y: 0 };
    let pressedAt = { x: 0, y: 0 };
    let dragTarget = null;
    
    // Marquee selection state
    let isMarqueeSelecting = false;
    let marqueeStart = null;
    let marqueeBox = null;
    
    // Clipboard for copy/paste
    let clipboard = null;
    /** Walls moved since they were picked up. They join what they touch once they're let go of. */
    let movedWalls = new Set();
    /** The undo step and time of the last arrow-key nudge: more within a second are part of the same step. */
    let nudge = null;
    
    // Door/window placement state
    let openingStartPoint = null;
    /** A press on a wall with a door, window or garage tool: { wall, projected, x, y } (x, y on screen). */
    let openingPress = null;
    let openingPreview = null;
    
    // Settings
    let scale = 50; // pixels per foot
    let unit = 'ft';
    const INCH = scale / 12;
    const DEFAULT_WALL_THICKNESS = 4.5 * INCH; // a usual inside wall: 2×4 studs and drywall
    let wallThickness = DEFAULT_WALL_THICKNESS;
    /** Imported plans carry a real thickness per wall; hand-drawn walls use the global setting. */
    const thicknessOf = (wall) => (wall && wall.thickness > 0 ? wall.thickness : wallThickness);
    let showGrid = true;
    let snapToGrid = true;
    let showDimensions = true;
    /** How near the pointer has to come to snap, in pixels on the screen (the Snap threshold slider). */
    let snapPixels = 10;
    // The same reach on the plan, so zooming in makes snapping finer
    const snapDistance = () => snapPixels / zoom;
    const cornerAngleSnapDistance = () => snapPixels * 0.8 / zoom; // when moving a corner, to 90°/180° positions
    const snapRelease = () => snapPixels * 1.5 / zoom; // to break free once snapped (hysteresis)
    const axisSnapThreshold = () => snapPixels * 0.9 / zoom; // to level or upright, and in line with other corners
    let angleSnapDegrees = 2.5; // degrees: snap to 90°/180° only when very close (connecting lines)
    let currentSnapTarget = null; // { x, y, type } — tracks the active magnetic snap
    let alignmentGuides = []; // [{ corner, axis }] — extension lines shown while drawing
    let zoom = 1;
    
    
    // Panning state
    let isPanning = false;
    let spacePanHeld = false;
    let panStart = { x: 0, y: 0 };
    let panOffset = { x: 0, y: 0 };
    
    // Rotation state
    let isRotating = false;
    let rotationStart = 0;
    let rotationTarget = null;
    
    // Helper to check if a fill color is white/near-white
    function isWhiteFill(color) {
        if (!color) return false;
        const c = color.toLowerCase().trim();
        
        // Direct white values
        if (c === '#fff' || c === '#ffffff' || c === 'white' || c === 'none') return c !== 'none';
        
        // Near-white hex values
        if (c.match(/^#f[8-9a-f]f[8-9a-f]f[8-9a-f]$/)) return true;
        
        // RGB format
        const rgbMatch = c.match(/rgb\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/);
        if (rgbMatch) {
            const [, r, g, b] = rgbMatch.map(Number);
            return r >= 248 && g >= 248 && b >= 248;
        }
        
        // RGBA format
        const rgbaMatch = c.match(/rgba\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)/);
        if (rgbaMatch) {
            const [, r, g, b, a] = rgbaMatch;
            if (parseFloat(a) < 0.1) return false;
            return parseInt(r) >= 248 && parseInt(g) >= 248 && parseInt(b) >= 248;
        }
        
        return false;
    }
    
    // ── Canvas palette ────────────────────────────────────────────────────
    // SVG presentation attributes (setAttribute('stroke', …)) can't take
    // var(), so the --canvas-* tokens are resolved once here and handed out as
    // literals. Read lazily: at module scope the stylesheet may not have
    // parsed yet, and getComputedStyle would hand back empty strings.
    //
    // The fallbacks are the same values as the tokens. They exist so the
    // editor still draws correctly if tokens.css fails to load — a floor plan
    // rendering in all-black would be worse than a floor plan not following
    // the theme.
    const CANVAS_FALLBACKS = {
        paper: '#ffffff',
        ink: '#333333',
        inkMuted: '#666666',
        inkFaint: '#9ca3af',
        gridFine: '#e8e8e8',
        gridMajor: '#d0d0d0',
        gridBold: '#bbbbbb',
        door: '#8b4513',
        window: '#87ceeb',
        windowFrame: '#4a90a4',
        garage: '#607d8b',
        selection: '#14583f',
        selectionAlt: '#2a7a59',
        selectionSoft: '#d6e5dc',
        snapOk: '#22c55e',
        snapWarn: '#f59e0b',
        snapError: '#ef4444',
        rulerBg: '#f8f9fa',
        rulerLine: '#d1d5db',
        rulerText: '#4b5563',
        reference: '#4a90e2',
    };
    const CANVAS_TOKENS = {
        paper: '--canvas-paper',
        ink: '--canvas-ink',
        inkMuted: '--canvas-ink-muted',
        inkFaint: '--canvas-ink-faint',
        gridFine: '--canvas-grid-fine',
        gridMajor: '--canvas-grid-major',
        gridBold: '--canvas-grid-bold',
        door: '--canvas-door',
        window: '--canvas-window',
        windowFrame: '--canvas-window-frame',
        garage: '--canvas-garage',
        selection: '--canvas-selection',
        selectionAlt: '--canvas-selection-alt',
        selectionSoft: '--canvas-selection-soft',
        snapOk: '--canvas-snap-ok',
        snapWarn: '--canvas-snap-warn',
        snapError: '--canvas-snap-error',
        rulerBg: '--canvas-ruler-bg',
        rulerLine: '--canvas-ruler-line',
        rulerText: '--canvas-ruler-text',
        reference: '--canvas-reference',
    };

    let _canvasPalette = null;
    function buildCanvasPalette() {
        const out = { ...CANVAS_FALLBACKS };
        try {
            const cs = getComputedStyle(document.documentElement);
            for (const [key, token] of Object.entries(CANVAS_TOKENS)) {
                const value = cs.getPropertyValue(token).trim();
                if (value) out[key] = value;
            }
        } catch {
            // Non-browser context or detached document — fallbacks stand.
        }
        return out;
    }
    /** Canvas palette, resolved from --canvas-* tokens on first use. */
    function canvas() {
        if (!_canvasPalette) _canvasPalette = buildCanvasPalette();
        return _canvasPalette;
    }
    /** Drop the cache so a theme change is picked up on the next draw. */
    function invalidateCanvasPalette() { _canvasPalette = null; }

    // Furniture library
    const furnitureLibrary = [
        { id: 'sofa', name: 'Sofa', category: 'living', width: 7, height: 3, color: '#8B7355' },
        { id: 'armchair', name: 'Armchair', category: 'living', width: 3, height: 3, color: '#A0896B' },
        { id: 'coffee-table', name: 'Coffee Table', category: 'living', width: 4, height: 2, color: '#A0522D' },
        { id: 'floor-plant', name: 'Floor Plant', category: 'living', width: 1.5, height: 1.5, color: '#2E7D32' },
        { id: 'tv-stand', name: 'TV Stand', category: 'living', width: 5, height: 1.5, color: '#4A4A4A' },
        { id: 'bookshelf', name: 'Bookshelf', category: 'living', width: 4, height: 1, color: '#8B4513' },
        { id: 'loveseat', name: 'Loveseat', category: 'living', width: 5, height: 3, color: '#8B7355' },
        { id: 'sectional', name: 'Sectional Sofa', category: 'living', width: 9, height: 7, color: '#8B7355' },
        { id: 'recliner', name: 'Recliner', category: 'living', width: 3, height: 3.2, color: '#A0896B' },
        { id: 'ottoman', name: 'Ottoman', category: 'living', width: 2, height: 2, color: '#A0896B' },
        { id: 'side-table', name: 'Side Table', category: 'living', width: 1.5, height: 1.5, color: '#A0522D' },
        { id: 'console-table', name: 'Console Table', category: 'living', width: 4, height: 1.2, color: '#A0522D' },
        { id: 'area-rug', name: 'Area Rug', category: 'living', width: 8, height: 5, color: '#C7B299' },
        { id: 'round-rug', name: 'Round Rug', category: 'living', width: 6, height: 6, color: '#C7B299' },
        { id: 'fireplace', name: 'Fireplace', category: 'living', width: 5, height: 1.5, color: '#9C5F4A' },
        { id: 'piano', name: 'Piano', category: 'living', width: 5, height: 2.2, color: '#333' },
        { id: 'pool-table', name: 'Pool Table', category: 'living', width: 8, height: 4.5, color: '#3F7A5A' },
        { id: 'queen-bed', name: 'Queen Bed', category: 'bedroom', width: 5, height: 6.5, color: '#D4C4B7' },
        { id: 'king-bed', name: 'King Bed', category: 'bedroom', width: 6.5, height: 6.5, color: '#D4C4B7' },
        { id: 'twin-bed', name: 'Twin Bed', category: 'bedroom', width: 3.5, height: 6.5, color: '#D4C4B7' },
        { id: 'nightstand', name: 'Nightstand', category: 'bedroom', width: 2, height: 2, color: '#A0522D' },
        { id: 'dresser', name: 'Dresser', category: 'bedroom', width: 5, height: 2, color: '#8B4513' },
        { id: 'wardrobe', name: 'Wardrobe', category: 'bedroom', width: 4, height: 2, color: '#5D4037' },
        { id: 'full-bed', name: 'Full Bed', category: 'bedroom', width: 4.5, height: 6.5, color: '#D4C4B7' },
        { id: 'bunk-bed', name: 'Bunk Bed', category: 'bedroom', width: 3.5, height: 6.5, color: '#D4C4B7' },
        { id: 'crib', name: 'Crib', category: 'bedroom', width: 2.5, height: 4.5, color: '#FAFAFA' },
        { id: 'vanity', name: 'Vanity Table', category: 'bedroom', width: 3.5, height: 1.5, color: '#E0D6C8' },
        { id: 'bench', name: 'Bench', category: 'bedroom', width: 4, height: 1.5, color: '#A0896B' },
        { id: 'floor-mirror', name: 'Floor Mirror', category: 'bedroom', width: 2, height: 0.6, color: '#C0C0C0' },
        { id: 'dining-table', name: 'Dining Table', category: 'dining', width: 6, height: 3.5, color: '#A0522D' },
        { id: 'dining-chair', name: 'Dining Chair', category: 'dining', width: 1.5, height: 1.5, color: '#CD853F' },
        { id: 'buffet', name: 'Buffet', category: 'dining', width: 5, height: 1.5, color: '#8B4513' },
        { id: 'round-table', name: 'Round Table', category: 'dining', width: 4, height: 4, color: '#A0522D' },
        { id: 'dining-set', name: 'Dining Table with 6 Chairs', category: 'dining', width: 7.5, height: 6.5, color: '#A0522D' },
        { id: 'bar-stool', name: 'Bar Stool', category: 'dining', width: 1.3, height: 1.3, color: '#CD853F' },
        { id: 'china-cabinet', name: 'China Cabinet', category: 'dining', width: 4, height: 1.5, color: '#8B4513' },
        { id: 'fridge', name: 'Refrigerator', category: 'kitchen', width: 3, height: 3, color: '#E0E0E0' },
        { id: 'stove', name: 'Stove', category: 'kitchen', width: 2.5, height: 2.5, color: '#333' },
        { id: 'sink-kitchen', name: 'Kitchen Sink', category: 'kitchen', width: 3, height: 2, color: '#E0E0E0' },
        { id: 'dishwasher', name: 'Dishwasher', category: 'kitchen', width: 2, height: 2, color: '#E0E0E0' },
        { id: 'counter', name: 'Counter', category: 'kitchen', width: 4, height: 2, color: '#9E9E9E' },
        { id: 'kitchen-island', name: 'Kitchen Island', category: 'kitchen', width: 6, height: 3, color: '#9E9E9E' },
        { id: 'wall-oven', name: 'Wall Oven', category: 'kitchen', width: 2.5, height: 2, color: '#333' },
        { id: 'pantry', name: 'Pantry Cabinet', category: 'kitchen', width: 3, height: 2, color: '#E0E0E0' },
        { id: 'washer', name: 'Washing Machine', category: 'kitchen', width: 2.2, height: 2.5, color: '#E0E0E0' },
        { id: 'dryer', name: 'Dryer', category: 'kitchen', width: 2.2, height: 2.5, color: '#E0E0E0' },
        { id: 'toilet', name: 'Toilet', category: 'bathroom', width: 1.5, height: 2.5, color: '#FAFAFA' },
        { id: 'bathtub', name: 'Bathtub', category: 'bathroom', width: 2.5, height: 5, color: '#FAFAFA' },
        { id: 'shower', name: 'Shower', category: 'bathroom', width: 3, height: 3, color: '#E3F2FD' },
        { id: 'sink-bath', name: 'Bathroom Sink', category: 'bathroom', width: 2, height: 1.5, color: '#FAFAFA' },
        { id: 'towel-holder', name: 'Towel Holder', category: 'bathroom', width: 1.5, height: 0.5, color: '#C0C0C0' },
        { id: 'floor-mat', name: 'Floor Mat', category: 'bathroom', width: 2, height: 3, color: '#8B7355' },
        { id: 'double-vanity', name: 'Double Vanity Sink', category: 'bathroom', width: 5, height: 1.8, color: '#FAFAFA' },
        { id: 'freestanding-tub', name: 'Freestanding Tub', category: 'bathroom', width: 2.7, height: 5.5, color: '#FAFAFA' },
        { id: 'walk-in-shower', name: 'Walk-in Shower', category: 'bathroom', width: 5, height: 3, color: '#E3F2FD' },
        { id: 'bidet', name: 'Bidet', category: 'bathroom', width: 1.3, height: 2, color: '#FAFAFA' },
        { id: 'light-fixture', name: 'Light Fixture', category: 'lighting', width: 1, height: 1, color: '#F5F5DC' },
        { id: 'floor-lamp', name: 'Floor Lamp', category: 'lighting', width: 1.3, height: 1.3, color: '#F5F5DC' },
        { id: 'chandelier', name: 'Chandelier', category: 'lighting', width: 2.5, height: 2.5, color: '#B8954F' },
        { id: 'ceiling-fan', name: 'Ceiling Fan', category: 'lighting', width: 4, height: 4, color: '#A0522D' },
        { id: 'desk', name: 'Desk', category: 'office', width: 5, height: 2.5, color: '#8D6E63' },
        { id: 'office-chair', name: 'Office Chair', category: 'office', width: 2, height: 2, color: '#333' },
        { id: 'filing-cabinet', name: 'Filing Cabinet', category: 'office', width: 1.5, height: 2, color: '#757575' },
        { id: 'corner-desk', name: 'Corner Desk', category: 'office', width: 5, height: 5, color: '#8D6E63' },
        { id: 'conference-table', name: 'Conference Table', category: 'office', width: 8, height: 4, color: '#8D6E63' },
    ];
    
    const furnitureSvgCache = {};

    async function loadFurnitureSvgs() {
        const ids = furnitureLibrary.map(f => f.id);
        await Promise.all(ids.map(async (id) => {
            try {
                const res = await fetch(furnitureAssetUrl(id));
                if (!res.ok) return;
                const text = await res.text();
                const parser = new DOMParser();
                const doc = parser.parseFromString(text, 'image/svg+xml');
                const svgEl = doc.querySelector('svg');
                if (svgEl) furnitureSvgCache[id] = svgEl;
            } catch (e) { /* ignore missing files */ }
        }));
    }

    // Initialize the editor
    function init() {
        layoutEditorBtn = document.getElementById('layout-editor-btn');
        layoutEditorScreen = document.getElementById('layout-editor-screen');
        
        if (!layoutEditorBtn || !layoutEditorScreen) return;
        
        svg = document.getElementById('layout-svg');
        guideLayer = document.getElementById('guide-layer');
        imageLayer = document.getElementById('image-layer');
        wallsLayer = document.getElementById('walls-layer');
        roomsLayer = document.getElementById('rooms-layer');
        furnitureLayer = document.getElementById('furniture-layer');
        labelsLayer = document.getElementById('labels-layer');
        dimensionsLayer = document.getElementById('dimensions-layer');
        cornersLayer = document.getElementById('corners-layer');
        followDimensions();
        followStanding();
        
        // Button to open editor
        layoutEditorBtn.addEventListener('click', show);
        
        // Image drag and drop
        const canvasWrapper = document.getElementById('layout-canvas-wrapper');
        canvasWrapper.addEventListener('dragover', handleImageDragOver);
        canvasWrapper.addEventListener('dragleave', handleImageDragLeave);
        canvasWrapper.addEventListener('drop', handleImageDrop);
        watchEmptyCanvas();
        initFloors();

        // Back button (warn if unsaved changes)
        document.getElementById('layout-editor-back-btn')?.addEventListener('click', handleBackFromEditor);
        
        // Tool buttons
        document.querySelectorAll('.floor-tool').forEach(btn => {
            btn.addEventListener('click', () => {
                if (btn.getAttribute('data-subscription-locked') === '1') {
                    if (typeof window.__decoraitShowSubscribeModal === 'function') {
                        window.__decoraitShowSubscribeModal();
                    }
                    return;
                }
                selectTool(btn.dataset.tool);
            });
        });
        
        // Action buttons
        document.getElementById('layout-undo-btn').addEventListener('click', undo);
        document.getElementById('layout-redo-btn')?.addEventListener('click', redo);
        document.getElementById('layout-select-all-btn')?.addEventListener('click', selectAll);
        document.getElementById('layout-clear-btn')?.addEventListener('click', clearAll);
        
        // Feng Shui
        document.getElementById('feng-shui-btn')?.addEventListener('click', startFengShuiAnalysis);
        updateFengShuiButtonState();

        initMenus();
        initPlanTitle();

        // Export
        document.getElementById('export-pdf-btn')?.addEventListener('click', () => exportAs('pdf'));
        document.getElementById('export-presentation-btn')?.addEventListener('click', () => exportAs('presentation'));
        document.getElementById('plan-check-btn')?.addEventListener('click', toggleCheck);
        document.getElementById('plan-flip-btn')?.addEventListener('click', () => turnWholePlan('flip'));
        document.getElementById('plan-turn-btn')?.addEventListener('click', () => turnWholePlan('turn'));
        document.getElementById('furnish-all-btn')?.addEventListener('click', furnishEveryRoom);
        document.getElementById('home-style-btn')?.addEventListener('click', showHomeStyles);
        for (const id of ['empty-starters-btn', 'menu-starters-btn']) document.getElementById(id).addEventListener('click', showStarters);
        document.getElementById('materials-btn')?.addEventListener('click', () => { showMaterials(); });
        document.getElementById('export-paper')?.addEventListener('change', (e) => { e.target.dataset.chosen = '1'; });
        document.getElementById('export-png-btn')?.addEventListener('click', () => exportAs('png'));
        document.getElementById('export-svg-btn')?.addEventListener('click', () => exportAs('svg'));
        document.getElementById('export-layout-file-btn')?.addEventListener('click', () => { downloadLayoutFile(); });
        document.getElementById('generate-3d-room-btn')?.addEventListener('click', () => { openRoom3DModal(); });
        document.getElementById('render-all-btn')?.addEventListener('click', () => { openRenderAll(); });
        document.getElementById('compare-styles-btn')?.addEventListener('click', () => { openCompareStyles(); });

        // Settings
        document.getElementById('unit-select')?.addEventListener('change', (e) => {
            setUnit(e.target.value);
            redrawAll();
            // Saved with the plan, so it's a change to it (if there is one yet)
            if (walls.length || furniture.length || labels.length || freeformOpenings.length) markChanged();
        });
        
        document.getElementById('show-grid')?.addEventListener('change', (e) => {
            showGrid = e.target.checked;
            document.getElementById('grid-background').style.display = showGrid ? 'block' : 'none';
        });
        
        document.getElementById('snap-to-grid')?.addEventListener('change', (e) => {
            snapToGrid = e.target.checked;
            document.getElementById('snap-threshold-row').hidden = !snapToGrid;
        });
        
        const snapThresholdEl = document.getElementById('snap-threshold');
        const snapThresholdValueEl = document.getElementById('snap-threshold-value');
        if (snapThresholdEl) {
            snapThresholdEl.addEventListener('input', (e) => {
                snapPixels = parseInt(e.target.value, 10);
                if (snapThresholdValueEl) snapThresholdValueEl.textContent = snapPixels + 'px';
            });
        }
        
        document.getElementById('snap-threshold-row').hidden = !snapToGrid;
        
        const rulers = document.getElementById('show-rulers'), area = document.querySelector('.layout-canvas-container');
        try { rulers.checked = localStorage.getItem(RULERS_KEY) === '1'; } catch { /* storage is off */ }
        area.classList.toggle('has-rulers', rulers.checked);
        rulers.addEventListener('change', () => {
            area.classList.toggle('has-rulers', rulers.checked);
            try { localStorage.setItem(RULERS_KEY, rulers.checked ? '1' : '0'); } catch { /* only for this visit, then */ }
            updateRulers();
        });

        document.getElementById('show-dimensions')?.addEventListener('change', (e) => {
            showDimensions = e.target.checked;
            redrawDimensions();
        });
        
        document.getElementById('wall-thickness')?.addEventListener('input', (e) => {
            // One undo step for the whole slide
            if (!gestureStart) beginGesture();
            wallThickness = parseFloat(e.target.value) * INCH;
            showSettings();
            redrawAll();
        });
        
        document.getElementById('wall-thickness')?.addEventListener('change', commitGesture);
        document.getElementById('ceiling-height').addEventListener('change', (e) => { setCeiling(e.target.value); showCeiling(); });
        
        // Zoom controls
        document.getElementById('zoom-in-btn')?.addEventListener('click', () => setZoom(zoom + 0.1));
        document.getElementById('zoom-out-btn')?.addEventListener('click', () => setZoom(zoom - 0.1));
        document.getElementById('zoom-fit-btn')?.addEventListener('click', () => fitToContent());
        document.getElementById('plan-3d-btn').addEventListener('click', () => toggleLive3D(true));
        document.getElementById('plan-only-btn').addEventListener('click', () => toggleLive3D(false));
        document.getElementById('pill-3d-btn').addEventListener('click', () => toggleLive3D());
        document.getElementById('plan-3d-close')?.addEventListener('click', () => {
            toggleLive3D(false);
            document.getElementById(isPhoneLayout() ? 'pill-3d-btn' : 'plan-only-btn').focus();
        });
        document.getElementById('plan-3d-all')?.addEventListener('click', (e) => {
            const all = e.currentTarget;
            all.setAttribute('aria-pressed', String(all.getAttribute('aria-pressed') !== 'true'));
            live3D?.refresh();
        });
        document.getElementById('plan-3d-walk-btn').addEventListener('click', () => {
            if (walkingAt) live3D?.leave();
            else walkFrom(standing());
            document.querySelector('#plan-3d-stage canvas')?.focus({ preventScroll: true }); // so the arrow keys work at once
        });
        document.getElementById('plan-3d-room').addEventListener('change', (e) => live3D?.walkIn(e.target.value));
        document.getElementById('stand-here').addEventListener('click', standHere);
        document.getElementById('stand-see').addEventListener('click', seeFromMarker);
        document.getElementById('plan-3d-reset')?.addEventListener('click', () => live3D?.reset());
        // The same windows as in the Export menu, so the same rule
        const ifSubscribed = (open) => () => {
            if (document.getElementById('layout-export-btn').getAttribute('data-subscription-locked') === '1') window.__decoraitShowSubscribeModal?.();
            else open();
        };
        document.getElementById('plan-3d-render')?.addEventListener('click', ifSubscribed(() => openRoom3DModal(live3D?.ownView())));
        document.getElementById('plan-3d-mark').addEventListener('click', toggleMark);
        document.getElementById('plan-3d-marked').addEventListener('click', ifSubscribed(openMarkedRenders));

        // Import floor plan from image
        const importBtn = document.getElementById('import-floor-plan-btn');
        const importInput = document.getElementById('import-floor-plan-input');
        if (importBtn && importInput) {
            for (const id of ['import-floor-plan-btn', 'empty-import-btn', 'my-layouts-import-btn']) document.getElementById(id).addEventListener('click', () => importInput.click());
            importInput.addEventListener('change', () => {
                const file = importInput.files && importInput.files[0];
                importInput.value = '';
                if (!file) return;
                if (isPlanFile(file)) importPlanFromFile(file);
                else addImageAsReference(file);
            });
        }

        // Canvas events
        svg.addEventListener('mousedown', handleMouseDown);
        svg.addEventListener('mousemove', handleMouseMove);
        svg.addEventListener('dblclick', handleCanvasDoubleClick);
        svg.addEventListener('mouseup', handleMouseUp);
        
        // Scroll/trackpad for pan and zoom (Figma-style)
        canvasWrapper?.addEventListener('wheel', handleWheel, { passive: false });
        svg.addEventListener('mouseleave', handleMouseUp);
        
        // Touch support
        svg.addEventListener('touchstart', handleTouchStart, { passive: false });
        svg.addEventListener('touchmove', handleTouchMove, { passive: false });
        svg.addEventListener('touchend', handleTouchEnd);
        svg.addEventListener('touchcancel', handleTouchEnd);
        
        // Keyboard shortcuts
        document.addEventListener('keydown', handleKeyDown);
        document.addEventListener('keyup', handleKeyUp);
        
        const showGridEl = document.getElementById('show-grid');
        if (showGridEl) {
            showGrid = showGridEl.checked;
            const gridBg = document.getElementById('grid-background');
            if (gridBg) gridBg.style.display = showGrid ? 'block' : 'none';
        }
        
        // A tab put away may never come back: don't wait for the timer
        document.addEventListener('visibilitychange', () => { if (document.hidden) saveDraft(); });

        // Warn when leaving the page with unsaved changes (tab close, refresh, navigate away)
        window.addEventListener('beforeunload', (e) => {
            saveDraft();
            if (layoutEditorScreen && !layoutEditorScreen.classList.contains('hidden') && hasUnsavedChanges) {
                e.preventDefault();
                e.returnValue = '';
            }
        });
        
        // Furniture categories - toggle on/off
        document.querySelectorAll('.category-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                if (window.__decoraitHasSubscription !== true) {
                    if (typeof window.__decoraitShowSubscribeModal === 'function') window.__decoraitShowSubscribeModal();
                    return;
                }
                const search = document.getElementById('furniture-search');
                if (search.value.trim()) {
                    // A search looks everywhere. Picking a room ends it, and shows just that room
                    search.value = '';
                    document.querySelectorAll('.category-btn').forEach(other => other.classList.toggle('active', other === btn));
                } else {
                    btn.classList.toggle('active');
                }
                updateFurnitureGrid();
            });
        });

        initFurniturePanel();
        initOptionsPanel();

        // Search furniture
        document.getElementById('furniture-search')?.addEventListener('input', () => {
            if (window.__decoraitHasSubscription !== true) return;
            updateFurnitureGrid();
        });

        // Furniture panel click-through guard
        document.querySelector('.furniture-panel')?.addEventListener('click', (e) => {
            if (window.__decoraitHasSubscription !== true) {
                if (typeof window.__decoraitShowSubscribeModal === 'function') window.__decoraitShowSubscribeModal();
            }
        });
        
        // Properties panel
        document.getElementById('prop-length')?.addEventListener('change', updateSelectedProperties);
        document.getElementById('prop-depth').addEventListener('change', updateSelectedProperties);
        document.getElementById('prop-width')?.addEventListener('change', updateSelectedProperties);
        document.getElementById('prop-height')?.addEventListener('change', updateSelectedProperties);
        for (const id of ['prop-tall', 'prop-sill']) document.getElementById(id).addEventListener('change', updateSelectedProperties);
        document.getElementById('same-heights-btn').addEventListener('click', useHeightsForAll);
        document.getElementById('select-wall-btn').addEventListener('click', () => {
            const wall = selectedElements.length === 1 && selectedElements[0].type === 'opening' && selectedElements[0].element.wall;
            if (wall) selectElement(wall, 'wall');
        });
        document.getElementById('prop-rotation')?.addEventListener('change', updateSelectedProperties);
        document.getElementById('delete-selected-btn')?.addEventListener('click', deleteSelected);
        initRoomPanel();
        initLengthField();
        initImageScale();
        document.getElementById('door-reverse-swing-btn')?.addEventListener('click', reverseSelectedDoorSwing);
        document.getElementById('prop-stairs-way')?.addEventListener('change', (e) => setStairsWay(e.target.value));
        document.getElementById('prop-door-kind')?.addEventListener('change', (e) => setDoorKind(e.target.value));
        const newKind = document.getElementById('door-bar-kind');
        newKind.replaceChildren(...[...document.getElementById('prop-door-kind').options].map(o => o.cloneNode(true)));
        newKind.value = newDoorKind;
        newKind.addEventListener('change', () => { newDoorKind = newKind.value; });
        document.getElementById('door-invert-direction-btn')?.addEventListener('click', invertSelectedDoorDirection);
        document.getElementById('rotate-right-btn')?.addEventListener('click', () => rotateSelectedBy(90));
        document.getElementById('duplicate-selection-btn')?.addEventListener('click', duplicateSelected);
        document.getElementById('mirror-selection-btn')?.addEventListener('click', mirrorSelectionHorizontal);
        
        // Load furniture SVGs then populate the grid
        loadFurnitureSvgs().then(() => { updateFurnitureGrid(); drawPlaceholders(); });
        
        initToolHintPopover();
        initSidebarCollapse();
        if (typeof feather !== 'undefined') feather.replace();
    }

    const RULERS_KEY = 'decorait-show-rulers';
    const LAYOUT_SIDEBAR_STORAGE_KEY = 'decorait-layout-sidebar-state';

    function initSidebarCollapse() {
        const leftBar = document.getElementById('layout-toolbar');
        const rightBar = document.getElementById('furniture-panel');
        const leftToggle = document.getElementById('layout-toolbar-toggle');
        const rightToggle = document.getElementById('furniture-panel-toggle');
        if (!leftBar || !rightBar || !leftToggle || !rightToggle) return;

        let saved = {};
        try {
            saved = JSON.parse(localStorage.getItem(LAYOUT_SIDEBAR_STORAGE_KEY) || '{}');
        } catch {
            saved = {};
        }

        // On a phone the panels are a strip and a sheet; a desktop "collapsed"
        // choice would leave them empty. A landscape phone gets the desktop
        // layout with little height, so both panels start collapsed to give
        // the plan the room (either opens with its edge button).
        if (isShortTouchScreen()) {
            leftBar.classList.add('is-collapsed');
            rightBar.classList.add('is-collapsed');
        } else if (!isPhoneLayout()) {
            if (saved.leftCollapsed ?? window.innerWidth <= 960) leftBar.classList.add('is-collapsed');
            if (saved.rightCollapsed) rightBar.classList.add('is-collapsed');
        }
        syncSidebarToggleState();
        if (typeof feather !== 'undefined') feather.replace();

        leftToggle.addEventListener('click', () => toggleLayoutSidebar('left'));
        rightToggle.addEventListener('click', () => toggleLayoutSidebar('right'));

        initSidebarTooltips(leftBar, 'right', { onlyWhenCollapsed: true });
        initSidebarTooltips(rightBar, 'left', { onlyWhenCollapsed: true });
    }

    function initSidebarTooltips(sidebar, side, options = {}) {
        const { onlyWhenCollapsed = false } = options;
        if (!sidebar) return;
        let tip = null;
        let currentTarget = null;

        const ensureTip = () => {
            if (tip) return tip;
            tip = document.createElement('div');
            tip.className = 'sidebar-tooltip-floating';
            tip.setAttribute('role', 'tooltip');
            document.body.appendChild(tip);
            return tip;
        };

        const positionTip = (target) => {
            if (!tip) return;
            const rect = target.getBoundingClientRect();
            const sidebarRect = sidebar.getBoundingClientRect();
            const gap = 10;
            tip.style.visibility = 'hidden';
            tip.style.left = '0px';
            tip.style.top = '0px';
            tip.classList.add('is-visible');
            const tipRect = tip.getBoundingClientRect();
            let left;
            if (side === 'right') {
                left = sidebarRect.right + gap;
            } else {
                left = sidebarRect.left - gap - tipRect.width;
            }
            let top = rect.top + rect.height / 2 - tipRect.height / 2;
            const margin = 8;
            top = Math.max(margin, Math.min(top, window.innerHeight - tipRect.height - margin));
            left = Math.max(margin, Math.min(left, window.innerWidth - tipRect.width - margin));
            tip.style.left = `${left}px`;
            tip.style.top = `${top}px`;
            tip.style.visibility = '';
        };

        const show = (target) => {
            if (onlyWhenCollapsed && !sidebar.classList.contains('is-collapsed')) return;
            const text = target.getAttribute('data-tooltip');
            if (!text || target.disabled || !matchMedia('(hover: hover)').matches) return;
            currentTarget = target;
            ensureTip();
            tip.textContent = text;
            positionTip(target);
        };

        const hide = (target) => {
            if (target && target !== currentTarget) return;
            currentTarget = null;
            if (tip) tip.classList.remove('is-visible');
        };

        const findTooltipTarget = (el) => {
            if (!el || !(el instanceof Element)) return null;
            const t = el.closest('[data-tooltip]');
            return t && sidebar.contains(t) ? t : null;
        };

        sidebar.addEventListener('mouseover', (e) => {
            const target = findTooltipTarget(e.target);
            if (target && target !== currentTarget) show(target);
        });
        sidebar.addEventListener('mouseout', (e) => {
            const target = findTooltipTarget(e.target);
            if (!target) return;
            const related = e.relatedTarget;
            if (related && target.contains(related)) return;
            hide(target);
        });
        sidebar.addEventListener('focusin', (e) => {
            const target = findTooltipTarget(e.target);
            if (target) show(target);
        });
        sidebar.addEventListener('focusout', (e) => {
            const target = findTooltipTarget(e.target);
            if (target) hide(target);
        });
        const reposition = () => {
            if (currentTarget) positionTip(currentTarget);
        };
        sidebar.querySelector('.layout-sidebar-body')?.addEventListener('scroll', reposition, { passive: true });
        window.addEventListener('scroll', reposition, { passive: true });
        window.addEventListener('resize', reposition);
    }

    function toggleLayoutSidebar(side) {
        const bar = side === 'left'
            ? document.getElementById('layout-toolbar')
            : document.getElementById('furniture-panel');
        if (!bar) return;

        bar.classList.toggle('is-collapsed');
        persistLayoutSidebarState();
        syncSidebarToggleState();
        if (typeof feather !== 'undefined') feather.replace();
        requestAnimationFrame(() => updateRulers());
    }

    function persistLayoutSidebarState() {
        const leftBar = document.getElementById('layout-toolbar');
        const rightBar = document.getElementById('furniture-panel');
        if (!leftBar || !rightBar) return;

        localStorage.setItem(LAYOUT_SIDEBAR_STORAGE_KEY, JSON.stringify({
            leftCollapsed: leftBar.classList.contains('is-collapsed'),
            rightCollapsed: rightBar.classList.contains('is-collapsed'),
        }));
    }

    function syncSidebarToggleState() {
        const leftBar = document.getElementById('layout-toolbar');
        const rightBar = document.getElementById('furniture-panel');
        const leftToggle = document.getElementById('layout-toolbar-toggle');
        const rightToggle = document.getElementById('furniture-panel-toggle');
        if (!leftBar || !rightBar || !leftToggle || !rightToggle) return;

        const leftCollapsed = leftBar.classList.contains('is-collapsed');
        const rightCollapsed = rightBar.classList.contains('is-collapsed');

        leftToggle.setAttribute('aria-expanded', leftCollapsed ? 'false' : 'true');
        leftToggle.setAttribute('aria-label', leftCollapsed ? 'Expand tools panel' : 'Collapse tools panel');
        rightToggle.setAttribute('aria-expanded', rightCollapsed ? 'false' : 'true');
        rightToggle.setAttribute('aria-label', rightCollapsed ? 'Expand furniture panel' : 'Collapse furniture panel');

        leftToggle.innerHTML = `<i data-feather="${leftCollapsed ? 'chevron-right' : 'chevron-left'}" class="layout-sidebar-toggle-icon" aria-hidden="true"></i>`;
        rightToggle.innerHTML = `<i data-feather="${rightCollapsed ? 'chevron-left' : 'chevron-right'}" class="layout-sidebar-toggle-icon" aria-hidden="true"></i>`;
    }

    const TOOL_LABELS = {
        select: 'Select',
        wall: 'Wall',
        room: 'Room',
        door: 'Door',
        window: 'Window',
        garage: 'Garage door',
        curve: 'Curve wall',
        stairs: 'Stairs',
        label: 'Label',
    };

    const CANVAS_NAV_HINTS = [
        { keys: '⌘/Ctrl + drag', desc: 'Pan' },
        { keys: 'Space + drag', desc: 'Pan' },
        { keys: 'Scroll / trackpad', desc: 'Pan' },
        { keys: '⌘/Ctrl + scroll', desc: 'Zoom' },
    ];

    const EDIT_SHORTCUT_HINTS = [
        { keys: '12\' 6" Enter', desc: 'Exact length, while drawing a wall' },
        { keys: 'Click a room', desc: 'Pick its floor and wall color' },
        { keys: '3D', desc: 'See the plan in 3D beside it; drag to turn it' },
        { keys: '⌘S', desc: 'Save' },
        { keys: '⌘Z', desc: 'Undo' },
        { keys: '⌘⇧Z / ⌘Y', desc: 'Redo' },
        { keys: 'Arrow keys', desc: 'Move selection; with Shift, further' },
        { keys: '⌥/Alt + drag', desc: 'Move furniture without lining it up' },
        { keys: '⌘C / ⌘V', desc: 'Copy / paste, walls and doors too' },
        { keys: '⌘A', desc: 'Select all' },
        { keys: '⌘D', desc: 'Duplicate selection, or the room you clicked' },
        { keys: 'Page Up / Down', desc: 'Floor above / below' },
        { keys: 'Delete', desc: 'Delete selected' },
        { keys: 'Esc', desc: 'Cancel / deselect' },
        { keys: 'F', desc: 'Reverse door hinge (door selected)' },
        { keys: 'I', desc: 'Invert door swing (door selected)' },
    ];

    const TOOL_SHORTCUT_HINTS = [
        { keys: 'V', tool: 'select' },
        { keys: 'W', tool: 'wall' },
        { keys: 'R', tool: 'room' },
        { keys: 'D', tool: 'door' },
        { keys: 'N', tool: 'window' },
        { keys: 'G', tool: 'garage' },
        { keys: 'C', tool: 'curve' },
        { keys: 'S', tool: 'stairs' },
        { keys: 'L', tool: 'label' },
    ];

    const TOOL_HINTS = {
        select: 'Click to select · drag to move · Shift+click to multi-select · double-click a room to name it',
        wall: 'Click two points to draw a wall, or click one and type a length · segments chain from the last corner',
        room: 'Click and drag to draw a rectangular room',
        door: 'Pick a type, then click a wall to place a door · drag along the wall to set its width',
        window: 'Click a wall to place a window · drag along the wall to set its width',
        garage: 'Click a wall to place a garage door · drag along the wall to set its width',
        curve: 'Click a corner, then pick two walls meeting there to add a curve',
        stairs: 'Click and drag to place stairs',
        label: 'Click anywhere to add a text label',
    };

    /** Touch screens: the plan moves with two fingers, and there is no keyboard. */
    const TOUCH_NAV_HINTS = [
        { keys: 'Two fingers, pinch', desc: 'Zoom' },
        { keys: 'Two fingers, drag', desc: 'Pan' },
        { keys: 'Corner button', desc: 'Fit the whole plan on the screen' },
        { keys: 'Tap a room', desc: 'Pick its floor and wall color' },
        { keys: '3D', desc: 'See the plan in 3D beside it; drag to turn it' },
    ];

    /** A tool hint in touch words: tap, not click; no Shift. */
    function touchHint(text) {
        return text
            .replace(/ · Shift\+click to multi-select/, '')
            .replace('Click two points to draw a wall, or click one and type a length', 'Slide a finger to draw a wall, or tap both ends')
            .replace(/double-click/g, 'double-tap')
            .replace(/Click and drag/g, 'Drag')
            .replace(/Click/g, 'Tap')
            .replace(/click/g, 'tap');
    }

    let toolHintMenuOpen = false;

    function renderToolHintMenu() {
        const panel = document.getElementById('tool-hint-menu-panel');
        if (!panel) return;

        const renderSection = (title, itemsHtml) => `
            <section class="tool-hint-section">
                <h4 class="tool-hint-section-title">${title}</h4>
                <ul class="tool-hint-list">${itemsHtml}</ul>
            </section>`;

        const touch = window.matchMedia?.('(pointer: coarse)').matches === true;
        const canvasItems = (touch ? TOUCH_NAV_HINTS : CANVAS_NAV_HINTS).map(({ keys, desc }) => `
            <li class="tool-hint-item">
                <span class="tool-hint-keys">${keys}</span>
                <span class="tool-hint-desc">${desc}</span>
            </li>`).join('');

        const toolItems = Object.entries(TOOL_HINTS).map(([tool, hint]) => {
            const shortcut = TOOL_SHORTCUT_HINTS.find((entry) => entry.tool === tool);
            const keys = shortcut && !touch
                ? `${shortcut.keys} · ${TOOL_LABELS[tool] || tool}`
                : (TOOL_LABELS[tool] || tool);
            return `
            <li class="tool-hint-item" data-tool="${tool}">
                <span class="tool-hint-keys">${keys}</span>
                <span class="tool-hint-desc">${touch ? touchHint(hint) : hint}</span>
            </li>`;
        }).join('');

        const editItems = EDIT_SHORTCUT_HINTS.map(({ keys, desc }) => `
            <li class="tool-hint-item">
                <span class="tool-hint-keys">${keys}</span>
                <span class="tool-hint-desc">${desc}</span>
            </li>`).join('');

        // Keyboard shortcuts mean nothing without a keyboard.
        panel.innerHTML =
            renderSection('Canvas navigation', canvasItems) +
            renderSection('Tools', toolItems) +
            (touch ? '' : renderSection('Editing', editItems));
    }

    function setToolHintMenuOpen(open) {
        const popover = document.getElementById('tool-hint-popover');
        const btn = document.getElementById('tool-hint-btn');
        const menu = document.getElementById('tool-hint-menu');
        if (!popover || !btn || !menu) return;

        toolHintMenuOpen = open;
        btn.setAttribute('aria-expanded', open ? 'true' : 'false');
        menu.classList.toggle('hidden', !open);
        popover.classList.toggle('is-open', open);
    }

    function toggleToolHintMenu() {
        setToolHintMenuOpen(!toolHintMenuOpen);
    }

    function initToolHintPopover() {
        renderToolHintMenu();

        document.getElementById('tool-hint-btn')?.addEventListener('click', (e) => {
            e.stopPropagation();
            toggleToolHintMenu();
        });

        document.addEventListener('click', (e) => {
            if (!toolHintMenuOpen) return;
            const popover = document.getElementById('tool-hint-popover');
            if (popover && !popover.contains(e.target)) {
                setToolHintMenuOpen(false);
            }
        });
    }

    function updateRoomFillInteraction() {
        if (!roomsLayer) return;
        const interactive = currentTool === 'select';
        roomsLayer.querySelectorAll('.room-fill').forEach((poly) => {
            poly.classList.toggle('room-fill-interactive', interactive);
        });
    }

    function updateZoomLevelDisplay() {
        const zoomLevelEl = document.getElementById('zoom-level');
        if (zoomLevelEl) zoomLevelEl.textContent = `${Math.round(zoom * 100)}%`;
    }

    function updateSelectionActionsPanel() {
        const panel = document.getElementById('selection-actions-panel');
        if (!panel) return;
        const has = (...types) => selectedElements.some((sel) => types.includes(sel.type));
        const canTransform = has('furniture', 'label', 'wall', 'opening'), many = selectedElements.length;
        const name = document.getElementById('property-item-name');
        if (many > 1) name.textContent = `${many} things picked`;
        else if (has('label')) name.textContent = 'Label';
        document.getElementById('rotate-right-btn').hidden = many !== 1 || !has('furniture');
        // Mirroring turns furniture and labels only
        document.getElementById('mirror-selection-btn')?.classList.toggle('hidden', !has('furniture', 'label') || has('wall', 'opening'));
        panel.classList.toggle('hidden', !canTransform);
        showPicked();
    }
    
    function show() {
        if (typeof window.__decoraitRequireEmailConfirmed === 'function'
            && !window.__decoraitRequireEmailConfirmed('the layout editor')) {
            return;
        }
        const firstOpen = !draftChecked;
        layoutEditorScreen.classList.remove('hidden');
        document.body.classList.add('layout-editor-active');
        document.body.style.overflow = 'hidden';
        // The account's latest plan, as it was when last read: maybe older than
        // the one here, so it only opens where there's nothing yet.
        const latest = typeof window.__decoraitGetLayoutStateToRestore === 'function' ? window.__decoraitGetLayoutStateToRestore() : null;
        const stateToRestore = isBlank() && !startedNew ? latest : null;
        shownTo = draftOwner();
        if (stateToRestore && !hasUnsavedChanges) {
            const state = stateToRestore && (stateToRestore.state !== undefined ? stateToRestore.state : stateToRestore);
            openPlan(state, { id: stateToRestore.layoutId || null, name: stateToRestore.name });
        }
        const layoutName = (stateToRestore && stateToRestore.name) || 'Untitled layout';
        // Coming back to a plan that's still here: it keeps the name it had
        if ((firstOpen || stateToRestore) && !hasUnsavedChanges && typeof window.__decoraitOnLayoutEditorShown === 'function') window.__decoraitOnLayoutEditorShown({ name: layoutName });
        feather.replace();
        initRulers();
        showWhole();
        applySubscriptionRestrictions();
        updateRoomFillInteraction();
        showPlanStatus();
        showHistory();
        if (firstOpen) draftChecked = restoreDraft(layoutName);
    }

    function applySubscriptionRestrictions() {
        const hasSubscription = window.__decoraitHasSubscription === true;

        // ── Tool buttons: lock everything except 'wall' ──────────────────────────
        document.querySelectorAll('.floor-tool').forEach(btn => {
            const tool = btn.dataset.tool;
            if (tool === 'wall') {
                btn.classList.remove('layout-tool-locked');
                btn.removeAttribute('data-subscription-locked');
            } else {
                if (!hasSubscription) {
                    btn.classList.add('layout-tool-locked');
                    btn.setAttribute('data-subscription-locked', '1');
                } else {
                    btn.classList.remove('layout-tool-locked');
                    btn.removeAttribute('data-subscription-locked');
                }
            }
        });

        // ── Furniture panel ──────────────────────────────────────────────────────
        const furniturePanel = document.querySelector('.furniture-panel');
        if (furniturePanel) {
            if (!hasSubscription) {
                furniturePanel.classList.add('furniture-panel-locked');
                furniturePanel.setAttribute('data-subscription-locked', '1');
            } else {
                furniturePanel.classList.remove('furniture-panel-locked');
                furniturePanel.removeAttribute('data-subscription-locked');
            }
        }

        // ── Save and export buttons ──────────────────────────────────────────────
        const saveBtn = document.getElementById('layout-save-btn');
        const exportBtn = document.getElementById('layout-export-btn'), renderBtn = document.getElementById('layout-render-btn');
        [saveBtn, exportBtn, renderBtn].forEach(btn => {
            if (!btn) return;
            if (!hasSubscription) {
                btn.setAttribute('data-subscription-locked', '1');
                btn.setAttribute('data-original-tooltip', btn.getAttribute('data-tooltip') || '');
                btn.setAttribute('data-tooltip', 'Subscribe to save, export and render');
            } else {
                btn.removeAttribute('data-subscription-locked');
                const orig = btn.getAttribute('data-original-tooltip');
                if (orig) btn.setAttribute('data-tooltip', orig);
                else if (orig === '') btn.removeAttribute('data-tooltip');
            }
        });

        // ── Subscription upsell banner in the toolbar ────────────────────────────
        const existingBanner = document.getElementById('subscription-upsell-banner');
        if (!hasSubscription) {
            if (!existingBanner) {
                const toolbar = document.querySelector('.layout-toolbar');
                if (toolbar) {
                    const banner = document.createElement('div');
                    banner.id = 'subscription-upsell-banner';
                    banner.className = 'layout-subscription-banner';
                    banner.innerHTML = '<i data-feather="zap"></i><span>Subscribe for full access, $19.99 a month</span>';
                    banner.addEventListener('click', () => {
                        if (typeof window.__decoraitShowSubscribeModal === 'function') {
                            window.__decoraitShowSubscribeModal();
                        }
                    });
                    toolbar.prepend(banner);
                    feather.replace();
                }
            }
        } else {
            if (existingBanner) existingBanner.remove();
        }

        // If currently on a locked tool, switch to wall
        if (!hasSubscription && currentTool !== 'wall') {
            selectTool('wall');
        }
    }
    
    /** A plan that was just opened: all of it in view, but a small start isn't blown up. */
    const showWhole = () => fitToContent(15);

    function setInitialZoom() {
        const wrapper = document.getElementById('layout-canvas-wrapper');
        if (!wrapper) return;
        // Fit 50 feet across the smaller dimension
        const targetFeet = 50;
        const dim = Math.min(wrapper.clientWidth, wrapper.clientHeight);
        zoom = dim / (targetFeet * scale);
        panOffset = { x: 0, y: 0 };
        const zoomLevelEl = document.getElementById('zoom-level');
        if (zoomLevelEl) zoomLevelEl.textContent = Math.round(zoom * 100) + '%';
        applyTransform();
    }
    
    function hide() {
        setToolHintMenuOpen(false);
        layoutEditorScreen.classList.add('hidden');
        document.body.classList.remove('layout-editor-active');
        document.body.style.overflow = '';
        window.dispatchEvent(new CustomEvent('decorait:editor-closed'));
    }
    
    async function handleBackFromEditor() {
        if (hasUnsavedChanges && !layoutEditorScreen.classList.contains('hidden')) {
            let proceed = true;
            if (window.showConfirmDialog) {
                proceed = await window.showConfirmDialog(
                    'You have unsaved changes. Leave without saving?',
                    'Unsaved changes',
                    'Leave',
                    'Cancel'
                );
            }
            if (!proceed) return;
        }
        hide();
    }
    
    function selectTool(tool) {
        // Reset opening placement state when switching tools
        openingStartPoint = null;
        removeOpeningPreview();
        
        currentTool = tool;
        document.querySelectorAll('.floor-tool').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.tool === tool);
            btn.setAttribute('aria-pressed', String(btn.dataset.tool === tool));
        });
        document.getElementById('door-bar').hidden = tool !== 'door';
        
        // Update cursor and reference image interactivity
        const wrapper = document.getElementById('layout-canvas-wrapper');
        if (tool === 'select') {
            wrapper.style.cursor = 'default';
            imageLayer.querySelectorAll('.reference-image').forEach(img => img.classList.add('selectable'));
        } else {
            wrapper.style.cursor = 'crosshair';
            imageLayer.querySelectorAll('.reference-image').forEach(img => img.classList.remove('selectable'));
        }
        
        // Cancel any drawing in progress
        cancelDrawing();
        deselectAll();
        updateRoomFillInteraction();
    }
    
    function getMousePos(e, forceNoSnap) {
        const rect = svg.getBoundingClientRect();
        let x = (e.clientX - rect.left - panOffset.x) / zoom;
        let y = (e.clientY - rect.top - panOffset.y) / zoom;
        
        return snapToGrid && !forceNoSnap ? gridPoint({ x, y }) : { x, y };
    }

    /** The nearest point of the grid everything snaps to: 3 inches, or 10 cm in meters. */
    function gridPoint(p) {
        const step = gridStepFeet(unit) * scale;
        return { x: Math.round(p.x / step) * step, y: Math.round(p.y / step) * step };
    }

    function setUnit(next) {
        unit = next === 'm' ? 'm' : 'ft';
        updateGridPattern();
        updateRulers();
        showSettings();
        showCeiling();
    }

    /** Show the plan's own settings on their controls. */
    function showSettings() {
        const inches = Math.round(wallThickness / INCH * 10) / 10;
        document.getElementById('unit-select').value = unit;
        document.getElementById('wall-thickness').value = inches;
        document.getElementById('wall-thickness-value').textContent = unit === 'm' ? `${Math.round(inches * 2.54)} cm` : `${inches}"`;
    }

    /** This floor's ceiling in feet. */
    const ceilingFt = () => ceilingHeight(ceiling / scale);

    function showCeiling() {
        const field = document.getElementById('ceiling-height');
        field.value = ceiling ? formatLength(ceilingFt(), unit) : '';
        field.placeholder = formatLength(ceilingHeight(), unit);
    }

    /** Set how high this floor's ceiling is from what was typed. Nothing typed is the usual. */
    function setCeiling(text) {
        if (text.trim() === (ceiling ? formatLength(ceilingFt(), unit) : '')) return;
        const [least, most] = CEILING_RANGE, typed = text.trim() ? parseHeight(text, unit, 30) : undefined;
        if (typed === null || typed === 0) {
            showToast(unit === 'm' ? 'Type a height like 2.7 or 270 cm.' : 'Type a height like 9 or 8\' 6".', 'error');
            return;
        }
        addToHistory();
        ceiling = typed ? ceilingHeight(typed) * scale : null;
        redrawAll(); // the same on the plan, but not in 3D
        const now = ceilingFt(), top = (o, under) => { const { height, sill } = openingHeights(inFeet(o), under); return height + sill; };
        const low = [...walls.flatMap(w => w.openings), ...freeformOpenings].filter(o => top(o, Infinity) > now + 0.001).length;
        const said = [
            typed && Math.abs(typed - now) > 0.001 && `A ceiling can be ${formatLength(least, unit)} to ${formatLength(most, unit)} high, so it was set to ${formatLength(now, unit)}.`,
            low && `${low} ${low === 1 ? 'door or window is' : 'doors and windows are'} too high for this ceiling, so ${low === 1 ? 'it stops' : 'they stop'} at it.`,
        ].filter(Boolean).join(' ');
        if (said) showToast(said, 'info');
    }

    /** Draw the background grid in the chosen unit: a line per snap step, per foot or meter, and per five of those. */
    function updateGridPattern() {
        const step = gridStepFeet(unit) * scale;
        const one = toFeet(1, unit) * scale;
        for (const [id, size, inner] of [['grid-small', step], ['grid-medium', one, 'rect'], ['grid-large', one * 5, 'rect']]) {
            const pattern = document.getElementById(id);
            if (!pattern) continue;
            pattern.setAttribute('width', size);
            pattern.setAttribute('height', size);
            pattern.querySelector('path').setAttribute('d', `M ${size} 0 L 0 0 0 ${size}`);
            const rect = inner && pattern.querySelector(inner);
            if (rect) { rect.setAttribute('width', size); rect.setAttribute('height', size); }
        }
    }
    
    function handleMouseDown(e) {
        // Take a size being typed before this press can change what's selected
        if (document.activeElement?.closest?.('#properties-panel, #door-bar')) document.activeElement.blur();

        // Check for panning (Space, Cmd/Ctrl + drag)
        if (spacePanHeld || e.metaKey || e.ctrlKey) {
            isPanning = true;
            panStart = { x: e.clientX, y: e.clientY };
            svg.style.cursor = 'grabbing';
            e.preventDefault();
            return;
        }
        
        if (!e.button && !e.shiftKey && holdMarker(e)) {
            e.preventDefault?.();
            return;
        }
        if (suggesting) {
            if (!e.button) pressSuggestions(e);
            e.preventDefault?.();
            return;
        }
        if (flattening) {
            if (!e.button) pressFrame(e);
            e.preventDefault?.();
            return;
        }
        if (measuring) {
            if (e.button) return;
            e.preventDefault?.();
            pressMeasure(e);
            return;
        }

        const pos = getMousePos(e, currentTool === 'select');
        pressedAt = pos;
        let target = e.target;
        // A press off the moved walls lets go of them. That redraws the plan, so look again at what was pressed.
        if (movedWalls.size && !e.shiftKey && !target.closest('.scale-handle-group, #selection-actions')) {
            settleWalls();
            target = document.elementFromPoint(e.clientX, e.clientY) || target;
        }
        
        if (currentTool === 'select') {
            // Check if clicking on a scale handle
            if (target.classList.contains('scale-handle')) {
                const corner = target.dataset.scaleCorner;
                isScaling = true;
                scaleHandle = corner;
                scaleBBoxStart = getSelectionBBox();
                scaleGrab = {
                    x: pos.x - scaleBBoxStart.x - (corner.includes('e') ? scaleBBoxStart.width : 0),
                    y: pos.y - scaleBBoxStart.y - (corner.includes('s') ? scaleBBoxStart.height : 0),
                };
                scaleStartPositions = snapshotPositions();
                beginGesture();
                svg.style.cursor = target.style.cursor;
                e.preventDefault();
                return;
            }
            
            // A wall's dot, that sets how it bends
            if (target.closest('.bend-handle')) {
                const wall = selectedElements[0].element, middle = bendMiddle(wall);
                beginGesture();
                isDragging = true;
                dragTarget = { type: 'bend', element: wall, grab: { x: pos.x - middle.x, y: pos.y - middle.y }, along: bendOf(wall).along, off: bendDotOff(wall) };
                e.preventDefault?.();
                return;
            }

            // Check if clicking on the selection bounding box (drag to move)
            if (target.classList.contains('scale-bbox')) {
                beginGesture(); // Save pre-drag state so undo restores positions (not post-drag)
                isDragging = true;
                dragTarget = { type: 'selection-bbox', element: null };
                dragOffset = { x: pos.x, y: pos.y };
                if (selectedElements.some(s => s.type === 'wall')) {
                    wallDragSnapshot = snapshotWallDragCorners(pos);
                }
                svg.style.cursor = 'move';
                e.preventDefault();
                return;
            }
            
            // Check if clicking on selection (group) rotation handle
            if (target.closest('.selection-rotation-handle')) {
                const bbox = getSelectionBBox();
                if (bbox && selectedElements.length > 0) {
                    beginGesture(); // Pre-rotation state for undo
                    isRotatingSelection = true;
                    selectionRotationCenter = { x: bbox.x + bbox.width / 2, y: bbox.y + bbox.height / 2 };
                    selectionRotationStart = Math.atan2(pos.y - selectionRotationCenter.y, pos.x - selectionRotationCenter.x) * 180 / Math.PI;
                    svg.style.cursor = 'grab';
                    return;
                }
            }
            
            // Check if clicking on rotation handle
            if (target.closest('.rotation-handle')) {
                const handleEl = target.closest('.rotation-handle');
                const furnitureId = handleEl.dataset.furnitureId;
                const item = furniture.find(f => f.id === furnitureId);
                if (item) {
                    beginGesture(); // Pre-rotation state for undo
                    isRotating = true;
                    rotationTarget = item;
                    // Calculate initial angle from furniture center to mouse
                    const centerX = item.x + item.width / 2;
                    const centerY = item.y + item.height / 2;
                    rotationStart = Math.atan2(pos.y - centerY, pos.x - centerX) * 180 / Math.PI - item.rotation;
                    svg.style.cursor = 'grabbing';
                    return;
                }
            }
            
            // Check if clicking on a corner
            if (target.classList.contains('corner-node')) {
                const cornerId = target.dataset.cornerId;
                const corner = corners.find(c => c.id === cornerId);
                if (corner) {
                    beginGesture(); // Pre-drag / pre-gesture state for undo
                    isDragging = true;
                    dragTarget = { type: 'corner', element: corner };
                    return;
                }
            }
            
            // Check if clicking on furniture
            if (target.closest('.furniture-element')) {
                const furnitureEl = target.closest('.furniture-element');
                const furnitureId = furnitureEl.dataset.furnitureId;
                const item = furniture.find(f => f.id === furnitureId);
                if (item) {
                    if (e.shiftKey) {
                        addToSelection(item, 'furniture');
                    } else if (!isElementSelected(item, 'furniture')) {
                        selectElement(item, 'furniture');
                    }
                    beginGesture(); // Pre-drag state for undo
                    isDragging = true;
                    dragTarget = { type: 'furniture', element: item };
                    dragOffset = { x: pos.x - item.x, y: pos.y - item.y };
                    return;
                }
            }
            
            // Check if clicking on a label
            if (target.classList.contains('room-label')) {
                const labelId = target.dataset.labelId;
                const label = labels.find(l => l.id === labelId);
                if (label) {
                    if (e.shiftKey) {
                        addToSelection(label, 'label');
                    } else if (!isElementSelected(label, 'label')) {
                        selectElement(label, 'label');
                    }
                    beginGesture(); // Pre-drag state for undo
                    isDragging = true;
                    dragTarget = { type: 'label', element: label };
                    dragOffset = { x: pos.x - label.x, y: pos.y - label.y };
                    return;
                }
            }
            
            // Reference image (drawn under walls; only receives clicks where not covered)
            if (target.closest('.reference-image')) {
                const refEl = target.closest('.reference-image');
                const rid = refEl.dataset.refImageId;
                const refImg = referenceImages.find(r => r.id === rid);
                if (refImg) {
                    if (e.shiftKey) {
                        addToSelection(refImg, 'referenceImage');
                        return;
                    }
                    if (!isElementSelected(refImg, 'referenceImage')) {
                        selectElement(refImg, 'referenceImage');
                    }
                    const refOnly =
                        selectedElements.length > 0 && selectedElements.every(s => s.type === 'referenceImage');
                    beginGesture(); // Pre-drag state for undo
                    isDragging = true;
                    dragTarget = { type: 'referenceImage' };
                    if (refOnly && selectedElements.length === 1) {
                        dragOffset = { x: pos.x - refImg.x, y: pos.y - refImg.y };
                    } else {
                        dragOffset = { x: pos.x, y: pos.y };
                    }
                    e.preventDefault();
                    return;
                }
            }
            
            // Check if clicking on an imported SVG element
            if (target.classList.contains('imported-svg-element')) {
                const importedId = target.dataset.importedId;
                const imported = importedElements.find(i => i.id === importedId);
                if (imported) {
                    if (e.shiftKey) {
                        addToSelection(imported, 'imported');
                    } else {
                        selectElement(imported, 'imported');
                    }
                    return;
                }
            }
            
            // Check if clicking inside a group
            const parentGroup = target.closest('.imported-svg-group');
            if (parentGroup) {
                let clickedElement = target;
                const validTags = ['path', 'line', 'rect', 'polyline', 'polygon', 'circle', 'ellipse'];
                if (validTags.includes(clickedElement.tagName.toLowerCase())) {
                    let existingId = clickedElement.dataset.importedId;
                    let imported;
                    
                    if (existingId) {
                        imported = importedElements.find(i => i.id === existingId);
                    }
                    
                    if (!imported) {
                        const newId = 'imported-' + Date.now() + '-' + Math.random().toString(36).substr(2, 9);
                        clickedElement.dataset.importedId = newId;
                        clickedElement.classList.add('imported-svg-element');
                        
                        imported = {
                            id: newId,
                            element: clickedElement,
                            type: clickedElement.tagName.toLowerCase()
                        };
                        importedElements.push(imported);
                    }
                    
                    if (e.shiftKey) {
                        addToSelection(imported, 'imported');
                    } else {
                        selectElement(imported, 'imported');
                    }
                    return;
                }
            }
            
            // Check if clicking on a door or window (opening)
            const openingEl = target.closest('.door-element, .window-element, .garage-element');
            if (openingEl) {
                const wallId = openingEl.dataset.wallId;
                const openingId = openingEl.dataset.openingId;
                let wall = wallId ? walls.find(w => w.id === wallId) : null;
                let opening = wall?.openings?.find(o => o.id === openingId);
                if (!opening && openingEl.classList.contains('freeform-opening')) {
                    opening = freeformOpenings.find(o => o.id === openingId);
                }
                if (opening) {
                    const payload = wall ? { wall, opening } : { opening, freeform: true };
                    if (e.shiftKey) {
                        addToSelection(payload, 'opening');
                        return;
                    }
                    if (!isElementSelected(payload, 'opening')) {
                        selectElement(payload, 'opening');
                    }
                    beginGesture(); // Pre-drag state for undo
                    isDragging = true;
                    dragTarget = { type: 'opening' };
                    dragOffset = { x: pos.x, y: pos.y };
                    return;
                }
            }
            
            // Check if clicking on a wall — but if click is near a corner, select/drag the corner instead
            const clickedWall = wallOf(target);
            if (clickedWall) {
                const nearbyCorner = findNearbyCorner(pos);
                if (nearbyCorner) {
                    deselectAll();
                    beginGesture(); // Pre-drag state for undo
                    isDragging = true;
                    dragTarget = { type: 'corner', element: nearbyCorner };
                    return;
                }
                if (e.shiftKey) {
                    addToSelection(clickedWall, 'wall');
                } else if (!isElementSelected(clickedWall, 'wall')) {
                    selectElement(clickedWall, 'wall');
                }
                beginGesture(); // Pre-drag state for undo
                isDragging = true;
                dragTarget = { type: 'wall', element: clickedWall };
                dragOffset = { x: pos.x, y: pos.y };
                wallDragSnapshot = snapshotWallDragCorners(pos);
                return;
            }
            
            // Clicked on empty space - start marquee selection
            deselectAll();
            isMarqueeSelecting = true;
            marqueeStart = pos;
            createMarqueeBox(pos);
            
        } else if (currentTool === 'wall') {
            const { point, corner } = wallToolPoint(getMousePos(e, true));
            const from = wallStart();
            pointerAt = { x: e.clientX, y: e.clientY };
            if (from && isTypingLength()) {
                // The click says which way, the field says how far. Focus stays there if it doesn't make sense.
                e.preventDefault?.();
                aimWall(from, point, e);
                placeTypedWall();
                return;
            }
            if (!from) {
                // First click: a new corner waits until the wall is drawn, so undo removes both.
                if (corner) drawingStartCorner = corner;
                else wallDrawPendingStart = { x: point.x, y: point.y };
            } else if (Math.hypot(point.x - from.x, point.y - from.y) >= 1) {
                placeWall(from, point, corner);
            }
            isDrawing = true;
            document.getElementById('selection-info').textContent = matchMedia('(pointer: fine)').matches ? 'Type an exact length' : '';
            currentSnapTarget = null;
            removeWallSnapIndicator();
            removeMagneticIndicator();
            
        } else if (currentTool === 'room' || currentTool === 'stairs') {
            const rawPos = getMousePos(e, true);
            isDrawing = true;
            drawingStartCorner = snapRectPoint(rawPos);

        } else if (currentTool === 'curve') {
            const rawPos = getMousePos(e, true);
            const pick = pickWallPoint(e.target, rawPos);
            if (!pick) return;

            if (!curvePendingFirstPick) {
                curvePendingFirstPick = pick;
                showCurvePickMarker(pick.point, 'curve-pick-1');
                return;
            }

            const wA = curvePendingFirstPick.wall;
            const wB = pick.wall;
            if (wA === wB) return;

            const shared = getSharedCorner(wA, wB);
            if (!shared) {
                // Not adjacent — cancel and restart from the new pick
                removeCurvePickMarkers();
                removePreview();
                curvePendingFirstPick = pick;
                showCurvePickMarker(pick.point, 'curve-pick-1');
                return;
            }

            applyFillet(wA, curvePendingFirstPick.point, wB, pick.point, shared);
            curvePendingFirstPick = null;
            removeCurvePickMarkers();
            removePreview();

        } else if (currentTool === 'door' || currentTool === 'window' || currentTool === 'garage') {
            if (e.button) return; // only the main button places
            const rawPos = getMousePos(e, true);
            const resolved = resolveWallOpeningEndpoint(rawPos);
            if (openingStartPoint) {
                createFreeformOpening(openingStartPoint, freeformEnd(rawPos, resolved), currentTool);
                openingStartPoint = null;
                removeOpeningPreview();
            } else if (resolved) {
                // On a wall: letting go places a standard one, or one as wide as the drag.
                openingPress = { wall: resolved.wall, projected: resolved.projected, x: e.clientX, y: e.clientY };
                previewOnWall(resolved);
            } else {
                openingStartPoint = snapFreeformOpeningPoint(rawPos);
                showOpeningStartMarker(openingStartPoint);
            }

        } else if (currentTool === 'label') {
            // Create label at click position
            askText({ title: 'Add a label', placeholder: 'Such as Pantry', action: 'Add' }).then(text => { if (text) createLabel(pos, text); });
        }
    }
    
    function handleMouseMove(e) {
        // Handle panning
        if (isPanning) {
            const dx = e.clientX - panStart.x;
            const dy = e.clientY - panStart.y;
            
            panOffset.x += dx;
            panOffset.y += dy;
            panStart = { x: e.clientX, y: e.clientY };
            
            applyTransform();
            return;
        }
        if (heldMarker) {
            dragMarker(e);
            return;
        }
        const overMarker = !!markerUnder(e);
        svg.classList.toggle('is-over-marker', overMarker);
        svg.classList.toggle('is-over-marked', !overMarker && !!markedUnder(e));

        if (suggesting) return;
        if (flattening) {
            moveFrame(e);
            return;
        }
        if (measuring) {
            moveMeasure(e);
            return;
        }
        
        const pos = getMousePos(e, currentTool === 'select');
        
        // Handle scaling
        if (isScaling && scaleHandle) {
            applyScale(scaleHandle, pos);
            return;
        }
        
        // Handle group selection rotation
        if (isRotatingSelection && selectionRotationCenter) {
            const currentAngle = Math.atan2(pos.y - selectionRotationCenter.y, pos.x - selectionRotationCenter.x) * 180 / Math.PI;
            let delta = currentAngle - selectionRotationStart;
            if (Math.abs(delta) > 180) delta -= 360 * Math.sign(delta);
            selectionRotationStart = currentAngle;
            rotateSelectionBy(delta, selectionRotationCenter, true);
            return;
        }
        
        // Handle rotation
        if (isRotating && rotationTarget) {
            const centerX = rotationTarget.x + rotationTarget.width / 2;
            const centerY = rotationTarget.y + rotationTarget.height / 2;
            let angle = Math.atan2(pos.y - centerY, pos.x - centerX) * 180 / Math.PI - rotationStart;
            
            // Normalize angle to 0-360
            angle = ((angle % 360) + 360) % 360;
            
            // Snap to wall angles and cardinal directions
            angle = snapToWallAngle(angle);
            
            rotateFurniture(rotationTarget, angle);
            return;
        }
        
        // Handle marquee selection
        if (isMarqueeSelecting && marqueeStart) {
            updateMarqueeBox(marqueeStart, pos);
            return;
        }
        
        // Handle dragging
        if (isDragging && dragTarget) {
            if (dragTarget.type === 'corner') {
                moveCorner(dragTarget.element, pos);
            } else if (dragTarget.type === 'bend') {
                dragBend(pos);
            } else if (dragTarget.type === 'furniture') {
                if (selectedElements.length > 1) {
                    dragGroup(pos, e.altKey);
                } else {
                    dragFurniture(dragTarget.element, pos.x - dragOffset.x, pos.y - dragOffset.y, e.altKey);
                }
            } else if (dragTarget.type === 'label') {
                if (selectedElements.length > 1) {
                    dragGroup(pos, e.altKey);
                } else {
                    moveLabel(dragTarget.element, pos.x - dragOffset.x, pos.y - dragOffset.y);
                }
            } else if (dragTarget.type === 'referenceImage') {
                const refOnly =
                    selectedElements.length > 0 && selectedElements.every(s => s.type === 'referenceImage');
                if (refOnly && selectedElements.length === 1) {
                    const ref = selectedElements[0].element;
                    ref.x = pos.x - dragOffset.x;
                    ref.y = pos.y - dragOffset.y;
                    const imgEl = imageLayer.querySelector(`[data-ref-image-id="${ref.id}"]`);
                    if (imgEl) {
                        imgEl.setAttribute('x', ref.x);
                        imgEl.setAttribute('y', ref.y);
                    }
                } else {
                    const dx = pos.x - dragOffset.x;
                    const dy = pos.y - dragOffset.y;
                    dragOffset = { x: pos.x, y: pos.y };
                    moveSelectedElements(dx, dy);
                }
                showScaleHandles();
            } else if (dragTarget.type === 'opening') {
                const dx = pos.x - dragOffset.x;
                const dy = pos.y - dragOffset.y;
                dragOffset = { x: pos.x, y: pos.y };
                const onlyOpenings =
                    selectedElements.length > 0 &&
                    selectedElements.every(s => s.type === 'opening');
                if (onlyOpenings) {
                    const [free, onWalls] = [true, false].map(is => selectedElements.map(s => s.element).filter(el => !!el.freeform === is));
                    for (const { opening } of free) slideFreeformOpeningByDelta(opening, dx, dy);
                    slideWallOpenings(onWalls, dx, dy);
                    redrawWalls();
                } else {
                    moveSelectedElements(dx, dy);
                }
                showScaleHandles();
            } else if (dragTarget.type === 'wall' || dragTarget.type === 'selection-bbox') {
                if (wallDragSnapshot && snapToGrid) {
                    const rawDx = pos.x - wallDragSnapshot.mouseStart.x;
                    const rawDy = pos.y - wallDragSnapshot.mouseStart.y;
                    const { adjDx, adjDy } = applyWallDragAlignmentSnap(wallDragSnapshot, rawDx, rawDy);
                    const stepDx = adjDx - wallDragSnapshot.lastDx;
                    const stepDy = adjDy - wallDragSnapshot.lastDy;
                    wallDragSnapshot.lastDx = adjDx;
                    wallDragSnapshot.lastDy = adjDy;
                    moveSelectedElements(stepDx, stepDy);
                    drawAlignmentGuides(pos);
                } else {
                    dragGroup(pos, e.altKey);
                    alignmentGuides = [];
                    removeAlignmentGuides();
                    return;
                }
                dragOffset = { x: pos.x, y: pos.y };
                showScaleHandles();
            }
            return;
        }
        
        // Wall tool: show the snap indicator BEFORE the first click too. Without
        // this, the cursor moves freely until the first commit, so users have no
        // visual cue that detected lines/corners are snap targets — they aim by
        // eye and click outside the snap radius. Running getMagneticSnapPos here
        // gives the first click the same magnetic feedback as subsequent clicks.
        if (currentTool === 'wall' && !isDrawing && !drawingStartCorner && !wallDrawPendingStart) {
            if (snapToGrid) {
                const rawPos = getMousePos(e, true);
                getMagneticSnapPos(rawPos);
                highlightSnapTarget(rawPos);
            } else {
                removeWallSnapIndicator();
                removeMagneticIndicator();
                cornersLayer.querySelectorAll('.snap-target').forEach(el => el.classList.remove('snap-target'));
            }
        }

        // Handle drawing preview
        if (isDrawing) {
            if (currentTool === 'wall' && (drawingStartCorner || wallDrawPendingStart)) {
                const rawPos = getMousePos(e, true);
                const wallPreviewStart = wallStart();
                const previewEnd = wallToolPoint(rawPos).point;
                pointerAt = { x: e.clientX, y: e.clientY };
                aimWall(wallPreviewStart, previewEnd, e);
                if (isTypingLength()) {
                    showTypedWall();
                } else {
                    highlightSnapTarget(rawPos);
                    drawWallPreview(wallPreviewStart, previewEnd);
                }
            } else if (currentTool === 'room' && drawingStartCorner) {
                const rawPos = getMousePos(e, true);
                const snappedEnd = snapRectPoint(rawPos, drawingStartCorner);
                drawRoomPreview(drawingStartCorner, snappedEnd);
            } else if (currentTool === 'stairs' && drawingStartCorner) {
                const rawPos = getMousePos(e, true);
                const snappedEnd = snapRectPoint(rawPos, drawingStartCorner);
                drawRoomPreview(drawingStartCorner, snappedEnd);
            }
        }

        if (currentTool === 'curve' && curvePendingFirstPick) {
            const rawPos = getMousePos(e, true);
            const hover = pickWallPoint(e.target, rawPos);
            if (hover && hover.wall !== curvePendingFirstPick.wall) {
                const shared = getSharedCorner(curvePendingFirstPick.wall, hover.wall);
                if (shared) {
                    drawCurvePreview(curvePendingFirstPick.point, shared, hover.point);
                    return;
                }
            }
            removePreview();
        }
        
        // Handle door/window placement preview (snapped endpoints match click behavior)
        if (currentTool === 'door' || currentTool === 'window' || currentTool === 'garage') {
            const rawPos = getMousePos(e, true);
            if (openingPress) {
                previewOnWall(openingPress, openingDragEnd(e));
            } else {
                const resolved = resolveWallOpeningEndpoint(rawPos);
                if (openingStartPoint) showFreeformOpeningPreview(openingStartPoint, freeformEnd(rawPos, resolved), currentTool);
                else if (resolved) previewOnWall(resolved);
                else clearOpeningHover();
            }
        }
    }
    
    function handleMouseUp(e) {
        finishMouseUp(e);
        commitGesture();
    }

    function finishMouseUp(e) {
        if (suggesting) {
            isPanning = false;
            releaseSuggestions(e);
            return;
        }
        // Stop panning
        if (isPanning) {
            isPanning = false;
            svg.style.cursor = '';
            return;
        }
        if (heldMarker) {
            letGoOfMarker(true);
            return;
        }
        
        if (flattening) {
            releaseFrame();
            return;
        }
        if (measuring) {
            if (e.type !== 'mouseleave') releaseMeasure(e);
            return;
        }

        // Stop group selection rotation (undo is recorded by commitGesture)
        if (isRotatingSelection) {
            isRotatingSelection = false;
            selectionRotationCenter = null;
            selectionRotationStart = 0;
            svg.style.cursor = '';
            showScaleHandles();
            return;
        }
        
        // Stop rotation (undo is recorded by commitGesture)
        if (isRotating) {
            isRotating = false;
            rotationTarget = null;
            svg.style.cursor = '';
            return;
        }
        
        // Stop scaling
        if (isScaling) {
            isScaling = false;
            scaleHandle = null;
            scaleBBoxStart = null;
            scaleStartPositions = null;
            svg.style.cursor = '';
            showScaleHandles();
            return;
        }
        
        // Complete marquee selection
        if (isMarqueeSelecting && marqueeStart) {
            const pos = getMousePos(e, true);
            finishMarqueeSelection(marqueeStart, pos);
            isMarqueeSelecting = false;
            marqueeStart = null;
            removeMarqueeBox();
            return;
        }
        
        if (openingPress) finishOpeningPress(e);
        // Off the plan there is nothing to preview
        if (e.type === 'mouseleave' && !openingStartPoint && ['door', 'window', 'garage'].includes(currentTool)) clearOpeningHover();

        if (currentTool === 'room' && isDrawing && drawingStartCorner) {
            const pos = getMousePos(e, true);
            const finalEnd = snapRectPoint(pos, drawingStartCorner);
            createRoomFromRect(drawingStartCorner, finalEnd);
        }

        if (currentTool === 'stairs' && isDrawing && drawingStartCorner) {
            const pos = getMousePos(e, true);
            const finalEnd = snapRectPoint(pos, drawingStartCorner);
            createStairFromRect(drawingStartCorner, finalEnd);
        }

        
        // A bent wall's dot goes back onto it
        if (isDragging && dragTarget?.type === 'bend') {
            isDragging = false;
            showScaleHandles();
        }

        // Finalize corner snap if we were dragging a corner (undo is recorded by commitGesture)
        if (dragTarget && dragTarget.type === 'corner') {
            finalizeCornerSnap(dragTarget.element);
        }
        
        if (isDragging && dragTarget && dragTarget.type === 'selection-bbox') {
            svg.style.cursor = '';
            showScaleHandles();
        }
        
        if (isDragging && dragTarget && dragTarget.type === 'opening') {
            showScaleHandles();
        }
        
        if (isDragging && dragTarget && dragTarget.type === 'referenceImage') {
            showScaleHandles();
        }
        
        if (wallDragSnapshot) {
            wallDragSnapshot = null;
            alignmentGuides = [];
            removeAlignmentGuides();
        }

        isDragging = false;
        dragTarget = null;
        endFurnitureDrag();

        // Clean up snap and angle indicators
        removeWallSnapIndicator();
        removeAngleIndicators();
        removeMagneticIndicator();
        currentSnapTarget = null;
        cornersLayer.querySelectorAll('.snap-target').forEach(el => el.classList.remove('snap-target'));
        
        if (currentTool === 'room' || currentTool === 'stairs') {
            isDrawing = false;
            drawingStartCorner = null;
            removePreview();
        }

    }
    
    function finalizeCornerSnap(corner) {
        // Check if this corner is at the same position as another corner (should merge)
        for (const otherCorner of corners) {
            if (otherCorner.id === corner.id) continue;
            const dist = Math.sqrt((otherCorner.x - corner.x) ** 2 + (otherCorner.y - corner.y) ** 2);
            if (dist < 1) { // Very close - they should be merged
                mergeCorners(corner, otherCorner);
                return;
            }
        }
        
        // Check if this corner is on a wall (should split and connect)
        for (const wall of walls) {
            // Skip walls connected to this corner
            if (wall.start === corner || wall.end === corner || wall.control) continue;
            
            // Check if corner is on this wall line
            const projection = projectPointOntoWallLine(wall, corner);
            if (projection) {
                const dist = Math.sqrt((projection.x - corner.x) ** 2 + (projection.y - corner.y) ** 2);
                if (dist < 1) { // Corner is on the wall
                    updatePlan(plan => { splitWall(plan, wall, corner, newId); mergeDuplicateWalls(plan); });
                    return;
                }
            }
        }
    }
    
    // ── Touch ──
    // One finger draws, places and drags, as the mouse does. Two fingers
    // pinch to zoom and drag to pan, which is how every map and drawing app
    // works on a phone. Without this the plan couldn't be zoomed or moved
    // by touch at all (the page can't zoom here: touch-action is none).

    /** The pinch in progress: where it started, and the zoom and pan then. */
    let pinch = null;

    function touchPair(touches) {
        const [a, b] = [touches[0], touches[1]];
        return {
            x: (a.clientX + b.clientX) / 2,
            y: (a.clientY + b.clientY) / 2,
            dist: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)),
        };
    }

    /**
     * A single finger waits this long before it counts as a press, so a pinch
     * whose fingers land a moment apart doesn't first draw a wall (the wall
     * tool chains from the last corner, so one stray press adds a segment).
     * Moving or lifting the finger starts it at once.
     */
    const TOUCH_PRESS_DELAY_MS = 120;
    let pendingPress = null;

    function startPendingPress() {
        if (!pendingPress) return;
        const press = pendingPress;
        pendingPress = null;
        clearTimeout(press.timer);
        if (currentTool === 'wall' && !measuring && !flattening && !suggesting && !isTypingLength()) {
            wallTouch = { event: press.event, aiming: !!wallStart() };
            if (wallTouch.aiming) { handleMouseMove(press.event); return; }
        }
        handleMouseDown(press.event);
    }

    /**
     * A finger drawing a wall: it ends where the finger lifts, so it can slide to the spot. `aiming` while it's
     * choosing the end of a wall that has its start. A long slide from somewhere else is a wall of its own.
     */
    let wallTouch = null;
    function slideWall(touch) {
        if (!wallTouch?.aiming) return;
        const { event } = wallTouch, from = wallStart(), rect = svg.getBoundingClientRect();
        if (!from || Math.hypot(touch.clientX - event.clientX, touch.clientY - event.clientY) < 40) return;
        const start = { x: from.x * zoom + panOffset.x + rect.left, y: from.y * zoom + panOffset.y + rect.top };
        wallTouch.aiming = false;
        if (Math.hypot(event.clientX - start.x, event.clientY - start.y) <= 30) return;
        cancelDrawing();
        handleMouseDown(event);
    }

    function handleTouchStart(e) {
        e.preventDefault();
        if (e.touches.length >= 2) {
            if (pendingPress) {
                // The first finger hadn't done anything yet: nothing to undo.
                clearTimeout(pendingPress.timer);
                pendingPress = null;
            } else if (!pinch && suggesting) {
                isPanning = false;
                suggesting.press = null;
            } else if (!pinch && flattening) {
                isPanning = false;
                releaseFrame();
            } else if (!pinch && measuring) {
                // Zooming in for a closer look: only what this finger was marking is dropped
                if (measuring.press && !measuring.press.second) measuring.from = null;
                measuring.press = null;
                measuring.at = measuring.to || measuring.from;
                if (measuring.from) drawMeasure();
                else document.getElementById('measure-line')?.remove();
            } else if (!pinch && wallTouch?.aiming) {
                wallTouch = null; // a closer look: the wall still starts where it did
            } else if (!pinch) {
                wallTouch = null;
                // It had: finish it where it is, and drop any half-drawn wall.
                const first = e.touches[0];
                openingPress = null; // two fingers move the plan; they don't place a door
                handleMouseUp({ clientX: first.clientX, clientY: first.clientY });
                cancelDrawing();
            }
            hideLoupe();
            const m = touchPair(e.touches);
            pinch = { ...m, zoom, pan: { ...panOffset } };
            return;
        }
        if (pinch) return;
        followTouch(e.target);
        const touch = e.touches[0];
        const event = { clientX: touch.clientX, clientY: touch.clientY, target: document.elementFromPoint(touch.clientX, touch.clientY) };
        pendingPress = { event, timer: setTimeout(startPendingPress, TOUCH_PRESS_DELAY_MS) };
    }
    
    /** A finger's events go to what it first touched, even once that's been redrawn and is off the page: hear them there too. */
    function followTouch(touched) {
        if (!touched || touched === svg) return;
        const off = new AbortController(), heard = (handler) => (e) => { if (!touched.isConnected) handler(e); };
        const end = (e) => { heard(handleTouchEnd)(e); if (!e.touches.length) off.abort(); };
        touched.addEventListener('touchmove', heard(handleTouchMove), { passive: false, signal: off.signal });
        touched.addEventListener('touchend', end, { signal: off.signal });
        touched.addEventListener('touchcancel', end, { signal: off.signal });
    }

    function handleTouchMove(e) {
        e.preventDefault();
        if (pinch) {
            if (e.touches.length < 2) return;
            const m = touchPair(e.touches);
            const rect = svg.getBoundingClientRect();
            const limits = getZoomLimits();
            // The plan point under the fingers when the pinch began stays under them.
            const startX = pinch.x - rect.left;
            const startY = pinch.y - rect.top;
            const planX = (startX - pinch.pan.x) / pinch.zoom;
            const planY = (startY - pinch.pan.y) / pinch.zoom;
            zoom = Math.max(limits.min, Math.min(limits.max, pinch.zoom * (m.dist / pinch.dist)));
            panOffset.x = (m.x - rect.left) - planX * zoom;
            panOffset.y = (m.y - rect.top) - planY * zoom;
            updateZoomLevelDisplay();
            applyTransform();
            return;
        }
        startPendingPress();
        const touch = e.touches[0];
        slideWall(touch);
        handleMouseMove({ clientX: touch.clientX, clientY: touch.clientY });
        if ((measuring && !measuring.to) || (currentTool === 'wall' && referenceImages.some(i => !isHidden(i)) && !flattening && !suggesting)) showLoupe(touch);
    }
    
    /** What's under the finger, enlarged beside it, while tracing or marking an image. */
    function showLoupe({ clientX, clientY }) {
        const loupe = document.getElementById('touch-loupe'), room = loupe.parentElement.getBoundingClientRect();
        const size = 112, by = 2.5, half = size / by / 2;
        const x = clientX - room.left, y = clientY - room.top;
        loupe.setAttribute('viewBox', `${x - half} ${y - half} ${half * 2} ${half * 2}`);
        document.getElementById('touch-loupe-mark').setAttribute('transform', `translate(${x} ${y})`);
        // Above the finger; beside it at the top of the plan
        const above = y - size - 36 >= 4;
        const left = above ? x - size / 2 : x > room.width / 2 ? x - size - 44 : x + 44;
        loupe.style.transform = `translate(${Math.max(4, Math.min(left, room.width - size - 4))}px, ${above ? y - size - 36 : 4}px)`;
        loupe.removeAttribute('hidden');
    }
    function hideLoupe() { document.getElementById('touch-loupe').setAttribute('hidden', ''); }

    function handleTouchEnd(e) {
        hideLoupe();
        if (pinch) {
            // Wait for every finger to lift, so the last one doesn't draw.
            if (e.touches.length === 0) pinch = null;
            return;
        }
        // A quick tap: press and release together.
        startPendingPress();
        const { clientX, clientY } = e.changedTouches[0]; // a touch event has no position of its own
        const drawn = wallTouch;
        wallTouch = null;
        if (drawn && (drawn.aiming || Math.hypot(clientX - drawn.event.clientX, clientY - drawn.event.clientY) >= 12)) {
            handleMouseDown({ clientX, clientY, target: document.elementFromPoint(clientX, clientY) || svg });
        }
        handleMouseUp({ clientX, clientY });
    }
    
    /**
     * Show the "drag or import a plan" hint only while the canvas is empty.
     * Watching the drawing layers (not the state arrays) catches every path that
     * adds or clears content: drawing, import, undo, load, clear.
     */
    function watchEmptyCanvas() {
        const hint = document.getElementById('layout-empty-hint');
        if (!hint) return;
        const layers = [imageLayer, wallsLayer, roomsLayer, furnitureLayer, labelsLayer, cornersLayer].filter(Boolean);
        const update = () => {
            hint.hidden = layers.some(layer => layer.childElementCount > 0);
        };
        const observer = new MutationObserver(update);
        layers.forEach(layer => observer.observe(layer, { childList: true }));
        update();
    }

    // Image drag and drop handling
    // Check if the drag event is from an external file (not internal furniture)
    function isExternalFileDrag(e) {
        // Check if dataTransfer contains files from outside the browser
        if (e.dataTransfer && e.dataTransfer.types) {
            const types = Array.from(e.dataTransfer.types);
            
            // 'furnitureType' is set for internal furniture drags
            if (types.includes('furnituretype')) {
                return false;
            }
            
            // 'Files' type indicates external file drag
            if (types.includes('Files')) {
                return true;
            }
        }
        return false;
    }
    
    function handleImageDragOver(e) {
        e.preventDefault(); // Required to allow drop
        
        // Only show overlay for external file drags, not internal furniture
        if (isExternalFileDrag(e)) {
            const canvasWrapper = document.getElementById('layout-canvas-wrapper');
            canvasWrapper.classList.add('drag-over');
        } else if (newPiece) {
            dragNewPiece(e);
        }
    }
    
    function handleImageDragLeave(e) {
        e.preventDefault();
        e.stopPropagation();
        const canvasWrapper = document.getElementById('layout-canvas-wrapper');
        canvasWrapper.classList.remove('drag-over');
        // This also comes when the pointer goes from one thing on the plan to another
        const plan = canvasWrapper.getBoundingClientRect();
        if (e.clientX <= plan.left || e.clientX >= plan.right || e.clientY <= plan.top || e.clientY >= plan.bottom) takeNewPieceOff();
    }
    
    function handleImageDrop(e) {
        e.preventDefault();
        e.stopPropagation();
        
        const canvasWrapper = document.getElementById('layout-canvas-wrapper');
        canvasWrapper.classList.remove('drag-over');
        
        // Check if this is a furniture drop
        const furnitureType = e.dataTransfer.getData('furnitureType');
        if (furnitureType) {
            if (window.__decoraitHasSubscription !== true) {
                if (typeof window.__decoraitShowSubscribeModal === 'function') window.__decoraitShowSubscribeModal();
                return;
            }
            const template = templateOf(furnitureType);
            if (!template) return;
            if (newPiece?.template !== template) carryNewPiece(template);
            dragNewPiece(e);
            const { x, y } = newPiece.made.box;
            letGoOfNewPiece();
            putFurniture(newFurniture(template, 'furniture-' + Date.now(), { x, y }).items);
            return;
        }
        
        // Check if this is an external file drop
        const files = e.dataTransfer.files;
        if (files.length === 0) {
            return;
        }
        
        const file = files[0];
        if (isLayoutFile(file)) {
            loadLayoutFromFile(file);
            return;
        }
        if (isPlanFile(file)) {
            importPlanFromFile(file);
            return;
        }
        if (isSVGFile(file)) {
            addImageAsReference(file);
            return;
        }
        if (!file.type.startsWith('image/')) {
            if (window.showAlertDialog) {
                window.showAlertDialog('Drop a floor plan (DXF, PDF, PNG, JPG, or SVG) or a DecorAIt layout file.');
            }
            return;
        }

        addImageAsReference(file);
    }

    function escapeHtml(str) {
        return String(str).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    // ── CAD / PDF import ─────────────────────────────────────────────────
    let planImportBusy = false;

    function isPlanFile(file) {
        return /\.(dxf|dwg|pdf)$/i.test(file?.name || '') || file?.type === 'application/pdf';
    }

    /**
     * Import a DXF or vector PDF: split it into layers, let the user review them (a vision
     * model labels them in the background), then rebuild walls/doors/windows/rooms and keep
     * the rest of the drawing exactly as drawn underneath. The whole import is one undo step.
     */
    async function importPlanFromFile(file) {
        if (planImportBusy) return;
        const hasContent = walls.length || furniture.length || labels.length || freeformOpenings.length || referenceImages.length;
        if (hasContent && window.showConfirmDialog) {
            const proceed = await window.showConfirmDialog(
                'Replace the current layout with the imported floor plan? You can undo this.',
                'Import floor plan',
                'Replace',
                'Cancel'
            );
            if (!proceed) return;
        }

        planImportBusy = true;
        const canvasWrapper = document.getElementById('layout-canvas-wrapper');
        canvasWrapper?.classList.add('plan-importing');
        let pipeline, analysis;
        try {
            pipeline = await import('./planImport/index.js');
            analysis = await pipeline.analyzePlanFile(file);
        } catch (err) {
            console.error('Floor plan import failed:', err);
            window.showAlertDialog?.(err?.message || 'Could not read this file.', 'Import failed');
            planImportBusy = false;
            canvasWrapper?.classList.remove('plan-importing');
            return;
        }
        canvasWrapper?.classList.remove('plan-importing');

        try {
            // AI review runs while the user looks at the layers
            const aiAbort = new AbortController();
            const token = typeof window.__decoraitGetAccessToken === 'function' ? window.__decoraitGetAccessToken() : null;
            const aiPromise = pipeline.classifyWithAI(analysis, { accessToken: token, signal: aiAbort.signal });
            aiPromise.catch((err) => console.warn('AI layer review unavailable:', err?.message || err));

            const { openPlanReview } = await import('./planImport/reviewModal.js');
            const decision = await openPlanReview(analysis, aiPromise);
            aiAbort.abort();
            if (!decision) return;

            const result = await pipeline.buildFromReview(analysis, { pxPerFoot: scale, convertFurniture: decision.convertFurniture });
            applyImportedPlan(result, analysis);
        } catch (err) {
            console.error('Floor plan import failed:', err);
            window.showAlertDialog?.(err?.message || 'Could not build the layout from this file.', 'Import failed');
        } finally {
            planImportBusy = false;
        }
    }

    function applyImportedPlan({ state, report, underlay }, analysis) {
        resetInteraction();
        addToHistory(); // the whole import is a single undo step
        const original = underlay ? [{
            id: 'ref-image-import-' + Date.now(),
            dataUrl: underlay.dataUrl,
            x: underlay.x,
            y: underlay.y,
            width: underlay.width,
            height: underlay.height,
            originalWidth: underlay.width,
            originalHeight: underlay.height,
            opacity: 1,
            name: `Original drawing (${analysis.fileName || 'import'})`
        }] : [];
        restoreFloor({
            corners: state.corners,
            walls: state.walls,
            furniture: state.furniture,
            labels: [],
            freeformOpenings: [],
            referenceImages: original,
            importedElementsHTML: [],
            roomNames: {}
        });
        if (floors.length < 2) plan = unsaved();
        showPlanStatus();

        // Room names: a name that sits inside an enclosed room names that room; the rest stay as labels
        const faces = findEnclosedRoomFaces();
        const looseLabels = [];
        for (const l of state.labels) {
            const face = faces.find(f => pointInPolygon(l.x, l.y, f.points));
            const key = face?.key;
            if (key && !roomNames[key]) roomNames[key] = l.text;
            else looseLabels.push(l);
        }
        labels = looseLabels;
        redrawAll();
        fitToContent();

        const named = Object.keys(roomNames).length;
        const parts = [
            `${report.walls} walls`,
            report.doors ? `${report.doors} doors` : null,
            report.windows ? `${report.windows} windows` : null,
            named ? `${named} named rooms` : null,
            report.furniture ? `${report.furniture} furniture` : null
        ].filter(Boolean);
        const size = report.widthFt ? ` · ${formatDimension(report.widthFt)} × ${formatDimension(report.heightFt)}` : '';
        const warnings = [...(analysis.warnings || []), ...(report.warnings || [])];
        const note = warnings.length ? ` ${[...new Set(warnings)].join(' ')}` : '';
        // Plain text now (the shared toast sets textContent), so no escaping.
        showFengShuiMessage(`Imported ${parts.join(', ')}${size}. The original drawing is kept underneath.${note}`);
    }

    /** Zoom and pan so everything on the canvas is in view, wall lengths and open doors as well, and at least `feet` of it across. */
    function fitToContent(feet = 1) {
        const wrapper = document.getElementById('layout-canvas-wrapper');
        const points = [
            ...walls.flatMap(wallPoints),
            ...freeformOpenings.flatMap(o => [o.start, o.end]),
            ...labels,
            ...[...furniture, ...referenceImages.filter(i => !isHidden(i))].flatMap(i => [i, { x: i.x + i.width, y: i.y + i.height }]),
        ];
        if (!wrapper || !points.length) { setInitialZoom(); return; }
        // Canvas not laid out yet (editor hidden or still opening): a zero size would make zoom 0
        if (!wrapper.clientWidth || !wrapper.clientHeight) {
            if (!fitToContent.retried) {
                fitToContent.retried = true;
                requestAnimationFrame(() => { fitToContent(feet); fitToContent.retried = false; });
            }
            return;
        }
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        const addPt = (x, y) => { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); };
        const toPlan = document.getElementById('floor-plan-group').getScreenCTM().inverse();
        const addDrawn = (el) => {
            const b = el.getBBox(), on = toPlan.multiply(el.getScreenCTM());
            for (const x of [b.x, b.x + b.width]) for (const y of [b.y, b.y + b.height]) {
                const p = new DOMPoint(x, y).matrixTransform(on);
                addPt(p.x, p.y);
            }
        };
        points.forEach(p => addPt(p.x, p.y));
        wallsLayer.querySelectorAll('.door-element').forEach(addDrawn);
        const bare = [minX, minY, maxX, maxY], limits = getZoomLimits();
        const tall = wrapper.clientHeight - Math.min(64, wrapper.clientHeight / 5); // clear of the controls over the bottom corners
        // Wall lengths keep their distance on screen, so where they are depends on the zoom: a few turns settle it
        for (let turn = 0; turn < 4; turn++) {
            if (turn) {
                if (!dimensionsLayer.childElementCount) break;
                [minX, minY, maxX, maxY] = bare;
                // Where they are on the plan at this zoom: the way to it has changed since
                const b = dimensionsLayer.getBBox();
                addPt(b.x, b.y);
                addPt(b.x + b.width, b.y + b.height);
            }
            const w = Math.max(maxX - minX, feet * scale), h = Math.max(maxY - minY, feet * scale);
            zoom = Math.max(limits.min, Math.min(limits.max, Math.min(wrapper.clientWidth / w, tall / h) * (turn ? 0.94 : 0.85)));
            panOffset = {
                x: wrapper.clientWidth / 2 - (minX + maxX) / 2 * zoom,
                y: tall / 2 - (minY + maxY) / 2 * zoom
            };
            applyTransform();
        }
        updateZoomLevelDisplay();
    }

    function addImageAsReference(file) {
        const reader = new FileReader();
        reader.onload = (e) => {
            const dataUrl = e.target.result;
            const img = new Image();
            img.onload = () => {
                const wrapper = document.getElementById('layout-canvas-wrapper');
                const canvasWidth = wrapper.clientWidth;
                const canvasHeight = wrapper.clientHeight;
                
                let width = img.width;
                let height = img.height;
                const maxWidth = canvasWidth * 0.9;
                const maxHeight = canvasHeight * 0.9;
                
                if (width > maxWidth) {
                    height = height * (maxWidth / width);
                    width = maxWidth;
                }
                if (height > maxHeight) {
                    width = width * (maxHeight / height);
                    height = maxHeight;
                }
                
                // At least 10 ft on the shorter side (layout units: scale px = 1 ft) so traced walls have room
                const minSpanFeet = 10;
                const minSpanPx = minSpanFeet * scale;
                const minDim = Math.min(width, height);
                if (minDim > 0 && minDim < minSpanPx) {
                    const up = minSpanPx / minDim;
                    width *= up;
                    height *= up;
                }
                
                // In the middle of what's on screen
                const blank = isBlank();
                const x = (canvasWidth / 2 - panOffset.x) / zoom - width / 2;
                const y = (canvasHeight / 2 - panOffset.y) / zoom - height / 2;
                
                const refImage = {
                    id: 'ref-image-' + Date.now(),
                    dataUrl: dataUrl,
                    x: x,
                    y: y,
                    width: width,
                    height: height,
                    originalWidth: img.width,
                    originalHeight: img.height,
                    opacity: 0.5
                };
                
                addToHistory();
                referenceImages.push(refImage);
                renderReferenceImage(refImage);
                
                // Alone, it fills the view; over a plan, the view only changes if the image wouldn't fit
                if (blank || width * zoom > canvasWidth || height * zoom > canvasHeight) fitToContent();
                
                showReferenceImageControls(refImage);
                // A drawing (SVG) is traced; a picture is turned into a plan
                if (isSVGFile(file)) offerToStraighten(refImage);
                else convertImage(refImage);
            };
            img.src = dataUrl;
        };
        reader.readAsDataURL(file);
    }
    
    /** An image that's there but not shown, as once its plan has been added. The phone apps go by the opacity too. */
    const isHidden = (refImage) => refImage.opacity === 0;

    /** Hide an image, or show it again as it was. What it's a step of is for the caller to say. */
    function setImageHidden(refImage, hidden) {
        if (hidden === isHidden(refImage)) return;
        if (hidden) refImage.shownOpacity = refImage.opacity;
        refImage.opacity = hidden ? 0 : refImage.shownOpacity || 0.5;
        if (!hidden) delete refImage.shownOpacity;
        if (hidden && isElementSelected(refImage, 'referenceImage')) deselectAll(); // or its handles would stay behind
        const old = imageLayer.querySelector(`[data-ref-image-id="${refImage.id}"]`);
        if (!old) return;
        renderReferenceImage(refImage);
        old.replaceWith(imageLayer.lastElementChild);
    }

    /** The same as a step of its own, from its panel or a message. */
    function showImage(id, shown = true) {
        const refImage = referenceImages.find(r => r.id === id); // undoing makes new ones
        if (!refImage || isHidden(refImage) !== shown) return;
        cancelDrawing();
        addToHistory();
        setImageHidden(refImage, !shown);
        markChanged();
        showReferenceImageControls(refImage);
    }

    function renderReferenceImage(refImage) {
        const image = document.createElementNS('http://www.w3.org/2000/svg', 'image');
        image.setAttribute('id', refImage.id);
        image.setAttribute('href', refImage.dataUrl);
        image.setAttribute('x', refImage.x);
        image.setAttribute('y', refImage.y);
        image.setAttribute('width', refImage.width);
        image.setAttribute('height', refImage.height);
        image.setAttribute('opacity', refImage.opacity);
        if (isHidden(refImage)) image.setAttribute('display', 'none'); // nor clicked, nor in an export
        image.classList.add('reference-image');
        if (currentTool === 'select') {
            image.classList.add('selectable');
        }
        image.dataset.refImageId = refImage.id;
        
        imageLayer.appendChild(image);
    }
    
    function showReferenceImageControls(refImage) {
        // Remove any existing controls
        document.querySelector('.ref-image-controls')?.remove();
        
        // Store initial dimensions for scaling reference
        if (!refImage.baseWidth) {
            refImage.baseWidth = refImage.width;
            refImage.baseHeight = refImage.height;
        }
        
        const controls = document.createElement('div');
        controls.className = 'ref-image-controls';
        controls.dataset.imageId = refImage.id;
        const removeIt = () => {
            deselectAll(); // or its handles would stay behind
            addToHistory();
            removeReferenceImage(refImage.id);
            controls.remove();
        };
        if (isHidden(refImage)) {
            controls.innerHTML = `
                <div class="ref-controls-content">
                    <h4>Reference Image</h4>
                    <p class="ref-hidden-note">The original image is hidden.</p>
                    <div class="control-row"><button type="button" id="ref-show-btn" class="secondary-btn">Show image</button></div>
                    <div class="control-row"><button type="button" id="ref-delete-btn" class="delete-btn">Remove Image</button></div>
                </div>`;
            document.querySelector('.layout-toolbar .tool-section--tools').after(controls);
            document.getElementById('ref-show-btn').addEventListener('click', () => { showImage(refImage.id); document.getElementById('ref-hide-btn')?.focus(); });
            document.getElementById('ref-delete-btn').addEventListener('click', removeIt);
            return;
        }
        const tipsDismissed = (() => {
            try { return (localStorage.getItem('decorait-ref-image-tips-dismissed') ?? (panelsAreAway() ? '1' : '0')) === '1'; }
            catch { return false; }
        })();

        controls.innerHTML = `
            <div class="ref-controls-content">
                <h4>Reference Image</h4>
                <div class="ref-image-tips${tipsDismissed ? ' is-collapsed' : ''}">
                    <div class="ref-image-tips-header">
                        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>
                        <span class="ref-image-tips-title">How to trace this image</span>
                        <button type="button" id="ref-image-tips-toggle" class="ref-image-tips-toggle" aria-label="${tipsDismissed ? 'Show tracing tips' : 'Hide tracing tips'}">
                            <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"></polyline></svg>
                        </button>
                    </div>
                    <ol class="ref-image-tips-list">
                        <li><strong>Straighten it.</strong> Click <em>Straighten</em>, or mark a wall it should go by. If the photo was taken at an angle, click <em>Flatten a photo</em> instead and check the dots.</li>
                        <li><strong>Set the scale.</strong> Click <em>Set scale</em> below, mark a length you know, such as a wall with its size written on it, and type how long it is.</li>
                        <li><strong>Find the walls.</strong> Click <em>Find walls</em>, check them with the doors, windows, room names and furniture, and add them all at once.</li>
                        <li><strong>Trace what’s missing.</strong> Click <em>Snap to image</em> below — it detects the dark lines in your image so the wall tool magnetically locks onto them.</li>
                        <li>Switch to the wall tool and click along the image's walls. Snapped corners and lines stay pixel-accurate to the underlying drawing.</li>
                    </ol>
                </div>
                <div class="control-row">
                    <label>Opacity:</label>
                    <input type="range" id="ref-opacity" min="0" max="100" value="${refImage.opacity * 100}">
                    <span id="ref-opacity-value">${Math.round(refImage.opacity * 100)}%</span>
                </div>
                <div class="control-row">
                    <button type="button" id="ref-hide-btn" class="secondary-btn">Hide image</button>
                </div>
                <div class="control-row">
                    <button type="button" id="ref-scale-btn" class="secondary-btn" aria-pressed="false">Set scale</button>
                </div>
                <small class="ref-scale-note" id="ref-scale-note" role="status"></small>
                <div class="control-row ref-turn-row">
                    <button type="button" id="ref-straighten-btn" class="secondary-btn">Straighten</button>
                    <button type="button" id="ref-turn-btn" class="secondary-btn" aria-label="Turn the image a quarter turn clockwise">Turn 90°</button>
                </div>
                <div class="control-row">
                    <button type="button" id="ref-level-btn" class="secondary-btn" aria-pressed="false">Straighten by a wall</button>
                </div>
                <div class="control-row">
                    <button type="button" id="ref-flatten-btn" class="secondary-btn" aria-pressed="false">Flatten a photo</button>
                </div>
                <div class="control-row resize-info">
                    <small>
                        <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"></polyline><polyline points="9 21 3 21 3 15"></polyline><line x1="21" y1="3" x2="14" y2="10"></line><line x1="3" y1="21" x2="10" y2="14"></line></svg>
                        Drag corners to resize • Zoom to see more area
                    </small>
                </div>
                <div class="control-row">
                    <button type="button" id="ref-walls-btn" class="secondary-btn" aria-pressed="false">Find walls</button>
                </div>
                <div class="control-row">
                    <button id="ref-trace-btn" class="secondary-btn" data-snap-enabled="${refImage.snapData?.enabled ? 'true' : 'false'}">
                        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12h4l3-9 4 18 3-9h4"></path></svg>
                        <span class="ref-trace-btn-label">${refImage.snapData?.enabled ? `Snap: on · ${refImage.snapData.corners.length} pts` : 'Snap to image'}</span>
                    </button>
                </div>
                <div class="control-row">
                    <button id="ref-center-btn" class="secondary-btn">
                        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="22" y1="12" x2="18" y2="12"></line><line x1="6" y1="12" x2="2" y2="12"></line><line x1="12" y1="6" x2="12" y2="2"></line><line x1="12" y1="22" x2="12" y2="18"></line></svg>
                        Center Image
                    </button>
                </div>
                <div class="control-row">
                    <button id="ref-delete-btn" class="delete-btn">
                        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
                        Remove Image
                    </button>
                </div>
            </div>
        `;
        
        // Under the tools, scrolling with them: tracing needs both
        document.querySelector('.layout-toolbar .tool-section--tools').after(controls);
        
        // Opacity slider
        document.getElementById('ref-opacity').addEventListener('input', (e) => {
            if (!gestureStart) beginGesture(); // the whole slide is one step
            const opacity = e.target.value / 100;
            refImage.opacity = opacity;
            document.getElementById('ref-opacity-value').textContent = e.target.value + '%';
            const imgEl = imageLayer.querySelector(`[data-ref-image-id="${refImage.id}"]`);
            if (imgEl) {
                imgEl.setAttribute('opacity', opacity);
            }
        });
        
        document.getElementById('ref-scale-btn').addEventListener('click', () => {
            const again = measuring && !measuring.level;
            if (measuring) cancelDrawing();
            if (!again) startMeasuring(refImage);
        });
        document.getElementById('ref-level-btn').addEventListener('click', () => {
            const again = measuring?.level;
            if (measuring) cancelDrawing();
            if (!again) startMeasuring(refImage, true);
        });
        document.getElementById('ref-flatten-btn').addEventListener('click', () => {
            if (flattening) cancelDrawing();
            else startFlattening(refImage);
        });
        document.getElementById('ref-walls-btn').addEventListener('click', () => {
            if (suggesting) cancelDrawing();
            else suggestWalls(refImage);
        });
        document.getElementById('ref-straighten-btn').addEventListener('click', () => straightenImage(refImage));
        document.getElementById('ref-turn-btn').addEventListener('click', () => turnImage(refImage, 90));
        showImageSize(refImage);

        document.getElementById('ref-opacity').addEventListener('change', commitGesture);

        // Center button
        document.getElementById('ref-center-btn').addEventListener('click', () => {
            centerReferenceImage(refImage);
        });

        document.getElementById('ref-trace-btn')?.addEventListener('click', async () => {
            await toggleReferenceImageSnap(refImage);
        });

        // Collapse/expand the tracing-tips card and persist the choice so
        // returning users aren't nagged by the same intro every time.
        document.getElementById('ref-image-tips-toggle')?.addEventListener('click', () => {
            const tips = controls.querySelector('.ref-image-tips');
            if (!tips) return;
            const willCollapse = !tips.classList.contains('is-collapsed');
            tips.classList.toggle('is-collapsed', willCollapse);
            const toggleBtn = document.getElementById('ref-image-tips-toggle');
            if (toggleBtn) {
                toggleBtn.setAttribute('aria-label', willCollapse ? 'Show tracing tips' : 'Hide tracing tips');
            }
            try { localStorage.setItem('decorait-ref-image-tips-dismissed', willCollapse ? '1' : '0'); }
            catch { /* ignore quota / private-mode failures */ }
        });
        
        // Delete button
        document.getElementById('ref-delete-btn').addEventListener('click', removeIt);
        document.getElementById('ref-hide-btn').addEventListener('click', () => { showImage(refImage.id, false); document.getElementById('ref-show-btn')?.focus(); });
    }
    
    // Ruler functions
    function initRulers() {
        const container = document.querySelector('.layout-canvas-container');
        if (!container || document.getElementById('ruler-top')) return;
        
        // Top horizontal ruler
        const hRuler = document.createElement('canvas');
        hRuler.id = 'ruler-top';
        hRuler.className = 'ruler ruler-top';
        container.appendChild(hRuler);
        
        // Left vertical ruler
        const vRuler = document.createElement('canvas');
        vRuler.id = 'ruler-left';
        vRuler.className = 'ruler ruler-left';
        container.appendChild(vRuler);
        
        // Corner square showing unit
        const corner = document.createElement('div');
        corner.className = 'ruler-corner';
        container.appendChild(corner);
        
        // Resize observer to keep rulers sized to the wrapper
        const wrapper = document.getElementById('layout-canvas-wrapper');
        if (wrapper) {
            const ro = new ResizeObserver(() => updateRulers());
            ro.observe(wrapper);
        }
        
        updateRulers();
    }
    
    function updateRulers() {
        const hCanvas = document.getElementById('ruler-top');
        const vCanvas = document.getElementById('ruler-left');
        if (!hCanvas || !vCanvas || !document.getElementById('show-rulers').checked) return;
        
        const wrapper = document.getElementById('layout-canvas-wrapper');
        if (!wrapper) return;
        const wrapperRect = wrapper.getBoundingClientRect();
        const containerRect = wrapper.parentElement.getBoundingClientRect();
        
        const offsetLeft = wrapperRect.left - containerRect.left;
        const offsetTop = wrapperRect.top - containerRect.top;
        
        const RULER_SIZE = 25;
        const dpr = window.devicePixelRatio || 1;
        const pxPerUnit = toFeet(1, unit) * scale * zoom;
        
        // Determine label interval so ticks don't overlap
        let interval = 1;
        if (pxPerUnit < 12) interval = 20;
        else if (pxPerUnit < 20) interval = 10;
        else if (pxPerUnit < 40) interval = 5;
        else if (pxPerUnit < 80) interval = 2;
        
        // The first mark in view, however far the plan is panned
        const firstMark = (pan) => Math.ceil(-pan / pxPerUnit / interval) * interval || 0;
        
        // --- Size and position canvases ---
        hCanvas.style.left = offsetLeft + 'px';
        hCanvas.style.top = (offsetTop - RULER_SIZE) + 'px';
        hCanvas.style.width = wrapperRect.width + 'px';
        hCanvas.style.height = RULER_SIZE + 'px';
        hCanvas.width = wrapperRect.width * dpr;
        hCanvas.height = RULER_SIZE * dpr;
        
        vCanvas.style.left = (offsetLeft - RULER_SIZE) + 'px';
        vCanvas.style.top = offsetTop + 'px';
        vCanvas.style.width = RULER_SIZE + 'px';
        vCanvas.style.height = wrapperRect.height + 'px';
        vCanvas.width = RULER_SIZE * dpr;
        vCanvas.height = wrapperRect.height * dpr;
        
        const corner = document.querySelector('.ruler-corner');
        if (corner) {
            corner.textContent = unit;
            corner.style.left = (offsetLeft - RULER_SIZE) + 'px';
            corner.style.top = (offsetTop - RULER_SIZE) + 'px';
        }
        
        // --- Horizontal ruler ---
        const hCtx = hCanvas.getContext('2d');
        hCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        hCtx.clearRect(0, 0, wrapperRect.width, RULER_SIZE);
        hCtx.fillStyle = canvas().rulerBg;
        hCtx.fillRect(0, 0, wrapperRect.width, RULER_SIZE);
        
        hCtx.strokeStyle = canvas().rulerLine;
        hCtx.lineWidth = 1;
        hCtx.beginPath();
        hCtx.moveTo(0, RULER_SIZE - 0.5);
        hCtx.lineTo(wrapperRect.width, RULER_SIZE - 0.5);
        hCtx.stroke();
        
        hCtx.fillStyle = canvas().rulerText;
        hCtx.font = '500 9px system-ui, -apple-system, sans-serif';
        hCtx.textAlign = 'left';
        
        for (let n = firstMark(panOffset.x); ; n += interval) {
            const x = panOffset.x + n * pxPerUnit;
            if (x > wrapperRect.width) break;
            
            hCtx.strokeStyle = canvas().inkFaint;
            hCtx.lineWidth = 1;
            hCtx.beginPath();
            hCtx.moveTo(x + 0.5, RULER_SIZE);
            hCtx.lineTo(x + 0.5, RULER_SIZE - 8);
            hCtx.stroke();
            
            hCtx.fillText(n, x + 3, RULER_SIZE - 11);
        }
        
        // --- Vertical ruler ---
        const vCtx = vCanvas.getContext('2d');
        vCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        vCtx.clearRect(0, 0, RULER_SIZE, wrapperRect.height);
        vCtx.fillStyle = canvas().rulerBg;
        vCtx.fillRect(0, 0, RULER_SIZE, wrapperRect.height);
        
        vCtx.strokeStyle = canvas().rulerLine;
        vCtx.lineWidth = 1;
        vCtx.beginPath();
        vCtx.moveTo(RULER_SIZE - 0.5, 0);
        vCtx.lineTo(RULER_SIZE - 0.5, wrapperRect.height);
        vCtx.stroke();
        
        vCtx.fillStyle = canvas().rulerText;
        vCtx.font = '500 9px system-ui, -apple-system, sans-serif';
        
        for (let n = firstMark(panOffset.y); ; n += interval) {
            const y = panOffset.y + n * pxPerUnit;
            if (y > wrapperRect.height) break;
            
            vCtx.strokeStyle = canvas().inkFaint;
            vCtx.lineWidth = 1;
            vCtx.beginPath();
            vCtx.moveTo(RULER_SIZE, y + 0.5);
            vCtx.lineTo(RULER_SIZE - 8, y + 0.5);
            vCtx.stroke();
            
            vCtx.save();
            vCtx.translate(RULER_SIZE - 11, y + 3);
            vCtx.rotate(-Math.PI / 2);
            vCtx.textAlign = 'left';
            vCtx.fillText(n, 0, 0);
            vCtx.restore();
        }
    }
    
    function renderGrid() {
        // The grid is already in the SVG via the pattern defined in HTML
        // This function just ensures rulers are initialized
        initRulers();
    }
    
    function removeGrid() {
        // Don't remove the SVG grid pattern, just the custom scale-grid if it exists
        document.getElementById('scale-grid')?.remove();
    }
    
    // ── Setting a traced image's scale from one known length ──────────────

    /** Under the button: what to do while marking, and how big the image is otherwise. */
    function showImageSize(refImage) {
        const note = document.getElementById('ref-scale-note');
        if (!note) return;
        note.textContent = measuring?.level
            ? 'Click both ends of a wall that should be level or upright.'
            : measuring ? 'Click both ends of a length you know, such as a wall with its size written on it.'
            : `The image is ${formatDimension(refImage.width / scale)} × ${formatDimension(refImage.height / scale)}.`;
    }

    /** Marking a line on an image: a length that's known, or with `level` a wall to straighten it by. */
    function startMeasuring(refImage, level = false) {
        cancelDrawing();
        deselectAll(); // its handles would take the clicks
        dismissImageOffer();
        measuring = { image: refImage, level };
        document.getElementById('layout-canvas-wrapper').classList.add('is-measuring');
        document.getElementById(level ? 'ref-level-btn' : 'ref-scale-btn')?.setAttribute('aria-pressed', 'true');
        document.getElementById('selection-info').textContent = level ? 'Mark a wall that should be level or upright' : 'Mark a length you know';
        document.getElementById('measure-bar-text').textContent = level ? 'Drag along a wall to level the image by' : 'Drag along a length you know';
        document.getElementById('measure-bar').hidden = false;
        showImageSize(refImage);
    }

    function stopMeasuring() {
        if (!measuring) return;
        const { image } = measuring;
        measuring = null;
        document.getElementById('image-scale').hidden = true;
        document.getElementById('measure-bar').hidden = true;
        document.getElementById('measure-line')?.remove();
        document.getElementById('layout-canvas-wrapper').classList.remove('is-measuring');
        for (const id of ['ref-scale-btn', 'ref-level-btn']) document.getElementById(id)?.setAttribute('aria-pressed', 'false');
        document.getElementById('selection-info').textContent = '';
        showImageSize(image);
    }

    /** A point on the image: on a line found in it when Snap to image is on, and level or upright from the first. */
    function measurePoint(e) {
        const pos = getMousePos(e, true);
        if (measuring.level) return pos; // snapping would hide how crooked it is
        const found = findNearbyDetectedSnap(pos);
        if (found) return { x: found.x, y: found.y };
        const from = measuring.from;
        if (from && !measuring.to && snapToGrid) {
            const dx = Math.abs(pos.x - from.x), dy = Math.abs(pos.y - from.y), near = axisSnapThreshold();
            if (dy <= near && dx > dy) return { x: pos.x, y: from.y };
            if (dx <= near && dy > dx) return { x: from.x, y: pos.y };
        }
        return pos;
    }

    /** Two clicks mark the length, or one drag. A click after both are marked starts over. */
    function pressMeasure(e) {
        if (measuring.to) {
            measuring.from = measuring.to = null;
            document.getElementById('image-scale').hidden = true;
        }
        if (measuring.from) {
            // It lands where it's let go, so a finger can slide to the spot
            measuring.press = { x: e.clientX, y: e.clientY, second: true };
            moveMeasure(e);
        } else {
            measuring.from = measuring.at = measurePoint(e);
            measuring.press = { x: e.clientX, y: e.clientY };
            drawMeasure();
        }
    }

    function moveMeasure(e) {
        if (!measuring.from || measuring.to) return;
        measuring.at = measurePoint(e);
        drawMeasure();
    }

    function releaseMeasure(e) {
        const press = measuring.press;
        measuring.press = null;
        if (press && (press.second || Math.hypot(e.clientX - press.x, e.clientY - press.y) >= 6)) endMeasure(e);
    }

    function endMeasure(e) {
        const to = measurePoint(e);
        if (Math.hypot(to.x - measuring.from.x, to.y - measuring.from.y) * zoom < 6) return; // the same spot twice
        if (measuring.level) {
            const { image, from } = measuring;
            stopMeasuring();
            const tilt = offLevel(Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI);
            if (Math.abs(tilt) < LEVEL_ENOUGH) showToast('That wall is already straight.', 'info');
            else turnImage(image, -tilt);
            return;
        }
        measuring.to = measuring.at = to;
        const input = document.getElementById('image-scale-input');
        input.value = '';
        input.placeholder = unit === 'm' ? '3.8' : '12\' 6"';
        scaleHint(walls.length ? 'Only the image is resized. Walls you’ve drawn stay as they are.' : '');
        document.getElementById('image-scale').hidden = false;
        drawMeasure();
        input.focus({ preventScroll: true });
    }

    function scaleHint(text, wrong = false) {
        const input = document.getElementById('image-scale-input');
        if (wrong) input.setAttribute('aria-invalid', 'true');
        else input.removeAttribute('aria-invalid');
        document.getElementById('image-scale-hint').textContent = text;
    }

    /** The marked line, the same thickness at any zoom, and the question beside its middle. */
    function drawMeasure() {
        if (!measuring?.from) return;
        const { from, at } = measuring;
        const length = Math.hypot(at.x - from.x, at.y - from.y) || 1, tick = 7 / zoom;
        const across = { x: -(at.y - from.y) / length * tick, y: (at.x - from.x) / length * tick };
        let line = document.getElementById('measure-line');
        if (!line) {
            line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            line.id = 'measure-line';
            line.classList.add('measure-line');
            document.getElementById('floor-plan-group').appendChild(line);
        }
        const end = (p) => `M ${p.x - across.x} ${p.y - across.y} L ${p.x + across.x} ${p.y + across.y}`;
        line.setAttribute('d', `M ${from.x} ${from.y} L ${at.x} ${at.y} ${end(from)} ${end(at)}`);
        line.setAttribute('stroke-width', 3 / zoom);

        const box = document.getElementById('image-scale');
        if (box.hidden) return;
        const room = box.parentElement;
        const within = (v, size, most) => Math.max(8, Math.min(v, most - size - 8));
        const x = within((from.x + at.x) / 2 * zoom + panOffset.x + 20, box.offsetWidth, room.clientWidth);
        // On a phone, at the top: the keyboard covers the rest
        const y = panelsAreAway() ? 8 : within((from.y + at.y) / 2 * zoom + panOffset.y + 20, box.offsetHeight, room.clientHeight);
        box.style.transform = `translate(${x}px, ${y}px)`;
    }

    function setImageScale() {
        const { image, from, to } = measuring;
        const feet = parseLength(document.getElementById('image-scale-input').value, unit);
        if (!feet) {
            scaleHint(`That isn’t a length. Try ${unit === 'm' ? '3.8 or 380cm' : '12.5 or 12\' 6"'}.`, true);
            drawMeasure();
            return;
        }
        const sized = scaleImageTo(image, from, to, feet * scale);
        const size = `${formatDimension(sized.width / scale)} × ${formatDimension(sized.height / scale)}`;
        if (Math.max(sized.width, sized.height) > 1000 * scale || Math.min(sized.width, sized.height) < scale) {
            scaleHint(`That would make the whole image ${size}. Check the length.`, true);
            drawMeasure();
            return;
        }
        addToHistory();
        Object.assign(image, sized);
        scaledByHand.add(image.id);
        stopMeasuring();
        placeImage(image);
        fitToContent();
        dismissImageOffer = showToast(`Scale set. The image is ${size}.`, 'success', thenFindWalls(image));
    }

    function initImageScale() {
        const form = document.getElementById('image-scale');
        form.addEventListener('submit', (e) => { e.preventDefault(); setImageScale(); });
        form.addEventListener('input', () => scaleHint(''));
        form.addEventListener('keydown', (e) => {
            // The plan's own shortcuts are for when nothing is being typed
            e.stopPropagation();
            if (e.key === 'Escape') { e.preventDefault(); cancelDrawing(); }
        });
        document.getElementById('image-scale-cancel').addEventListener('click', cancelDrawing);
        document.getElementById('measure-bar-cancel').addEventListener('click', cancelDrawing);
        document.getElementById('flatten-cancel').addEventListener('click', cancelDrawing);
        document.getElementById('flatten-apply').addEventListener('click', flattenImage);
        document.getElementById('walls-bar-cancel').addEventListener('click', cancelDrawing);
        document.getElementById('walls-bar-add').addEventListener('click', addSuggested);
        document.getElementById('walls-bar-resize').addEventListener('click', useDoorSize);
    }

    // ── Straightening ─────────────────────────────────────────────────────
    const LEVEL_ENOUGH = 0.1; // degrees: an inch in 50 feet

    const loadPicture = (src) => new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Could not load the image'));
        img.src = src;
    });

    /** How crooked an image is, clockwise in degrees, or null if it has no straight lines to tell by. */
    const tiltOf = async (refImage) => findTilt(await pixelsOf(refImage, 900));

    /** An image's pixels, its longer side `most` or less. */
    async function pixelsOf(refImage, most) {
        const img = await loadPicture(refImage.dataUrl);
        // As it's shown, in case it was stretched
        const by = Math.min(1, most / Math.max(img.naturalWidth || most, img.naturalHeight || most));
        const width = Math.max(1, Math.round((img.naturalWidth || most) * by)), height = Math.max(1, Math.round(width * refImage.height / refImage.width));
        const sheet = Object.assign(document.createElement('canvas'), { width, height });
        const ctx = sheet.getContext('2d', { willReadFrequently: true });
        ctx.fillStyle = 'white';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        return ctx.getImageData(0, 0, width, height);
    }

    /** The corners of the sheet or the plan in a photo, on the floor plan, or null. */
    async function cornersOf(refImage) {
        const pixels = await pixelsOf(refImage, 640), { x, y, width, height } = refImage;
        return findCorners(pixels)?.map(p => ({ x: x + p.x / pixels.width * width, y: y + p.y / pixels.height * height })) || null;
    }

    /** Whether sides that should be parallel close in on each other: the photo wasn't taken from straight above. */
    function isAngled(spots) {
        const way = (a, b) => Math.atan2(spots[b].y - spots[a].y, spots[b].x - spots[a].x) * 180 / Math.PI;
        const between = (a, b) => Math.abs(((a - b) % 360 + 540) % 360 - 180);
        return Math.max(between(way(0, 1), way(3, 2)), between(way(0, 3), way(1, 2))) > 3;
    }

    async function straightenImage(refImage) {
        const buttons = ['ref-straighten-btn', 'ref-turn-btn'].map(id => document.getElementById(id)).filter(Boolean);
        buttons.forEach(b => { b.disabled = true; });
        try {
            const tilt = await tiltOf(refImage);
            if (!referenceImages.includes(refImage)) return; // undone, or another floor, meanwhile
            if (tilt === null) showToast('No straight lines were found. Mark a wall that should be level or upright instead.', 'info', { actionLabel: 'Mark a wall', onAction: () => { if (referenceImages.includes(refImage)) startMeasuring(refImage, true); } });
            else if (Math.abs(tilt) < LEVEL_ENOUGH) showToast('This image is already straight.', 'info');
            else await turnImage(refImage, -tilt);
        } catch (err) {
            console.error('The image was not straightened:', err);
            showToast('The image couldn’t be straightened. Please try again.', 'error');
        } finally {
            buttons.forEach(b => { b.disabled = false; });
        }
    }

    /** A crooked image that was just added: say so. It's only turned if they want it. */
    const panelsAreAway = () => isPhoneLayout() || isShortTouchScreen();
    let dismissImageOffer = () => {}; // once something is being done about the image, the offer is in the way
    const thenSetScale = (refImage) => ({ actionLabel: 'Set scale', onAction: () => { if (referenceImages.includes(refImage)) startMeasuring(refImage); } });

    async function offerToStraighten(refImage) {
        try {
            const [tilt, spots] = await Promise.all([tiltOf(refImage), cornersOf(refImage)]);
            if (!referenceImages.includes(refImage) || measuring || flattening || suggesting) return;
            if (spots && isAngled(spots)) {
                dismissImageOffer = showToast('This photo was taken at an angle.', 'info', { actionLabel: 'Flatten', duration: 10000, onAction: () => { if (referenceImages.includes(refImage)) startFlattening(refImage); } });
                return;
            }
            if (tilt === null || Math.abs(tilt) < 0.3) {
                // On a phone the image's tools are behind a button
                if (panelsAreAway()) dismissImageOffer = showToast('Image added. Set its scale before you trace it.', 'success', { duration: 10000, ...thenSetScale(refImage) });
                return;
            }
            dismissImageOffer = showToast(`This image looks ${Math.abs(tilt).toFixed(1)}° crooked.`, 'info', { actionLabel: 'Straighten', duration: 10000, onAction: () => { if (referenceImages.includes(refImage)) turnImage(refImage, -tilt); } });
        } catch { /* it's only an offer */ }
    }

    /** Photos to turn into a plan once they've been flattened. */
    const toConvert = new WeakSet();

    /** Turn a picture that was just added into a plan: straight first, then what's found in it is shown to check. */
    async function convertImage(refImage) {
        const isFree = () => referenceImages.includes(refImage) && !measuring && !flattening && !suggesting;
        try {
            const [tilt, spots] = await Promise.all([tiltOf(refImage), cornersOf(refImage)]);
            if (!isFree()) return;
            if (spots && isAngled(spots)) {
                toConvert.add(refImage);
                dismissImageOffer = showToast('This photo was taken at an angle. Flatten it to turn it into a plan.', 'info', { actionLabel: 'Flatten', duration: 10000, onAction: () => { if (referenceImages.includes(refImage)) startFlattening(refImage); } });
                return;
            }
            if (tilt !== null && Math.abs(tilt) >= 0.3) await turnImage(refImage, -tilt);
        } catch (err) {
            console.error('The image was not checked for tilt:', err); // its walls may still be found
        }
        if (isFree()) await suggestWalls(refImage, true);
    }

    /** Put a redrawn picture in an image's place, `width` × `height` about the same middle, as one step to undo. */
    async function replacePicture(refImage, sheet, { width, height }) {
        const photo = /^data:image\/jpe?g/i.test(refImage.dataUrl);
        let dataUrl = sheet.toDataURL(photo ? 'image/jpeg' : 'image/png', 0.92);
        // A photo saved as PNG would come out several times the size
        if (!photo && dataUrl.length > 2e6) dataUrl = sheet.toDataURL('image/jpeg', 0.92);

        const snapping = refImage.snapData?.enabled, selected = isElementSelected(refImage, 'referenceImage');
        if (measuring || flattening || suggesting) cancelDrawing();
        addToHistory();
        const oldId = refImage.id, old = imageLayer.querySelector(`[data-ref-image-id="${oldId}"]`);
        Object.assign(refImage, {
            id: newId('ref-image'), // plans are compared by an image's id, not its data
            dataUrl,
            x: refImage.x + (refImage.width - width) / 2, y: refImage.y + (refImage.height - height) / 2,
            width, height, baseWidth: width, baseHeight: height, originalWidth: sheet.width, originalHeight: sheet.height,
        });
        delete refImage.snapData;
        if (scaledByHand.has(oldId)) scaledByHand.add(refImage.id);
        renderReferenceImage(refImage);
        old?.replaceWith(imageLayer.lastElementChild);
        if (selected) selectElement(refImage, 'referenceImage');
        else showReferenceImageControls(refImage);
        if (snapping) await toggleReferenceImageSnap(refImage);
    }

    /**
     * Turn an image clockwise about its middle, keeping its scale and all of what's on it.
     * The picture itself is redrawn, so tracing, snapping, exports and the phone apps all see it straight.
     */
    async function turnImage(refImage, degrees) {
        try {
            const img = await loadPicture(refImage.dataUrl);
            if (!referenceImages.includes(refImage)) return;
            const cos = Math.abs(Math.cos(degrees * Math.PI / 180)), sin = Math.abs(Math.sin(degrees * Math.PI / 180));
            const turned = { width: refImage.width * cos + refImage.height * sin, height: refImage.width * sin + refImage.height * cos };
            // As sharp as it was, within what a phone's browser can draw
            const across = img.naturalWidth || refImage.originalWidth || 1000, drawn = /^data:image\/svg/i.test(refImage.dataUrl);
            const sharp = Math.min((drawn ? Math.max(across, 2400) : across) / refImage.width, 4096 / Math.max(turned.width, turned.height));
            const sheet = Object.assign(document.createElement('canvas'), { width: Math.round(turned.width * sharp), height: Math.round(turned.height * sharp) });
            const ctx = sheet.getContext('2d');
            ctx.imageSmoothingQuality = 'high';
            ctx.fillStyle = 'white'; // the corners the turn uncovers
            ctx.fillRect(0, 0, sheet.width, sheet.height);
            ctx.translate(sheet.width / 2, sheet.height / 2);
            ctx.rotate(degrees * Math.PI / 180);
            ctx.drawImage(img, -refImage.width * sharp / 2, -refImage.height * sharp / 2, refImage.width * sharp, refImage.height * sharp);
            await replacePicture(refImage, sheet, turned);
            if (Math.abs(degrees) < 45) dismissImageOffer = showToast(`Straightened by ${Math.abs(degrees).toFixed(1)}°.${walls.length ? ' Walls you’ve drawn stay as they are.' : ''}`, 'success', panelsAreAway() ? { duration: 10000, ...thenSetScale(refImage) } : {});
        } catch (err) {
            console.error('The image was not turned:', err);
            showToast('The image couldn’t be turned. Please try again.', 'error');
        }
    }

    // ── A photo taken at an angle ─────────────────────────────────────────
    const CORNER_NAMES = ['Top left', 'Top right', 'Bottom right', 'Bottom left'];

    function startFlattening(refImage) {
        cancelDrawing();
        deselectAll();
        const { x, y, width, height } = refImage;
        const at = (u, v) => ({ x: x + width * u, y: y + height * v });
        dismissImageOffer();
        flattening = { image: refImage, corners: [at(0.15, 0.15), at(0.85, 0.15), at(0.85, 0.85), at(0.15, 0.85)], drag: null, touched: false, found: false };
        const mine = flattening;
        document.getElementById('layout-canvas-wrapper').classList.add('is-flattening');
        document.getElementById('flatten-bar').hidden = false;
        document.getElementById('ref-flatten-btn')?.setAttribute('aria-pressed', 'true');
        fitAboveBar(refImage, 'flatten-bar');
        drawFrame();
        cornersOf(refImage).then((spots) => {
            // Not once they've begun placing the dots themselves
            if (!spots || flattening !== mine || mine.touched) return;
            mine.corners = spots.map(p => onImage(refImage, p));
            mine.found = true;
            drawFrame();
        }).catch(() => { /* they place the dots */ });
    }

    /** All of an image in view, above the bar over the bottom of the plan. */
    function fitAboveBar({ x, y, width, height }, bar) {
        const { clientWidth } = document.getElementById('layout-canvas-wrapper');
        const high = document.getElementById(bar).offsetTop - 12;
        const left = x * zoom + panOffset.x, top = y * zoom + panOffset.y;
        if (left >= 0 && top >= 0 && left + width * zoom <= clientWidth && top + height * zoom <= high) return;
        const limits = getZoomLimits();
        zoom = Math.max(limits.min, Math.min(limits.max, Math.min(clientWidth / width, high / height) * 0.92));
        panOffset = { x: (clientWidth - width * zoom) / 2 - x * zoom, y: (high - height * zoom) / 2 - y * zoom };
        const level = document.getElementById('zoom-level');
        if (level) level.textContent = Math.round(zoom * 100) + '%';
        applyTransform();
    }

    function stopFlattening() {
        if (!flattening) return;
        flattening = null;
        hideLoupe();
        document.getElementById('flatten-frame')?.remove();
        document.getElementById('flatten-bar').hidden = true;
        document.getElementById('layout-canvas-wrapper').classList.remove('is-flattening');
        document.getElementById('ref-flatten-btn')?.setAttribute('aria-pressed', 'false');
    }

    /** The four corners and the lines between them, the same size at any zoom. */
    function drawFrame() {
        if (!flattening) return;
        const ns = 'http://www.w3.org/2000/svg', { corners: spots } = flattening;
        let frame = document.getElementById('flatten-frame');
        if (!frame) {
            frame = document.createElementNS(ns, 'g');
            frame.id = 'flatten-frame';
            frame.appendChild(document.createElementNS(ns, 'polygon'));
            CORNER_NAMES.forEach((name, i) => {
                const handle = frame.appendChild(document.createElementNS(ns, 'circle'));
                handle.setAttribute('tabindex', '0');
                handle.setAttribute('role', 'button');
                handle.setAttribute('aria-label', `${name} corner. Arrow keys move it.`);
                handle.addEventListener('keydown', (e) => {
                    const way = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
                    if (!way || !flattening) return;
                    e.preventDefault();
                    e.stopPropagation();
                    const by = (e.shiftKey ? 10 : 1) / zoom, p = flattening.corners[i];
                    moveFrameCorner(i, { x: p.x + way[0] * by, y: p.y + way[1] * by });
                });
            });
            document.getElementById('floor-plan-group').appendChild(frame);
        }
        const [outline, ...handles] = frame.children, good = canFlatten(spots);
        outline.setAttribute('points', spots.map(p => `${p.x},${p.y}`).join(' '));
        outline.setAttribute('stroke-width', 2 / zoom);
        frame.classList.toggle('is-wrong', !good);
        handles.forEach((h, i) => {
            h.setAttribute('cx', spots[i].x);
            h.setAttribute('cy', spots[i].y);
            h.setAttribute('r', 9 / zoom);
            h.setAttribute('stroke-width', 2.5 / zoom);
        });
        document.getElementById('flatten-apply').disabled = !good;
        document.getElementById('flatten-bar-text').textContent = !good ? 'That isn’t a rectangle' : flattening.found ? 'Check the dots, then flatten' : 'Put the dots on the plan’s corners';
    }

    const onImage = ({ x, y, width, height }, p) => ({ x: Math.max(x, Math.min(x + width, p.x)), y: Math.max(y, Math.min(y + height, p.y)) });

    /** A corner stays on its image. */
    function moveFrameCorner(i, to) {
        const { image, corners: spots } = flattening;
        flattening.touched = true;
        spots[i] = onImage(image, to);
        drawFrame();
    }

    /** The nearest corner within reach follows from wherever it's grabbed; anywhere else moves the view. */
    function pressFrame(e) {
        const pos = getMousePos(e, true), reach = 44 / zoom;
        const far = flattening.corners.map(p => Math.hypot(p.x - pos.x, p.y - pos.y)), i = far.indexOf(Math.min(...far));
        if (far[i] <= reach) {
            const p = flattening.corners[i];
            flattening.touched = true;
            flattening.drag = { i, dx: p.x - pos.x, dy: p.y - pos.y };
            showFrameLoupe();
        } else {
            isPanning = true;
            panStart = { x: e.clientX, y: e.clientY };
        }
    }

    function moveFrame(e) {
        if (!flattening.drag) return;
        const { i, dx, dy } = flattening.drag, pos = getMousePos(e, true);
        moveFrameCorner(i, { x: pos.x + dx, y: pos.y + dy });
        showFrameLoupe();
    }

    function showFrameLoupe() {
        const p = flattening.corners[flattening.drag.i], rect = svg.getBoundingClientRect();
        showLoupe({ clientX: p.x * zoom + panOffset.x + rect.left, clientY: p.y * zoom + panOffset.y + rect.top });
    }

    function releaseFrame() {
        flattening.drag = null;
        hideLoupe();
    }

    async function flattenImage() {
        if (!flattening || !canFlatten(flattening.corners)) return;
        const { image, corners: spots } = flattening, button = document.getElementById('flatten-apply');
        button.disabled = true;
        try {
            const img = await loadPicture(image.dataUrl);
            if (flattening?.image !== image || !referenceImages.includes(image)) return;
            // The photo as it's shown, no bigger than a phone's browser can work through
            const natural = img.naturalWidth || image.originalWidth || 1000;
            const sharp = Math.min(natural / image.width, 3000 / Math.max(image.width, image.height));
            const from = Object.assign(document.createElement('canvas'), { width: Math.round(image.width * sharp), height: Math.round(image.height * sharp) });
            const ctx = from.getContext('2d', { willReadFrequently: true });
            ctx.fillStyle = 'white';
            ctx.fillRect(0, 0, from.width, from.height);
            ctx.drawImage(img, 0, 0, from.width, from.height);
            const photo = ctx.getImageData(0, 0, from.width, from.height);
            const marks = spots.map(p => ({ x: (p.x - image.x) / image.width * from.width, y: (p.y - image.y) / image.height * from.height }));

            const ratio = trueRatio(marks, photo), around = roomAround(marks, photo);
            const long = (a, b) => Math.hypot(marks[a].x - marks[b].x, marks[a].y - marks[b].y);
            // As many pixels as its longest sides had
            const across = Math.max(long(0, 1), long(3, 2), Math.max(long(0, 3), long(1, 2)) * ratio);
            const whole = { width: across * (1 + around.left + around.right), height: across / ratio * (1 + around.top + around.bottom) };
            const by = Math.min(1, 3000 / Math.max(whole.width, whole.height));
            const sheet = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(whole.width * by)), height: Math.max(1, Math.round(whole.height * by)) });
            const flat = sheet.getContext('2d').createImageData(sheet.width, sheet.height);
            flattenPixels(photo, marks, flat, around);
            sheet.getContext('2d').putImageData(flat, 0, 0);

            // About as big on the plan as it was; how big it really is takes a known length
            const size = Math.min(image.width / whole.width, image.height / whole.height);
            await replacePicture(image, sheet, { width: whole.width * size, height: whole.height * size });
            if (toConvert.delete(image)) await suggestWalls(image, true);
            else dismissImageOffer = showToast('Photo flattened. Set its scale next, or again if you had.', 'success', { duration: 10000, ...thenSetScale(image) });
        } catch (err) {
            console.error('The photo was not flattened:', err);
            showToast('The photo couldn’t be flattened. Please try again.', 'error');
        } finally {
            button.disabled = false;
        }
    }

    // ── Walls from an image ───────────────────────────────────────────────
    const thenFindWalls = (refImage) => ({ actionLabel: 'Find walls', duration: 10000, onAction: () => { if (referenceImages.includes(refImage)) suggestWalls(refImage); } });

    /** Images whose scale was set by a length someone marked: nothing read in them overrides that. By id. */
    const scaledByHand = new Set();
    /** What was read in each image, by its id: asking again would cost as much again. */
    const imageDetails = new Map();

    /** The sizes, room names and furniture in an image, their places as shares of it (see lib/planReader.js). */
    function detailsOf(refImage) {
        if (!imageDetails.has(refImage.id)) {
            const { id } = refImage, reading = readDetails(refImage);
            imageDetails.set(id, reading);
            reading.catch(() => imageDetails.delete(id)); // so it can be tried again
        }
        return imageDetails.get(refImage.id);
    }

    async function readDetails(refImage) {
        const token = typeof window.__decoraitGetAccessToken === 'function' ? window.__decoraitGetAccessToken() : null;
        const pixels = await pixelsOf(refImage, longestSide(refImage.width, refImage.height));
        const sheet = Object.assign(document.createElement('canvas'), { width: pixels.width, height: pixels.height });
        sheet.getContext('2d').putImageData(pixels, 0, 0);
        const res = await fetch('/api/import-floor-plan', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
            body: JSON.stringify({ image: sheet.toDataURL('image/jpeg', 0.92) }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `The plan could not be read (${res.status})`);
        return { dimensions: data.dimensions || [], rooms: data.rooms || [], furniture: data.furniture || [] };
    }

    /** Add what's read in the image to what's being checked, once it's there, and size the plan by the lengths written in it. */
    async function suggestDetails(mine) {
        mine.reading = true;
        showSuggestions();
        try {
            const [details, fitting] = await Promise.all([detailsOf(mine.image), import('./planImport/furniture.js')]);
            if (suggesting !== mine) return;
            Object.assign(mine, { details, fitting, reading: false });
            const { image, raw, pixels } = mine;
            const feet = mine.fixed || scaledByHand.has(image.id) ? null : feetPerPixel(details, raw, pixels);
            const by = feet && feet * pixels.width * scale / image.width, longest = Math.max(image.width, image.height) * by / scale;
            if (by && longest > 5 && longest < 1000) resizeSuggested(by, 'written');
            else {
                placeDetails();
                drawSuggestions();
                takeDoorSize(mine);
            }
        } catch (err) {
            console.warn('The rest of the image was not read:', err?.message || err);
            if (suggesting !== mine) return;
            Object.assign(mine, { reading: false, unread: true });
            showSuggestions();
            takeDoorSize(mine);
        }
    }

    /** With no size to go by, an image that was just added gets the one its doors suggest, rather than one that's far off. */
    function takeDoorSize({ resize, sized, image }) {
        if (resize && !sized && !scaledByHand.has(image.id)) useDoorSize();
    }

    /**
     * Where a piece drawn `wide` × `high` about `middle` goes, with its back to the nearest wall, or null if nothing of its
     * kind is like that, as when the image isn't to scale yet. Some are drawn up to twice the usual size, and stay so.
     */
    function spotFor(type, middle, wide, high, against) {
        const { placeFurniture: fit } = suggesting.fitting;
        const fitted = (by) => {
            const spot = fit(type, { minX: middle.x - wide * by / 2, minY: middle.y - high * by / 2, maxX: middle.x + wide * by / 2, maxY: middle.y + high * by / 2 }, against, scale);
            const box = spot && furnitureBox(spot);
            return spot && { spot, across: (box.right - box.left) / (wide * by), down: (box.bottom - box.top) / (high * by) };
        };
        for (const by of [1, 0.8, 0.65, 0.5]) {
            const like = fitted(by);
            if (!like || Math.min(like.across, like.down) < 0.95) continue; // cut down to size: it isn't that shape
            const [width, height] = [like.spot.width / by, like.spot.height / by];
            return { ...like.spot, width, height, x: middle.x - width / 2, y: middle.y - height / 2 };
        }
        // A bed's box may have its nightstands in it
        const bed = type.endsWith('-bed') && fitted(1);
        return bed && Math.min(bed.across, bed.down) > 0.4 ? bed.spot : null;
    }

    /** Put the room names and furniture that were read on the floor plan, where the image is now. What's been left out stays out. */
    function placeDetails() {
        const { image, details, fitting, walls: found, names: oldNames = [], pieces: oldPieces = [] } = suggesting;
        if (!details) return;
        const at = (x, y) => ({ x: image.x + x * image.width, y: image.y + y * image.height });
        const kept = (old, index) => old.find(o => o.index === index)?.keep ?? true;
        const named = findEnclosedRoomFaces().filter(f => roomNames[f.key]);
        suggesting.names = details.rooms.map(({ name, x, y }, index) => ({ name, index, ...at(x, y), keep: kept(oldNames, index) }))
            .filter(n => n.name && !named.some(f => pointInPolygon(n.x, n.y, f.points)) && !labels.some(l => l.text === n.name && Math.hypot(l.x - n.x, l.y - n.y) < 2 * scale));
        const against = [
            ...found.map(w => ({ x1: w.start.x, y1: w.start.y, x2: w.end.x, y2: w.end.y, t: w.thickness || wallThickness })),
            ...walls.filter(w => !w.control).map(w => ({ x1: w.start.x, y1: w.start.y, x2: w.end.x, y2: w.end.y, t: w.thickness || wallThickness })),
        ];
        suggesting.pieces = details.furniture.map((f, index) => {
            const from = at(f.left, f.top), to = at(f.right, f.bottom), middle = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
            const spot = spotFor(f.type, middle, to.x - from.x, to.y - from.y, against);
            const taken = furniture.some(p => p.typeId === f.type && Math.hypot(p.x + p.width / 2 - middle.x, p.y + p.height / 2 - middle.y) < scale);
            return spot && !taken ? { item: { typeId: f.type, name: templateOf(f.type)?.name || fitting.furnitureName(f.type), ...spot }, index, keep: kept(oldPieces, index) } : null;
        }).filter(Boolean);
    }

    /** Find the walls in an image and show them over it with what else is read in it, to check before they're added. `resize` takes the size its doors suggest, if none is written in it. */
    async function suggestWalls(refImage, resize = false) {
        cancelDrawing();
        deselectAll();
        dismissImageOffer();
        const button = document.getElementById('ref-walls-btn');
        if (button) button.disabled = true;
        try {
            const pixels = await pixelsOf(refImage, 1200);
            if (!referenceImages.includes(refImage) || measuring || flattening || suggesting) return;
            const tilt = findTilt(pixels);
            if (tilt !== null && Math.abs(tilt) >= 0.4) {
                dismissImageOffer = showToast(`Walls can be found once the image is straight. It’s ${Math.abs(tilt).toFixed(1)}° off.`, 'info', { actionLabel: 'Straighten', duration: 10000, onAction: () => { if (referenceImages.includes(refImage)) turnImage(refImage, -tilt); } });
                return;
            }
            const raw = findWalls(pixels), found = placeFound(raw, pixels, refImage);
            const fresh = found.filter(w => !w.drawn || w.openings.length);
            if (!fresh.length) {
                showToast(found.length ? 'What’s in this image is drawn already.' : 'No walls could be made out in this image. You can trace them with the wall tool.', 'info');
                return;
            }
            // Walls traced from it already would no longer match an image that's resized
            suggesting = { image: refImage, walls: fresh, names: [], pieces: [], press: null, raw, pixels, fixed: found.some(w => w.drawn), sized: false, resize };
            document.getElementById('layout-canvas-wrapper').classList.add('is-suggesting');
            document.getElementById('walls-bar').hidden = false;
            document.querySelector('.walls-bar-how').textContent = matchMedia('(pointer: coarse)').matches ? 'Tap any that’s wrong' : 'Click any that’s wrong';
            document.getElementById('ref-walls-btn')?.setAttribute('aria-pressed', 'true');
            drawSuggestions();
            suggestDetails(suggesting);
            fitAboveBar(refImage, 'walls-bar');
        } catch (err) {
            console.error('Walls were not found:', err);
            showToast('The image couldn’t be read. Please try again.', 'error');
        } finally {
            const now = document.getElementById('ref-walls-btn');
            if (now) now.disabled = false;
        }
    }

    /** What findWalls found in an image's pixels, on the floor plan where the image is now. */
    function placeFound(raw, pixels, refImage, sized = false) {
        const by = refImage.width / pixels.width, down = refImage.height / pixels.height;
        // Until the image is to scale, inches mean nothing: walls are as thick as they're drawn in it
        const toScale = scaledByHand.has(refImage.id) || walls.length > 0 || sized;
        const thick = (drawn) => {
            const inches = drawn * (by + down) / 2 / scale * 12;
            return (toScale ? Math.max(3, Math.min(14, Math.round(inches * 2) / 2)) : inches) / 12 * scale;
        };
        const found = raw.map((w) => ({
            start: { x: refImage.x + w.x1 * by, y: refImage.y + w.y1 * down }, end: { x: refImage.x + w.x2 * by, y: refImage.y + w.y2 * down },
            thickness: thick(w.thickness || w.line), // to half an inch, and no thinner or thicker than walls are
            keep: true,
            openings: w.openings.map(({ type, a, b, hinge, side, double, leaf }) => {
                const level = w.y1 === w.y2, at = (along) => ({ x: refImage.x + (level ? along : w.x1) * by, y: refImage.y + (level ? w.y1 : along) * down });
                return { type, start: at(a), end: at(b), hinge, opens: level ? { x: 0, y: side } : { x: side, y: 0 }, double, leaf: leaf && leaf * (level ? by : down), keep: true };
            }),
        }));
        // On walls that are drawn, only the doors and windows they don't have yet
        for (const wall of found) {
            wall.drawn = isDrawnAlready(wall);
            if (wall.drawn) wall.openings = wall.openings.filter(o => { const on = wallUnder(o); return on && roomFor(o, on); });
        }
        return found;
    }

    /** How much bigger the image should be, going by the doors found in it, or null. */
    const sizeByDoors = () => (suggesting.fixed || suggesting.sized ? null : scaleByDoors(keptOpenings().map(o => o.leaf / scale)));

    /** Take the size its doors suggest, with what's been left out still left out. Once that's done, the same button is for an exact length. */
    function useDoorSize() {
        if (!suggesting) return;
        if (suggesting.sized) { startMeasuring(suggesting.image); return; }
        const by = sizeByDoors();
        if (by) resizeSuggested(by, 'doors');
    }

    /** Make the image `by` times as big, and what was found with it. `sized` is what that goes by: 'doors', or lengths 'written' in it. */
    function resizeSuggested(by, sized) {
        const { image, raw, pixels, walls: before } = suggesting, middle = { x: image.x + image.width / 2, y: image.y + image.height / 2 };
        // As good as right already: nothing to undo
        if (Math.abs(by - 1) > 0.002) {
            addToHistory();
            Object.assign(image, scaleImageTo(image, middle, { x: middle.x + 1, y: middle.y }, by));
            placeImage(image);
        }
        const now = placeFound(raw, pixels, image, true);
        now.forEach((wall, i) => { wall.keep = before[i].keep; wall.openings.forEach((o, j) => { o.keep = before[i].openings[j].keep; }); });
        Object.assign(suggesting, { walls: now, sized });
        placeDetails();
        fitToContent();
        drawSuggestions();
        fitAboveBar(image, 'walls-bar');
        showImageSize(image);
        markChanged();
    }

    function stopSuggesting() {
        if (!suggesting) return;
        suggesting = null;
        document.getElementById('wall-suggestions')?.remove();
        document.getElementById('walls-bar').hidden = true;
        document.getElementById('layout-canvas-wrapper').classList.remove('is-suggesting');
        document.getElementById('ref-walls-btn')?.setAttribute('aria-pressed', 'false');
    }

    /** Whether most of a wall lies along ones on the plan. */
    function isDrawnAlready({ start, end }) {
        const spots = Array.from({ length: 11 }, (_, i) => ({ x: start.x + (end.x - start.x) * i / 10, y: start.y + (end.y - start.y) * i / 10 }));
        const level = Math.abs(end.x - start.x) > Math.abs(end.y - start.y);
        return spots.filter(p => walls.some((w) => {
            if (w.control || (Math.abs(w.end.x - w.start.x) > Math.abs(w.end.y - w.start.y)) !== level) return false;
            return awayFrom(p, w) < 0.5 * scale;
        })).length >= 9;
    }

    /** How far a spot is from the nearest place on a straight wall. */
    function awayFrom(p, { start, end }) {
        const dx = end.x - start.x, dy = end.y - start.y, t = Math.max(0, Math.min(1, ((p.x - start.x) * dx + (p.y - start.y) * dy) / (dx * dx + dy * dy || 1)));
        return Math.hypot(p.x - start.x - t * dx, p.y - start.y - t * dy);
    }

    /** The drawn wall a found door or window is on, if there is one. */
    function wallUnder({ start, end }) {
        const middle = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 }, level = Math.abs(end.x - start.x) > Math.abs(end.y - start.y);
        return walls.filter(w => !w.control && (Math.abs(w.end.x - w.start.x) > Math.abs(w.end.y - w.start.y)) === level && awayFrom(middle, w) < 0.5 * scale)
            .sort((p, q) => awayFrom(middle, p) - awayFrom(middle, q))[0];
    }

    /** Where a found door or window goes on a wall, { position, width }, or null if there's something there or no room. */
    function roomFor({ start, end }, wall) {
        const length = wallLengthOf(wall), along = (p) => ((p.x - wall.start.x) * (wall.end.x - wall.start.x) + (p.y - wall.start.y) * (wall.end.y - wall.start.y)) / length;
        const from = Math.max(0, Math.min(along(start), along(end))), to = Math.min(length, Math.max(along(start), along(end)));
        // Half of it has to fit. Any size will do: the image may not be to scale yet
        if (to - from < Math.hypot(end.x - start.x, end.y - start.y) / 2 || wall.openings.some(o => o.position * length + o.width / 2 > from + 1 && o.position * length - o.width / 2 < to - 1)) return null;
        return { position: (from + to) / 2 / length, width: to - from };
    }

    function drawSuggestions() {
        document.getElementById('wall-suggestions')?.remove();
        const ns = 'http://www.w3.org/2000/svg', layer = document.createElementNS(ns, 'g');
        layer.id = 'wall-suggestions';
        layer.setAttribute('role', 'group');
        layer.setAttribute('aria-label', 'What was found in the image');
        const add = (parent, tag, attributes) => {
            const el = parent.appendChild(document.createElementNS(ns, tag));
            for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, value);
            return el;
        };
        const choice = (item, el, name) => {
            const length = item.end && Math.hypot(item.end.x - item.start.x, item.end.y - item.start.y) / scale;
            for (const [key, value] of [['tabindex', '0'], ['role', 'checkbox'], ['aria-label', length ? `${name}, ${formatDimension(length)}` : name]]) el.setAttribute(key, value);
            el.addEventListener('keydown', (e) => {
                if (e.key !== ' ' && e.key !== 'Enter') return;
                e.preventDefault();
                e.stopPropagation();
                toggleSuggestion(item);
            });
            item.el = el;
        };
        const ends = ({ start, end }) => ({ x1: start.x, y1: start.y, x2: end.x, y2: end.y });
        for (const wall of suggesting.walls) if (!wall.drawn) choice(wall, add(layer, 'line', { class: 'found-wall', ...ends(wall), 'stroke-width': wall.thickness || wallThickness }), 'Wall');
        // Over the walls: each covers its part of one
        for (const { thickness, openings } of suggesting.walls) for (const opening of openings) {
            const group = add(layer, 'g', { class: `found-${opening.type}` }), wide = thickness || wallThickness, { start, end, opens } = opening;
            add(group, 'line', { class: 'found-gap', ...ends(opening), 'stroke-width': wide + 2 });
            if (opening.type === 'door') {
                const [hinge, jamb] = opening.hinge === 'a' ? [start, end] : [end, start], reach = Math.hypot(end.x - start.x, end.y - start.y);
                const tip = { x: hinge.x + opens.x * reach, y: hinge.y + opens.y * reach };
                const turn = (jamb.x - hinge.x) * opens.y - (jamb.y - hinge.y) * opens.x > 0 ? 1 : 0;
                if (opening.double) {
                    const half = reach / 2, middle = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 }, open = (at) => `${at.x + opens.x * half} ${at.y + opens.y * half}`;
                    add(group, 'path', { d: `M ${hinge.x} ${hinge.y} L ${open(hinge)} A ${half} ${half} 0 0 ${1 - turn} ${middle.x} ${middle.y} A ${half} ${half} 0 0 ${1 - turn} ${open(jamb)} L ${jamb.x} ${jamb.y}` });
                } else add(group, 'path', { d: `M ${hinge.x} ${hinge.y} L ${tip.x} ${tip.y} A ${reach} ${reach} 0 0 ${1 - turn} ${jamb.x} ${jamb.y}` });
            } else {
                const nx = (end.y - start.y ? 1 : 0) * wide / 2, ny = (end.x - start.x ? 1 : 0) * wide / 2;
                add(group, 'path', { d: `M ${start.x - nx} ${start.y - ny} L ${end.x - nx} ${end.y - ny} L ${end.x + nx} ${end.y + ny} L ${start.x + nx} ${start.y + ny} Z${opening.type === 'window' ? ` M ${start.x} ${start.y} L ${end.x} ${end.y}` : ''}` });
            }
            choice(opening, group, opening.type === 'door' ? (opening.double ? 'Double door' : 'Door') : opening.type === 'window' ? 'Window' : 'Opening');
        }
        for (const piece of suggesting.pieces) {
            const { item } = piece, group = add(layer, 'g', { class: 'found-piece', transform: `translate(${item.x}, ${item.y}) rotate(${item.rotation}, ${item.width / 2}, ${item.height / 2})` });
            buildFurnitureBody(item).forEach(el => group.appendChild(el));
            add(group, 'path', { d: `M 0 0 H ${item.width} V ${item.height} H 0 Z` });
            choice(piece, group, item.name);
        }
        // About as big as names are in a picture, whatever its scale is so far
        const high = Math.max(suggesting.image.width, suggesting.image.height) * 0.017;
        for (const name of suggesting.names) {
            const group = add(layer, 'g', { class: 'found-name' }), text = add(group, 'text', { x: name.x, y: name.y, 'font-size': high });
            text.textContent = name.name;
            choice(name, group, `Room name ${name.name}`);
        }
        document.getElementById('floor-plan-group').appendChild(layer);
        // How long each name is shows once it's on the page
        for (const name of suggesting.names) {
            const { x, y, width, height } = name.el.firstChild.getBBox(), pad = high * 0.35;
            name.box = { x: x - pad, y: y - pad, width: width + 2 * pad, height: height + 2 * pad };
            const back = document.createElementNS(ns, 'path');
            back.setAttribute('d', `M ${name.box.x} ${name.box.y} h ${name.box.width} v ${name.box.height} h ${-name.box.width} Z`);
            name.el.prepend(back);
        }
        showSuggestions();
    }

    function toggleSuggestion(wall) {
        wall.keep = !wall.keep;
        showSuggestions();
    }

    const keptOpenings = () => suggesting.walls.filter(w => w.keep).flatMap(w => w.openings.filter(o => o.keep));

    /** "6 walls, 3 doors, 1 window, 1 opening, 2 room names, 4 pieces of furniture", leaving out what there's none of. */
    const countOf = (walls, openings, names = [], pieces = []) => [
        ['wall', walls.length], ...['door', 'window', 'opening'].map(type => [type, openings.filter(o => o.type === type).length]),
        ['room name', names.length], ['piece', pieces.length, ' of furniture'],
    ].filter(([, n]) => n).map(([name, n, more = '']) => `${n} ${name}${n === 1 ? '' : 's'}${more}`).join(', ');

    function showSuggestions() {
        for (const { el, keep, openings } of suggesting.walls) {
            el?.setAttribute('aria-checked', String(keep));
            for (const o of openings) {
                o.el.setAttribute('aria-checked', String(keep && o.keep));
                o.el.style.display = keep ? '' : 'none'; // no wall to be on
            }
        }
        for (const { el, keep } of [...suggesting.names, ...suggesting.pieces]) el.setAttribute('aria-checked', String(keep));
        const { reading, unread, sized } = suggesting, names = suggesting.names.filter(n => n.keep), pieces = suggesting.pieces.filter(p => p.keep);
        const kept = suggesting.walls.filter(w => w.keep && !w.drawn), openings = keptOpenings(), all = kept.length ? kept : openings;
        const feet = (axis) => { const at = all.flatMap(w => [w.start[axis], w.end[axis]]); return (Math.max(...at) - Math.min(...at)) / scale; }, across = (axis) => formatDimension(feet(axis));
        const by = kept.length && !reading ? sizeByDoors() : null, whole = unit === 'm' ? toFeet(1, 'm') : 1, about = (axis) => formatDimension(Math.round(feet(axis) * by / whole) * whole);
        document.getElementById('walls-bar').classList.toggle('has-guess', !!by);
        document.getElementById('walls-bar-scale').hidden = !by && !suggesting.sized;
        document.getElementById('walls-bar-guess').textContent = by ? `About ${about('x')} × ${about('y')}, by its doors` : sized === 'written' ? 'Sized by the lengths written in it' : 'Sized by its doors, so roughly';
        document.getElementById('walls-bar-resize').textContent = by ? 'Resize' : 'Set exactly';
        const note = document.getElementById('walls-bar-reading');
        note.hidden = !reading && !unread;
        note.textContent = reading ? 'Reading sizes, room names and furniture…' : unread ? 'Room names, furniture and written sizes couldn’t be read.' : '';
        document.getElementById('walls-bar-add').textContent = reading ? 'Add walls only' : 'Add';
        document.getElementById('walls-bar-count').textContent = countOf(kept, openings, names, pieces) || 'Nothing to add';
        document.getElementById('walls-bar-size').textContent = kept.length ? `${across('x')} × ${across('y')} · ` : '';
        document.getElementById('walls-bar-add').disabled = !all.length && !names.length && !pieces.length;
    }

    /** A click on a wall leaves it out or puts it back; a drag moves the view. */
    function pressSuggestions(e) {
        suggesting.press = { x: e.clientX, y: e.clientY };
        isPanning = true;
        panStart = { x: e.clientX, y: e.clientY };
    }

    function releaseSuggestions(e) {
        const { press } = suggesting;
        suggesting.press = null;
        if (!press || e.type === 'mouseleave' || Math.hypot(e.clientX - press.x, e.clientY - press.y) > 6) return;
        const pos = getMousePos(e, true);
        const within = (box) => pos.x >= box.x && pos.x <= box.x + box.width && pos.y >= box.y && pos.y <= box.y + box.height;
        const name = suggesting.names.find(n => within(n.box)); // on top of everything
        if (name) { toggleSuggestion(name); return; }
        const nearest = (items) => items.map(item => ({ item, away: awayFrom(pos, item) })).sort((p, q) => p.away - q.away)[0];
        const reach = (item) => Math.max((item.thickness || wallThickness) / 2, 16 / zoom);
        // A door or window is on top of its wall, and a door can be clicked in its swing too
        const inSwing = ({ type, start, end, opens, double }) => {
            if (type !== 'door') return false;
            const wide = Math.hypot(end.x - start.x, end.y - start.y), out = (pos.x - start.x) * opens.x + (pos.y - start.y) * opens.y;
            const along = ((pos.x - start.x) * (end.x - start.x) + (pos.y - start.y) * (end.y - start.y)) / wide;
            return out > 0 && out < (double ? wide / 2 : wide) && along > 0 && along < wide;
        };
        const shown = suggesting.walls.filter(w => w.keep).flatMap(w => w.openings);
        const opening = nearest(shown), wall = nearest(suggesting.walls.filter(w => !w.drawn));
        if (opening && opening.away <= reach(opening.item) && opening.away <= (wall?.away ?? Infinity) + 1) toggleSuggestion(opening.item);
        else if (wall && wall.away <= reach(wall.item)) toggleSuggestion(wall.item);
        else {
            // The smallest, where one's on another
            const piece = suggesting.pieces.filter(({ item }) => { const { left, right, top, bottom } = furnitureBox(item); return pos.x >= left && pos.x <= right && pos.y >= top && pos.y <= bottom; }).sort((p, q) => p.item.width * p.item.height - q.item.width * q.item.height)[0];
            const picked = piece || shown.find(inSwing);
            if (picked) toggleSuggestion(picked);
        }
    }

    function addSuggested() {
        if (!suggesting || !referenceImages.includes(suggesting.image)) return;
        const kept = suggesting.walls.filter(w => w.keep && !w.drawn), openings = keptOpenings();
        const names = suggesting.names.filter(n => n.keep), pieces = suggesting.pieces.filter(p => p.keep);
        if (!kept.length && !openings.length && !names.length && !pieces.length) return;
        const { image } = suggesting;
        stopSuggesting();
        addToHistory(); // one step, however many
        const made = kept.map(({ start, end, thickness }) => {
            const wall = createWall(createCorner(start, { skipHistory: true }), createCorner(end, { skipHistory: true }));
            if (thickness) wall.thickness = thickness;
            return wall;
        });
        addWalls(made);
        // Once the walls have joined, so each goes on the piece it's really on
        const placed = openings.filter((o) => {
            const wall = wallUnder(o), room = wall && roomFor(o, wall);
            if (!room) return false;
            const plain = o.type === 'opening', type = plain ? 'door' : o.type; // on the plan, a door with no door in it
            const opening = { id: newId(type), type, ...(plain ? { kind: 'open' } : {}), ...room };
            if (o.type === 'door') {
                const dx = wall.end.x - wall.start.x, dy = wall.end.y - wall.start.y;
                opening.swingRight = (o.hinge === 'b') === (dx + dy > 0); // `b` is the right or lower end, wherever the wall starts
                opening.swingInvert = o.opens.x * dy - o.opens.y * dx < 0;
                if (o.double) opening.double = true;
            }
            wall.openings.push(opening);
            return true;
        });
        // A name goes to the room it's in; a second one there, or one that's in none, is a label
        const rooms = names.length ? findEnclosedRoomFaces() : [];
        for (const { name, x, y } of names) {
            const room = rooms.find(f => pointInPolygon(x, y, f.points));
            if (room && !roomNames[room.key]) roomNames[room.key] = name;
            else labels.push({ id: newId('label'), x, y, text: name });
        }
        furniture.push(...pieces.map(({ item }) => ({ id: newId('furniture'), ...item })));
        setImageHidden(image, true); // it's all on the plan now, and its words would show through
        redrawAll();
        showReferenceImageControls(image);
        markChanged();
        showToast(`Added ${countOf(kept, placed, names, pieces)}.${placed.length || !kept.length ? '' : ' Next, click on them with the Door and Window tools.'} The image is hidden now.`, 'success', { duration: 10000, actionLabel: 'Show image', onAction: () => showImage(image.id) });
    }

    /** Put an image in the middle of what's on screen. */
    function centerReferenceImage(refImage) {
        const wrapper = document.getElementById('layout-canvas-wrapper');
        beginGesture();
        refImage.x = (wrapper.clientWidth / 2 - panOffset.x) / zoom - refImage.width / 2;
        refImage.y = (wrapper.clientHeight / 2 - panOffset.y) / zoom - refImage.height / 2;
        commitGesture();
        placeImage(refImage);
        if (document.querySelector('.scale-handle-group')) showScaleHandles();
    }

    /** Move and size an image's picture to match it. */
    function placeImage(refImage) {
        const el = imageLayer.querySelector(`[data-ref-image-id="${refImage.id}"]`);
        for (const name of ['x', 'y', 'width', 'height']) el?.setAttribute(name, refImage[name]);
    }
    
    function removeReferenceImage(id) {
        if (measuring?.image.id === id) stopMeasuring();
        if (flattening?.image.id === id) stopFlattening();
        if (suggesting?.image.id === id) stopSuggesting();
        referenceImages = referenceImages.filter(img => img.id !== id);
        
        const imgEl = imageLayer.querySelector(`[data-ref-image-id="${id}"]`);
        if (imgEl) {
            imgEl.remove();
        }
    }
    
    // ==========================================
    // REFERENCE IMAGE SNAP DETECTION
    //
    // Runs lightweight line/corner detection on a reference image so the wall
    // tool can magnetically snap to the dark lines (and their intersections) in
    // the underlying floor plan. Detection is orthogonal-only (horizontal +
    // vertical runs of dark pixels) — fast, deterministic, and reliable for
    // crisp architectural plans. Results live on `refImage.snapData` in image-
    // local pixel coordinates and are converted to canvas coords on demand.
    // ==========================================

    const SNAP_DETECT_MAX_SIDE = 1600;     // downsample huge images for speed
    const SNAP_DETECT_DARK_THRESHOLD = 110; // grayscale luminance < this = dark
    const SNAP_DETECT_MIN_RUN_PX = 20;      // ignore runs shorter than this
    const SNAP_DETECT_MERGE_GAP = 6;        // collinear runs within this gap merge
    const SNAP_DETECT_PARALLEL_TOL = 10;    // parallel lines within this distance merge to centerline

    async function toggleReferenceImageSnap(refImage) {
        const btn = document.getElementById('ref-trace-btn');
        const label = btn?.querySelector('.ref-trace-btn-label');
        if (!refImage.snapData) {
            // First activation: run detection. Show progress in the button label.
            if (label) label.textContent = 'Detecting lines…';
            if (btn) btn.disabled = true;
            try {
                refImage.snapData = await detectReferenceImageSnapPoints(refImage);
                refImage.snapData.enabled = true;
            } catch (err) {
                console.error('Snap detection failed:', err);
                if (window.showAlertDialog) {
                    window.showAlertDialog('Could not analyze this image for snap points.');
                }
                if (label) label.textContent = 'Snap to image lines';
                if (btn) {
                    btn.disabled = false;
                    btn.dataset.snapEnabled = 'false';
                }
                return;
            }
        } else {
            refImage.snapData.enabled = !refImage.snapData.enabled;
        }
        if (btn) {
            btn.disabled = false;
            btn.dataset.snapEnabled = refImage.snapData.enabled ? 'true' : 'false';
        }
        if (label) {
            label.textContent = refImage.snapData.enabled
                ? `Snap: on · ${refImage.snapData.corners.length} pts`
                : 'Snap to image';
        }
    }

    async function detectReferenceImageSnapPoints(refImage) {
        // Load the image at its natural size, downsample if huge, then scan.
        const img = await new Promise((resolve, reject) => {
            const i = new Image();
            i.onload = () => resolve(i);
            i.onerror = () => reject(new Error('Could not load reference image'));
            i.src = refImage.dataUrl;
        });
        const naturalW = img.naturalWidth || img.width;
        const naturalH = img.naturalHeight || img.height;
        if (!naturalW || !naturalH) throw new Error('Image has no dimensions');

        const downscale = Math.min(1, SNAP_DETECT_MAX_SIDE / Math.max(naturalW, naturalH));
        const sw = Math.max(1, Math.round(naturalW * downscale));
        const sh = Math.max(1, Math.round(naturalH * downscale));
        const sheet = document.createElement('canvas');
        sheet.width = sw;
        sheet.height = sh;
        const ctx = sheet.getContext('2d', { willReadFrequently: true });
        ctx.fillStyle = canvas().paper;
        ctx.fillRect(0, 0, sw, sh);
        ctx.drawImage(img, 0, 0, sw, sh);
        const { data } = ctx.getImageData(0, 0, sw, sh);

        // Build a 1-bit dark mask using grayscale luminance.
        const mask = new Uint8Array(sw * sh);
        for (let i = 0, p = 0; i < data.length; i += 4, p++) {
            const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
            mask[p] = lum < SNAP_DETECT_DARK_THRESHOLD ? 1 : 0;
        }

        // Horizontal runs: scan each row for runs of dark pixels above min length,
        // merging across small gaps so dashed/imperfect lines still register.
        const hRuns = [];
        for (let y = 0; y < sh; y++) {
            let runStart = -1, gap = 0;
            for (let x = 0; x < sw; x++) {
                if (mask[y * sw + x]) {
                    if (runStart === -1) runStart = x;
                    gap = 0;
                } else if (runStart !== -1) {
                    gap++;
                    if (gap > SNAP_DETECT_MERGE_GAP) {
                        const end = x - gap;
                        if (end - runStart >= SNAP_DETECT_MIN_RUN_PX) {
                            hRuns.push({ y, x1: runStart, x2: end });
                        }
                        runStart = -1;
                        gap = 0;
                    }
                }
            }
            if (runStart !== -1 && (sw - runStart) >= SNAP_DETECT_MIN_RUN_PX) {
                hRuns.push({ y, x1: runStart, x2: sw - 1 });
            }
        }

        const vRuns = [];
        for (let x = 0; x < sw; x++) {
            let runStart = -1, gap = 0;
            for (let y = 0; y < sh; y++) {
                if (mask[y * sw + x]) {
                    if (runStart === -1) runStart = y;
                    gap = 0;
                } else if (runStart !== -1) {
                    gap++;
                    if (gap > SNAP_DETECT_MERGE_GAP) {
                        const end = y - gap;
                        if (end - runStart >= SNAP_DETECT_MIN_RUN_PX) {
                            vRuns.push({ x, y1: runStart, y2: end });
                        }
                        runStart = -1;
                        gap = 0;
                    }
                }
            }
            if (runStart !== -1 && (sh - runStart) >= SNAP_DETECT_MIN_RUN_PX) {
                vRuns.push({ x, y1: runStart, y2: sh - 1 });
            }
        }

        // Cluster parallel runs. A wall drawn as two parallel lines (showing
        // thickness) produces many adjacent rows of similar runs — collapse to a
        // single centerline. Cluster by coordinate within tolerance + overlapping
        // perpendicular range.
        const hLines = clusterAxisRuns(hRuns, 'y', 'x1', 'x2', SNAP_DETECT_PARALLEL_TOL);
        const vLines = clusterAxisRuns(vRuns, 'x', 'y1', 'y2', SNAP_DETECT_PARALLEL_TOL);

        // Intersections of hLines × vLines become candidate corners.
        const corners = [];
        const SLOP = 4; // pixels — endpoints don't have to touch exactly
        for (const h of hLines) {
            for (const v of vLines) {
                if (v.x >= h.x1 - SLOP && v.x <= h.x2 + SLOP &&
                    h.y >= v.y1 - SLOP && h.y <= v.y2 + SLOP) {
                    corners.push({ x: v.x, y: h.y });
                }
            }
        }
        // Also add line endpoints as snap targets (T-junctions, free ends).
        for (const h of hLines) {
            corners.push({ x: h.x1, y: h.y });
            corners.push({ x: h.x2, y: h.y });
        }
        for (const v of vLines) {
            corners.push({ x: v.x, y: v.y1 });
            corners.push({ x: v.x, y: v.y2 });
        }
        // Dedupe corners within a few pixels of each other.
        const dedupedCorners = [];
        for (const c of corners) {
            const dup = dedupedCorners.find(d => Math.abs(d.x - c.x) < 5 && Math.abs(d.y - c.y) < 5);
            if (!dup) dedupedCorners.push(c);
        }

        // Convert image-internal scan coords back to original pixel coords so
        // canvas conversion uses the unmodified naturalWidth/Height.
        const inv = 1 / downscale;
        return {
            enabled: false,
            naturalWidth: naturalW,
            naturalHeight: naturalH,
            hLines: hLines.map(l => ({ y: l.y * inv, x1: l.x1 * inv, x2: l.x2 * inv })),
            vLines: vLines.map(l => ({ x: l.x * inv, y1: l.y1 * inv, y2: l.y2 * inv })),
            corners: dedupedCorners.map(c => ({ x: c.x * inv, y: c.y * inv }))
        };
    }

    // Collapse near-parallel runs (same axis, similar coordinate, overlapping
    // extent) into single lines using the median coordinate and the union extent.
    function clusterAxisRuns(runs, axisKey, startKey, endKey, tol) {
        if (!runs.length) return [];
        const sorted = runs.slice().sort((a, b) => a[axisKey] - b[axisKey]);
        const clusters = [];
        for (const r of sorted) {
            const c = clusters.find(cl =>
                Math.abs(cl[axisKey] - r[axisKey]) <= tol &&
                r[startKey] <= cl[endKey] + tol &&
                r[endKey] >= cl[startKey] - tol
            );
            if (c) {
                c[startKey] = Math.min(c[startKey], r[startKey]);
                c[endKey] = Math.max(c[endKey], r[endKey]);
                c._coords.push(r[axisKey]);
                c[axisKey] = c._coords[Math.floor(c._coords.length / 2)];
            } else {
                clusters.push({
                    [axisKey]: r[axisKey],
                    [startKey]: r[startKey],
                    [endKey]: r[endKey],
                    _coords: [r[axisKey]]
                });
            }
        }
        return clusters.map(({ _coords, ...rest }) => rest);
    }

    // Convert image-local pixel coordinates to canvas coordinates using the
    // reference image's current placement (x/y + width/height scale).
    function imageLocalToCanvas(refImage, pt) {
        const sx = refImage.width / (refImage.snapData?.naturalWidth || refImage.originalWidth || 1);
        const sy = refImage.height / (refImage.snapData?.naturalHeight || refImage.originalHeight || 1);
        return { x: refImage.x + pt.x * sx, y: refImage.y + pt.y * sy };
    }

    // Find the closest detected snap target across all enabled reference images.
    // Returns `{ x, y, type: 'detected-corner' | 'detected-line', refImage }` or null.
    function findNearbyDetectedSnap(rawPos) {
        let best = null;
        let bestDist = snapDistance();
        for (const refImage of referenceImages) {
            const sd = refImage.snapData;
            if (!sd?.enabled || isHidden(refImage)) continue;

            // Detected corners (highest priority).
            for (const c of sd.corners) {
                const p = imageLocalToCanvas(refImage, c);
                const d = Math.hypot(p.x - rawPos.x, p.y - rawPos.y);
                if (d < bestDist) {
                    bestDist = d;
                    best = { x: p.x, y: p.y, type: 'detected-corner', refImage };
                }
            }
        }
        if (best) return best;

        // No corner within range — check detected lines (slide along the line).
        let bestLineDist = snapDistance();
        for (const refImage of referenceImages) {
            const sd = refImage.snapData;
            if (!sd?.enabled || isHidden(refImage)) continue;
            const sx = refImage.width / (sd.naturalWidth || 1);
            const sy = refImage.height / (sd.naturalHeight || 1);
            // Horizontal lines in image space stay horizontal in canvas space
            // (we only allow uniform-ish scaling via corner-drag resize).
            for (const h of sd.hLines) {
                const cy = refImage.y + h.y * sy;
                const cx1 = refImage.x + h.x1 * sx;
                const cx2 = refImage.x + h.x2 * sx;
                if (rawPos.x < cx1 - snapDistance() || rawPos.x > cx2 + snapDistance()) continue;
                const d = Math.abs(rawPos.y - cy);
                if (d < bestLineDist) {
                    bestLineDist = d;
                    best = {
                        x: Math.max(cx1, Math.min(cx2, rawPos.x)),
                        y: cy,
                        type: 'detected-line', refImage
                    };
                }
            }
            for (const v of sd.vLines) {
                const cx = refImage.x + v.x * sx;
                const cy1 = refImage.y + v.y1 * sy;
                const cy2 = refImage.y + v.y2 * sy;
                if (rawPos.y < cy1 - snapDistance() || rawPos.y > cy2 + snapDistance()) continue;
                const d = Math.abs(rawPos.x - cx);
                if (d < bestLineDist) {
                    bestLineDist = d;
                    best = {
                        x: cx,
                        y: Math.max(cy1, Math.min(cy2, rawPos.y)),
                        type: 'detected-line', refImage
                    };
                }
            }
        }
        return best;
    }
    
    function handleKeyDown(e) {
        if (!layoutEditorScreen || layoutEditorScreen.classList.contains('hidden')) return;
        
        const isTyping = e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.isContentEditable;
        
        if (e.key === 'Escape') {
            if (toolHintMenuOpen) {
                setToolHintMenuOpen(false);
                return;
            }
            if (closeMenus() || setFloorsOpen(false)) return;
            cancelDrawing();
            deselectAll();
        } else if ((e.key === 'Delete' || e.key === 'Backspace') && !isTyping) {
            if (selectedElement || selectedElements.length > 0) {
                deleteSelected();
            }
        } else if (e.ctrlKey || e.metaKey) {
            if (e.shiftKey && e.key.toLowerCase() === 'z') {
                e.preventDefault();
                redo();
            } else if (e.key.toLowerCase() === 'z') {
                e.preventDefault();
                undo();
            } else if (e.key.toLowerCase() === 'y') {
                e.preventDefault();
                redo();
            } else if (e.key.toLowerCase() === 'c') {
                e.preventDefault();
                copySelected();
            } else if (e.key.toLowerCase() === 'v') {
                e.preventDefault();
                pasteClipboard();
            } else if (e.key.toLowerCase() === 'a') {
                e.preventDefault();
                selectAll();
            } else if (e.key.toLowerCase() === 's' && !e.shiftKey) {
                e.preventDefault(); // or the browser saves the page
                if (windowOpen()) return;
                if (isTyping) document.activeElement.blur(); // what's being typed counts
                document.getElementById('layout-save-btn').click();
            } else if (e.key.toLowerCase() === 'd') {
                e.preventDefault();
                duplicateSelected();
            }
        } else if (!isTyping && e.target.tagName !== 'SELECT') { // there, keys pick from the list
            if (e.code === 'Space') {
                e.preventDefault();
                spacePanHeld = true;
                if (svg) svg.style.cursor = 'grab';
                return;
            }
            if (/^[\d.,]$/.test(e.key) && !e.altKey && currentTool === 'wall' && isDrawing && wallStart()) {
                e.preventDefault();
                openLengthField(e.key);
                return;
            }
            if (e.key === 'PageUp' || e.key === 'PageDown') {
                e.preventDefault();
                const next = floors[floors.indexOf(currentFloor()) + (e.key === 'PageUp' ? 1 : -1)];
                if (next && !windowOpen()) showFloor(next.id);
                return;
            }
            if (nudgeSelected(e)) {
                e.preventDefault();
                return;
            }
            if (e.key.toLowerCase() === 'f' && selectedElement?.type === 'opening' && selectedElement.element.opening?.type === 'door') {
                e.preventDefault();
                reverseSelectedDoorSwing();
            } else if (e.key.toLowerCase() === 'i' && selectedElement?.type === 'opening' && selectedElement.element.opening?.type === 'door') {
                e.preventDefault();
                invertSelectedDoorDirection();
            } else if (windowOpen() || e.altKey) {
                // not for the plan
            } else if (e.key === 'v') {
                selectTool('select');
            } else if (e.key === 'w') {
                selectTool('wall');
            } else if (e.key === 'r') {
                selectTool('room');
            } else if (e.key === 'd') {
                selectTool('door');
            } else if (e.key === 'l') {
                selectTool('label');
            } else if (e.key === 's') {
                selectTool('stairs');
            } else if (e.key === 'n') {
                selectTool('window');
            } else if (e.key === 'g') {
                selectTool('garage');
            } else if (e.key === 'c') {
                selectTool('curve');
            }
        }
    }

    function handleKeyUp(e) {
        if (!layoutEditorScreen || layoutEditorScreen.classList.contains('hidden')) return;
        if (e.code === 'Space') {
            spacePanHeld = false;
            if (isPanning) {
                isPanning = false;
            }
            if (svg && !isPanning) svg.style.cursor = '';
        }
    }
    
    // Corner management
    function createCorner(pos, opts = {}) {
        const corner = {
            id: 'corner-' + Date.now() + '-' + Math.random().toString(36).substr(2, 9),
            x: pos.x,
            y: pos.y,
            walls: []
        };
        if (!opts.skipHistory) addToHistory();
        corners.push(corner);
        renderCorner(corner);
        return corner;
    }
    
    function findNearbyCorner(pos) {
        return nearestCorner(pos, corners);
    }

    /** The closest of `among` within reach of the pointer, or null. */
    function nearestCorner(pos, among) {
        let best = null, bestDist = snapDistance();
        for (const corner of among) {
            const dist = Math.hypot(corner.x - pos.x, corner.y - pos.y);
            if (dist < bestDist) { best = corner; bestDist = dist; }
        }
        return best;
    }
    
    // Find snap point on any wall (mid-wall snapping)
    function findSnapPointOnWall(pos, excludeCorner = null) {
        let bestWall = null;
        let bestPoint = null;
        let minDist = snapDistance();
        
        for (const wall of walls) {
            if (wall.control) continue; // the straight line between its ends isn't the wall
            // Skip if position is near the wall's endpoints (those are handled by corner snapping)
            const distToStart = Math.sqrt((wall.start.x - pos.x) ** 2 + (wall.start.y - pos.y) ** 2);
            const distToEnd = Math.sqrt((wall.end.x - pos.x) ** 2 + (wall.end.y - pos.y) ** 2);
            if (distToStart < snapDistance() || distToEnd < snapDistance()) continue;
            
            // Skip walls connected to the exclude corner (to avoid snapping to our own drawing start)
            if (excludeCorner && (wall.start === excludeCorner || wall.end === excludeCorner)) continue;
            
            // Calculate the projection of pos onto the wall line
            const projection = projectPointOntoWallLine(wall, pos);
            if (!projection) continue;
            
            const dist = Math.sqrt((projection.x - pos.x) ** 2 + (projection.y - pos.y) ** 2);
            if (dist < minDist) {
                minDist = dist;
                bestWall = wall;
                bestPoint = projection;
            }
        }
        
        return bestWall ? { wall: bestWall, point: bestPoint } : null;
    }
    
    // Project a point onto a wall line segment, returning null if outside the segment
    function projectPointOntoWallLine(wall, pos) {
        const dx = wall.end.x - wall.start.x;
        const dy = wall.end.y - wall.start.y;
        const lenSq = dx * dx + dy * dy;
        if (lenSq === 0) return null;
        
        // Calculate parameter t for the projection
        const t = ((pos.x - wall.start.x) * dx + (pos.y - wall.start.y) * dy) / lenSq;
        
        // Off the end of the wall; near an end, the corner there is tried first
        if (t <= 0 || t >= 1) return null;
        
        return {
            x: wall.start.x + t * dx,
            y: wall.start.y + t * dy,
            t: t
        };
    }
    
    const newId = (kind) => `${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;

    /** Run a planGeometry change on the plan's corners and walls, and show it. */
    function updatePlan(change) {
        const plan = { corners, walls };
        change(plan);
        ({ corners, walls } = plan);
        redrawAll();
    }

    /** Join walls just drawn to the ones they touch, cross or lie on. */
    function addWalls(added) {
        updatePlan(plan => joinWalls(plan, added, newId));
    }
    
    function getAngleSnapPositionForCorner(corner, newPos) {
        if (!corner.walls || corner.walls.length < 2) return null;
        
        const others = corner.walls.map(w => (w.start === corner ? w.end : w.start));
        let best = null;
        let bestDist = cornerAngleSnapDistance();
        
        for (let i = 0; i < others.length; i++) {
            for (let j = i + 1; j < others.length; j++) {
                const A = others[i];
                const B = others[j];
                
                // 90°: locus is circle with diameter AB. Closest point on circle to newPos.
                const midX = (A.x + B.x) / 2;
                const midY = (A.y + B.y) / 2;
                const dx = B.x - A.x;
                const dy = B.y - A.y;
                const r = Math.sqrt(dx * dx + dy * dy) / 2;
                if (r >= 1) {
                    const toPosX = newPos.x - midX;
                    const toPosY = newPos.y - midY;
                    const len = Math.sqrt(toPosX * toPosX + toPosY * toPosY) || 1;
                    const snapX = midX + r * (toPosX / len);
                    const snapY = midY + r * (toPosY / len);
                    const d = Math.sqrt((newPos.x - snapX) ** 2 + (newPos.y - snapY) ** 2);
                    if (d < bestDist) {
                        bestDist = d;
                        best = { x: snapX, y: snapY };
                    }
                }
                
                // 180°: locus is line through A and B. Closest point on line to newPos.
                const lenSq = dx * dx + dy * dy;
                if (lenSq >= 1) {
                    const t = ((newPos.x - A.x) * dx + (newPos.y - A.y) * dy) / lenSq;
                    const snapX = A.x + t * dx;
                    const snapY = A.y + t * dy;
                    const d = Math.sqrt((newPos.x - snapX) ** 2 + (newPos.y - snapY) ** 2);
                    if (d < bestDist) {
                        bestDist = d;
                        best = { x: snapX, y: snapY };
                    }
                }
            }
        }
        return best;
    }
    
    /** The walls whose ends a drag moves, with their doors and windows as they were when it began. */
    let wallHold = null;

    /**
     * Move walls' ends as far as their doors and windows fit. `place(share)` puts `moving` (corners) that share of the
     * way from where they were when the drag began; `whole` are walls that move as they are, or null if all of them change. Returns the share they got.
     */
    function holdWalls(moving, whole, place) {
        if (!wallHold?.held) {
            const at = new Set(moving);
            wallHold = { ...wallHold, held: [...new Set(moving.flatMap(c => c.walls))].filter(w => w.openings.length && !(whole && (whole.has(w) || (at.has(w.start) && at.has(w.end))))).map(holdOpenings), from: new Map(moving.map(c => [c, { x: c.x, y: c.y }])) };
        }
        const share = moveWithin(wallHold.held, place), stopped = share < 1;
        if (stopped !== !!wallHold.stopped) {
            wallHold.stopped = stopped;
            wallHold.unsay?.();
            wallHold.unsay = stopped ? showToast('The wall can\u2019t get any shorter: its doors and windows wouldn\u2019t fit.', 'info') : null;
        }
        return share;
    }

    /** Put a dragged corner where it's wanted, or as near as the doors and windows on its walls fit. False if it stopped short. */
    function placeCorner(corner, to) {
        const reached = holdWalls([corner], new Set(), share => {
            const from = wallHold.from.get(corner);
            corner.x = share === 1 ? to.x : from.x + (to.x - from.x) * share;
            corner.y = share === 1 ? to.y : from.y + (to.y - from.y) * share;
        }) === 1;
        if (!reached) {
            removeWallSnapIndicator();
            cornersLayer.querySelectorAll('.snap-target').forEach(el => el.classList.remove('snap-target'));
        }
        return reached;
    }

    function moveCorner(corner, newPos) {
        // Clear any existing snap indicators
        removeWallSnapIndicator();
        cornersLayer.querySelectorAll('.snap-target').forEach(el => el.classList.remove('snap-target'));
        
        // First check for snap to other corners
        const cornerSnapTarget = findSnapTarget(newPos, corner);
        if (cornerSnapTarget) {
            // Show visual indicator on the target corner
            const node = cornersLayer.querySelector(`[data-corner-id="${cornerSnapTarget.id}"]`);
            if (node) node.classList.add('snap-target');
            
            // Move corner to the snap position (visual feedback)
            placeCorner(corner, cornerSnapTarget);
            redrawAll();
            showAngleIndicators(corner);
            return;
        }
        
        // Then check for snap to mid-wall points
        const wallSnap = findSnapPointOnWallForCorner(newPos, corner);
        if (wallSnap) {
            // Show visual indicator
            showWallSnapIndicator(wallSnap.point);
            
            // Move corner to the snap position (visual feedback)
            placeCorner(corner, wallSnap.point);
            redrawAll();
            showAngleIndicators(corner);
            return;
        }
        
        // No corner or wall snap — apply 90°/180° angle snap if this corner has multiple walls
        let finalPos = snapToGrid ? gridPoint(newPos) : newPos;
        const angleSnapPos = getAngleSnapPositionForCorner(corner, newPos);
        if (angleSnapPos) finalPos = angleSnapPos;
        
        placeCorner(corner, finalPos);
        redrawAll();
        showAngleIndicators(corner);
    }
    
    // Find snap point on wall, excluding walls connected to a specific corner
    function findSnapPointOnWallForCorner(pos, excludeCorner) {
        let bestWall = null;
        let bestPoint = null;
        let minDist = snapDistance();
        
        for (const wall of walls) {
            // Skip walls connected to the corner we're moving
            if (wall.start === excludeCorner || wall.end === excludeCorner || wall.control) continue;
            
            // Skip if position is near the wall's endpoints (those are handled by corner snapping)
            const distToStart = Math.sqrt((wall.start.x - pos.x) ** 2 + (wall.start.y - pos.y) ** 2);
            const distToEnd = Math.sqrt((wall.end.x - pos.x) ** 2 + (wall.end.y - pos.y) ** 2);
            if (distToStart < snapDistance() || distToEnd < snapDistance()) continue;
            
            // Calculate the projection of pos onto the wall line
            const projection = projectPointOntoWallLine(wall, pos);
            if (!projection) continue;
            
            const dist = Math.sqrt((projection.x - pos.x) ** 2 + (projection.y - pos.y) ** 2);
            if (dist < minDist) {
                minDist = dist;
                bestWall = wall;
                bestPoint = projection;
            }
        }
        
        return bestWall ? { wall: bestWall, point: bestPoint } : null;
    }
    
    function findSnapTarget(pos, excludeCorner) {
        return nearestCorner(pos, corners.filter(c => c.id !== excludeCorner.id));
    }
    
    function mergeCorners(movingCorner, targetCorner) {
        // Transfer all walls from moving corner to target
        for (const wall of movingCorner.walls) {
            if (wall.start === movingCorner) {
                wall.start = targetCorner;
            } else if (wall.end === movingCorner) {
                wall.end = targetCorner;
            }
            if (!targetCorner.walls.includes(wall)) {
                targetCorner.walls.push(wall);
            }
        }
        
        // Remove the moving corner
        corners = corners.filter(c => c.id !== movingCorner.id);
        
        updatePlan(mergeDuplicateWalls);
    }
    
    function renderCorner(corner) {
        const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        circle.setAttribute('cx', corner.x);
        circle.setAttribute('cy', corner.y);
        circle.setAttribute('r', 6);
        circle.classList.add('corner-node');
        circle.dataset.cornerId = corner.id;
        cornersLayer.appendChild(circle);
    }
    
    function showAngleIndicators(corner) {
        removeAngleIndicators();
        
        if (!corner.walls || corner.walls.length < 2) return;
        
        // Collect the angle of each wall relative to this corner
        const wallAngles = [];
        for (const wall of corner.walls) {
            const other = wall.start === corner ? wall.end : wall.start;
            const angle = Math.atan2(other.y - corner.y, other.x - corner.x);
            wallAngles.push(angle);
        }
        
        // Sort angles so we draw arcs between adjacent walls
        wallAngles.sort((a, b) => a - b);
        
        const arcRadius = 30 / zoom;
        const textRadius = 42 / zoom;
        const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        g.classList.add('angle-indicator-group');
        
        for (let i = 0; i < wallAngles.length; i++) {
            const a1 = wallAngles[i];
            const a2 = wallAngles[(i + 1) % wallAngles.length];
            
            // Sweep from a1 to a2 going counter-clockwise
            let sweep = a2 - a1;
            if (sweep <= 0) sweep += Math.PI * 2;
            
            const degrees = Math.round(sweep * 180 / Math.PI);
            if (degrees === 0 || degrees === 360) continue;
            
            // Arc start/end points
            const x1 = corner.x + arcRadius * Math.cos(a1);
            const y1 = corner.y + arcRadius * Math.sin(a1);
            const x2 = corner.x + arcRadius * Math.cos(a2);
            const y2 = corner.y + arcRadius * Math.sin(a2);
            
            const largeArc = sweep > Math.PI ? 1 : 0;
            
            const arc = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            arc.setAttribute('d', `M ${x1} ${y1} A ${arcRadius} ${arcRadius} 0 ${largeArc} 1 ${x2} ${y2}`);
            arc.setAttribute('fill', 'none');
            arc.setAttribute('stroke', degrees === 90 ? canvas().snapOk : canvas().selectionAlt);
            arc.setAttribute('stroke-width', 1.5 / zoom);
            arc.setAttribute('opacity', '0.8');
            g.appendChild(arc);
            
            // Right-angle square indicator for 90 degrees
            if (degrees === 90) {
                const sq = 10 / zoom;
                const sx = corner.x + sq * Math.cos(a1);
                const sy = corner.y + sq * Math.sin(a1);
                const mx = corner.x + sq * Math.cos(a1) + sq * Math.cos(a2);
                const my = corner.y + sq * Math.sin(a1) + sq * Math.sin(a2);
                const ex = corner.x + sq * Math.cos(a2);
                const ey = corner.y + sq * Math.sin(a2);
                
                const square = document.createElementNS('http://www.w3.org/2000/svg', 'path');
                square.setAttribute('d', `M ${sx} ${sy} L ${mx} ${my} L ${ex} ${ey}`);
                square.setAttribute('fill', 'none');
                square.setAttribute('stroke', canvas().snapOk);
                square.setAttribute('stroke-width', 1.5 / zoom);
                square.setAttribute('opacity', '0.8');
                g.appendChild(square);
            }
            
            // Degree label at the midpoint angle
            const midAngle = a1 + sweep / 2;
            const tx = corner.x + textRadius * Math.cos(midAngle);
            const ty = corner.y + textRadius * Math.sin(midAngle);
            
            const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
            text.setAttribute('x', tx);
            text.setAttribute('y', ty);
            text.setAttribute('text-anchor', 'middle');
            text.setAttribute('dominant-baseline', 'central');
            text.setAttribute('font-size', 11 / zoom);
            text.setAttribute('font-weight', '600');
            text.setAttribute('fill', degrees === 90 ? canvas().snapOk : canvas().selection);
            text.textContent = degrees + '°';
            g.appendChild(text);
        }
        
        cornersLayer.appendChild(g);
    }
    
    function removeAngleIndicators() {
        document.querySelectorAll('.angle-indicator-group').forEach(g => g.remove());
    }
    
    /** Where the wall tool puts its next point: { point, corner } (corner when it lands on one). The preview and the click both use it. */
    function wallToolPoint(rawPos) {
        if (!snapToGrid) {
            currentSnapTarget = null;
            alignmentGuides = [];
            return { point: rawPos, corner: null };
        }
        const snap = getMagneticSnapPos(rawPos);
        if (snap) {
            alignmentGuides = [];
            return { point: { x: snap.x, y: snap.y }, corner: snap.type === 'corner' ? corners.find(c => c.id === snap.id) : null };
        }
        const start = drawingStartCorner || (wallDrawPendingStart && { ...wallDrawPendingStart, walls: [] });
        return { point: start ? applyDrawingSnaps(start, rawPos) : gridPoint(rawPos), corner: null };
    }

    /** On a level or upright wall: straight across from where the wall being drawn starts, or on the grid. */
    function pointAlongWall(wall, point) {
        const axis = Math.abs(wall.end.y - wall.start.y) < 1 ? 'x' : Math.abs(wall.end.x - wall.start.x) < 1 ? 'y' : null;
        if (!axis) return point;
        const from = drawingStartCorner || wallDrawPendingStart;
        const at = from && Math.abs(from[axis] - point[axis]) <= axisSnapThreshold() ? from[axis] : gridPoint(point)[axis];
        const lo = Math.min(wall.start[axis], wall.end[axis]), hi = Math.max(wall.start[axis], wall.end[axis]);
        return { ...point, [axis]: Math.max(lo, Math.min(hi, at)) };
    }

    function getMagneticSnapPos(rawPos) {
        // If already snapped, check whether cursor has moved far enough to break free
        if (currentSnapTarget) {
            if (currentSnapTarget.type === 'wall' && currentSnapTarget.wall) {
                // For walls, measure distance to the wall line so you can slide along it
                const distToWall = pointToLineDistance(
                    rawPos,
                    currentSnapTarget.wall.start,
                    currentSnapTarget.wall.end
                );
                if (distToWall < snapRelease()) {
                    // Still snapped: slide along the wall
                    const projected = pointAlongWall(currentSnapTarget.wall, projectPointOnWall(currentSnapTarget.wall, rawPos));
                    currentSnapTarget.x = projected.x;
                    currentSnapTarget.y = projected.y;
                    return currentSnapTarget;
                }
                // Too far from the wall – break snap
                currentSnapTarget = null;
            } else {
                // Corner or detected-corner (fixed snap point); detected-line releases by distance too.
                const distFromSnap = Math.sqrt(
                    (rawPos.x - currentSnapTarget.x) ** 2 + (rawPos.y - currentSnapTarget.y) ** 2
                );
                if (distFromSnap < snapRelease()) {
                    return currentSnapTarget; // still locked
                }
                currentSnapTarget = null;
            }
        }

        // Corner snap (highest priority) — user-drawn corners win over detected ones.
        const cornerTarget = findNearbyCorner(rawPos);
        if (cornerTarget && (!drawingStartCorner || cornerTarget.id !== drawingStartCorner.id)) {
            currentSnapTarget = { x: cornerTarget.x, y: cornerTarget.y, type: 'corner', id: cornerTarget.id };
            return currentSnapTarget;
        }

        // Mid-wall snap on existing user walls.
        const wallSnap = findSnapPointOnWall(rawPos, drawingStartCorner);
        if (wallSnap) {
            const at = pointAlongWall(wallSnap.wall, wallSnap.point);
            currentSnapTarget = { x: at.x, y: at.y, type: 'wall', wall: wallSnap.wall };
            return currentSnapTarget;
        }

        // A corner of the floor drawn faintly underneath
        const guide = nearestCorner(rawPos, guideCorners);
        if (guide) {
            currentSnapTarget = { x: guide.x, y: guide.y, type: 'detected-corner' };
            return currentSnapTarget;
        }

        // Detected snap on reference-image lines/corners (lowest priority).
        const detected = findNearbyDetectedSnap(rawPos);
        if (detected) {
            currentSnapTarget = { x: detected.x, y: detected.y, type: detected.type };
            return currentSnapTarget;
        }

        currentSnapTarget = null;
        return null;
    }
    
    function highlightSnapTarget(pos) {
        // Remove existing highlights
        cornersLayer.querySelectorAll('.snap-target').forEach(el => el.classList.remove('snap-target'));
        removeWallSnapIndicator();
        removeMagneticIndicator();
        
        const snap = currentSnapTarget;
        if (!snap) return;
        
        if (snap.type === 'corner') {
            const node = cornersLayer.querySelector(`[data-corner-id="${snap.id}"]`);
            if (node) node.classList.add('snap-target');
            showMagneticIndicator(snap);
        } else if (snap.type === 'wall') {
            showWallSnapIndicator(snap);
            showMagneticIndicator(snap);
        } else if (snap.type === 'detected-corner' || snap.type === 'detected-line') {
            // Reuse the magnetic indicator so users see why the cursor jumped.
            showMagneticIndicator(snap);
        }
    }
    
    function showMagneticIndicator(point) {
        removeMagneticIndicator();
        
        const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        g.id = 'magnetic-snap-indicator';
        
        // Outer pulsing ring
        const ring = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        ring.setAttribute('cx', point.x);
        ring.setAttribute('cy', point.y);
        ring.setAttribute('r', 12 / zoom);
        ring.setAttribute('fill', 'none');
        ring.setAttribute('stroke', canvas().snapOk);
        ring.setAttribute('stroke-width', 2 / zoom);
        ring.setAttribute('opacity', '0.7');
        ring.classList.add('magnetic-pulse');
        g.appendChild(ring);
        
        // Inner filled dot
        const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        dot.setAttribute('cx', point.x);
        dot.setAttribute('cy', point.y);
        dot.setAttribute('r', 4 / zoom);
        dot.setAttribute('fill', canvas().snapOk);
        dot.setAttribute('opacity', '0.9');
        g.appendChild(dot);
        
        // Crosshair lines
        const size = 8 / zoom;
        for (const [dx, dy] of [[1,0],[-1,0],[0,1],[0,-1]]) {
            const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
            line.setAttribute('x1', point.x + dx * (6 / zoom));
            line.setAttribute('y1', point.y + dy * (6 / zoom));
            line.setAttribute('x2', point.x + dx * (6 / zoom + size));
            line.setAttribute('y2', point.y + dy * (6 / zoom + size));
            line.setAttribute('stroke', canvas().snapOk);
            line.setAttribute('stroke-width', 1.5 / zoom);
            line.setAttribute('opacity', '0.6');
            g.appendChild(line);
        }
        
        cornersLayer.appendChild(g);
    }
    
    function removeMagneticIndicator() {
        document.getElementById('magnetic-snap-indicator')?.remove();
    }
    
    function showWallSnapIndicator(point) {
        removeWallSnapIndicator();
        
        const indicator = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        indicator.setAttribute('cx', point.x);
        indicator.setAttribute('cy', point.y);
        indicator.setAttribute('r', 8);
        indicator.classList.add('wall-snap-indicator');
        indicator.id = 'wall-snap-indicator';
        cornersLayer.appendChild(indicator);
    }
    
    function removeWallSnapIndicator() {
        document.getElementById('wall-snap-indicator')?.remove();
    }
    
    function snapshotWallDragCorners(mousePos) {
        const selectedCornerIds = new Set();
        for (const sel of selectedElements) {
            if (sel.type === 'wall') {
                selectedCornerIds.add(sel.element.start.id);
                selectedCornerIds.add(sel.element.end.id);
            }
        }
        const cornerPositions = new Map();
        for (const c of corners) {
            if (selectedCornerIds.has(c.id)) {
                cornerPositions.set(c.id, { x: c.x, y: c.y });
            }
        }
        return {
            cornerPositions,
            mouseStart: { x: mousePos.x, y: mousePos.y },
            lastDx: 0,
            lastDy: 0
        };
    }

    function applyWallDragAlignmentSnap(snapshot, rawDx, rawDy) {
        const movingCornerIds = new Set(snapshot.cornerPositions.keys());
        const movingWallIds = new Set();
        for (const sel of selectedElements) {
            if (sel.type === 'wall') movingWallIds.add(sel.element.id);
        }

        // Phase 1: magnetic snap — endpoint-to-corner or endpoint-to-wall-line.
        // If any moving endpoint is within snapDistance of an external corner or wall,
        // snap the whole wall so that endpoint coincides with the target.
        let bestMag = null;
        for (const [, orig] of snapshot.cornerPositions) {
            const newX = orig.x + rawDx;
            const newY = orig.y + rawDy;

            for (const c of corners) {
                if (movingCornerIds.has(c.id)) continue;
                const d = Math.hypot(c.x - newX, c.y - newY);
                if (d < snapDistance() && (!bestMag || d < bestMag.d)) {
                    bestMag = { d, dx: c.x - newX, dy: c.y - newY };
                }
            }

            for (const w of walls) {
                if (movingWallIds.has(w.id)) continue;
                // A wall attached to the one being dragged stretches with it: snapping to it would hold it still.
                if (movingCornerIds.has(w.start.id) || movingCornerIds.has(w.end.id)) continue;
                if (w.control) continue;
                // Project onto the wall segment without excluding endpoint regions
                // (projectPointOntoWallLine rejects points off the ends for corner-merge reasons
                //  which are not relevant to magnetic drag-snap).
                const wdx = w.end.x - w.start.x;
                const wdy = w.end.y - w.start.y;
                const lenSq = wdx * wdx + wdy * wdy;
                if (lenSq === 0) continue;
                let t = ((newX - w.start.x) * wdx + (newY - w.start.y) * wdy) / lenSq;
                t = Math.max(0, Math.min(1, t));
                const px = w.start.x + t * wdx;
                const py = w.start.y + t * wdy;
                const d = Math.hypot(px - newX, py - newY);
                if (d < snapDistance() && (!bestMag || d < bestMag.d)) {
                    bestMag = { d, dx: px - newX, dy: py - newY };
                }
            }
        }

        let adjDx = rawDx;
        let adjDy = rawDy;
        alignmentGuides = [];

        if (bestMag) {
            adjDx += bestMag.dx;
            adjDy += bestMag.dy;
        }

        // Phase 2: axis alignment guides — for any moving endpoint whose new X or Y
        // matches a stationary corner within axisSnapThreshold, pull onto that axis
        // and draw a dashed guide line.
        const alignTh = axisSnapThreshold();
        let bestX = null, bestY = null;
        for (const [, orig] of snapshot.cornerPositions) {
            const newX = orig.x + adjDx;
            const newY = orig.y + adjDy;
            for (const c of corners) {
                if (movingCornerIds.has(c.id)) continue;
                const ddx = Math.abs(newX - c.x);
                const ddy = Math.abs(newY - c.y);
                if (ddx <= alignTh && (bestX === null || ddx < bestX.d)) {
                    bestX = { d: ddx, delta: c.x - newX, corner: c };
                }
                if (ddy <= alignTh && (bestY === null || ddy < bestY.d)) {
                    bestY = { d: ddy, delta: c.y - newY, corner: c };
                }
            }
        }

        if (bestX) {
            adjDx += bestX.delta;
            alignmentGuides.push({ axis: 'x', corner: bestX.corner });
        }
        if (bestY) {
            adjDy += bestY.delta;
            alignmentGuides.push({ axis: 'y', corner: bestY.corner });
        }

        // Phase 3: the grid, for whatever hasn't snapped. A direction barely
        // dragged in stays put, so a wall that was off the grid doesn't jump sideways.
        const first = snapshot.cornerPositions.values().next().value;
        if (first && !bestMag) {
            const step = gridStepFeet(unit) * scale;
            const at = gridPoint({ x: first.x + adjDx, y: first.y + adjDy });
            if (!bestX) adjDx = Math.abs(rawDx) < step ? 0 : at.x - first.x;
            if (!bestY) adjDy = Math.abs(rawDy) < step ? 0 : at.y - first.y;
        }

        return { adjDx, adjDy };
    }

    // Wall management
    /** Add a wall between two corners. The caller records the undo step and redraws. */
    function createWall(startCorner, endCorner) {
        const wall = {
            id: 'wall-' + Date.now() + '-' + Math.random().toString(36).substr(2, 9),
            start: startCorner,
            end: endCorner,
            openings: []
        };
        
        walls.push(wall);
        startCorner.walls.push(wall);
        endCorner.walls.push(wall);
        return wall;
    }
    
    function redrawWalls() {
        wallsLayer.innerHTML = '';
        
        for (const wall of walls) {
            renderWall(wall);
        }
        
        renderSolids();

        // Also re-render freeform openings (doors/windows not attached to walls)
        for (const opening of freeformOpenings) {
            renderFreeformOpening(opening);
        }
    }
    
    function renderWall(wall) {
        let el;
        if (wall.control) {
            el = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            // Flat where there's a door or window
            el.setAttribute('d', wall.openings.length ? wallPoints(wall).map((p, i) => `${i ? 'L' : 'M'} ${p.x} ${p.y}`).join(' ') : `M ${wall.start.x} ${wall.start.y} Q ${wall.control.x} ${wall.control.y} ${wall.end.x} ${wall.end.y}`);
            el.setAttribute('fill', 'none');
        } else {
            el = document.createElementNS('http://www.w3.org/2000/svg', 'line');
            el.setAttribute('x1', wall.start.x);
            el.setAttribute('y1', wall.start.y);
            el.setAttribute('x2', wall.end.x);
            el.setAttribute('y2', wall.end.y);
        }
        el.setAttribute('stroke-width', thicknessOf(wall));
        el.classList.add('wall-line');
        el.dataset.wallId = wall.id;
        wallsLayer.appendChild(el);

        // The strip that takes the click: 12px wide at any zoom, and under every
        // wall, door and window so it never covers one.
        const hit = el.cloneNode();
        hit.setAttribute('class', 'wall-hit');
        hit.removeAttribute('data-wall-id');
        hit.dataset.hitWallId = wall.id;
        hit.setAttribute('stroke', 'transparent');
        hit.setAttribute('stroke-width', 12);
        hit.setAttribute('vector-effect', 'non-scaling-stroke');
        hit.setAttribute('pointer-events', 'stroke');
        wallsLayer.insertBefore(hit, wallsLayer.firstChild);

        for (const opening of wall.openings) renderOpening(wall, opening);
    }

    function drawCurvePreview(start, control, end) {
        removePreview();
        const floorPlanGroup = document.getElementById('floor-plan-group');
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', `M ${start.x} ${start.y} Q ${control.x} ${control.y} ${end.x} ${end.y}`);
        path.classList.add('drawing-preview');
        path.id = 'drawing-preview';
        path.setAttribute('fill', 'none');
        floorPlanGroup.appendChild(path);

        // Light handle line from start→control→end so the user sees where the control point is
        const handle = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        handle.setAttribute('d', `M ${start.x} ${start.y} L ${control.x} ${control.y} L ${end.x} ${end.y}`);
        handle.setAttribute('stroke', canvas().reference);
        handle.setAttribute('stroke-width', 1 / zoom);
        handle.setAttribute('stroke-dasharray', `${4 / zoom} ${3 / zoom}`);
        handle.setAttribute('fill', 'none');
        handle.setAttribute('pointer-events', 'none');
        handle.id = 'preview-dimension';
        floorPlanGroup.appendChild(handle);
    }

    /** The wall an element on the canvas belongs to, if it's a wall's line or the wider strip around it. */
    function wallOf(target) {
        const id = target?.dataset?.hitWallId || (target?.classList?.contains('wall-line') && target.dataset.wallId);
        return (id && walls.find(w => w.id === id)) || null;
    }

    function pickWallPoint(target, pos) {
        // Or on one of its doors or windows
        const on = target?.closest?.('.door-element, .window-element, .garage-element')?.dataset.wallId;
        const wall = wallOf(target) || (on && walls.find(w => w.id === on));
        if (!wall || wall.control) return null;
        const proj = projectPointOntoWallLine(wall, pos);
        if (!proj) return null;
        return { wall, point: { x: proj.x, y: proj.y } };
    }

    function getSharedCorner(wA, wB) {
        if (wA.start === wB.start || wA.start === wB.end) return wA.start;
        if (wA.end === wB.start || wA.end === wB.end) return wA.end;
        return null;
    }

    function showCurvePickMarker(point, id) {
        removeCurvePickMarkers();
        const floorPlanGroup = document.getElementById('floor-plan-group');
        const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        dot.setAttribute('cx', point.x);
        dot.setAttribute('cy', point.y);
        dot.setAttribute('r', 4 / zoom);
        dot.setAttribute('fill', canvas().reference);
        dot.setAttribute('stroke', 'white');
        dot.setAttribute('stroke-width', 1.5 / zoom);
        dot.setAttribute('pointer-events', 'none');
        dot.classList.add('curve-pick-marker');
        dot.id = id || 'curve-pick-marker';
        floorPlanGroup.appendChild(dot);
    }

    function removeCurvePickMarkers() {
        document.querySelectorAll('.curve-pick-marker').forEach(el => el.remove());
    }

    function applyFillet(wA, pA, wB, pB, sharedCorner) {
        const [a, b] = [pA, pB].map(p => ({ x: p.x - sharedCorner.x, y: p.y - sharedCorner.y }));
        if (Math.abs(a.x * b.y - a.y * b.x) < 0.02 * Math.hypot(a.x, a.y) * Math.hypot(b.x, b.y)) {
            showToast('These two walls are in a straight line, so there\u2019s no corner to round.', 'info');
            return;
        }
        addToHistory();
        const kept = { corners, walls }, { narrowed, lost } = roundCorner(kept, sharedCorner, [wA, pA], [wB, pB], newId, thicknessOf);
        ({ corners, walls } = kept);
        redrawAll();
        const some = (list) => (list.length === 1 ? `the ${sortOf(list[0])}` : `${list.length} doors and windows`);
        const said = [lost.length && `there was no room for ${some(lost)}`, narrowed.length && `${some(narrowed)} had to be made narrower`].filter(Boolean).join(', and ');
        if (said) showToast(`The corner is rounded, but ${said}. Undo puts it back.`, 'info');
    }

    function applyAlignmentSnap(end, excludeStart) {
        let { x, y } = end;
        const alignTh = axisSnapThreshold();
        let bestAlignX = null, bestAlignY = null;
        for (const c of [...corners, ...guideCorners]) {
            if (excludeStart && excludeStart.id && c.id === excludeStart.id) continue;
            const ddx = Math.abs(x - c.x);
            const ddy = Math.abs(y - c.y);
            if (ddx <= alignTh && (bestAlignX === null || ddx < bestAlignX.d)) {
                bestAlignX = { corner: c, d: ddx };
            }
            if (ddy <= alignTh && (bestAlignY === null || ddy < bestAlignY.d)) {
                bestAlignY = { corner: c, d: ddy };
            }
        }
        // For walls, preserve the start-axis snap (don't overwrite x=start.x or y=start.y)
        if (bestAlignX && (!excludeStart || x !== excludeStart.x)) x = bestAlignX.corner.x;
        if (bestAlignY && (!excludeStart || y !== excludeStart.y)) y = bestAlignY.corner.y;
        alignmentGuides = [];
        if (bestAlignX && x === bestAlignX.corner.x) {
            alignmentGuides.push({ corner: bestAlignX.corner, axis: 'x' });
        }
        if (bestAlignY && y === bestAlignY.corner.y) {
            alignmentGuides.push({ corner: bestAlignY.corner, axis: 'y' });
        }
        return { x, y };
    }

    /** A corner of a room or stairs being dragged out: level with the plan's other corners, or on the grid. */
    function snapRectPoint(pos, start) {
        alignmentGuides = [];
        if (!snapToGrid) return pos;
        const aligned = applyAlignmentSnap(pos, start);
        return gridUnlessSnapped(aligned, start);
    }

    /** Put each direction on the grid unless it's already level with the start or another corner. */
    function gridUnlessSnapped(p, start) {
        const grid = gridPoint(p);
        const held = (axis) => p[axis] === start?.[axis] || alignmentGuides.some(g => g.axis === axis);
        return { x: held('x') ? p.x : grid.x, y: held('y') ? p.y : grid.y };
    }

    function applyDrawingSnaps(start, end) {
        let x = end.x;
        let y = end.y;
        const dx = x - start.x;
        const dy = y - start.y;

        // Axis snap: snap to horizontal or vertical when close
        const axisTh = axisSnapThreshold();
        if (Math.abs(dy) <= axisTh && Math.abs(dx) > Math.abs(dy)) {
            y = start.y;
        } else if (Math.abs(dx) <= axisTh && Math.abs(dy) > Math.abs(dx)) {
            x = start.x;
        }

        // Alignment snap: snap end to x/y of another existing corner.
        const aligned = applyAlignmentSnap({ x, y }, start);
        x = aligned.x;
        y = aligned.y;
        
        // Angle snap: if this corner has a connecting wall, snap to 90° or 180° relative to it
        if (start.walls && start.walls.length > 0) {
            const wall = start.walls[0];
            const other = wall.start === start ? wall.end : wall.start;
            const baseAngle = Math.atan2(other.y - start.y, other.x - start.x);
            
            const curDx = x - start.x;
            const curDy = y - start.y;
            const length = Math.sqrt(curDx * curDx + curDy * curDy);
            if (length < 2) return gridUnlessSnapped({ x, y }, start);
            
            let currentAngle = Math.atan2(curDy, curDx);
            let relAngle = currentAngle - baseAngle;
            while (relAngle > Math.PI) relAngle -= 2 * Math.PI;
            while (relAngle < -Math.PI) relAngle += 2 * Math.PI;
            
            const angleTh = (angleSnapDegrees * Math.PI) / 180;
            const steps = [0, Math.PI / 2, Math.PI, -Math.PI / 2];
            let best = null;
            let bestDiff = Infinity;
            for (const step of steps) {
                let d = Math.abs(relAngle - step);
                if (d > Math.PI) d = 2 * Math.PI - d;
                if (d < bestDiff && d <= angleTh) {
                    bestDiff = d;
                    best = step;
                }
            }
            if (best !== null && bestDiff > 1e-6) {
                // In line with (or square to) a slanted wall: keep the angle, and step the length instead.
                const snapAngle = baseAngle + best;
                const step = gridStepFeet(unit) * scale;
                const stepped = Math.max(step, Math.round(length / step) * step);
                return { x: start.x + stepped * Math.cos(snapAngle), y: start.y + stepped * Math.sin(snapAngle) };
            }
        }
        
        return gridUnlessSnapped({ x, y }, start);
    }
    
    // ── Typing a wall's length while drawing it ───────────────────────────
    const wallStart = () => drawingStartCorner || wallDrawPendingStart;
    const lengthField = () => document.getElementById('wall-length');
    const isTypingLength = () => !lengthField().hidden;

    /** Draw a wall from where the last one ended (or the first click) to `point`, and go on from there. */
    function placeWall(from, point, corner) {
        addToHistory(); // corners and wall together
        const startCorner = drawingStartCorner || createCorner(from, { skipHistory: true });
        const endCorner = corner || createCorner(point, { skipHistory: true });
        addWalls([createWall(startCorner, endCorner)]);
        // The next wall starts here (at the corner already in this spot, if there was one).
        drawingStartCorner = corners.find(c => Math.hypot(c.x - point.x, c.y - point.y) <= 1);
        wallDrawPendingStart = null;
        wallAim = wallEnd = wallAimHeld = null;
    }

    function aimWall(from, end, { clientX, clientY }) {
        if (wallAimHeld && Math.hypot(clientX - wallAimHeld.x, clientY - wallAimHeld.y) < 12) return;
        wallAimHeld = null;
        const length = Math.hypot(end.x - from.x, end.y - from.y);
        if (length < 1) return;
        wallAim = { x: (end.x - from.x) / length, y: (end.y - from.y) / length };
        wallEnd = end;
    }

    /** The end of the wall as typed, or null if the length or the direction is missing. */
    function typedWallEnd() {
        const from = wallStart(), feet = parseLength(document.getElementById('wall-length-input').value, unit);
        if (!from || !wallAim || !feet || feet * scale < 1) return null;
        return { x: from.x + wallAim.x * feet * scale, y: from.y + wallAim.y * feet * scale };
    }

    function openLengthField(text) {
        const input = document.getElementById('wall-length-input');
        lengthField().hidden = false;
        input.value = text;
        input.setAttribute('aria-label', unit === 'm' ? 'Wall length in meters' : 'Wall length in feet');
        input.focus({ preventScroll: true });
        removeWallSnapIndicator();
        removeMagneticIndicator();
        cornersLayer.querySelectorAll('.snap-target').forEach(el => el.classList.remove('snap-target'));
        showTypedWall();
    }

    function closeLengthField() {
        const input = document.getElementById('wall-length-input');
        if (!isTypingLength()) return;
        lengthField().hidden = true;
        input.value = '';
        input.removeAttribute('aria-invalid');
    }

    /** Draw the wall as typed so far, with the field at its end. */
    function showTypedWall() {
        const input = document.getElementById('wall-length-input');
        const from = wallStart(), end = typedWallEnd();
        input.removeAttribute('aria-invalid');
        document.getElementById('wall-length-hint').textContent = wallAim ? 'Enter to place. Arrow keys turn it.' : 'Move the mouse or press an arrow key to say which way.';
        if (end || wallEnd) {
            drawWallPreview(from, end || wallEnd);
            document.getElementById('preview-dimension')?.remove(); // the field says it
        } else removePreview();
        moveLengthField();
    }

    function moveLengthField() {
        if (!isTypingLength()) return;
        const field = lengthField(), room = field.parentElement, at = typedWallEnd() || wallEnd || wallStart();
        if (!at) return;
        const within = (v, size, most) => Math.max(8, Math.min(v, most - size - 8));
        const x = within(at.x * zoom + panOffset.x + 16, field.offsetWidth, room.clientWidth);
        const y = within(at.y * zoom + panOffset.y + 16, field.offsetHeight, room.clientHeight);
        field.style.transform = `translate(${x}px, ${y}px)`;
    }

    function placeTypedWall() {
        const input = document.getElementById('wall-length-input'), end = typedWallEnd();
        if (!end) {
            if (parseLength(input.value, unit)) return; // only the direction is missing, and the hint says so
            input.setAttribute('aria-invalid', 'true');
            document.getElementById('wall-length-hint').textContent = `That isn’t a length. Try ${unit === 'm' ? '3.8 or 380cm' : '12.5 or 12\' 6"'}.`;
            moveLengthField();
            return;
        }
        placeWall(wallStart(), end, null);
        closeLengthField();
        removePreview();
        input.blur();
    }

    function initLengthField() {
        const input = document.getElementById('wall-length-input');
        const ways = { ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 }, ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 } };
        const giveUp = () => {
            closeLengthField();
            const from = wallStart();
            if (from && wallEnd) drawWallPreview(from, wallEnd);
            else removePreview();
        };
        input.addEventListener('input', () => { if (input.value) showTypedWall(); else giveUp(); });
        input.addEventListener('keydown', (e) => {
            // The plan's own shortcuts are for when nothing is being typed
            e.stopPropagation();
            if (e.key === 'Enter') { e.preventDefault(); placeTypedWall(); }
            else if (e.key === 'Escape') { e.preventDefault(); giveUp(); input.blur(); }
            else if (ways[e.key]) {
                e.preventDefault();
                const from = wallStart(), far = wallEnd ? Math.hypot(wallEnd.x - from.x, wallEnd.y - from.y) : scale;
                wallAim = ways[e.key];
                wallEnd = { x: from.x + wallAim.x * far, y: from.y + wallAim.y * far };
                wallAimHeld = pointerAt;
                showTypedWall();
            }
        });
        input.addEventListener('blur', () => { if (isTypingLength()) giveUp(); });
    }

    function drawWallPreview(start, end) {
        removePreview();

        const floorPlanGroup = document.getElementById('floor-plan-group');

        drawAlignmentGuides(end);

        const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        line.setAttribute('x1', start.x);
        line.setAttribute('y1', start.y);
        line.setAttribute('x2', end.x);
        line.setAttribute('y2', end.y);
        line.classList.add('drawing-preview');
        line.id = 'drawing-preview';
        floorPlanGroup.appendChild(line);
        
        // Show dimension near cursor end point
        const length = Math.sqrt((end.x - start.x) ** 2 + (end.y - start.y) ** 2) / scale;
        const fontSize = LENGTH_PX / zoom;
        const pad = 8 / zoom;
        
        const goingRight = end.x >= start.x;
        const goingDown = end.y >= start.y;
        
        const textX = end.x + (goingRight ? pad : -pad);
        const textY = end.y + (goingDown ? pad + fontSize : -pad);
        const anchor = goingRight ? 'start' : 'end';
        
        const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        text.setAttribute('x', textX);
        text.setAttribute('y', textY);
        text.setAttribute('text-anchor', anchor);
        text.setAttribute('font-size', fontSize);
        text.classList.add('dimension-text');
        text.id = 'preview-dimension';
        text.textContent = formatDimension(length);
        floorPlanGroup.appendChild(text);
    }
    
    function drawRoomPreview(start, end) {
        removePreview();

        const floorPlanGroup = document.getElementById('floor-plan-group');

        drawAlignmentGuides(end);

        const x = Math.min(start.x, end.x);
        const y = Math.min(start.y, end.y);
        const width = Math.abs(end.x - start.x);
        const height = Math.abs(end.y - start.y);
        
        const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        rect.setAttribute('x', x);
        rect.setAttribute('y', y);
        rect.setAttribute('width', width);
        rect.setAttribute('height', height);
        rect.classList.add('drawing-preview');
        rect.id = 'drawing-preview';
        floorPlanGroup.appendChild(rect);
        
        // Show dimensions near the cursor (end point)
        const widthFt = width / scale;
        const heightFt = height / scale;
        const fontSize = LENGTH_PX / zoom;
        const pad = 8 / zoom;
        
        // Position relative to the end point (cursor)
        const goingRight = end.x >= start.x;
        const goingDown = end.y >= start.y;
        
        const textX = end.x + (goingRight ? pad : -pad);
        const textY = end.y + (goingDown ? pad + fontSize : -pad);
        const anchor = goingRight ? 'start' : 'end';
        
        const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        text.setAttribute('x', textX);
        text.setAttribute('y', textY);
        text.setAttribute('text-anchor', anchor);
        text.setAttribute('font-size', fontSize);
        text.classList.add('dimension-text');
        text.id = 'preview-dimension';
        text.textContent = formatDimension(widthFt) + ' × ' + formatDimension(heightFt);
        floorPlanGroup.appendChild(text);
    }
    
    function removePreview() {
        document.getElementById('drawing-preview')?.remove();
        document.getElementById('preview-dimension')?.remove();
        removeAlignmentGuides();
    }

    function removeAlignmentGuides() {
        document.querySelectorAll('.alignment-guide').forEach(el => el.remove());
    }

    function drawAlignmentGuides(end) {
        removeAlignmentGuides();
        const floorPlanGroup = document.getElementById('floor-plan-group');
        for (const g of alignmentGuides) {
            const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
            if (g.axis === 'x') {
                line.setAttribute('x1', g.corner.x);
                line.setAttribute('y1', g.corner.y);
                line.setAttribute('x2', g.corner.x);
                line.setAttribute('y2', end.y);
            } else {
                line.setAttribute('x1', g.corner.x);
                line.setAttribute('y1', g.corner.y);
                line.setAttribute('x2', end.x);
                line.setAttribute('y2', g.corner.y);
            }
            line.classList.add('alignment-guide');
            line.setAttribute('stroke', canvas().reference);
            line.setAttribute('stroke-width', 1 / zoom);
            line.setAttribute('stroke-dasharray', `${6 / zoom} ${4 / zoom}`);
            line.setAttribute('pointer-events', 'none');
            floorPlanGroup.appendChild(line);
        }
    }
    
    function cancelDrawing() {
        // If we were drawing a wall and only the first point was placed, remove that corner
        if (drawingStartCorner && drawingStartCorner.walls && drawingStartCorner.walls.length === 0) {
            corners = corners.filter(c => c.id !== drawingStartCorner.id);
            redrawAll();
        }
        
        isDrawing = false;
        drawingStartCorner = null;
        wallDrawPendingStart = null;
        wallAim = wallEnd = wallAimHeld = null;
        closeLengthField();
        document.getElementById('selection-info').textContent = '';
        currentSnapTarget = null;
        removePreview();
        cornersLayer.querySelectorAll('.snap-target').forEach(el => el.classList.remove('snap-target'));
        removeWallSnapIndicator();
        removeMagneticIndicator();
        
        stopMeasuring();
        stopFlattening();
        stopSuggesting();

        // Also cancel door/window placement
        openingStartPoint = null;
        openingPress = null;
        removeOpeningPreview();

        // Cancel curve fillet in progress
        curvePendingFirstPick = null;
        removeCurvePickMarkers();
    }
    
    function createRoomFromRect(start, end) {
        const x1 = Math.min(start.x, end.x);
        const y1 = Math.min(start.y, end.y);
        const x2 = Math.max(start.x, end.x);
        const y2 = Math.max(start.y, end.y);
        
        if (Math.abs(x2 - x1) < 20 || Math.abs(y2 - y1) < 20) return; // Too small

        // Single history entry for the whole room so undo removes it in one step
        addToHistory();

        const [tl, tr, br, bl] = [[x1, y1], [x2, y1], [x2, y2], [x1, y2]].map(([x, y]) => createCorner({ x, y }, { skipHistory: true }));
        addWalls([createWall(tl, tr), createWall(tr, br), createWall(br, bl), createWall(bl, tl)]);

        removePreview();
    }

    function createStairFromRect(start, end) {
        const x1 = Math.min(start.x, end.x);
        const y1 = Math.min(start.y, end.y);
        const x2 = Math.max(start.x, end.x);
        const y2 = Math.max(start.y, end.y);

        const w = x2 - x1;
        const h = y2 - y1;
        if (w < 20 || h < 20) { removePreview(); return; }

        const item = {
            id: 'furniture-' + Date.now(),
            typeId: 'stairs',
            name: 'Stairs',
            x: x1,
            y: y1,
            width: w,
            height: h,
            rotation: 0,
            direction: 'up'
        };
        const under = floorBelow(), top = under && stairsOver(item, under.plan.furniture || [], furniture);
        if (top) Object.assign(item, top);

        addToHistory();
        furniture.push(item);
        renderFurniture(item);
        removePreview();
        selectElement(item, 'furniture');
        if (top) showToast(`These go down to ${under.name}, matching the stairs there.`, 'info');
    }

    // Openings (doors/windows)
    function findNearestWall(pos) {
        let nearestWall = null;
        let minDist = Infinity;
        
        for (const wall of walls) {
            const dist = nearestOnWall(wall, pos).away;
            if (dist < minDist && dist < snapDistance()) {
                minDist = dist;
                nearestWall = wall;
            }
        }
        
        return nearestWall;
    }
    
    /**
     * Snap a door/window endpoint onto a wall: corner → mid-wall → nearest wall projection.
     * Returns { x, y, wall, projected } or null if not near any wall.
     */
    function resolveWallOpeningEndpoint(rawPos) {
        const corner = findNearbyCorner(rawPos);
        if (corner?.walls.length) {
            let bestWall = corner.walls[0];
            let bestDist = Infinity;
            for (const wall of corner.walls) {
                const d = nearestOnWall(wall, rawPos).away;
                if (d < bestDist) {
                    bestDist = d;
                    bestWall = wall;
                }
            }
            const proj = projectPointOnWall(bestWall, { x: corner.x, y: corner.y });
            return { x: proj.x, y: proj.y, wall: bestWall, projected: proj };
        }
        const nearestWall = findNearestWall(rawPos);
        if (nearestWall) {
            const proj = projectPointOnWall(nearestWall, rawPos);
            return { x: proj.x, y: proj.y, wall: nearestWall, projected: proj };
        }
        return null;
    }
    
    /** Snap a freeform door/window endpoint to corner, mid-wall, or grid. */
    function snapFreeformOpeningPoint(rawPos) {
        const corner = findNearbyCorner(rawPos);
        if (corner) {
            return { x: corner.x, y: corner.y };
        }
        const wallSnap = findSnapPointOnWall(rawPos, null);
        if (wallSnap) {
            return { x: wallSnap.point.x, y: wallSnap.point.y };
        }
        if (snapToGrid) {
            return gridPoint(rawPos);
        }
        return { x: rawPos.x, y: rawPos.y };
    }
    
    function pointToLineDistance(point, lineStart, lineEnd) {
        const A = point.x - lineStart.x;
        const B = point.y - lineStart.y;
        const C = lineEnd.x - lineStart.x;
        const D = lineEnd.y - lineStart.y;
        
        const dot = A * C + B * D;
        const lenSq = C * C + D * D;
        let param = -1;
        
        if (lenSq !== 0) param = dot / lenSq;
        
        let xx, yy;
        
        if (param < 0) {
            xx = lineStart.x;
            yy = lineStart.y;
        } else if (param > 1) {
            xx = lineEnd.x;
            yy = lineEnd.y;
        } else {
            xx = lineStart.x + param * C;
            yy = lineStart.y + param * D;
        }
        
        const dx = point.x - xx;
        const dy = point.y - yy;
        
        return Math.sqrt(dx * dx + dy * dy);
    }
    
    /** The kind of door the Door tool places: whichever was last picked for it. */
    let newDoorKind = 'swing';
    const newDoor = () => (newDoorKind === 'swing' ? {} : newDoorKind === 'double' ? { double: true } : { kind: newDoorKind });

    /** What the tool in hand places, as in "a window". */
    const openingName = () => (currentTool === 'door' ? (newDoorKind === 'open' ? 'an opening' : `a ${DOOR_KINDS[newDoorKind].name.toLowerCase()}`) : currentTool === 'garage' ? 'a garage door' : 'a window');

    /** Where a standard door or window goes on `wall` at `projected`: its width and ends, or null if there's no room. */
    function standardOpening(wall, projected, type) {
        const line = alongWall(wall), length = line.long;
        // Clear of the walls it meets at each end
        const clear = (corner) => Math.max(0, ...corner.walls.filter(w => w !== wall).map(w => thicknessOf(w) / 2));
        const width = standardOpeningFeet(type, unit, newDoorKind) * scale, across = openingOn(wall, { position: projected.t, width }, line);
        const spot = openingSpot({
            from: clear(wall.start),
            to: length - clear(wall.end),
            taken: wall.openings.map(o => openingOn(wall, o, line)),
            at: projected.t * length,
            width: across.to - across.from, // a little more than its width, around a curve
        });
        if (!spot) return null;
        const point = (along) => ({ ...line.at(along / length), t: along / length });
        const start = point(spot.center - spot.width / 2), end = point(spot.center + spot.width / 2), wide = Math.hypot(end.x - start.x, end.y - start.y);
        // Further along a curve the same stretch of it is a hair wider or narrower
        return { start, end, width: Math.abs(wide - width) < width * 0.02 ? width : wide };
    }

    /** The one dragged out from `start` to `end` on a wall: its width and ends, or null if there's no room. It stops at the next one. */
    function draggedOpening(wall, start, end) {
        const line = alongWall(wall), to = openingBetween(wall, start.t, end.t, scale);
        if (!to) return null;
        const { from, to: until } = openingOn(wall, to, line), [a, b] = [from, until].map(along => ({ ...line.at(along / line.long), t: along / line.long }));
        return { start: a, end: b, width: to.width };
    }

    /** Show the door or window that letting go here would place: a standard one, or as wide as it's dragged. */
    function previewOnWall({ wall, projected }, end) {
        const spot = end ? draggedOpening(wall, projected, end) : standardOpening(wall, projected, currentTool);
        if (spot) showWallOpeningPreview(wall, spot.start, spot.end, currentTool);
        else removeOpeningPreview();
        document.getElementById('selection-info').textContent = spot ? (end ? '' : 'Drag to set the width') : `No room for ${openingName()}`;
    }

    function clearOpeningHover() {
        removeOpeningPreview();
        document.getElementById('selection-info').textContent = '';
    }

    /** Where along the pressed wall the pointer has been dragged to, or null while it's still a click. */
    function openingDragEnd(e) {
        const { wall, x, y } = openingPress;
        if (Math.hypot(e.clientX - x, e.clientY - y) < 6) return null;
        const pos = getMousePos(e, true), resolved = resolveWallOpeningEndpoint(pos);
        return resolved?.wall === wall ? resolved.projected : projectPointOnWall(wall, pos);
    }

    /** Let go of a press on a wall: place the door or window. */
    function finishOpeningPress(e) {
        const { wall, projected } = openingPress;
        const end = openingDragEnd(e);
        const spot = end ? draggedOpening(wall, projected, end) : standardOpening(wall, projected, currentTool);
        openingPress = null;
        if (!spot) {
            // Small and touch screens have no line under the plan to say so
            if (!document.getElementById('selection-info').getClientRects().length) showToast(`No room for ${openingName()} here.`, 'info');
            return;
        }
        clearOpeningHover();
        placeOpeningBetweenPoints(wall, spot.start, spot.end, currentTool, spot.width);
    }

    /** The far end of a door or window drawn off the walls. */
    function freeformEnd(rawPos, resolved) {
        const end = resolved ? { x: resolved.x, y: resolved.y } : snapFreeformOpeningPoint(rawPos);
        return snapToGrid ? applyDrawingSnaps({ ...openingStartPoint, walls: [] }, end) : end;
    }

    // Project a point onto a wall line and return the projected point
    function projectPointOnWall(wall, pos) {
        if (wall.control) return nearestOnWall(wall, pos);
        const wallLength = Math.sqrt((wall.end.x - wall.start.x) ** 2 + (wall.end.y - wall.start.y) ** 2);
        const dx = (wall.end.x - wall.start.x) / wallLength;
        const dy = (wall.end.y - wall.start.y) / wallLength;
        
        // Calculate t parameter (how far along the wall)
        const t = ((pos.x - wall.start.x) * dx + (pos.y - wall.start.y) * dy) / wallLength;
        const clampedT = Math.max(0, Math.min(1, t));
        
        return {
            x: wall.start.x + clampedT * (wall.end.x - wall.start.x),
            y: wall.start.y + clampedT * (wall.end.y - wall.start.y),
            t: clampedT
        };
    }
    
    /** Slide doors and windows along their walls, up to the next one. Those moved together go in turn, the one in front first. */
    function slideWallOpenings(moving, dx, dy) {
        for (const wall of new Set(moving.map(m => m.wall))) {
            const line = alongWall(wall), to = moving.filter(m => m.wall === wall).map(({ opening }) => {
                const { x, y } = line.at(opening.position);
                return { opening, t: projectPointOnWall(wall, { x: x + dx, y: y + dy }).t };
            });
            const ahead = Math.sign(to.reduce((sum, { opening, t }) => sum + t - opening.position, 0));
            to.sort((a, b) => ahead * (b.opening.position - a.opening.position));
            for (const { opening, t } of to) opening.position = slideOpening(wall, opening, t, line);
        }
    }
    
    /** Move a freeform opening by translation. */
    function slideFreeformOpeningByDelta(opening, dx, dy) {
        opening.start.x += dx;
        opening.start.y += dy;
        opening.end.x += dx;
        opening.end.y += dy;
    }
    
    function openingMarkerColor(type) {
        if (type === 'door') return canvas().door;
        if (type === 'garage') return canvas().garage;
        return canvas().window;
    }

    // Show a marker at the start point when placing door/window
    function showOpeningStartMarker(point) {
        removeOpeningPreview();
        
        const marker = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        marker.setAttribute('cx', point.x);
        marker.setAttribute('cy', point.y);
        marker.setAttribute('r', 6);
        marker.setAttribute('fill', openingMarkerColor(currentTool));
        marker.setAttribute('stroke', canvas().ink);
        marker.setAttribute('stroke-width', '2');
        marker.classList.add('opening-preview', 'opening-start-marker');
        
        wallsLayer.appendChild(marker);
        openingPreview = marker;
    }
    
    // Show preview of door/window between start and current position
    function showOpeningPreview(wall, startPoint, endPoint, type) {
        removeOpeningPreview();
        
        const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        group.classList.add('opening-preview');
        
        // Draw start marker
        const startMarker = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        startMarker.setAttribute('cx', startPoint.x);
        startMarker.setAttribute('cy', startPoint.y);
        startMarker.setAttribute('r', 5);
        startMarker.setAttribute('fill', openingMarkerColor(type));
        startMarker.setAttribute('stroke', canvas().ink);
        startMarker.setAttribute('stroke-width', '1');
        group.appendChild(startMarker);
        
        // Draw end marker
        const endMarker = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        endMarker.setAttribute('cx', endPoint.x);
        endMarker.setAttribute('cy', endPoint.y);
        endMarker.setAttribute('r', 5);
        endMarker.setAttribute('fill', openingMarkerColor(type));
        endMarker.setAttribute('stroke', canvas().ink);
        endMarker.setAttribute('stroke-width', '1');
        group.appendChild(endMarker);
        
        // Draw preview line between points
        const previewLine = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        previewLine.setAttribute('x1', startPoint.x);
        previewLine.setAttribute('y1', startPoint.y);
        previewLine.setAttribute('x2', endPoint.x);
        previewLine.setAttribute('y2', endPoint.y);
        previewLine.setAttribute('stroke', openingMarkerColor(type));
        previewLine.setAttribute('stroke-width', wallThickness);
        previewLine.setAttribute('stroke-linecap', 'round');
        previewLine.setAttribute('opacity', '0.7');
        group.appendChild(previewLine);
        
        // Show width dimension
        const width = Math.sqrt((endPoint.x - startPoint.x) ** 2 + (endPoint.y - startPoint.y) ** 2);
        const midX = (startPoint.x + endPoint.x) / 2;
        const midY = (startPoint.y + endPoint.y) / 2;
        
        const label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        label.setAttribute('x', midX);
        label.setAttribute('y', midY - 15);
        label.setAttribute('text-anchor', 'middle');
        label.setAttribute('font-size', '12');
        label.setAttribute('fill', canvas().ink);
        label.textContent = formatDimension(width);
        group.appendChild(label);
        
        wallsLayer.appendChild(group);
        openingPreview = group;
    }
    
    function removeOpeningPreview() {
        if (openingPreview) {
            openingPreview.remove();
            openingPreview = null;
        }
        // Also remove any stray preview elements
        wallsLayer.querySelectorAll('.opening-preview').forEach(el => el.remove());
    }
    
    // Show preview for wall-attached opening placement
    function showWallOpeningPreview(wall, startPoint, endPoint, type) {
        removeOpeningPreview();
        const wallThickness = thicknessOf(wall);
        
        const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        group.classList.add('opening-preview');
        group.setAttribute('opacity', '0.7');
        
        // Calculate the positions along the wall
        const startX = startPoint.x;
        const startY = startPoint.y;
        const endX = endPoint.x;
        const endY = endPoint.y;
        
        const width = Math.sqrt((endX - startX) ** 2 + (endY - startY) ** 2);
        const centerX = (startX + endX) / 2;
        const centerY = (startY + endY) / 2;
        
        // Which way the wall goes there
        const line = alongWall(wall), share = (startPoint.t + endPoint.t) / 2, forward = endPoint.t < startPoint.t ? -1 : 1;
        const { dx: wallDx, dy: wallDy } = width > 1 ? { dx: (endX - startX) * forward / width, dy: (endY - startY) * forward / width } : line.at(share);
        const wallLen = 1;
        const perpX = -wallDy / wallLen;
        const perpY = wallDx / wallLen;
        
        if (type === 'door') {
            const onWall = group.appendChild(document.createElementNS('http://www.w3.org/2000/svg', 'g'));
            onWall.setAttribute('transform', `translate(${centerX}, ${centerY}) rotate(${Math.atan2(wallDy, wallDx) * 180 / Math.PI})`);
            const door = newDoor(), at = share * line.long;
            drawDoorFrame(onWall, door, width, wallThickness + 2);
            drawDoor(onWall, door, width, wallThickness, { arc: DOOR_ARC, line: 2, ...clearOfOpenings(wall, at) });
        } else if (type === 'garage') {
            const rect = document.createElementNS('http://www.w3.org/2000/svg', 'line');
            rect.setAttribute('x1', startX);
            rect.setAttribute('y1', startY);
            rect.setAttribute('x2', endX);
            rect.setAttribute('y2', endY);
            rect.setAttribute('stroke', canvas().garage);
            rect.setAttribute('stroke-width', wallThickness + 2);
            rect.setAttribute('stroke-linecap', 'round');
            rect.setAttribute('stroke-dasharray', '3 2');
            group.appendChild(rect);
        } else {
            // Window preview
            const rect = document.createElementNS('http://www.w3.org/2000/svg', 'line');
            rect.setAttribute('x1', startX);
            rect.setAttribute('y1', startY);
            rect.setAttribute('x2', endX);
            rect.setAttribute('y2', endY);
            rect.setAttribute('stroke', canvas().window);
            rect.setAttribute('stroke-width', wallThickness + 2);
            rect.setAttribute('stroke-linecap', 'round');
            group.appendChild(rect);
            
            // Window frame lines
            const frame1 = document.createElementNS('http://www.w3.org/2000/svg', 'line');
            frame1.setAttribute('x1', startX + perpX * wallThickness/2);
            frame1.setAttribute('y1', startY + perpY * wallThickness/2);
            frame1.setAttribute('x2', endX + perpX * wallThickness/2);
            frame1.setAttribute('y2', endY + perpY * wallThickness/2);
            frame1.setAttribute('stroke', canvas().windowFrame);
            frame1.setAttribute('stroke-width', '2');
            group.appendChild(frame1);
            
            const frame2 = document.createElementNS('http://www.w3.org/2000/svg', 'line');
            frame2.setAttribute('x1', startX - perpX * wallThickness/2);
            frame2.setAttribute('y1', startY - perpY * wallThickness/2);
            frame2.setAttribute('x2', endX - perpX * wallThickness/2);
            frame2.setAttribute('y2', endY - perpY * wallThickness/2);
            frame2.setAttribute('stroke', canvas().windowFrame);
            frame2.setAttribute('stroke-width', '2');
            group.appendChild(frame2);
        }
        
        // Show dimension
        const dimLabel = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        // The door swings to one side of the wall; its width goes on the other, the same size on screen at any zoom
        const away = 22 / zoom + wallThickness / 2;
        dimLabel.setAttribute('x', centerX + perpX * away);
        dimLabel.setAttribute('y', centerY + perpY * away);
        dimLabel.setAttribute('text-anchor', 'middle');
        dimLabel.setAttribute('dominant-baseline', 'central');
        dimLabel.setAttribute('font-size', 14 / zoom);
        dimLabel.setAttribute('fill', canvas().ink);
        dimLabel.textContent = formatDimension(width / scale);
        group.appendChild(dimLabel);
        
        // Start and end markers
        const startMarker = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        startMarker.setAttribute('cx', startX);
        startMarker.setAttribute('cy', startY);
        startMarker.setAttribute('r', 4);
        startMarker.setAttribute('fill', openingMarkerColor(type));
        startMarker.setAttribute('stroke', canvas().ink);
        group.appendChild(startMarker);
        
        const endMarker = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        endMarker.setAttribute('cx', endX);
        endMarker.setAttribute('cy', endY);
        endMarker.setAttribute('r', 4);
        endMarker.setAttribute('fill', openingMarkerColor(type));
        endMarker.setAttribute('stroke', canvas().ink);
        group.appendChild(endMarker);
        
        wallsLayer.appendChild(group);
        openingPreview = group;
    }
    
    // Show preview for freeform door/window placement
    function showFreeformOpeningPreview(start, end, type) {
        removeOpeningPreview();
        
        const dx = end.x - start.x;
        const dy = end.y - start.y;
        const length = Math.sqrt(dx * dx + dy * dy);
        const angle = Math.atan2(dy, dx) * 180 / Math.PI;
        
        const centerX = (start.x + end.x) / 2;
        const centerY = (start.y + end.y) / 2;
        
        const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        group.classList.add('opening-preview');
        group.setAttribute('transform', `translate(${centerX}, ${centerY}) rotate(${angle})`);
        group.setAttribute('opacity', '0.6');
        
        const halfLength = length / 2;
        
        if (type === 'door') {
            drawDoorFrame(group, newDoor(), length, wallThickness);
            drawDoor(group, newDoor(), length, wallThickness, { arc: DOOR_ARC, line: 3 });
        } else {
            // Window preview
            const windowRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
            windowRect.setAttribute('x', -halfLength);
            windowRect.setAttribute('y', -wallThickness / 2);
            windowRect.setAttribute('width', length);
            windowRect.setAttribute('height', wallThickness);
            windowRect.setAttribute('fill', canvas().window);
            windowRect.setAttribute('stroke', canvas().windowFrame);
            windowRect.setAttribute('stroke-width', '2');
            group.appendChild(windowRect);
        }
        
        // Show dimension
        const dimLabel = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        dimLabel.setAttribute('x', 0);
        dimLabel.setAttribute('y', -20);
        dimLabel.setAttribute('text-anchor', 'middle');
        dimLabel.setAttribute('font-size', '12');
        dimLabel.setAttribute('fill', canvas().ink);
        dimLabel.setAttribute('transform', `rotate(${-angle})`);
        dimLabel.textContent = formatDimension(length / scale);
        group.appendChild(dimLabel);
        
        // Start and end markers
        const startMarker = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        startMarker.setAttribute('cx', -halfLength);
        startMarker.setAttribute('cy', 0);
        startMarker.setAttribute('r', 4);
        startMarker.setAttribute('fill', openingMarkerColor(type));
        startMarker.setAttribute('stroke', canvas().ink);
        group.appendChild(startMarker);
        
        const endMarker = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        endMarker.setAttribute('cx', halfLength);
        endMarker.setAttribute('cy', 0);
        endMarker.setAttribute('r', 4);
        endMarker.setAttribute('fill', openingMarkerColor(type));
        endMarker.setAttribute('stroke', canvas().ink);
        group.appendChild(endMarker);
        
        wallsLayer.appendChild(group);
        openingPreview = group;
    }
    
    // Find a wall that connects two corners
    function findWallBetweenCorners(corner1, corner2) {
        for (const wall of walls) {
            if ((wall.start === corner1 && wall.end === corner2) ||
                (wall.start === corner2 && wall.end === corner1)) {
                return wall;
            }
        }
        return null;
    }
    
    // Place an opening that spans the entire wall (minus small margins)
    function placeOpeningAcrossWall(wall, type) {
        const wallLength = Math.sqrt((wall.end.x - wall.start.x) ** 2 + (wall.end.y - wall.start.y) ** 2);
        
        // Leave small margins at each end (5% on each side)
        const margin = 0.05;
        const width = wallLength * (1 - 2 * margin);
        
        const opening = {
            id: type + '-' + Date.now(),
            type: type,
            position: 0.5, // Center of wall
            width: width
        };
        
        addToHistory();
        wall.openings.push(opening);
        redrawWalls();
    }
    
    // Create a freeform door/window (not attached to a wall)
    function createFreeformOpening(start, end, type) {
        addToHistory();
        
        const opening = {
            id: type + '-' + Date.now() + '-' + Math.random().toString(36).substr(2, 9),
            type: type,
            ...(type === 'door' ? newDoor() : {}),
            start: { x: start.x, y: start.y },
            end: { x: end.x, y: end.y }
        };
        
        freeformOpenings.push(opening);
        renderFreeformOpening(opening);
    }
    
    // Render a freeform door/window
    function renderFreeformOpening(opening) {
        const dx = opening.end.x - opening.start.x;
        const dy = opening.end.y - opening.start.y;
        const length = Math.sqrt(dx * dx + dy * dy);
        const angle = Math.atan2(dy, dx) * 180 / Math.PI;
        
        const centerX = (opening.start.x + opening.end.x) / 2;
        const centerY = (opening.start.y + opening.end.y) / 2;
        
        const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        group.classList.add('freeform-opening', `${opening.type}-element`);
        group.dataset.openingId = opening.id;
        group.setAttribute('transform', `translate(${centerX}, ${centerY}) rotate(${angle})`);
        
        const halfLength = length / 2;
        
        if (opening.type === 'door') {
            drawDoorFrame(group, opening, length, wallThickness);
            drawDoor(group, opening, length, wallThickness, { arc: DOOR_ARC, line: 3 });
        } else if (opening.type === 'garage') {
            const frame = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
            frame.setAttribute('x', -halfLength);
            frame.setAttribute('y', -wallThickness / 2);
            frame.setAttribute('width', length);
            frame.setAttribute('height', wallThickness);
            frame.setAttribute('fill', 'white');
            frame.setAttribute('stroke', canvas().garage);
            frame.setAttribute('stroke-width', 1.5);
            group.appendChild(frame);

            const panelCount = Math.max(4, Math.round(length / scale));
            const panelStep = length / panelCount;
            for (let i = 1; i < panelCount; i++) {
                const tick = document.createElementNS('http://www.w3.org/2000/svg', 'line');
                const x = -halfLength + i * panelStep;
                tick.setAttribute('x1', x);
                tick.setAttribute('y1', -wallThickness / 2);
                tick.setAttribute('x2', x);
                tick.setAttribute('y2', wallThickness / 2);
                tick.setAttribute('stroke', canvas().garage);
                tick.setAttribute('stroke-width', 0.8);
                group.appendChild(tick);
            }
        } else {
            // Window - double line with glass fill
            const windowRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
            windowRect.setAttribute('x', -halfLength);
            windowRect.setAttribute('y', -wallThickness / 2);
            windowRect.setAttribute('width', length);
            windowRect.setAttribute('height', wallThickness);
            windowRect.setAttribute('fill', canvas().window);
            windowRect.setAttribute('stroke', canvas().windowFrame);
            windowRect.setAttribute('stroke-width', '2');
            group.appendChild(windowRect);
            
            // Window frame center line
            const centerLine = document.createElementNS('http://www.w3.org/2000/svg', 'line');
            centerLine.setAttribute('x1', 0);
            centerLine.setAttribute('y1', -wallThickness / 2);
            centerLine.setAttribute('x2', 0);
            centerLine.setAttribute('y2', wallThickness / 2);
            centerLine.setAttribute('stroke', canvas().windowFrame);
            centerLine.setAttribute('stroke-width', '2');
            group.appendChild(centerLine);
        }
        
        wallsLayer.appendChild(group);
    }
    
    // Redraw all freeform openings
    function redrawFreeformOpenings() {
        // Remove existing freeform openings from DOM
        wallsLayer.querySelectorAll('.freeform-opening').forEach(el => el.remove());
        
        // Re-render each opening
        for (const opening of freeformOpenings) {
            renderFreeformOpening(opening);
        }
    }
    
    // Place an opening between two points on a wall
    function placeOpeningBetweenPoints(wall, startPoint, endPoint, type, exactly) {
        
        // Calculate positions along wall (0-1)
        const startT = startPoint.t;
        const endT = endPoint.t;
        
        // Make sure start is before end
        const minT = Math.min(startT, endT);
        const maxT = Math.max(startT, endT);
        
        // Calculate width in pixels (with a minimum of 1 foot)
        let width = exactly ?? Math.hypot(endPoint.x - startPoint.x, endPoint.y - startPoint.y);
        const minWidth = 1 * scale;
        if (width < minWidth) {
            width = minWidth;
        }
        
        // Center position (normalized)
        const centerT = (minT + maxT) / 2;
        
        const opening = {
            id: type + '-' + Date.now(),
            type: type,
            ...(type === 'door' ? newDoor() : {}),
            position: centerT,
            width: width
        };
        
        addToHistory();
        wall.openings.push(opening);
        redrawWalls();
    }
    
    const DOOR_ARC = { get stroke() { return canvas().door; }, 'stroke-width': 1, fill: 'none', 'stroke-dasharray': '4,2' };

    /** What a door with no gap in a wall is drawn on: a bar for one that swings, a box for the rest. */
    function drawDoorFrame(group, door, length, thickness) {
        const kind = doorKind(door), swings = kind === 'swing' || kind === 'double', half = length / 2;
        const frame = group.appendChild(document.createElementNS('http://www.w3.org/2000/svg', swings ? 'line' : 'rect'));
        const spot = swings
            ? { x1: -half, y1: 0, x2: half, y2: 0, stroke: canvas().door, 'stroke-width': thickness, 'stroke-linecap': 'round' }
            : { x: -half, y: -thickness / 2, width: length, height: thickness, fill: 'white', stroke: canvas().door, 'stroke-width': 1.5, ...(kind === 'open' ? { 'stroke-dasharray': '6,4' } : {}) };
        for (const [name, value] of Object.entries(spot)) frame.setAttribute(name, value);
    }

    /** How much bare wall there is before and after an opening, to the next one or the wall's end. */
    function clearBeside(wall, opening) {
        const line = alongWall(wall), own = openingOn(wall, opening, line), others = wall.openings.filter(o => o !== opening).map(o => openingOn(wall, o, line)), middle = (o) => o.from + o.to;
        const start = Math.max(0, ...others.filter(o => middle(o) <= middle(own)).map(o => o.to)), end = Math.min(line.long, ...others.filter(o => middle(o) > middle(own)).map(o => o.from));
        return [own.from - start, end - own.to].map(clear => Math.max(0, clear));
    }

    /** How far a wall goes either way of `at` before its end or another opening than `except`. */
    function clearOfOpenings(wall, at, except) {
        const line = alongWall(wall), length = line.long, others = wall.openings.filter(o => o !== except).map(o => { const { from, to } = openingOn(wall, o, line); return [from, to]; });
        const clear = { from: Math.max(0, ...others.map(([, to]) => to).filter(to => to <= at)) - at, to: Math.min(length, ...others.map(([start]) => start).filter(start => start >= at)) - at };
        if (!wall.control || !except) return clear;
        // A pocket is straight: only as far as the curve is still around it
        const { x, y, dx, dy, width } = openingOn(wall, except, line), inside = (along) => {
            const p = line.at((at + along) / length);
            return Math.abs((p.x - x) * dy - (p.y - y) * dx) < thicknessOf(wall) / 4;
        };
        const reach = (way, most) => { let along = width / 2; while (along < most && inside(way * along)) along += 2; return Math.min(along, Math.max(most, width / 2)); };
        return { from: -reach(-1, -clear.from), to: reach(1, clear.to) };
    }

    /** A door's leaves, and the arc or the pocket that goes with them, on its frame. `from` and `to` are how far the wall goes either way. */
    function drawDoor(group, opening, width, thickness, { arc, line, from = -width / 2, to = width / 2 }) {
        const shape = doorShape(opening, width, thickness, scale), within = (x) => Math.max(from, Math.min(to, x));
        const add = (parent, tag, attributes) => {
            const el = parent.appendChild(document.createElementNS('http://www.w3.org/2000/svg', tag));
            for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, value);
            return el;
        };
        if (shape.slot) {
            const [a, b] = shape.slot.map(within), high = thickness * 0.5;
            if (b - a > 1) add(group, 'rect', { class: 'door-slot', x: a, y: -high / 2, width: b - a, height: high });
        }
        // The other side of the wall
        const side = opening.swingInvert ? add(group, 'g', { transform: 'scale(1,-1)' }) : group;
        if (shape.arc) add(side, 'path', { d: shape.arc, ...arc });
        for (const [[x1, y1], [x2, y2]] of shape.lines) add(side, 'line', { x1: within(x1), y1, x2: within(x2), y2, stroke: canvas().door, 'stroke-width': line });
    }

    function renderOpening(wall, opening) {
        const wallThickness = thicknessOf(wall);
        const { x: centerX, y: centerY, dx, dy, width } = openingOn(wall, opening);
        const wallAngle = Math.atan2(dy, dx) * 180 / Math.PI;
        const halfWidth = width / 2;
        const hitPadding = Math.max(8, wallThickness), [before, after] = clearBeside(wall, opening).map(clear => Math.min(hitPadding, clear / 3));

        // What takes a click: a little more than it is, but most of the wall beside it is left to the wall
        const hitRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        for (const [name, value] of Object.entries({ x: -halfWidth - before, y: -wallThickness / 2 - hitPadding, width: width + before + after, height: wallThickness + hitPadding * 2, fill: 'transparent', 'pointer-events': 'all' })) hitRect.setAttribute(name, value);
        
        if (opening.type === 'door') {
            // Draw door opening (gap in wall with swing arc)
            const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
            group.classList.add('door-element');
            group.dataset.wallId = wall.id;
            group.dataset.openingId = opening.id;
            group.setAttribute('transform', `translate(${centerX}, ${centerY}) rotate(${wallAngle})`);
            
            group.appendChild(hitRect);
            
            // Door frame (white rectangle to cover wall) - drawn in local coordinates
            const frame = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
            frame.setAttribute('x', -halfWidth);
            frame.setAttribute('y', -wallThickness / 2 - 1);
            frame.setAttribute('width', width);
            frame.setAttribute('height', wallThickness + 2);
            frame.classList.add('door-frame');
            group.appendChild(frame);
            
            if (doorKind(opening) === 'open') frame.setAttribute('stroke-dasharray', '6,4'); // only the wall above it
            // A pocket is only as deep as there's wall for it
            drawDoor(group, opening, width, wallThickness, { arc: { class: 'door-swing' }, line: 2, ...clearOfOpenings(wall, opening.position * wallLengthOf(wall), opening) });

            wallsLayer.appendChild(group);
            
        } else if (opening.type === 'garage') {
            const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
            group.classList.add('garage-element');
            group.dataset.wallId = wall.id;
            group.dataset.openingId = opening.id;
            group.setAttribute('transform', `translate(${centerX}, ${centerY}) rotate(${wallAngle})`);

            group.appendChild(hitRect);

            // Frame (cover wall)
            const frame = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
            frame.setAttribute('x', -halfWidth);
            frame.setAttribute('y', -wallThickness / 2);
            frame.setAttribute('width', width);
            frame.setAttribute('height', wallThickness);
            frame.setAttribute('class', 'garage-frame');
            frame.setAttribute('fill', 'white');
            frame.setAttribute('stroke', canvas().ink);
            frame.setAttribute('stroke-width', 1);
            group.appendChild(frame);

            // Segmented panels — vertical tick marks along the opening
            const panelCount = Math.max(4, Math.round(width / scale));
            const panelStep = width / panelCount;
            for (let i = 1; i < panelCount; i++) {
                const tick = document.createElementNS('http://www.w3.org/2000/svg', 'line');
                const x = -halfWidth + i * panelStep;
                tick.setAttribute('x1', x);
                tick.setAttribute('y1', -wallThickness / 2);
                tick.setAttribute('x2', x);
                tick.setAttribute('y2', wallThickness / 2);
                tick.setAttribute('stroke', canvas().inkMuted);
                tick.setAttribute('stroke-width', 0.6);
                group.appendChild(tick);
            }

            wallsLayer.appendChild(group);

        } else if (opening.type === 'window') {
            // Draw window (light blue rectangle)
            const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
            group.classList.add('window-element');
            group.dataset.wallId = wall.id;
            group.dataset.openingId = opening.id;
            group.setAttribute('transform', `translate(${centerX}, ${centerY}) rotate(${wallAngle})`);
            
            group.appendChild(hitRect);
            
            // Window frame - drawn in local coordinates
            const frame = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
            frame.setAttribute('x', -halfWidth);
            frame.setAttribute('y', -wallThickness / 2);
            frame.setAttribute('width', width);
            frame.setAttribute('height', wallThickness);
            frame.classList.add('window-frame');
            group.appendChild(frame);
            
            // Center mullion (vertical line through center of window)
            const mullion = document.createElementNS('http://www.w3.org/2000/svg', 'line');
            mullion.setAttribute('x1', 0);
            mullion.setAttribute('y1', -wallThickness / 2);
            mullion.setAttribute('x2', 0);
            mullion.setAttribute('y2', wallThickness / 2);
            mullion.classList.add('window-mullion');
            group.appendChild(mullion);
            
            wallsLayer.appendChild(group);
        }
    }
    
    // Dimensions
    const LENGTH_PX = 15; // on screen, at any zoom
    const EXPORT_LENGTHS = [33, 24, 17]; // on the plan, in exports: smaller where there's less space

    function redrawDimensions() {
        dimensionsLayer.innerHTML = '';
        if (showDimensions) drawLengths([LENGTH_PX / zoom], dimensionsLayer, roomsLayer);
    }

    /** Wall lengths and rooms' names go around furniture and doors, so they're placed again once any of those has changed. */
    function followDimensions() {
        let due = 0;
        const watch = new MutationObserver(() => { due ||= requestAnimationFrame(() => { due = 0; sizeRoomText(roomsLayer, zoom); redrawDimensions(); }); });
        for (const layer of [wallsLayer, furnitureLayer, labelsLayer]) watch.observe(layer, { childList: true, subtree: true, attributes: true, attributeFilter: ['transform', 'x', 'y'] });
    }

    /** Every wall's length that has space for it at one of the `sizes`, the longest walls choosing first, and the whole building's. */
    function drawLengths(sizes, layer, rooms) {
        const taken = [...rooms.querySelectorAll('.room-name-label, .room-area-label')].map(text => (
            textBox({ x: +text.getAttribute('x'), y: +text.getAttribute('y'), text: text.textContent }, parseFloat(text.style.fontSize))));
        const things = thingBoxes(), solids = solidSpaces(), lengths = [], edges = new Map(walls.map(w => [w, wallEdges([w], thicknessOf)]));
        const lines = new Map(walls.map(w => [w, alongWall(w)]));
        for (const wall of [...walls].sort((a, b) => lines.get(b).long - lines.get(a).long)) {
            for (const size of sizes) {
                const spot = wallLengthSpots(wall, lines.get(wall), size).find(s => {
                    const box = textBox(s, size), hit = (t) => boxesMeet(box, t);
                    return !solids.some(({ points }) => pointInPolygon(s.x, s.y, points)) && !taken.some(hit) && !lengths.some(hit) && !things.some(hit) && !walls.some(w => (w !== wall || w.control) && edges.get(w).some(e => edgeCrosses(e, box)));
                });
                if (!spot) continue;
                lengths.push(textBox(spot, size));
                drawLength(spot, size, layer);
                break;
            }
        }
        drawOverall(sizes[0], layer, [...lengths, ...things]);
    }

    /** What text has to keep off. A rug can be written on. */
    const thingBoxes = () => [...openDoors(), ...furniture.filter(f => !isRug(f.typeId)).map(furnitureBox), ...labels.map(l => textBox(l, 14))];

    const openDoors = () => doorBoxes(walls, freeformOpenings, { perFoot: scale, thickness: wallThickness });

    /** The whole building's width below it and depth to its left, each on a line clear of what's drawn there (`boxes`). */
    function drawOverall(size, layer, boxes) {
        for (const { long, lines, x, y, turned } of overallLines(building, { half: Math.max(...walls.map(thicknessOf)) / 2, boxes, size })) {
            const text = formatDimension(long / scale);
            if (text.length * size * 0.6 > long) continue; // no space for it until you zoom in
            for (const ends of lines) {
                const el = document.createElementNS('http://www.w3.org/2000/svg', 'line');
                for (const [name, value] of Object.entries(ends)) el.setAttribute(name, value);
                el.classList.add('dimension-line');
                layer.appendChild(el);
            }
            const el = drawLength({ x, y, text }, size, layer);
            el.classList.add('dimension-text--overall');
            if (turned) el.setAttribute('transform', `rotate(-90 ${x} ${y})`);
        }
    }

    /** About where text centered on a point is (a letter is a bit over half as wide as it's tall). */
    function textBox({ x, y, text }, size) {
        const w = text.length * size * 0.28, h = size * 0.55;
        return { left: x - w, right: x + w, top: y - h, bottom: y + h };
    }

    /**
     * A wall's length (around the curve, if it's curved) and the places for it beside the wall, best first: on the side
     * away from the middle of the plan before the other, and halfway along it before nearer an end.
     */
    function wallLengthSpots(wall, { long, at }, size) {
        if (!long) return [];
        const mid = at(0.5), center = getWallsCenter();
        const text = formatDimension(long / scale), half = thicknessOf(wall) / 2;
        const inward = -mid.dy * (center.x - mid.x) + mid.dx * (center.y - mid.y) > 0;
        return (inward ? [-1, 1] : [1, -1]).flatMap(side => [0.5, 0.35, 0.65, 0.2, 0.8].map(share => {
            const { x, y, dx, dy } = at(share);
            return { text, x: x - side * dy * (half + size * (8 + text.length * 9) / 33), y: y + side * dx * (half + size * 24 / 33) };
        }));
    }

    function drawLength(spot, size, layer) {
        if (!spot) return;
        const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        text.setAttribute('x', spot.x);
        text.setAttribute('y', spot.y);
        text.setAttribute('text-anchor', 'middle');
        text.setAttribute('dominant-baseline', 'middle');
        text.setAttribute('font-size', size);
        text.classList.add('dimension-text');
        text.textContent = spot.text;
        return layer.appendChild(text);
    }
    
    function getWallsCenter() {
        if (walls.length === 0) return { x: 0, y: 0 };
        
        let sumX = 0, sumY = 0, count = 0;
        for (const wall of walls) {
            sumX += wall.start.x + wall.end.x;
            sumY += wall.start.y + wall.end.y;
            count += 2;
        }
        return { x: sumX / count, y: sumY / count };
    }
    
    /** Feet as text in the chosen unit. */
    const formatDimension = (feet) => formatLength(feet, unit);
    
    function getFurnitureIcon(item) {
        if (item.pieces) return setPicture(item, furnitureLibrary, furnitureAssetUrl);
        return `<img src="${furnitureAssetUrl(item.id)}" alt="${item.name}" width="44" height="44" style="object-fit:contain">`;
    }
    
    // Furniture
    function updateFurnitureGrid() {
        // Get all active categories
        const activeCategories = Array.from(document.querySelectorAll('.category-btn.active'))
            .map(btn => btn.dataset.category);
        
        // Get search term
        const searchTerm = document.getElementById('furniture-search')?.value || '';
        
        populateFurnitureGrid(activeCategories, searchTerm);
    }
    
    function populateFurnitureGrid(categories, searchTerm = '') {
        const grid = document.getElementById('furniture-grid');
        if (!grid) return;
        
        grid.innerHTML = '';
        
        // A search looks in every room, whichever are picked
        const searching = !!searchTerm.trim(), showAll = searching || !categories?.length;
        document.querySelector('.furniture-categories').classList.toggle('is-searching', searching);
        
        const found = searchFurniture(searchTerm, furnitureLibrary, FURNITURE_SETS);
        const shown = (item) => showAll || categories.includes(item.category);
        const pieces = found.pieces.filter(shown), sets = found.sets.filter(shown);
        // Looking for a chair, a chair comes before the sets with chairs in them
        const filteredItems = searching ? [...pieces, ...sets] : [...sets, ...pieces];

        if (!filteredItems.length) {
            grid.appendChild(emptyStateElement(furnitureEmpty({ query: searchTerm }), onFurnitureEmptyAction, { compact: true }));
            return;
        }
        
        for (const item of filteredItems) {
            if (sets.length && (item === sets[0] || item === pieces[0])) {
                const title = document.createElement('h4');
                title.className = 'furniture-grid-title';
                title.textContent = item.pieces ? 'Sets' : 'Single pieces';
                grid.appendChild(title);
            }
            const div = document.createElement('div');
            div.className = item.pieces ? 'furniture-item is-set' : 'furniture-item';
            div.draggable = true;
            div.dataset.furnitureType = item.id;
            
            div.innerHTML = `
                <div class="furniture-preview">${getFurnitureIcon(item)}</div>
                <span>${item.name}</span>
            `;
            div.dataset.tooltip = item.name;
            div.tabIndex = 0;
            div.setAttribute('role', 'button');
            div.addEventListener('keydown', (e) => {
                if (e.key !== 'Enter' && e.key !== ' ') return;
                e.preventDefault();
                e.stopPropagation();
                div.click();
            });
            div.setAttribute('aria-label', `Add ${item.name} to the plan: click, or drag it where it goes`);
            
            div.addEventListener('dragstart', (e) => {
                if (window.__decoraitHasSubscription !== true) {
                    e.preventDefault();
                    if (typeof window.__decoraitShowSubscribeModal === 'function') window.__decoraitShowSubscribeModal();
                    return;
                }
                e.dataTransfer.setData('furnitureType', item.id);
                e.dataTransfer.setDragImage(NO_PICTURE, 0, 0); // it's drawn at its real size on the plan instead
                carryNewPiece(item, div.querySelector('img, svg'), e);
            });
            div.addEventListener('dragend', () => { letGoOfNewPiece(); if (!isPhoneLayout() && selectedElements.length) browseFurniture(); });

            div.addEventListener('click', (e) => {
                if (window.__decoraitHasSubscription !== true) {
                    e.stopPropagation();
                    if (typeof window.__decoraitShowSubscribeModal === 'function') window.__decoraitShowSubscribeModal();
                    return;
                }
                // Add furniture at center of visible canvas area
                const wrapper = document.getElementById('layout-canvas-wrapper');
                const centerX = (wrapper.clientWidth / 2 - panOffset.x) / zoom;
                const centerY = (wrapper.clientHeight / 2 - panOffset.y) / zoom;
                // Selected as it's added, with the select tool, to be moved or adjusted
                addFurniture(item.id, centerX, centerY);
                // On a phone the sheet covers the middle of the plan: close it
                // so the new piece is in view.
                if (isPhoneLayout()) setFurnitureSheetOpen(false);
                else browseFurniture(); // the list stays, for the next one
            });
            
            grid.appendChild(div);
        }
    }
    
    /** A phone on its side: wide enough for the desktop layout, but short. */
    function isShortTouchScreen() {
        return !isPhoneLayout()
            && window.matchMedia?.('(max-height: 500px) and (pointer: coarse)').matches === true;
    }

    /** Matches the phone layout in styles.css (max-width: 768px). */
    function isPhoneLayout() {
        return window.matchMedia?.('(max-width: 768px)').matches === true;
    }

    /** The list of furniture is up though something is picked on the plan: it was just added, or more is wanted for the room. */
    let browsing = false;

    /** The panel on the right: what's picked on the plan or, if nothing is, the furniture to add. On a phone, what's picked is in place of the tools. */
    function showPicked() {
        const panel = document.getElementById('furniture-panel'), picked = panel.querySelector('.inspector:not(.hidden)');
        if (!picked) browsing = false;
        const on = !!picked && !browsing;
        if (on !== panel.classList.contains('is-inspecting')) document.getElementById('furniture-panel-body').scrollTop = 0;
        panel.classList.toggle('is-inspecting', on);
        if (!on) setEditing(false);
        document.getElementById('added-piece').hidden = !picked || !browsing;
        if (picked && browsing) document.getElementById('added-piece-text').textContent = chosenRoom ? `Adding to ${roomNames[chosenRoom] || 'this room'}` : `Edit ${document.getElementById('property-item-name').textContent}`;
    }

    function browseFurniture() {
        browsing = true;
        showPicked();
    }

    /** Phones: the rest of what can be changed about what's picked, under its buttons. */
    function setEditing(open) {
        document.getElementById('furniture-panel').classList.toggle('is-editing', open);
        document.querySelectorAll('[data-inspector-edit]').forEach(b => b.setAttribute('aria-expanded', String(open)));
    }

    function initFurniturePanel() {
        const panel = document.getElementById('furniture-panel');
        document.getElementById('furniture-sheet-toggle').addEventListener('click', () => setFurnitureSheetOpen(!panel.classList.contains('is-sheet-open')));
        document.getElementById('furniture-sheet-close').addEventListener('click', () => setFurnitureSheetOpen(false));
        document.getElementById('added-piece').addEventListener('click', () => { browsing = false; showPicked(); });
        panel.querySelectorAll('[data-inspector-done]').forEach(b => b.addEventListener('click', deselectAll));
        panel.querySelectorAll('[data-inspector-edit]').forEach(b => b.addEventListener('click', () => setEditing(!panel.classList.contains('is-editing'))));
        // Pressing on the plan is about what's there
        const canvasWrapper = document.getElementById('layout-canvas-wrapper');
        for (const press of ['mousedown', 'touchstart']) {
            canvasWrapper.addEventListener(press, (e) => {
                if (!e.target.closest('#layout-svg')) return;
                setEditing(false);
                if (browsing) { browsing = false; showPicked(); }
            }, { capture: true, passive: true });
        }
    }

    // ── Menus: the plan's, Render, Export and, on a phone, More ──
    const MENUS = [['plan-menu-btn', 'plan-menu'], ['layout-render-btn', 'render-menu'], ['layout-export-btn', 'export-menu'], ['more-menu-btn', 'more-menu']];

    /** Close whatever is open over the editor. @returns {boolean} whether anything was */
    function closeMenus() {
        const open = MENUS.filter(([, id]) => !document.getElementById(id).hidden);
        for (const [button, id] of open) {
            document.getElementById(id).hidden = true;
            document.getElementById(button).setAttribute('aria-expanded', 'false');
        }
        layoutEditorScreen.classList.remove('is-menu-open');
        return open.length > 0;
    }

    function initMenus() {
        for (const [buttonId, id] of MENUS) {
            const button = document.getElementById(buttonId), menu = document.getElementById(id);
            button.addEventListener('click', () => {
                if (button.getAttribute('data-subscription-locked') === '1') { window.__decoraitShowSubscribeModal?.(); return; }
                const open = menu.hidden;
                closeMenus();
                if (!open) return;
                setFloorsOpen(false);
                if (id === 'export-menu') showPaper();
                const bar = menu.parentElement;
                menu.style.setProperty('--end', `${bar.getBoundingClientRect().right - button.getBoundingClientRect().right}px`);
                menu.hidden = false;
                menu.scrollTop = 0;
                button.setAttribute('aria-expanded', 'true');
                layoutEditorScreen.classList.add('is-menu-open');
            });
            menu.addEventListener('click', (e) => {
                const row = e.target.closest('button');
                if (!row) return;
                closeMenus();
                // More has the buttons a phone has no room for
                if (row.dataset.press) { e.stopPropagation(); document.getElementById(row.dataset.press).click(); }
            });
            menu.addEventListener('keydown', (e) => {
                if (e.key !== 'Escape') return;
                e.stopPropagation();
                closeMenus();
                button.focus();
            });
        }
        document.addEventListener('click', (e) => {
            if (!e.target.closest?.(MENUS.flat().map(id => `#${id}`).join(','))) closeMenus();
        });
        document.getElementById('editor-scrim').addEventListener('click', () => {
            closeMenus();
            setFurnitureSheetOpen(false);
            if (isPhoneLayout()) setOptionsOpen(false);
        });
    }

    /** The plan's name, which is changed in place. */
    function initPlanTitle() {
        const title = document.getElementById('plan-title'), name = document.getElementById('layout-name-display');
        let before = '';
        document.getElementById('plan-rename-btn').addEventListener('click', () => {
            before = name.textContent;
            title.classList.add('is-renaming');
            name.contentEditable = 'true';
            name.focus();
            getSelection().selectAllChildren(name);
        });
        name.addEventListener('keydown', (e) => {
            e.stopPropagation();
            if (e.key !== 'Escape') return;
            name.textContent = before;
            name.blur();
        });
        name.addEventListener('blur', () => {
            title.classList.remove('is-renaming');
            name.contentEditable = 'false';
            name.scrollLeft = 0;
            if (name.textContent.trim() !== before.trim()) markChanged();
        });
    }

    /** Whether the plan is in the account as it is, under its name. */
    function showPlanStatus() {
        const status = document.getElementById('plan-status');
        const text = !hasUnsavedChanges && isBlank() ? 'New layout' : !plan.id ? 'Not saved yet' : hasUnsavedChanges ? 'Unsaved changes' : 'Saved';
        if (status.textContent !== text) status.textContent = text;
    }

    /** Undo and Redo are dim when there's nothing for them to do. */
    function showHistory() {
        document.getElementById('layout-undo-btn').setAttribute('aria-disabled', String(!undoStack.length));
        document.getElementById('layout-redo-btn').setAttribute('aria-disabled', String(!redoStack.length));
    }

    /** View and settings, in place of the tools. On a phone, a sheet. */
    function setOptionsOpen(open) {
        const bar = document.getElementById('layout-toolbar'), panel = document.getElementById('layout-options-panel');
        if (panel.hidden === !open) return;
        if (open && bar.classList.contains('is-collapsed')) toggleLayoutSidebar('left');
        panel.hidden = !open;
        bar.classList.toggle('is-options-open', open);
        document.getElementById('layout-options-toggle').setAttribute('aria-expanded', String(open));
        document.getElementById('layout-toolbar-body').scrollTop = 0;
    }

    function initOptionsPanel() {
        document.getElementById('layout-options-toggle').addEventListener('click', () => { setOptionsOpen(true); document.getElementById('layout-options-back').focus(); });
        const back = () => { setOptionsOpen(false); (isPhoneLayout() ? document.getElementById('more-menu-btn') : document.getElementById('layout-options-toggle')).focus(); };
        document.getElementById('layout-options-back').addEventListener('click', back);
        document.getElementById('layout-options-panel').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); back(); } });
        // Phones: an image's tools open over the plan. The ones that work on the plan get out of its way.
        const closeImageTools = initStripPanel('is-image-open', 'image-tools-toggle', () => {
            const image = selectedElement?.type === 'referenceImage' ? selectedElement.element : referenceImages.at(-1);
            if (!document.querySelector('.ref-image-controls') && image) showReferenceImageControls(image);
            return document.querySelector('.ref-image-controls');
        });
        document.getElementById('layout-toolbar')?.addEventListener('click', (e) => {
            if (e.target.closest('#ref-scale-btn, #ref-level-btn, #ref-straighten-btn, #ref-turn-btn, #ref-flatten-btn, #ref-walls-btn, #ref-center-btn, #ref-hide-btn, #ref-show-btn, #ref-delete-btn')) closeImageTools();
        });
    }

    /** One panel under the tool strip, opened by its button. Returns what closes it. */
    function initStripPanel(openClass, toggleId, findPanel) {
        const bar = document.getElementById('layout-toolbar');
        const toggle = document.getElementById(toggleId);
        if (!bar || !toggle) return () => {};
        const setOpen = (open) => {
            if (open && !findPanel()) return;
            bar.classList.toggle(openClass, open);
            toggle.setAttribute('aria-expanded', String(open));
            if (open) setFurnitureSheetOpen(false);
        };
        toggle.addEventListener('click', () => setOpen(!bar.classList.contains(openClass)));
        // A tap outside closes it. On the plan that tap only closes: it mustn't
        // also start a wall. Captured at the document, before the plan sees it.
        const closeFromOutside = (e) => {
            if (!bar.classList.contains(openClass)) return;
            if (findPanel()?.contains(e.target) || toggle.contains(e.target)) return;
            setOpen(false);
            if (e.target instanceof Element && e.target.closest('#layout-canvas-wrapper')) {
                e.stopPropagation();
                if (e.cancelable) e.preventDefault(); // and no mouse events after the touch
            }
        };
        document.addEventListener('touchstart', closeFromOutside, { capture: true, passive: false });
        document.addEventListener('mousedown', closeFromOutside, true);
        document.addEventListener('keydown', (e) => {
            if (e.key !== 'Escape' || !bar.classList.contains(openClass)) return;
            setOpen(false);
            toggle.focus();
        });
        bar.querySelectorAll('.floor-tool').forEach((btn) => btn.addEventListener('click', () => setOpen(false)));
        return () => setOpen(false);
    }

    /** Phones: the furniture to add, as a sheet over the plan. */
    function setFurnitureSheetOpen(open) {
        const panel = document.getElementById('furniture-panel');
        panel.classList.toggle('is-sheet-open', open);
        document.getElementById('furniture-sheet-toggle').setAttribute('aria-expanded', String(open));
        if (open) browsing = true;
        else if (isPhoneLayout()) browsing = false;
        showPicked();
    }

    function onFurnitureEmptyAction(id) {
        const search = document.getElementById('furniture-search');
        if (id === 'clear-search' && search) {
            search.value = '';
        }
        updateFurnitureGrid();
        search?.focus();
    }

    function snapFurniturePosition(x, y) {
        return snapToGrid ? gridPoint({ x, y }) : { x, y };
    }

    /** Snap furniture position to align with a nearby wall. Returns adjusted {x, y}, with `holds` for the directions the wall settles, or null if not near any wall. */
    function snapFurnitureToWall(shape, x, y) {
        if (walls.length === 0) return null;
        const s = { x, y, width: shape.width, height: shape.height, rotation: shape.rotation || 0 };
        const corners = getRotatedCorners(s, 1);
        let bestWall = null, bestDist = Infinity, bestCorner = null, bestProj = null;
        for (const w of walls) {
            for (const p of corners) {
                const d = distPointToSegment(p.x, p.y, w.start.x, w.start.y, w.end.x, w.end.y);
                if (d < bestDist) {
                    bestDist = d;
                    bestWall = w;
                    bestCorner = p;
                    const dx = w.end.x - w.start.x, dy = w.end.y - w.start.y;
                    const len2 = dx * dx + dy * dy;
                    if (len2 === 0) bestProj = { x: w.start.x, y: w.start.y };
                    else {
                        const t = Math.max(0, Math.min(1, ((p.x - w.start.x) * dx + (p.y - w.start.y) * dy) / len2));
                        bestProj = { x: w.start.x + t * dx, y: w.start.y + t * dy };
                    }
                }
            }
        }
        const halfThick = thicknessOf(bestWall) / 2;
        if (!bestWall || bestDist - halfThick >= snapDistance()) return null; // measured from the wall's face
        const vx = bestCorner.x - bestProj.x, vy = bestCorner.y - bestProj.y;
        const vlen = Math.sqrt(vx * vx + vy * vy);
        if (vlen < 1e-9) return { x, y, holds: { x: true, y: true } };
        const shift = (halfThick - bestDist) / vlen;
        return { x: x + vx * shift, y: y + vy * shift, holds: { x: Math.abs(vx) > vlen * 0.01, y: Math.abs(vy) > vlen * 0.01 } };
    }

    /** True if furniture is placed against a wall (min distance to any wall < 1 foot). Uses scale so threshold is meaningful. */
    function isFurnitureSnappedToWall(f) {
        if (walls.length === 0) return false;
        const minDist = minEdgeToWallDistance(f);
        return minDist < scale;
    }

    /** A piece from the list, or a set of them. */
    const templateOf = (id) => furnitureLibrary.find(f => f.id === id) || FURNITURE_SETS.find(s => s.id === id);

    /** The room new furniture goes in: the one picked, the one what's selected is in, the only one, or the one in the middle of the view. */
    function roomToFurnish(view) {
        const rooms = findEnclosedRoomFaces().sort((a, b) => a.areaPx - b.areaPx), at = (p) => rooms.find(r => pointInPolygon(p.x, p.y, r.points));
        const last = selectedElements.findLast(s => s.type === 'furniture')?.element;
        return rooms.find(r => r.key === chosenRoom) || (last && at({ x: last.x + last.width / 2, y: last.y + last.height / 2 })) || (rooms.length === 1 ? rooms[0] : at(view));
    }

    const floorBelow = () => floors[floors.indexOf(currentFloor()) - 1];

    /** The floor on screen, as findPlace has it. */
    const floorToFurnish = () => ({ walls, furniture, fromBelow: (floorBelow()?.plan.furniture || []).filter(f => f.typeId === 'stairs' && !isDownStairs(f)), freeformOpenings, thickness: wallThickness, in3D: planIn3D(onScreen(), { perFoot: scale, unit, thickness: wallThickness }) });

    /** What "Furnish this room" last put in each room, by its key: { kind, go, pieces, was, before }. `was` is the pieces as text, to tell if they've been changed, and `before` the plan until then. */
    const furnished = new Map();
    /** That, if it's all still there just as it was put. */
    function lastFurnished(key) {
        const last = furnished.get(key), here = last && last.pieces.map(p => furniture.find(f => f.id === p.id));
        return last && here.every(Boolean) && JSON.stringify(here) === last.was ? { ...last, pieces: here } : null;
    }

    function showFurnish() {
        const picker = document.getElementById('furnish-kind'), last = lastFurnished(chosenRoom);
        const room = planIn3D(onScreen(), { perFoot: scale, unit, thickness: wallThickness }).rooms.find(r => r.key === chosenRoom);
        if (!room) return;
        if (picker.dataset.room !== chosenRoom) {
            picker.dataset.room = chosenRoom;
            picker.value = last?.kind || guessKind(room.name, findEnclosedRoomFaces().find(r => r.key === chosenRoom).areaPx / scale / scale);
            document.getElementById('furnish-said').textContent = '';
        }
        document.getElementById('furnish-btn').textContent = last ? 'Try another layout' : 'Furnish this room';
    }

    /** Add what furnishRoom came up with, and remember it, to be done another way. The undo step is up to the caller. */
    function putInRoom(key, kind, { pieces: made, go }, before) {
        const at = newId('furniture'), pieces = made.map((p, i) => ({ id: `${at}-${i}`, ...p }));
        furniture.push(...pieces);
        pieces.forEach(renderFurniture);
        furnished.set(key, { kind, go, pieces, was: JSON.stringify(pieces), before });
        return pieces;
    }

    const isUpstairs = (floor) => floors.indexOf(floor) > floors.findIndex(f => f.id === mainFloorId);

    /** On a phone the options are over the plan: put them away to show what one of them did. */
    function closeOptions() {
        if (isPhoneLayout()) setOptionsOpen(false);
    }

    /** Styles for the whole home to pick from (see homeStylesDialog.js). */
    let stylesTurn = 0, closeStyles = null;
    async function showHomeStyles() {
        const turn = ++stylesTurn;
        closeStyles?.();
        if (!floors.some(f => (f.id === floorId ? buildRenderPlan(() => '') : buildWaitingPlan(f)).rooms.length)) {
            showToast('Draw a room first. Then it can have a style.', 'info');
            return;
        }
        try {
            const { openHomeStyles } = await import('./homeStylesDialog.js');
            if (turn === stylesTurn) closeStyles = openHomeStyles({ current: homeStyle, pick: useHomeStyle });
        } catch (err) {
            console.error('The home styles did not open:', err);
            showToast('The home styles didn’t open. Please try again.', 'error');
        }
    }

    /** Give every room of every floor the style's floor and wall color, as one step to undo. */
    function useHomeStyle(style) {
        deselectAll();
        addToHistory();
        homeStyle = style.id;
        roomFinishes = finishesFor(style, buildRenderPlan(() => ''), isUpstairs(currentFloor()));
        // A floor put away is never changed, only replaced: undo steps have the same one
        floors = floors.map(f => (f.plan ? { ...f, plan: { ...f.plan, roomFinishes: finishesFor(style, buildWaitingPlan(f), isUpstairs(f)) } } : f));
        markChanged();
        renderRoomFills();
        closeOptions();
        showToast(`Every room now has ${style.label} floors and walls. Renders will start with that style.`, 'success');
    }

    /** Fill every empty room on this floor, each for what it seems to be for, as one step to undo. */
    function furnishEveryRoom() {
        if (window.__decoraitHasSubscription !== true) {
            if (typeof window.__decoraitShowSubscribeModal === 'function') window.__decoraitShowSubscribeModal();
            return;
        }
        const floor = floorToFurnish(), { rooms } = floor.in3D;
        const kinds = kindsOf(floor.in3D, isUpstairs(currentFloor()));
        if (!rooms.length) { showToast('Draw a room first. Then it can be furnished.', 'info'); return; }
        const empty = rooms.filter(r => !furniture.some(f => f.typeId !== 'stairs' && pointInPolygon((f.x + f.width / 2) / scale, (f.y + f.height / 2) / scale, r.points)));
        if (!empty.length) { showToast('Every room on this floor has furniture already. Click one to add more.', 'info'); return; }
        const made = empty.filter(r => kinds.has(r.key)).map(r => ({ room: r, plan: furnishRoom(kinds.get(r.key), r, floor, furnitureLibrary) })).filter(m => m.plan);
        const names = [...new Set(empty.filter(r => r.name && !made.some(m => m.room === r)).map(r => r.name))];
        const left = names.length ? ` Left empty: ${names.join(', ')}.` : '';
        if (!made.length) { showToast(`There was nothing to furnish.${left} Click a room to choose what it’s for.`, 'info'); return; }
        deselectAll();
        addToHistory();
        // Doing one of them another way is a step of its own, or undoing it would empty them all
        for (const { room, plan } of made) putInRoom(room.key, kinds.get(room.key), plan, null);
        closeOptions();
        showToast(`Furnished ${made.length} ${made.length === 1 ? 'room' : 'rooms'}.${left} Click a room to try another layout.`, 'success');
    }

    /** Fill the chosen room with what its kind usually has, or do it another way. However many ways are tried, it's one step to undo. */
    function furnishChosenRoom(key = chosenRoom) {
        if (window.__decoraitHasSubscription !== true) {
            if (typeof window.__decoraitShowSubscribeModal === 'function') window.__decoraitShowSubscribeModal();
            return;
        }
        const kind = document.getElementById('furnish-kind').value, last = lastFurnished(key), floor = floorToFurnish(), room = floor.in3D.rooms.find(r => r.key === key);
        if (!room) return;
        const others = furniture.filter(f => !last?.pieces.includes(f)), same = last?.kind === kind;
        const made = furnishRoom(kind, room, { ...floor, furniture: others }, furnitureLibrary, same ? last.go : 0, same ? last.pieces : []);
        const say = (text) => {
            document.getElementById('furnish-said').textContent = text;
            // On a phone the panel is over the plan: put it away, with the next step in the message
            if (isPhoneLayout()) {
                setEditing(false);
                showToast(text, 'info', made ? { actionLabel: 'Try another', onAction: () => furnishChosenRoom(key) } : {});
            }
        };
        if (!made) {
            say(last ? 'There’s no other layout that fits.' : 'There’s no clear space for more here, or it has it all already.');
            return;
        }
        // Another go takes the place of the last one, if nothing's been done since
        if (last && undoStack.at(-1) === last.before) { redoStack = []; showHistory(); markChanged(); } else addToHistory();
        last?.pieces.forEach(p => furnitureLayer.querySelector(`[data-furniture-id="${p.id}"]`)?.remove());
        furniture = others;
        const pieces = putInRoom(key, kind, made, undoStack.at(-1));
        bringIntoView(pieces);
        if (chosenRoom === key) showFurnish();
        say(`Added ${pieces.length} pieces. Move or delete any of them, or undo to clear them all.`);
    }

    /** Add a piece or a set from the list: where it fits in the room being furnished, or else at `x`, `y`, the middle of the view. */
    function addFurniture(typeId, x, y) {
        const template = templateOf(typeId);
        if (!template) return;
        const room = roomToFurnish({ x, y });
        const made = newFurniture(template, 'furniture-' + Date.now(), { x, y });
        if (room) {
            const floor = floorToFurnish();
            const place = findPlace(layOut(template, furnitureLibrary), floor.in3D.rooms.find(r => r.key === room.key), floor);
            if (place) {
                made.items.forEach((item, i) => Object.assign(item, place[i]));
            } else {
                const middle = interiorPoint(room.points);
                made.place(made.box, { x: middle.x - made.box.width / 2, y: middle.y - made.box.height / 2 });
                showToast(`There’s no clear space for ${template.pieces ? 'that set' : 'that'} in ${roomNames[room.key] || 'this room'}. It’s in the middle for now.`, 'info');
            }
            putFurniture(made.items);
            bringIntoView(made.items);
            return;
        }
        // A set goes in the middle of the view, not off to one side of it
        if (template.pieces) { x -= made.box.width / 2; y -= made.box.height / 2; }
        moveFurniture(made.box, x, y, made.place);
        putFurniture(made.items);
    }

    /** Move the plan so these pieces can be seen, if they can't be. */
    function bringIntoView(items) {
        const boxes = items.map(boxOf), area = document.getElementById('layout-canvas-wrapper');
        const [left, right, top, bottom] = [Math.min(...boxes.map(b => b.x[0])), Math.max(...boxes.map(b => b.x[1])), Math.min(...boxes.map(b => b.y[0])), Math.max(...boxes.map(b => b.y[1]))];
        if (left * zoom + panOffset.x >= 0 && right * zoom + panOffset.x <= area.clientWidth && top * zoom + panOffset.y >= 0 && bottom * zoom + panOffset.y <= area.clientHeight) return;
        panOffset.x = area.clientWidth / 2 - (left + right) / 2 * zoom;
        panOffset.y = area.clientHeight / 2 - (top + bottom) / 2 * zoom;
        applyTransform();
    }

    /** What's in a template, with its corner at `pos`: { items, box, place }. `box` goes round them all, and `place` moves them with it. */
    function newFurniture(template, id, pos) {
        const { width, height, pieces } = layOut(template, furnitureLibrary);
        const items = pieces.map(({ template: piece, ...p }, i) => ({
            id: pieces.length > 1 ? `${id}-${i}` : id,
            typeId: piece.id,
            name: piece.name,
            x: pos.x + p.x * scale,
            y: pos.y + p.y * scale,
            width: p.width * scale,
            height: p.height * scale,
            rotation: p.rotation,
            color: piece.color
        }));
        const box = { x: pos.x, y: pos.y, width: width * scale, height: height * scale, rotation: 0 };
        const place = (_, to) => {
            for (const item of items) placeFurniture(item, { x: item.x + to.x - box.x, y: item.y + to.y - box.y });
            box.x = to.x;
            box.y = to.y;
        };
        return { items, box, place };
    }

    /** Add pieces exactly where they are, selected, as one step to undo. */
    function putFurniture(items) {
        addToHistory();
        furniture.push(...items);
        items.forEach(renderFurniture);
        selectElement(items[0], 'furniture');
        items.slice(1).forEach(item => addToSelection(item, 'furniture'));
    }
    
    /** A piece or a set on its way from the list: { template, made, icon }. `made` is it on the plan, not part of it yet; `icon` follows the pointer until then. */
    let newPiece = null;
    const NO_PICTURE = document.createElement('img');
    NO_PICTURE.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

    function carryNewPiece(template, picture, e) {
        letGoOfNewPiece();
        newPiece = { template, made: null, icon: picture?.cloneNode(true) };
        if (!newPiece.icon) return;
        newPiece.icon.setAttribute('class', 'furniture-in-hand');
        newPiece.icon.setAttribute('aria-hidden', 'true');
        document.body.appendChild(newPiece.icon);
        moveNewPieceIcon(e);
        document.addEventListener('dragover', moveNewPieceIcon, true);
    }

    function moveNewPieceIcon(e) {
        newPiece.icon.style.transform = `translate(${e.clientX}px, ${e.clientY}px) translate(-50%, -50%)`;
        newPiece.icon.toggleAttribute('hidden', !!e.target.closest?.('#layout-canvas-wrapper'));
    }

    /** Show it where it would go, its middle at the pointer, lined up as any other. */
    function dragNewPiece(e) {
        const at = getMousePos(e, true);
        if (!newPiece.made) {
            newPiece.made = newFurniture(newPiece.template, 'new-piece', at);
            newPiece.made.items.forEach(renderFurniture);
        }
        const { items, box, place } = newPiece.made;
        dragFurniture(box, at.x - box.width / 2, at.y - box.height / 2, e.altKey, items, place);
    }

    function takeNewPieceOff() {
        if (!newPiece?.made) return;
        furnitureLayer.querySelectorAll('[data-furniture-id^="new-piece"]').forEach(el => el.remove());
        newPiece.made = null;
        endFurnitureDrag();
    }

    function letGoOfNewPiece() {
        takeNewPieceOff();
        newPiece?.icon?.remove();
        document.removeEventListener('dragover', moveNewPieceIcon, true);
        newPiece = null;
    }

    /** Build SVG elements for furniture on the canvas using cached SVG files. */
    function buildFurnitureBody(item) {
        const w = item.width;
        const h = item.height;
        const els = [];
        const ns = 'http://www.w3.org/2000/svg';

        // Transparent hit rect for pointer events
        const hitRect = document.createElementNS(ns, 'rect');
        hitRect.setAttribute('x', 0);
        hitRect.setAttribute('y', 0);
        hitRect.setAttribute('width', w);
        hitRect.setAttribute('height', h);
        hitRect.setAttribute('fill', 'transparent');
        hitRect.setAttribute('pointer-events', 'all');
        els.push(hitRect);

        if (item.typeId === 'stairs') {
            els.push(...buildStairsBody(item));
            return els;
        }

        const cached = furnitureSvgCache[item.typeId];
        if (cached) {
            const nested = document.createElementNS(ns, 'svg');
            nested.setAttribute('width', w);
            nested.setAttribute('height', h);
            const vb = cached.getAttribute('viewBox');
            if (vb) nested.setAttribute('viewBox', vb);
            nested.setAttribute('preserveAspectRatio', 'none');
            for (const attr of ['fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin']) {
                const val = cached.getAttribute(attr);
                if (val) nested.setAttribute(attr, val);
            }
            for (const child of cached.children) {
                nested.appendChild(child.cloneNode(true));
            }
            els.push(nested);
        } else {
            const rect = document.createElementNS(ns, 'rect');
            rect.setAttribute('width', w);
            rect.setAttribute('height', h);
            rect.setAttribute('fill', 'none');
            rect.setAttribute('stroke', canvas().ink);
            rect.setAttribute('stroke-width', '1');
            rect.setAttribute('rx', 2);
            els.push(rect);
        }
        return els;
    }

    /** A plan can open before the furniture's drawings are in: put them where there are plain boxes, leaving the rest as it is. */
    function drawPlaceholders() {
        for (const group of furnitureLayer.querySelectorAll('.furniture-element')) {
            const item = furniture.find(f => f.id === group.dataset.furnitureId);
            if (!item || item.typeId === 'stairs' || !furnitureSvgCache[item.typeId] || group.children[1]?.tagName !== 'rect') continue;
            group.children[1].replaceWith(buildFurnitureBody(item)[1]);
        }
    }

    function buildStairsBody(item) {
        const { steps, arrow, back, level, label } = stairsShape(item.width, item.height, scale, item), { ink, inkMuted } = canvas();
        const make = (tag, attributes) => {
            const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
            for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, value);
            return el;
        };
        const said = make('text', { 'font-size': label.size, 'font-family': 'sans-serif', fill: ink, 'text-anchor': 'middle', 'dominant-baseline': 'central', x: label.x, y: label.y, transform: level });
        said.textContent = label.text;
        return [
            make('rect', { x: 0, y: 0, width: item.width, height: item.height, fill: 'white', stroke: ink, 'stroke-width': 1 }),
            ...steps.map(ends => make('line', { ...ends, stroke: inkMuted, 'stroke-width': 0.6 })),
            make('path', { d: arrow, stroke: ink, 'stroke-width': 1, fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
            make('rect', { ...back, fill: 'white', stroke: 'none', transform: level }),
            said,
        ];
    }

    function renderFurniture(item) {
        const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        group.classList.add('furniture-element');
        group.dataset.furnitureId = item.id;
        group.setAttribute('transform', `translate(${item.x}, ${item.y}) rotate(${item.rotation}, ${item.width / 2}, ${item.height / 2})`);
        const bodyEls = buildFurnitureBody(item);
        bodyEls.forEach(el => group.appendChild(el));
        // A rug goes under everything else, or nothing standing on it could be clicked
        if (isRug(item.typeId)) furnitureLayer.prepend(group);
        else furnitureLayer.appendChild(group);
    }
    
    function moveFurniture(item, x, y, place) {
        let pos = snapFurniturePosition(x, y);
        const wallSnap = snapFurnitureToWall(item, pos.x, pos.y);
        if (wallSnap) pos = wallSnap;
        place(item, pos);
        return { x: pos.x, y: pos.y, holds: wallSnap?.holds };
    }

    /** What the piece being dragged can line up with: nothing else moves meanwhile. */
    let furnitureDrag = null;
    /** Several things dragged together: { box, start }, with `box` round the furniture as if it were one piece. */
    let groupDrag = null;
    /** Gaps wider than this (feet) aren't worth a number. */
    const WIDEST_GAP = 15;

    /** Move a piece with the pointer: against a wall, in line with the furniture round it, or on the grid. `loose` leaves the furniture out of it. `moving` is every piece that goes along, and `place` puts them there. */
    function dragFurniture(item, x, y, loose = false, moving = [item], place = placeFurniture) {
        const at = moveFurniture(item, x, y, place);
        if (furnitureDrag?.item !== item) {
            furnitureDrag = {
                item, rooms: findEnclosedRoomFaces(),
                others: furniture.filter(f => !moving.includes(f)).map(f => ({ box: boxOf(f), solid: !isRug(f.typeId) && !isOutOfTheWay(f.typeId), middle: { x: f.x + f.width / 2, y: f.y + f.height / 2 } })),
            };
        }
        const roomAt = (p) => furnitureDrag.rooms.find(r => pointInPolygon(p.x, p.y, r.points));
        const room = roomAt({ x: x + item.width / 2, y: y + item.height / 2 });
        const near = furnitureDrag.others.filter(o => roomAt(o.middle) === room && (room || Math.hypot(o.middle.x - x, o.middle.y - y) < WIDEST_GAP * scale));
        if (!loose) {
            // Against a wall it can still line up along it
            const free = { x: !at.holds?.x, y: !at.holds?.y };
            const by = lineUp({ ...item, x: free.x ? x : at.x, y: free.y ? y : at.y }, near, snapDistance(), free, walls, thicknessOf);
            if (by.x !== null || by.y !== null) place(item, { x: by.x === null ? at.x : x + by.x, y: by.y === null ? at.y : y + by.y });
        }
        drawFurnitureGuides(loose ? [] : linesFor(item, near), gapsFor(item, near, walls, thicknessOf, WIDEST_GAP * scale));
    }

    /** Move everything selected with the pointer. Furniture, with any labels among it, goes as one piece. */
    function dragGroup(pos, loose) {
        const pieces = selectedElements.filter(s => s.type === 'furniture').map(s => s.element);
        const asOne = pieces.length && selectedElements.every(s => s.type === 'furniture' || s.type === 'label');
        if (!groupDrag) {
            const boxes = pieces.map(boxOf), x = Math.min(...boxes.map(b => b.x[0])), y = Math.min(...boxes.map(b => b.y[0]));
            const box = { x, y, width: Math.max(...boxes.map(b => b.x[1])) - x, height: Math.max(...boxes.map(b => b.y[1])) - y, rotation: 0 };
            groupDrag = asOne ? { box, start: { x, y } } : { box: { x: 0, y: 0 }, start: { x: 0, y: 0 } };
        }
        const { box, start } = groupDrag, x = start.x + pos.x - pressedAt.x, y = start.y + pos.y - pressedAt.y;
        const place = (_, to) => { moveSelectedElements(to.x - box.x, to.y - box.y); box.x = to.x; box.y = to.y; };
        if (asOne) dragFurniture(box, x, y, loose, pieces, place);
        else place(box, { x, y });
        showScaleHandles();
        const guides = document.getElementById('furniture-guides');
        guides?.parentNode.appendChild(guides); // over the outline
    }

    function endFurnitureDrag() {
        furnitureDrag = groupDrag = null;
        document.getElementById('furniture-guides')?.remove();
    }

    function drawFurnitureGuides(lines, gaps) {
        document.getElementById('furniture-guides')?.remove();
        const layer = document.createElementNS('http://www.w3.org/2000/svg', 'g'), px = 1 / zoom;
        layer.id = 'furniture-guides';
        const add = (tag, attributes, text) => {
            const el = layer.appendChild(document.createElementNS('http://www.w3.org/2000/svg', tag));
            for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, value);
            if (text) el.textContent = text;
        };
        const line = (axis, along, a, b, more) => add('line', axis === 'x' ? { x1: along, x2: along, y1: a, y2: b, ...more } : { x1: a, x2: b, y1: along, y2: along, ...more });
        for (const { axis, at, from, to } of lines) line(axis, at, from - 8 * px, to + 8 * px, { class: 'line-up' });
        for (const { axis, from, to, at, equal } of gaps) {
            const across = axis === 'x' ? 'y' : 'x', kind = equal ? 'gap is-equal' : 'gap';
            line(across, at, from, to, { class: kind });
            for (const end of [from, to]) line(axis, end, at - 4 * px, at + 4 * px, { class: kind });
            const middle = (from + to) / 2, text = formatDimension((to - from) / scale), wide = text.length * 6.6 * px, long = (to - from) > (axis === 'x' ? wide + 10 * px : 22 * px);
            // On its line if there's room, or else beside it
            const spot = axis === 'x' ? { x: middle, y: long ? at : at - 14 * px } : { x: long ? at : at + wide / 2 + 9 * px, y: middle };
            add('rect', { class: kind, x: spot.x - wide / 2 - 4 * px, y: spot.y - 8 * px, width: wide + 8 * px, height: 16 * px, rx: 4 * px });
            add('text', { class: kind, x: spot.x, y: spot.y, 'font-size': 11 * px }, text);
        }
        document.getElementById('floor-plan-group').appendChild(layer);
    }

    function placeFurniture(item, pos) {
        item.x = pos.x;
        item.y = pos.y;
        
        const el = furnitureLayer.querySelector(`[data-furniture-id="${item.id}"]`);
        if (el) {
            el.setAttribute('transform', `translate(${item.x}, ${item.y}) rotate(${item.rotation}, ${item.width / 2}, ${item.height / 2})`);
        }
    }
    
    function rotateFurniture(item, angle) {
        item.rotation = angle;
        
        const el = furnitureLayer.querySelector(`[data-furniture-id="${item.id}"]`);
        if (el) {
            el.setAttribute('transform', `translate(${item.x}, ${item.y}) rotate(${item.rotation}, ${item.width / 2}, ${item.height / 2})`);
            // Stairs' label stays level. The handle may be what's turning them, so it's kept
            if (item.typeId === 'stairs') el.replaceChildren(...buildFurnitureBody(item), ...el.querySelectorAll(':scope > .rotation-handle'));
        }
        
        // Update properties panel if visible
        const rotationInput = document.getElementById('prop-rotation');
        if (rotationInput) {
            rotationInput.value = Math.round(angle);
        }
    }
    
    function snapToWallAngle(angle) {
        const snapThreshold = 15; // degrees - more generous snapping
        
        // If we have a rotation target, find the nearest wall and prioritize its angle
        if (rotationTarget) {
            const centerX = rotationTarget.x + rotationTarget.width / 2;
            const centerY = rotationTarget.y + rotationTarget.height / 2;
            
            // Find nearest wall
            let nearestWall = null;
            let minDist = Infinity;
            
            for (const wall of walls) {
                const dist = pointToLineDistance({ x: centerX, y: centerY }, wall.start, wall.end);
                if (dist < minDist) {
                    minDist = dist;
                    nearestWall = wall;
                }
            }
            
            // If there's a nearby wall (within 100 pixels), strongly snap to it
            if (nearestWall && minDist < 100) {
                const dx = nearestWall.end.x - nearestWall.start.x;
                const dy = nearestWall.end.y - nearestWall.start.y;
                let wallAngle = Math.atan2(dy, dx) * 180 / Math.PI;
                wallAngle = ((wallAngle % 360) + 360) % 360;
                
                // The top of furniture (where handle is) should align with wall
                // So furniture rotation should be perpendicular to wall + 90 (top facing wall)
                const alignAngles = [
                    wallAngle + 90,           // Top faces along wall direction
                    wallAngle - 90,           // Top faces opposite wall direction  
                    wallAngle,                // Top perpendicular to wall
                    wallAngle + 180           // Top perpendicular other way
                ].map(a => ((a % 360) + 360) % 360);
                
                // Check if current angle is close to any wall-aligned angle
                for (const alignAngle of alignAngles) {
                    let diff = Math.abs(angle - alignAngle);
                    if (diff > 180) diff = 360 - diff;
                    
                    if (diff < snapThreshold) {
                        return alignAngle;
                    }
                }
            }
        }
        
        // Fall back to cardinal directions
        const cardinalAngles = [0, 90, 180, 270];
        for (const snapAngle of cardinalAngles) {
            let diff = Math.abs(angle - snapAngle);
            if (diff > 180) diff = 360 - diff;
            
            if (diff < snapThreshold) {
                return snapAngle;
            }
        }
        
        return angle;
    }
    
    function rotateSelectedBy(degrees) {
        if (selectedElement && selectedElement.type === 'furniture') {
            const item = selectedElement.element;
            let newAngle = (item.rotation + degrees) % 360;
            if (newAngle < 0) newAngle += 360;
            
            addToHistory();
            rotateFurniture(item, newAngle);
        }
    }
    
    // Labels
    function createLabel(pos, text) {
        const label = {
            id: 'label-' + Date.now(),
            x: pos.x,
            y: pos.y,
            text: text
        };
        
        addToHistory();
        labels.push(label);
        renderLabel(label);
    }
    
    function renderLabel(label) {
        const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        text.setAttribute('x', label.x);
        text.setAttribute('y', label.y);
        text.classList.add('room-label');
        text.dataset.labelId = label.id;
        text.textContent = label.text;
        labelsLayer.appendChild(text);
    }
    
    function moveLabel(label, x, y) {
        label.x = x;
        label.y = y;
        
        const el = labelsLayer.querySelector(`[data-label-id="${label.id}"]`);
        if (el) {
            el.setAttribute('x', x);
            el.setAttribute('y', y);
        }
    }
    
    // Selection
    function selectElement(element, type) {
        // Switch to select tool when selecting any element
        selectTool('select');
        
        deselectAll();
        // Letting go of moved walls can have made this one part of another
        if (type === 'wall' && !walls.includes(element)) {
            element = walls.find(w => (w.start === element.start && w.end === element.end) || (w.start === element.end && w.end === element.start));
            if (!element) return;
        }
        selectedElement = { element, type };
        selectedElements = [{ element, type }]; // Also populate multi-selection array
        
        if (type === 'furniture') {
            const el = furnitureLayer.querySelector(`[data-furniture-id="${element.id}"]`);
            if (el) {
                el.classList.add('selected');
                addRotationHandle(element);
            }
            showProperties(element);
        } else if (type === 'label') {
            const el = labelsLayer.querySelector(`[data-label-id="${element.id}"]`);
            if (el) el.style.fill = 'var(--primary-color)';
        } else if (type === 'imported') {
            // Highlight the imported element
            if (element.element) {
                element.element.classList.add('selected');
            }
        } else if (type === 'wall') {
            const el = wallsLayer.querySelector(`[data-wall-id="${element.id}"]`);
            if (el) el.classList.add('selected');
            showPropertiesForWall(element);
        } else if (type === 'opening') {
            const el = wallsLayer.querySelector(`[data-opening-id="${element.opening.id}"]`);
            if (el) el.classList.add('selected');
            showPropertiesForOpening(element);
        } else if (type === 'referenceImage') {
            const el = imageLayer.querySelector(`[data-ref-image-id="${element.id}"]`);
            if (el) el.classList.add('selected');
            showReferenceImageControls(element);
        }
        
        // Show scale handles for scalable elements
        if (type === 'wall' || type === 'label' || type === 'imported' || type === 'referenceImage') {
            showScaleHandles();
        }
        updateSelectionActionsPanel();
    }
    
    function addToSelection(element, type) {
        if (isElementSelected(element, type)) {
            // Shift-clicking an already-selected element removes it
            selectedElements = selectedElements.filter(
                sel => !(sel.element === element && sel.type === type)
            );
            // Remove highlight
            highlightElement(element, type, false);
        } else {
            selectedElements.push({ element, type });
            highlightElement(element, type, true);
        }
        
        // Update single-selection compat
        removeRotationHandle();
        removeScaleHandles();
        hideProperties();
        if (selectedElements.length === 1) {
            selectedElement = selectedElements[0];
            if (selectedElement.type === 'furniture') {
                addRotationHandle(selectedElement.element);
                showProperties(selectedElement.element);
            } else if (selectedElement.type === 'opening') {
                showPropertiesForOpening(selectedElement.element);
            } else if (selectedElement.type === 'wall') {
                showPropertiesForWall(selectedElement.element);
            } else if (selectedElement.type === 'referenceImage') {
                showReferenceImageControls(selectedElement.element);
            }
        } else {
            selectedElement = null;
        }
        
        if (selectedElements.length > 0) {
            showScaleHandles();
        }
        updateSelectionActionsPanel();
    }
    
    function highlightElement(element, type, on) {
        if (type === 'furniture') {
            const el = furnitureLayer.querySelector(`[data-furniture-id="${element.id}"]`);
            if (el) on ? el.classList.add('selected') : el.classList.remove('selected');
        } else if (type === 'label') {
            const el = labelsLayer.querySelector(`[data-label-id="${element.id}"]`);
            if (el) el.style.fill = on ? 'var(--primary-color)' : '';
        } else if (type === 'imported') {
            if (element.element) on ? element.element.classList.add('selected') : element.element.classList.remove('selected');
        } else if (type === 'wall') {
            const el = wallsLayer.querySelector(`[data-wall-id="${element.id}"]`);
            if (el) on ? el.classList.add('selected') : el.classList.remove('selected');
        } else if (type === 'opening') {
            const el = wallsLayer.querySelector(`[data-opening-id="${element.opening.id}"]`);
            if (el) on ? el.classList.add('selected') : el.classList.remove('selected');
        } else if (type === 'referenceImage') {
            const el = imageLayer.querySelector(`[data-ref-image-id="${element.id}"]`);
            if (el) on ? el.classList.add('selected') : el.classList.remove('selected');
        }
    }
    
    /** What shows that one piece is selected, and turns it. It's part of the piece, so it goes and turns with it. */
    function addRotationHandle(item) {
        removeRotationHandle();
        
        const group = furnitureLayer.querySelector(`[data-furniture-id="${item.id}"]`);
        if (!group) return;
        
        // Create rotation handle at the top center of furniture
        const handle = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        handle.classList.add('rotation-handle');
        handle.dataset.furnitureId = item.id;
        
        const outline = document.createElementNS('http://www.w3.org/2000/svg', 'rect'), pad = 6;
        for (const [name, value] of Object.entries({
            x: -pad, y: -pad, width: item.width + pad * 2, height: item.height + pad * 2, class: 'piece-outline', fill: 'none',
            stroke: canvas().selectionAlt, 'stroke-width': 1, 'stroke-dasharray': 4, 'vector-effect': 'non-scaling-stroke', 'pointer-events': 'none',
        })) outline.setAttribute(name, value);
        handle.appendChild(outline);
        
        // Line connecting to furniture
        const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        line.setAttribute('x1', item.width / 2);
        line.setAttribute('y1', -pad);
        line.setAttribute('x2', item.width / 2);
        line.setAttribute('y2', -20);
        line.setAttribute('stroke', canvas().selectionAlt);
        line.setAttribute('stroke-width', '2');
        handle.appendChild(line);
        
        // Circular handle
        const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        circle.setAttribute('cx', item.width / 2);
        circle.setAttribute('cy', -25);
        circle.setAttribute('r', 8);
        circle.setAttribute('fill', canvas().selectionAlt);
        circle.setAttribute('stroke', canvas().paper);
        circle.setAttribute('stroke-width', '2');
        circle.setAttribute('cursor', 'grab');
        handle.appendChild(circle);
        
        // Rotation icon inside circle
        const icon = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        icon.setAttribute('d', 'M' + (item.width / 2 - 4) + ',-27 A 4 4 0 1 1 ' + (item.width / 2 + 4) + ',-27');
        icon.setAttribute('fill', 'none');
        icon.setAttribute('stroke', canvas().paper);
        icon.setAttribute('stroke-width', '1.5');
        icon.setAttribute('stroke-linecap', 'round');
        handle.appendChild(icon);
        
        group.appendChild(handle);
    }
    
    function removeRotationHandle() {
        furnitureLayer.querySelectorAll('.rotation-handle').forEach(h => h.remove());
    }
    
    function deselectAll() {
        settleWalls();
        nudge = null;
        selectedElement = null;
        selectedElements = [];
        furnitureLayer.querySelectorAll('.selected').forEach(el => el.classList.remove('selected'));
        labelsLayer.querySelectorAll('.room-label').forEach(el => el.style.fill = '');
        wallsLayer.querySelectorAll('.wall-line.selected').forEach(el => el.classList.remove('selected'));
        wallsLayer.querySelectorAll('.door-element.selected, .window-element.selected, .garage-element.selected').forEach(el => el.classList.remove('selected'));
        wallsLayer.querySelectorAll('.imported-svg-element.selected, .imported-svg-group.selected').forEach(el => el.classList.remove('selected'));
        imageLayer.querySelectorAll('.reference-image.selected').forEach(el => el.classList.remove('selected'));
        removeRotationHandle();
        removeScaleHandles();
        hideProperties();
        closeRoomPanel();
        updateSelectionActionsPanel();
    }
    
    function selectAll() {
        deselectAll();
        selectedElements = [];
        for (const wall of walls) {
            selectedElements.push({ element: wall, type: 'wall' });
            if (wall.openings) {
                for (const opening of wall.openings) {
                    selectedElements.push({ element: { wall, opening }, type: 'opening' });
                }
            }
        }
        for (const item of furniture) {
            selectedElements.push({ element: item, type: 'furniture' });
        }
        for (const label of labels) {
            selectedElements.push({ element: label, type: 'label' });
        }
        for (const opening of freeformOpenings) {
            selectedElements.push({ element: { opening, freeform: true }, type: 'opening' });
        }
        for (const ref of referenceImages) {
            // A hidden one goes along with its plan, but there's nothing to select in it alone
            if (!isHidden(ref) || selectedElements.length) selectedElements.push({ element: ref, type: 'referenceImage' });
        }
        for (const imported of importedElements) {
            selectedElements.push({ element: imported, type: 'imported' });
        }
        if (selectedElements.length === 0) return;
        // Highlight all selected elements
        for (const sel of selectedElements) {
            if (sel.type === 'furniture') {
                const el = furnitureLayer.querySelector(`[data-furniture-id="${sel.element.id}"]`);
                if (el) el.classList.add('selected');
            } else if (sel.type === 'label') {
                const el = labelsLayer.querySelector(`[data-label-id="${sel.element.id}"]`);
                if (el) el.style.fill = 'var(--primary-color)';
            } else if (sel.type === 'wall') {
                const el = wallsLayer.querySelector(`[data-wall-id="${sel.element.id}"]`);
                if (el) el.classList.add('selected');
            } else if (sel.type === 'opening') {
                const el = wallsLayer.querySelector(`[data-opening-id="${sel.element.opening.id}"]`);
                if (el) el.classList.add('selected');
            } else if (sel.type === 'referenceImage') {
                const el = imageLayer.querySelector(`[data-ref-image-id="${sel.element.id}"]`);
                if (el) el.classList.add('selected');
            } else if (sel.type === 'imported' && sel.element.element) {
                sel.element.element.classList.add('selected');
            }
        }
        if (selectedElements.length === 1) {
            selectedElement = selectedElements[0];
            if (selectedElement.type === 'furniture') {
                addRotationHandle(selectedElement.element);
                showProperties(selectedElement.element);
            } else if (selectedElement.type === 'wall' || selectedElement.type === 'label' || selectedElement.type === 'imported') {
                if (selectedElement.type === 'wall') showPropertiesForWall(selectedElement.element);
                showScaleHandles();
            } else if (selectedElement.type === 'referenceImage') {
                showReferenceImageControls(selectedElement.element);
                showScaleHandles();
            }
        } else {
            hideProperties();
            showScaleHandles();
        }
        updateSelectionActionsPanel();
    }
    
    // --- Scale handles for selected elements ---
    let isScaling = false;
    /** From the corner being dragged to where it was grabbed, so it doesn't jump to the pointer. */
    let scaleGrab = { x: 0, y: 0 };
    let handlesZoom = 0;
    const onlyImagesSelected = () => selectedElements.length > 0 && selectedElements.every(s => s.type === 'referenceImage');
    let scaleHandle = null;
    let scaleOrigin = null; // The anchor corner (opposite of the handle being dragged)
    let scaleBBoxStart = null; // Bounding box at drag start
    let scaleStartPositions = null; // Snapshot of element positions at drag start
    
    // --- Group rotation ---
    let isRotatingSelection = false;
    let selectionRotationStart = 0; // angle (deg) when drag started
    let selectionRotationCenter = null; // { x, y }
    
    function getSelectionBBox() {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        let hasScalable = false;
        
        for (const sel of selectedElements) {
            if (sel.type === 'wall') {
                for (const p of wallPoints(sel.element)) {
                    minX = Math.min(minX, p.x);
                    minY = Math.min(minY, p.y);
                    maxX = Math.max(maxX, p.x);
                    maxY = Math.max(maxY, p.y);
                }
                hasScalable = true;
            } else if (sel.type === 'label') {
                minX = Math.min(minX, sel.element.x);
                minY = Math.min(minY, sel.element.y);
                maxX = Math.max(maxX, sel.element.x);
                maxY = Math.max(maxY, sel.element.y);
                hasScalable = true;
            } else if (sel.type === 'furniture') {
                // Include furniture in bbox for positioning but it won't scale
                const { x, y } = boxOf(sel.element);
                minX = Math.min(minX, x[0]);
                minY = Math.min(minY, y[0]);
                maxX = Math.max(maxX, x[1]);
                maxY = Math.max(maxY, y[1]);
            } else if (sel.type === 'opening') {
                const payload = sel.element;
                const b = payload.freeform
                    ? getFreeformOpeningMarqueeBounds(payload.opening)
                    : getWallOpeningMarqueeBounds(payload.wall, payload.opening);
                if (b) {
                    minX = Math.min(minX, b.minX);
                    minY = Math.min(minY, b.minY);
                    maxX = Math.max(maxX, b.maxX);
                    maxY = Math.max(maxY, b.maxY);
                }
            } else if (sel.type === 'referenceImage') {
                const r = sel.element;
                minX = Math.min(minX, r.x);
                minY = Math.min(minY, r.y);
                maxX = Math.max(maxX, r.x + r.width);
                maxY = Math.max(maxY, r.y + r.height);
                hasScalable = true;
            }
        }
        
        if (minX === Infinity) return null;
        return { x: minX, y: minY, width: maxX - minX, height: maxY - minY, hasScalable };
    }
    
    /** The middle of a wall's curve. */
    function bendMiddle(wall) {
        const { deep, along, u } = bendOf(wall);
        return { x: (wall.start.x + wall.end.x) / 2 + u.x * along - u.y * deep, y: (wall.start.y + wall.end.y) / 2 + u.y * along + u.x * deep };
    }

    /**
     * From the middle of a wall to its dot. A curve's is on it, or beside it where that's covered. A straight wall's is beside it, so the wall can still be
     * dragged by its middle: inside, and as near the middle as is clear of its length and what turns or detaches it.
     */
    function bendDotOff(wall) {
        const { u, across } = bendOf(wall), middle = bendMiddle(wall), center = getWallsCenter(), box = getSelectionBBox(), r = bendDotSize() / zoom;
        const inside = -u.y * (center.x - middle.x) + u.x * (center.y - middle.y) < 0 ? -1 : 1;
        const beside = thicknessOf(wall) / 2 + r + 12 / zoom, room = r + 5 / zoom, top = box.x + box.width / 2;
        const taken = [...dimensionsLayer.querySelectorAll('.dimension-text')].map(text => text.getBBox());
        taken.push({ x: top - 48 / zoom, y: box.y - 48 / zoom, width: 96 / zoom, height: 48 / zoom }, { x: top - 8, y: box.y - 36, width: 16, height: 36 });
        const clear = (off) => { const x = middle.x + off.x, y = middle.y + off.y; return !taken.some(b => x + room > b.x && x - room < b.x + b.width && y + room > b.y && y - room < b.y + b.height); };
        const spots = [[inside, 1], [-inside, 1], [-inside, 2]].flatMap(([side, times]) => [0, 0.15, -0.15, 0.3, -0.3]
            .filter(share => !share || (0.5 - Math.abs(share)) * across > room + 14 / zoom)
            .map(share => ({ x: u.x * share * across - u.y * side * beside * times, y: u.y * share * across + u.x * side * beside * times })));
        if (wall.control) spots.splice(0, Infinity, { x: 0, y: 0 }, spots[0]);
        return spots.find(clear) || spots[0];
    }

    /** Across half a wall's dot, on screen. */
    const bendDotSize = () => (matchMedia('(pointer: coarse)').matches ? 13 : 8);

    /** Bend the wall so the middle of its curve is under the pointer: as deep as the grid has it, and even, or as lopsided as it was, when it's nearly that. */
    function dragBend(pos) {
        const { element: wall, grab, along: was } = dragTarget, { u } = bendOf(wall);
        const x = pos.x - grab.x - (wall.start.x + wall.end.x) / 2, y = pos.y - grab.y - (wall.start.y + wall.end.y) / 2;
        const deep = x * -u.y + y * u.x, along = x * u.x + y * u.y, step = gridStepFeet(unit) * scale;
        const near = [was, 0].find(v => Math.abs(along - v) < axisSnapThreshold());
        const onGrid = (v) => (snapToGrid ? Math.round(v / step) * step : v), to = near ?? along;
        // As far that way as its doors and windows fit
        const from = bendOf(wall), TRIES = 24;
        let tries = 0;
        while (tries < TRIES && !bendWall(wall, { deep: onGrid(deep + (from.deep - deep) * tries / TRIES), along: to + (from.along - to) * tries / TRIES })) tries++;
        const stopped = tries > 0, changed = stopped !== !!dragTarget.stopped;
        dragTarget.stopped = stopped;
        if (tries < TRIES) redrawAll();
        else if (changed) showScaleHandles();
        if (!changed) return;
        dragTarget.unsay?.();
        dragTarget.unsay = stopped ? showToast('The wall can\u2019t bend further that way: its doors and windows wouldn\u2019t fit.', 'info') : null;
    }

    function showScaleHandles() {
        removeScaleHandles();
        if (selectedElements.length === 1 && selectedElements[0].type === 'furniture') return; // it has its own, turned with it: see addRotationHandle
        const bbox = getSelectionBBox();
        if (!bbox) return;
        // Show bbox + rotation for any selection; corner scale handles only when selection has scalable elements
        const pad = 6;
        // An image's handles stay the same size on screen: it's often traced zoomed far out
        const handleSize = onlyImagesSelected() ? (matchMedia('(pointer: coarse)').matches ? 26 : 14) / zoom : 10;
        handlesZoom = zoom;
        const positions = {
            nw: { x: bbox.x - pad, y: bbox.y - pad },
            ne: { x: bbox.x + bbox.width + pad, y: bbox.y - pad },
            se: { x: bbox.x + bbox.width + pad, y: bbox.y + bbox.height + pad },
            sw: { x: bbox.x - pad, y: bbox.y + bbox.height + pad }
        };
        
        const floorPlanGroup = document.getElementById('floor-plan-group');
        
        // Bounding box outline (draggable)
        const outline = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        outline.setAttribute('x', bbox.x - pad);
        outline.setAttribute('y', bbox.y - pad);
        outline.setAttribute('width', bbox.width + pad * 2);
        outline.setAttribute('height', bbox.height + pad * 2);
        outline.setAttribute('fill', 'rgba(20, 88, 63, 0.03)');
        outline.setAttribute('stroke', 'var(--primary-color, #14583f)');
        outline.setAttribute('stroke-width', 1 / zoom);
        outline.setAttribute('stroke-dasharray', `${4 / zoom}`);
        outline.classList.add('scale-handle-group', 'scale-bbox');
        outline.style.cursor = 'move';
        // A door or window is dragged by itself: its box would only cover the wall beside it
        if (selectedElements.length === 1 && selectedElements[0].type === 'opening') outline.style.pointerEvents = 'none';
        floorPlanGroup.appendChild(outline);
        
        // Corner scale handles (only when selection contains walls/labels/etc. that scale)
        if (bbox.hasScalable) {
            for (const [corner, pos] of Object.entries(positions)) {
                const handle = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
                handle.setAttribute('x', pos.x - handleSize / 2);
                handle.setAttribute('y', pos.y - handleSize / 2);
                handle.setAttribute('width', handleSize);
                handle.setAttribute('height', handleSize);
                handle.setAttribute('fill', 'white');
                handle.setAttribute('stroke', 'var(--primary-color, #14583f)');
                handle.setAttribute('stroke-width', 1.5 / zoom);
                handle.setAttribute('rx', 2);
                handle.classList.add('scale-handle-group', 'scale-handle');
                handle.dataset.scaleCorner = corner;
                handle.style.cursor = corner === 'nw' || corner === 'se' ? 'nwse-resize' : 'nesw-resize';
                floorPlanGroup.appendChild(handle);
            }
        }
        
        // How a wall bends
        const bent = selectedElements.length === 1 && selectedElements[0].type === 'wall' && selectedElements[0].element;
        const addBendHandle = () => {
            const held = isDragging && dragTarget?.type === 'bend';
            // A straight wall that's tiny on screen has no room for it beside its other handles
            if (!bent || !(bent.control || held || bendOf(bent).across * zoom > 60)) return;
            const on = bendMiddle(bent), off = held ? dragTarget.off : bendDotOff(bent), middle = { x: on.x + off.x, y: on.y + off.y };
            if (!held && (off.x || off.y)) {
                const { u } = bendOf(bent), along = off.x * u.x + off.y * u.y;
                const stem = document.createElementNS('http://www.w3.org/2000/svg', 'line');
                for (const [name, value] of Object.entries({ x1: on.x + u.x * along, y1: on.y + u.y * along, x2: middle.x, y2: middle.y, 'stroke-width': 1.5 / zoom, class: 'scale-handle-group bend-stem' })) stem.setAttribute(name, value);
                floorPlanGroup.appendChild(stem);
            }
            const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
            for (const [name, value] of Object.entries({ cx: middle.x, cy: middle.y, r: bendDotSize() / zoom, 'stroke-width': 2.5 / zoom, class: `scale-handle-group bend-handle${held && dragTarget.stopped ? ' is-stopped' : ''}` })) dot.setAttribute(name, value);
            dot.appendChild(document.createElementNS('http://www.w3.org/2000/svg', 'title')).textContent = bent.control ? 'Drag to change the bend' : 'Drag to bend this wall';
            floorPlanGroup.appendChild(dot);
        };

        // Images, doors and windows don't turn
        if (!selectedElements.some(sel => ['wall', 'label', 'furniture'].includes(sel.type))) {
            showSelectionActions(bbox);
            return;
        }

        // Rotation handle above bbox center (for single or multi selection)
        const cx = bbox.x + bbox.width / 2;
        const cy = bbox.y;
        const rotHandleY = cy - 28;
        const rotGroup = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        rotGroup.classList.add('scale-handle-group', 'selection-rotation-handle');
        rotGroup.style.cursor = 'grab';
        const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        line.setAttribute('x1', cx);
        line.setAttribute('y1', cy);
        line.setAttribute('x2', cx);
        line.setAttribute('y2', rotHandleY);
        line.setAttribute('stroke', 'var(--primary-color, #14583f)');
        line.setAttribute('stroke-width', 1.5 / zoom);
        rotGroup.appendChild(line);
        const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        circle.setAttribute('cx', cx);
        circle.setAttribute('cy', rotHandleY);
        circle.setAttribute('r', 8);
        circle.setAttribute('fill', 'var(--primary-color, #14583f)');
        circle.setAttribute('stroke', canvas().paper);
        circle.setAttribute('stroke-width', 1.5 / zoom);
        rotGroup.appendChild(circle);
        floorPlanGroup.appendChild(rotGroup);
        addBendHandle();
        
        showSelectionActions(bbox);
    }
    
    function removeScaleHandles() {
        document.querySelectorAll('.scale-handle-group').forEach(el => el.remove());
        document.getElementById('selection-actions')?.remove();
    }
    
    function hasSharedCorners() {
        const selectedWalls = selectedElements.filter(s => s.type === 'wall').map(s => s.element);
        if (selectedWalls.length === 0) return false;
        
        const selectedWallIds = new Set(selectedWalls.map(w => w.id));
        
        for (const wall of selectedWalls) {
            for (const c of [wall.start, wall.end]) {
                const hasUnselectedWall = c.walls.some(w => !selectedWallIds.has(w.id));
                if (hasUnselectedWall) return true;
            }
        }
        return false;
    }
    
    function showSelectionActions(bbox) {
        document.getElementById('selection-actions')?.remove();
        if (!hasSharedCorners()) return;
        
        const wrapper = document.getElementById('layout-canvas-wrapper');
        if (!wrapper) return;
        
        const container = document.createElement('div');
        container.id = 'selection-actions';
        container.className = 'selection-actions';
        
        // Position above the bounding box top-center, in screen coords
        const screenX = bbox.x * zoom + bbox.width * zoom / 2 + panOffset.x;
        const screenY = bbox.y * zoom + panOffset.y - 10;
        
        container.style.left = screenX + 'px';
        container.style.top = screenY + 'px';
        
        const btn = document.createElement('button');
        btn.className = 'selection-action-btn';
        btn.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line></svg> Detach`;
        btn.dataset.tooltip = 'Detach walls';
        btn.setAttribute('aria-label', 'Detach selected walls from connected walls');
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            detachSelectedWalls();
        });
        
        container.appendChild(btn);
        wrapper.appendChild(container);
    }
    
    function detachSelectedWalls() {
        const selectedWalls = selectedElements.filter(s => s.type === 'wall').map(s => s.element);
        if (selectedWalls.length === 0) return;
        
        addToHistory();
        
        const selectedWallIds = new Set(selectedWalls.map(w => w.id));
        const processedCorners = new Map(); // old corner id -> new corner
        
        for (const wall of selectedWalls) {
            for (const endpoint of ['start', 'end']) {
                const corner = wall[endpoint];
                const hasUnselectedWall = corner.walls.some(w => !selectedWallIds.has(w.id));
                
                if (hasUnselectedWall && !processedCorners.has(corner.id)) {
                    // Create a duplicate corner at the same position
                    const newCorner = {
                        id: 'corner-' + Date.now() + '-' + Math.random().toString(36).substr(2, 9),
                        x: corner.x,
                        y: corner.y,
                        walls: []
                    };
                    corners.push(newCorner);
                    processedCorners.set(corner.id, newCorner);
                }
            }
        }
        
        // Rewire selected walls to use the new corners
        for (const wall of selectedWalls) {
            for (const endpoint of ['start', 'end']) {
                const oldCorner = wall[endpoint];
                const newCorner = processedCorners.get(oldCorner.id);
                if (newCorner) {
                    // Remove this wall from the old corner
                    oldCorner.walls = oldCorner.walls.filter(w => w.id !== wall.id);
                    // Point wall to new corner
                    wall[endpoint] = newCorner;
                    newCorner.walls.push(wall);
                }
            }
        }
        
        redrawAll();
        showScaleHandles();
    }
    
    function snapshotPositions() {
        const snap = { corners: {}, controls: {}, furniture: {}, labels: {}, referenceImages: {} };
        const seenCorners = new Set();
        
        for (const sel of selectedElements) {
            if (sel.type === 'wall') {
                if (sel.element.control) snap.controls[sel.element.id] = { ...sel.element.control };
                for (const c of [sel.element.start, sel.element.end]) {
                    if (!seenCorners.has(c.id)) {
                        snap.corners[c.id] = { x: c.x, y: c.y };
                        seenCorners.add(c.id);
                    }
                }
            } else if (sel.type === 'furniture') {
                snap.furniture[sel.element.id] = { x: sel.element.x, y: sel.element.y };
            } else if (sel.type === 'label') {
                snap.labels[sel.element.id] = { x: sel.element.x, y: sel.element.y };
            } else if (sel.type === 'referenceImage') {
                const r = sel.element;
                snap.referenceImages[r.id] = { x: r.x, y: r.y, width: r.width, height: r.height };
            }
        }
        return snap;
    }
    
    function applyScale(corner, mousePos) {
        if (!scaleBBoxStart || !scaleStartPositions) return;
        
        const bbox = scaleBBoxStart;
        
        // Anchor is the opposite corner
        const anchorX = corner.includes('e') ? bbox.x : bbox.x + bbox.width;
        const anchorY = corner.includes('s') ? bbox.y : bbox.y + bbox.height;
        
        // Original far edge from anchor
        const origFarX = corner.includes('e') ? bbox.x + bbox.width : bbox.x;
        const origFarY = corner.includes('s') ? bbox.y + bbox.height : bbox.y;
        
        const origW = origFarX - anchorX;
        const origH = origFarY - anchorY;
        
        if (Math.abs(origW) < 1 || Math.abs(origH) < 1) return;
        
        // Distance from anchor to current handle position
        let newW = mousePos.x - scaleGrab.x - anchorX;
        let newH = mousePos.y - scaleGrab.y - anchorY;
        
        // Prevent the handle from crossing over the anchor, which would flip the geometry.
        // This keeps scaling on the side being dragged and avoids the line "jumping" to the opposite side.
        const minSize = 5;
        if (origW > 0) {
            newW = Math.max(newW, minSize);
        } else {
            newW = Math.min(newW, -minSize);
        }
        if (origH > 0) {
            newH = Math.max(newH, minSize);
        } else {
            newH = Math.min(newH, -minSize);
        }
        
        // Uniform scale based on the larger axis change
        const sx = newW / origW;
        const sy = newH / origH;
        let uniScale = Math.max(0.1, (Math.abs(sx) + Math.abs(sy)) / 2);
        // An image keeps its shape, and at least a foot of its shorter side
        for (const o of Object.values(scaleStartPositions.referenceImages)) uniScale = Math.max(uniScale, Math.min(1, scale / Math.min(o.width, o.height)));
        const { whole, ends } = selectedWalls(), was = scaleStartPositions;
        const scaleWalls = (by) => {
            for (const wall of whole) {
                const bend = was.controls[wall.id];
                if (bend) wall.control = { x: anchorX + (bend.x - anchorX) * by, y: anchorY + (bend.y - anchorY) * by };
            }
            for (const c of ends) {
                const from = was.corners[c.id];
                if (from) { c.x = anchorX + (from.x - anchorX) * by; c.y = anchorY + (from.y - anchorY) * by; }
            }
        };
        if (ends.length) {
            const wanted = uniScale;
            uniScale = 1 + (wanted - 1) * holdWalls(ends, null, share => scaleWalls(1 + (wanted - 1) * share));
        }
        // Always keep the scale factor positive so geometry stays on the same side
        const finalSx = uniScale;
        const finalSy = uniScale;
        
        const snap = scaleStartPositions;
        
        // Walls are done; furniture keeps its size
        for (const sel of selectedElements) {
            if (sel.type === 'furniture') {
                // Move furniture position proportionally but don't change its size
                if (snap.furniture[sel.element.id]) {
                    sel.element.x = anchorX + (snap.furniture[sel.element.id].x - anchorX) * finalSx;
                    sel.element.y = anchorY + (snap.furniture[sel.element.id].y - anchorY) * finalSy;
                }
            } else if (sel.type === 'label') {
                if (snap.labels[sel.element.id]) {
                    sel.element.x = anchorX + (snap.labels[sel.element.id].x - anchorX) * finalSx;
                    sel.element.y = anchorY + (snap.labels[sel.element.id].y - anchorY) * finalSy;
                }
            } else if (sel.type === 'referenceImage') {
                const r = sel.element;
                const o = snap.referenceImages && snap.referenceImages[r.id];
                if (o) {
                    r.x = anchorX + (o.x - anchorX) * finalSx;
                    r.y = anchorY + (o.y - anchorY) * finalSy;
                    r.width = o.width * finalSx;
                    r.height = o.height * finalSy;
                    placeImage(r);
                    showImageSize(r);
                }
            }
        }
        
        if (!onlyImagesSelected()) redrawAll(); // nothing else moves with an image
        showScaleHandles();
    }
    
    // Marquee selection functions
    function createMarqueeBox(start) {
        removeMarqueeBox();
        
        const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        rect.setAttribute('x', start.x);
        rect.setAttribute('y', start.y);
        rect.setAttribute('width', 0);
        rect.setAttribute('height', 0);
        rect.classList.add('marquee-selection');
        rect.id = 'marquee-selection';
        
        const floorPlanGroup = document.getElementById('floor-plan-group');
        floorPlanGroup.appendChild(rect);
        marqueeBox = rect;
    }
    
    function updateMarqueeBox(start, end) {
        if (!marqueeBox) return;
        
        const x = Math.min(start.x, end.x);
        const y = Math.min(start.y, end.y);
        const width = Math.abs(end.x - start.x);
        const height = Math.abs(end.y - start.y);
        
        marqueeBox.setAttribute('x', x);
        marqueeBox.setAttribute('y', y);
        marqueeBox.setAttribute('width', width);
        marqueeBox.setAttribute('height', height);
    }
    
    function removeMarqueeBox() {
        document.getElementById('marquee-selection')?.remove();
        marqueeBox = null;
    }
    
    /** Axis-aligned bounds of a wall opening's hit rect (matches renderOpening hit area). */
    function getWallOpeningMarqueeBounds(wall, opening) {
        const wallThickness = thicknessOf(wall);
        if (wallLengthOf(wall) < 1e-6) return null;
        const { x: cx, y: cy, dx: ux, dy: uy, width } = openingOn(wall, opening);
        const halfWidth = width / 2;
        const hitPadding = Math.max(8, wallThickness);
        const lxMin = -halfWidth - hitPadding;
        const lxMax = halfWidth + hitPadding;
        const lyMin = -wallThickness / 2 - hitPadding;
        const lyMax = wallThickness / 2 + hitPadding;
        const corners = [
            { lx: lxMin, ly: lyMin },
            { lx: lxMax, ly: lyMin },
            { lx: lxMax, ly: lyMax },
            { lx: lxMin, ly: lyMax }
        ];
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const c of corners) {
            const wx = cx + c.lx * ux - c.ly * uy;
            const wy = cy + c.lx * uy + c.ly * ux;
            minX = Math.min(minX, wx);
            maxX = Math.max(maxX, wx);
            minY = Math.min(minY, wy);
            maxY = Math.max(maxY, wy);
        }
        return { minX, minY, maxX, maxY };
    }
    
    /** Axis-aligned bounds of a freeform opening (matches visual extent in renderFreeformOpening). */
    function getFreeformOpeningMarqueeBounds(opening) {
        const dx = opening.end.x - opening.start.x;
        const dy = opening.end.y - opening.start.y;
        const length = Math.sqrt(dx * dx + dy * dy);
        if (length < 1e-6) return null;
        const ux = dx / length;
        const uy = dy / length;
        const cx = (opening.start.x + opening.end.x) / 2;
        const cy = (opening.start.y + opening.end.y) / 2;
        const halfL = length / 2;
        const hitPadding = Math.max(8, wallThickness);
        let lxMin;
        let lxMax;
        let lyMin;
        let lyMax;
        if (opening.type === 'door') {
            const arcR = doorShape(opening, length, wallThickness, scale).out;
            lxMin = -halfL - hitPadding;
            lxMax = halfL + hitPadding;
            lyMin = -Math.max(arcR, wallThickness / 2) - hitPadding;
            lyMax = wallThickness / 2 + hitPadding;
        } else {
            lxMin = -halfL - hitPadding;
            lxMax = halfL + hitPadding;
            lyMin = -wallThickness / 2 - hitPadding;
            lyMax = wallThickness / 2 + hitPadding;
        }
        const corners = [
            { lx: lxMin, ly: lyMin },
            { lx: lxMax, ly: lyMin },
            { lx: lxMax, ly: lyMax },
            { lx: lxMin, ly: lyMax }
        ];
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const c of corners) {
            const wx = cx + c.lx * ux - c.ly * uy;
            const wy = cy + c.lx * uy + c.ly * ux;
            minX = Math.min(minX, wx);
            maxX = Math.max(maxX, wx);
            minY = Math.min(minY, wy);
            maxY = Math.max(maxY, wy);
        }
        return { minX, minY, maxX, maxY };
    }
    
    function marqueeBoundsOverlap(b, mx1, my1, mx2, my2) {
        return b.minX < mx2 && b.maxX > mx1 && b.minY < my2 && b.maxY > my1;
    }
    
    function finishMarqueeSelection(start, end) {
        const x1 = Math.min(start.x, end.x);
        const y1 = Math.min(start.y, end.y);
        const x2 = Math.max(start.x, end.x);
        const y2 = Math.max(start.y, end.y);
        
        // If the box is too small, treat as a click (deselect)
        if (Math.abs(x2 - x1) < 5 && Math.abs(y2 - y1) < 5) {
            chooseRoomAt(end);
            return;
        }
        
        selectedElements = [];
        
        // Find walls within or intersecting the box
        for (const wall of walls) {
            // Check if wall intersects with selection box
            if (lineIntersectsRect(wall.start, wall.end, x1, y1, x2, y2)) {
                selectedElements.push({ element: wall, type: 'wall' });
            }
        }
        
        // Find furniture within the box
        for (const item of furniture) {
            if (pieceInBox(item, { left: x1, right: x2, top: y1, bottom: y2 }, scale)) {
                selectedElements.push({ element: item, type: 'furniture' });
            }
        }
        
        // Find labels within the box
        for (const label of labels) {
            if (label.x >= x1 && label.x <= x2 && label.y >= y1 && label.y <= y2) {
                selectedElements.push({ element: label, type: 'label' });
            }
        }
        
        // Wall-attached doors/windows (same payload shape as click selection)
        for (const wall of walls) {
            if (!wall.openings || wall.openings.length === 0) continue;
            for (const opening of wall.openings) {
                const b = getWallOpeningMarqueeBounds(wall, opening);
                if (b && marqueeBoundsOverlap(b, x1, y1, x2, y2)) {
                    selectedElements.push({ element: { wall, opening }, type: 'opening' });
                }
            }
        }
        
        // Freeform doors/windows
        for (const opening of freeformOpenings) {
            const b = getFreeformOpeningMarqueeBounds(opening);
            if (b && marqueeBoundsOverlap(b, x1, y1, x2, y2)) {
                selectedElements.push({ element: { opening, freeform: true }, type: 'opening' });
            }
        }
        
        // Reference images
        for (const ref of referenceImages) {
            const b = {
                minX: ref.x,
                minY: ref.y,
                maxX: ref.x + ref.width,
                maxY: ref.y + ref.height
            };
            if (marqueeBoundsOverlap(b, x1, y1, x2, y2)) {
                selectedElements.push({ element: ref, type: 'referenceImage' });
            }
        }
        
        // Highlight all selected elements
        for (const sel of selectedElements) {
            if (sel.type === 'furniture') {
                const el = furnitureLayer.querySelector(`[data-furniture-id="${sel.element.id}"]`);
                if (el) el.classList.add('selected');
            } else if (sel.type === 'label') {
                const el = labelsLayer.querySelector(`[data-label-id="${sel.element.id}"]`);
                if (el) el.style.fill = 'var(--primary-color)';
            } else if (sel.type === 'wall') {
                const el = wallsLayer.querySelector(`[data-wall-id="${sel.element.id}"]`);
                if (el) el.classList.add('selected');
            } else if (sel.type === 'opening') {
                const oid = sel.element.opening.id;
                const el = wallsLayer.querySelector(`[data-opening-id="${oid}"]`);
                if (el) el.classList.add('selected');
            } else if (sel.type === 'referenceImage') {
                const el = imageLayer.querySelector(`[data-ref-image-id="${sel.element.id}"]`);
                if (el) el.classList.add('selected');
            }
        }
        
        // Update selectedElement for single selection compatibility
        removeRotationHandle();
        if (selectedElements.length === 1) {
            selectedElement = selectedElements[0];
            if (selectedElement.type === 'furniture') {
                addRotationHandle(selectedElement.element);
                showProperties(selectedElement.element);
            } else if (selectedElement.type === 'opening') {
                showPropertiesForOpening(selectedElement.element);
            } else if (selectedElement.type === 'wall') {
                showPropertiesForWall(selectedElement.element);
            } else if (selectedElement.type === 'referenceImage') {
                showReferenceImageControls(selectedElement.element);
                showScaleHandles();
            }
        } else if (selectedElements.length > 1) {
            selectedElement = null;
            hideProperties();
        } else {
            selectedElement = null;
            hideProperties();
        }
        
        // Show scale handles if any scalable elements are selected
        if (selectedElements.length > 0) {
            showScaleHandles();
        }
    }
    
    function rotatePointAround(px, py, cx, cy, angleDeg) {
        const rad = (angleDeg * Math.PI) / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        const dx = px - cx;
        const dy = py - cy;
        return {
            x: cx + dx * cos - dy * sin,
            y: cy + dx * sin + dy * cos
        };
    }
    
    function rotateSelectionBy(degrees, fixedCenter, skipHistory) {
        const bbox = getSelectionBBox();
        if (!bbox || selectedElements.length === 0) return;
        const cx = fixedCenter ? fixedCenter.x : bbox.x + bbox.width / 2;
        const cy = fixedCenter ? fixedCenter.y : bbox.y + bbox.height / 2;
        
        if (!skipHistory) { addToHistory(); wallHold = null; }
        const { whole, ends } = selectedWalls();
        if (ends.length) {
            const wanted = (wallHold?.wanted || 0) + degrees, done = wallHold?.done || 0, now = ends.map(({ x, y }) => ({ x, y }));
            const share = holdWalls(ends, whole, t => {
                for (const c of ends) { const from = wallHold.from.get(c); Object.assign(c, rotatePointAround(from.x, from.y, cx, cy, wanted * t)); }
            });
            ends.forEach((c, i) => Object.assign(c, now[i]));
            if (wallHold.held.length) degrees = wanted * share - done;
            Object.assign(wallHold, { wanted, done: done + degrees });
        }
        
        const movedCornerIds = new Set();
        for (const sel of selectedElements) {
            if (sel.type === 'wall') {
                const wall = sel.element;
                if (wall.control) wall.control = rotatePointAround(wall.control.x, wall.control.y, cx, cy, degrees);
                for (const corner of [wall.start, wall.end]) {
                    if (movedCornerIds.has(corner.id)) continue;
                    movedCornerIds.add(corner.id);
                    const p = rotatePointAround(corner.x, corner.y, cx, cy, degrees);
                    corner.x = p.x;
                    corner.y = p.y;
                }
            } else if (sel.type === 'label') {
                const label = sel.element;
                const p = rotatePointAround(label.x, label.y, cx, cy, degrees);
                label.x = p.x;
                label.y = p.y;
            } else if (sel.type === 'furniture') {
                const item = sel.element;
                const centerX = item.x + item.width / 2;
                const centerY = item.y + item.height / 2;
                const p = rotatePointAround(centerX, centerY, cx, cy, degrees);
                item.x = p.x - item.width / 2;
                item.y = p.y - item.height / 2;
                item.rotation = (item.rotation + degrees) % 360;
                if (item.rotation < 0) item.rotation += 360;
            }
            // imported: rotation would require consistent position storage; skip for now
        }
        if (!skipHistory) wallHold = null;
        redrawAll();
        showScaleHandles();
    }
    
    /** The walls that are selected, and their corners. */
    function selectedWalls() {
        const whole = new Set(selectedElements.filter(s => s.type === 'wall').map(s => s.element));
        return { whole, ends: [...new Set([...whole].flatMap(w => [w.start, w.end]))] };
    }

    function moveSelectedElements(dx, dy) {
        const { whole, ends } = selectedWalls();
        if (ends.length) {
            // What a stopped wall hasn't moved is kept, so that it's back under the pointer when there's room
            const wanted = { x: (wallHold?.wanted?.x || 0) + dx, y: (wallHold?.wanted?.y || 0) + dy }, done = wallHold?.done || { x: 0, y: 0 }, now = ends.map(({ x, y }) => ({ x, y }));
            const share = holdWalls(ends, whole, t => {
                for (const c of ends) { const from = wallHold.from.get(c); c.x = from.x + wanted.x * t; c.y = from.y + wanted.y * t; }
            });
            ends.forEach((c, i) => Object.assign(c, now[i]));
            if (share < 1) { dx = wanted.x * share - done.x; dy = wanted.y * share - done.y; }
            else if (wallHold.held.length) { dx = wanted.x - done.x; dy = wanted.y - done.y; }
            Object.assign(wallHold, { wanted, done: { x: done.x + dx, y: done.y + dy } });
        }
        // Track corners already moved so shared corners aren't moved twice
        const movedCornerIds = new Set();
        
        for (const sel of selectedElements) {
            if (sel.type === 'wall') {
                const wall = sel.element;
                // Move start corner if not already moved
                if (!movedCornerIds.has(wall.start.id)) {
                    wall.start.x += dx;
                    wall.start.y += dy;
                    movedCornerIds.add(wall.start.id);
                }
                // Move end corner if not already moved
                if (!movedCornerIds.has(wall.end.id)) {
                    wall.end.x += dx;
                    wall.end.y += dy;
                    movedCornerIds.add(wall.end.id);
                }
            } else if (sel.type === 'furniture') {
                sel.element.x += dx;
                sel.element.y += dy;
                
                const el = furnitureLayer.querySelector(`[data-furniture-id="${sel.element.id}"]`);
                if (el) {
                    el.setAttribute('transform', `translate(${sel.element.x}, ${sel.element.y}) rotate(${sel.element.rotation}, ${sel.element.width / 2}, ${sel.element.height / 2})`);
                }
            } else if (sel.type === 'label') {
                sel.element.x += dx;
                sel.element.y += dy;
                
                const el = labelsLayer.querySelector(`[data-label-id="${sel.element.id}"]`);
                if (el) {
                    el.setAttribute('x', sel.element.x);
                    el.setAttribute('y', sel.element.y);
                }
            } else if (sel.type === 'opening') {
                if (sel.element.freeform) slideFreeformOpeningByDelta(sel.element.opening, dx, dy);
            } else if (sel.type === 'referenceImage') {
                const r = sel.element;
                r.x += dx;
                r.y += dy;
                const imgEl = imageLayer.querySelector(`[data-ref-image-id="${r.id}"]`);
                if (imgEl) {
                    imgEl.setAttribute('x', r.x);
                    imgEl.setAttribute('y', r.y);
                }
            }
        }
        
        // Those on a wall that's moving go with it
        const sliding = selectedElements.filter(s => s.type === 'opening' && !s.element.freeform && !whole.has(s.element.wall)).map(s => s.element);
        slideWallOpenings(sliding, dx, dy);
        // They aren't where they began any more
        if (sliding.some(({ wall }) => wallHold?.held?.some(h => h.wall === wall))) wallHold = { stopped: wallHold.stopped, unsay: wallHold.unsay };

        // A curve bends round a point of its own, which goes along when both its ends do
        for (const w of walls) {
            if (w.control && movedCornerIds.has(w.start.id) && movedCornerIds.has(w.end.id)) w.control = { ...w.control, x: w.control.x + dx, y: w.control.y + dy };
        }
        if (dx || dy) selectedElements.forEach(s => { if (s.type === 'wall') movedWalls.add(s.element); });

        // Redraw walls and corners if any were moved
        if (movedCornerIds.size > 0) {
            redrawAll();
        } else if (selectedElements.some(s => s.type === 'opening')) {
            redrawWalls();
        }
    }
    
    function isElementSelected(element, type) {
        if (type === 'opening' && element && element.opening) {
            return selectedElements.some(sel => sel.type === 'opening' && sel.element.opening.id === element.opening.id);
        }
        if (type === 'referenceImage' && element && element.id) {
            return selectedElements.some(sel => sel.type === 'referenceImage' && sel.element.id === element.id);
        }
        return selectedElements.some(sel => sel.element === element && sel.type === type);
    }
    
    // Check if a line segment intersects with a rectangle
    function lineIntersectsRect(p1, p2, x1, y1, x2, y2) {
        // Check if either endpoint is inside the rectangle
        if ((p1.x >= x1 && p1.x <= x2 && p1.y >= y1 && p1.y <= y2) ||
            (p2.x >= x1 && p2.x <= x2 && p2.y >= y1 && p2.y <= y2)) {
            return true;
        }
        
        // Check if line intersects any edge of the rectangle
        return lineIntersectsLine(p1, p2, {x: x1, y: y1}, {x: x2, y: y1}) || // top
               lineIntersectsLine(p1, p2, {x: x2, y: y1}, {x: x2, y: y2}) || // right
               lineIntersectsLine(p1, p2, {x: x1, y: y2}, {x: x2, y: y2}) || // bottom
               lineIntersectsLine(p1, p2, {x: x1, y: y1}, {x: x1, y: y2});   // left
    }
    
    // Check if two line segments intersect
    function lineIntersectsLine(p1, p2, p3, p4) {
        const d1 = direction(p3, p4, p1);
        const d2 = direction(p3, p4, p2);
        const d3 = direction(p1, p2, p3);
        const d4 = direction(p1, p2, p4);
        
        if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) &&
            ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
            return true;
        }
        
        if (d1 === 0 && onSegment(p3, p4, p1)) return true;
        if (d2 === 0 && onSegment(p3, p4, p2)) return true;
        if (d3 === 0 && onSegment(p1, p2, p3)) return true;
        if (d4 === 0 && onSegment(p1, p2, p4)) return true;
        
        return false;
    }
    
    function direction(p1, p2, p3) {
        return (p3.x - p1.x) * (p2.y - p1.y) - (p2.x - p1.x) * (p3.y - p1.y);
    }
    
    function onSegment(p1, p2, p) {
        return p.x >= Math.min(p1.x, p2.x) && p.x <= Math.max(p1.x, p2.x) &&
               p.y >= Math.min(p1.y, p2.y) && p.y <= Math.max(p1.y, p2.y);
    }
    
    // Copy/Paste functions
    /** Pick up a room: its walls and what stands in it. */
    function selectRoom(key) {
        const room = findEnclosedRoomFaces().find(r => r.key === key);
        if (!room) return;
        const inside = (x, y) => pointInPolygon(x, y, room.points);
        const ids = room.cornerIds, sides = new Set(ids.flatMap((id, i) => { const next = ids[(i + 1) % ids.length]; return [`${id} ${next}`, `${next} ${id}`]; }));
        deselectAll();
        selectedElements = [
            ...walls.filter(w => sides.has(`${w.start.id} ${w.end.id}`)).map(element => ({ element, type: 'wall' })),
            ...furniture.filter(f => inside(f.x + f.width / 2, f.y + f.height / 2)).map(element => ({ element, type: 'furniture' })),
            ...labels.filter(l => inside(l.x, l.y)).map(element => ({ element, type: 'label' })),
        ];
    }

    function copySelected() {
        if (selectedElements.length === 0 && chosenRoom) selectRoom(chosenRoom);
        const copy = (value) => JSON.parse(JSON.stringify(value));
        const of = (type) => selectedElements.filter(s => s.type === type).map(s => s.element);
        const picked = new Set(of('wall')), ends = new Set([...picked].flatMap(w => [w.start, w.end]));
        const copied = {
            corners: [...ends].map(({ id, x, y }) => ({ id, x, y })),
            // A wall's doors and windows come with it
            walls: [...picked].map(({ start, end, openings, control, thickness }) => copy({ start: start.id, end: end.id, openings, control, thickness })),
            furniture: copy(of('furniture')),
            labels: copy(of('label')),
            freeform: copy(of('opening').filter(o => o.freeform).map(o => o.opening)),
            openings: of('opening').filter(o => !o.freeform && !picked.has(o.wall)).map(o => ({ wallId: o.wall.id, opening: copy(o.opening) })),
            // The names and finishes of rooms copied whole
            rooms: findEnclosedRoomFaces()
                .filter(r => (roomNames[r.key] || roomFinishes[r.key]) && r.cornerIds.every(id => [...ends].some(c => c.id === id)))
                .map(r => ({ at: interiorPoint(r.points), name: roomNames[r.key], finish: copy(roomFinishes[r.key] || null) })),
            pasted: 0,
        };
        // Nothing that can be copied: keep what was copied before
        if (['walls', 'furniture', 'labels', 'freeform', 'openings'].some(kind => copied[kind].length)) clipboard = copied;
        return clipboard === copied;
    }
    
    
    function pasteClipboard() {
        if (!clipboard) return;
        settleWalls();
        const { corners: ends, walls: copiedWalls, rooms } = clipboard;
        // A door on its own goes beside the one it was copied from: on its wall, if there's room
        const doors = clipboard.openings.map(({ wallId, opening }) => {
            const wall = walls.find(w => w.id === wallId);
            const position = wall && besideOpening(wall, opening);
            return position == null ? null : { wall, opening: { ...opening, id: newId(opening.type), position } };
        }).filter(Boolean);
        if (!copiedWalls.length && !['furniture', 'labels', 'freeform'].some(kind => clipboard[kind].length) && !doors.length) {
            showToast('There’s no room for another one on that wall.', 'error');
            return;
        }

        deselectAll();
        addToHistory();
        const by = copiedWalls.length ? roomForWalls(ends) : { x: 20 * (clipboard.pasted + 1), y: 20 * (clipboard.pasted + 1) };
        const moved = (p) => ({ ...p, x: p.x + by.x, y: p.y + by.y });
        const added = [];

        const made = new Map(ends.map(c => [c.id, { ...moved(c), id: newId('corner'), walls: [] }]));
        corners.push(...made.values());
        for (const { start, end, openings, control, thickness } of copiedWalls) {
            const wall = createWall(made.get(start), made.get(end));
            wall.openings = openings.map(o => ({ ...o, id: newId(o.type) }));
            if (control) wall.control = moved(control);
            if (thickness) wall.thickness = thickness;
            added.push({ element: wall, type: 'wall' });
        }
        for (const item of clipboard.furniture) {
            const element = { ...moved(item), id: newId('furniture') };
            furniture.push(element);
            added.push({ element, type: 'furniture' });
        }
        for (const label of clipboard.labels) {
            const element = { ...moved(label), id: newId('label') };
            labels.push(element);
            added.push({ element, type: 'label' });
        }
        for (const o of clipboard.freeform) {
            const opening = { ...o, id: newId(o.type), start: moved(o.start), end: moved(o.end) };
            freeformOpenings.push(opening);
            added.push({ element: { freeform: true, opening }, type: 'opening' });
        }
        for (const { wall, opening } of doors) {
            wall.openings.push(opening);
            added.push({ element: { wall, opening }, type: 'opening' });
        }
        clipboard.pasted++;

        redrawAll();
        if (rooms.length) {
            const faces = findEnclosedRoomFaces();
            for (const { at, name, finish } of rooms) {
                const p = moved(at);
                const face = faces.filter(r => pointInPolygon(p.x, p.y, r.points)).sort((a, b) => a.areaPx - b.areaPx)[0];
                if (!face) continue;
                if (name) roomNames[face.key] = name;
                setFinish(face.key, finish);
            }
        }

        // What was pasted is selected, ready to move
        selectedElements = added;
        selectedElement = added.length === 1 ? added[0] : null;
        if (copiedWalls.length) movedWalls = new Set(added.filter(a => a.type === 'wall').map(a => a.element));
        redrawAll();
        if (copiedWalls.length && !inView([...made.values()])) fitToContent();
        markChanged();
        updateSelectionActionsPanel();
    }

    /** How far to move copied walls so they're clear of the plan: beside where they were, or right there if it's empty now. */
    function roomForWalls(ends) {
        const box = (points) => ({ x1: Math.min(...points.map(p => p.x)), y1: Math.min(...points.map(p => p.y)), x2: Math.max(...points.map(p => p.x)), y2: Math.max(...points.map(p => p.y)) });
        return clearSpot(box(ends), [...walls.map(wallPoints), ...findEnclosedRoomFaces().map(r => r.points)].map(box), 2 * scale, gridStepFeet(unit) * scale);
    }

    /** The nearest place along `wall` for another opening like this one, as a position (0-1), or null. */
    function besideOpening(wall, { position, width }) {
        const line = alongWall(wall), length = line.long, at = position * length;
        const taken = wall.openings.map(o => { const { from, to } = openingOn(wall, o, line); return [from, to]; });
        const free = (c) => c - width / 2 >= 0 && c + width / 2 <= length && taken.every(([from, to]) => c + width / 2 <= from || c - width / 2 >= to);
        const gap = 0.5 * scale;
        const spots = [at, ...taken.flatMap(([from, to]) => [to + gap + width / 2, from - gap - width / 2])].filter(free);
        return spots.length ? spots.sort((a, b) => Math.abs(a - at) - Math.abs(b - at))[0] / length : null;
    }

    function inView(points) {
        const { clientWidth, clientHeight } = document.getElementById('layout-canvas-wrapper');
        return points.every(p => {
            const x = p.x * zoom + panOffset.x, y = p.y * zoom + panOffset.y;
            return x >= 0 && y >= 0 && x <= clientWidth && y <= clientHeight;
        });
    }

    /** Let go of walls that were moved: they join what they now touch, as if drawn there. Part of the move's undo step. */
    function settleWalls() {
        const moved = [...movedWalls].filter(w => walls.includes(w));
        movedWalls = new Set();
        if (moved.length) addWalls(moved);
    }

    /** Whether a window is open over the editor. */
    const windowOpen = () => [...document.querySelectorAll('[aria-modal="true"]')].some(el => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }));

    /** Move what's selected with the arrow keys: a grid step, or a foot (half a meter) with Shift. */
    function nudgeSelected(e) {
        const way = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
        if (!way || !selectedElements.length || isDragging || isScaling) return false;
        // Not from a control that uses the arrows itself, or behind a window
        if (e.target.closest?.('select, [role="slider"], #plan-3d')) return false;
        if (windowOpen()) return false;
        const meters = unit === 'm';
        const feet = e.shiftKey ? (meters ? toFeet(0.5, 'm') : 1) : snapToGrid ? gridStepFeet(unit) : meters ? toFeet(0.01, 'm') : 1 / 12;
        if (!nudge || undoStack.at(-1) !== nudge.step || performance.now() - nudge.at > 1000) {
            addToHistory();
            nudge = { step: undoStack.at(-1) };
        }
        nudge.at = performance.now();
        wallHold = null; // each press is a move of its own
        moveSelectedElements(way[0] * feet * scale, way[1] * feet * scale);
        wallHold = null;
        markChanged();
        reapplySelectionHighlights();
        return true;
    }
    

    function duplicateSelected() {
        if (copySelected()) pasteClipboard();
    }
    

    function mirrorSelectionHorizontal() {
        const items = selectedElements.filter((sel) => sel.type === 'furniture' || sel.type === 'label');
        if (items.length === 0) return;

        let minX = Infinity;
        let maxX = -Infinity;
        for (const sel of items) {
            if (sel.type === 'furniture') {
                const item = sel.element;
                minX = Math.min(minX, item.x);
                maxX = Math.max(maxX, item.x + item.width);
            } else if (sel.type === 'label') {
                minX = Math.min(minX, sel.element.x);
                maxX = Math.max(maxX, sel.element.x);
            }
        }
        if (minX === Infinity) return;
        const axisX = (minX + maxX) / 2;

        addToHistory();
        for (const sel of items) {
            if (sel.type === 'furniture') {
                const item = sel.element;
                const centerX = item.x + item.width / 2;
                Object.assign(item, mirroredPiece(item));
                item.x = axisX + (axisX - centerX) - item.width / 2;
            } else if (sel.type === 'label') {
                sel.element.x = axisX + (axisX - sel.element.x);
            }
        }

        redrawFurniture();
        labelsLayer.innerHTML = '';
        labels.forEach((label) => renderLabel(label));
        reapplySelectionHighlights();
        markChanged();
    }
    
    /** Show what's picked with just these of its properties. */
    function openProperties(name, rows) {
        const panel = document.getElementById('properties-panel');
        if (!panel) return;
        panel.classList.remove('hidden');
        document.getElementById('property-item-name').textContent = name;
        for (const row of ['length', 'depth', 'width', 'height', 'tall', 'sill', 'rotation', 'stairs-way', 'door-kind']) {
            document.getElementById(`property-row-${row}`).hidden = !rows.includes(row);
        }
        for (const id of ['door-reverse-swing-btn', 'door-invert-direction-btn', 'same-heights-btn', 'select-wall-btn']) document.getElementById(id).hidden = true;
    }

    const sizeValue = (px) => formatLength(px / scale, unit, 1);

    function showProperties(item) {
        openProperties(item.name || '', ['width', 'height', 'rotation', ...(item.typeId === 'stairs' ? ['stairs-way'] : [])]);
        document.getElementById('prop-stairs-way').value = isDownStairs(item) ? 'down' : 'up';
        document.getElementById('prop-width').value = sizeValue(item.width);
        document.getElementById('prop-height').value = sizeValue(item.height);
        document.getElementById('prop-rotation').value = `${Math.round(item.rotation)}°`;
    }

    const wallLengthOf = (wall) => alongWall(wall).long;

    function showPropertiesForWall(wall) {
        openProperties(wall.control ? 'Curved wall' : 'Wall', ['length', 'depth']);
        document.getElementById('prop-depth').value = depthOf(wall);
        const field = document.getElementById('prop-length');
        field.value = formatLength(alongWall(wall).long / scale, unit, 1);
        field.readOnly = !!wall.control; // it goes by where its ends are and how far it bends
        field.title = wall.control ? 'Measured around the curve' : '';
    }
    
    function showPropertiesForOpening({ opening, wall }) {
        const { type } = opening;
        const kind = type === 'door' && doorKind(opening);
        openProperties(kind ? DOOR_KINDS[kind].name : type ? type.charAt(0).toUpperCase() + type.slice(1) : '', kind ? ['width', 'tall', 'door-kind'] : type === 'window' ? ['width', 'tall', 'sill'] : ['width', 'tall']);
        if (kind) {
            const shape = doorShape(opening, openingWidth(opening), wallThickness, scale), reverse = document.getElementById('door-reverse-swing-btn');
            document.getElementById('prop-door-kind').value = kind;
            // Only what makes a difference to this kind
            reverse.hidden = !shape.sides;
            reverse.querySelector('span').textContent = kind === 'pocket' ? 'Slide the other way' : 'Reverse swing';
            document.getElementById('door-invert-direction-btn').hidden = !shape.out;
        }
        document.getElementById('select-wall-btn').hidden = !wall;
        document.getElementById('prop-width').value = sizeValue(openingWidth(opening));
        // What's usual shows faintly until there's something set
        const heights = openingHeights(inFeet(opening), ceilingFt());
        for (const [id, key] of [['prop-tall', 'height'], ['prop-sill', 'sill']]) {
            const field = document.getElementById(id), shown = formatLength(heights[key], unit);
            field.value = opening[key] == null ? '' : shown;
            field.placeholder = shown;
        }
        if (othersUnlike(opening).length) {
            document.getElementById('same-heights-btn').hidden = false;
            document.getElementById('same-heights-btn').textContent = `Use ${type === 'window' ? 'heights' : 'height'} for all ${sortOf(opening)}s`;
        }
    }

    /** What a door or window is counted with when heights are copied. */
    const sortOf = (o) => (o.type === 'garage' ? 'garage door' : o.type === 'door' && doorKind(o) === 'open' ? 'opening' : o.type);

    /** The others of its sort on this floor whose heights aren't set as this one's are. */
    const othersUnlike = (opening) => [...walls.flatMap(w => w.openings), ...freeformOpenings]
        .filter(o => o !== opening && sortOf(o) === sortOf(opening) && ['height', 'sill'].some(key => o[key] !== opening[key]));

    /** Give the rest of the floor's doors or windows the selected one's heights, in one step. */
    function useHeightsForAll() {
        const opening = selectedElement?.type === 'opening' && selectedElement.element.opening, others = opening ? othersUnlike(opening) : [];
        if (!others.length) return;
        addToHistory();
        for (const o of others) {
            for (const key of ['height', 'sill']) {
                if (opening[key] === undefined) delete o[key];
                else o[key] = opening[key];
            }
        }
        redrawAll();
        reapplySelectionHighlights();
        const { height, sill } = openingHeights(inFeet(opening), ceilingFt());
        showToast(`${others.length} other ${sortOf(opening)}${others.length === 1 ? ' is' : 's are'} now ${formatLength(height, unit)} tall${opening.type === 'window' ? ` and ${formatLength(sill, unit)} off the floor` : ''}.`, 'success');
    }

    /** A door's or window's type and the heights set for it, in feet. */
    const inFeet = ({ type, height, sill }) => ({ type, ...(height == null ? {} : { height: height / scale }), ...(sill == null ? {} : { sill: sill / scale }) });

    /** Set how tall the selected door or window is, or how far off the floor (`key`), from what was typed. Nothing typed is the usual. */
    function setOpeningHeight(opening, key, text) {
        const now = openingHeights(inFeet(opening), ceilingFt());
        if (text.trim() === (opening[key] == null ? '' : formatLength(now[key], unit))) return;
        let feet = text.trim() ? parseHeight(text, unit, Math.max(12, ceilingFt())) : undefined;
        if (feet === null || (key === 'height' && feet === 0)) {
            showToast(unit === 'm' ? 'Type a height like 2.1 or 210 cm.' : 'Type a height like 6\' 8" or 80".', 'error');
            return;
        }
        // It all has to be under the ceiling
        const usual = openingHeights({ ...inFeet(opening), [key]: undefined }, ceilingFt())[key], other = key === 'height' ? now.sill : now.height, most = ceilingFt() - other, wanted = feet ?? usual;
        if (wanted > most + 0.001) {
            const why = opening.type !== 'window' ? '' : key === 'height' ? ` and this starts ${formatLength(other, unit)} off the floor` : ` and this is ${formatLength(other, unit)} tall`;
            showToast(`The ceiling is ${formatLength(ceilingFt(), unit)} high${why}, so it was set to ${formatLength(most, unit)}.`, 'info');
            feet = most;
        } else if (feet !== undefined && key === 'height') feet = Math.max(LEAST_HEIGHT, feet);
        addToHistory();
        if (feet === undefined) delete opening[key];
        else opening[key] = feet * scale;
        redrawAll(); // the same on the plan, but not in 3D
    }

    /** Whether the selected stairs go up from this floor, or down. */
    function setStairsWay(way) {
        const { type, element } = selectedElement || {};
        if (type !== 'furniture' || element.typeId !== 'stairs' || (way === 'down') === isDownStairs(element)) return;
        addToHistory();
        element.direction = way;
        redrawFurniture();
        reapplySelectionHighlights();
    }

    const openingWidth = (o) => (o.width ?? (o.start && o.end ? Math.hypot(o.end.x - o.start.x, o.end.y - o.start.y) : 0));
    
    function reverseSelectedDoorSwing() {
        if (!selectedElement || selectedElement.type !== 'opening') return;
        const opening = selectedElement.element.opening;
        if (!opening || opening.type !== 'door' || !doorShape(opening, openingWidth(opening), wallThickness, scale).sides) return;
        
        addToHistory();
        opening.swingRight = !opening.swingRight;
        redrawWalls();
    }
    
    /** Make the selected door another kind. If it's too wide or narrow for one, it becomes a usual width, as near as there's room. */
    function setDoorKind(kind) {
        const { wall, opening } = (selectedElement?.type === 'opening' && selectedElement.element) || {};
        if (opening?.type !== 'door' || kind === doorKind(opening)) return;
        addToHistory();
        delete opening.double;
        delete opening.kind;
        if (kind === 'double') opening.double = true;
        else if (kind !== 'swing') opening.kind = kind;
        const { usual: [feet, meters], from, to } = DOOR_KINDS[kind], old = openingWidth(opening), near = 0.01 * scale;
        const width = old > to * scale + near || old < from * scale - near ? (unit === 'm' ? toFeet(meters, 'm') : feet) * scale : old;
        if (wall && width !== old) {
            const length = wallLengthOf(wall), at = opening.position * length;
            const clear = (corner) => Math.max(0, ...corner.walls.filter(w => w !== wall).map(w => thicknessOf(w) / 2));
            const taken = wall.openings.filter(o => o !== opening).map(o => openingOn(wall, o));
            const spot = openingSpot({ from: clear(wall.start), to: length - clear(wall.end), taken, at, width });
            if (spot) { opening.position = spot.center / length; opening.width = spot.width; } // or it stays the width it is
        } else if (width !== old) setFreeWidth(opening, width);
        redrawAll();
        reapplySelectionHighlights();
    }

    /** Make a free-standing door or window this wide, about its middle. */
    function setFreeWidth(opening, width) {
        const cx = (opening.start.x + opening.end.x) / 2, cy = (opening.start.y + opening.end.y) / 2;
        const k = width / (openingWidth(opening) || 1) / 2;
        const dx = (opening.end.x - opening.start.x) * k, dy = (opening.end.y - opening.start.y) * k;
        opening.start = { x: cx - dx, y: cy - dy };
        opening.end = { x: cx + dx, y: cy + dy };
    }

    /** Swing arc to the opposite side of the wall (which way the door opens into the plan). */
    function invertSelectedDoorDirection() {
        if (!selectedElement || selectedElement.type !== 'opening') return;
        const opening = selectedElement.element.opening;
        if (!opening || opening.type !== 'door' || !doorShape(opening, openingWidth(opening), wallThickness, scale).out) return;
        
        addToHistory();
        opening.swingInvert = !opening.swingInvert;
        redrawWalls();
    }
    
    function hideProperties() {
        document.getElementById('properties-panel')?.classList.add('hidden');
    }
    
    /** A size, rotation or length was typed. Something that isn't one changes nothing and puts the old value back. */
    function updateSelectedProperties(e) {
        if (!selectedElement) return;
        const { type, element } = selectedElement;
        const field = e.target.id;
        const typed = parseFloat(e.target.value);
        const px = (parseLength(e.target.value, unit) ?? NaN) * scale;

        if (type === 'furniture') {
            const key = { 'prop-width': 'width', 'prop-height': 'height', 'prop-rotation': 'rotation' }[field];
            const value = key === 'rotation' ? ((typed % 360) + 360) % 360 : px;
            // Just as it was shown: rounded, so it may not be quite what it is
            const same = key === 'rotation' ? value === Math.round(element.rotation) : e.target.value.trim() === sizeValue(element[key]);
            if (Number.isFinite(value) && (key === 'rotation' || value >= 1) && !same) {
                addToHistory();
                element[key] = value;
                redrawFurniture();
            }
        } else if (type === 'opening' && field !== 'prop-width') {
            setOpeningHeight(element.opening, field === 'prop-sill' ? 'sill' : 'height', e.target.value);
        } else if (type === 'opening' && px > 0 && e.target.value.trim() !== sizeValue(openingWidth(element.opening))) {
            const { wall, opening } = element;
            const wanted = Math.max(1 * scale, px), to = wall && widenOpening(wall, opening, wanted, scale), width = to ? to.width : wanted;
            if (width < wanted - 1) showToast('That’s as wide as fits here.', 'info');
            const old = openingWidth(opening);
            if (width !== old) {
                addToHistory();
                if (wall) {
                    Object.assign(opening, to);
                } else {
                    setFreeWidth(opening, width);
                }
                redrawAll();
            }
        } else if (type === 'wall') {
            if (field === 'prop-depth') setWallDepth(element, e.target.value);
            else setWallLength(element, e.target.value);
        }
        // Show what was kept.
        reapplySelectionHighlights();
    }

    /** How far a wall bows, as its panel says it. */
    const depthOf = (wall) => formatLength(Math.abs(bendOf(wall).deep) / scale, unit, 1);

    /** Which way a straight wall bows when only its depth is said: out of the room it's a side of, else away from the rest. 1 or -1, as bendOf has it. */
    function outwardOf(wall) {
        const { u } = bendOf(wall), middle = bendMiddle(wall), by = thicknessOf(wall) / 2 + 0.25 * scale;
        const room = [1, -1].filter(side => roomFaces.some(r => pointInPolygon((middle.x - u.y * by * side) / scale, (middle.y + u.x * by * side) / scale, r.points)));
        if (room.length === 1) return -room[0];
        const center = getWallsCenter();
        return -u.y * (center.x - middle.x) + u.x * (center.y - middle.y) > 0 ? -1 : 1;
    }

    function setWallDepth(wall, text) {
        if (text.trim() === depthOf(wall)) return;
        const feet = /^\s*0+([.,]0*)?\s*('|"|ft|in|m|cm)?\s*$/.test(text) ? 0 : parseLength(text, unit), { deep, across } = bendOf(wall);
        if (feet === null) {
            showToast(unit === 'm' ? 'Type a depth like 0.8 or 80 cm, or 0 for a straight wall.' : 'Type a depth like 2\' 6" or 2.5, or 0 for a straight wall.', 'error');
            return;
        }
        if (feet * scale > across + 0.5) {
            showToast(`This wall can bow as far as its ends are apart: ${formatLength(across / scale, unit)}.`, 'error');
            return;
        }
        if (!feet && !wall.control) return;
        const before = saveState();
        if (!bendWall(wall, { deep: feet * scale * (wall.control ? Math.sign(deep) || 1 : outwardOf(wall)) })) {
            showToast('That depth doesn\u2019t fit the doors and windows on this wall.', 'error');
            return;
        }
        pushHistory(before);
        redrawAll();
    }

    function setWallLength(wall, text) {
        const shown = formatLength(wallLengthOf(wall) / scale, unit, 1);
        if (text.trim() === shown) return;
        const feet = parseLength(text, unit);
        if (!feet) {
            showToast(unit === 'm' ? 'Type a length like 3.8 or 380 cm.' : 'Type a length like 12\' 6" or 12.5.', 'error');
            return;
        }
        const before = saveState();
        if (!resizeWall(wall, feet * scale)) {
            showToast('That length doesn\u2019t fit: a connected wall would shrink away, or a door or window wouldn\u2019t fit.', 'error');
            return;
        }
        pushHistory(before);
        redrawAll();
    }
    
    function deleteSelected() {
        if (selectedElements.length === 0 && !selectedElement) return;
        
        addToHistory();
        
        const toDelete = selectedElements.length > 0 ? selectedElements : (selectedElement ? [selectedElement] : []);
        
        // Collect corners that should be removed (only if all their walls are being deleted)
        const wallsToDelete = new Set();
        const cornersToCheck = new Set();
        
        for (const sel of toDelete) {
            if (sel.type === 'wall') {
                wallsToDelete.add(sel.element.id);
                cornersToCheck.add(sel.element.start.id);
                cornersToCheck.add(sel.element.end.id);
            } else if (sel.type === 'furniture') {
                furniture = furniture.filter(f => f.id !== sel.element.id);
            } else if (sel.type === 'label') {
                labels = labels.filter(l => l.id !== sel.element.id);
            } else if (sel.type === 'opening') {
                const { wall, opening } = sel.element;
                if (wall) {
                    wall.openings = wall.openings.filter(o => o.id !== opening.id);
                } else {
                    freeformOpenings = freeformOpenings.filter(o => o.id !== opening.id);
                }
            } else if (sel.type === 'imported') {
                const imported = sel.element;
                if (imported.element && imported.element.parentNode) {
                    imported.element.parentNode.removeChild(imported.element);
                }
                importedElements = importedElements.filter(i => i.id !== imported.id);
            } else if (sel.type === 'referenceImage') {
                removeReferenceImage(sel.element.id);
                document.querySelector('.ref-image-controls')?.remove();
            }
        }
        
        // Remove walls
        if (wallsToDelete.size > 0) {
            walls = walls.filter(w => !wallsToDelete.has(w.id));
            
            // Remove wall references from corners
            for (const corner of corners) {
                corner.walls = corner.walls.filter(w => !wallsToDelete.has(w.id));
            }
            
            // Remove orphaned corners (no remaining walls)
            for (const cornerId of cornersToCheck) {
                const corner = corners.find(c => c.id === cornerId);
                if (corner && corner.walls.length === 0) {
                    corners = corners.filter(c => c.id !== cornerId);
                }
            }
        }
        
        roomNames = dropLostRoomNames(roomNames, lastRooms, corners);
        roomFinishes = dropLostRoomNames(roomFinishes, lastRooms, corners);
        deselectAll();
        redrawAll();
    }
    
    // Layout file format (for save-as-file and drop-to-load)
    const LAYOUT_FILE_FORMAT = 'decorait-layout';
    const LEGACY_LAYOUT_FILE_FORMAT = 'decorai-layout';
    const LAYOUT_FILE_VERSION = 1;
    
    function downloadLayoutFile() {
        const state = saveState();
        const payload = { format: LAYOUT_FILE_FORMAT, version: LAYOUT_FILE_VERSION, state };
        const json = JSON.stringify(payload, null, 2);
        const blob = new Blob([json], { type: 'application/json' });
        const name = `decorait-layout-${new Date().toISOString().slice(0, 10)}.decorait-layout.json`;
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        a.click();
        URL.revokeObjectURL(url);
        showLayoutFileMessage('Layout saved as file.');
    }
    
    function showLayoutFileMessage(msg) {
        const canvasWrapper = document.getElementById('layout-canvas-wrapper');
        if (!canvasWrapper) return;
        const el = document.getElementById('layout-file-message');
        if (el) el.remove();
        const div = document.createElement('div');
        div.id = 'layout-file-message';
        div.className = 'export-message';
        div.innerHTML = `<div class="export-message-content"><i data-feather="check"></i><span>${msg}</span></div>`;
        canvasWrapper.appendChild(div);
        if (typeof feather !== 'undefined') feather.replace();
        setTimeout(() => {
            div.classList.add('fade-out');
            setTimeout(() => div.remove(), 300);
        }, 2500);
    }
    
    function isLayoutFile(file) {
        const n = (file.name || '').toLowerCase();
        return n.endsWith('.decorait-layout.json') || n.endsWith('.decorai-layout.json') || (n.endsWith('.json') && (file.type === 'application/json' || file.type === ''));
    }

    function isSVGFile(file) {
        const n = (file.name || '').toLowerCase();
        return file.type === 'image/svg+xml' || n.endsWith('.svg');
    }

    function isFloorPlanImageFile(file) {
        if (!file) return false;
        if (isSVGFile(file)) return true;
        const n = (file.name || '').toLowerCase();
        return file.type === 'image/png' || file.type === 'image/jpeg' || file.type === 'image/webp'
            || n.endsWith('.png') || n.endsWith('.jpg') || n.endsWith('.jpeg') || n.endsWith('.webp');
    }

    // Render a File (SVG/PNG/JPG/WebP) to a PNG data URL with the longest side
    // capped at maxSide pixels. Returns { dataUrl, width, height }.
    async function renderFileToBoundedPng(file, maxSide = 1280) {
        const sourceUrl = await new Promise((resolve, reject) => {
            const r = new FileReader();
            r.onload = () => resolve(r.result);
            r.onerror = reject;
            r.readAsDataURL(file);
        });
        const img = await new Promise((resolve, reject) => {
            const i = new Image();
            i.onload = () => resolve(i);
            i.onerror = () => reject(new Error('Could not load image'));
            i.src = sourceUrl;
        });
        const srcW = img.naturalWidth || img.width;
        const srcH = img.naturalHeight || img.height;
        if (!srcW || !srcH) throw new Error('Image has no dimensions');
        const scale = Math.min(1, maxSide / Math.max(srcW, srcH));
        const w = Math.max(1, Math.round(srcW * scale));
        const h = Math.max(1, Math.round(srcH * scale));
        const sheet = document.createElement('canvas');
        sheet.width = w;
        sheet.height = h;
        const ctx = sheet.getContext('2d');
        ctx.fillStyle = canvas().paper;
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        return { dataUrl: sheet.toDataURL('image/png'), width: w, height: h };
    }

    // Convert an SVG document's vector geometry into a layout state. Returns
    // a state shaped like saveState() output, or null if nothing usable.
    function parseSVGFloorPlan(svgText) {
        const wrapper = document.createElement('div');
        wrapper.style.cssText = 'position:absolute;left:-99999px;top:0;width:0;height:0;visibility:hidden;overflow:hidden;';
        wrapper.innerHTML = svgText;
        const svgEl = wrapper.querySelector('svg');
        if (!svgEl) return null;
        document.body.appendChild(wrapper);

        try {
            const point = svgEl.createSVGPoint();
            const transformPoint = (el, x, y) => {
                const ctm = el.getCTM();
                if (!ctm) return { x, y };
                point.x = x; point.y = y;
                const r = point.matrixTransform(ctm);
                return { x: r.x, y: r.y };
            };

            const segments = [];
            const pushSeg = (el, x1, y1, x2, y2) => {
                const a = transformPoint(el, x1, y1);
                const b = transformPoint(el, x2, y2);
                if (!isFinite(a.x) || !isFinite(a.y) || !isFinite(b.x) || !isFinite(b.y)) return;
                segments.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y });
            };

            svgEl.querySelectorAll('line').forEach(el => {
                const x1 = parseFloat(el.getAttribute('x1')) || 0;
                const y1 = parseFloat(el.getAttribute('y1')) || 0;
                const x2 = parseFloat(el.getAttribute('x2')) || 0;
                const y2 = parseFloat(el.getAttribute('y2')) || 0;
                pushSeg(el, x1, y1, x2, y2);
            });

            const parsePoints = (str) => (str || '').trim().split(/[\s,]+/).map(parseFloat).filter(n => !isNaN(n));
            svgEl.querySelectorAll('polyline, polygon').forEach(el => {
                const pts = parsePoints(el.getAttribute('points'));
                for (let i = 0; i + 3 < pts.length; i += 2) {
                    pushSeg(el, pts[i], pts[i + 1], pts[i + 2], pts[i + 3]);
                }
                if (el.tagName.toLowerCase() === 'polygon' && pts.length >= 4) {
                    pushSeg(el, pts[pts.length - 2], pts[pts.length - 1], pts[0], pts[1]);
                }
            });

            svgEl.querySelectorAll('rect').forEach(el => {
                const x = parseFloat(el.getAttribute('x')) || 0;
                const y = parseFloat(el.getAttribute('y')) || 0;
                const w = parseFloat(el.getAttribute('width')) || 0;
                const h = parseFloat(el.getAttribute('height')) || 0;
                if (w <= 0 || h <= 0) return;
                pushSeg(el, x, y, x + w, y);
                pushSeg(el, x + w, y, x + w, y + h);
                pushSeg(el, x + w, y + h, x, y + h);
                pushSeg(el, x, y + h, x, y);
            });

            svgEl.querySelectorAll('path').forEach(el => {
                const total = el.getTotalLength ? el.getTotalLength() : 0;
                if (!total) return;
                // Sample the path at regular intervals; getPointAtLength returns
                // points in the element's local coordinate system, which we
                // then push through the element's CTM.
                const STEP = 4; // px in path-local space
                const pts = [];
                for (let s = 0; s <= total; s += STEP) {
                    const p = el.getPointAtLength(s);
                    pts.push(p);
                }
                const last = el.getPointAtLength(total);
                pts.push(last);
                // Collapse points that are nearly collinear to reduce wall count.
                const simplified = simplifyPolyline(pts, 1.5);
                for (let i = 0; i + 1 < simplified.length; i++) {
                    pushSeg(el, simplified[i].x, simplified[i].y, simplified[i + 1].x, simplified[i + 1].y);
                }
            });

            if (!segments.length) return null;

            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            segments.forEach(s => {
                minX = Math.min(minX, s.x1, s.x2);
                minY = Math.min(minY, s.y1, s.y2);
                maxX = Math.max(maxX, s.x1, s.x2);
                maxY = Math.max(maxY, s.y1, s.y2);
            });
            const span = Math.max(maxX - minX, maxY - minY);
            if (!isFinite(span) || span <= 0) return null;

            // Scale so the longest side maps to ~30 ft of canvas space.
            // The canvas uses 50px = 1 ft, so 30 ft = 1500px.
            const TARGET_PX = 1500;
            const scale = TARGET_PX / span;
            const PAD = 200;
            const tx = -minX * scale + PAD;
            const ty = -minY * scale + PAD;

            const SNAP = 8; // px; merges endpoints within this distance into one corner
            const cornerByKey = new Map();
            let cornerSeq = 0;
            const findOrAddCorner = (x, y) => {
                const sx = Math.round(x / SNAP) * SNAP;
                const sy = Math.round(y / SNAP) * SNAP;
                const key = `${sx}|${sy}`;
                let c = cornerByKey.get(key);
                if (c) return c;
                c = { id: `corner-svg-${cornerSeq++}`, x: sx, y: sy, wallIds: [] };
                cornerByKey.set(key, c);
                return c;
            };

            const newWalls = [];
            const wallKeySeen = new Set();
            let wallSeq = 0;
            segments.forEach(s => {
                const x1 = s.x1 * scale + tx, y1 = s.y1 * scale + ty;
                const x2 = s.x2 * scale + tx, y2 = s.y2 * scale + ty;
                if (Math.hypot(x2 - x1, y2 - y1) < SNAP) return;
                const a = findOrAddCorner(x1, y1);
                const b = findOrAddCorner(x2, y2);
                if (a === b) return;
                const wallKey = a.id < b.id ? `${a.id}-${b.id}` : `${b.id}-${a.id}`;
                if (wallKeySeen.has(wallKey)) return;
                wallKeySeen.add(wallKey);
                const wall = { id: `wall-svg-${wallSeq++}`, startId: a.id, endId: b.id, openings: [], control: null };
                newWalls.push(wall);
                a.wallIds.push(wall.id);
                b.wallIds.push(wall.id);
            });

            if (!newWalls.length) return null;

            return {
                corners: Array.from(cornerByKey.values()),
                walls: newWalls,
                furniture: [],
                labels: [],
                freeformOpenings: [],
                referenceImages: [],
                importedElementsHTML: [],
                roomNames: {}
            };
        } finally {
            wrapper.remove();
        }
    }

    // Ramer–Douglas–Peucker simplification for sampled path polylines.
    function simplifyPolyline(points, epsilon) {
        if (points.length < 3) return points.slice();
        const sqEps = epsilon * epsilon;
        const sqDistToSegment = (p, a, b) => {
            const dx = b.x - a.x, dy = b.y - a.y;
            if (dx === 0 && dy === 0) return (p.x - a.x) ** 2 + (p.y - a.y) ** 2;
            const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
            const px = a.x + t * dx, py = a.y + t * dy;
            return (p.x - px) ** 2 + (p.y - py) ** 2;
        };
        const keep = new Array(points.length).fill(false);
        keep[0] = keep[points.length - 1] = true;
        const stack = [[0, points.length - 1]];
        while (stack.length) {
            const [lo, hi] = stack.pop();
            let maxSq = 0, idx = -1;
            for (let i = lo + 1; i < hi; i++) {
                const d = sqDistToSegment(points[i], points[lo], points[hi]);
                if (d > maxSq) { maxSq = d; idx = i; }
            }
            if (idx !== -1 && maxSq > sqEps) {
                keep[idx] = true;
                stack.push([lo, idx], [idx, hi]);
            }
        }
        return points.filter((_, i) => keep[i]);
    }
    
    function loadLayoutFromFile(file, onDone) {
        const reader = new FileReader();
        reader.onload = () => {
            try {
                const data = JSON.parse(reader.result);
                if (data && data.state && Array.isArray(data.state.corners) && Array.isArray(data.state.walls)
                    && (data.format === LAYOUT_FILE_FORMAT || data.format === LEGACY_LAYOUT_FILE_FORMAT)) {
                    resetInteraction();
                    addToHistory(); // the whole file is one undo step
                    if (data.state.unit) setUnit(data.state.unit);
                    stood = null;
                    clearMarkedViews();
                    restoreState(data.state);
                    materials = materialsIn(data.state);
                    plan = unsaved();
                    showWhole();
                    showLayoutFileMessage('Layout loaded from file.');
                } else {
                    showLayoutFileMessage('Not a valid DecorAIt layout file.');
                }
            } catch (err) {
                showLayoutFileMessage('Could not read layout file.');
            }
            if (onDone) onDone();
        };
        reader.onerror = () => {
            showLayoutFileMessage('Could not read file.');
            if (onDone) onDone();
        };
        reader.readAsText(file);
    }
    
    // History (Undo/Redo) - State-based snapshots
    /** The whole plan. With one floor it's that floor and the settings, as it was before there were more. */
    function saveState() {
        const settings = { unit, wallThickness, ...(homeStyle ? { homeStyle } : {}), ...(Object.keys(materials).length ? { materials: JSON.parse(JSON.stringify(materials)) } : {}) };
        if (floors.length < 2) return { ...floorState(), ...settings };
        const planOf = (f) => (f.id === floorId ? floorState() : f.plan);
        return {
            ...planOf(floors.find(f => f.id === mainFloorId)),
            ...settings,
            floors: floors.map(f => ({ id: f.id, name: f.name, ...(f.id === mainFloorId ? {} : { plan: planOf(f) }) })),
        };
    }

    function floorState() {
        // Create a deep copy of the current state
        return {
            corners: JSON.parse(JSON.stringify(corners.map(c => ({
                id: c.id,
                x: c.x,
                y: c.y,
                wallIds: c.walls.map(w => w.id)
            })))),
            walls: JSON.parse(JSON.stringify(walls.map(w => ({
                id: w.id,
                startId: w.start.id,
                endId: w.end.id,
                openings: w.openings,
                control: w.control || null,
                ...(w.thickness ? { thickness: w.thickness } : {})
            })))),
            furniture: JSON.parse(JSON.stringify(furniture)),
            labels: JSON.parse(JSON.stringify(labels)),
            freeformOpenings: JSON.parse(JSON.stringify(freeformOpenings)),
            referenceImages: JSON.parse(JSON.stringify(referenceImages)),
            // For imported elements, we store their outerHTML to recreate them
            importedElementsHTML: importedElements.map(el => ({
                id: el.id,
                type: el.type,
                html: el.element.outerHTML,
                parentId: el.element.parentNode?.id || 'walls-layer'
            })),
            roomNames: JSON.parse(JSON.stringify(roomNames)),
            ...(Object.keys(roomFinishes).length ? { roomFinishes: JSON.parse(JSON.stringify(roomFinishes)) } : {}),
            ...(ceiling ? { ceiling } : {})
        };
    }
    
    /** Put a whole plan on screen, at floor `show` if it has it, or else its main one. */
    function restoreState(state, show) {
        const isPlan = (p) => Array.isArray(p?.corners) && Array.isArray(p?.walls);
        if (!isPlan(state)) return;
        if (state.wallThickness > 0) wallThickness = state.wallThickness;
        showSettings();
        const { floors: saved, unit: _unit, wallThickness: _thickness, materials: _materials, homeStyle: style, ...main } = state;
        homeStyle = typeof style === 'string' ? style : '';
        const mine = (Array.isArray(saved) && saved.find(f => f?.id && !f.plan)) || ONE_FLOOR;
        const all = Array.isArray(saved) ? saved.filter(f => f === mine || (f?.id && isPlan(f.plan))) : [];
        if (!all.includes(mine)) all.unshift(mine);
        floors = all.map(f => ({ id: f.id, name: String(f.name || 'Floor'), plan: f === mine ? main : f.plan }));
        if (floors.length < 2) floors[0].name = ONE_FLOOR.name;
        mainFloorId = mine.id;
        const shown = floors.find(f => f.id === show) || floors.find(f => f.id === mainFloorId);
        floorId = shown.id;
        const { plan } = shown;
        shown.plan = null;
        restoreFloor(plan);
        renderFloors();
    }

    function restoreFloor(state) {
        corners = [];
        walls = [];
        freeformOpenings = state.freeformOpenings ? state.freeformOpenings.map(o => ({ ...o, start: { ...o.start }, end: { ...o.end } })) : [];
        furniture = Array.isArray(state.furniture) ? state.furniture.map(f => ({ ...f })) : [];
        labels = Array.isArray(state.labels) ? state.labels.map(l => ({ ...l })) : [];
        referenceImages = Array.isArray(state.referenceImages) ? state.referenceImages.map(r => ({ ...r })) : [];
        roomNames = state.roomNames && typeof state.roomNames === 'object' ? { ...state.roomNames } : {};
        roomFinishes = state.roomFinishes && typeof state.roomFinishes === 'object' ? { ...state.roomFinishes } : {};
        ceiling = state.ceiling > 0 ? state.ceiling : null;
        showCeiling();
        
        // Restore corners first
        (state.corners || []).forEach(c => {
            corners.push({
                id: c.id,
                x: c.x,
                y: c.y,
                walls: [] // Will be linked after walls are created
            });
        });
        
        // Restore walls and link to corners
        (state.walls || []).forEach(w => {
            const startCorner = corners.find(c => c.id === w.startId);
            const endCorner = corners.find(c => c.id === w.endId);
            if (startCorner && endCorner) {
                const wall = {
                    id: w.id,
                    start: startCorner,
                    end: endCorner,
                    openings: (w.openings || []).map(o => ({ ...o })),
                    control: w.control ? { x: w.control.x, y: w.control.y } : undefined
                };
                if (w.thickness > 0) wall.thickness = w.thickness;
                walls.push(wall);
                startCorner.walls.push(wall);
                endCorner.walls.push(wall);
            }
        });
        
        // Restore imported elements
        importedElements = [];
        wallsLayer.querySelectorAll('.imported-svg-element, .imported-svg-group').forEach(el => el.remove());
        const importedHTML = state.importedElementsHTML || [];
        importedHTML.forEach(item => {
            const parser = new DOMParser();
            const doc = parser.parseFromString(`<svg xmlns="http://www.w3.org/2000/svg">${item.html}</svg>`, 'image/svg+xml');
            const element = doc.querySelector('svg').firstChild;
            if (element) {
                wallsLayer.appendChild(element);
                importedElements.push({
                    id: item.id,
                    type: item.type,
                    element: element
                });
            }
        });
        
        // These rooms' names are keyed to these walls, not to the last plan's
        lastRooms = [];
        redrawAll();
    }
    
    /** Which saved plan each undo step was, so undoing a Clear or an import goes back to saving over it. */
    const planOf = new WeakMap();
    /** And whose prices it had. */
    const materialsOf = new WeakMap();
    /** The floor each step changed, so undoing it shows where. */
    const changedOn = new WeakMap();

    function snapshot() {
        const state = saveState();
        planOf.set(state, plan);
        materialsOf.set(state, materials);
        changedOn.set(state, floorId);
        return state;
    }

    function backTo(state) {
        restoreState(state, changedOn.get(state));
        plan = planOf.get(state) || plan;
        materials = materialsOf.get(state) || materials;
    }

    function stepBack(from, to) {
        const step = from.pop(), now = snapshot();
        // Coming back the other way changes the same floor, if it's there by then
        if (floors.some(f => f.id === changedOn.get(step))) changedOn.set(now, changedOn.get(step));
        to.push(now);
        backTo(step);
        showHistory();
    }

    /** Record the plan as it is now, before changing it. */
    function addToHistory() {
        pushHistory(snapshot());
    }

    function pushHistory(before) {
        undoStack.push(before);
        redoStack = []; // Clear redo stack on new action
        
        // Limit history size to prevent memory issues
        if (undoStack.length > 50) {
            undoStack.shift();
        }
        showHistory();
        markChanged();
    }

    /** The plan when a press on the canvas began: an undo step if the press ends up changing something. */
    let gestureStart = null;

    function beginGesture() {
        gestureStart = snapshot();
        wallHold = null;
    }

    function commitGesture() {
        const before = gestureStart;
        gestureStart = null;
        wallHold = null;
        if (before && !sameState(before, saveState())) pushHistory(before);
    }

    /** Images are compared by id, not by their data, which can run to megabytes. A corner's walls are said by the walls. */
    function sameState(a, b) {
        const text = (state) => JSON.stringify(state, (key, value) => (key === 'dataUrl' || key === 'wallIds' ? undefined : value));
        return text(a) === text(b);
    }

    /** Drop everything that points at the walls and items on screen, before they're replaced. */
    function resetInteraction() {
        commitGesture();
        cancelDrawing();
        letGoOfMarker();
        isDragging = isRotating = isRotatingSelection = isScaling = isMarqueeSelecting = false;
        dragTarget = rotationTarget = wallDragSnapshot = marqueeStart = null;
        endFurnitureDrag();
        removeMarqueeBox();
        document.querySelector('.ref-image-controls')?.remove();
        deselectAll();
    }
    
    /** Undoing puts new objects on the plan: show the panel again for the same image, if it's still there. */
    function keepImagePanel(id) {
        const image = referenceImages.find(r => r.id === id);
        if (image) showReferenceImageControls(image);
    }

    function undo() {
        const imageId = document.querySelector('.ref-image-controls')?.dataset.imageId;
        resetInteraction();
        if (undoStack.length === 0) { keepImagePanel(imageId); return; }
        stepBack(undoStack, redoStack);
        markChanged();
        keepImagePanel(imageId);
    }
    
    function redo() {
        const imageId = document.querySelector('.ref-image-controls')?.dataset.imageId;
        resetInteraction();
        if (redoStack.length === 0) { keepImagePanel(imageId); return; }
        stepBack(redoStack, undoStack);
        markChanged();
        keepImagePanel(imageId);
    }

    /** `rendersOf`: what its renders go under (room3d/renders.js): its id, once it has one. */
    const unsaved = () => ({ id: null, name: '', rendersOf: newId('plan') });
    /** The plan in the account that this one is: saving updates it. unsaved() until it's saved. */
    let plan = unsaved();

    /** Whose plan is in the editor: the account it was last opened for, until that one signs out. */
    let shownTo = null;
    /** Nothing drawn, and not a plan from the account. */
    const isBlank = () => !plan.id && floors.length < 2 && [corners, walls, furniture, labels, freeformOpenings, referenceImages, importedElements].every((items) => !items.length);

    /** "New layout" was asked for: it's still there, empty or not, on coming back to the editor. */
    let startedNew = false;

    /** Show a plan as just opened: nothing to undo, nothing unsaved. `saved`: its { id, name } in the account. */
    function openPlan(state, saved) {
        if (!state || !state.corners || !state.walls) return;
        resetInteraction();
        startedNew = false;
        // Plans saved before they carried their settings: usual walls, and the unit in use
        if (state.unit) setUnit(state.unit);
        stood = null;
        clearMarkedViews();
        restoreState({ wallThickness: DEFAULT_WALL_THICKNESS, ...state });
        materials = materialsIn(state);
        plan = { ...unsaved(), ...saved };
        if (plan.id) plan.rendersOf = plan.id;
        undoStack = [];
        redoStack = [];
        hasUnsavedChanges = false;
        showHistory();
        showPlanStatus();
    }

    // ── Unsaved work, kept on this device (drafts.js) ──
    const DRAFT_DELAY_MS = 250;
    const EMPTY_PLAN = { corners: [], walls: [] };
    let draftTimer = null;
    /** Set the first time the editor opens; resolves once any draft is back on the canvas. */
    let draftChecked = null;
    const draftOwner = () => window.__decoraitGetUserId?.() || null;

    function markChanged() {
        hasUnsavedChanges = true;
        showPlanStatus();
        clearTimeout(draftTimer);
        draftTimer = setTimeout(saveDraft, DRAFT_DELAY_MS);
    }

    function saveDraft() {
        if (!draftTimer) return;
        clearTimeout(draftTimer);
        draftTimer = null;
        const name = document.getElementById('layout-name-display')?.textContent.trim() || '';
        planDrafts.save(draftOwner(), { state: saveState(), name, saved: { ...plan } });
    }

    function dropDraft() {
        clearTimeout(draftTimer);
        draftTimer = null;
        planDrafts.clear(draftOwner());
    }

    async function restoreDraft(openedName) {
        const opened = saveState(), openedPlan = { ...plan }, owner = shownTo;
        const draft = await planDrafts.load(owner);
        if (!draft || hasUnsavedChanges || shownTo !== owner) return; // none, already drawing, or signed out since
        openPlan(draft.state, draft.saved);
        showWhole();
        hasUnsavedChanges = true;
        showPlanStatus();
        window.__decoraitOnLayoutEditorShown?.({ name: draft.name });
        showToast('Your unsaved changes are back.', 'info', {
            actionLabel: 'Discard',
            onAction: () => {
                if (shownTo !== owner) return;
                openPlan(opened, openedPlan);
                showWhole();
                dropDraft();
                window.__decoraitOnLayoutEditorShown?.({ name: openedName });
            },
        });
    }
    
    async function clearAll() {
        if (window.showConfirmDialog) {
            const proceed = await window.showConfirmDialog(
                floors.length > 1 ? `Clear ${currentFloor().name}? The other floors stay as they are. You can undo this.` : 'This removes every wall, door and piece of furniture. You can undo it.',
                floors.length > 1 ? 'Clear this floor?' : 'Clear the plan?',
                'Clear',
                'Cancel'
            );
            if (!proceed) return;
        }
        resetInteraction();
        addToHistory();
        restoreFloor({ ...EMPTY_PLAN, ceiling }); // like the walls' thickness, it stays
        // What's drawn next is a new plan, not a new version of this one
        if (floors.length < 2) plan = unsaved();
        showPlanStatus();
    }
    
    // ── Floors ──
    const currentFloor = () => floors.find(f => f.id === floorId);

    /** Another floor of the same plan. Looking isn't a change: there's nothing to undo or save. */
    function showFloor(id) {
        const next = floors.find(f => f.id === id);
        if (!next || id === floorId) return;
        resetInteraction();
        document.getElementById('feng-shui-panel')?.remove();
        currentFloor().plan = floorState();
        floorId = id;
        const { plan } = next;
        next.plan = null;
        restoreFloor(plan);
        renderFloors();
    }

    /** A new floor on top of the rest, or under them, starting with the outside walls of the one it's next to. */
    function addFloor(above) {
        resetInteraction();
        addToHistory();
        const beside = floors.at(above ? -1 : 0);
        showFloor(beside.id);
        const outer = document.getElementById('floor-copy-outer').checked ? outerWalls(walls, indoors()) : [];
        const made = new Map(outer.flatMap(w => [w.start, w.end]).map(c => [c, { id: newId('corner'), x: c.x, y: c.y }]));
        const plan = {
            ...(ceiling ? { ceiling } : {}), // as high as the one it's next to
            corners: [...made.values()],
            walls: outer.map(w => ({ id: newId('wall'), startId: made.get(w.start).id, endId: made.get(w.end).id, openings: [], control: w.control || null, ...(w.thickness ? { thickness: w.thickness } : {}) })),
        };
        const floor = { id: newId('floor'), name: floorName(above), plan };
        floors = above ? [...floors, floor] : [floor, ...floors];
        showFloor(floor.id);
    }

    /** "3rd floor" on top of the 2nd; "Basement", then "Basement 2", underneath. */
    function floorName(above) {
        const taken = new Set(floors.map(f => f.name));
        const ordinal = (n) => `${n}${['th', 'st', 'nd', 'rd'][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10] || 'th'} floor`;
        let n = above ? (Number(floors.at(-1).name.match(/^(\d+)(st|nd|rd|th) floor$/)?.[1]) || floors.length) + 1 : 1;
        const name = () => (above ? ordinal(n) : n > 1 ? `Basement ${n}` : 'Basement');
        while (taken.has(name())) n++;
        return name();
    }

    async function renameFloor(id) {
        const floor = floors.find(f => f.id === id);
        const name = await askText({ title: 'Name this floor', value: floor.name, max: 40 });
        if (!name || name === floor.name || !floors.some(f => f.id === id)) return;
        resetInteraction();
        addToHistory();
        floors = floors.map(f => (f.id === id ? { ...f, name } : f));
        renderFloors();
    }

    function deleteFloor(id) {
        if (floors.length < 2) return;
        const at = floors.findIndex(f => f.id === id), { name } = floors[at];
        resetInteraction();
        addToHistory();
        const step = undoStack.at(-1);
        changedOn.set(step, id); // undoing shows it again
        if (id === floorId) showFloor((floors[at - 1] || floors[at + 1]).id);
        floors = floors.filter(f => f.id !== id);
        if (id === mainFloorId) mainFloorId = floors[0].id;
        if (floors.length < 2) floors[0].name = ONE_FLOOR.name;
        renderFloors();
        showToast(`${name} deleted.`, 'info', { actionLabel: 'Undo', onAction: () => { if (undoStack.at(-1) === step) undo(); } });
    }

    /** @returns {boolean} whether that changed anything */
    function setFloorsOpen(open) {
        const menu = document.getElementById('floors-menu');
        if (!menu || menu.hidden === !open) return false;
        menu.hidden = !open;
        document.getElementById('floors-btn').setAttribute('aria-expanded', String(open));
        return true;
    }

    /** The list of floors, the name on its button, and the next floor down drawn faintly under this one. */
    function renderFloors() {
        const button = document.getElementById('floors-btn'), many = floors.length > 1;
        button.classList.toggle('has-floors', many);
        document.getElementById('ceiling-height-label').textContent = many ? `Ceiling height, ${currentFloor().name}` : 'Ceiling height';
        document.getElementById('floors-current').textContent = many ? currentFloor().name : 'Floors';
        button.setAttribute('aria-label', many ? `Floors: ${currentFloor().name}` : 'Floors');
        document.getElementById('layout-clear-text').textContent = many ? `Clear ${currentFloor().name}` : 'Clear the plan';
        const icon = (name) => `<i data-feather="${name}" aria-hidden="true"></i>`;
        const control = (action, id, label, content) => {
            const el = document.createElement('button');
            el.type = 'button';
            Object.assign(el.dataset, { floorAction: action, floorId: id });
            if (label) el.setAttribute('aria-label', label);
            if (content) el.innerHTML = content;
            return el;
        };
        document.getElementById('floors-list').replaceChildren(...[...floors].reverse().map(({ id, name }) => {
            const row = document.createElement('li');
            const show = control('show', id);
            show.textContent = name;
            if (id === floorId) show.setAttribute('aria-current', 'true');
            row.append(show);
            if (many) row.append(control('rename', id, `Rename ${name}`, icon('edit-2')), control('delete', id, `Delete ${name}`, icon('trash-2')));
            return row;
        }));
        feather.replace();
        document.getElementById('plan-3d-all').hidden = !many || inside3D;
        renderGuide();
        live3D?.refresh(); // a floor added or deleted needn't change the one on screen
    }

    /** Under the lowest floor there's nothing, so that one is lined up with the floor above it. */
    function renderGuide() {
        const at = floors.indexOf(currentFloor()), below = floors[at - 1], floor = below || floors[at + 1];
        document.getElementById('floor-guide-row').hidden = !floor;
        document.getElementById('floor-guide-text').textContent = below ? 'Show the floor below faintly' : 'Show the floor above faintly';
        guideLayer.replaceChildren();
        guideCorners = [];
        if (!floor || !document.getElementById('floor-guide').checked) return;
        const byId = new Map(floor.plan.corners.map(c => [c.id, c]));
        const add = (tag, attributes) => {
            const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
            for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, value);
            guideLayer.append(el);
        };
        for (const w of floor.plan.walls) {
            const start = byId.get(w.startId), end = byId.get(w.endId);
            if (!start || !end) continue;
            add('polyline', { points: wallPoints({ start, end, control: w.control, openings: w.openings }).map(p => `${p.x},${p.y}`).join(' '), 'stroke-width': thicknessOf(w) });
        }
        // Stairs come up, or go down, in the same place
        for (const f of (floor.plan.furniture || []).filter(f => f.typeId === 'stairs')) {
            add('rect', { x: f.x, y: f.y, width: f.width, height: f.height, transform: `rotate(${f.rotation || 0} ${f.x + f.width / 2} ${f.y + f.height / 2})` });
        }
        guideCorners = floor.plan.corners.map(({ x, y }) => ({ x, y }));
    }

    function initFloors() {
        const list = document.getElementById('floors-list');
        document.getElementById('floors-btn').addEventListener('click', () => setFloorsOpen(document.getElementById('floors-menu').hidden));
        document.addEventListener('pointerdown', (e) => { if (!e.target.closest?.('#floors, .toast, .modal')) setFloorsOpen(false); });
        list.addEventListener('click', async (e) => {
            const { floorAction, floorId: id } = e.target.closest('button')?.dataset || {};
            if (!floorAction) return;
            await ({ show: showFloor, rename: renameFloor, delete: deleteFloor })[floorAction](id);
            // The list was made again: stay on it
            (list.querySelector(`[data-floor-action="${floorAction}"][data-floor-id="${id}"]`) || list.querySelector('[aria-current]')).focus();
        });
        document.getElementById('floor-add-above').addEventListener('click', () => addFloor(true));
        document.getElementById('floor-add-below').addEventListener('click', () => addFloor(false));
        document.getElementById('floor-guide').addEventListener('change', renderGuide);
        renderFloors();
    }

    // Redraw functions
    /** The rooms the walls enclose, from 2 sq ft up. */
    function findEnclosedRoomFaces() {
        return findRooms(walls, scale * scale * 2);
    }

    /** The small spaces behind curves that are filled in, not rooms. */
    const solidSpaces = () => findSolids(walls, scale * scale * 2);

    /** What's indoors, for telling outside walls from the rest. */
    const indoors = () => [...findEnclosedRoomFaces(), ...solidSpaces()];

    /** Fill those spaces in, under the walls around them. */
    function renderSolids() {
        for (const { points } of solidSpaces()) {
            const el = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
            el.setAttribute('points', points.map(p => `${p.x},${p.y}`).join(' '));
            el.setAttribute('class', 'wall-solid');
            wallsLayer.prepend(el);
        }
    }

    // ── Render a room (3D) ────────────────────────────────────────────────
    const onScreen = () => ({ walls, furniture, labels, freeformOpenings, roomNames, roomFinishes, ceiling });

    /** Floors that aren't on screen, as built for 3D. A floor put away is never changed, so once is enough. */
    const waiting = new WeakMap();
    function buildWaitingPlan({ plan }) {
        const kept = waiting.get(plan);
        if (kept?.thickness === wallThickness) return kept.built;
        const byId = new Map(plan.corners.map(c => [c.id, c]));
        const built = buildRenderPlan(() => '', {
            walls: plan.walls.map(w => ({ ...w, start: byId.get(w.startId), end: byId.get(w.endId) })).filter(w => w.start && w.end),
            furniture: plan.furniture || [], labels: plan.labels || [], freeformOpenings: plan.freeformOpenings || [],
            roomNames: plan.roomNames || {}, roomFinishes: plan.roomFinishes || {}, ceiling: plan.ceiling,
        });
        waiting.set(plan, { thickness: wallThickness, built });
        return built;
    }

    /** The floor under one, seen from it where stairs go down; null if there's none. */
    function planBelow(id) {
        const below = floors[floors.findIndex(f => f.id === id) - 1];
        return below ? (below.id === floorId ? buildRenderPlan(() => '') : buildWaitingPlan(below)) : null;
    }

    /** What the 3D view shows: every floor, lowest first, or only the one on screen. */
    function floorsIn3D() {
        if (inside3D) {
            // How far off the ground it is: up from the main floor, or down
            const at = floors.findIndex(f => f.id === floorId), main = floors.findIndex(f => f.id === mainFloorId);
            const up = floors.slice(Math.min(at, main), Math.max(at, main)).reduce((sum, f) => sum + ceilingHeight((f.plan ? f.plan.ceiling : ceiling) / scale) + 1, 0);
            return [{ ...buildRenderPlan(() => ''), up: at < main ? -up : up, below: planBelow(floorId) }];
        }
        const all = floors.length > 1 && document.getElementById('plan-3d-all').getAttribute('aria-pressed') === 'true';
        return (all ? floors : [currentFloor()]).map(f => (f.id === floorId ? buildRenderPlan(() => '') : buildWaitingPlan(f)));
    }

    /** The whole floor in feet for the render dialog: rooms, walls with openings, furniture. */
    function buildRenderPlan(inferRoomName, floor = onScreen()) {
        return planIn3D(floor, { perFoot: scale, unit, thickness: wallThickness, nameRoom: inferRoomName });
    }

    /** Bring back the renders of the plan that's open. Resolves to whose it is and which. */
    async function rendersReady() {
        const owner = shownTo, of = plan;
        // Without them, if the browser's store doesn't answer
        await Promise.race([loadRenders(planKeyOf(owner, of.rendersOf)), new Promise(resolve => setTimeout(resolve, 4000))]);
        return { owner, of };
    }

    /** A plan with a render is worth keeping, even a ready-made one that nothing was changed in: the render is found by it. */
    function renderMade(of) {
        if (of === plan && !of.id) markChanged();
    }

    /** Puts a render of this plan in the saved designs of whoever made it (see saveToDesigns in renders.js). */
    const saveDesignFor = (owner, of) => async (render, opts) => (shownTo === owner && await window.__decoraitSaveRender?.(render, { ...opts, planName: of.name })) || { why: 'failed' };

    /** `own`: what someone walking through the 3D view sees, to start with (see live.js). */
    async function openRoom3DModal(own) {
        const faces = findEnclosedRoomFaces();
        if (!faces.length) {
            showLayoutFileMessage('Draw an enclosed room first to render it in 3D.');
            return;
        }
        const [{ openRoomRenderDialog }, { inferRoomName }] = await Promise.all([
            import('./room3d/dialog.js'),
            import('./room3d/scene.js')
        ]);
        const { owner, of } = await rendersReady();
        if (shownTo !== owner || plan !== of || document.querySelector('.rr-modal')) return;
        const built = { ...buildRenderPlan(inferRoomName), below: planBelow(floorId) };
        // start with the biggest room
        built.rooms.sort((a, b) => {
            const area = (r) => Math.abs(r.points.reduce((s, p, i) => { const q = r.points[(i + 1) % r.points.length]; return s + p.x * q.y - q.x * p.y; }, 0));
            return area(b) - area(a);
        });
        for (const r of built.rooms) r.renderKey = renderKeyOf(owner, of.rendersOf, floorId, r.key);
        const seen = own && built.rooms.find(r => r.key === own.roomKey);
        openRoomRenderDialog(built, {
            onMade: () => renderMade(of),
            saveDesign: saveDesignFor(owner, of),
            ...(seen ? { initialRoomId: seen.id, initialView: own.view } : {}),
            styleId: homeStyle,
            generate: async (guide, opts) => {
                if (typeof window.__decoraitGenerateRoomRender !== 'function') throw new Error('Image generation is unavailable right now.');
                return window.__decoraitGenerateRoomRender(guide, opts);
            },
            onQuota: () => window.__decoraitShowSubscribeModal?.(),
            onRedesign: (url, opts) => window.__decoraitRedesignRender(url, opts)
        });
    }

    /** What the windows that render many at once need: every floor, and ways to make a render and pay for it. Null if there's nothing to render, which it says. */
    async function toRender() {
        const { owner, of } = await rendersReady();
        const [{ roomsToRender }, { inferRoomName }] = await Promise.all([import('./room3d/gallery.js'), import('./room3d/scene.js')]);
        if (shownTo !== owner || plan !== of || document.querySelector('.rr-modal')) return null;
        const all = floors.map(f => {
            const built = f.id === floorId ? buildRenderPlan(() => '') : buildWaitingPlan(f);
            // Copies: a floor put away is built once, and kept
            const rooms = built.rooms.map(r => ({ ...r, name: r.name || inferRoomName(built, r), renderKey: renderKeyOf(owner, of.rendersOf, f.id, r.key) }));
            return { id: f.id, name: f.name, plan: { ...built, rooms, below: planBelow(f.id) }, upstairs: isUpstairs(f), finishesIn: (style) => finishesFor(style, built, isUpstairs(f)) };
        });
        if (!roomsToRender(all).length) {
            showLayoutFileMessage('Draw an enclosed room first to render it in 3D.');
            return null;
        }
        return {
            floors: all, keyOf: (key) => renderKeyOf(owner, of.rendersOf, floorId, key), planKey: planKeyOf(owner, of.rendersOf),
            host: {
                styleId: homeStyle,
                onMade: () => renderMade(of),
                saveDesign: saveDesignFor(owner, of),
                generate: async (guide, opts) => {
                    if (typeof window.__decoraitGenerateRoomRender !== 'function') throw new Error('Image generation is unavailable right now.');
                    return window.__decoraitGenerateRoomRender(guide, opts);
                },
                left: async () => (await window.__decoraitPremiumLeft?.()) ?? null,
                onQuota: () => window.__decoraitShowSubscribeModal?.(),
                onRedesign: (url, opts) => window.__decoraitRedesignRender(url, opts)
            },
        };
    }

    /** Renders of the whole home, every floor of it (see room3d/gallery.js). */
    async function openRenderAll() {
        const { openRenderGallery } = await import('./room3d/gallery.js'), it = await toRender();
        if (it) openRenderGallery(it.floors, { ...it.host, planKey: it.planKey });
    }

    /** The views marked on a walk, rendered together (see room3d/gallery.js). */
    async function openMarkedRenders() {
        const { openMarkedViews } = await import('./room3d/gallery.js'), it = await toRender();
        if (!it) return;
        const open = openMarkedViews(it.floors, shownMarks(), { ...it.host, onDrop: (n) => { markedViews = markedViews.filter(m => m.n !== n); showMarkedViews(); } });
        if (!open) showLayoutFileMessage('The views you marked aren’t in a room now.');
    }

    /** One room in several styles, starting with the chosen one (see room3d/compareStyles.js). */
    async function openCompareStyles() {
        const { openStyleComparison } = await import('./room3d/compareStyles.js'), it = await toRender();
        if (it) openStyleComparison(it.floors, { ...it.host, roomKey: chosenRoom && it.keyOf(chosenRoom), onUse: useHomeStyle });
    }

    // ── Live 3D view ──────────────────────────────────────────────────────
    let live3D = null;
    /** Whether the 3D view is being walked through, and where that is (see live.js). */
    let inside3D = false, walkingAt = null, hintAt = null;

    /** Someone walking through the 3D view got here, or left (null). */
    function showWalk(at) {
        const began = at && !walkingAt;
        walkingAt = at;
        inside3D = !!at;
        const list = document.getElementById('plan-3d-room'), button = document.getElementById('plan-3d-walk-btn');
        list.hidden = !at;
        button.textContent = at ? 'View from above' : 'Walk through';
        document.getElementById('plan-3d-render').textContent = at ? 'Render this view' : 'Render a room';
        document.getElementById('plan-3d-all').hidden = !!at || floors.length < 2;
        // How to get about, until they have
        const hint = document.getElementById('plan-3d-hint');
        if (began) {
            hintAt = at;
            hint.textContent = at.hint;
        }
        hint.hidden = !at || at.x !== hintAt.x || at.y !== hintAt.y;
        if (at) {
            const options = at.rooms.map(({ key, name }) => [key, name]);
            if (JSON.stringify(options) !== list.dataset.rooms) {
                list.dataset.rooms = JSON.stringify(options);
                list.replaceChildren(...options.map(([key, name]) => new Option(name, key)));
            }
            if (at.room) list.value = at.room;
        }
        // The same place on the plan, where they still are when they stop walking
        if (at) stood = { floor: floorId, x: at.x, y: at.y, turn: at.turn };
        else markerNew = true;
        showStanding();
    }

    /** Someone walking takes the stairs: what shows the floor they go to, or null if there's no walking there, which it says. */
    function stairsTaken(down) {
        const from = floorId, to = floors[floors.findIndex(f => f.id === from) + (down ? -1 : 1)], where = down ? 'below' : 'above';
        if (to && buildWaitingPlan(to).rooms.length) return () => {
            if (floorId !== from || !floors.includes(to)) return false; // another floor was picked, or that one deleted, on the way
            showFloor(to.id);
            return true;
        };
        const hint = document.getElementById('plan-3d-hint');
        hint.textContent = to ? `The floor ${where} has no rooms to walk through yet.` : `There’s no floor ${where} these stairs yet.`;
        hint.hidden = false;
        hintAt = walkingAt; // until they walk on
        return null;
    }

    // ── Where someone stands on the plan ──────────────────────────────────
    // A dot with a cone the way they look, in feet. It's where a walk starts, not part of the plan: nothing to undo or save.
    /** @type {{ floor: string, x: number, y: number, turn: number }|null} */
    let stood = null;
    /** How people get about (room3d/walk.js), once it's needed. */
    let ways = null;
    /** Where there's space to stand on the floor as it is now: { plan, boxes }, or null once it has changed. */
    let ground = null;
    /** Where the dot is drawn, and whether they may not know yet that it can be moved. */
    let markerAt = null, markerNew = false;
    /** The dot or the ring being dragged: where it all was to begin with. */
    let heldMarker = null;
    const MARKER_LOOK_PX = 40, NEAR_FT = 2; // how far off the ring is; how far they're moved clear of something

    // ── Views marked on a walk ────────────────────────────────────────────
    // To render together. Like the dot, they aren't part of the plan, and last as long as it's open here.
    /** @type {Array<{ n: number, floor: string, roomKey: string, view: object }>} `view` as from live3D.ownView(), with a `place` */
    let markedViews = [];
    /** Those on a floor that's still there. */
    const shownMarks = () => markedViews.filter(m => floors.some(f => f.id === m.floor));
    const turnOf = ({ pos, look }) => Math.atan2(look.y - pos.y, look.x - pos.x);

    function clearMarkedViews() {
        markedViews = [];
        showMarkedViews();
    }

    /** The one marked right where they're walking, looking the same way. */
    function markedHere(own = live3D?.ownView()) {
        if (!own) return null;
        const off = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
        return markedViews.find(({ floor, view }) => floor === floorId && Math.hypot(view.pos.x - own.view.pos.x, view.pos.y - own.view.pos.y) < 0.1
            && off(turnOf(view), turnOf(own.view)) < 0.02 && off(view.tilt, own.view.tilt) < 0.02) || null;
    }

    function toggleMark() {
        const own = live3D?.ownView(), there = markedHere(own), hint = document.getElementById('plan-3d-hint');
        if (!own) return;
        const n = there ? there.n : Math.max(0, ...markedViews.map(m => m.n)) + 1;
        if (there) markedViews = markedViews.filter(m => m !== there);
        else {
            const { pos, tilt } = own.view, place = [floorId, ...[pos.x, pos.y, turnOf(own.view), tilt].map(v => v.toFixed(3))].join(' ');
            markedViews = [...markedViews, { n, floor: floorId, roomKey: own.roomKey, view: { ...own.view, place } }];
        }
        hint.textContent = there ? `View ${n} removed.` : `View ${n} marked. Walk on to mark more, then render them together.`;
        hint.hidden = false;
        hintAt = walkingAt; // until they walk on
        showMarkedViews();
    }

    function showMarkedViews() {
        const mark = document.getElementById('plan-3d-mark'), all = document.getElementById('plan-3d-marked'), many = shownMarks().length;
        mark.hidden = !walkingAt;
        mark.textContent = walkingAt && markedHere() ? 'Remove mark' : 'Mark this view';
        all.hidden = !many;
        all.textContent = many === 1 ? 'Render 1 view' : `Render ${many} views`;
        drawMarkedViews();
    }

    const MARKED_PX = 23; // how far off its number is, the way it looks: several from one place are side by side
    /** Draw those on this floor, as big at any zoom, under the dot. */
    function drawMarkedViews() {
        const here = markedViews.filter(m => m.floor === floorId);
        let layer = document.querySelector('.marked-views');
        if (!here.length) { layer?.remove(); return; }
        if (!layer) {
            layer = document.createElementNS('http://www.w3.org/2000/svg', 'g');
            layer.setAttribute('class', 'marked-views');
            const group = document.getElementById('floor-plan-group');
            group.insertBefore(layer, group.querySelector('.walk-marker'));
        }
        layer.innerHTML = here.map(({ n, view }) => `<g transform="translate(${view.pos.x * scale} ${view.pos.y * scale}) scale(${1 / zoom})">
            <path d="M 0 0 L 33 -14 A 36 36 0 0 1 33 14 Z" transform="rotate(${turnOf(view) * 180 / Math.PI})"/><circle class="marked-from" r="3"/>
            <g transform="translate(${MARKED_PX * Math.cos(turnOf(view))} ${MARKED_PX * Math.sin(turnOf(view))})"><circle r="9"/><text>${n}</text></g></g>`).join('');
    }

    /** The marked view under a press, or null. */
    function markedUnder(e) {
        if (!markedViews.length || currentTool !== 'select' || measuring || flattening || suggesting) return null;
        if (e.target?.closest?.('.scale-handle-group, .rotation-handle')) return null;
        const r = svg.getBoundingClientRect(), far = ({ view }) => Math.hypot(e.clientX - r.left - panOffset.x - view.pos.x * scale * zoom - MARKED_PX * Math.cos(turnOf(view)), e.clientY - r.top - panOffset.y - view.pos.y * scale * zoom - MARKED_PX * Math.sin(turnOf(view)));
        const [nearest] = markedViews.filter(m => m.floor === floorId).sort((a, b) => far(a) - far(b));
        return nearest && far(nearest) <= (e.type?.startsWith('mouse') ? 11 : 20) ? nearest : null;
    }

    /** Stand where one was marked, looking the way it does. */
    function goToMarked({ view }) {
        stood = { floor: floorId, x: view.pos.x, y: view.pos.y, turn: turnOf(view), tilt: view.tilt };
        if (walkingAt) live3D.walkIn(roomKeyAt(stood), stood);
        else seeFromMarker();
    }

    const onGround = () => (ground ||= ((plan) => ({ plan, boxes: ways.solids(plan) }))(buildRenderPlan(() => '')));

    /** The nearest place to `p` with space to stand, or null. */
    function placeNear(p) {
        const { plan, boxes } = onGround(), to = ways.placeToStand(plan, boxes, p);
        return to && Math.hypot(to.x - p.x, to.y - p.y) <= NEAR_FT ? { x: to.x, y: to.y } : null;
    }

    /** Where they stand on the floor on screen, as it is now; null if they don't, or there's no longer space there. */
    function standing() {
        if (walkingAt) return walkingAt;
        const to = stood?.floor === floorId && ways && placeNear(stood);
        return to ? { ...to, turn: stood.turn, tilt: stood.tilt } : null;
    }
    const roomKeyAt = (at) => (at && ways ? ways.roomAt(onGround().plan, at)?.key ?? null : null);

    /** Draw the dot, as big at any zoom. */
    function drawMarker() {
        let marker = document.querySelector('.walk-marker');
        if (!markerAt) { marker?.remove(); return; }
        if (!marker) {
            marker = document.createElementNS('http://www.w3.org/2000/svg', 'g');
            marker.setAttribute('class', 'walk-marker');
            marker.innerHTML = `<path d="M 0 0 L 35 -19 A ${MARKER_LOOK_PX} ${MARKER_LOOK_PX} 0 0 1 35 19 Z"/><circle r="9"/><circle class="walk-marker-look" cx="${MARKER_LOOK_PX}" r="5"/>`;
            document.getElementById('floor-plan-group').appendChild(marker);
        }
        marker.setAttribute('transform', `translate(${markerAt.x * scale} ${markerAt.y * scale}) rotate(${markerAt.turn * 180 / Math.PI}) scale(${1 / zoom})`);
    }

    function showStanding() {
        markerAt = standing();
        drawMarker();
        // While they walk, the 3D view beside the plan is that view
        document.getElementById('stand-bar').hidden = !markerAt || !!walkingAt;
        document.getElementById('stand-hint').hidden = !markerNew;
        showStandHere();
        showMarkedViews();
    }

    /** No need for the button in the room they're in. */
    function showStandHere() {
        document.getElementById('stand-here').hidden = !!chosenRoom && roomKeyAt(markerAt) === chosenRoom;
    }

    /** The plan was drawn again: they may have to step aside. */
    function followStanding() {
        let due = 0;
        const watch = new MutationObserver(() => {
            ground = null;
            if (stood || markerAt || markedViews.length) due ||= requestAnimationFrame(() => { due = 0; if (!walkingAt) showStanding(); });
        });
        for (const layer of [wallsLayer, furnitureLayer, roomsLayer]) watch.observe(layer, PLAN_CHANGES);
    }

    /** Put them somewhere there's space, the 3D view with them if it's being walked through. */
    function standAt(at) {
        if (walkingAt) { live3D.stand(at); return; }
        stood = { floor: floorId, ...at };
        showStanding();
    }

    /** In the chosen room, where walking into it starts. */
    async function standHere() {
        const key = chosenRoom, floor = floorId;
        try {
            ways ||= await import('./room3d/walk.js');
        } catch (err) {
            console.error('Could not work out where to stand:', err);
            showLayoutFileMessage('That didn’t load. Check your connection and try again.');
            return;
        }
        if (chosenRoom !== key || floorId !== floor) return; // they went on while it loaded
        const { plan, boxes } = onGround(), room = plan.rooms.find(r => r.key === key);
        const start = room && ways.wayIn(plan, boxes, room), to = start && placeNear(start);
        if (!to || roomKeyAt(to) !== key) {
            showLayoutFileMessage('There’s no space to stand in that room.');
            return;
        }
        markerNew = true;
        setEditing(false); // a phone's, over the plan
        standAt({ ...to, turn: start.turn });
        showMarkerPlace(markerAt);
        // The button just went: on to what's next
        (walkingAt ? document.querySelector('#plan-3d-stage canvas') : document.getElementById('stand-see')).focus({ preventScroll: true });
    }

    /** Move the plan if a place on it is off the screen, or under the button at the bottom. */
    function showMarkerPlace({ x, y }) {
        const { clientWidth, clientHeight } = document.getElementById('layout-canvas-wrapper');
        const by = (at, size, end) => (size < 56 + end ? 0 : Math.min(Math.max(at, 56), size - end) - at);
        const dx = by(x * scale * zoom + panOffset.x, clientWidth, 56), dy = by(y * scale * zoom + panOffset.y, clientHeight, 100);
        if (!dx && !dy) return;
        panOffset.x += dx;
        panOffset.y += dy;
        applyTransform();
    }

    /** The part of the marker under a press, 'dot' or 'look', or null. What's selected keeps its own handles. */
    function markerUnder(e) {
        if (!markerAt || currentTool !== 'select' || measuring || flattening || suggesting) return null;
        if (e.target?.closest?.('.scale-handle-group, .rotation-handle')) return null;
        const r = svg.getBoundingClientRect(), x = e.clientX - r.left - panOffset.x - markerAt.x * scale * zoom, y = e.clientY - r.top - panOffset.y - markerAt.y * scale * zoom;
        const dot = Math.hypot(x, y), ring = Math.hypot(x - MARKER_LOOK_PX * Math.cos(markerAt.turn), y - MARKER_LOOK_PX * Math.sin(markerAt.turn));
        return Math.min(dot, ring) > (e.type?.startsWith('mouse') ? 12 : 22) ? null : ring < dot ? 'look' : 'dot';
    }

    function holdMarker(e) {
        const part = markerUnder(e), marked = markedUnder(e);
        if (!part && !marked) return false;
        // Where they're in the same place, a drag is for the marker and a press for the marked view
        heldMarker = { part, marked, from: { ...markerAt }, x: e.clientX, y: e.clientY, moved: false };
        svg.classList.toggle('is-moving-marker', !!part);
        return true;
    }

    function dragMarker(e) {
        const { part, from, x, y } = heldMarker, dx = e.clientX - x, dy = e.clientY - y;
        if (!heldMarker.moved && Math.hypot(dx, dy) < 4) return;
        heldMarker.moved = true;
        if (!part) return; // marked views stay where they were marked
        markerNew = false;
        if (part === 'look') {
            const at = svg.getBoundingClientRect(), way = (px, py) => Math.atan2(py - at.top - panOffset.y - from.y * scale * zoom, px - at.left - panOffset.x - from.x * scale * zoom);
            standAt({ x: from.x, y: from.y, turn: from.turn + way(e.clientX, e.clientY) - way(x, y) });
            return;
        }
        // Beside what's in the way. Off the plan it waits where it last could be
        const to = placeNear({ x: from.x + dx / scale / zoom, y: from.y + dy / scale / zoom });
        if (to) standAt({ ...to, turn: from.turn });
    }

    function letGoOfMarker(pressed = false) {
        const { marked, moved } = heldMarker || {};
        heldMarker = null;
        if (pressed && marked && !moved) goToMarked(marked);
        svg?.classList.remove('is-moving-marker', 'is-over-marker');
    }

    /** Walk from where they stand, or else into the chosen room, or the biggest. */
    function walkFrom(at) {
        if (!live3D) return;
        const room = roomKeyAt(at);
        inside3D = true;
        if (at && (!chosenRoom || room === chosenRoom)) live3D.walkIn(room, at);
        else live3D.walkIn(chosenRoom);
    }

    /** Someone asked for the view from the dot, and the 3D view is still opening. */
    let seeSoon = false;
    function seeFromMarker() {
        seeSoon = true;
        if (live3D) seeNow();
        else if (document.getElementById('plan-3d').hidden) toggleLive3D(true);
    }
    function seeNow() {
        const at = seeSoon && standing();
        seeSoon = false;
        if (!at) return;
        inside3D = true;
        live3D.walkIn(roomKeyAt(at), at);
        document.querySelector('#plan-3d-stage canvas')?.focus({ preventScroll: true }); // so the arrow keys work at once
    }

    const PLAN_CHANGES = { childList: true, subtree: true, attributes: true, attributeFilter: ['transform', 'd', 'x1', 'y1', 'x2', 'y2', 'points'] };
    let watch3D = null;
    /** Raised by every open and close, so a slow download can't open a view that was closed meanwhile. */
    let live3DTurn = 0;

    async function toggleLive3D(open = document.getElementById('plan-3d').hidden) {
        const panel = document.getElementById('plan-3d');
        const note = document.getElementById('plan-3d-note');
        if (open !== panel.hidden) return;
        const turn = ++live3DTurn;
        panel.hidden = !open;
        for (const id of ['plan-3d-btn', 'pill-3d-btn']) document.getElementById(id).setAttribute('aria-pressed', String(open));
        document.getElementById('plan-only-btn').setAttribute('aria-pressed', String(!open));
        // The plan has less room now, or more
        requestAnimationFrame(() => fitToContent());
        if (!open) {
            watch3D?.disconnect();
            live3D?.destroy();
            live3D = watch3D = null;
            seeSoon = false;
            document.getElementById('plan-3d-walk').hidden = true;
            return;
        }
        // There has to be a room to stand in
        const showWalkButton = () => { document.getElementById('plan-3d-walk').hidden = !findEnclosedRoomFaces().length; };
        const say = (text) => { note.textContent = text; note.hidden = !text; };
        say('Opening the 3D view…');
        try {
            const [{ openLiveView }, walking] = await Promise.all([import('./room3d/live.js'), import('./room3d/walk.js')]);
            if (turn !== live3DTurn) return;
            ways = walking;
            live3D = openLiveView(document.getElementById('plan-3d-stage'), floorsIn3D, {
                onContent: (any) => { say(any ? '' : 'Draw a room and it appears here.'); showWalkButton(); },
                onWalk: showWalk,
                onStairs: stairsTaken,
            });
        } catch (err) {
            if (turn !== live3DTurn) return;
            console.error('The 3D view did not open:', err);
            seeSoon = false;
            say('The 3D view didn’t open. Close it and try again, or check that your browser allows 3D graphics.');
            return;
        }
        // Whatever changes the plan redraws it: a drag, an undo, a plan just opened
        let due = 0;
        watch3D = new MutationObserver(() => {
            due ||= requestAnimationFrame(() => { due = 0; live3D?.refresh(); });
        });
        for (const layer of [wallsLayer, furnitureLayer, roomsLayer]) {
            watch3D.observe(layer, PLAN_CHANGES);
        }
        seeNow();
    }

    function handleCanvasDoubleClick(e) {
        if (!layoutEditorScreen || layoutEditorScreen.classList.contains('hidden')) return;
        if (currentTool !== 'select') return;
        const faceKey = e.target?.dataset?.roomKey;
        if (!faceKey) return;
        e.preventDefault();
        promptRoomNameForFace(faceKey);
    }

    async function promptRoomNameForFace(faceKey) {
        const name = await askText({ title: 'Name this room', value: roomNames[faceKey] || '', placeholder: 'Such as Kitchen' });
        if (name === null || !findEnclosedRoomFaces().some(r => r.key === faceKey)) return;
        addToHistory();
        const trimmed = name.trim();
        if (trimmed) roomNames[faceKey] = trimmed;
        else {
            // Along with any name left from a room this one took in, or it would come back.
            const { points } = lastRooms.find(r => r.key === faceKey) || { points: [] };
            const shown = new Set(findEnclosedRoomFaces().map(r => r.key));
            for (const key of Object.keys(roomNames)) {
                const [, x, y] = key.match(/^room-(-?\d+)-(-?\d+)$/) || [];
                if (key === faceKey || (!shown.has(key) && pointInPolygon(+x, +y, points))) delete roomNames[key];
            }
        }
        markChanged();
        renderRoomFills();
        redrawDimensions();
        updateRoomFillInteraction();
    }

    const ROOM_TEXT_PX = 12;
    let building = null; // see buildingSize
    let roomFaces = []; // the rooms on the canvas

    let roomTextZoom = 0; // what the canvas's is placed for

    /**
     * Keep room names and areas the same readable size on screen at any zoom, unless the room is too small for it, and
     * clear of doors and furniture: near the room's middle, and a little smaller if that's what it takes.
     */
    function sizeRoomText(layer, atZoom) {
        if (layer === roomsLayer) roomTextZoom = atZoom;
        const texts = [...layer.querySelectorAll('.room-name-label, .room-area-label')];
        const plan = { rooms: roomFaces, edges: wallEdges(walls, thicknessOf), things: thingBoxes(), doors: openDoors() };
        for (const face of roomFaces) {
            const lines = texts.filter(text => text.dataset.roomKey === face.key);
            if (!lines.length) continue;
            const letters = Math.max(...lines.map(t => t.textContent.length)), full = Math.min(ROOM_TEXT_PX / atZoom, +lines[0].dataset.largest);
            const at = (size) => ({ size, ...roomTextSpot(face, plan, letters * size * 0.6, lines.length * size * 1.25) });
            let spot = at(full);
            if (!spot.clear) { const smaller = at(full * 0.8); if (smaller.clear) spot = smaller; }
            lines.forEach((text, i) => {
                text.style.fontSize = `${spot.size}px`;
                text.setAttribute('x', spot.x);
                text.setAttribute('y', spot.y + (i - (lines.length - 1) / 2) * spot.size * 1.25);
            });
        }
    }

    function renderRoomFills() {
        if (!roomsLayer) return;
        roomsLayer.innerHTML = '';
        const faces = roomFaces = findEnclosedRoomFaces();
        building = buildingSize(walls, [...faces, ...solidSpaces()]);
        roomNames = carryRoomNames(roomNames, lastRooms, faces);
        roomFinishes = carryRoomFinishes(roomFinishes, lastRooms, faces);
        const shown = new Set(faces.map(f => f.key));
        // Remember a named or finished room that isn't closed right now, for when it is again.
        lastRooms = [...faces, ...lastRooms.filter(r => (roomNames[r.key] || roomFinishes[r.key]) && !shown.has(r.key))];
        if (chosenRoom && !shown.has(chosenRoom)) closeRoomPanel();
        faces.forEach((face, index) => {
            const faceKey = face.key;
            const roomName = roomNames[faceKey];

            const polygon = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
            polygon.setAttribute('points', face.points.map((p) => `${p.x},${p.y}`).join(' '));
            polygon.setAttribute('class', 'room-fill');
            polygon.setAttribute('fill', `hsl(${(index * 47 + 200) % 360} 55% 94%)`);
            polygon.dataset.roomKey = faceKey;
            polygon.classList.toggle('is-chosen', faceKey === chosenRoom);
            const floor = floorOf(roomFinishes[faceKey]);
            // Pale enough to read the room's name on
            if (floor) Object.assign(polygon.style, { fill: floor.color, fillOpacity: 0.4 });
            roomsLayer.appendChild(polygon);

            if (roomName) {
                const nameLabel = document.createElementNS('http://www.w3.org/2000/svg', 'text');
                nameLabel.setAttribute('text-anchor', 'middle');
                nameLabel.setAttribute('dominant-baseline', 'middle');
                nameLabel.setAttribute('class', 'room-name-label');
                nameLabel.dataset.roomKey = faceKey;
                nameLabel.textContent = roomName;
                roomsLayer.appendChild(nameLabel);
            }

            const areaLabel = document.createElementNS('http://www.w3.org/2000/svg', 'text');
            areaLabel.setAttribute('text-anchor', 'middle');
            areaLabel.setAttribute('dominant-baseline', 'middle');
            areaLabel.setAttribute('class', 'room-area-label');
            areaLabel.dataset.roomKey = faceKey;
            areaLabel.textContent = formatArea(face.areaPx / (scale * scale), unit);
            roomsLayer.appendChild(areaLabel);

            // As large as still fits the room (a letter is a bit over half as wide as it's tall)
            const span = (axis) => Math.max(...face.points.map(p => p[axis])) - Math.min(...face.points.map(p => p[axis]));
            const texts = [...roomsLayer.querySelectorAll('text')].filter(t => t.dataset.roomKey === faceKey);
            const letters = Math.max(...texts.map(t => t.textContent.length));
            const largest = Math.min(span('x') * 0.9 / (letters * 0.6), span('y') * 0.35);
            texts.forEach(t => { t.dataset.largest = largest; });
        });
        sizeRoomText(roomsLayer, zoom);
        updateRoomFillInteraction();
        if (chosenRoom) showFinishes();
    }

    // ── A room's floor and walls ──────────────────────────────────────────
    function initRoomPanel() {
        const swatch = (part, id, name, look) => {
            const button = Object.assign(document.createElement('button'), { type: 'button', className: `finish-swatch${id ? '' : ' finish-swatch--none'}`, title: name });
            button.setAttribute('aria-label', name);
            button.dataset.finish = id;
            Object.assign(button.style, look);
            button.addEventListener('click', () => changeFinish({ [part]: id }));
            return button;
        };
        document.getElementById('finish-floors').replaceChildren(
            swatch('floor', '', 'No floor picked', {}),
            ...FLOORS.map(f => swatch('floor', f.id, f.name, { backgroundImage: `url(${floorPicture(f, 16).toDataURL()})` })));
        document.getElementById('finish-walls').replaceChildren(
            swatch('wall', '', 'No wall color picked', {}),
            ...WALLS.map(w => swatch('wall', w.id, w.name, { backgroundColor: w.color })));
        // The color changes while it's being picked: all of that is one step to undo
        let picking = false;
        const own = document.getElementById('finish-wall-custom');
        own.addEventListener('input', () => { changeFinish({ wall: own.value }, { record: !picking }); picking = true; });
        own.addEventListener('change', () => { if (!picking) changeFinish({ wall: own.value }); picking = false; });
        document.getElementById('furnish-kind').replaceChildren(...ROOM_KINDS.map(k => new Option(k.name, k.id)));
        document.getElementById('furnish-btn').addEventListener('click', () => furnishChosenRoom());
        document.getElementById('room-rename-btn').addEventListener('click', () => promptRoomNameForFace(chosenRoom));
        document.getElementById('room-furniture-btn').addEventListener('click', () => (isPhoneLayout() ? setFurnitureSheetOpen(true) : browseFurniture()));
        document.getElementById('finish-everywhere').addEventListener('click', () => {
            const finish = roomFinishes[chosenRoom];
            addToHistory();
            for (const { key } of findEnclosedRoomFaces()) setFinish(key, finish);
            markChanged();
            renderRoomFills();
            showLayoutFileMessage('Every room now has this floor and wall color.');
        });
    }

    function setFinish(key, finish) {
        if (finish?.floor || finish?.wall) roomFinishes[key] = { ...finish };
        else delete roomFinishes[key];
    }

    /** Change the chosen room's floor or walls; '' for none. */
    function changeFinish(change, { record = true } = {}) {
        if (!chosenRoom) return;
        const before = roomFinishes[chosenRoom] || {};
        const after = Object.fromEntries(Object.entries({ ...before, ...change }).filter(([, id]) => id));
        if (after.floor === before.floor && after.wall === before.wall) return;
        if (record) addToHistory();
        setFinish(chosenRoom, after);
        markChanged();
        renderRoomFills();
    }

    /** Open the panel for the room at a point of the plan, if there is one. */
    function chooseRoomAt({ x, y }) {
        const room = findEnclosedRoomFaces().filter(r => pointInPolygon(x, y, r.points)).sort((a, b) => a.areaPx - b.areaPx)[0];
        if (!room) return;
        chosenRoom = room.key;
        document.getElementById('room-panel').classList.remove('hidden');
        // Not redrawn: a double click, to name the room, needs both clicks on the same shape
        roomsLayer.querySelector(`.room-fill[data-room-key="${CSS.escape(room.key)}"]`)?.classList.add('is-chosen');
        showFinishes();
        showPicked();
    }

    function closeRoomPanel() {
        chosenRoom = null;
        document.getElementById('room-panel')?.classList.add('hidden');
        roomsLayer?.querySelector('.is-chosen')?.classList.remove('is-chosen');
        showPicked();
    }

    function showFinishes() {
        const finish = roomFinishes[chosenRoom], wall = paintOf(finish);
        document.getElementById('room-panel-name').textContent = roomNames[chosenRoom] || 'Room';
        const face = roomFaces.find(r => r.key === chosenRoom);
        document.getElementById('room-panel-area').textContent = face ? formatArea(face.areaPx / (scale * scale), unit) : '';
        document.getElementById('finish-floor-picked').textContent = floorOf(finish)?.name || 'Not picked';
        document.getElementById('finish-wall-picked').textContent = wall?.name || 'Not picked';
        document.getElementById('finish-everywhere').disabled = !finish;
        showStandHere();
        showFurnish();
        if (wall) document.getElementById('finish-wall-custom').value = wall.color;
        for (const [list, id] of [['finish-floors', floorOf(finish)?.id], ['finish-walls', wall?.custom ? 'custom' : finish?.wall]]) {
            document.querySelectorAll(`#${list} button`).forEach(b => b.setAttribute('aria-pressed', String(b.dataset.finish === (id || ''))));
        }
    }

    function redrawAll() {
        imageLayer.innerHTML = '';
        wallsLayer.innerHTML = '';
        roomsLayer.innerHTML = '';
        furnitureLayer.innerHTML = '';
        labelsLayer.innerHTML = '';
        dimensionsLayer.innerHTML = '';
        cornersLayer.innerHTML = '';
        
        // Redraw in order
        referenceImages.forEach(img => renderReferenceImage(img));
        renderRoomFills();
        walls.forEach(wall => renderWall(wall));
        renderSolids();
        freeformOpenings.forEach(opening => renderFreeformOpening(opening));
        furniture.forEach(item => renderFurniture(item));
        labels.forEach(label => renderLabel(label));
        corners.forEach(corner => renderCorner(corner));
        redrawDimensions();
        updateFengShuiButtonState();
        reapplySelectionHighlights();
        // There's nothing to click on for a hidden image's panel, so it's there from the start
        const hidden = referenceImages.find(isHidden);
        if (hidden && !document.querySelector('.ref-image-controls')) showReferenceImageControls(hidden);
    }
    
    function reapplySelectionHighlights() {
        if (selectedElements.length === 0) return;
        for (const sel of selectedElements) {
            highlightElement(sel.element, sel.type, true);
        }
        if (selectedElements.length === 1) {
            const s = selectedElements[0];
            if (s.type === 'furniture') {
                addRotationHandle(s.element);
                showProperties(s.element);
            } else if (s.type === 'opening') {
                showPropertiesForOpening(s.element);
            } else if (s.type === 'wall') {
                showPropertiesForWall(s.element);
            } else if (s.type === 'referenceImage') {
                showReferenceImageControls(s.element);
            }
        }
        showScaleHandles();
    }

    /** Feng Shui looks at one room: with more, the button says so. */
    function updateFengShuiButtonState() {
        const many = countEnclosedRooms() > 1;
        for (const button of document.querySelectorAll('#feng-shui-btn, [data-press="feng-shui-btn"]')) {
            button.disabled = many;
            button.querySelector('span').innerHTML = many ? 'Feng Shui<small>One-room plans only</small>' : 'Feng Shui';
        }
    }

    function redrawFurniture() {
        furnitureLayer.innerHTML = '';
        furniture.forEach(item => renderFurniture(item));
    }
    
    function getZoomLimits() {
        const wrapper = document.getElementById('layout-canvas-wrapper');
        const dim = wrapper ? Math.min(wrapper.clientWidth, wrapper.clientHeight) : 0;
        // No size yet, or squeezed to nothing for a moment: a zoom of 0 would have the rulers count forever
        if (!dim) return { min: 0.05, max: 20 };
        return {
            min: dim / (200 * scale), // 200 feet visible
            max: dim / (1 * scale)    // 1 foot visible
        };
    }
    
    // Zoom
    function setZoom(newZoom) {
        const wrapper = document.getElementById('layout-canvas-wrapper');
        if (!wrapper) return;
        
        const limits = getZoomLimits();
        const clampedZoom = Math.max(limits.min, Math.min(limits.max, newZoom));
        
        // Zoom toward center of viewport
        const centerX = wrapper.clientWidth / 2;
        const centerY = wrapper.clientHeight / 2;
        
        // Calculate the point at center in canvas coordinates
        const canvasX = (centerX - panOffset.x) / zoom;
        const canvasY = (centerY - panOffset.y) / zoom;
        
        // Update zoom
        zoom = clampedZoom;
        
        // Adjust pan so center point stays in place
        panOffset.x = centerX - canvasX * zoom;
        panOffset.y = centerY - canvasY * zoom;
        
        document.getElementById('zoom-level') && updateZoomLevelDisplay();
        applyTransform();
        updateRulers();
    }
    
    function applyTransform() {
        const group = document.getElementById('floor-plan-group');
        if (group) {
            group.setAttribute('transform', `translate(${panOffset.x}, ${panOffset.y}) scale(${zoom})`);
        }
        check?.sizeMarks(zoom);
        drawMarker();
        drawMarkedViews();
        moveLengthField();
        drawMeasure();
        drawFrame();
        // Keep grid sized to fill viewport regardless of pan/zoom
        const gridBg = document.getElementById('grid-background');
        const wrapper = document.getElementById('layout-canvas-wrapper');
        if (gridBg && wrapper) {
            const pad = 2000;
            const x = -panOffset.x / zoom - pad;
            const y = -panOffset.y / zoom - pad;
            const w = wrapper.clientWidth / zoom + pad * 2;
            const h = wrapper.clientHeight / zoom + pad * 2;
            gridBg.setAttribute('x', x);
            gridBg.setAttribute('y', y);
            gridBg.setAttribute('width', w);
            gridBg.setAttribute('height', h);
        }
        updateRulers();
        if (roomTextZoom !== zoom) sizeRoomText(roomsLayer, zoom);
        redrawDimensions(); // around the rooms' names
        if (handlesZoom !== zoom && document.querySelector('.scale-handle') && (onlyImagesSelected() || (selectedElements.length === 1 && selectedElements[0].type === 'wall'))) showScaleHandles();
    }
    
    function resetPan() {
        panOffset = { x: 0, y: 0 };
        applyTransform();
    }
    
    function handleWheel(e) {
        e.preventDefault();
        
        // Cmd/Ctrl + scroll = zoom (like Figma)
        if (e.metaKey || e.ctrlKey) {
            // Get mouse position relative to canvas for zoom centering
            const rect = svg.getBoundingClientRect();
            const mouseX = e.clientX - rect.left;
            const mouseY = e.clientY - rect.top;
            
            // Calculate zoom delta
            const delta = -e.deltaY * 0.002;
            const zoomFactor = 1 + delta;
            const limits = getZoomLimits();
            const newZoom = Math.max(limits.min, Math.min(limits.max, zoom * zoomFactor));
            
            // Zoom toward mouse position
            if (newZoom !== zoom) {
                // Calculate the point under the mouse in canvas coordinates
                const canvasX = (mouseX - panOffset.x) / zoom;
                const canvasY = (mouseY - panOffset.y) / zoom;
                
                // Update zoom
                const oldZoom = zoom;
                zoom = newZoom;
                
                // Adjust pan so the point under mouse stays in place
                panOffset.x = mouseX - canvasX * zoom;
                panOffset.y = mouseY - canvasY * zoom;
                
                updateZoomLevelDisplay();
                applyTransform();
            }
        } else {
            // Regular scroll = pan (like Figma)
            // Scroll direction: content stays fixed, viewport moves
            // When you scroll down (deltaY > 0), you want to see content below,
            // so we subtract from panOffset (move the canvas up)
            panOffset.x -= e.deltaX;
            panOffset.y -= e.deltaY;
            applyTransform();
        }
    }
    
    // Export
    /** The paper that goes with the units, until another is chosen. */
    function showPaper() {
        const paper = document.getElementById('export-paper');
        if (!paper.dataset.chosen) paper.value = unit === 'm' ? 'a4' : 'letter';
    }

    function exportAs(format) {
        if (format === 'svg') {
            exportSVG();
        } else if (format === 'png') {
            exportPNG();
        } else if (format === 'pdf') {
            exportPDF();
        } else if (format === 'presentation') {
            exportPresentation();
        }
    }
    
    function showExportMessage(message) {
        // Remove existing message if any
        document.getElementById('export-message')?.remove();
        
        const messageEl = document.createElement('div');
        messageEl.id = 'export-message';
        messageEl.className = 'export-message';
        messageEl.innerHTML = `
            <div class="export-message-content">
                <i data-feather="info"></i>
                <span>${message}</span>
            </div>
        `;
        
        const canvasWrapper = document.getElementById('layout-canvas-wrapper');
        canvasWrapper.appendChild(messageEl);
        
        // Initialize feather icon
        if (typeof feather !== 'undefined') {
            feather.replace();
        }
        
        // Auto-remove after 3 seconds
        setTimeout(() => {
            messageEl.classList.add('fade-out');
            setTimeout(() => messageEl.remove(), 300);
        }, 3000);
    }
    
    function getSelectedBounds() {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        
        for (const sel of selectedElements) {
            if (sel.type === 'furniture') {
                const item = sel.element;
                minX = Math.min(minX, item.x);
                minY = Math.min(minY, item.y);
                maxX = Math.max(maxX, item.x + item.width);
                maxY = Math.max(maxY, item.y + item.height);
            } else if (sel.type === 'label') {
                const label = sel.element;
                // Labels are points, give them some padding
                minX = Math.min(minX, label.x - 50);
                minY = Math.min(minY, label.y - 20);
                maxX = Math.max(maxX, label.x + 50);
                maxY = Math.max(maxY, label.y + 20);
            } else if (sel.type === 'wall') {
                const wall = sel.element;
                minX = Math.min(minX, wall.start.x, wall.end.x);
                minY = Math.min(minY, wall.start.y, wall.end.y);
                maxX = Math.max(maxX, wall.start.x, wall.end.x);
                maxY = Math.max(maxY, wall.start.y, wall.end.y);
            }
        }
        
        // Add padding
        const padding = 40;
        return {
            x: minX - padding,
            y: minY - padding,
            width: maxX - minX + padding * 2,
            height: maxY - minY + padding * 2
        };
    }

    /**
     * The plan as an SVG of its own, styled inline and sized to everything it
     * shows (curves, door swings and dimensions included), for the exports and
     * the saved plan's thumbnail.
     */
    function buildExportSVG({ dimensions = false } = {}) {
        const exportSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        exportSvg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
        exportSvg.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
        const content = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        exportSvg.appendChild(content);

        for (const layer of [imageLayer, roomsLayer, wallsLayer, furnitureLayer, labelsLayer]) {
            appendClonedExportLayer(layer, content, ['.selection-handle', '.rotation-handle', '.opening-preview', '.wall-hit']);
        }
        sizeRoomText(content, 0.5);
        if (dimensions) {
            const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
            drawLengths(EXPORT_LENGTHS, group, content);
            content.appendChild(group);
        }
        applyInlineStylesToSVG(exportSvg);

        // Only a rendered SVG can be measured
        exportSvg.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;visibility:hidden';
        document.body.appendChild(exportSvg);
        const box = content.getBBox();
        exportSvg.remove();
        exportSvg.removeAttribute('style');

        const padding = 40;
        const empty = !box.width && !box.height;
        const width = empty ? 400 : Math.max(100, box.width + padding * 2);
        const height = empty ? 300 : Math.max(100, box.height + padding * 2);
        exportSvg.setAttribute('width', width);
        exportSvg.setAttribute('height', height);
        exportSvg.setAttribute('viewBox', `${box.x - padding} ${box.y - padding} ${width} ${height}`);
        return { svg: exportSvg, width, height };
    }

    const exportWithDimensions = () => buildExportSVG({ dimensions: !!document.getElementById('export-include-dimensions')?.checked });

    /** Returns a small gray placeholder image as data URL (for failed preview or empty layout). */
    function getPlaceholderPreviewDataURL(maxSize = 120) {
        const thumb = document.createElement('canvas');
        thumb.width = maxSize;
        thumb.height = Math.round(maxSize * 0.75);
        const ctx = thumb.getContext('2d');
        ctx.fillStyle = canvas().rulerLine;
        ctx.fillRect(0, 0, thumb.width, thumb.height);
        ctx.fillStyle = canvas().inkFaint;
        ctx.font = '12px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('Preview', maxSize / 2, thumb.height / 2);
        return thumb.toDataURL('image/jpeg', 0.8);
    }
    
    function appendClonedExportLayer(layer, target, removeSelectors = []) {
        if (!layer || !layer.children.length) return;
        const clone = layer.cloneNode(true);
        removeSelectors.forEach((selector) => {
            clone.querySelectorAll(selector).forEach((el) => el.remove());
        });
        clone.querySelectorAll('[marker-end], [marker-start], [marker-mid]').forEach((el) => {
            el.removeAttribute('marker-end');
            el.removeAttribute('marker-start');
            el.removeAttribute('marker-mid');
        });
        target.appendChild(clone);
    }

    function applyInlineStylesToSVG(svgElement) {
        // Apply inline styles to wall lines
        svgElement.querySelectorAll('.wall-line').forEach(el => {
            if (!el.getAttribute('stroke')) {
                el.setAttribute('stroke', canvas().ink);
            }
            el.setAttribute('stroke-linecap', 'round');
        });
        
        svgElement.querySelectorAll('.wall-solid').forEach(el => el.setAttribute('fill', canvas().ink));

        // Apply inline styles to door elements
        svgElement.querySelectorAll('.door-frame, .door-slot').forEach(el => {
            el.setAttribute('fill', 'white');
        });
        // An opening's dashes are all there is to say it's not a wall that's missing
        svgElement.querySelectorAll('.door-frame[stroke-dasharray]').forEach(el => {
            el.setAttribute('stroke', canvas().door);
            el.setAttribute('stroke-width', '1.5');
        });
        svgElement.querySelectorAll('.door-element .door-swing, .door-swing').forEach(el => {
            el.setAttribute('stroke', canvas().door);
            el.setAttribute('stroke-width', '1.5');
            el.setAttribute('fill', 'none');
            el.setAttribute('stroke-dasharray', '4,2');
        });
        
        // Apply inline styles to window elements
        svgElement.querySelectorAll('.window-element .window-frame, .window-frame').forEach(el => {
            el.setAttribute('fill', canvas().window);
            el.setAttribute('stroke', canvas().windowFrame);
            el.setAttribute('stroke-width', '2');
        });
        svgElement.querySelectorAll('.window-element .window-mullion, .window-mullion').forEach(el => {
            el.setAttribute('stroke', canvas().windowFrame);
            el.setAttribute('stroke-width', '2');
        });
        
        // Apply inline styles to furniture elements
        svgElement.querySelectorAll('.furniture-element rect').forEach(el => {
            if (!el.getAttribute('stroke')) {
                el.setAttribute('stroke', canvas().inkMuted);
                el.setAttribute('stroke-width', '1');
            }
        });
        svgElement.querySelectorAll('.furniture-element circle').forEach(el => {
            if (!el.getAttribute('stroke')) {
                el.setAttribute('stroke', canvas().inkMuted);
                el.setAttribute('stroke-width', '1');
            }
        });
        svgElement.querySelectorAll('.furniture-element ellipse').forEach(el => {
            if (!el.getAttribute('stroke')) {
                el.setAttribute('stroke', canvas().inkMuted);
                el.setAttribute('stroke-width', '1');
            }
        });
        
        // Apply inline styles to dimension text
        svgElement.querySelectorAll('.dimension-text').forEach(el => {
            el.setAttribute('font-family', 'Arial, sans-serif');
            el.setAttribute('fill', canvas().inkMuted);
        });
        svgElement.querySelectorAll('.dimension-text--overall').forEach(el => el.setAttribute('font-weight', 'bold'));
        svgElement.querySelectorAll('.dimension-line').forEach(el => {
            el.setAttribute('stroke', canvas().inkMuted);
            el.setAttribute('stroke-width', '2');
        });
        
        svgElement.querySelectorAll('.room-name-label').forEach(el => {
            el.setAttribute('font-family', 'Arial, sans-serif');
            el.setAttribute('fill', canvas().rulerText);
        });

        svgElement.querySelectorAll('.room-area-label').forEach(el => {
            el.setAttribute('font-family', 'Arial, sans-serif');
            el.setAttribute('fill', canvas().inkMuted);
        });

        // Apply inline styles to room labels
        svgElement.querySelectorAll('.room-label').forEach(el => {
            el.setAttribute('font-family', 'Arial, sans-serif');
            el.setAttribute('font-size', '14');
            el.setAttribute('fill', canvas().inkMuted);
        });
        
        // Apply styles to freeform openings
        svgElement.querySelectorAll('.freeform-opening line').forEach(el => {
            el.setAttribute('stroke-linecap', 'round');
        });
    }
    
    /** Exports show one floor, so with more than one they say which. */
    function exportName(type) {
        const floor = floors.length > 1 ? currentFloor().name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') : '';
        return `floor-plan${floor && `-${floor}`}.${type}`;
    }

    /** What to buy to redo the rooms, on every floor (see planMaterialsDialog.js). */
    async function showMaterials() {
        const all = savedFloors(saveState()).map(floor => ({ name: floor.name, plan: planIn3D(floor, { perFoot: scale, unit, thickness: wallThickness }) }));
        if (!all.some(f => f.plan.rooms.length)) { showExportMessage('Draw an enclosed room first, then list its materials.'); return; }
        const turn = ++materialsTurn;
        try {
            const { openMaterials } = await import('./planMaterialsDialog.js');
            if (turn === materialsTurn) closeMaterials = openMaterials(all, { unit, saved: materials, keep: (now) => { Object.assign(materials, JSON.parse(JSON.stringify(now))); markChanged(); }, save: downloadBlob });
        } catch (err) {
            console.error('The materials list did not open:', err);
            showExportMessage('The materials list didn’t open. Please try again.');
        }
    }
    /**
     * The materials list's prices, extra and coats, as readMaterials has them, or
     * {}. They go with the plan, not with its drawing: undoing leaves them be,
     * unless it brings back another plan.
     */
    let materials = {};
    const materialsIn = (state) => (state.materials && typeof state.materials === 'object' ? JSON.parse(JSON.stringify(state.materials)) : {});
    let materialsTurn = 0, closeMaterials = null;

    // ── The whole plan flipped or turned (see planTurn.js) ──────────────────
    let turningPlan = false;

    /** An image's picture, flipped left to right or turned a quarter clockwise. */
    async function redrawnPicture({ dataUrl, width, height, originalWidth }, how) {
        const img = await loadPicture(dataUrl), photo = /^data:image\/jpe?g/i.test(dataUrl), flip = how === 'flip';
        const across = img.naturalWidth || originalWidth || 1000, sharp = Math.min((/^data:image\/svg/i.test(dataUrl) ? Math.max(across, 2400) : across) / width, 4096 / Math.max(width, height));
        const w = Math.round(width * sharp), h = Math.round(height * sharp);
        const sheet = Object.assign(document.createElement('canvas'), flip ? { width: w, height: h } : { width: h, height: w }), ctx = sheet.getContext('2d');
        if (photo) { ctx.fillStyle = 'white'; ctx.fillRect(0, 0, sheet.width, sheet.height); }
        ctx.setTransform(...(flip ? [-1, 0, 0, 1, w, 0] : [0, 1, -1, 0, h, 0]));
        ctx.drawImage(img, 0, 0, w, h);
        return { dataUrl: sheet.toDataURL(photo ? 'image/jpeg' : 'image/png', 0.92), originalWidth: sheet.width, originalHeight: sheet.height };
    }

    /** Every floor of it, as one step to undo. */
    async function turnWholePlan(how) {
        if (turningPlan) return;
        turningPlan = true;
        try {
            resetInteraction();
            const mine = plan, floorsThen = floors, pictures = new Map();
            const images = () => floors.flatMap(f => (f.id === floorId ? referenceImages : f.plan.referenceImages || []));
            for (let next; (next = images().find(i => !pictures.has(i.id)));) {
                pictures.set(next.id, await redrawnPicture(next, how));
                if (plan !== mine || floors !== floorsThen) return; // another plan is open by now
            }
            resetInteraction();
            const snapping = referenceImages.filter(i => i.snapData?.enabled).map(i => referenceImages.indexOf(i));
            const now = saveState(), turned = turnPlan(now, how, (image) => ({ ...pictures.get(image.id), id: newId('ref-image') }));
            if (turned === now) return; // nothing drawn yet
            addToHistory();
            stood = null; // it isn't turned with the walls
            const unmarked = markedViews.length > 0; // nor are they
            clearMarkedViews();
            restoreState(turned, floorId);
            fitToContent();
            for (const i of snapping) await toggleReferenceImageSnap(referenceImages[i]);
            const said = [floors.length > 1 && (how === 'flip' ? 'Every floor was flipped.' : 'Every floor was turned.'), unmarked && 'The views you marked were cleared.'].filter(Boolean).join(' ');
            if (said) showToast(said, 'info');
        } catch (err) {
            console.error('The plan was not turned:', err);
            showToast(`The plan couldn’t be ${how === 'flip' ? 'flipped' : 'turned'}. Please try again.`, 'error');
        } finally {
            turningPlan = false;
        }
    }

    // ── What's wrong with the plan (see planCheckPanel.js) ──────────────────
    let check = null, checkTurn = 0;
    function closeCheck() { checkTurn++; check?.close(); }

    async function toggleCheck() {
        if (check) { closeCheck(); return; }
        const turn = ++checkTurn, button = document.getElementById('plan-check-btn');
        try {
            const { openCheck } = await import('./planCheckPanel.js');
            if (turn !== checkTurn) return;
            document.getElementById('feng-shui-panel')?.remove(); // it's in the same corner
            // Whatever changes the plan redraws it, as for the 3D view
            const watch = new MutationObserver(() => check?.refresh());
            check = openCheck({
                container: document.querySelector('.layout-canvas-container'), group: document.getElementById('floor-plan-group'), scale,
                plan: saveState, floor: () => floorId, go: goToIssue,
                onClose: () => { watch.disconnect(); check = null; button.setAttribute('aria-expanded', 'false'); },
            });
            check.sizeMarks(zoom);
            for (const layer of [wallsLayer, furnitureLayer, roomsLayer, labelsLayer]) {
                watch.observe(layer, { childList: true, subtree: true, attributes: true, attributeFilter: ['transform', 'd', 'x1', 'y1', 'x2', 'y2', 'points'] });
            }
            button.setAttribute('aria-expanded', 'true');
        } catch (err) {
            console.error('The plan check did not open:', err);
            showToast('The plan check didn’t open. Please try again.', 'error');
        }
    }

    /** Show where something's wrong: its floor, the thing itself picked out, in the middle of what the list leaves free. */
    function goToIssue({ floorId: id, pieceId, doorId, x, y }) {
        if (id !== floorId) showFloor(id);
        const piece = pieceId && furniture.find(f => f.id === pieceId);
        const wall = doorId && walls.find(w => w.openings?.some(o => o.id === doorId));
        if (piece) selectElement(piece, 'furniture');
        else if (wall) selectElement({ wall, opening: wall.openings.find(o => o.id === doorId) }, 'opening');
        else deselectAll();
        const area = document.getElementById('layout-canvas-wrapper').getBoundingClientRect(), list = check.panel.getBoundingClientRect();
        const below = list.width > area.width * 0.7; // along the bottom, on a phone
        panOffset.x = (below ? area.width : list.left - area.left) / 2 - x * scale * zoom;
        panOffset.y = (below ? list.top - area.top : area.height) / 2 - y * scale * zoom;
        applyTransform();
    }

    /** Every floor to scale, a page each (see planPdf.js). */
    async function exportPDF() {
        try {
            const { planPdf, shapesOf } = await import('./planPdf.js');
            const pages = floorsForPaper(shapesOf);
            const made = planPdf({
                title: document.getElementById('layout-name-display')?.textContent.trim() || 'Floor plan',
                floors: pages, perFoot: scale, unit,
                paper: document.getElementById('export-paper').value,
                sizes: document.getElementById('export-opening-sizes').checked,
                date: today(),
            });
            if (!made) { showExportMessage('Draw a wall first, then export it as a PDF.'); return; }
            downloadBlob(new Blob([made.pdf], { type: 'application/pdf' }), 'floor-plan.pdf');
        } catch (err) {
            console.error('The PDF was not made:', err);
            showExportMessage('The PDF couldn’t be made. Please try again.');
        }
    }

    const today = () => new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });

    let presenting = false;
    /** The home to show someone: a cover, its floors, and its renders (see presentationPdf.js). */
    async function exportPresentation() {
        if (presenting) return;
        presenting = true;
        showExportMessage('Making your presentation…');
        try {
            const [{ shapesOf }, { presentationPdf, pictureOf, floorSwatch }, { inferRoomName }, { floorOf, finishBrief }] = await Promise.all([
                import('./planPdf.js'), import('./presentationPdf.js'), import('./room3d/scene.js'), import('./room3d/finishes.js')]);
            const { owner, of } = await rendersReady();
            if (shownTo !== owner || plan !== of) return;
            const pages = floorsForPaper(shapesOf, inferRoomName), style = styleOf(homeStyle), kinds = floors.map(f => kindsOf(f.id === floorId ? buildRenderPlan(() => '') : buildWaitingPlan(f), isUpstairs(f)));
            const title = document.getElementById('layout-name-display')?.textContent.trim() || '', paper = document.getElementById('export-paper').value;
            const all = pages.flatMap((page, i) => page.rooms.map(room => ({ room, floor: floors[i], kind: kinds[i].get(room.key) })));
            let missed = 0;
            for (const { room, floor } of all) {
                const renders = rendersFor({ renderKey: renderKeyOf(owner, of.rendersOf, floor.id, room.key) });
                // The room's favorite, or else one that shows the floor and walls it has now, if there is one
                const asIs = renders.filter(r => r.finishes === finishBrief(room.finish)), inStyle = (r) => r.styleLabel === style?.label;
                const render = renders.find(r => r.favorite) || asIs.findLast(inStyle) || asIs.at(-1) || renders.findLast(inStyle) || renders.at(-1);
                if (!render) continue;
                try { room.picture = { ...await pictureOf(render.url), style: render.styleLabel }; } catch (err) { missed++; console.error('A render was left out of the presentation:', err); }
            }
            const swatches = new Map();
            for (const is of new Set(all.map(({ room }) => floorOf(room.finish)).filter(Boolean))) swatches.set(is.id, await floorSwatch(is));
            const facts = [['bedroom', 'bedroom'], ['bathroom', 'bathroom']].map(([kind, said]) => [all.filter(a => a.kind === kind && a.room.name).length, said]).filter(([n]) => n).map(([n, said]) => `${n} ${said}${n === 1 ? '' : 's'}`);
            for (const { room } of all) room.name ||= 'Unnamed room';
            const made = presentationPdf({ title: !title || title === 'Untitled layout' ? 'My home' : title, style: style?.label, floors: pages, swatches, facts, perFoot: scale, unit, paper, date: today() });
            if (!made) { showExportMessage('Draw a wall first, then make a presentation.'); return; }
            if (shownTo !== owner) return; // signed out since
            downloadBlob(new Blob([made.pdf], { type: 'application/pdf' }), 'presentation.pdf');
            showExportMessage(missed ? 'Your presentation is ready, but a render couldn’t be read and was left out.' : made.pictures ? 'Your presentation is ready.' : 'Your presentation is ready. Render some rooms to add pictures to it.');
        } catch (err) {
            console.error('The presentation was not made:', err);
            showExportMessage('The presentation couldn’t be made. Please try again.');
        } finally {
            presenting = false;
        }
    }

    /** Every floor for the PDFs, lowest first. */
    function floorsForPaper(shapesOf, nameRoom) {
        const here = floorId;
        const pages = floors.map(({ id }) => { showFloor(id); return floorForPaper(shapesOf, nameRoom); });
        showFloor(here);
        return pages;
    }

    /** The floor on screen as planPdf wants it. A photo or scan under the plan stays out: it isn't to scale with anything on paper. */
    function floorForPaper(shapesOf, nameRoom = () => '') {
        const holder = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        holder.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;visibility:hidden';
        const [building, contents] = [wallsLayer, furnitureLayer].map((layer) => {
            const group = holder.appendChild(document.createElementNS('http://www.w3.org/2000/svg', 'g'));
            appendClonedExportLayer(layer, group, ['.selection-handle', '.rotation-handle', '.opening-preview', '.wall-hit']);
            return group;
        });
        applyInlineStylesToSVG(holder);
        document.body.appendChild(holder);
        // Furniture in fine lines, so the walls stand out
        const shapes = [...shapesOf(building), ...shapesOf(contents).map(s => ({ ...s, fine: true }))];
        holder.remove();
        const named = new Map(buildRenderPlan(nameRoom).rooms.map(r => [r.key, r.name]));
        return {
            name: currentFloor().name, ceiling: ceilingFt(), shapes, labels: labels.map(l => ({ ...l })), doors: openDoors(), things: furniture.filter(f => !isRug(f.typeId)).map(furnitureBox),
            walls: walls.map(w => ({ ...w, thickness: thicknessOf(w) })),
            freeOpenings: freeformOpenings.map(o => ({ ...o, thickness: wallThickness })),
            rooms: findEnclosedRoomFaces().map(r => ({ key: r.key, finish: roomFinishes[r.key], name: named.get(r.key) || '', points: r.points, areaPx: r.areaPx })),
        };
    }

    function exportSVG() {
        const { svg: exportSvg } = exportWithDimensions();
        const svgString = new XMLSerializer().serializeToString(exportSvg);
        const blob = new Blob([svgString], { type: 'image/svg+xml' });
        downloadBlob(blob, exportName('svg'));
    }
    
    function exportPNG() {
        const { svg: exportSvg, width, height } = exportWithDimensions();
        
        // Create canvas
        const canvas = document.createElement('canvas');
        canvas.width = width * 2; // 2x for better quality
        canvas.height = height * 2;
        const ctx = canvas.getContext('2d');
        ctx.scale(2, 2);
        
        // White background
        ctx.fillStyle = 'white';
        ctx.fillRect(0, 0, width, height);
        
        const svgString = new XMLSerializer().serializeToString(exportSvg);
        const img = new Image();
        
        img.onload = () => {
            ctx.drawImage(img, 0, 0);
            canvas.toBlob(blob => {
                downloadBlob(blob, exportName('png'));
            }, 'image/png');
        };
        
        img.onerror = (err) => {
            console.error('Error loading SVG for PNG export:', err);
            showExportMessage('Error generating PNG. Please try again.');
        };
        
        img.src = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svgString)));
    }
    
    function downloadBlob(blob, filename) {
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        link.click();
        URL.revokeObjectURL(url);
    }
    
    // ==========================================
    // FENG SHUI ANALYSIS
    // ==========================================
    
    function extractFloorPlanData() {
        // Collect all door/window openings with absolute positions
        const allDoors = [];
        const allWindows = [];

        for (const w of walls) {
            for (const o of (w.openings || [])) {
                const { x: cx, y: cy, dx: wallDx, dy: wallDy } = openingOn(w, o);
                const wallAngle = Math.atan2(wallDy, wallDx) * 180 / Math.PI;
                const normalAngle = wallAngle + 90;
                const entry = {
                    type: o.type,
                    centerX: cx,
                    centerY: cy,
                    widthFeet: o.width / scale,
                    wallAngleDeg: wallAngle,
                    facingAngleDeg: normalAngle
                };
                if (o.type === 'door') allDoors.push(entry);
                else allWindows.push(entry);
            }
        }

        for (const fo of freeformOpenings) {
            const { cx, cy, widthPx } = freeOpeningSpot(fo);
            const entry = {
                type: fo.type,
                centerX: cx,
                centerY: cy,
                widthFeet: widthPx / scale
            };
            if (fo.type === 'door') allDoors.push(entry);
            else allWindows.push(entry);
        }

        // Calculate room bounds
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const w of walls) {
            minX = Math.min(minX, w.start.x, w.end.x);
            minY = Math.min(minY, w.start.y, w.end.y);
            maxX = Math.max(maxX, w.start.x, w.end.x);
            maxY = Math.max(maxY, w.start.y, w.end.y);
        }
        const roomCx = (minX + maxX) / 2;
        const roomCy = (minY + maxY) / 2;

        function describePosition(x, y) {
            if (walls.length === 0) return '';
            const relX = (x - minX) / (maxX - minX || 1);
            const relY = (y - minY) / (maxY - minY || 1);
            const vertical = relY < 0.33 ? 'top' : relY > 0.66 ? 'bottom' : 'middle';
            const horizontal = relX < 0.33 ? 'left' : relX > 0.66 ? 'right' : 'center';
            if (vertical === 'middle' && horizontal === 'center') return 'center of room';
            if (vertical === 'middle') return `${horizontal} side`;
            if (horizontal === 'center') return `${vertical} side`;
            return `${vertical}-${horizontal} corner`;
        }

        function distanceFeet(x1, y1, x2, y2) {
            return Math.sqrt((x2 - x1) ** 2 + (y2 - y1) ** 2) / scale;
        }

        const furnitureData = furniture.map(f => {
            const fcx = f.x + f.width / 2;
            const fcy = f.y + f.height / 2;

            const nearestDoors = allDoors.map((d, i) => ({
                doorIndex: i,
                distanceFeet: distanceFeet(fcx, fcy, d.centerX, d.centerY),
                direction: describePosition(d.centerX, d.centerY)
            })).sort((a, b) => a.distanceFeet - b.distanceFeet);

            const nearestWindows = allWindows.map((w, i) => ({
                windowIndex: i,
                distanceFeet: distanceFeet(fcx, fcy, w.centerX, w.centerY),
                direction: describePosition(w.centerX, w.centerY)
            })).sort((a, b) => a.distanceFeet - b.distanceFeet);

            let nearestWallDistPx = Infinity;
            let nearestWallSide = '';
            for (const w of walls) {
                const wx = w.end.x - w.start.x;
                const wy = w.end.y - w.start.y;
                const wLen2 = wx * wx + wy * wy;
                if (wLen2 === 0) continue;
                const t = Math.max(0, Math.min(1, ((fcx - w.start.x) * wx + (fcy - w.start.y) * wy) / wLen2));
                const projX = w.start.x + t * wx;
                const projY = w.start.y + t * wy;
                const dist = Math.sqrt((fcx - projX) ** 2 + (fcy - projY) ** 2);
                if (dist < nearestWallDistPx) {
                    nearestWallDistPx = dist;
                    const wallMidX = (w.start.x + w.end.x) / 2;
                    const wallMidY = (w.start.y + w.end.y) / 2;
                    nearestWallSide = describePosition(wallMidX, wallMidY);
                }
            }

            return {
                id: f.id,
                typeId: f.typeId,
                name: f.name,
                x: f.x,
                y: f.y,
                centerX: fcx,
                centerY: fcy,
                widthFeet: f.width / scale,
                heightFeet: f.height / scale,
                rotation: f.rotation || 0,
                position: describePosition(fcx, fcy),
                nearestWallDistFeet: nearestWallDistPx / scale,
                nearestWallSide,
                nearestDoors: nearestDoors.slice(0, 3),
                nearestWindows: nearestWindows.slice(0, 3)
            };
        });

        const wallData = walls.map(w => ({
            start: { x: w.start.x, y: w.start.y },
            end: { x: w.end.x, y: w.end.y },
            lengthFeet: Math.sqrt((w.end.x - w.start.x) ** 2 + (w.end.y - w.start.y) ** 2) / scale
        }));

        return {
            scale,
            unit,
            coordinateSystem: 'x increases rightward, y increases downward; positions are in pixels',
            roomBounds: walls.length > 0 ? {
                x: minX, y: minY,
                width: maxX - minX, height: maxY - minY,
                widthFeet: (maxX - minX) / scale,
                heightFeet: (maxY - minY) / scale
            } : null,
            walls: wallData,
            doors: allDoors,
            windows: allWindows,
            furniture: furnitureData,
            labels: labels.map(l => ({ text: l.text, x: l.x, y: l.y }))
        };
    }
    
    async function captureFloorPlanImage() {
        const wrapper = document.getElementById('layout-canvas-wrapper');
        if (!wrapper) return null;
        
        // Create a temporary canvas to render the SVG
        const svgClone = svg.cloneNode(true);
        svgClone.querySelectorAll('.check-marks, .walk-marker, .marked-views').forEach(el => el.remove());
        const serializer = new XMLSerializer();
        const svgStr = serializer.serializeToString(svgClone);
        const blob = new Blob([svgStr], { type: 'image/svg+xml' });
        const url = URL.createObjectURL(blob);
        
        return new Promise((resolve) => {
            const img = new Image();
            img.onload = () => {
                const canvas = document.createElement('canvas');
                canvas.width = Math.min(img.width, 1024);
                canvas.height = Math.min(img.height, 1024);
                const ctx = canvas.getContext('2d');
                ctx.fillStyle = 'white';
                ctx.fillRect(0, 0, canvas.width, canvas.height);
                ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                URL.revokeObjectURL(url);
                resolve(canvas.toDataURL('image/jpeg', 0.8));
            };
            img.onerror = () => {
                URL.revokeObjectURL(url);
                resolve(null);
            };
            img.src = url;
        });
    }

    /** Returns a small thumbnail data URL for the current floor plan (e.g. for layout list preview). Never returns null. */
    async function getPreviewDataURL(maxSize = 120) {
        const placeholder = getPlaceholderPreviewDataURL(maxSize);
        if (!wallsLayer && !furnitureLayer && !labelsLayer) return placeholder;
        let exportSvg;
        try {
            exportSvg = buildExportSVG().svg;
        } catch (e) {
            return placeholder;
        }
        const serializer = new XMLSerializer();
        const svgStr = serializer.serializeToString(exportSvg);
        const blob = new Blob([svgStr], { type: 'image/svg+xml' });
        const url = URL.createObjectURL(blob);
        return new Promise((resolve) => {
            const img = new Image();
            img.onload = () => {
                const scale = maxSize / Math.max(img.width, img.height, 1);
                const cw = Math.round(img.width * scale);
                const ch = Math.round(img.height * scale);
                const canvas = document.createElement('canvas');
                canvas.width = cw;
                canvas.height = ch;
                const ctx = canvas.getContext('2d');
                ctx.fillStyle = 'white';
                ctx.fillRect(0, 0, cw, ch);
                ctx.drawImage(img, 0, 0, cw, ch);
                URL.revokeObjectURL(url);
                resolve(canvas.toDataURL('image/jpeg', 0.75));
            };
            img.onerror = () => {
                URL.revokeObjectURL(url);
                resolve(placeholder);
            };
            img.src = url;
        });
    }
    
    /** The middle and width of a free-standing door or window. */
    function freeOpeningSpot({ start, end }) {
        return { cx: (start.x + end.x) / 2, cy: (start.y + end.y) / 2, widthPx: Math.hypot(end.x - start.x, end.y - start.y) };
    }

    function getAllDoorPositions() {
        const doors = [];
        for (const w of walls) {
            for (const o of (w.openings || [])) {
                if (o.type !== 'door') continue;
                const { x: cx, y: cy, dx, dy } = openingOn(w, o);
                const len = Math.sqrt(dx * dx + dy * dy);
                doors.push({
                    cx, cy,
                    widthPx: o.width,
                    normalX: len ? -dy / len : 0,
                    normalY: len ? dx / len : 0,
                    wallAngle: Math.atan2(dy, dx)
                });
            }
        }
        for (const fo of freeformOpenings) {
            if (fo.type !== 'door') continue;
            const spot = freeOpeningSpot(fo);
            const angle = Math.atan2(fo.end.y - fo.start.y, fo.end.x - fo.start.x);
            // It opens into the room, whichever way it was drawn
            const room = getRoomBounds();
            const inward = room
                ? ((room.minX + room.maxX) / 2 - spot.cx) * -Math.sin(angle) + ((room.minY + room.maxY) / 2 - spot.cy) * Math.cos(angle)
                : 1;
            const side = inward < 0 ? -1 : 1;
            doors.push({ ...spot, normalX: -Math.sin(angle) * side, normalY: Math.cos(angle) * side, wallAngle: angle });
        }
        return doors;
    }

    function getAllWindowPositions() {
        const wins = [];
        for (const w of walls) {
            for (const o of (w.openings || [])) {
                if (o.type !== 'window') continue;
                const { x: cx, y: cy } = openingOn(w, o);
                wins.push({ cx, cy, widthPx: o.width });
            }
        }
        for (const fo of freeformOpenings) {
            if (fo.type !== 'window') continue;
            wins.push(freeOpeningSpot(fo));
        }
        return wins;
    }

    function furnitureCenter(f) {
        return { x: f.x + f.width / 2, y: f.y + f.height / 2 };
    }

    function dist(x1, y1, x2, y2) {
        return Math.sqrt((x2 - x1) ** 2 + (y2 - y1) ** 2);
    }

    /** Right at a limit is one side of it, however the numbers round. */
    const EVEN = 0.001;

    function nearestWallSide(fx, fy, bounds) {
        const dTop = fy - bounds.minY;
        const dBot = bounds.maxY - fy;
        const dLeft = fx - bounds.minX;
        const dRight = bounds.maxX - fx;
        const min = Math.min(dTop, dBot, dLeft, dRight) + EVEN;
        if (dTop <= min) return 'top';
        if (dBot <= min) return 'bottom';
        if (dLeft <= min) return 'left';
        return 'right';
    }

    function oppositeWall(side) {
        return { top: 'bottom', bottom: 'top', left: 'right', right: 'left' }[side] || 'top';
    }

    function isDirectlyInLineWithDoor(f, door, bounds) {
        const fc = furnitureCenter(f);
        const roomW = bounds.maxX - bounds.minX;
        const roomH = bounds.maxY - bounds.minY;
        const threshold = Math.min(roomW, roomH) * 0.2 - EVEN;
        const isHorizontalWall = Math.abs(Math.cos(door.wallAngle)) > 0.7;
        if (isHorizontalWall) {
            return Math.abs(fc.x - door.cx) < threshold;
        } else {
            return Math.abs(fc.y - door.cy) < threshold;
        }
    }

    function distPointToSegment(px, py, ax, ay, bx, by) {
        const dx = bx - ax, dy = by - ay;
        const len2 = dx * dx + dy * dy;
        if (len2 === 0) return dist(px, py, ax, ay);
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
        return dist(px, py, ax + t * dx, ay + t * dy);
    }

    /** Minimum distance from point (px, py) to the boundary of rotated furniture f (clearance). */
    function minDistancePointToRotatedRect(px, py, f) {
        const corners = getRotatedCorners(f);
        let minD = Infinity;
        for (let i = 0; i < 4; i++) {
            const a = corners[i];
            const b = corners[(i + 1) % 4];
            minD = Math.min(minD, distPointToSegment(px, py, a.x, a.y, b.x, b.y));
        }
        return minD;
    }

    function minWallDistance(px, py) {
        let min = Infinity;
        for (const w of walls) {
            min = Math.min(min, distPointToSegment(px, py, w.start.x, w.start.y, w.end.x, w.end.y));
        }
        return min;
    }

    /** Scale factor for overlap/clipping bounds (0.85 = 85%). Collision rect is inset so it matches visual footprint; SVGs often have padding. */
    const OVERLAP_BOUNDS_SCALE = 0.85;

    function getRotatedCorners(f, boundsScale = 1) {
        const rot = (f.rotation || 0) * Math.PI / 180;
        const c = Math.cos(rot), s = Math.sin(rot);
        const cx = f.x + f.width / 2, cy = f.y + f.height / 2;
        const hw = (f.width / 2) * boundsScale, hh = (f.height / 2) * boundsScale;
        return [
            { x: cx + (-hw) * c - (-hh) * s, y: cy + (-hw) * s + (-hh) * c },
            { x: cx + ( hw) * c - (-hh) * s, y: cy + ( hw) * s + (-hh) * c },
            { x: cx + ( hw) * c - ( hh) * s, y: cy + ( hw) * s + ( hh) * c },
            { x: cx + (-hw) * c - ( hh) * s, y: cy + (-hw) * s + ( hh) * c }
        ];
    }

    function getRotatedAABB(f, boundsScale = 1) {
        const corners = getRotatedCorners(f, boundsScale);
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const p of corners) {
            minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
            maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
        }
        return { minX, minY, maxX, maxY };
    }

    /** Point-in-convex-polygon test. Uses centroid to determine inside-side of each edge. */
    function pointInConvexPolygon(px, py, corners) {
        const n = corners.length;
        const cx = corners.reduce((s, p) => s + p.x, 0) / n;
        const cy = corners.reduce((s, p) => s + p.y, 0) / n;
        for (let i = 0; i < n; i++) {
            const a = corners[i];
            const b = corners[(i + 1) % n];
            const crossP = (b.x - a.x) * (py - a.y) - (b.y - a.y) * (px - a.x);
            const crossC = (b.x - a.x) * (cy - a.y) - (b.y - a.y) * (cx - a.x);
            if ((crossP > 0) !== (crossC > 0) && crossP !== 0 && crossC !== 0) return false;
        }
        return true;
    }

    /** Segment-segment intersection. Returns true if segments (a1,a2) and (b1,b2) intersect. */
    function segmentsIntersect(a1x, a1y, a2x, a2y, b1x, b1y, b2x, b2y) {
        const d = (a2x - a1x) * (b2y - b1y) - (a2y - a1y) * (b2x - b1x);
        if (Math.abs(d) < 1e-9) return false;
        const t = ((b1x - a1x) * (b2y - b1y) - (b1y - a1y) * (b2x - b1x)) / d;
        const u = ((a2x - a1x) * (b1y - a1y) - (a2y - a1y) * (b1x - a1x)) / d;
        return t >= 0 && t <= 1 && u >= 0 && u <= 1;
    }

    /** True if two rotated rectangles actually overlap (polygon intersection). Uses scaled bounds to match visual footprint. */
    function rectsOverlap(a, b) {
        const scale = OVERLAP_BOUNDS_SCALE;
        const ca = getRotatedCorners(a, scale), cb = getRotatedCorners(b, scale);
        // AABB quick-reject
        const aa = getRotatedAABB(a, scale), ab = getRotatedAABB(b, scale);
        if (aa.minX >= ab.maxX || aa.maxX <= ab.minX || aa.minY >= ab.maxY || aa.maxY <= ab.minY) return false;
        // Check if any vertex of a is inside b
        for (const p of ca) if (pointInConvexPolygon(p.x, p.y, cb)) return true;
        // Check if any vertex of b is inside a
        for (const p of cb) if (pointInConvexPolygon(p.x, p.y, ca)) return true;
        // Check edge-edge intersections
        for (let i = 0; i < 4; i++) {
            const a1 = ca[i], a2 = ca[(i + 1) % 4];
            for (let j = 0; j < 4; j++) {
                const b1 = cb[j], b2 = cb[(j + 1) % 4];
                if (segmentsIntersect(a1.x, a1.y, a2.x, a2.y, b1.x, b1.y, b2.x, b2.y)) return true;
            }
        }
        return false;
    }

    function minEdgeToWallDistance(f) {
        const corners = getRotatedCorners(f);
        const midpoints = [
            { x: (corners[0].x + corners[1].x) / 2, y: (corners[0].y + corners[1].y) / 2 },
            { x: (corners[1].x + corners[2].x) / 2, y: (corners[1].y + corners[2].y) / 2 },
            { x: (corners[2].x + corners[3].x) / 2, y: (corners[2].y + corners[3].y) / 2 },
            { x: (corners[3].x + corners[0].x) / 2, y: (corners[3].y + corners[0].y) / 2 }
        ];
        let min = Infinity;
        for (const pt of [...corners, ...midpoints]) {
            for (const w of walls) {
                min = Math.min(min, distPointToSegment(pt.x, pt.y, w.start.x, w.start.y, w.end.x, w.end.y));
            }
        }
        return min;
    }

    /** The furniture feng shui looks at: not large rugs or ceiling lights, which block nothing. */
    const standingFurniture = () => furniture.filter(f => !isOutOfTheWay(f.typeId));

    /** A piece as the rectangles it covers: itself, or the two arms of an L. */
    function solidParts(f) {
        const parts = furnitureFootprint(f.typeId, f.width, f.height, scale);
        if (parts.length === 1) return [f];
        const c = furnitureCenter(f), turn = (f.rotation || 0) * Math.PI / 180;
        return parts.map(({ x, y, width, height }) => ({
            x: c.x + x * Math.cos(turn) - y * Math.sin(turn) - width / 2,
            y: c.y + x * Math.sin(turn) + y * Math.cos(turn) - height / 2,
            width, height, rotation: f.rotation
        }));
    }

    const piecesOverlap = (a, b) => solidParts(a).some(p => solidParts(b).some(q => rectsOverlap(p, q)));
    const pieceGap = (a, b) => Math.min(...solidParts(a).flatMap(p => solidParts(b).map(q => edgeGap(p, q))));

    function edgeGap(a, b) {
        const aa = getRotatedAABB(a), ab = getRotatedAABB(b);
        const gapX = Math.max(aa.minX - ab.maxX, ab.minX - aa.maxX);
        const gapY = Math.max(aa.minY - ab.maxY, ab.minY - aa.maxY);
        if (gapX > 0 && gapY > 0) return Math.sqrt(gapX * gapX + gapY * gapY);
        return Math.max(gapX, gapY);
    }

    /** Get solid wall segments (excluding door/window openings). Returns [{startT,endT},...] with 0<=startT<endT<=1. */
    function getWallSolidSegments(wall) {
        const segments = [];
        let lastT = 0;
        const openings = (wall.openings || []).slice().sort((a, b) => a.position - b.position);
        const wallLength = Math.sqrt((wall.end.x - wall.start.x) ** 2 + (wall.end.y - wall.start.y) ** 2);
        for (const o of openings) {
            if (wallLength < 1e-6) continue;
            const halfNorm = Math.min(0.499, (o.width / 2) / wallLength);
            const t1 = Math.max(0, o.position - halfNorm);
            const t2 = Math.min(1, o.position + halfNorm);
            if (t1 > lastT) segments.push({ startT: lastT, endT: t1 });
            lastT = Math.max(lastT, t2);
        }
        if (lastT < 1) segments.push({ startT: lastT, endT: 1 });
        return segments;
    }

    /** Extract line segments from imported SVG elements (from image conversion) for obstacle checks. */
    function getImportedObstacleSegments() {
        const segments = [];
        if (!svg) return segments;
        const toGlobal = (el, x, y) => {
            const pt = svg.createSVGPoint();
            pt.x = x;
            pt.y = y;
            const ctm = el.getCTM();
            if (!ctm) return null;
            const t = pt.matrixTransform(ctm);
            return { x: t.x, y: t.y };
        };
        for (const imp of importedElements) {
            const el = imp.element;
            if (!el || !el.ownerDocument || !el.ownerDocument.contains(el)) continue;
            try {
                if (imp.type === 'line') {
                    const x1 = parseFloat(el.getAttribute('x1')) || 0;
                    const y1 = parseFloat(el.getAttribute('y1')) || 0;
                    const x2 = parseFloat(el.getAttribute('x2')) || 0;
                    const y2 = parseFloat(el.getAttribute('y2')) || 0;
                    const p1 = toGlobal(el, x1, y1), p2 = toGlobal(el, x2, y2);
                    if (p1 && p2) segments.push({ x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y });
                } else if (imp.type === 'rect') {
                    const x = parseFloat(el.getAttribute('x')) || 0;
                    const y = parseFloat(el.getAttribute('y')) || 0;
                    const w = parseFloat(el.getAttribute('width')) || 0;
                    const h = parseFloat(el.getAttribute('height')) || 0;
                    const corners = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
                    for (let i = 0; i < 4; i++) {
                        const [ax, ay] = corners[i], [bx, by] = corners[(i + 1) % 4];
                        const p1 = toGlobal(el, ax, ay), p2 = toGlobal(el, bx, by);
                        if (p1 && p2) segments.push({ x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y });
                    }
                } else if (imp.type === 'polyline' || imp.type === 'polygon') {
                    const pts = (el.getAttribute('points') || '').trim().split(/[\s,]+/).map(parseFloat);
                    for (let i = 0; i + 3 < pts.length; i += 2) {
                        const p1 = toGlobal(el, pts[i], pts[i + 1]);
                        const p2 = toGlobal(el, pts[i + 2], pts[i + 3]);
                        if (p1 && p2) segments.push({ x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y });
                    }
                    if (imp.type === 'polygon' && pts.length >= 4) {
                        const p1 = toGlobal(el, pts[pts.length - 2], pts[pts.length - 1]);
                        const p2 = toGlobal(el, pts[0], pts[1]);
                        if (p1 && p2) segments.push({ x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y });
                    }
                } else if (imp.type === 'path') {
                    try {
                        const len = el.getTotalLength();
                        const n = Math.max(2, Math.ceil(len / 8));
                        for (let i = 0; i < n; i++) {
                            const t1 = i / n, t2 = (i + 1) / n;
                            const pt1 = el.getPointAtLength(t1 * len);
                            const pt2 = el.getPointAtLength(t2 * len);
                            const p1 = toGlobal(el, pt1.x, pt1.y), p2 = toGlobal(el, pt2.x, pt2.y);
                            if (p1 && p2 && (Math.abs(p1.x - p2.x) > 0.5 || Math.abs(p1.y - p2.y) > 0.5)) {
                                segments.push({ x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y });
                            }
                        }
                    } catch (_) {}
                }
            } catch (_) {}
        }
        return segments;
    }

    /** All obstacle segments to check: solid wall parts + freeform doors/windows + imported SVG (e.g. converted floor plan walls). */
    function getAllObstacleSegments() {
        const segments = [];
        for (const w of walls) {
            if (w.control) {
                for (const { a, b, openings } of wallPieces(w)) if (!openings.length) segments.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y });
                continue;
            }
            const dx = w.end.x - w.start.x, dy = w.end.y - w.start.y;
            const len = Math.sqrt(dx * dx + dy * dy);
            if (len === 0) continue;
            const solid = getWallSolidSegments(w);
            for (const seg of solid) {
                segments.push({
                    x1: w.start.x + seg.startT * dx, y1: w.start.y + seg.startT * dy,
                    x2: w.start.x + seg.endT * dx, y2: w.start.y + seg.endT * dy
                });
            }
        }
        for (const o of freeformOpenings) {
            if (o.start && o.end) {
                segments.push({ x1: o.start.x, y1: o.start.y, x2: o.end.x, y2: o.end.y });
            }
        }
        for (const seg of getImportedObstacleSegments()) {
            segments.push(seg);
        }
        return segments;
    }

    /**
     * Check if furniture overlaps solid wall segments or freeform openings.
     * @param {Object} f - furniture {x, y, width, height, rotation}
     * @param {boolean} strict - If true, reject any overlap (for placement). If false, only reject when furniture fully passes through (for analysis).
     */
    function rectOverlapsWallRotated(f, strict = false) {
        // For placement, use full bounds (1.0) to avoid allowing overlaps. For analysis, use scaled bounds to avoid false positives on wall-adjacent furniture.
        const boundsScale = strict ? 1 : OVERLAP_BOUNDS_SCALE;
        const corners = getRotatedCorners(f, boundsScale);
        // Slightly larger buffer for placement to avoid furniture clipping into walls
        const halfThick = strict ? wallThickness : wallThickness / 2 + 2;
        const allSegments = getAllObstacleSegments();
        for (const seg of allSegments) {
            const dx = seg.x2 - seg.x1, dy = seg.y2 - seg.y1;
            const len = Math.sqrt(dx * dx + dy * dy);
            if (len === 0) continue;
            const nx = -dy / len, ny = dx / len;
            const wx1 = Math.min(seg.x1 + nx * halfThick, seg.x2 + nx * halfThick, seg.x2 - nx * halfThick, seg.x1 - nx * halfThick);
            const wy1 = Math.min(seg.y1 + ny * halfThick, seg.y2 + ny * halfThick, seg.y2 - ny * halfThick, seg.y1 - ny * halfThick);
            const wx2 = Math.max(seg.x1 + nx * halfThick, seg.x2 + nx * halfThick, seg.x2 - nx * halfThick, seg.x1 - nx * halfThick);
            const wy2 = Math.max(seg.y1 + ny * halfThick, seg.y2 + ny * halfThick, seg.y2 - ny * halfThick, seg.y1 - ny * halfThick);
            let hasOverlap = false;
            for (const p of corners) {
                if (p.x >= wx1 && p.x <= wx2 && p.y >= wy1 && p.y <= wy2) { hasOverlap = true; break; }
            }
            if (!hasOverlap) {
                for (let i = 0; i < corners.length; i++) {
                    const p1 = corners[i], p2 = corners[(i + 1) % corners.length];
                    if (segmentIntersectRect(p1.x, p1.y, p2.x, p2.y, wx1, wy1, wx2, wy2)) { hasOverlap = true; break; }
                }
            }
            if (!hasOverlap) continue;
            if (strict) return true;
            const segMidX = (seg.x1 + seg.x2) / 2, segMidY = (seg.y1 + seg.y2) / 2;
            const signedDist = (p) => (p.x - segMidX) * ny - (p.y - segMidY) * nx;
            const sides = corners.map(p => Math.sign(signedDist(p))).filter(s => s !== 0);
            const hasPos = sides.some(s => s > 0);
            const hasNeg = sides.some(s => s < 0);
            if (hasPos && hasNeg) return true;
        }
        return false;
    }

    /** Orientation of point c relative to segment (a,b): -1=cw, 0=collinear, 1=ccw. */
    function orient(ax, ay, bx, by, cx, cy) {
        const v = (bx - ax) * (cy - by) - (by - ay) * (cx - bx);
        if (Math.abs(v) < 1e-9) return 0;
        return v > 0 ? 1 : -1;
    }
    function segmentIntersectRect(x1, y1, x2, y2, rx1, ry1, rx2, ry2) {
        const segs = [[rx1, ry1, rx2, ry1], [rx2, ry1, rx2, ry2], [rx2, ry2, rx1, ry2], [rx1, ry2, rx1, ry1]];
        for (const [sx1, sy1, sx2, sy2] of segs) {
            const o1 = orient(x1, y1, x2, y2, sx1, sy1);
            const o2 = orient(x1, y1, x2, y2, sx2, sy2);
            const o3 = orient(sx1, sy1, sx2, sy2, x1, y1);
            const o4 = orient(sx1, sy1, sx2, sy2, x2, y2);
            if (o1 !== o2 && o3 !== o4) return true; // straddle
            if (o1 === 0 && o2 === 0) {
                const minX = Math.min(sx1, sx2), maxX = Math.max(sx1, sx2), minY = Math.min(sy1, sy2), maxY = Math.max(sy1, sy2);
                if (Math.max(x1, x2) >= minX && Math.min(x1, x2) <= maxX && Math.max(y1, y2) >= minY && Math.min(y1, y2) <= maxY) return true;
            }
        }
        return false;
    }

    function getFacingVector(f) {
        const rot = (f.rotation || 0) * Math.PI / 180;
        return { x: -Math.sin(rot), y: Math.cos(rot) }; // its back is at the top as it's drawn
    }

    function getWallSideFromDirection(dx, dy) {
        if (dy < -0.3) return 'top';
        if (dy > 0.3) return 'bottom';
        if (dx < -0.3) return 'left';
        if (dx > 0.3) return 'right';
        return null;
    }

    /** What feng shui makes of the furniture where it is, or of `list`, the same pieces somewhere else. `weight` is how much is wrong. */
    function analyzeFengShui(list = standingFurniture()) {
        const furniture = list;
        const bounds = getRoomBounds();
        if (!bounds) return { overallScore: 5, weight: 0, issueBreakdown: [], summary: 'Unable to determine room bounds.', suggestions: [] };

        const doors = getAllDoorPositions();
        const windows = getAllWindowPositions();
        const ft = scale;
        const roomW = bounds.maxX - bounds.minX;
        const roomH = bounds.maxY - bounds.minY;

        const itemIssues = new Map();
        function addIssue(f, weight, principle, description, priority) {
            if (!itemIssues.has(f.id)) {
                itemIssues.set(f.id, { weight: 0, suggestions: [] });
            }
            const entry = itemIssues.get(f.id);
            entry.weight += weight;
            entry.suggestions.push({ furnitureId: f.id, furnitureName: f.name, principle, description, priority });
        }

        // ---------- RULE: Furniture overlapping other furniture ----------
        for (let i = 0; i < furniture.length; i++) {
            for (let j = i + 1; j < furniture.length; j++) {
                const a = furniture[i], b = furniture[j];
                const aSnapped = isFurnitureSnappedToWall(a), bSnapped = isFurnitureSnappedToWall(b);
                if ((aSnapped && bSnapped) || tucksUnder(a.typeId, b.typeId)) continue;
                if (piecesOverlap(a, b)) {
                    const smaller = (a.width * a.height <= b.width * b.height) ? a : b;
                    const larger = smaller === a ? b : a;
                    addIssue(smaller, 3, 'Overlapping furniture',
                        `${smaller.name} overlaps with ${larger.name}. Overlapping items block energy flow.`, 'high');
                }
            }
        }

        // ---------- RULE: Furniture overlapping walls (only flag when fully passes through; skip if snapped and not clipping) ----------
        for (const f of furniture) {
            if (isFurnitureSnappedToWall(f) && !rectOverlapsWallRotated(f, false)) continue;
            if (rectOverlapsWallRotated(f, false)) {
                addIssue(f, 3, 'Wall obstruction',
                    `${f.name} is clipping through a wall. Move it fully inside the room.`, 'high');
            }
        }

        // ---------- RULE: Furniture outside room ----------
        for (const f of furniture) {
            const aabb = getRotatedAABB(f);
            if (aabb.minX < bounds.minX - EVEN || aabb.maxX > bounds.maxX + EVEN || aabb.minY < bounds.minY - EVEN || aabb.maxY > bounds.maxY + EVEN) {
                addIssue(f, 3, 'Outside room',
                    `${f.name} is outside the room boundaries.`, 'high');
            }
        }

        // ---------- RULE: Furniture blocking doors (use clearance: nearest edge to door) ----------
        for (const f of furniture) {
            for (const door of doors) {
                const clearancePx = minDistancePointToRotatedRect(door.cx, door.cy, f);
                const clearanceFt = clearancePx / ft;
                if (clearancePx < 3 * ft - EVEN) {
                    addIssue(f, 2.5, 'Door clearance',
                        `${f.name} is ${clearanceFt.toFixed(1)} ft from a door (clearance). Keep at least 3 ft clear for chi to enter.`, 'high');
                    break;
                }
            }
        }

        // ---------- RULE: Large furniture not anchored to wall ----------
        const anchorTypes = new Set(['queen-bed', 'king-bed', 'twin-bed', 'sofa', 'desk', 'dresser', 'wardrobe', 'bookshelf', 'tv-stand', 'buffet', 'dining-table',
            'full-bed', 'bunk-bed', 'loveseat', 'sectional', 'corner-desk', 'china-cabinet', 'piano']);
        for (const f of furniture) {
            if (!anchorTypes.has(f.typeId)) continue;
            const edgeDist = minEdgeToWallDistance(f);
            if (edgeDist > 1.5 * ft + EVEN) {
                addIssue(f, 2, 'Wall anchoring',
                    `${f.name} is floating ${(edgeDist / ft).toFixed(1)} ft from the nearest wall. Large furniture should be placed against a wall for grounding and stability.`, 'medium');
            }
        }

        // ---------- RULE: Bed in "coffin position" (directly in line with door) ----------
        const bedTypes = new Set(['queen-bed', 'king-bed', 'twin-bed', 'full-bed', 'bunk-bed']);
        for (const f of furniture) {
            if (!bedTypes.has(f.typeId)) continue;
            for (const door of doors) {
                if (isDirectlyInLineWithDoor(f, door, bounds)) {
                    addIssue(f, 2.5, 'Coffin position',
                        `${f.name} is directly in line with a door — the "coffin position" in feng shui. Move to a side wall where you can see the door diagonally.`, 'high');
                    break;
                }
            }
        }

        // ---------- RULE: Bed headboard near window ----------
        for (const f of furniture) {
            if (!bedTypes.has(f.typeId)) continue;
            const rot = (f.rotation || 0) * Math.PI / 180;
            const length = Math.max(f.width, f.height);
            const headDx = Math.sin(rot), headDy = -Math.cos(rot);
            const cx = furnitureCenter(f).x, cy = furnitureCenter(f).y;
            const headboardCenter = { x: cx + (length / 2) * headDx, y: cy + (length / 2) * headDy };
            for (const win of windows) {
                const d = dist(headboardCenter.x, headboardCenter.y, win.cx, win.cy);
                if (d < 2 * ft - EVEN) {
                    addIssue(f, 1.5, 'Bed near window',
                        `${f.name} is too close to a window. Place the headboard against a solid wall for restful sleep.`, 'medium');
                    break;
                }
            }
        }

        // ---------- RULE: Sofa/desk command position (back to door) ----------
        const facesTheRoom = new Set(['sofa', 'loveseat', 'sectional', 'desk']);
        for (const f of furniture) {
            if (!facesTheRoom.has(f.typeId)) continue;
            if (doors.length === 0) continue;
            const fc = furnitureCenter(f);
            const facing = getFacingVector(f);
            const depth = Math.min(f.width, f.height) / 2;
            const backPoint = { x: fc.x - facing.x * depth, y: fc.y - facing.y * depth };
            const backSide = nearestWallSide(backPoint.x, backPoint.y, bounds);
            const nearestDoor = doors.reduce((best, d) => {
                const dd = dist(fc.x, fc.y, d.cx, d.cy);
                return dd < best.dist ? { door: d, dist: dd } : best;
            }, { door: null, dist: Infinity });
            if (!nearestDoor.door) continue;
            const doorSide = nearestWallSide(nearestDoor.door.cx, nearestDoor.door.cy, bounds);
            if (backSide === doorSide) {
                addIssue(f, 1.5, 'Command position',
                    `${f.name} has its back facing the door. In feng shui, you should be able to see the entrance — reposition to the opposite wall.`, 'medium');
            }
        }

        // ---------- RULE: Furniture crowding ----------
        const crowded = new Set();
        for (let i = 0; i < furniture.length; i++) {
            for (let j = i + 1; j < furniture.length; j++) {
                if (belongTogether(furniture[i].typeId, furniture[j].typeId)) continue;
                const gap = pieceGap(furniture[i], furniture[j]);
                if (gap >= -EVEN && gap < ft * 0.5 - EVEN) {
                    const smaller = (furniture[i].width * furniture[i].height <= furniture[j].width * furniture[j].height) ? furniture[i] : furniture[j];
                    if (!crowded.has(smaller.id)) {
                        crowded.add(smaller.id);
                        addIssue(smaller, 0.75, 'Crowding',
                            `${smaller.name} is too close to adjacent furniture (${(Math.max(0, gap) / ft).toFixed(1)} ft gap). Allow at least 1.5–2 ft between pieces for chi to circulate.`, 'low');
                    }
                }
            }
        }

        // ---------- RULE: Balance ----------
        if (furniture.length >= 3) {
            const roomCx = (bounds.minX + bounds.maxX) / 2;
            const roomCy = (bounds.minY + bounds.maxY) / 2;
            let leftW = 0, rightW = 0, topW = 0, bottomW = 0;
            const leftItems = [], rightItems = [], topItems = [], bottomItems = [];
            for (const f of furniture) {
                const fc = furnitureCenter(f);
                const w = f.width * f.height;
                if (fc.x < roomCx - EVEN) { leftW += w; leftItems.push(f); } else { rightW += w; rightItems.push(f); }
                if (fc.y < roomCy - EVEN) { topW += w; topItems.push(f); } else { bottomW += w; bottomItems.push(f); }
            }
            const hBal = Math.min(leftW, rightW) / Math.max(leftW, rightW, 1);
            const vBal = Math.min(topW, bottomW) / Math.max(topW, bottomW, 1);
            if (hBal < 0.25) {
                const heavySide = leftW > rightW ? 'left' : 'right';
                const lightSide = oppositeWall(heavySide);
                const heavyItems = heavySide === 'left' ? leftItems : rightItems;
                const candidate = heavyItems.reduce((best, f) => (!best || f.width * f.height > best.width * best.height) ? f : best, null);
                if (candidate) {
                    addIssue(candidate, hBal < 0.1 ? 2.5 : 1.5, 'Room balance',
                        `Furniture is heavily concentrated on the ${heavySide} side. Move ${candidate.name} toward the ${lightSide} to create visual and energetic balance.`, 'medium');
                }
            }
            if (vBal < 0.25) {
                const heavySide = topW > bottomW ? 'top' : 'bottom';
                const lightSide = oppositeWall(heavySide);
                const heavyItems = heavySide === 'top' ? topItems : bottomItems;
                const candidate = heavyItems.reduce((best, f) => (!best || f.width * f.height > best.width * best.height) ? f : best, null);
                if (candidate && !itemIssues.has(candidate.id)) {
                    addIssue(candidate, vBal < 0.1 ? 2.5 : 1.5, 'Room balance',
                        `Furniture is concentrated toward the ${heavySide}. Move ${candidate.name} toward the ${lightSide} for better balance.`, 'medium');
                }
            }
        }

        // ---------- RULE: Center of room should be open (tai chi) ----------
        const centerZone = {
            x: bounds.minX + roomW * 0.3,
            y: bounds.minY + roomH * 0.3,
            width: roomW * 0.4,
            height: roomH * 0.4
        };
        const centerBlockers = [];
        for (const f of furniture) {
            const aabb = getRotatedAABB(f);
            const ox = Math.max(0, Math.min(aabb.maxX, centerZone.x + centerZone.width) - Math.max(aabb.minX, centerZone.x));
            const oy = Math.max(0, Math.min(aabb.maxY, centerZone.y + centerZone.height) - Math.max(aabb.minY, centerZone.y));
            if (ox > 0 && oy > 0) {
                centerBlockers.push({ f, overlap: ox * oy });
            }
        }
        centerBlockers.sort((a, b) => b.overlap - a.overlap);
        const centerTotalArea = centerBlockers.reduce((s, c) => s + c.overlap, 0);
        const centerFillRatio = centerTotalArea / (centerZone.width * centerZone.height);
        if (centerFillRatio > 0.1) {
            const priority = centerFillRatio > 0.2 ? 'high' : 'medium';
            const penalty = centerFillRatio > 0.4 ? 2 : centerFillRatio > 0.2 ? 1.5 : 0.75;
            for (const { f } of centerBlockers.slice(0, 3)) {
                addIssue(f, penalty, 'Open center (tai chi)',
                    `${f.name} is in the center of the room. In feng shui, the center ("tai chi") should remain open to allow energy to gather and circulate.`, priority);
            }
        }

        // ---------- RULE: Clear pathway from door ----------
        for (const door of doors) {
            const pathWidth = 2 * ft;
            const pathLength = Math.max(roomW, roomH) * 0.6;
            const isHWall = Math.abs(Math.cos(door.wallAngle)) > 0.7;
            for (const f of furniture) {
                const aabb = getRotatedAABB(f);
                let blocks = false;
                if (isHWall) {
                    const pathMinX = door.cx - pathWidth / 2;
                    const pathMaxX = door.cx + pathWidth / 2;
                    const pathMinY = Math.min(door.cy, door.cy + door.normalY * pathLength);
                    const pathMaxY = Math.max(door.cy, door.cy + door.normalY * pathLength);
                    blocks = aabb.minX < pathMaxX - EVEN && aabb.maxX > pathMinX + EVEN && aabb.minY < pathMaxY - EVEN && aabb.maxY > pathMinY + EVEN;
                } else {
                    const pathMinY = door.cy - pathWidth / 2;
                    const pathMaxY = door.cy + pathWidth / 2;
                    const pathMinX = Math.min(door.cx, door.cx + door.normalX * pathLength);
                    const pathMaxX = Math.max(door.cx, door.cx + door.normalX * pathLength);
                    blocks = aabb.minX < pathMaxX - EVEN && aabb.maxX > pathMinX + EVEN && aabb.minY < pathMaxY - EVEN && aabb.maxY > pathMinY + EVEN;
                }
                if (blocks) {
                    addIssue(f, 1.5, 'Pathway blocked',
                        `${f.name} is blocking the pathway from a door. Keep a clear 2 ft path from every entrance so chi can flow freely into the room.`, 'high');
                }
            }
        }

        // ---------- RULE: Desk/sofa facing wall (should face into room) ----------
        for (const f of furniture) {
            if (!facesTheRoom.has(f.typeId)) continue;
            const fc = furnitureCenter(f);
            const edgeDist = minEdgeToWallDistance(f);
            if (edgeDist > 1.5 * ft + EVEN) continue;
            const side = nearestWallSide(fc.x, fc.y, bounds);
            const facing = getFacingVector(f);
            const facingWall = getWallSideFromDirection(facing.x, facing.y);
            const facesWall = facingWall && side === facingWall;
            if (facesWall && doors.length > 0) {
                addIssue(f, 1.5, 'Facing wall',
                    `${f.name} faces the wall. Rotate so it faces into the room for better awareness and energy flow.`, 'medium');
            }
        }

        // ---------- RULE: Nightstand without bed nearby ----------
        for (const f of furniture) {
            if (f.typeId !== 'nightstand') continue;
            const fc = furnitureCenter(f);
            const nearBed = furniture.some(b => bedTypes.has(b.typeId) && (dist(fc.x, fc.y, furnitureCenter(b).x, furnitureCenter(b).y) < 4 * ft || gapToPartner(f, b, ft) !== null));
            if (!nearBed) {
                addIssue(f, 1, 'Nightstand placement',
                    `${f.name} is far from any bed. Place nightstands adjacent to the bed for balanced energy on both sides.`, 'low');
            }
        }

        // ---------- RULE: Bed should see the door (command position) ----------
        for (const f of furniture) {
            if (!bedTypes.has(f.typeId)) continue;
            if (doors.length === 0) continue;
            if (itemIssues.has(f.id)) continue;
            const rot = (f.rotation || 0) * Math.PI / 180;
            const length = Math.max(f.width, f.height);
            const headDx = Math.sin(rot), headDy = -Math.cos(rot);
            const cx = furnitureCenter(f).x, cy = furnitureCenter(f).y;
            const headboardCenter = { x: cx + (length / 2) * headDx, y: cy + (length / 2) * headDy };
            const bedHeadWall = nearestWallSide(headboardCenter.x, headboardCenter.y, bounds);
            for (const door of doors) {
                const doorSide = nearestWallSide(door.cx, door.cy, bounds);
                if (bedHeadWall === doorSide) {
                    addIssue(f, 1.5, 'Bed command position',
                        `${f.name} is on the same wall as the door. Ideally place the bed on a wall diagonal to the door for the command position.`, 'medium');
                    break;
                }
            }
        }

        // ---------- Compute score ----------
        let totalWeight = 0;
        const issueBreakdown = [];
        for (const [id, entry] of itemIssues) {
            totalWeight += entry.weight;
            const f = furniture.find(fi => fi.id === id);
            issueBreakdown.push({ item: f?.name || id, weight: entry.weight, rules: entry.suggestions.map(s => s.principle) });
        }
        const denom = Math.max(furniture.length * 1.5, 4);
        const rawScore = 10 - (totalWeight / denom) * 9;
        const score = Math.max(1, Math.min(10, Math.round(rawScore)));

        // Collect one suggestion per item (highest priority first)
        const priorityOrder = { high: 0, medium: 1, low: 2 };
        const allSuggestions = [];
        for (const [, entry] of itemIssues) {
            if (entry.suggestions.length === 0) continue;
            entry.suggestions.sort((a, b) => (priorityOrder[a.priority] || 2) - (priorityOrder[b.priority] || 2));
            allSuggestions.push(entry.suggestions[0]);
        }
        const seen = new Set();
        const dedupedSuggestions = allSuggestions.filter(s => {
            if (seen.has(s.furnitureId)) return false;
            seen.add(s.furnitureId);
            return true;
        });

        let summary;
        if (score >= 8 && dedupedSuggestions.length === 0) {
            summary = 'Excellent feng shui! Furniture is well-placed with balanced energy flow.';
        } else if (score >= 7) {
            summary = 'Good layout with minor feng shui improvements possible.';
        } else if (score >= 4) {
            summary = 'Several feng shui issues found — applying the suggestions will improve energy flow and harmony.';
        } else {
            summary = 'Major feng shui problems detected. The furniture arrangement significantly blocks energy flow.';
        }

        return { overallScore: score, weight: totalWeight, issueBreakdown, summary, suggestions: dedupedSuggestions };
    }

    /** The points a better layout has over how it is now to be worth showing, unless it's a good one. */
    const CLEARLY_BETTER = 2, GOOD_SCORE = 8;

    /** The furniture stood better, with its `score`, or null if there's no clearly better way. */
    function suggestLayout() {
        const now = analyzeFengShui().overallScore, bounds = getRoomBounds();
        if (!bounds || now >= GOOD_SCORE) return null;
        const points = findEnclosedRoomFaces()[0]?.points || [{ x: bounds.minX, y: bounds.minY }, { x: bounds.maxX, y: bounds.minY }, { x: bounds.maxX, y: bounds.maxY }, { x: bounds.minX, y: bounds.maxY }];
        const sides = walls.filter(w => !w.control).flatMap(w => {
            const long = dist(w.start.x, w.start.y, w.end.x, w.end.y);
            if (long < 2 * scale) return [];
            const u = { x: (w.end.x - w.start.x) / long, y: (w.end.y - w.start.y) / long };
            return [1, -1].map(s => ({ a: { x: w.start.x, y: w.start.y }, u, n: { x: -u.y * s, y: u.x * s }, long }))
                .filter(({ n }) => pointInPolygon((w.start.x + w.end.x) / 2 + n.x * scale / 2, (w.start.y + w.end.y) / 2 + n.y * scale / 2, points));
        });
        const placed = ({ id, typeId, name, x, y, width, height, rotation }) => ({ id, typeId, name, x, y, width, height, rotation: rotation || 0 });
        const before = standingFurniture().map(placed), inWall = f => rectOverlapsWallRotated(f, true);
        const items = arrangeRoom(before, {
            sides, points, foot: scale, margin: wallThickness + 12,
            doors: getAllDoorPositions().map(d => ({ x: d.cx, y: d.cy })), windows: getAllWindowPositions().map(w => ({ x: w.cx, y: w.cy })),
            judge: list => analyzeFengShui(list).weight, inWall,
        });
        const score = analyzeFengShui(items).overallScore;
        if (score < now + CLEARLY_BETTER && (score < GOOD_SCORE || score <= now)) return null;
        const rugs = furniture.filter(f => isRug(f.typeId) && isOutOfTheWay(f.typeId)).map(placed);
        return { items: [...items, ...moveRugs(rugs, before, items, { points, foot: scale, inWall })], score };
    }

    function renderLayoutThumbnail(layoutItems, maxSize) {
        const bounds = getRoomBounds();
        if (!bounds) return '';
        const pad = 10;
        const bw = bounds.maxX - bounds.minX + pad * 2;
        const bh = bounds.maxY - bounds.minY + pad * 2;
        const sc = maxSize / Math.max(bw, bh);
        const w = Math.round(bw * sc);
        const h = Math.round(bh * sc);
        const ox = bounds.minX - pad;
        const oy = bounds.minY - pad;

        const c = canvas();
        let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${ox} ${oy} ${bw} ${bh}" style="background:${c.paper};border-radius:6px">`;

        for (const wall of walls) {
            const wallThickness = thicknessOf(wall);
            svg += `<polyline points="${wallPoints(wall).map(p => `${p.x},${p.y}`).join(' ')}" fill="none" stroke="${c.ink}" stroke-width="${wallThickness}" stroke-linecap="round"/>`;
            for (const o of (wall.openings || [])) {
                const { x: cx, y: cy, dx: ux, dy: uy, width } = openingOn(wall, o);
                const hw = width / 2;
                if (o.type === 'door') {
                    svg += `<line x1="${cx - ux * hw}" y1="${cy - uy * hw}" x2="${cx + ux * hw}" y2="${cy + uy * hw}" stroke="${c.paper}" stroke-width="${wallThickness + 2}"/>`;
                    svg += `<line x1="${cx - ux * hw}" y1="${cy - uy * hw}" x2="${cx + ux * hw}" y2="${cy + uy * hw}" stroke="${c.selectionAlt}" stroke-width="2" stroke-dasharray="4"/>`;
                } else if (o.type === 'window') {
                    svg += `<line x1="${cx - ux * hw}" y1="${cy - uy * hw}" x2="${cx + ux * hw}" y2="${cy + uy * hw}" stroke="${c.paper}" stroke-width="${wallThickness + 2}"/>`;
                    svg += `<line x1="${cx - ux * hw}" y1="${cy - uy * hw}" x2="${cx + ux * hw}" y2="${cy + uy * hw}" stroke="${c.window}" stroke-width="3"/>`;
                }
            }
        }

        // Rugs lie under the rest, as outlines, and what's on the ceiling is left out
        const rugs = layoutItems.filter(i => isRug(i.typeId));
        for (const item of [...rugs, ...layoutItems.filter(i => !isRug(i.typeId) && !isOutOfTheWay(i.typeId))]) {
            const cx = item.x + item.width / 2, cy = item.y + item.height / 2;
            const rw = item.width * OVERLAP_BOUNDS_SCALE, rh = item.height * OVERLAP_BOUNDS_SCALE;
            const rot = item.rotation || 0;
            svg += `<g transform="translate(${cx},${cy}) rotate(${rot})">`;
            svg += `<g transform="translate(${-rw/2},${-rh/2})">`;
            svg += `<rect x="0" y="0" width="${rw}" height="${rh}" rx="2" ${rugs.includes(item) ? `fill="none" stroke-dasharray="${4 / sc}"` : `fill="${c.selectionSoft}"`} stroke="${c.selectionAlt}" stroke-width="${1 / sc}"/>`;
            const fontSize = Math.min(rw * 0.4, rh * 0.5, 11 / sc);
            if (!rugs.includes(item)) {
                const label = (item.name || item.typeId || '').split(' ').map(w => w[0] || '').join('').toUpperCase().slice(0, 3);
                svg += `<text x="${rw / 2}" y="${rh / 2}" text-anchor="middle" dominant-baseline="central" font-size="${fontSize}" fill="${c.selection}" font-family="sans-serif" font-weight="600">${label}</text>`;
            }
            svg += `</g></g>`;
        }

        svg += `</svg>`;
        return `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`;
    }

    function startFengShuiAnalysis() {
        const hasDrawnContent = furniture.length > 0 || walls.length > 0;

        if (countEnclosedRooms() > 1) {
            showFengShuiMessage('Feng shui analysis only supports single-room layouts. Your plan has multiple enclosed rooms.');
            return;
        }
        
        if (!hasDrawnContent) {
            showFengShuiMessage('Draw walls and add furniture in the layout editor before running feng shui analysis.');
            return;
        }
        
        if (furniture.length === 0) {
            showFengShuiMessage('Add furniture to your floor plan first. Feng shui analysis rearranges furniture — it won\'t modify walls, doors, or windows.');
            return;
        }
        
        showFengShuiPanel();
        const result = analyzeFengShui();
        console.log('[Feng Shui]', { totalWeight: result.weight, score: result.overallScore, issueBreakdown: result.issueBreakdown });
        displayFengShuiResults(result);
    }
    
    function showFengShuiPanel() {
        closeCheck();
        document.getElementById('feng-shui-panel')?.remove();
        
        const container = document.querySelector('.layout-canvas-container');
        if (!container) return;
        
        const panel = document.createElement('div');
        panel.id = 'feng-shui-panel';
        panel.className = 'feng-shui-panel';
        panel.innerHTML = `
            <div class="feng-shui-header">
                <div class="feng-shui-title">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M16.2 7.8l-2 6.3-6.4 2.1 2-6.3z"/></svg>
                    <span>Feng Shui</span>
                </div>
                <button type="button" class="feng-shui-close" id="feng-shui-close-btn" aria-label="Close">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                </button>
            </div>
            <div class="feng-shui-body"></div>
        `;
        
        container.appendChild(panel);
        
        document.getElementById('feng-shui-close-btn').addEventListener('click', () => {
            panel.remove();
        });
    }
    
    function displayFengShuiResults(result) {
        const panel = document.getElementById('feng-shui-panel');
        if (!panel) return;
        panel.classList.add('feng-shui-panel-wide');

        const body = panel.querySelector('.feng-shui-body');
        const scoreColor = result.overallScore >= 7 ? 'var(--color-status-success)' : result.overallScore >= 4 ? 'var(--color-status-warning)' : 'var(--color-status-error)';

        const currentItems = furniture.map(f => ({ id: f.id, typeId: f.typeId, name: f.name, width: f.width, height: f.height, x: f.x, y: f.y, rotation: f.rotation }));
        const currentThumb = renderLayoutThumbnail(currentItems, 280);

        const better = suggestLayout(), altItems = better?.items, altScore = better?.score;
        const altThumb = better && renderLayoutThumbnail(currentItems.map(f => altItems.find(i => i.id === f.id) || f), 280);
        const altScoreColor = altScore != null && altScore >= 7 ? 'var(--color-status-success)' : altScore != null && altScore >= 4 ? 'var(--color-status-warning)' : 'var(--color-status-error)';

        let html = `
            <div class="feng-shui-score">
                <div class="score-circle" style="border-color: ${scoreColor}">
                    <span class="score-number" style="color: ${scoreColor}">${result.overallScore}</span>
                    <span class="score-label">/ 10</span>
                </div>
                <p class="score-summary">${result.summary}</p>
            </div>
        `;

        if (altThumb && altScore != null) {
            html += `
                <div class="fs-layouts">
                    <div class="fs-layout-card">
                        <div class="fs-layout-label">Now</div>
                        <img class="fs-layout-img" src="${currentThumb}" alt="Current layout"/>
                        <div class="fs-layout-score" style="color:${scoreColor}">${result.overallScore}/10</div>
                    </div>
                    <div class="fs-layout-card fs-layout-alt">
                        <div class="fs-layout-label">Suggested</div>
                        <img class="fs-layout-img" src="${altThumb}" alt="Suggested layout"/>
                        <div class="fs-layout-score" style="color:${altScoreColor}">${altScore}/10</div>
                    </div>
                </div>
                <div class="fs-apply-wrap">
                    <button type="button" id="feng-shui-apply-btn" class="primary-btn fs-apply-btn">Apply suggested layout</button>
                </div>
            `;
        }

        if (result.suggestions && result.suggestions.length > 0) {
            html += `<div class="feng-shui-suggestions"><div class="fs-suggestions-title">Recommendations</div>`;
            result.suggestions.forEach((suggestion) => {
                const priorityColor = suggestion.priority === 'high' ? 'var(--color-status-error)' : suggestion.priority === 'medium' ? 'var(--color-status-warning)' : 'var(--color-status-success)';
                html += `
                    <div class="feng-shui-suggestion">
                        <div class="suggestion-header">
                            <span class="suggestion-priority" style="--priority: ${priorityColor}">${suggestion.priority}</span>
                            <span class="suggestion-name">${suggestion.furnitureName || 'Furniture'}</span>
                        </div>
                        <p class="suggestion-principle">${suggestion.principle}</p>
                        <p class="suggestion-desc">${suggestion.description}</p>
                    </div>
                `;
            });
            html += `</div>`;
        } else if (result.overallScore >= 8) {
            html += `<p class="feng-shui-no-suggestions">Your floor plan has good feng shui! No major changes suggested.</p>`;
        } else {
            html += `<p class="feng-shui-no-suggestions">${result.summary}</p>`;
        }

        body.innerHTML = html;

        // Only there with a suggested layout
        const applyBtn = body.querySelector('#feng-shui-apply-btn');
        if (applyBtn && altItems) {
            applyBtn.addEventListener('click', () => {
                addToHistory();
                for (const ai of altItems) {
                    const f = furniture.find(fi => fi.id === ai.id);
                    if (f) {
                        f.x = ai.x;
                        f.y = ai.y;
                        f.rotation = ai.rotation;
                    }
                }
                redrawFurniture();
                markChanged();
                showFengShuiMessage('Layout applied.');
                panel.remove();
            });
        }
    }
    
    
    const countEnclosedRooms = () => findEnclosedRoomFaces().length;

    function getRoomBounds() {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const w of walls) {
            minX = Math.min(minX, w.start.x, w.end.x);
            minY = Math.min(minY, w.start.y, w.end.y);
            maxX = Math.max(maxX, w.start.x, w.end.x);
            maxY = Math.max(maxY, w.start.y, w.end.y);
        }
        if (!isFinite(minX)) return null;
        return { minX, minY, maxX, maxY };
    }

    function rectOverlapsWall(rx, ry, rw, rh) {
        const halfThick = wallThickness / 2 + 2;
        for (const w of walls) {
            const dx = w.end.x - w.start.x;
            const dy = w.end.y - w.start.y;
            const len = Math.sqrt(dx * dx + dy * dy);
            if (len === 0) continue;
            const nx = -dy / len * halfThick;
            const ny = dx / len * halfThick;
            const corners = [
                { x: w.start.x + nx, y: w.start.y + ny },
                { x: w.end.x + nx, y: w.end.y + ny },
                { x: w.end.x - nx, y: w.end.y - ny },
                { x: w.start.x - nx, y: w.start.y - ny }
            ];
            const wx1 = Math.min(corners[0].x, corners[1].x, corners[2].x, corners[3].x);
            const wy1 = Math.min(corners[0].y, corners[1].y, corners[2].y, corners[3].y);
            const wx2 = Math.max(corners[0].x, corners[1].x, corners[2].x, corners[3].x);
            const wy2 = Math.max(corners[0].y, corners[1].y, corners[2].y, corners[3].y);
            if (rx < wx2 && rx + rw > wx1 && ry < wy2 && ry + rh > wy1) {
                return true;
            }
        }
        return false;
    }

    
    // Shared toast (src/toast.js), like every other message in the app.
    function showFengShuiMessage(msg) {
        showToast(msg, 'info');
    }
    
    /**
     * The account that had the editor has signed out, here or in another tab, or
     * another has signed in: leave nothing of theirs for the next person. What
     * they hadn't saved is kept as their draft, back when they sign in again.
     */
    function endSession() {
        if (!shownTo) return;
        const owner = shownTo;
        shownTo = null;
        // These windows show their plan
        document.querySelector('.rr-modal [data-action="close"]')?.click();
        materialsTurn++;
        closeMaterials?.();
        startersTurn++;
        closeStarters?.();
        stylesTurn++;
        closeStyles?.();
        closeCheck();
        const unsaved = hasUnsavedChanges && { state: getState(), name: document.getElementById('layout-name-display')?.textContent.trim() || '', saved: { ...plan } };
        openPlan(EMPTY_PLAN);
        clearTimeout(draftTimer);
        draftTimer = null;
        draftChecked = null; // the next account may have a draft of its own
        clipboard = null;
        closeRoomPanel();
        document.getElementById('feng-shui-panel')?.remove();
        window.__decoraitOnLayoutEditorShown?.({ name: '' });
        if (!layoutEditorScreen.classList.contains('hidden')) hide();
        if (!unsaved) return;
        planDrafts.save(owner, unsaved);
        showToast('Your unsaved floor plan is kept on this device. Sign in again to carry on.', 'info');
    }

    function getState() {
        settleWalls(); // what's saved is the plan with moved walls joined up
        return saveState();
    }
    
    /** Replace the plan with one from the account. Ask confirmReplace() first. */
    function loadState(state, saved) {
        openPlan(state, saved);
        showWhole();
        dropDraft();
    }

    /** A new, empty plan with one floor. @returns {Promise<boolean>} whether it was started */
    async function startNew() {
        const owner = shownTo;
        if (!await confirmReplace('Start a new layout without saving them?', 'Start new') || shownTo !== owner) return false;
        document.getElementById('feng-shui-panel')?.remove();
        closeRoomPanel();
        const { id, name } = plan;
        loadState(EMPTY_PLAN);
        startedNew = true;
        window.__decoraitOnLayoutEditorShown?.({ name: '' });
        showToast(id ? `New layout started. “${name}” is still in My layouts.` : 'New layout started.', 'info');
        return true;
    }

    /** Ready-made plans to start from (see starterPlansDialog.js). */
    let startersTurn = 0, closeStarters = null;
    async function showStarters() {
        const turn = ++startersTurn;
        closeStarters?.();
        try {
            const { openStarters } = await import('./starterPlansDialog.js');
            if (turn !== startersTurn) return;
            closeStarters = openStarters({
                library: furnitureLibrary, unit,
                open: async (state, name) => {
                    if (!await confirmReplace() || turn !== startersTurn) return false;
                    loadState(state);
                    window.__decoraitOnLayoutEditorShown?.({ name });
                    showToast('Change anything you like, then save it.', 'info');
                    return true;
                },
            });
        } catch (err) {
            console.error('The ready-made plans did not open:', err);
            showToast('The ready-made plans didn’t open. Please try again.', 'error');
        }
    }

    /** Before opening another plan: true if nothing would be lost, or the user says to go ahead. */
    async function confirmReplace(question = 'Open the other one without saving them?', goAhead = 'Open') {
        await draftChecked;
        if (!hasUnsavedChanges || !window.showConfirmDialog) return true;
        return window.showConfirmDialog(
            `You have unsaved changes in this plan. ${question}`,
            'Unsaved changes',
            goAhead,
            'Cancel'
        );
    }
    
    /** What to save, and which plan it is. Pass both back to markSaved(). */
    function getPlan() {
        return { state: saveState(), plan };
    }

    /**
     * `state` of `savedPlan` is now in the account as { id, name }. Another plan
     * may be open by now, and anything drawn since is still unsaved.
     */
    function markSaved(state, savedPlan, { id, name }) {
        const { rendersOf, id: was } = savedPlan;
        Object.assign(savedPlan, { id, name, rendersOf: id });
        // Saved over another plan, the one it was opened from still has its renders
        moveRenders(planKeyOf(draftOwner(), rendersOf), planKeyOf(draftOwner(), id), { copy: !!was });
        if (savedPlan !== plan) return;
        if (!sameState(state, saveState())) { markChanged(); return; }
        hasUnsavedChanges = false;
        showPlanStatus();
        dropDraft();
    }

    /** A plan was deleted from the account: if it's this one, saving makes a new one. */
    function forgetSaved(id) {
        if (plan.id === id) { Object.assign(plan, { id: null, rendersOf: newId('plan') }); showPlanStatus(); }
        removeRenders(planKeyOf(draftOwner(), id));
    }

    // Public API
    return {
        init,
        show,
        hide,
        getState,
        loadState,
        confirmReplace,
        startNew,
        showStarters,
        getPreviewDataURL,
        getPlan,
        isSaved: () => !!plan.id && !hasUnsavedChanges,
        markSaved,
        forgetSaved,
        endSession
    };
})();

// Initialize when the DOM is ready. This module is loaded on demand (see
// loadEditor in main.js), usually long after DOMContentLoaded has fired, so the
// already-loaded case must initialise immediately.
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => FloorPlanEditor.init());
} else {
    FloorPlanEditor.init();
}

export default FloorPlanEditor;
