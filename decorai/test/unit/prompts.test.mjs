import test from 'node:test';
import assert from 'node:assert/strict';
import { designPrompts, freeRouteAwayFromProplabs, regionInstructionKind, mapPromptToProplabsRoom, stagingInput, nanoInput, roomRenderPrompt } from '../../src/prompts.js';
import { finishBrief, finishLabel } from '../../src/room3d/finishes.js';
import { FURNISH_EMPTY_ROOM_PROMPT, findStyle } from '../../src/styleCatalog.js';

test('an empty room with nothing picked is furnished, keeping its look unless a style is chosen', () => {
  const plain = designPrompts({ roomType: 'empty' });
  assert.ok(plain.positivePrompt.startsWith(FURNISH_EMPTY_ROOM_PROMPT));
  assert.match(plain.positivePrompt, /Preserve the existing style/);
  assert.match(plain.negativePrompt, /restyled/);
  const styled = designPrompts({ roomType: 'empty', style: 'industrial' });
  assert.match(styled.positivePrompt, /Style: industrial\./);
  assert.doesNotMatch(styled.negativePrompt, /restyled/);
});

test('picked items are named for the model, and the rest ruled out', () => {
  const p = designPrompts({ roomType: 'empty', items: new Set(['tv', 'rug']) });
  assert.match(p.positivePrompt, /add television, rug to the room/);
  assert.match(p.negativePrompt, /sofa/);
});

test('a furnished choice on a photo that looks empty is treated as empty, except keeping what is there', () => {
  assert.ok(designPrompts({ roomType: 'furnished', furnishedOption: 'add-new', photoEmpty: true }).positivePrompt.startsWith(FURNISH_EMPTY_ROOM_PROMPT));
  assert.match(designPrompts({ roomType: 'furnished', furnishedOption: 'keep-existing', photoEmpty: true }).positivePrompt, /rearrange the furniture/);
});

test('the prompt for an empty room names no room of its own', () => {
  assert.equal(mapPromptToProplabsRoom(designPrompts({ roomType: 'empty' }).positivePrompt), 'Living Room');
});

test('the staging model is used only when it loses nothing', () => {
  const styleObj = findStyle('scandinavian');
  assert.equal(freeRouteAwayFromProplabs({ styleObj, itemCount: 0, refinementText: '' }), null);
  assert.equal(freeRouteAwayFromProplabs({ styleObj, itemCount: 1, refinementText: '' }), 'items');
});

test('"keep this" and "remove this" are not the same ask', () => {
  assert.equal(regionInstructionKind('Remove this.'), 'erase');
  assert.equal(regionInstructionKind('keep this and remove everything else'), 'keep');
  assert.equal(regionInstructionKind('keep it green'), 'change');
});

test('each model gets only the fields it takes', () => {
  assert.deepEqual(Object.keys(stagingInput('proplabs-staging', { image: 'i', prompt: 'bedroom', negativePrompt: 'n' })), ['image', 'room', 'furniture_style']);
  assert.deepEqual(stagingInput('img2img', { image: 'i', prompt: 'x', random: () => 0.5 }), {
    image: 'i', prompt: 'x', cfg: 5, prompt_strength: 0.75, output_format: 'png', seed: 500000,
  });
  assert.equal(nanoInput(['i'], 'p').output_format, 'png');
  assert.match(roomRenderPrompt({}), /tasteful contemporary interior/);
  assert.match(roomRenderPrompt({}), /Whatever reaches the floor is a door or a doorway, never a window/);
});

test('finishes picked for a room are told to the model after the style; without any the prompt says nothing of them', () => {
  const finishes = finishBrief({ floor: 'walnut', wall: 'sage' });
  const prompt = roomRenderPrompt({ stylePrompt: 'light oak floors, white walls', finishes });
  assert.match(finishes, /dark walnut planks and the walls are painted sage/);
  assert.ok(prompt.indexOf(finishes) > prompt.indexOf('light oak floors'));
  assert.doesNotMatch(prompt, /wood-colored floor|blank walls/);
  assert.match(finishBrief({ wall: '#12ab9f' }), /exact color #12ab9f/);
  const none = roomRenderPrompt({ finishes: finishBrief(null) });
  assert.match(none, /wood-colored floor, blank walls/);
  assert.doesNotMatch(none, /finishes/);
});

test('a finish this version does not know, or a color that is not one, counts as none', () => {
  for (const finish of [{ floor: 'moon-dust', wall: 'plaid' }, { wall: '#12"><script>' }, { floor: 3, wall: {} }, null]) {
    assert.equal(finishBrief(finish), '');
    assert.equal(finishLabel(finish), '');
  }
  assert.equal(finishLabel({ floor: 'walnut', wall: 'sage' }), 'Walnut floor, sage walls');
  assert.equal(finishLabel({ wall: 'sage' }), 'Sage walls');
});
