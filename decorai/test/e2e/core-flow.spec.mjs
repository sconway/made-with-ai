// Smoke test of the core funnel: photo → generate → result → refresh.
//
// Hermetic: every API and provider call is answered here, so the test costs
// nothing to run and never touches Supabase, Stripe, Replicate or OpenAI. The
// dev proxy points at a dead port (see playwright.config.js), so a call this
// file forgot to mock fails instead of reaching a real server.
import { test, expect } from '@playwright/test';
import { boxGlb } from '../boxGlb.mjs';
import { makePng, roomPhotoPng, resultPng } from './png.mjs';
import { auditPage } from './a11yAudit.mjs';
import { smallTargets } from './targets.mjs';
import { press } from './editorControls.mjs';

const RESULT_URL = 'https://replicate.delivery/test/result.png';
const PREDICTION_URL = 'https://api.replicate.com/v1/predictions/pred_test_1';

/** Install the fake backend. Returns what the app sent, for assertions. */
/** A report as the server sends it: one spot, one room-wide change, one habit. */
const FENG_SHUI_REPORT = {
  score: 6,
  scores: { flow: 5, command: 3, light: 8, clutter: 7, balance: 6 },
  summary: 'A bright room whose sofa turns its back to the door.',
  strengths: ['Plenty of daylight'],
  elementsSummary: 'Wood is low.',
  elements: { wood: { level: 'low', score: 3, summary: 'Little green.', present: [], add: ['a plant'] } },
  suggestions: [
    { id: 's1', title: 'Add a plant to the bare corner', principle: 'Wood element', why: 'A living plant softens the corner.', priority: 'medium', change: 'area', instruction: 'Add a tall fiddle-leaf fig in a white ceramic pot', target: 'the empty corner right of the window', box: [0.7, 0.3, 0.95, 0.9] },
    { id: 's2', title: 'Turn the sofa to face the door', principle: 'Command position', why: 'Seated, you see who comes in.', priority: 'high', change: 'room', instruction: 'Turn the sofa so it faces the doorway', target: '', box: null },
    { id: 's3', title: 'Keep the entry clear', principle: 'Mouth of qi', why: 'Shoes by the door block the way in.', priority: 'low', change: 'advice', instruction: '', target: '', box: null },
  ],
};

async function mockBackend(page, { resultSize = null, anonEnabled = true, anonRemaining = 1, shareLinks = true, designs = [], shop = undefined, subscribed = false, pieces = [], segments = [], segmentDelay = 0, paintOutline = 503, rooms = false, renameDelay = 0, structure = { changes: [] }, fengShui = FENG_SHUI_REPORT, rearrange = 'off' } = {}) {
  const seen = { segmentRequests: [], paintOutlines: [], fengShuiRequests: [], structureChecks: [], rooms: [], roomCalls: [], pieceRequests: [], predictions: [], polls: 0, unmocked: [], clientErrors: [], shareUploads: [], shares: [], revoked: [], checkouts: [], credits: 0, designs: [...designs], designSaves: [], designSaveStatus: 201, roomSaveStatus: 200, projectSaves: [], projectSaveStatus: 201 };
  const isApi = (url) => ['/api/', '/replicate/', '/openai/'].some((p) => url.pathname.startsWith(p)) || url.pathname === '/health';

  await page.route(isApi, async (route) => {
    const url = new URL(route.request().url());
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

    // Rooms (lib/rooms.js), kept in memory. Each version opens at its own URL.
    if (url.pathname.startsWith('/api/rooms')) {
      if (!route.request().headers().authorization) return json({ error: 'Unauthorized' }, 401);
      const method = route.request().method();
      const id = url.pathname.split('/')[3];
      const body = method === 'POST' || method === 'PATCH' ? route.request().postDataJSON() : null;
      seen.roomCalls.push({ method, id: id || null, body });
      const room = seen.rooms.find((r) => r.id === id);
      if (!id && method === 'GET') {
        return json({ rooms: seen.rooms.map((r) => ({ id: r.id, name: r.name, versionCount: r.versions.length, coverUrl: null, updatedAt: new Date().toISOString() })) });
      }
      if (!id && method === 'POST') {
        const made = { id: `00000000-0000-4000-8000-00000000000${seen.rooms.length + 1}`, name: body.name, original: body.original, versions: body.versions };
        seen.rooms.unshift(made);
        return json({ id: made.id, name: made.name }, 201);
      }
      if (!room) return json({ error: 'Room not found' }, 404);
      if (method === 'GET') {
        return json({
          id: room.id,
          name: room.name,
          originalUrl: room.original,
          versions: room.versions.map((v, i) => ({ designId: v.designId, imageUrl: `${RESULT_URL}?room=${i + 1}`, meta: v.meta })),
          missing: 0,
        });
      }
      if (method === 'PATCH') {
        if (seen.roomSaveStatus >= 300) return json({ error: 'Server error' }, seen.roomSaveStatus);
        if (body.name && renameDelay) await new Promise((r) => setTimeout(r, renameDelay));
        if (body.name) room.name = body.name;
        for (const v of body.versions || []) {
          const at = room.versions.findIndex((x) => x.designId === v.designId);
          if (at >= 0) room.versions[at] = v; else room.versions.push(v);
        }
        return json({ id: room.id, name: room.name, versionCount: room.versions.length });
      }
      if (method === 'DELETE') {
        seen.rooms.splice(seen.rooms.indexOf(room), 1);
        return route.fulfill({ status: 204 });
      }
    }

    switch (url.pathname) {
      case '/health':
        return json({ ok: true });
      case '/api/config':
        return json({
          // A syntactically valid project that is never contacted: with no
          // stored session the Supabase client makes no network request.
          supabaseUrl: 'https://smoke-test.supabase.invalid',
          supabaseAnonKey: 'smoke-test-anon-key',
          stripePublishableKey: '',
          tokenPacks: [{ id: '10', tokens: 10, amount: 499 }, { id: '50', tokens: 50, amount: 1999 }],
          subscription: { amount: 1999, monthlyLimit: 50 },
          gaMeasurementId: '',
          anonGenerationsEnabled: anonEnabled,
          oauthProviders: ['google'],
          shareLinksEnabled: shareLinks,
          roomsEnabled: rooms,
          rearrange,
          ...(shop ? { shop } : {}),
        });
      // What a signed-in session asks for on load.
      case '/api/credits':
        return json({ credits: seen.credits });
      // Checkout: instead of Stripe's page, go straight to where Stripe's
      // success redirect would land, built from the return path sent.
      case '/api/checkout': {
        const body = route.request().postDataJSON();
        seen.checkouts.push(body);
        const back = body.return_to || '/';
        return json({ url: `${url.origin}${back}?payment=success&session_id=cs_test_1` });
      }
      case '/api/verify-checkout':
        seen.credits = 10;
        return json({ credits: 10, tokensAdded: 10 });
      case '/api/subscription':
        return json({ isActive: subscribed });
      case '/api/layout':
        return json({ state: null });
      // The library: a free account keeps 10 designs.
      case '/api/designs': {
        if (!route.request().headers().authorization) return json({ error: 'Unauthorized' }, 401);
        if (route.request().method() === 'POST') {
          const body = route.request().postDataJSON();
          if (seen.designSaveStatus >= 300) return json({ error: 'Design not saved' }, seen.designSaveStatus);
          seen.designSaves.push(body);
          const design = {
            id: `d${seen.designs.length + 1}`,
            imageUrl: RESULT_URL,
            prompt: body.prompt,
            model: body.model,
            sourceType: body.sourceType,
            metadata: body.metadata || {},
            createdAt: new Date().toISOString(),
          };
          seen.designs.unshift(design);
          return json(design, 201);
        }
        // Each design comes with the room it's in, as on the server.
        const roomOf = (id) => seen.rooms.find((r) => r.versions.some((v) => v.designId === id));
        // Paged like the server: ?limit= (at most 100) and ?offset=.
        seen.designPages = (seen.designPages || 0) + 1;
        if (seen.designPageStatus >= 300) return json({ error: 'Server error' }, seen.designPageStatus);
        const limit = Math.min(Number(url.searchParams.get('limit')) || 50, 100);
        const offset = Math.max(Number(url.searchParams.get('offset')) || 0, 0);
        if (seen.designPageDelay) await new Promise((r) => setTimeout(r, seen.designPageDelay));
        const page = seen.designs.slice(offset, offset + limit);
        return json({ designs: page.map((d) => ({ ...d, roomId: roomOf(d.id)?.id || null, roomName: roomOf(d.id)?.name || null })), total: seen.designs.length, limit: 10, subscriber: false });
      }
      case '/api/layouts':
        return json({ layouts: [] });
      case '/api/woodworking-projects':
        if (route.request().method() === 'POST') {
          seen.projectSaves.push(route.request().postDataJSON());
          return seen.projectSaveStatus < 300
            ? json({ id: 'p1', name: 'Untitled project' }, seen.projectSaveStatus)
            : json({}, seen.projectSaveStatus);
        }
        return json({ projects: [] });
      case '/api/shares': {
        if (!route.request().headers().authorization) return json({ error: 'Unauthorized' }, 401);
        if (route.request().method() === 'POST') {
          seen.shareUploads.push(route.request().postDataJSON());
          const share = { id: 'AbCdEfGhJkLm', url: `${url.origin}/s/AbCdEfGhJkLm`, createdAt: new Date().toISOString(), views: 3 };
          seen.shares.push(share);
          return json({ id: share.id, url: share.url }, 201);
        }
        return json({ limit: 10, shares: seen.shares });
      }
      case '/api/shares/AbCdEfGhJkLm':
        seen.revoked.push(route.request().method());
        seen.shares.length = 0;
        return route.fulfill({ status: 204 });
      case '/api/anon-status':
        return json(anonEnabled ? { enabled: true, remaining: anonRemaining } : { enabled: false, remaining: 0 });
      case '/api/shop/pieces':
        // What's in the picture: none by default, so Shop this look keeps the
        // list from the style and the picks. A number answers with that status.
        seen.pieceRequests.push(route.request().postDataJSON());
        return typeof pieces === 'number' ? json({ error: 'Not available' }, pieces) : json({ pieces });
      case '/api/structure-check':
        // Did the version keep the room (src/roomStructure.js)? The same room
        // by default; a number answers with that status.
        seen.structureChecks.push(route.request().postDataJSON());
        return typeof structure === 'number' ? json({ error: 'Not available' }, structure) : json(structure);
      case '/api/segment': {
        // Tap to select (lib/segment.js): no outlines by default, so a tap is
        // a brush dab. A number answers with that status. Asked for in two
        // sets, like the server: the wall, floor and ceiling, then the rest
        // (the first after segmentDelay ms).
        const body = route.request().postDataJSON();
        seen.segmentRequests.push(body);
        if (typeof segments === 'number') return json({ error: 'Not available' }, segments);
        const surface = (m) => ['wall', 'floor', 'ceiling'].includes(m.label);
        if (body.set === 'surfaces' && segmentDelay) await new Promise((r) => setTimeout(r, segmentDelay));
        const masks = body.set === 'surfaces' ? segments.filter(surface) : body.set === 'things' ? segments.filter((m) => !surface(m)) : body.set === 'arrange' ? [] : segments;
        return json({ masks });
      }
      case '/api/paint-outline': {
        // The exact wall for Paint color (lib/paintOutline.js): a number answers
        // with that status; a function gets the body and returns the repaint (or a status).
        const body = route.request().postDataJSON();
        seen.paintOutlines.push(body);
        if (typeof paintOutline === 'number') return json({ error: 'Not available' }, paintOutline);
        const image = await paintOutline(body);
        return typeof image === 'number' ? json({ error: 'Could not fit the edges' }, image) : json({ image });
      }
      case '/api/feng-shui':
        // The feng shui report (src/fengShuiReport.js). A number answers with that status.
        seen.fengShuiRequests.push(route.request().postDataJSON());
        return typeof fengShui === 'number' ? json({ error: 'Could not read this room.' }, fengShui) : json(fengShui);
      case '/api/client-error':
        seen.clientErrors.push(route.request().postDataJSON());
        return route.fulfill({ status: 204 });
      case '/replicate/predictions':
        seen.predictions.push(route.request().postDataJSON());
        return json({ id: 'pred_test_1', status: 'starting', urls: { get: PREDICTION_URL } });
      case '/replicate/poll':
        seen.polls += 1;
        return json({ id: 'pred_test_1', status: 'succeeded', output: [RESULT_URL], savedDesignId: null });
      default:
        seen.unmocked.push(`${route.request().method()} ${url.pathname}`);
        return json({ error: 'not mocked' }, 404);
    }
  });

  // The "generated" image, served with CORS so the app can copy it into its
  // local session store.
  await page.route(RESULT_URL, (route) => route.fulfill({
    status: 200,
    contentType: 'image/png',
    headers: { 'access-control-allow-origin': '*' },
    body: resultSize ? makePng(resultSize[0], resultSize[1], (x, y) => [40 + (x >> 3) % 60, 90, 120 + (y >> 3) % 60]) : resultPng(),
  }));
  // Nothing may reach the placeholder Supabase project or analytics.
  await page.route(/supabase\.invalid|googletagmanager\.com|google-analytics\.com/, (route) => route.abort());

  return seen;
}

test('a first-time visitor can redesign a room, and the result survives a refresh', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  const requested = [];
  page.on('request', (req) => requested.push(req.url()));

  const seen = await mockBackend(page);
  await page.goto('/');

  // ── The redesign flow must not pay for the editors ──────────────────────
  await expect(page.locator('#room-upload')).toBeAttached();
  await page.waitForLoadState('networkidle');
  expect(requested.filter((u) => /floorPlanEditor|woodworking\/editor|three/.test(u)), 'editors are loaded on demand').toEqual([]);

  // ── Add a photo straight from a "phone" (12 MP) ─────────────────────────
  const photo = roomPhotoPng();
  await page.locator('#room-upload').setInputFiles({ name: 'IMG_0001.png', mimeType: 'image/png', buffer: photo });
  await expect(page.locator('#wizard-container')).toBeVisible();
  await expect(page).toHaveURL(/\/design$/);

  // ── Generate, with no account ───────────────────────────────────────────
  // No options touched: the defaults alone must be enough to generate.
  const generate = page.locator('#generate-btn');
  await expect(generate).toBeEnabled();
  await generate.click();

  const generated = page.locator('#design-carousel .generated-image').first();
  await expect(generated).toHaveAttribute('src', RESULT_URL, { timeout: 30_000 });
  await expect(page.locator('#results-section')).toBeVisible();
  await expect(page).toHaveURL(/\/result/);
  await expect(page.locator('#design-history-strip .design-history-thumb')).toHaveCount(2); // Original + v1

  // ── What was sent to the model was the downscaled photo ─────────────────
  expect(seen.predictions.length, 'exactly one prediction for one Generate').toBe(1);
  // A furnished room defaults to "Add to it" with nothing picked. That is an
  // instruction, so it must go to the model that can read one.
  expect(seen.predictions[0].version).toBe('google/nano-banana');
  expect(seen.predictions[0].input.prompt).toMatch(/keep the existing furniture and add a few complementary pieces/);
  const sentImage = JSON.stringify(seen.predictions[0]).match(/data:image\/[a-z]+;base64,[A-Za-z0-9+/=]+/)?.[0];
  expect(sentImage, 'the request carries the photo as a data URL').toBeTruthy();
  const size = await page.evaluate((src) => new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
    img.src = src;
  }), sentImage);
  expect(Math.max(size.w, size.h), 'long edge capped at 2048').toBe(2048);
  expect(size.w / size.h).toBeCloseTo(4032 / 3024, 2);
  expect(sentImage.length, 'well under the 20 MB body limit').toBeLessThan(3_000_000);

  // ── A refresh keeps the photo and the result ────────────────────────────
  // Give the background save a moment to fetch and store the generated image.
  await expect.poll(() => page.evaluate(() => new Promise((resolve) => {
    const open = indexedDB.open('decorait');
    open.onsuccess = () => {
      try {
        const get = open.result.transaction('session').objectStore('session').get('redesign');
        get.onsuccess = () => resolve(get.result?.versions?.[0]?.imageUrl?.slice(0, 15) ?? null);
        get.onerror = () => resolve(null);
      } catch { resolve(null); }
    };
    open.onerror = () => resolve(null);
  })), { message: 'result stored on the device as image data, not an expiring link' }).toBe('data:image/png;');

  await page.reload();
  await expect(page.locator('#results-section')).toBeVisible();
  await expect(page).toHaveURL(/\/result/);
  await expect(page.locator('#design-carousel .generated-image').first()).toHaveAttribute('src', /^data:image\/png;base64,/);
  await expect(page.locator('#design-history-strip .design-history-thumb')).toHaveCount(2);
  expect(seen.predictions.length, 'restoring a session never starts a generation').toBe(1);

  // ── Nothing went wrong quietly ──────────────────────────────────────────
  expect(seen.unmocked, 'every API call the flow makes is accounted for').toEqual([]);
  expect(seen.clientErrors, 'no browser errors were reported').toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('an empty room generates from the defaults too, with no items picked', async ({ page }) => {
  const seen = await mockBackend(page);
  await page.goto('/');
  // A flat, featureless image reads as an empty room.
  await page.locator('#room-upload').setInputFiles({ name: 'empty.png', mimeType: 'image/png', buffer: makePng(1600, 1200, () => [222, 216, 205]) });
  await expect(page.locator('#wizard-container')).toBeVisible();
  await expect(page.locator('#configure-items [data-section-value]')).toHaveText("Designer's choice");

  await page.locator('#generate-btn').click();

  await expect(page.locator('#design-carousel .generated-image').first()).toHaveAttribute('src', RESULT_URL, { timeout: 30_000 });
  await expect(page.locator('#items-selection-error')).toBeHidden();
  expect(seen.predictions.length).toBe(1);
  expect(seen.unmocked).toEqual([]);
});

/** Generate one design with the defaults and wait for it. */
async function generateOnce(page) {
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(2000, 1500) });
  await page.locator('#generate-btn').click();
  await expect(page.locator('#design-carousel .generated-image').first()).toHaveAttribute('src', RESULT_URL, { timeout: 30_000 });
}

/** Save → "Save to my designs": the only way a version reaches the account. */
async function saveToMyDesigns(page) {
  await page.locator('#save-menu-btn').click();
  await page.locator('#save-account-btn').click();
}

/** Save → one of its items (a download), from the results bar. */
async function pickFromSaveMenu(page, item) {
  await page.locator('#save-menu-btn').click();
  await page.locator(item).click();
}

test('Share hands the phone share sheet one before/after image', async ({ page }) => {
  const backendOptions = { shareLinks: false };
  // Stand in for a phone's share sheet and record what it was given.
  await page.addInitScript(() => {
    window.__shared = [];
    navigator.canShare = (data) => Array.isArray(data?.files) && data.files.length > 0;
    navigator.share = async (data) => {
      const file = data.files[0];
      const bitmap = await createImageBitmap(file);
      window.__shared.push({ name: file.name, type: file.type, bytes: file.size, width: bitmap.width, height: bitmap.height, text: data.text, hasUrlField: 'url' in data });
    };
  });
  await mockBackend(page, backendOptions);
  await generateOnce(page);

  await page.locator('#share-design-btn').click();
  // The dialog shows the picture before anything is sent.
  await expect(page.locator('#share-modal')).toHaveClass(/show/);
  await expect(page.locator('#share-preview')).toHaveAttribute('src', /^blob:/);
  await expect(page.locator('#share-create-link-btn'), 'links are off for this test').toBeHidden();
  await page.locator('#share-image-btn').click();

  await expect.poll(() => page.evaluate(() => window.__shared.length)).toBe(1);
  const shared = await page.evaluate(() => window.__shared[0]);
  expect(shared.type).toBe('image/jpeg');
  expect(shared.name).toBe('decorait-before-after.jpg');
  // A landscape room is stacked: before above after, 1080 wide.
  expect(shared.width).toBe(1080);
  expect(shared.height, 'two 4:3 panels plus the footer').toBeGreaterThan(1080 * 1.4);
  expect(shared.bytes).toBeGreaterThan(20_000);
  expect(shared.text).toContain('DecorAIt');
  expect(shared.text, 'the link back to the app travels with the image').toContain('http://localhost:');
  expect(shared.hasUrlField, 'no separate url field — some share targets drop the image when there is one').toBe(false);
  await expect(page.locator('#share-modal'), 'the dialog closes once shared').not.toHaveClass(/show/);
});

test('Share downloads the image where there is no share sheet, and closing the sheet is not an error', async ({ page }) => {
  await page.addInitScript(() => { navigator.canShare = undefined; navigator.share = undefined; });
  const seen = await mockBackend(page);
  await generateOnce(page);

  const download = page.waitForEvent('download');
  await page.locator('#share-design-btn').click();
  await page.locator('#share-image-btn').click();
  expect((await download).suggestedFilename()).toBe('decorait-before-after.jpg');
  await expect(page.locator('.toast')).toContainText('Saved a before-and-after image');

  // Now a share sheet the user dismisses: no toast, no error report, button usable again.
  await page.evaluate(() => {
    document.querySelectorAll('.toast').forEach((t) => t.remove());
    navigator.canShare = () => true;
    navigator.share = () => Promise.reject(new DOMException('Share canceled', 'AbortError'));
  });
  await page.locator('#share-design-btn').click();
  await page.locator('#share-image-btn').click();
  await expect(page.locator('#share-image-btn')).toBeEnabled();
  await expect(page.locator('#share-modal'), 'still open: they may want the link instead').toHaveClass(/show/);
  await expect(page.locator('.toast')).toHaveCount(0);
  await expect(page.locator('#share-error')).toBeHidden();
  expect(seen.clientErrors).toEqual([]);
});

/**
 * Stand in for Supabase's /authorize: send the browser straight back to
 * redirect_to, the way Supabase does once Google or Apple is done, either
 * signed in (tokens in the #hash, as Supabase's default flow returns them) or
 * with the error a cancelled screen returns.
 */
async function fakeProvider(page, { outcome = 'signed-in' } = {}) {
  const calls = [];
  await page.route(/smoke-test\.supabase\.invalid\/auth\/v1\/(authorize|user)/, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/authorize')) {
      calls.push(Object.fromEntries(url.searchParams));
      const back = url.searchParams.get('redirect_to');
      const exp = Math.floor(Date.now() / 1000) + 3600;
      const location = outcome === 'cancelled'
        ? `${back}?error=access_denied&error_code=access_denied&error_description=The+user+denied+access`
        : `${back}#access_token=oauth-access&expires_at=${exp}&expires_in=3600&refresh_token=oauth-refresh&token_type=bearer`;
      return route.fulfill({ status: 302, headers: { location } });
    }
    // The client reads the user behind the returned token.
    const now = new Date().toISOString();
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' },
      body: JSON.stringify({
        id: '22222222-2222-2222-2222-222222222222', aud: 'authenticated', role: 'authenticated',
        email: 'google-user@example.com', email_confirmed_at: now, app_metadata: { provider: 'google' },
        user_metadata: {}, created_at: now, last_sign_in_at: now,
      }),
    });
  });
  return calls;
}

test('Continue with Google from the Generate prompt comes back signed in, photo still there', async ({ page }) => {
  const seen = await mockBackend(page, { anonEnabled: false });
  const calls = await fakeProvider(page);
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(1600, 1200) });
  await expect(page.locator('#wizard-container')).toBeVisible();
  await page.locator('#generate-btn').click();
  await expect(page.locator('#auth-modal')).toHaveClass(/show/);

  await page.locator('[data-oauth-provider="google"]').click();

  // Wait for the app to start on the page they came back to. Until its styles
  // load, everything marked .hidden counts as visible, the user menu included.
  await expect(page.locator('#user-menu')).not.toHaveClass(/hidden/);
  await expect(page.locator('#user-menu')).toBeVisible();
  expect(calls).toHaveLength(1);
  expect(calls[0].provider).toBe('google');
  expect(new URL(calls[0].redirect_to).pathname, 'back to the step they left').toBe('/design');
  await expect(page.locator('#wizard-container'), 'the photo came through the round trip').toBeVisible();
  await expect(page.locator('#auth-modal')).not.toHaveClass(/show/);
  await expect(page, 'no tokens and no bare # left in the address').toHaveURL(/\/design$/);
  const visited = await page.evaluate(() => window.navigation.entries().map((entry) => entry.url));
  expect(visited.filter((url) => url.includes('#')), 'nor a Back press away').toEqual([]);
  expect(seen.predictions, 'nothing is generated until they press Generate again').toEqual([]);
});

test('a cancelled Google screen reopens sign-in with a message and a clean address', async ({ page }) => {
  await mockBackend(page, { anonEnabled: false });
  await fakeProvider(page, { outcome: 'cancelled' });
  await page.goto('/');
  await page.locator('#login-btn').click();
  await page.locator('[data-oauth-provider="google"]').click();

  await expect(page.locator('#auth-modal')).toHaveClass(/show/);
  await page.waitForTimeout(500); // past start-up, which opens the sheet a second time
  await expect(page.locator('#oauth-error')).toBeVisible();
  await expect(page.locator('#oauth-error')).toHaveText('Google sign-in was cancelled. Try again, or use your email.');
  expect(page.url()).not.toContain('error');
  await expect(page.locator('#user-menu')).toBeHidden();

  // Opening the sheet again later starts clean.
  await page.locator('#close-modal-btn').click();
  await page.locator('#login-btn').click();
  await expect(page.locator('#oauth-error')).toBeHidden();
});

test('an expired emailed sign-in link says so on the sign-in form', async ({ page }) => {
  await mockBackend(page, { anonEnabled: false });
  await page.goto('/#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired');

  await expect(page.locator('#auth-modal')).toHaveClass(/show/);
  await page.waitForTimeout(500); // past start-up, which opens the sheet a second time
  await expect(page.locator('#login-error')).toBeVisible();
  await expect(page.locator('#login-error')).toContainText('expired or was already used');
  expect(new URL(page.url()).hash).toBe('');
});

test('the sign-in sheet links to the terms and privacy policy, under sign in and create an account', async ({ page }) => {
  const TERMS = '/terms/';
  const PRIVACY = '/privacy/';
  await mockBackend(page, { anonEnabled: false });
  await page.goto('/');
  await page.locator('#login-btn').click();
  const legal = page.locator('#auth-legal');
  await expect(legal).toBeVisible();
  await expect(legal).toContainText('By continuing, you agree to our Terms and Privacy Policy.');
  await expect(legal.getByRole('link', { name: 'Terms' })).toHaveAttribute('href', TERMS);
  await expect(legal.getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', PRIVACY);
  // Also under Create an account.
  await page.locator('#auth-switch-btn').click();
  await expect(page.locator('#signup-form')).toBeVisible();
  await expect(legal).toBeVisible();
  // Each opens in a new tab, so the sheet and anything typed stay put.
  for (const link of await legal.locator('a').all()) {
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', /noopener/);
  }
});

test('the account menu links to the privacy policy and terms, and closes when one is opened', async ({ page, context }) => {
  await signIn(page);
  await mockBackend(page);
  await page.goto('/');
  await page.locator('#user-menu-btn').click();
  const menu = page.locator('#user-dropdown');
  await expect(menu.getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', '/privacy/');
  await expect(menu.getByRole('link', { name: 'Terms of Service' })).toHaveAttribute('href', '/terms/');
  const [tab] = await Promise.all([
    context.waitForEvent('page'),
    menu.getByRole('link', { name: 'Privacy Policy' }).click(),
  ]);
  await expect(tab).toHaveURL(/\/privacy\/$/);
  await expect(tab.getByRole('heading', { level: 1 })).toHaveText('Privacy Policy');
  await tab.close();
  await expect(menu).toBeHidden();
});

// Google's brand check: the policy is on the app's own domain, linked from the
// home page without signing in, and says what Google sign-in shares.
test('the home page links to a privacy policy on this site, signed out', async ({ page }) => {
  await mockBackend(page, { anonEnabled: false });
  await page.goto('/');
  const legal = page.locator('.home-foot');
  await expect(legal.getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', '/privacy/');
  await expect(legal.getByRole('link')).toHaveCount(1);
  // At the foot of the page, above the buttons, and gone once a photo is open.
  const foot = await legal.evaluate((el) => {
    window.scrollTo(0, document.documentElement.scrollHeight);
    return document.querySelector('.upload-actions').getBoundingClientRect().top - el.getBoundingClientRect().bottom;
  });
  expect(foot).toBeGreaterThanOrEqual(0);
  expect(foot).toBeLessThan(48);
  await page.locator('.upload-sample').first().click();
  await expect(page.locator('#wizard-container')).toBeVisible();
  await expect(legal).toBeHidden();

  await page.goto('/privacy/');
  await expect(page).toHaveTitle('Privacy Policy - DecorAIt');
  await expect(page.locator('#google')).toHaveText('1.6 If you sign in with Google');
  // Every in-page link has somewhere to go.
  for (const path of ['/privacy/', '/terms/']) {
    await page.goto(path);
    const missing = await page.locator('a[href^="#"]').evaluateAll((links) =>
      links.map((a) => a.getAttribute('href').slice(1)).filter((id) => !document.getElementById(id)));
    expect(missing).toEqual([]);
  }
  await page.locator('.legal-footer').getByRole('link', { name: 'Privacy Policy' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Privacy Policy');
});

/** Start the page already signed in, the way a returning user arrives. */
async function signIn(page) {
  await page.addInitScript(() => {
    // The key the Supabase client reads for the project in /api/config.
    localStorage.setItem('sb-smoke-test-auth-token', JSON.stringify({
      access_token: 'smoke-test-access-token',
      refresh_token: 'smoke-test-refresh-token',
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: {
        id: '11111111-1111-1111-1111-111111111111',
        aud: 'authenticated',
        role: 'authenticated',
        email: 'smoke@example.com',
        email_confirmed_at: '2026-01-01T00:00:00Z',
        app_metadata: {},
        user_metadata: {},
        created_at: '2026-01-01T00:00:00Z',
      },
    }));
  });
}

test('the feng shui report is kept on its version, and each suggestion applies on its own', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const seen = await mockBackend(page, { subscribed: true });
  let v = 0;
  await page.route(/\/replicate\/poll/, (route) => route.fulfill({ json: { id: 'pred_test_1', status: 'succeeded', output: [`${RESULT_URL}?v=${++v}`], savedDesignId: null } }));
  await page.route(/replicate\.delivery\/test\/result\.png\?v=/, (route) => route.fulfill({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: roomPhotoPng(800, 600) }));
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(2000, 1500) });
  await page.locator('#generate-btn').click();
  const thumbs = page.locator('#design-history-strip .design-history-thumb');
  await expect(thumbs).toHaveCount(2, { timeout: 30_000 });

  const button = page.locator('#results-feng-shui-btn');
  const chip = page.locator('#results-feng-shui-score');
  const dialog = page.locator('#room-feng-shui-modal');
  await expect(button).toBeEnabled();
  await expect(chip).toBeHidden();
  await button.click();
  await expect(dialog.locator('.fsr-ring')).toHaveAttribute('aria-label', 'Feng shui score 6 out of 10');
  await expect(dialog.locator('.fsr-measure-name')).toHaveText(['Flow', 'Command position', 'Light and air', 'Clear space', 'Five elements']);
  await expect(dialog.locator('.fsr-suggestion-title')).toHaveText(['Add a plant to the bare corner', 'Turn the sofa to face the door', 'Keep the entry clear']);
  // Two can be shown in a picture; the habit can't.
  await expect(dialog.locator('.fsr-apply')).toHaveCount(2);
  await expect(dialog.locator('.fsr-suggestion').nth(2)).toContainText('A habit to keep');
  // The model gets a small JPEG, not the full-size photo.
  expect(seen.fengShuiRequests).toHaveLength(1);
  expect(seen.fengShuiRequests[0].analysisType).toBe('room-photo');
  expect(seen.fengShuiRequests[0].imageBase64).toMatch(/^data:image\/jpeg;base64,/);
  // The button now carries the version's score.
  await expect(chip).toHaveText('6');
  await expect(button).toHaveAttribute('aria-label', 'Feng shui report: 6 out of 10');

  // One spot: painted into "Edit one thing" and sent as a region change.
  await dialog.getByRole('button', { name: 'Apply: Add a plant to the bare corner' }).click();
  await expect(dialog).not.toHaveClass(/show/);
  await expect(thumbs).toHaveCount(3, { timeout: 30_000 });
  const spot = seen.predictions[seen.predictions.length - 1];
  expect(spot.version).toBe('google/nano-banana');
  expect(spot.input.prompt).toContain('Add a tall fiddle-leaf fig in a white ceramic pot.');
  await expect(page.locator('#results-section')).not.toHaveClass(/is-region-editing/);
  // The new version has no report yet.
  await expect(chip).toBeHidden();

  // Back on the version with the report: kept, not asked again, the spot marked applied.
  await thumbs.nth(1).click();
  await expect(chip).toHaveText('6');
  await button.click();
  await expect(dialog.locator('.fsr-suggestion').first().locator('.fsr-applied')).toHaveText('Applied');
  await expect(dialog.getByRole('button', { name: 'Apply again: Add a plant to the bare corner' })).toBeVisible();
  expect(seen.fengShuiRequests).toHaveLength(1);

  // The room: a whole-image edit of that version, told to keep the room.
  await dialog.getByRole('button', { name: 'Apply: Turn the sofa to face the door' }).click();
  await expect(thumbs).toHaveCount(4, { timeout: 30_000 });
  const room = seen.predictions[seen.predictions.length - 1];
  expect(room.input.prompt).toContain('Turn the sofa so it faces the doorway.');
  expect(room.input.prompt).toContain('Keep the room itself exactly as it is');
  expect(seen.unmocked.filter((call) => !call.endsWith('/api/subscription/usage'))).toEqual([]);
});

test('Apply all on the free tier goes to the model that reads the suggestions, and so does another take', async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page);
  const seen = await mockBackend(page); // no plan and no tokens: free only
  await distinctVersions(page);
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(2000, 1500) });
  await page.locator('#generate-btn').click();
  const thumbs = page.locator('#design-history-strip .design-history-thumb');
  await expect(thumbs).toHaveCount(2, { timeout: 30_000 });

  await page.locator('#results-feng-shui-btn').click();
  const apply = page.locator('#feng-shui-apply-btn');
  await expect(apply).toHaveText(/Apply all to my room/);
  await apply.click();
  await expect(thumbs).toHaveCount(3, { timeout: 30_000 });

  // Both suggestions a picture can show, the most important first; not the habit.
  const applied = seen.predictions.at(-1);
  expect(applied.version).toBe('google/nano-banana');
  expect(applied.input.prompt).toMatch(/^Turn the sofa so it faces the doorway\. Add a tall fiddle-leaf fig in a white ceramic pot\./);
  expect(applied.input.prompt).toContain('Keep the room itself exactly as it is');
  expect(applied.input.prompt).not.toContain('Shoes by the door');
  await saveToMyDesigns(page);
  await expect.poll(() => seen.designSaves.at(-1)?.sourceType).toBe('feng-shui');

  // Again, with nothing typed: the same suggestions, on the same model.
  await page.locator('#regenerate-btn').click();
  await expect(thumbs).toHaveCount(4, { timeout: 30_000 });
  const again = seen.predictions.at(-1);
  expect(again.version).toBe('google/nano-banana');
  expect(again.input.prompt).toBe(applied.input.prompt);
  await saveToMyDesigns(page);
  await expect.poll(() => seen.designSaves.length).toBe(2);
  expect(seen.designSaves.at(-1).sourceType).toBe('feng-shui');
  expect(seen.clientErrors).toEqual([]);
});

