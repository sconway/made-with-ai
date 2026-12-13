// Runs the browser half of the test in Chrome (Playwright):
//   node browser.mjs synth                 render a made-up room, film a walk round it → videos/synth-room.webm
//   node browser.mjs pick <video file>     pick frames → frames/<name>/NN.jpg + frames.json
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, extname, basename, dirname } from 'node:path';
import { chromium } from '/Users/scottconway/Documents/github/made-with-ai/decorai/node_modules/playwright/index.mjs';

const DIR = dirname(new URL(import.meta.url).pathname);
const THREE = '/Users/scottconway/Documents/github/made-with-ai/decorai/node_modules/three';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.webm': 'video/webm', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.m4v': 'video/mp4' };
let videoPath = null;

const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'POST' && url.pathname === '/save') {
    const out = join(DIR, 'out', url.searchParams.get('name').replace(/\.\./g, ''));
    mkdirSync(dirname(out), { recursive: true });
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => { writeFileSync(out, Buffer.concat(chunks)); res.end('ok'); });
    return;
  }
  let file;
  if (url.pathname === '/video') file = videoPath;
  else if (url.pathname.startsWith('/three/')) file = join(THREE, url.pathname.slice(7));
  else file = join(DIR, url.pathname.slice(1));
  if (!file || !existsSync(file)) { res.statusCode = 404; return res.end(); }
  res.setHeader('Content-Type', TYPES[extname(file).toLowerCase()] || 'application/octet-stream');
  const buf = readFileSync(file);
  // Range support so the video element can seek.
  const range = req.headers.range?.match(/bytes=(\d+)-(\d*)/);
  if (range) {
    const start = +range[1], end = range[2] ? +range[2] : buf.length - 1;
    res.statusCode = 206;
    res.setHeader('Content-Range', `bytes ${start}-${end}/${buf.length}`);
    res.setHeader('Accept-Ranges', 'bytes');
    return res.end(buf.subarray(start, end + 1));
  }
  res.setHeader('Accept-Ranges', 'bytes');
  res.end(buf);
});
await new Promise((r) => server.listen(5288, r));

const [mode, arg] = process.argv.slice(2);
const browser = await chromium.launch({ channel: 'chrome', args: ['--autoplay-policy=no-user-gesture-required', '--enable-gpu', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('console', (m) => console.log('[page]', m.text()));
page.on('pageerror', (e) => console.log('[page error]', e.message));

if (mode === 'synth') {
  await page.goto('http://localhost:5288/synth.html');
  await page.waitForFunction(() => window.__done === true, null, { timeout: 180_000 });
  console.log(await page.evaluate(() => window.__info));
} else if (mode === 'pick') {
  videoPath = arg;
  const name = basename(arg).replace(/\.[^.]+$/, '');
  await page.goto(`http://localhost:5288/pick.html?name=${encodeURIComponent(name)}`);
  await page.waitForFunction(() => window.__done === true, null, { timeout: 600_000 });
  console.log(JSON.stringify(await page.evaluate(() => window.__info), null, 2));
}
await browser.close();
server.close();
