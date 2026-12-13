/**
 * Lighting and time of day: the same room in another light (morning sun,
 * golden hour, the lamps on at night). One tap makes a version.
 *
 * Each preset is a whole-image edit of the version on screen, through the
 * same path as any typed change: the instruction models are also told to keep
 * the room (src/roomStructure.js withRoomKept), and the new version is checked
 * for moved walls and windows. What can go wrong is the model treating "evening"
 * as a restyle, adding lamps or changing the decor, so every instruction says
 * that only the light changes, and the evening and night ones say to light
 * the fixtures already there rather than add new ones.
 *
 * Pure: unit-tested in test/unit/lighting.test.mjs.
 */

/** What stays: said after every preset. */
export const LIGHT_ONLY = 'Change only the light. Keep every piece of furniture, decor, art, plant, rug, textile, '
    + 'color and material exactly as it is, in the same place; only the light, the shadows and the sky or view '
    + 'through the windows change.';

const NO_NEW_FIXTURES = 'Do not add any lamps or light fixtures: light only the ones already in the room.';

export const LIGHTING_PRESETS = [
    {
        key: 'morning',
        label: 'Morning sun',
        hint: 'Soft, cool, low sun',
        instruction: 'Relight this room for early morning: soft, slightly cool sunlight coming in low through the windows, '
            + 'with long, gentle shadows across the floor. The lamps are off.',
    },
    {
        key: 'daylight',
        label: 'Bright daylight',
        hint: 'Even, airy midday light',
        instruction: 'Relight this room for a bright, clear midday: plenty of even, natural daylight from the windows, '
            + 'the room airy and well lit, with soft, short shadows. The lamps are off.',
    },
    {
        key: 'golden',
        label: 'Golden hour',
        hint: 'Warm late-afternoon sun',
        instruction: 'Relight this room for golden hour in the late afternoon: warm, amber sunlight streaming in low '
            + 'through the windows, a soft glow on the walls and long, warm shadows.',
    },
    {
        key: 'evening',
        label: 'Evening, lamps on',
        hint: 'Dusk outside, warm lamplight',
        instruction: 'Relight this room for the evening: dusk outside the windows, and every lamp, pendant and sconce '
            + `already in the room switched on, casting warm pools of light. ${NO_NEW_FIXTURES}`,
    },
    {
        key: 'night',
        label: 'Night',
        hint: 'Dark outside, cozy and lamp-lit',
        instruction: 'Relight this room for night: dark outside, with a few distant lights faintly visible through '
            + 'the windows rather than black glass, and the room lit warmly and cozily by its own lamps and fixtures, '
            + `switched on. ${NO_NEW_FIXTURES}`,
    },
];

/** A preset by key, or null. */
export function lightingPreset(key) {
    return LIGHTING_PRESETS.find((p) => p.key === key) || null;
}

/**
 * The run for a preset: what the model is told, and how the version is named.
 * @returns {{ prompt: string, label: string, description: string }|null}
 */
export function lightingEdit(key, { premium = false } = {}) {
    const p = lightingPreset(key);
    if (!p) return null;
    return {
        prompt: `${p.instruction} ${LIGHT_ONLY}`,
        label: premium ? `Lighting: ${p.label} (premium)` : `Lighting: ${p.label}`,
        description: `${p.label} light.`,
    };
}