test('on a reload, the header shows who is signed in at once, without waiting for the server', async ({ page }) => {
  await signIn(page);
  const seen = await mockBackend(page);
  seen.credits = 7;
  await page.goto('/');
  // The first visit asks the server; it remembers the config and the credits.
  await expect(page.locator('#user-menu')).toBeVisible();
  await expect(page.locator('#tokens-count')).toHaveText('7');

  // Now the server is slow to answer anything.
  const slow = (pattern) => page.route(pattern, async (route) => {
    await new Promise((r) => setTimeout(r, 4000));
    await route.fallback();
  });
  await slow(/\/api\/config$/);
  await slow(/\/api\/credits$/);
  await slow(/\/api\/subscription$/);
  await page.reload();
  // Signed in and with the last credits well before the server answers: no Sign in button, no "0 tokens".
  await expect(page.locator('#user-menu')).toBeVisible({ timeout: 1000 });
  await expect(page.locator('#auth-buttons')).toBeHidden();
  await expect(page.locator('#tokens-count')).toHaveText('7');
  // And once it does answer, the header takes what it says.
  seen.credits = 6;
  await page.reload();
  await expect(page.locator('#tokens-count')).toHaveText('6', { timeout: 10_000 });
  expect(seen.clientErrors).toEqual([]);
});

test('a signed-in user can publish a link, copy it, and take it down', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await signIn(page);
  const seen = await mockBackend(page);
  await generateOnce(page);

  await page.locator('#share-design-btn').click();
  await expect(page.locator('#share-preview')).toHaveAttribute('src', /^blob:/);
  // Says plainly what creating a link means, before it is created.
  await expect(page.locator('#share-link-create .share-note')).toContainText('Anyone with the link can see');
  await page.locator('#share-create-link-btn').click();

  const link = page.locator('#share-link-url');
  await expect(link).toHaveValue(/\/s\/AbCdEfGhJkLm$/);
  await expect(page.locator('#share-create-link-btn')).toBeHidden();

  // What was uploaded: the card, and a 1200x630 preview image. Both JPEG.
  expect(seen.shareUploads.length).toBe(1);
  const upload = seen.shareUploads[0];
  expect(Object.keys(upload).sort(), 'nothing but the two composed images is sent').toEqual(['card', 'og']);
  const dims = await page.evaluate(async ({ card, og }) => {
    const size = (src) => new Promise((resolve) => { const i = new Image(); i.onload = () => resolve([i.naturalWidth, i.naturalHeight]); i.src = src; });
    return { card: await size(card), og: await size(og) };
  }, upload);
  expect(upload.card).toMatch(/^data:image\/jpeg;base64,/);
  expect(upload.og).toMatch(/^data:image\/jpeg;base64,/);
  expect(dims.og).toEqual([1200, 630]);
  expect(dims.card[0]).toBe(1080);

  await page.locator('#share-copy-link-btn').click();
  await expect(page.locator('#share-copy-link-btn')).toContainText('Copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/\/s\/AbCdEfGhJkLm$/);

  // The link also appears in the account's list, with its views.
  await page.locator('#share-my-links summary').click();
  await expect(page.locator('#share-my-links-summary')).toHaveText('Your shared links (1 of 10)');
  await expect(page.locator('.share-my-link-meta')).toContainText('3 views');

  await page.locator('#share-stop-current-btn').click();
  await expect(page.locator('#share-create-link-btn'), 'back to "Create a link"').toBeVisible();
  await expect(page.locator('.toast')).toContainText('Link taken down');
  await expect(page.locator('#share-my-links')).toBeHidden();
  expect(seen.revoked).toEqual(['DELETE']);
  expect(seen.unmocked).toEqual([]);
  expect(seen.clientErrors).toEqual([]);
});

test('creating a link without an account asks for one, and publishes nothing', async ({ page }) => {
  const seen = await mockBackend(page);
  await generateOnce(page);

  await page.locator('#share-design-btn').click();
  await page.locator('#share-create-link-btn').click();

  await expect(page.locator('#auth-modal')).toHaveClass(/show/);
  await expect(page.locator('#signup-form')).toBeVisible();
  await expect(page.locator('#share-modal')).not.toHaveClass(/show/);
  expect(seen.shareUploads).toEqual([]);
});

test('once the free design is used, the next step is a sign-up prompt with one-tap sign-in', async ({ page }) => {
  const seen = await mockBackend(page, { anonRemaining: 0 });
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(1600, 1200) });
  await expect(page.locator('#wizard-container')).toBeVisible();

  await page.locator('#generate-btn').click();

  await expect(page.locator('#auth-modal')).toHaveClass(/show/);
  await expect(page.locator('#signup-form')).toBeVisible();
  await expect(page.locator('[data-oauth-provider="google"]')).toBeVisible();
  await expect(page.locator('[data-oauth-provider="apple"]'), 'only configured providers are offered').toBeHidden();
  expect(seen.predictions, 'no generation is started for a visitor with none left').toEqual([]);

  // The photo they chose is still there behind the prompt.
  await page.locator('#close-modal-btn').click();
  await expect(page.locator('#wizard-container')).toBeVisible();
});

test('signed out, with pre-signup designs off (the default), Generate asks for an account and starts nothing', async ({ page }) => {
  const seen = await mockBackend(page, { anonEnabled: false });
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(1600, 1200) });
  await expect(page.locator('#wizard-container')).toBeVisible();

  await page.locator('#generate-btn').click();

  await expect(page.locator('#auth-modal')).toHaveClass(/show/);
  await expect(page.locator('#signup-form')).toBeVisible();
  expect(seen.predictions, 'no generation is started while signed out').toEqual([]);
});

test('signed out, the header has one Sign in button, and the form links to creating an account and back', async ({ page }) => {
  await mockBackend(page, { anonEnabled: false });
  await page.goto('/');
  const buttons = page.locator('#auth-buttons button');
  await expect(buttons).toHaveCount(1);
  await expect(page.locator('#login-btn')).toHaveText('Sign in');
  await expect(page.locator('#login-btn')).toBeEnabled();

  await page.locator('#login-btn').click();
  await expect(page.locator('#auth-modal-title')).toHaveText('Sign in');
  await expect(page.locator('#login-form')).toBeVisible();
  await expect(page.locator('#auth-switch-text')).toHaveText('New here?');

  await page.locator('#auth-switch-btn').click();
  await expect(page.locator('#auth-modal-title')).toHaveText('Create an account');
  await expect(page.locator('#signup-form')).toBeVisible();
  await expect(page.locator('#auth-switch-btn')).toHaveText('Sign in');

  await page.locator('#auth-switch-btn').click();
  await expect(page.locator('#login-form')).toBeVisible();
});

// Where the image shows on screen, and its pixel size.
const shownImage = (page, sel) => page.locator(`#design-carousel ${sel}`).first().evaluate((img) => {
  const box = img.getBoundingClientRect();
  const s = Math.min(box.width / img.naturalWidth, box.height / img.naturalHeight);
  const w = img.naturalWidth * s, h = img.naturalHeight * s;
  return { naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight, left: Math.round(box.left + (box.width - w) / 2), top: Math.round(box.top + (box.height - h) / 2), width: Math.round(w), height: Math.round(h) };
});

test('a result in a slightly different shape is trimmed to the photo, so before and after line up', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  // 4:3 photo; the model answers 1184x864 (Nano Banana's sizes aren't exactly 4:3).
  await mockBackend(page, { resultSize: [1184, 864] });
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(2000, 1500) });
  await page.locator('#generate-btn').click();
  const generated = page.locator('#design-carousel .generated-image').first();
  await expect(generated).toHaveAttribute('src', /^data:image\/jpeg;base64,/, { timeout: 30_000 });
  await expect.poll(() => generated.evaluate((img) => img.naturalWidth)).toBe(2000);

  const after = await shownImage(page, '.generated-image');
  const before = await shownImage(page, '.original-image');
  expect(after.naturalHeight).toBe(1500);
  expect(after, 'the after shows exactly over the before').toEqual({ ...before, naturalWidth: 2000, naturalHeight: 1500 });
});

test('the view stays put from version to version, even when a model returns another shape', async ({ page }) => {
  // A tablet: the layout is fitted to the picture there (on desktop the frame is fixed).
  await page.setViewportSize({ width: 820, height: 1180 });
  // A square from a 4:3 photo: too different to trim, so it's shown as it came.
  await mockBackend(page, { resultSize: [1024, 1024] });
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(2000, 1500) });
  await page.locator('#generate-btn').click();
  const generated = page.locator('#design-carousel .generated-image').first();
  await expect(generated).toHaveAttribute('src', RESULT_URL, { timeout: 30_000 });
  await expect.poll(() => generated.evaluate((img) => img.naturalWidth)).toBe(1024);

  // The view with the square version on screen...
  const layout = () => page.evaluate(() => ({
    frame: JSON.stringify(document.querySelector('#design-carousel .image-reveal-container').getBoundingClientRect()),
    panel: document.querySelector('#results-section').style.getPropertyValue('--re-panel-w'),
    header: document.querySelector('#results-section').className,
  }));
  const withVersion = await layout();
  const before = await shownImage(page, '.original-image');
  expect(Math.abs(before.width / before.height - 4 / 3), 'the photo keeps its shape').toBeLessThan(0.01);

  // ...is the view with the original on screen: sized from the photo.
  await page.locator('#design-history-strip .design-history-thumb').first().click();
  await expect(generated).not.toHaveAttribute('src', RESULT_URL);
  await page.waitForTimeout(300);
  expect(await layout()).toEqual(withVersion);
});

test('an uncaught browser error is reported to the server', async ({ page }) => {
  const seen = await mockBackend(page);
  await page.goto('/');
  await page.waitForLoadState('networkidle');

  await page.evaluate(() => {
    setTimeout(() => { throw new Error('smoke-test failure for jane@example.com'); }, 0);
  });

  await expect.poll(() => seen.clientErrors.length).toBe(1);
  const report = seen.clientErrors[0];
  expect(report.kind).toBe('error');
  expect(report.path).toBe('/');
  expect(report.message).toContain('smoke-test failure');
  expect(report.message, 'personal details are stripped before sending').not.toContain('jane@example.com');
});

test('the refine box says what its button will do, and which version it starts from', async ({ page }) => {
  const seen = await mockBackend(page);
  await generateOnce(page);
  const box = page.locator('#refinement-input');
  const button = page.locator('#regenerate-btn');
  // Empty box: another take of the version on screen (src/variations.js).
  await expect(button).toHaveText(/Another take/);

  await box.fill('Use warmer, cozier colors.');
  await expect(button).toHaveText(/Apply change/);
  await box.fill('');
  await expect(button).toHaveText(/Another take/);
  expect(seen.predictions.length, 'typing never starts a generation').toBe(1);

  // Picking an earlier version says the next change starts from it.
  await expect(page.locator('#refinement-base')).toBeHidden();
  await page.locator('#design-history-strip .design-history-thumb').first().click();
  await expect(page.locator('#refinement-base')).toBeVisible();
  await expect(page.locator('#refinement-base')).toContainText('original photo');
  await page.locator('#refinement-base-latest').click();
  await expect(page.locator('#refinement-base')).toBeHidden();
});

test('a premium gate names the blocked action, and checkout brings them back to it', async ({ page }) => {
  await signIn(page);
  const seen = await mockBackend(page);
  await generateOnce(page);
  await expect(page).toHaveURL(/\/result/);

  // They type a change, then try to switch on premium with no tokens.
  await page.locator('#refinement-input').fill('Add art to the walls.');
  await page.locator('#default-model-toggle-results').locator('xpath=..').click({ force: true });
  const sheet = page.locator('#buy-tokens-modal');
  await expect(sheet).toBeVisible();
  await expect(page.locator('#upgrade-title')).toHaveText('Generate with the premium model');
  await expect(page.locator('#upgrade-blocked')).toContainText("You don't have any premium designs left");
  await expect(page.locator('#upgrade-cost')).toContainText('Tokens start at 39¢ each');
  await expect(page.locator('#upgrade-next')).toContainText('come straight back to this design');
  await expect(sheet.locator('[data-option="tokens"]')).toHaveClass(/is-recommended/);

  // Buy a pack. The fake checkout returns at once, as Stripe's success page would.
  await page.locator('.token-pack[data-pack="10"]').click();
  await expect(page).toHaveURL(/\/result$/, { timeout: 15_000 }); // query stripped after handling
  expect(seen.checkouts).toEqual([{ pack: '10', return_to: '/result' }]);

  // Back on the same design, premium on, their change put back, one tap to run.
  await expect(page.locator('#design-carousel .generated-image').first()).toHaveAttribute('src', /^data:image\//, { timeout: 15_000 });
  await expect(page.locator('#refinement-input')).toHaveValue('Add art to the walls.');
  await expect(page.locator('#default-model-toggle-results')).toBeChecked();
  const toast = page.locator('.toast').filter({ hasText: '10 premium designs added. Premium is on.' });
  await expect(toast).toBeVisible({ timeout: 15_000 });
  await expect(toast.locator('.toast-action')).toHaveText('Apply change');
  expect(seen.predictions.length, 'nothing paid runs until they tap').toBe(1);
});

test('/upgrade shows the prices to a signed-out visitor, and buying asks for an account first', async ({ page }) => {
  const seen = await mockBackend(page);
  await page.goto('/upgrade');
  await expect(page.locator('#buy-tokens-modal')).toBeVisible();
  await expect(page.locator('#upgrade-title')).toHaveText('Plans and pricing');
  await expect(page.locator('#upgrade-plan-price')).toHaveText('$19.99');
  await expect(page.locator('.upgrade-recommended:visible')).toHaveCount(0);

  await page.locator('#tokens-modal-subscribe-btn').click();
  await expect(page.locator('#signup-form')).toBeVisible();
  expect(seen.checkouts).toEqual([]);
});

/** A saved design as /api/designs returns it. */
function savedDesign(i, style) {
  return {
    id: `seed${i}`,
    imageUrl: RESULT_URL,
    prompt: `Redesign this room in a ${style} style`,
    model: 'flux',
    sourceType: 'room-design',
    metadata: { style },
    createdAt: new Date(Date.UTC(2026, 9, 1 + i)).toISOString(),
  };
}

test('the library asks a signed-out visitor to sign in, on every tab, and Escape closes it', async ({ page }) => {
  const seen = await mockBackend(page);
  await page.goto('/library/designs');
  const library = page.locator('#library-panel');
  await expect(library).toHaveClass(/show/);
  await expect(page.locator('#library-empty-title')).toHaveText('Sign in to see your library');
  await expect(page.locator('#library-tab-designs')).toHaveAttribute('aria-selected', 'true');

  await page.locator('#library-tab-plans').click();
  await expect(page).toHaveURL(/\/library\/plans$/);
  await expect(page.locator('#library-tab-plans')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#library-empty-title')).toHaveText('Sign in to see your library');
  // Arrow keys move between tabs.
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#library-tab-builds')).toBeFocused();
  await expect(page).toHaveURL(/\/library\/builds$/);

  await page.keyboard.press('Escape');
  await expect(library).not.toHaveClass(/show/);
  await expect(page).toHaveURL(/\/$/);

  await page.goto('/library/designs');
  await page.locator('#library-empty [data-library-action="signin"]').click();
  await expect(page.locator('#auth-modal')).toHaveClass(/show/);
  expect(seen.unmocked).toEqual([]);
});

test("a free account's designs are kept in the library, with the limit and a way to keep more", async ({ page }) => {
  // Wide enough for the header's account menu (a phone's results cover it).
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const seen = await mockBackend(page);
  await generateOnce(page);
  // Made, but not kept on the account until Save asks for it.
  await page.waitForTimeout(800);
  expect(seen.designSaves, 'generating saves nothing to the library').toHaveLength(0);
  await saveToMyDesigns(page);
  await expect.poll(() => seen.designSaves.length, { message: 'Save keeps it for a free account' }).toBe(1);
  await expect(page.locator('.toast').last()).toContainText('Saved to your designs');
  // Saved once: the menu says so, and offers it no more.
  await page.locator('#save-menu-btn').click();
  await expect(page.locator('#save-account-btn')).toBeDisabled();
  await expect(page.locator('#save-account-label')).toHaveText('Saved to my designs');
  await page.keyboard.press('Escape');
  await expect(page.locator('#save-menu-btn')).toBeFocused();

  await page.locator('#user-menu-btn').click();
  await page.locator('#my-designs-btn').click();
  await expect(page).toHaveURL(/\/library\/designs$/);
  const cards = page.locator('#library-grid .library-card:not(.library-card--skeleton)');
  await expect(cards).toHaveCount(1);
  await expect(page.locator('#library-status-text')).toHaveText('1 of 10 kept. Free accounts keep the latest 10 designs.');
  await expect(page.locator('#library-tab-designs .library-tab-count')).toHaveText(' 1');

  // A design opens its details in place; Back returns to the grid.
  await cards.first().click();
  await expect(page.locator('#my-designs-preview')).toBeVisible();
  await expect(page.locator('#library-grid')).toBeHidden();
  await page.locator('#my-designs-preview-close').click();
  await expect(cards.first()).toBeFocused();

  // Other tabs say what fills them.
  await page.locator('#library-tab-plans').click();
  await expect(page.locator('#library-empty-title')).toHaveText('No floor plans yet');
  await page.locator('#library-tab-designs').click();

  await page.locator('#library-status-upsell').click();
  await expect(page.locator('#buy-tokens-modal')).toBeVisible();
  await expect(page.locator('#upgrade-title')).toHaveText('Keep more of your designs');
  await expect(page.locator('#upgrade-blocked')).toContainText('Free accounts keep their latest 10 designs');
  // Escape belongs to the sheet once focus is in it (a frame after it opens).
  await expect(page.locator('#buy-tokens-modal :focus')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('#buy-tokens-modal')).toBeHidden();
  await expect(page.locator('#library-panel'), 'Escape closed only the sheet on top').toHaveClass(/show/);

  // Opening a design takes them to it, and the library steps aside.
  await cards.first().click();
  await page.locator('#my-designs-open-btn').click();
  await expect(page.locator('#library-panel')).not.toHaveClass(/show/);
  await expect(page).toHaveURL(/\/result\/d1$/);
  await expect(page.locator('#design-carousel .generated-image').first()).toBeVisible();
  expect(seen.unmocked).toEqual([]);
});

test('the library opens with no tab ringed, keeps one size from tab to tab, and asks before deleting in red', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await signIn(page);
  await mockBackend(page, { rooms: true, designs: [savedDesign(1, 'Japandi')] });
  await page.goto('/library/designs');
  await expect(page.locator('.library-card:not(.library-card--skeleton)')).toHaveCount(1);
  const sheet = page.locator('.library-sheet');
  await expect(sheet).toBeFocused(); // not the Rooms tab, which isn't the open one
  await page.keyboard.press('Shift+Tab');
  expect(await sheet.evaluate((el) => el.contains(document.activeElement)), 'Tab stays in the sheet').toBe(true);
  const size = () => sheet.evaluate((el) => `${el.offsetWidth}x${el.offsetHeight}`);
  const before = await size();
  await page.locator('#library-tab-plans').click();
  await expect(page.locator('#library-empty-title')).toHaveText('No floor plans yet');
  expect(await size()).toBe(before);

  await page.evaluate(() => { window.showConfirmDialog('Delete it?', 'Delete room', 'Delete'); });
  await expect(page.locator('#confirm-modal-confirm')).toHaveCSS('background-color', 'rgb(179, 55, 43)');
  await page.locator('#confirm-modal-cancel').click();
  await page.evaluate(() => { window.showConfirmDialog('Use it?', 'Use design', 'Use it'); });
  await expect(page.locator('#confirm-modal-confirm')).not.toHaveClass(/is-danger/);
});

test('search appears past twelve designs, filters as you type, and says when nothing matches', async ({ page }) => {
  await signIn(page);
  const styles = ['Japandi', 'Scandinavian', 'Industrial', 'Coastal', 'Bohemian', 'Mid-century', 'Minimal'];
  const designs = Array.from({ length: 14 }, (_, i) => savedDesign(i, styles[i % styles.length]));
  const seen = await mockBackend(page, { designs });
  await page.goto('/library/designs');
  const cards = page.locator('#library-grid .library-card:not(.library-card--skeleton)');
  await expect(cards).toHaveCount(14);
  await expect(page.locator('#library-status-text')).toContainText('14 saved from your plan');
  await expect(page.locator('#library-status-text')).toContainText('Nothing here is deleted');

  const search = page.locator('#library-search');
  await expect(search).toBeVisible();
  await search.fill('japandi');
  await expect(cards).toHaveCount(2);
  await search.fill('velvet');
  await expect(cards).toHaveCount(0);
  await expect(page.locator('#library-empty-title')).toHaveText('Nothing matches \u201cvelvet\u201d');
  await page.locator('#library-empty [data-library-action="clear-search"]').click();
  await expect(cards).toHaveCount(14);
  await expect(search).toBeFocused();
  expect(seen.unmocked).toEqual([]);
});

test('saved designs load a page at a time: the first at once, the next as the grid nears its end', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const styles = ['Japandi', 'Scandinavian', 'Industrial', 'Coastal', 'Bohemian', 'Mid-century'];
  const seen = await mockBackend(page, { designs: Array.from({ length: 60 }, (_, i) => savedDesign(i, styles[i % styles.length])) });
  const pages = [];
  page.on('request', (r) => { const u = new URL(r.url()); if (u.pathname === '/api/designs' && r.method() === 'GET' && u.searchParams.has('offset')) pages.push(`${u.searchParams.get('offset')}+${u.searchParams.get('limit')}`); });
  await page.goto('/library/designs');
  const cards = page.locator('#library-grid .library-card:not(.library-card--skeleton)');
  await expect(cards).toHaveCount(24);
  // The tab and the status line count all of them, not the page.
  await expect(page.locator('#library-tab-designs .library-tab-count')).toHaveText(' 60');
  expect(pages).toEqual(['0+24']);

  // Scrolled down, the rest arrive, added to the end; then nothing more is asked for.
  const body = page.locator('#library-tabpanel');
  const toEnd = () => body.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await toEnd();
  await expect(cards).toHaveCount(48);
  await toEnd();
  await expect(cards).toHaveCount(60);
  await expect(page.locator('#library-grid .list-end')).toHaveCount(0);
  await toEnd();
  await page.waitForTimeout(300);
  expect(pages).toEqual(['0+24', '24+24', '48+24']);
  // The newest first, each once.
  const ids = await cards.evaluateAll((els) => els.map((e) => e.dataset.designId));
  expect(new Set(ids).size).toBe(60);
  expect(ids[0]).toBe('seed0');
  expect(seen.unmocked).toEqual([]);
});

test('a search looks through every saved design, not only the pages read so far', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const designs = Array.from({ length: 50 }, (_, i) => savedDesign(i, i === 47 ? 'Velvet maximalist' : 'Japandi'));
  await mockBackend(page, { designs });
  await page.goto('/library/designs');
  const cards = page.locator('#library-grid .library-card:not(.library-card--skeleton)');
  await expect(cards).toHaveCount(24);
  await page.locator('#library-search').fill('velvet');
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toHaveAttribute('data-design-id', 'seed47');
  await page.locator('#library-search').fill('');
  await expect(cards).toHaveCount(50);
});

test('a page of designs that fails to load says so at the end of the grid, and Try again gets it', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const seen = await mockBackend(page, { designs: Array.from({ length: 30 }, (_, i) => savedDesign(i, 'Japandi')) });
  await page.goto('/library/designs');
  const cards = page.locator('#library-grid .library-card:not(.library-card--skeleton)');
  await expect(cards).toHaveCount(24);
  seen.designPageStatus = 500;
  await page.locator('#library-tabpanel').evaluate((el) => { el.scrollTop = el.scrollHeight; });
  const end = page.locator('#library-grid .list-end--failed');
  await expect(end).toContainText('Couldn’t load more designs.');
  await expect(cards).toHaveCount(24);
  seen.designPageStatus = 0;
  await end.getByRole('button', { name: 'Try again' }).click();
  await expect(cards).toHaveCount(30);
  await expect(page.locator('#library-grid .list-end')).toHaveCount(0);
});

test('"Use a saved design" loads a page at a time too, with placeholders while the next comes', async ({ page }) => {
  await signIn(page);
  const seen = await mockBackend(page, { designs: Array.from({ length: 30 }, (_, i) => savedDesign(i, 'Japandi')) });
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(2000, 1500) });
  await page.locator('#use-saved-overlay-btn').click();
  const cards = page.locator('#use-saved-grid .use-saved-card');
  await expect(cards).toHaveCount(24);
  seen.designPageDelay = 800;
  await page.locator('#use-saved-modal .modal-body').evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await expect(page.locator('#use-saved-grid [data-more]').first()).toBeAttached();
  await expect(cards).toHaveCount(30);
  await expect(page.locator('#use-saved-grid [data-more]')).toHaveCount(0);
  await cards.nth(29).click();
  await expect(page.locator('#use-saved-modal')).not.toHaveClass(/show/);
  expect(seen.unmocked).toEqual([]);
});

test('Shop this look searches stores for the style and items picked, and discloses affiliate links', async ({ page, context }) => {
  // Stores open in a new tab; answer them here so nothing leaves the test.
  await context.route(/amazon\.com|wayfair\.com|target\.com/, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<p>store</p>' }));
  const seen = await mockBackend(page, {
    shop: { enabled: true, retailers: [{ id: 'amazon', amazonTag: 'decorait-20' }, { id: 'wayfair' }, { id: 'target' }] },
  });
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(2000, 1500) });
  await expect(page.locator('#wizard-container')).toBeVisible();
  await expect(page.locator('#style-scandinavian')).toBeAttached();
  // The pickers sit in collapsed sections; choosing works the same either way.
  for (const id of ['#style-scandinavian', '#item-sofa', '#item-rug']) {
    await page.locator(id).evaluate((input) => input.click());
  }
  await page.locator('#generate-btn').click();
  await expect(page.locator('#design-carousel .generated-image').first()).toHaveAttribute('src', RESULT_URL, { timeout: 30_000 });

  // On a phone the results view is one screen; the list opens as a sheet.
  const shop = page.locator('#shop-look');
  await expect(shop).toBeHidden();
  await page.locator('#shop-look-btn').click();
  await expect(shop).toBeVisible();
  await expect(page.locator('#shop-look-close')).toBeFocused();
  await expect(page.locator('#shop-look-hint')).toContainText('The pieces you picked, in a Scandinavian style.');
  await expect(page.locator('.shop-look-item')).toHaveText(['Sofa', 'Rug']);
  const amazon = page.locator('.shop-look-row').first().locator('a[data-retailer="amazon"]');
  await expect(amazon).toHaveAttribute('href', 'https://www.amazon.com/s?k=scandinavian%20sofa&tag=decorait-20');
  await expect(amazon).toHaveAttribute('rel', 'sponsored noopener');
  await expect(page.locator('#shop-look-disclosure')).toBeVisible();

  const [store] = await Promise.all([page.waitForEvent('popup'), amazon.click()]);
  await expect(store).toHaveURL(/amazon\.com\/s\?k=scandinavian%20sofa/);

  await page.keyboard.press('Escape');
  await expect(shop).toBeHidden();
  await expect(page.locator('#shop-look-btn')).toBeFocused();

  // The original photo has nothing to shop; the list follows the version shown.
  await page.locator('#design-history-strip .design-history-thumb').first().click();
  await expect(page.locator('#shop-look-btn')).toBeHidden();

  // A refresh keeps the list with the design.
  await page.reload();
  await page.locator('#shop-look-btn').click({ timeout: 15_000 });
  await expect(page.locator('.shop-look-item')).toHaveText(['Sofa', 'Rug']);
  expect(seen.unmocked).toEqual([]);
});

test('with nothing picked, Shop this look offers pieces that carry the style, without a disclosure when no programme is set', async ({ page }) => {
  await mockBackend(page);
  await generateOnce(page); // the default style is Minimalist
  // The sheet never takes room from the picture.
  const box = await page.locator('#design-carousel .generated-image').first().boundingBox();
  expect(box?.height, 'the result keeps its height').toBeGreaterThan(200);
  await page.locator('#shop-look-btn').click();
  await expect(page.locator('#shop-look')).toBeVisible();
  await expect(page.locator('#shop-look-hint')).toHaveText('Pieces that carry the Minimalist look. These are store searches, not the exact pieces in the picture.');
  await expect(page.locator('.shop-look-item')).toHaveText(['Rug', 'Wall art', 'Floor lamp', 'Throw pillows', 'Planters']);
  await expect(page.locator('a[data-retailer="amazon"]').first()).toHaveAttribute('href', 'https://www.amazon.com/s?k=minimalist%20area%20rug');
  await expect(page.locator('#shop-look-disclosure')).toBeHidden();
});

const PIECES = [
  { type: 'sofa', description: 'cream boucle sofa', x: 0.7, y: 0.62 },
  { type: 'floor lamp', description: 'brass arc floor lamp', x: 0.88, y: 0.3 },
  { type: 'rug', description: 'round jute rug', x: 0.25, y: 0.85 },
];

