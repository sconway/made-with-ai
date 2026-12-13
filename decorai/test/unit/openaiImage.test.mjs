import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openaiImageModel, paintOutlineQuality, readEditSize, DEFAULT_OPENAI_IMAGE_MODEL } from '../../lib/openaiImage.js';

test('the image model: the default, a gpt-image model from the environment, and nothing else', () => {
  const warned = [];
  const warn = (m) => warned.push(m);
  assert.equal(openaiImageModel({}, warn), DEFAULT_OPENAI_IMAGE_MODEL);
  assert.equal(openaiImageModel({ OPENAI_IMAGE_MODEL: ' gpt-image-2 ' }, warn), 'gpt-image-2');
  assert.equal(openaiImageModel({ OPENAI_IMAGE_MODEL: 'gpt-image-2.6-flare' }, warn), 'gpt-image-2.6-flare');
  assert.equal(warned.length, 0);
  assert.equal(openaiImageModel({ OPENAI_IMAGE_MODEL: 'dall-e-3' }, warn), DEFAULT_OPENAI_IMAGE_MODEL);
  assert.equal(warned.length, 1);
});

test('the quality for fitting edges: high unless set to one the model takes', () => {
  assert.equal(paintOutlineQuality({}), 'high');
  assert.equal(paintOutlineQuality({ PAINT_OUTLINE_QUALITY: 'max' }), 'max');
  assert.equal(paintOutlineQuality({ PAINT_OUTLINE_QUALITY: 'best' }), 'high');
  // gpt-image-2 has no max: asking for it would fail every fit.
  for (const m of ['gpt-image-2', 'gpt-image-2-2026-04-21']) {
    assert.equal(paintOutlineQuality({ OPENAI_IMAGE_MODEL: m, PAINT_OUTLINE_QUALITY: 'max' }), 'high');
    assert.equal(paintOutlineQuality({ OPENAI_IMAGE_MODEL: m, PAINT_OUTLINE_QUALITY: 'medium' }), 'medium');
  }
});

test('the server names the image model nowhere else', () => {
  const server = readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
  assert.doesNotMatch(server, /['"`](?:openai\/)?gpt-image-/);
});

test('an output size is checked before it costs anything', () => {
  for (const s of ['1536x1024', '1024x1024', '1408x1056', '864x1536', '2160x720']) assert.equal(readEditSize(s), s);
  for (const s of [undefined, '', 'auto']) assert.equal(readEditSize(s), 'auto');
  for (const s of ['3840x2160', '1500x1000', '2400x480', '512x512', '1536', 'x', '1536x1024; drop', {}, 7]) assert.equal(readEditSize(s), null, String(s));
});
