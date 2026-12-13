// The quick path: Claude sketches the room's plan straight from a spread of frames.
//   node sketch.mjs <name> [truth.json]  → runs/<name>.claude-sketch/plan.json (+ score). Key from .env, never printed.
import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import Anthropic from '/Users/scottconway/Documents/github/made-with-ai/decorai/node_modules/@anthropic-ai/sdk/index.mjs';
import { imageSize } from '/Users/scottconway/Documents/github/made-with-ai/decorai/lib/imageSize.js';

const DIR = dirname(new URL(import.meta.url).pathname);
const env = readFileSync('/Users/scottconway/Documents/github/made-with-ai/decorai/.env', 'utf8');
const key = env.match(/^ANTHROPIC_API_KEY=(.*)$/m)?.[1]?.trim().replace(/^['"]|['"]$/g, '');
const client = new Anthropic({ apiKey: key, maxRetries: 1, timeout: 300_000 });
const MODEL = process.env.MODEL || 'claude-sonnet-5-5';
const EFFORT = process.env.EFFORT || 'medium';
const [name, truthPath] = process.argv.slice(2);

const frameDir = join(DIR, 'out', 'frames', name);
const files = readdirSync(frameDir).filter((f) => f.endsWith('.jpg')).sort();
const every = Math.max(1, Math.round(files.length / 12));
const picked = files.filter((_, i) => i % every === 0);
const size = imageSize(readFileSync(join(frameDir, picked[0])));

const SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['ceiling_ft', 'walls', 'openings', 'reasoning'],
  properties: {
    reasoning: { type: 'string' },
    ceiling_ft: { type: 'number' },
    walls: {
      type: 'array',
      items: { type: 'object', additionalProperties: false, required: ['x1', 'y1', 'x2', 'y2'], properties: { x1: { type: 'number' }, y1: { type: 'number' }, x2: { type: 'number' }, y2: { type: 'number' } } },
    },
    openings: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['wall_index', 'center_ft', 'length_ft', 'type'],
        properties: { wall_index: { type: 'integer' }, center_ft: { type: 'number' }, length_ft: { type: 'number' }, type: { type: 'string', enum: ['door', 'window'] } },
      },
    },
  },
};

const system = `You draw the floor plan of one room from frames of a video of someone walking round it (${picked.length} frames, in order, ${size.width} x ${size.height} pixels).

Work out the room's shape and size, then give:
- reasoning: a few sentences on how you worked out the sizes (which things you measured against).
- ceiling_ft: the ceiling height.
- walls: the inside face of each wall, in feet, going round the room in order, as a closed loop (each wall starts where the last one ended). Origin (0,0) at the top left of the plan, x to the right, y down. Square corners unless a wall is clearly at an angle.
- openings: each door, doorway and window: the wall it is in (index into walls), its center's distance along that wall from the wall's start, its width, and door or window.

Sizes: there is no tape measure, so measure against things of known size: interior doors are usually 2.5-3 ft wide and 6.67 ft (80 in) tall, outlets sit about 1 ft up, light switches about 4 ft up, kitchen counters 3 ft high, window sills often about 3 ft up, ceilings usually 8-9 ft, and seats about 1.5 ft high. Use several and settle on the most consistent answer.`;

const content = [];
picked.forEach((f) => {
  content.push({ type: 'text', text: `Frame ${files.indexOf(f)}:` });
  content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: readFileSync(join(frameDir, f)).toString('base64') } });
});
content.push({ type: 'text', text: 'Draw this room’s floor plan.' });

const t = Date.now();
const r = await client.messages.create({
  model: MODEL, max_tokens: 16000,
  output_config: { effort: EFFORT, format: { type: 'json_schema', schema: SCHEMA } },
  system, messages: [{ role: 'user', content }],
});
const text = r.content.find((b) => b.type === 'text')?.text;
const plan = JSON.parse(text || '{}');
const seconds = (Date.now() - t) / 1000;
const cost = r.usage.input_tokens * 2e-6 + r.usage.output_tokens * 10e-6;
const out = join(DIR, 'out', 'runs', `${name}.claude-sketch`);
mkdirSync(out, { recursive: true });

const lengths = (plan.walls || []).map((w) => Math.hypot(w.x2 - w.x1, w.y2 - w.y1));
console.log(`${r.stop_reason} in ${seconds.toFixed(0)} s, about $${cost.toFixed(3)} (${MODEL}, effort ${EFFORT})`);
console.log(`ceiling ${plan.ceiling_ft} ft · walls (ft): ${lengths.map((l) => l.toFixed(2)).join(', ')}`);
for (const o of plan.openings || []) console.log(`  ${o.type} on wall ${o.wall_index}: ${o.length_ft} ft wide`);
console.log('reasoning:', plan.reasoning);

let score = null;
if (truthPath && existsSync(truthPath)) {
  const T = JSON.parse(readFileSync(truthPath, 'utf8'));
  const tw = T.walls_ft;
  const align = (vals) => {
    if (vals.length !== tw.length) return null;
    let best = null;
    for (const seq of [vals, [...vals].reverse()]) {
      for (let sh = 0; sh < seq.length; sh++) {
        const e = tw.map((tt, i) => (seq[(i + sh) % seq.length] - tt) / tt * 100);
        if (!best || e.reduce((a, b) => a + Math.abs(b), 0) < best.reduce((a, b) => a + Math.abs(b), 0)) best = e;
      }
    }
    return best;
  };
  const errs = align(lengths);
  const fixed = lengths.length ? align(lengths.map((l) => l * Math.max(...tw) / Math.max(...lengths))) : null;
  const factor = lengths.length ? Math.max(...tw) / Math.max(...lengths) : 1;
  score = {
    walls_found: `${lengths.length} (truth ${tw.length})`,
    wall_error_pct: errs && errs.map((e) => +e.toFixed(1)),
    within_5pct: errs ? errs.filter((e) => Math.abs(e) <= 5).length : 0,
    after_one_wall_typed_pct: fixed && fixed.map((e) => +e.toFixed(1)),
    ceiling_error_pct: +((plan.ceiling_ft - T.ceiling_ft) / T.ceiling_ft * 100).toFixed(1),
    openings: Object.fromEntries(['door', 'window'].map((k) => [k, `${(plan.openings || []).filter((o) => o.type === k).length} found / ${T.openings.filter((o) => o.type === k).length}`])),
    openings_after_one_wall_typed_ft: (plan.openings || []).map((o) => ({ type: o.type, width: +(o.length_ft * factor).toFixed(2) })),
  };
  console.log('score:', JSON.stringify(score));
}
writeFileSync(join(out, 'plan.json'), JSON.stringify({ ...plan, model: MODEL, effort: EFFORT, seconds, usage: r.usage, score }, null, 2));