test('Shop this look lists what is in the picture, with numbered markers on the version', async ({ page, context }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await context.route(/amazon\.com|wayfair\.com|target\.com/, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<p>store</p>' }));
  const seen = await mockBackend(page, { pieces: PIECES });
  await generateOnce(page);

  // The list is read from the picture once it's answered.
  await expect(page.locator('#shop-look-hint')).toHaveText('What’s in this picture. These are store searches for similar pieces, not the exact ones.');
  await expect(page.locator('.shop-look-item')).toHaveText(['1Cream boucle sofa', '2Brass arc floor lamp', '3Round jute rug']);
  await expect(page.locator('.shop-look-row').first().locator('a[data-retailer="amazon"]'))
    .toHaveAttribute('href', 'https://www.amazon.com/s?k=cream%20boucle%20sofa');
  expect(seen.pieceRequests).toHaveLength(1);
  expect(seen.pieceRequests[0].image).toMatch(/^data:image\/jpeg;base64,/);

  // One line until it's opened; opening it stays put from version to version.
  const toggle = page.getByRole('button', { name: 'Shop this look 3 pieces' });
  const list = page.locator('#shop-look-list');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(list).toBeHidden();
  await expect(page.locator('#shop-look-hint')).toBeHidden();
  await page.locator('#shop-look-title').click({ force: true }); // anywhere on the line
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(list).toBeVisible();
  await toggle.press('Enter');
  await expect(list).toBeHidden();

  // A marker per piece, where the model said it is.
  const markers = page.locator('#design-carousel .piece-marker');
  await expect(markers).toHaveCount(3);
  await expect(markers.first()).toHaveAttribute('aria-label', 'Cream boucle sofa: shop or change it');
  const img = await page.locator('#design-carousel .generated-image').first().boundingBox();
  const dot = await markers.first().boundingBox();
  const fit = await page.locator('#design-carousel .generated-image').first().evaluate((el) => getComputedStyle(el).objectFit);
  expect(['contain', 'cover']).toContain(fit);
  // The result is 4:3 like the photo; either fit puts the sofa right of the middle, low down.
  expect(dot.x + dot.width / 2).toBeGreaterThan(img.x + img.width * 0.6);
  expect(dot.y + dot.height / 2).toBeGreaterThan(img.y + img.height * 0.5);

  // Picking one opens its menu; Shop points to its row.
  await markers.first().click();
  const menu = page.locator('#piece-menu');
  await expect(menu).toBeVisible();
  await expect(menu.locator('.piece-menu-title')).toHaveText('Cream boucle sofa');
  await expect(markers.first()).toHaveAttribute('aria-expanded', 'true');
  await expect(menu.getByRole('button', { name: 'Shop' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(markers.first()).toBeFocused();
  await markers.first().click();
  await menu.getByRole('button', { name: 'Shop' }).click();
  await expect(menu).toBeHidden();
  const row = page.locator('.shop-look-row[data-row="piece-1"]');
  await expect(row).toHaveClass(/is-highlighted/);
  await expect(row.locator('a').first()).toBeFocused();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true'); // opened to show it

  // The original has none; the version gets them back without asking again.
  await page.locator('#design-history-strip .design-history-thumb').first().click();
  await expect(markers).toHaveCount(0);
  await page.locator('#design-history-strip .design-history-thumb').nth(1).click();
  await expect(markers).toHaveCount(3);
  await expect(list).toBeVisible();
  expect(seen.pieceRequests).toHaveLength(1);

  // A refresh keeps them with the design.
  await page.reload();
  await expect(page.locator('.shop-look-item').first()).toHaveText('1Cream boucle sofa', { timeout: 15_000 });
  await expect(markers).toHaveCount(3);
  expect(seen.pieceRequests).toHaveLength(1);
  expect(seen.unmocked).toEqual([]);
});

test('opening and closing Shop this look never moves the title or the photo', async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page);
  await mockBackend(page, { subscribed: true, rooms: true, pieces: PIECES });
  await page.setViewportSize({ width: 1440, height: 900 });
  await generateOnce(page);
  await expect(page.locator('#design-carousel .piece-marker')).toHaveCount(3);
  // Saved as a named room: no note beside the name.
  await saveToMyDesigns(page);
  await expect(page.locator('#save-status')).toHaveAttribute('data-state', 'saved');
  await expect(page.locator('#save-status')).toBeHidden();
  const toggle = page.locator('#shop-look-toggle');
  const place = () => page.evaluate(() => ['.results-header', '.results-display'].map((s) => {
    const b = document.querySelector(`#results-section ${s}`).getBoundingClientRect();
    return [b.left, b.top, b.width, b.height].map(Math.round).join(' ');
  }));
  const settle = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  for (const [width, height] of [[1440, 900], [1280, 720], [1200, 800], [1920, 1080]]) {
    await page.setViewportSize({ width, height });
    await settle();
    const size = `${width}x${height}`;
    const top = await place();
    expect(await page.evaluate(() => document.scrollingElement.scrollHeight - innerHeight), `${size} fits`).toBe(0);
    // Scrolled as far as it goes: the few pixels it used to have were the shift.
    await page.evaluate(() => scrollTo(0, 9999));
    await toggle.click();
    await settle();
    expect(await place(), `${size} opened`).toEqual(top);
    await page.evaluate(() => scrollTo(0, 9999));
    await settle();
    expect(await place(), `${size} opened and scrolled`).toEqual(top);
    await toggle.press('Enter');
    await settle();
    expect(await place(), `${size} closed`).toEqual(top);
  }
});

test('on a phone a marker opens the Shop sheet at its piece', async ({ page }) => {
  const seen = await mockBackend(page, { pieces: PIECES });
  await generateOnce(page);
  const markers = page.locator('#design-carousel .piece-marker');
  await expect(markers).toHaveCount(3);
  await expect(page.locator('#shop-look')).toBeHidden();
  await markers.nth(1).click();
  // On a phone the menu is a sheet at the bottom, in reach.
  const menu = page.locator('#piece-menu');
  await expect(menu).toHaveClass(/is-docked/);
  const box = await menu.boundingBox();
  expect(box.y + box.height).toBeGreaterThan(844 - 2);
  // The sign-up toast from the first design rises above it, not over it.
  const toast = await page.locator('.toast.show').first().boundingBox();
  if (toast) expect(toast.y + toast.height).toBeLessThanOrEqual(box.y);
  await menu.getByRole('button', { name: 'Shop' }).click();
  await expect(page.locator('#shop-look')).toBeVisible();
  await expect(page.locator('.shop-look-row[data-row="piece-2"]')).toHaveClass(/is-highlighted/);
  await expect(page.locator('.shop-look-row[data-row="piece-2"] a').first()).toBeFocused();
  expect(seen.unmocked).toEqual([]);
});

test('on a phone, a piece\'s sheet closes by its ✕ or a tap outside, and Swap… fits above the keyboard', async ({ browser }) => {
  // A small phone: what's left above a keyboard is short.
  const context = await browser.newContext({ viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true, baseURL: test.info().project.use.baseURL });
  const page = await context.newPage();
  await page.addInitScript(() => {
    const vv = new EventTarget();
    Object.assign(vv, { offsetTop: 0, offsetLeft: 0, scale: 1, width: 375, height: 667, pageTop: 0 });
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
    window.__keyboard = (h) => { vv.height = 667 - h; vv.dispatchEvent(new Event('resize')); };
  });
  await signIn(page);
  const seen = await mockBackend(page, { subscribed: true, pieces: PIECES });
  await generateOnce(page);
  const markers = page.locator('#design-carousel .piece-marker');
  const menu = page.locator('#piece-menu');
  const backdrop = page.locator('.piece-menu-backdrop');
  await expect(markers).toHaveCount(3);

  // ✕ closes it.
  await markers.first().tap();
  await expect(menu).toBeVisible();
  await expect(backdrop).toBeVisible();
  await menu.getByRole('button', { name: 'Close' }).tap();
  await expect(menu).toBeHidden();
  await expect(backdrop).toBeHidden();
  // So does a tap on the dimmed page, and the tap goes no further.
  await markers.first().tap();
  await expect(menu).toBeVisible();
  await page.mouse.click(187, 40);
  await expect(menu).toBeHidden();
  await expect(backdrop).toBeHidden();
  // And, like every other sheet, a drag down by its grabber.
  await markers.first().tap();
  await expect(menu.locator('.piece-menu-grabber')).toBeVisible();
  // Measured once it has finished sliding up.
  const grabber = async () => {
    await page.waitForTimeout(500);
    return menu.locator('.piece-menu-grabber').boundingBox();
  };
  let g = await grabber();
  await page.mouse.move(g.x + g.width / 2, g.y + 2);
  await page.mouse.down();
  for (let y = 20; y <= 200; y += 20) await page.mouse.move(g.x + g.width / 2, g.y + 2 + y);
  await page.mouse.up();
  await expect(menu).toBeHidden();
  await expect(backdrop).toBeHidden();
  // A small nudge springs back.
  await markers.first().tap();
  g = await grabber();
  await page.mouse.move(g.x + g.width / 2, g.y + 2);
  await page.mouse.down();
  await page.waitForTimeout(300);
  await page.mouse.move(g.x + g.width / 2, g.y + 12, { steps: 4 });
  await page.waitForTimeout(300);
  await page.mouse.up();
  await page.waitForTimeout(300);
  await expect(menu).toBeVisible();
  await menu.getByRole('button', { name: 'Close' }).tap();

  // Swap…: the ideas take the actions' place; no keyboard until the box is tapped.
  await markers.first().tap();
  await menu.getByRole('button', { name: 'Swap…' }).tap();
  await expect(menu.locator('.piece-menu-actions')).toBeHidden();
  await expect(menu.getByRole('button', { name: 'Back to the actions' })).toBeVisible();
  await expect(menu.locator('.piece-menu-input')).not.toBeFocused();
  // The ideas are one row.
  const tops = await menu.locator('.piece-menu-idea').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
  expect(new Set(tops).size).toBe(1);

  // Typing your own: everything fits between the top of the screen and the keyboard.
  await menu.locator('.piece-menu-input').tap();
  await page.evaluate(() => window.__keyboard(300));
  await expect(async () => {
    const m = await menu.boundingBox();
    expect(Math.round(m.y + m.height)).toBe(667 - 300);
    expect(m.y).toBeGreaterThanOrEqual(0);
    for (const sel of ['.piece-menu-title', '.piece-menu-idea', '.piece-menu-input', '.piece-menu-apply']) {
      const b = await menu.locator(sel).first().boundingBox();
      expect(b.y, sel).toBeGreaterThanOrEqual(m.y);
      expect(b.y + b.height, sel).toBeLessThanOrEqual(667 - 300);
    }
  }).toPass({ timeout: 2000 });
  // The keyboard opening doesn't close it.
  await expect(menu).toBeVisible();
  await menu.locator('.piece-menu-input').blur();
  await page.evaluate(() => window.__keyboard(0));

  // Back: the actions again.
  await menu.getByRole('button', { name: 'Back to the actions' }).tap();
  await expect(menu.locator('.piece-menu-actions')).toBeVisible();
  await expect(menu.locator('.piece-menu-form')).toBeHidden();
  // An idea is one tap.
  const runs = seen.predictions.length;
  await menu.getByRole('button', { name: 'Swap…' }).tap();
  await menu.locator('.piece-menu-idea').first().tap();
  await expect.poll(() => seen.predictions.length).toBe(runs + 1);
  await expect(menu).toBeHidden();
  await expect(backdrop).toBeHidden();
  await context.close();
});

test('a piece can be swapped, removed or kept from its marker, through the same region edit as Edit one thing', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const seen = await mockBackend(page, { subscribed: true, pieces: PIECES });
  let v = 0;
  await page.route(/\/replicate\/poll/, (route) => route.fulfill({ json: { id: 'pred_test_1', status: 'succeeded', output: [`${RESULT_URL}?v=${++v}`], savedDesignId: null } }));
  // Each "edit" is a different colour, so each result really changes the piece.
  await page.route(/replicate\.delivery\/test\/result\.png\?v=/, (route) => {
    const n = Number(new URL(route.request().url()).searchParams.get('v'));
    route.fulfill({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: makePng(800, 600, () => [(n * 70) % 255, 120, 200 - n * 20]) });
  });
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(2000, 1500) });
  await page.locator('#generate-btn').click();
  const thumbs = page.locator('#design-history-strip .design-history-thumb');
  await expect(thumbs).toHaveCount(2, { timeout: 30_000 });
  const markers = page.locator('#design-carousel .piece-marker');
  const menu = page.locator('#piece-menu');
  await expect(markers).toHaveCount(3);
  const lastPrediction = () => seen.predictions[seen.predictions.length - 1];

  // Swap: a one-tap idea, sent as a region change naming the piece.
  await markers.first().click();
  await menu.getByRole('button', { name: 'Swap…' }).click();
  await expect(menu.locator('.piece-menu-label')).toHaveText('Swap the sofa for');
  await expect(menu.locator('.piece-menu-idea')).toHaveText(['A more modern sofa', 'A more vintage sofa', 'A bolder-colored sofa', 'A lighter-colored sofa']);
  await expect(menu.locator('.piece-menu-input')).toBeFocused();
  const before = seen.predictions.length;
  await menu.locator('.piece-menu-idea').first().click();
  await expect(thumbs).toHaveCount(3, { timeout: 30_000 });
  expect(seen.predictions.length).toBe(before + 1);
  const swap = lastPrediction();
  expect(swap.version).toBe('google/nano-banana');
  expect(swap.input.prompt).toContain('Replace the cream boucle sofa with a more modern sofa.');
  // Painting the piece was a step of the run, not a mode left on.
  await expect(page.locator('#results-section')).not.toHaveClass(/is-region-editing/);
  await expect(page.locator('#design-carousel .mask-canvas')).toHaveCount(0);
  // The new version has its own pieces.
  await expect.poll(() => seen.pieceRequests.length).toBe(2);
  await expect(markers).toHaveCount(3);

  // Remove: the eraser gets a mask that covers the piece and nothing far from it.
  await markers.nth(1).click();
  await menu.getByRole('button', { name: 'Remove' }).click();
  await expect(thumbs).toHaveCount(4, { timeout: 30_000 });
  const erase = lastPrediction();
  expect(erase.version).toBe('bria/eraser');
  const lamp = PIECES[1];
  const [atLamp, farAway] = await page.evaluate(async ({ mask, lamp }) => {
    const img = new Image();
    img.src = mask;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const at = (x, y) => ctx.getImageData(Math.round(x * c.width), Math.round(y * c.height), 1, 1).data[0];
    return [at(lamp.x, lamp.y), at(0.1, 0.1)];
  }, { mask: erase.input.mask, lamp });
  expect(atLamp, 'the lamp is erased').toBeGreaterThan(200);
  expect(farAway, 'the rest of the room is kept').toBeLessThan(50);

  // Keep: the piece is named and kept; the instruction goes to the rest.
  await expect.poll(() => seen.pieceRequests.length).toBe(3);
  // The rug is left of the divider, on the "before" side, where its marker
  // is hidden: move the divider to show all of the version.
  await page.locator('#design-carousel .compare-handle').focus();
  await page.keyboard.press('Home');
  await markers.nth(2).click();
  await menu.getByRole('button', { name: 'Change the rest…' }).click();
  await expect(menu.locator('.piece-menu-label')).toHaveText('Keep the rug. Change the rest:');
  await expect(menu.locator('.piece-menu-ideas')).toBeHidden();
  await menu.locator('.piece-menu-input').fill('paint the walls sage');
  await menu.locator('.piece-menu-input').press('Enter');
  await expect(thumbs).toHaveCount(5, { timeout: 30_000 });
  const keep = lastPrediction();
  expect(keep.version).toBe('google/nano-banana');
  expect(keep.input.prompt).toContain('paint the walls sage');
  expect(keep.input.prompt).toContain('round jute rug');

  // The piece is already named, so nothing asks a model what was painted.
  expect(seen.unmocked.filter((call) => !call.endsWith('/api/subscription/usage'))).toEqual([]);
});

/** A mask as the model sends it: white inside [x0, x1) × [y0, y1) (fractions of the photo). */
function maskPng(x0, y0, x1, y1, w = 200, h = 150) {
  const png = makePng(w, h, (x, y) => (x >= x0 * w && x < x1 * w && y >= y0 * h && y < y1 * h ? [255, 255, 255] : [0, 0, 0]));
  return `data:image/png;base64,${png.toString('base64')}`;
}
const SEGMENTS = [
  { label: 'wall', png: maskPng(0, 0, 1, 0.5) },
  { label: 'sofa', png: maskPng(0.2, 0.55, 0.8, 0.9) },
  { label: 'pillow', png: maskPng(0.3, 0.55, 0.4, 0.65) },
  { label: 'pillow', png: maskPng(0.6, 0.55, 0.7, 0.65) },
];

/** Click a point of the result photo (fractions of the photo, not of its box). */
async function tapPhoto(page, x, y, { touch = false, hold = 0, photo = '#design-carousel .design-card .generated-image' } = {}) {
  const at = await page.evaluate(({ x, y, photo }) => {
    const img = document.querySelector(photo);
    const r = img.getBoundingClientRect();
    const cs = getComputedStyle(img);
    let sx = r.width / img.naturalWidth, sy = r.height / img.naturalHeight;
    if (cs.objectFit === 'contain') sx = sy = Math.min(sx, sy);
    if (cs.objectFit === 'cover') sx = sy = Math.max(sx, sy);
    const w = img.naturalWidth * sx, h = img.naturalHeight * sy;
    return { x: r.left + (r.width - w) / 2 + x * w, y: r.top + (r.height - h) / 2 + y * h };
  }, { x, y, photo });
  if (touch) await page.touchscreen.tap(at.x, at.y);
  else if (hold) {
    // A slow click: pressed, held still, let go.
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.waitForTimeout(hold);
    await page.mouse.up();
  } else await page.mouse.click(at.x, at.y);
}

/**
 * The classic results editor: "Edit one thing" in the header, its menu floating
 * by the photo (a sheet on phones). ?composer=classic gives it; the default is
 * the combined composer, where a tap on the photo selects and the refine box
 * changes what's selected.
 */
async function classicComposer(page) {
  await page.addInitScript(() => localStorage.setItem('decorait:composer', 'classic'));
}

/** Tap until the outlines have arrived and the tap selects `text` (the selection cleared each try). */
async function tapToSelect(page, x, y, text, opts) {
  const menu = page.locator('.region-menu');
  await expect(async () => {
    // The phone editor's sheet stays up with nothing selected (is-empty): nothing to clear then.
    if (await menu.isVisible() && !(await menu.evaluate((m) => m.classList.contains('is-empty')))) {
      await menu.getByRole('button', { name: 'Clear selection' }).click();
    }
    await tapPhoto(page, x, y, opts);
    await expect(menu.locator('.region-menu-picked')).toHaveText(text, { timeout: 1000 });
  }).toPass({ timeout: 10_000 });
}

test('in Edit one thing, a tap selects the thing under it, a second tap steps out to bigger things, and Remove erases just that', async ({ page }) => {
  test.setTimeout(90_000);
  await classicComposer(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const seen = await mockBackend(page, { subscribed: true, segments: SEGMENTS });
  let v = 0;
  await page.route(/\/replicate\/poll/, (route) => route.fulfill({ json: { id: 'pred_test_1', status: 'succeeded', output: [`${RESULT_URL}?v=${++v}`], savedDesignId: null } }));
  await page.route(/replicate\.delivery\/test\/result\.png\?v=/, (route) => route.fulfill({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: resultPng() }));
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(2000, 1500) });
  await page.locator('#generate-btn').click();
  const thumbs = page.locator('#design-history-strip .design-history-thumb');
  await expect(thumbs).toHaveCount(2, { timeout: 30_000 });
  expect(seen.segmentRequests, 'nothing is outlined until Edit one thing is on').toHaveLength(0);

  await page.locator('.results-header .region-select-btn').click();
  await expect(page.locator('#results-section')).toHaveClass(/is-region-editing/);
  // The outlines are asked for once, with a small JPEG of the version.
  // The walls first, then the furniture.
  await expect.poll(() => seen.segmentRequests.map((r) => r.set)).toEqual(['surfaces', 'things']);
  expect(seen.segmentRequests[0].image).toMatch(/^data:image\/jpeg;base64,/);

  const menu = page.locator('.region-menu');
  const picked = menu.locator('.region-menu-picked');
  // The outlines arrive in the background; the first tap that lands on one selects it.
  await tapToSelect(page, 0.35, 0.6, 'Selected: Pillow');
  // Again: all the pillows, then the sofa they sit on, then nothing.
  await tapPhoto(page, 0.35, 0.6);
  await expect(picked).toHaveText('Selected: All pillows');
  await tapPhoto(page, 0.35, 0.6);
  await expect(picked).toHaveText('Selected: Sofa');
  // Something else is added; undo takes it back off.
  await tapPhoto(page, 0.5, 0.2);
  await expect(picked).toHaveText('Selected: Sofa and wall');
  await menu.getByRole('button', { name: 'Undo last stroke' }).click();
  await expect(picked).toHaveText('Selected: Sofa');

  // Remove: the eraser gets the sofa's outline, not a box and not the wall.
  await menu.getByRole('button', { name: 'Remove it' }).click();
  await expect(thumbs).toHaveCount(3, { timeout: 30_000 });
  const erase = seen.predictions[seen.predictions.length - 1];
  expect(erase.version).toBe('bria/eraser');
  const [onSofa, onWall, besideSofa] = await page.evaluate(async (mask) => {
    const img = new Image();
    img.src = mask;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const at = (x, y) => ctx.getImageData(Math.round(x * c.width), Math.round(y * c.height), 1, 1).data[0];
    return [at(0.5, 0.75), at(0.5, 0.2), at(0.1, 0.75)];
  }, erase.input.mask);
  expect(onSofa, 'the sofa is erased').toBeGreaterThan(200);
  expect(onWall, 'the wall is kept').toBeLessThan(50);
  expect(besideSofa, 'the floor beside it is kept').toBeLessThan(50);
  expect(seen.unmocked.filter((call) => !call.endsWith('/api/subscription/usage'))).toEqual([]);
});

test('a free change to one thing on a wide photo goes back exactly where it was', async ({ page }) => {
  test.setTimeout(90_000);
  await classicComposer(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const seen = await mockBackend(page, { subscribed: true, segments: SEGMENTS });
  // The room, with the sofa where SEGMENTS has it, in any shape and color.
  const room = (w, h, sofa) => makePng(w, h, (x, y) => (x >= 0.2 * w && x < 0.8 * w && y >= 0.55 * h && y < 0.9 * h ? sofa : y < 0.5 * h ? [225, 222, 215] : [150, 120, 90]));
  const [BROWN, GREEN] = [[110, 70, 50], [30, 140, 60]];
  // First the room as it is, then the green sofa in the model's own 1344x768.
  let v = 0;
  await page.route(/\/replicate\/poll/, (route) => route.fulfill({ json: { id: 'pred_test_1', status: 'succeeded', output: [`${RESULT_URL}?v=${++v}`], savedDesignId: null } }));
  await page.route(/replicate\.delivery\/test\/result\.png\?v=/, (route) => route.fulfill({
    status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' },
    body: route.request().url().endsWith('v=1') ? room(1900, 1000, BROWN) : room(1344, 768, GREEN),
  }));
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: room(1900, 1000, BROWN) });
  await page.locator('#generate-btn').click();
  const thumbs = page.locator('#design-history-strip .design-history-thumb');
  await expect(thumbs).toHaveCount(2, { timeout: 30_000 });

  await page.locator('.results-header .region-select-btn').click();
  await tapToSelect(page, 0.5, 0.75, 'Selected: Sofa');
  const menu = page.locator('.region-menu');
  await menu.locator('[data-act="change"]').click();
  await menu.locator('.region-menu-input').fill('make it green velvet');
  await menu.locator('.region-menu-input').press('Enter');
  await expect(thumbs).toHaveCount(3, { timeout: 30_000 });

  // Sent in the model's shape (7:4), with none of the photo's detail lost.
  const sent = seen.predictions[seen.predictions.length - 1];
  expect(sent.version).toBe('google/nano-banana');
  const sentSize = await page.evaluate(async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    return [img.naturalWidth, img.naturalHeight];
  }, sent.input.image_input[0]);
  expect(sentSize).toEqual([1900, 1086]);

  // Back in the photo, the green sofa covers the brown one, no higher or lower.
  const generated = page.locator('#design-carousel .generated-image').first();
  const sofa = () => generated.evaluate(async (el) => {
    await el.decode();
    const c = document.createElement('canvas');
    c.width = el.naturalWidth;
    c.height = el.naturalHeight;
    const ctx = c.getContext('2d');
    ctx.drawImage(el, 0, 0);
    const px = ctx.getImageData(c.width / 2, 0, 1, c.height).data;
    const green = [];
    for (let y = 0; y < c.height; y++) if (px[y * 4 + 1] > px[y * 4] + 40) green.push(y);
    return { size: [c.width, c.height], top: green[0], bottom: green[green.length - 1] };
  });
  await expect.poll(async () => (await sofa()).top ?? -1).toBeGreaterThan(0);
  const at = await sofa();
  expect(at.size).toEqual([1900, 1000]);
  expect(Math.abs(at.top - 550), `top edge at ${at.top}`).toBeLessThanOrEqual(8);
  expect(Math.abs(at.bottom - 900), `bottom edge at ${at.bottom}`).toBeLessThanOrEqual(8);
});

test('on a phone, a finger tap selects too', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, baseURL: test.info().project.use.baseURL });
  const page = await context.newPage();
  await classicComposer(page);
  await signIn(page);
  const seen = await mockBackend(page, { subscribed: true, segments: SEGMENTS });
  await generateOnce(page);
  await page.locator('.results-header .region-select-btn').tap();
  await expect.poll(() => seen.segmentRequests.length).toBe(2);
  const picked = page.locator('.region-menu .region-menu-picked');
  await tapToSelect(page, 0.65, 0.6, 'Selected: Pillow', { touch: true });
  await tapPhoto(page, 0.65, 0.6, { touch: true });
  await expect(picked).toHaveText('Selected: All pillows');
  expect(seen.clientErrors).toEqual([]);
  await context.close();
});

/** One finger, pressed at (x0, y0), moved to (x1, y1) in `steps` moves `ms` apart, and lifted (client px). */
async function touchDrag(page, [x0, y0], [x1, y1], { steps = 6, ms = 4 } = {}) {
  const cdp = await page.context().newCDPSession(page);
  const at = (t) => [{ x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t, id: 1 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) });
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(i / steps) });
    await page.waitForTimeout(ms);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

/** One finger along a path of [x, y] points (client px), 10 moves per leg, 16ms apart. */
async function touchPath(page, points) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type, [x, y]) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] });
  await send('touchStart', points[0]);
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1];
    const [bx, by] = points[i];
    for (let k = 1; k <= 10; k++) {
      await send('touchMove', [ax + (bx - ax) * k / 10, ay + (by - ay) * k / 10]);
      await page.waitForTimeout(16);
    }
  }
  await send('touchEnd', points[points.length - 1]);
  await cdp.detach();
}

/** Two fingers either side of (cx, cy), spread from `from` px apart to `to` px apart. */
async function touchPinch(page, cx, cy, from, to, steps = 8) {
  const cdp = await page.context().newCDPSession(page);
  const at = (d) => [{ x: cx - d / 2, y: cy, id: 1 }, { x: cx + d / 2, y: cy, id: 2 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(from) });
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(from + (to - from) * i / steps) });
    await page.waitForTimeout(16);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

test('on a phone, Edit one thing is a full-screen editor: nothing scrolls, a quick stroke paints, two fingers zoom', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, baseURL: test.info().project.use.baseURL });
  const page = await context.newPage();
  await classicComposer(page);
  await signIn(page);
  const seen = await mockBackend(page, { subscribed: true, segments: SEGMENTS });
  await generateOnce(page);
  await page.locator('.results-header .region-select-btn').tap();

  // The whole screen: the photo on its stage, the bar above it and the
  // sheet below, with how to select and the brush sizes before anything is.
  await expect(page.locator('html')).toHaveClass(/editor-focus/);
  const stage = await page.locator('#results-section').boundingBox();
  expect(stage).toEqual({ x: 0, y: 0, width: 390, height: 844 });
  await expect(page.locator('.focus-bar')).toBeVisible();
  const menu = page.locator('.region-menu');
  await expect(menu).toBeVisible();
  await expect(menu).toHaveClass(/is-empty/);
  await expect(menu.locator('.region-menu-empty-text')).toBeVisible();
  await expect(menu.getByRole('radio', { name: 'Small brush' })).toBeVisible();
  const photo = page.locator('#design-carousel .generated-image').first();
  const before = await photo.boundingBox();

  // A quick up-and-down stroke is paint, not a scroll, and the photo doesn't move.
  await touchDrag(page, [before.x + before.width * 0.3, before.y + before.height * 0.3], [before.x + before.width * 0.35, before.y + before.height * 0.7], { steps: 6, ms: 2 });
  await expect(menu).not.toHaveClass(/is-empty/);
  await expect(menu.getByRole('button', { name: 'Remove it' })).toBeVisible();
  expect(await page.evaluate(() => scrollY)).toBe(0);
  expect(await photo.boundingBox()).toEqual(before);

  // Two fingers zoom in around where they are; the readout zooms back out.
  await touchPinch(page, before.x + before.width / 2, before.y + before.height / 2, 80, 240);
  const zoom = page.locator('.focus-bar-zoom');
  await expect(zoom).toBeVisible();
  await expect(zoom).toContainText('3.0×');
  expect((await photo.boundingBox()).width).toBeGreaterThan(before.width * 2.5);
  expect(await page.evaluate(() => scrollY)).toBe(0);
  // Zoomed in, the brush is finer on the photo, and a tap still selects.
  await tapPhoto(page, 0.5, 0.75, { touch: true });
  await expect(menu.locator('.region-menu-picked')).toHaveText(/Sofa/, { timeout: 10_000 });
  await zoom.tap();
  await expect(zoom).toBeHidden();
  expect(await photo.boundingBox()).toEqual(before);

  // Done: back to the result as it was, and the page is a page again.
  await page.locator('.focus-bar-done').tap();
  await expect(page.locator('html')).not.toHaveClass(/editor-focus/);
  await expect(menu).toBeHidden();
  await expect(page.locator('.results-header .region-select-btn')).toBeVisible();
  expect(seen.clientErrors).toEqual([]);
  await context.close();
});

test('on a phone, the before/after divider follows a sideways drag even when the finger drifts down', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, baseURL: test.info().project.use.baseURL });
  const page = await context.newPage();
  await signIn(page);
  const seen = await mockBackend(page, { subscribed: true });
  await generateOnce(page);
  const frame = page.locator('#design-carousel .compare-container').first();
  // The fix itself: the browser may not claim the gesture to scroll. With
  // pan-y, iOS Safari took over (and cancelled the drag) as soon as a finger
  // drifted down, even with nothing to scroll. Synthetic touches skip the
  // browser's gesture handling, so this is checked directly.
  expect(await frame.evaluate((el) => getComputedStyle(el).touchAction)).toBe('none');
  expect(await frame.locator('.compare-handle').evaluate((el) => getComputedStyle(el).touchAction)).toBe('none');
  const box = await frame.boundingBox();
  const position = () => frame.evaluate((el) => el._comparePosition);
  const y = box.y + box.height * 0.4;
  // A thumb on the line (anywhere else on the photo brushes) settles a
  // little downward first, then slides right, drifting down.
  const x0 = box.x + box.width * 0.5 + 12;
  await touchPath(page, [[x0, y], [x0 + 3, y + 14], [box.x + box.width * 0.85, y + 70]]);
  expect(await position()).toBeGreaterThan(80);
  // And back again, settling upward first this time.
  const handle = await frame.locator('.compare-handle').boundingBox();
  const hx = handle.x + handle.width / 2;
  await touchPath(page, [[hx, y], [hx - 3, y - 14], [box.x + box.width * 0.1, y - 60]]);
  expect(await position()).toBeLessThan(15);
  expect(seen.clientErrors).toEqual([]);
  await context.close();
});

test('on a phone, going back from the results starts at the top of the page, by the Back button or the browser', async ({ page }) => {
  await signIn(page);
  await mockBackend(page, { subscribed: true });
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(2000, 1500) });
  for (const back of ['button', 'browser']) {
    // Generate is pressed from far down the options, with the styles open.
    const more = page.locator('#style-more-btn');
    if (await more.getAttribute('aria-expanded') !== 'true') await more.click();
    await expect(page.locator('#style-options')).toBeVisible();
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight }));
    expect(await page.evaluate(() => window.scrollY), `scrolled down before ${back}`).toBeGreaterThan(300);
    await page.locator('#generate-btn').click();
    await expect(page).toHaveURL(/\/result/, { timeout: 30_000 });
    await expect(page.locator('#design-carousel .generated-image').first()).toBeVisible({ timeout: 30_000 });
    if (back === 'button') await page.locator('#back-to-options-btn').click();
    else await page.goBack();
    await expect(page).toHaveURL(/\/design$/);
    await expect(page.locator('#results-section')).toBeHidden();
    await expect.poll(() => page.evaluate(() => window.scrollY), { message: `back by the ${back}` }).toBe(0);
  }
});

test('a phone on its side: generating and the results are one screen too, with nothing to scroll', async ({ browser }) => {
  test.setTimeout(90_000);
  for (const [width, height] of [[844, 390], [667, 375], [568, 320]]) {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true, baseURL: test.info().project.use.baseURL });
    const page = await context.newPage();
    await signIn(page);
    await mockBackend(page, { subscribed: true, pieces: PIECES });
    let hold = true;
    await page.route(/\/replicate\/poll/, async (route) => {
      while (hold) await new Promise((r) => setTimeout(r, 50));
      await route.fallback();
    });
    await page.goto('/');
    await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(2000, 1500) });
    await page.locator('#generate-btn').click();
    const still = async (when) => {
      const at = `${width}x${height}, ${when}`;
      const b = await page.evaluate(() => {
        const r = document.getElementById('results-section').getBoundingClientRect();
        window.scrollTo(0, 99999);
        return { top: Math.round(r.top), bottom: Math.round(r.bottom), h: innerHeight, scrolled: scrollY };
      });
      expect(b, at).toEqual({ top: 0, bottom: b.h, h: b.h, scrolled: 0 });
      for (const sel of ['#back-to-options-btn', '#save-menu-btn', '#design-carousel .design-card', '#refinement-input', '#regenerate-btn']) {
        const r = await page.locator(`#results-section ${sel}`).first().boundingBox();
        expect(r.y, `${sel} at ${at}`).toBeGreaterThanOrEqual(0);
        expect(r.y + r.height, `${sel} at ${at}`).toBeLessThanOrEqual(b.h + 1);
        expect(r.x + r.width, `${sel} at ${at}`).toBeLessThanOrEqual(width + 1);
      }
    };
    await expect(page.locator('#results-section')).toBeVisible();
    await still('generating');
    hold = false;
    await expect(page.locator('#design-carousel .generated-image').first()).toHaveAttribute('src', RESULT_URL, { timeout: 30_000 });
    await still('with a result');
    const strip = await page.locator('#design-history').boundingBox();
    expect(strip.y + strip.height, `the versions at ${width}x${height}`).toBeLessThanOrEqual(height + 1);
    // The button's words fit it, even on the smallest phone.
    expect(await page.locator('#regenerate-btn span').evaluate((s) => s.scrollWidth <= s.clientWidth + 1)).toBe(true);
    await context.close();
  }
});

