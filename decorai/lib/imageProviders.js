/**
 * The image models' own APIs, for generation jobs (lib/jobs.js): one premium
 * edit from OpenAI, and starting and reading a Replicate prediction. Nothing
 * here retries: a repeated call is a second bill.
 *
 * Unit-tested in test/unit/imageProviders.test.mjs with a fake fetch.
 */

import { editSize } from '../src/editSize.js';
import { imageSize } from './imageSize.js';

const REPLICATE_API = 'https://api.replicate.com/v1';

/** A provider said no, or answered with no picture. */
export class ProviderError extends Error {}

const ext = (mime) => (mime === 'image/jpeg' ? 'jpg' : mime.split('/')[1] || 'png');

/**
 * @param {object} deps
 * @param {typeof fetch} deps.fetchImpl  server.js's fetch: takes `timeoutMs`, never hangs
 * @param {string} deps.openaiModel
 * @param {number} deps.longTimeoutMs
 * @param {() => { openai?: string, replicate?: string }} deps.keys
 */
export function createImageProviders({ fetchImpl, openaiModel, longTimeoutMs, keys }) {
  /**
   * @param {{ images: Array<{ buffer: Buffer, mime: string }>, prompt: string, format: 'jpg'|'png' }} run the room first
   * @returns {Promise<{ buffer: Buffer, mime: string }>}
   */
  async function openaiEdit({ images, prompt, format }) {
    const key = keys().openai;
    if (!key) throw new ProviderError('The premium model is not set up');
    const size = imageSize(images[0].buffer);
    const form = new FormData();
    form.append('model', openaiModel);
    form.append('prompt', prompt);
    form.append('n', '1');
    form.append('size', editSize(size?.width, size?.height));
    form.append('quality', 'high');
    if (format === 'jpg') {
      // About a fifth of the PNG's bytes to store and to send to a phone.
      form.append('output_format', 'jpeg');
      form.append('output_compression', '92');
    }
    const field = images.length > 1 ? 'image[]' : 'image';
    images.forEach((img, i) => {
      form.append(field, new Blob([img.buffer], { type: img.mime }), `${i ? 'reference' : 'input'}.${ext(img.mime)}`);
    });
    const response = await fetchImpl('https://api.openai.com/v1/images/edits', {
      method: 'POST', timeoutMs: longTimeoutMs, headers: { Authorization: `Bearer ${key}` }, body: form,
    });
    const data = await response.json().catch(() => ({}));
    const b64 = response.ok ? data?.data?.[0]?.b64_json : null;
    if (!b64) throw new ProviderError(data?.error?.message || `HTTP ${response.status}`);
    return { buffer: Buffer.from(b64, 'base64'), mime: format === 'jpg' ? 'image/jpeg' : 'image/png' };
  }

  /** @returns {Promise<string>} the prediction's id; from here it is billable */
  async function replicateStart(model, input) {
    const key = keys().replicate;
    if (!key) throw new ProviderError('The image model is not set up');
    // proplabs makes calls of its own and needs the key as an input.
    const sent = model.startsWith('proplabs/virtual-staging') ? { ...input, replicate_api_key: key } : input;
    // An official model ("owner/name") has its own address; others go by version.
    const official = model.includes('/') && !model.includes(':');
    const response = await fetchImpl(official ? `${REPLICATE_API}/models/${model}/predictions` : `${REPLICATE_API}/predictions`, {
      method: 'POST',
      headers: { Authorization: `Token ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(official ? { input: sent } : { version: model, input: sent }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data?.id) throw new ProviderError(data?.detail || `HTTP ${response.status}`);
    return data.id;
  }

  /** @returns {Promise<{ status: string, url: string|null, error: string|null, durationMs: number|null }>} */
  async function replicateGet(id) {
    if (!/^[a-z0-9]{8,64}$/i.test(String(id))) throw new ProviderError('Bad prediction id');
    const response = await fetchImpl(`${REPLICATE_API}/predictions/${id}`, { headers: { Authorization: `Token ${keys().replicate}` } });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new ProviderError(data?.detail || `HTTP ${response.status}`);
    const url = Array.isArray(data.output) ? data.output[0] : data.output;
    return {
      status: data.status,
      url: typeof url === 'string' ? url : null,
      error: data.error ? String(data.error).slice(0, 300) : null,
      durationMs: Number.isFinite(data.metrics?.predict_time) ? data.metrics.predict_time * 1000 : null,
    };
  }

  return { openaiEdit, replicateStart, replicateGet };
}
