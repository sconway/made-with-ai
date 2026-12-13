// One command per room: frames → MapAnything → Claude's door/window boxes → plan, plus
// Claude's sketch for comparison, then a line in out/results.md.
//
//   node room.mjs out/videos/bedroom.mov            (truth from out/truth/bedroom.json if there)
//   node room.mjs --all                             every video in out/videos
//
// Steps already done are reused (FORCE=1 to redo). Paid calls per room: MapAnything on
// Replicate (about 8 cents), Claude boxes (about 2 cents), Claude sketch (about 3 cents).
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync, appendFileSync, statSync } from 'node:fs';
import { join, dirname, basename, resolve } from 'node:path';

const DIR = dirname(new URL(import.meta.url).pathname);
const OUT = join(DIR, 'out');
const FORCE = process.env.FORCE === '1';
const node = process.execPath;
const run = (cmd, args, env = {}) => execFileSync(cmd, args, { cwd: DIR, stdio: 'inherit', env: { ...process.env, ...env } });

function room(video) {
  const name = basename(video).replace(/\.[^.]+$/, '');
  const truth = join(OUT, 'truth', `${name}.json`);
  const hasTruth = existsSync(truth);
  console.log(`\n=== ${name}${hasTruth ? '' : ' (no truth file: no score)'}`);
  const t0 = Date.now();

  if (FORCE || !existsSync(join(OUT, 'frames', name, 'frames.json'))) run(node, ['browser.mjs', 'pick', resolve(video)]);
  run(node, ['sheet.mjs', name]);
  const ma = join(OUT, 'runs', `${name}.map-anything`);
  if (FORCE || !existsSync(join(ma, 'data-00.json'))) run(node, ['reconstruct.mjs', name, 'map-anything']);
  if (FORCE || !existsSync(join(OUT, 'frames', name, 'openings.json'))) run(node, ['openings.mjs', name]);
  run(node, ['boxes.mjs', name]);
  run('python3', ['plan.py', ma, ...(hasTruth ? [truth] : [])]);
  const sk = join(OUT, 'runs', `${name}.claude-sketch`, 'plan.json');
  if (FORCE || !existsSync(sk)) run(node, ['sketch.mjs', name, ...(hasTruth ? [truth] : [])]);

  // One line for the results table.
  const frames = JSON.parse(readFileSync(join(OUT, 'frames', name, 'frames.json'), 'utf8'));
  const runInfo = existsSync(join(ma, 'run.json')) ? JSON.parse(readFileSync(join(ma, 'run.json'), 'utf8')) : {};
  const plan = JSON.parse(readFileSync(join(ma, 'plan.json'), 'utf8'));
  const score = existsSync(join(ma, 'score.json')) && hasTruth ? JSON.parse(readFileSync(join(ma, 'score.json'), 'utf8')) : null;
  const sketch = JSON.parse(readFileSync(sk, 'utf8'));
  const pct = (a) => (a ? a.map((e) => `${e > 0 ? '+' : ''}${e}`).join(' ') : '–');
  const opens = plan.openings.map((o) => `${o.type} ${o.length_ft}′`).join(', ') || 'none';
  const line = `| ${name} | ${frames.stats.chosen} / ${frames.stats.duration}s | ${plan.walls.length}${score ? ` of ${score.walls_found.split('truth ')[1].replace(')', '')}` : ''} | ${pct(score?.wall_error_pct)} | ${pct(score?.after_one_wall_typed_pct)} | ${score ? `${score.ceiling_error_pct}%` : `${plan.ceiling_ft}′`} | ${opens} | ${pct(sketch.score?.after_one_wall_typed_pct)} | ${runInfo.predict ? Math.round(runInfo.predict) + 's' : '–'} |`;
  const table = join(OUT, 'results.md');
  if (!existsSync(table)) {
    writeFileSync(table, '| Room | Frames / length | Walls | Wall error % as filmed | After one wall typed % | Ceiling | Openings found | Claude sketch, after one wall typed % | GPU time |\n|---|---|---|---|---|---|---|---|---|\n');
  }
  appendFileSync(table, line + '\n');
  console.log(`done in ${Math.round((Date.now() - t0) / 1000)} s · plan picture: ${join(ma, 'plan.png')}`);
}

const arg = process.argv[2];
if (arg === '--all') {
  const vids = readdirSync(join(OUT, 'videos')).filter((f) => /\.(mov|mp4|m4v|webm)$/i.test(f) && statSync(join(OUT, 'videos', f)).isFile());
  for (const v of vids) room(join(OUT, 'videos', v));
} else if (arg) {
  room(arg);
} else {
  console.log('usage: node room.mjs <video> | --all');
}