test('on a phone, the results are a screen of their own: over the app header, filling the window, and nothing scrolls', async ({ page }) => {
  await signIn(page);
  await mockBackend(page, { subscribed: true, rooms: true, pieces: PIECES });
  await generateOnce(page);
  const box = () => page.evaluate(() => {
    const r = document.getElementById('results-section').getBoundingClientRect();
    return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), h: innerHeight, w: innerWidth };
  });
  const b = await box();
  expect(b).toEqual({ top: 0, bottom: b.h, left: 0, right: b.w, h: b.h, w: b.w });
  // The app header is behind it: the results' own bar is what's on top.
  const onTop = await page.evaluate(() => document.elementFromPoint(innerWidth - 20, 20)?.closest('#results-section, header')?.tagName);
  expect(onTop).toBe('SECTION');
  // A swipe or a wheel goes nowhere.
  await page.mouse.move(195, 400);
  await page.mouse.wheel(0, 600);
  await page.evaluate(() => window.scrollTo(0, 500));
  expect(await page.evaluate(() => [window.scrollY, getComputedStyle(document.documentElement).overflowY])).toEqual([0, 'hidden']);
  // The bar, the photo and the composer are all inside the window.
  for (const sel of ['#back-to-options-btn', '#save-menu-btn', '#design-carousel .generated-image', '#regenerate-btn']) {
    const r = await page.locator(`#results-section ${sel}`).first().boundingBox();
    expect(r.y, sel).toBeGreaterThanOrEqual(0);
    expect(r.y + r.height, sel).toBeLessThanOrEqual(b.h);
  }
  // Back leaves it, and the page scrolls again.
  await page.locator('#back-to-options-btn').click();
  await expect(page.locator('#results-section')).toBeHidden();
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).overflowY)).not.toBe('hidden');
});

test('on a phone, the results\' Light menu opens over the results, and a tap on one works', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, baseURL: test.info().project.use.baseURL });
  const page = await context.newPage();
  await signIn(page);
  const seen = await mockBackend(page, { subscribed: true });
  await generateOnce(page);
  const runs = seen.predictions.length;
  // What's on top at a point is what a tap reaches.
  const onTop = (loc) => loc.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!hit && el.contains(hit);
  });

  await page.locator('#results-light-btn').tap();
  const light = page.locator('.light-menu');
  await expect(light).toBeVisible();
  const first = light.locator('.light-menu-item').first();
  expect(await onTop(first)).toBe(true);
  await first.tap();
  await expect(light).toBeHidden();
  // The relight starts.
  await expect.poll(() => seen.predictions.length).toBe(runs + 1);
  expect(seen.predictions.at(-1).input.prompt).toContain('Relight this room');
  await context.close();
});

test('on a phone, the keyboard never covers the box being typed in: Change it… and the Quick edit box sit above it', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, baseURL: test.info().project.use.baseURL });
  const page = await context.newPage();
  // A browser's keyboard can't be opened here: stand in for the visual
  // viewport, which shrinks by the keyboard's height when it opens (and, as
  // on iOS at times, the page under the fixed sheet doesn't move).
  await page.addInitScript(() => {
    const vv = new EventTarget();
    Object.assign(vv, { offsetTop: 0, offsetLeft: 0, scale: 1, width: 390, height: 844, pageTop: 0 });
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
    window.__keyboard = (h) => { vv.height = 844 - h; vv.dispatchEvent(new Event('resize')); };
  });
  await signIn(page);
  await mockBackend(page, { subscribed: true, segments: SEGMENTS });
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(1200, 1600) });
  await page.locator('#wizard-quick-edit-btn').tap();

  // The whole-room box first.
  const box = page.locator('.quick-edit-composer');
  await page.locator('#quick-edit-input').tap();
  await page.evaluate(() => window.__keyboard(336));
  await expect(async () => {
    const b = await box.boundingBox();
    expect(Math.round(b.y + b.height)).toBe(844 - 336);
  }).toPass({ timeout: 2000 });
  await page.locator('#quick-edit-input').blur();
  await page.evaluate(() => window.__keyboard(0));
  await expect(async () => {
    const b = await box.boundingBox();
    expect(Math.round(b.y + b.height)).toBe(844);
  }).toPass({ timeout: 2000 });

  // Change it…: the sheet, with its input, sits on the keyboard.
  await tapToSelect(page, 0.5, 0.75, 'Selected: Sofa', { touch: true, photo: '#room-preview' });
  const menu = page.locator('.region-menu');
  await menu.locator('[data-act="change"]').tap();
  const input = menu.locator('.region-menu-input');
  await input.tap();
  await page.evaluate(() => window.__keyboard(336));
  await expect(async () => {
    const m = await menu.boundingBox();
    expect(Math.round(m.y + m.height)).toBe(844 - 336);
    const i = await input.boundingBox();
    expect(i.y + i.height).toBeLessThanOrEqual(844 - 336);
    expect(i.y).toBeGreaterThanOrEqual(0);
  }).toPass({ timeout: 2000 });
  // The photo shrinks into the space above the sheet, all of it in view;
  // the brush tools make way while typing.
  await expect(menu.locator('.region-menu-tools')).toBeHidden();
  await expect(async () => {
    const m = await menu.boundingBox();
    const shown = await page.locator('#room-preview').evaluate((img) => {
      const r = img.getBoundingClientRect();
      const k = Math.min(r.width / img.naturalWidth, r.height / img.naturalHeight);
      const h = img.naturalHeight * k;
      return { top: r.top + (r.height - h) / 2, bottom: r.top + (r.height + h) / 2 };
    });
    expect(shown.bottom).toBeLessThanOrEqual(m.y + 1);
    expect(shown.top).toBeGreaterThanOrEqual(40);
  }).toPass({ timeout: 2000 });
  // The keyboard closes (Done, or a tap off the box): back on the bottom.
  await input.blur();
  await page.evaluate(() => window.__keyboard(0));
  await expect(async () => {
    const m = await menu.boundingBox();
    expect(Math.round(m.y + m.height)).toBe(844);
  }).toPass({ timeout: 2000 });
  await expect(menu.locator('.region-menu-tools')).toBeVisible();
  await context.close();
});

test('on a phone, Quick edit puts the photo on a full-screen stage that zooms, and the page never scrolls', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, baseURL: test.info().project.use.baseURL });
  const page = await context.newPage();
  await signIn(page);
  await mockBackend(page, { subscribed: true, segments: SEGMENTS });
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(1200, 1600) });
  await page.locator('#wizard-quick-edit-btn').tap();
  expect(await page.locator('#wizard-container').boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 });
  const photo = page.locator('#room-preview');
  const shown = await photo.evaluate((img) => {
    const r = img.getBoundingClientRect();
    const k = Math.min(r.width / img.naturalWidth, r.height / img.naturalHeight);
    return { w: img.naturalWidth * k, h: img.naturalHeight * k };
  });
  // A portrait photo gets most of the screen's height.
  expect(shown.h).toBeGreaterThan(844 * 0.5);
  // The title is centred in the bar, and Back is just the arrow.
  const title = await page.locator('#quick-edit-title').boundingBox();
  expect(Math.abs(title.x + title.width / 2 - 195)).toBeLessThan(2);
  expect((await page.locator('#quick-edit-back').boundingBox()).width).toBeLessThanOrEqual(44);
  // The photo never changes size: not while a tap selects (the how-to line
  // changes to "Selecting…"), not with the sheet up, not as you type.
  const box = await photo.boundingBox();
  await page.evaluate(() => {
    const img = document.getElementById('room-preview');
    window.__sizes = new Set();
    const tick = () => {
      if (!window.__sizes) return;
      const r = img.getBoundingClientRect();
      window.__sizes.add(`${Math.round(r.width)}x${Math.round(r.height)}`);
      requestAnimationFrame(tick);
    };
    tick();
  });
  await tapToSelect(page, 0.5, 0.75, 'Selected: Sofa', { touch: true, photo: '#room-preview' });
  await page.locator('.region-menu').getByRole('button', { name: 'Clear selection' }).click();
  await page.locator('.quick-edit-input').fill('Make the walls a warm light grey, add more plants near the window, a big jute rug and linen curtains');
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => { const s = [...window.__sizes]; window.__sizes = null; return s; })).toEqual([`${Math.round(box.width)}x${Math.round(box.height)}`]);
  await page.locator('.quick-edit-input').fill('');
  await touchPinch(page, box.x + box.width / 2, box.y + box.height / 2, 80, 200);
  await expect(page.locator('.qe-zoom')).toBeVisible();
  await touchDrag(page, [box.x + box.width * 0.4, box.y + box.height * 0.3], [box.x + box.width * 0.45, box.y + box.height * 0.7], { steps: 6, ms: 2 });
  await expect(page.locator('.region-menu')).toBeVisible();
  expect(await page.evaluate(() => [scrollY, document.scrollingElement.scrollHeight])).toEqual([0, 844]);
  await page.locator('.qe-zoom').tap();
  await expect(page.locator('.qe-zoom')).toBeHidden();
  await context.close();
});

test('Paint color: a tapped wall takes the exact color chosen, previewed first, as a new version made without a model', async ({ page }) => {
  test.setTimeout(90_000);
  await classicComposer(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  // The wall's outline runs over a door in it, as the model's does.
  const DOOR = { label: 'door', png: maskPng(0.8, 0.1, 0.95, 0.5) };
  const seen = await mockBackend(page, { subscribed: true, segments: [...SEGMENTS, DOOR], pieces: PIECES });
  await page.route(/\/replicate\/poll/, (route) => route.fulfill({ json: { id: 'pred_test_1', status: 'succeeded', output: [`${RESULT_URL}?v=1`], savedDesignId: null } }));
  // A plain, evenly lit result: the wall's typical light is the whole wall.
  await page.route(/replicate\.delivery\/test\/result\.png\?v=/, (route) => route.fulfill({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: makePng(800, 600, (x, y) => (y < 300 ? [236, 230, 218] : [120, 90, 70])) }));
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(2000, 1500) });
  await page.locator('#generate-btn').click();
  const thumbs = page.locator('#design-history-strip .design-history-thumb');
  await expect(thumbs).toHaveCount(2, { timeout: 30_000 });
  await expect.poll(() => seen.pieceRequests.length).toBe(1);
  await saveToMyDesigns(page);
  await expect.poll(() => seen.designSaves.length).toBe(1);

  await page.locator('.results-header .region-select-btn').click();
  const menu = page.locator('.region-menu');
  await tapToSelect(page, 0.5, 0.2, 'Selected: Wall');

  await menu.getByRole('button', { name: 'Paint color…' }).click();
  // "Paint as selected" as soon as the wall's exact outline can't be had, which may be already
  await expect(menu.getByRole('button', { name: /^Paint( as selected)?$/ })).toBeDisabled();
  // A code typed in is named by its swatch when it has one, by its code when not.
  const code = menu.getByRole('textbox', { name: 'Color code' });
  await code.fill('#b7684c');
  await expect(menu.locator('.region-menu-paint-name')).toHaveText('Terracotta');
  await expect(menu.getByRole('radio', { name: 'Terracotta' })).toHaveAttribute('aria-checked', 'true');
  await code.fill('#123456');
  await expect(menu.locator('.region-menu-paint-name')).toHaveText('#123456');
  await menu.getByRole('radio', { name: 'Navy' }).click();
  await expect(menu.locator('.region-menu-paint-name')).toHaveText('Navy');
  await expect(code).toHaveValue('#2E3A4F');

  // The preview: the wall on screen is navy before anything is made.
  const onScreen = (fx, fy) => page.evaluate(([fx, fy]) => {
    const c = document.querySelector('#design-carousel .mask-canvas');
    const img = document.querySelector('#design-carousel .design-card .generated-image');
    const cr = c.getBoundingClientRect(), ir = img.getBoundingClientRect();
    const s = Math.min(ir.width / img.naturalWidth, ir.height / img.naturalHeight);
    const w = img.naturalWidth * s, h = img.naturalHeight * s;
    const x = ir.left - cr.left + (ir.width - w) / 2 + fx * w, y = ir.top - cr.top + (ir.height - h) / 2 + fy * h;
    const k = c.width / cr.width;
    return Array.from(c.getContext('2d').getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data.slice(0, 3));
  }, [fx, fy]);
  await expect.poll(() => onScreen(0.5, 0.2)).toEqual([0x2e, 0x3a, 0x4f]);

  const models = seen.predictions.length;
  // The exact edges aren't available here (the fit answers 503), and the button says so: it paints the selection as it is.
  await menu.getByRole('button', { name: 'Paint as selected', exact: true }).click();
  await expect(thumbs).toHaveCount(3, { timeout: 30_000 });
  expect(seen.predictions.length, 'no model ran').toBe(models);
  await expect(page.locator('#results-section')).not.toHaveClass(/is-region-editing/);

  // The version: the wall is the paint's own code where it's lit as usual; the floor is untouched.
  const painted = await page.locator('#design-carousel .design-card .generated-image').getAttribute('src');
  expect(painted).toMatch(/^data:image\/jpeg;base64,/);
  const [wall, floor, door] = await page.evaluate(async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const at = (x, y) => Array.from(ctx.getImageData(Math.round(x * c.width), Math.round(y * c.height), 1, 1).data.slice(0, 3));
    return [at(0.5, 0.2), at(0.5, 0.8), at(0.875, 0.3)];
  }, painted);
  [0x2e, 0x3a, 0x4f].forEach((want, i) => expect(Math.abs(wall[i] - want), `wall channel ${i}`).toBeLessThanOrEqual(4));
  [120, 90, 70].forEach((want, i) => expect(Math.abs(floor[i] - want), `floor channel ${i}`).toBeLessThanOrEqual(4));
  // The door in the wall is cut out of it: not painted.
  [236, 230, 218].forEach((want, i) => expect(Math.abs(door[i] - want), `door channel ${i}`).toBeLessThanOrEqual(4));

  // Saved like any version, with its color; the furniture didn't move, so its pieces aren't asked for again.
  await page.waitForTimeout(800);
  expect(seen.designSaves, 'the paint is not kept until Save').toHaveLength(1);
  await saveToMyDesigns(page);
  await expect.poll(() => seen.designSaves.length).toBe(2);
  const save = seen.designSaves[1];
  expect(save.model).toBe('paint');
  expect(save.sourceType).toBe('quick-edit');
  expect(save.prompt).toBe('Paint wall Navy (#2E3A4F)');
  expect(save.metadata.paints).toEqual([{ hex: '#2E3A4F', name: 'Navy' }]);
  // It keeps the style of the version it was painted on.
  expect(save.metadata.style).toBe(seen.designSaves[0].metadata.style);
  await expect(page.locator('#design-carousel .piece-marker')).toHaveCount(3);
  expect(seen.pieceRequests).toHaveLength(1);
  expect(seen.unmocked.filter((call) => !call.endsWith('/api/subscription/usage'))).toEqual([]);
});

test('Paint color: with the edges fitted by the image model, the whole wall is painted, around what stands in front of it', async ({ page }) => {
  test.setTimeout(90_000);
  await classicComposer(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  // The tap's outline misses the right part of the wall.
  const SHORT_WALL = { label: 'wall', png: maskPng(0, 0, 0.6, 0.5) };
  // The model repaints all of the wall in the key color, but not the lamp in front of it.
  let release;
  const answered = new Promise((r) => { release = r; });
  const lamp = (fx, fy) => fx >= 0.7 && fx < 0.8 && fy >= 0.2 && fy < 0.35;
  const seen = await mockBackend(page, {
    subscribed: true,
    segments: [SHORT_WALL],
    paintOutline: async (body) => {
      await answered;
      const [w, h] = body.size.split('x').map(Number);
      const png = makePng(w, h, (x, y) => {
        const fx = x / w, fy = y / h;
        if (fy >= 0.5) return [120, 90, 70];
        return lamp(fx, fy) ? [236, 230, 218] : [20, 230, 25];
      });
      return `data:image/png;base64,${png.toString('base64')}`;
    },
  });
  await page.route(/\/replicate\/poll/, (route) => route.fulfill({ json: { id: 'pred_test_1', status: 'succeeded', output: [`${RESULT_URL}?v=1`], savedDesignId: null } }));
  await page.route(/replicate\.delivery\/test\/result\.png\?v=/, (route) => route.fulfill({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: makePng(800, 600, (x, y) => (y < 300 ? [236, 230, 218] : [120, 90, 70])) }));
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(2000, 1500) });
  await page.locator('#generate-btn').click();
  const thumbs = page.locator('#design-history-strip .design-history-thumb');
  await expect(thumbs).toHaveCount(2, { timeout: 30_000 });

  await page.locator('.results-header .region-select-btn').click();
  const menu = page.locator('.region-menu');
  await tapToSelect(page, 0.3, 0.2, 'Selected: Wall');
  await menu.getByRole('button', { name: 'Paint color…' }).click();
  const note = menu.locator('.region-menu-paint-note');
  await expect(note).toContainText('Fitting the edges exactly');
  // Asked once, with the photo stretched to the model's shape and a key the photo doesn't have.
  await expect.poll(() => seen.paintOutlines.length).toBe(1);
  expect(seen.paintOutlines[0].size).toBe('1536x1024');
  expect(seen.paintOutlines[0].key).toBe('green');
  expect(seen.paintOutlines[0].image).toMatch(/^data:image\/jpeg;base64,/);
  expect(Object.keys(seen.paintOutlines[0]).sort()).toEqual(['image', 'key', 'size']);

  const onScreen = (fx, fy) => page.evaluate(([fx, fy]) => {
    const c = document.querySelector('#design-carousel .mask-canvas');
    const img = document.querySelector('#design-carousel .design-card .generated-image');
    const cr = c.getBoundingClientRect(), ir = img.getBoundingClientRect();
    const s = Math.min(ir.width / img.naturalWidth, ir.height / img.naturalHeight);
    const w = img.naturalWidth * s, h = img.naturalHeight * s;
    const x = ir.left - cr.left + (ir.width - w) / 2 + fx * w, y = ir.top - cr.top + (ir.height - h) / 2 + fy * h;
    const k = c.width / cr.width;
    return Array.from(c.getContext('2d').getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data.slice(0, 3));
  }, [fx, fy]);
  // Meanwhile the preview is the tap's outline: the part it missed isn't painted.
  await menu.getByRole('radio', { name: 'Navy' }).click();
  await expect.poll(() => onScreen(0.3, 0.2)).toEqual([0x2e, 0x3a, 0x4f]);
  expect(await onScreen(0.9, 0.2)).not.toEqual([0x2e, 0x3a, 0x4f]);

  // Paint now waits for the edges.
  const apply = menu.getByRole('button', { name: /^(Paint|Fitting edges…)$/ });
  await apply.click();
  await expect(apply).toHaveText('Fitting edges…');
  await expect(apply).toBeDisabled();
  const models = seen.predictions.length;
  release();
  await expect(thumbs).toHaveCount(3, { timeout: 30_000 });
  expect(seen.predictions.length, 'no design model ran').toBe(models);

  const painted = await page.locator('#design-carousel .design-card .generated-image').getAttribute('src');
  const [missed, tapped, lampPx, floor, edge] = await page.evaluate(async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const at = (x, y) => Array.from(ctx.getImageData(Math.round(x * c.width), Math.round(y * c.height), 1, 1).data.slice(0, 3));
    return [at(0.9, 0.2), at(0.3, 0.2), at(0.75, 0.27), at(0.5, 0.8), at(0.5, 0.49)];
  }, painted);
  // The part of the wall the tap missed is painted too, in exactly the color chosen.
  [0x2e, 0x3a, 0x4f].forEach((want, i) => expect(Math.abs(missed[i] - want), `missed channel ${i}`).toBeLessThanOrEqual(4));
  [0x2e, 0x3a, 0x4f].forEach((want, i) => expect(Math.abs(tapped[i] - want), `tapped channel ${i}`).toBeLessThanOrEqual(4));
  // The lamp the model kept out stays as it was, and so does the floor.
  [236, 230, 218].forEach((want, i) => expect(Math.abs(lampPx[i] - want), `lamp channel ${i}`).toBeLessThanOrEqual(4));
  [120, 90, 70].forEach((want, i) => expect(Math.abs(floor[i] - want), `floor channel ${i}`).toBeLessThanOrEqual(4));
  // No key green anywhere near the edge.
  expect(edge[1] - Math.max(edge[0], edge[2]), `edge ${edge}`).toBeLessThan(12);
  expect(seen.paintOutlines).toHaveLength(1);
});

/** A room with two versions, a tapped wall and Paint color… open with Navy picked. */
async function openPaintOnWall(page, options) {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const seen = await mockBackend(page, { subscribed: true, segments: [{ label: 'wall', png: maskPng(0, 0, 0.6, 0.5) }, { label: 'floor', png: maskPng(0, 0.5, 1, 1) }], ...options });
  await page.route(/\/replicate\/poll/, (route) => route.fulfill({ json: { id: 'pred_test_1', status: 'succeeded', output: [`${RESULT_URL}?v=1`], savedDesignId: null } }));
  await page.route(/replicate\.delivery\/test\/result\.png\?v=/, (route) => route.fulfill({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: makePng(800, 600, (x, y) => (y < 300 ? [236, 230, 218] : [120, 90, 70])) }));
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(2000, 1500) });
  await page.locator('#generate-btn').click();
  const thumbs = page.locator('#design-history-strip .design-history-thumb');
  await expect(thumbs).toHaveCount(2, { timeout: 30_000 });
  await page.locator('.results-header .region-select-btn').click();
  const menu = page.locator('.region-menu');
  await tapToSelect(page, 0.3, 0.2, 'Selected: Wall');
  await menu.getByRole('button', { name: 'Paint color…' }).click();
  await menu.getByRole('radio', { name: 'Navy' }).click();
  return { seen, menu, thumbs };
}

/** The key-green repaint of the top half, as the model would send it back. */
function greenTopHalf(body) {
  const [w, h] = body.size.split('x').map(Number);
  return `data:image/png;base64,${makePng(w, h, (x, y) => (y / h >= 0.5 ? [120, 90, 70] : [20, 230, 25])).toString('base64')}`;
}

test('Paint clicked right after the selection changes waits for the exact edges, not the rough outline', async ({ page }) => {
  test.setTimeout(90_000);
  await classicComposer(page);
  let release;
  const answered = new Promise((r) => { release = r; });
  // The floor, repainted in the key color (the second fit).
  const greenFloor = (body) => {
    const [w, h] = body.size.split('x').map(Number);
    return `data:image/png;base64,${makePng(w, h, (x, y) => (y / h >= 0.5 ? [20, 230, 25] : [236, 230, 218])).toString('base64')}`;
  };
  const { seen, menu, thumbs } = await openPaintOnWall(page, { paintOutline: async (body) => { await answered; return seen.paintOutlines.length > 1 ? greenFloor(body) : greenTopHalf(body); } });
  await expect.poll(() => seen.paintOutlines.length).toBe(1);
  // The floor instead, with Paint color… still open: its fit would start only after a pause, so Paint must start it.
  await tapToSelect(page, 0.3, 0.8, 'Selected: Floor');
  const apply = menu.locator('.region-menu-paint-apply');
  await apply.click();
  await expect(apply).toHaveText('Fitting edges…');
  release();
  await expect(thumbs).toHaveCount(3, { timeout: 30_000 });
  expect(seen.paintOutlines).toHaveLength(2);
  const painted = await page.locator('#design-carousel .design-card .generated-image').getAttribute('src');
  const [floor, wall] = await page.evaluate(async (src) => {
    const img = new Image(); img.src = src; await img.decode();
    const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
    const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0);
    const at = (x, y) => Array.from(ctx.getImageData(Math.round(x * c.width), Math.round(y * c.height), 1, 1).data.slice(0, 3));
    return [at(0.5, 0.8), at(0.3, 0.2)];
  }, painted);
  // The floor, through the model's edges; the wall as it was.
  [0x2e, 0x3a, 0x4f].forEach((want, i) => expect(Math.abs(floor[i] - want), `floor channel ${i}`).toBeLessThanOrEqual(4));
  [236, 230, 218].forEach((want, i) => expect(Math.abs(wall[i] - want), `wall channel ${i}`).toBeLessThanOrEqual(4));
});

test('once the edges are fitted, the highlight is the fitted outline: what is shown selected is what gets painted', async ({ page }) => {
  test.setTimeout(90_000);
  await classicComposer(page);
  const { menu } = await openPaintOnWall(page, { paintOutline: greenTopHalf });
  await expect(menu.locator('.region-menu-paint-note')).toHaveText('Edges fitted exactly.');
  // Paint color… closed: the highlight, not the color preview.
  await menu.getByRole('button', { name: 'Paint color…' }).click();
  const overlay = (fx, fy) => page.evaluate(([fx, fy]) => {
    const c = document.querySelector('#design-carousel .mask-canvas');
    const img = document.querySelector('#design-carousel .design-card .generated-image');
    const cr = c.getBoundingClientRect(), ir = img.getBoundingClientRect();
    const s = Math.min(ir.width / img.naturalWidth, ir.height / img.naturalHeight);
    const w = img.naturalWidth * s, h = img.naturalHeight * s;
    const x = ir.left - cr.left + (ir.width - w) / 2 + fx * w, y = ir.top - cr.top + (ir.height - h) / 2 + fy * h;
    const k = c.width / cr.width;
    return c.getContext('2d').getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data[3];
  }, [fx, fy]);
  // The tap's outline stopped at 0.6 across; the fitted wall goes on to the corner.
  await expect.poll(() => overlay(0.9, 0.2)).toBeGreaterThan(80);
  expect(await overlay(0.3, 0.2)).toBeGreaterThan(80);
  expect(await overlay(0.5, 0.8), 'not the floor').toBe(0);
  // Another selection: back to its own tap outline.
  await tapToSelect(page, 0.3, 0.8, 'Selected: Floor');
  await expect.poll(() => overlay(0.9, 0.2)).toBe(0);
});

test('when the exact edges can\'t be fitted, Paint says so and paints the rough outline only when asked again', async ({ page }) => {
  test.setTimeout(90_000);
  await classicComposer(page);
  let fail;
  const failed = new Promise((r) => { fail = r; });
  const { seen, menu, thumbs } = await openPaintOnWall(page, { paintOutline: async () => { await failed; return 502; } });
  await expect.poll(() => seen.paintOutlines.length).toBe(1);
  const apply = menu.locator('.region-menu-paint-apply');
  await apply.click();
  await expect(apply).toHaveText('Fitting edges…');
  fail();
  await expect(page.locator('.toast').filter({ hasText: 'couldn\u2019t be fitted exactly' }).first()).toBeVisible();
  await expect(apply).toHaveText('Paint as selected');
  await expect(menu.locator('.region-menu-paint-note')).toContainText('couldn\u2019t be fitted exactly');
  await page.waitForTimeout(500);
  await expect(thumbs).toHaveCount(2);
  await apply.click();
  await expect(thumbs).toHaveCount(3, { timeout: 30_000 });
  // Painting as selected asks the model nothing more.
  expect(seen.paintOutlines).toHaveLength(1);
});

test('while a paint waits for its edges, nothing else can change the picture or the color, and Cancel gives it all back', async ({ page }) => {
  test.setTimeout(90_000);
  await classicComposer(page);
  let release;
  const answered = new Promise((r) => { release = r; });
  const { seen, menu, thumbs } = await openPaintOnWall(page, { paintOutline: async (body) => { await answered; return greenTopHalf(body); } });
  const apply = menu.locator('.region-menu-paint-apply');
  const cancel = menu.getByRole('button', { name: 'Cancel', exact: true });
  const held = [
    menu.locator('[data-act="remove"]'), menu.locator('[data-act="change"]'), menu.locator('[data-act="paint"]'),
    page.locator('#results-light-btn'), page.locator('#regenerate-btn'), page.locator('#refinement-input'),
    thumbs.first(),
    menu.getByRole('radio', { name: 'Terracotta' }), menu.locator('.region-menu-picker'), menu.locator('.region-menu-hex'),
  ];
  await expect.poll(() => seen.paintOutlines.length).toBe(1);
  await expect(cancel).toBeHidden();
  await apply.click();
  await expect(apply).toHaveText('Fitting edges…');
  await expect(menu.getByRole('status')).toHaveText('Painting it Navy…');
  for (const control of held) await expect(control).toBeDisabled();
  await expect(menu.locator('.region-menu-tools')).toBeHidden();
  // What only reads the picture still works.
  await expect(page.locator('#results-feng-shui-btn')).toBeEnabled();
  // A tap on the floor selects nothing more.
  await tapPhoto(page, 0.5, 0.8);
  await expect(page.locator('.tap-marker')).toHaveCount(0);
  await expect(menu.locator('.region-menu-picked')).toHaveText('Selected: Wall');

  // Cancel: no version, and the wall, the color and the controls are as they were.
  await cancel.click();
  await expect(cancel).toBeHidden();
  await expect(apply).toBeEnabled();
  await expect(apply).toHaveText('Paint');
  for (const control of held.slice(0, 3)) await expect(control).toBeEnabled();
  for (const control of held.slice(5)) await expect(control).toBeEnabled();
  await expect(menu.locator('.region-menu-picked')).toHaveText('Selected: Wall');
  await expect(menu.locator('.region-menu-paint-name')).toHaveText('Navy');

  // Another color, then Paint again: that one is painted, once, with the edges already being fitted.
  await menu.getByRole('radio', { name: 'Terracotta' }).click();
  await apply.click();
  await expect(apply).toHaveText('Fitting edges…');
  await expect(menu.getByRole('status')).toHaveText('Painting it Terracotta…');
  await expect(apply).toBeDisabled();
  release();
  await expect(thumbs).toHaveCount(3, { timeout: 30_000 });
  await expect(page.locator('#regenerate-btn')).toBeEnabled();
  await expect(thumbs.first()).toBeEnabled();
  await page.waitForTimeout(1000);
  await expect(thumbs).toHaveCount(3);
  await saveToMyDesigns(page);
  await expect.poll(() => seen.designSaves.at(-1)?.metadata?.paints).toEqual([{ hex: '#B7684C', name: 'Terracotta' }]);
  expect(seen.paintOutlines, 'the edges were fitted once').toHaveLength(1);
});

test('Done while a paint waits drops it: no version turns up later', async ({ page }) => {
  await classicComposer(page);
  let release;
  const answered = new Promise((r) => { release = r; });
  const { seen, menu, thumbs } = await openPaintOnWall(page, { paintOutline: async (body) => { await answered; return greenTopHalf(body); } });
  await expect.poll(() => seen.paintOutlines.length).toBe(1);
  await menu.locator('.region-menu-paint-apply').click();
  await expect(menu.locator('.region-menu-paint-apply')).toHaveText('Fitting edges…');
  await page.locator('.results-header .region-select-btn').click();
  await expect(menu).toBeHidden();
  await expect(thumbs.first()).toBeEnabled();
  await expect(page.locator('#refinement-input')).toBeEnabled();
  release();
  await page.waitForTimeout(1500);
  await expect(thumbs).toHaveCount(2);
});

test('with something selected, Light and Another take say to clear it first; words in the box still change the room', async ({ page }) => {
  await classicComposer(page);
  const { seen, menu, thumbs } = await openPaintOnWall(page, { paintOutline: async (body) => greenTopHalf(body) });
  const light = page.locator('#results-light-btn');
  const take = page.locator('#regenerate-btn');
  const runs = seen.predictions.length;
  for (const button of [light, take]) {
    await expect(button).toHaveAttribute('aria-disabled', 'true');
    await button.click({ force: true });
    await expect(page.getByText('Clear the selection to change the whole room.').first()).toBeVisible();
  }
  await expect(page.locator('.light-menu')).toBeHidden();
  expect(seen.predictions.length, 'nothing ran').toBe(runs);
  await expect(thumbs).toHaveCount(2);
  await expect(page.locator('.refinement-label span')).toHaveText('Or change the whole room');
  await page.locator('#refinement-input').fill('Warmer colors');
  await expect(take).not.toHaveAttribute('aria-disabled', 'true');
  await page.locator('#refinement-input').fill('');
  await expect(take).toHaveAttribute('aria-disabled', 'true');
  // Cleared: both are back.
  await menu.locator('[data-act="clear"]').click();
  await expect(light).not.toHaveAttribute('aria-disabled', 'true');
  await expect(take).not.toHaveAttribute('aria-disabled', 'true');
  await expect(page.locator('.refinement-label span')).toHaveText('What would you change?');
});

test('a changed thing that runs off the photo is changed right up to the edge, and still blends in elsewhere', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/');
  // A pale sofa in the bottom right corner, made brown.
  const px = await page.evaluate(async () => {
    const { compositeRegionEdit } = await import('/src/maskEditor.js');
    const draw = (bg, sofa) => {
      const c = document.createElement('canvas');
      c.width = 900; c.height = 600;
      const x = c.getContext('2d');
      if (bg) { x.fillStyle = bg; x.fillRect(0, 0, 900, 600); }
      x.fillStyle = sofa; x.fillRect(450, 300, 450, 300);
      return c.toDataURL('image/png');
    };
    const { url } = await compositeRegionEdit(draw('#808890', '#e8e2d6'), draw('#808890', '#7a4a20'), draw(null, '#fff'));
    const img = new Image(); img.src = url; await img.decode();
    const c = document.createElement('canvas'); c.width = 900; c.height = 600;
    const x = c.getContext('2d'); x.drawImage(img, 0, 0);
    const at = (a, b) => Array.from(x.getImageData(a, b, 1, 1).data.slice(0, 3));
    return { inside: at(700, 450), bottom: at(700, 599), right: at(899, 450), corner: at(899, 599), wall: at(100, 100) };
  });
  const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 3);
  for (const k of ['inside', 'bottom', 'right', 'corner']) expect(near(px[k], [122, 74, 32]), `${k}: ${px[k]}`).toBe(true);
  expect(near(px.wall, [128, 136, 144]), `wall: ${px.wall}`).toBe(true);
});

