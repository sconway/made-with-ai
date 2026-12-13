// Sends a room's picked frames to a hosted 3D model on Replicate and saves what comes back.
//   node reconstruct.mjs <name> [model]   model: map-anything (default) | vggt
// Output: runs/<name>.<model>/ (point_cloud.glb, data-NN.json, run.json). Key from .env, never printed.
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';

const DIR = dirname(new URL(import.meta.url).pathname);
const env = readFileSync('/Users/scottconway/Documents/github/made-with-ai/decorai/.env', 'utf8');
const key = env.match(/^REPLICATE_API_KEY=(.*)$/m)?.[1]?.trim().replace(/^['"]|['"]$/g, '');
const MODELS = { 'map-anything': 'vufinder/map-anything', vggt: 'vufinder/vggt-1b-point' };
const [name, which = 'map-anything'] = process.argv.slice(2);
const model = MODELS[which];
const auth = { Authorization: `Bearer ${key}` };

const frameDir = join(DIR, 'out', 'frames', name);
const files = readdirSync(frameDir).filter((f) => f.endsWith('.jpg')).sort();
const out = join(DIR, 'out', 'runs', `${name}.${which}`);
mkdirSync(out, { recursive: true });

// Frames go inline as data URLs (~45 KB each); the model can't tell the type of Files API links.
const urls = files.map((f) => ({ url: `data:image/jpeg;base64,${readFileSync(join(frameDir, f)).toString('base64')}` }));
const input = { inputs: urls.map((u) => u.url), return_pcd: true, to_base64: true };
if (which === 'map-anything') input.return_mesh = false;
const t0 = Date.now();
// Community models start by version id.
const version = (await (await fetch(`https://api.replicate.com/v1/models/${model}`, { headers: auth })).json()).latest_version.id;
let p = await (await fetch('https://api.replicate.com/v1/predictions', {
  method: 'POST', headers: { ...auth, 'Content-Type': 'application/json', Prefer: 'wait=60' }, body: JSON.stringify({ version, input }),
})).json();
if (!p.urls) { console.log('could not start:', JSON.stringify(p).slice(0, 500)); }
while (p.urls && p.status && !['succeeded', 'failed', 'canceled'].includes(p.status)) {
  await new Promise((r) => setTimeout(r, 3000));
  p = await (await fetch(p.urls.get, { headers: auth })).json();
}
const seconds = (Date.now() - t0) / 1000;
console.log(`status ${p.status} in ${seconds.toFixed(0)} s; predict ${p.metrics?.predict_time?.toFixed(1)} s${p.error ? ' — ' + p.error : ''}`);

if (p.status === 'succeeded') {
  const o = p.output;
  if (o.point_cloud) writeFileSync(join(out, 'point_cloud.glb'), Buffer.from(await (await fetch(o.point_cloud, { headers: auth })).arrayBuffer()));
  for (let i = 0; i < (o.data || []).length; i++) {
    writeFileSync(join(out, `data-${String(i).padStart(2, '0')}.json`), Buffer.from(await (await fetch(o.data[i], { headers: auth })).arrayBuffer()));
  }
}
writeFileSync(join(out, 'run.json'), JSON.stringify({ model, status: p.status, error: p.error, seconds, predict: p.metrics?.predict_time, frames: files.length, id: p.id }, null, 2));
console.log('saved to', out);
