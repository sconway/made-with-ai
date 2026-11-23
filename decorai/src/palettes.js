/**
 * Colors for a design (COMPETITIVE_PLAN.md, Phase 2 item 12: "a color
 * palette picker"). Under Style on the configure screen: "From the style"
 * (the default: nothing added), a preset, or up to three colors of your own.
 *
 * A palette is for the furniture, fabrics and decor. Every room prompt already
 * tells the model to keep the walls, floor and ceiling as they are, and the
 * palette sentence says so again, so picking navy doesn't paint the walls.
 *
 * Image models follow color names far better than hex codes, so a picked
 * color is sent as its nearest name with the code after it:
 * "sage green (#9caf88)".
 *
 * Plain data, unit-tested in test/unit/palettes.test.mjs; main.js uses it.
 */

/** Most colors a person can pick under "Your colors". */
export const MAX_CUSTOM_COLORS = 3;

/** What new custom colors start as, in turn: sage green, navy blue, terracotta. */
export const DEFAULT_CUSTOM_COLORS = ['#9caf88', '#1f2f4d', '#c2643f'];

/** The color a newly added custom color starts as: the first default not already picked. */
export function nextCustomColor(picked = []) {
    const have = new Set((Array.isArray(picked) ? picked : []).map(normaliseHex));
    return DEFAULT_CUSTOM_COLORS.find((hex) => !have.has(hex)) || DEFAULT_CUSTOM_COLORS[0];
}

/** The id of the default: no palette, the style's own colors. */
export const STYLE_PALETTE_ID = 'style';
/** The id of "Your colors". */
export const CUSTOM_PALETTE_ID = 'custom';

export const PRESET_PALETTES = [
    { id: 'warm-neutrals', name: 'Warm neutrals', colors: [['ivory', '#f4efe6'], ['oatmeal', '#d9cdb8'], ['camel', '#b98e5e'], ['chocolate brown', '#4e3629']] },
    { id: 'sage-cream', name: 'Sage & cream', colors: [['sage green', '#9caf88'], ['cream', '#f1e9d8'], ['natural oak', '#c49a6c'], ['charcoal', '#3b3b3b']] },
    { id: 'navy-brass', name: 'Navy & brass', colors: [['navy blue', '#1f2f4d'], ['warm white', '#f7f7f5'], ['brass', '#b5945a'], ['walnut', '#5c4033']] },
    { id: 'terracotta-sand', name: 'Terracotta & sand', colors: [['terracotta', '#c2643f'], ['sand', '#d9c3a0'], ['olive green', '#737a4b'], ['off-white', '#f3eee5']] },
    { id: 'black-white', name: 'Black & white', colors: [['black', '#1a1a1a'], ['white', '#fafafa'], ['mid grey', '#8c8c8c'], ['natural oak', '#c49a6c']] },
    { id: 'blush-grey', name: 'Blush & grey', colors: [['blush pink', '#e8c4c0'], ['dove grey', '#b9b7b3'], ['soft white', '#f8f6f3'], ['brushed gold', '#c9a86a']] },
    { id: 'coastal-blues', name: 'Coastal blues', colors: [['sky blue', '#a9c8dd'], ['denim blue', '#4f6d8c'], ['sand', '#e3d5b8'], ['white', '#fafaf7']] },
    { id: 'forest-leather', name: 'Forest & leather', colors: [['forest green', '#2f4a3a'], ['cognac leather', '#9a5b34'], ['cream', '#efe6d2'], ['black', '#222222']] },
    { id: 'jewel-tones', name: 'Jewel tones', colors: [['emerald green', '#1e6b52'], ['sapphire blue', '#26467a'], ['amethyst purple', '#6a4c7d'], ['gold', '#c9a24b']] },
    { id: 'earthy', name: 'Earthy', colors: [['rust', '#a4502e'], ['mustard yellow', '#d1a23c'], ['olive green', '#6f7442'], ['cream', '#efe7d6']] },
    { id: 'greige', name: 'Soft greige', colors: [['greige', '#c2b8a9'], ['taupe', '#8e8173'], ['stone', '#dad4ca'], ['charcoal', '#3e3a36']] },
    { id: 'playful', name: 'Bright & playful', colors: [['coral', '#f07f6a'], ['teal', '#2a9d8f'], ['sunshine yellow', '#f4c542'], ['white', '#fbfbf8']] },
].map((p) => ({ ...p, colors: p.colors.map(([name, hex]) => ({ name, hex })) }));

export const findPreset = (id) => PRESET_PALETTES.find((p) => p.id === id) || null;

/**
 * Names a picked color can be given: interior color words a model knows.
 * The nearest one (in a perceptual space) names the color in the prompt.
 */