test('Quick edit: nothing else can change the photo while a paint waits', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  let release;
  const answered = new Promise((r) => { release = r; });
  const seen = await mockBackend(page, {
    subscribed: true,
    segments: [{ label: 'wall', png: maskPng(0, 0, 0.6, 0.5) }],
    paintOutline: async (body) => { await answered; return greenTopHalf(body); },
  });
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: makePng(800, 600, (x, y) => (y < 300 ? [236, 230, 218] : [120, 90, 70])) });
  await page.locator('#wizard-quick-edit-btn').click();
  const menu = page.locator('.region-menu');
  await expect(page.locator('.quick-edit-region-hint')).toContainText('Tap anything to select it');
  const photo = await page.locator('#room-preview').boundingBox();
  await page.mouse.click(photo.x + photo.width * 0.3, photo.y + photo.height * 0.2);
  await expect(menu.locator('.region-menu-picked')).toHaveText('Selected: Wall');
  await menu.getByRole('button', { name: 'Paint color…' }).click();
  await menu.getByRole('radio', { name: 'Navy' }).click();
  await menu.locator('.region-menu-paint-apply').click();
  await expect(menu.locator('.region-menu-paint-apply')).toHaveText('Fitting edges…');
  await expect(page.locator('#quick-edit-input')).toBeDisabled();
  await expect(page.locator('#quick-edit-apply')).toBeDisabled();
  await expect(page.locator('.quick-edit-region-hint')).toContainText('To change the color, cancel first');
  release();
  await expect(page.locator('#design-history-strip .design-history-thumb')).toHaveCount(2, { timeout: 30_000 });
  expect(seen.predictions, 'no model ran').toHaveLength(0);
});

test('compare any two versions: the before label picks the version on that side, and the pick holds while flipping', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  await mockBackend(page, { subscribed: true });
  let v = 0;
  await page.route(/\/replicate\/poll/, (route) => route.fulfill({ json: { id: 'pred_test_1', status: 'succeeded', output: [`${RESULT_URL}?v=${++v}`], savedDesignId: null } }));
  await page.route(/replicate\.delivery\/test\/result\.png\?v=/, (route) => route.fulfill({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: resultPng() }));
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(2000, 1500) });
  await page.locator('#generate-btn').click();
  const thumbs = page.locator('#design-history-strip .design-history-thumb');
  await expect(thumbs).toHaveCount(2, { timeout: 30_000 });

  const card = page.locator('#design-carousel .design-card .image-reveal-container');
  const before = card.locator('.compare-pick');
  const after = card.locator('.compare-label--after');
  const beforeImg = card.locator('.original-image');
  const slider = card.locator('.compare-handle');
  // One version: nothing else to compare with, so the label is just a label.
  await expect(before).toHaveText('Before');
  await expect(before).toBeDisabled();
  const original = await beforeImg.getAttribute('src');

  await page.locator('#refinement-input').fill('Warmer light');
  await page.locator('#regenerate-btn').click();
  await expect(thumbs).toHaveCount(3, { timeout: 30_000 });
  await expect(before).toBeEnabled();
  await expect(before).toHaveAccessibleName('Compare with another version');

  // Pick version 1 for the before side.
  const menu = page.locator('.compare-menu:not(.save-menu)');
  await before.click();
  await expect(menu).toBeVisible();
  await expect(menu.locator('.compare-menu-title')).toHaveText('Compare v2 with');
  await expect(menu.getByRole('menuitemradio')).toHaveText(['Original photo', 'Version 1']);
  await expect(menu.getByRole('menuitemradio', { name: 'Original photo' })).toHaveAttribute('aria-checked', 'true');
  await expect(menu.getByRole('menuitemradio', { name: 'Original photo' })).toBeFocused();
  await menu.getByRole('menuitemradio', { name: 'Version 1' }).click();
  await expect(menu).toBeHidden();
  await expect(before).toBeFocused();
  await expect(beforeImg).toHaveAttribute('src', `${RESULT_URL}?v=1`);
  await expect(before).toHaveText('v1');
  await expect(after).toHaveText('v2');
  await expect(slider).toHaveAttribute('aria-label', 'Compare v1 and v2');

  // Showing v1 itself compares it with the original; back on v2, the pair returns.
  await thumbs.nth(1).click();
  await expect(beforeImg).toHaveAttribute('src', original);
  await expect(before).toHaveText('Before');
  await expect(slider).toHaveAttribute('aria-label', 'Compare original and redesigned room');
  await thumbs.nth(2).click();
  await expect(beforeImg).toHaveAttribute('src', `${RESULT_URL}?v=1`);
  await expect(before).toHaveText('v1');

  // A new version keeps the pick: v1 against the newest.
  await page.locator('#refinement-input').fill('More plants');
  await page.locator('#regenerate-btn').click();
  await expect(thumbs).toHaveCount(4, { timeout: 30_000 });
  await expect(before).toHaveText('v1');
  await expect(after).toHaveText('v3');
  await expect(beforeImg).toHaveAttribute('src', `${RESULT_URL}?v=1`);

  // Escape closes the menu without a change; Original is one pick away.
  await before.click();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(before).toBeFocused();
  await before.click();
  await menu.getByRole('menuitemradio', { name: 'Original photo' }).click();
  await expect(beforeImg).toHaveAttribute('src', original);
  await expect(before).toHaveText('Before');
  await expect(after).toHaveText('After');
});

test('Light: the version on screen in another light, one tap to a version that keeps the room', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const seen = await mockBackend(page, { subscribed: true });
  let v = 0;
  await page.route(/\/replicate\/poll/, (route) => route.fulfill({ json: { id: 'pred_test_1', status: 'succeeded', output: [`${RESULT_URL}?v=${++v}`], savedDesignId: null } }));
  await page.route(/replicate\.delivery\/test\/result\.png\?v=/, (route) => route.fulfill({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: resultPng() }));
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(2000, 1500) });
  await page.locator('#generate-btn').click();
  const thumbs = page.locator('#design-history-strip .design-history-thumb');
  await expect(thumbs).toHaveCount(2, { timeout: 30_000 });

  const button = page.locator('#results-light-btn');
  const menu = page.locator('.light-menu');
  await button.click();
  await expect(menu).toBeVisible();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect(menu.getByRole('menuitem')).toHaveCount(5);
  await expect(menu.locator('.light-menu-name')).toHaveText(['Morning sun', 'Bright daylight', 'Golden hour', 'Evening, lamps on', 'Night']);
  await expect(menu.getByRole('menuitem').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(button).toBeFocused();

  const runs = seen.predictions.length;
  const checks = seen.structureChecks.length;
  await button.click();
  await menu.getByRole('menuitem', { name: /Evening, lamps on/ }).click();
  await expect(menu).toBeHidden();
  await expect(thumbs).toHaveCount(3, { timeout: 30_000 });
  expect(seen.predictions.length).toBe(runs + 1);
  const run = seen.predictions[seen.predictions.length - 1];
  expect(run.version).toBe('google/nano-banana');
  expect(run.input.prompt).toContain('Relight this room for the evening');
  expect(run.input.prompt).toContain('Do not add any lamps or light fixtures');
  expect(run.input.prompt).toContain('Change only the light.');
  expect(run.input.prompt).toContain('Keep the room itself exactly as it is');
  // Checked for a moved room, like any whole-image change.
  await expect.poll(() => seen.structureChecks.length).toBe(checks + 1);
  expect(seen.unmocked.filter((call) => !call.endsWith('/api/subscription/usage'))).toEqual([]);
});

test('without outlines, a tap in Edit one thing still paints a dab', async ({ page }) => {
  await classicComposer(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const seen = await mockBackend(page, { subscribed: true, segments: 503 });
  await generateOnce(page);
  await page.locator('.results-header .region-select-btn').click();
  await expect.poll(() => seen.segmentRequests.length).toBe(1);
  // Once it's said there are no outlines, a tap is brushing.
  await expect(page.locator('.results-live-hint')).toHaveText(/Couldn't outline this photo/);
  await tapPhoto(page, 0.5, 0.5);
  const menu = page.locator('.region-menu');
  await expect(menu).toBeVisible();
  await expect(menu.locator('.region-menu-picked')).toBeHidden();
  await expect(page.locator('.results-live-hint')).toHaveText(/Couldn't outline this photo, so brush over all of/);
  // Painting a dab would look broken: the panel says only what's marked is painted.
  await menu.getByRole('button', { name: 'Paint color…' }).click();
  await expect(menu.locator('.region-menu-paint-note')).toHaveText("Only what you've marked gets painted. Brush over all of it.");
  expect(seen.clientErrors).toEqual([]);
});

test('a tap made while the outlines are on their way waits for them and selects the wall', async ({ page }) => {
  test.setTimeout(60_000);
  await classicComposer(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const seen = await mockBackend(page, { subscribed: true, segments: SEGMENTS, segmentDelay: 1500 });
  await generateOnce(page);
  await page.locator('.results-header .region-select-btn').click();
  await expect.poll(() => seen.segmentRequests.length).toBe(1);
  await expect(page.locator('.results-live-hint')).toHaveText(/Finding the walls and furniture/);
  // Tapped once, before the walls are known: a small marker where it landed
  // and a note that it will select (nothing painted, no menu), then the wall.
  await tapPhoto(page, 0.5, 0.2);
  const menu = page.locator('.region-menu');
  const marker = page.locator('.tap-marker');
  await expect(marker).toHaveCount(1);
  expect((await marker.boundingBox()).width).toBeLessThan(20);
  await expect(page.locator('.results-live-hint')).toHaveText(/your tap will select as soon as they’re found/);
  await expect(menu).toBeHidden();
  await expect(menu.locator('.region-menu-picked')).toHaveText('Selected: Wall', { timeout: 10_000 });
  await expect(marker).toHaveCount(0);
  await expect(page.locator('.results-live-hint')).not.toHaveText(/your tap will select/);
  // Every button is inside the menu, Clear at the end of the row included.
  const edges = await menu.evaluate((m) => {
    const right = m.getBoundingClientRect().right - parseFloat(getComputedStyle(m).paddingRight);
    return [...m.querySelectorAll('button')].filter((b) => b.offsetParent && b.getBoundingClientRect().right > right + 0.5).map((b) => b.getAttribute('aria-label') || b.textContent.trim());
  });
  expect(edges).toEqual([]);
  // A tap on the sofa while only the walls are in waits for the furniture too.
  await expect.poll(() => seen.segmentRequests.length).toBe(2);
  await page.locator('.region-menu [aria-label="Clear selection"]').click();
  await tapPhoto(page, 0.25, 0.8);
  await expect(menu.locator('.region-menu-picked')).toHaveText('Selected: Sofa');
  expect(seen.clientErrors).toEqual([]);
});

test('a tap on nothing outlined selects nothing, paints nothing, and says to brush over it', async ({ page }) => {
  await classicComposer(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const seen = await mockBackend(page, { subscribed: true, segments: SEGMENTS });
  await generateOnce(page);
  await page.locator('.results-header .region-select-btn').click();
  await expect.poll(() => seen.segmentRequests.length).toBe(2);
  await expect(page.locator('.results-live-hint')).toHaveText(/Tap anything to select it/);
  // Below the wall and beside the sofa: nothing there.
  await tapPhoto(page, 0.05, 0.95);
  await expect(page.locator('.results-live-hint')).toHaveText(/Nothing’s outlined there, so nothing was selected\. Brush over it instead\./);
  await expect(page.locator('.region-menu')).toBeHidden();
  await expect(page.locator('.tap-marker')).toHaveCount(0);
  // The canvas has nothing painted on it.
  const painted = await page.evaluate(() => {
    const c = document.querySelector('.mask-canvas');
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i]) n++;
    return n;
  });
  expect(painted).toBe(0);
  // A slow click there (held a second) is a tap too: still nothing painted.
  await tapPhoto(page, 0.05, 0.95, { hold: 1000 });
  await expect(page.locator('.results-live-hint')).toHaveText(/Nothing’s outlined there/);
  await expect(page.locator('.region-menu')).toBeHidden();
  // A slow click on the sofa selects it.
  await tapPhoto(page, 0.25, 0.8, { hold: 1000 });
  await expect(page.locator('.region-menu .region-menu-picked')).toHaveText('Selected: Sofa');
  expect(seen.clientErrors).toEqual([]);
});

test('signed out, Quick edit says tap to select needs an account, and Paint says only the marked part is painted', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const seen = await mockBackend(page, { segments: 401 });
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(2000, 1500) });
  await page.locator('#wizard-quick-edit-btn').click();
  await expect.poll(() => seen.segmentRequests.length).toBe(1);
  const hint = page.locator('.quick-edit-region-hint');
  await expect(hint).toHaveText(/Sign in to select a whole wall or piece with one tap\. Until then, brush over all of/);
  await tapPhoto(page, 0.5, 0.3, { photo: '#room-preview' });
  const menu = page.locator('.region-menu');
  await menu.getByRole('button', { name: 'Paint color…' }).click();
  await expect(menu.locator('.region-menu-paint-note')).toHaveText(/sign in to tap a whole wall/);
  await menu.getByRole('radio', { name: 'Navy' }).click();
  await expect(menu.getByRole('button', { name: 'Paint', exact: true })).toBeEnabled();
  expect(seen.clientErrors).toEqual([]);
});

test('signed in, a redesign is kept as a room: named, renamed, added to, and opened again from the library', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const seen = await mockBackend(page, { subscribed: true, rooms: true, pieces: PIECES });
  let v = 0;
  await page.route(/\/replicate\/poll/, (route) => route.fulfill({ json: { id: 'pred_test_1', status: 'succeeded', output: [`${RESULT_URL}?v=${++v}`], savedDesignId: null } }));
  await page.route(/replicate\.delivery\/test\/result\.png\?(v|room)=/, (route) => route.fulfill({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: roomPhotoPng(800, 600) }));
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(2000, 1500) });
  await page.locator('#generate-btn').click();
  const thumbs = page.locator('#design-history-strip .design-history-thumb');
  await expect(thumbs).toHaveCount(2, { timeout: 30_000 });

  // Made, and named from its pieces, but nothing is on the account until Save asks for it.
  const title = page.locator('#room-title');
  await expect(page.locator('#design-carousel .piece-marker')).toHaveCount(3);
  await page.waitForTimeout(800); // past the room save's delay
  await expect(title).toHaveText('Living room');
  expect(seen.designSaves).toHaveLength(0);
  expect(seen.roomCalls).toEqual([]);

  // The first saved version makes the room, with the photo, and says what it's called.
  await saveToMyDesigns(page);
  await expect(page.locator('.toast').last()).toContainText('Saved as “Living room”');
  await expect(title).toHaveText('Living room');
  const created = seen.roomCalls.filter((c) => c.method === 'POST');
  expect(created).toHaveLength(1);
  expect(created[0].body.original).toMatch(/^data:image\//);
  expect(created[0].body.versions.map((x) => x.designId)).toEqual(['d1']);
  await expect.poll(() => seen.rooms[0].versions[0].meta.pieces?.length).toBe(3);

  // Picking the name renames it.
  await title.click();
  const input = page.locator('.room-title-input');
  await expect(input).toBeFocused();
  await input.fill('Front room');
  await input.press('Enter');
  await expect(title).toHaveText('Front room');
  await expect(title).toBeFocused();
  await expect.poll(() => seen.rooms[0].name).toBe('Front room');

  // Another version joins the same room once it's saved, and not before.
  await page.locator('#refinement-input').fill('Warmer light');
  await page.locator('#regenerate-btn').click();
  await expect(thumbs).toHaveCount(3, { timeout: 30_000 });
  await page.waitForTimeout(800);
  expect(seen.rooms[0].versions.map((x) => x.designId)).toEqual(['d1']);
  await saveToMyDesigns(page);
  await expect.poll(() => seen.rooms[0].versions.map((x) => x.designId)).toEqual(['d1', 'd2']);
  expect(seen.roomCalls.filter((c) => c.method === 'POST')).toHaveLength(1);

  // Somewhere else, later: the library's Rooms tab opens it with every version.
  const saves = seen.designSaves.length;
  await page.goto('/library/rooms');
  const tab = page.locator('#library-tab-rooms');
  await expect(tab).toBeVisible();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  const card = page.locator('#library-grid .library-card').first();
  await expect(card).toContainText('Front room');
  await expect(card).toContainText('2 versions');
  await card.locator('.library-card-main').click();
  await expect(thumbs).toHaveCount(3, { timeout: 15_000 });
  await expect(title).toHaveText('Front room');
  await expect(page.locator('#design-carousel .piece-marker')).toHaveCount(3);
  // Nothing is saved again, and no pieces are asked for again.
  expect(seen.designSaves.length).toBe(saves);
  expect(seen.roomCalls.filter((c) => c.method === 'POST')).toHaveLength(1);

  // A new photo is a new room.
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'other.png', mimeType: 'image/png', buffer: roomPhotoPng(1600, 1200) });
  await page.locator('#generate-btn').click();
  await expect(thumbs).toHaveCount(2, { timeout: 30_000 });
  await saveToMyDesigns(page);
  await expect(title).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => seen.roomCalls.filter((c) => c.method === 'POST').length).toBe(2);
  expect(seen.rooms.map((r) => r.name)).toEqual(['Living room', 'Front room']);
  expect(seen.unmocked.filter((call) => !call.endsWith('/api/subscription/usage'))).toEqual([]);
});

test('a design is called what its room was named: in the library, and in the files saved from it', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  // The rename takes a while to reach the server; the library must not show the old name.
  const seen = await mockBackend(page, { subscribed: true, rooms: true, pieces: PIECES, renameDelay: 800 });
  await page.route(/replicate\.delivery\/test\/result\.png\?room=/, (route) => route.fulfill({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: roomPhotoPng(800, 600) }));
  await generateOnce(page);
  await expect(page.locator('#design-carousel .piece-marker')).toHaveCount(3);
  await saveToMyDesigns(page);
  const title = page.locator('#room-title');
  await expect(page.locator('.toast').last()).toContainText('Saved as “Living room”');
  await expect(title).toHaveText('Living room');
  const saveAs = async (button) => {
    const [download] = await Promise.all([page.waitForEvent('download'), pickFromSaveMenu(page, button)]);
    return download.suggestedFilename();
  };
  expect(await saveAs('#save-design-btn')).toBe('Living room.jpg');

  // Read the library once, so a stale copy would be noticed.
  const openLibrary = async () => {
    await page.locator('#user-menu-btn').click();
    await page.locator('#my-designs-btn').click();
  };
  const card = page.locator('#library-grid .library-card:not(.library-card--skeleton)');
  await openLibrary();
  await expect(card.locator('.library-card-title')).toHaveText('Living room');
  await page.keyboard.press('Escape');

  // Typed, then straight to the library.
  await title.click();
  await page.locator('.room-title-input').fill('Mum’s den / office');
  await openLibrary();
  await expect(page.locator('#library-tab-designs')).toHaveAttribute('aria-selected', 'true');
  await expect(card.locator('.library-card-title')).toHaveText('Mum’s den / office');
  // The style still tells one room's versions apart.
  await expect(card.locator('.library-card-meta')).toHaveText(/^\S.* · \S/);
  await card.click();
  await expect(page.locator('#my-designs-preview-name')).toHaveText('Mum’s den / office');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  // Files take the name, without what a file name can't hold.
  expect(await saveAs('#save-design-btn')).toBe('Mum’s den office.jpg');
  expect(await saveAs('#sheet-design-btn')).toBe('Mum’s den office.pdf');

  // Later, opened on its own from Designs, it keeps the name for its file.
  await page.goto('/library/designs');
  await card.click();
  await page.locator('#my-designs-open-btn').click();
  await expect(title).toHaveText('Mum’s den / office');
  expect(await saveAs('#save-design-btn')).toBe('Mum’s den office.jpg');
  expect(seen.clientErrors).toEqual([]);
});

test('opening a design from the library never copies it, and another photo starts another room', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  // One design from before rooms: it belongs to none.
  const seen = await mockBackend(page, { subscribed: true, rooms: true, pieces: PIECES, designs: [savedDesign(1, 'Japandi')] });
  let v = 0;
  await page.route(/\/replicate\/poll/, (route) => route.fulfill({ json: { id: 'pred_test_1', status: 'succeeded', output: [`${RESULT_URL}?v=${++v}`], savedDesignId: null } }));
  await page.route(/replicate\.delivery\/test\/result\.png\?(v|room)=/, (route) => route.fulfill({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: roomPhotoPng(800, 600) }));
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(2000, 1500) });
  await page.locator('#generate-btn').click();
  const title = page.locator('#room-title');
  const thumbs = page.locator('#design-history-strip .design-history-thumb');
  await expect(thumbs).toHaveCount(2, { timeout: 30_000 });
  await expect(page.locator('#design-carousel .piece-marker')).toHaveCount(3);
  await saveToMyDesigns(page);
  await expect(title).toHaveText('Living room', { timeout: 30_000 });
  await page.locator('#refinement-input').fill('Warmer light');
  await page.locator('#regenerate-btn').click();
  await expect(thumbs).toHaveCount(3, { timeout: 30_000 });
  await saveToMyDesigns(page);
  const kept = () => seen.rooms.map((r) => r.versions.map((x) => x.designId));
  await expect.poll(kept).toEqual([['d2', 'd3']]);

  const openDesign = async (id) => {
    await page.locator('#user-menu-btn').click();
    await page.locator('#my-designs-btn').click();
    await page.locator(`#library-grid [data-design-id="${id}"]`).click();
    await page.locator('#my-designs-open-btn').click();
    await expect(page).toHaveURL(new RegExp(`/result/${id}$`));
  };
  // Its room opens, with that version on screen rather than the newest.
  for (const [id, at] of [['d2', 1], ['d3', 2], ['d2', 1]]) {
    await openDesign(id);
    await expect(thumbs).toHaveCount(3);
    await expect(title).toHaveText('Living room');
    await expect(thumbs.nth(at)).toHaveClass(/active/);
    await expect(page.locator('#design-carousel .generated-image').first()).toHaveAttribute('src', new RegExp(`room=${at}$`));
  }
  // The one with no room opens alone, without the last room's photo, and saves nothing.
  const asked = seen.pieceRequests.length;
  await openDesign('seed1');
  await expect(title).toHaveCount(0);
  await expect(thumbs).toHaveCount(2);
  await expect.poll(() => seen.pieceRequests.length).toBe(asked + 1);
  await page.waitForTimeout(1200); // past the save's delay
  expect(kept()).toEqual([['d2', 'd3']]);
  expect(seen.designSaves).toHaveLength(2);

  // Changing it and saving the change makes it a room: the design and its new version.
  await page.locator('#refinement-input').fill('More plants');
  await page.locator('#regenerate-btn').click();
  await expect(thumbs).toHaveCount(3, { timeout: 30_000 });
  await saveToMyDesigns(page);
  await expect.poll(kept, { timeout: 15_000 }).toEqual([['seed1', 'd4'], ['d2', 'd3']]);

  // Back to the options with another photo: its versions don't join that room.
  await page.locator('#back-to-options-btn').click();
  await page.locator('#room-upload').setInputFiles({ name: 'other.png', mimeType: 'image/png', buffer: roomPhotoPng(1600, 1200) });
  await expect(page.locator('#generate-btn')).toBeEnabled();
  await page.locator('#generate-btn').click();
  await expect(thumbs).toHaveCount(2, { timeout: 30_000 });
  await saveToMyDesigns(page);
  await expect.poll(kept, { timeout: 15_000 }).toEqual([['d5'], ['seed1', 'd4'], ['d2', 'd3']]);
  expect(seen.clientErrors).toEqual([]);
});

test('nothing shows beside the name while saving works; a failed save says so and offers to try again', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const seen = await mockBackend(page, { subscribed: true, rooms: true, pieces: PIECES, renameDelay: 600 });
  seen.designSaveStatus = 500;
  await generateOnce(page);
  const note = page.locator('#save-status-text');
  const box = page.locator('#save-status');
  // Not picked to save yet: nothing to say beside the name.
  await page.waitForTimeout(800);
  await expect(box).toBeHidden();
  expect(seen.designSaves).toHaveLength(0);
  await saveToMyDesigns(page);
  await expect(page.locator('.toast').last()).toContainText('wasn’t saved');
  const saved = async () => {
    await expect(box).toHaveAttribute('data-state', 'saved');
    await expect(box).toBeHidden();
  };
  const retry = page.getByRole('button', { name: 'Try again', exact: true });
  const title = page.locator('#room-title');
  await expect(note).toHaveText('Not saved');
  // Named, but no room until a version is saved.
  await expect(title).toHaveText('Living room');
  expect(seen.roomCalls.filter((c) => c.method === 'POST')).toHaveLength(0);

  // Still failing: says so, and still offers it.
  await retry.click();
  await expect(page.locator('.toast')).toContainText('still wasn’t saved');
  await expect(note).toHaveText('Not saved');
  // Turned away: the library is the place to look.
  seen.designSaveStatus = 409;
  await retry.click();
  await expect(page.locator('.toast').last()).toContainText('over its limit');

  seen.designSaveStatus = 201;
  await retry.click();
  await saved();
  await expect(retry).toBeHidden();
  await expect(title).toHaveText('Living room');
  expect(seen.designSaves).toHaveLength(1);
  expect(seen.rooms).toHaveLength(1);

  // A rename saves quietly, and one that fails is kept for another go.
  const rename = async (name) => {
    await title.click();
    await page.locator('.room-title-input').fill(name);
    await page.locator('.room-title-input').press('Enter');
  };
  await rename('Front room');
  await saved();
  seen.roomSaveStatus = 500;
  await rename('Snug');
  await expect(note).toHaveText('Not saved');
  expect(seen.rooms[0].name).toBe('Front room');
  seen.roomSaveStatus = 200;
  await retry.click();
  await expect(title).toBeFocused();
  await saved();
  await expect(title).toHaveText('Snug');
  expect(seen.rooms[0].name).toBe('Snug');

  // One Save in the bar; the downloads are in its menu.
  await expect(page.locator('#save-menu-btn')).toHaveText('Save');
  await page.locator('#save-menu-btn').click();
  await expect(page.locator('#save-menu').getByRole('menuitem')).toHaveText([/Saved to my designs/, /Download picture/, /Design sheet \(PDF\)/]);
});

test('a visitor who picks Save signs up first, and the design is saved as their first room once they are in', async ({ page }) => {
  const seen = await mockBackend(page, { rooms: true });
  await generateOnce(page);
  // Named already (from the day: no pieces here), and renamed before anything is kept.
  await expect(page.locator('#room-title')).toHaveText(/^Room, /);
  await page.locator('#room-title').click();
  await page.locator('.room-title-input').fill('Guest room');
  await page.locator('.room-title-input').press('Enter');
  await expect(page.locator('#room-title')).toHaveText('Guest room');
  await expect(page.locator('#save-status')).toBeHidden(); // nothing is kept on an account
  expect(seen.roomCalls).toEqual([]);
  // Save asks for an account first.
  await page.locator('#save-menu-btn').click();
  await expect(page.locator('#save-account-hint')).toHaveText('Sign in to keep it on any device');
  await page.locator('#save-account-btn').click();
  await expect(page.locator('#auth-modal')).toHaveClass(/show/);
  expect(seen.designSaves).toHaveLength(0);
  // The sign-up email brings them back, signed in.
  await page.evaluate(() => {
    localStorage.setItem('sb-smoke-test-auth-token', JSON.stringify({
      access_token: 'smoke-test-access-token', refresh_token: 'r', token_type: 'bearer', expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: '11111111-1111-1111-1111-111111111111', aud: 'authenticated', role: 'authenticated', email: 'smoke@example.com', email_confirmed_at: '2026-01-01T00:00:00Z', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' },
    }));
  });
  await page.reload();
  // The name typed before signing up came back with the design, and is the room's.
  await expect(page.locator('.toast').last()).toContainText('Saved as “Guest room”', { timeout: 15_000 });
  await expect(page.locator('#room-title')).toHaveText('Guest room');
  expect(seen.rooms[0].name).toBe('Guest room');
  expect(seen.designSaves).toHaveLength(1);
  expect(seen.designSaves[0].imageUrl).toMatch(/^data:image\//);
  expect(seen.rooms).toHaveLength(1);
  expect(seen.rooms[0].versions.map((x) => x.designId)).toEqual(['d1']);
});

test('a design can be named before it is saved: the files take the name, and Save keeps it and offers Rename', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const seen = await mockBackend(page, { subscribed: true, rooms: true, pieces: PIECES });
  await page.route(/replicate\.delivery\/test\/result\.png\?room=/, (route) => route.fulfill({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: roomPhotoPng(800, 600) }));
  await generateOnce(page);
  const title = page.locator('#room-title');
  // What Save would call it, from its pieces, and it can be changed now.
  await expect(title).toHaveText('Living room');
  await title.click();
  await page.locator('.room-title-input').fill('Lake house');
  await page.locator('.room-title-input').press('Enter');
  await expect(title).toHaveText('Lake house');
  await expect(title).toBeFocused();
  // Escape leaves it as it was.
  await title.click();
  await page.locator('.room-title-input').fill('Nope');
  await page.locator('.room-title-input').press('Escape');
  await expect(title).toHaveText('Lake house');
  expect(seen.roomCalls).toEqual([]);

  // A download is called that, before any Save.
  const [download] = await Promise.all([page.waitForEvent('download'), pickFromSaveMenu(page, '#save-design-btn')]);
  expect(download.suggestedFilename()).toBe('Lake house.jpg');

  // A refresh keeps it.
  await page.waitForTimeout(600); // the session is written
  await page.reload();
  await expect(title).toHaveText('Lake house', { timeout: 15_000 });

  // Save makes the room with that name, says so, and Rename opens the name.
  await saveToMyDesigns(page);
  const toast = page.locator('.toast').last();
  await expect(toast).toContainText('Saved as “Lake house”');
  expect(seen.roomCalls.filter((c) => c.method === 'POST').map((c) => c.body.name)).toEqual(['Lake house']);
  await toast.getByRole('button', { name: 'Rename' }).click();
  const input = page.locator('.room-title-input');
  await expect(input).toBeFocused();
  await input.fill('Cabin');
  await input.press('Enter');
  await expect.poll(() => seen.rooms[0].name).toBe('Cabin');
  // Its pieces never rename a name they chose.
  await page.waitForTimeout(800);
  expect(seen.rooms[0].name).toBe('Cabin');
  expect(seen.clientErrors).toEqual([]);
});

test('Back never loses the designs: the options screen leads back to them, and the home page continues them', async ({ page }) => {
  const seen = await mockBackend(page);
  for (const [w, h] of [[1280, 800], [390, 844]]) {
    await page.setViewportSize({ width: w, height: h });
    await generateOnce(page);
    const made = seen.predictions.length;
    const back = page.locator('#return-to-results');
    const shown = page.locator('#design-carousel .generated-image').first();
    const result = await shown.getAttribute('src');

    // Back to the options: the version is a tap away, at the top of the screen.
    await expect(back).toBeHidden();
    await page.locator('#back-to-options-btn').click();
    await expect(page.locator('#wizard-container')).toBeVisible();
    await expect(back).toBeVisible();
    await expect(back).toContainText('Back to your designs');
    await expect(page.locator('#return-to-results-meta')).toHaveText('1 version');
    await expect(page.locator('#return-to-results-thumb')).toHaveAttribute('src', result);
    const box = await back.boundingBox();
    expect(box.y + box.height, 'on screen without scrolling').toBeLessThan(h);
    await back.click();
    await expect(page.locator('#results-section')).toBeVisible();
    await expect(page).toHaveURL(/\/result$/);
    await expect(shown).toHaveAttribute('src', result);
    expect(seen.predictions.length, 'nothing generated').toBe(made);

    // Back twice, to the home page: kept on this device, and offered back.
    await page.locator('#back-to-options-btn').click();
    await page.locator('#configure-back-btn').click();
    await expect(page.locator('#upload-container')).toBeVisible();
    const resume = page.locator('#upload-resume');
    await expect(resume).toBeVisible();
    await expect(page.locator('#upload-resume-meta')).toContainText('1 version');
    await resume.click();
    await expect(page.locator('#results-section')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#design-history-strip .design-history-thumb')).toHaveCount(2);
    expect(seen.predictions.length, 'nothing generated').toBe(made);

    // The browser's Back to the home page: the same.
    for (let i = 0; i < 10 && new URL(page.url()).pathname !== '/'; i++) await page.goBack();
    await expect(page.locator('#upload-container')).toBeVisible();
    await expect(resume).toBeVisible();
    await resume.click();
    await expect(page.locator('#results-section')).toBeVisible();
    await expect(page.locator('#design-history-strip .design-history-thumb')).toHaveCount(2);

    // Nothing was kept on an account.
    expect(seen.designSaves).toHaveLength(0);
  }
});

test('without rooms on the server, nothing changes: no Rooms tab and no room calls', async ({ page }) => {
  await signIn(page);
  const seen = await mockBackend(page, { subscribed: true });
  await generateOnce(page);
  await expect(page.locator('#results-section .results-header h2')).toHaveText('Your design');
  await page.goto('/library/rooms');
  await expect(page.locator('#library-tab-rooms')).toBeHidden();
  await expect(page.locator('#library-tab-designs')).toHaveAttribute('aria-selected', 'true');
  expect(seen.roomCalls).toEqual([]);
});

test('when the picture can’t be read, Shop this look keeps the list from the style and asks once', async ({ page }) => {
  const seen = await mockBackend(page, { pieces: 503 });
  await generateOnce(page);
  await expect.poll(() => seen.pieceRequests.length).toBe(1);
  await page.locator('#shop-look-btn').click();
  await expect(page.locator('.shop-look-item')).toHaveText(['Rug', 'Wall art', 'Floor lamp', 'Throw pillows', 'Planters']);
  await expect(page.locator('#design-carousel .piece-marker')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.locator('#design-history-strip .design-history-thumb').first().click();
  await page.locator('#design-history-strip .design-history-thumb').nth(1).click();
  expect(seen.pieceRequests).toHaveLength(1);
});

test('the woodworking cut list offers a first board, and a failed save can be tried again from the toast', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page);
  const seen = await mockBackend(page);
  seen.projectSaveStatus = 500;
  await page.goto('/build');

  const cut = page.locator('#woodworking-editor-screen .ww-cutlist-body');
  await expect(cut.getByText('No boards yet')).toBeVisible();
  await cut.getByRole('button', { name: 'Add a board' }).click();
  await expect(cut.locator('tr')).toHaveCount(1);
  await expect(cut).toContainText('24 × 6 × 0.75');

  await page.locator('#woodworking-editor-screen [data-action="save"]').click();
  // The editor's results use the app's one toast, not a line of red text.
  const failed = page.locator('.toast.toast-error');
  await expect(failed).toContainText('Couldn’t save your project');
  seen.projectSaveStatus = 201;
  await failed.getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('.toast.toast-success')).toContainText('Project saved.');
  await expect(page.locator('.toast')).toHaveCount(1);
  expect(seen.projectSaves).toHaveLength(2);
  expect(seen.clientErrors).toEqual([]);
});

