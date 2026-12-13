// Lighting presets (src/lighting.js): each says only the light changes, and
// the lamp-lit ones don't invite new fixtures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LIGHTING_PRESETS, LIGHT_ONLY, lightingPreset, lightingEdit } from '../../src/lighting.js';
import { withRoomKept, KEEP_ROOM } from '../../src/roomStructure.js';

test('five presets, each with a unique key, a short label and a hint', () => {
  assert.deepEqual(LIGHTING_PRESETS.map((p) => p.key), ['morning', 'daylight', 'golden', 'evening', 'night']);
  for (const p of LIGHTING_PRESETS) {
    assert.ok(p.label.length <= 18, p.label);
    assert.ok(p.hint && p.instruction.startsWith('Relight this room'));
  }
  assert.equal(lightingPreset('golden').label, 'Golden hour');
  assert.equal(lightingPreset('disco'), null);
});

test('every run says only the light changes; lamp-lit ones light what is there', () => {
  for (const p of LIGHTING_PRESETS) {
    const run = lightingEdit(p.key);
    assert.ok(run.prompt.endsWith(LIGHT_ONLY));
    assert.equal(run.label, `Lighting: ${p.label}`);
  }
  assert.match(lightingEdit('evening').prompt, /Do not add any lamps/);
  assert.match(lightingEdit('night').prompt, /rather than black glass/);
  assert.doesNotMatch(lightingEdit('daylight').prompt, /Do not add any lamps/);
  assert.equal(lightingEdit('night', { premium: true }).label, 'Lighting: Night (premium)');
  assert.equal(lightingEdit('nope'), null);
});

test('the keep-the-room wording still follows, and lets the view through the windows change', () => {
  const sent = withRoomKept(lightingEdit('night').prompt);
  assert.ok(sent.includes(KEEP_ROOM));
  // KEEP_ROOM keeps "the same view through the windows" unless the instruction asks otherwise; this one does.
  assert.match(KEEP_ROOM, /unless the instruction above asks to change part of it/);
  assert.match(sent, /through the windows change/);
});