const NAMED_COLORS = [
    ['white', '#fafafa'], ['warm white', '#f6f1e7'], ['ivory', '#f4efe6'], ['cream', '#efe6d2'],
    ['beige', '#d9c7a7'], ['sand', '#d9c3a0'], ['oatmeal', '#d9cdb8'], ['greige', '#c2b8a9'],
    ['taupe', '#8e8173'], ['stone', '#dad4ca'], ['light grey', '#cfcfcf'], ['mid grey', '#8c8c8c'],
    ['charcoal', '#3b3b3b'], ['black', '#1a1a1a'],
    ['camel', '#b98e5e'], ['tan', '#c19a6b'], ['natural oak', '#c49a6c'], ['walnut', '#5c4033'],
    ['chocolate brown', '#4e3629'], ['cognac', '#9a5b34'], ['rust', '#a4502e'], ['terracotta', '#c2643f'],
    ['burnt orange', '#c0662b'], ['orange', '#e8812f'], ['peach', '#f2b89a'], ['coral', '#f07f6a'],
    ['blush pink', '#e8c4c0'], ['dusty rose', '#c48a8a'], ['pink', '#ee8fb0'], ['raspberry', '#b0305c'],
    ['red', '#c0392b'], ['burgundy', '#7a2333'], ['plum', '#6b3552'],
    ['lavender', '#b9a9d6'], ['lilac', '#c8b6db'], ['amethyst purple', '#6a4c7d'], ['purple', '#7d3c98'],
    ['mustard yellow', '#d1a23c'], ['sunshine yellow', '#f4c542'], ['butter yellow', '#f3e1a0'], ['gold', '#c9a24b'],
    ['brass', '#b5945a'],
    ['olive green', '#737a4b'], ['sage green', '#9caf88'], ['mint green', '#bfe3cf'], ['moss green', '#6b7a3a'],
    ['emerald green', '#1e6b52'], ['forest green', '#2f4a3a'], ['bright green', '#3cb44b'],
    ['teal', '#2a9d8f'], ['duck egg blue', '#b4d3d0'], ['turquoise', '#3cc0c5'],
    ['sky blue', '#a9c8dd'], ['powder blue', '#c3d6e6'], ['denim blue', '#4f6d8c'], ['cobalt blue', '#2f5ea8'],
    ['royal blue', '#2b4fb5'], ['sapphire blue', '#26467a'], ['navy blue', '#1f2f4d'],
].map(([name, hex]) => ({ name, hex, lab: hexToLab(hex) }));

/** "#abc", "ABCDEF", "#aabbcc" → "#aabbcc", or null if it isn't a color. */
export function normaliseHex(value) {
    const m = String(value || '').trim().match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (!m) return null;
    const h = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
    return `#${h.toLowerCase()}`;
}

function hexToLab(hex) {
    const n = parseInt(hex.slice(1), 16);
    const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    const [r, g, b] = [lin((n >> 16) & 255), lin((n >> 8) & 255), lin(n & 255)];
    const x = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047;
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
    const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
    return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

/** The nearest interior color word for a hex color, e.g. "#9cb08a" → "sage green". */
export function nameForHex(value) {
    const hex = normaliseHex(value);
    if (!hex) return null;
    const [l, a, b] = hexToLab(hex);
    let best = null;
    let bestD = Infinity;
    for (const c of NAMED_COLORS) {
        const d = (l - c.lab[0]) ** 2 + (a - c.lab[1]) ** 2 + (b - c.lab[2]) ** 2;
        if (d < bestD) { bestD = d; best = c; }
    }
    return best.name;
}

/**
 * The palette a choice stands for, or null for "From the style".
 * @param {string} id STYLE_PALETTE_ID, CUSTOM_PALETTE_ID or a preset id
 * @param {string[]} [customHexes] the colors picked under "Your colors"
 * @returns {{ id: string, name: string, colors: Array<{ name: string, hex: string }> }|null}
 */
export function resolvePalette(id, customHexes = []) {
    if (id === CUSTOM_PALETTE_ID) {
        const colors = (Array.isArray(customHexes) ? customHexes : [])
            .map(normaliseHex)
            .filter(Boolean)
            .filter((hex, i, all) => all.indexOf(hex) === i)
            .slice(0, MAX_CUSTOM_COLORS)
            .map((hex) => ({ name: nameForHex(hex), hex }));
        return colors.length ? { id: CUSTOM_PALETTE_ID, name: 'Your colors', colors } : null;
    }
    return findPreset(id);
}

/** "a, b and c" */
function list(words) {
    return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

/**
 * The sentence added to the prompt for a palette, or '' for none. Presets
 * send names only (they're chosen to be nameable); picked colors carry their
 * code too, since the name is only the nearest one.
 */
export function paletteClause(palette) {
    if (!palette?.colors?.length) return '';
    const custom = palette.id === CUSTOM_PALETTE_ID;
    const words = palette.colors.map((c) => (custom ? `${c.name} (${c.hex})` : c.name));
    return ` Color palette for the furniture, fabrics and decor: ${list(words)}.`
        + ' Keep the walls, floor and ceiling their current colors.';
}

/** Whether a prompt carries a palette (so the run needs a model that reads prompts). */
export const hasPaletteClause = (prompt) => typeof prompt === 'string' && prompt.includes(' Color palette for the furniture');

/** Short text for the collapsed Colors row and the library: "Sage & cream", "sage green, navy blue". */
export function paletteSummary(palette) {
    if (!palette?.colors?.length) return 'From the style';
    return palette.id === CUSTOM_PALETTE_ID ? palette.colors.map((c) => c.name).join(', ') : palette.name;
}