test('a furniture search looks in every room, and says so when there’s nothing', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page);
  const seen = await mockBackend(page, { subscribed: true });
  await page.goto('/plan');
  const panel = page.locator('#furniture-panel');
  const search = page.locator('#furniture-search');
  await expect(search).toBeVisible();
  // Searches only run for a subscriber; wait until the account says so.
  await page.waitForFunction(() => window.__decoraitHasSubscription === true);

  // Only Living is on, and beds are in Bedroom.
  await search.fill('bed');
  await expect(panel.locator('.furniture-item[data-furniture-type="queen-bed"]')).toBeVisible();
  await expect(panel.locator('.library-empty')).toHaveCount(0);

  await search.fill('zebra');
  await expect(panel.getByText('Nothing called “zebra”')).toBeVisible();
  await panel.getByRole('button', { name: 'Clear search' }).click();
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await expect(panel.locator('.furniture-item').first()).toBeVisible();
  expect(seen.clientErrors).toEqual([]);
});

test('use a saved design shows placeholders while it loads, and a failed load can be retried', async ({ page }) => {
  await signIn(page);
  await mockBackend(page, { designs: [savedDesign(1, 'Japandi')] });
  // Hold the picker's request so the placeholders can be seen.
  let release;
  const held = new Promise((r) => { release = r; });
  await page.route(/\/api\/designs\?limit=24&offset=0/, async (route) => { await held; await route.fallback(); });

  await page.goto('/design');
  const open = page.locator('#use-saved-btn');
  await expect(open).toBeVisible();
  await open.click();
  const grid = page.locator('#use-saved-grid');
  // One design last time, so one placeholder: the grid doesn't jump.
  await expect(grid.locator('.use-saved-card.ph-card')).toHaveCount(1);
  await expect(grid.getByRole('status')).toHaveText('Loading your designs…');
  release();
  await expect(grid.locator('.use-saved-card:not(.ph-card)')).toHaveCount(1);
  await expect(grid.locator('.ph-card')).toHaveCount(0);

  await page.locator('#use-saved-close').click();
  await page.unroute(/\/api\/designs\?limit=24&offset=0/);
  const fail = (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{}' });
  await page.route(/\/api\/designs\?limit=24&offset=0/, fail);
  await open.click();
  await expect(grid.getByText('Your designs didn’t load')).toBeVisible();
  await page.unroute(/\/api\/designs\?limit=24&offset=0/, fail);
  await grid.getByRole('button', { name: 'Try again' }).click();
  await expect(grid.locator('.use-saved-card:not(.ph-card)')).toHaveCount(1);
});

// ── Accessibility (4.5: I4, R3) ─────────────────────────────────────────────

test('the accessibility check itself catches faint text, unnamed controls and images without alt', async ({ page }) => {
  await page.setContent('<body style="background:#fff"><p style="color:#bbb">pale</p><p style="color:#222">fine</p><button></button><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="10" height="10"></body>');
  const problems = await auditPage(page);
  expect(problems).toHaveLength(3);
  expect(problems[0]).toMatch(/^contrast 1\.\d+:1 \(needs 4\.5\) p "pale"/);
});

test('the main screens pass the contrast and name checks, on a phone and a desktop', async ({ browser }) => {
  test.setTimeout(120_000);
  const problems = [];
  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
    const context = await browser.newContext({ viewport, reducedMotion: 'reduce' });
    const page = await context.newPage();
    await signIn(page);
    await mockBackend(page, { designs: [savedDesign(1, 'Japandi')] });
    const check = async (name, scope) => {
      for (const p of await auditPage(page, scope ? { scope } : {})) problems.push(`${viewport.width} ${name}: ${p}`);
    };
    await page.goto('/');
    await expect(page.locator('#use-saved-btn')).toBeVisible();
    await check('home');
    // The "not a photo" note, on its tinted background.
    await page.evaluate(() => {
      const d = new DataTransfer(); d.items.add(new File(['x'], 'notes.txt', { type: 'text/plain' }));
      document.getElementById('upload-container').dispatchEvent(new DragEvent('drop', { dataTransfer: d, bubbles: true, cancelable: true }));
    });
    await expect(page.locator('#upload-problem')).toBeVisible();
    await check('home, not a photo', '#upload-problem');
    await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(2000, 1500) });
    await expect(page.locator('#wizard-container')).toBeVisible();
    await check('configure');
    await page.locator('#generate-btn').click();
    await expect(page.locator('#design-carousel .generated-image').first()).toHaveAttribute('src', RESULT_URL, { timeout: 30_000 });
    await check('results');
    await page.goto('/library/designs');
    await expect(page.locator('.library-card').first()).toBeVisible();
    await check('library', '#library-panel');
    await page.goto('/upgrade');
    await check('upgrade');
    await page.goto('/build');
    await expect(page.locator('#woodworking-editor-screen')).toBeVisible();
    await check('woodworking', '#woodworking-editor-screen');
    await context.close();
  }
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await context.newPage();
  await mockBackend(page);
  await page.goto('/?auth=signin');
  await expect(page.locator('#auth-modal')).toBeVisible();
  for (const p of await auditPage(page, { scope: '#auth-modal' })) problems.push(`signed out, sign-in: ${p}`);
  await context.close();
  expect(problems).toEqual([]);
});

/** Tab `presses` times; return the controls that took focus without a visible ring. */
async function controlsWithoutFocusRing(page, presses) {
  const missing = new Set();
  for (let i = 0; i < presses; i++) {
    await page.keyboard.press('Tab');
    const miss = await page.evaluate(async () => {
      // Reduced motion shortens every transition to a hair, but a ring still
      // starts from nothing; give it a moment before reading it.
      await new Promise((r) => setTimeout(r, 50));
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const ring = (node) => {
        if (!node) return false;
        const cs = getComputedStyle(node);
        return (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 1)
          || (cs.boxShadow !== 'none' && !/^rgba\(0, 0, 0, 0\)/.test(cs.boxShadow));
      };
      // A visually hidden radio or checkbox shows its focus on its label.
      if (ring(el) || ring(el.labels?.[0]) || ring(el.nextElementSibling)) return null;
      const cls = typeof el.className === 'string' && el.className ? `.${el.className.trim().split(/\s+/)[0]}` : '';
      const cs = getComputedStyle(el);
      return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${cls} "${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 30)}" ${cs.outlineStyle}/${cs.boxShadow}`;
    });
    if (miss) missing.add(miss);
  }
  return [...missing];
}

test('every control reached with Tab shows where focus is', async ({ browser }) => {
  test.setTimeout(120_000);
  // Reduced motion: rings appear at once, not part-way through a transition.
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  await signIn(page);
  await mockBackend(page, { subscribed: true });
  await page.goto('/');
  await expect(page.locator('.upload-sample')).toHaveCount(3);
  expect(await controlsWithoutFocusRing(page, 14), 'home').toEqual([]);
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(2000, 1500) });
  await expect(page.locator('#wizard-container')).toBeVisible();
  expect(await controlsWithoutFocusRing(page, 60), 'configure').toEqual([]);
  await page.locator('#generate-btn').click();
  await expect(page.locator('#design-carousel .generated-image').first()).toHaveAttribute('src', RESULT_URL, { timeout: 30_000 });
  expect(await controlsWithoutFocusRing(page, 50), 'results').toEqual([]);
  await page.goto('/plan');
  await expect(page.locator('#furniture-search')).toBeVisible();
  expect(await controlsWithoutFocusRing(page, 70), 'floor plan editor').toEqual([]);
  await page.goto('/build');
  await expect(page.locator('#woodworking-editor-screen')).toBeVisible();
  expect(await controlsWithoutFocusRing(page, 50), 'woodworking editor').toEqual([]);
  await context.close();
});

test('pinch-zoom is allowed, and the editors keep pinch for their own canvas', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/');
  const viewport = await page.locator('meta[name="viewport"]').getAttribute('content');
  expect(viewport).not.toMatch(/user-scalable\s*=\s*no|maximum-scale/);
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).touchAction)).toBe('manipulation');
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('#layout-svg')).touchAction)).toBe('none');
});

test('on a phone, Tab stays inside the Shop this look sheet until it closes', async ({ page }) => {
  await mockBackend(page, { shop: { enabled: true, retailers: [{ id: 'amazon' }] } });
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(2000, 1500) });
  await page.locator('#generate-btn').click();
  await expect(page.locator('#design-carousel .generated-image').first()).toHaveAttribute('src', RESULT_URL, { timeout: 30_000 });
  await page.locator('#shop-look-btn').click();
  await expect(page.locator('#shop-look-close')).toBeFocused();
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press(i % 4 === 3 ? 'Shift+Tab' : 'Tab');
    expect(await page.evaluate(() => document.getElementById('shop-look').contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(page.locator('#shop-look-btn')).toBeFocused();
});

test('the woodworking editor fits a phone: Save is on screen and the 3D view keeps half of it', async ({ page }) => {
  await signIn(page);
  const seen = await mockBackend(page);
  await page.goto('/build');
  const save = page.locator('#woodworking-editor-screen [data-action="save"]');
  await expect(save).toBeInViewport({ ratio: 1 });
  const canvas = await page.locator('#woodworking-editor-screen .ww-canvas').boundingBox();
  expect(canvas.width).toBeGreaterThan(350);
  expect(canvas.height).toBeGreaterThan(240);
  await page.locator('#woodworking-editor-screen .ww-cutlist-body').getByRole('button', { name: 'Add a board' }).click();
  await save.click();
  await expect(page.locator('.toast.toast-success')).toContainText('Project saved.');
  expect(seen.projectSaves).toHaveLength(1);
});

test('the floor plan editor works by touch on a phone: draw, pinch, place furniture, save', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await signIn(page);
  const seen = await mockBackend(page, { subscribed: true });
  await page.goto('/plan');
  await page.waitForFunction(() => window.__decoraitHasSubscription === true);

  // Save is on screen, and the plan gets most of it.
  await expect(page.locator('#layout-save-btn')).toBeInViewport({ ratio: 1 });
  const plan = await page.locator('#layout-canvas-wrapper').boundingBox();
  expect(plan.height).toBeGreaterThan(400);
  expect(plan.width).toBeGreaterThan(320);

  // Draw a wall: tap the wall tool, then tap two points.
  await page.locator('.floor-tool[data-tool="wall"]').tap();
  await page.touchscreen.tap(plan.x + 60, plan.y + 120);
  await page.touchscreen.tap(plan.x + 260, plan.y + 120);
  await expect(page.locator('#walls-layer > *').first()).toBeAttached();

  // Two fingers pinch outward: the plan zooms in.
  const wallsBeforePinch = await page.locator('#walls-layer > *').count();
  const zoomBefore = await page.locator('#zoom-level').textContent();
  await page.evaluate(({ x, y }) => {
    const svg = document.getElementById('layout-svg');
    const fire = (type, pts) => {
      const touches = pts.map(([px, py], i) => new Touch({ identifier: i, target: svg, clientX: px, clientY: py }));
      svg.dispatchEvent(new TouchEvent(type, { touches, targetTouches: touches, changedTouches: touches, bubbles: true, cancelable: true }));
    };
    // Fingers land a moment apart, as real ones do, with the wall tool still
    // chaining from the last corner: the first finger must not add a wall.
    fire('touchstart', [[x - 30, y]]);
    fire('touchstart', [[x - 30, y], [x + 30, y]]);
    fire('touchmove', [[x - 90, y], [x + 90, y]]);
    fire('touchend', []);
  }, { x: plan.x + plan.width / 2, y: plan.y + plan.height / 2 });
  const zoomAfter = await page.locator('#zoom-level').textContent();
  expect(parseInt(zoomAfter, 10)).toBeGreaterThan(parseInt(zoomBefore, 10) * 2);
  // A pinch draws nothing.
  const walls = await page.locator('#walls-layer > *').count();
  expect(walls).toBe(wallsBeforePinch);

  // Furniture opens as a sheet; picking a piece closes it so the piece is in view.
  const toggle = page.locator('#furniture-sheet-toggle');
  await expect(toggle).toBeVisible();
  await toggle.tap();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await page.locator('.furniture-item').first().tap();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#furniture-layer > *').first()).toBeAttached();
  expect(await page.locator('#walls-layer > *').count()).toBe(walls);

  await page.locator('#layout-save-btn').tap();
  await expect(page.locator('.toast.toast-success')).toContainText('Layout saved.');
  expect(seen.clientErrors).toEqual([]);
  await context.close();
});

// ── Home and upload (TASKS.md C1) ──────────────────────────────────────────

/** Drag (and maybe drop) files onto the page the way a browser would. */
async function dragFiles(page, files, { drop = true } = {}) {
  const dt = await page.evaluateHandle((list) => {
    const d = new DataTransfer();
    for (const f of list) d.items.add(new File([new Uint8Array(f.bytes)], f.name, { type: f.type }));
    return d;
  }, files.map((f) => ({ name: f.name, type: f.type, bytes: [...(f.buffer || Buffer.from('hello'))] })));
  await page.dispatchEvent('#upload-container', 'dragenter', { dataTransfer: dt });
  await page.dispatchEvent('#upload-container', 'dragover', { dataTransfer: dt });
  if (drop) await page.dispatchEvent('#upload-container', 'drop', { dataTransfer: dt });
}

test('home shows what you get before asking for anything, and a sample room starts without a photo', async ({ page }) => {
  const seen = await mockBackend(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Redesign your room from one photo' })).toBeVisible();
  await expect(page.locator('#upload-resume')).toBeHidden();
  // The before/after is real images, loaded, with alt text that says which is which.
  for (const id of ['#upload-proof-before', '#upload-proof-after']) {
    await expect(page.locator(id)).toHaveJSProperty('complete', true);
    expect(await page.locator(id).evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);
  }
  await expect(page.locator('#upload-proof-after')).toHaveAttribute('alt', /after.*Japandi/i);
  // The buttons stay at the bottom of a phone screen, under the thumb.
  const actionsBox = await page.locator('.upload-actions').boundingBox();
  expect(actionsBox.y + actionsBox.height).toBe(844);

  const samples = page.locator('.upload-sample');
  await expect(samples).toHaveCount(3);
  await page.getByRole('button', { name: /Try the sample living room/ }).click();
  await expect(page.locator('#wizard-container')).toBeVisible();
  await expect(page.locator('#room-preview')).toHaveAttribute('src', /^data:image\/jpeg/);
  expect(seen.predictions, 'picking a sample generates nothing').toEqual([]);
});

test('the example room switches between before and after', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/');
  const [before, after] = ['Before', 'Japandi'].map((name) => page.getByRole('button', { name, exact: true }));
  await expect(after).toHaveAttribute('aria-pressed', 'true');
  await before.click();
  await expect(before).toHaveAttribute('aria-pressed', 'true');
  await expect(after).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#upload-proof-after')).toHaveCSS('opacity', '0');
  await after.click();
  await expect(page.locator('#upload-proof-after')).toHaveCSS('opacity', '1');
});

test('refreshed on another screen, home never flashes by on the way back in', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(1600, 1200) });
  await expect(page.locator('#wizard-container')).toBeVisible();
  await page.waitForTimeout(500);
  await page.addInitScript(() => {
    window.homeSeen = false;
    const look = () => { window.homeSeen ||= !!document.querySelector('.home-title')?.checkVisibility({ visibilityProperty: true }); requestAnimationFrame(look); };
    look();
  });
  await page.reload();
  await expect(page.locator('#wizard-container')).toBeVisible();
  expect(await page.evaluate(() => window.homeSeen)).toBe(false);
});

test('each choice opens in its own panel, says what was picked, and gives the focus back', async ({ browser }) => {
  for (const options of [{ viewport: { width: 1280, height: 800 } }, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }]) {
    const context = await browser.newContext({ ...options, baseURL: test.info().project.use.baseURL });
    const page = await context.newPage();
    await mockBackend(page);
    await page.goto('/');
    await page.locator('.upload-sample').nth(1).click();
    await expect(page.locator('#wizard-container')).toBeVisible();
    const row = (id) => page.locator(`#configure-${id} .configure-section-toggle`);
    for (const [id, pick, says] of [['palette', 'label[for="palette-navy-brass"]', 'Navy & brass'], ['items', 'label[for="item-sofa"]', '1 picked'], ['approach', 'label[for="keep-existing"]', 'Rearrange it']]) {
      await row(id).click();
      const panel = page.locator(`#configure-${id}-body`);
      await expect(panel).toBeVisible();
      await expect(panel.locator('.options-head')).toBeInViewport();
      await expect(page.locator('#style-options')).toBeHidden();
      await expect(page.locator('#generate-btn')).toBeInViewport();
      await page.locator(pick).click();
      if (id === 'items') await page.keyboard.press('Escape');
      else await panel.getByRole('button', { name: 'Done' }).click();
      await expect(panel).toBeHidden();
      await expect(page.locator('#style-options')).toBeVisible();
      await expect(row(id).locator('[data-section-value]')).toHaveText(says);
      await expect(row(id)).toBeFocused();
    }
    // Rearranging adds nothing, so there are no items to pick.
    await expect(row('items')).toBeHidden();
    await context.close();
  }
});

test('the photo is shown whole at any shape, with its buttons', async ({ browser }) => {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 1024, height: 700 }, { width: 390, height: 844 }]) {
    for (const [w, h] of [[1600, 1200], [1200, 1600], [2000, 900]]) {
      const context = await browser.newContext({ viewport, baseURL: test.info().project.use.baseURL });
      const page = await context.newPage();
      await mockBackend(page);
      await page.goto('/');
      await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(w, h) });
      const photo = page.locator('#room-preview');
      await expect(photo).toBeInViewport({ ratio: 1 });
      await expect.poll(async () => { const b = await photo.boundingBox(); return Math.abs(b.width / b.height - w / h); }).toBeLessThan(0.03);
      for (const id of ['#change-image-btn', '#wizard-quick-edit-btn', '#wizard-feng-shui-btn']) await expect(page.locator(id)).toBeInViewport({ ratio: 1 });
      await context.close();
    }
  }
});

/** Hold back the server's first answer (who's signed in). @returns {() => void} let it answer */
async function slowStart(page) {
  let answer;
  const held = new Promise((resolve) => { answer = resolve; });
  await page.route(/\/api\/config$/, async (route) => { await held; await route.fallback(); });
  return answer;
}

test('while the server is still answering: a photo can be chosen, dropped or sampled, and Generate waits its turn', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const seen = await mockBackend(page, { subscribed: true });
  const answer = await slowStart(page);
  await page.goto('/');
  const generate = page.locator('#generate-btn');
  const photo = { name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(1200, 900) };

  // A sample room, then back out of it.
  await page.locator('.upload-sample').first().click();
  await expect(generate).toBeVisible();
  await generate.click();
  await expect(generate).toHaveText(/Getting ready/);
  await page.locator('#configure-back-btn').click();

  // A dropped photo stays in the app. What was pressed for the last one is forgotten.
  await page.evaluate(async (b64) => {
    const file = new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'room.png', { type: 'image/png' });
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    for (const type of ['dragenter', 'dragover', 'drop']) document.getElementById('upload-section').dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
  }, photo.buffer.toString('base64'));
  await expect(generate).toBeVisible();
  await expect(generate).toHaveText(/Generate design/);
  await page.locator('#configure-back-btn').click();

  // A picked one. A style can be chosen, and only the last thing pressed runs.
  await page.locator('#room-upload').setInputFiles(photo);
  await expect(generate).toBeVisible();
  // Someone signed in isn't told to sign in while we find out.
  await expect(page.locator('#wizard-container .model-pref-upsell')).toHaveCount(0);
  await page.locator('#style-options label[for="style-bohemian"]').click();
  await expect(page.locator('#style-bohemian')).toBeChecked();
  await page.locator('#wizard-quick-edit-btn').click();
  await expect(page.locator('#wizard-quick-edit-btn')).toHaveAttribute('aria-busy', 'true');
  await generate.click();
  await expect(generate).toHaveAttribute('aria-busy', 'true');
  await expect(page.locator('#wizard-quick-edit-btn')).not.toHaveAttribute('aria-busy', 'true');
  expect(seen.predictions).toHaveLength(0);

  // The answer is in: it runs once, signed in, without another press.
  answer();
  await expect(page.locator('#design-history-strip .design-history-thumb')).toHaveCount(2, { timeout: 30_000 });
  expect(seen.predictions).toHaveLength(1);
  expect(JSON.stringify(seen.predictions[0])).toMatch(/bohemian/i);
  await expect(page.locator('#auth-modal')).toBeHidden();
  await expect(page.locator('#quick-edit-panel')).toBeHidden();
});

test('a sign-in still in the address survives choosing a photo before the server answers', async ({ page }) => {
  await mockBackend(page);
  const answer = await slowStart(page);
  await page.goto('/#access_token=test&type=magiclink');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(1200, 900) });
  await expect(page.locator('#generate-btn')).toBeVisible();
  expect(new URL(page.url()).hash).toContain('access_token=test');
  answer();
  await expect(page).toHaveURL(/\/design$/);
  await expect(page.locator('#generate-btn')).toBeVisible();
});

test('a photo picked before the app’s own code has loaded is used, not lost', async ({ page }) => {
  await mockBackend(page);
  let load;
  const held = new Promise((resolve) => { load = resolve; });
  await page.route(/\/src\/main\.js|\/assets\/.*\.js/, async (route) => { await held; await route.fallback(); });
  await page.goto('/', { waitUntil: 'commit' });
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(1200, 900) });
  load();
  // Taken once, and the box is free for the same photo again.
  await expect(page.locator('#room-preview')).toHaveAttribute('src', /^data:image\//);
  await expect(page.locator('#generate-btn')).toBeVisible();
  expect(await page.locator('#room-upload').evaluate((el) => el.files.length)).toBe(0);
});

test('dropping a photo uses it; dragging something else says so, and dropping it explains why not', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/');
  const zone = page.locator('#upload-container');

  // A PDF on its way in: the card says it won't take it, before the drop.
  await dragFiles(page, [{ name: 'floorplan.pdf', type: 'application/pdf' }], { drop: false });
  await expect(zone).toHaveClass(/is-drag-over/);
  await expect(zone).toHaveClass(/is-drag-invalid/);
  await expect(page.locator('.upload-drop-text--bad')).toBeVisible();
  await page.dispatchEvent('#upload-container', 'drop', { dataTransfer: await page.evaluateHandle(() => {
    const d = new DataTransfer(); d.items.add(new File(['x'], 'floorplan.pdf', { type: 'application/pdf' })); return d;
  }) });
  await expect(zone).not.toHaveClass(/is-drag-over/);

  // Said under the buttons, not in a dialog, with the way round it.
  const problem = page.locator('#upload-problem');
  await expect(problem).toBeVisible();
  await expect(problem).toHaveAttribute('role', 'alert');
  await expect(page.locator('#upload-problem-title')).toHaveText('“floorplan.pdf” isn’t a photo');
  await expect(page.locator('#upload-problem-action')).toHaveText('Upload a photo');
  await expect(page.locator('#alert-modal')).not.toHaveClass(/show/);
  await page.locator('#upload-problem-close').click();
  await expect(problem).toBeHidden();

  // A photo among other files: the photo is the one used.
  await dragFiles(page, [
    { name: 'notes.txt', type: 'text/plain' },
    { name: 'room.png', type: 'image/png', buffer: roomPhotoPng(1200, 900) },
  ]);
  await expect(page.locator('#wizard-container')).toBeVisible();
  await expect(problem).toBeHidden();
});

test('when the camera cannot open, home says why and offers the way round it', async ({ browser }) => {
  const stubCamera = ([errName, kinds]) => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('no', errName));
    navigator.mediaDevices.enumerateDevices = () => Promise.resolve(kinds.map((kind) => ({ kind })));
  };

  // A laptop that refused permission: allow it, or upload instead.
  let context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  let page = await context.newPage();
  await page.addInitScript(stubCamera, ['NotAllowedError', ['videoinput']]);
  await mockBackend(page);
  await page.goto('/');
  await page.locator('#camera-btn').click();
  await expect(page.locator('#upload-problem-title')).toHaveText('Camera access is off');
  await expect(page.locator('#upload-problem-action')).toHaveText('Upload a photo');
  await expect(page.locator('.camera-view')).toHaveCount(0);
  await expect(page.locator('#camera-btn')).toBeFocused();
  await context.close();

  // A laptop with no camera at all: "Take a photo" isn't offered.
  context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  page = await context.newPage();
  await page.addInitScript(stubCamera, ['NotFoundError', ['audioinput']]);
  await mockBackend(page);
  await page.goto('/');
  await expect(page.locator('.upload-actions')).toBeVisible();
  await expect(page.locator('#camera-btn')).toBeHidden();
  await context.close();

  // A phone: the camera app needs no permission from the site, so offer that.
  context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  page = await context.newPage();
  await page.addInitScript(stubCamera, ['NotAllowedError', []]);
  await mockBackend(page);
  await page.goto('/');
  await expect(page.locator('#camera-btn')).toBeVisible();
  await page.locator('#camera-btn').tap();
  await expect(page.locator('#upload-problem-action')).toHaveText('Open camera app');
  const chooser = page.waitForEvent('filechooser');
  await page.locator('#upload-problem-action').tap();
  const picked = await chooser;
  expect(await picked.element().getAttribute('capture')).toBe('environment');
  await context.close();
});

// ── Phones (TASKS.md R1) ───────────────────────────────────────────────────

const phone = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' };

test('on a touch screen, every control on the main screens is at least 44px', async ({ browser }) => {
  test.setTimeout(120_000);
  const problems = [];
  const check = async (page, name, scope) => {
    for (const p of await smallTargets(page, scope ? { scope } : {})) problems.push(`${name}: ${p}`);
  };
  const context = await browser.newContext(phone);
  const page = await context.newPage();
  await signIn(page);
  await mockBackend(page, { designs: [savedDesign(1, 'Japandi')] });
  await page.goto('/');
  await expect(page.locator('#use-saved-btn')).toBeVisible();
  await check(page, 'home');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(2000, 1500) });
  await expect(page.locator('#wizard-container')).toBeVisible();
  await check(page, 'configure');
  await page.locator('#generate-btn').tap();
  await expect(page.locator('#design-carousel .generated-image').first()).toHaveAttribute('src', RESULT_URL, { timeout: 30_000 });
  await check(page, 'results');
  // On a phone the results cover the app header: its menu is a step back.
  await page.locator('#back-to-options-btn').tap();
  await page.locator('#user-menu-btn').tap();
  await check(page, 'account menu', 'header');
  await page.goto('/library/designs');
  await expect(page.locator('.library-card').first()).toBeVisible();
  await check(page, 'library');
  await page.goto('/upgrade');
  await check(page, 'upgrade');
  await page.goto('/build');
  await expect(page.locator('#woodworking-editor-screen')).toBeVisible();
  await check(page, 'woodworking', '#woodworking-editor-screen');
  await page.goto('/plan');
  await expect(page.locator('#more-menu-btn')).toBeVisible();
  await check(page, 'floor plan', '#layout-editor-screen');
  await page.locator('#more-menu-btn').tap();
  await check(page, 'floor plan, More', '#layout-editor-screen');
  await context.close();

  const signedOut = await browser.newContext(phone);
  const p2 = await signedOut.newPage();
  await mockBackend(p2);
  await p2.goto('/?auth=signin');
  await expect(p2.locator('#auth-modal')).toBeVisible();
  await check(p2, 'sign in', '#auth-modal');
  await signedOut.close();
  expect(problems).toEqual([]);
});

test('on a touch screen, Change photo is there without hovering, and opens the picker', async ({ browser }) => {
  const context = await browser.newContext(phone);
  const page = await context.newPage();
  await mockBackend(page);
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(1600, 1200) });
  await expect(page.locator('#wizard-container')).toBeVisible();
  const change = page.locator('#change-image-btn');
  await expect(change).toBeVisible();
  await expect(change).toBeInViewport({ ratio: 1 });
  // It does what it says: the file picker opens.
  const chooser = page.waitForEvent('filechooser');
  await change.tap();
  await chooser;
  await context.close();
});

test('the floor plan Options open on a phone, and tapping the plan closes them without drawing', async ({ browser }) => {
  const context = await browser.newContext(phone);
  const page = await context.newPage();
  await signIn(page);
  const seen = await mockBackend(page, { subscribed: true });
  await page.goto('/plan');
  const toggle = page.locator('#layout-options-toggle');
  const panel = page.locator('#layout-options-panel');
  await expect(panel).toBeHidden();

  await page.locator('.floor-tool[data-tool="wall"]').tap();
  await press(page, '#layout-options-toggle');
  await expect(panel).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  // Not clipped by the tool strip: the whole panel is on screen.
  const box = await panel.boundingBox();
  expect(box.height).toBeGreaterThan(200);
  await page.locator('#snap-to-grid').tap();
  await expect(page.locator('#snap-to-grid')).not.toBeChecked();

  // A tap on the plan, with the wall tool on: the panel closes, no wall starts.
  // (If it had, the next tap would finish a wall.)
  const svg = await page.locator('#layout-svg').boundingBox();
  const at = (fx, fy) => page.touchscreen.tap(svg.x + svg.width * fx, svg.y + svg.height * fy);
  await at(0.5, 0.05);
  await expect(panel).toBeHidden();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await page.waitForTimeout(250);
  await at(0.3, 0.5);
  await page.waitForTimeout(250);
  expect(await page.locator('#walls-layer > *').count(), 'the closing tap started nothing').toBe(0);
  await at(0.7, 0.5);
  await expect(page.locator('#walls-layer > *').first()).toBeAttached();

  // Escape closes it too, back to the button.
  await press(page, '#layout-options-toggle');
  await expect(panel).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(page.locator('#more-menu-btn')).toBeFocused();
  expect(seen.clientErrors).toEqual([]);
  await context.close();
});

test('a landscape phone gets the plan most of the screen, and a shorter header', async ({ browser }) => {
  const context = await browser.newContext({ ...phone, viewport: { width: 844, height: 390 } });
  const page = await context.newPage();
  await signIn(page);
  await mockBackend(page, { subscribed: true });
  // A desktop visit left both panels open: a phone on its side ignores that.
  await page.addInitScript(() => localStorage.setItem('decorait-layout-sidebar-state', JSON.stringify({ leftCollapsed: false, rightCollapsed: false })));
  await page.goto('/plan');
  await expect(page.locator('#layout-toolbar')).toHaveClass(/is-collapsed/);
  await expect(page.locator('#furniture-panel')).toHaveClass(/is-collapsed/);
  const plan = await page.locator('.layout-canvas-container').boundingBox();
  expect(plan.width, 'the plan takes most of the width').toBeGreaterThan(844 * 0.75);
  expect(plan.height).toBeGreaterThan(390 * 0.6);
  // Either panel still opens from its edge: the edge button is there without
  // hovering, and finger-sized.
  const edge = page.locator('#layout-toolbar-toggle');
  await expect(edge).toBeVisible();
  expect((await edge.boundingBox()).width).toBeGreaterThanOrEqual(44);
  await edge.tap();
  await expect(page.locator('#layout-toolbar')).not.toHaveClass(/is-collapsed/);
  expect(await smallTargets(page, { scope: '#layout-editor-screen' }), 'every control finger-sized here too').toEqual([]);
  await page.goto('/build');
  await expect(page.locator('#woodworking-editor-screen')).toBeVisible();
  expect(await smallTargets(page, { scope: '#woodworking-editor-screen' }), 'and in woodworking').toEqual([]);

  await context.close();

  // The app header gives back some of the little height there is.
  const home = await browser.newContext({ ...phone, viewport: { width: 844, height: 390 } });
  const p2 = await home.newPage();
  await mockBackend(p2);
  await p2.goto('/');
  await expect(p2.locator('.upload-actions')).toBeVisible();
  const header = await p2.locator('header').first().boundingBox();
  expect(header.height).toBeLessThan(70);
  const small = [];
  for (const p of await smallTargets(p2)) small.push(`home: ${p}`);
  await p2.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(1600, 1200) });
  await expect(p2.locator('#wizard-container')).toBeVisible();
  // The photo sits beside the options, not above them.
  const photo = await p2.locator('.configure-photo').boundingBox();
  const options = await p2.locator('.configure-options').boundingBox();
  expect(photo.x).toBeGreaterThan(options.x + options.width - 1);
  expect(photo.height).toBeGreaterThan(150);
  for (const p of await smallTargets(p2)) small.push(`configure: ${p}`);
  await p2.locator('#generate-btn').tap();
  await expect(p2.locator('#design-carousel .generated-image').first()).toHaveAttribute('src', RESULT_URL, { timeout: 30_000 });
  for (const p of await smallTargets(p2)) small.push(`results: ${p}`);
  expect(small).toEqual([]);
  await home.close();
});

