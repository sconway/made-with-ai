import test from 'node:test';
import assert from 'node:assert/strict';
import { PLAN_READER_SCHEMA, detailsFromPixels, parsePlanImage, readPlan } from '../../lib/planReader.js';
import { FURNITURE_TYPE_IDS } from '../../src/planImport/furniture.js';
import { makePng } from '../e2e/png.mjs';

const png = (w, h) => `data:image/png;base64,${makePng(w, h, () => [255, 255, 255]).toString('base64')}`;
const RAW = {
  dimensions: [{ text: "24'", feet: 24, x1: 100, y1: 50, x2: 700, y2: 50 }, { text: '?', feet: 0, x1: 0, y1: 0, x2: 10, y2: 0 }],
  rooms: [{ name: '  Living \n Room ', x: 400, y: 300, across_feet: 0, down_feet: 0 }, { name: '', x: 1, y: 1, across_feet: 0, down_feet: 0 }, { name: 'Off it', x: 4000, y: 1, across_feet: 0, down_feet: 0 }],
  furniture: [{ type: 'sofa', left: 80, top: 60, right: 240, bottom: 120 }, { type: 'spaceship', left: 0, top: 0, right: 9, bottom: 9 }, { type: 'desk', left: 50, top: 10, right: 20, bottom: 40 }],
};
const answering = (response) => { const asked = []; return { asked, beta: { messages: { create: async (r) => { asked.push(r); return { usage: {}, ...response }; } } } }; };

test('positions come back as shares of the picture, without what makes no sense', () => {
  assert.deepEqual(detailsFromPixels(RAW, 800, 600), {
    dimensions: [{ feet: 24, x1: 0.125, y1: 50 / 600, x2: 0.875, y2: 50 / 600 }],
    rooms: [{ name: 'Living Room', x: 0.5, y: 0.5, across: 0, down: 0 }],
    furniture: [{ type: 'sofa', left: 0.1, top: 0.1, right: 0.3, bottom: 0.2 }],
  });
  assert.deepEqual(detailsFromPixels(null, 800, 600), { dimensions: [], rooms: [], furniture: [] });
});

test('only a picture the model sees at full size is read', () => {
  assert.equal(parsePlanImage({ image: png(80, 60) }).width, 80);
  for (const image of [undefined, 'hello', 'data:image/gif;base64,AAAA', 'data:image/png;base64,AAAA', png(3000, 30)]) assert.throws(() => parsePlanImage({ image }), (e) => e.status === 400);
});

test('the model is told the picture’s size, and an answer it didn’t finish isn’t used', async () => {
  const client = answering({ stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify(RAW) }] });
  const { details } = await readPlan({ image: png(800, 600) }, client);
  assert.equal(details.furniture.length, 1);
  assert.match(client.asked[0].system, /800 by 600 pixels/);
  for (const stop_reason of ['refusal', 'max_tokens', 'schema_enforcement_failed']) {
    await assert.rejects(readPlan({ image: png(80, 60) }, answering({ stop_reason, content: [{ type: 'text', text: '{}' }] })), (e) => e.status === 502);
  }
});

test('every type it can answer with is one the editor can place', () => {
  assert.deepEqual([...PLAN_READER_SCHEMA.properties.furniture.items.properties.type.enum].sort(), [...FURNITURE_TYPE_IDS].sort());
});
