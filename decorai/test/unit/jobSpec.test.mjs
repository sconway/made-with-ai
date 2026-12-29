import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  readJobRequest, replicateInput, PROPLABS_MODEL, NANO_BANANA_MODEL, SD35_MODEL, BRIA_ERASER_MODEL,
} from '../../lib/jobSpec.js';
import { UPSCALE_MODEL } from '../../lib/upscale.js';
import { designPrompts } from '../../src/prompts.js';
import { findStyle } from '../../src/styleCatalog.js';
import { KEEP_ROOM } from '../../src/roomStructure.js';

const photo = `photo:${'a'.repeat(64)}`;
const marked = `photo:${'b'.repeat(64)}`;
const spec = (body) => {
  const r = readJobRequest({ photo, ...body });
  assert.equal(r.ok, true, r.error);
  return r.spec;
};
const error = (body) => {
  const r = readJobRequest(body);
  assert.equal(r.ok, false);
  return r.error;
};
const empty = { kind: 'redesign', roomType: 'empty', photoEmpty: true };

test('a plain restyle in a style the staging model draws stays on it, with the web app\'s prompt', () => {
  const s = spec({ ...empty, styleId: 'scandinavian' });
  assert.equal(s.model, PROPLABS_MODEL);
  assert.equal(s.cost, 'free');
  const web = designPrompts({ roomType: 'empty', photoEmpty: true, style: findStyle('scandinavian').promptText });
  assert.equal(s.prompt, web.positivePrompt);
  const input = replicateInput(s, { photo: 'IMG' });
  assert.deepEqual(input, { image: 'IMG', room: 'Living Room', furniture_style: 'Scandinavian' });
});

test('anything the staging model would drop goes to the one that reads prompts', () => {
  for (const [extra, route] of [
    [{ items: ['sofa'] }, 'items'], [{ palette: { id: 'custom', colors: ['#123456'] } }, 'palette'],
    [{ styleId: 'japandi' }, 'style'], [{ refinement: 'more plants' }, 'refinement'],
    [{ roomType: 'furnished', furnishedOption: 'add-new', photoEmpty: false }, 'add-to-furnished'],
  ]) {
    const s = spec({ ...empty, ...extra });
    assert.equal(s.route, route);
    assert.equal(s.model, NANO_BANANA_MODEL);
    assert.ok(s.sentPrompt.includes(KEEP_ROOM), 'told to keep the room');
    assert.ok(!s.prompt.includes(KEEP_ROOM), 'what is stored is what was asked');
  }
});

test('premium runs on OpenAI for a premium token; the backup is free', () => {
  assert.deepEqual([spec({ ...empty, premium: true }).provider, spec({ ...empty, premium: true }).cost], ['openai', 'premium']);
  const b = spec({ ...empty, backup: true });
  assert.deepEqual([b.model, b.cost], [SD35_MODEL, 'free']);
  assert.equal(replicateInput(b, { photo: 'IMG' }).cfg, 5);
  assert.equal(spec({ ...empty, premium: 'yes' }).cost, 'free', 'only true is premium');
});

test('matching a photo needs the photo, and sends it second', () => {
  assert.match(error({ ...empty, photo, styleId: 'from-photo' }), /reference is required/);
  const s = spec({ ...empty, styleId: 'from-photo', reference: marked });
  assert.equal(s.images.reference.id, 'b'.repeat(64));
  assert.deepEqual(replicateInput(s, { photo: 'ROOM', reference: 'REF' }).image_input, ['ROOM', 'REF']);
});

test('an area edit sends the marked photo unless the thing is named', () => {
  const source = (body) => spec({ kind: 'region', mode: 'change', marked, ...body }).images.photo.id[0];
  assert.equal(source({ instruction: 'make it blue' }), 'b');
  assert.equal(source({ instruction: 'make it blue', target: 'the sofa' }), 'b');
  assert.equal(source({ instruction: 'remove this' }), 'b');
  assert.equal(source({ instruction: 'remove this', target: 'the sofa' }), 'a');
  assert.equal(source({ mode: 'keep', instruction: 'empty the room', target: 'the sofa' }), 'a');
  assert.match(error({ kind: 'region', mode: 'change', photo, instruction: 'make it blue' }), /marked is required/);
  const s = spec({ kind: 'region', mode: 'change', marked, instruction: 'remove this', target: 'the "sofa"\n<b>' });
  assert.ok(!/[<>\n]/.test(s.sentPrompt));
  assert.equal(s.format, 'png');
});

test('erase, upscale and room renders', () => {
  const e = spec({ kind: 'erase', mask: marked, premium: true });
  assert.deepEqual([e.model, e.cost], [BRIA_ERASER_MODEL, 'free']);
  assert.deepEqual(replicateInput(e, { photo: 'P', mask: 'M' }), { image: 'P', mask: 'M' });
  const u = spec({ kind: 'upscale' });
  assert.equal(u.cost, 'none');
  assert.equal(replicateInput(u, { photo: 'P' }).scale, 2);
  assert.equal(spec({ kind: 'room-render', premium: false }).cost, 'premium');
});

test('a room render keeps the floor and walls picked for it', () => {
  const finishes = 'the floor is dark walnut planks and the walls are painted sage (#a3b18f)';
  assert.ok(spec({ kind: 'room-render', finishes }).prompt.includes(`chosen finishes for this room: ${finishes}.`));
  assert.doesNotMatch(spec({ kind: 'room-render' }).prompt, /chosen finishes/);
});

test('feng shui applied is an instruction, whichever tier', () => {
  const report = { score: 6, suggestions: [{ title: 'Bed', instruction: 'Move the bed to the far wall', change: 'room', priority: 'high', why: 'w' }] };
  const s = spec({ kind: 'feng-shui', report });
  assert.equal(s.model, NANO_BANANA_MODEL);
  assert.match(s.sentPrompt, /Move the bed to the far wall/);
});

test('bad requests say what is wrong', () => {
  assert.match(error(null), /kind must be/);
  assert.match(error({ kind: 'constructor' }), /kind must be/);
  assert.match(error({ kind: 'edit', photo }), /instruction/);
  assert.match(error({ ...empty }), /photo is required/);
  assert.match(error({ ...empty, photo: 'https://evil.example/x.jpg' }), /photo must be/);
  assert.match(error({ ...empty, photo, items: ['bomb'] }), /items/);
  assert.match(error({ ...empty, photo, styleId: 'nope' }), /styleId/);
  assert.match(error({ kind: 'redesign', photo, roomType: 'furnished' }), /furnishedOption/);
  assert.match(error({ kind: 'lighting', photo, preset: 'disco' }), /preset/);
});

test('every model a job can run is one the server allows, and the web app uses', () => {
  const server = readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
  const allowed = server.slice(server.indexOf('const DEFAULT_REPLICATE_MODELS'), server.indexOf('const REPLICATE_ALLOWED_MODELS'));
  const web = readFileSync(new URL('../../src/main.js', import.meta.url), 'utf8');
  for (const model of [PROPLABS_MODEL, SD35_MODEL, NANO_BANANA_MODEL, BRIA_ERASER_MODEL]) {
    assert.ok(allowed.includes(`'${model}'`), model);
    assert.ok(web.includes(model), model);
  }
  assert.ok(allowed.includes('UPSCALE_MODEL') && web.includes(UPSCALE_MODEL));
});
