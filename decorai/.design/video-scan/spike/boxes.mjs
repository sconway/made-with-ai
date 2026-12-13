// Draws Claude's door/window boxes on their frames: node boxes.mjs <name> → frames/<name>/boxes.png
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { chromium } from '/Users/scottconway/Documents/github/made-with-ai/decorai/node_modules/playwright/index.mjs';
const DIR = join(dirname(new URL(import.meta.url).pathname), 'out', 'frames', process.argv[2]);
const O = JSON.parse(readFileSync(join(DIR, 'openings.json'), 'utf8'));
const { width: W, height: H } = O.size;
const cards = O.frames.filter((f) => f.items.length).map((f) => {
  const boxes = f.items.map((it) => `<div class="b ${it.type}" style="left:${it.box.left / W * 100}%;top:${it.box.top / H * 100}%;width:${(it.box.right - it.box.left) / W * 100}%;height:${(it.box.bottom - it.box.top) / H * 100}%"><i>${it.type}</i></div>`).join('');
  return `<div class="c"><img src="file://${join(DIR, String(f.frame).padStart(2, '0') + '.jpg')}">${boxes}<b>${f.frame}</b></div>`;
}).join('');
writeFileSync(join(DIR, 'boxes.html'), `<!doctype html><style>body{margin:0;display:grid;grid-template-columns:repeat(4,1fr);gap:3px;background:#111;font:12px system-ui;color:#fff}.c{position:relative}img{width:100%;display:block}.b{position:absolute;border:3px solid #2f7bff;box-sizing:border-box}.b.window{border-color:#21c45d}i{background:#000a;font-style:normal;padding:0 3px}b{position:absolute;right:3px;top:3px;background:#000a;padding:0 4px}</style>${cards}`);
const br = await chromium.launch({ channel: 'chrome' });
const p = await br.newPage({ viewport: { width: 1600, height: 300 } });
await p.goto(`file://${join(DIR, 'boxes.html')}`);
await p.waitForTimeout(300);
await p.screenshot({ path: join(DIR, 'boxes.png'), fullPage: true });
await br.close();