test('opening the home page shows home, with the last design offered, not reopened', async ({ page }) => {
  const seen = await mockBackend(page);
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(1600, 1200) });
  await page.locator('#generate-btn').click();
  await expect(page.locator('#design-carousel .generated-image').first()).toHaveAttribute('src', RESULT_URL, { timeout: 30_000 });
  await page.waitForTimeout(500); // the session is saved in the background

  // Typing the address, or following a link to the site: home, not the result.
  await page.goto('/');
  const resume = page.locator('#upload-resume');
  await expect(resume).toBeVisible();
  await expect(resume).toContainText('Continue your last design');
  await expect(page.locator('#upload-resume-meta')).toHaveText(/^[A-Z].*, 1 version$/);
  await expect(page.locator('#upload-resume-thumb')).toHaveAttribute('src', /^data:image/);
  await page.waitForTimeout(300);
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator('#results-section')).toBeHidden();

  // One tap puts it back.
  await resume.click();
  await expect(page.locator('#results-section')).toBeVisible();
  await expect(page).toHaveURL(/\/result/);

  // A checkout coming back to the home page still lands on the design.
  await page.goto('/?payment=cancelled');
  await expect(page.locator('#results-section')).toBeVisible();
  await expect(resume).toBeHidden();

  // A new photo replaces the offer.
  await page.goto('/');
  await expect(resume).toBeVisible();
  await page.locator('#room-upload').setInputFiles({ name: 'room2.png', mimeType: 'image/png', buffer: roomPhotoPng(1200, 900) });
  await expect(page.locator('#wizard-container')).toBeVisible();
  await expect(resume).toBeHidden();
  expect(seen.predictions.length).toBe(1);
});

/**
 * Boxes inside the results screen that scroll up and down on their own, or
 * clip their content: each would be a scrollbar beside the page's.
 */
function innerScrollers(page) {
  return page.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll('#results-section *')) {
      if (el.offsetParent === null) continue;
      const s = getComputedStyle(el);
      if (!/(auto|scroll|hidden)/.test(s.overflowY) || el.scrollHeight <= el.clientHeight + 1) continue;
      // A box whose own content fits but whose padding a child's focus ring or
      // shadow pokes past isn't a scroller; anything taller than 4px is.
      if (el.scrollHeight - el.clientHeight <= 4) continue;
      out.push(`${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}.${String(el.className).split(' ')[0]} ${el.scrollHeight}/${el.clientHeight}`);
    }
    return out;
  });
}

/** Results with nine entries: the original and eight versions, each its own image. */
async function resultsWithVersions(page, count, backend = {}) {
  await signIn(page);
  await mockBackend(page, { subscribed: true, ...backend });
  let v = 0;
  await page.route(/\/replicate\/poll/, (route) => route.fulfill({ json: { id: 'pred_test_1', status: 'succeeded', output: [`${RESULT_URL}?v=${++v}`], savedDesignId: null } }));
  await page.route(/replicate\.delivery\/test\/result\.png\?v=/, (route) => route.fulfill({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: roomPhotoPng(800, 600) }));
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(2000, 1500) });
  await page.locator('#generate-btn').click();
  const thumbs = page.locator('#design-history-strip .design-history-thumb');
  await expect(thumbs).toHaveCount(2, { timeout: 30_000 });
  for (let n = 2; n <= count; n++) {
    await page.locator('#refinement-input').fill(`Change ${n}`);
    await page.locator('#regenerate-btn').click();
    await expect(thumbs).toHaveCount(n + 1, { timeout: 30_000 });
  }
  await page.locator('#refinement-input').fill('');
  return thumbs;
}

test('Back from the results starts at the top of the options, and Feedback covers none of the photo\'s buttons', async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 700 });
  await resultsWithVersions(page, 1);
  await page.locator('#back-to-options-btn').click();
  await expect(page.locator('#return-to-results')).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => scrollY)).toBe(0);

  // A tall photo is the one that brings its buttons down to Feedback.
  await page.locator('#room-upload').setInputFiles({ name: 'tall.png', mimeType: 'image/png', buffer: roomPhotoPng(900, 1500) });
  await expect(page.locator('.is-tall').first()).toBeAttached();
  const feedback = await page.locator('.feedback-fab').boundingBox();
  const buttons = await page.locator('.wizard-upload-actions').boundingBox();
  expect(buttons.y + buttons.height).toBeLessThanOrEqual(feedback.y);
});

test('results scroll as one page: versions fold behind "+N more", the refine box never scrolls empty', async ({ browser }) => {
  test.setTimeout(120_000);
  for (const [name, options] of [
    ['desktop', { viewport: { width: 1280, height: 720 } }],
  ]) {
    const context = await browser.newContext({ ...options, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const thumbs = await resultsWithVersions(page, 8);
    const more = page.locator('#design-history-strip .design-history-more');

    // Two rows: the original, the newest four, and "+4 more".
    await expect(more, name).toBeVisible();
    await expect(more, name).toHaveText(/\+4\s*more/);
    await expect(more, name).toHaveAttribute('aria-expanded', 'false');
    await expect(thumbs.filter({ visible: true }), name).toHaveText(['Original', 'v5', 'v6', 'v7', 'v8']);
    expect(await innerScrollers(page), `${name}: nothing scrolls inside the results`).toEqual([]);

    // Opened in place, then folded again.
    await more.click();
    await expect(more, name).toHaveAttribute('aria-expanded', 'true');
    await expect(more, name).toHaveText('Show fewer');
    await expect(more, name).toBeFocused();
    await expect(thumbs.filter({ visible: true }), name).toHaveCount(9);
    expect(await innerScrollers(page), `${name}: opened, still one scroll`).toEqual([]);
    await more.click();
    await expect(thumbs.filter({ visible: true }), name).toHaveCount(5);

    // An older version picked from the opened list stays in view once folded.
    await more.click();
    await thumbs.nth(2).click();
    await more.click();
    await expect(thumbs.filter({ visible: true }), name).toHaveText(['Original', 'v2', 'v6', 'v7', 'v8']);
    await context.close();
  }

  // On phones and iPads the versions are one sideways strip: nothing folds.
  for (const [name, options] of [
    ['phone', phone],
    ['iPad landscape', { viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' }],
  ]) {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    const thumbs = await resultsWithVersions(page, 7);
    await expect(page.locator('#design-history-strip .design-history-more'), name).toBeHidden();
    await expect(thumbs.filter({ visible: true }), name).toHaveCount(8);
    expect(await innerScrollers(page), name).toEqual([]);
    await context.close();
  }
});

test('on every iPad the results fit one screen, with room below, and the frame hugs the photo', async ({ browser }) => {
  test.setTimeout(180_000);
  // Safari's visible page on each, its toolbar taken off.
  for (const [name, width, height] of [
    ['mini landscape', 1133, 660], ['10.2-inch landscape', 1080, 726], ['Air landscape', 1180, 745], ['Pro 13 landscape', 1366, 950],
    ['9.7-inch portrait', 768, 954], ['Air portrait', 820, 1106], ['Pro 13 portrait', 1024, 1292],
  ]) {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
    const page = await context.newPage();
    // Every width the photo is drawn at, frame by frame: a new version used to
    // flash it at the default size first.
    await page.addInitScript(() => {
      window.__widths = new Set();
      const tick = () => {
        const photo = document.querySelector('#results-section:not(.hidden) .original-image');
        if (photo?.naturalWidth) window.__widths.add(Math.round(photo.closest('.results-display').getBoundingClientRect().width));
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    const thumbs = await resultsWithVersions(page, 6);
    const look = () => page.evaluate(() => {
      const box = (s) => { const b = document.querySelector(`#results-section ${s}`).getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height }; };
      return {
        doc: document.scrollingElement.scrollHeight, photo: box('.results-display'), versions: box('.design-history'),
        strip: box('.design-history-strip'), active: box('.design-history-thumb.active'),
        tools: [...document.querySelectorAll('#results-section .results-header-actions > button:not([hidden])')].map((b) => ({ w: Math.round(b.getBoundingClientRect().width), fits: b.scrollWidth <= b.clientWidth })),
        button: box('#regenerate-btn'), refine: box('.refinement-area'),
      };
    });
    await expect.poll(async () => (await look()).doc, name).toBe(height);
    const at = await look();
    expect(await page.evaluate(() => [...window.__widths]), `${name}: one size from version to version`).toEqual([Math.round(at.photo.width)]);
    expect(height - Math.max(at.refine.bottom, at.versions.bottom), `${name}: a margin below`).toBeGreaterThan(23);
    expect(at.button.bottom, `${name}: the button is inside its box`).toBeLessThanOrEqual(at.refine.bottom - 8);
    expect(at.versions.top, `${name}: versions under the photo`).toBeGreaterThanOrEqual(at.photo.bottom);
    expect(at.versions.width, `${name}: room for several versions`).toBeGreaterThan(400);
    expect(at.active.right, `${name}: the version on screen shows whole`).toBeLessThanOrEqual(at.strip.right + 1);
    expect(new Set(at.tools.map((t) => t.w)).size, `${name}: equal tools`).toBe(1);
    expect(at.tools.every((t) => t.fits), `${name}: no tool's name is cut off`).toBe(true);
    // No bands above or below the photo (4:3 here): it's never shorter than its frame.
    expect(at.photo.height, `${name}: no bands above and below`).toBeLessThanOrEqual(at.photo.width * 0.75 + 4);

    // A tap on the photo starts selecting, in the refine box; the photo stays put.
    await tapPhoto(page, 0.25, 0.3, { touch: true }); // not on the divider's handle, in the middle
    await expect(page.locator('#results-section .refinement-area .region-menu')).toBeVisible();
    await expect(page.locator('#results-section .results-live-hint')).toBeVisible();
    expect((await look()).photo, `${name}: the photo stays put while selecting`).toEqual(at.photo);
    await page.locator('.region-menu').getByRole('button', { name: 'Clear selection' }).tap();
    await expect(page.locator('#results-section .refinement-area .region-menu')).toBeHidden();
    await thumbs.first().tap();
    await expect.poll(async () => (await look()).photo, `${name}: and on the original`).toEqual(at.photo);
    await context.close();
  }
});

test('desktop results are as tall as their content: no blank space below, and no scroll when it fits', async ({ browser }) => {
  test.setTimeout(90_000);
  const height = (page) => page.evaluate(() => ({ doc: document.scrollingElement.scrollHeight, vh: innerHeight }));
  // Original and four versions (two rows), no Shop this look: the panel is
  // the tallest it gets without folding.
  const context = await browser.newContext({ viewport: { width: 1440, height: 1020 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  await resultsWithVersions(page, 4, { shop: { enabled: false } });
  expect(await height(page), 'fits a 1440x1020 window').toEqual({ doc: 1020, vh: 1020 });
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(() => height(page), 'fits a 1440x900 window too').toEqual({ doc: 900, vh: 900 });

  // Shorter than the panel: the page scrolls by the panel's overflow and no
  // more. (The grid used to add a blank 1fr row as tall as 380px.)
  await page.setViewportSize({ width: 1440, height: 640 });
  await expect.poll(() => page.evaluate(() => document.scrollingElement.scrollHeight)).toBeLessThan(900);
  const panelBottom = await page.evaluate(() => {
    const b = document.querySelector('#results-section .results-actions').getBoundingClientRect();
    return Math.round(b.bottom + scrollY);
  });
  const { doc } = await height(page);
  // Below the last button: the empty Shop row's gap (16) and main's padding (32).
  expect(doc - panelBottom, 'no blank space below the panel').toBeLessThanOrEqual(48);

  // Scrolled, the title and photo don't move at all: only the panel beside
  // them scrolls. (The photo used to scroll up 108px before sticking.)
  const left = () => page.evaluate(() => ['.results-header', '.results-display']
    .map((s) => document.querySelector(`#results-section ${s}`).getBoundingClientRect().top));
  await page.evaluate(() => window.scrollTo(0, 0));
  const before = await left();
  await page.evaluate(() => window.scrollTo(0, document.scrollingElement.scrollHeight));
  expect(await page.evaluate(() => scrollY), 'the page did scroll').toBeGreaterThan(0);
  // (Within the part of a pixel that the page's own scroll is rounded by.)
  (await left()).forEach((top, i) => expect(Math.abs(top - before[i]), 'the title and photo stay where they were').toBeLessThan(1));
  const overlap = await page.evaluate(() => document.querySelector('header').getBoundingClientRect().bottom - document.querySelector('#results-section .results-display').getBoundingClientRect().top);
  expect(overlap, 'the header covers none of the photo').toBeLessThanOrEqual(0);

  // Floor Plan covers the results entirely, even scrolled to Shop this look.
  await page.locator('#layout-editor-btn').click();
  await expect(page.locator('#layout-editor-screen')).toBeVisible();
  const leaks = await page.evaluate(() => {
    const out = [];
    for (let x = 10; x < innerWidth; x += 60) {
      for (let y = 10; y < innerHeight; y += 60) {
        const el = document.elementFromPoint(x, y);
        if (el && !el.closest('#layout-editor-screen')) out.push(`${x},${y}: ${el.className || el.tagName}`);
      }
    }
    return out;
  });
  expect(leaks, 'nothing from the results shows over the editor').toEqual([]);
  await context.close();
});

test('on phones and iPads the versions stay clear of the tools, and the photo keeps its size whichever version is picked', async ({ browser }) => {
  test.setTimeout(120_000);
  const box = (page, sel) => page.locator(sel).evaluate((el) => {
    const b = el.getBoundingClientRect();
    return { left: Math.round(b.left), right: Math.round(b.right), top: Math.round(b.top), bottom: Math.round(b.bottom) };
  });
  for (const [name, options] of [
    ['phone 375', { ...phone, viewport: { width: 375, height: 812 } }],
    ['phone 430', { ...phone, viewport: { width: 430, height: 932 } }],
    ['iPad portrait', { viewport: { width: 820, height: 1180 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' }],
    ['iPad landscape', { viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' }],
  ]) {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    const thumbs = await resultsWithVersions(page, 3);
    await page.waitForTimeout(300);

    // The strip and the tools beside it don't overlap (they shared one cell
    // and the strip ran under "Edit one thing").
    const strip = await box(page, '#design-history-strip');
    const tools = await box(page, '#results-section .results-header-actions');
    const besideEachOther = strip.bottom > tools.top && strip.top < tools.bottom;
    if (besideEachOther) expect(strip.right, `${name}: versions end before the tools`).toBeLessThanOrEqual(tools.left);

    // Picking an older version shows the "builds on" note without resizing
    // the photo (it was a new row that took ~60px from the photo).
    const before = await box(page, '#results-section .results-display');
    // Taps: a mouse click in touch emulation turns Chrome's pointer to fine,
    // which drops the 44px touch sizes and moves everything.
    await thumbs.nth(1).tap();
    await expect(page.locator('#refinement-base'), name).toBeVisible();
    // Polled: on iPad the frame is refitted when the version's image loads.
    await expect.poll(() => box(page, '#results-section .results-display'), { message: `${name}: same photo size on an older version`, timeout: 3000 }).toEqual(before);
    await page.locator('#refinement-base-latest').tap();
    await expect(page.locator('#refinement-base'), name).toBeHidden();
    await expect.poll(() => box(page, '#results-section .results-display'), { message: `${name}: and back on the latest`, timeout: 3000 }).toEqual(before);
    await context.close();
  }
});

/**
 * Results where each version is its own image, a slightly different width
 * (v1 808px, v2 816px…), so a request's input image says which one it was.
 */
async function distinctVersions(page) {
  let v = 0;
  await page.route(/\/replicate\/poll/, (route) => route.fulfill({ json: { id: 'pred_test_1', status: 'succeeded', output: [`${RESULT_URL}?v=${++v}`], savedDesignId: null } }));
  await page.route(/replicate\.delivery\/test\/result\.png\?v=/, (route) => {
    const n = Number(new URL(route.request().url()).searchParams.get('v'));
    return route.fulfill({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: roomPhotoPng(800 + n * 8, 600) });
  });
}

/** Width of the image a prediction was sent (its data URI decoded in the page). */
function sentImageWidth(page, prediction) {
  const image = prediction.input.image_input?.[0] || prediction.input.image;
  return page.evaluate((src) => new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img.naturalWidth);
    img.onerror = () => resolve(-1);
    img.src = src;
  }), image);
}

test('a version that moved the room says so on the photo, and Try again names what to bring back', async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page);
  const seen = await mockBackend(page, {
    subscribed: true,
    structure: { changes: [{ part: 'the window on the left wall', change: 'is gone' }, { part: 'a door on the back wall', change: 'was added' }] },
  });
  await distinctVersions(page);
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(2000, 1500) });
  await page.locator('#generate-btn').click();
  const thumbs = page.locator('#design-history-strip .design-history-thumb');
  await expect(thumbs).toHaveCount(2, { timeout: 30_000 });

  // Nano Banana is told to keep the room, after what the run asks for.
  const first = seen.predictions[0];
  expect(first.version).toBe('google/nano-banana');
  expect(first.input.prompt).toMatch(/\. Keep the room itself exactly as it is in the photo, unless the instruction above asks to change part of it: the same camera position/);

  // Compared with the photo it started from, with what was asked.
  await expect.poll(() => seen.structureChecks.length).toBe(1);
  const check = seen.structureChecks[0];
  expect(first.input.prompt.startsWith(check.instruction), 'the request, without the keep-the-room text').toBe(true);
  expect(check.instruction).not.toContain('Keep the room itself');
  expect(check.before).toMatch(/^data:image\/jpeg;base64,/);
  expect(check.after).toMatch(/^data:image\/jpeg;base64,/);
  expect(check.before, 'two different pictures').not.toBe(check.after);

  // The flag sits on the photo and says what changed.
  const flag = page.locator('#structure-flag-btn');
  await expect(flag).toBeVisible();
  await expect(flag).toHaveText('Room changed');
  await flag.click();
  await expect(page.locator('#structure-pop')).toBeVisible();
  await expect(page.locator('#structure-pop-text')).toHaveText('The window on the left wall is gone. A door on the back wall was added.');
  await expect(page.locator('#structure-pop-cost'), 'a free run costs nothing to try again').toBeHidden();
  await page.keyboard.press('Escape');
  await expect(page.locator('#structure-pop')).toBeHidden();

  // Try again: a take of this version, naming what to bring back.
  await flag.click();
  await page.locator('#structure-retry-btn').click();
  await expect(thumbs).toHaveCount(3, { timeout: 30_000 });
  const retry = seen.predictions.at(-1);
  expect(retry.input.prompt.startsWith(check.instruction), 'the same request').toBe(true);
  expect(retry.input.prompt).toMatch(/In particular, keep the window on the left wall exactly as in the photo\. Do not add a door on the back wall\.$/);
  expect(await sentImageWidth(page, retry), 'from the same photo as the version it retries').toBe(await sentImageWidth(page, first));

  // The retry is checked too; Keep it puts the flag away for that version.
  await expect.poll(() => seen.structureChecks.length).toBe(2);
  await expect(flag).toBeVisible();
  await flag.click();
  await page.locator('#structure-keep-btn').click();
  await expect(page.locator('#structure-flag')).toBeHidden();
  // Each version keeps its own answer; the original has none.
  await thumbs.nth(1).click();
  await expect(page.locator('#structure-flag')).toBeVisible();
  await thumbs.first().click();
  await expect(page.locator('#structure-flag')).toBeHidden();
  expect(seen.clientErrors).toEqual([]);
});

test('the room check failing or finding nothing shows no flag', async ({ page }) => {
  test.setTimeout(60_000);
  await signIn(page);
  const seen = await mockBackend(page, { subscribed: true, structure: 503 });
  await distinctVersions(page);
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(2000, 1500) });
  await page.locator('#generate-btn').click();
  const thumbs = page.locator('#design-history-strip .design-history-thumb');
  await expect(thumbs).toHaveCount(2, { timeout: 30_000 });
  await expect.poll(() => seen.structureChecks.length).toBe(1);
  await page.waitForTimeout(300);
  await expect(page.locator('#structure-flag')).toBeHidden();
});

test('Another take re-runs what made the version on screen, from the image it started from', async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page);
  const seen = await mockBackend(page, { subscribed: true });
  await distinctVersions(page);
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(2000, 1500) });
  await page.locator('#generate-btn').click();
  const thumbs = page.locator('#design-history-strip .design-history-thumb');
  await expect(thumbs).toHaveCount(2, { timeout: 30_000 });
  const button = page.locator('#regenerate-btn');

  // v2: a typed change to v1.
  await page.locator('#refinement-input').fill('Add a few more plants.');
  await expect(button).toHaveText(/Apply change/);
  await button.click();
  await expect(thumbs).toHaveCount(3, { timeout: 30_000 });
  expect(await sentImageWidth(page, seen.predictions.at(-1)), 'the change was made to v1').toBe(808);

  // Another take of v2: the same instruction, on v1 again — not on v2.
  await expect(button).toHaveText(/Another take/);
  await button.click();
  await expect(thumbs).toHaveCount(4, { timeout: 30_000 });
  const take = seen.predictions.at(-1);
  expect(take.input.prompt, 'the same instruction, room kept').toMatch(/^Add a few more plants\. Keep the room itself exactly as it is in the photo/);
  expect(await sentImageWidth(page, take), 'started from v1, as v2 did').toBe(808);
  await expect(thumbs.last()).toHaveAttribute('aria-pressed', 'true');

  // A take of v1 starts from the original photo, with v1's prompt.
  await thumbs.nth(1).click();
  await expect(button).toHaveText(/Another take/);
  await button.click();
  await expect(thumbs).toHaveCount(5, { timeout: 30_000 });
  const fromOriginal = seen.predictions.at(-1);
  expect(fromOriginal.input.prompt || '').toBe(seen.predictions[0].input.prompt || '');
  const originalWidth = await sentImageWidth(page, seen.predictions[0]);
  expect(await sentImageWidth(page, fromOriginal), 'started from the original photo').toBe(originalWidth);

  // The original itself has no take: the button makes a new version.
  await thumbs.first().click();
  await expect(button).toHaveText(/New version/);
});

test('Upscale makes the version on screen HD in place, and the original has no Upscale', async ({ page }) => {
  test.setTimeout(60_000);
  const HD_URL = 'https://replicate.delivery/test/result-hd.png';
  await signIn(page);
  const seen = await mockBackend(page, { subscribed: true });
  // An upscale's poll answers with one URL (real-esrgan's output is a string).
  await page.route(/\/replicate\/poll/, (route) => {
    const last = seen.predictions.at(-1);
    const upscale = /real-esrgan/.test(last?.version || '');
    return route.fulfill({ json: { id: 'pred_test_1', status: 'succeeded', output: upscale ? HD_URL : [RESULT_URL], savedDesignId: null } });
  });
  await page.route(HD_URL, (route) => route.fulfill({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: roomPhotoPng(2048, 1536) }));
  await generateOnce(page);

  const upscale = page.locator('#results-upscale-btn');
  await expect(upscale).toBeVisible();
  await expect(upscale).toHaveText('Upscale');
  await expect(upscale).toHaveAccessibleName('Upscale v1 to HD');
  const before = seen.predictions.length;
  await upscale.click();
  await expect(upscale).toHaveText('HD', { timeout: 15_000 });
  await expect(upscale).toBeDisabled();
  await expect(upscale).toHaveAccessibleName('v1 is in HD');

  // One request: the pinned model, 2x, the version's image as a data URI.
  expect(seen.predictions.length).toBe(before + 1);
  const sent = seen.predictions.at(-1);
  expect(sent.version).toMatch(/^nightmareai\/real-esrgan:[0-9a-f]{64}$/);
  expect(sent.input.scale).toBe(2);
  expect(sent.input.image).toMatch(/^data:image\//);

  // The same version, now the HD image: on screen (what Save downloads) and in the strip.
  await expect(page.locator('#design-carousel .generated-image').first()).toHaveAttribute('src', HD_URL);
  const thumbs = page.locator('#design-history-strip .design-history-thumb');
  await expect(thumbs).toHaveCount(2);
  await expect(thumbs.last().locator('img')).toHaveAttribute('src', HD_URL);

  // Nothing to upscale on the original photo.
  await thumbs.first().click();
  await expect(upscale).toBeHidden();
  await thumbs.last().click();
  await expect(upscale).toHaveText('HD');
});

/** Upload the test photo and wait for the configure screen. */
async function toConfigure(page) {
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(2000, 1500) });
  await expect(page.locator('#wizard-container')).toBeVisible();
}

/** Open a choice's panel; the styles are there whenever no panel is. */
async function openSection(page, id) {
  const open = page.locator('.configure-section.is-open');
  if (await open.count()) await open.getByRole('button', { name: 'Done' }).click();
  if (id !== 'style') await page.locator(`#configure-${id} .configure-section-toggle`).click();
}

/** The name on the chosen style's tile. */
const chosenStyle = (page) => page.locator('#style-options .style-option:has(input:checked) .style-name');

/** Generate from the configure screen; the request the model was sent. */
async function generateFromConfigure(page, seen) {
  const before = seen.predictions.length;
  await page.locator('#generate-btn').click();
  await expect(page.locator('#design-carousel .generated-image').first()).toHaveAttribute('src', RESULT_URL, { timeout: 30_000 });
  expect(seen.predictions.length).toBe(before + 1);
  return seen.predictions.at(-1);
}

test('34 styles: the popular eight first, all of them under headings, and a chosen one stays in view', async ({ page }) => {
  await signIn(page);
  const seen = await mockBackend(page, { subscribed: true });
  // Any photo will do: the files are made by scripts/make-style-thumbnails.mjs.
  await page.route('**/styles/*.jpg', (route) => route.fulfill({ path: 'public/samples/apartment-japandi-after.jpg' }));
  await toConfigure(page);
  await openSection(page, 'style');
  // The catalogue's tiles; "Match a photo" (its own test) is always last.
  const tiles = page.locator('#style-options .style-option:not(.style-option-reference)');
  const more = page.locator('#style-more-btn');
  await expect(tiles).toHaveCount(8);
  await expect(more).toHaveText('All 34 styles');
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  // Each tile shows the sample room in that style, not a color strip.
  await expect(page.locator('label[for="style-japandi"] .style-photo img')).toHaveAttribute('src', '/styles/japandi.jpg');
  await expect(page.locator('#style-options .style-swatches')).toHaveCount(0);

  await more.click();
  await expect(tiles).toHaveCount(34);
  await expect(page.locator('#style-options .style-group-title')).toHaveText(['Modern & minimal', 'Natural & cozy', 'Classic & elegant', 'Bold & eclectic', 'From a photo']);
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await page.locator('label[for="style-dark-academia"]').click();
  await expect(chosenStyle(page)).toHaveText('Dark Academia');

  // Back to the short list: the chosen style is still there, and chosen.
  await more.click();
  await expect(tiles).toHaveCount(9);
  await expect(page.locator('#style-dark-academia')).toBeChecked();
  // "From the style" under Colors shows that style's colors.
  await openSection(page, 'palette');
  await expect(page.locator('label[for="palette-style"] .style-swatches > span').first()).toHaveCSS('background-color', 'rgb(47, 42, 38)');

  // The staging model has no "Dark Academia": the prompt model draws it.
  const sent = await generateFromConfigure(page, seen);
  expect(sent.version).toBe('google/nano-banana');
  expect(sent.input.prompt).toContain('dark academia style with deep wood bookshelves');
  expect(sent.input.prompt).not.toContain('Color palette');
  await saveToMyDesigns(page);
  await expect.poll(() => seen.designSaves.at(-1)?.metadata?.styleName).toBe('Dark Academia');
});

test('a color palette is sent with the style, and moves a run to the model that reads it', async ({ page }) => {
  await signIn(page);
  const seen = await mockBackend(page, { subscribed: true });

  // Scandinavian, no palette: the staging model draws it (it has that style).
  await toConfigure(page);
  await openSection(page, 'style');
  await page.locator('label[for="style-scandinavian"]').click();
  await expect(page.locator('#configure-palette [data-section-value]')).toHaveText('From the style');
  const plain = await generateFromConfigure(page, seen);
  expect(plain.version).toMatch(/^proplabs\/virtual-staging:/);
  expect(JSON.stringify(plain.input)).not.toContain('Color palette');

  // The same with Navy & brass: the prompt model, told the colors and to keep the walls.
  await toConfigure(page);
  await openSection(page, 'style');
  await page.locator('label[for="style-scandinavian"]').click();
  await openSection(page, 'palette');
  await page.locator('label[for="palette-navy-brass"]').click();
  await expect(page.locator('#configure-palette [data-section-value]')).toHaveText('Navy & brass');
  const navy = await generateFromConfigure(page, seen);
  expect(navy.version).toBe('google/nano-banana');
  expect(navy.input.prompt).toContain('Style: Scandinavian hygge style');
  expect(navy.input.prompt).toContain('Color palette for the furniture, fabrics and decor: navy blue, warm white, brass and walnut. Keep the walls, floor and ceiling their current colors.');
  await saveToMyDesigns(page);
  await expect.poll(() => seen.designSaves.at(-1)?.metadata?.palette?.name).toBe('Navy & brass');
  // Only the prompt model's version is compared with its photo: the staging
  // model keeps the room by design.
  await expect.poll(() => seen.structureChecks.length).toBe(1);
  await page.waitForTimeout(300);
  expect(seen.structureChecks).toHaveLength(1);
  expect(seen.structureChecks[0].instruction).toContain('navy blue');
});

test('your own colors: up to three, each named, sent with its code', async ({ page }) => {
  await signIn(page);
  const seen = await mockBackend(page, { subscribed: true });
  await toConfigure(page);
  await openSection(page, 'palette');
  await page.locator('label[for="palette-custom"]').click();
  const names = page.locator('#custom-palette-list .custom-palette-name');
  const add = page.locator('#custom-palette-add');
  await expect(names).toHaveText(['sage green']);
  await add.click();
  await add.click();
  await expect(names).toHaveText(['sage green', 'navy blue', 'terracotta']);
  await expect(add).toBeHidden();
  await expect(page.locator('#configure-palette [data-section-value]')).toHaveText('sage green, navy blue, terracotta');

  // Change one, remove one.
  await page.locator('.custom-palette-input').first().fill('#e8c4c0');
  await expect(names.first()).toHaveText('blush pink');
  await page.getByRole('button', { name: 'Remove navy blue' }).click();
  await expect(names).toHaveText(['blush pink', 'terracotta']);
  await expect(add).toBeVisible();

  const sent = await generateFromConfigure(page, seen);
  expect(sent.version).toBe('google/nano-banana');
  expect(sent.input.prompt).toContain('decor: blush pink (#e8c4c0) and terracotta (#c2643f).');
});

test('match a photo: the photo becomes a style, goes to the model second, and Another take sends it again', async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page);
  const seen = await mockBackend(page, { subscribed: true });
  await distinctVersions(page);
  await toConfigure(page);
  await openSection(page, 'style');

  // Before a photo: a button at the end of the styles, not a style to arrow onto.
  const add = page.locator('#reference-photo-add');
  await expect(add).toHaveText('Match a photo');
  await expect(page.locator('#style-options .style-option').last()).toContainText('Match a photo');
  await expect(page.locator(`#style-from-photo`)).toHaveCount(0);

  // A file that isn't a photo says so, and nothing changes.
  await page.locator('#reference-photo-input').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hi') });
  await expect(page.locator('#reference-photo-problem')).toHaveText(/isn’t a photo/);
  await expect(chosenStyle(page)).not.toHaveText('Your photo');

  // A big photo is made small and chosen as the style.
  await page.locator('#reference-photo-input').setInputFiles({ name: 'liked.png', mimeType: 'image/png', buffer: roomPhotoPng(3000, 2000) });
  await expect(page.locator('#reference-photo-problem')).toBeHidden();
  const chosen = page.locator('#style-from-photo');
  await expect(chosen).toBeChecked();
  await expect(page.locator('label[for="style-from-photo"] .style-name')).toHaveText('Your photo');
  const tileSrc = await page.locator('label[for="style-from-photo"] img').getAttribute('src');
  expect(tileSrc).toMatch(/^data:image\/jpeg;base64,/);
  const size = await page.evaluate((src) => new Promise((ok) => { const i = new Image(); i.onload = () => ok([i.naturalWidth, i.naturalHeight]); i.src = src; }), tileSrc);
  expect(size, 'brought down to 1024 on the long side').toEqual([1024, 683]);
  await expect(chosenStyle(page)).toHaveText('Your photo');
  await openSection(page, 'palette');
  await expect(page.locator('label[for="palette-style"] .style-name')).toHaveText('From your photo');
  await expect(page.locator('#configure-palette [data-section-value]')).toHaveText('From your photo');

  // Picking another style and back keeps the photo.
  await openSection(page, 'style');
  await page.locator('label[for="style-japandi"]').click();
  await expect(chosenStyle(page)).toHaveText('Japandi');
  await page.locator('label[for="style-from-photo"]').click();
  await expect(chosen).toBeChecked();

  // The room first, the photo second, on the model that reads both.
  const thumbs = page.locator('#design-history-strip .design-history-thumb');
  await page.locator('#generate-btn').click();
  await expect(thumbs).toHaveCount(2, { timeout: 30_000 });
  const sent = seen.predictions.at(-1);
  expect(sent.version).toBe('google/nano-banana');
  expect(sent.input.image_input).toHaveLength(2);
  expect(sent.input.image_input[1]).toBe(tileSrc);
  expect(sent.input.aspect_ratio, 'asked for the photo\'s shape').toBe('match_input_image');
  expect(sent.input.prompt).toContain('the interior design style of the second image (the reference photo)');
  expect(sent.input.prompt).toContain('do not copy its room, layout, walls, windows, floor or architecture');
  await saveToMyDesigns(page);
  await expect.poll(() => seen.designSaves.length).toBeGreaterThan(0);
  const meta = seen.designSaves.at(-1).metadata;
  expect(meta.styleName).toBe('Your photo');
  expect(meta.shop.style, 'a store can\'t search for "Your photo"').toBeNull();

  // Another take sends the same photo again.
  const button = page.locator('#regenerate-btn');
  await expect(button).toHaveText(/Another take/);
  await button.click();
  await expect(thumbs).toHaveCount(3, { timeout: 30_000 });
  expect(seen.predictions.at(-1).input.image_input).toEqual([sent.input.image_input[0], tileSrc]);

  // A typed change edits the result: the look is in it already, no photo.
  await page.locator('#refinement-input').fill('Add a few more plants.');
  await button.click();
  await expect(thumbs).toHaveCount(4, { timeout: 30_000 });
  expect(seen.predictions.at(-1).input.image_input).toHaveLength(1);
});

