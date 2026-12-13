// Contact sheet of picked frames: node sheet.mjs <name>  → frames/<name>/sheet.png
import { readdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { chromium } from '/Users/scottconway/Documents/github/made-with-ai/decorai/node_modules/playwright/index.mjs';
const DIR = join(dirname(new URL(import.meta.url).pathname), 'out', 'frames', process.argv[2]);
const files = readdirSync(DIR).filter((f) => f.endsWith('.jpg')).sort();
const html = `<!doctype html><style>body{margin:0;display:grid;grid-template-columns:repeat(8,1fr);gap:2px;background:#111;font:11px system-ui;color:#fff}div{position:relative}img{width:100%;display:block}b{position:absolute;left:2px;top:2px;background:#000a;padding:0 3px}</style>${files.map((f) => `<div><img src="file://${join(DIR, f)}"><b>${f.replace('.jpg', '')}</b></div>`).join('')}`;
writeFileSync(join(DIR, 'sheet.html'), html);
const b = await chromium.launch({ channel: 'chrome' });
const p = await b.newPage({ viewport: { width: 1600, height: 400 } });
await p.goto(`file://${join(DIR, 'sheet.html')}`);
await p.waitForTimeout(400);
await p.screenshot({ path: join(DIR, 'sheet.png'), fullPage: true });
await b.close();
