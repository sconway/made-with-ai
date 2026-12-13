// Asks Claude where the doors and windows are in a spread of a room's frames (pixel boxes).
// plan.py places each box's edges in 3D with that frame's own points.
//   node openings.mjs <name> [every=4]   → frames/<name>/openings.json. Key from .env, never printed.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import Anthropic from '/Users/scottconway/Documents/github/made-with-ai/decorai/node_modules/@anthropic-ai/sdk/index.mjs';
import { imageSize } from '/Users/scottconway/Documents/github/made-with-ai/decorai/lib/imageSize.js';

const DIR = dirname(new URL(import.meta.url).pathname);
const env = readFileSync('/Users/scottconway/Documents/github/made-with-ai/decorai/.env', 'utf8');
const key = env.match(/^ANTHROPIC_API_KEY=(.*)$/m)?.[1]?.trim().replace(/^['"]|['"]$/g, '');
const client = new Anthropic({ apiKey: key, maxRetries: 1, timeout: 180_000 });
const MODEL = process.env.MODEL || 'claude-sonnet-5-5';
const [name, everyArg] = process.argv.slice(2);
const every = Number(everyArg) || 4;

const frameDir = join(DIR, 'out', 'frames', name);
const files = readdirSync(frameDir).filter((f) => f.endsWith('.jpg')).sort();
const picked = files.filter((_, i) => i % every === 0);
const size = imageSize(readFileSync(join(frameDir, picked[0])));

const BOX = { type: 'object', additionalProperties: false, required: ['left', 'top', 'right', 'bottom'], properties: { left: { type: 'integer' }, top: { type: 'integer' }, right: { type: 'integer' }, bottom: { type: 'integer' } } };
const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['frames'],
  properties: {
    frames: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['frame', 'items'],
        properties: {
          frame: { type: 'integer' },
          items: {
            type: 'array',
            items: {
              type: 'object', additionalProperties: false, required: ['type', 'box', 'what'],
              properties: {
                type: { type: 'string', enum: ['door', 'window', 'opening'] },
                what: { type: 'string' },
                box: BOX,
              },
            },
          },
        },
      },
    },
  },
};

const system = `You find the doors, windows and open doorways in the walls of one room, in frames from a video of someone walking round it. Each frame is ${size.width} x ${size.height} pixels.

For every frame, list each door, window and doorway in a wall that you can see, even partly:
- type: "door" for a doorway with or without a door in it (the opening runs down to the floor), "window" for a window (glass above a solid wall), "opening" for a wide open passage to another room with no door frame.
- what: a few words ("door to the hall", "window with trees outside").
- box: the opening itself in pixels of that frame, from its top left corner: left, top, right, bottom. Use the inside edge of the frame or casing, where the wall stops. If it runs off the edge of the picture, end the box at the picture's edge.
Not mirrors, art, cupboard doors, shelves or screens. A frame with none has no items.`;

const content = [];
picked.forEach((f, k) => {
  content.push({ type: 'text', text: `Frame ${files.indexOf(f)}:` });
  content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: readFileSync(join(frameDir, f)).toString('base64') } });
});
content.push({ type: 'text', text: 'List the doors, windows and doorways in each frame.' });

const t = Date.now();
const r = await client.messages.create({
  model: MODEL, max_tokens: 8000,
  output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
  system, messages: [{ role: 'user', content }],
});
const text = r.content.find((b) => b.type === 'text')?.text;
const out = JSON.parse(text || '{"frames":[]}');
out.size = size;
out.model = MODEL;
out.usage = r.usage;
out.seconds = (Date.now() - t) / 1000;
writeFileSync(join(frameDir, 'openings.json'), JSON.stringify(out, null, 2));
const cost = r.usage.input_tokens * 2e-6 + r.usage.output_tokens * 10e-6;
console.log(`${r.stop_reason} in ${out.seconds.toFixed(0)} s, about $${cost.toFixed(3)}`);
for (const f of out.frames) for (const it of f.items) console.log(`  frame ${f.frame}: ${it.type} (${it.what}) ${JSON.stringify(it.box)}`);