test('match a photo on the premium model: both images go to the edit', async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page);
  await mockBackend(page, { subscribed: true });
  const edits = [];
  await page.route(/\/openai\/image-edit/, async (route) => {
    edits.push(route.request().postDataJSON());
    await route.fulfill({ json: { imageUrls: [RESULT_URL], savedDesignId: null } });
  });
  await toConfigure(page);
  await openSection(page, 'style');
  await page.locator('#reference-photo-input').setInputFiles({ name: 'liked.png', mimeType: 'image/png', buffer: roomPhotoPng(800, 600) });
  await expect(page.locator('#style-from-photo')).toBeChecked();
  const toggle = page.locator('#default-model-toggle');
  await toggle.scrollIntoViewIfNeeded();
  await page.locator('label:has(#default-model-toggle)').click();
  await expect(toggle).toBeChecked();
  await page.locator('#generate-btn').click();
  await expect.poll(() => edits.length, { timeout: 30_000 }).toBe(1);
  // Asked for in the photo's own shape (4:3 here), not the nearest of three.
  expect(edits[0].size).toBe('1408x1056');
  expect(edits[0].referenceBase64).toMatch(/^data:image\/(jpeg|png);base64,/);
  expect(edits[0].prompt).toContain('the second image (the reference photo)');
});

test('the design sheet: a one-page PDF of the version on screen, with the shopping list as links', async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce', acceptDownloads: true });
  const page = await context.newPage();
  await page.route('**/styles/*.jpg', (route) => route.fulfill({ path: 'public/samples/apartment-japandi-after.jpg' }));
  // The version's pieces, read from the picture, are its shopping list.
  await resultsWithVersions(page, 2, { pieces: PIECES });
  await expect(page.locator('.shop-look-item').first()).toHaveText('1Cream boucle sofa');
  const button = page.locator('#sheet-design-btn');
  await page.locator('#save-menu-btn').click();
  await expect(button).toHaveAccessibleName('Download a design sheet (PDF)');

  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  expect(download.suggestedFilename()).toMatch(/^decorait-design-\d{4}-\d{2}-\d{2}\.pdf$/);
  const path = await download.path();
  const { readFileSync } = await import('node:fs');
  const pdf = readFileSync(path);
  const text = pdf.toString('latin1');
  expect(text.startsWith('%PDF-1.4')).toBe(true);
  expect(text).toContain('/MediaBox [0 0 792 612]');
  expect(text).toContain('/Title (DecorAIt design: Minimalist)');
  // The JPEG page, a few hundred kB, not a screenshot of the app.
  expect(pdf.length).toBeGreaterThan(100_000);
  expect(pdf.length).toBeLessThan(2_500_000);
  // Each store search is a link, and so is the site.
  const uris = [...text.matchAll(/\/URI \(([^)]+)\)/g)].map((m) => m[1]);
  expect(uris).toContain('https://www.amazon.com/s?k=cream%20boucle%20sofa');
  expect(uris.some((u) => u.includes('wayfair') && u.includes('round%20jute%20rug'))).toBe(true);
  expect(uris.at(-1)).toBe(new URL(page.url()).origin);
  if (process.env.SHOT_DIR) (await import('node:fs')).copyFileSync(path, `${process.env.SHOT_DIR}/sheet.pdf`);
  await expect(button).not.toHaveAttribute('aria-busy', 'true');
  await context.close();
});

// ── The combined composer ────────────────────────────────────────────────────
// On a result a tap on the photo selects what's under it, and "What would you
// change?" changes just that; with nothing selected it changes the whole room.

/** A result that's made again for each change (v=1, 2, …), so the versions can be counted. */
async function composerResults(page, backend = {}) {
  const seen = await mockBackend(page, { subscribed: true, segments: SEGMENTS, ...backend });
  let v = 0;
  await page.route(/\/replicate\/poll/, (route) => route.fulfill({ json: { id: 'pred_test_1', status: 'succeeded', output: [`${RESULT_URL}?v=${++v}`], savedDesignId: null } }));
  await page.route(/replicate\.delivery\/test\/result\.png\?v=/, (route) => route.fulfill({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: resultPng() }));
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(2000, 1500) });
  await page.locator('#generate-btn').click();
  const thumbs = page.locator('#design-history-strip .design-history-thumb');
  await expect(thumbs).toHaveCount(2, { timeout: 30_000 });
  return { seen, thumbs };
}

test('the composer: a tap on the photo selects, the refine box changes just that, and ✕ is back to comparing', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const { seen, thumbs } = await composerResults(page);
  const area = page.locator('#results-section .refinement-area');
  const input = page.locator('#refinement-input');
  const button = page.locator('#regenerate-btn');
  // No "Edit one thing": the photo is ready as it is, and says so.
  await expect(page.locator('#results-section .region-select-btn')).toBeHidden();
  await expect(page.locator('.results-header-hint')).toHaveText('Tap or brush over anything to change it. Drag the line to compare.');
  await expect(input).toHaveAttribute('placeholder', /tap anything in the photo/);
  expect(seen.segmentRequests, 'nothing is outlined until the photo is tapped').toHaveLength(0);

  // The line compares: dragged, the divider follows, and nothing is selected.
  const card = page.locator('#design-carousel .image-reveal-container').first();
  const handle = page.locator('.compare-handle').first();
  const box = await card.boundingBox();
  await page.mouse.move(box.x + box.width * 0.5 + 10, box.y + box.height * 0.2); // beside the 2px line, in its strip
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.2, { steps: 5 });
  await page.mouse.up();
  await expect(handle).toHaveAttribute('aria-valuenow', '30');
  await expect(card).not.toHaveClass(/masking/);
  expect(seen.segmentRequests).toHaveLength(0);
  // Anywhere else, a drag brushes: what's brushed is selected, and the divider stays where it was.
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.35, { steps: 8 });
  await page.mouse.up();
  await expect(button).toHaveText('Apply');
  await expect(card).toHaveClass(/masking/);
  await expect(handle).toHaveAttribute('aria-valuenow', '30');
  // The text box is where to say what should change: it gets the cursor.
  await expect(input).toBeFocused();
  // The brush tools float on the photo: Brush, Erase, the sizes, Undo.
  const tools = card.getByRole('toolbar', { name: 'Brush tools' });
  await expect(tools).toBeVisible();
  await expect(tools.getByRole('button', { name: 'Brush' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.region-menu [data-act="erase"]')).toBeHidden();
  // Erase takes the stroke away completely where it goes, not just fainter.
  const alphaAt = (fx, fy) => page.locator('.mask-canvas').evaluate((c, [fx, fy]) => c.getContext('2d').getImageData(Math.round(c.width * fx), Math.round(c.height * fy), 1, 1).data[3], [fx, fy]);
  const brushedAt = [0.7, 0.32];
  expect(await alphaAt(...brushedAt)).toBeGreaterThan(0);
  await tools.getByRole('button', { name: 'Erase' }).click();
  await expect(tools.getByRole('button', { name: 'Erase' })).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.35, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => alphaAt(...brushedAt)).toBe(0);
  // Undo brings it back, and keeps the keyboard; the text box stays lit.
  await tools.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => alphaAt(...brushedAt)).toBeGreaterThan(0);
  await expect(input).not.toBeFocused();
  await expect(input).not.toHaveCSS('box-shadow', 'none');
  await page.locator('.region-menu').getByRole('button', { name: 'Clear selection' }).click();
  await expect(card).not.toHaveClass(/masking/);
  await expect(tools).toHaveCount(0);

  // A tap selects, and the selection is in the refine box: a chip, Remove, Paint.
  await tapToSelect(page, 0.25, 0.8, 'Selected: Sofa');
  const menu = area.locator('.region-menu');
  await expect(menu).toBeVisible();
  await expect(menu).toHaveClass(/is-inline/);
  await expect(menu.getByRole('button', { name: 'Remove' })).toBeVisible();
  await expect(menu.getByRole('button', { name: 'Paint' })).toBeVisible();
  await expect(menu.locator('[data-act="change"]')).toBeHidden();
  await expect(input).toHaveAttribute('placeholder', /How should the sofa change\?/);
  await expect(input).toBeFocused();
  await expect(button).toHaveText('Apply');
  // Empty, the button asks for the words rather than changing anything.
  await button.click();
  await expect(input).toBeFocused();
  expect(seen.predictions).toHaveLength(1);

  // The words change just the sofa (the marked photo), and are cleared once they're in it.
  await input.fill('make it green velvet');
  await button.click();
  await expect(thumbs).toHaveCount(3, { timeout: 30_000 });
  const sent = seen.predictions[seen.predictions.length - 1];
  expect(sent.input.prompt).toMatch(/magenta highlight/);
  expect(sent.input.prompt).toContain('Instruction: make it green velvet.');
  await expect(input).toHaveValue('');
  // The new version is on screen: nothing selected, the compare view back.
  await expect(menu).toBeHidden();
  await expect(button).toHaveText('New version');
  await expect(card).not.toHaveClass(/masking/);

  // With nothing selected, the words are for the whole room.
  await input.fill('make the room blue');
  await button.click();
  await expect(thumbs).toHaveCount(4, { timeout: 30_000 });
  expect(seen.predictions[seen.predictions.length - 1].input.prompt).toMatch(/^make the room blue\./);

  // ✕ on the chip lets go: the compare view, and the box asks about the room again.
  await tapToSelect(page, 0.25, 0.8, 'Selected: Sofa');
  await menu.getByRole('button', { name: 'Clear selection' }).click();
  await expect(menu).toBeHidden();
  await expect(card).not.toHaveClass(/masking/);
  await expect(input).toBeFocused();
  await expect(input).toHaveAttribute('placeholder', /tap anything in the photo/);
  // So does Escape.
  await tapToSelect(page, 0.25, 0.8, 'Selected: Sofa');
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();

  // While a paint color is being chosen, the text box leaves the keyboard alone, and isn't lit.
  await tapToSelect(page, 0.25, 0.8, 'Selected: Sofa');
  await expect(input).toBeFocused();
  await menu.getByRole('button', { name: 'Paint' }).click();
  await expect(menu.locator('.region-menu-paint')).toBeVisible();
  await expect(input).toHaveCSS('box-shadow', 'none');
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.3, { steps: 5 });
  await page.mouse.up();
  await expect(menu.locator('.region-menu-picked')).toContainText('+ brush');
  await expect(input).not.toBeFocused();
  await menu.getByRole('button', { name: 'Clear selection' }).click();

  // Remove, from the chip's row.
  await tapToSelect(page, 0.25, 0.8, 'Selected: Sofa');
  await menu.getByRole('button', { name: 'Remove' }).click();
  await expect(thumbs).toHaveCount(5, { timeout: 30_000 });
  await expect(menu).toBeHidden();
  expect(seen.clientErrors).toEqual([]);
});

test('the composer on a phone: a finger tap selects in place, no full-screen editor, and nothing scrolls', async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, baseURL: test.info().project.use.baseURL });
  const page = await context.newPage();
  await signIn(page);
  const { seen } = await composerResults(page);
  const photo = await page.locator('#design-carousel .generated-image').first().boundingBox();
  await tapToSelect(page, 0.25, 0.8, 'Selected: Sofa', { touch: true });
  const menu = page.locator('#results-section .refinement-area .region-menu');
  await expect(menu).toBeVisible();
  await expect(page.locator('html')).not.toHaveClass(/editor-focus/);
  await expect(page.locator('.focus-bar')).toHaveCount(0);
  await expect(page.locator('#regenerate-btn')).toHaveText('Apply');
  // The text box doesn't take the cursor here: the keyboard would cover the photo.
  await expect(page.locator('#refinement-input')).not.toBeFocused();
  // A finger dragged over the photo (not the line) brushes too.
  await menu.getByRole('button', { name: 'Clear selection' }).tap();
  await expect(menu).toBeHidden();
  await expect(page.locator('#refinement-input'), 'the ✕ does not bring up the keyboard').not.toBeFocused();
  const at = await page.locator('#design-carousel .generated-image').first().boundingBox();
  await touchDrag(page, [at.x + at.width * 0.15, at.y + at.height * 0.3], [at.x + at.width * 0.35, at.y + at.height * 0.4], { steps: 10, ms: 16 });
  await expect(page.locator('#regenerate-btn')).toHaveText('Apply');
  await expect(page.locator('.compare-handle').first()).toHaveAttribute('aria-valuenow', '50');
  await menu.getByRole('button', { name: 'Clear selection' }).tap();
  await tapToSelect(page, 0.25, 0.8, 'Selected: Sofa', { touch: true });
  // Everything still fits the screen, the chip's row included.
  const fits = await page.evaluate(() => {
    window.scrollTo(0, 99999);
    const els = [...document.querySelectorAll('#results-section .refinement-area .region-menu button')].filter((b) => b.offsetParent);
    return { scrolled: scrollY, out: els.filter((b) => b.getBoundingClientRect().right > innerWidth || b.getBoundingClientRect().bottom > innerHeight).length };
  });
  expect(fits).toEqual({ scrolled: 0, out: 0 });
  // Paint opens under the chips; the photo is no smaller than it has to be.
  await menu.getByRole('button', { name: 'Paint' }).tap();
  await expect(menu.locator('.region-menu-paint')).toBeVisible();
  const swatches = await menu.locator('.region-menu-swatch').evaluateAll((s) => s.map((b) => b.getBoundingClientRect().right));
  expect(Math.max(...swatches)).toBeLessThanOrEqual(390);
  await menu.getByRole('button', { name: 'Clear selection' }).tap();
  await expect(menu).toBeHidden();
  expect((await page.locator('#design-carousel .generated-image').first().boundingBox()).height).toBeCloseTo(photo.height, 0);
  expect(seen.clientErrors).toEqual([]);
  await context.close();
});

test('?composer=classic brings back Edit one thing, and ?composer=combined the composer', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  await mockBackend(page, { subscribed: true, segments: SEGMENTS });
  await page.goto('/?composer=classic');
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(2000, 1500) });
  await page.locator('#generate-btn').click();
  await expect(page.locator('#design-carousel .generated-image').first()).toHaveAttribute('src', RESULT_URL, { timeout: 30_000 });
  await expect(page.locator('.results-header .region-select-btn')).toBeVisible();
  // A tap on the photo only compares here.
  await tapPhoto(page, 0.25, 0.8);
  await expect(page.locator('.region-menu')).toHaveCount(0);
  await page.goto('/?composer=combined');
  await expect(page.locator('html')).toHaveClass(/combined-composer/);
});

// ── Rearrange (src/rearrange.js) ────────────────────────────────────────────

/** The model's answers: `clear` and `apply` are statuses (200 answers with a picture). */
async function mockRearrange(page, { clear = 200, apply = 200, model = 200, modelDelay = 0 } = {}) {
  const calls = { clears: [], applies: [], models: [], clear, apply, model };
  // One color with a dark block where the sofa is dragged to: something was drawn there.
  const picture = (block, shade = 40) => `data:image/png;base64,${makePng(300, 225, (x, y) => (block && x > 60 && x < 290 && y > 120 && y < 215 ? [shade, 40, 40] : [200, 190, 180])).toString('base64')}`;
  await page.route(/\/api\/rearrange\/clear/, (route) => {
    calls.clears.push(route.request().postDataJSON());
    return calls.clear === 200 ? route.fulfill({ json: { image: picture(false) } }) : route.fulfill({ status: calls.clear, json: { error: 'no' } });
  });
  await page.route(/\/api\/rearrange\/model/, async (route) => {
    calls.models.push(route.request().postDataJSON());
    if (modelDelay) await new Promise((r) => setTimeout(r, modelDelay));
    // A box the shape of the sofa in SEGMENTS.
    return calls.model === 200 ? route.fulfill({ json: { picture: picture(true), model: `data:model/gltf-binary;base64,${boxGlb([2.3, 1, 0.4]).toString('base64')}` } }) : route.fulfill({ status: calls.model, json: { error: 'no' } });
  });
  await page.route(/\/api\/rearrange\/apply/, (route) => {
    calls.applies.push(route.request().postDataJSON());
    return calls.apply === 200 ? route.fulfill({ json: { images: [picture(true), picture(true, 60)] } }) : route.fulfill({ status: calls.apply, json: { error: 'no' } });
  });
  return calls;
}
const arrangeCanvas = (page) => page.locator('.rearrange-canvas');
async function openRearrange(page) {
  await page.locator('#results-rearrange-btn').click();
  await expect(arrangeCanvas(page)).toBeVisible({ timeout: 15_000 });
}
/** Drag a piece by fractions of the photo. */
async function dragPiece(page, name, dx, dy) {
  const p = await arrangeCanvas(page).evaluate((c, n) => c.arranger.screenPoint(n), name);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x + dx * p.width, p.y + dy * p.height, { steps: 8 });
  await page.mouse.up();
}
const pieceAt = (page, name) => arrangeCanvas(page).evaluate((c, n) => c.arranger.pieces.find((p) => p.name === n).at, name);

test('rearrange: drag the sofa on the photo, and Apply adds two versions for one token', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const { seen, thumbs } = await composerResults(page, { rearrange: 'on' });
  const calls = await mockRearrange(page);
  await openRearrange(page);
  const apply = page.locator('[data-act="apply"]');
  await expect(apply).toBeDisabled();
  await expect(page.locator('#results-light-btn')).toBeDisabled();
  await expect(page.locator('#regenerate-btn')).toBeDisabled();

  const from = await pieceAt(page, 'Sofa');
  await dragPiece(page, 'Sofa', 0.1, 0.05);
  const to = await pieceAt(page, 'Sofa');
  expect(to.x - from.x).toBeCloseTo(0.1, 1);
  expect(to.scale).toBeGreaterThan(1);
  // The place it left is cleared without being asked, and without Apply.
  await expect(page.locator('.rearrange-status')).toHaveText('Apply makes two versions for 1 premium token.', { timeout: 15_000 });
  expect(calls.clears).toHaveLength(1);
  // The pillows on it go with it.
  expect(calls.clears[0].pieces).toEqual([{ label: 'sofa', loaded: true }]);

  await apply.click();
  await expect(thumbs).toHaveCount(4, { timeout: 30_000 });
  await expect(arrangeCanvas(page)).toHaveCount(0);
  expect(calls.applies).toHaveLength(1);
  const sent = calls.applies[0];
  expect(sent.pieces.map(({ close, ...p }) => p)).toEqual([{ label: 'sofa', loaded: true, cut: false, turned: false }]);
  for (const img of [sent.room, sent.guide, sent.pieces[0].close]) expect(img).toMatch(/^data:image\/jpeg;base64,/);
  await expect(page.locator('.toast')).toContainText('Two versions made');

  // Everything away from the sofa is the version before, pixel for pixel.
  const same = await page.evaluate(async (before) => {
    const load = async (src) => { const i = new Image(); i.crossOrigin = 'anonymous'; i.src = src; await i.decode(); const c = document.createElement('canvas'); c.width = i.naturalWidth; c.height = i.naturalHeight; const x = c.getContext('2d'); x.drawImage(i, 0, 0); return { w: c.width, h: c.height, d: x.getImageData(0, 0, c.width, Math.floor(c.height * 0.3)).data }; };
    const a = await load(before), b = await load(document.querySelector('#design-carousel .generated-image').src);
    return a.w === b.w && a.h === b.h && a.d.every((v, i) => v === b.d[i]);
  }, `${RESULT_URL}?v=1`);
  expect(same).toBe(true);
  // An empty box doesn't do a rearranged room over.
  await page.locator('#regenerate-btn').click();
  await expect(page.locator('.toast').last()).toContainText('Say what to change first');
  await expect(thumbs).toHaveCount(4);
  expect(seen.clientErrors).toEqual([]);
});

test('rearrange: undo, the keyboard and Cancel; reopening does not clear the same place again', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const { thumbs } = await composerResults(page, { rearrange: 'on' });
  const calls = await mockRearrange(page);
  await openRearrange(page);
  const undo = page.locator('[data-act="undo"]'), apply = page.locator('[data-act="apply"]');
  await arrangeCanvas(page).focus();
  await page.keyboard.press('Space');
  await expect(page.locator('.rearrange-status')).toContainText('Sofa');
  const from = await pieceAt(page, 'Sofa');
  await page.keyboard.press('Shift+ArrowLeft');
  expect((await pieceAt(page, 'Sofa')).x).toBeCloseTo(from.x - 0.05, 3);
  await undo.click();
  expect((await pieceAt(page, 'Sofa')).x).toBeCloseTo(from.x, 5);
  await expect(apply).toBeDisabled();

  await arrangeCanvas(page).focus();
  await page.keyboard.press('Shift+ArrowLeft');
  await expect(apply).toBeEnabled();
  await expect.poll(() => calls.clears.length).toBe(1);
  await expect.poll(() => arrangeCanvas(page).evaluate((c) => c.arranger.clearingPieces().length)).toBe(0);

  await page.locator('[data-act="cancel"]').click();
  await expect(arrangeCanvas(page)).toHaveCount(0);
  await expect(page.locator('#results-light-btn')).toBeEnabled();
  await expect(thumbs).toHaveCount(2);
  expect(calls.applies).toHaveLength(0);

  await openRearrange(page);
  await dragPiece(page, 'Sofa', -0.1, 0);
  await expect(page.locator('.rearrange-status')).toHaveText('Apply makes two versions for 1 premium token.');
  await page.waitForTimeout(1000); // longer than the wait before a clear
  expect(calls.clears).toHaveLength(1);
});

test('rearrange: when it fails the layout stays, and Apply tries the clearing again', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const { thumbs } = await composerResults(page, { rearrange: 'on' });
  const calls = await mockRearrange(page, { clear: 502, apply: 502 });
  await openRearrange(page);
  await dragPiece(page, 'Sofa', 0.1, 0.05);
  await expect(page.locator('.rearrange-status')).toContainText("Couldn't clear the old spot", { timeout: 15_000 });
  // Failing isn't a loop of paid requests.
  await page.waitForTimeout(1000);
  expect(calls.clears).toHaveLength(1);
  const apply = page.locator('[data-act="apply"]');
  await apply.click();
  await expect(page.locator('.rearrange-status')).toContainText('no token was used');
  expect(calls.applies).toHaveLength(0);
  const at = await pieceAt(page, 'Sofa');
  calls.clear = 200;
  await apply.click();
  await expect.poll(() => calls.applies.length, { timeout: 15_000 }).toBe(1);
  await expect(apply).toBeEnabled();
  await expect(page.locator('.rearrange-status')).toContainText('no token was used');
  expect(await pieceAt(page, 'Sofa')).toEqual(at);
  calls.apply = 200;
  await apply.click();
  await expect(thumbs).toHaveCount(4, { timeout: 30_000 });
  expect(calls.clears).toHaveLength(3);
});

test('rearrange: in preview only ?rearrange=1 shows it, and it needs a premium token', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  await composerResults(page, { rearrange: 'preview', subscribed: false });
  const calls = await mockRearrange(page);
  await expect(page.locator('#results-rearrange-btn')).toBeHidden();
  await page.evaluate(() => localStorage.setItem('decorait:rearrange', '1'));
  await page.reload();
  await expect(page.locator('#results-rearrange-btn')).toBeVisible({ timeout: 15_000 });
  await page.locator('#results-rearrange-btn').click();
  await expect(page.locator('.rearrange-bar')).toHaveCount(0);
  expect(calls.clears).toHaveLength(0);
  await page.goto('/?rearrange=0');
  expect(await page.evaluate(() => localStorage.getItem('decorait:rearrange'))).toBe(null);
});

/** Drag the ring's knob round by this many degrees. */
async function dragRing(page, deg) {
  const k = await arrangeCanvas(page).evaluate((c) => c.arranger.knobPoint());
  const from = Math.atan2((k.x - k.cx) / k.rx, (k.y - k.cy) / k.ry);
  await page.mouse.move(k.x, k.y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) {
    const a = from + (((deg * Math.PI) / 180) * i) / 8;
    await page.mouse.move(k.cx + k.rx * Math.sin(a), k.cy + k.ry * Math.cos(a));
  }
  await page.mouse.up();
}
const turnOf = (page) => arrangeCanvas(page).evaluate((c) => c.arranger.selectedPiece.turn);

test('rearrange: Rotate makes a 3D copy once, the ring turns the piece, and Apply sends it as turned', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const { seen, thumbs } = await composerResults(page, { rearrange: 'on' });
  const calls = await mockRearrange(page, { modelDelay: 1200 });
  await openRearrange(page);
  const rotate = page.locator('[data-act="turn"]'), status = page.locator('.rearrange-status'), angle = page.locator('.rearrange-angle');
  await expect(rotate).toBeDisabled();
  const p = await arrangeCanvas(page).evaluate((c) => c.arranger.screenPoint('Sofa'));
  await page.mouse.click(p.x, p.y);
  await rotate.click();
  await expect(status).toContainText('Making a 3D copy of the sofa');
  // It can be moved while that's made.
  await dragPiece(page, 'Sofa', -0.05, 0);
  await expect(page.locator('.rearrange-turn')).toBeVisible({ timeout: 20_000 });
  expect(calls.models).toHaveLength(1);
  expect(calls.models[0].piece).toEqual({ label: 'sofa', loaded: true, cut: false });
  expect(await turnOf(page)).toBe(0);

  await dragRing(page, 60);
  expect(await turnOf(page)).toBeCloseTo(60, 0);
  await expect(angle).toHaveText('60°');
  // What's drawn is the 3D copy: it covers other pixels now.
  const wide = await arrangeCanvas(page).evaluate((c) => { const a = c.arranger, q = a.selectedPiece, b = a._placed(q); return (b.right - b.left) / (q.box.right - q.box.left) / q.at.scale; });
  expect(wide).toBeLessThan(0.9);
  await page.getByRole('button', { name: 'Rotate 15 degrees right' }).click();
  await expect(angle).toHaveText('75°');
  await arrangeCanvas(page).focus();
  await page.keyboard.press('[');
  await expect(angle).toHaveText('60°');
  await page.getByRole('button', { name: 'As it was' }).click();
  await expect(angle).toHaveText('0°');
  await page.locator('[data-act="undo"]').click();
  await expect(angle).toHaveText('60°');

  await page.locator('[data-act="apply"]').click();
  await expect(thumbs).toHaveCount(4, { timeout: 30_000 });
  const [sent] = calls.applies[0].pieces;
  expect(sent.turned).toBe(true);
  expect(sent.whole).toMatch(/^data:image\/jpeg;base64,/);
  expect(seen.clientErrors).toEqual([]);
});

test('rearrange: closing while the 3D copy is made does not lose it or pay twice; a failed one can be tried again', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  await composerResults(page, { rearrange: 'on' });
  const calls = await mockRearrange(page, { modelDelay: 1500, model: 502 });
  const pick = async () => { const p = await arrangeCanvas(page).evaluate((c) => c.arranger.screenPoint('Sofa')); await page.mouse.click(p.x, p.y); };
  const rotate = page.locator('[data-act="turn"]');
  await openRearrange(page);
  await pick();
  await rotate.click();
  await expect(page.locator('.rearrange-status')).toContainText("Couldn't make a 3D copy", { timeout: 15_000 });
  calls.model = 200;
  await rotate.click();
  await expect(page.locator('.rearrange-status')).toContainText('Making a 3D copy');
  await page.locator('[data-act="cancel"]').click();
  await openRearrange(page);
  await pick();
  await rotate.click();
  await expect(page.locator('.rearrange-turn')).toBeVisible({ timeout: 20_000 });
  expect(calls.models).toHaveLength(2);
  // The ring and its knob are on the screen, clear of the toolbar.
  const k = await arrangeCanvas(page).evaluate((c) => c.arranger.knobPoint());
  const bar = await page.locator('.rearrange-tools').boundingBox();
  expect(k.cx - k.rx).toBeGreaterThan(0);
  expect(k.cx + k.rx).toBeLessThan(390);
  expect(k.cy + k.ry).toBeLessThan(bar.y);
});

test('selecting or brushing on a result moves nothing on the page, from the press to letting go of it', async ({ browser }) => {
  test.setTimeout(90_000);
  const sizes = [['desktop', 1280, 900], ['wide', 1920, 1080], ['narrow window', 800, 900], ['iPad', 820, 1180, true], ['small iPad', 768, 1024, true], ['iPad on its side', 1180, 820, true], ['phone', 390, 844, true], ['small phone', 375, 667, true]];
  await Promise.all(sizes.map(async ([name, width, height, touch]) => {
    const context = await browser.newContext({ viewport: { width, height }, ...(touch ? { hasTouch: true, isMobile: true } : {}), baseURL: test.info().project.use.baseURL });
    const page = await context.newPage();
    await signIn(page);
    await composerResults(page, { rearrange: 'on' });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(1000);
    // Every frame, not just before and after: a jump and back is a jump too.
    await page.evaluate(() => {
      const els = [...document.querySelectorAll(`#results-section :is(.results-title, .results-display, .generated-image, .design-history,
        .results-header-actions > *, .refinement-area, .model-pref-row, #regenerate-btn, .results-actions button, .shop-look, #shop-look-btn)`)].filter((e) => e.getClientRects().length);
      const at = (e) => { const r = e.getBoundingClientRect(); return [r.x, r.y + scrollY, r.width, r.height]; };
      const was = els.map(at);
      window.jumps = {};
      window.watched = els.length;
      (function look() {
        els.forEach((e, i) => { const d = at(e).map((v, k) => Math.round(v - was[i][k])); if (d.some(Boolean)) window.jumps[e.id || e.className] = d.join(); });
        requestAnimationFrame(look);
      })();
    });
    await tapToSelect(page, 0.25, 0.8, 'Selected: Sofa', touch ? { touch: true } : undefined);
    const b = await page.locator('#design-carousel .generated-image').first().boundingBox();
    const from = [b.x + b.width * 0.6, b.y + b.height * 0.3], to = [b.x + b.width * 0.8, b.y + b.height * 0.33];
    if (touch) await touchDrag(page, from, to, { steps: 10, ms: 16 });
    else { await page.mouse.move(...from); await page.mouse.down(); await page.mouse.move(...to, { steps: 6 }); await page.mouse.up(); }
    // The longest chip: its name is cut short rather than taking a second row, and ✕ stays.
    await expect(page.locator('.region-menu-picked')).toContainText('+ brush');
    const clear = page.locator('.region-menu').getByRole('button', { name: 'Clear selection' });
    await expect(clear).toBeInViewport();
    await clear.click();
    await page.waitForTimeout(300);
    const { jumps, watched } = await page.evaluate(() => ({ jumps: window.jumps, watched: window.watched }));
    expect(watched, name).toBeGreaterThan(8);
    expect(jumps, `${name}: x, y, width, height`).toEqual({});
    await context.close();
  }));
});

test('leaving an editor with unsaved changes moves the header back to Redesign, once it closes', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  await signIn(page);
  await mockBackend(page);
  await page.goto('/');
  const current = page.locator('.workspace-tab[aria-current="page"]');
  for (const { tab, name, path, screen, back, change } of [
    {
      tab: '#layout-editor-btn', name: 'Floor Plan', path: '/plan', screen: '#layout-editor-screen', back: '#layout-editor-back-btn',
      change: async () => {
        await page.locator('.floor-tool[data-tool="wall"]').click();
        const b = await page.locator('#layout-canvas-wrapper').boundingBox();
        await page.mouse.click(b.x + b.width * 0.4, b.y + b.height * 0.25);
        await page.mouse.move(b.x + b.width * 0.6, b.y + b.height * 0.25, { steps: 5 });
        await page.mouse.click(b.x + b.width * 0.6, b.y + b.height * 0.25);
      },
    },
    {
      tab: '#woodworking-editor-btn', name: 'Woodworking', path: '/build', screen: '#woodworking-editor-screen', back: '#woodworking-editor-screen [data-action="back"]',
      change: async () => {
        await page.locator('[data-ww-project-name]').fill('Bookcase');
        await page.keyboard.press('Enter');
      },
    },
  ]) {
    await page.locator(tab).click();
    await expect(page.locator(screen)).toBeVisible();
    await expect(page).toHaveURL(path);
    await change();

    // Staying: still in the editor, at its address.
    await page.locator(back).click();
    await page.locator('#confirm-modal-cancel').click();
    await expect(page.locator(screen)).toBeVisible();
    await expect(current).toHaveText(name);
    await expect(page).toHaveURL(path);

    await page.locator(back).click();
    await page.locator('#confirm-modal-confirm').click();
    await expect(page.locator(screen)).toBeHidden();
    await expect(current).toHaveText('Redesign');
    await expect(page.locator('.workspace-tab.is-active')).toHaveText('Redesign');
    await expect(page).toHaveURL('/');
  }
  await context.close();
});
