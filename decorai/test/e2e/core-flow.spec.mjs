// Smoke test of the core funnel: photo → generate → result → refresh.
//
// Hermetic: every API and provider call is answered here, so the test costs
// nothing to run and never touches Supabase, Stripe, Replicate or OpenAI. The
// dev proxy points at a dead port (see playwright.config.js), so a call this
// file forgot to mock fails instead of reaching a real server.
import { test, expect } from '@playwright/test';
import { makePng, roomPhotoPng, resultPng } from './png.mjs';
import { auditPage } from './a11yAudit.mjs';
import { smallTargets } from './targets.mjs';

const RESULT_URL = 'https://replicate.delivery/test/result.png';
const PREDICTION_URL = 'https://api.replicate.com/v1/predictions/pred_test_1';

/** Install the fake backend. Returns what the app sent, for assertions. */
async function mockBackend(page, { resultSize = null, anonEnabled = true, anonRemaining = 1, shareLinks = true, designs = [], shop = undefined, subscribed = false, pieces = [], rooms = false } = {}) {
  const seen = { rooms: [], roomCalls: [], pieceRequests: [], predictions: [], polls: 0, unmocked: [], clientErrors: [], shareUploads: [], shares: [], revoked: [], checkouts: [], credits: 0, designs: [...designs], designSaves: [], projectSaves: [], projectSaveStatus: 201 };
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
        return json({ designs: seen.designs, total: seen.designs.length, limit: 10, subscriber: false });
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

  await expect(page.locator('#user-menu')).toBeVisible();
  expect(calls).toHaveLength(1);
  expect(calls[0].provider).toBe('google');
  expect(new URL(calls[0].redirect_to).pathname, 'back to the step they left').toBe('/design');
  await expect(page.locator('#wizard-container'), 'the photo came through the round trip').toBeVisible();
  await expect(page.locator('#auth-modal')).not.toHaveClass(/show/);
  expect(page.url(), 'no tokens and no bare # left in the address').toMatch(/\/design$/);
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

test('ideas fill the refine box without running anything, and the button says what it will do', async ({ page }) => {
  const seen = await mockBackend(page);
  await generateOnce(page);
  const box = page.locator('#refinement-input');
  const button = page.locator('#regenerate-btn');
  // Empty box: another take of the version on screen (src/variations.js).
  await expect(button).toHaveText(/Another take/);

  await page.locator('.refine-idea[data-key="warmer"]').click();
  await page.locator('.refine-idea[data-key="plants"]').click();
  await expect(box).toHaveValue('Use warmer, cozier colors. Add a few more plants.');
  await expect(page.locator('.refine-idea[data-key="warmer"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(button).toHaveText(/Apply change/);

  // A second tap takes the idea back out.
  await page.locator('.refine-idea[data-key="warmer"]').click();
  await expect(box).toHaveValue('Add a few more plants.');
  await expect(page.locator('.refine-idea[data-key="warmer"]')).toHaveAttribute('aria-pressed', 'false');

  expect(seen.predictions.length, 'ideas never start a generation').toBe(1);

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
  await page.locator('.refine-idea[data-key="art"]').click();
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
  await signIn(page);
  const seen = await mockBackend(page);
  await generateOnce(page);
  await expect.poll(() => seen.designSaves.length, { message: 'the result is saved for a free account' }).toBe(1);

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

  // The original has none; the version gets them back without asking again.
  await page.locator('#design-history-strip .design-history-thumb').first().click();
  await expect(markers).toHaveCount(0);
  await page.locator('#design-history-strip .design-history-thumb').nth(1).click();
  await expect(markers).toHaveCount(3);
  expect(seen.pieceRequests).toHaveLength(1);

  // A refresh keeps them with the design.
  await page.reload();
  await expect(page.locator('.shop-look-item').first()).toHaveText('1Cream boucle sofa', { timeout: 15_000 });
  await expect(markers).toHaveCount(3);
  expect(seen.pieceRequests).toHaveLength(1);
  expect(seen.unmocked).toEqual([]);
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

  // The first saved version makes the room, with the photo; the pieces name it.
  const title = page.locator('#room-title');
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

  // Another version joins the same room.
  await page.locator('#refinement-input').fill('Warmer light');
  await page.locator('#regenerate-btn').click();
  await expect(thumbs).toHaveCount(3, { timeout: 30_000 });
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
  await expect(title).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => seen.roomCalls.filter((c) => c.method === 'POST').length).toBe(2);
  expect(seen.rooms.map((r) => r.name)).toEqual(['Living room', 'Front room']);
  expect(seen.unmocked.filter((call) => !call.endsWith('/api/subscription/usage'))).toEqual([]);
});

test('a visitor’s first design becomes their first room when they sign in', async ({ page }) => {
  const seen = await mockBackend(page, { rooms: true });
  await generateOnce(page);
  await expect(page.locator('#room-title')).toHaveCount(0);
  expect(seen.roomCalls).toEqual([]);
  // The sign-up email brings them back, signed in.
  await page.evaluate(() => {
    localStorage.setItem('sb-smoke-test-auth-token', JSON.stringify({
      access_token: 'smoke-test-access-token', refresh_token: 'r', token_type: 'bearer', expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: '11111111-1111-1111-1111-111111111111', aud: 'authenticated', role: 'authenticated', email: 'smoke@example.com', email_confirmed_at: '2026-01-01T00:00:00Z', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' },
    }));
  });
  await page.reload();
  await expect(page.locator('#room-title')).toBeVisible({ timeout: 15_000 });
  expect(seen.designSaves).toHaveLength(1);
  expect(seen.designSaves[0].imageUrl).toMatch(/^data:image\//);
  expect(seen.rooms).toHaveLength(1);
  expect(seen.rooms[0].versions.map((x) => x.designId)).toEqual(['d1']);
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

test('a furniture search that finds nothing says where to look instead', async ({ page }) => {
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
  await expect(panel.getByText('No “bed” in Living')).toBeVisible();
  await panel.getByRole('button', { name: 'Search every room' }).click();
  await expect(panel.locator('.furniture-item').first()).toBeVisible();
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
  await page.route(/\/api\/designs\?limit=100/, async (route) => { await held; await route.fallback(); });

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
  await page.unroute(/\/api\/designs\?limit=100/);
  const fail = (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{}' });
  await page.route(/\/api\/designs\?limit=100/, fail);
  await open.click();
  await expect(grid.getByText('Your designs didn’t load')).toBeVisible();
  await page.unroute(/\/api\/designs\?limit=100/, fail);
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
  await expect(page.locator('.upload-promise')).toBeVisible();
  // The before/after is real images, loaded, with alt text that says which is which.
  for (const id of ['#upload-proof-before', '#upload-proof-after']) {
    await expect(page.locator(id)).toHaveJSProperty('complete', true);
    expect(await page.locator(id).evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);
  }
  await expect(page.locator('#upload-proof-after')).toHaveAttribute('alt', /after.*Japandi/i);
  // Everything that matters fits a phone screen without scrolling.
  const actionsBox = await page.locator('.upload-actions').boundingBox();
  expect(actionsBox.y + actionsBox.height).toBeLessThan(844);

  const samples = page.locator('.upload-sample');
  await expect(samples).toHaveCount(3);
  await page.getByRole('button', { name: /Try the sample living room/ }).click();
  await expect(page.locator('#wizard-container')).toBeVisible();
  await expect(page.locator('#room-preview')).toHaveAttribute('src', /^data:image\/jpeg/);
  expect(seen.predictions, 'picking a sample generates nothing').toEqual([]);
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
  await expect(page.locator('.upload-promise')).toBeVisible();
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
  await expect(page.locator('#layout-options-toggle')).toBeVisible();
  await check(page, 'floor plan', '#layout-editor-screen');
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

test('on a touch screen, Change image is on the photo without hovering', async ({ browser }) => {
  const context = await browser.newContext(phone);
  const page = await context.newPage();
  await mockBackend(page);
  await page.goto('/');
  await page.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(1600, 1200) });
  await expect(page.locator('#wizard-container')).toBeVisible();
  const change = page.locator('#change-image-btn');
  await expect(change).toBeVisible();
  expect(await change.evaluate((el) => Number(getComputedStyle(el.closest('.image-overlay')).opacity))).toBe(1);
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
  await expect(toggle).toBeVisible();
  await expect(panel).toBeHidden();

  await page.locator('.floor-tool[data-tool="wall"]').tap();
  await toggle.tap();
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
  await at(0.5, 0.85);
  await expect(panel).toBeHidden();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await page.waitForTimeout(250);
  await at(0.3, 0.5);
  await page.waitForTimeout(250);
  expect(await page.locator('#walls-layer > *').count(), 'the closing tap started nothing').toBe(0);
  await at(0.7, 0.5);
  await expect(page.locator('#walls-layer > *').first()).toBeAttached();

  // Escape closes it too, back to the button.
  await toggle.tap();
  await expect(panel).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(toggle).toBeFocused();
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
  await expect(p2.locator('.upload-promise')).toBeVisible();
  const header = await p2.locator('header').first().boundingBox();
  expect(header.height).toBeLessThan(70);
  const small = [];
  for (const p of await smallTargets(p2)) small.push(`home: ${p}`);
  await p2.locator('#room-upload').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: roomPhotoPng(1600, 1200) });
  await expect(p2.locator('#wizard-container')).toBeVisible();
  // The photo sits beside the options, not as a strip above them.
  const photo = await p2.locator('.configure-photo').boundingBox();
  const options = await p2.locator('.configure-options').boundingBox();
  expect(options.x).toBeGreaterThan(photo.x + photo.width - 1);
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
  await expect(page.locator('.upload-promise')).toBeVisible();
  const resume = page.locator('#upload-resume');
  await expect(resume).toBeVisible();
  await expect(resume).toContainText('1 version');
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

test('results scroll as one page: versions fold behind "+N more", the refine box never scrolls empty', async ({ browser }) => {
  test.setTimeout(120_000);
  for (const [name, options] of [
    ['desktop', { viewport: { width: 1280, height: 720 } }],
    ['iPad landscape', { viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true }],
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

  // On a phone the versions are one sideways strip: nothing folds.
  const context = await browser.newContext(phone);
  const page = await context.newPage();
  const thumbs = await resultsWithVersions(page, 7);
  await expect(page.locator('#design-history-strip .design-history-more')).toBeHidden();
  await expect(thumbs.filter({ visible: true })).toHaveCount(8);
  expect(await innerScrollers(page), 'phone').toEqual([]);
  await context.close();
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
  await page.setViewportSize({ width: 1440, height: 700 });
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
    .map((s) => Math.round(document.querySelector(`#results-section ${s}`).getBoundingClientRect().top)));
  await page.evaluate(() => window.scrollTo(0, 0));
  const before = await left();
  await page.evaluate(() => window.scrollTo(0, document.scrollingElement.scrollHeight));
  expect(await page.evaluate(() => scrollY), 'the page did scroll').toBeGreaterThan(0);
  expect(await left(), 'the title and photo stay where they were').toEqual(before);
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
  expect(take.input.prompt, 'the same instruction').toBe('Add a few more plants.');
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

/** Open a configure section if it's a collapsed row (narrow screens). */
async function openSection(page, id) {
  const toggle = page.locator(`#configure-${id} .configure-section-toggle`);
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
}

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
  await expect(page.locator('#configure-style [data-section-value]')).toHaveText('Dark Academia');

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
  await expect.poll(() => seen.designSaves.at(-1)?.metadata?.palette?.name).toBe('Navy & brass');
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
  await expect(page.locator('#configure-style [data-section-value]')).not.toHaveText('Your photo');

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
  await expect(page.locator('#configure-style [data-section-value]')).toHaveText('Your photo');
  await openSection(page, 'palette');
  await expect(page.locator('label[for="palette-style"] .style-name')).toHaveText('From your photo');
  await expect(page.locator('#configure-palette [data-section-value]')).toHaveText('From your photo');

  // Picking another style and back keeps the photo.
  await openSection(page, 'style');
  await page.locator('label[for="style-japandi"]').click();
  await expect(page.locator('#configure-style [data-section-value]')).toHaveText('Japandi');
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
