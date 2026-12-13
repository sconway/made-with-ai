// Picks the sharp, distinct frames of a room walkthrough video, in the browser.
// Meant to move to src/videoScan/frames.js: no DOM beyond a <video> and canvases.
//
// Every `step` seconds: draw a small grey copy, score sharpness (variance of the
// Laplacian) and how different it is from the last kept frame. In each window
// keep the sharpest frame that moved on from the last one; then thin to `max`
// evenly over the walk, and draw the kept ones at `size` px as JPEGs.

const SMALL = 160;

function grey(ctx, w, h) {
  const d = ctx.getImageData(0, 0, w, h).data;
  const g = new Float32Array(w * h);
  for (let i = 0; i < g.length; i++) g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  return g;
}

/** Variance of the Laplacian: higher is sharper. */
export function sharpness(g, w, h) {
  let sum = 0, sum2 = 0, n = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const l = g[i - 1] + g[i + 1] + g[i - w] + g[i + w] - 4 * g[i];
      sum += l; sum2 += l * l; n++;
    }
  }
  const m = sum / n;
  return sum2 / n - m * m;
}

/** Mean absolute difference, 0–255. */
export function difference(a, b) {
  if (!a || !b) return 255;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length;
}

function seek(video, t) {
  return new Promise((resolve) => {
    const done = () => { video.removeEventListener('seeked', done); resolve(); };
    video.addEventListener('seeked', done);
    video.currentTime = t;
  });
}

async function knownDuration(video) {
  if (Number.isFinite(video.duration)) return video.duration;
  // Browser-recorded webm has no duration until we seek far past the end.
  await seek(video, 1e9);
  const d = video.duration;
  await seek(video, 0);
  return d;
}

/**
 * @param {HTMLVideoElement} video  loaded (readyState >= 1)
 * @returns {Promise<{ frames: Array<{ t: number, sharp: number, blob: Blob }>, stats: object }>}
 */
export async function pickFrames(video, { step = 0.25, window = 1.0, max = 40, size = 1024, minMove = 6, quality = 0.88 } = {}) {
  const duration = await knownDuration(video);
  const vw = video.videoWidth, vh = video.videoHeight;
  const sw = vw >= vh ? SMALL : Math.round(SMALL * vw / vh);
  const sh = vw >= vh ? Math.round(SMALL * vh / vw) : SMALL;
  const small = Object.assign(document.createElement('canvas'), { width: sw, height: sh });
  const sctx = small.getContext('2d', { willReadFrequently: true });

  const samples = [];
  for (let t = 0; t < duration - 0.05; t += step) {
    await seek(video, t);
    sctx.drawImage(video, 0, 0, sw, sh);
    const g = grey(sctx, sw, sh);
    samples.push({ t, g, sharp: sharpness(g, sw, sh) });
  }
  // Blur is relative to the moments around it (a plain wall is never as 'sharp' as a
  // bookshelf): blurry when well below the sharpest sample within 1.5 s.
  for (const s of samples) {
    const near = samples.filter((o) => Math.abs(o.t - s.t) <= 1.5);
    s.blurry = s.sharp < 0.5 * Math.max(...near.map((o) => o.sharp));
  }

  const kept = [];
  let last = null;
  for (let w0 = 0; w0 < duration; w0 += window) {
    const inWindow = samples.filter((s) => s.t >= w0 && s.t < w0 + window && !s.blurry);
    const moved = inWindow.filter((s) => difference(s.g, last?.g) >= minMove);
    const best = (moved.length ? moved : []).sort((a, b) => b.sharp - a.sharp)[0];
    if (best) { kept.push(best); last = best; }
  }
  // Thin evenly to max, keeping the first and last.
  let chosen = kept;
  if (kept.length > max) {
    chosen = Array.from({ length: max }, (_, i) => kept[Math.round(i * (kept.length - 1) / (max - 1))]);
  }

  const scale = Math.min(1, size / Math.max(vw, vh));
  const big = Object.assign(document.createElement('canvas'), { width: Math.round(vw * scale), height: Math.round(vh * scale) });
  const bctx = big.getContext('2d');
  const frames = [];
  for (const s of chosen) {
    await seek(video, s.t);
    bctx.drawImage(video, 0, 0, big.width, big.height);
    const blob = await new Promise((r) => big.toBlob(r, 'image/jpeg', quality));
    frames.push({ t: +s.t.toFixed(2), sharp: Math.round(s.sharp), blob });
  }
  return {
    frames,
    stats: {
      duration: +duration.toFixed(2), width: vw, height: vh, sampled: samples.length,
      blurry: samples.filter((s) => s.blurry).length, kept: kept.length, chosen: frames.length,
      bytes: frames.reduce((n, f) => n + f.blob.size, 0),
    },
  };
}
