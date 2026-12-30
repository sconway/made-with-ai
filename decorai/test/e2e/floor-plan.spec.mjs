// The floor plan editor with a mouse, on a desktop. The geometry behind it is
// covered in test/unit/planGeometry.test.mjs; the phone in core-flow.spec.mjs.
import { test, expect } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { publicPlan } from '../../lib/planShares.js';
import { furnitureBox, pieceInBox } from '../../src/planGeometry.js';

const USER = {
  id: '11111111-1111-1111-1111-111111111111', aud: 'authenticated', role: 'authenticated', email: 'smoke@example.com',
  email_confirmed_at: '2026-01-01T00:00:00Z', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z',
};

/** The editor, open for a subscriber, with the server mocked. */
async function openEditor(page, { layouts = {}, subscribed = true, links = null, details = async () => ({}), designLimit = 200 } = {}) {
  const seen = { saves: [], errors: [], read: [], designs: [], designsLost: false };
  page.on('pageerror', (e) => seen.errors.push(String(e)));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript((user) => localStorage.setItem('sb-smoke-test-auth-token', JSON.stringify({
    access_token: 't', refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user,
  })), USER);
  await page.route(/supabase\.invalid|googletagmanager|google-analytics/, (r) => r.abort());
  await page.route((u) => u.pathname === '/health' || ['/api/', '/replicate/', '/openai/'].some((p) => u.pathname.startsWith(p)), async (route) => {
    const { pathname } = new URL(route.request().url());
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (pathname === '/health') return json({ ok: true });
    if (pathname === '/api/config') return json({ supabaseUrl: 'https://smoke-test.supabase.invalid', supabaseAnonKey: 'k', stripePublishableKey: '', tokenPacks: [], subscription: { amount: 1999, monthlyLimit: 50 }, gaMeasurementId: '', planLinksEnabled: !!links, anonGenerationsEnabled: true, oauthProviders: [], shareLinksEnabled: true, roomsEnabled: true });
    if (pathname.startsWith('/api/plan-shares')) {
      const share = (layoutId) => ({ id: links[layoutId], layoutId, url: `http://localhost:5199/p/${links[layoutId]}`, views: 3 });
      if (route.request().method() === 'GET') return json({ shares: Object.keys(links).map(share) });
      if (route.request().method() === 'DELETE') { for (const key of Object.keys(links)) if (pathname.endsWith(links[key])) delete links[key]; return route.fulfill({ status: 204 }); }
      const { layoutId } = route.request().postDataJSON();
      links[layoutId] ||= 'AbCdEfGhJkLm';
      return json(share(layoutId), 201);
    }
    if (pathname === '/api/credits') return json({ credits: 5 });
    if (pathname === '/api/subscription') return json({ isActive: subscribed });
    if (pathname === '/api/layout') return json({ state: null });
    if (pathname === '/api/import-floor-plan') {
      seen.read.push(route.request().postDataJSON());
      const read = await details();
      return read ? json(read) : json({ error: 'Could not read the plan' }, 502);
    }
    const method = route.request().method();
    const id = pathname.split('/').pop();
    // The saved designs, newest first, as server.js keeps them
    if (pathname === '/api/designs' && method === 'POST') {
      const { onlyIfRoom, ...design } = route.request().postDataJSON();
      if (seen.designsLost) return json({ error: 'Server error' }, 500);
      const full = seen.designs.length >= designLimit;
      if (full && onlyIfRoom) return json({ error: 'Design not saved', code: 'library_full' }, 409);
      const replaced = full ? [seen.designs.pop().id] : [];
      const saved = { ...design, id: `d${Math.random().toString(36).slice(2)}`, createdAt: new Date().toISOString() };
      seen.designs.unshift(saved);
      return json({ ...saved, replaced }, 201);
    }
    if (pathname === '/api/designs') return json({ designs: seen.designs, total: seen.designs.length, limit: designLimit, subscriber: subscribed });
    if (pathname.startsWith('/api/designs/') && method === 'DELETE') { seen.designs = seen.designs.filter((d) => d.id !== id); return route.fulfill({ status: 204 }); }
    if (pathname === '/api/layouts/by-name') {
      const name = new URL(route.request().url()).searchParams.get('name');
      const found = Object.keys(layouts).find((key) => layouts[key].name === name);
      return found ? json({ id: found, name }) : json({ error: 'No layout with this name' }, 404);
    }
    if ((pathname === '/api/layouts' && method === 'POST') || (method === 'PUT' && layouts[id])) {
      const saved = method === 'PUT' ? id : seen.saves.some((s) => s.id === 'new') ? `new${seen.saves.length}` : 'new';
      const body = route.request().postDataJSON();
      seen.saves.push({ ...body, method, id: saved });
      layouts[saved] = { name: body.name, state: body.state };
      return json({ id: saved, name: body.name }, method === 'PUT' ? 200 : 201);
    }
    if (method === 'DELETE') { delete layouts[id]; return json({ success: true }); }
    if (pathname === '/api/layouts') return json({ layouts: Object.entries(layouts).map(([id, l]) => ({ id, name: l.name, updated_at: '2026-01-01T00:00:00Z' })) });
    const layout = layouts[id];
    return layout ? json(layout) : json({ error: 'not found' }, 404);
  });
  await page.goto('/plan');
  await ready(page, subscribed);
  return seen;
}

async function ready(page, subscribed = true) {
  await page.waitForFunction((is) => window.__decoraitHasSubscription === is, subscribed);
  await expect(page.locator('#layout-editor-screen')).toBeVisible();
  await expect(page.locator('#ruler-top')).toBeAttached();
}

const state = (page) => page.evaluate(async () => (await import('/src/floorPlanEditor.js')).default.getState());
const tool = (page, name) => page.locator(`.floor-tool[data-tool="${name}"]`).click();
const areas = (page) => page.locator('.room-area-label').allTextContents();

/** Where a plan point (in feet) is on the screen. */
async function at(page, x, y) {
  return page.evaluate(([px, py]) => {
    const p = new DOMPoint(px * 50, py * 50).matrixTransform(document.getElementById('floor-plan-group').getScreenCTM());
    return [p.x, p.y];
  }, [x, y]);
}
async function click(page, x, y) { await page.mouse.move(...await at(page, x, y)); await page.mouse.click(...await at(page, x, y)); }
async function drag(page, x1, y1, x2, y2) {
  await page.mouse.move(...await at(page, x1, y1));
  await page.mouse.down();
  await page.mouse.move(...await at(page, x2, y2), { steps: 8 });
  await page.mouse.up();
}
async function room(page, x1, y1, x2, y2) { await tool(page, 'room'); await drag(page, x1, y1, x2, y2); }
/** Zoom out, for space to draw beside a plan that was opened to fill the view. */
async function makeSpace(page, times = 5) { for (let i = 0; i < times; i++) await page.locator('#zoom-out-btn').click(); }
const undo = (page) => page.keyboard.press('ControlOrMeta+z');
const redo = (page) => page.keyboard.press('ControlOrMeta+Shift+z');

/** Wall lengths in feet, sorted. */
function lengths(s) {
  const at = new Map(s.corners.map((c) => [c.id, c]));
  return s.walls.map((w) => Math.hypot(at.get(w.startId).x - at.get(w.endId).x, at.get(w.startId).y - at.get(w.endId).y) / 50)
    .map((l) => +l.toFixed(4)).sort((a, b) => a - b);
}

test('inside walls, doors, windows and garage doors can be clicked with rooms on both sides', async ({ page }) => {
  const seen = await openEditor(page);
  await room(page, 5, 5, 20, 25);
  await room(page, 20, 5, 35, 25);
  await tool(page, 'door'); await drag(page, 20, 7, 20, 10);
  await tool(page, 'window'); await drag(page, 20, 12, 20, 15);
  await tool(page, 'garage'); await drag(page, 20, 17, 20, 20);
  const panel = page.locator('#property-item-name');
  await tool(page, 'select');
  for (const [y, name] of [[8.5, 'Door'], [13.5, 'Window'], [18.5, 'Garage'], [23, 'Wall']]) {
    await click(page, 30, 30);
    await expect(panel).toBeHidden();
    await click(page, 20, y);
    await expect(panel).toHaveText(name);
  }
  // A thin wall has 12 pixels to hit, however far out the plan is zoomed.
  await click(page, 30, 30);
  const [x, y] = await at(page, 20, 23);
  await page.mouse.click(x + 5, y);
  await expect(panel).toHaveText('Wall');
  expect(seen.errors).toEqual([]);
});

test('a room drawn against a taller one shares its wall, and both count', async ({ page }) => {
  await openEditor(page);
  await room(page, 5, 5, 20, 25);
  await expect.poll(() => areas(page)).toEqual(['300 sq ft']); // at once, not after the next change
  await room(page, 20, 5, 30, 15);
  await expect.poll(async () => (await areas(page)).sort()).toEqual(['100 sq ft', '300 sq ft']);
  expect((await state(page)).walls).toHaveLength(8);
  await undo(page);
  expect((await state(page)).walls).toHaveLength(4);
});

test('a wall across the middle makes two rooms, straight, in one undo step', async ({ page }) => {
  await openEditor(page);
  await room(page, 5, 5, 25, 25);
  await tool(page, 'wall');
  await click(page, 15, 5);
  await click(page, 15.3, 25);
  await page.keyboard.press('Escape');
  await expect.poll(() => areas(page)).toEqual(['200 sq ft', '200 sq ft']);
  await undo(page);
  await expect.poll(() => areas(page)).toEqual(['400 sq ft']);
  expect((await state(page)).corners).toHaveLength(4);
});

test('meters convert every number: areas, walls, sizes and the ruler', async ({ page }) => {
  await openEditor(page);
  await room(page, 5, 5, 25, 20);
  await page.locator('#unit-select').selectOption('m', { force: true });
  await expect(page.locator('.room-area-label')).toHaveText('27.9 sq m');
  await expect(page.locator('.dimension-text').first()).toHaveText('6.10m');
  await expect(page.locator('.ruler-corner')).toHaveText('m');
  await tool(page, 'select');
  await click(page, 10, 5);
  await expect(page.locator('#prop-length')).toHaveValue('6.10m');
  await page.locator('#prop-length').fill('5');
  await page.locator('#prop-length').press('Enter');
  await expect(page.locator('.room-area-label')).toHaveText('22.9 sq m');
  // Now snapping goes by 10 cm.
  await room(page, 5, 30, 14.9, 40.1);
  const step = (0.1 / 0.3048) * 50;
  const s = await state(page);
  const drawn = s.corners.filter((c) => c.y > 28 * 50);
  expect(drawn).toHaveLength(4);
  for (const c of drawn) expect(Math.abs(c.y / step - Math.round(c.y / step))).toBeLessThan(1e-6);
});

test('Snap to Grid puts rooms, walls and drags on 3-inch steps', async ({ page }) => {
  await openEditor(page);
  await room(page, 5.07, 5.09, 20.6, 15.2);
  expect(lengths(await state(page))).toEqual([10.25, 10.25, 15.5, 15.5]);
  // Drag the right wall out: a small move isn't held back by the walls attached to it.
  await tool(page, 'select');
  await drag(page, 20.5, 8, 21.27, 8.05);
  expect(lengths(await state(page))).toEqual([10.25, 10.25, 16.25, 16.25]);
  await tool(page, 'wall');
  await click(page, 30.1, 30.05);
  await click(page, 37.4, 30.2);
  expect(lengths(await state(page))).toContain(7.5);
});

test('a wall takes a typed length; the room stays square, and nonsense changes nothing', async ({ page }) => {
  await openEditor(page);
  await room(page, 5, 5, 25, 20);
  await tool(page, 'select');
  await click(page, 10, 5);
  const field = page.locator('#prop-length');
  await expect(field).toHaveValue("20'");
  await field.fill(`12' 6"`);
  await field.press('Enter');
  expect(lengths(await state(page))).toEqual([12.5, 12.5, 15, 15]);
  await field.fill('wide');
  await field.press('Enter');
  await expect(page.locator('.toast')).toContainText('Type a length like');
  await expect(field).toHaveValue(`12' 6"`);
  await undo(page);
  expect(lengths(await state(page))).toEqual([15, 15, 20, 20]);
});

test('a size typed for one thing is kept for it when something else is clicked next', async ({ page }) => {
  await openEditor(page);
  await room(page, 5, 5, 25, 20);
  await tool(page, 'door'); await drag(page, 9, 5, 12, 5);
  const openings = async () => (await state(page)).walls.flatMap((w) => w.openings);
  const drawn = (await openings())[0].width;
  await tool(page, 'select');
  await click(page, 10.5, 5);
  await page.locator('#prop-width').fill('4');
  await click(page, 5, 12);
  await expect(page.locator('#property-item-name')).toHaveText('Wall');
  expect((await openings())[0].width).toBe(200);
  await click(page, 10.5, 5);
  for (const bad of ['', '-4']) {
    await page.locator('#prop-width').fill(bad);
    await page.locator('#prop-width').press('Enter');
    await expect(page.locator('#prop-width')).toHaveValue('4');
  }
  await undo(page);
  expect((await openings())[0].width).toBe(drawn);
});

test('a room keeps its name when its corner moves, and loses it when the room is deleted', async ({ page }) => {
  await openEditor(page);
  page.on('dialog', (d) => d.accept('Kitchen'));
  await room(page, 5, 5, 25, 20);
  await tool(page, 'select');
  await page.mouse.dblclick(...await at(page, 12, 12));
  const name = page.locator('.room-name-label');
  await expect(name).toHaveText('Kitchen');
  await drag(page, 25, 20, 38, 33);
  await expect(name).toHaveText('Kitchen');
  expect(Object.keys((await state(page)).roomNames)).toHaveLength(1);
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Delete');
  await room(page, 5, 5, 25, 20);
  await expect(page.locator('.room-area-label')).toHaveText('300 sq ft');
  await expect(name).toHaveCount(0);
});

test('Clear can be undone, and a click alone keeps Redo', async ({ page }) => {
  await openEditor(page);
  await room(page, 5, 5, 25, 20);
  await page.locator('#layout-name-display').fill('My house');
  await page.locator('#layout-clear-btn').click();
  await page.getByRole('button', { name: 'Clear', exact: true }).last().click();
  await expect.poll(async () => (await state(page)).walls.length).toBe(0);
  await undo(page);
  expect((await state(page)).walls).toHaveLength(4);
  await expect(page.locator('#layout-name-display')).toHaveText('My house');
  await tool(page, 'select');
  await click(page, 10, 5); // selects the wall, moves nothing
  await redo(page);
  expect((await state(page)).walls).toHaveLength(0);
});

test('New layout: an empty plan with one floor, and the saved one is left alone', async ({ page }) => {
  const layouts = {};
  const seen = await openEditor(page, { layouts });
  const name = page.locator('#layout-name-display'), clear = page.locator('#layout-clear-btn'), fresh = page.locator('#new-layout-btn');
  const asks = page.getByText('Start a new layout without saving them?');
  await expect(clear).toHaveAttribute('data-tooltip', 'Clear layout');
  await room(page, 5, 5, 25, 20);
  await addFloor(page);
  await expect(clear).toHaveAttribute('data-tooltip', 'Clear this floor');
  await expect(clear).toHaveAttribute('aria-label', /2nd floor/);
  await shot(page, 'new-1-floors');

  // Not saved yet: it asks, and Cancel keeps everything.
  await fresh.click();
  await expect(asks).toBeVisible();
  await shot(page, 'new-2-asks');
  await page.getByRole('button', { name: 'Cancel', exact: true }).last().click();
  await expect(asks).toBeHidden();
  expect((await state(page)).walls).toHaveLength(4);
  await name.fill('House');
  await save(page);

  // Saved: nothing to ask.
  await fresh.click();
  await expect(page.locator('.toast')).toContainText('“House” is still in My layouts.');
  await shot(page, 'new-3-started');
  await expect(asks).toBeHidden();
  await expect(page.locator('.wall-line')).toHaveCount(0);
  await expect(page.locator('#floors-current')).toHaveText('Floors');
  await expect(clear).toHaveAttribute('data-tooltip', 'Clear layout');
  await expect(name).toHaveText('');

  // Out of the editor and back: still the new one, not the last one saved.
  await page.locator('#layout-editor-back-btn').click();
  await expect(page.locator('#layout-editor-screen')).toBeHidden();
  await page.evaluate(async () => (await import('/src/floorPlanEditor.js')).default.show());
  await expect(page.locator('#layout-editor-screen')).toBeVisible();
  await expect(page.locator('.wall-line')).toHaveCount(0);

  await room(page, 5, 5, 15, 15);
  await name.fill('Cabin');
  await save(page);
  expect(seen.saves.map((s) => [s.method, s.name])).toEqual([['POST', 'House'], ['POST', 'Cabin']]);
  expect(seen.errors).toEqual([]);

  // Unsaved, and told to go ahead: nothing of it comes back on a refresh.
  await room(page, 20, 5, 30, 15);
  await page.waitForTimeout(500);
  await fresh.click();
  await page.getByRole('button', { name: 'Start new', exact: true }).click();
  await expect(page.locator('.wall-line')).toHaveCount(0);
  await page.goto('/plan');
  await ready(page);
  await expect(page.getByText('Your unsaved changes are back.')).toHaveCount(0);
});

test('New layout fits the bar, and on phones it is in My layouts', async ({ page, browser }) => {
  await openEditor(page);
  await addFloor(page);
  page.once('dialog', (d) => d.accept('A very long floor name'));
  await (await floorsMenu(page)).getByRole('button', { name: 'Rename 2nd floor' }).click();
  await page.keyboard.press('Escape');
  /** The bar's buttons, left to right: none over another, none past the end. */
  const fits = async (on, width) => {
    await on.setViewportSize({ width, height: 800 });
    await on.waitForTimeout(150);
    await shot(on, `new-bar-${on === page ? 'mouse' : 'touch'}-${width}`);
    const [bar, ...buttons] = await on.locator('.canvas-status').evaluate((el) => [el, ...el.querySelectorAll('button')].map((b) => ({ ...b.getBoundingClientRect().toJSON(), id: b.id })));
    const shown = buttons.filter((b) => b.width && b.top >= bar.top).sort((a, b) => a.left - b.left);
    shown.forEach((b, i) => expect(b.left, `${b.id} at ${width}`).toBeGreaterThanOrEqual(i ? shown[i - 1].right : bar.left));
    expect(shown.at(-1).right, `the end at ${width}`).toBeLessThanOrEqual(bar.right);
    return shown.map((b) => b.id);
  };
  for (const width of [1600, 1440, 1425, 1415, 1366, 1355, 1320, 1305, 1280, 1265, 1230, 1180, 1145, 1100, 1024, 960, 900, 800]) expect(await fits(page, width)).toContain('new-layout-btn');
  expect(await fits(page, 700)).not.toContain('new-layout-btn'); // it's in My layouts
  await page.setViewportSize({ width: 1440, height: 800 });
  await page.locator('#plan-3d-btn').click();
  await expect(live(page)).toBeVisible();
  for (const width of [1440, 1280, 1100]) await fits(page, width);

  const { context, page: small } = await phone(browser);
  await room(small, 5, 5, 15, 15);
  await expect(small.locator('#new-layout-btn')).toBeHidden();
  await small.locator('#my-layouts-toggle').click();
  const another = small.getByRole('button', { name: 'Try another version', exact: true });
  await expect(another).toHaveAccessibleDescription('Makes a copy to change. Your original stays as it is.');
  await small.waitForTimeout(400); // the window fades in
  await shot(small, 'new-phone');
  await small.locator('#my-layouts-new-btn').click();
  await small.getByRole('button', { name: 'Start new', exact: true }).click();
  await expect(small.locator('#my-layouts-panel')).toBeHidden();
  await expect(small.locator('.wall-line')).toHaveCount(0);
  for (const width of [1180, 1024, 820, 375]) await fits(small, width);
  await context.close();
});

test('unsaved work survives a refresh, can be discarded, and is gone once saved', async ({ page }) => {
  const seen = await openEditor(page);
  page.on('dialog', (d) => d.accept()); // "Leave site?"
  await room(page, 5, 5, 25, 20);
  await page.locator('#layout-name-display').fill('My house');
  await drag(page, 25, 20, 30, 25); // still the room tool: something to save after the name
  await page.waitForTimeout(500);
  await page.reload();
  await ready(page);
  await expect(page.locator('.toast')).toContainText('Your unsaved changes are back.');
  expect((await state(page)).walls.length).toBeGreaterThanOrEqual(4);
  await expect(page.locator('#layout-name-display')).toHaveText('My house');

  await page.locator('#layout-save-btn').click();
  await expect(page.locator('.toast')).toContainText('Layout saved.');
  // With a real picture of the plan, not the empty one.
  expect(seen.saves[0].preview_data_url).toMatch(/^data:image\/jpeg/);
  await page.reload();
  await ready(page);
  await page.waitForTimeout(500);
  await expect(page.locator('.toast')).toHaveCount(0);
  expect((await state(page)).walls).toHaveLength(0);

  await room(page, 5, 5, 25, 20);
  await page.waitForTimeout(800);
  await page.reload();
  await ready(page);
  await page.getByRole('button', { name: 'Discard' }).click();
  await expect.poll(async () => (await state(page)).walls.length).toBe(0);
  expect(seen.errors).toEqual([]);
});

test('opening another plan asks about unsaved work first, and Undo does not bring the old plan back', async ({ page }) => {
  const other = {
    corners: [[0, 0], [500, 0], [500, 500]].map(([x, y], i) => ({ id: `c${i}`, x, y, wallIds: [] })),
    walls: [[0, 1], [1, 2], [2, 0]].map(([a, b], i) => ({ id: `w${i}`, startId: `c${a}`, endId: `c${b}`, openings: [] })),
    furniture: [], labels: [],
  };
  await openEditor(page, { layouts: { other: { name: 'Cabin', state: other } } });
  await room(page, 5, 5, 25, 20);
  const open = () => page.evaluate(async () => {
    const editor = (await import('/src/floorPlanEditor.js')).default;
    const go = await editor.confirmReplace();
    if (go) editor.loadState((await (await fetch('/api/layouts/other')).json()).state);
  });
  const dialog = page.getByText('You have unsaved changes in this plan.');
  let opening = open();
  await expect(dialog).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).last().click();
  await opening;
  expect((await state(page)).walls).toHaveLength(4);
  opening = open();
  await expect(dialog).toBeVisible();
  await page.getByRole('button', { name: 'Open', exact: true }).last().click();
  await opening;
  expect((await state(page)).walls).toHaveLength(3);
  await undo(page);
  expect((await state(page)).walls).toHaveLength(3);
});

test('the plan just saved is still there after leaving the editor, not an older one from the account', async ({ page }) => {
  const layouts = { old: { name: 'Cabin', state: square() } };
  const seen = await openEditor(page, { layouts });
  // The account's latest plan, as the server knows it when asked.
  let asked = 0;
  await page.route('**/api/layout', async (route) => {
    const id = Object.keys(layouts).pop();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id, ...layouts[id] }) });
    asked++;
  });
  // Coming back to the tab has the sign-in checked, and that plan read again.
  const refocus = async () => {
    const before = asked;
    await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
    await expect.poll(() => asked).toBeGreaterThan(before);
  };
  const leaveAndReturn = async () => {
    await page.locator('#layout-editor-back-btn').click();
    await expect(page.locator('#layout-editor-screen')).toBeHidden();
    await page.locator('#layout-editor-btn').click();
    await expect(page.locator('#layout-editor-screen')).toBeVisible();
  };
  const name = page.locator('#layout-name-display');

  // Nothing drawn yet: the account's plan opens.
  await refocus();
  await leaveAndReturn();
  await expect(name).toHaveText('Cabin');
  expect((await state(page)).walls).toHaveLength(4);

  // Read while the old one is still the latest, then a new one is saved.
  await refocus();
  await makeSpace(page);
  await room(page, 20, 5, 30, 20);
  await name.fill('New house');
  await save(page);
  const saved = await state(page);
  expect(saved.walls.length).toBeGreaterThan(4);
  await leaveAndReturn();
  await expect(name).toHaveText('New house');
  expect((await state(page)).walls).toHaveLength(saved.walls.length);

  // And saving again goes on updating that plan.
  await room(page, 35, 5, 45, 20);
  await save(page);
  expect(seen.saves.at(-1)).toMatchObject({ name: 'New house', id: seen.saves[0].id });
  expect(seen.errors).toEqual([]);
});

/** The accounts screen, minus the typing: sign out from the menu, or in as someone. */
async function mockSignIn(page) {
  await page.route('**/auth/v1/**', async (route) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 200, headers: cors });
    if (route.request().url().includes('/logout')) return route.fulfill({ status: 204, headers: cors });
    const { email } = route.request().postDataJSON();
    const user = email === USER.email ? USER : { ...USER, id: `${email.startsWith('other') ? 2 : 3}2222222-2222-2222-2222-222222222222`, email };
    return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify({ access_token: email, refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user }) });
  });
  return {
    signOut: async () => {
      await page.locator('#layout-editor-back-btn').click(); // the editor covers the header
      await expect(page.locator('#layout-editor-screen')).toBeHidden();
      await page.locator('#user-menu-btn').click();
      await page.locator('#logout-btn').click();
      await expect(page.locator('#user-menu')).toBeHidden();
    },
    /** From another tab, or a sign-in that ran out: the editor may be open. */
    signedOutElsewhere: () => page.evaluate(() => window.__decoraitSupabase.auth.signOut()),
    signIn: async (email) => {
      const { error } = await page.evaluate((e) => window.__decoraitSupabase.auth.signInWithPassword({ email: e, password: 'x' }).then(({ error }) => ({ error: error?.message })), email);
      expect(error).toBeUndefined();
      await expect(page.locator('#user-email-display')).toHaveText(email.split('@')[0]);
      await page.waitForFunction(() => window.__decoraitHasSubscription === true);
    },
    reopen: async () => {
      await page.locator('#layout-editor-btn').click();
      await expect(page.locator('#layout-editor-screen')).toBeVisible();
      await page.waitForTimeout(300); // a draft, if there is one
    },
  };
}

test('signing out leaves nothing of the plan for the next account, saved or not', async ({ page }) => {
  const seen = await openEditor(page);
  const { signOut, signIn, reopen } = await mockSignIn(page);
  const name = page.locator('#layout-name-display');
  await room(page, 5, 5, 25, 20);
  await name.fill('My house');
  await save(page);
  await click(page, 15, 12);
  await page.keyboard.press('ControlOrMeta+c');
  await page.getByRole('button', { name: /^Open My layouts/ }).click();
  await expect(page.locator('.my-layouts-item-name')).toHaveText('My house');
  await page.locator('#my-layouts-panel').getByRole('button', { name: /close/i }).first().click();

  await signOut();
  await expect(page.locator('.my-layouts-item-name')).toHaveCount(0);
  await signIn('other@example.com');
  await reopen();
  expect((await state(page)).walls).toHaveLength(0);
  await expect(name).not.toHaveText('My house');
  await undo(page);
  await page.keyboard.press('ControlOrMeta+v');
  expect((await state(page)).walls).toHaveLength(0);

  // Theirs is a new plan, not an update of the first person's.
  await room(page, 5, 5, 15, 15);
  await name.fill('Their flat');
  await save(page);
  expect(seen.saves.at(-1)).toMatchObject({ method: 'POST', name: 'Their flat' });
  expect(seen.errors).toEqual([]);
});

test('unsaved changes are kept through a sign-out, for the same account only', async ({ page }) => {
  const seen = await openEditor(page);
  const { signOut, signedOutElsewhere, signIn, reopen } = await mockSignIn(page);
  await page.locator('#layout-name-display').fill('My house');
  await room(page, 5, 5, 25, 20);
  await signedOutElsewhere(); // straight away, before the draft's timer
  await expect(page.locator('.toast')).toContainText('Your unsaved floor plan is kept on this device');
  await expect(page.locator('#layout-editor-screen')).toBeHidden();
  await expect(page).toHaveURL('/');
  await signIn('other@example.com');
  await reopen();
  expect((await state(page)).walls).toHaveLength(0);

  await signOut();
  await signIn(USER.email);
  await reopen();
  await expect(page.locator('.toast').last()).toContainText('Your unsaved changes are back.');
  expect((await state(page)).walls).toHaveLength(4);
  await expect(page.locator('#layout-name-display')).toHaveText('My house');
  expect(seen.errors).toEqual([]);
});

test('a plan still on its way when its owner signs out never opens', async ({ page }) => {
  const layouts = { old: { name: 'Cabin', state: square() } };
  const seen = await openEditor(page, { layouts });
  const { signedOutElsewhere, signIn, reopen } = await mockSignIn(page);
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  for (const path of ['**/api/layout', '**/api/layouts/old']) {
    await page.route(path, async (route) => {
      if (route.request().headers().authorization?.includes('other@')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{"state":null}' });
      await held;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 'old', ...layouts.old }) });
    });
  }
  const asked = page.waitForRequest('**/api/layout');
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await asked;
  await page.getByRole('button', { name: /^Open My layouts/ }).click();
  await page.locator('.my-layouts-load-btn').click();
  await page.keyboard.press('Escape');
  await signedOutElsewhere();
  await signIn('other@example.com');
  release();
  await page.waitForTimeout(500);
  if (await page.locator('#layout-editor-screen').isHidden()) await reopen();
  expect((await state(page)).walls).toHaveLength(0);
  expect(seen.errors).toEqual([]);
});

/** Woodworking, open for the same subscriber, with their projects kept by account. */
async function openWoodworking(page, projects) {
  const seen = await openEditor(page);
  const account = await mockSignIn(page);
  await page.route(/\/api\/woodworking-projects?(\/|$)/, async (route) => {
    const request = route.request(), json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    const mine = projects[request.headers().authorization?.includes('other@') ? 'other' : 'first'];
    if (request.method() !== 'GET') {
      const id = request.method() === 'PUT' ? request.url().split('/').pop() : `p${mine.length + 1}`;
      seen.saves.push({ ...request.postDataJSON(), method: request.method() });
      await projects.saving;
      return json({ id, name: request.postDataJSON().name }, 201);
    }
    if (request.url().endsWith('-projects')) return json({ projects: mine });
    await projects.loading;
    return json(mine[0] || { state: null });
  });
  await page.locator('#layout-editor-back-btn').click();
  const screen = page.locator('#woodworking-editor-screen');
  const open = async () => {
    await page.locator('#woodworking-editor-btn').click();
    await expect(screen).toBeVisible();
    await page.waitForTimeout(300); // their last project, if there is one
  };
  const signOut = async () => {
    await page.locator('#user-menu-btn').click();
    await page.locator('#logout-btn').click();
    await expect(page.locator('#user-menu')).toBeHidden();
  };
  const boards = () => page.evaluate(async () => (await import('/src/woodworking/editor.js')).default.getState().boards.length);
  return { seen, ...account, screen, open, signOut, boards, name: page.locator('[data-ww-project-name]'), act: (action) => screen.locator(`[data-action="${action}"]`).first() };
}
const shelf = (n) => ({ boards: Array.from({ length: n }, (_, i) => ({ id: i + 1, length: 48, width: 5.5, thickness: 0.75, x: i * 10, y: 0.375, z: 0 })), selectedIds: [1] });

test('signing out leaves nothing of a woodworking project for the next account', async ({ page }) => {
  const { seen, open, signOut, signIn, screen, boards, name, act } = await openWoodworking(page, { first: [{ id: 'p1', name: 'Bookcase', state: shelf(3) }], other: [] });
  await open();
  await expect(name).toHaveText('Bookcase');
  expect(await boards()).toBe(3);
  await page.keyboard.press('ControlOrMeta+c'); // the board that's selected
  await act('projects').click();
  await expect(page.locator('#ww-projects-modal')).toContainText('Bookcase');
  await page.locator('#ww-projects-modal [data-action="projects-close"]').first().click({ position: { x: 3, y: 3 } });
  await act('back').click();
  await signOut();
  await expect(page.locator('#ww-projects-modal')).not.toContainText('Bookcase');

  await signIn('other@example.com');
  await open();
  expect(await boards()).toBe(0);
  await expect(name).toHaveText('Untitled project');
  await page.keyboard.press('ControlOrMeta+z');
  await page.keyboard.press('ControlOrMeta+v');
  expect(await boards()).toBe(0);
  // Theirs is a new project, not an update of the first person's.
  await screen.locator('.ww-cutlist-body').getByRole('button', { name: 'Add a board' }).click();
  await act('save').click();
  await expect.poll(() => seen.saves.length).toBe(1);
  expect(seen.saves[0]).toMatchObject({ method: 'POST', name: 'Untitled project' });

  // And the first person gets theirs back from the account.
  await expect(page.locator('.toast').last()).toContainText('Project saved.');
  await act('back').click();
  await signOut();
  await signIn(USER.email);
  await open();
  await expect(name).toHaveText('Bookcase');
  expect(await boards()).toBe(3);
  expect(seen.errors).toEqual([]);
});

test('unsaved woodworking is kept through a sign-out and a refresh, for the same account only', async ({ page }) => {
  const { seen, open, signOut, signedOutElsewhere, signIn, screen, boards, name, act } = await openWoodworking(page, { first: [{ id: 'p1', name: 'Bookcase', state: shelf(3) }], other: [] });
  await open();
  await screen.locator('[data-ww-project-name]').fill('Tall bookcase');
  await signedOutElsewhere();
  await expect(screen).toBeHidden(); // without asking
  await expect(page).toHaveURL('/');
  await expect(page.locator('.toast')).toContainText('Your unsaved project is kept on this device');
  await signIn('other@example.com');
  await open();
  expect(await boards()).toBe(0);
  await expect(name).toHaveText('Untitled project');

  await act('back').click();
  await signOut();
  await signIn(USER.email);
  await page.reload();
  await open();
  await expect(name).toHaveText('Tall bookcase');
  expect(await boards()).toBe(3);
  await act('save').click();
  await expect.poll(() => seen.saves.length).toBe(1);
  expect(seen.saves[0]).toMatchObject({ method: 'PUT', name: 'Tall bookcase' });
  expect(seen.errors).toEqual([]);
});

test('a woodworking project still loading or saving when its owner signs out stays theirs', async ({ page }) => {
  const projects = { first: [{ id: 'p1', name: 'Bookcase', state: shelf(3) }], other: [] };
  let release;
  projects.loading = new Promise((resolve) => { release = resolve; });
  const { seen, open, signedOutElsewhere, signIn, screen, boards, name, act } = await openWoodworking(page, projects);
  await open();
  await signedOutElsewhere();
  release();
  await signIn('other@example.com');
  await open();
  expect(await boards()).toBe(0);

  projects.saving = new Promise((resolve) => { release = resolve; });
  await screen.locator('.ww-cutlist-body').getByRole('button', { name: 'Add a board' }).click();
  await act('save').click();
  await expect.poll(() => seen.saves.length).toBe(1);
  await signedOutElsewhere();
  await signIn('third@example.com');
  release();
  await page.waitForTimeout(300);
  projects.first = [];
  await open();
  await expect(name).toHaveText('Untitled project');
  await screen.locator('.ww-cutlist-body').getByRole('button', { name: 'Add a board' }).click();
  await act('save').click();
  await expect.poll(() => seen.saves.length).toBe(2);
  expect(seen.saves[1].method, 'a new project, not the last account\'s').toBe('POST');
  expect(seen.errors).toEqual([]);
});

test('unsaved woodworking survives a refresh, can be discarded, and is gone once saved', async ({ page }) => {
  const { seen, screen, open, boards, name, act } = await openWoodworking(page, { first: [{ id: 'p1', name: 'Bookcase', state: shelf(2) }], other: [] });
  page.on('dialog', (d) => d.accept()); // "Leave site?"
  const x = () => page.evaluate(async () => (await import('/src/woodworking/editor.js')).default.getState().boards[0]?.x);
  const reopen = async () => { await page.reload(); await expect(screen).toBeVisible(); await expect.poll(boards).toBeGreaterThan(0); await page.waitForTimeout(400); };
  const back = page.locator('.toast').filter({ hasText: 'Your unsaved changes are back.' });
  await open();
  await reopen();
  await expect(back).toHaveCount(0); // nothing was changed

  // Straight away, before the draft's timer.
  await screen.locator('[data-board-input="posX"]').fill('30');
  await reopen();
  await expect(back).toBeVisible();
  expect(await x()).toBe(30);
  await expect(name).toHaveText('Bookcase');
  await back.getByRole('button', { name: 'Discard' }).click();
  await expect.poll(x).toBe(0);
  await reopen();
  await expect(back).toHaveCount(0);
  expect(await x()).toBe(0);

  await name.fill('Low shelf');
  await page.waitForTimeout(400);
  await reopen();
  await expect(name).toHaveText('Low shelf');
  await act('save').click();
  await expect(page.locator('.toast').last()).toContainText('Project saved.');
  expect(seen.saves.at(-1)).toMatchObject({ method: 'PUT', name: 'Low shelf' });
  await reopen();
  await expect(back).toHaveCount(0);
  expect(seen.errors).toEqual([]);
});

test('a dragged board is kept where it was let go, however long it was held', async ({ page }) => {
  const { screen, open } = await openWoodworking(page, { first: [{ id: 'p1', name: 'Plank', state: { boards: [{ id: 1, length: 60, width: 40, thickness: 4, x: 0, y: 2, z: 0 }], selectedIds: [] } }], other: [] });
  page.on('dialog', (d) => d.accept());
  const where = () => page.evaluate(async () => { const [b] = (await import('/src/woodworking/editor.js')).default.getState().boards; return [b.x, b.z]; });
  await open();
  const box = await screen.locator('.ww-canvas').boundingBox();
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 40, cy, { steps: 4 });
  await page.waitForTimeout(500); // the draft is written with the board half way
  await page.mouse.move(cx + 120, cy + 20, { steps: 4 });
  await page.mouse.up();
  const end = await where();
  expect(Math.hypot(...end)).toBeGreaterThan(5);
  await page.waitForTimeout(500);
  await page.reload();
  await expect(page.locator('.toast')).toContainText('Your unsaved changes are back.');
  expect(await where()).toEqual(end);
});

test('boards changed or added while the account is being asked are never taken for saved, or replaced', async ({ page }) => {
  const projects = { first: [{ id: 'p1', name: 'Bookcase', state: shelf(3) }], other: [] };
  let release;
  projects.loading = new Promise((resolve) => { release = resolve; });
  const { seen, screen, open, boards, name, act } = await openWoodworking(page, projects);
  const add = () => screen.locator('.ww-cutlist-body').getByRole('button', { name: 'Add a board' }).click();
  await open();
  await add();
  release();
  await page.waitForTimeout(300);
  expect(await boards()).toBe(1); // not the bookcase
  await expect(name).toHaveText('Untitled project');

  projects.saving = new Promise((resolve) => { release = resolve; });
  await act('save').click();
  await expect.poll(() => seen.saves.length).toBe(1);
  await name.fill('Stool');
  release();
  await expect(page.locator('.toast').last()).toContainText('Project saved.');
  await expect(name).toHaveText('Stool');
  await expect(name).toHaveClass(/--dirty/);
  await act('save').click();
  await expect.poll(() => seen.saves.length).toBe(2);
  expect(seen.saves[1]).toMatchObject({ method: 'PUT', name: 'Stool' });
  await expect(name).not.toHaveClass(/--dirty/);
  expect(seen.errors).toEqual([]);
});

/** The floors menu, open. */
async function floorsMenu(page) {
  if (await page.locator('#floors-menu').isHidden()) await page.locator('#floors-btn').click();
  return page.locator('#floors-menu');
}
const addFloor = async (page, which = 'above') => { await (await floorsMenu(page)).locator(`#floor-add-${which}`).click(); await page.keyboard.press('Escape'); };
const goTo = async (page, name) => { await (await floorsMenu(page)).getByRole('button', { name, exact: true }).click(); await page.keyboard.press('Escape'); };

test('a second floor starts with the outside walls, over a faint first floor, and each floor keeps its own', async ({ page }) => {
  const seen = await openEditor(page);
  await room(page, 5, 5, 20, 20);
  await room(page, 20, 5, 35, 20);
  await tool(page, 'door'); await drag(page, 10, 5, 13, 5);
  await tool(page, 'select');
  expect((await state(page)).floors, 'one floor is saved as it always was').toBeUndefined();
  await expect(page.locator('#guide-layer > *')).toHaveCount(0);

  await addFloor(page);
  await expect(page.locator('#floors-current')).toHaveText('2nd floor');
  // The wall between the two rooms stays downstairs, and so does the door.
  await expect(page.locator('.wall-line')).toHaveCount(6);
  await expect(page.locator('.door-element')).toHaveCount(0);
  await expect(page.locator('#guide-layer polyline')).toHaveCount(7);
  await expect(page.locator('.room-area-label')).toHaveCount(1);
  if (process.env.SHOTS) { await floorsMenu(page); await page.screenshot({ path: `${process.env.SHOTS}/floors.png` }); await page.keyboard.press('Escape'); }

  await room(page, 5, 5, 12, 20);
  const upstairs = await areas(page);
  expect(upstairs).toHaveLength(2);
  await page.keyboard.press('PageDown');
  await expect(page.locator('#floors-current')).toHaveText('1st floor');
  await expect(page.locator('.door-element')).toHaveCount(1);
  await expect(page.locator('.wall-line')).toHaveCount(7);
  await page.keyboard.press('PageDown'); // nothing below
  await expect(page.locator('#floors-current')).toHaveText('1st floor');
  await page.keyboard.press('PageUp');
  expect(await areas(page)).toEqual(upstairs);

  await (await floorsMenu(page)).locator('#floor-guide').uncheck();
  await expect(page.locator('#guide-layer > *')).toHaveCount(0);
  expect(seen.errors).toEqual([]);
});

test('floors are saved in one plan, with the first where one-floor apps look for it, and open again', async ({ page }) => {
  const layouts = {};
  const seen = await openEditor(page, { layouts });
  await room(page, 5, 5, 25, 20);
  await addFloor(page);
  await room(page, 5, 5, 15, 20);
  await addFloor(page, 'below');
  await expect(page.locator('#floors-current')).toHaveText('Basement');
  await save(page);
  const saved = seen.saves[0].state;
  expect(saved.walls).toHaveLength(4);
  expect(saved.floors.map((f) => [f.name, f.plan?.walls.length > 0])).toEqual([['Basement', true], ['1st floor', false], ['2nd floor', true]]);

  // Looking at another floor isn't a change.
  await goTo(page, '2nd floor');
  await goTo(page, '1st floor');
  await page.locator('#layout-editor-back-btn').click();
  await expect(page.locator('#layout-editor-screen')).toBeHidden(); // nothing asked
  await page.locator('#layout-editor-btn').click();

  await load(page, square());
  await expect(page.locator('#floors-current')).toHaveText('Floors');
  await load(page, layouts.new.state, { id: 'new', name: 'House' });
  await expect(page.locator('#floors-current')).toHaveText('1st floor');
  const same = (s) => JSON.parse(JSON.stringify(s, (k, v) => (k === 'wallIds' ? undefined : v))); // in any order
  expect(same(await state(page))).toEqual(same(saved));
  await goTo(page, '2nd floor');
  await expect(page.locator('.room-area-label')).toHaveCount(2);
  expect(same(await state(page)), 'whichever floor is open').toEqual(same(saved));

  // An app that shows one floor changes that one, and keeps the rest.
  await load(page, { ...saved, walls: [], corners: [] });
  await expect(page.locator('.wall-line')).toHaveCount(0);
  await goTo(page, '2nd floor');
  await expect(page.locator('.room-area-label')).toHaveCount(2);
  // One damaged floor doesn't take the plan with it.
  await load(page, { ...saved, floors: [{ id: 'x', name: 'Odd', plan: { walls: 1 } }, null, ...saved.floors] });
  expect(same(await state(page))).toEqual(same(saved));
  expect(seen.errors).toEqual([]);
});

test('undo follows a change to its floor; clearing and deleting a floor leave the others', async ({ page }) => {
  const seen = await openEditor(page);
  await room(page, 5, 5, 25, 20);
  await addFloor(page);
  await goTo(page, '1st floor');
  await room(page, 25, 5, 35, 20);
  await goTo(page, '2nd floor');
  await undo(page); // the room downstairs
  await expect(page.locator('#floors-current')).toHaveText('1st floor');
  await expect(page.locator('.room-area-label')).toHaveCount(1);
  await goTo(page, '2nd floor');
  await redo(page);
  await expect(page.locator('#floors-current')).toHaveText('1st floor');
  await expect(page.locator('.room-area-label')).toHaveCount(2);

  await goTo(page, '2nd floor');
  await page.locator('#layout-clear-btn').click();
  await expect(page.getByText('Clear 2nd floor? The other floors stay as they are.')).toBeVisible();
  await page.getByRole('button', { name: 'Clear', exact: true }).last().click();
  await expect(page.locator('.wall-line')).toHaveCount(0);
  await undo(page);
  await expect(page.locator('.wall-line')).toHaveCount(4);

  page.once('dialog', (d) => d.accept('Attic'));
  await (await floorsMenu(page)).getByRole('button', { name: 'Rename 2nd floor' }).click();
  await expect(page.locator('#floors-current')).toHaveText('Attic');
  // The main floor goes: the attic is the plan now.
  await page.getByRole('button', { name: 'Delete 1st floor' }).click();
  await expect(page.locator('#floors-current')).toHaveText('Floors');
  let now = await state(page);
  expect(now.floors).toBeUndefined();
  expect(now.walls).toHaveLength(4);
  await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('#floors-current')).toHaveText('1st floor');
  now = await state(page);
  expect(now.floors.map((f) => f.name)).toEqual(['1st floor', 'Attic']);
  expect(now.walls.length).toBeGreaterThan(4);
  expect(seen.errors).toEqual([]);
});

test('walls line up with the floor below, exports show one floor, and a refresh keeps them all', async ({ page }) => {
  const seen = await openEditor(page);
  page.on('dialog', (d) => d.accept());
  // Corners off the grid: only the floor below can put a wall there.
  const odd = square();
  odd.corners = odd.corners.map((c) => ({ ...c, x: c.x + 3.7, y: c.y + 4.3 }));
  await load(page, odd);
  await (await floorsMenu(page)).locator('#floor-copy-outer').uncheck();
  await addFloor(page);
  await expect(page.locator('.wall-line')).toHaveCount(0);
  const [a, , c] = odd.corners;
  await tool(page, 'wall');
  await click(page, (a.x + 3) / 50, (a.y - 3) / 50);
  await click(page, (c.x - 3) / 50, (c.y + 3) / 50);
  await page.keyboard.press('Escape');
  const { corners } = (await state(page)).floors[1].plan;
  expect(corners.map((k) => [k.x, k.y])).toEqual([[a.x, a.y], [c.x, c.y]]);

  await page.locator('#layout-export-btn').click();
  const download = page.waitForEvent('download');
  await page.locator('#export-svg-btn').click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('floor-plan-2nd-floor.svg');
  const svg = await readFile(await file.path(), 'utf8');
  expect(svg.match(/wall-line/g)).toHaveLength(1);
  expect(svg).not.toContain('polyline');

  await page.waitForTimeout(500);
  await page.reload();
  await ready(page);
  await expect(page.locator('.toast')).toContainText('Your unsaved changes are back.');
  await page.keyboard.press('PageUp');
  await expect(page.locator('.wall-line')).toHaveCount(1);
  expect(seen.errors).toEqual([]);
});

for (const [how, width, height] of [['upright', 375, 740], ['sideways', 844, 390]]) {
  test(`the floors menu fits a phone held ${how}, and names the floor`, async ({ browser }) => {
    const context = await browser.newContext({ hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await openEditor(page);
    await page.setViewportSize({ width, height });
    await page.reload();
    await ready(page);
    await load(page, square());
    const bar = (await page.locator('.canvas-status').boundingBox()).height;
    expect(bar, 'one row').toBeLessThan(70);
    await page.locator('#floors-btn').tap();
    await page.locator('#floor-add-above').tap();
    await expect(page.locator('#floors-current')).toBeVisible();
    await expect(page.locator('#floors-current')).toHaveText('2nd floor');
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/floors-${how}.png` });
    const box = await page.locator('#floors-menu').boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    const ruler = await page.locator('#ruler-top').boundingBox();
    expect(box.y).toBeGreaterThanOrEqual(ruler.y + ruler.height);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    // Nothing on the canvas lies over it, or over its button.
    for (const id of ['floors-menu', 'floors-btn']) {
      expect(await page.evaluate((k) => {
        const el = document.getElementById(k), r = el.getBoundingClientRect();
        return [[4, 4], [r.width - 4, 4], [4, r.height - 4], [r.width / 2, r.height / 2]].every(([x, y]) => el.contains(document.elementFromPoint(r.x + x, r.y + y)));
      }, id), id).toBe(true);
    }
    for (const button of await page.locator('#floors-menu button').all()) {
      const { width: w, height: h, x } = await button.boundingBox();
      expect(Math.min(w, h)).toBeGreaterThanOrEqual(44);
      expect(x + w).toBeLessThanOrEqual(box.x + box.width);
    }
    await page.locator('#floors-menu').getByRole('button', { name: '1st floor', exact: true }).tap();
    await expect(page.locator('#floors-current')).toHaveText('1st floor');
    await context.close();
  });
}

/** Where there's ink in an image, as a share of its width and height. */
async function inkBounds(page, dataUrl) {
  return page.evaluate(async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const { data } = ctx.getImageData(0, 0, c.width, c.height);
    let x0 = c.width, y0 = c.height, x1 = 0, y1 = 0;
    for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
      const i = (y * c.width + x) * 4;
      if (data[i] + data[i + 1] + data[i + 2] < 700) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    }
    return { width: c.width, height: c.height, left: x0, top: y0, right: c.width - 1 - x1, bottom: c.height - 1 - y1 };
  }, dataUrl);
}

test('exports and thumbnails show the whole plan: curves, door swings and dimensions', async ({ page }) => {
  const seen = await openEditor(page);
  // A plan whose curve and door swing both reach well past its corners.
  await page.evaluate(async () => {
    const corners = [[500, 500], [1000, 500], [1000, 1000], [500, 1000]].map(([x, y], i) => ({ id: `c${i}`, x, y, wallIds: [] }));
    const wall = (i, extra) => ({ id: `w${i}`, startId: `c${i}`, endId: `c${(i + 1) % 4}`, openings: [], ...extra });
    (await import('/src/floorPlanEditor.js')).default.loadState({
      corners, furniture: [], labels: [],
      walls: [wall(0, { openings: [{ id: 'd', type: 'door', position: 0.5, width: 200 }] }), wall(1, { control: { x: 1600, y: 750 } }), wall(2), wall(3)],
    });
  });
  // The curve's 300 px past the corner, plus padding, at 2x.
  await page.locator('#export-include-dimensions').evaluate((el) => { el.checked = true; });
  const download = page.waitForEvent('download');
  await page.locator('#export-png-btn').evaluate((el) => el.click());
  const png = await readFile(await (await download).path());
  if (process.env.SHOTS) { await writeFile(`${process.env.SHOTS}/export.png`, png); await page.screenshot({ path: `${process.env.SHOTS}/editor.png` }); }
  const ink = await inkBounds(page, `data:image/png;base64,${png.toString('base64')}`);
  expect(ink.width).toBeGreaterThan((500 + 300 + 80) * 2);
  for (const side of ['left', 'top', 'right', 'bottom']) expect(ink[side], side).toBeGreaterThan(20);

  const svgDownload = page.waitForEvent('download');
  await page.locator('#export-svg-btn').evaluate((el) => el.click());
  const svg = await readFile(await (await svgDownload).path(), 'utf8');
  expect(svg).toContain("10'");
  expect(svg).not.toContain('wall-hit');

  const thumb = await page.evaluate(async () => (await import('/src/floorPlanEditor.js')).default.getPreviewDataURL(120));
  const small = await inkBounds(page, thumb);
  expect(Math.max(small.width, small.height)).toBe(120);
  for (const side of ['left', 'top', 'right', 'bottom']) expect(small[side], side).toBeLessThan(20);
  expect(seen.errors).toEqual([]);
});

test('a curved wall reaches the 3D view as a curve, and counts toward the size', async ({ page }) => {
  const seen = await openEditor(page);
  await page.evaluate(async () => {
    const corners = [[500, 500], [1000, 500], [1000, 1000], [500, 1000]].map(([x, y], i) => ({ id: `c${i}`, x, y, wallIds: [] }));
    const wall = (i, extra) => ({ id: `w${i}`, startId: `c${i}`, endId: `c${(i + 1) % 4}`, openings: [], ...extra });
    (await import('/src/floorPlanEditor.js')).default.loadState({
      corners, furniture: [], labels: [], walls: [wall(0), wall(1, { control: { x: 1600, y: 750 } }), wall(2), wall(3)],
    });
  });
  await expect(page.locator('.room-area-label')).toHaveText('140 sq ft'); // 100 inside the corners, 40 in the bulge
  await page.locator('#generate-3d-room-btn').evaluate((el) => el.click());
  await expect(page.locator('.rr-room-facts')).toHaveText('16 × 10 ft, 140 sq ft');
  if (process.env.SHOTS) { await page.waitForTimeout(1500); await page.screenshot({ path: `${process.env.SHOTS}/3d.png` }); }
  expect(seen.errors).toEqual([]);
});

test('a room can be drawn by touch', async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true });
  const page = await context.newPage();
  await openEditor(page);
  await tool(page, 'room');
  const [[x1, y1], [x2, y2]] = [await at(page, 5, 5), await at(page, 25, 20)];
  await page.evaluate((pts) => {
    const svg = document.getElementById('layout-svg');
    const fire = (type, [x, y], down) => {
      const t = [new Touch({ identifier: 1, target: svg, clientX: x, clientY: y })];
      svg.dispatchEvent(new TouchEvent(type, { touches: down ? t : [], changedTouches: t, bubbles: true, cancelable: true }));
    };
    fire('touchstart', pts[0], true);
    fire('touchmove', pts[1], true);
    fire('touchend', pts[1], false);
  }, [[x1, y1], [x2, y2]]);
  await expect(page.locator('.room-area-label')).toHaveText('300 sq ft');
  await context.close();
});

/** A 10 ft square room at (10, 10) feet, as saved. `walls` and `more` add to it. */
function square(walls = [], more = {}) {
  return {
    corners: [[500, 500], [1000, 500], [1000, 1000], [500, 1000]].map(([x, y], i) => ({ id: `c${i}`, x, y, wallIds: [] })),
    walls: [0, 1, 2, 3].map((i) => ({ id: `w${i}`, startId: `c${i}`, endId: `c${(i + 1) % 4}`, openings: [], ...walls[i] })),
    furniture: [], labels: [], ...more,
  };
}
const load = (page, plan, saved) => page.evaluate(async ([s, to]) => (await import('/src/floorPlanEditor.js')).default.loadState(s, to), [plan, saved]);
/** Zoom with the wheel over the square's first corner, which stays where it is. */
const zoomTo = async (page, percent) => page.evaluate(([target, [x, y]]) => {
  const level = () => parseInt(document.getElementById('zoom-level').textContent, 10);
  const svg = document.getElementById('layout-svg');
  for (let i = 0; i < 60 && Math.abs(level() - target) > target * 0.04; i++) {
    svg.dispatchEvent(new WheelEvent('wheel', { deltaY: Math.max(-100, Math.min(100, (level() - target) / level() * 400)), ctrlKey: true, clientX: x, clientY: y, bubbles: true, cancelable: true }));
  }
}, [percent, await at(page, 10, 10)]);
const save = async (page) => {
  await page.locator('#layout-save-btn').click();
  await expect(page.locator('.toast').filter({ hasText: 'Layout saved.' })).toBeVisible();
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 10000 });
};

test('free-standing doors and windows are in the 3D view', async ({ page }) => {
  const seen = await openEditor(page);
  const bare = square();
  const door = { id: 'd', type: 'door', start: { x: 650, y: 500 }, end: { x: 800, y: 500 } };
  const pictures = [];
  for (const freeformOpenings of [[], [door], [{ ...door, type: 'window' }]]) {
    await load(page, { ...bare, freeformOpenings });
    await page.locator('#generate-3d-room-btn').evaluate((el) => el.click());
    await expect(page.locator('.rr-room-facts')).toBeVisible();
    await page.waitForTimeout(1200);
    const file = process.env.SHOTS ? `${process.env.SHOTS}/3d-free-${pictures.length}.png` : undefined;
    pictures.push((await page.screenshot({ path: file })).toString('base64'));
    await page.keyboard.press('Escape');
    await expect(page.locator('.rr-room-facts')).toBeHidden();
  }
  expect(new Set(pictures).size, 'none, a door and a window all look different').toBe(3);
  expect(seen.errors).toEqual([]);
});

test('a door drawn on a wall and one drawn free-standing show the same swing, before and after placing', async ({ page }) => {
  await openEditor(page);
  await room(page, 5, 5, 25, 25);
  await tool(page, 'door');
  await page.mouse.move(...await at(page, 10, 5));
  await page.mouse.down();
  await page.mouse.move(...await at(page, 13, 5));
  const quarter = async (selector) => {
    const d = await page.locator(selector).getAttribute('d');
    const [, x1, y1, , r, , , , , x2, y2] = d.split(' ').map(Number);
    expect(Math.abs(r - 150)).toBeLessThan(5); // to the nearest screen pixel
    for (const [got, want] of [[x1, -r / 2], [y1, -r], [x2, r / 2], [y2, 0]]) expect(got).toBeCloseTo(want, 3);
  };
  const outline = (selector) => page.locator(selector).evaluate((el) => { const b = el.getBoundingClientRect(); return [b.x, b.y, b.width, b.height].map(Math.round); });
  await quarter('.opening-preview path');
  const preview = await outline('.opening-preview path');
  await page.mouse.up();
  await quarter('.door-swing');
  expect(await outline('.door-swing')).toEqual(preview);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/door.png` });
});

test('a door becomes a double door and back, wider and narrower, and it’s saved, undone and seen in 3D', async ({ page }) => {
  const seen = await openEditor(page);
  await room(page, 5, 5, 25, 25);
  await tool(page, 'door');
  await page.mouse.click(...await at(page, 15, 5));
  await tool(page, 'select');
  await page.mouse.click(...await at(page, 15, 5));
  const type = page.locator('#prop-door-kind'), leaves = page.locator('.door-element line'), door = async () => (await openingsOf(page))[0];
  await expect(leaves).toHaveCount(1);
  await expect(type).toHaveValue('swing');
  await type.selectOption('double');
  await expect(leaves).toHaveCount(2);
  await expect(type).toHaveValue('double');
  await expect(page.locator('#property-item-name')).toHaveText('Double door');
  await expect(page.locator('#prop-width')).toHaveValue('5');
  await expect(page.locator('#door-reverse-swing-btn')).toBeHidden(); // hinged on both sides
  expect(await door()).toMatchObject({ double: true, width: 250 });
  // It swings half its width into one side, then the other
  const box = async () => { const b = await page.locator('.door-swing').boundingBox(), [, y] = await at(page, 15, 5); return [b.width / b.height, b.y + b.height / 2 - y]; };
  const [shape, up] = await box();
  expect(shape).toBeCloseTo(2, 0);
  await shot(page, 'double-door');
  await page.locator('#door-invert-direction-btn').click();
  expect((await box())[1]).toBeCloseTo(-up, 0);
  await page.locator('#plan-3d-btn').click();
  await expect(live(page)).toBeVisible();
  const two = await livePicture(page);
  await shot(page, 'double-door-3d');
  // Still selected, so it can be turned back
  await type.selectOption('swing');
  await expect(leaves).toHaveCount(1);
  expect(await door()).toMatchObject({ width: 150 });
  expect((await door()).double).toBeUndefined();
  expect(await livePicture(page)).not.toBe(two);
  await undo(page);
  expect(await door()).toMatchObject({ double: true, width: 250, swingInvert: true });
  await expect(leaves).toHaveCount(2);
  expect(seen.errors).toEqual([]);
});

test('a double door takes the room there is, and one standing free gets wider about its middle', async ({ page }) => {
  const seen = await openEditor(page);
  const wall = (id, startId, endId, openings = []) => ({ id, startId, endId, openings });
  await load(page, {
    corners: [{ id: 'a', x: 500, y: 500 }, { id: 'b', x: 700, y: 500 }],
    walls: [wall('w', 'a', 'b', [{ id: 'd', type: 'door', position: 0.5, width: 150 }])],
    freeformOpenings: [{ id: 'f', type: 'door', start: { x: 500, y: 800 }, end: { x: 650, y: 800 } }],
  });
  await tool(page, 'select');
  await page.mouse.click(...await at(page, 12, 10));
  await page.locator('#prop-door-kind').selectOption('double');
  expect((await openingsOf(page))[0]).toMatchObject({ double: true, width: 200, position: 0.5 });
  await page.mouse.click(...await at(page, 11.5, 16));
  await page.locator('#prop-door-kind').selectOption('double');
  expect((await state(page)).freeformOpenings[0]).toMatchObject({ double: true, start: { x: 450, y: 800 }, end: { x: 700, y: 800 } });
  await expect(page.locator('.freeform-opening line[stroke-width="3"]')).toHaveCount(2);
  expect(seen.errors).toEqual([]);
});

test('a door can slide, slide into the wall, fold, or be no door at all, each drawn its own way', async ({ page }) => {
  const seen = await openEditor(page);
  await room(page, 5, 5, 25, 25);
  await tool(page, 'door');
  await page.mouse.click(...await at(page, 15, 5));
  await tool(page, 'select');
  await page.mouse.click(...await at(page, 15, 5));
  await page.locator('#plan-3d-btn').click();
  await expect(live(page)).toBeVisible();
  const type = page.locator('#prop-door-kind'), reverse = page.locator('#door-reverse-swing-btn'), invert = page.locator('#door-invert-direction-btn');
  const door = async () => (await openingsOf(page))[0], shown = new Set([await livePicture(page)]);
  // name, feet wide, leaves drawn, can be turned end for end, can be turned to the other side
  for (const [kind, name, wide, leaves, ends, sides] of [
    ['sliding', 'Sliding door', 6, 2, false, false], ['pocket', 'Pocket door', 6, 1, true, false], ['bifold', 'Bifold door', 6, 4, false, true], ['open', 'Opening', 6, 0, false, false], ['swing', 'Door', 3, 1, true, true],
  ]) {
    await type.selectOption(kind);
    await expect(page.locator('#property-item-name')).toHaveText(name);
    await expect(page.locator('.door-element line')).toHaveCount(leaves);
    await expect(page.locator('.door-swing')).toHaveCount(kind === 'swing' ? 1 : 0);
    await expect(page.locator('.door-slot')).toHaveCount(kind === 'pocket' ? 1 : 0);
    await expect(reverse).toBeVisible({ visible: ends });
    await expect(invert).toBeVisible({ visible: sides });
    expect(await door()).toMatchObject({ width: wide * 50 });
    expect((await door()).kind).toBe(kind === 'swing' ? undefined : kind);
    shown.add(await livePicture(page));
    await shot(page, `door-${kind}`);
  }
  // A pocket door and an opening look the same in 3D: there's no door in either
  expect(shown.size).toBe(4);
  await undo(page);
  expect(await door()).toMatchObject({ kind: 'open', width: 300 });
  await expect(page.locator('.door-element line')).toHaveCount(0);
  expect(seen.errors).toEqual([]);
});

test('a door’s and a window’s height can be set, seen in 3D, undone and saved', async ({ page }) => {
  const seen = await openEditor(page);
  await room(page, 5, 5, 25, 25);
  await tool(page, 'window');
  await page.mouse.click(...await at(page, 15, 5));
  await tool(page, 'door');
  await page.mouse.click(...await at(page, 5, 15));
  await tool(page, 'select');
  await page.locator('#plan-3d-btn').click();
  await expect(live(page)).toBeVisible();
  const tall = page.locator('#prop-tall'), sill = page.locator('#prop-sill'), toast = page.locator('.toast');
  const set = async (field, text) => { await field.fill(text); await field.press('Enter'); };
  const [window, door] = ['window', 'door'].map((type) => async () => { const { height, sill } = (await openingsOf(page)).find((o) => o.type === type); return [height, sill].map((v) => (v === undefined ? null : +(v / 50).toFixed(3))); });
  await page.mouse.click(...await at(page, 15, 5));
  await expect(tall).toHaveValue('');
  await expect(tall).toHaveAttribute('placeholder', "4'");
  await expect(sill).toHaveAttribute('placeholder', "3'");
  let before = '';
  await expect.poll(async () => { const last = before; before = await livePicture(page); return before === last; }).toBe(true); // once it's still
  await set(sill, '0');
  await set(tall, '8');
  expect(await window()).toEqual([8, 0]);
  await expect(tall).toHaveValue("8'");
  await expect(sill).toHaveValue("0'");
  expect(await livePicture(page)).not.toBe(before);
  await shot(page, 'window-tall');
  // No higher than the ceiling
  await set(sill, "2'");
  await expect(toast).toContainText("The ceiling is 8' 6\" high and this is 8' tall, so it was set to 0' 6\".");
  expect(await window()).toEqual([8, 0.5]);
  await set(tall, 'lofty');
  await expect(toast).toContainText('Type a height like');
  await expect(tall).toHaveValue("8'");
  // Emptied, it's the usual again
  await set(tall, '');
  await set(sill, '');
  expect(await window()).toEqual([null, null]);
  await expect.poll(async () => (await livePicture(page)) === before).toBe(true);
  // A door has no height off the floor, and 80 is inches
  await page.mouse.click(...await at(page, 5, 15));
  await expect(sill).toBeHidden();
  await expect(tall).toHaveAttribute('placeholder', "6' 8\"");
  await set(tall, '96');
  expect(await door()).toEqual([8, null]);
  await page.locator('#prop-door-kind').selectOption('sliding');
  expect(await door()).toEqual([8, null]); // still that tall
  await undo(page);
  await undo(page);
  expect(await door()).toEqual([null, null]);
  // Furniture has its own height, and a wall none
  await page.mouse.click(...await at(page, 25, 20));
  await expect(tall).toBeHidden();
  expect(seen.errors).toEqual([]);
});

test('each floor has its own ceiling height, seen in 3D, undone, kept and followed by doors and windows', async ({ page }) => {
  const seen = await openEditor(page);
  await room(page, 5, 5, 25, 20);
  await tool(page, 'window');
  await page.mouse.click(...await at(page, 15, 5));
  await tool(page, 'select');
  await page.locator('#plan-3d-btn').click();
  await expect(live(page)).toBeVisible();
  const field = page.locator('#ceiling-height'), label = page.locator('#ceiling-height-label'), toast = page.locator('.toast');
  const set = async (text) => { await field.fill(text); await field.press('Enter'); };
  const kept = async () => { const plan = await state(page), feet = (c) => (c === undefined ? null : +(c / 50).toFixed(3)); return [feet(plan.ceiling), ...(plan.floors || []).filter((f) => f.plan).map((f) => feet(f.plan.ceiling))]; };
  await expect(field).toHaveValue('');
  await expect(field).toHaveAttribute('placeholder', "8' 6\"");
  await expect(label).toHaveText('Ceiling Height');
  const before = await livePicture(page);
  await set('12');
  expect(await kept()).toEqual([12]);
  await expect(field).toHaveValue("12'");
  expect(await livePicture(page)).not.toBe(before);
  await shot(page, 'ceiling-12');
  // A window can be as tall as the new ceiling allows
  await page.mouse.click(...await at(page, 15, 5));
  await page.locator('#prop-tall').fill('9');
  await page.locator('#prop-tall').press('Enter');
  await expect(page.locator('#prop-tall')).toHaveValue("9'");
  await expect(toast).toHaveCount(0);
  // Lowered again, it stops at the ceiling, and what was set isn't lost
  await set('96');
  expect(await kept()).toEqual([8]);
  await expect(toast).toContainText('1 door or window is too high for this ceiling, so it stops at it.');
  await expect(page.locator('#prop-tall')).toHaveValue("5'");
  await set('12');
  await expect(page.locator('#prop-tall')).toHaveValue("9'");
  // A new floor starts as high as the one it's next to, then has its own
  await addFloor(page);
  await expect(label).toHaveText('Ceiling Height, 2nd floor');
  expect(await kept()).toEqual([12, 12]);
  const twelve = await livePicture(page);
  await set('8');
  expect(await kept()).toEqual([12, 8]);
  expect(await livePicture(page)).not.toBe(twelve);
  await shot(page, 'ceilings-stacked');
  await goTo(page, '1st floor');
  await expect(field).toHaveValue("12'");
  await expect(label).toHaveText('Ceiling Height, 1st floor');
  await undo(page); // the 2nd floor's, so it's shown
  await expect(label).toHaveText('Ceiling Height, 2nd floor');
  await expect(field).toHaveValue("12'");
  // Not a height, or not a likely one
  await set('high');
  await expect(toast.last()).toContainText('Type a height like 9');
  await expect(field).toHaveValue("12'");
  await set('25');
  await expect(toast.last()).toContainText("A ceiling can be 6' to 20' high, so it was set to 20'.");
  expect(await kept()).toEqual([12, 20]);
  await set('');
  expect(await kept()).toEqual([12, null]);
  // In meters
  await page.locator('#unit-select').selectOption('m');
  await expect(field).toHaveAttribute('placeholder', /^2\.59 ?m$/);
  await set('270');
  await expect(field).toHaveValue('2.70m');
  // Kept with unsaved work
  page.on('dialog', (d) => d.accept()); // "Leave site?"
  const now = await kept();
  await page.waitForTimeout(500);
  await page.reload();
  await ready(page);
  await expect.poll(kept).toEqual(now);
  expect(seen.errors).toEqual([]);
});

test('on a phone, the ceiling height is in the options, finger-sized', async ({ browser }) => {
  const { context, page } = await phone(browser);
  await page.locator('#layout-options-toggle').tap();
  const field = page.locator('#ceiling-height');
  await field.scrollIntoViewIfNeeded();
  await field.fill('9');
  await field.press('Enter');
  await expect(field).toHaveValue("9'");
  const box = await field.boundingBox();
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect(box.x + box.width).toBeLessThanOrEqual(375);
  await shot(page, 'ceiling-phone');
  await context.close();
});

test('one height is copied to the rest of its sort on the floor, in one step', async ({ page }) => {
  const seen = await openEditor(page);
  const window = (id, position, more) => ({ id, type: 'window', position, width: 100, ...more }), door = (id, position, more) => ({ id, type: 'door', position, width: 150, ...more });
  await load(page, {
    corners: [[500, 500], [1500, 500], [1500, 1000], [500, 1000]].map(([x, y], i) => ({ id: `c${i}`, x, y })),
    walls: [
      { id: 'w0', startId: 'c0', endId: 'c1', openings: [window('a', 0.2), window('b', 0.5, { height: 100, sill: 200 }), window('c', 0.8, { sill: 0 })] },
      { id: 'w1', startId: 'c1', endId: 'c2', openings: [door('d', 0.5)] },
      { id: 'w2', startId: 'c2', endId: 'c3', openings: [door('e', 0.2), door('f', 0.5, { kind: 'sliding' }), door('g', 0.8, { kind: 'open' })] },
      { id: 'w3', startId: 'c3', endId: 'c0' },
    ],
    freeformOpenings: [{ id: 'h', type: 'window', start: { x: 700, y: 750 }, end: { x: 800, y: 750 } }],
  });
  await tool(page, 'select');
  const button = page.locator('#same-heights-btn'), tall = page.locator('#prop-tall'), sill = page.locator('#prop-sill');
  const heights = async () => { const plan = await state(page); return Object.fromEntries([...plan.walls.flatMap((w) => w.openings || []), ...plan.freeformOpenings].map((o) => [o.id, [o.height ?? null, o.sill ?? null]])); };
  const before = await heights();
  await page.mouse.click(...await at(page, 14, 10));
  await expect(button).toHaveText('Use heights for all windows');
  await tall.fill('5');
  await sill.fill('2');
  await button.click(); // straight from typing
  await expect(page.locator('.toast')).toContainText("3 other windows are now 5' tall and 2' off the floor.");
  const none = [null, null], set = [250, 100];
  expect(await heights()).toEqual({ ...before, a: set, b: set, c: set, h: set });
  await expect(button).toBeHidden(); // they're all alike
  await expect(tall).toHaveValue("5'");
  await shot(page, 'same-heights');
  await undo(page);
  expect(await heights()).toEqual({ ...before, a: set });
  // Doors of any kind, but not openings with no door
  await page.mouse.click(...await at(page, 30, 15));
  await expect(button).toBeHidden();
  await tall.fill('8');
  await tall.press('Enter');
  await expect(button).toHaveText('Use height for all doors');
  await button.click();
  await expect(page.locator('.toast')).toContainText("2 other doors are now 8' tall.");
  expect(await heights()).toMatchObject({ d: [400, null], e: [400, null], f: [400, null], g: none, a: set });
  // The usual height is copied as well
  await tall.fill('');
  await tall.press('Enter');
  await button.click();
  expect(await heights()).toMatchObject({ d: none, e: none, f: none });
  // The only one of its sort has none to copy to
  await page.mouse.click(...await at(page, 14, 20));
  await tall.fill('7');
  await tall.press('Enter');
  await expect(button).toBeHidden();
  expect(seen.errors).toEqual([]);
});

test('on a phone, a window’s heights are in the sheet, finger-sized', async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await openEditor(page);
  await page.setViewportSize({ width: 375, height: 740 });
  await page.reload();
  await ready(page);
  await load(page, { corners: [{ id: 'a', x: 500, y: 500 }, { id: 'b', x: 1500, y: 500 }], walls: [{ id: 'w', startId: 'a', endId: 'b', openings: [0.25, 0.75].map((position, i) => ({ id: `o${i}`, type: 'window', position, width: 200, ...(i ? {} : { height: 300 }) })) }] });
  await page.locator('#zoom-fit-btn').tap();
  await page.touchscreen.tap(...await at(page, 15, 10));
  if (!await page.locator('#same-heights-btn').isVisible()) await page.locator('#furniture-sheet-toggle').tap();
  await page.locator('#same-heights-btn').scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  await shot(page, 'same-heights-phone');
  for (const id of ['#prop-tall', '#prop-sill', '#same-heights-btn']) expect((await page.locator(id).boundingBox()).height, id).toBeGreaterThanOrEqual(44);
  await page.locator('#same-heights-btn').tap();
  expect((await openingsOf(page)).map((o) => o.height)).toEqual([300, 300]);
  await context.close();
});

test('the Door tool places the type picked for it, shown before the click, and keeps it', async ({ page }) => {
  const seen = await openEditor(page);
  await room(page, 5, 5, 25, 25);
  const bar = page.locator('#door-bar'), kind = page.locator('#door-bar-kind'), preview = page.locator('.opening-preview');
  await expect(bar).toBeHidden();
  await page.keyboard.press('d');
  await expect(bar).toBeVisible();
  await expect(kind).toHaveValue('swing');
  await kind.selectOption('bifold');
  await page.mouse.move(...await at(page, 10, 5));
  await expect(preview.locator('line')).toHaveCount(4);
  await shot(page, 'door-tool-bifold');
  await page.mouse.click(...await at(page, 10, 5));
  await page.mouse.click(...await at(page, 20, 5)); // and the next one too
  const doors = async () => (await openingsOf(page)).map((o) => [o.kind || (o.double ? 'double' : 'swing'), Math.round(o.width / 5) / 10]);
  expect(await doors()).toEqual([['bifold', 4], ['bifold', 4]]);
  // Shortcuts work again after a click on the plan
  await page.keyboard.press('v');
  await expect(bar).toBeHidden();
  await tool(page, 'window');
  await expect(bar).toBeHidden();
  await tool(page, 'door');
  await expect(kind).toHaveValue('bifold');
  // As wide as it's dragged, and free-standing
  await kind.selectOption('sliding');
  await pull(page, ...await at(page, 10, 25), (await at(page, 18, 25))[0] - (await at(page, 10, 25))[0], 0);
  const wide = (await doors()).find(([k]) => k === 'sliding')[1];
  expect(wide).toBeCloseTo(8, 0);
  await kind.selectOption('double');
  await page.mouse.click(...await at(page, 11, 14));
  await page.mouse.move(...await at(page, 16, 14));
  await expect(preview.locator('path')).toHaveCount(1);
  await page.mouse.click(...await at(page, 16, 14));
  const free = (await state(page)).freeformOpenings;
  expect(free).toHaveLength(1);
  expect(free[0].double).toBe(true);
  await kind.selectOption('swing');
  await page.mouse.click(...await at(page, 5, 15));
  expect(await doors()).toContainEqual(['swing', 3]);
  await undo(page);
  await undo(page);
  expect((await state(page)).freeformOpenings).toHaveLength(0);
  expect(await doors()).toHaveLength(3);
  expect(seen.errors).toEqual([]);
});

test('a door type too wide for its wall is said not to fit, and none is placed', async ({ page }) => {
  await openEditor(page);
  await load(page, { corners: [{ id: 'a', x: 500, y: 500 }, { id: 'b', x: 650, y: 500 }], walls: [{ id: 'w', startId: 'a', endId: 'b', openings: [] }] });
  await tool(page, 'door');
  await page.locator('#door-bar-kind').selectOption('sliding');
  await page.mouse.move(...await at(page, 11.5, 10));
  await expect(page.locator('#selection-info')).toHaveText('No room for a sliding door');
  await page.mouse.click(...await at(page, 11.5, 10));
  expect(await openingsOf(page)).toHaveLength(0);
  await expect(page.locator('.toast')).toHaveCount(0); // it's said under the plan
  await page.locator('#door-bar-kind').selectOption('open');
  await page.mouse.click(...await at(page, 11.5, 10));
  expect((await openingsOf(page)).map((o) => o.kind)).toEqual(['open']);
});

for (const [how, width, height] of [['upright', 375, 740], ['sideways', 844, 390]]) {
  test(`the door type fits a phone held ${how}, finger-sized and clear of the other controls`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await openEditor(page);
    await page.setViewportSize({ width, height }); // opening it makes it desktop-sized
    await page.reload(); // so it opens as it would on one
    await ready(page);
    await load(page, { corners: [{ id: 'a', x: 500, y: 500 }, { id: 'b', x: 1500, y: 500 }], walls: [{ id: 'w', startId: 'a', endId: 'b', openings: [] }] });
    await page.locator('#zoom-fit-btn').tap();
    await page.locator('.floor-tool[data-tool="door"]').tap();
    const kind = page.locator('#door-bar-kind');
    await kind.selectOption('pocket');
    expect(await page.evaluate(() => innerWidth)).toBe(width);
    const bar = await page.locator('#door-bar').boundingBox(), canvas = await page.locator('#layout-canvas-wrapper').boundingBox();
    expect(bar.x).toBeGreaterThanOrEqual(canvas.x);
    expect(bar.x + bar.width).toBeLessThanOrEqual(canvas.x + canvas.width);
    expect((await kind.boundingBox()).height).toBeGreaterThanOrEqual(44);
    for (const other of ['#layout-toolbar-toggle', '#furniture-panel-toggle', '#floors-btn']) {
      const b = await page.locator(other).boundingBox();
      if (b) expect(b.x + b.width <= bar.x || b.x >= bar.x + bar.width || b.y + b.height <= bar.y || b.y >= bar.y + bar.height, other).toBe(true);
    }
    await page.touchscreen.tap(...await at(page, 20, 10));
    expect((await openingsOf(page)).map((o) => o.kind)).toEqual(['pocket']);
    await shot(page, `door-tool-phone-${how}`);
    // On the door that's there already
    await page.touchscreen.tap(...await at(page, 20, 10));
    await expect(page.locator('.toast')).toHaveText(/^No room for a pocket door here\./);
    expect(await openingsOf(page)).toHaveLength(1);
    await shot(page, `door-no-room-${how}`);
    await context.close();
  });
}

test('a pocket is only as deep as its wall, and slides the other way with a click or F', async ({ page }) => {
  const seen = await openEditor(page);
  await load(page, {
    corners: [{ id: 'a', x: 500, y: 500 }, { id: 'b', x: 1000, y: 500 }],
    walls: [{ id: 'w', startId: 'a', endId: 'b', openings: [{ id: 'd', type: 'door', kind: 'pocket', position: 0.25, width: 150 }, { id: 'n', type: 'window', position: 0.7, width: 100 }] }],
  });
  await tool(page, 'select');
  await page.mouse.click(...await at(page, 12.5, 10));
  const slot = async () => { const b = await page.locator('.door-slot').boundingBox(), [one] = await at(page, 11, 10), [none] = await at(page, 10, 10); return [b.x, b.x + b.width].map((x) => +(10 + (x - none) / (one - none)).toFixed(1)); };
  const [from, to] = await slot();
  expect(from).toBeCloseTo(10, 0);
  expect(to).toBeCloseTo(11, 0);
  await page.locator('#door-reverse-swing-btn').click();
  expect((await slot()).map(Math.round)).toEqual([14, 16]); // up to the window
  await page.keyboard.press('f');
  expect((await slot())[1]).toBeCloseTo(11, 0);
  await page.keyboard.press('i'); // nothing to turn
  expect((await openingsOf(page))[0].swingInvert).toBeFalsy();
  expect(seen.errors).toEqual([]);
});

test('keys pressed while choosing a type don’t reach the plan', async ({ page }) => {
  await openEditor(page);
  await room(page, 5, 5, 25, 25);
  await tool(page, 'door');
  await page.mouse.click(...await at(page, 15, 5));
  await tool(page, 'select');
  await page.mouse.click(...await at(page, 15, 5));
  await page.locator('#prop-door-kind').focus();
  await page.keyboard.press('w');
  await expect(page.locator('.floor-tool[data-tool="wall"]')).not.toHaveClass(/active/);
  await expect(page.locator('#prop-door-kind')).toBeVisible();
});

test('every kind of door is in the exports', async ({ page }) => {
  await openEditor(page);
  const kinds = [{}, { double: true }, { kind: 'sliding' }, { kind: 'pocket' }, { kind: 'bifold' }, { kind: 'open' }];
  await load(page, {
    corners: [{ id: 'a', x: 500, y: 500 }, { id: 'b', x: 3500, y: 500 }],
    walls: [{ id: 'w', startId: 'a', endId: 'b', openings: kinds.map((k, i) => ({ id: `d${i}`, type: 'door', position: (i + 0.5) / 6, width: 250, ...k })) }],
    freeformOpenings: kinds.map((k, i) => ({ id: `f${i}`, type: 'door', start: { x: 600 + i * 500, y: 1100 }, end: { x: 850 + i * 500, y: 1100 }, ...k })),
  });
  await expect(page.locator('.door-element')).toHaveCount(12);
  await page.locator('#zoom-fit-btn').click();
  await shot(page, 'door-kinds');
  const save = async (as) => { const download = page.waitForEvent('download'); await page.locator(`#export-${as}-btn`).evaluate((el) => el.click()); return readFile(await (await download).path()); };
  const svg = (await save('svg')).toString(), slots = svg.match(/<rect[^>]*door-slot[^>]*>/g);
  expect(svg.match(/door-frame/g)).toHaveLength(6);
  expect(slots).toHaveLength(1); // one standing free has no wall to slide into
  expect(slots[0]).toContain('fill="white"');
  const [open] = svg.match(/<rect[^>]*door-frame[^>]*stroke-dasharray[^>]*>/g);
  expect(open).toMatch(/stroke="#/); // or it's a hole in the wall
  const png = await save('png');
  if (process.env.SHOTS) await writeFile(`${process.env.SHOTS}/door-kinds-export.png`, png);
});

test('walls start at 4.5 inches, thickness can go below 4, and both it and the unit are saved with the plan', async ({ page }) => {
  const layouts = { old: { name: 'Old', state: square() } };
  const seen = await openEditor(page, { layouts });
  const width = () => page.locator('.wall-line').first().getAttribute('stroke-width').then(Number);
  const slider = page.locator('#wall-thickness'), shown = page.locator('#wall-thickness-value');
  await room(page, 5, 5, 25, 20);
  expect(await width()).toBeCloseTo(18.75);
  await expect(shown).toHaveText('4.5"');
  await slider.fill('3.5');
  expect(await width()).toBeCloseTo(3.5 / 12 * 50);
  await undo(page);
  expect(await width()).toBeCloseTo(18.75);
  await expect(slider).toHaveValue('4.5');
  await redo(page);
  await page.locator('#unit-select').selectOption('m', { force: true });
  await expect(shown).toHaveText('9 cm');
  await save(page);
  expect(seen.saves[0].state).toMatchObject({ unit: 'm' });

  // A plan from before this was saved: usual walls. Then ours again, as it was left.
  await load(page, layouts.old.state);
  await expect(slider).toHaveValue('4.5');
  await page.locator('#unit-select').selectOption('ft', { force: true });
  await load(page, layouts.new.state);
  await expect(page.locator('#unit-select')).toHaveValue('m');
  await expect(slider).toHaveValue('3.5');
  await expect(page.locator('.ruler-corner')).toHaveText('m');
  expect(await width()).toBeCloseTo(3.5 / 12 * 50);
  expect(seen.errors).toEqual([]);
});

test('Fit brings the whole plan into view, wherever it is', async ({ page }) => {
  await openEditor(page);
  // Far from the start, with a curve and a free-standing door past the corners.
  const far = square([{}, { control: { x: 6200, y: 5250 } }], { freeformOpenings: [{ id: 'd', type: 'door', start: { x: 5000, y: 6500 }, end: { x: 5150, y: 6500 } }] });
  far.corners.forEach((c) => { c.x += 4500; c.y += 4500; });
  await load(page, far);
  await page.locator('#zoom-fit-btn').click();
  const box = await page.locator('#layout-canvas-wrapper').boundingBox();
  const points = [[100, 100], [117, 105], [100, 130], [103, 130]];
  for (const [x, y] of points) {
    const [sx, sy] = await at(page, x, y);
    expect(sx > box.x && sx < box.x + box.width && sy > box.y && sy < box.y + box.height, `${x}, ${y} ft in view`).toBe(true);
  }
  const height = (await at(page, 100, 130))[1] - (await at(page, 100, 100))[1];
  expect(height, 'and fills it').toBeGreaterThan(box.height * 0.6);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/fit.png` });
});

test('snapping reaches the same distance on screen at any zoom', async ({ page }) => {
  await openEditor(page);
  for (const percent of [30, 150]) {
    await load(page, square());
    await zoomTo(page, percent);
    const [cx, cy] = await at(page, 10, 10);
    for (const [off, snaps] of [[7, true], [25, false]]) {
      await load(page, square());
      await tool(page, 'wall');
      await page.mouse.move(cx - off, cy - off * 0.1);
      await page.mouse.click(cx - off, cy - off * 0.1);
      await page.mouse.move(cx - 120, cy - 90, { steps: 4 });
      await page.mouse.click(cx - 120, cy - 90);
      await page.keyboard.press('Escape');
      const s = await state(page);
      expect(s.walls, `${off}px away at ${percent}%`).toHaveLength(5);
      const added = s.walls.find((w) => !/^w\d$/.test(w.id));
      expect([added.startId, added.endId].includes('c0'), `${off}px away at ${percent}%`).toBe(snaps);
    }
  }
});

test('room names and areas are readable at any zoom, and stay inside a small room', async ({ page }) => {
  await openEditor(page);
  const s = square();
  await load(page, s);
  await tool(page, 'select');
  const size = () => page.locator('.room-area-label').evaluate((el) => parseFloat(getComputedStyle(el).fontSize) * el.getScreenCTM().a);
  expect(await size()).toBeGreaterThan(11);
  await zoomTo(page, 150);
  expect(await size()).toBeCloseTo(12, 0);
  await zoomTo(page, 12);
  const text = await page.locator('.room-area-label').boundingBox();
  const [[x1], [x2]] = [await at(page, 10, 10), await at(page, 20, 20)];
  expect(text.x >= x1 && text.x + text.width <= x2, 'inside the room when it is tiny').toBe(true);
});

test('saving again just saves; renaming renames; only another plan\'s name asks first', async ({ page }) => {
  const layouts = { cabin: { name: 'Cabin', state: square() } };
  const seen = await openEditor(page, { layouts });
  const name = page.locator('#layout-name-display');
  const asks = page.getByText('already exists. Overwrite it?');
  await room(page, 5, 5, 25, 20);
  await name.fill('House');
  await save(page);
  await save(page);
  await name.fill('Our house');
  await save(page);
  expect(seen.saves.map((s) => [s.method, s.id, s.name])).toEqual([['POST', 'new', 'House'], ['PUT', 'new', 'House'], ['PUT', 'new', 'Our house']]);
  expect(Object.keys(layouts)).toEqual(['cabin', 'new']);

  // Someone else's name: ask, and leave it alone on Cancel.
  await name.fill('Cabin');
  await page.locator('#layout-save-btn').click();
  await expect(asks).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).last().click();
  await expect(asks).toBeHidden();
  expect(seen.saves).toHaveLength(3);
  expect(layouts.cabin.state.walls).toHaveLength(4);
  await name.fill('Our house');

  // Cleared, it's a new plan, so it asks; undo the Clear and it's the saved one again.
  await page.locator('#layout-clear-btn').click();
  await page.getByRole('button', { name: 'Clear', exact: true }).last().click();
  await expect.poll(async () => (await state(page)).walls.length).toBe(0);
  await page.locator('#layout-save-btn').click();
  await expect(asks).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).last().click();
  await expect(asks).toBeHidden();
  await undo(page);
  await save(page);
  expect(seen.saves.at(-1)).toMatchObject({ method: 'PUT', id: 'new' });

  // Unsaved work back from a refresh still belongs to its plan.
  await room(page, 30, 5, 40, 15);
  await page.waitForTimeout(500);
  page.on('dialog', (d) => d.accept());
  await page.reload();
  await ready(page);
  await expect(page.locator('.toast')).toContainText('Your unsaved changes are back.');
  await page.locator('#layout-save-btn').click();
  await expect(page.locator('.toast').filter({ hasText: 'Layout saved.' })).toBeVisible();
  expect(seen.saves.at(-1)).toMatchObject({ method: 'PUT', id: 'new' });

  // Deleted elsewhere since: saved as a new one, not lost.
  delete layouts.new;
  await page.locator('#layout-save-btn').click();
  await expect.poll(() => seen.saves.at(-1).method).toBe('POST');
  expect(seen.errors).toEqual([]);
});

test('angled furniture turns the same way in the 3D view as on the plan', async ({ page }) => {
  await openEditor(page);
  // Seen from the south, a sofa turned clockwise has its right end nearest: it shows lower on that side.
  const shares = await page.evaluate(async () => {
    const { renderGuide } = await import('/src/room3d/scene.js');
    const points = [[0, 0], [20, 0], [20, 20], [0, 20]].map(([x, y]) => ({ x, y }));
    const room = { id: 'r', key: 'r', name: '', points };
    const walls = points.map((a, i) => ({ a, b: points[(i + 1) % 4], thickness: 0.375, openings: [] }));
    const view = { pos: { x: 10, y: 19 }, look: { x: 10, y: 1 }, fov: 84, label: 'From the south' };
    const pixels = async (rotation) => {
      const furniture = rotation === null ? [] : [{ typeId: 'sofa', cx: 10, cy: 9, w: 8, h: 1.5, rotation }];
      const img = new Image();
      img.src = renderGuide({ rooms: [room], walls, furniture, unit: 'ft' }, room, view);
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width; c.height = img.height;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0);
      return ctx.getImageData(0, 0, c.width, c.height);
    };
    const empty = await pixels(null);
    /** How low the furniture reaches in each half of the picture, 0 to 1. */
    const lowest = async (rotation) => {
      const { data, width, height } = await pixels(rotation);
      const low = [0, 0];
      for (let i = 0; i < data.length; i += 4) {
        if (Math.abs(data[i] - empty.data[i]) + Math.abs(data[i + 1] - empty.data[i + 1]) + Math.abs(data[i + 2] - empty.data[i + 2]) < 40) continue;
        const x = (i / 4) % width, y = Math.floor(i / 4 / width);
        low[x < width / 2 ? 0 : 1] = Math.max(low[x < width / 2 ? 0 : 1], y / height);
      }
      return low;
    };
    return { straight: await lowest(0), clockwise: await lowest(35), counter: await lowest(-35) };
  });
  expect(Math.abs(shares.straight[0] - shares.straight[1])).toBeLessThan(0.02);
  expect(shares.clockwise[1]).toBeGreaterThan(shares.clockwise[0] + 0.05);
  expect(shares.counter[0]).toBeGreaterThan(shares.counter[1] + 0.05);
});

test('feng shui gives the same advice for a free-standing door as for one in the wall', async ({ page }) => {
  const seen = await openEditor(page);
  // A chair right inside a door in the bottom wall, and a bed whose advice goes by where the door and window are.
  const furniture = [
    { id: 'chair', typeId: 'armchair', name: 'Armchair', x: 700, y: 820, width: 120, height: 120, rotation: 0 },
    { id: 'bed', typeId: 'queen-bed', name: 'Queen Bed', x: 520, y: 520, width: 250, height: 300, rotation: 0 },
  ];
  const inWall = (type, position) => ({ id: type, type, position, width: 150 });
  const loose = (type, x1, y1, x2, y2) => ({ id: type, type, start: { x: x1, y: y1 }, end: { x: x2, y: y2 } });
  // The panel shows one suggestion per item; the console has every rule it broke, and the score.
  const judged = async (walls, freeformOpenings = []) => {
    await load(page, square(walls, { furniture, freeformOpenings }));
    const logged = page.waitForEvent('console', (m) => m.text().startsWith('[Feng Shui]'));
    await page.locator('#feng-shui-btn').click();
    const { score, issueBreakdown } = await (await logged).args()[1].jsonValue();
    await page.locator('#feng-shui-close-btn').click();
    return { score, issueBreakdown };
  };
  const inTheWall = await judged([{}, {}, { openings: [inWall('door', 0.5)] }, { openings: [inWall('window', 0.5)] }]);
  expect(inTheWall.issueBreakdown.find((i) => i.item === 'Armchair').rules).toEqual(expect.arrayContaining(['Door clearance', 'Pathway blocked']));
  // Drawn either way, a door opens into the room.
  for (const door of [loose('door', 675, 1000, 825, 1000), loose('door', 825, 1000, 675, 1000)]) {
    expect(await judged([], [door, loose('window', 500, 675, 500, 825)])).toEqual(inTheWall);
  }
  expect(await judged([])).not.toEqual(inTheWall);
  expect(seen.errors).toEqual([]);
});

/** Open the render window on a drawn, unsaved room, with a render made. `imageUrl`: where the render is; the 3D guide itself if not given. */
async function renderRoom(page, imageUrl) {
  await page.route(/\/openai\/image-edit/, (route) => route.fulfill({ json: { imageUrls: [imageUrl || route.request().postDataJSON().imageBase64], savedDesignId: null } }));
  await room(page, 5, 5, 25, 20);
  await page.locator('#generate-3d-room-btn').evaluate((el) => el.click());
  await expect(page.locator('[data-action="redesign"]')).toBeDisabled(); // only the 3D guide so far
  await page.locator('[data-action="render"]').click();
  await expect(page.locator('[data-action="redesign"]')).toBeEnabled();
}

test('a render opens in the redesign flow with every style, and Back returns to the plan as it was', async ({ page }) => {
  const seen = await openEditor(page);
  await renderRoom(page);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/render.png` });
  const shown = await page.locator('.rr-image').evaluate((img) => [img.naturalWidth, img.naturalHeight]);
  await page.locator('[data-action="redesign"]').click();
  await expect(page.locator('#wizard-container')).toBeVisible();
  await expect(page.locator('.rr-modal')).toHaveCount(0);
  await expect(page.locator('#layout-editor-screen')).toBeHidden();
  await expect(page).toHaveURL(/\/design$/);
  await expect(page.locator('#workspace-redesign-btn')).toHaveAttribute('aria-current', 'page');
  const preview = page.locator('#room-preview');
  await expect(preview).toHaveAttribute('src', /^data:image\//);
  expect(await preview.evaluate(async (img) => { await img.decode(); return [img.naturalWidth, img.naturalHeight]; })).toEqual(shown);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/redesign.png` });
  const more = page.locator('#style-more-btn');
  await more.evaluate((el) => el.click());
  await expect(page.locator('input[name="design-style"]')).toHaveCount(34);

  await page.goBack();
  await expect(page.locator('#layout-editor-screen')).toBeVisible();
  await expect(page).toHaveURL(/\/plan$/);
  expect((await state(page)).walls).toHaveLength(4);
  await undo(page); // its history too
  expect((await state(page)).walls).toHaveLength(0);
  expect(seen.errors).toEqual([]);
});

test('a render that does not open says so and can be tried again; closing the window stops it', async ({ page }) => {
  const seen = await openEditor(page);
  let answer = 'fail', release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route('**/render-made.png', async (route) => {
    if (answer === 'fail') return route.fulfill({ status: 500 });
    await held;
    await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"/>' }).catch(() => {});
  });
  await renderRoom(page, 'http://localhost:5199/render-made.png');
  const button = page.locator('[data-action="redesign"]');
  await button.click();
  await expect(page.locator('.rr-stage-error')).toContainText('That render didn’t open.');
  await expect(button).toBeEnabled();
  await expect(page).toHaveURL(/\/plan$/);

  answer = 'hold';
  await button.click();
  await expect(button).toHaveText('Opening…');
  await page.keyboard.press('Escape');
  release();
  await page.waitForTimeout(500);
  await expect(page.locator('#layout-editor-screen')).toBeVisible();
  await expect(page).toHaveURL(/\/plan$/);
  expect(seen.errors).toEqual([]);
});

test('the render window has room for all three buttons on a phone', async ({ page }) => {
  await openEditor(page);
  await renderRoom(page);
  await page.setViewportSize({ width: 360, height: 740 });
  const boxes = await page.locator('.rr-actions .rr-btn').evaluateAll((els) => els.map((el) => { const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, height: b.height, clipped: el.scrollWidth > el.clientWidth }; }));
  expect(boxes).toHaveLength(3);
  expect(boxes[0].left).toBeGreaterThanOrEqual(0);
  expect(boxes[2].right).toBeLessThanOrEqual(360);
  for (const b of boxes) { expect(b.clipped).toBe(false); expect(b.height).toBeLessThan(56); }
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/render-phone.png` });
});

test('a render waits while a design is still being made, so the design cannot land on it', async ({ page }) => {
  const seen = await openEditor(page);
  await renderRoom(page);
  await page.locator('[data-action="redesign"]').click();
  await expect(page.locator('#wizard-container')).toBeVisible();
  await page.route(/\/(replicate|openai)\//, () => {}); // never answers
  await page.locator('#generate-btn').click();
  await expect(page.locator('#results-section')).toBeVisible();
  await page.locator('#layout-editor-btn').click();
  await expect(page.locator('#layout-editor-screen')).toBeVisible();
  await page.locator('#generate-3d-room-btn').evaluate((el) => el.click());
  await page.locator('[data-action="redesign"]').click(); // the render made before is still there
  await expect(page.locator('.rr-stage-error')).toContainText('A design is still being made');
  await expect(page.locator('#layout-editor-screen')).toBeVisible();
  expect(seen.errors).toEqual([]);
});

/** A furnished two-room home with doors and windows. */
const HOME = {
  corners: [[0, 0], [900, 0], [1500, 0], [1500, 700], [900, 700], [0, 700]].map(([x, y], i) => ({ id: `c${i}`, x: x + 500, y: y + 500, wallIds: [] })),
  walls: [
    [0, 1, [{ id: 'win1', type: 'window', position: 0.5, width: 300 }]], [1, 2, [{ id: 'win2', type: 'window', position: 0.5, width: 200 }]], [2, 3], [3, 4], [4, 5, [{ id: 'd1', type: 'door', position: 0.3, width: 150 }]],
    [5, 0, [{ id: 'win3', type: 'window', position: 0.5, width: 250 }]], [1, 4, [{ id: 'd2', type: 'door', position: 0.75, width: 150 }]],
  ].map(([a, b, openings = []], i) => ({ id: `w${i}`, startId: `c${a}`, endId: `c${b}`, openings })),
  furniture: [
    ['sofa', 700, 1000, 350, 150, 180], ['coffee-table', 780, 860, 200, 100, 0], ['tv-stand', 750, 520, 250, 75, 0], ['armchair', 540, 820, 150, 150, 270], ['floor-plant', 520, 520, 75, 75, 0], ['bookshelf', 1190, 520, 200, 50, 0],
    ['queen-bed', 1570, 515, 250, 325, 0], ['nightstand', 1450, 520, 100, 100, 0], ['wardrobe', 1750, 1090, 200, 100, 180],
  ].map(([typeId, x, y, width, height, rotation], i) => ({ id: `f${i}`, typeId, name: typeId, x, y, width, height, rotation })),
  labels: [],
};
const live = (page) => page.locator('#plan-3d-stage canvas');
/** The 3D view's picture, once it has settled. */
async function livePicture(page) {
  await page.waitForTimeout(250);
  return (await live(page).screenshot()).toString('base64');
}

test('the 3D view opens beside the plan and follows every change: drawing, dragging, undo', async ({ page }) => {
  const seen = await openEditor(page);
  await page.locator('#plan-3d-btn').click();
  await expect(page.locator('#plan-3d-note')).toHaveText('Draw a room and it appears here.');
  const plan = await page.locator('.layout-canvas-container').boundingBox(), panel = await page.locator('#plan-3d').boundingBox();
  expect(panel.x).toBeGreaterThanOrEqual(plan.x + plan.width - 1);
  expect(Math.abs(panel.width - plan.width)).toBeLessThan(4);
  const empty = await livePicture(page);
  await room(page, 3, 3, 13, 13);
  await expect(page.locator('#plan-3d-note')).toBeHidden();
  const drawn = await livePicture(page);
  expect(drawn).not.toBe(empty);

  // While a wall is being dragged, before it's let go.
  await tool(page, 'select');
  await page.mouse.move(...await at(page, 13, 8));
  await page.mouse.down();
  await page.mouse.move(...await at(page, 16, 8), { steps: 6 });
  expect(await livePicture(page)).not.toBe(drawn);
  await page.mouse.up();
  await undo(page);
  expect(await livePicture(page)).toBe(drawn);
  await page.locator('#plan-3d-close').click();
  await expect(page.locator('#plan-3d')).toBeHidden();
  await expect(live(page)).toHaveCount(0);
  await expect(page.locator('#plan-3d-btn')).toBeFocused();
  expect(seen.errors).toEqual([]);
});

test('the 3D view turns by mouse and keyboard without touching the plan, and Reset puts it back', async ({ page }) => {
  const seen = await openEditor(page);
  await load(page, HOME);
  await page.locator('#plan-3d-btn').click();
  await expect(live(page)).toBeVisible();
  const start = await livePicture(page);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/live.png` });
  const before = JSON.stringify(await state(page));
  const box = await live(page).boundingBox();
  await page.mouse.move(box.x + 200, box.y + 300);
  await page.mouse.down();
  await page.mouse.move(box.x + 330, box.y + 260, { steps: 6 });
  await page.mouse.up();
  const turned = await livePicture(page);
  expect(turned).not.toBe(start);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/live-turned.png` });
  await page.locator('#plan-3d-reset').click();
  expect(await livePicture(page)).toBe(start);
  await live(page).focus();
  for (const key of ['ArrowLeft', 'ArrowUp', '+']) await page.keyboard.press(key);
  expect(await livePicture(page)).not.toBe(start);
  expect(JSON.stringify(await state(page))).toBe(before);
  expect(seen.errors).toEqual([]);
});

/** Where someone walking is on the plan, in feet, and which way they look, in degrees. */
const walker = (page) => page.locator('.walk-marker').evaluate((el) => { const [x, y, turn] = el.getAttribute('transform').match(/-?[\d.]+(?:e-?\d+)?/g).map(Number); return { x: x / 50, y: y / 50, turn }; });

const apart = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
/** A place on the marker on the screen: its middle, or where its ring is. */
const onMarker = async (page, ring = false) => { const b = await page.locator(ring ? '.walk-marker-look' : '.walk-marker circle:not(.walk-marker-look)').boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };

test('someone can stand in a room picked on the plan, be dragged and turned, and seen from', async ({ page }) => {
  const seen = await openEditor(page);
  await load(page, HOME);
  const saved = JSON.stringify(await state(page));
  const here = page.locator('#stand-here'), see = page.locator('#stand-see'), marker = page.locator('.walk-marker');
  await expect(see).toBeHidden();
  await click(page, 32, 21); // the bedroom's floor
  await here.click();
  await expect(marker).toHaveCount(1);
  await expect(here).toBeHidden(); // they're in it
  await expect(see).toBeFocused();
  await expect(page.locator('#stand-hint')).toBeVisible();
  await expect(page.locator('#plan-3d')).toBeHidden();
  const start = await walker(page);
  expect(start.x > 28 && start.x < 40 && start.y > 10 && start.y < 24, JSON.stringify(start)).toBe(true);
  await shot(page, 'stand-here');

  // As big at any zoom
  const size = async () => (await page.locator('.walk-marker circle').first().boundingBox()).width, wide = await size();
  await makeSpace(page, 3);
  expect(Math.abs(await size() - wide)).toBeLessThan(0.5);
  await page.locator('#zoom-fit-btn').click();

  // The ring turns them where they are, the dot moves them as they look, and never into a wall or furniture
  await page.mouse.move(...await onMarker(page, true));
  await page.mouse.down();
  await page.mouse.move(...await at(page, start.x, start.y + 5), { steps: 5 });
  await page.mouse.up();
  const turned = await walker(page);
  expect(Math.abs(turned.turn - 90)).toBeLessThan(3); // a mouse moves in whole pixels
  expect(apart(turned, start)).toBeLessThan(0.01);
  await expect(page.locator('#stand-hint')).toBeHidden();
  await pull(page, ...await onMarker(page), ...(([x, y], [x0, y0]) => [x - x0, y - y0])(await at(page, 33, 20), await onMarker(page)));
  const moved = await walker(page);
  expect(apart(moved, { x: 33, y: 20 })).toBeLessThan(0.3);
  expect(moved.turn).toBeCloseTo(turned.turn, 3);
  await pull(page, ...await onMarker(page), ...(([x, y], [x0, y0]) => [x - x0, y - y0])(await at(page, 39.9, 20), await onMarker(page)));
  const edge = await walker(page);
  expect(edge.x > 38 && edge.x < 39.7, `${edge.x}`).toBe(true);
  // Nothing about it is part of the plan
  expect(JSON.stringify(await state(page))).toBe(saved);

  // Another room picked: the button is back
  await click(page, 12, 22);
  await expect(here).toBeVisible();

  // The view from there, the 3D view opening for it
  await see.click();
  await expect(page.locator('#plan-3d-walk-btn')).toHaveText('View from above');
  await expect(see).toBeHidden();
  await expect(live(page)).toBeFocused();
  let now = await walker(page);
  expect(apart(now, edge)).toBeLessThan(0.01);
  expect(now.turn).toBeCloseTo(edge.turn, 3);
  await shot(page, 'stand-see');
  // Dragged now, the view goes along
  await page.waitForTimeout(300);
  const before = await livePicture(page);
  await pull(page, ...await onMarker(page), -60, 0);
  now = await walker(page);
  expect(now.x).toBeLessThan(edge.x - 0.5);
  expect(await livePicture(page)).not.toBe(before);
  // And into the room picked on the plan
  await here.click();
  expect((await walker(page)).x).toBeLessThan(28);
  await expect(page.locator('#plan-3d-room option:checked')).toHaveText('Living room');
  await page.locator('#plan-3d-close').click();
  await expect(marker).toHaveCount(1);
  await expect(see).toBeVisible();
  expect(seen.errors).toEqual([]);
});

test('someone standing on the plan stays on their floor, steps out of the way, and is gone with the plan', async ({ page }) => {
  const seen = await openEditor(page), marker = page.locator('.walk-marker'), see = page.locator('#stand-see');
  await load(page, HOUSE);
  await click(page, 32, 21);
  await page.locator('#stand-here').click();
  await expect(marker).toHaveCount(1);
  const was = await walker(page);
  // Its place is off the screen: the plan moves to show it
  await click(page, 12, 22);
  await page.mouse.wheel(3000, 0);
  await page.locator('#stand-here').click();
  const area = await page.locator('#layout-canvas-wrapper').boundingBox(), [mx] = await onMarker(page);
  expect(mx > area.x && mx < area.x + area.width, `${mx}`).toBe(true);
  await page.locator('#zoom-fit-btn').click();
  await click(page, 32, 21);
  await page.locator('#stand-here').click();
  expect(apart(await walker(page), was)).toBeLessThan(0.01);
  await goTo(page, '2nd floor');
  await expect(marker).toHaveCount(0);
  await expect(see).toBeHidden();
  await goTo(page, '1st floor');
  await expect(marker).toHaveCount(1);
  expect(apart(await walker(page), was)).toBeLessThan(0.01);
  // Another plan, with a room in the same place
  await load(page, HOME);
  await expect(marker).toHaveCount(0);

  // A room there's no space in
  await load(page, { ...HOME, furniture: [{ id: 'f', typeId: 'wardrobe', name: 'Wardrobe', x: 1410, y: 510, width: 580, height: 320, rotation: 0 }, { id: 'g', typeId: 'wardrobe', name: 'Wardrobe', x: 1410, y: 850, width: 580, height: 340, rotation: 0 }] });
  for (let i = 0; i < 4; i++) await page.locator('#zoom-in-btn').click();
  await click(page, 34, 16.8);
  await page.locator('#stand-here').click();
  await expect(page.getByText('There’s no space to stand in that room.')).toBeVisible();
  await expect(marker).toHaveCount(0);
  expect(seen.errors).toEqual([]);
});

test('on a phone the dot is put down, dragged by finger, and seen from', async ({ browser }) => {
  const { context, page, seen } = await phone(browser);
  await load(page, HOME);
  await page.touchscreen.tap(...await at(page, 32, 21));
  await page.locator('#furniture-sheet-toggle').tap();
  const here = page.locator('#stand-here');
  await expect(here).toBeVisible();
  await page.waitForTimeout(400);
  await shot(page, 'stand-phone-panel');
  expect((await here.boundingBox()).height).toBeGreaterThanOrEqual(44);
  await here.tap();
  await expect(page.locator('.walk-marker')).toHaveCount(1);
  await expect(page.locator('#furniture-panel')).not.toHaveClass(/is-sheet-open/); // the dot is in sight
  await page.waitForTimeout(400);
  await shot(page, 'stand-phone');
  const [x, y] = await onMarker(page), was = await walker(page);
  await fingers(page, 'touchstart', [[x + 6, y + 6]]);
  await fingers(page, 'touchmove', [[x + 26, y + 16]]);
  await fingers(page, 'touchmove', [[x + 46, y + 26]]);
  await fingers(page, 'touchend', [[x + 46, y + 26]]);
  expect(apart(await walker(page), was)).toBeGreaterThan(1);
  const see = page.locator('#stand-see'), b = await see.boundingBox();
  expect(b.height).toBeGreaterThanOrEqual(44);
  expect(b.x >= 0 && b.x + b.width <= 375).toBe(true);
  await see.tap();
  await expect(page.locator('#plan-3d-walk-btn')).toHaveText('View from above');
  await shot(page, 'stand-phone-see');
  expect(seen.errors).toEqual([]);
  await context.close();
});

test('the 3D view can be walked through at eye level: keys, looking, tapping the floor, and back out', async ({ page }) => {
  const seen = await openEditor(page);
  await page.locator('#plan-3d-btn').click();
  await expect(live(page)).toBeVisible();
  const button = page.locator('#plan-3d-walk-btn'), rooms = page.locator('#plan-3d-room');
  await expect(button).toBeHidden(); // nowhere to stand yet
  await load(page, HOME);
  const above = await livePicture(page), saved = JSON.stringify(await state(page));
  await button.click();
  await expect(button).toHaveText('View from above');
  await expect(rooms.locator('option')).toHaveText(['Living room', 'Bedroom'], { useInnerText: false });
  await expect(rooms.locator('option:checked')).toHaveText('Living room'); // the biggest
  expect(await livePicture(page)).not.toBe(above);
  await shot(page, 'walk');
  const start = await walker(page);
  expect(start.x > 10 && start.x < 28 && start.y > 10 && start.y < 24).toBe(true);

  // Keys work at once, and go no farther than the walls
  await page.keyboard.press('ArrowRight');
  expect((await walker(page)).turn).toBeGreaterThan(start.turn);
  await page.keyboard.down('ArrowUp');
  await page.waitForTimeout(500);
  await page.keyboard.up('ArrowUp');
  await page.waitForTimeout(60);
  const walked = await walker(page);
  expect(Math.hypot(walked.x - start.x, walked.y - start.y)).toBeGreaterThan(1);
  await page.waitForTimeout(200);
  expect(await walker(page)).toEqual(walked); // it stops with the key

  // Dragging looks around without walking
  const box = await live(page).boundingBox(), middle = [box.x + box.width / 2, box.y + box.height / 2];
  await pull(page, ...middle, 120, 0);
  const looked = await walker(page);
  expect(looked.turn).toBeLessThan(walked.turn - 5);
  expect([looked.x, looked.y]).toEqual([walked.x, walked.y]);

  // Another room, then the floor in it
  await rooms.selectOption({ label: 'Bedroom' });
  const inBedroom = await walker(page);
  expect(inBedroom.x).toBeGreaterThan(28);
  await shot(page, 'walk-bedroom');
  let went = inBedroom;
  for (const down of [0.75, 0.85, 0.65]) {
    await page.mouse.click(box.x + box.width / 2, box.y + box.height * down);
    await page.waitForTimeout(1800);
    went = await walker(page);
    if (Math.hypot(went.x - inBedroom.x, went.y - inBedroom.y) > 0.5) break;
  }
  expect(Math.hypot(went.x - inBedroom.x, went.y - inBedroom.y)).toBeGreaterThan(0.5);
  expect(went.turn).toBe(inBedroom.turn);

  // The plan can still be changed, and it shows
  const inside = await livePicture(page);
  await page.locator('#ceiling-height').fill('12');
  await page.locator('#ceiling-height').press('Enter');
  expect(await livePicture(page)).not.toBe(inside);
  expect(await walker(page)).toEqual(went);
  await undo(page);
  // Nothing about walking is part of the plan
  expect(JSON.stringify(await state(page))).toBe(saved);

  await live(page).focus();
  await page.keyboard.press('Escape');
  await expect(button).toHaveText('Walk through');
  await expect(rooms).toBeHidden();
  await expect(page.locator('.walk-marker')).toHaveCount(1); // where they still stand
  await live(page).blur(); // and its focus ring
  await expect.poll(async () => (await livePicture(page)) === above).toBe(true);
  // Walking again goes on from there, and closing it while walking leaves them there too
  await button.click();
  expect(apart(await walker(page), went)).toBeLessThan(0.01);
  await page.locator('#plan-3d-close').click();
  expect(apart(await walker(page), went)).toBeLessThan(0.01);
  expect(seen.errors).toEqual([]);
});

test('walking is on the floor that’s on the plan, and ends when there is no room left', async ({ page }) => {
  const seen = await openEditor(page);
  await load(page, HOUSE);
  await page.locator('#plan-3d-btn').click();
  await expect(live(page)).toBeVisible();
  const all = page.locator('#plan-3d-all'), button = page.locator('#plan-3d-walk-btn');
  await expect(all).toBeVisible();
  await button.click();
  await expect(all).toBeHidden();
  const down = await livePicture(page);
  await goTo(page, '2nd floor');
  await expect(all).toBeHidden();
  await page.mouse.move(5, 5);
  expect(await livePicture(page)).not.toBe(down);
  await shot(page, 'walk-upstairs');
  await button.click();
  await expect(all).toBeVisible();
  await button.click();
  await load(page, { corners: [], walls: [] });
  await expect(button).toBeHidden();
  await expect(page.locator('.walk-marker')).toHaveCount(0);
  await room(page, 5, 5, 25, 20);
  await expect(button).toHaveText('Walk through');
  expect(seen.errors).toEqual([]);
});

/** Where the bright window is in a picture, from its middle: how far right, and how far down its top edge is, for the picture's height. (Its sill is lit differently from one picture to the next.) */
const windowIn = (page, src) => page.evaluate(async (url) => {
  const img = new Image();
  img.src = url;
  await img.decode();
  const c = document.createElement('canvas');
  Object.assign(c, { width: img.naturalWidth, height: img.naturalHeight });
  const ctx = c.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const { data } = ctx.getImageData(0, 0, c.width, c.height);
  let n = 0, x = 0, top = c.height;
  for (let i = 0; i < data.length; i += 4) if (Math.min(data[i], data[i + 1], data[i + 2]) > 242) { n++; x += (i / 4) % c.width; top = Math.min(top, Math.floor(i / 4 / c.width)); }
  return { right: (x / n - c.width / 2) / c.height, top: (top - c.height / 2) / c.height };
}, src);

/** Two floors 20 ft square with one flight between them, 8 ft long, and the views turned until it's in the middle of them. */
const FLIGHT = (() => {
  const floor = (direction, rotation) => ({
    corners: [[0, 0], [1000, 0], [1000, 1000], [0, 1000]].map(([x, y], i) => ({ id: `c${i}`, x, y })), walls: [0, 1, 2, 3].map((i) => ({ id: `w${i}`, startId: `c${i}`, endId: `c${(i + 1) % 4}`, openings: [] })), labels: [],
    furniture: [{ id: `s-${direction}`, typeId: 'stairs', name: 'Stairs', x: 425, y: 300, width: 150, height: 400, rotation, direction }],
  });
  return { ...floor('up', 0), floors: [{ id: 'floor-1', name: '1st floor' }, { id: 'floor-2', name: '2nd floor', plan: floor('down', 180) }] };
})();
/** Put someone on the plan, looking a way, by dragging the dot and its ring. */
async function standAt(page, x, y, turn) {
  const [fx, fy] = await onMarker(page);
  await pull(page, fx, fy, ...(await at(page, x, y)).map((v, i) => v - [fx, fy][i]));
  const [dx, dy] = await onMarker(page), [rx, ry] = await onMarker(page, true), a = turn * Math.PI / 180;
  await pull(page, rx, ry, dx + Math.cos(a) * 90 - rx, dy + Math.sin(a) * 90 - ry);
}

test('all floors together show one flight where the stairs on two floors only partly line up', async ({ page }) => {
  const seen = await openEditor(page);
  /** From above, with the stairs on the lower floor somewhere. */
  const picture = async (x, y) => {
    await load(page, { ...FLIGHT, furniture: [{ ...FLIGHT.furniture[0], x, y }] });
    if (!(await live(page).isVisible())) await page.locator('#plan-3d-btn').click();
    await expect(live(page)).toBeVisible();
    return livePicture(page);
  };
  await picture(425, 300);
  const lined = await picture(425, 300);
  expect(await picture(475, 350)).toBe(lined);
  await shot(page, 'steps-partly-lined-up');
  expect(await picture(100, 300)).not.toBe(lined); // its own opening
  expect(seen.errors ?? []).toEqual([]);
});

test('walking takes the stairs: a click or Enter goes up them and down again, and they say so when there is nowhere to go', async ({ page }) => {
  const seen = await openEditor(page);
  await load(page, FLIGHT);
  const saved = JSON.stringify((await state(page)).furniture), floor = page.locator('#floors-current'), hint = page.locator('#plan-3d-hint');
  await page.locator('#plan-3d-btn').click();
  await expect(live(page)).toBeVisible();
  await page.locator('#plan-3d-walk-btn').click();
  await expect(hint).toContainText('the stairs');
  // At their foot, looking up them
  await standAt(page, 10, 17, -90);
  await shot(page, 'stairs-up');
  const box = await live(page).boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.6);
  await expect(floor).toHaveText('2nd floor');
  await expect(page.locator('#plan-3d-walk-btn')).toHaveText('View from above'); // still walking
  let now = await walker(page);
  expect(apart(now, { x: 10, y: 4.8 }), JSON.stringify(now)).toBeLessThan(0.1); // past their far end
  expect(Math.round(now.turn)).toBe(-90);
  await shot(page, 'stairs-arrived');
  await expect(page.locator('.walk-marker')).toHaveCount(1);

  // The way down is open: steps, a railing round it, and the floor below
  await standAt(page, 13.5, 3.2, 125);
  const look = await live(page).boundingBox();
  await pull(page, look.x + look.width / 2, look.y + look.height / 2, 0, -140);
  await page.waitForTimeout(200);
  await shot(page, 'steps-down');
  await page.locator('#plan-3d-render').click();
  await expect(page.locator('.rr-image')).toHaveAttribute('src', /^data:/);
  await shot(page, 'steps-down-guide');
  await page.keyboard.press('Escape');
  await page.locator('#plan-3d-walk-btn').click();
  await page.locator('#plan-3d-all').click(); // only this floor, from above
  await page.waitForTimeout(300);
  await shot(page, 'steps-down-above');
  await page.locator('#plan-3d-all').click();
  await page.waitForTimeout(300);
  await shot(page, 'steps-down-all');
  await page.locator('#plan-3d-walk-btn').click();
  await standAt(page, 10, 4.8, -90);

  // Back down, by key, from close by
  await live(page).focus();
  await page.keyboard.press('Enter');
  await expect(floor).toHaveText('1st floor');
  now = await walker(page);
  expect(apart(now, { x: 10, y: 15.2 }), JSON.stringify(now)).toBeLessThan(0.1);
  expect(Math.round(now.turn)).toBe(90);
  // Too far off for the key
  await standAt(page, 2, 2, 0);
  await live(page).focus();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
  await expect(floor).toHaveText('1st floor');
  // Another key on the way there calls it off
  await standAt(page, 10, 18, -90);
  await live(page).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(1200);
  await expect(floor).toHaveText('1st floor');
  // Looking around is no change to the plan
  expect(JSON.stringify((await state(page)).furniture)).toBe(saved);

  // Down to a basement, through the ground as well
  const [low, { plan: top }] = FLIGHT.floors, { floors: _, ...under } = FLIGHT;
  await load(page, { ...top, floors: [{ ...low, name: 'Basement', plan: under }, { id: 'floor-2', name: '1st floor' }] });
  await standAt(page, 10, 4.2, 90);
  await pull(page, look.x + look.width / 2, look.y + look.height / 2, 0, -160);
  await page.waitForTimeout(200);
  await shot(page, 'steps-basement');
  await page.mouse.click(look.x + look.width / 2, look.y + look.height * 0.65); // past the steps, onto the floor down there
  await expect(floor).toHaveText('Basement');

  // Nothing above, and nothing to walk on above
  const { floors: [, second], ...first } = FLIGHT;
  for (const [plan, says] of [[first, 'There’s no floor above these stairs yet.'], [{ ...FLIGHT, floors: [FLIGHT.floors[0], { ...second, plan: { corners: [], walls: [] } }] }, 'The floor above has no rooms to walk through yet.']]) {
    await load(page, plan);
    await standAt(page, 10, 16, -90);
    await live(page).focus();
    await page.keyboard.press('Enter');
    await expect(hint).toHaveText(says);
    await expect(hint).toBeVisible();
  }
  expect(seen.errors).toEqual([]);
});

test('Render this view sends what someone walking sees', async ({ page }) => {
  const seen = await openEditor(page), sent = [];
  await page.route(/\/openai\/image-edit/, (route) => { sent.push(route.request().postDataJSON()); return route.fulfill({ json: { imageUrls: [sent.at(-1).imageBase64], savedDesignId: null } }); });
  // One small window, off to one side
  await load(page, { corners: [[500, 500], [1500, 500], [1500, 1250], [500, 1250]].map(([x, y], i) => ({ id: `c${i}`, x, y })), walls: [0, 1, 2, 3].map((i) => ({ id: `w${i}`, startId: `c${i}`, endId: `c${(i + 1) % 4}`, openings: i ? [] : [{ id: 'o', type: 'window', position: 0.6, width: 150 }] })), roomNames: {} });
  await page.locator('#plan-3d-btn').click();
  const render = page.locator('#plan-3d-render'), views = page.locator('.rr-views input');
  await expect(live(page)).toBeVisible();
  await expect(render).toHaveText('Render a room');
  await page.locator('#plan-3d-walk-btn').click();
  await expect(render).toHaveText('Render this view');
  // Turn until the window is in view, off the middle, and look down a little
  const box = await live(page).boundingBox(), middle = [box.x + box.width / 2, box.y + box.height / 2];
  const { turn } = await walker(page), at = await walker(page), toWindow = Math.atan2(10 - at.y, 22 - at.x) * 180 / Math.PI;
  const fov = 2 * Math.atan(Math.tan(35 * Math.PI / 180) / (box.width / box.height)) * 180 / Math.PI, each = Math.min(80, Math.max(55, fov)) / box.height;
  let left = ((toWindow - 10 - turn + 540) % 360 - 180) / each; // 10 degrees right of the middle
  while (Math.abs(left) > 1) { const by = Math.max(-200, Math.min(200, left)); await pull(page, ...middle, -by, 0); left -= by; }
  await pull(page, ...middle, 0, -60);
  await page.addStyleTag({ content: '#plan-3d-walk { visibility: hidden }' });
  await live(page).blur();
  const panel = await windowIn(page, `data:image/png;base64,${await livePicture(page)}`);
  expect(panel.right).toBeGreaterThan(0.05);
  await shot(page, 'own-view-live');
  await render.click();
  await expect(views.first()).toBeChecked();
  await expect(page.locator('.rr-views label').first()).toHaveText('Your view');
  await expect(page.locator('.rr-caption-view')).toHaveText('3D guide, your view');
  await shot(page, 'own-view-dialog');
  const guide = await windowIn(page, await page.locator('.rr-image').getAttribute('src'));
  for (const key of ['right', 'top']) expect(Math.abs(guide[key] - panel[key]), `${key}: ${guide[key]} for ${panel[key]}`).toBeLessThan(0.012);
  await page.locator('[data-action="render"]').click();
  await expect(page.locator('[data-action="redesign"]')).toBeEnabled();
  expect(JSON.stringify(sent[0])).toContain('from inside the room at eye level');
  // The usual spots are there too
  await page.locator('.rr-views label').nth(1).click();
  await expect(views.nth(1)).toBeChecked();
  await expect(page.locator('.rr-caption-view')).not.toHaveText(/your view/);
  await page.keyboard.press('Escape');
  // Still walking; and another go starts from the view, not from the last render
  await expect(page.locator('.walk-marker')).toHaveCount(1);
  await render.click();
  await expect(page.locator('.rr-caption-view')).toHaveText('3D guide, your view');
  await page.keyboard.press('Escape');
  await page.locator('#plan-3d-walk-btn').evaluate((el) => el.click());
  await expect(render).toHaveText('Render a room');
  await render.click();
  await expect(page.locator('.rr-views label').first()).not.toHaveText('Your view');
  expect(seen.errors).toEqual([]);
});

// ── Views marked on a walk ─────────────────────────────────────────────────
const markIt = (page) => page.locator('#plan-3d-mark'), renderMarked = (page) => page.locator('#plan-3d-marked'), marks = (page) => page.locator('.marked-views text');

test('views marked on a walk are numbered on the plan, can be gone back to and unmarked, and are rendered as a set', async ({ page }) => {
  const seen = await openEditor(page), { asked } = await renders(page);
  await page.emulateMedia({ reducedMotion: 'reduce' }); // there at once
  await load(page, HOUSE);
  const saved = JSON.stringify(await state(page));
  await page.locator('#plan-3d-btn').click();
  await expect(live(page)).toBeVisible();
  await expect(markIt(page)).toBeHidden();
  await page.locator('#plan-3d-walk-btn').click();
  await expect(markIt(page)).toHaveText('Mark this view');
  await expect(renderMarked(page)).toBeHidden();

  // Two in one room, looking different ways, and one in another
  const box = await live(page).boundingBox(), middle = [box.x + box.width / 2, box.y + box.height / 2];
  await standAt(page, 20, 19, 200);
  await pull(page, ...middle, 0, -60);
  await markIt(page).click();
  await expect(page.locator('#plan-3d-hint')).toHaveText('View 1 marked. Walk on to mark more, then render them together.');
  await expect(markIt(page)).toHaveText('Remove mark');
  await page.locator('#plan-3d-walk').evaluate((el) => { el.style.visibility = 'hidden'; });
  await live(page).blur();
  await page.mouse.move(5, 5);
  const first = await walker(page), firstPicture = await livePicture(page);
  await page.locator('#plan-3d-walk').evaluate((el) => { el.style.visibility = ''; });
  await pull(page, ...middle, 120, 0);
  await expect(markIt(page)).toHaveText('Mark this view');
  await markIt(page).click();
  await standAt(page, 34, 21, 270);
  await markIt(page).click();
  await expect(marks(page)).toHaveText(['1', '2', '3']);
  await expect(renderMarked(page)).toHaveText('Render 3 views');
  await shot(page, 'marked-walking');

  // One is gone back to from the plan, looking just as it did. Dragging it does nothing
  const press = async (n) => { const b = await marks(page).filter({ hasText: n }).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
  const there = await walker(page);
  await pull(page, ...(await press('1')), 60, 30);
  expect(await walker(page)).toEqual(there);
  await page.mouse.click(...(await press('1')));
  await expect.poll(async () => apart(await walker(page), first)).toBeLessThan(0.05);
  await expect(markIt(page)).toHaveText('Remove mark');
  await page.locator('#plan-3d-walk').evaluate((el) => { el.style.visibility = 'hidden'; });
  await live(page).blur();
  await page.mouse.move(5, 5);
  expect(await livePicture(page) === firstPicture).toBe(true);
  // And from above
  await page.locator('#plan-3d-walk').evaluate((el) => { el.style.visibility = ''; });
  await page.locator('#plan-3d-walk-btn').click();
  await expect(markIt(page)).toBeHidden();
  await expect(renderMarked(page)).toBeVisible();
  await page.mouse.click(...(await press('2')));
  await expect(markIt(page)).toHaveText('Remove mark');
  expect(apart(await walker(page), first)).toBeLessThan(0.05);
  await page.mouse.click(...(await press('1')));
  await expect.poll(async () => Math.abs((await walker(page)).turn - first.turn) % 360).toBeLessThan(1);

  // The set: one window, what it costs, and each from where it was marked
  await renderMarked(page).click();
  await expect(gallery(page).locator('.rg-card')).toHaveCount(3);
  await expect(galleryNote(page)).toHaveText('This uses 3 premium generations of the 40 you have left and takes about 2 minutes.');
  await expect(galleryGo(page)).toBeEnabled();
  await expect(galleryGo(page)).toHaveText('Render 3 views');
  await expect(galleryCard(page, 'View 1').locator('.rg-room-said')).toContainText('1st floor');
  const pictures = await gallery(page).locator('.rg-picture img').evaluateAll((all) => all.map((i) => i.src));
  expect(new Set(pictures).size).toBe(3);
  await shot(page, 'marked-window');
  await galleryCard(page, 'View 3').locator('input').uncheck();
  await galleryGo(page).click();
  await expect.poll(() => asked.length).toBe(2);
  expect(asked[0].prompt).not.toBe(asked[1].prompt);
  await asked[0].done();
  // Only that one is done, though the other is of the same room
  await expect(gallery(page).locator('[data-state="done"]')).toHaveCount(1);
  await expect(gallery(page).locator('[data-state="making"]')).toHaveCount(1);
  await asked[1].done();
  await expect(gallery(page).locator('[data-state="done"]')).toHaveCount(2);
  expect(asked).toHaveLength(2);
  await galleryCard(page, 'View 1').locator('.rg-picture').click();
  const file = page.waitForEvent('download');
  await gallery(page).locator('[data-action="download"]').click();
  expect((await file).suggestedFilename()).toMatch(/view-1-/);
  await page.keyboard.press('Escape');

  // Taken out here, it's off the plan; the rest are as they were, and still there next time
  await gallery(page).getByRole('button', { name: 'Remove: View 2' }).click();
  await expect(gallery(page).locator('.rg-card')).toHaveCount(2);
  await page.keyboard.press('Escape');
  await expect(marks(page)).toHaveText(['1', '3']);
  await renderMarked(page).click();
  await expect(gallery(page).locator('[data-state="done"]')).toHaveCount(1);
  await expect(galleryGo(page)).toHaveText('Render 1 view');
  await page.keyboard.press('Escape');
  await markIt(page).click();
  await expect(marks(page)).toHaveText(['3']);
  expect(JSON.stringify(await state(page))).toBe(saved); // none of it is the plan's
  expect(seen.errors).toEqual([]);
});

test('marked views are kept on every floor, and another plan has none', async ({ page }) => {
  const seen = await openEditor(page);
  await renders(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await load(page, FLIGHT);
  await page.locator('#plan-3d-btn').click();
  await expect(live(page)).toBeVisible();
  await page.locator('#plan-3d-walk-btn').click();
  await standAt(page, 4, 10, 0);
  await markIt(page).click();
  await goTo(page, '2nd floor');
  await expect(marks(page)).toHaveCount(0);
  await expect(renderMarked(page)).toHaveText('Render 1 view');
  await standAt(page, 4, 14, 0);
  await markIt(page).click();
  await expect(marks(page)).toHaveText(['2']);
  await renderMarked(page).click();
  await expect(galleryCard(page, 'View 1').locator('.rg-room-said')).toContainText('1st floor');
  await expect(galleryCard(page, 'View 2').locator('.rg-room-said')).toContainText('2nd floor');
  await page.keyboard.press('Escape');

  // Not in the drawing that's exported, and gone when the walls are turned over
  const [file] = await Promise.all([page.waitForEvent('download'), page.locator('#export-svg-btn').evaluate((el) => el.click())]);
  const drawing = await (await import('node:fs/promises')).readFile(await file.path(), 'utf8');
  expect(drawing).toContain('<svg');
  expect(drawing).not.toContain('marked-views');
  await flipBtn(page).click();
  await expect(page.locator('.toast', { hasText: 'The views you marked were cleared.' })).toBeVisible();
  await expect(marks(page)).toHaveCount(0);
  await expect(renderMarked(page)).toBeHidden();
  await markIt(page).click();
  await expect(marks(page)).toHaveText(['1']);
  await load(page, HOME);
  await expect(marks(page)).toHaveCount(0);
  await expect(renderMarked(page)).toBeHidden();
  expect(seen.errors).toEqual([]);
});

test('a marked view whose room is gone is left out of the set, and the window says so', async ({ page }) => {
  const seen = await openEditor(page);
  const said = await page.evaluate(async () => {
    const { openMarkedViews } = await import('/src/room3d/gallery.js');
    const points = [[0, 0], [20, 0], [20, 20], [0, 20]].map(([x, y]) => ({ x, y }));
    const floors = [{ id: 'a', name: '1st floor', upstairs: false, plan: { unit: 'ft', walls: [], furniture: [], solids: [], rooms: [{ id: 'r', key: 'now', renderKey: 'o p a now', name: 'Den', points }] } }];
    const mark = (n, floor, x) => ({ n, floor, roomKey: 'before', view: { id: 'own', own: true, label: 'Your view', place: `${floor} ${x}`, pos: { x, y: 10 }, look: { x: x + 10, y: 10 }, fov: 70, eye: 5.25, tilt: 0 } });
    const open = (marked) => openMarkedViews(floors, marked, { generate: async () => '', left: async () => 9, onDrop: () => {} });
    const none = open([mark(1, 'a', 50), mark(2, 'gone', 5)]), windows = document.querySelectorAll('.rg-modal').length, some = open([mark(1, 'a', 50), mark(2, 'a', 5)]); // the room has another key by now
    return { none, windows, some, sub: document.querySelector('.rg-modal .rr-sub').textContent, cards: [...document.querySelectorAll('.rg-card strong')].map((e) => e.textContent) };
  });
  expect(said).toEqual({ none: false, windows: 0, some: true, sub: 'The views you marked, all in one style. One isn’t in a room now, so it’s left out.', cards: ['View 2'] });
  await gallery(page).getByRole('button', { name: 'Remove: View 2' }).click(); // the last one
  await expect(gallery(page)).toHaveCount(0);
  expect(seen.errors).toEqual([]);
});

test('on a phone, views are marked and rendered with buttons big enough to press', async ({ browser }) => {
  const { context, page, seen } = await phone(browser);
  await renders(page);
  await load(page, HOME);
  await page.locator('#plan-3d-btn').tap();
  await expect(live(page)).toBeVisible();
  await page.locator('#plan-3d-walk-btn').tap();
  await markIt(page).tap();
  await expect(marks(page)).toHaveText(['1']);
  await shot(page, 'marked-phone');
  const box = await live(page).boundingBox();
  for (const button of [markIt(page), renderMarked(page)]) {
    const b = await button.boundingBox();
    expect(b.height).toBeGreaterThanOrEqual(44);
    expect(b.x >= 0 && b.x + b.width <= 375 && b.y + b.height <= box.y + box.height).toBe(true);
  }
  await renderMarked(page).tap();
  await expect(galleryGo(page)).toHaveText('Render 1 view');
  await shot(page, 'marked-phone-window');
  expect((await gallery(page).getByRole('button', { name: 'Remove: View 1' }).boundingBox()).height).toBeGreaterThanOrEqual(44);
  await page.keyboard.press('Escape');
  // Back to it by finger, from above
  await page.locator('#plan-3d-walk-btn').tap();
  const b = await marks(page).boundingBox();
  await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
  await expect(markIt(page)).toHaveText('Remove mark');
  expect(seen.errors).toEqual([]);
  await context.close();
});

test('on a phone, walking is by finger: drag to look, tap the floor to go', async ({ browser }) => {
  const { context, page, seen } = await phone(browser);
  await load(page, HOME);
  await page.locator('#plan-3d-btn').tap();
  await expect(live(page)).toBeVisible();
  await page.locator('#plan-3d-walk-btn').tap();
  await expect(page.locator('.walk-marker')).toHaveCount(1);
  await page.waitForTimeout(400);
  await shot(page, 'walk-phone');
  const start = await walker(page), box = await live(page).boundingBox();
  for (const id of ['#plan-3d-walk-btn', '#plan-3d-room']) {
    const b = await page.locator(id).boundingBox();
    expect(b.height, id).toBeGreaterThanOrEqual(44);
    expect(b.x >= 0 && b.x + b.width <= 375 && b.y + b.height <= box.y + box.height, id).toBe(true);
  }
  let went = start;
  for (const [across, down] of [[0.5, 0.9], [0.6, 0.85], [0.7, 0.95]]) {
    await page.touchscreen.tap(box.x + box.width * across, box.y + box.height * down);
    await page.waitForTimeout(1800);
    went = await walker(page);
    if (went.x !== start.x) break;
  }
  expect(Math.hypot(went.x - start.x, went.y - start.y)).toBeGreaterThan(0.5);
  expect(seen.errors).toEqual([]);
  await context.close();
});

/** HOME with stairs, and a floor above it: two bedrooms, the stairs coming up in one. */
const HOUSE = (() => {
  const stairs = { id: 'st', typeId: 'stairs', name: 'Stairs', x: 1050, y: 1010, width: 300, height: 150, rotation: 0 };
  const first = { ...HOME, furniture: [...HOME.furniture, stairs] };
  const upstairs = {
    ...HOME, furniture: [{ id: 'bed2', typeId: 'queen-bed', name: 'Queen Bed', x: 560, y: 560, width: 250, height: 333, rotation: 0 }],
  };
  return { ...first, floors: [{ id: 'floor-1', name: '1st floor' }, { id: 'floor-2', name: '2nd floor', plan: upstairs }] };
})();

test('the 3D view stacks every floor, follows changes on any of them, and can show just one', async ({ page }) => {
  const seen = await openEditor(page);
  await load(page, HOME);
  await page.locator('#plan-3d-btn').click();
  await expect(live(page)).toBeVisible();
  const all = page.locator('#plan-3d-all');
  await expect(all).toBeHidden(); // one floor
  const single = await livePicture(page);

  await load(page, HOUSE);
  await expect(all).toHaveAttribute('aria-pressed', 'true');
  const house = await livePicture(page);
  expect(house).not.toBe(single);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/house.png` });
  // Going upstairs on the plan doesn't change the house.
  await goTo(page, '2nd floor');
  await page.mouse.move(5, 5);
  expect(await livePicture(page)).toBe(house);

  await room(page, 32, 10, 40, 24);
  expect(await livePicture(page), 'a room added upstairs').not.toBe(house);
  await undo(page);
  expect(await livePicture(page)).toBe(house);

  await all.click();
  await expect(all).toHaveAttribute('aria-pressed', 'false');
  await page.mouse.move(5, 5);
  const upstairs = await livePicture(page);
  expect(upstairs).not.toBe(house);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/house-upstairs.png` });
  await goTo(page, '1st floor');
  await page.mouse.move(5, 5);
  expect(await livePicture(page), 'the floor on the plan').not.toBe(upstairs);
  await all.click();
  await page.mouse.move(5, 5);
  expect(await livePicture(page)).toBe(house);

  // A floor that goes while another is on screen goes from the house too.
  await (await floorsMenu(page)).getByRole('button', { name: 'Delete 2nd floor' }).click();
  await expect(all).toBeHidden();
  await page.keyboard.press('Escape');
  await page.mouse.move(5, 5);
  expect(await livePicture(page)).not.toBe(house);
  expect(seen.errors).toEqual([]);
});

test('on a phone the 3D view shares the screen with the plan', async ({ page }) => {
  await openEditor(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await load(page, HOUSE);
  await page.locator('#plan-3d-btn').click();
  await expect(live(page)).toBeVisible();
  await page.waitForTimeout(400);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/live-phone.png` });
  const plan = await page.locator('#layout-canvas-wrapper').boundingBox(), view = await live(page).boundingBox();
  expect(plan.height).toBeGreaterThan(130);
  expect(view.height).toBeGreaterThan(200);
  expect(view.width).toBeGreaterThan(380);
  expect(view.y).toBeGreaterThan(plan.y + plan.height);
  for (const id of ['#plan-3d-close', '#plan-3d-render', '#plan-3d-btn', '#plan-3d-all']) await expect(page.locator(id)).toBeInViewport({ ratio: 1 });
});

test('without a subscription the 3D view is free, and Render a room in it asks to subscribe as Export does', async ({ page }) => {
  await openEditor(page, { subscribed: false });
  await load(page, HOME);
  await page.locator('#plan-3d-btn').click();
  await expect(live(page)).toBeVisible();
  await expect(page.locator('#layout-export-btn')).toHaveAttribute('data-subscription-locked', '1');
  await page.evaluate(() => { window.asked = 0; window.__decoraitShowSubscribeModal = () => { window.asked++; }; });
  await page.locator('#plan-3d-render').click();
  expect(await page.evaluate(() => window.asked)).toBe(1);
  await page.locator('#plan-3d-walk-btn').click();
  await markIt(page).click(); // free, like the walk
  await renderMarked(page).click();
  expect(await page.evaluate(() => window.asked)).toBe(2);
  await expect(page.locator('.rr-btn')).toHaveCount(0);
});

test('the bar under a plan narrowed by the 3D view keeps its buttons apart', async ({ page }) => {
  await openEditor(page);
  await page.locator('#plan-3d-btn').click();
  for (const width of [1440, 1100]) {
    await page.setViewportSize({ width, height: 900 });
    const boxes = await page.locator('.canvas-status button:visible:not(#floors-btn, #plan-check-btn)').evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => [r.left, r.right]).sort((a, b) => a[0] - b[0]));
    boxes.slice(1).forEach(([left], i) => expect(left).toBeGreaterThanOrEqual(boxes[i][1]));
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/bar-${width}.png` });
    // The plan check is over the corner of the plan, clear of the bar
    const check = await page.locator('#plan-check-btn').boundingBox(), under = await page.locator('.canvas-status').boundingBox();
    expect(check.y + check.height).toBeLessThan(under.y);
    const plan = await page.locator('.layout-canvas-container').boundingBox();
    expect(boxes.at(-1)[1]).toBeLessThanOrEqual(plan.x + plan.width);
  }
});

test('on a phone held sideways the 3D view opens beside the plan, with finger-sized buttons', async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await openEditor(page);
  await page.setViewportSize({ width: 844, height: 390 });
  await page.reload();
  await ready(page);
  await load(page, HOUSE);
  await page.locator('#plan-3d-btn').tap();
  await expect(live(page)).toBeVisible();
  await page.waitForTimeout(400);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/live-sideways.png` });
  const plan = await page.locator('.layout-canvas-container').boundingBox(), view = await live(page).boundingBox();
  expect(view.x).toBeGreaterThanOrEqual(plan.x + plan.width - 1);
  expect(view.height).toBeGreaterThan(180);
  for (const button of await page.locator('.plan-3d-bar button, .canvas-status .my-layouts-toggle:visible, .canvas-status .canvas-zoom-btn').all()) {
    const box = await button.boundingBox();
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    expect(box.x + box.width).toBeLessThanOrEqual(844);
  }
  const bar = await page.locator('.canvas-status button:visible:not(#floors-btn, #plan-check-btn)').evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => [r.left, r.right]).sort((a, b) => a[0] - b[0]));
  bar.slice(1).forEach(([left], i) => expect(left).toBeGreaterThanOrEqual(bar[i][1]));
  await context.close();
});

const finish = (page, name) => page.locator('#room-panel').getByRole('button', { name, exact: true });
const finishes = async (page) => Object.values((await state(page)).roomFinishes || {});

test('a room gets a floor and wall color that show on the plan and in 3D, undo one at a time, and are saved', async ({ page }) => {
  const seen = await openEditor(page);
  await load(page, HOME);
  await page.locator('#plan-3d-btn').click();
  await expect(live(page)).toBeVisible();
  const plain = await livePicture(page);
  await click(page, 24, 14);
  await expect(page.locator('#room-panel')).toBeVisible();
  await expect(page.locator('.room-fill.is-chosen')).toHaveCount(1);
  await finish(page, 'Walnut').click();
  await expect(finish(page, 'Walnut')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#finish-floor-picked')).toHaveText('Walnut');
  const walnut = await livePicture(page);
  expect(walnut).not.toBe(plain);
  await finish(page, 'Sage').click();
  expect(await livePicture(page)).not.toBe(walnut);
  expect(await finishes(page)).toEqual([{ floor: 'walnut', wall: 'sage' }]);
  // The bedroom, in something else
  await click(page, 38, 19);
  await expect(page.locator('#finish-floor-picked')).toHaveText('Not picked');
  await finish(page, 'White tile').click();
  await finish(page, 'Navy').click();
  await expect(page.locator('#finish-wall-picked')).toHaveText('Navy');
  if (process.env.SHOTS) { await page.waitForTimeout(300); await page.screenshot({ path: `${process.env.SHOTS}/finishes.png` }); }
  await undo(page);
  await undo(page);
  expect(await finishes(page)).toEqual([{ floor: 'walnut', wall: 'sage' }]);
  await undo(page);
  expect(await livePicture(page)).toBe(walnut);
  await undo(page);
  await page.mouse.move(720, 34); // off the side panel, whose edge button covers a bit of the view
  expect(await livePicture(page)).toBe(plain);
  await page.locator('#layout-redo-btn').click();

  await page.locator('#layout-name-display').fill('Finished');
  await page.locator('#layout-save-btn').click();
  await expect.poll(() => seen.saves.length).toBe(1);
  expect(Object.values(seen.saves[0].state.roomFinishes)).toEqual([{ floor: 'walnut' }]);
  expect(seen.errors).toEqual([]);
});

test('finishes follow a room when a wall moves, can go in every room, and a click elsewhere closes the panel', async ({ page }) => {
  await openEditor(page);
  await load(page, HOME);
  await page.locator('#zoom-fit-btn').click();
  await click(page, 24, 14);
  await finish(page, 'Slate').click();
  await page.locator('#finish-wall-custom').evaluate((el) => {
    for (const color of ['#111111', '#222222', '#4477aa']) { el.value = color; el.dispatchEvent(new Event('input')); }
    el.dispatchEvent(new Event('change'));
  });
  expect(await finishes(page)).toEqual([{ floor: 'slate', wall: '#4477aa' }]);
  await undo(page);
  expect(await finishes(page), 'a color being picked is one step').toEqual([{ floor: 'slate' }]);
  await page.locator('#layout-redo-btn').click();
  await click(page, 24, 14);
  await page.locator('#finish-everywhere').click();
  expect(await finishes(page)).toEqual(Array(2).fill({ floor: 'slate', wall: '#4477aa' }));
  await undo(page);
  await drag(page, 40, 17, 44, 17);
  expect(await finishes(page)).toEqual([{ floor: 'slate', wall: '#4477aa' }]);
  await click(page, 24, 14);
  await expect(page.locator('#finish-wall-picked')).toHaveText('#4477AA');
  await click(page, 24, 7);
  await expect(page.locator('#room-panel')).toBeHidden();
});

test('a render is asked for with the finishes picked, and says which they are', async ({ page }) => {
  await openEditor(page);
  await load(page, HOME);
  await page.locator('#zoom-fit-btn').click();
  await click(page, 24, 14);
  await finish(page, 'Walnut').click();
  await finish(page, 'Sage').click();
  let sent;
  await page.route(/\/openai\/image-edit/, (route) => { sent = route.request().postDataJSON(); return route.fulfill({ json: { imageUrls: [sent.imageBase64], savedDesignId: null } }); });
  await page.locator('#layout-export-btn').click();
  await page.locator('#generate-3d-room-btn').click();
  await expect(page.locator('.rr-room-facts')).toContainText('Walnut floor, sage walls');
  await expect(page.locator('.rr-image')).toHaveAttribute('src', /^data:image/);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/finishes-guide.png` });
  await page.getByRole('button', { name: 'Render room' }).click();
  await expect.poll(() => sent?.prompt || '').toContain('dark walnut planks and the walls are painted sage (#a3b18f)');
});

test('a saved plan opens with its finishes, and one that has none or strange ones still opens', async ({ page }) => {
  const seen = await openEditor(page);
  const key = 'room-950-850'; // the living room
  await load(page, { ...HOME, roomFinishes: { [key]: { floor: 'terracotta', wall: '#4477aa' } } });
  await page.locator('#zoom-fit-btn').click();
  await click(page, 24, 14);
  await expect(page.locator('#finish-floor-picked')).toHaveText('Terracotta');
  await expect(page.locator('#finish-wall-custom')).toHaveValue('#4477aa');
  await load(page, HOME);
  expect(await finishes(page)).toEqual([]);
  await load(page, { ...HOME, roomFinishes: { [key]: { floor: 'moon-dust', wall: 7 }, 'room-1700-850': 'oak' } });
  await page.locator('#plan-3d-btn').click();
  await expect(live(page)).toBeVisible();
  await click(page, 24, 14);
  await expect(page.locator('#finish-floor-picked')).toHaveText('Not picked');
  expect(seen.errors).toEqual([]);
});

test('on a phone, tapping a room puts its finishes in the sheet, finger-sized', async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await openEditor(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await ready(page);
  await load(page, HOME);
  await page.locator('#zoom-fit-btn').tap();
  await page.touchscreen.tap(...await at(page, 24, 14));
  await expect(page.locator('.room-fill.is-chosen')).toHaveCount(1);
  await page.locator('#furniture-sheet-toggle').tap();
  await finish(page, 'Walnut').tap();
  expect(await finishes(page)).toEqual([{ floor: 'walnut' }]);
  if (process.env.SHOTS) { await page.waitForTimeout(400); await page.screenshot({ path: `${process.env.SHOTS}/finishes-phone.png` }); }
  for (const button of await page.locator('#room-panel button, #room-panel input').all()) {
    const box = await button.boundingBox();
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
  }
  await context.close();
});

test('without a subscription there is no Select tool, so a room can\'t be given finishes', async ({ page }) => {
  await openEditor(page, { subscribed: false });
  await load(page, HOME);
  await page.locator('#zoom-fit-btn').click();
  await expect(page.locator('.floor-tool[data-tool="select"]')).toHaveAttribute('data-subscription-locked', '1');
  await click(page, 24, 14);
  await expect(page.locator('#room-panel')).toBeHidden();
});

/** A piece from the library as the plan keeps it: its top left corner in feet. */
const piece = (typeId, x, y, w, h, rotation = 0) => ({ id: `${typeId}-1`, typeId, name: typeId, x: x * 50, y: y * 50, width: w * 50, height: h * 50, rotation });

test('new furniture can be found and added, and a rug goes under what stands on it', async ({ page }) => {
  const seen = await openEditor(page);
  await room(page, 3, 3, 20, 15);
  await page.locator('#furniture-search').fill('sectional');
  await page.locator('.furniture-item[data-furniture-type="sectional"]').click();
  await page.locator('#furniture-search').fill('area rug');
  await page.locator('.furniture-item[data-furniture-type="area-rug"]').click();
  expect((await state(page)).furniture.map((f) => [f.typeId, f.width / 50, f.height / 50])).toEqual([['sectional', 9, 7], ['area-rug', 8, 5]]);
  // Added last, but first in the drawing; and still so after everything is redrawn.
  const order = () => page.locator('.furniture-element').evaluateAll((els) => els.map((e) => e.dataset.furnitureId));
  const [sofa, rug] = (await state(page)).furniture.map((f) => f.id);
  expect(await order()).toEqual([rug, sofa]);
  await page.locator('#zoom-fit-btn').click();
  await load(page, { ...HOME, furniture: [piece('coffee-table', 16, 16, 4, 2), piece('area-rug', 14, 14, 8, 5)] });
  await page.locator('#zoom-fit-btn').click();
  await click(page, 18, 17);
  await expect(page.locator('#property-item-name')).toHaveText('coffee-table');
  await click(page, 14.6, 14.6);
  await expect(page.locator('#property-item-name')).toHaveText('area-rug');
  expect(seen.errors).toEqual([]);
});

test('feng shui sees a sectional as a sofa with a free corner, and leaves rugs and ceiling lights alone', async ({ page }) => {
  await openEditor(page);
  const judged = async (furniture) => {
    const said = page.waitForEvent('console', (m) => m.text().startsWith('[Feng Shui]'));
    // One room: feng shui takes no more
    await load(page, { corners: HOME.corners.filter((c) => !['c1', 'c4'].includes(c.id)), walls: [['c0', 'c2'], ['c2', 'c3', [{ id: 'd', type: 'door', position: 0.85, width: 150 }]], ['c3', 'c5'], ['c5', 'c0']].map(([startId, endId, openings = []], i) => ({ id: `r${i}`, startId, endId, openings })), labels: [], furniture });
    await page.locator('#feng-shui-btn').click();
    const { issueBreakdown } = await (await said).args()[1].jsonValue();
    return Object.fromEntries(issueBreakdown.map((i) => [i.item, i.rules]));
  };
  // A small table in the crook of the L, then one on the L itself.
  expect((await judged([piece('sectional', 10.4, 10.4, 9, 7), piece('side-table', 15.5, 15, 1.5, 1.5)]))['side-table'] || []).not.toContain('Overlapping furniture');
  expect((await judged([piece('sectional', 14, 12, 9, 7), piece('side-table', 18, 12.5, 1.5, 1.5)]))['side-table']).toContain('Overlapping furniture');
  const bed = piece('queen-bed', 31.4, 10.3, 5, 6.5);
  const alone = await judged([bed]);
  expect(await judged([bed, piece('area-rug', 30, 13, 8, 5), piece('chandelier', 33, 14, 2.5, 2.5)])).toEqual(alone);
});

test('feng shui suggests the same layout wherever the plan is on the canvas', async ({ page }) => {
  await openEditor(page);
  const suggested = async (dx, dy) => {
    const at = (typeId, x, y, w, h, rotation) => ({ id: typeId, typeId, name: typeId, x: x + dx, y: y + dy, width: w * 50, height: h * 50, rotation });
    await load(page, {
      corners: [[0, 0], [615, 0], [615, 780], [0, 780]].map(([x, y], i) => ({ id: `c${i}`, x: x + dx, y: y + dy })),
      walls: [[{ id: 'd', type: 'door', position: 0.6, width: 150 }], [{ id: 'w', type: 'window', position: 0.5, width: 150 }], [], []].map((openings, i) => ({ id: `r${i}`, startId: `c${i}`, endId: `c${(i + 1) % 4}`, openings })),
      labels: [], furniture: [at('nightstand', 24, 619, 2, 2, 180), at('sofa', 190, 396, 7, 3, 0), at('wardrobe', 286, 565, 4, 2, 90)],
    });
    await page.locator('#feng-shui-btn').click();
    await expect(page.locator('.fs-layout-card')).toHaveCount(2);
    const said = await page.locator('.fs-layouts').innerText();
    await page.locator('#feng-shui-close-btn').click();
    return said;
  };
  // Snug against the margin fits, however the numbers round: here none was found at one of these.
  const here = await suggested(0, 0);
  for (const [dx, dy] of [[37.3, 12.9], [250.1, 411.7]]) expect(await suggested(dx, dy)).toBe(here);
});

test('feng shui offers a clearly better layout even when it isn’t a perfect one, and moves what belongs together', async ({ page }) => {
  await openEditor(page);
  const at = (typeId, x, y, w, h, rotation = 0) => ({ id: typeId, typeId, name: typeId, x, y, width: w * 50, height: h * 50, rotation });
  await load(page, {
    corners: [[0, 0], [700, 0], [700, 600], [0, 600]].map(([x, y], i) => ({ id: `c${i}`, x, y })),
    walls: [[{ id: 'd', type: 'door', position: 0.2, width: 150 }], [{ id: 'w', type: 'window', position: 0.5, width: 200 }], [], []].map((openings, i) => ({ id: `r${i}`, startId: `c${i}`, endId: `c${(i + 1) % 4}`, openings })),
    labels: [], furniture: [at('queen-bed', 200, 140, 5, 6.5), at('nightstand', 500, 450, 2, 2), at('dresser', 300, 480, 5, 2), at('desk', 30, 300, 5, 2.5), at('office-chair', 80, 420, 2, 2), at('area-rug', 250, 250, 8, 5)],
  });
  const before = (await state(page)).furniture;
  await page.locator('#feng-shui-btn').click();
  const scores = (await page.locator('.fs-layout-score').allInnerTexts()).map((t) => parseInt(t, 10));
  expect(scores).toHaveLength(2);
  expect(scores[1]).toBeGreaterThanOrEqual(scores[0] + 2);
  expect(scores[1]).toBeLessThan(8);
  await page.locator('.fs-apply-btn').click();
  const now = Object.fromEntries((await state(page)).furniture.map((f) => [f.id, f])), middle = (f) => [f.x + f.width / 2, f.y + f.height / 2];
  // The bed's head is to a wall with the nightstand by it, and the chair is at the desk
  const bed = now['queen-bed'], turn = (bed.rotation * Math.PI) / 180, [x, y] = middle(bed), head = [x + Math.sin(turn) * bed.height / 2, y - Math.cos(turn) * bed.height / 2];
  expect(Math.min(head[0], head[1], 700 - head[0], 600 - head[1])).toBeLessThan(40);
  const apart = (a, b) => Math.hypot(middle(a)[0] - middle(b)[0], middle(a)[1] - middle(b)[1]);
  expect(apart(now.nightstand, bed)).toBeLessThan(260);
  expect(apart(now['office-chair'], now.desk)).toBeLessThan(130);
  // The rug is still under the bed, inside the room
  const rug = now['area-rug'], [rx, ry] = middle(rug), flat = rug.rotation % 180 === 0, [rw, rh] = flat ? [rug.width, rug.height] : [rug.height, rug.width];
  expect([rug.x, rug.y]).not.toEqual([250, 250]);
  expect(Math.abs(rx - x)).toBeLessThan((rw + bed.width) / 2);
  expect(Math.abs(ry - y)).toBeLessThan((rh + bed.height) / 2);
  expect(Math.min(rx - rw / 2, ry - rh / 2, 700 - rx - rw / 2, 600 - ry - rh / 2)).toBeGreaterThan(0);
  await undo(page);
  expect((await state(page)).furniture).toEqual(before);
});

const lengthInput = (page) => page.locator('#wall-length-input');
/** Each wall's length in feet, in the order drawn. */
const wallLengths = async (page) => {
  const { corners, walls } = await state(page);
  const spot = Object.fromEntries(corners.map((c) => [c.id, c]));
  return walls.map((w) => +(Math.hypot(spot[w.startId].x - spot[w.endId].x, spot[w.startId].y - spot[w.endId].y) / 50).toFixed(3));
};

test('a room is drawn to exact lengths from the keyboard, off the grid and closing on itself', async ({ page }) => {
  const seen = await openEditor(page);
  await page.keyboard.press('w');
  const plan = await page.locator('#layout-canvas-wrapper').boundingBox();
  await click(page, 4, 4);
  await expect(page.locator('#selection-info')).toHaveText('Type an exact length');
  expect(await page.locator('#layout-canvas-wrapper').boundingBox(), 'the tip takes no room from the plan').toEqual(plan);
  for (const [length, way] of [["12' 7\"", 'ArrowRight'], ['9.1', 'ArrowDown'], ['151"', 'ArrowLeft'], ["9.1'", 'ArrowUp']]) {
    await page.keyboard.type(length);
    await expect(lengthInput(page)).toBeFocused();
    await expect(lengthInput(page)).toHaveValue(length);
    await page.keyboard.press(way);
    if (process.env.SHOTS && way === 'ArrowDown') await page.screenshot({ path: `${process.env.SHOTS}/typed.png` });
    await page.keyboard.press('Enter');
    await expect(page.locator('#wall-length')).toBeHidden();
  }
  expect(await wallLengths(page)).toEqual([12.583, 9.1, 12.583, 9.1]);
  expect((await state(page)).corners).toHaveLength(4);
  await expect(page.locator('.room-area-label')).toHaveText('115 sq ft');
  await undo(page);
  expect(await wallLengths(page)).toEqual([12.583, 9.1, 12.583]);
  await expect(page.locator('#selection-info')).toHaveText('');
  expect(seen.errors).toEqual([]);
});

test('a typed length runs toward the mouse, and a click places it as well as Enter', async ({ page }) => {
  await openEditor(page);
  await tool(page, 'wall');
  await click(page, 4, 4);
  await page.mouse.move(...await at(page, 9, 4.05));
  await page.keyboard.type('7.3');
  await expect(page.locator('#preview-dimension')).toHaveCount(0);
  // The field moves with the wall's end, and the mouse still turns it.
  const before = await page.locator('#wall-length').boundingBox();
  await page.mouse.move(...await at(page, 4.05, 9));
  const after = await page.locator('#wall-length').boundingBox();
  expect(after.y).toBeGreaterThan(before.y + 100);
  await page.mouse.move(...await at(page, 9, 4.05));
  await page.mouse.click(...await at(page, 9, 4.05));
  expect(await wallLengths(page)).toEqual([7.3]);
  const { corners } = await state(page);
  expect(corners.map((c) => [c.x / 50, c.y / 50])).toEqual([[4, 4], [11.3, 4]]);
  // An arrow key holds against a nudge of the mouse, not against a real move.
  const [x, y] = await at(page, 9, 4.05);
  await page.keyboard.type('5');
  await page.keyboard.press('ArrowDown');
  await page.mouse.move(x + 3, y + 2);
  await page.keyboard.press('Enter');
  expect((await state(page)).corners.at(-1)).toMatchObject({ x: 11.3 * 50, y: 9 * 50 });
  // Without a length typed, clicking works as it always did.
  await click(page, 4, 9);
  expect(await wallLengths(page)).toEqual([7.3, 5, 7.3]);
});

test('a length that makes no sense places nothing, Escape goes back to the mouse, and typing elsewhere is left alone', async ({ page }) => {
  await openEditor(page);
  await tool(page, 'wall');
  await page.keyboard.type('5');
  await expect(page.locator('#wall-length')).toBeHidden(); // no wall begun
  await click(page, 4, 4);
  await page.keyboard.type('5');
  await expect(page.locator('#wall-length-hint')).toContainText('which way');
  await page.keyboard.press('Enter');
  expect(await wallLengths(page)).toEqual([]);
  await page.mouse.move(...await at(page, 9, 4));
  await page.keyboard.type(' bananas');
  for (const go of [() => page.keyboard.press('Enter'), async () => page.mouse.click(...await at(page, 9, 4))]) {
    await go();
    await expect(lengthInput(page)).toHaveAttribute('aria-invalid', 'true');
    await expect(lengthInput(page)).toBeFocused();
    expect(await wallLengths(page)).toEqual([]);
  }
  await page.keyboard.press('Escape');
  await expect(page.locator('#wall-length')).toBeHidden();
  await click(page, 9, 4);
  expect(await wallLengths(page), 'still drawing from the first click').toEqual([5]);
  // Another tool drops what was being typed; the wall tool's own letters still work after.
  await page.keyboard.type('6');
  await tool(page, 'select');
  await expect(page.locator('#wall-length')).toBeHidden();
  await page.locator('#layout-name-display').fill('Flat 12');
  await expect(page.locator('#layout-name-display')).toHaveText('Flat 12');
  expect(await wallLengths(page)).toEqual([5]);
});

test('lengths are typed in meters when the plan is in meters, and the field stays on screen', async ({ page }) => {
  await openEditor(page);
  await page.locator('.unit-control select').selectOption('m');
  await tool(page, 'wall');
  await click(page, 4, 4);
  await page.keyboard.type('3,8');
  await page.keyboard.press('ArrowRight');
  await expect(lengthInput(page)).toHaveAttribute('aria-label', 'Wall length in meters');
  await page.keyboard.press('Enter');
  expect((await wallLengths(page))[0]).toBeCloseTo(3.8 / 0.3048, 2);
  await page.keyboard.type('90');
  await page.keyboard.press('ArrowRight');
  const plan = await page.locator('#layout-canvas-wrapper').boundingBox(), field = await page.locator('#wall-length').boundingBox();
  expect(field.x + field.width).toBeLessThanOrEqual(plan.x + plan.width);
});

/** Every door and window on a wall: type, width and where its middle is, in feet. */
const openingsPlaced = async (page) => {
  const { corners, walls } = await state(page);
  const spot = Object.fromEntries(corners.map((c) => [c.id, c]));
  return walls.flatMap((w) => w.openings.map((o) => {
    const [a, b] = [spot[w.startId], spot[w.endId]];
    return { type: o.type, width: +(o.width / 50).toFixed(2), x: +((a.x + (b.x - a.x) * o.position) / 50).toFixed(1), y: +((a.y + (b.y - a.y) * o.position) / 50).toFixed(1) };
  }));
};

test('one click on a wall places a standard door, window or garage door, exactly where it was shown', async ({ page }) => {
  const seen = await openEditor(page);
  await room(page, 5, 5, 35, 25);
  const outline = (selector) => page.locator(selector).evaluate((el) => { const b = el.getBoundingClientRect(); return [b.x, b.y, b.width, b.height].map(Math.round); });
  await tool(page, 'door');
  await page.mouse.move(...await at(page, 12, 5.1));
  const shown = await outline('.opening-preview path');
  await expect(page.locator('#selection-info')).toHaveText('Drag to set the width');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/door-hover.png` });
  await page.mouse.down(); await page.mouse.up();
  expect(await outline('.door-swing')).toEqual(shown);
  await tool(page, 'window'); await click(page, 35, 12);
  await tool(page, 'garage'); await click(page, 25, 25);
  const placed = await openingsPlaced(page);
  expect(placed.map((o) => [o.type, o.width])).toEqual([['door', 3], ['window', 4], ['garage', 9]]);
  for (const [i, axis, want] of [[0, 'x', 12], [1, 'y', 12], [2, 'x', 25]]) expect(Math.abs(placed[i][axis] - want)).toBeLessThan(0.2);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/one-click.png` });
  await undo(page);
  expect(await openingsPlaced(page)).toHaveLength(2);
  // Off the wall, or off the plan, nothing is left showing.
  await tool(page, 'door');
  await page.mouse.move(...await at(page, 20, 5));
  await expect(page.locator('.opening-preview')).toHaveCount(1);
  await page.mouse.move(...await at(page, 20, 15));
  await expect(page.locator('.opening-preview')).toHaveCount(0);
  await page.mouse.move(...await at(page, 20, 5));
  await page.locator('#undo-btn, .floor-tool[data-tool="select"]').first().hover();
  await expect(page.locator('.opening-preview')).toHaveCount(0);
  await expect(page.locator('#selection-info')).toHaveText('');
  expect(seen.errors).toEqual([]);
});

test('one-click doors keep off corners and each other, and a double click or right click adds no extra', async ({ page }) => {
  await openEditor(page);
  await room(page, 5, 5, 20, 20);
  await tool(page, 'door');
  await click(page, 5.1, 5); // the corner
  const [first] = await openingsPlaced(page);
  const edge = Math.min(...[first.x - 5, first.y - 5].filter((d) => d > 0));
  expect(edge).toBeGreaterThan(1.5);
  expect(edge).toBeLessThan(1.8);
  await undo(page);
  await page.mouse.dblclick(...await at(page, 10, 5));
  expect(await openingsPlaced(page)).toHaveLength(1);
  await expect(page.locator('.opening-preview')).toHaveCount(0);
  await page.mouse.move(...await at(page, 10.3, 5));
  await expect(page.locator('#selection-info')).toHaveText('No room for a door');
  await page.mouse.click(...await at(page, 16, 5), { button: 'right' });
  expect(await openingsPlaced(page)).toHaveLength(1);
  await click(page, 12, 5); // half of it would be on the first
  const [a, b] = (await openingsPlaced(page)).map((o) => o.x).sort((m, n) => m - n);
  expect(b - a).toBeGreaterThanOrEqual(2.9);
  expect(b - a).toBeLessThan(3.2);
});

test('dragging sets the width, off the walls takes two clicks, and Escape places nothing', async ({ page }) => {
  await openEditor(page);
  await room(page, 5, 5, 35, 25);
  await tool(page, 'window');
  await drag(page, 10, 5, 17, 5.4);
  const [w] = await openingsPlaced(page);
  expect(Math.abs(w.width - 7)).toBeLessThan(0.3);
  await page.mouse.move(...await at(page, 25, 5));
  await page.mouse.down();
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect(await openingsPlaced(page)).toHaveLength(1);
  await click(page, 15, 15);
  expect((await state(page)).freeformOpenings).toHaveLength(0);
  await click(page, 19, 15);
  expect((await state(page)).freeformOpenings).toHaveLength(1);
});

test('a door goes on a curved wall where it runs, not on the straight line between its ends', async ({ page }) => {
  await openEditor(page);
  await load(page, {
    corners: [{ id: 'a', x: 250, y: 250 }, { id: 'b', x: 1250, y: 250 }],
    walls: [{ id: 'w', startId: 'a', endId: 'b', openings: [], control: { x: 750, y: 700 } }], labels: [], furniture: [],
  });
  await tool(page, 'door');
  await click(page, 15, 5);
  expect(await openingsPlaced(page)).toEqual([]);
  await page.keyboard.press('Escape');
  // At its corner, as near to that end as it goes
  await click(page, 5, 5);
  expect((await openingsPlaced(page)).map((o) => [o.type, o.width])).toEqual([['door', 3]]);
  const [x, y] = await page.locator('.door-element').evaluate((g) => g.getAttribute('transform').match(/-?[\d.]+/g).map((v) => v / 50));
  expect(Math.hypot(x - 5, y - 5)).toBeCloseTo(1.5, 1);
  expect(y).toBeGreaterThan(5.7);
});

test('a tap places a door, and two fingers never do', async ({ page }) => {
  await openEditor(page);
  await room(page, 5, 5, 35, 25);
  await tool(page, 'door');
  const touch = (type, points) => page.evaluate(([kind, spots]) => {
    const svg = document.getElementById('floor-plan-group').ownerSVGElement;
    const list = spots.map(([x, y], identifier) => new Touch({ identifier, target: svg, clientX: x, clientY: y }));
    svg.dispatchEvent(new TouchEvent(kind, { bubbles: true, cancelable: true, touches: kind === 'touchend' ? [] : list, changedTouches: list }));
  }, [type, points]);
  const spot = await at(page, 12, 5), other = await at(page, 20, 5);
  await touch('touchstart', [spot]);
  await page.waitForTimeout(400); // held long enough for the press to begin
  await touch('touchstart', [spot, other]);
  await touch('touchend', [spot, other]);
  expect(await openingsPlaced(page)).toEqual([]);
  await expect(page.locator('.opening-preview')).toHaveCount(0);
  await touch('touchstart', [spot]);
  await touch('touchend', [spot]);
  expect((await openingsPlaced(page)).map((o) => [o.type, o.width])).toEqual([['door', 3]]);
  await expect(page.locator('.opening-preview')).toHaveCount(0);
});

/** A picture of a plan, 800 × 600, with a room from 100,100 to 700,400: twice as wide as it's deep. */
const TRACED = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600"><rect width="800" height="600" fill="#fff"/><rect x="100" y="100" width="600" height="300" fill="none" stroke="#111" stroke-width="8"/><path d="M400 100V400" stroke="#111" stroke-width="8"/><text x="380" y="80" font-size="28">24 ft</text></svg>`;
async function addPicture(page) {
  await page.locator('#import-floor-plan-input').setInputFiles({ name: 'plan.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(TRACED) });
  await expect(page.locator('#ref-scale-btn')).toBeVisible();
}
const picture = async (page) => (await state(page)).referenceImages[0];
/** Where a spot of the picture is on the screen. */
const inPicture = async (page, x, y) => { const b = await page.locator('.reference-image').boundingBox(); return [b.x + x / 800 * b.width, b.y + y / 600 * b.height]; };
const markWall = async (page) => { for (const x of [100, 700]) await page.mouse.click(...await inPicture(page, x, 100)); };
const realLength = page => page.locator('#image-scale-input');

test('one known length sets a traced image to scale, and undo takes it back', async ({ page }) => {
  const seen = await openEditor(page);
  await addPicture(page);
  const before = await picture(page);
  await page.locator('#ref-scale-btn').click();
  await expect(page.locator('#ref-scale-note')).toContainText('Click both ends');
  await expect(page.locator('#selection-info')).toHaveText('Mark a length you know');
  await markWall(page);
  await expect(realLength(page)).toBeFocused();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/scale.png` });
  await page.keyboard.type("24'");
  await page.keyboard.press('Enter');
  const after = await picture(page);
  // The room is 600 of the picture's 800: 24 ft makes the picture 32 × 24.
  expect(after.width / 50).toBeCloseTo(32, 0);
  expect(Math.abs(after.width / 50 - 32)).toBeLessThan(0.3); // to the nearest screen pixel
  expect(after.width / after.height).toBeCloseTo(before.width / before.height, 5);
  await expect(page.locator('#image-scale')).toBeHidden();
  await expect(page.locator('#measure-line')).toHaveCount(0);
  await expect(page.locator('#ref-scale-note')).toContainText('The image is');
  // All of it is in view, and a wall traced over it is as long as it says.
  const view = await page.locator('#layout-canvas-wrapper').boundingBox(), shown = await page.locator('.reference-image').boundingBox();
  expect(shown.x).toBeGreaterThanOrEqual(view.x);
  expect(shown.x + shown.width).toBeLessThanOrEqual(view.x + view.width);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/scaled.png` });
  await tool(page, 'wall');
  await markWall(page);
  expect(Math.abs((await wallLengths(page))[0] - 24)).toBeLessThan(0.4);
  await undo(page);
  await undo(page);
  expect(await picture(page)).toMatchObject({ x: before.x, y: before.y, width: before.width, height: before.height });
  expect(seen.errors).toEqual([]);
});

test('with Snap to image on, the marks land on the drawing itself', async ({ page }) => {
  await openEditor(page);
  await addPicture(page);
  await page.locator('#ref-trace-btn').click();
  await expect(page.locator('#ref-trace-btn')).toHaveAttribute('data-snap-enabled', 'true');
  await page.locator('#ref-scale-btn').click();
  for (const [x, y] of [[104, 104], [696, 97]]) await page.mouse.click(...await inPicture(page, x, y));
  await page.keyboard.type('24');
  await page.keyboard.press('Enter');
  expect(Math.abs((await picture(page)).width / 50 - 32)).toBeLessThan(0.1);
});

test('a length can be marked by dragging, marked again, and left alone', async ({ page }) => {
  await openEditor(page);
  await addPicture(page);
  const before = await picture(page);
  const start = page.locator('#ref-scale-btn');
  await start.click();
  const mark = async (x1, x2) => { await page.mouse.move(...await inPicture(page, x1, 400)); await page.mouse.down(); await page.mouse.move(...await inPicture(page, x2, 400), { steps: 4 }); await page.mouse.up(); };
  await mark(200, 300);
  await expect(realLength(page)).toBeVisible();
  // Nonsense, and sizes no plan has, change nothing.
  for (const [text, says] of [['long', 'isn’t a length'], ['9000', 'Check the length'], ['', 'isn’t a length']]) {
    await realLength(page).fill(text);
    await page.keyboard.press('Enter');
    await expect(page.locator('#image-scale-hint')).toContainText(says);
    await expect(realLength(page)).toHaveAttribute('aria-invalid', 'true');
  }
  await mark(100, 700); // over again
  await expect(realLength(page)).toHaveValue('');
  // The question goes along when the plan moves.
  const box = () => page.locator('#image-scale').boundingBox();
  const was = await box();
  await page.mouse.move(...await inPicture(page, 400, 500));
  await page.mouse.wheel(0, 60);
  await expect.poll(async () => (await box()).y).toBeLessThan(was.y - 20);
  for (const leave of [() => page.keyboard.press('Escape'), () => page.locator('#image-scale-cancel').click(), () => start.click(), () => tool(page, 'wall')]) {
    if (await page.locator('#image-scale').isHidden()) { await start.click(); await mark(100, 700); }
    await leave();
    await expect(page.locator('#image-scale')).toBeHidden();
    await expect(page.locator('#measure-line')).toHaveCount(0);
    await expect(start).toHaveAttribute('aria-pressed', 'false');
  }
  expect(await picture(page)).toEqual(before);
  // Removed while being marked, there's nothing left to mark.
  await start.click();
  await page.locator('#ref-delete-btn').click();
  await expect(page.locator('#selection-info')).toHaveText('');
});

test('scaling an image in meters leaves drawn walls alone, and says so', async ({ page }) => {
  await openEditor(page);
  await page.locator('.unit-control select').selectOption('m');
  await room(page, 2, 2, 6, 6);
  await addPicture(page);
  const walls = await wallLengths(page);
  await page.locator('#ref-scale-btn').click();
  await markWall(page);
  await expect(page.locator('#image-scale-hint')).toContainText('Walls you’ve drawn stay');
  await page.keyboard.type('7,5');
  await page.keyboard.press('Enter');
  expect(Math.abs((await picture(page)).width / 50 * 0.3048 - 10)).toBeLessThan(0.1);
  expect(await wallLengths(page)).toEqual(walls);
});

test('the tools stay in reach beside an image being traced', async ({ page }) => {
  await openEditor(page);
  await addPicture(page);
  for (const [width, height] of [[1440, 900], [1280, 640], [900, 800]]) {
    await page.setViewportSize({ width, height });
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/image-panel-${width}.png` });
    await page.locator('.floor-tool[data-tool="wall"]').click({ timeout: 3000 });
    await page.locator('#ref-delete-btn').click({ trial: true, timeout: 3000 });
    const inside = await page.locator('#ref-delete-btn').evaluate((el) => { const b = el.getBoundingClientRect(); return b.bottom <= innerHeight && b.right <= innerWidth; });
    expect(inside, `Remove Image at ${width}`).toBe(true);
  }
});

const pictureBox = async (page) => { const { x, y, width, height } = await picture(page); return { x, y, width, height }; };
/** The picture's sides on the screen. */
const sides = async (page) => { const b = await page.locator('.reference-image').boundingBox(); return { left: b.x, top: b.y, right: b.x + b.width, bottom: b.y + b.height, ratio: b.width / b.height }; };
const pull = async (page, x, y, dx, dy) => { await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx, y + dy, { steps: 5 }); await page.mouse.up(); };

test('an image\'s corner follows the mouse at any zoom, wherever it is grabbed, and undo takes it back', async ({ page }) => {
  const seen = await openEditor(page);
  await addPicture(page);
  await tool(page, 'select');
  await page.mouse.click(...await inPicture(page, 250, 250));
  for (const zoomed of [false, true]) {
    if (zoomed) {
      for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Zoom out' }).click();
      await page.locator('#ref-center-btn').click();
    }
    const handle = await page.locator('.scale-handle[data-scale-corner="se"]').boundingBox();
    expect(Math.abs(handle.width - 14), 'the same size on screen').toBeLessThan(3);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/image-handles-${zoomed}.png` });
    // From the middle of the handle, and from near its outer edge, where a second handle used to get in the way
    for (const off of [0, 5]) {
      const before = await pictureBox(page), was = await sides(page);
      await pull(page, handle.x + handle.width / 2 + off, handle.y + handle.height / 2 + off, -40, -30);
      const now = await sides(page);
      expect(Math.abs(now.right - was.right + 40)).toBeLessThan(2.5);
      expect(Math.abs(now.bottom - was.bottom + 30)).toBeLessThan(2.5);
      expect(Math.abs(now.left - was.left)).toBeLessThan(0.5);
      expect(now.ratio).toBeCloseTo(4 / 3, 2);
      await undo(page);
      expect(await pictureBox(page)).toEqual(before);
      await expect(page.locator('#ref-scale-note'), 'its panel stays open').toContainText('The image is');
      await redo(page);
      expect((await pictureBox(page)).width).toBeLessThan(before.width);
      await undo(page);
      await page.mouse.click(...await inPicture(page, 250, 250));
    }
  }
  expect(seen.errors).toEqual([]);
});

test('an image shrunk as far as it goes keeps its shape', async ({ page }) => {
  await openEditor(page);
  await addPicture(page);
  await tool(page, 'select');
  await page.mouse.click(...await inPicture(page, 250, 250));
  for (let i = 0; i < 3; i++) {
    const h = await page.locator('.scale-handle[data-scale-corner="se"]').boundingBox(), b = await sides(page);
    await pull(page, h.x + h.width / 2, h.y + h.height / 2, b.left - b.right - 60, b.top - b.bottom - 60);
  }
  const { width, height } = await pictureBox(page);
  expect(width / height).toBeCloseTo(4 / 3, 5);
  expect(height).toBeCloseTo(50, 3);
});

test('centering, fading and removing an image can each be undone in one step', async ({ page }) => {
  await openEditor(page);
  await addPicture(page);
  await tool(page, 'select');
  await pull(page, ...await inPicture(page, 250, 250), 90, 60);
  const start = await picture(page);
  await page.locator('#ref-center-btn').click();
  const plan = await page.locator('#layout-canvas-wrapper').boundingBox(), b = await sides(page);
  expect(Math.abs((b.left + b.right) / 2 - plan.x - plan.width / 2)).toBeLessThan(2);
  expect(Math.abs((b.top + b.bottom) / 2 - plan.y - plan.height / 2)).toBeLessThan(2);
  await page.locator('#ref-center-btn').click(); // already there: nothing to undo
  await page.locator('#ref-opacity').scrollIntoViewIfNeeded();
  const slider = await page.locator('#ref-opacity').boundingBox();
  await pull(page, slider.x + slider.width / 2, slider.y + slider.height / 2, slider.width / 3, 0);
  expect((await picture(page)).opacity).toBeGreaterThan(0.7);
  await tool(page, 'select');
  await page.mouse.click(...await inPicture(page, 250, 250));
  await page.locator('#ref-delete-btn').click();
  expect((await state(page)).referenceImages).toEqual([]);
  await expect(page.locator('.scale-handle-group')).toHaveCount(0);
  await undo(page);
  expect((await picture(page)).opacity).toBeGreaterThan(0.7);
  await expect(page.locator('.reference-image')).toHaveCount(1);
  await undo(page);
  expect((await picture(page)).opacity).toBe(0.5);
  expect((await picture(page)).x).not.toBe(start.x);
  await undo(page);
  expect(await picture(page)).toMatchObject({ x: start.x, y: start.y });
  await redo(page); await redo(page); await redo(page);
  expect((await state(page)).referenceImages).toEqual([]);
});

test('selecting everything on a plan with only an image shows its handles', async ({ page }) => {
  await openEditor(page);
  await addPicture(page);
  await tool(page, 'select');
  await page.keyboard.press('ControlOrMeta+a');
  await expect(page.locator('.scale-handle')).toHaveCount(4);
});

/** One room, 10 × 8 ft from 5,5, with a door, a window, a bed, a name and a floor. */
const BEDROOM = {
  corners: [{ id: 'a', x: 250, y: 250 }, { id: 'b', x: 750, y: 250 }, { id: 'c', x: 750, y: 650 }, { id: 'd', x: 250, y: 650 }],
  walls: [
    { id: 'n', startId: 'a', endId: 'b', openings: [{ id: 'w1', type: 'window', position: 0.5, width: 200 }] }, { id: 'e', startId: 'b', endId: 'c', openings: [] },
    { id: 's', startId: 'c', endId: 'd', openings: [{ id: 'd1', type: 'door', position: 0.3, width: 150, swingRight: true }], thickness: 25 }, { id: 'w', startId: 'd', endId: 'a', openings: [] },
  ],
  labels: [], furniture: [piece('bed', 6, 6, 5, 6.5)], roomNames: { 'room-500-450': 'Bedroom' }, roomFinishes: { 'room-500-450': { floor: 'oak' } },
};
const spots = async (page) => (await state(page)).corners.map((c) => [+(c.x / 50).toFixed(3), +(c.y / 50).toFixed(3)]);

test('arrow keys move what is selected, a run of them is one undo step, and they leave other controls alone', async ({ page }) => {
  const seen = await openEditor(page);
  await load(page, BEDROOM);
  await tool(page, 'select');
  await click(page, 8, 9);
  const bed = async () => { const { x, y } = (await state(page)).furniture[0]; return [+(x / 50).toFixed(3), +(y / 50).toFixed(3)]; };
  const home = await bed();
  for (const key of ['ArrowRight', 'ArrowRight', 'ArrowDown', 'Shift+ArrowRight']) await page.keyboard.press(key);
  expect(await bed()).toEqual([home[0] + 1.5, home[1] + 0.25]);
  await page.waitForTimeout(1100);
  await page.keyboard.press('ArrowLeft');
  await undo(page);
  expect(await bed()).toEqual([home[0] + 1.5, home[1] + 0.25]);
  await undo(page);
  expect(await bed()).toEqual(home);
  // Nothing selected, nothing moves; off the grid, an inch at a time.
  await page.keyboard.press('ArrowRight');
  expect(await bed()).toEqual(home);
  await page.locator('#snap-to-grid').uncheck();
  await click(page, 8, 9);
  await page.keyboard.press('ArrowRight');
  expect((await bed())[0]).toBeCloseTo(home[0] + 1 / 12, 2);
  // Behind an open window, the plan stays put.
  await page.getByRole('button', { name: /^Open My layouts/ }).click();
  await expect(page.locator('#my-layouts-panel')).toBeVisible();
  const still = await bed();
  await page.keyboard.press('ArrowRight');
  expect(await bed()).toEqual(still);
  await page.locator('#my-layouts-panel').getByRole('button', { name: /close/i }).first().click();
  // The units list uses the arrows itself.
  const before = await bed();
  await page.locator('.unit-control select').focus();
  await page.keyboard.press('ArrowDown');
  expect(await bed()).toEqual(before);
  expect(seen.errors).toEqual([]);
});

test('a clicked room is duplicated whole, beside the first, and one undo removes it', async ({ page }) => {
  const seen = await openEditor(page);
  await load(page, BEDROOM);
  await tool(page, 'select');
  await click(page, 13.5, 11);
  await expect(page.locator('#room-panel')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+d');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/room-copy.png` });
  const s = await state(page);
  expect([s.corners.length, s.walls.length, s.furniture.length]).toEqual([8, 8, 2]);
  expect(s.corners.slice(4).map((c) => [c.x / 50, c.y / 50])).toEqual([[17, 5], [27, 5], [27, 13], [17, 13]]);
  expect(s.furniture[1].x - s.furniture[0].x).toBe(600);
  const copy = s.walls.slice(4), ids = s.walls.flatMap((w) => [w.id, ...w.openings.map((o) => o.id)]);
  expect(copy.map((w) => w.openings.map((o) => [o.type, o.width, o.position]))).toEqual([[['window', 200, 0.5]], [], [['door', 150, 0.3]], []]);
  expect(copy[2]).toMatchObject({ thickness: 25, openings: [{ swingRight: true }] });
  expect(new Set(ids).size).toBe(ids.length);
  expect(Object.values(s.roomNames)).toEqual(['Bedroom', 'Bedroom']);
  expect(Object.values(s.roomFinishes)).toEqual([{ floor: 'oak' }, { floor: 'oak' }]);
  expect(await areas(page)).toHaveLength(2);
  await undo(page);
  expect((await state(page)).walls).toHaveLength(4);
  expect((await state(page)).furniture).toHaveLength(1);
  await redo(page);
  // Copy, delete, paste: back where it was. A third finds room of its own.
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+c');
  await page.keyboard.press('Delete');
  expect((await state(page)).walls).toHaveLength(0);
  await page.keyboard.press('ControlOrMeta+v');
  expect((await state(page)).corners.map((c) => c.x / 50)).toContain(5);
  await page.keyboard.press('ControlOrMeta+v');
  expect(await areas(page)).toHaveLength(4);
  expect(seen.errors).toEqual([]);
});

test('a copied room moved against the first shares its wall once let go, and stays whole until then', async ({ page }) => {
  await openEditor(page);
  await load(page, BEDROOM);
  await tool(page, 'select');
  await click(page, 13.5, 11);
  await page.keyboard.press('ControlOrMeta+d');
  // Two feet left with the keys, past the wall and back: still one piece
  for (const key of ['Shift+ArrowLeft', 'Shift+ArrowLeft', 'Shift+ArrowLeft', 'Shift+ArrowRight']) await page.keyboard.press(key);
  await page.keyboard.press('Escape');
  let s = await state(page);
  expect([s.corners.length, s.walls.length]).toEqual([6, 7]);
  expect(await areas(page)).toEqual(['80 sq ft', '80 sq ft']);
  await undo(page); // the nudges and the joining
  s = await state(page);
  expect([s.corners.length, s.walls.length]).toEqual([8, 8]);
  // The same by dragging, letting go by clicking elsewhere
  await drag(page, 16, 4, 28, 14);
  await drag(page, 22, 9, 20, 9);
  await click(page, 40, 25);
  s = await state(page);
  expect([s.corners.length, s.walls.length]).toEqual([6, 7]);
  expect(await areas(page)).toHaveLength(2);
});

test('one wall is copied with its door, a door goes beside itself, and a full wall says so', async ({ page }) => {
  await openEditor(page);
  await load(page, BEDROOM);
  await tool(page, 'select');
  await click(page, 7, 13);
  await expect(page.locator('#property-item-name')).toHaveText('Wall');
  await expect(page.locator('#duplicate-selection-btn')).toBeVisible();
  await expect(page.locator('#mirror-selection-btn')).toBeHidden();
  await page.locator('#duplicate-selection-btn').click();
  let s = await state(page);
  expect(s.walls).toHaveLength(5);
  expect(s.walls[4].openings.map((o) => o.type)).toEqual(['door']);
  await undo(page);
  await click(page, 12, 13); // the door
  await expect(page.locator('#property-item-name')).toHaveText('Door');
  await page.keyboard.press('ControlOrMeta+d');
  s = await state(page);
  const [a, b] = s.walls[2].openings;
  expect(Math.abs(a.position - b.position) * 500).toBeCloseTo(175, 3); // its width and half a foot
  await page.keyboard.press('ControlOrMeta+d');
  await page.keyboard.press('ControlOrMeta+d');
  await expect(page.getByText('no room for another one')).toBeVisible();
});

test('a curved wall keeps its bend when it is moved or copied', async ({ page }) => {
  await openEditor(page);
  await load(page, { corners: [{ id: 'a', x: 250, y: 250 }, { id: 'b', x: 750, y: 250 }], walls: [{ id: 'w', startId: 'a', endId: 'b', openings: [], control: { x: 500, y: 500 } }], labels: [], furniture: [] });
  await tool(page, 'select');
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('ControlOrMeta+d');
  const { corners, walls } = await state(page);
  const spot = Object.fromEntries(corners.map((c) => [c.id, c]));
  expect(walls).toHaveLength(2);
  expect(corners[0].y).toBe(300);
  for (const w of walls) expect([w.control.x - spot[w.startId].x, w.control.y - spot[w.startId].y]).toEqual([250, 250]);
});

test('a traced image has no rotate handle, since images do not turn', async ({ page }) => {
  await openEditor(page);
  await addPicture(page);
  await tool(page, 'select');
  await page.mouse.click(...await inPicture(page, 250, 250));
  await expect(page.locator('.scale-handle')).toHaveCount(4);
  await expect(page.locator('.selection-rotation-handle')).toHaveCount(0);
});

// ── PDF to scale ─────────────────────────────────────────────────────────

/** Export the PDF and read it back: each page's size, words and straight lines, in points from the bottom left. */
async function exportPdf(page, paper, { button = '#export-pdf-btn', name = 'floor-plan.pdf' } = {}) {
  await page.locator('#layout-export-btn').click();
  if (paper) await page.locator('#export-paper').selectOption(paper);
  const download = page.waitForEvent('download');
  await page.locator(button).click();
  return readPdf(await download, name);
}
/** What's on each page of a PDF that was downloaded. */
async function readPdf(file, name) {
  expect(file.suggestedFilename()).toBe(name);
  const bytes = await readFile(await file.path());
  if (process.env.SHOTS) await file.saveAs(`${process.env.SHOTS}/pdf-${test.info().title.replace(/\W+/g, '-').slice(0, 40)}.pdf`);
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const sheet = await pdf.getPage(i), [,, width, height] = sheet.view;
    const words = (await sheet.getTextContent()).items.map((t) => ({ text: t.str, x: t.transform[4], y: t.transform[5] })).filter((t) => t.text.trim());
    for (const w of words) {
      expect(w.x, w.text).toBeGreaterThan(0); expect(w.x, w.text).toBeLessThan(width);
      expect(w.y, w.text).toBeGreaterThan(0); expect(w.y, w.text).toBeLessThan(height);
    }
    pages.push({ width, height, words: words.map((w) => w.text), spots: words });
  }
  return { bytes, text: bytes.toString('latin1'), pages };
}
/** How long the walls (lines this thick) are on paper, longest first. */
const thickLines = (text, width) => [...text.matchAll(/RG ([\d.]+) w[^\n]*\n([\d.]+) ([\d.]+) m\n([\d.]+) ([\d.]+) l\nS/g)]
  .filter((m) => Math.abs(m[1] - width) < 0.01).map((m) => Math.hypot(m[4] - m[2], m[5] - m[3])).sort((a, b) => b - a);

test('the PDF has a page for each floor, drawn to a scale you can measure', async ({ page }) => {
  const seen = await openEditor(page);
  await load(page, { ...HOUSE, roomNames: {}, labels: [{ id: 'l1', x: 900, y: 1000, text: 'Lounge' }] });
  await goTo(page, '2nd floor');
  const before = await state(page);
  const { pages, text } = await exportPdf(page);
  expect(pages.map((p) => [p.width, p.height])).toEqual([[792, 612], [792, 612], [792, 612]]); // and the doors and windows
  const [first, second] = pages;
  // 30 ft and its lengths fit Letter at 1/4 inch to a foot: 18 points
  expect(first.words).toContain('Scale 1/4" = 1\'-0"');
  expect(second.words).toContain('Scale 1/4" = 1\'-0"');
  const long = thickLines(text, 18 * 4.5 / 12);
  expect(long.slice(0, 2).map(Math.round)).toEqual([18 * 18, 18 * 18]);
  expect(first.words).toEqual(expect.arrayContaining(['1st floor', 'Page 1 of 3', 'Lounge', "18' × 14'", '252 sq ft', "12' × 14'", "30'", 'UP']));
  expect(first.words.filter((w) => w === 'Lounge')).toHaveLength(1);
  expect(second.words).toEqual(expect.arrayContaining(['2nd floor', 'Page 2 of 3']));
  expect(text).toContain('/PrintScaling /None');
  // Looking at every floor leaves the plan, and the floor on screen, as they were.
  await expect(page.locator('#floors-current')).toHaveText('2nd floor');
  const same = (s) => JSON.parse(JSON.stringify(s, (k, v) => (k === 'wallIds' ? undefined : v)));
  expect(same(await state(page))).toEqual(same(before));
  expect(seen.errors).toEqual([]);
});

test('the PDF follows the units and the paper chosen, and spells names in any language', async ({ page }) => {
  const seen = await openEditor(page);
  await load(page, HOME);
  await page.locator('#layout-export-btn').click();
  await expect(page.locator('#export-paper')).toHaveValue('letter');
  await page.keyboard.press('Escape');
  await load(page, { ...HOME, unit: 'm', labels: [{ id: 'l1', x: 900, y: 1000, text: '居間 🛋' }] });
  await page.locator('#layout-canvas-wrapper').click({ position: { x: 60, y: 60 } });
  await page.locator('#export-opening-sizes').evaluate((el) => { el.checked = false; });
  const a4 = await exportPdf(page);
  await expect(page.locator('#export-paper')).toHaveValue('a4');
  expect(a4.pages.map((p) => [Math.round(p.width), Math.round(p.height)])).toEqual([[842, 595]]);
  expect(a4.pages[0].words).toEqual(expect.arrayContaining(['Scale 1:50', '5.49m × 4.27m', '23.4 sq m']));
  expect(a4.pages[0].words.join()).not.toContain('Page');
  expect(a4.text).toContain('/ImageMask true');
  const a3 = await exportPdf(page, 'a3');
  expect([a3.pages[0].width, a3.pages[0].height].map(Math.round)).toEqual([1191, 842]);
  expect(a3.pages[0].words).toContain('Scale 1:50'); // 9.14 m at 1:25 is a little too wide
  expect(seen.errors).toEqual([]);
});

test('every kind of door is in the PDF, in a wall and standing free, with the lengths clear of it', async ({ page }) => {
  await openEditor(page);
  const kinds = [{}, { double: true }, { kind: 'sliding' }, { kind: 'pocket' }, { kind: 'bifold' }, { kind: 'open' }];
  // Two rooms, one above the other: doors along the top opening out, and along the middle wall opening down
  const doors = (id, more) => kinds.map((k, i) => ({ id: `${id}${i}`, type: 'door', position: (i + 0.6) / 6, width: 200, ...k, ...more }));
  await load(page, {
    corners: [[500, 500], [2900, 500], [2900, 1000], [500, 1000], [2900, 1500], [500, 1500]].map(([x, y], i) => ({ id: `c${i}`, x, y })),
    walls: [['t', 0, 1, doors('t')], ['r', 1, 2], ['m', 3, 2, doors('m', { swingInvert: true })], ['l', 3, 0], ['r2', 2, 4], ['b', 4, 5], ['l2', 5, 3]].map(([id, a, b, openings = []]) => ({ id, startId: `c${a}`, endId: `c${b}`, openings })),
    freeformOpenings: kinds.map((k, i) => ({ id: `f${i}`, type: 'door', start: { x: 600 + i * 400, y: 1350 }, end: { x: 750 + i * 400, y: 1350 }, ...k })),
  });
  const { text } = await exportPdf(page), pt = 9 / 50; // 1/8 inch to a foot
  const shapes = [...text.matchAll(/^q ([^\n]*)\n([\s\S]*?) ?\bQ$/gm)].map(([, how, path]) => {
    const spots = [...path.matchAll(/(-?[\d.]+) (-?[\d.]+)(?= (?:-?[\d.]+ |[mlc]\b))/g)].map((m) => [+m[1], +m[2]]);
    const [xs, ys] = [0, 1].map((i) => spots.map((p) => p[i]));
    return { dashed: / d /.test(how), stroked: / RG /.test(how), brown: /0\.545 0\.271 0\.075 RG/.test(how), curved: / c$/m.test(path), points: spots.length, wide: Math.max(...xs) - Math.min(...xs), tall: Math.max(...ys) - Math.min(...ys) };
  });
  const near = (a, b) => Math.abs(a - b) < 0.6, brown = shapes.filter((s) => s.brown);
  // A swing or a pair of them for each door that has one: two rows in walls, one standing free
  expect(brown.filter((s) => s.curved)).toHaveLength(6);
  // An opening is dashed all round, in a wall as much as out of one
  const open = brown.filter((s) => s.dashed && !s.curved);
  expect(open.map((s) => Math.round(s.wide / pt)).sort()).toEqual([150, 200, 200]);
  // Leaves: 1 swinging, 2 double, 2 sliding, 1 pocket, and 4 bifold, or 2 when it's narrow
  expect(brown.filter((s) => !s.dashed && s.points === 2 && !(s.tall === 0 && near(s.wide, 150 * pt)))).toHaveLength(10 + 10 + 8);
  // The length over the top wall is beyond the widest swing, 4 ft
  const over = [...text.matchAll(/ ([\d.]+) ([\d.]+) Tm <343827>/g)].map((m) => +m[2]);
  expect(Math.max(...over) - Math.min(...over)).toBeGreaterThan((20 + 4) * 9 + 8);
});

test('the PDF numbers every door and window and lists their sizes, unless it’s turned off', async ({ page }) => {
  const seen = await openEditor(page);
  // Four rooms, with doors and windows in outside and inside walls, some opening out
  const corners = [[500, 500], [1200, 500], [1900, 500], [500, 1100], [1200, 1100], [1900, 1100], [500, 1700], [1200, 1700], [1900, 1700]].map(([x, y], i) => ({ id: `c${i}`, x, y }));
  const wall = (a, b, ...openings) => ({ id: `w${a}${b}`, startId: `c${a}`, endId: `c${b}`, openings: openings.map((o, i) => ({ id: `o${a}${b}${i}`, position: 0.5, ...o })) });
  const door = (width, more) => ({ type: 'door', width, ...more }), window = (width, more) => ({ type: 'window', width, height: 250, sill: 100, ...more });
  await load(page, {
    corners,
    walls: [
      wall(0, 1, window(200)), wall(1, 2, door(300, { kind: 'sliding' })), wall(3, 4, door(125, { position: 0.3 }), door(125, { position: 0.7, swingInvert: true })), wall(4, 5, door(250, { kind: 'open' })), wall(6, 7, door(150, { swingInvert: true, position: 0.3 }), window(150, { position: 0.7 })), wall(7, 8, { type: 'garage', width: 450 }),
      wall(0, 3, window(150)), wall(3, 6, window(150)), wall(1, 4, door(125, { kind: 'pocket' })), wall(4, 7, door(200, { kind: 'bifold' })), wall(2, 5, window(200)), wall(5, 8, door(150)),
    ],
    freeformOpenings: [{ id: 'f', type: 'window', start: { x: 700, y: 1400 }, end: { x: 900, y: 1400 } }],
    labels: [{ id: 'l', x: 850, y: 800, text: 'Kitchen' }],
  });
  const marks = (p) => p.words.filter((w) => /^[DOWG]\d+$/.test(w));
  await page.locator('#layout-export-btn').click();
  await page.locator('#export-opening-sizes').uncheck();
  await page.locator('#layout-export-btn').click();
  const without = (await exportPdf(page)).pages;
  expect(without).toHaveLength(1);
  expect(marks(without[0])).toEqual([]);
  await page.locator('#layout-export-btn').click();
  await page.locator('#export-opening-sizes').check();
  await page.locator('#layout-export-btn').click();
  const { pages } = await exportPdf(page);
  expect(pages).toHaveLength(2);
  const [plan, table] = pages;
  expect(marks(plan)).toHaveLength(15);
  expect(marks(table)).toEqual(['D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'O1', 'W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'G1']);
  expect([...marks(plan)].sort()).toEqual([...marks(table)].sort());
  expect(table.words).toEqual(expect.arrayContaining(['Doors and windows', 'Sliding door', "6'", 'Pocket door', "2' 6\"", 'Bifold door', 'Opening', "5'", 'Garage door', "9'"]));
  // No number is on another word
  for (const [i, a] of plan.spots.entries()) if (/^[DOWG]\d+$/.test(a.text)) for (const [j, b] of plan.spots.entries()) if (i !== j) expect(Math.abs(a.x - b.x) > 8 || Math.abs(a.y - b.y) > 6, `${a.text} and ${b.text}`).toBe(true);
  expect(seen.errors).toEqual([]);
});

for (const [width, height] of [[667, 320], [844, 390]]) test(`everything in the export menu can be reached on a phone held sideways, ${width} wide`, async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await openEditor(page);
  await page.setViewportSize({ width, height });
  await page.reload();
  await ready(page);
  await load(page, square());
  await page.locator('#layout-export-btn').tap();
  const box = await page.locator('#export-menu').boundingBox();
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(height);
  await shot(page, `export-menu-sideways-${width}`);
  await page.locator('#export-opening-sizes').tap();
  await expect(page.locator('#export-opening-sizes')).not.toBeChecked();
  await expect(page.locator('#export-menu')).toBeVisible();
  await page.locator('#generate-3d-room-btn').scrollIntoViewIfNeeded();
  await expect(page.locator('#generate-3d-room-btn')).toBeInViewport({ ratio: 1 });
  await context.close();
});

test('an empty plan says what to do instead of making a PDF', async ({ page }) => {
  await openEditor(page);
  await page.locator('#layout-export-btn').click();
  await page.locator('#export-pdf-btn').click();
  await expect(page.locator('#export-message')).toContainText('Draw a wall first');
});

test('a harder plan still reads on paper: angles, a curve, small rooms and turned furniture', async ({ page }) => {
  const seen = await openEditor(page);
  const points = [[0, 0], [1200, 0], [2000, 0], [2400, 500], [2400, 1400], [1200, 1400], [0, 1400], [1200, 600], [1450, 1400], [1450, 1100], [1200, 1100]];
  await load(page, {
    corners: points.map(([x, y], i) => ({ id: `c${i}`, x: x + 300, y: y + 300, wallIds: [] })),
    walls: [
      [0, 1], [1, 2, { openings: [{ id: 'g', type: 'garage', position: 0.5, width: 400 }] }], [2, 3], [3, 4], [4, 8], [8, 5], [5, 6, { openings: [{ id: 'd', type: 'door', position: 0.4, width: 150, swingInvert: true, swingRight: true }] }],
      [6, 0, { control: { x: 0, y: 1000 } }], [1, 7], [7, 10], [10, 5], [10, 9], [9, 8],
    ].map(([a, b, more = {}], i) => ({ id: `w${i}`, startId: `c${a}`, endId: `c${b}`, openings: [], ...more })),
    furniture: [{ id: 'f', typeId: 'sofa', name: 'Sofa', x: 700, y: 700, width: 350, height: 150, rotation: 30 }, { id: 's', typeId: 'stairs', name: 'Stairs', x: 1900, y: 1000, width: 150, height: 500, rotation: 90 }],
    freeformOpenings: [{ id: 'ff', type: 'door', start: { x: 2300, y: 900 }, end: { x: 2300, y: 1050 } }],
    labels: [{ id: 'l1', x: 700, y: 600, text: 'Living room' }, { id: 'l2', x: 1600, y: 1550, text: 'WC' }, { id: 'l3', x: 1750, y: 700, text: 'Kitchen and dining' }, { id: 'l4', x: 1700, y: 600, text: 'Sloped ceiling' }],
  });
  const { pages: [sheet], text } = await exportPdf(page);
  expect(sheet.words).toEqual(expect.arrayContaining(['WC', "5' × 6'", '30 sq ft', 'Living room', 'Kitchen and dining', 'Sloped ceiling', "12' 10\"", "51'"])); // 48' and the 3' its left side bows out
  expect(text).not.toMatch(/NaN|undefined|Infinity/);
  await page.locator('#layout-export-btn').click();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/export-menu.png` });
  for (const width of [390, 375, 320]) {
    await page.setViewportSize({ width, height: 740 });
    await page.waitForTimeout(400); // the header settles
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/export-menu-${width}.png` });
    for (const id of ['#export-paper', '#export-pdf-btn', '#generate-3d-room-btn']) await expect(page.locator(id)).toBeInViewport({ ratio: 1 });
    const box = await page.locator('#export-menu').boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
  }
  expect(seen.errors).toEqual([]);
});

// ── Straightening a scan ─────────────────────────────────────────────────

/** TRACED, turned clockwise on a gray table, as a photo of it would be. */
const crooked = (degrees) => TRACED.replace(/<rect width="800" height="600" fill="#fff"\/>/, `<rect width="800" height="600" fill="#d8d4cc"/><g transform="rotate(${degrees} 400 250)">`).replace('</svg>', '</g></svg>');
/** As a drawing, which is only traced: nothing is done to it unasked. */
const addCrookedDrawing = async (page, degrees, svg = crooked(degrees)) => {
  await page.locator('#import-floor-plan-input').setInputFiles({ name: 'plan.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(svg.replace('width="800" height="600"', 'width="1600" height="1200"')) });
  await expect(page.locator('#ref-straighten-btn')).toBeVisible();
};
/** As a real photo, a JPEG: it's turned into a plan. */
const addCrooked = async (page, degrees, svg = crooked(degrees)) => {
  const jpeg = await page.evaluate(async (text) => {
    const img = new Image();
    img.src = `data:image/svg+xml;base64,${btoa(text)}`;
    await img.decode();
    const sheet = Object.assign(document.createElement('canvas'), { width: 1600, height: 1200 });
    sheet.getContext('2d').drawImage(img, 0, 0, 1600, 1200);
    return sheet.toDataURL('image/jpeg', 0.85).split(',')[1];
  }, svg);
  await page.locator('#import-floor-plan-input').setInputFiles({ name: 'plan.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(jpeg, 'base64') });
  await expect(page.locator('#ref-straighten-btn')).toBeVisible();
};
/** How far off level the walls in the picture are now, by the app's own measure. */
const tiltNow = (page, dataUrl) => page.evaluate(async (src) => {
  const { findTilt } = await import('/src/straighten.js');
  const img = new Image();
  img.src = src;
  await img.decode();
  const width = 900, height = Math.round(900 * img.naturalHeight / img.naturalWidth), ctx = Object.assign(document.createElement('canvas'), { width, height }).getContext('2d');
  ctx.drawImage(img, 0, 0, width, height);
  return findTilt(ctx.getImageData(0, 0, width, height));
}, dataUrl);

test('a crooked drawing is noticed when it’s added, straightened in one click, and undo takes it back', async ({ page }) => {
  const seen = await openEditor(page);
  await addCrookedDrawing(page, 4);
  const toast = page.locator('.toast');
  await expect(toast).toContainText('This image looks 4.0° crooked.');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/crooked.png` });
  const before = await picture(page);
  await toast.getByRole('button', { name: 'Straighten' }).click();
  await expect(toast).toContainText('Straightened by 4.0°.');
  const after = await picture(page);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/straightened.png` });
  expect(Math.abs(await tiltNow(page, after.dataUrl))).toBeLessThan(0.1);
  // Bigger, to hold its corners, about the same middle and at the same scale
  expect(after.x + after.width / 2).toBeCloseTo(before.x + before.width / 2, 3);
  expect(after.y + after.height / 2).toBeCloseTo(before.y + before.height / 2, 3);
  expect(after.width).toBeCloseTo(before.width * Math.cos(4 * Math.PI / 180) + before.height * Math.sin(4 * Math.PI / 180), -0.5);

  await page.locator('#ref-straighten-btn').click();
  await expect(toast).toContainText('already straight');
  await page.locator('#ref-image-tips-toggle').click();
  for (const id of ['#ref-straighten-btn', '#ref-turn-btn', '#ref-level-btn']) {
    await page.locator(id).scrollIntoViewIfNeeded();
    expect(await page.locator(id).evaluate((el) => el.scrollWidth <= el.clientWidth), `${id} shows all its words`).toBe(true);
  }
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/straighten-panel.png` });
  await undo(page);
  expect(await picture(page)).toEqual(before);
  await expect(page.locator('.reference-image')).toHaveCount(1);
  await redo(page);
  expect((await picture(page)).dataUrl).toBe(after.dataUrl);
  expect(seen.errors).toEqual([]);
});

test('a straight drawing is added without a word, and Snap to image follows one that’s turned', async ({ page }) => {
  await openEditor(page);
  await addCrookedDrawing(page, 0);
  await page.waitForTimeout(800);
  await expect(page.locator('.toast')).toHaveCount(0);
  await page.locator('#ref-trace-btn').click();
  await expect(page.locator('#ref-trace-btn')).toHaveAttribute('data-snap-enabled', 'true');
  const before = await picture(page);
  await page.locator('#ref-turn-btn').click();
  await expect.poll(async () => (await picture(page)).width).toBeCloseTo(before.height, 3);
  const after = await picture(page);
  expect(after.height).toBeCloseTo(before.width, 3);
  await expect(page.locator('#ref-trace-btn')).toHaveAttribute('data-snap-enabled', 'true');
  await expect.poll(async () => (await picture(page)).snapData?.naturalWidth).toBe(1800); // a drawing is redrawn sharper
});

test('a wall marked by hand straightens a drawing, and drawn walls stay put', async ({ page }) => {
  const seen = await openEditor(page);
  await room(page, 2, 2, 6, 6);
  const walls = await wallLengths(page);
  await addCrookedDrawing(page, -6);
  await page.locator('#ref-level-btn').click();
  await expect(page.locator('#ref-scale-note')).toContainText('should be level or upright');
  await expect(page.locator('#ref-level-btn')).toHaveAttribute('aria-pressed', 'true');
  // An upright wall: the middle one, from (400, 100) to (400, 400), turned about (400, 250)
  const lean = 6 * Math.PI / 180;
  for (const along of [-150, 150]) await page.mouse.click(...await inPicture(page, 400 + Math.sin(lean) * along, 250 + Math.cos(lean) * along));
  await expect(page.locator('.toast')).toContainText(/Straightened by [56]\.\d°\. Walls you’ve drawn stay/);
  expect(Math.abs(await tiltNow(page, (await picture(page)).dataUrl))).toBeLessThan(0.4);
  await expect(page.locator('#measure-line')).toHaveCount(0);
  await expect(page.locator('#ref-level-btn')).toHaveAttribute('aria-pressed', 'false');
  expect(await wallLengths(page)).toEqual(walls);
  // Setting the scale still asks for a length.
  await page.locator('#ref-level-btn').click();
  await page.locator('#ref-scale-btn').click();
  await expect(page.locator('#ref-level-btn')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#ref-scale-note')).toContainText('a length you know');
  expect(seen.errors).toEqual([]);
});

test('a drawing with nothing straight in it offers marking a wall', async ({ page }) => {
  await openEditor(page);
  await addCrookedDrawing(page, 0, '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="#eee"/><circle cx="400" cy="300" r="200" fill="#777"/></svg>');
  await page.locator('#ref-straighten-btn').click();
  await expect(page.locator('.toast')).toContainText('No straight lines were found');
  await page.locator('.toast').getByRole('button', { name: 'Mark a wall' }).click();
  await expect(page.locator('#ref-level-btn')).toHaveAttribute('aria-pressed', 'true');
});

test('on a phone, a crooked drawing can be straightened as it’s added', async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const seen = await openEditor(page);
  await page.setViewportSize({ width: 375, height: 740 });
  await page.locator('#import-floor-plan-input').setInputFiles({ name: 'plan.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(crooked(-3)) });
  const offer = page.locator('.toast').getByRole('button', { name: 'Straighten' });
  await expect(offer).toBeInViewport({ ratio: 1 });
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/crooked-phone.png` });
  await offer.tap();
  await expect(page.locator('.toast')).toContainText('Straightened by 3.0°.');
  expect(Math.abs(await tiltNow(page, (await picture(page)).dataUrl))).toBeLessThan(0.1);
  expect(seen.errors).toEqual([]);
  await context.close();
});

// ── Tracing an image on a phone ──────────────────────────────────────────

async function phone(browser, width = 375, height = 740) {
  const context = await browser.newContext({ hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const seen = await openEditor(page);
  await page.setViewportSize({ width, height });
  await page.reload();
  await ready(page);
  return { context, page, seen };
}
/** Fingers on the plan: 'touchstart' | 'touchmove' | 'touchend', and where each one is. */
const fingers = (page, type, points) => page.evaluate(([kind, spots]) => {
  const svg = document.getElementById('layout-svg');
  const list = spots.map(([x, y], identifier) => new Touch({ identifier, target: svg, clientX: x, clientY: y }));
  svg.dispatchEvent(new TouchEvent(kind, { bubbles: true, cancelable: true, touches: kind === 'touchend' ? [] : list, changedTouches: list }));
}, [type, points]);
const slide = async (page, from, to, hold) => {
  await fingers(page, 'touchstart', [from]);
  for (let i = 1; i <= 5; i++) await fingers(page, 'touchmove', [from.map((v, j) => v + (to[j] - v) * i / 5)]);
  await hold?.();
  await fingers(page, 'touchend', [to]);
};
/** One slim row over the plan, with its Cancel inside. */
const slimBar = async (page) => {
  const bar = await page.locator('#measure-bar').boundingBox(), cancel = await page.locator('#measure-bar-cancel').boundingBox();
  expect(bar.height).toBeLessThan(66);
  expect(cancel.x + cancel.width).toBeLessThanOrEqual(bar.x + bar.width);
  expect(cancel.width).toBeLessThan(120);
  await page.locator('#measure-bar-cancel').click({ trial: true, position: { x: cancel.width - 4, y: cancel.height / 2 } }); // nothing lies over it
};
const shot = (page, name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });

test('on a phone an image lands in view, and its scale is set with a finger', async ({ browser }) => {
  const { context, page, seen } = await phone(browser);
  await expect(page.locator('#image-tools-toggle')).toBeHidden();
  await page.locator('#import-floor-plan-input').setInputFiles({ name: 'plan.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(TRACED) });
  const toast = page.locator('.toast');
  await expect(toast).toContainText('Image added');
  const view = await page.locator('#layout-canvas-wrapper').boundingBox(), shown = await page.locator('.reference-image').boundingBox();
  for (const [at, size] of [['x', 'width'], ['y', 'height']]) {
    expect(shown[at]).toBeGreaterThanOrEqual(view[at]);
    expect(shown[at] + shown[size]).toBeLessThanOrEqual(view[at] + view[size]);
  }
  expect(shown.width).toBeGreaterThan(view.width * 0.7);

  await toast.getByRole('button', { name: 'Set scale' }).tap();
  await expect(page.locator('#measure-bar')).toContainText('Drag along a length you know');
  await slimBar(page);
  await shot(page, 'phone-measure');
  const [from, to] = [await inPicture(page, 100, 100), await inPicture(page, 700, 100)];
  await slide(page, from, to, async () => {
    const loupe = await page.locator('#touch-loupe').boundingBox();
    expect(loupe.x).toBeGreaterThanOrEqual(view.x);
    expect(loupe.x + loupe.width).toBeLessThanOrEqual(view.x + view.width);
    expect(to[0] > loupe.x && to[0] < loupe.x + loupe.width && to[1] > loupe.y && to[1] < loupe.y + loupe.height, 'the finger covers it').toBe(false);
    await shot(page, 'phone-loupe');
  });
  await expect(page.locator('#touch-loupe')).toBeHidden();
  await expect(realLength(page)).toBeFocused();
  await expect(page.locator('#measure-bar')).toBeHidden();
  await shot(page, 'phone-length');
  const form = await page.locator('#image-scale').boundingBox();
  expect(form.y + form.height, 'above the keyboard').toBeLessThan(400);
  await page.keyboard.type("24'");
  await page.locator('#image-scale').getByRole('button', { name: 'Set scale' }).tap();
  expect(Math.abs((await picture(page)).width / 50 - 32)).toBeLessThan(0.3);
  expect(seen.errors).toEqual([]);
  await context.close();
});

for (const width of [375, 320]) {
  test(`the image's tools open from the strip on a phone ${width} wide`, async ({ browser }) => {
    const { context, page, seen } = await phone(browser, width, width === 320 ? 568 : 740);
    await load(page, { ...square(), referenceImages: [{ id: 'r1', dataUrl: `data:image/svg+xml;base64,${Buffer.from(TRACED).toString('base64')}`, x: 0, y: 0, width: 800, height: 600, originalWidth: 800, originalHeight: 600, opacity: 0.5 }] });
    const toggle = page.locator('#image-tools-toggle'), panel = page.locator('.ref-image-controls');
    // A plan opened with an image in it: the button brings up its tools
    await toggle.tap();
    await expect(panel).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await shot(page, `phone-image-tools-${width}`);
    const box = await panel.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize().height);
    for (const button of await panel.locator('button').all()) {
      await button.scrollIntoViewIfNeeded();
      const b = await button.boundingBox();
      expect(Math.min(b.width, b.height), await button.innerText()).toBeGreaterThanOrEqual(44);
      expect(await button.evaluate((el) => el.scrollWidth <= el.clientWidth), `${await button.innerText()} fits`).toBe(true);
    }
    // Tools that need the plan get out of its way, and Cancel is the way back
    await page.locator('#ref-level-btn').tap();
    await expect(panel).toBeHidden();
    await expect(page.locator('#measure-bar')).toContainText('a wall to level the image by');
    await slimBar(page);
    await page.locator('#measure-bar-cancel').tap();
    await expect(page.locator('#measure-bar')).toBeHidden();
    // Options and the image's tools aren't open at once, and a tap on the plan only closes
    await toggle.tap();
    await page.locator('#layout-options-toggle').tap();
    await expect(panel).toBeHidden();
    await expect(page.locator('#layout-options-panel')).toBeVisible();
    await toggle.tap();
    await expect(page.locator('#layout-options-panel')).toBeHidden();
    await expect(panel).toBeVisible();
    await page.locator('#ref-delete-btn').tap();
    await expect(toggle).toBeHidden();
    await expect(page.locator('.reference-image')).toHaveCount(0);
    expect(seen.errors).toEqual([]);
    await context.close();
  });
}

test('pinching for a closer look keeps the marking going', async ({ browser }) => {
  const { context, page } = await phone(browser);
  await page.locator('#import-floor-plan-input').setInputFiles({ name: 'plan.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(TRACED) });
  await page.locator('.toast').getByRole('button', { name: 'Set scale' }).tap();
  const pinch = async () => {
    const [x, y] = await inPicture(page, 400, 300);
    await fingers(page, 'touchmove', [[x - 20, y]]); // the first finger had already begun
    await fingers(page, 'touchstart', [[x - 20, y], [x + 20, y]]);
    await fingers(page, 'touchmove', [[x - 30, y], [x + 30, y]]);
    await fingers(page, 'touchend', [[x - 30, y], [x + 30, y]]);
  };
  await fingers(page, 'touchstart', [await inPicture(page, 380, 300)]);
  await pinch();
  await expect(page.locator('#measure-bar')).toBeVisible();
  await expect(page.locator('#measure-line')).toHaveCount(0);
  await expect(page.locator('#touch-loupe')).toBeHidden();
  const tap = async (x, y) => { const at = await inPicture(page, x, y); await fingers(page, 'touchstart', [at]); await fingers(page, 'touchend', [at]); };
  // One end, a closer look, then the other
  await tap(400, 100);
  await expect(page.locator('#measure-line')).toHaveCount(1);
  await fingers(page, 'touchstart', [await inPicture(page, 380, 300)]);
  await pinch();
  await expect(page.locator('#measure-line')).toHaveCount(1);
  await tap(400, 400);
  await page.keyboard.type('12');
  await page.keyboard.press('Enter');
  expect(Math.abs((await picture(page)).width / 50 - 32)).toBeLessThan(0.4);
  await context.close();
});

test('on a phone, walls are traced over an image with a closer look at the finger', async ({ browser }) => {
  const { context, page, seen } = await phone(browser);
  await page.locator('#import-floor-plan-input').setInputFiles({ name: 'plan.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(TRACED) });
  await expect(page.locator('.toast')).toContainText('Image added');
  await page.locator('.toast-close').tap();
  await page.locator('#image-tools-toggle').tap();
  await page.locator('#ref-trace-btn').tap();
  await expect(page.locator('#ref-trace-btn')).toHaveAttribute('data-snap-enabled', 'true');
  await expect(page.locator('.ref-image-controls'), 'snapping leaves the tools open').toBeVisible();
  await page.locator('.floor-tool[data-tool="wall"]').tap();
  await expect(page.locator('.ref-image-controls')).toBeHidden();
  await slide(page, await inPicture(page, 103, 103), await inPicture(page, 697, 98), async () => {
    await expect(page.locator('#touch-loupe')).toBeVisible();
    await shot(page, 'phone-trace');
  });
  await expect(page.locator('#touch-loupe')).toBeHidden();
  const { walls, corners } = await state(page), image = await picture(page);
  expect(walls).toHaveLength(1);
  const across = corners.map((c) => (c.x - image.x) / image.width * 800).sort((a, b) => a - b);
  expect(Math.abs(across[0] - 100)).toBeLessThan(6);
  expect(Math.abs(across[1] - 700)).toBeLessThan(6);
  // On from there: a tap, or a slide from the corner. A closer look in between loses nothing.
  await slide(page, await inPicture(page, 700, 105), await inPicture(page, 700, 398));
  expect((await state(page)).walls).toHaveLength(2);
  const [x, y] = await inPicture(page, 400, 250);
  await fingers(page, 'touchstart', [[x, y]]);
  await fingers(page, 'touchmove', [[x + 5, y]]);
  await fingers(page, 'touchstart', [[x, y], [x + 60, y]]);
  await fingers(page, 'touchmove', [[x, y], [x + 65, y]]);
  await fingers(page, 'touchend', [[x, y], [x + 65, y]]);
  const end = await inPicture(page, 101, 401);
  await fingers(page, 'touchstart', [end]);
  await fingers(page, 'touchend', [end]);
  expect((await state(page)).walls).toHaveLength(3);
  expect((await state(page)).corners).toHaveLength(4);
  // A slide that starts somewhere else is a wall of its own: the middle one.
  await slide(page, await inPicture(page, 400, 101), await inPicture(page, 400, 399));
  const drawn = await state(page);
  const middle = drawn.walls.filter((w) => [w.startId, w.endId].every((id) => Math.abs((drawn.corners.find((c) => c.id === id).x - image.x) / image.width * 800 - 400) < 8));
  expect(middle).toHaveLength(1);
  expect(seen.errors).toEqual([]);
  await context.close();
});

test('on a phone held sideways an image can be added and set to scale', async ({ browser }) => {
  const { context, page, seen } = await phone(browser, 844, 390);
  await page.locator('#import-floor-plan-input').setInputFiles({ name: 'plan.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(TRACED) });
  await page.locator('.toast').getByRole('button', { name: 'Set scale' }).tap();
  await slimBar(page);
  await slide(page, await inPicture(page, 100, 400), await inPicture(page, 700, 400), () => shot(page, 'phone-sideways-measure'));
  await expect(page.locator('#image-scale')).toBeInViewport({ ratio: 1 });
  await page.keyboard.type('24');
  await page.keyboard.press('Enter');
  expect(Math.abs((await picture(page)).width / 50 - 32)).toBeLessThan(0.4);
  expect(seen.errors).toEqual([]);
  await context.close();
});

// ── A photo taken at an angle ────────────────────────────────────────────

/** Where a phone, leaned back and to the side over TRACED's middle, sees a spot of it: photo pixels of 1600 × 1200. */
const LEAN = 28 * Math.PI / 180, SIDE = 14 * Math.PI / 180;
function seenAt(x, y) {
  let [u, v, z] = [x - 400, y - 250, 0];
  [v, z] = [v * Math.cos(LEAN) - z * Math.sin(LEAN), v * Math.sin(LEAN) + z * Math.cos(LEAN)];
  [u, z] = [u * Math.cos(SIDE) + z * Math.sin(SIDE), -u * Math.sin(SIDE) + z * Math.cos(SIDE)];
  return [800 + 1280 * u / (z + 800), 600 + 1280 * v / (z + 800)];
}
const ROOM = [[100, 100], [700, 100], [700, 400], [100, 400]];
/** Add that photo. In the plan's units it's still 800 × 600, so inPicture can point at it. */
async function addAngled(page) {
  const jpeg = await page.evaluate(async ([svg, sheet]) => {
    const img = new Image();
    img.src = `data:image/svg+xml;base64,${btoa(svg)}`;
    await img.decode();
    const photo = Object.assign(document.createElement('canvas'), { width: 1600, height: 1200 }), ctx = photo.getContext('2d');
    ctx.fillStyle = '#8a7a68'; // a table
    ctx.fillRect(0, 0, 1600, 1200);
    // Small triangles of the sheet, each where the camera sees it
    for (const [from, to] of sheet) {
      const [[x0, y0], [x1, y1], [x2, y2]] = from, [[u0, v0], [u1, v1], [u2, v2]] = to;
      const under = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
      const line = (a, b, c) => { const p = ((b - a) * (y2 - y0) - (c - a) * (y1 - y0)) / under, q = ((c - a) * (x1 - x0) - (b - a) * (x2 - x0)) / under; return [p, q, a - p * x0 - q * y0]; };
      const [a, c, e] = line(u0, u1, u2), [b, d, f] = line(v0, v1, v2);
      const [mx, my] = [(u0 + u1 + u2) / 3, (v0 + v1 + v2) / 3], out = (x, y) => [mx + (x - mx) * 1.04, my + (y - my) * 1.04]; // no seams
      ctx.save();
      ctx.beginPath();
      to.forEach(([x, y]) => ctx.lineTo(...out(x, y)));
      ctx.clip();
      ctx.setTransform(a, b, c, d, e, f);
      ctx.drawImage(img, 0, 0, 800, 600);
      ctx.restore();
    }
    return photo.toDataURL('image/jpeg', 0.9).split(',')[1];
  }, [TRACED, Array.from({ length: 16 * 12 }, (_, n) => [n % 16 * 50, Math.floor(n / 16) * 50]).flatMap(([x, y]) => [[[x, y], [x + 50, y], [x, y + 50]], [[x + 50, y + 50], [x, y + 50], [x + 50, y]]]).map((t) => [t, t.map((p) => seenAt(...p))])]);
  await page.locator('#import-floor-plan-input').setInputFiles({ name: 'plan.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(jpeg, 'base64') });
  await expect(page.locator('.reference-image')).toBeVisible();
}
/** Where a corner of the room is on the screen, in the photo as it was taken. */
const inPhoto = async (page, [x, y]) => { const [px, py] = seenAt(x, y); return inPicture(page, px / 2, py / 2); };
/** Where the dark lines are, as shares of the picture: the room's left, right, top, bottom and the wall inside, read along two rows and two columns. */
const wallsIn = (page, dataUrl) => page.evaluate(async (src) => {
  const img = new Image();
  img.src = src;
  await img.decode();
  const { naturalWidth: w, naturalHeight: h } = img, ctx = Object.assign(document.createElement('canvas'), { width: w, height: h }).getContext('2d');
  ctx.drawImage(img, 0, 0);
  const { data } = ctx.getImageData(0, 0, w, h);
  const along = (n, at) => {
    const runs = [];
    for (let i = 0, start = -1; i <= n; i++) {
      const dark = i < n && data[at(i) * 4] < 75;
      if (dark && start < 0) start = i;
      if (!dark && start >= 0) { if (i - start > 3) runs.push((start + i) / 2); start = -1; }
    }
    return runs;
  };
  return { w, h, rows: [0.4, 0.6].map((v) => along(w, (i) => Math.floor(v * h) * w + i)), columns: [0.35, 0.65].map((u) => along(h, (i) => i * w + Math.floor(u * w))) };
}, dataUrl);
/** The room is square and twice as wide as it's deep, with its middle wall in the middle. */
async function expectFlat(page) {
  const { rows, columns } = await wallsIn(page, (await picture(page)).dataUrl);
  for (const row of rows) expect(row).toHaveLength(3);
  for (const column of columns) expect(column).toHaveLength(2);
  const [[left, middle, right], below] = rows, [[top, bottom], further] = columns, wide = right - left;
  for (const [i, x] of [left, middle, right].entries()) expect(Math.abs(below[i] - x) / wide).toBeLessThan(0.01);
  for (const [i, y] of [top, bottom].entries()) expect(Math.abs(further[i] - y) / wide).toBeLessThan(0.01);
  expect((middle - left) / wide).toBeCloseTo(0.5, 1);
  expect(wide / (bottom - top)).toBeGreaterThan(1.92);
  expect(wide / (bottom - top)).toBeLessThan(2.08);
}
const corner = (page, i) => page.locator('#flatten-frame circle').nth(i);
const centre = async (locator) => { const b = await locator.boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };

test('dragging four corners flattens a photo taken at an angle, and undo takes it back', async ({ page }) => {
  const seen = await openEditor(page);
  await addAngled(page);
  const before = await picture(page);
  const start = page.locator('#ref-flatten-btn'), bar = page.locator('#flatten-bar'), apply = page.locator('#flatten-apply');
  await start.click();
  await expect(bar).toContainText('Check the dots, then flatten');
  await expect(start).toHaveAttribute('aria-pressed', 'true');
  for (const [i, spot] of ROOM.entries()) {
    await page.mouse.move(...await centre(corner(page, i)));
    await page.mouse.down();
    await page.mouse.move(...await inPhoto(page, spot), { steps: 4 });
    await expect(page.locator('#touch-loupe')).toBeVisible();
    if (i === 2) await shot(page, 'flatten-corners');
    await page.mouse.up();
    await expect(page.locator('#touch-loupe')).toBeHidden();
  }
  expect(await picture(page)).toEqual(before);
  await apply.click();
  await expect(page.locator('#walls-bar')).toBeVisible(); // straight on to its walls
  await expect(bar).toBeHidden();
  await expect(page.locator('#flatten-frame')).toHaveCount(0);
  await shot(page, 'flattened');
  await expectFlat(page);
  const after = await picture(page);
  expect(after.x + after.width / 2).toBeCloseTo(before.x + before.width / 2, 3);
  await page.keyboard.press('Escape');
  await undo(page);
  expect(await picture(page)).toEqual(before);
  // Flattened again later, it only offers what's next
  await page.mouse.click(...await inPicture(page, 20, 20));
  await start.click();
  await expect(bar).toContainText('Check the dots, then flatten');
  await apply.click();
  await expect(page.locator('.toast')).toContainText('Photo flattened');
  await expect(page.locator('#walls-bar')).toBeHidden();
  await page.locator('.toast').getByRole('button', { name: 'Set scale' }).click();
  await expect(page.locator('#ref-scale-btn')).toHaveAttribute('aria-pressed', 'true');
  expect(seen.errors).toEqual([]);
});

test('corners that cross can’t be flattened, the arrow keys move one, and Escape leaves the photo alone', async ({ page }) => {
  const seen = await openEditor(page);
  await addAngled(page);
  const before = await picture(page);
  await page.locator('#ref-flatten-btn').click();
  await expect(page.locator('#flatten-bar')).toContainText('Check the dots');
  const at0 = await centre(corner(page, 0)), at1 = await centre(corner(page, 1));
  await pull(page, ...at0, at1[0] - at0[0] + 60, 30);
  await expect(page.locator('#flatten-apply')).toBeDisabled();
  await expect(page.locator('#flatten-bar')).toContainText('isn’t a rectangle');
  await pull(page, ...await centre(corner(page, 0)), at0[0] - at1[0] - 60, -30);
  await expect(page.locator('#flatten-apply')).toBeEnabled();
  await corner(page, 2).focus();
  const was = await centre(corner(page, 2));
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Shift+ArrowUp');
  const now = await centre(corner(page, 2));
  expect(now[0] - was[0]).toBeCloseTo(-1, 0);
  expect(now[1] - was[1]).toBeCloseTo(-10, 0);
  // Away from the dots, a drag moves the view
  const box = await page.locator('.reference-image').boundingBox();
  await pull(page, box.x + box.width / 2, box.y + box.height / 2, 30, 20);
  expect((await page.locator('.reference-image').boundingBox()).x - box.x).toBeCloseTo(30, 0);
  await page.keyboard.press('Escape');
  await expect(page.locator('#flatten-bar')).toBeHidden();
  await expect(page.locator('#flatten-frame')).toHaveCount(0);
  expect(await picture(page)).toEqual(before);
  // Any other tool ends it as well.
  await page.locator('#ref-flatten-btn').click();
  await tool(page, 'wall');
  await expect(page.locator('#flatten-bar')).toBeHidden();
  expect(seen.errors).toEqual([]);
});

for (const [how, width, height] of [['', 375, 740], [' this small', 320, 568], [' held sideways', 844, 390]]) {
  test(`on a phone${how}, a photo is flattened with a finger`, async ({ browser }) => {
    const { context, page, seen } = await phone(browser, width, height);
    await addAngled(page);
    if (width > 768) await page.locator('#layout-toolbar-toggle').tap();
    else await page.locator('#image-tools-toggle').tap();
    await page.locator('#ref-flatten-btn').tap();
    if (width > 768) await page.locator('#layout-toolbar-toggle').tap();
    await expect(page.locator('#flatten-bar')).toContainText('Check the dots');
    const bar = await page.locator('#flatten-bar').boundingBox(), room = await page.locator('#layout-canvas-wrapper').boundingBox();
    expect(bar.x).toBeGreaterThanOrEqual(room.x);
    expect(bar.x + bar.width).toBeLessThanOrEqual(room.x + room.width);
    expect(bar.height).toBeLessThan(75);
    // The whole photo is clear of the bar, and the offer to straighten is gone
    const shown = await page.locator('.reference-image').boundingBox();
    expect(shown.y).toBeGreaterThanOrEqual(room.y);
    expect(shown.y + shown.height).toBeLessThanOrEqual(bar.y);
    await expect(page.locator('.toast')).toHaveCount(0);
    for (const id of ['#flatten-cancel', '#flatten-apply']) {
      const b = await page.locator(id).boundingBox();
      expect(b.height).toBeGreaterThanOrEqual(44);
      await page.locator(id).click({ trial: true });
    }
    for (const [i, spot] of ROOM.entries()) {
      // Grabbed a little off the dot, it keeps that distance: the finger needn't cover it
      const [x, y] = await centre(corner(page, i)), [tx, ty] = await inPhoto(page, spot);
      await slide(page, [x + 12, y + 14], [tx + 12, ty + 14], async () => {
        await expect(page.locator('#touch-loupe')).toBeVisible();
        if (i === 1) await shot(page, `flatten-phone-${width}`);
      });
    }
    await page.locator('#flatten-apply').tap();
    await expect(page.locator('#walls-bar')).toBeVisible(); // straight on to its walls
    await expectFlat(page);
    expect(seen.errors).toEqual([]);
    await context.close();
  });
}

/** The dots are on the sheet's corners, give or take a hair. */
async function expectDotsOnSheet(page) {
  for (const [i, spot] of [[0, 0], [800, 0], [800, 600], [0, 600]].entries()) {
    const [x, y] = await centre(corner(page, i)), [tx, ty] = await inPhoto(page, spot);
    expect(Math.hypot(x - tx, y - ty), `dot ${i}`).toBeLessThan(5);
  }
}

test('a photo taken at an angle is noticed, its corners found, and flattened without moving a dot', async ({ page }) => {
  const seen = await openEditor(page);
  await addAngled(page);
  const offer = page.locator('.toast');
  await expect(offer).toContainText('This photo was taken at an angle.');
  await offer.getByRole('button', { name: 'Flatten' }).click();
  await expect(page.locator('#flatten-bar')).toContainText('Check the dots, then flatten');
  await expectDotsOnSheet(page);
  await shot(page, 'corners-found');
  await page.locator('#flatten-apply').click();
  await expect(page.locator('#walls-bar')).toBeVisible(); // straight on to its walls
  await shot(page, 'corners-flattened');
  await expectFlat(page);
  expect(seen.errors).toEqual([]);
});

test('on a phone, a photo’s corners are found and flattened in two taps', async ({ browser }) => {
  const { context, page, seen } = await phone(browser, 375, 740);
  await addAngled(page);
  await page.locator('.toast').getByRole('button', { name: 'Flatten' }).tap();
  await expect(page.locator('#flatten-bar')).toContainText('Check the dots, then flatten');
  await expectDotsOnSheet(page);
  await shot(page, 'corners-found-phone');
  await page.locator('#flatten-apply').tap();
  await expect(page.locator('#walls-bar')).toBeVisible(); // straight on to its walls
  await expectFlat(page);
  expect(seen.errors).toEqual([]);
  await context.close();
});

test('with no corners to find, the dots wait to be placed', async ({ page }) => {
  await openEditor(page);
  const round = '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="white"/><circle cx="400" cy="300" r="200" fill="none" stroke="black" stroke-width="8"/></svg>';
  await page.locator('#import-floor-plan-input').setInputFiles({ name: 'round.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(round) });
  await expect(page.locator('.reference-image')).toBeVisible();
  await page.locator('#ref-flatten-btn').click();
  await expect(page.locator('#flatten-frame circle')).toHaveCount(4);
  await page.waitForTimeout(800);
  await expect(page.locator('#flatten-bar')).toContainText('Put the dots on the plan’s corners');
  await expect(page.locator('#flatten-apply')).toBeEnabled();
});

// ── A picture turned into a plan ─────────────────────────────────────────

/** What's read in WITH_DOORS, as shares of the picture: 24 ft across, two named rooms, one of them twice, and a bed 5 × 6.7 ft in the left one. */
const READ = {
  dimensions: [{ feet: 24, x1: 0.127, y1: 0.12, x2: 0.872, y2: 0.12 }],
  rooms: [{ name: 'Bedroom', x: 0.36, y: 0.55, across: 0, down: 0 }, { name: 'Living Room', x: 0.7, y: 0.35, across: 0, down: 0 }, { name: 'Dining', x: 0.8, y: 0.55, across: 0, down: 0 }],
  furniture: [{ type: 'queen-bed', left: 0.135, top: 0.45, right: 0.344, bottom: 0.658 }, { type: 'sofa', left: 0.6, top: 0.57, right: 0.82, bottom: 0.655 }, { type: 'toilet', left: 0.1, top: 0.1, right: 0.9, bottom: 0.9 }],
};
const status = (page) => page.locator('#walls-bar-reading');

test('a photo of a plan becomes one on import: straightened, sized, and checked in one go', async ({ page }) => {
  let answer;
  const seen = await openEditor(page, { details: () => new Promise((resolve) => { answer = () => resolve(READ); }) });
  await addCrooked(page, 4, WITH_DOORS.replace(/<rect width="800" height="600" fill="#fff"\/>/, '<rect width="800" height="600" fill="#fff"/><g transform="rotate(4 400 250)">').replace('</svg>', '</g></svg>'));
  const count = page.locator('#walls-bar-count'), add = page.locator('#walls-bar-add');
  await expect(count).toHaveText('5 walls, 4 doors, 1 window');
  expect(Math.abs(await tiltNow(page, (await picture(page)).dataUrl))).toBeLessThan(0.1);
  // The walls are there at once; the rest is on its way
  await expect(status(page)).toHaveText('Reading sizes, room names and furniture…');
  await expect(add).toHaveText('Add walls only');
  await shot(page, 'import-reading');
  await expect.poll(() => seen.read.length).toBe(1);
  expect(seen.read[0].image).toMatch(/^data:image\/jpeg;base64,/);
  answer();
  await expect(status(page)).toBeHidden();
  await expect(add).toHaveText('Add');
  expect(seen.errors).toEqual([]);
});

/** Add WITH_DOORS as a PNG, the way someone with a screenshot would. */
async function addScreenshot(page) {
  const png = await page.evaluate(async (text) => {
    const img = new Image();
    img.src = `data:image/svg+xml;base64,${btoa(text)}`;
    await img.decode();
    const sheet = Object.assign(document.createElement('canvas'), { width: 1600, height: 1200 });
    sheet.getContext('2d').drawImage(img, 0, 0, 1600, 1200);
    return sheet.toDataURL('image/png').split(',')[1];
  }, WITH_DOORS);
  await page.locator('#import-floor-plan-input').setInputFiles({ name: 'plan.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await expect(page.locator('#walls-bar')).toBeVisible();
}

test('what’s written and drawn in a picture is checked with its walls, and it’s all one step to undo', async ({ page }) => {
  const seen = await openEditor(page, { details: async () => READ });
  await addScreenshot(page);
  const count = page.locator('#walls-bar-count'), all = '5 walls, 4 doors, 1 window, 3 room names, 2 pieces of furniture';
  await expect(count).toHaveText(all); // a toilet that size is left out
  await expect(page.locator('#walls-bar-guess')).toHaveText('Sized by the lengths written in it');
  await expect(page.locator('#walls-bar-size')).toContainText(/24'( [12]")? × 12'/);
  await shot(page, 'import-check');
  // Each can be left out and put back
  for (const [x, y, without] of [[560, 210, '2 room names, 2 pieces'], [150, 300, '3 room names, 1 piece of furniture'], [250, 100, '5 walls, 3 doors']]) {
    await page.mouse.click(...await inPicture(page, x === 250 ? 210 : x, y));
    await expect(count).toContainText(without);
    await page.mouse.click(...await inPicture(page, x === 250 ? 210 : x, y));
    await expect(count).toHaveText(all);
  }
  await page.locator('.found-piece').last().focus();
  await page.keyboard.press('Enter');
  await expect(count).toContainText('1 piece of furniture');
  await page.locator('#walls-bar-add').click();
  await expect(page.locator('.toast')).toContainText('Added 5 walls, 4 doors, 1 window, 3 room names, 1 piece of furniture.');
  await shot(page, 'import-added');
  const plan = await state(page);
  expect(Object.values(plan.roomNames).sort()).toEqual(['Bedroom', 'Living Room']);
  expect(plan.labels.map((l) => l.text)).toEqual(['Dining']); // a second name in the same room
  expect(plan.furniture.map((f) => f.typeId)).toEqual(['queen-bed']);
  expect(plan.furniture[0].width / 50).toBeCloseTo(5, 0);
  const xs = plan.corners.map((c) => c.x / 50);
  expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(24, 0);
  await undo(page);
  const before = await state(page);
  expect([before.walls, before.furniture, before.labels, Object.keys(before.roomNames)].map((l) => l.length)).toEqual([0, 0, 0, 0]);
  expect(before.referenceImages).toHaveLength(1);
  expect(seen.read).toHaveLength(1);
  expect(seen.errors).toEqual([]);
});

test('furniture drawn larger than usual is as big as it’s drawn, and an L-shaped counter is left out', async ({ page }) => {
  // On a picture 32 × 24 ft: a plant 3.2 × 2.6 ft, a coffee table 8 × 4.2 ft, and a counter's box 7 × 10 ft
  const furniture = [{ type: 'floor-plant', left: 0.55, top: 0.2, right: 0.65, bottom: 0.308 }, { type: 'coffee-table', left: 0.55, top: 0.4, right: 0.8, bottom: 0.575 }, { type: 'counter', left: 0.15, top: 0.2, right: 0.37, bottom: 0.617 }];
  await openEditor(page, { details: async () => ({ ...READ, furniture }) });
  await addScreenshot(page);
  await expect(page.locator('#walls-bar-count')).toContainText('2 pieces of furniture');
  await page.locator('#walls-bar-add').click();
  const sizes = (await state(page)).furniture.map((f) => [f.typeId, Math.max(f.width, f.height) / 50]);
  expect(sizes.map(([type]) => type)).toEqual(['floor-plant', 'coffee-table']);
  expect(sizes[0][1]).toBeCloseTo(3.2, 0);
  expect(sizes[1][1]).toBeCloseTo(8, 0);
});

test('once its plan is added, the picture is hidden, and can be shown again', async ({ page }) => {
  await openEditor(page, { details: async () => READ });
  await addScreenshot(page);
  const image = page.locator('.reference-image'), show = page.locator('#ref-show-btn');
  await expect(page.locator('#walls-bar-count')).toContainText('room names');
  const before = (await picture(page)).opacity;
  await page.locator('#walls-bar-add').click();
  await expect(image).toBeHidden();
  // With no steps for tracing it
  await expect(page.locator('.ref-image-tips')).toHaveCount(0);
  await shot(page, 'import-hidden');

  // One undo takes the plan off and brings the picture back
  await undo(page);
  await expect(image).toBeVisible();
  expect((await state(page)).walls).toHaveLength(0);
  await redo(page);
  await expect(image).toBeHidden();

  // From its panel, as it was, and hidden again
  await show.click();
  await expect(image).toBeVisible();
  expect((await picture(page)).opacity).toBe(before);
  await page.locator('#ref-hide-btn').click();
  await expect(image).toBeHidden();
  await expect(show).toBeFocused();

  // Fitting the plan leaves no room for it, and nor does an export
  const wide = await page.evaluate(() => document.querySelector('#image-layer').getBBox().width);
  expect(wide).toBe(0);

  // The way back is still there when the plan is opened again
  await page.evaluate(async () => {
    const editor = (await import('/src/floorPlanEditor.js')).default;
    editor.loadState(JSON.parse(JSON.stringify(editor.getState())));
  });
  await expect(image).toBeHidden();
  await show.click();
  await expect(image).toBeVisible();
});

test('on a phone, a hidden picture is shown again from its tools', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 375, height: 740 }, hasTouch: true, isMobile: true }), page = await context.newPage();
  await openEditor(page, { details: async () => READ });
  await page.setViewportSize({ width: 375, height: 740 });
  await addScreenshot(page);
  await expect(page.locator('#walls-bar-count')).toContainText('room names');
  await page.locator('#walls-bar-add').tap();
  await expect(page.locator('.reference-image')).toBeHidden();
  await shot(page, 'phone-hidden');
  await page.locator('#image-tools-toggle').tap();
  await expect(page.locator('#ref-show-btn')).toBeVisible();
  await shot(page, 'phone-hidden-tools');
  await page.locator('#ref-show-btn').tap();
  await expect(page.locator('.reference-image')).toBeVisible();
  await expect(page.locator('.ref-image-controls'), 'out of the plan’s way').toBeHidden();
  await context.close();
});

test('the message after adding a plan can show the picture again', async ({ page }) => {
  await openEditor(page, { details: async () => READ });
  await addScreenshot(page);
  await expect(page.locator('#walls-bar-count')).toContainText('room names');
  await page.locator('#walls-bar-add').click();
  await expect(page.locator('.toast')).toContainText('The image is hidden now');
  await page.locator('.toast').getByRole('button', { name: 'Show image' }).click();
  await expect(page.locator('.reference-image')).toBeVisible();
});

for (const [name, read] of [['by a length written in it', () => READ], ['by its doors', () => null]]) {
  test(`walls are as thick as they’re drawn in a picture sized ${name}`, async ({ page }) => {
    await openEditor(page, { details: async () => read() });
    await addScreenshot(page);
    await expect(page.locator('#walls-bar-guess')).toContainText(read() ? 'by the lengths written' : 'Sized by its doors');
    await page.locator('#walls-bar-add').click();
    const plan = await state(page), [image] = plan.referenceImages;
    expect(plan.walls.length).toBeGreaterThan(4);
    // Drawn 16 pixels thick in a picture 1600 across
    for (const wall of plan.walls) expect(Math.abs(wall.thickness / image.width * 1600 - 16)).toBeLessThan(2);
  });
}

test('when the rest can’t be read, the walls still can be added, and a scale set by hand is kept', async ({ page }) => {
  let read = null;
  const seen = await openEditor(page, { details: async () => read });
  await addScreenshot(page);
  await expect(status(page)).toHaveText('Room names, furniture and written sizes couldn’t be read.');
  await expect(page.locator('#walls-bar-guess')).toContainText('by its doors');
  await shot(page, 'import-unread');
  await page.locator('#walls-bar-cancel').click();
  await expect(page.locator('.reference-image')).toBeVisible();
  // Marked as 30 ft: what's written in the picture (24 ft) doesn't change that
  await page.locator('#ref-scale-btn').click();
  await markWall(page);
  await realLength(page).fill('30');
  await page.keyboard.press('Enter');
  read = READ;
  await page.locator('.toast').getByRole('button', { name: 'Find walls' }).click();
  await expect(page.locator('#walls-bar-count')).toContainText('3 room names');
  await expect(page.locator('#walls-bar-size')).toContainText(/(30'|29' 1\d") × 15'/);
  expect(seen.read).toHaveLength(2);
  // Closed and opened again, it isn't read again
  await page.locator('#walls-bar-cancel').click();
  await page.locator('#ref-walls-btn').click();
  await expect(page.locator('#walls-bar-count')).toContainText('3 room names');
  expect(seen.read).toHaveLength(2);
  expect(seen.errors).toEqual([]);
});

test('a photo taken at an angle is flattened first, then turned into a plan', async ({ page }) => {
  const seen = await openEditor(page);
  await addAngled(page);
  await expect(page.locator('.toast')).toContainText('taken at an angle');
  await expect(page.locator('#walls-bar')).toBeHidden();
  await page.locator('.toast').getByRole('button', { name: 'Flatten' }).click();
  await expect(page.locator('#flatten-bar')).toContainText('Check the dots');
  await page.locator('#flatten-apply').click();
  await expect(page.locator('#walls-bar-count')).toContainText('5 walls');
  expect(seen.errors).toEqual([]);
});

test('on a phone, the whole check fits under the plan', async ({ browser }) => {
  const { context, page, seen } = await phone(browser);
  await page.route('**/api/import-floor-plan', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(READ) }));
  await addScreenshot(page);
  await expect(page.locator('#walls-bar-count')).toContainText('2 pieces of furniture');
  await page.waitForTimeout(300);
  await shot(page, 'import-phone');
  for (const id of ['#walls-bar', '#walls-bar-add', '#walls-bar-cancel']) await expect(page.locator(id)).toBeInViewport({ ratio: 1 });
  await page.locator('#walls-bar-add').tap();
  await expect(page.locator('.toast')).toContainText('3 room names');
  expect(seen.errors).toEqual([]);
  await context.close();
});

// ── Walls from an image ──────────────────────────────────────────────────

const suggested = (page) => page.locator('#wall-suggestions .found-wall');
const plainWalls = async (page) => {
  const { walls, corners } = await state(page), at = (id) => corners.find((c) => c.id === id);
  return walls.map((w) => ({ from: at(w.startId), to: at(w.endId), thickness: w.thickness }));
};

test('walls are found in an image, one is left out, and the rest are added in one step', async ({ page }) => {
  const seen = await openEditor(page);
  await addPicture(page);
  await page.locator('#ref-walls-btn').click();
  await expect(suggested(page)).toHaveCount(5);
  await expect(page.locator('#walls-bar-count')).toHaveText('5 walls');
  await expect(page.locator('#walls-bar-size')).toContainText('12\' × 6\'');
  await expect(page.locator('#ref-walls-btn')).toHaveAttribute('aria-pressed', 'true');
  await shot(page, 'walls-found');
  expect((await state(page)).walls).toHaveLength(0);
  // A drag moves the view and changes nothing; a click leaves a wall out, another puts it back
  const before = await page.locator('.reference-image').boundingBox();
  await pull(page, ...await inPicture(page, 400, 250), 30, 20);
  expect((await page.locator('.reference-image').boundingBox()).x - before.x).toBeCloseTo(30, 0);
  await expect(page.locator('#walls-bar-count')).toContainText('5 walls');
  const middle = await inPicture(page, 400, 250);
  await page.mouse.click(...middle);
  await expect(page.locator('#walls-bar-count')).toContainText('4 walls');
  await page.mouse.click(...middle);
  await expect(page.locator('#walls-bar-count')).toContainText('5 walls');
  await page.mouse.click(...middle);
  await shot(page, 'walls-one-out');
  await page.locator('#walls-bar-add').click();
  await expect(page.locator('.toast')).toContainText('Added 4 walls.');
  await expect(page.locator('#walls-bar')).toBeHidden();
  await expect(suggested(page)).toHaveCount(0);
  await shot(page, 'walls-added');
  const image = await picture(page), added = await plainWalls(page);
  expect(added).toHaveLength(4);
  expect((await state(page)).corners).toHaveLength(4);
  const xs = added.flatMap((w) => [w.from.x, w.to.x]).map((x) => (x - image.x) / image.width * 800);
  expect(Math.min(...xs)).toBeCloseTo(100, -0.5);
  expect(Math.max(...xs)).toBeCloseTo(700, -0.5);
  // Found again, only what's missing is offered
  await page.locator('#ref-show-btn').click();
  await page.locator('#ref-walls-btn').click();
  await expect(suggested(page)).toHaveCount(1);
  await page.locator('#walls-bar-add').click();
  await expect(page.locator('.toast')).toContainText('Added 1 wall.');
  const whole = await state(page);
  expect(whole.walls).toHaveLength(7); // the outline splits where the middle one meets it
  await page.locator('#ref-show-btn').click();
  await page.locator('#ref-walls-btn').click();
  await expect(page.locator('.toast')).toContainText('drawn already');
  for (let i = 0; i < 4; i++) await undo(page); // adding and showing the image, twice
  expect((await state(page)).walls).toHaveLength(0);
  expect(seen.errors).toEqual([]);
});

/** TRACED with a door in each kind of wall, opening every which way, and a window. */
const DOORS = [ // hinge, other jamb, the way it opens
  [[180, 100], [240, 100], [0, 1]], [[320, 400], [260, 400], [0, -1]], [[400, 280], [400, 220], [1, 0]], [[100, 200], [100, 260], [-1, 0]],
];
const WITH_DOORS = TRACED.replace('</svg>', `${DOORS.map(([h, j, o]) => {
  const tip = [h[0] + o[0] * 60, h[1] + o[1] * 60], clockwise = o[0] * (j[1] - h[1]) - o[1] * (j[0] - h[0]) > 0 ? 1 : 0;
  return `<path d="M${h} L${j}" stroke="#fff" stroke-width="12"/><path d="M${h} L${tip} A60 60 0 0 ${clockwise} ${j}" fill="none" stroke="#333" stroke-width="2"/>`;
}).join('')}<path d="M500 100H600" stroke="#fff" stroke-width="12"/><path d="M500 97H600M500 103H600" stroke="#333" stroke-width="2"/></svg>`);
async function addWithDoors(page) {
  await page.locator('#import-floor-plan-input').setInputFiles({ name: 'plan.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(WITH_DOORS) });
  await expect(page.locator('.reference-image')).toBeVisible();
}
const openingsOf = async (page) => (await state(page)).walls.flatMap((w) => w.openings || []);
/** Every door on the plan is drawn over one in the picture: same place, same hinge, same way open. */
async function expectDoorsMatch(page, doors) {
  const drawn = await page.locator('.door-element .door-swing').evaluateAll((all) => all.map((el) => { const b = el.getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom]; }));
  expect(drawn).toHaveLength(doors.length);
  const leaves = await page.locator('.door-element line').evaluateAll((all) => all.map((el) => { const m = el.getScreenCTM(); return [[el.x1, el.y1], [el.x2, el.y2]].map(([x, y]) => { const p = new DOMPoint(x.baseVal.value, y.baseVal.value).matrixTransform(m); return [p.x, p.y]; }); }));
  for (const [h, , o] of doors) {
    const hinge = await inPicture(page, ...h), tip = await inPicture(page, h[0] + o[0] * 60, h[1] + o[1] * 60);
    const off = leaves.map(([a, b]) => Math.max(Math.hypot(a[0] - hinge[0], a[1] - hinge[1]), Math.hypot(b[0] - tip[0], b[1] - tip[1])));
    expect(Math.min(...off), `door hinged at ${h}`).toBeLessThan(5);
  }
}

test('doors and windows are found with the walls, and go on them the way they’re drawn', async ({ page }) => {
  const seen = await openEditor(page);
  await addWithDoors(page);
  await page.locator('#ref-walls-btn').click();
  await expect(page.locator('#walls-bar-count')).toHaveText('5 walls, 4 doors, 1 window');
  await shot(page, 'doors-found');
  // A door is left out by its own; without its wall, it goes too
  await page.mouse.click(...await inPicture(page, 210, 100));
  await expect(page.locator('#walls-bar-count')).toHaveText('5 walls, 3 doors, 1 window');
  await page.mouse.click(...await inPicture(page, 200, 125)); // in its swing
  await expect(page.locator('#walls-bar-count')).toHaveText('5 walls, 4 doors, 1 window');
  await page.mouse.click(...await inPicture(page, 400, 330));
  await expect(page.locator('#walls-bar-count')).toHaveText('4 walls, 3 doors, 1 window');
  await page.mouse.click(...await inPicture(page, 400, 330));
  await page.locator('#walls-bar-add').click();
  await expect(page.locator('.toast')).toContainText('Added 5 walls, 4 doors, 1 window.');
  await shot(page, 'doors-added');
  await page.locator('#ref-show-btn').click();
  await expectDoorsMatch(page, DOORS);
  const image = await picture(page), added = await openingsOf(page);
  expect(added.map((o) => o.type).sort()).toEqual(['door', 'door', 'door', 'door', 'window']);
  expect(added.find((o) => o.type === 'window').width / image.width * 800).toBeCloseTo(100, -1);
  await page.locator('#ref-walls-btn').click();
  await expect(page.locator('.toast')).toContainText('drawn already');
  await undo(page); // showing the image
  await undo(page);
  expect((await state(page)).walls).toHaveLength(0);
  expect(seen.errors).toEqual([]);
});

test('the doors found suggest how big the plan is, and taking it resizes the image and what was found', async ({ page }) => {
  const seen = await openEditor(page);
  await addWithDoors(page);
  await page.locator('#ref-walls-btn').click();
  // Its doors are 1' 2" wide as it came in
  const guess = page.locator('#walls-bar-guess'), size = page.locator('#walls-bar-size'), use = page.locator('#walls-bar-resize');
  await expect(guess).toHaveText('About 28\' × 14\', by its doors');
  await expect(size).toContainText('12\' × 6\'');
  await shot(page, 'scale-suggested');
  await page.mouse.click(...await inPicture(page, 210, 100)); // left out, and stays so
  await expect(page.locator('#walls-bar-count')).toHaveText('5 walls, 3 doors, 1 window');
  await use.click();
  await expect(guess).toHaveText('Sized by its doors, so roughly');
  await expect(size).toContainText(/2[78]'/);
  await expect(page.locator('#walls-bar-count')).toHaveText('5 walls, 3 doors, 1 window');
  await shot(page, 'scale-taken');
  await page.locator('#walls-bar-add').click();
  await expect(page.locator('.toast')).toContainText('Added 5 walls, 3 doors, 1 window.');
  await page.locator('#ref-show-btn').click();
  await expectDoorsMatch(page, DOORS.slice(1));
  for (const o of (await openingsOf(page)).filter((o) => o.type === 'door')) { expect(o.width / 50).toBeGreaterThan(2.5); expect(o.width / 50).toBeLessThan(3.1); }
  // Adding is one step back and resizing another, once the image is hidden again
  await undo(page);
  await undo(page);
  expect((await state(page)).walls).toHaveLength(0);
  expect((await picture(page)).width / 50).toBeGreaterThan(30);
  await undo(page);
  expect((await picture(page)).width / 50).toBeCloseTo(16, 1);
  expect(seen.errors).toEqual([]);
});

test('a size taken from the doors can be made exact, and then isn’t questioned', async ({ page }) => {
  const seen = await openEditor(page);
  await addWithDoors(page);
  await page.locator('#ref-walls-btn').click();
  await page.locator('#walls-bar-resize').click();
  await page.locator('#walls-bar-resize').click(); // Set exactly
  await expect(page.locator('#walls-bar')).toBeHidden();
  await expect(page.locator('#ref-scale-btn')).toHaveAttribute('aria-pressed', 'true');
  await markWall(page);
  await realLength(page).fill('30');
  await page.keyboard.press('Enter');
  await page.locator('.toast').getByRole('button', { name: 'Find walls' }).click();
  await expect(page.locator('#walls-bar-count')).toHaveText('5 walls, 4 doors, 1 window');
  // To the inch the mouse allows: a click lands on a whole pixel.
  await expect(page.locator('#walls-bar-size')).toContainText(/(30'|29' 11") × 15'/);
  await expect(page.locator('#walls-bar-guess')).toBeHidden();
  expect(seen.errors).toEqual([]);
});

test('no size is suggested once walls are traced from the image, or without two doors', async ({ page }) => {
  await openEditor(page);
  await addWithDoors(page);
  await page.locator('#ref-walls-btn').click();
  await expect(page.locator('#walls-bar-guess')).toBeVisible();
  for (const spot of [[210, 100], [290, 400], [400, 250]]) await page.mouse.click(...await inPicture(page, ...spot));
  await expect(page.locator('#walls-bar-count')).toHaveText('5 walls, 1 door, 1 window');
  await expect(page.locator('#walls-bar-guess')).toBeHidden();
  await page.locator('#walls-bar-add').click();
  await page.locator('#ref-show-btn').click();
  await page.locator('#ref-walls-btn').click();
  await expect(page.locator('#walls-bar-count')).toHaveText('3 doors');
  await expect(page.locator('#walls-bar-guess')).toBeHidden();
});

test('doors and windows are all added from an image that isn’t to scale yet', async ({ page }) => {
  const seen = await openEditor(page);
  // A plan so small in its image that its doors come out narrower than a foot
  const small = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1200"><rect width="1600" height="1200" fill="#fff"/>${WITH_DOORS.replace('<svg ', '<svg x="400" y="300" ')}</svg>`;
  await page.locator('#import-floor-plan-input').setInputFiles({ name: 'plan.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(small) });
  await expect(page.locator('.reference-image')).toBeVisible();
  await page.locator('#ref-walls-btn').click();
  await expect(page.locator('#walls-bar-count')).toHaveText('5 walls, 4 doors, 1 window');
  await page.locator('#walls-bar-add').click();
  await expect(page.locator('.toast')).toContainText('Added 5 walls, 4 doors, 1 window.');
  const added = await openingsOf(page);
  expect(added).toHaveLength(5);
  expect(Math.min(...added.map((o) => o.width))).toBeLessThan(50);
  expect(seen.errors).toEqual([]);
});

test('a double door in the image goes on the plan as one, with both leaves', async ({ page }) => {
  const seen = await openEditor(page);
  // In the bottom wall of the right room, opening in
  const pair = '<path d="M500 400H620" stroke="#fff" stroke-width="12"/><path d="M500 400V340A60 60 0 0 1 560 400A60 60 0 0 1 620 340V400" fill="none" stroke="#333" stroke-width="2"/></svg>';
  await page.locator('#import-floor-plan-input').setInputFiles({ name: 'plan.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(WITH_DOORS.replace(/<\/svg>$/, pair)) });
  await expect(page.locator('.reference-image')).toBeVisible();
  await page.locator('#ref-walls-btn').click();
  await expect(page.locator('#walls-bar-count')).toHaveText('5 walls, 5 doors, 1 window');
  await expect(page.locator('#wall-suggestions [aria-label^="Double door"]')).toHaveCount(1);
  await shot(page, 'double-found');
  // Clicked in its swing, and above it where a single door's would be
  await page.mouse.click(...await inPicture(page, 520, 370));
  await expect(page.locator('#walls-bar-count')).toHaveText('5 walls, 4 doors, 1 window');
  await page.mouse.click(...await inPicture(page, 520, 370));
  await page.mouse.click(...await inPicture(page, 520, 310));
  await expect(page.locator('#walls-bar-count')).toHaveText('5 walls, 5 doors, 1 window');
  await page.locator('#walls-bar-add').click();
  const doubles = (await openingsOf(page)).filter((o) => o.double);
  expect(doubles).toHaveLength(1);
  expect(doubles[0].type).toBe('door');
  await shot(page, 'double-added');
  await page.locator('#ref-show-btn').click();
  const swing = await page.locator('.door-element:has(line:nth-of-type(2)) .door-swing').boundingBox(), top = await inPicture(page, 500, 340), low = await inPicture(page, 620, 400);
  for (const [got, want] of [[swing.x, top[0]], [swing.y, top[1]], [swing.x + swing.width, low[0]], [swing.y + swing.height, low[1]]]) expect(Math.abs(got - want)).toBeLessThan(5);
  expect(seen.errors).toEqual([]);
});

test('a plain gap in a wall is suggested as an opening, and left out, it’s wall', async ({ page }) => {
  const seen = await openEditor(page);
  // In the wall between the two rooms, where there's a door as well, and a wide one along the bottom
  const gaps = '<path d="M400 310V370M430 400H560" stroke="#fff" stroke-width="12"/></svg>';
  await page.locator('#import-floor-plan-input').setInputFiles({ name: 'plan.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(WITH_DOORS.replace(/<\/svg>$/, gaps)) });
  await expect(page.locator('.reference-image')).toBeVisible();
  await page.locator('#ref-walls-btn').click();
  const count = page.locator('#walls-bar-count');
  await expect(count).toHaveText('5 walls, 4 doors, 1 window, 2 openings');
  await expect(page.locator('#wall-suggestions [aria-label^="Opening"]')).toHaveCount(2);
  await shot(page, 'openings-found');
  await page.mouse.click(...await inPicture(page, 400, 340));
  await expect(count).toHaveText('5 walls, 4 doors, 1 window, 1 opening');
  await page.locator('#walls-bar-add').click();
  await expect(page.locator('.toast')).toContainText('1 opening');
  await page.locator('#ref-show-btn').click();
  const open = (await openingsOf(page)).filter((o) => o.kind === 'open');
  expect(open).toHaveLength(1);
  expect(open[0].type).toBe('door');
  const box = await page.locator('.door-frame[stroke-dasharray]').boundingBox(), [left] = await inPicture(page, 430, 400), [right] = await inPicture(page, 560, 400);
  expect(Math.abs(box.x - left)).toBeLessThan(5);
  expect(Math.abs(box.x + box.width - right)).toBeLessThan(5);
  await shot(page, 'openings-added');
  // Found again, the one left out is offered for the wall that's there now
  await page.locator('#ref-walls-btn').click();
  await expect(count).toHaveText('1 opening');
  await page.locator('#walls-bar-add').click();
  expect((await openingsOf(page)).filter((o) => o.kind === 'open')).toHaveLength(2);
  for (let i = 0; i < 3; i++) await undo(page); // adding, showing the image, and adding
  expect((await state(page)).walls).toHaveLength(0);
  expect(seen.errors).toEqual([]);
});

test('doors and windows printed in pale colors are found too', async ({ page }) => {
  const seen = await openEditor(page);
  // As CAD programs color them: orange doors, yellow windows
  const colored = WITH_DOORS.replaceAll('stroke="#333" stroke-width="2"/></svg>', 'stroke="#ff0" stroke-width="2"/></svg>').replaceAll('stroke="#333" stroke-width="2"', 'stroke="#ffbf7f" stroke-width="2"');
  await page.locator('#import-floor-plan-input').setInputFiles({ name: 'plan.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(colored) });
  await expect(page.locator('.reference-image')).toBeVisible();
  await page.locator('#ref-walls-btn').click();
  await expect(page.locator('#walls-bar-count')).toHaveText('5 walls, 4 doors, 1 window');
  await page.locator('#walls-bar-add').click();
  await page.locator('#ref-show-btn').click();
  await expectDoorsMatch(page, DOORS);
  expect(seen.errors).toEqual([]);
});

test('walls traced by hand get their doors and windows from the image, whichever way they were drawn', async ({ page }) => {
  const seen = await openEditor(page);
  await addWithDoors(page);
  await tool(page, 'wall');
  // Around against the clock, so two walls run backwards
  for (const spot of [[700, 100], [100, 100], [100, 400], [700, 400], [700, 100]]) await page.mouse.click(...await inPicture(page, ...spot));
  await page.keyboard.press('Escape');
  await tool(page, 'select');
  expect((await state(page)).walls).toHaveLength(4);
  await page.locator('#ref-walls-btn').click();
  await expect(suggested(page)).toHaveCount(1);
  await expect(page.locator('#walls-bar-count')).toHaveText('1 wall, 4 doors, 1 window');
  await page.mouse.click(...await inPicture(page, 400, 330));
  await expect(page.locator('#walls-bar-count')).toHaveText('3 doors, 1 window');
  await page.locator('#walls-bar-add').click();
  await expect(page.locator('.toast')).toContainText('Added 3 doors, 1 window.');
  expect((await state(page)).walls).toHaveLength(4);
  await page.locator('#ref-show-btn').click();
  await expectDoorsMatch(page, DOORS.filter(([h]) => h[0] !== 400));
  expect(seen.errors).toEqual([]);
});

test('on the smallest phone, doors and windows fit in the bar', async ({ browser }) => {
  const { context, page, seen } = await phone(browser, 320, 568);
  await addWithDoors(page);
  await page.locator('#image-tools-toggle').tap();
  await page.locator('#ref-walls-btn').tap();
  await expect(page.locator('#walls-bar-count')).toHaveText('5 walls, 4 doors, 1 window');
  await expect(page.locator('#walls-bar-guess')).toBeVisible();
  const bar = await page.locator('#walls-bar').boundingBox();
  expect(bar.height).toBeLessThan(120); // two rows of finger-sized buttons
  expect(bar.x).toBeGreaterThanOrEqual(0);
  expect(bar.x + bar.width).toBeLessThanOrEqual(320);
  await shot(page, 'doors-phone-320');
  await page.locator('#walls-bar-resize').tap();
  await expect(page.locator('#walls-bar-guess')).toBeHidden();
  expect((await page.locator('#walls-bar').boundingBox()).height).toBeLessThan(80);
  await shot(page, 'doors-phone-320-sized');
  await page.locator('#walls-bar-add').tap();
  await expect(page.locator('.toast')).toContainText('Added 5 walls, 4 doors, 1 window.');
  await page.locator('.toast').getByRole('button', { name: 'Show image' }).tap();
  await expectDoorsMatch(page, DOORS);
  expect(seen.errors).toEqual([]);
  await context.close();
});

test('finding walls is offered once the scale is set, works from the keyboard, and Escape adds nothing', async ({ page }) => {
  const seen = await openEditor(page);
  await addPicture(page);
  await page.locator('#ref-scale-btn').click();
  await markWall(page);
  await realLength(page).fill('24');
  await page.keyboard.press('Enter');
  await page.locator('.toast').getByRole('button', { name: 'Find walls' }).click();
  await expect(page.locator('#walls-bar-count')).toHaveText('5 walls');
  await expect(page.locator('#walls-bar-size')).toContainText('24\' × 12\'');
  const line = suggested(page).first();
  await line.focus();
  await page.keyboard.press('Space');
  await expect(line).toHaveAttribute('aria-checked', 'false');
  await expect(line).toHaveAttribute('aria-label', /^Wall, 24'/);
  await page.keyboard.press('Escape');
  await expect(page.locator('#walls-bar')).toBeHidden();
  expect((await state(page)).walls).toHaveLength(0);
  await page.locator('#ref-walls-btn').click();
  await page.locator('#walls-bar-add').click();
  const added = await plainWalls(page);
  // About 3 7/8 inches in the drawing, to the inch
  for (const w of added) expect(w.thickness / 50 * 12).toBeCloseTo(4, 5);
  expect(seen.errors).toEqual([]);
});

test('a crooked image is straightened before its walls are found, and one without walls says so', async ({ page }) => {
  await openEditor(page);
  const crooked = TRACED.replace('viewBox="0 0 800 600">', 'viewBox="0 0 800 600"><g transform="rotate(4 400 300)">').replace('</svg>', '</g></svg>');
  await page.locator('#import-floor-plan-input').setInputFiles({ name: 'plan.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(crooked) });
  await expect(page.locator('.reference-image')).toBeVisible();
  await page.locator('#ref-walls-btn').click();
  await expect(page.locator('.toast')).toContainText('once the image is straight');
  await page.locator('.toast').getByRole('button', { name: 'Straighten' }).click();
  await expect(page.locator('.toast')).toContainText('Straightened by');
  await page.locator('#ref-walls-btn').click();
  await expect(suggested(page)).toHaveCount(5);
  await page.locator('#walls-bar-cancel').click();
  await page.locator('#ref-delete-btn').click();
  const blank = '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="white"/><circle cx="400" cy="300" r="200" fill="none" stroke="black" stroke-width="8"/></svg>';
  await page.locator('#import-floor-plan-input').setInputFiles({ name: 'round.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(blank) });
  await expect(page.locator('.reference-image')).toBeVisible();
  await page.locator('#ref-walls-btn').click();
  await expect(page.locator('.toast')).toContainText('No walls could be made out');
});

for (const [how, width, height] of [['', 375, 740], [' this small', 320, 568], [' held sideways', 844, 390]]) {
  test(`on a phone${how}, an angled photo becomes walls`, async ({ browser }) => {
    const { context, page, seen } = await phone(browser, width, height);
    await addAngled(page);
    await page.locator('.toast').getByRole('button', { name: 'Flatten' }).tap();
    await expect(page.locator('#flatten-bar')).toContainText('Check the dots');
    await page.locator('#flatten-apply').tap();
    await expect(suggested(page)).toHaveCount(5);
    await expect(status(page)).toBeHidden();
    await expect(page.locator('.toast')).toHaveCount(0);
    const bar = await page.locator('#walls-bar').boundingBox(), room = await page.locator('#layout-canvas-wrapper').boundingBox();
    expect(bar.x).toBeGreaterThanOrEqual(room.x);
    expect(bar.x + bar.width).toBeLessThanOrEqual(room.x + room.width);
    expect(bar.height).toBeLessThan(80);
    await expect(page.locator('#walls-bar')).toContainText('Tap any that’s wrong');
    // Closing the tools slides the plan over: tap once it has stopped
    let last = '';
    await expect.poll(async () => { const now = String(await centre(suggested(page).last())), still = now === last; last = now; return still; }, { intervals: [150] }).toBe(true);
    const [x, y] = await centre(suggested(page).last());
    await fingers(page, 'touchstart', [[x, y]]);
    await fingers(page, 'touchend', [[x, y]]);
    await expect(page.locator('#walls-bar-count')).toContainText('4 walls');
    // A pinch changes nothing
    await fingers(page, 'touchstart', [[x, y]]);
    await fingers(page, 'touchstart', [[x, y], [x + 50, y]]);
    await fingers(page, 'touchmove', [[x, y], [x + 56, y]]);
    await fingers(page, 'touchend', [[x, y], [x + 56, y]]);
    await expect(page.locator('#walls-bar-count')).toContainText('4 walls');
    await shot(page, `walls-phone-${width}`);
    await page.locator('#walls-bar-add').tap();
    await expect(page.locator('.toast')).toContainText('Added 4 walls.');
    expect(seen.errors).toEqual([]);
    await context.close();
  });
}

// ── View-only links ─────────────────────────────────────────────────────────
const LINK = '/p/AbCdEfGhJkLm';
/** The page behind a link, for someone with no account. Any call but the plan's own is a mistake. */
async function visit(page, state, { name = 'Our house', status = 200 } = {}) {
  const seen = { errors: [], calls: [], status };
  page.on('pageerror', (e) => seen.errors.push(String(e)));
  await page.route((u) => u.pathname.startsWith('/api/'), (route) => {
    seen.calls.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status: seen.status, contentType: 'application/json', body: JSON.stringify(seen.status === 200 ? { name, state } : { error: 'x' }) });
  });
  await page.goto(LINK);
  return seen;
}
const stage = (page) => page.locator('#v-stage canvas');
const you = (page) => page.locator('.p-you').getAttribute('transform');

test('a shared plan is walked up the stairs and down again too', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce' }); // there at once
  const seen = await visit(page, FLIGHT), shown = page.locator('#v-floors [aria-pressed="true"]');
  await expect(stage(page)).toBeVisible();
  await expect(shown).toHaveText('1st floor');
  await page.locator('#v-walk').click();
  await expect(page.locator('#v-hint')).toContainText('the stairs');
  // Looking around for them, and up; they come out close to the top of the flight down
  const box = await stage(page).boundingBox();
  for (let i = 0; i < 24 && (await shown.textContent()) === '1st floor'; i++) {
    if (i % 3 === 0 && i) await pull(page, box.x + box.width * 0.7, box.y + box.height / 2, -box.width * 0.3, 0);
    await page.mouse.click(box.x + box.width * [0.3, 0.5, 0.7][i % 3], box.y + box.height * 0.55);
  }
  await expect(shown).toHaveText('2nd floor');
  await expect(page.locator('.p-you')).toHaveCount(1);
  await expect(page.locator('#v-walk')).toHaveText('View from above');
  await page.keyboard.press('Enter');
  await expect(shown).toHaveText('1st floor');
  expect(seen.errors).toEqual([]);
});

test('a shared plan shows the floor below through the stairs down', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  /** Upstairs, beside the deep end of the opening and looking down it. */
  const picture = async (floorBelow) => {
    const seen = await visit(page, { ...FLIGHT, roomFinishes: { 'room-500-500': { floor: floorBelow } } });
    await expect(stage(page)).toBeVisible();
    await page.getByRole('button', { name: '2nd floor' }).click();
    await page.locator('#v-walk').click();
    await expect(page.locator('.p-you')).toHaveCount(1);
    const box = await stage(page).boundingBox();
    const start = await you(page);
    await pull(page, box.x + box.width / 2, box.y + box.height / 2, 0, -130);
    await page.mouse.click(box.x + box.width * 0.72, box.y + box.height * 0.55);
    await expect.poll(() => you(page)).not.toBe(start);
    await pull(page, box.x + box.width * 0.2, box.y + box.height * 0.8, box.width * 0.5, -330);
    await page.waitForTimeout(300);
    await shot(page, `view-steps-down-${floorBelow}`);
    expect(seen.errors).toEqual([]);
    return (await stage(page).screenshot()).toString('base64');
  };
  const oak = await picture('oak');
  expect(await picture('oak')).toBe(oak);
  expect(await picture('slate')).not.toBe(oak);
});

test('a shared plan opens without an account: both floors, room names and sizes, and a walk through it', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const seen = await visit(page, publicPlan(HOUSE));
  await expect(page.locator('#v-name')).toHaveText('Our house');
  await expect(stage(page)).toBeVisible();
  await expect(page.locator('#v-3d-message')).toBeHidden();
  const { rooms } = await page.evaluate(async (state) => {
    const g = await import('/src/planGeometry.js');
    return g.planIn3D(g.savedFloors(state)[0], { perFoot: 50, unit: 'ft', thickness: 18.75 });
  }, HOUSE);
  await expect(page.locator('.p-room')).toHaveCount(rooms.length);
  await expect(page.locator('.p-text').first()).toHaveText(/\d/);
  await expect(page.locator('#v-floors button')).toHaveText(['2nd floor', '1st floor']);
  await shot(page, 'view');
  await page.getByRole('button', { name: '2nd floor' }).click();
  await expect(page.locator('.p-drawing image[href="/furniture/queen-bed.svg"]')).toHaveCount(1);
  await page.getByRole('button', { name: '1st floor' }).click();

  await page.getByRole('button', { name: 'Walk through' }).click();
  await expect(page.locator('#v-hint')).toContainText('Drag to look around');
  await expect(page.locator('.p-you')).toBeVisible();
  const start = await you(page);
  await page.keyboard.down('ArrowUp'); await page.waitForTimeout(400); await page.keyboard.up('ArrowUp');
  await expect.poll(() => you(page)).not.toBe(start);
  await shot(page, 'view-walk');
  // A room on the plan is a place to go
  const key = await page.locator('#v-room option').last().getAttribute('value');
  await page.locator('#v-room').selectOption(key);
  await expect(page.locator('#v-room')).toHaveValue(key);
  await page.getByRole('button', { name: 'View from above' }).click();
  await expect(page.locator('.p-you')).toHaveCount(0);
  expect(seen.calls).toEqual(['/api/shared-plans/AbCdEfGhJkLm']);
  expect(seen.errors).toEqual([]);
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([]);
});

test('names and labels in a shared plan are only ever text', async ({ page }) => {
  const bad = '<img src=x onerror="window.ran=1">';
  const seen = await visit(page, publicPlan({ ...HOME, labels: [{ x: 5000, y: 5000, text: bad }] }), { name: bad });
  await expect(page.locator('#v-name')).toHaveText(bad);
  await expect(page.locator('.p-name', { hasText: 'onerror' })).toHaveCount(1);
  expect(await page.evaluate(() => window.ran)).toBeUndefined();
  expect(seen.errors).toEqual([]);
});

test('a link that’s off says so, and one that didn’t load can be tried again', async ({ page }) => {
  const seen = await visit(page, publicPlan(HOME), { status: 404 });
  await expect(page.getByRole('heading', { name: 'This plan is no longer shared' })).toBeVisible();
  await expect(page.locator('#v-plan')).toBeHidden();
  await shot(page, 'view-gone');
  seen.status = 500;
  await page.reload();
  await expect(page.locator('#v-message')).toContainText('didn’t open');
  seen.status = 200;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('#v-name')).toHaveText('Our house');
  await expect(stage(page)).toBeVisible();
});

test('an empty shared plan opens, and says there’s nothing in 3D', async ({ page }) => {
  const seen = await visit(page, publicPlan({ corners: [], walls: [] }));
  await expect(page.locator('#v-3d-message')).toContainText('no rooms');
  await expect(page.locator('#v-walk')).toBeHidden();
  expect(seen.errors).toEqual([]);
});

for (const [how, width, height] of [['', 375, 740], [' held sideways', 844, 390]]) {
  test(`on a phone${how}, a shared plan fits and can be walked with a finger`, async ({ browser }) => {
    const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width, height } }), page = await context.newPage();
    const seen = await visit(page, publicPlan(HOUSE));
    await expect(stage(page)).toBeVisible();
    expect(await page.evaluate(() => [document.documentElement.scrollWidth <= innerWidth, document.documentElement.scrollHeight <= innerHeight])).toEqual([true, true]);
    for (const part of ['#v-drawing svg', '#v-stage']) expect((await page.locator(part).boundingBox()).height).toBeGreaterThan(130);
    await shot(page, `view-phone-${width}`);
    await page.locator('#v-walk').tap();
    await expect(page.locator('#v-hint')).toContainText('Tap the floor');
    const start = await you(page), box = await page.locator('#v-stage').boundingBox();
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height * 0.85);
    await expect.poll(() => you(page)).not.toBe(start);
    await shot(page, `view-phone-walk-${width}`);
    for (const id of ['#v-walk', '#v-room', '#v-pdf']) expect((await page.locator(id).boundingBox()).height).toBeGreaterThanOrEqual(44);
    expect(seen.errors).toEqual([]);
    await context.close();
  });
}

const shareButton = async (page) => { await page.locator('#layout-export-btn').click(); await page.locator('#share-plan-btn').click(); };

test('sharing a plan saves it, makes a link to copy, and stops when told to', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const links = {}, seen = await openEditor(page, { links });
  await load(page, HOME);
  await shareButton(page);
  const dialog = page.locator('#plan-share-modal'), url = page.locator('#plan-share-url');
  await expect(dialog).toContainText('Anyone with the link');
  await dialog.getByRole('button', { name: 'Save and create a link' }).click();
  await expect(url).toHaveValue(`http://localhost:5199${LINK}`);
  expect(seen.saves).toHaveLength(1);
  expect(links).toEqual({ new: 'AbCdEfGhJkLm' });
  await dialog.getByRole('button', { name: 'Copy' }).click();
  await expect(dialog.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`http://localhost:5199${LINK}`);
  await expect(page.locator('#plan-share-unsaved')).toBeHidden();
  await shot(page, 'share-dialog');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  // The same link next time, saying what it doesn't show yet
  await makeSpace(page);
  await room(page, 60, 5, 70, 15);
  await shareButton(page);
  await expect(url).toHaveValue(`http://localhost:5199${LINK}`);
  await expect(page.locator('#plan-share-unsaved')).toBeVisible();
  await dialog.getByRole('button', { name: 'Stop sharing' }).click();
  await expect(dialog.getByRole('button', { name: 'Save and create a link' })).toBeVisible();
  expect(links).toEqual({});
  expect(seen.errors).toEqual([]);
});

test('My layouts says which plans are shared, and can turn a link off', async ({ page }) => {
  const links = { one: 'AbCdEfGhJkLm' };
  await openEditor(page, { links, layouts: { one: { name: 'Home', state: HOME }, two: { name: 'Cabin', state: HOME } } });
  await page.locator('#my-layouts-toggle').click();
  const row = page.locator('.my-layouts-item', { hasText: 'Home' });
  await expect(row).toContainText('Shared, 3 views');
  await expect(page.locator('.my-layouts-item', { hasText: 'Cabin' })).not.toContainText('Shared');
  await shot(page, 'share-list');
  await row.getByRole('button', { name: 'Turn off the link to Home' }).click();
  await expect(row).not.toContainText('Shared');
  expect(links).toEqual({});
});

test('without the database script, sharing a plan isn’t offered', async ({ page }) => {
  await openEditor(page);
  await page.locator('#layout-export-btn').click();
  await expect(page.locator('#export-menu')).toBeVisible();
  await expect(page.locator('#share-plan-btn')).toBeHidden();
});

// ── Materials list ──────────────────────────────────────────────────────────
const openMaterials = async (page, touch) => {
  for (const id of ['#layout-export-btn', '#materials-btn']) await (touch ? page.locator(id).tap() : page.locator(id).click());
  await expect(page.locator('#materials-modal')).toBeVisible();
  await expect(page.locator('#materials-modal .close-modal-btn svg')).toBeVisible();
};
const buying = (page) => page.locator('.materials-buy tbody tr').evaluateAll((rows) => Object.fromEntries(rows.map((r) => [r.cells[0].innerText.replace(/\s+/g, ' '), r.cells[2].innerText])));

test('the materials list covers every floor, follows the ticks and choices, and downloads as a spreadsheet', async ({ page }) => {
  const seen = await openEditor(page);
  const middle = (x) => `room-${x}-850`;
  await load(page, { ...HOUSE, roomFinishes: { [middle(950)]: { floor: 'walnut', wall: 'sage' } } });
  const before = JSON.stringify(await state(page));
  await openMaterials(page);
  const rooms = page.locator('.materials-rooms');
  await expect(rooms.locator('.materials-floor')).toHaveText(['1st floor', '2nd floor']);
  await expect(rooms.locator('tbody tr', { hasText: 'Living room' }).locator('td').first()).toHaveText('252');
  // 420 sq ft on each floor, less the stairs' opening upstairs
  const all = await buying(page);
  expect(all['Flooring Walnut']).toBe('278 sq ft');
  expect(all['Wall paint Sage']).toMatch(/^\d gallons$/);
  await shot(page, 'materials');
  await page.getByLabel('Extra for cuts').selectOption('0');
  expect((await buying(page))['Flooring Walnut']).toBe('252 sq ft');
  for (const box of (await rooms.getByRole('checkbox').all()).slice(1)) await box.uncheck();
  expect(Object.keys(await buying(page))).toEqual(['Flooring Walnut', 'Wall paint Sage', 'Ceiling paint', 'Baseboard', 'Door and window trim']);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download spreadsheet' }).click();
  const file = await download, csv = await readFile(await file.path(), 'utf8');
  expect(file.suggestedFilename()).toBe('floor-plan-materials.csv');
  expect(csv).toContain('Flooring,Walnut,252,sq ft,252,sq ft');
  expect(csv).not.toContain('2nd floor');
  await rooms.getByRole('checkbox').first().uncheck();
  await expect(page.locator('#materials-modal')).toContainText('Tick a room');
  await expect(page.getByRole('button', { name: 'Download spreadsheet' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.locator('#materials-modal')).toHaveCount(0);
  const { materials, ...drawing } = await state(page); // the choices are saved with the plan, which is otherwise as it was
  expect(materials).toEqual({ waste: 0, coats: 2, prices: {} });
  expect(JSON.stringify(drawing)).toBe(before);
  expect(seen.errors).toEqual([]);
});

test('the materials list needs a room, and speaks meters', async ({ page }) => {
  await openEditor(page);
  await page.locator('#layout-export-btn').click();
  await page.locator('#materials-btn').click();
  await expect(page.locator('#export-message')).toContainText('Draw an enclosed room first');
  await load(page, HOME);
  await page.locator('#unit-select').selectOption('m', { force: true });
  await openMaterials(page);
  await expect(page.locator('.materials-buy')).toContainText('liters');
  await expect(page.locator('.materials-rooms td').first()).toHaveText('23.4');
});

test('on a phone the materials list fits, a room to a block', async ({ browser }) => {
  const { context, page, seen } = await phone(browser);
  await load(page, HOUSE);
  await openMaterials(page, true);
  const body = page.locator('#materials-modal .modal-body');
  expect(await body.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await shot(page, 'materials-phone');
  await page.locator('.materials-rooms').scrollIntoViewIfNeeded();
  await page.locator('.materials-rooms tbody tr').nth(2).scrollIntoViewIfNeeded();
  await shot(page, 'materials-phone-rooms');
  for (const label of await page.locator('.materials-rooms label').all()) expect((await label.boundingBox()).height).toBeGreaterThanOrEqual(44);
  expect(seen.errors).toEqual([]);
  await context.close();
});

const priceFor = (page, name) => page.getByRole('textbox', { name });
const total = (page) => page.locator('.materials-total');

test('prices add up by item and by room, are saved with the plan, and stay through an undo and a reload', async ({ page }) => {
  page.on('dialog', (d) => d.accept());
  const seen = await openEditor(page);
  await load(page, { ...HOUSE, roomFinishes: { 'room-950-850': { floor: 'walnut' } } });
  await room(page, 60, 5, 70, 15);
  await openMaterials(page);
  await expect(total(page)).toContainText('Type prices');
  await expect(page.locator('.materials-rooms .materials-cost').first()).toBeHidden();
  const walnut = priceFor(page, 'Price per sq ft of Flooring, Walnut');
  await walnut.pressSequentially('5.5'); // a key at a time: the field stays put
  await expect(walnut).toBeFocused();
  await expect(total(page)).toContainText('Total $1,529.00'); // 278 of them
  await expect(total(page)).toContainText('5 items have no price yet');
  await priceFor(page, 'Baseboard').fill('lots');
  await priceFor(page, 'Baseboard').blur();
  await expect(priceFor(page, 'Baseboard')).toHaveAttribute('aria-invalid', 'true');
  await priceFor(page, 'Baseboard').fill('$2');
  await expect(priceFor(page, 'Baseboard')).not.toHaveAttribute('aria-invalid', 'true');
  await page.getByLabel('Coats of paint').selectOption('1');
  await expect(walnut).toHaveValue('5.50');
  await shot(page, 'prices');
  const costs = await page.locator('.materials-rooms td.materials-cost').allInnerTexts(), sum = await total(page).locator('strong').innerText();
  const number = (t) => Number(t.replace(/[^\d.]/g, ''));
  expect(costs.reduce((all, t) => all + number(t), 0)).toBeCloseTo(number(sum), 2);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download spreadsheet' }).click();
  expect(await readFile(await (await download).path(), 'utf8')).toContain('Flooring,Walnut,252,sq ft,278,sq ft,5.5,1529');
  await page.keyboard.press('Escape');

  // Undoing the room leaves the prices alone
  await undo(page);
  expect((await state(page)).materials).toEqual({ waste: 0.1, coats: 1, prices: { 'floor:walnut': { price: 5.5, unit: 'ft' }, baseboard: { price: 2, unit: 'ft' } } });
  await page.locator('#layout-save-btn').click();
  await expect.poll(() => seen.saves.length).toBe(1);
  expect(seen.saves[0].state.materials.prices.baseboard.price).toBe(2);
  // Changing only a price is a change to save, and is kept if the page closes first
  await openMaterials(page);
  await priceFor(page, 'Baseboard').fill('3');
  await page.waitForTimeout(500);
  await page.reload();
  await ready(page);
  await expect(page.locator('.toast')).toContainText('Your unsaved changes are back');
  await openMaterials(page);
  await expect(priceFor(page, 'Baseboard')).toHaveValue('3.00');
  await expect(page.getByLabel('Coats of paint')).toHaveValue('1');
  expect(seen.errors).toEqual([]);
});

test('one plan’s prices never show in another, and a change of units keeps what they mean', async ({ page }) => {
  await openEditor(page);
  await load(page, HOME);
  await openMaterials(page);
  await priceFor(page, 'Flooring').fill('5');
  const feet = await total(page).locator('strong').innerText();
  await page.keyboard.press('Escape');
  await page.locator('#unit-select').selectOption('m', { force: true });
  await openMaterials(page);
  await expect(priceFor(page, 'Flooring')).toHaveValue('53.82');
  const number = (t) => Number(t.replace(/[^\d.]/g, ''));
  expect(Math.abs(number(await total(page).locator('strong').innerText()) / number(feet) - 1)).toBeLessThan(0.03); // both round up what to buy
  await page.keyboard.press('Escape');
  await load(page, HOUSE);
  await openMaterials(page);
  await expect(priceFor(page, 'Flooring')).toHaveValue('');
});

test('on a phone, prices can be typed and the total stays in sight', async ({ browser }) => {
  const { context, page, seen } = await phone(browser);
  await load(page, HOUSE);
  await openMaterials(page, true);
  for (const [name, price] of [['Flooring', '5'], ['Wall paint', '42'], ['Baseboard', '1.75']]) await priceFor(page, name).fill(price);
  expect((await priceFor(page, 'Flooring').boundingBox()).height).toBeGreaterThan(43.99); // 44, as measured
  await expect(total(page)).toBeInViewport();
  const body = page.locator('#materials-modal .modal-body');
  expect(await body.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await body.evaluate((el) => { el.scrollTop = 0; });
  await page.waitForTimeout(300);
  await shot(page, 'prices-phone');
  expect(seen.errors).toEqual([]);
  await context.close();
});

// ── Options and comparing ───────────────────────────────────────────────────
const inLayouts = async (page, name) => { await page.locator('#my-layouts-toggle').click(); await page.locator('#my-layouts-panel').getByRole('button', { name }).click(); };
const comparing = (page) => page.locator('#compare-modal');
const row = (page, name) => comparing(page).locator('.plan-compare-table tbody tr').filter({ has: page.getByRole('rowheader', { name, exact: true }) }).locator('td').allInnerTexts();
/** HOUSE with the wall between its two rooms 3 ft further left on the main floor. */
const MOVED = { ...HOUSE, corners: HOUSE.corners.map((c) => (c.x === 1400 ? { ...c, x: 1250 } : c)) };

test('a plan is copied as an option, changed, and compared with the one it came from', async ({ page }) => {
  const layouts = { one: { name: 'Home', state: HOUSE } }, seen = await openEditor(page, { layouts });
  await load(page, HOUSE, { id: 'one', name: 'Home' });
  await page.evaluate(() => { document.getElementById('layout-name-display').textContent = 'Home'; });
  if (process.env.SHOTS) {
    await page.locator('#my-layouts-toggle').click();
    await page.waitForTimeout(500);
    await shot(page, 'try-desktop');
    await page.locator('#my-layouts-close').click();
  }
  await inLayouts(page, /^Try another version/);
  await expect(page.locator('.toast')).toContainText('You’re now in “Home – Option B”. “Home” stays as it was.');
  await expect(page.locator('#layout-name-display')).toHaveText('Home – Option B');
  await expect(page.locator('#my-layouts-panel')).toBeHidden();
  expect(seen.saves.map((s) => [s.method, s.name])).toEqual([['POST', 'Home – Option B']]);
  // What's drawn now goes to the copy
  await makeSpace(page, 2);
  await room(page, 10, 28, 20, 38);
  await page.locator('#layout-save-btn').click();
  await expect.poll(() => seen.saves.length).toBe(2);
  expect(seen.saves[1]).toMatchObject({ method: 'PUT', id: 'new', name: 'Home – Option B' });
  expect(layouts.one.state).toEqual(HOUSE);

  await inLayouts(page, /^Compare/);
  await expect(comparing(page).getByLabel('Plan A').locator('option:checked')).toHaveText('Home');
  await expect(comparing(page).locator('select').nth(1).locator('option:checked')).toHaveText('Home – Option B (open now)');
  await expect.poll(() => row(page, 'Rooms')).toEqual(['4', '5', '+1']);
  expect(await row(page, 'Floor area')).toEqual(['840 sq ft', '940 sq ft', '+100 sq ft']);
  expect((await row(page, 'Room')).slice(0, 3)).toEqual(['–', expect.stringMatching(/^100 sq ft/), 'New']);
  expect(seen.errors).toEqual([]);
});

test('two plans side by side: same scale, each floor, room differences and costs, and either can be opened', async ({ page }) => {
  const priced = { ...MOVED, materials: { waste: 0.1, coats: 2, prices: { 'floor:': { price: 5, unit: 'ft' } } } };
  const seen = await openEditor(page, { layouts: { one: { name: 'Home', state: HOUSE }, two: { name: 'Home – Option B', state: priced }, three: { name: 'Cabin', state: HOME } } });
  await load(page, HOUSE, { id: 'one', name: 'Home' });
  await page.evaluate(() => { document.getElementById('layout-name-display').textContent = 'Home'; });
  const before = JSON.stringify(await state(page));
  await inLayouts(page, /^Compare/);
  await expect.poll(() => row(page, 'Living room')).toEqual([expect.stringMatching(/^252 sq ft/), expect.stringMatching(/^210 sq ft/), '−42 sq ft']);
  expect((await row(page, 'Bedroom')).map((v) => v.split('\n')[0])).toEqual(['168 sq ft', '210 sq ft', '+42 sq ft', '252 sq ft', '252 sq ft', 'Same']); // one on each floor
  expect((await row(page, 'Floor area')).at(-1)).toBe('Same');
  expect(await row(page, 'Materials, all rooms')).toEqual([expect.stringContaining('$4,530.00'), expect.stringContaining('$4,530.00'), 'Same']);
  const scale = () => comparing(page).locator('.p-drawing').evaluateAll((all) => all.map((svg) => svg.getAttribute('viewBox').split(' ').slice(2).join(' ')));
  expect(new Set(await scale()).size).toBe(1);
  const pick = await comparing(page).getByLabel('Plan B').boundingBox(), sheet = await comparing(page).locator('.p-drawing').nth(1).boundingBox();
  expect(pick.y + pick.height).toBeLessThanOrEqual(sheet.y); // each plan's name is over it
  expect(pick.x).toBeGreaterThan(sheet.x - 2);
  await page.waitForTimeout(400);
  await shot(page, 'compare');
  await comparing(page).getByRole('button', { name: '2nd floor' }).click();
  await expect(comparing(page).locator('.p-drawing image[href="/furniture/queen-bed.svg"]')).toHaveCount(2);

  // Another plan, with no 2nd floor
  await comparing(page).getByLabel('Plan B').selectOption('three');
  await expect(comparing(page)).toContainText('This plan doesn’t have this floor.');
  expect((await row(page, 'Floor area')).at(-1)).toBe('−420 sq ft');
  // Picking the other side's plan swaps them
  await comparing(page).getByLabel('Plan B').selectOption('one');
  await expect(comparing(page).getByLabel('Plan A')).toHaveValue('three');
  await expect.poll(async () => (await row(page, 'Floor area')).at(-1)).toBe('+420 sq ft');
  expect(JSON.stringify(await state(page))).toBe(before);
  await comparing(page).getByRole('button', { name: 'Open Cabin in the editor' }).click();
  await expect(page.locator('#layout-name-display')).toHaveText('Cabin');
  await expect(comparing(page)).toHaveCount(0);
  expect(seen.errors).toEqual([]);
});

test('comparing says when there is only one plan, and when one doesn’t open', async ({ page }) => {
  const layouts = { one: { name: 'Home', state: HOME } };
  await openEditor(page, { layouts });
  await load(page, HOME, { id: 'one', name: 'Home' });
  await inLayouts(page, /^Compare/);
  await expect(page.locator('.toast')).toContainText('Comparing takes two plans');
  await expect(comparing(page)).toHaveCount(0);
  await page.locator('#my-layouts-close').click();
  layouts.two = { name: 'Cabin', state: HOME };
  let down = true;
  await page.route('**/api/layouts/two', (route) => (down ? route.abort() : route.fallback()));
  await inLayouts(page, /^Compare/);
  await expect(comparing(page)).toContainText('The plans didn’t open');
  down = false;
  await comparing(page).getByRole('button', { name: 'Try again' }).click();
  await expect(comparing(page).locator('.p-drawing')).toHaveCount(2);
  await expect(comparing(page).getByRole('button', { name: 'Try again' })).toBeHidden();
});

test('copying a plan keeps what wasn’t saved: in the plan and in the copy', async ({ page }) => {
  const seen = await openEditor(page);
  await inLayouts(page, /^Try another version/);
  await expect(page.locator('.toast')).toContainText('Draw something first');
  await page.locator('#my-layouts-close').click();
  await room(page, 5, 5, 20, 20);
  await inLayouts(page, /^Try another version/);
  await expect(page.locator('#layout-name-display')).toHaveText(/– Option B$/);
  expect(seen.saves.map((s) => [s.method, s.state.walls.length])).toEqual([['POST', 4], ['POST', 4]]);
});

test('on a phone, two plans compare one above the other', async ({ browser }) => {
  const { context, page, seen } = await phone(browser);
  await load(page, HOUSE);
  await room(page, 10, 28, 20, 38);
  await page.evaluate(async () => { const editor = (await import('/src/floorPlanEditor.js')).default; window.kept = editor.getState(); });
  await page.route('**/api/layouts/two', (route) => route.fulfill({ json: { id: 'two', name: 'A long name for another option of the same house', state: MOVED } }));
  await page.route('**/api/layouts?*', (route) => route.fulfill({ json: { layouts: [{ id: 'two', name: 'A long name for another option of the same house', updated_at: '2026-01-01T00:00:00Z' }] } }));
  await page.locator('#my-layouts-toggle').tap();
  await page.locator('#plan-compare-btn').tap();
  await expect(comparing(page).locator('.p-drawing')).toHaveCount(2);
  const body = comparing(page).locator('.modal-body');
  expect(await body.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.waitForTimeout(400);
  await shot(page, 'compare-phone');
  await body.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await shot(page, 'compare-phone-rooms');
  expect(seen.errors).toEqual([]);
  await context.close();
});

test('signing out closes the comparison', async ({ page }) => {
  await openEditor(page, { layouts: { one: { name: 'Home', state: HOME }, two: { name: 'Cabin', state: HOME } } });
  await mockSignIn(page);
  await load(page, HOME, { id: 'one', name: 'Home' });
  await inLayouts(page, /^Compare/);
  await expect(comparing(page).locator('.p-drawing')).toHaveCount(2);
  // From under the window, as signing out in another tab does
  await page.evaluate(() => document.getElementById('logout-btn').click());
  await expect(comparing(page)).toHaveCount(0);
});

// ── What's wrong with a plan ───────────────────────────────────────────────
const checkBtn = (page) => page.locator('#plan-check-btn');
const problems = (page) => page.locator('.plan-check-list button');
const problemTitles = (page) => page.locator('.plan-check-list strong').allInnerTexts();
/** HOME, with the bookshelf standing in the wall between its rooms. */
const FAULTY = { ...HOME, furniture: HOME.furniture.map((f) => (f.typeId === 'bookshelf' ? { ...f, name: 'Bookshelf', x: 1240 } : f)) };

test('the plan check lists what is wrong, goes to it, and keeps up with changes', async ({ page }) => {
  const seen = await openEditor(page);
  await load(page, HOME);
  const before = JSON.stringify(await state(page));
  await checkBtn(page).click();
  await expect(page.locator('.plan-check-said')).toHaveText('No problems found.');
  await expect(checkBtn(page)).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.check-marks > g')).toHaveCount(0);

  await load(page, FAULTY);
  await expect(page.locator('.plan-check-said')).toHaveText('1 thing to look at');
  expect(await problemTitles(page)).toEqual(['Bookshelf runs into a wall']);
  await expect(page.locator('.check-marks text')).toHaveText('1');
  await problems(page).click();
  const mark = await page.locator('.check-marks circle').boundingBox(), list = await page.locator('#plan-check').boundingBox();
  expect(mark.x + mark.width).toBeLessThan(list.x);
  await expect(page.locator('.furniture-item.selected, [data-furniture-id].selected')).toHaveCount(1);
  await page.locator('#zoom-in-btn').click();
  expect((await page.locator('.check-marks circle').boundingBox()).width).toBeCloseTo(mark.width, 0); // the same size at any zoom
  await page.locator('#zoom-fit-btn').click();
  await page.waitForTimeout(300);
  await shot(page, 'check');

  // Deleting what was picked out settles it, and undoing brings it back
  await problems(page).click();
  await page.keyboard.press('Delete');
  await expect(page.locator('.plan-check-said')).toHaveText('No problems found.');
  await undo(page);
  await expect(problems(page)).toHaveCount(1);

  await page.getByRole('button', { name: 'Close the plan check' }).click();
  await expect(page.locator('#plan-check, .check-marks')).toHaveCount(0);
  await expect(checkBtn(page)).toHaveAttribute('aria-expanded', 'false');
  await load(page, HOME);
  expect(JSON.stringify(await state(page))).toBe(before); // looking changes nothing
  expect(seen.errors || []).toEqual([]);
});

test('the plan check finds a piece standing in another, until it is moved clear', async ({ page }) => {
  await openEditor(page);
  await load(page, { ...HOME, furniture: HOME.furniture.map((f) => (f.typeId === 'nightstand' ? { ...f, name: 'Nightstand', x: 1520 } : { ...f, name: f.typeId === 'queen-bed' ? 'Queen Bed' : f.name })) });
  await checkBtn(page).click();
  await expect(problems(page)).toHaveCount(1);
  expect(await problemTitles(page)).toEqual(['Nightstand overlaps the queen bed']);
  await problems(page).click();
  await expect(page.locator('[data-furniture-id].selected')).toHaveCount(1);
  await page.waitForTimeout(300);
  await shot(page, 'check-overlap');
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowLeft');
  await expect(page.locator('.plan-check-said')).toHaveText('No problems found.');
});

test('the plan check covers every floor, and goes to the one a problem is on', async ({ page }) => {
  await openEditor(page);
  const [first, second] = HOUSE.floors;
  await load(page, { ...HOME, floors: [first, { ...second, plan: FAULTY }] });
  await checkBtn(page).click();
  await expect(problems(page)).toHaveCount(1);
  await expect(page.locator('.plan-check-floor')).toHaveText('2nd floor');
  await expect(page.locator('.check-marks > g')).toHaveCount(0); // it isn't on this floor
  await problems(page).click();
  await expect(page.locator('#floors-current')).toHaveText('2nd floor');
  await expect(page.locator('.check-marks > g')).toHaveCount(1);
  await expect(page.locator('[data-furniture-id].selected')).toHaveCount(1);
});

test('a blocked door is picked out, and the marks stay out of exports', async ({ page }) => {
  await openEditor(page);
  await load(page, HOUSE);
  await checkBtn(page).click();
  await expect(problems(page)).toHaveCount(3);
  expect(await problemTitles(page)).toEqual(['A door in Living room is blocked', 'The door between Bedroom and Living room is blocked', 'The stairs up have no top on 2nd floor']);
  await problems(page).first().click();
  await expect(page.locator('.door-element.selected')).toHaveCount(1);
  await page.waitForTimeout(300);
  await shot(page, 'check-doors');
  await page.locator('#layout-export-btn').click();
  const [file] = await Promise.all([page.waitForEvent('download'), page.locator('#export-svg-btn').click()]);
  const svg = await readFile(await file.path(), 'utf8');
  expect(svg).toContain('<svg');
  expect(svg).not.toContain('check-marks');
});

for (const [width, height] of [[375, 740], [320, 568], [844, 390]]) test(`the plan check fits a phone, ${width} wide`, async ({ browser }) => {
  const { context, page } = await phone(browser, width, height);
  await load(page, HOUSE);
  await page.waitForTimeout(300);
  await shot(page, `check-phone-${width}-shut`);
  const button = await checkBtn(page).boundingBox(), floors = await page.locator('#floors-btn').boundingBox();
  expect(Math.min(button.width, button.height)).toBeGreaterThanOrEqual(44);
  expect(button.x).toBeGreaterThanOrEqual(floors.x + floors.width);
  expect(button.x + button.width).toBeLessThanOrEqual(width);
  await checkBtn(page).tap();
  await expect(problems(page)).toHaveCount(3);
  await problems(page).nth(1).tap();
  await page.waitForTimeout(300);
  await shot(page, `check-phone-${width}`);
  const mark = await page.locator('.check-marks > g').nth(1).boundingBox(), list = await page.locator('#plan-check').boundingBox();
  expect(mark.y + mark.height <= list.y || mark.x + mark.width <= list.x).toBe(true); // not under the list
  await page.getByRole('button', { name: 'Close the plan check' }).tap();
  await expect(page.locator('#plan-check')).toHaveCount(0);
  await context.close();
});

test('signing out closes the plan check', async ({ page }) => {
  await openEditor(page);
  const { signedOutElsewhere } = await mockSignIn(page);
  await load(page, FAULTY);
  await checkBtn(page).click();
  await expect(problems(page)).toHaveCount(1);
  await signedOutElsewhere();
  await expect(page.locator('#plan-check, .check-marks')).toHaveCount(0);
});

test('the plan check has room in the bar at any width, or stands over the plan', async ({ page }) => {
  await openEditor(page);
  await load(page, HOUSE);
  for (const width of [1440, 1366, 1320, 1280, 1265, 1230, 1180, 1100, 1024, 960, 900, 800, 375, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await page.waitForTimeout(100);
    const [button, ...others] = await Promise.all(['#plan-check-btn', '#floors-btn', '#import-floor-plan-btn', '#zoom-out-btn', '#tool-hint-btn'].map((id) => page.locator(id).boundingBox()));
    for (const other of others) {
      const apart = other.x >= button.x + button.width || button.x >= other.x + other.width || other.y >= button.y + button.height || button.y >= other.y + other.height;
      expect(apart, `at ${width}`).toBe(true);
    }
    const plan = await page.locator('.layout-canvas-container').boundingBox();
    expect(button.x + button.width).toBeLessThanOrEqual(plan.x + plan.width);
    expect(others.at(-1).x + others.at(-1).width, `the hint button at ${width}`).toBeLessThanOrEqual(plan.x + plan.width);
  }
});

// ── Ready-made plans ───────────────────────────────────────────────────────
const starters = (page) => page.locator('#starters-modal');
const starter = (page, name) => starters(page).getByRole('button', { name });
const inPlan = async (page) => { const s = await state(page); return [s.walls.length > 0, s.floors?.length || 1, Object.values(s.roomNames).sort()]; };

test('an empty page offers ready-made plans, and one opens as a new plan to change and save', async ({ page }) => {
  const seen = await openEditor(page);
  const button = await page.locator('#empty-starters-btn').boundingBox(), hint = await page.locator('#layout-empty-hint').boundingBox();
  expect(Math.abs(button.x + button.width / 2 - hint.x - hint.width / 2)).toBeLessThan(2);
  await shot(page, 'starters-empty');
  await page.locator('#empty-starters-btn').click();
  await expect(starters(page).locator('.starter-card')).toHaveCount(5);
  await expect(starter(page, /Two-bedroom apartment/)).toContainText(/2\sbedrooms · 1\sbathroom · 936\ssq\sft/);
  await page.waitForTimeout(400);
  await shot(page, 'starters');
  await page.keyboard.press('Escape');
  await expect(starters(page)).toHaveCount(0);
  await page.locator('#empty-starters-btn').click();
  await starter(page, /One-bedroom apartment/).click();
  await expect(starters(page)).toHaveCount(0);
  await expect(page.locator('#layout-empty-hint')).toBeHidden();
  await expect(page.locator('#layout-name-display')).toHaveText('One-bedroom apartment');
  expect(await inPlan(page)).toEqual([true, 1, ['Bathroom', 'Bedroom', 'Closet', 'Entry', 'Kitchen', 'Living room']]);
  await expect(page.locator('.room-name-label')).toHaveCount(6);
  await checkBtn(page).click();
  await expect(page.locator('.plan-check-said')).toHaveText('No problems found.');
  await page.getByRole('button', { name: 'Close the plan check' }).click();
  await page.waitForTimeout(300);
  await shot(page, 'starter-open');
  // Undo has nothing of it to take apart, and a change to it can be undone
  const opened = (await state(page)).furniture.length;
  await undo(page);
  expect((await state(page)).furniture).toHaveLength(opened);
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Delete');
  expect((await state(page)).furniture).toHaveLength(0);
  await undo(page);
  expect((await state(page)).furniture).toHaveLength(opened);
  await save(page);
  expect(seen.saves.map((s) => [s.method, s.name])).toEqual([['POST', 'One-bedroom apartment']]);
});

test('every ready-made plan opens as it was drawn, with its floors, and stays the same when opened again', async ({ page }) => {
  await openEditor(page);
  for (const [name, floors] of [['Studio apartment', 1], ['One-bedroom', 1], ['Two-bedroom', 1], ['Three-bedroom', 1], ['Two-story', 2]]) {
    await inLayouts(page, /^Start from/);
    await starter(page, new RegExp(name)).click(); // nothing changed, so nothing to ask about
    await expect(starters(page)).toHaveCount(0);
    expect((await inPlan(page)).slice(0, 2)).toEqual([true, floors]);
    const first = await state(page);
    await load(page, first);
    expect(await state(page)).toEqual(first);
    await page.waitForTimeout(250);
    await shot(page, `starter-${name.toLowerCase().split(' ')[0]}`);
  }
  await goTo(page, '2nd floor');
  await page.waitForTimeout(250);
  await shot(page, 'starter-two-story-up');
  await page.locator('#plan-3d-btn').click();
  await expect(live(page)).toBeVisible();
  await page.waitForTimeout(1500);
  await shot(page, 'starter-3d');
});

test('a ready-made plan asks before replacing unsaved work, and never saves over the plan that was open', async ({ page }) => {
  const seen = await openEditor(page, { layouts: { one: { name: 'Home', state: HOME } } });
  await load(page, HOME, { id: 'one', name: 'Home' });
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ArrowRight');
  const mine = JSON.stringify(await state(page));
  await inLayouts(page, /^Start from/);
  await starter(page, /Studio/).click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).last().click();
  expect(JSON.stringify(await state(page))).toBe(mine);
  await expect(starters(page)).toBeVisible();
  await starter(page, /Studio/).click();
  await page.getByRole('button', { name: 'Open', exact: true }).last().click();
  await expect(starters(page)).toHaveCount(0);
  await expect(page.locator('#layout-name-display')).toHaveText('Studio apartment');
  await save(page);
  expect(seen.saves.map((s) => [s.method, s.name])).toEqual([['POST', 'Studio apartment']]);
});

for (const [width, height] of [[375, 740], [320, 568], [844, 390]]) test(`ready-made plans on a phone, ${width} wide`, async ({ browser }) => {
  const { context, page } = await phone(browser, width, height);
  const button = await page.locator('#empty-starters-btn').boundingBox(), wrapper = await page.locator('#layout-canvas-wrapper').boundingBox();
  expect(button.height).toBeGreaterThanOrEqual(44);
  expect(button.y).toBeGreaterThanOrEqual(wrapper.y);
  expect(button.y + button.height).toBeLessThanOrEqual(wrapper.y + wrapper.height);
  for (const id of ['#floors-btn', '#plan-check-btn']) {
    const other = await page.locator(id).boundingBox(), hint = await page.locator('#layout-empty-hint').boundingBox();
    expect(other.y >= hint.y + hint.height || other.x >= hint.x + hint.width || hint.x >= other.x + other.width, id).toBe(true);
  }
  await shot(page, `starters-empty-${width}`);
  await page.locator('#empty-starters-btn').tap();
  await page.waitForTimeout(400);
  await shot(page, `starters-phone-${width}`);
  await starter(page, /Two-story/).tap();
  await expect(starters(page)).toHaveCount(0);
  expect((await inPlan(page))[1]).toBe(2);
  await context.close();
});

test('signing out closes the ready-made plans', async ({ page }) => {
  await openEditor(page);
  const { signedOutElsewhere } = await mockSignIn(page);
  await page.locator('#empty-starters-btn').click();
  await expect(starters(page)).toBeVisible();
  await signedOutElsewhere();
  await expect(starters(page)).toHaveCount(0);
});

// ── The whole plan flipped or turned ───────────────────────────────────────
const flipBtn = (page) => page.locator('#plan-flip-btn'), turnBtn = (page) => page.locator('#plan-turn-btn');
const cornersIn = (s) => s.corners.map((c) => [c.x, c.y]);

test('a whole plan is flipped, on every floor, as one step to undo', async ({ page }) => {
  await openEditor(page);
  await load(page, { ...HOUSE, roomNames: { 'room-950-850': 'Lounge' }, roomFinishes: { 'room-950-850': { floor: 'walnut' } } });
  const before = await state(page);
  await page.waitForTimeout(250);
  await shot(page, 'flip-before');
  await flipBtn(page).click();
  await expect(page.locator('.toast')).toContainText('Every floor was flipped.');
  const after = await state(page);
  expect(cornersIn(after)).toEqual(cornersIn(before).map(([x, y]) => [2500 - x, y]));
  expect(cornersIn(after.floors[1].plan)).toEqual(cornersIn(before.floors[1].plan).map(([x, y]) => [2500 - x, y]));
  expect(after.roomNames).toEqual({ 'room-1550-850': 'Lounge' });
  expect(after.roomFinishes).toEqual({ 'room-1550-850': { floor: 'walnut' } });
  await expect(page.locator('.room-name-label', { hasText: 'Lounge' })).toHaveCount(1);
  await page.waitForTimeout(250);
  await shot(page, 'flip-after');
  await undo(page);
  expect(await state(page)).toEqual(before);
  await page.locator('#layout-redo-btn').click();
  expect(await state(page)).toEqual(after);
  // From upstairs, it stays upstairs
  await goTo(page, '2nd floor');
  await flipBtn(page).click();
  await expect(page.locator('#floors-current')).toHaveText('2nd floor');
  expect(cornersIn(await state(page))).toEqual(cornersIn(before));
});

test('a whole plan is turned, four times round to where it was, and still saves as the same plan', async ({ page }) => {
  const seen = await openEditor(page, { layouts: { one: { name: 'Home', state: HOME } } });
  await load(page, HOME, { id: 'one', name: 'Home' });
  const before = await state(page);
  await page.locator('#plan-3d-btn').click();
  await expect(live(page)).toBeVisible();
  await turnBtn(page).click();
  const once = await state(page), size = (s) => [0, 1].map((i) => { const all = cornersIn(s).map((p) => p[i]); return Math.max(...all) - Math.min(...all); });
  expect(size(once)).toEqual(size(before).reverse());
  await page.waitForTimeout(1200);
  await shot(page, 'turned-3d');
  for (let i = 0; i < 3; i++) await turnBtn(page).click();
  expect(cornersIn(await state(page))).toEqual(cornersIn(before));
  expect((await state(page)).furniture.map((f) => [f.x, f.y, f.rotation])).toEqual(before.furniture.map((f) => [f.x, f.y, f.rotation]));
  await turnBtn(page).click();
  await save(page);
  expect(seen.saves.map((s) => s.method)).toEqual(['PUT']);
});

test('a traced image is flipped and turned with the plan', async ({ page }) => {
  await openEditor(page);
  // Red on the left and blue on the right, green along the bottom
  const dataUrl = await page.evaluate(() => {
    const c = Object.assign(document.createElement('canvas'), { width: 80, height: 40 }), x = c.getContext('2d');
    for (const [color, ...box] of [['#f00', 0, 0, 40, 30], ['#00f', 40, 0, 40, 30], ['#0f0', 0, 30, 80, 10]]) { x.fillStyle = color; x.fillRect(...box); }
    return c.toDataURL('image/png');
  });
  await load(page, { ...HOME, referenceImages: [{ id: 'img', dataUrl, x: 500, y: 500, width: 800, height: 400, originalWidth: 80, originalHeight: 40, opacity: 0.5 }] });
  const look = async () => {
    const { referenceImages: [i] } = await state(page);
    return [i.x, i.y, i.width, i.height, await page.evaluate(async (src) => {
      const img = new Image(); img.src = src; await img.decode();
      const c = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height }), x = c.getContext('2d'); x.drawImage(img, 0, 0);
      const at = (u, v) => { const [r, g, b] = x.getImageData(Math.floor(img.width * u), Math.floor(img.height * v), 1, 1).data; return r > 200 ? 'red' : g > 200 ? 'green' : b > 200 ? 'blue' : '?'; };
      return [img.width, img.height, at(0.1, 0.1), at(0.9, 0.1), at(0.9, 0.9), at(0.1, 0.9)].join(' ');
    }, i.dataUrl)];
  };
  await flipBtn(page).click();
  await expect.poll(look).toEqual([1200, 500, 800, 400, '80 40 blue red green green']);
  await undo(page);
  await expect.poll(look).toEqual([500, 500, 800, 400, '80 40 red blue green green']);
  await turnBtn(page).click();
  await expect.poll(async () => (await look())[4]).toBe('40 80 green red blue green');
  const [, , w, h] = await look();
  expect([w, h]).toEqual([400, 800]);
});

test('flipping keeps doors where they were on their walls, and an empty page has nothing to flip', async ({ page }) => {
  await openEditor(page);
  await flipBtn(page).click();
  await turnBtn(page).click();
  await expect(page.locator('#layout-empty-hint')).toBeVisible();
  await load(page, HOME);
  const box = async (sel) => page.locator(sel).evaluateAll((els) => els.map((e) => { const b = e.getBBox(), m = e.getCTM(), g = document.getElementById('floor-plan-group').getCTM().inverse().multiply(m); const xs = [b.x, b.x + b.width].flatMap((x) => [b.y, b.y + b.height].map((y) => [g.a * x + g.c * y + g.e, g.b * x + g.d * y + g.f])); return [Math.min(...xs.map((p) => p[0])), Math.max(...xs.map((p) => p[0])), Math.min(...xs.map((p) => p[1])), Math.max(...xs.map((p) => p[1]))].map(Math.round); }));
  const before = await box('.door-element');
  await flipBtn(page).click();
  const after = await box('.door-element');
  expect(after.length).toBe(2);
  after.forEach(([l, r, t, b], i) => { const [x, y, z, w] = before[i]; [[l, 2500 - y], [r, 2500 - x], [t, z], [b, w]].forEach(([got, want]) => expect(Math.abs(got - want)).toBeLessThanOrEqual(2)); });
});

for (const width of [375, 320]) test(`a plan is flipped from a phone’s options, ${width} wide`, async ({ browser }) => {
  const { context, page } = await phone(browser, width, 740);
  await load(page, HOME);
  await page.locator('#layout-options-toggle').tap();
  await expect(flipBtn(page)).toBeVisible();
  for (const b of [flipBtn(page), turnBtn(page)]) {
    const box = await b.boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(await b.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
  }
  await shot(page, `flip-phone-${width}`);
  await flipBtn(page).tap();
  expect(cornersIn(await state(page))[0]).toEqual([2000, 500]);
  await context.close();
});

// ── Lining furniture up ────────────────────────────────────────────────────
const guides = (page, kind = '') => page.locator(`#furniture-guides ${kind}`);
const pieceOf = async (page, id) => (await state(page)).furniture.find((f) => f.id === id);
/** One 30 by 20 ft room with a sofa in the middle and what's to be dragged. */
const LOUNGE = { corners: [[0, 0], [1500, 0], [1500, 1000], [0, 1000]].map(([x, y], i) => ({ id: `c${i}`, x: x + 500, y: y + 500, wallIds: [] })), walls: [0, 1, 2, 3].map((i) => ({ id: `w${i}`, startId: `c${i}`, endId: `c${(i + 1) % 4}`, openings: [] })), labels: [], furniture: [['sofa', 1005, 900, 350, 150], ['coffee-table', 650, 1250, 200, 100]].map(([typeId, x, y, width, height], i) => ({ id: `f${i}`, typeId, name: typeId, x, y, width, height, rotation: 0 })) };
/** Press on a piece and move by so many plan units, still holding it. */
async function hold(page, id, dx, dy) {
  const f = await pieceOf(page, id), from = await at(page, (f.x + f.width / 2) / 50, (f.y + f.height / 2) / 50), to = await at(page, (f.x + f.width / 2 + dx) / 50, (f.y + f.height / 2 + dy) / 50);
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2);
  await page.mouse.move(...to, { steps: 3 });
}

test('dragged furniture lines up with other furniture, shows how far it is, and is one step to undo', async ({ page }) => {
  await openEditor(page);
  await load(page, LOUNGE);
  const before = await state(page);
  // The table's middle to near the sofa's, below it
  await hold(page, 'f1', 1180 - 750 + 6, -110);
  expect((await pieceOf(page, 'f1')).x).toBe(1080); // 1005 + 175 - 100, which isn't on the grid
  await expect(guides(page, '.line-up')).toHaveCount(1);
  const labels = await guides(page, 'text').allTextContents();
  expect(labels).toHaveLength(4);
  const f = await pieceOf(page, 'f1');
  expect(labels[2]).toBe(await page.evaluate(async (d) => (await import('/src/planGeometry.js')).formatLength(d / 50, 'ft'), f.y - 1050));
  await shot(page, 'line-up');
  await page.mouse.up();
  await expect(guides(page, 'line')).toHaveCount(0);
  expect((await pieceOf(page, 'f1')).x).toBe(1080);
  await undo(page);
  expect(await state(page)).toEqual(before);

  // With Alt, it only goes by the grid
  await page.keyboard.down('Alt');
  await hold(page, 'f1', 1180 - 750 + 6, -110);
  expect((await pieceOf(page, 'f1')).x % 12.5).toBe(0);
  await expect(guides(page, '.line-up')).toHaveCount(0);
  await page.mouse.up();
  await page.keyboard.up('Alt');
});

test('against a wall, a nightstand evens up its gap with the one across the bed', async ({ page }) => {
  await openEditor(page);
  const pieces = [['queen-bed', 1003, 510, 250, 325], ['nightstand', 868, 510, 100, 100], ['nightstand', 1500, 800, 100, 100]];
  await load(page, { ...LOUNGE, furniture: pieces.map(([typeId, x, y, width, height], i) => ({ id: `f${i}`, typeId, name: typeId, x, y, width, height, rotation: 0 })) });
  // 35 on the left, so 35 on the right: at 1288, against the wall
  await hold(page, 'f2', 1288 - 1500 + 5, 510 - 800 + 4);
  const f = await pieceOf(page, 'f2');
  expect(f.x).toBeCloseTo(1288, 5);
  expect(f.y).toBeCloseTo((await state(page)).wallThickness / 2 + 500, 5);
  await expect(guides(page, 'text.is-equal')).toHaveCount(2);
  const [a, b] = await guides(page, 'text.is-equal').allTextContents();
  expect(a).toBe('0\' 8"');
  expect(b).toBe(a);
  await shot(page, 'line-up-gap');
  await page.mouse.up();
});

test('furniture in the next room is left out of it, and a drag that is cut short leaves nothing behind', async ({ page }) => {
  await openEditor(page);
  await load(page, HOME);
  // The wardrobe, level with the armchair on the other side of the wall
  const chair = await pieceOf(page, 'f3'), robe = await pieceOf(page, 'f8');
  await hold(page, 'f8', -60, chair.y - robe.y + 4);
  await expect(guides(page, 'text').first()).toBeVisible();
  expect((await pieceOf(page, 'f8')).y).not.toBe(chair.y + 0.001);
  const lines = await guides(page, '.line-up').evaluateAll((els) => els.map((e) => +e.getAttribute('x1')));
  for (const x of lines) expect(x).toBeGreaterThan(1400);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(guides(page, 'line')).toHaveCount(0);
  await page.mouse.up();
});

test('furniture lines up under a finger', async ({ browser }) => {
  const { context, page } = await phone(browser);
  await load(page, LOUNGE);
  await page.waitForTimeout(300);
  const from = await at(page, 15, 26), to = await at(page, 1184 / 50, 23.6);
  await fingers(page, 'touchstart', [from]);
  for (const t of [0.3, 0.7, 1]) await fingers(page, 'touchmove', [[from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t]]);
  expect((await pieceOf(page, 'f1')).x).toBe(1080);
  await expect(guides(page, '.line-up')).toHaveCount(1);
  await shot(page, 'line-up-phone');
  await fingers(page, 'touchend', [to]);
  await expect(guides(page, 'line')).toHaveCount(0);
  await context.close();
});

test('several pieces line up as one, in the middle of the room, and undo together', async ({ page }) => {
  await openEditor(page);
  await load(page, LOUNGE);
  await page.evaluate(() => document.activeElement?.blur());
  const before = await state(page), spots = async () => (await state(page)).furniture.map((f) => [f.x, f.y]);
  await page.mouse.click(...await at(page, 1180 / 50, 975 / 50));
  await page.keyboard.down('Shift');
  await page.mouse.click(...await at(page, 750 / 50, 1300 / 50));
  await page.keyboard.up('Shift');
  expect(await spots()).toEqual(before.furniture.map((f) => [f.x, f.y]));
  // Both together are 650 to 1355 across and 900 to 1350 down; the room's middle is 1250, 1000
  const from = await at(page, 1180 / 50, 975 / 50), to = await at(page, (1180 + 247.5 + 6) / 50, (975 - 125 - 5) / 50);
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 5 });
  const held = await spots();
  [[1252.5, 775], [897.5, 1125]].forEach((spot, i) => spot.forEach((v, j) => expect(held[i][j]).toBeCloseTo(v, 5)));
  await expect(guides(page, 'text.is-equal')).toHaveCount(4);
  await shot(page, 'line-up-group');
  await page.mouse.up();
  await expect(guides(page, 'line')).toHaveCount(0);
  await undo(page);
  expect(await state(page)).toEqual(before);
});

test('adding a second piece with Shift and dragging in one go moves both only as far as the pointer', async ({ page }) => {
  await openEditor(page);
  await load(page, LOUNGE);
  await page.mouse.click(...await at(page, 1180 / 50, 975 / 50));
  await page.keyboard.down('Shift');
  await hold(page, 'f1', 100, -50);
  await page.mouse.up();
  await page.keyboard.up('Shift');
  const [sofa, table] = (await state(page)).furniture;
  expect(Math.abs(sofa.x - 1105)).toBeLessThan(40);
  expect(Math.abs(sofa.y - 850)).toBeLessThan(40);
  expect(table.x - sofa.x).toBeCloseTo(650 - 1005, 5);
  expect(table.y - sofa.y).toBeCloseTo(1250 - 900, 5);
});

test('with a real finger, several pieces go all the way it goes', async ({ browser }) => {
  const { context, page } = await phone(browser);
  await load(page, LOUNGE);
  await page.waitForTimeout(300);
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('ControlOrMeta+a');
  await expect(page.locator('.scale-bbox')).toHaveCount(1);
  // Through the browser, so each touch goes where a finger's would, even once that's been redrawn
  const touch = await context.newCDPSession(page), send = (type, spot) => touch.send('Input.dispatchTouchEvent', { type, touchPoints: spot ? [{ x: spot[0], y: spot[1] }] : [] });
  const from = await at(page, 25, 24), to = await at(page, 25, 30);
  await send('touchStart', from);
  await page.waitForTimeout(250);
  for (const t of [0.25, 0.5, 0.75, 1]) await send('touchMove', [from[0], from[1] + (to[1] - from[1]) * t]);
  await send('touchEnd');
  expect(Math.abs((await pieceOf(page, 'f0')).y - 1200)).toBeLessThan(20);
  await context.close();
});

test('a new piece shows at its real size as it’s dragged in, lines up, and lands there', async ({ page }) => {
  await openEditor(page);
  await load(page, { ...LOUNGE, furniture: [LOUNGE.furniture[0]] });
  const before = await state(page), tile = page.locator('.furniture-item[data-furniture-type="armchair"]');
  const box = await tile.boundingBox(), ghost = page.locator('[data-furniture-id^="new-piece"]'), icon = page.locator('.furniture-in-hand');
  const start = async () => { await page.mouse.move(box.x + 30, box.y + 30); await page.mouse.down(); await page.mouse.move(box.x + 20, box.y + 60, { steps: 4 }); };
  await start();
  await expect(icon).toBeVisible();
  await expect(ghost).toHaveCount(0);
  // Its middle by the sofa's, below it
  const over = await at(page, (1180 + 6) / 50, 1250 / 50);
  await page.mouse.move(...over, { steps: 6 });
  await expect(ghost).toHaveCount(1);
  await expect(icon).toBeHidden();
  await expect(guides(page, '.line-up').first()).toBeAttached();
  expect(await state(page)).toEqual(before); // not part of the plan yet
  await shot(page, 'line-up-new');
  // Back out: nothing's left
  await page.mouse.move(box.x + 20, box.y + 60, { steps: 6 });
  await expect(ghost).toHaveCount(0);
  await expect(guides(page, 'line')).toHaveCount(0);
  await page.mouse.move(...over, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await state(page)).furniture.length).toBe(2);
  const added = (await state(page)).furniture[1];
  expect(added.typeId).toBe('armchair');
  expect(added.x + added.width / 2).toBeCloseTo(1180, 5);
  await expect(ghost).toHaveCount(0);
  await expect(icon).toHaveCount(0);
  await expect(guides(page, 'line')).toHaveCount(0);
  await undo(page);
  expect(await state(page)).toEqual(before);
  // Dropped back on the list: nothing
  await start();
  await page.mouse.up();
  await expect(icon).toHaveCount(0);
  expect(await state(page)).toEqual(before);
});

// ── Furniture sets ─────────────────────────────────────────────────────────
const setTile = (page, id) => page.locator(`.furniture-item[data-furniture-type="${id}"]`);

test('a set is added in one go, all selected, and is one step to undo', async ({ page }) => {
  await openEditor(page);
  await load(page, { ...LOUNGE, furniture: [] });
  const before = await state(page);
  await expect(page.locator('.furniture-grid-title')).toHaveText(['Sets', 'Single pieces']);
  await expect(setTile(page, 'set-seating').locator('image')).toHaveCount(7);
  await shot(page, 'sets-list');
  await page.locator('.category-btn[data-category="living"]').click();
  await page.locator('.category-btn[data-category="bedroom"]').click();
  await setTile(page, 'set-queen').click();
  const added = (await state(page)).furniture;
  expect(added.map((f) => f.typeId)).toEqual(['queen-bed', 'nightstand', 'nightstand']);
  expect(new Set(added.map((f) => f.id)).size).toBe(3);
  await expect(page.locator('[data-furniture-id].selected')).toHaveCount(3);
  await shot(page, 'sets-added');
  // One of them on its own
  await page.keyboard.press('Escape');
  await hold(page, added[2].id, 100, 100);
  await page.mouse.up();
  const after = (await state(page)).furniture;
  expect(after.slice(0, 2)).toEqual(added.slice(0, 2));
  expect(after[2].x).not.toBe(added[2].x);
  await undo(page);
  await undo(page);
  expect(await state(page)).toEqual(before);
});

test('a set dragged in shows every piece, settles in the middle of the room, and lands there', async ({ page }) => {
  await openEditor(page);
  await load(page, { ...LOUNGE, furniture: [] });
  const box = await setTile(page, 'set-seating').boundingBox(), ghost = page.locator('[data-furniture-id^="new-piece"]');
  await page.mouse.move(box.x + 30, box.y + 30);
  await page.mouse.down();
  await page.mouse.move(box.x + 20, box.y + 60, { steps: 4 });
  await expect(page.locator('svg.furniture-in-hand')).toBeVisible();
  await page.mouse.move(...await at(page, 1256 / 50, 1005 / 50), { steps: 6 });
  await expect(ghost).toHaveCount(7);
  await expect(guides(page, 'text.is-equal')).toHaveCount(4);
  expect((await state(page)).furniture).toHaveLength(0);
  await shot(page, 'sets-drag');
  await page.mouse.up();
  await expect.poll(async () => (await state(page)).furniture.length).toBe(7);
  await expect(ghost).toHaveCount(0);
  const placed = (await state(page)).furniture, [left, right] = placed.filter((f) => f.typeId === 'armchair'), sofa = placed.find((f) => f.typeId === 'sofa');
  expect((left.x + right.x + right.width) / 2).toBeCloseTo(1250, 5);
  expect(sofa.x + sofa.width / 2).toBeCloseTo(1250, 5);
  expect([left.rotation, right.rotation]).toEqual([270, 90]);
  await page.locator('#plan-check-btn').click();
  await expect(problems(page).filter({ hasText: 'overlaps' })).toHaveCount(0);
});

test('searching finds sets by what is in them, after the pieces themselves', async ({ page }) => {
  await openEditor(page);
  await page.locator('#furniture-search').fill('dining chair');
  const types = () => page.locator('.furniture-item').evaluateAll((els) => els.map((e) => e.dataset.furnitureType));
  await expect.poll(types).toEqual(['dining-chair', 'dining-set', 'set-dining-4', 'set-round-4', 'set-dining-8']);
  await page.locator('#furniture-search').fill('chandelier');
  await expect.poll(types).toEqual(['chandelier']);
  await expect(page.locator('.furniture-grid-title')).toHaveCount(0);
});

test('on a phone, a tapped set is all in view', async ({ browser }) => {
  const { context, page } = await phone(browser);
  await load(page, { ...LOUNGE, furniture: [] });
  await page.locator('#furniture-sheet-toggle').tap();
  await expect(setTile(page, 'set-tv')).toBeVisible();
  await page.waitForTimeout(400);
  await shot(page, 'sets-phone');
  await setTile(page, 'set-tv').tap();
  await expect(page.locator('#furniture-sheet-toggle')).toHaveAttribute('aria-expanded', 'false');
  const plan = await page.locator('#layout-canvas-wrapper').boundingBox(), pieces = page.locator('#furniture-layer > [data-furniture-id]');
  await expect(pieces).toHaveCount(4);
  for (let i = 0; i < 4; i++) {
    const b = await pieces.nth(i).boundingBox();
    expect(b.x).toBeGreaterThanOrEqual(plan.x);
    expect(b.x + b.width).toBeLessThanOrEqual(plan.x + plan.width);
  }
  await shot(page, 'sets-phone-added');
  await context.close();
});

// ── Finding furniture a place ──────────────────────────────────────────────
/** Pick a kind of furniture and click one of it in the list. */
async function addFromList(page, id) {
  await page.locator('#furniture-search').fill('');
  await page.evaluate((type) => { if (!document.querySelector(`.furniture-item[data-furniture-type="${type}"]`)) document.querySelectorAll('.category-btn.active').forEach((b) => b.click()); }, id);
  await page.locator(`.furniture-item[data-furniture-type="${id}"]`).click();
}
const lastPiece = async (page) => (await state(page)).furniture.at(-1);
/** Two rooms side by side, 14 and 16 by 14 ft, with a door between and one into each. */
const PAIR = { corners: [[500, 500], [1200, 500], [2000, 500], [2000, 1200], [1200, 1200], [500, 1200]].map(([x, y], i) => ({ id: `c${i}`, x, y, wallIds: [] })), labels: [], furniture: [],
  walls: [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 0], [1, 4]].map(([a, b], i) => ({ id: `w${i}`, startId: `c${a}`, endId: `c${b}`, openings: { 3: [{ id: 'd1', type: 'door', position: 0.5, width: 150 }], 4: [{ id: 'd2', type: 'door', position: 0.5, width: 150 }], 6: [{ id: 'd3', type: 'door', position: 0.7, width: 150 }] }[i] || [] })) };

test('furniture clicked in the list goes in the picked room, to a wall and clear of its doors, and the next one with it', async ({ page }) => {
  await openEditor(page);
  await load(page, PAIR);
  const inside = (f, left, right) => { const x = f.x + f.width / 2; expect(x).toBeGreaterThan(left); expect(x).toBeLessThan(right); };
  await page.mouse.click(...await at(page, 850 / 50, 850 / 50));
  await expect(page.locator('#room-panel')).toBeVisible();
  const before = await state(page);
  await addFromList(page, 'set-queen');
  const [bed, one, two] = (await state(page)).furniture;
  for (const f of [bed, one, two]) inside(f, 500, 1200);
  // Its head to the top wall, in the middle of it
  expect(bed.rotation).toBe(0);
  expect(bed.x + bed.width / 2).toBeCloseTo(850, 3);
  expect(bed.y).toBeCloseTo(500 + (await state(page)).wallThickness / 2, 3);
  // The bed is what's selected, so the rest goes in with it
  await addFromList(page, 'dresser');
  inside(await lastPiece(page), 500, 1200);
  await addFromList(page, 'wardrobe');
  inside(await lastPiece(page), 500, 1200);
  await shot(page, 'place-bedroom');
  await page.locator('#plan-check-btn').click();
  await expect(problems(page).filter({ hasText: /overlaps|blocked|open all the way|into a wall|way through/ })).toHaveCount(0);
  await page.locator('#plan-check-btn').click();
  for (let i = 0; i < 3; i++) await undo(page);
  expect(await state(page)).toEqual(before);

  // The other room, one piece after another
  await page.mouse.click(...await at(page, 1600 / 50, 850 / 50));
  for (const id of ['sofa', 'coffee-table', 'tv-stand', 'area-rug']) await addFromList(page, id);
  const placed = (await state(page)).furniture;
  for (const f of placed) inside(f, 1200, 2000);
  const [sofa, table, tv] = placed, middle = (f) => [f.x + f.width / 2, f.y + f.height / 2], apart = (a, b) => Math.hypot(middle(a)[0] - middle(b)[0], middle(a)[1] - middle(b)[1]);
  expect(apart(sofa, table)).toBeCloseTo(200, 3); // half of each, and a foot and a half between
  expect(Math.abs(sofa.rotation - tv.rotation)).toBe(180);
  await shot(page, 'place-living');
});

test('a full room says so, and what is added out of view is brought into it', async ({ page }) => {
  await openEditor(page);
  const small = { ...LOUNGE, corners: [[500, 500], [750, 500], [750, 750], [500, 750]].map(([x, y], i) => ({ id: `c${i}`, x, y, wallIds: [] })), furniture: [] };
  await load(page, small);
  await addFromList(page, 'king-bed');
  await expect(page.locator('.toast')).toContainText('no clear space for that in this room');
  const bed = await lastPiece(page);
  expect(bed.x + bed.width / 2).toBeCloseTo(625, 3);
  await undo(page);
  await page.mouse.move(700, 500);
  await page.mouse.wheel(3000, 0); // the plan is off to the side
  await addFromList(page, 'nightstand');
  const area = await page.locator('#layout-canvas-wrapper').boundingBox(), piece = await page.locator('#furniture-layer > [data-furniture-id]').boundingBox();
  expect(piece.x).toBeGreaterThan(area.x);
  expect(piece.x + piece.width).toBeLessThan(area.x + area.width);
});

test('on a phone, a tapped set goes in the room, not across its wall', async ({ browser }) => {
  const { context, page } = await phone(browser);
  await load(page, { ...LOUNGE, furniture: [] });
  await page.locator('#furniture-sheet-toggle').tap();
  await setTile(page, 'set-tv').tap();
  for (const f of (await state(page)).furniture) {
    const x = f.x + f.width / 2, y = f.y + f.height / 2;
    expect(x > 500 && x < 2000 && y > 500 && y < 1500).toBe(true);
  }
  await page.waitForTimeout(400);
  await shot(page, 'place-phone');
  await context.close();
});

// ── Furnish this room ──────────────────────────────────────────────────────
const furnishBtn = (page) => page.locator('#furnish-btn'), furnishKind = (page) => page.locator('#furnish-kind');
const layoutNow = async (page) => (await state(page)).furniture.map((f) => [f.typeId, Math.round(f.x), Math.round(f.y)].join());

test('a room is furnished in a click, another layout takes its place, and one undo clears it', async ({ page }) => {
  await openEditor(page);
  await load(page, { ...PAIR, furniture: [{ id: 'mine', typeId: 'floor-plant', name: 'Floor Plant', x: 520, y: 1110, width: 75, height: 75, rotation: 0 }] });
  const before = await state(page);
  await page.mouse.click(...await at(page, 850 / 50, 850 / 50));
  await expect(furnishBtn(page)).toHaveText('Furnish this room');
  await furnishKind(page).selectOption('bedroom');
  await furnishBtn(page).click();
  await expect(page.locator('#furnish-said')).toContainText(/^Added \d+ pieces/);
  const first = await state(page), layouts = [await layoutNow(page)];
  expect(first.furniture[0]).toEqual(before.furniture[0]); // what was there stays
  expect(first.furniture.filter((f) => f.typeId === 'floor-plant')).toHaveLength(1); // and isn't doubled
  expect(first.furniture.some((f) => /-bed$/.test(f.typeId))).toBe(true);
  for (const f of first.furniture) { expect(f.x + f.width / 2).toBeGreaterThan(500); expect(f.x + f.width / 2).toBeLessThan(1200); }
  await expect(page.locator('#furniture-layer > [data-furniture-id]')).toHaveCount(first.furniture.length);
  await shot(page, 'furnish-1');
  for (let i = 0; i < 2; i++) {
    await expect(furnishBtn(page)).toHaveText('Try another layout');
    await furnishBtn(page).click();
    await expect.poll(async () => JSON.stringify(await layoutNow(page))).not.toBe(JSON.stringify(layouts.at(-1)));
    layouts.push(await layoutNow(page));
    await expect(page.locator('#furniture-layer > [data-furniture-id]')).toHaveCount(layouts.at(-1).length);
    expect((await state(page)).furniture.filter((f) => /-bed$/.test(f.typeId) && f.typeId !== 'twin-bed').length).toBeLessThan(2); // not one on top of the other
  }
  await shot(page, 'furnish-3');
  await page.locator('#plan-check-btn').click();
  await expect(problems(page).filter({ hasText: /overlaps|blocked|open all the way|into a wall|way through/ })).toHaveCount(0);
  await page.locator('#plan-check-btn').click();
  await undo(page);
  expect(await state(page)).toEqual(before);
});

test('once a piece has been moved, furnishing again leaves the room as it is', async ({ page }) => {
  await openEditor(page);
  await load(page, PAIR);
  // Wherever its floor is bare
  const pick = async () => {
    const pieces = (await state(page)).furniture, spots = [560, 700, 850, 1000, 1140].flatMap((x) => [560, 700, 850, 1000, 1140].map((y) => [x, y]));
    const [x, y] = spots.find(([a, b]) => Math.hypot(a - 850, b - 850) > 60 && !pieces.some((f) => Math.hypot(a - f.x - f.width / 2, b - f.y - f.height / 2) < Math.max(f.width, f.height) / 2 + 40));
    await page.mouse.click(...await at(page, x / 50, y / 50));
    await expect(page.locator('#room-panel')).toBeVisible();
  };
  await pick();
  await furnishKind(page).selectOption('office');
  await furnishBtn(page).click();
  await expect(furnishBtn(page)).toHaveText('Try another layout');
  const chair = (await state(page)).furniture.find((f) => f.typeId === 'office-chair');
  await hold(page, chair.id, 40, 30);
  await page.mouse.up();
  await page.keyboard.press('Escape');
  const moved = (await state(page)).furniture;
  // A bare corner of the same room
  await pick();
  await expect(furnishBtn(page)).toHaveText('Furnish this room');
  await furnishKind(page).selectOption('office');
  await furnishBtn(page).click();
  await expect(page.locator('#furnish-said')).not.toBeEmpty();
  expect((await state(page)).furniture.slice(0, moved.length)).toEqual(moved);
  expect((await state(page)).furniture.filter((f) => f.typeId === 'desk')).toHaveLength(1);
});

test('the kind of room is guessed from its name, and a room with no space says so', async ({ page }) => {
  await openEditor(page);
  await load(page, { ...PAIR, labels: [{ id: 'l1', text: 'Guest bath', x: 850, y: 1000 }] });
  await page.mouse.click(...await at(page, 850 / 50, 750 / 50));
  await expect(furnishKind(page)).toHaveValue('bathroom');
  await page.mouse.click(...await at(page, 1600 / 50, 750 / 50));
  await expect(furnishKind(page)).toHaveValue('living');
  await load(page, { ...LOUNGE, corners: [[500, 500], [650, 500], [650, 650], [500, 650]].map(([x, y], i) => ({ id: `c${i}`, x, y, wallIds: [] })), furniture: [] });
  await page.mouse.click(...await at(page, 575 / 50, 555 / 50));
  await furnishKind(page).selectOption('dining');
  await furnishBtn(page).click();
  await expect(page.locator('#furnish-said')).toContainText('no clear space');
  expect((await state(page)).furniture).toHaveLength(0);
});

test('on a phone, furnishing puts the panel away and the next layout is a tap away', async ({ browser }) => {
  const { context, page } = await phone(browser);
  await load(page, PAIR);
  await page.touchscreen.tap(...await at(page, 1600 / 50, 850 / 50));
  await page.locator('#furniture-sheet-toggle').tap();
  await expect(furnishBtn(page)).toBeVisible();
  await furnishBtn(page).scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  await shot(page, 'furnish-phone-panel');
  await furnishKind(page).selectOption('living');
  await furnishBtn(page).tap();
  await expect(page.locator('#furniture-sheet-toggle')).toHaveAttribute('aria-expanded', 'false');
  const first = JSON.stringify(await layoutNow(page));
  await page.waitForTimeout(400);
  await shot(page, 'furnish-phone');
  await page.locator('.toast').getByRole('button', { name: 'Try another' }).tap();
  await expect.poll(async () => JSON.stringify(await layoutNow(page))).not.toBe(first);
  await context.close();
});

const furnishAllBtn = (page) => page.locator('#furnish-all-btn');
/** PAIR, called a bedroom and a living room, with a hall off to the side. */
const NAMED_PAIR = { ...PAIR,
  corners: [...PAIR.corners, { id: 'h0', x: 500, y: 1400, wallIds: [] }, { id: 'h1', x: 900, y: 1400, wallIds: [] }, { id: 'h2', x: 900, y: 1700, wallIds: [] }, { id: 'h3', x: 500, y: 1700, wallIds: [] }],
  walls: [...PAIR.walls, ...[0, 1, 2, 3].map((i) => ({ id: `hw${i}`, startId: `h${i}`, endId: `h${(i + 1) % 4}`, openings: [] }))],
  labels: [['Bedroom', 850, 1000], ['Living room', 1600, 1000], ['Hall', 700, 1550]].map(([text, x, y], i) => ({ id: `l${i}`, text, x, y })) };
const within = (list, left, right, top = 500, bottom = 1200) => list.filter((f) => { const x = f.x + f.width / 2, y = f.y + f.height / 2; return x > left && x < right && y > top && y < bottom; });

test('every empty room is furnished in a click and one undo empties them, but trying another layout is its own step', async ({ page }) => {
  await openEditor(page);
  await load(page, NAMED_PAIR);
  const before = await state(page);
  await furnishAllBtn(page).click();
  await expect(page.locator('.toast')).toContainText('Furnished 2 rooms. Left empty: Hall. Click a room');
  const all = await state(page);
  expect(within(all.furniture, 500, 1200).some((f) => /-bed$/.test(f.typeId))).toBe(true);
  expect(within(all.furniture, 1200, 2000).some((f) => /^(sofa|loveseat|sectional)$/.test(f.typeId))).toBe(true);
  expect(within(all.furniture, 500, 900, 1400, 1700)).toHaveLength(0);
  expect(new Set(all.furniture.map((f) => f.id)).size).toBe(all.furniture.length);
  await shot(page, 'furnish-all');
  // Again: there's nothing left to do
  await furnishAllBtn(page).click();
  expect((await state(page)).furniture).toEqual(all.furniture);
  // One room another way
  const pieces = all.furniture, bare = [560, 700, 850, 1000, 1140].flatMap((x) => [560, 700, 900, 1040, 1140].map((y) => [x, y])).find(([a, b]) => Math.hypot(a - 850, b - 1000) > 120 && !pieces.some((f) => Math.hypot(a - f.x - f.width / 2, b - f.y - f.height / 2) < Math.max(f.width, f.height) / 2 + 40));
  await page.mouse.click(...await at(page, bare[0] / 50, bare[1] / 50));
  await expect(furnishBtn(page)).toHaveText('Try another layout');
  await expect(furnishKind(page)).toHaveValue('bedroom');
  await furnishBtn(page).click();
  await expect.poll(async () => JSON.stringify(within((await state(page)).furniture, 500, 1200))).not.toBe(JSON.stringify(within(all.furniture, 500, 1200)));
  expect(within((await state(page)).furniture, 1200, 2000)).toEqual(within(all.furniture, 1200, 2000));
  await undo(page);
  expect(await state(page)).toEqual(all);
  await undo(page);
  expect(await state(page)).toEqual(before);
});

test('rooms with furniture are left alone, and with no rooms it says to draw one', async ({ page }) => {
  await openEditor(page);
  await furnishAllBtn(page).click();
  await expect(page.locator('.toast')).toContainText('Draw a room first');
  const mine = { id: 'mine', typeId: 'floor-plant', name: 'Floor Plant', x: 700, y: 700, width: 75, height: 75, rotation: 0 };
  await load(page, { ...NAMED_PAIR, furniture: [mine] });
  await furnishAllBtn(page).click();
  await expect(page.locator('.toast')).toContainText('Furnished 1 room.');
  const now = (await state(page)).furniture;
  expect(within(now, 500, 1200)).toEqual([mine]);
  expect(within(now, 1200, 2000).length).toBeGreaterThan(3);
});

test('on a phone, every room is furnished from the options', async ({ browser }) => {
  const { context, page } = await phone(browser);
  await load(page, NAMED_PAIR);
  await page.locator('#layout-options-toggle').tap();
  await expect(furnishAllBtn(page)).toBeVisible();
  await shot(page, 'furnish-all-options');
  await furnishAllBtn(page).tap();
  await expect(page.locator('.toast')).toContainText('Furnished 2 rooms.');
  await expect(furnishAllBtn(page)).toBeHidden(); // out of the way, to see them
  await shot(page, 'furnish-all-phone');
  await context.close();
});

// ── Home styles ────────────────────────────────────────────────────────────
const stylesWindow = (page) => page.locator('#home-styles-modal');
const styleCard = (page, name) => stylesWindow(page).locator('.home-style-card', { has: page.locator('strong', { hasText: new RegExp(`^${name}$`) }) });
const useStyle = async (page, name) => { await page.locator('#home-style-btn').click(); await styleCard(page, name).click(); await expect(stylesWindow(page)).toHaveCount(0); };
const looks = (plan) => Object.values(plan.roomFinishes || {}).map((f) => `${f.floor} ${f.wall}`).sort();

test('a home style gives every room its floor and walls, is one undo, and is saved with the plan', async ({ page }) => {
  await openEditor(page);
  await page.locator('#home-style-btn').click();
  await expect(page.locator('.toast')).toContainText('Draw a room first');
  await load(page, NAMED_PAIR);
  const before = await state(page);
  await page.locator('#home-style-btn').click();
  await expect(stylesWindow(page).locator('.home-style-card')).toHaveCount(9);
  await expect(stylesWindow(page).locator('[aria-pressed="true"]')).toHaveCount(0);
  await shot(page, 'home-styles');
  await page.keyboard.press('Escape');
  await expect(stylesWindow(page)).toHaveCount(0);
  await expect(page.locator('#home-style-btn')).toBeFocused();
  expect(await state(page)).toEqual(before);

  await useStyle(page, 'Farmhouse');
  await expect(page.locator('.toast').last()).toContainText('Every room now has Farmhouse floors and walls.');
  const styled = await state(page);
  expect(looks(styled)).toEqual(['oak cream', 'oak cream', 'oak sage']);
  expect(styled.homeStyle).toBe('farmhouse');
  await shot(page, 'home-style-farmhouse');
  await useStyle(page, 'Coastal');
  expect(looks(await state(page))).toEqual(['beige-carpet sky', 'light-oak white', 'light-oak white']);
  await undo(page);
  expect(await state(page)).toEqual(styled);
  await undo(page);
  expect(await state(page)).toEqual(before);

  // Opened again, the plan still has it; another plan doesn't
  await load(page, styled);
  await page.locator('#home-style-btn').click();
  await expect(styleCard(page, 'Farmhouse')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await flipBtn(page).click();
  expect((await state(page)).homeStyle).toBe('farmhouse');
  await load(page, NAMED_PAIR);
  expect((await state(page)).homeStyle).toBeUndefined();
});

test('a home style reaches the floors that aren’t on screen, and one undo takes it off them all', async ({ page }) => {
  await openEditor(page);
  await load(page, HOUSE);
  const before = await state(page);
  await useStyle(page, 'Mid-century');
  const styled = await state(page), upstairs = styled.floors.find((f) => f.plan).plan;
  expect(looks(styled).length).toBeGreaterThan(0);
  expect(looks(upstairs)).toHaveLength(looks(styled).length);
  expect(looks(upstairs)).toContain('walnut sage'); // the bed is up there
  await goTo(page, '2nd floor');
  expect(looks((await state(page)).floors.find((f) => f.plan).plan)).toEqual(looks(upstairs));
  await undo(page);
  expect(await state(page)).toEqual(before);
});

test('a render starts with the home’s style, and says what its floor and walls are', async ({ page }) => {
  await openEditor(page);
  let sent;
  await page.route(/\/openai\/image-edit/, (route) => { sent = route.request().postDataJSON(); return route.fulfill({ json: { imageUrls: [sent.imageBase64], savedDesignId: null } }); });
  await load(page, NAMED_PAIR);
  await useStyle(page, 'Farmhouse');
  await page.locator('#generate-3d-room-btn').evaluate((el) => el.click());
  await expect(page.locator('.rr-style.is-on .rr-style-name')).toHaveText('Farmhouse');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/home-style-render.png` });
  await page.locator('[data-action="render"]').click();
  await expect(page.locator('[data-action="redesign"]')).toBeEnabled();
  expect(sent.prompt).toContain('modern farmhouse interior');
  expect(sent.prompt).toContain('honey-colored oak planks');
});

test('on a phone, a home style is picked from the options and the plan is in view after', async ({ browser }) => {
  const { context, page } = await phone(browser);
  await load(page, NAMED_PAIR);
  await page.locator('#layout-options-toggle').tap();
  const [furnish, style] = await Promise.all([furnishAllBtn(page).boundingBox(), page.locator('#home-style-btn').boundingBox()]);
  expect(style.height).toBeGreaterThanOrEqual(44);
  expect(style.y).toBe(furnish.y); // side by side, so the options don't cover more of the plan
  await shot(page, 'home-style-options');
  await page.locator('#home-style-btn').tap();
  await expect(styleCard(page, 'Scandinavian')).toBeVisible();
  expect(await stylesWindow(page).locator('.modal-content').evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
  await shot(page, 'home-styles-phone');
  await styleCard(page, 'Scandinavian').tap();
  await expect(page.locator('#home-style-btn')).toBeHidden();
  expect(looks(await state(page))).toEqual(['light-oak light-gray', 'light-oak white', 'light-oak white']);
  await context.close();
});

// ── Render every room ──────────────────────────────────────────────────────
const gallery = (page) => page.locator('.rg-modal');
const galleryCard = (page, name) => gallery(page).locator('.rg-card', { has: page.locator('strong', { hasText: new RegExp(`^${name}$`) }) });
const galleryGo = (page) => gallery(page).locator('[data-action="render"]');
const galleryNote = (page) => gallery(page).locator('.rr-note');
const openGallery = async (page) => { await page.locator('#render-all-btn').evaluate((el) => el.click()); await expect(gallery(page)).toBeVisible(); };
/** Answer renders by hand, with `left` generations to use. `asked`: each one's prompt and a way to answer it. */
async function renders(page, left = 40) {
  const asked = [], usage = { left };
  await page.route('**/api/credits', (r) => r.fulfill({ json: { credits: 0 } }));
  await page.route('**/api/subscription/usage', (r) => r.fulfill({ json: { used: 50 - usage.left, limit: 50, remaining: usage.left } }));
  await page.route(/\/openai\/image-edit/, (route) => {
    const { prompt, imageBase64 } = route.request().postDataJSON();
    asked.push({
      prompt,
      done: () => { usage.left--; return route.fulfill({ json: { imageUrls: [imageBase64], savedDesignId: null } }); },
      fail: (status = 500, json = { error: 'No luck' }) => route.fulfill({ status, json }),
    });
  });
  return { asked, usage };
}

test('every room is rendered in the home’s style, two at a time, once the cost is said, into a gallery', async ({ page }) => {
  const seen = await openEditor(page);
  const { asked } = await renders(page);
  await load(page, NAMED_PAIR);
  await useStyle(page, 'Farmhouse');
  const before = await state(page);
  await openGallery(page);
  await expect(gallery(page).locator('.rg-card')).toHaveCount(3);
  await expect(gallery(page).locator('#rg-style')).toHaveValue('farmhouse');
  await expect(galleryCard(page, 'Hall').locator('input')).not.toBeChecked(); // nobody asked for it
  await expect(galleryNote(page)).toHaveText('This uses 2 premium generations of the 40 you have left and takes about 1 minute.');
  await galleryCard(page, 'Hall').locator('input').check();
  await expect(galleryNote(page)).toHaveText('This uses 3 premium generations of the 40 you have left and takes about 2 minutes.');
  await expect(galleryGo(page)).toBeEnabled();
  expect(asked).toHaveLength(0); // not before the button
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/gallery-before.png` });

  await galleryGo(page).click();
  await expect.poll(() => asked.length).toBe(2);
  await page.waitForTimeout(200);
  expect(asked).toHaveLength(2);
  await expect(gallery(page).locator('[data-state="making"]')).toHaveCount(2);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/gallery-making.png` });
  await page.keyboard.press('Escape'); // nor is a click beside it the end of it
  await gallery(page).click({ position: { x: 3, y: 3 } });
  await expect(gallery(page)).toBeVisible();
  await asked[0].done();
  await expect.poll(() => asked.length).toBe(3);
  await expect(galleryNote(page)).toHaveText('1 of 3 done. Keep this tab open.');
  await asked[1].done(); await asked[2].done();
  await expect(gallery(page).locator('[data-state="done"]')).toHaveCount(3);
  for (const { prompt } of asked) expect(prompt).toContain('modern farmhouse interior');
  expect(asked.filter(({ prompt }) => prompt.includes('Bedroom, about'))).toHaveLength(1);
  await expect(galleryNote(page)).toHaveText('Renders are kept with this plan and in your saved designs.');
  await expect(galleryGo(page)).toBeDisabled();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/gallery-done.png` });

  // One at a time, big
  await galleryCard(page, 'Bedroom').locator('.rg-picture').click();
  await expect(page.locator('.rg-big-name')).toHaveText('Bedroom, Farmhouse');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/gallery-big.png` });
  await gallery(page).locator('[data-action="next"]').click();
  await expect(page.locator('.rg-big-name')).not.toHaveText('Bedroom, Farmhouse');
  await gallery(page).locator('[data-action="previous"]').click();
  let file = page.waitForEvent('download');
  await gallery(page).locator('[data-action="download"]').click();
  expect((await file).suggestedFilename()).toBe('bedroom-farmhouse.png');
  await page.keyboard.press('Escape'); // back to all of them, not out
  await expect(gallery(page).locator('.rg-grid')).toBeVisible();
  const files = []; page.on('download', (d) => files.push(d.suggestedFilename()));
  await gallery(page).locator('[data-action="download-all"]').click();
  await expect.poll(() => files.sort()).toEqual(['bedroom-farmhouse.png', 'hall-farmhouse.png', 'living-room-farmhouse.png']);

  // Another style has none yet; the one that has them still does, here and in Render a room
  await gallery(page).locator('#rg-style').selectOption('coastal');
  await expect(galleryGo(page)).toHaveText('Render 2 rooms');
  await expect(galleryNote(page)).toContainText('of the 37 you have left');
  await page.keyboard.press('Escape');
  await expect(gallery(page)).toHaveCount(0);
  await openGallery(page);
  await expect(gallery(page).locator('[data-state="done"]')).toHaveCount(3);
  await page.keyboard.press('Escape');
  await page.locator('#generate-3d-room-btn').evaluate((el) => el.click());
  await expect(page.locator('.rr-history button')).toHaveCount(1);
  await page.keyboard.press('Escape');
  expect(await state(page)).toEqual(before);
  // The same rooms in another plan aren't these
  await load(page, NAMED_PAIR);
  await openGallery(page);
  await expect(gallery(page).locator('[data-state="done"]')).toHaveCount(0);
  expect(asked).toHaveLength(3);
  expect(seen.errors).toEqual([]);
});

test('rendering every room can be stopped, and closing it starts no more but keeps those being made', async ({ page }) => {
  await openEditor(page);
  const { asked } = await renders(page);
  await load(page, HOUSE);
  await openGallery(page);
  await expect(gallery(page).locator('.rg-room-said', { hasText: '2nd floor' }).first()).toBeVisible();
  const rooms = await gallery(page).locator('.rg-card').count();
  for (const box of await gallery(page).locator('.rg-card input').all()) await box.check();
  expect(rooms).toBeGreaterThan(3);
  await galleryGo(page).click();
  await expect.poll(() => asked.length).toBe(2);
  await galleryGo(page).click(); // now Stop
  await expect(galleryNote(page)).toHaveText('Stopping once the ones being made are done.');
  await asked[0].done(); await asked[1].done();
  await expect(gallery(page).locator('[data-state="done"]')).toHaveCount(2); // each floor's rooms are its own
  await expect(galleryGo(page)).toHaveText(`Render ${rooms - 2} rooms`);
  expect(asked).toHaveLength(2);

  await galleryGo(page).click();
  await expect.poll(() => asked.length).toBe(4);
  await gallery(page).locator('.rr-close').click();
  await expect(gallery(page)).toHaveCount(0);
  await openGallery(page);
  await expect(gallery(page).locator('[data-state="making"]')).toHaveCount(2); // so it isn't paid for twice
  await expect(gallery(page).locator('[data-state="making"] input:checked')).toHaveCount(0);
  await asked[2].done(); await asked[3].done();
  await expect(gallery(page).locator('[data-state="done"]')).toHaveCount(4);
  await page.waitForTimeout(200);
  expect(asked).toHaveLength(4);
});

test('a render that fails can be tried again, two in a row stop the rest, and running out says so', async ({ page }) => {
  await openEditor(page);
  const { asked, usage } = await renders(page);
  await load(page, HOUSE);
  await openGallery(page);
  for (const box of await gallery(page).locator('.rg-card input').all()) await box.check();
  const rooms = await gallery(page).locator('.rg-card').count(), alert = gallery(page).locator('.rg-alert');
  await galleryGo(page).click();
  await expect.poll(() => asked.length).toBe(2);
  await asked[0].fail();
  await expect.poll(() => asked.length).toBe(3); // one failing doesn't stop the rest
  await asked[1].fail();
  await expect(alert).toContainText('Two renders in a row failed');
  await expect(gallery(page).locator('[data-state="failed"]')).toHaveCount(2);
  await asked[2].done();
  await expect(galleryGo(page)).toHaveText(`Render ${rooms - 1} rooms`);
  expect(asked).toHaveLength(3);

  await galleryGo(page).click();
  await expect(alert).toBeHidden();
  await expect.poll(() => asked.length).toBe(5);
  await asked[3].done();
  await expect.poll(() => asked.length).toBe(6);
  usage.left = 0;
  const out = { error: 'Monthly generation limit reached', limit: 50, used: 50, remaining: 0 };
  await asked[4].fail(429, out); await asked[5].fail(429, out);
  await expect(alert).toContainText('You’ve used all your premium generations');
  await expect(galleryNote(page)).toContainText('You have 0 premium generations left. Get more to render these.');
  await expect(galleryGo(page)).toBeDisabled();
  expect(await gallery(page).locator('[data-state="done"]').count()).toBeGreaterThan(0); // what was made is still here
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/gallery-out.png` });
  await page.evaluate(() => { window.asked = 0; window.__decoraitShowSubscribeModal = () => { window.asked++; }; });
  await gallery(page).locator('[data-action="more"]').click();
  expect(await page.evaluate(() => window.asked)).toBe(1);
  await expect(gallery(page)).toHaveCount(0);
});

test('with too few generations left, it won’t start more than there are', async ({ page }) => {
  await openEditor(page);
  const { asked } = await renders(page, 1);
  await load(page, NAMED_PAIR);
  await openGallery(page);
  await expect(galleryNote(page)).toHaveText('You have 1 premium generation left. Untick 1 room, or get more.');
  await expect(galleryGo(page)).toBeDisabled();
  await galleryCard(page, 'Bedroom').locator('input').uncheck();
  await expect(galleryGo(page)).toHaveText('Render 1 room');
  await expect(galleryGo(page)).toBeEnabled();
  expect(asked).toHaveLength(0);
  // Refused for going too fast, which isn't running out
  await galleryGo(page).click();
  await expect.poll(() => asked.length).toBe(1);
  await asked[0].fail(429, { error: 'Generation rate limit reached for your account. Please try again later.' });
  await expect(gallery(page).locator('.rg-alert')).toHaveText('Generation rate limit reached for your account. Please try again later.');
  await expect(gallery(page).locator('[data-action="more"]')).toBeHidden();
  await expect(galleryGo(page)).toHaveText('Render 1 room');
  // No rooms, no window
  await page.keyboard.press('Escape');
  await load(page, { corners: [], walls: [] });
  await page.locator('#render-all-btn').evaluate((el) => el.click());
  await expect(page.locator('#layout-file-message')).toContainText('Draw an enclosed room first');
});

test('on a phone the gallery says what it costs and its buttons fit', async ({ browser }) => {
  const { context, page } = await phone(browser);
  const { asked } = await renders(page);
  await load(page, NAMED_PAIR);
  await openGallery(page);
  await expect(galleryNote(page)).toBeVisible();
  await expect(galleryNote(page)).toContainText('2 premium generations of the 40');
  await expect(galleryGo(page)).toBeEnabled();
  await page.screenshot({ path: `${process.env.SHOTS || test.info().outputDir}/gallery-phone.png` });
  await galleryGo(page).tap();
  await expect.poll(() => asked.length).toBe(2);
  await asked[0].done(); await asked[1].done();
  await galleryCard(page, 'Bedroom').locator('.rg-picture').tap();
  const width = page.viewportSize().width;
  for (const b of await gallery(page).locator('button:visible').all()) { const box = await b.boundingBox(); expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(width); }
  await page.screenshot({ path: `${process.env.SHOTS || test.info().outputDir}/gallery-phone-big.png` });
  await context.close();
});

// ── Renders kept with their plan ───────────────────────────────────────────
const doneCards = (page) => gallery(page).locator('[data-state="done"]:visible');
const reload = async (page) => { await page.reload(); await ready(page); };
const closeGallery = async (page) => { await gallery(page).locator('.rr-close').click(); await expect(gallery(page)).toHaveCount(0); };
/** Everything kept on this device for renders: its keys. */
const keptKeys = (page) => page.evaluate(async () => { const { withStore } = await import('/src/sessionStore.js'); return (await withStore('readonly', (s) => s.getAllKeys())).filter((k) => String(k).startsWith('render:')); });

test('renders are there after a reload, before and after the plan is first saved, and go when it is deleted', async ({ page }) => {
  const seen = await openEditor(page);
  const { asked } = await renders(page);
  await load(page, NAMED_PAIR); // as a ready-made plan is opened: nothing changed in it yet
  await openGallery(page);
  await galleryGo(page).click();
  await expect.poll(() => asked.length).toBe(2);
  await asked[0].done(); await asked[1].done();
  await expect(doneCards(page)).toHaveCount(2);
  await expect.poll(async () => (await keptKeys(page)).length).toBe(2);
  await closeGallery(page);
  await page.waitForTimeout(500); // the draft

  await reload(page);
  await expect(page.locator('.toast')).toContainText('Your unsaved changes are back');
  await openGallery(page);
  await expect(doneCards(page)).toHaveCount(2);
  await expect(gallery(page).locator('#rg-style option:checked')).toHaveText('Modern (2 rendered)');
  await expect(galleryNote(page)).toHaveText('Renders are kept with this plan and in your saved designs.');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/kept.png` });

  // One on its way while the plan is saved for the first time ends up with it
  await galleryCard(page, 'Hall').locator('input').check();
  await galleryGo(page).click();
  await expect.poll(() => asked.length).toBe(3);
  await closeGallery(page);
  await page.locator('#layout-name-display').fill('My house');
  await page.locator('#layout-save-btn').click();
  await expect(page.locator('.toast').filter({ hasText: 'Layout saved.' })).toBeVisible();
  await asked[2].done();
  await expect.poll(async () => (await keptKeys(page)).filter((k) => k.includes(' new ')).length).toBe(3);
  expect(await keptKeys(page)).toHaveLength(3);
  const saved = await state(page);
  await reload(page);
  await load(page, saved, { id: 'new', name: 'My house' });
  await openGallery(page);
  await expect(doneCards(page)).toHaveCount(3);
  await closeGallery(page);
  await page.locator('#generate-3d-room-btn').evaluate((el) => el.click());
  await expect(page.locator('.rr-history button')).toHaveCount(1); // Render a room has them too
  await page.keyboard.press('Escape');

  // Nobody else's account sees them, and another plan has none
  expect(await page.evaluate(async () => {
    const r = await import('/src/room3d/renders.js'), key = r.planKeyOf('someone-else', 'new');
    await r.loadRenders(key);
    return r.rendersOfPlan(key).length;
  })).toBe(0);

  await page.getByRole('button', { name: /^Open My layouts/ }).click();
  await page.locator('.my-layouts-delete-btn').click();
  await expect(page.locator('#confirm-modal')).toContainText('any renders of it kept on this device');
  await page.locator('#confirm-modal').getByRole('button', { name: 'Delete' }).click();
  await expect.poll(async () => (await keptKeys(page)).length).toBe(0);
  expect(asked).toHaveLength(3);
  expect(seen.errors).toEqual([]);
});

test('a render of a room that has since gone is still in the gallery, and can’t be paid for again', async ({ page }) => {
  await openEditor(page);
  const { asked } = await renders(page);
  await load(page, NAMED_PAIR, { id: 'l1', name: 'Home' });
  await openGallery(page);
  await galleryGo(page).click();
  await expect.poll(() => asked.length).toBe(2);
  await asked[0].done(); await asked[1].done();
  await expect.poll(async () => (await keptKeys(page)).length).toBe(2);
  await reload(page);
  await load(page, { ...NAMED_PAIR, corners: NAMED_PAIR.corners.filter((c) => c.id[0] === 'h'), walls: NAMED_PAIR.walls.filter((w) => w.id.startsWith('hw')) }, { id: 'l1', name: 'Home' });
  await openGallery(page);
  await expect(gallery(page).locator('.rg-room-said', { hasText: 'Not in the plan now' })).toHaveCount(2);
  await expect(galleryCard(page, 'Bedroom').locator('input')).toBeHidden();
  await galleryCard(page, 'Bedroom').locator('.rg-picture').click();
  await expect(page.locator('.rg-big-name')).toHaveText('Bedroom, Modern');
  await page.keyboard.press('Escape');
  await gallery(page).locator('#rg-style').selectOption('coastal');
  await expect(galleryCard(page, 'Bedroom')).toBeHidden(); // not in this style
});

test('when a render can’t be kept, the gallery says to download it, and the oldest go once there are too many', async ({ page }) => {
  (await openEditor(page)).designsLost = true;
  const { asked } = await renders(page);
  await load(page, NAMED_PAIR);
  await page.evaluate(() => { const put = IDBObjectStore.prototype.put; window.full = true; IDBObjectStore.prototype.put = function (value, key) { if (window.full && String(key).startsWith('render:')) throw new DOMException('Full', 'QuotaExceededError'); return put.call(this, value, key); }; });
  await openGallery(page);
  await galleryGo(page).click();
  await expect.poll(() => asked.length).toBe(2);
  await asked[0].done(); await asked[1].done();
  await expect(galleryNote(page)).toHaveText('Some renders couldn’t be kept on this device. Download them before you close or reload this tab.');
  await expect(doneCards(page)).toHaveCount(2);

  const kept = await page.evaluate(async () => {
    window.full = false;
    const r = await import('/src/room3d/renders.js'), { withStore } = await import('/src/sessionStore.js');
    const at = (who, n) => r.addRender({ renderKey: r.renderKeyOf(who, 'p', 'f', 'room'), name: 'Room' }, { url: `data:,${n}`, viewLabel: '', styleLabel: 'Modern' });
    await at('neighbor', 0).keeping;
    for (let n = 0; n < 153; n++) { await at('many', n).keeping; await new Promise((resolve) => setTimeout(resolve, 2)); }
    const keys = (await withStore('readonly', (s) => s.getAllKeys())).filter((k) => String(k).startsWith('render:'));
    const mine = keys.filter((k) => k.startsWith('render:many ')), first = await withStore('readonly', (s) => s.get(mine[0]));
    return [mine.length, first.url, keys.filter((k) => k.startsWith('render:neighbor ')).length];
  });
  expect(kept).toEqual([150, 'data:,3', 1]);
});

// ── Presentation PDF ───────────────────────────────────────────────────────
const present = (page, paper) => exportPdf(page, paper, { button: '#export-presentation-btn', name: 'presentation.pdf' });
/** With SHOTS, the pages of a PDF as one picture. */
async function pagesShot(page, bytes, name) {
  if (!process.env.SHOTS) return;
  const url = await page.evaluate(async (data) => {
    const pdfjs = await import('/node_modules/pdfjs-dist/build/pdf.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = '/node_modules/pdfjs-dist/build/pdf.worker.mjs';
    const pdf = await pdfjs.getDocument({ data: Uint8Array.from(atob(data), (c) => c.charCodeAt(0)) }).promise;
    const drawn = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const sheet = await pdf.getPage(i), viewport = sheet.getViewport({ scale: 1.1 }), canvas = Object.assign(document.createElement('canvas'), { width: viewport.width, height: viewport.height });
      await sheet.render({ canvas, viewport }).promise;
      drawn.push(canvas);
    }
    const [w, h] = [drawn[0].width + 8, drawn[0].height + 8], all = Object.assign(document.createElement('canvas'), { width: w * 2, height: h * Math.ceil(drawn.length / 2) }), ctx = all.getContext('2d');
    ctx.fillStyle = '#888'; ctx.fillRect(0, 0, all.width, all.height);
    drawn.forEach((c, i) => ctx.drawImage(c, (i % 2) * w, Math.floor(i / 2) * h));
    return all.toDataURL();
  }, bytes.toString('base64'));
  await writeFile(`${process.env.SHOTS}/${name}.png`, Buffer.from(url.split(',')[1], 'base64'));
}

test('a presentation has a cover, the plans, the renders with their finishes, and a list, and changes nothing', async ({ page }) => {
  const seen = await openEditor(page);
  const { asked } = await renders(page);
  await page.locator('#empty-starters-btn').click();
  await starter(page, 'Two-story house').click();
  await expect(starters(page)).toHaveCount(0);
  await page.locator('#layout-name-display').fill('Lake house 湖');
  await useStyle(page, 'Mid-century');
  await openGallery(page);
  for (const box of await gallery(page).locator('.rg-card input').all()) await box.uncheck();
  await galleryCard(page, 'Living room').locator('input').check();
  await galleryCard(page, 'Primary bedroom').locator('input').check();
  await expect(galleryGo(page)).toBeEnabled();
  await galleryGo(page).click();
  await expect.poll(() => asked.length).toBe(2);
  await asked[0].done(); await asked[1].done();
  await expect(doneCards(page)).toHaveCount(2);
  await closeGallery(page);
  await goTo(page, '2nd floor');
  const before = await state(page);

  const { pages, bytes, text } = await present(page);
  await pagesShot(page, bytes, 'presentation');
  const said = pages.map((p) => p.words.join(' | '));
  expect(said).toHaveLength(1 + 2 + 2 + 1);
  expect(said[0]).toContain('4 bedrooms · 2 bathrooms · 2 floors');
  expect(said[0]).toContain('Mid-century style');
  expect(said[1]).toContain('1st floor'); expect(said[1]).toContain('Kitchen');
  expect(said[2]).toContain('2nd floor'); expect(said[2]).toContain('Primary bedroom');
  expect(said[3]).toContain('Living room'); expect(said[3]).toContain('Walnut');
  expect(said[4]).toContain('Primary bedroom'); expect(said[4]).toContain('Sage');
  expect(said[5]).toContain('Floors and walls'); expect(said[5]).toContain('Terracotta');
  expect(text.match(/\/DCTDecode/g)).toHaveLength(2 + 2); // two renders, and two kinds of floor
  await expect(page.locator('#export-message')).toContainText('Your presentation is ready.');
  await expect(page.locator('#floors-current')).toHaveText('2nd floor');
  const same = (s) => JSON.parse(JSON.stringify(s, (k, v) => (k === 'wallIds' ? undefined : v)));
  expect(same(await state(page))).toEqual(same(before));
  expect(seen.errors).toEqual([]);
});

test('a presentation with no renders says how to add them, one that can’t be read is left out, and no walls make none', async ({ page }) => {
  await openEditor(page);
  await page.locator('#layout-export-btn').click();
  await page.locator('#export-presentation-btn').click();
  await expect(page.locator('#export-message')).toContainText('Draw a wall first');
  await load(page, { ...NAMED_PAIR, unit: 'm' });
  const { pages, bytes } = await present(page);
  await pagesShot(page, bytes, 'presentation-bare');
  expect(pages).toHaveLength(2);
  expect(pages[0].words).toContain('My home');
  expect(Math.round(pages[0].width)).toBe(842); // A4, on its side
  await expect(page.locator('#export-message')).toContainText('Render some rooms to add pictures');

  const { asked } = await renders(page);
  await openGallery(page);
  await galleryCard(page, 'Bedroom').locator('input').uncheck();
  await galleryGo(page).click();
  await expect.poll(() => asked.length).toBe(1);
  await asked[0].done();
  await expect(doneCards(page)).toHaveCount(1);
  await closeGallery(page);
  await page.evaluate(async () => { for (const [, list] of (await import('/src/room3d/renders.js')).memory.renders) list[0].url = 'data:image/png;base64,AAAA'; });
  expect((await present(page)).pages).toHaveLength(2);
  await expect(page.locator('#export-message')).toContainText('a render couldn’t be read');
});

test('on a phone the presentation is in the Export menu, within reach', async ({ browser }) => {
  const { context, page } = await phone(browser);
  await load(page, NAMED_PAIR);
  await page.locator('#layout-export-btn').tap();
  const button = page.locator('#export-presentation-btn');
  await button.scrollIntoViewIfNeeded();
  const box = await button.boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize().width);
  await shot(page, 'presentation-phone');
  const download = page.waitForEvent('download');
  await button.tap();
  expect((await download).suggestedFilename()).toBe('presentation.pdf');
  await context.close();
});

// ── Compare styles ─────────────────────────────────────────────────────────
const openCompare = async (page) => { await page.locator('#compare-styles-btn').evaluate((el) => el.click()); await expect(gallery(page)).toBeVisible(); };
const together = (page) => gallery(page).locator('.rg-together .rg-card');
const tickStyles = async (page, ...names) => { for (const name of names) await galleryCard(page, name).locator('input').check(); };

test('one room is compared in several styles, side by side, and the one liked is used for the whole home', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const seen = await openEditor(page);
  const { asked } = await renders(page, 5);
  await page.locator('#empty-starters-btn').click();
  await starter(page, 'Two-story house').click();
  await expect(starters(page)).toHaveCount(0);
  await openCompare(page);

  // Starts with nothing ticked, so nothing is spent by accident
  await expect(gallery(page).locator('.rg-card')).toHaveCount(9);
  await expect(gallery(page).locator('.rg-card input:checked')).toHaveCount(0);
  await expect(galleryGo(page)).toBeDisabled();
  await page.locator('#rc-room').selectOption({ label: 'Living room, 1st floor' });
  await tickStyles(page, 'Mid-century', 'Farmhouse');
  await expect(galleryNote(page)).toContainText('This uses 2 premium generations of the 5 you have left');
  await expect(galleryGo(page)).toHaveText('Render 2 styles');
  await expect(galleryGo(page)).toBeEnabled();
  expect(asked).toHaveLength(0);
  await expect.poll(() => gallery(page).locator('.rg-picture img[src]').count()).toBe(9);
  await shot(page, 'compare-pick');
  // Each style's own floor and walls are in its guide
  const guides = await gallery(page).locator('.rg-picture img').evaluateAll((all) => all.map((i) => i.src));
  expect(new Set(guides).size).toBeGreaterThan(5);

  await galleryGo(page).click();
  await expect.poll(() => asked.length).toBe(2);
  expect(asked[0].prompt).not.toBe(asked[1].prompt);
  const midCentury = asked.find((a) => /walnut/i.test(a.prompt));
  expect(midCentury).toBeTruthy();
  await expect(together(page)).toHaveCount(2);
  for (const card of await together(page).all()) await expect(card.locator('.rg-picture')).toBeInViewport({ ratio: 0.9 }); // without being scrolled to
  await expect(page.locator('#rc-room')).toBeDisabled();
  for (const a of asked) await a.done();
  await expect(doneCards(page)).toHaveCount(2);
  await expect(galleryNote(page)).not.toContainText('of 2 done');
  const [a, b] = [await together(page).nth(0).boundingBox(), await together(page).nth(1).boundingBox()];
  expect(Math.abs(a.y - b.y)).toBeLessThan(2);
  expect(b.x).toBeGreaterThan(a.x + a.width);
  await shot(page, 'compare-done');

  // Big, one after the other
  await galleryCard(page, 'Farmhouse').locator('.rg-picture').click();
  await expect(gallery(page).locator('.rg-big-name')).toHaveText('Living room, Farmhouse');
  await gallery(page).locator('[data-action="next"]').click();
  await expect(gallery(page).locator('.rg-big-name')).toHaveText('Living room, Mid-century');
  await shot(page, 'compare-big');
  const before = looks(await state(page));
  await gallery(page).locator('[data-action="use"]').click();
  await expect(gallery(page)).toHaveCount(0);
  expect((await state(page)).homeStyle).toBe('midcentury');
  expect(looks(await state(page))).not.toEqual(before);

  // They're there next time, and count as renders of the room as it is now
  await openCompare(page);
  await page.locator('#rc-room').selectOption({ label: 'Living room, 1st floor' });
  await expect(doneCards(page)).toHaveCount(2);
  await expect(galleryCard(page, 'Mid-century')).toContainText('Your home’s style');
  // From another place, or in another room, they'd not be a fair comparison
  if (await page.locator('#rc-view option').count() > 1) {
    await page.locator('#rc-view').selectOption('1');
    await expect(doneCards(page)).toHaveCount(0);
    await page.locator('#rc-view').selectOption('0');
    await expect(doneCards(page)).toHaveCount(2);
  }
  await tickStyles(page, 'Coastal');
  await page.locator('#rc-room').selectOption({ label: 'Kitchen, 1st floor' });
  await expect(doneCards(page)).toHaveCount(0);
  await expect(galleryCard(page, 'Coastal').locator('input')).toBeChecked();
  await closeGallery(page);
  await undo(page);
  expect(looks(await state(page))).toEqual(before);
  expect(asked).toHaveLength(2);
  expect(seen.errors).toEqual([]);
});

test('comparing styles says when there aren’t enough generations, stops when told, and leaves a style alone that failed', async ({ page }) => {
  await openEditor(page);
  const { asked } = await renders(page, 3);
  await load(page, NAMED_PAIR);
  await openCompare(page);
  await tickStyles(page, 'Modern', 'Farmhouse', 'Coastal', 'Mid-century');
  await expect(galleryNote(page)).toContainText('You have 3 premium generations left. Untick 1 style');
  await expect(galleryGo(page)).toBeDisabled();
  await galleryCard(page, 'Mid-century').locator('input').uncheck();
  await galleryGo(page).click();
  await expect.poll(() => asked.length).toBe(2);
  await galleryGo(page).click(); // Stop
  await expect(galleryNote(page)).toContainText('Stopping');
  await asked[0].done();
  await asked[1].fail();
  await expect(galleryGo(page)).toHaveText('Render 2 styles'); // the one that failed, and the one not begun
  expect(asked).toHaveLength(2);
  await expect(doneCards(page)).toHaveCount(1);
  await expect(gallery(page).locator('[data-state="failed"]')).toHaveCount(1);
  await expect(galleryNote(page)).toContainText('of the 2 you have left');

  // Kept through a reload, and a render of the room in a style is in "Render every room" too
  await closeGallery(page);
  await openGallery(page);
  await expect(page.locator('#rg-style option', { hasText: '(1 rendered)' })).toHaveCount(1);
});

test('a style being made when the window closes is still being made when it’s opened again', async ({ page }) => {
  await openEditor(page);
  const { asked } = await renders(page);
  await load(page, NAMED_PAIR);
  await openCompare(page);
  await tickStyles(page, 'Coastal');
  await galleryGo(page).click();
  await expect.poll(() => asked.length).toBe(1);
  await closeGallery(page);
  await openCompare(page);
  await expect(galleryCard(page, 'Coastal')).toHaveAttribute('data-state', 'making');
  await expect(gallery(page).locator('[data-state="making"]')).toHaveCount(1);
  await expect(galleryCard(page, 'Modern').locator('input')).toBeEnabled();
  await asked[0].done();
  await expect(galleryCard(page, 'Coastal')).toHaveAttribute('data-state', 'done');
  expect(asked).toHaveLength(1);
});

test('comparing starts with the room that’s chosen, and with no room says so', async ({ page }) => {
  await openEditor(page);
  await page.locator('#compare-styles-btn').evaluate((el) => el.click());
  await expect(page.locator('body')).toContainText('Draw an enclosed room first');
  await expect(gallery(page)).toHaveCount(0);
  await load(page, NAMED_PAIR);
  await openCompare(page);
  const usual = await page.locator('#rc-room option:checked').textContent();
  await closeGallery(page);
  const other = ['Bedroom', 'Living room'].find((n) => n !== usual);
  const spot = await page.locator('#canvas text, svg text').filter({ hasText: new RegExp(`^${other}$`) }).first().boundingBox();
  await page.mouse.click(spot.x + spot.width / 2, spot.y - 30);
  await openCompare(page);
  await expect(page.locator('#rc-room option:checked')).toHaveText(other);
});

test('styles are compared on a phone, one under the other, with nothing off the screen', async ({ browser }) => {
  const { context, page } = await phone(browser);
  const { asked } = await renders(page);
  await load(page, NAMED_PAIR);
  await openCompare(page);
  await tickStyles(page, 'Farmhouse', 'Coastal');
  await shot(page, 'compare-phone-pick');
  await galleryGo(page).tap();
  await expect(together(page).first().locator('.rg-picture')).toBeInViewport({ ratio: 0.9 });
  await expect.poll(() => asked.length).toBe(2);
  for (const a of asked) await a.done();
  await expect(doneCards(page)).toHaveCount(2);
  await shot(page, 'compare-phone');
  const wide = page.viewportSize().width;
  for (const box of await gallery(page).locator('button:visible, select:visible').evaluateAll((all) => all.map((el) => { const r = el.getBoundingClientRect(); return [r.left, r.right, r.height]; }))) {
    expect(box[0]).toBeGreaterThanOrEqual(0);
    expect(box[1]).toBeLessThanOrEqual(wide);
  }
  await galleryCard(page, 'Coastal').locator('.rg-use').tap();
  await expect(gallery(page)).toHaveCount(0);
  expect((await state(page)).homeStyle).toBe('coastal');
  await context.close();
});

// ── Deleting renders, and favorites ────────────────────────────────────────
const keep = (page, name) => page.locator('.rr-modal').getByRole('button', { name, exact: true });
const favorite = (page) => page.locator('.rr-modal').getByRole('button', { name: /[☆★] Favorite/ });
const openOne = async (page) => { await page.locator('#generate-3d-room-btn').evaluate((el) => el.click()); await expect(page.locator('.rr-history')).toBeAttached(); };
/** Renders of `room`, one in each of `styles`, by way of comparing them. */
async function renderIn(page, asked, room, ...styles) {
  await openCompare(page);
  await page.locator('#rc-room').selectOption({ label: room });
  for (const style of styles) {
    const n = asked.length;
    await tickStyles(page, style);
    await galleryGo(page).click();
    await expect.poll(() => asked.length).toBe(n + 1);
    await asked[n].done();
    await expect(galleryCard(page, style)).toHaveAttribute('data-state', 'done');
    await expect(galleryGo(page)).toHaveText('Render styles');
  }
}
const keptFavorites = (page) => page.evaluate(async () => { const { withStore } = await import('/src/sessionStore.js'); return (await withStore('readonly', (s) => s.getAll(IDBKeyRange.bound('render:', 'render:\uffff')))).filter((r) => r.favorite).map((r) => r.styleLabel); });

/** Render the ticked rooms of the gallery, two of them. */
async function renderTwo(page, asked) {
  const n = asked.length;
  await galleryGo(page).click();
  await expect.poll(() => asked.length).toBe(n + 2);
  await asked[n].done(); await asked[n + 1].done();
  await expect(doneCards(page)).toHaveCount(2);
}
const older = (n) => Array.from({ length: n }, (_, i) => ({ id: `old${i}`, imageUrl: 'data:,', sourceType: 'room-design', metadata: {}, createdAt: '2026-01-01T00:00:00Z' }));

test('rendered rooms are in the saved designs, by room, style and plan, and one deleted there can be saved again', async ({ page }) => {
  const seen = await openEditor(page);
  const { asked } = await renders(page);
  await load(page, NAMED_PAIR, { id: 'l1', name: 'Beach house' });
  await openGallery(page);
  await renderTwo(page, asked);
  await expect(galleryNote(page)).toHaveText('Renders are kept with this plan and in your saved designs.');
  expect(seen.designs.map((d) => [d.sourceType, d.metadata.roomName, d.metadata.styleName, d.metadata.planName]).sort()).toEqual([
    ['room3d', 'Bedroom', 'Modern', 'Beach house'], ['room3d', 'Living room', 'Modern', 'Beach house']]);
  await galleryCard(page, 'Bedroom').locator('.rg-picture').click();
  await expect(keep(page, '✓ In your designs')).toHaveAttribute('aria-disabled', 'true');
  await shot(page, 'designs-big');
  await keep(page, '✓ In your designs').click({ force: true }); // does nothing
  expect(seen.designs).toHaveLength(2);
  await closeGallery(page);

  // Render a room does it too
  await page.locator('#generate-3d-room-btn').evaluate((el) => el.click());
  await page.locator('.rr-modal [data-action="render"]').click();
  await expect.poll(() => asked.length).toBe(3);
  await asked[2].done();
  await expect(keep(page, '✓ In your designs')).toBeVisible();
  await expect.poll(() => seen.designs.length).toBe(3);
  await shot(page, 'designs-one-room');
  await page.locator('.rr-close').click();

  await page.goto('/library/designs');
  await expect(page.locator('.library-card')).toHaveCount(3);
  const card = page.locator('.library-card', { hasText: 'Bedroom' }).first();
  await expect(card).toContainText('Modern');
  await shot(page, 'designs-library');
  const bedrooms = seen.designs.filter((d) => d.metadata.roomName === 'Bedroom').length;
  await card.click();
  await expect(page.locator('#my-designs-preview-details')).toContainText('Beach house');
  await shot(page, 'designs-preview');
  await page.locator('#my-designs-delete-btn').click();
  await page.locator('#confirm-modal').getByRole('button', { name: 'Delete' }).click();
  await expect(page.locator('.library-card')).toHaveCount(2);

  await page.goto('/plan');
  await ready(page);
  await load(page, NAMED_PAIR, { id: 'l1', name: 'Beach house' });
  await openGallery(page);
  if (bedrooms === 1) {
    await expect(galleryNote(page)).toHaveText('1 render isn’t in your saved designs. Open one to save it.');
    await galleryCard(page, 'Bedroom').locator('.rg-picture').click();
    await keep(page, 'Save to my designs').click();
    await expect(keep(page, '✓ In your designs')).toBeVisible();
    expect(seen.designs).toHaveLength(3);
  } else await expect(doneCards(page)).toHaveCount(2);
  expect(seen.errors).toEqual([]);
});

test('a render never takes the place of a saved design unless that’s asked for', async ({ page }) => {
  const seen = await openEditor(page, { designLimit: 10 });
  seen.designs = older(9);
  const { asked } = await renders(page);
  await load(page, NAMED_PAIR);
  await openGallery(page);
  await renderTwo(page, asked);
  await expect(galleryNote(page)).toHaveText('Your saved designs are full, so one render wasn’t added. Open one to save it in place of your oldest design.');
  expect(seen.designs.filter((d) => d.id.startsWith('old'))).toHaveLength(9);
  await shot(page, 'designs-full');
  const left = ['Bedroom', 'Living room'].find((name) => !seen.designs.some((d) => d.metadata.roomName === name));
  await galleryCard(page, left).locator('.rg-picture').click();
  await expect(gallery(page).locator('.rr-notice')).toContainText('Saving it replaces your oldest design.');
  await shot(page, 'designs-full-big');
  await keep(page, 'Save, replacing oldest').click();
  await expect(keep(page, '✓ In your designs')).toBeVisible();
  await expect(gallery(page).locator('.rr-notice')).toBeHidden();
  expect(seen.designs).toHaveLength(10);
  expect(seen.designs[0].metadata.roomName).toBe(left);
  expect(seen.designs.some((d) => d.id === 'old8')).toBe(false);

  // It's remembered after a reload
  await page.waitForTimeout(500); // the draft
  await reload(page);
  await openGallery(page);
  await expect(galleryNote(page)).toHaveText('Renders are kept with this plan and in your saved designs.');
  expect(seen.errors).toEqual([]);
});

test('a render that couldn’t be saved to the designs says so, and can be tried again, on a phone too', async ({ page }) => {
  const seen = await openEditor(page);
  seen.designsLost = true;
  const { asked } = await renders(page);
  await load(page, NAMED_PAIR);
  await page.setViewportSize({ width: 390, height: 844 });
  await openGallery(page);
  await renderTwo(page, asked);
  await expect(galleryNote(page)).toHaveText('Renders are kept with this plan, on this device only. Open one to save it to your designs.');
  await galleryCard(page, 'Bedroom').locator('.rg-picture').click();
  await expect(gallery(page).locator('.rr-notice')).toContainText('Check your connection and try again.');
  await shot(page, 'designs-failed-phone');
  seen.designsLost = false;
  await keep(page, 'Save to my designs').click();
  await expect(keep(page, '✓ In your designs')).toBeVisible();
  await expect(gallery(page).locator('.rr-notice')).toBeHidden();
  expect(seen.designs.map((d) => d.metadata.roomName)).toEqual(['Bedroom']);
});

test('a render can be deleted, and that undone, and once it’s left it’s gone for good', async ({ page }) => {
  const seen = await openEditor(page);
  const { asked } = await renders(page);
  await load(page, NAMED_PAIR);
  await renderIn(page, asked, 'Bedroom', 'Farmhouse', 'Coastal');
  await expect.poll(async () => (await keptKeys(page)).length).toBe(2);
  const kept = await keptKeys(page);
  await expect(keep(page, 'Delete')).toBeHidden();
  await galleryCard(page, 'Farmhouse').locator('.rg-picture').click();
  await shot(page, 'keep-big');
  await keep(page, 'Delete').click();
  await expect(doneCards(page)).toHaveCount(1);
  await expect(gallery(page).locator('.rr-notice')).toContainText('Render deleted here. It’s still in your saved designs.');
  await expect(keep(page, 'Undo')).toBeFocused();
  await expect.poll(async () => (await keptKeys(page)).length).toBe(1);
  await shot(page, 'keep-deleted');
  await keep(page, 'Undo').click();
  await expect(gallery(page).locator('.rg-big-name')).toHaveText('Bedroom, Farmhouse');
  await expect(gallery(page).locator('.rr-notice')).toBeHidden();
  await expect.poll(() => keptKeys(page)).toEqual(kept);
  await keep(page, 'Delete').click();
  await expect.poll(async () => (await keptKeys(page)).length).toBe(1);
  await page.waitForTimeout(500); // the draft
  await closeGallery(page);

  await reload(page);
  await openCompare(page);
  await page.locator('#rc-room').selectOption({ label: 'Bedroom' });
  await expect(doneCards(page)).toHaveCount(1);
  await expect(galleryCard(page, 'Coastal')).toHaveAttribute('data-state', 'done');
  await expect(keep(page, 'Undo')).toBeHidden();
  expect(asked).toHaveLength(2);
  expect(seen.errors).toEqual([]);
});

test('a room has one favorite, which lasts and is what the presentation shows', async ({ page }) => {
  const seen = await openEditor(page);
  const { asked } = await renders(page);
  await load(page, NAMED_PAIR);
  await renderIn(page, asked, 'Living room', 'Farmhouse', 'Coastal', 'Industrial');
  await closeGallery(page);
  const shows = async () => { const { pages } = await present(page); expect(pages).toHaveLength(3); return pages[2].words.join(' '); };
  expect(await shows()).toContain('Industrial style'); // the newest

  await openCompare(page);
  await page.locator('#rc-room').selectOption({ label: 'Living room' });
  await galleryCard(page, 'Farmhouse').locator('.rg-picture').click();
  await favorite(page).click();
  await expect(favorite(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(gallery(page).locator('.rr-notice')).toContainText('The presentation PDF will use it');
  await gallery(page).locator('[data-action="next"]').click();
  await expect(favorite(page)).toHaveAttribute('aria-pressed', 'false');
  await expect(gallery(page).locator('.rr-notice')).toBeHidden();
  await gallery(page).locator('[data-action="back"]').click();
  await expect(galleryCard(page, 'Farmhouse')).toContainText('★ Favorite');
  await expect.poll(() => keptFavorites(page)).toEqual(['Farmhouse']);
  await closeGallery(page);
  expect(await shows()).toContain('Farmhouse style');

  // Another takes its place, from the other window, and it's still so after a reload
  await page.waitForTimeout(500); // the draft
  await reload(page);
  await openOne(page);
  await page.locator('.rr-room', { hasText: 'Living room' }).click();
  await expect(page.locator('.rr-history button')).toHaveCount(3);
  await expect(page.locator('.rr-star')).toHaveCount(1);
  await page.locator('.rr-history button').nth(1).click();
  await favorite(page).click();
  await expect(page.locator('.rr-history li').nth(1).locator('.rr-star')).toBeVisible();
  await expect(page.locator('.rr-star')).toHaveCount(1);
  await expect.poll(() => keptFavorites(page)).toEqual(['Coastal']);
  await shot(page, 'keep-one');

  // Deleted, the newest left is shown; put back, it's the favorite still
  await keep(page, 'Delete').click();
  await expect(page.locator('.rr-history button')).toHaveCount(2);
  await expect(page.locator('.rr-caption-view')).toContainText('Industrial');
  await expect(page.locator('.rr-star')).toHaveCount(0);
  await keep(page, 'Undo').click();
  await expect(page.locator('.rr-caption-view')).toContainText('Coastal');
  await expect(page.locator('.rr-star')).toHaveCount(1);
  // But not if another was chosen meanwhile
  await keep(page, 'Delete').click();
  await page.locator('.rr-history button').first().click();
  await expect(keep(page, 'Undo')).toBeVisible();
  await keep(page, 'Delete').click();
  await expect(page.locator('.rr-history button')).toHaveCount(1);
  await favorite(page).click();
  await expect(favorite(page)).toHaveAttribute('aria-pressed', 'true');
  await favorite(page).click(); // and none at all
  await expect(page.locator('.rr-star')).toHaveCount(0);
  await expect.poll(() => keptFavorites(page)).toEqual([]);
  await keep(page, 'Delete').click();
  await expect(page.locator('.rr-history button')).toHaveCount(0);
  await expect(page.locator('.rr-caption-view')).toContainText('3D guide');
  await expect(favorite(page)).toBeHidden();
  expect(seen.errors).toEqual([]);
});

test('a copy of a plan has renders of its own, a favorite put back makes way, and favorites outlast the oldest', async ({ page }) => {
  await openEditor(page);
  const got = await page.evaluate(async () => {
    const r = await import('/src/room3d/renders.js'), { withStore } = await import('/src/sessionStore.js');
    const url = 'data:image/png;base64,AAAA', room = (plan) => ({ renderKey: r.renderKeyOf('me', plan, 'f1', 'a') }), says = (plan) => r.rendersFor(room(plan)).map((e) => `${e.styleLabel}${e.favorite ? '*' : ''}`).join(' ');
    const add = (styleLabel, plan = 'one') => r.addRender(room(plan), { url, viewLabel: 'V', styleLabel });
    const out = {};
    const a = add('A');
    await new Promise((resolve) => setTimeout(resolve, 5)); // they go by when they were made
    add('B');
    await r.setFavorite(room('one'), a, true);
    await r.moveRenders(r.planKeyOf('me', 'one'), r.planKeyOf('me', 'two'), { copy: true });
    const [twoA] = r.rendersFor(room('two'));
    await r.setFavorite(room('two'), twoA, false);
    await r.removeRender(room('two'), twoA);
    out.apart = [says('one'), says('two')];
    // From the device, not from memory
    r.memory.renders.clear();
    await r.loadRenders(r.planKeyOf('me', 'one')); await r.loadRenders(r.planKeyOf('me', 'two'));
    out.stored = [says('one'), says('two')];
    const [favored, other] = r.rendersFor(room('one'));
    await r.removeRender(room('one'), favored);
    await r.setFavorite(room('one'), other, true);
    r.restoreRender(room('one'), favored);
    await favored.keeping;
    out.back = says('one');
    // More than are kept: the oldest go, but the favorite, older than all of them, stays
    await r.setFavorite(room('one'), favored, true);
    let last;
    for (let i = 0; i < 151; i++) last = add(`N${i}`, 'many');
    await last.keeping;
    const keys = await withStore('readonly', (s) => s.getAllKeys(IDBKeyRange.bound('render:me ', 'render:me \uffff')));
    out.many = keys.length;
    out.stays = keys.some((k) => k.endsWith(favored.id));
    out.newest = keys.some((k) => k.endsWith(last.id));
    // One deleted before it's even been kept doesn't turn up afterwards
    const brief = add('Brief', 'three');
    await r.removeRender(room('three'), brief);
    out.brief = (await withStore('readonly', (s) => s.getAllKeys())).some((k) => String(k).endsWith(brief.id));
    return out;
  });
  expect(got).toEqual({ apart: ['A* B', 'B'], stored: ['A* B', 'B'], back: 'A B*', many: 150, stays: true, newest: true, brief: false });
});

test('a render of a room that’s gone can be deleted, but isn’t anyone’s favorite', async ({ page }) => {
  await openEditor(page);
  const { asked } = await renders(page);
  await load(page, NAMED_PAIR);
  await openGallery(page);
  await galleryCard(page, 'Bedroom').locator('input').uncheck();
  await galleryGo(page).click();
  await expect.poll(() => asked.length).toBe(1);
  await asked[0].done();
  await expect(doneCards(page)).toHaveCount(1);
  // As if its room had since been taken out
  await page.evaluate(async () => { const { memory } = await import('/src/room3d/renders.js'); for (const [key, list] of [...memory.renders]) { memory.renders.delete(key); memory.renders.set(`${key}-gone`, list); } });
  await closeGallery(page);
  await openGallery(page);
  const gone = gallery(page).locator('.rg-card:visible', { hasText: 'Not in the plan now' });
  await expect(gone).toHaveCount(1);
  await gone.locator('.rg-picture').click();
  await expect(favorite(page)).toBeHidden();
  await keep(page, 'Delete').click();
  await expect(gone).toHaveCount(0);
  await keep(page, 'Undo').click();
  await expect(gallery(page).locator('.rg-big')).toBeVisible();
});

test('on a phone, favorite and delete are within reach in both windows', async ({ browser }) => {
  const { context, page } = await phone(browser);
  const { asked } = await renders(page);
  await load(page, NAMED_PAIR);
  await renderIn(page, asked, 'Bedroom', 'Farmhouse', 'Coastal');
  await galleryCard(page, 'Farmhouse').locator('.rg-picture').tap();
  const reach = async () => {
    const wide = page.viewportSize().width;
    for (const [left, right, height] of await page.locator('.rr-modal .rr-btn:visible').evaluateAll((all) => all.map((el) => { const r = el.getBoundingClientRect(); return [r.left, r.right, r.height]; }))) {
      expect(left).toBeGreaterThanOrEqual(0); expect(right).toBeLessThanOrEqual(wide); expect(height).toBeGreaterThanOrEqual(40);
    }
  };
  await favorite(page).tap();
  await reach();
  await shot(page, 'keep-phone-big');
  await keep(page, 'Delete').tap();
  await reach();
  await shot(page, 'keep-phone-deleted');
  await keep(page, 'Undo').tap();
  await closeGallery(page);
  await openOne(page);
  await page.locator('.rr-room', { hasText: 'Bedroom' }).evaluate((el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  await expect(page.locator('.rr-star')).toHaveCount(1);
  await reach();
  await shot(page, 'keep-phone-one');
  await context.close();
});

// ── Opening a plan ─────────────────────────────────────────────────────────
/** HOME drawn up and to the left of where a new plan starts, as one can be. */
const FAR_UP = { ...HOME, corners: HOME.corners.map((c) => ({ ...c, x: c.x - 2500, y: c.y - 2500 })), furniture: HOME.furniture.map((f) => ({ ...f, x: f.x - 2500, y: f.y - 2500 })) };
const allInView = async (page, plan) => {
  const area = await page.locator('#layout-canvas-wrapper').boundingBox(), ends = [];
  for (const c of plan.corners) ends.push(await at(page, c.x / 50, c.y / 50));
  return ends.every(([x, y]) => x > area.x && x < area.x + area.width && y > area.y && y < area.y + area.height)
    && Math.max(...ends.map(([x]) => x)) - Math.min(...ends.map(([x]) => x)) > area.width * 0.4; // and not tiny
};

test('a saved plan opens with all of it in view, wherever it was drawn, and so does unsaved work', async ({ page }) => {
  const layouts = { far: { name: 'Far', state: FAR_UP } }, seen = await openEditor(page, { layouts });
  // The account's latest, as the editor opens
  await page.route('**/api/layout', (r) => r.fulfill({ json: { id: 'far', ...layouts.far } }));
  await reload(page);
  await expect(page.locator('#layout-name-display')).toHaveText('Far');
  await expect.poll(() => allInView(page, FAR_UP)).toBe(true);
  // From My layouts, after looking elsewhere
  await zoomTo(page, 100);
  expect(await allInView(page, FAR_UP)).toBe(false);
  await page.getByRole('button', { name: /^Open My layouts/ }).click();
  await page.locator('#my-layouts-panel').getByRole('button', { name: /^Load/ }).first().click();
  await expect.poll(() => allInView(page, FAR_UP)).toBe(true);
  // Left unsaved, and brought back
  await click(page, -31, -36);
  await page.locator('#home-style-btn').click();
  await styleCard(page, 'Coastal').click();
  await page.waitForTimeout(500);
  await reload(page);
  await expect(page.locator('.toast')).toContainText('Your unsaved changes are back');
  await expect.poll(() => allInView(page, FAR_UP)).toBe(true);
  // An empty plan starts as it did, and one small piece isn't blown up to fill the view
  await load(page, { corners: [], walls: [] });
  const usual = parseInt(await page.locator('#zoom-level').textContent(), 10);
  await load(page, { corners: [], walls: [], furniture: [{ id: 'f', typeId: 'armchair', name: 'Armchair', x: -900, y: -900, width: 150, height: 150, rotation: 0 }] });
  expect(parseInt(await page.locator('#zoom-level').textContent(), 10)).toBeLessThan(usual * 4);
  const chair = await page.locator('.furniture-element').boundingBox(), area = await page.locator('#layout-canvas-wrapper').boundingBox();
  expect(Math.abs(chair.x + chair.width / 2 - area.x - area.width / 2)).toBeLessThan(3);
  expect(seen.errors).toEqual([]);
});

test('furniture on a plan that opens before its drawings are in gets them when they come', async ({ page }) => {
  const seen = await openEditor(page);
  await page.route('**/api/layout', (r) => r.fulfill({ json: { id: 'home', name: 'Home', state: HOME } }));
  let arrive;
  const held = new Promise((resolve) => { arrive = resolve; });
  await page.route('**/furniture/*.svg', async (r) => { await held; await r.continue(); });
  await reload(page);
  const pieces = page.locator('.furniture-element'), drawn = page.locator('.furniture-element > svg');
  await expect(pieces).toHaveCount(HOME.furniture.length);
  await expect(drawn).toHaveCount(0);
  // One that's picked meanwhile stays picked
  await page.locator('#zoom-fit-btn').click();
  await pieces.first().click();
  const picked = await page.locator('#selection-actions-panel').isVisible();
  expect(picked).toBe(true);
  const before = await state(page);
  arrive();
  const stairs = HOME.furniture.filter((f) => f.typeId === 'stairs').length;
  await expect(drawn).toHaveCount(HOME.furniture.length - stairs);
  await expect(page.locator('#selection-actions-panel')).toBeVisible();
  expect(await state(page)).toEqual(before);
  await shot(page, 'opened');
  expect(seen.errors).toEqual([]);
});

/** Change the window's size, and wait for the canvas to have its own new one. */
async function resizeTo(page, size) {
  await page.setViewportSize(size);
  await page.evaluate(async () => {
    const area = document.getElementById('layout-canvas-wrapper'), now = () => `${area.clientWidth} ${area.clientHeight}`;
    for (let was = '', same = 0; same < 10; same = now() === was ? same + 1 : 0, was = now()) await new Promise(requestAnimationFrame);
  });
}
/** Wall lengths and doors that aren't wholly on the canvas. */
const cutOff = (page) => page.evaluate(() => {
  const area = document.getElementById('layout-canvas-wrapper').getBoundingClientRect();
  return [...document.querySelectorAll('#dimensions-layer text, .door-element')].filter((el) => {
    const b = el.getBoundingClientRect();
    return b.left < area.left || b.right > area.right || b.top < area.top || b.bottom > area.bottom;
  }).map((el) => el.textContent || 'door');
});
/** A room `w` by `h` feet with a door opening outward in each wall, drawn away from the start. */
function doorsAllRound(w, h, more = {}) {
  const at = [[0, 0], [w, 0], [w, h], [0, h]].map(([x, y], i) => ({ id: `c${i}`, x: x * 50 - 900, y: y * 50 - 1400, wallIds: [] }));
  return { corners: at, walls: at.map((_, i) => ({ id: `w${i}`, startId: `c${i}`, endId: `c${(i + 1) % 4}`, openings: [{ id: `d${i}`, type: 'door', position: 0.25, width: 150, ...more }] })) };
}

test('Fit leaves space for wall lengths and open doors, in any shape of plan and window', async ({ page }) => {
  const seen = await openEditor(page);
  const plans = [[21, 15.5], [60, 12], [10, 45], [6, 6], [150, 90]].flatMap(([w, h]) => [doorsAllRound(w, h), doorsAllRound(w, h, { swingInvert: true, double: w > 20 })]);
  for (const size of [{ width: 1440, height: 900 }, { width: 702, height: 941 }, { width: 375, height: 740 }]) {
    await resizeTo(page, size);
    for (const plan of plans) {
      await load(page, plan);
      expect(await cutOff(page), `opened at ${size.width}`).toEqual([]);
      await page.locator('#zoom-fit-btn').click();
      expect(await cutOff(page), `Fit at ${size.width}`).toEqual([]);
      // Again changes nothing: it has settled
      const level = await page.locator('#zoom-level').textContent();
      await page.locator('#zoom-fit-btn').click();
      expect(await page.locator('#zoom-level').textContent()).toBe(level);
    }
    // And it's still as big as there's room for
    await load(page, doorsAllRound(21, 15.5));
    const [[left], [right]] = [await at(page, -18, -28), await at(page, 3, -28)], area = await page.locator('#layout-canvas-wrapper').boundingBox();
    expect((right - left) / area.width).toBeGreaterThan(size.width < 500 ? 0.5 : 0.55);
    await shot(page, `fit-${size.width}`);
  }
  // With lengths turned off there's no space kept for them
  await resizeTo(page, { width: 702, height: 941 });
  await load(page, square());
  const small = parseInt(await page.locator('#zoom-level').textContent(), 10);
  await page.locator('#show-dimensions').evaluate((el) => el.click());
  await page.locator('#zoom-fit-btn').click();
  expect(parseInt(await page.locator('#zoom-level').textContent(), 10)).toBeGreaterThanOrEqual(small);
  expect(seen.errors).toEqual([]);
});

/** What's wrong with the wall lengths as they show: the wrong size, over each other or a room's text, or over a wall. */
const badLengths = (page) => page.evaluate(() => {
  const wrong = [], over = (a, b) => a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
  const texts = [...document.querySelectorAll('#dimensions-layer text')], rooms = [...document.querySelectorAll('#rooms-layer text')].map((t) => t.getBoundingClientRect());
  // The ink is lower than the line it's on: leave out the empty top and bottom
  const ink = (t) => { const b = t.getBoundingClientRect(); if (t.hasAttribute('transform')) return { left: b.left + 3, right: b.right - 3, top: b.top, bottom: b.bottom }; const trim = b.height * 0.2; return { left: b.left, right: b.right, top: b.top + trim, bottom: b.bottom - trim }; };
  const boxes = texts.map(ink);
  const walls = [...document.querySelectorAll('#walls-layer line')].map((l) => l.getBoundingClientRect()).filter((b) => b.width < 2 || b.height < 2 || Math.min(b.width, b.height) < 30);
  texts.forEach((t, i) => {
    const on = t.getScreenCTM(), size = parseFloat(getComputedStyle(t).fontSize) * Math.hypot(on.a, on.b);
    if (Math.abs(size - 15) > 0.1) wrong.push(`${t.textContent} is ${size}px`);
    if (boxes.some((b, j) => j > i && over(boxes[i], b)) || rooms.some((b) => over(boxes[i], b))) wrong.push(`${t.textContent} is over text`);
    if (walls.some((b) => over(boxes[i], b))) wrong.push(`${t.textContent} is over a wall`);
  });
  return wrong;
});
const lengthsShown = (page) => page.locator('#dimensions-layer text:not(.dimension-text--overall)').allTextContents();
const overall = (page) => page.locator('.dimension-text--overall').allTextContents();
/** A house with a closet, a hall and a bathroom among its big rooms. */
const CLOSETS = (() => {
  const xs = [0, 14, 17, 19.5, 40], ys = [0, 12, 15, 28], corners = [], walls = [];
  const id = (i, j) => `c${i}-${j}`;
  xs.forEach((x, i) => ys.forEach((y, j) => corners.push({ id: id(i, j), x: x * 50, y: y * 50, wallIds: [] })));
  xs.forEach((_, i) => ys.forEach((__, j) => {
    if (i < xs.length - 1) walls.push({ id: `h${i}-${j}`, startId: id(i, j), endId: id(i + 1, j), openings: [] });
    if (j < ys.length - 1) walls.push({ id: `v${i}-${j}`, startId: id(i, j), endId: id(i, j + 1), openings: [] });
  }));
  return { corners, walls };
})();

test('wall lengths are one readable size at any zoom, and those without space wait until you zoom in', async ({ page }) => {
  const seen = await openEditor(page);
  for (const size of [{ width: 1440, height: 900 }, { width: 375, height: 740 }]) {
    await resizeTo(page, size);
    await load(page, CLOSETS);
    expect(await badLengths(page)).toEqual([]);
    expect(await cutOff(page)).toEqual([]);
    const whole = await lengthsShown(page);
    expect(whole).toContain("20' 6\""); // the longest are there
    expect(whole.length).toBeLessThan(CLOSETS.walls.length);
    await shot(page, `lengths-${size.width}`);
    let last = 0;
    for (const percent of [10, 25, 50, 100, 200]) {
      await zoomTo(page, percent);
      expect(await badLengths(page), `${percent}%`).toEqual([]);
      const count = (await lengthsShown(page)).length;
      expect(count, `more at ${percent}%`).toBeGreaterThanOrEqual(last);
      last = count;
    }
    expect(last).toBe(CLOSETS.walls.length);
  }
  // Turned off, none; and on again
  const box = page.locator('#show-dimensions');
  await box.evaluate((el) => el.click());
  expect(await lengthsShown(page)).toEqual([]);
  await box.evaluate((el) => el.click());
  expect(await lengthsShown(page)).toHaveLength(CLOSETS.walls.length);
  expect(seen.errors).toEqual([]);
});

test('the length shown while drawing a wall or room is that size too', async ({ page }) => {
  await openEditor(page);
  await load(page, square());
  for (const percent of [25, 100]) {
    await zoomTo(page, percent);
    const area = await page.locator('#layout-canvas-wrapper').boundingBox(), x = area.x + area.width / 2, y = area.y + area.height / 2;
    await tool(page, 'room');
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 100, y + 80, { steps: 4 });
    const text = page.locator('#preview-dimension');
    expect(await text.evaluate((t) => parseFloat(getComputedStyle(t).fontSize) * t.getScreenCTM().a)).toBeCloseTo(15, 1);
    await page.keyboard.press('Escape');
    await page.mouse.up();
  }
});

test('a name given to a small room has the wall lengths make way for it', async ({ page }) => {
  await openEditor(page);
  await load(page, CLOSETS);
  await zoomTo(page, 25);
  page.once('dialog', (d) => d.accept('LONG HALL BY THE KITCHEN AND STAIRS'));
  await page.mouse.dblclick(...await at(page, 7, 13.5));
  await expect(page.locator('.room-name-label')).toHaveText('LONG HALL BY THE KITCHEN AND STAIRS');
  expect(await badLengths(page)).toEqual([]);
});

test('zooming while the canvas has no size does not freeze the editor', async ({ page }) => {
  const seen = await openEditor(page);
  await load(page, square());
  const squeeze = (to) => page.locator('#layout-canvas-wrapper').evaluate((el, w) => { el.style.cssText = w; }, to);
  await squeeze('width: 0; min-width: 0; flex: none');
  await zoomTo(page, 200);
  await squeeze('');
  await page.locator('#zoom-fit-btn').click();
  expect(await allInView(page, square())).toBe(true);
  expect(seen.errors).toEqual([]);
});

/** Whether the lines for the whole width and depth go over a door, furniture or a wall's length. */
const linesOver = (page) => page.evaluate(() => {
  const lines = [...document.querySelectorAll('#dimensions-layer .dimension-line')].map((l) => l.getBoundingClientRect()).filter((b) => Math.max(b.width, b.height) > 40);
  const hit = (a, b) => a.left < b.right - 1 && a.right > b.left + 1 && a.top <= b.bottom - 1 && a.bottom >= b.top + 1;
  return [...document.querySelectorAll('#dimensions-layer text, .door-swing, .furniture-element')].filter((el) => lines.some((l) => hit(l, el.getBoundingClientRect()))).map((el) => el.textContent || el.getAttribute('class'));
});

test('the home’s whole width and depth are shown outside it, clear of doors, furniture and wall lengths', async ({ page }) => {
  const seen = await openEditor(page);
  // Doors opening out at the bottom and the left, and a chair and a bench outside
  const busy = {
    ...CLOSETS, furniture: [{ id: 'f', typeId: 'armchair', name: 'Armchair', x: 1500, y: 1450, width: 150, height: 150, rotation: 0 }, { id: 'g', typeId: 'sofa', name: 'Sofa', x: -330, y: 300, width: 350, height: 100, rotation: 90 }],
    walls: CLOSETS.walls.map((w) => ({ ...w, openings: [{ id: `d${w.id}`, type: 'door', position: 0.5, width: 100, swingInvert: ['h0-3', 'v0-2'].includes(w.id) }] })),
  };
  for (const size of [{ width: 1440, height: 900 }, { width: 375, height: 740 }]) {
    await resizeTo(page, size);
    for (const [name, plan] of [['plain', CLOSETS], ['busy', busy]]) {
      await load(page, plan);
      expect(await overall(page)).toEqual(["40'", "28'"]);
      expect(await linesOver(page), name).toEqual([]);
      expect(await cutOff(page), name).toEqual([]);
      if (name === 'plain') expect(await badLengths(page)).toEqual([]);
      await shot(page, `overall-${name}-${size.width}`);
      for (const percent of [10, 50, 150]) { await zoomTo(page, percent); expect(await linesOver(page), `${name} at ${percent}%`).toEqual([]); }
      expect(await overall(page)).toEqual(["40'", "28'"]);
    }
  }
  await resizeTo(page, { width: 1440, height: 900 });
  // In meters, and gone with the other lengths
  await page.locator('#unit-select').selectOption('m');
  expect(await overall(page)).toEqual(['12.19m', '8.53m']);
  await page.locator('#unit-select').selectOption('ft');
  await page.locator('#show-dimensions').evaluate((el) => el.click());
  expect(await overall(page)).toEqual([]);
  await page.locator('#show-dimensions').evaluate((el) => el.click());
  // One wall already says it: not twice. A bowed side makes it wider than any wall
  await load(page, square());
  expect(await overall(page)).toEqual([]);
  await load(page, square([{}, { control: { x: 1200, y: 750 } }]));
  expect(await overall(page)).toEqual(["12'"]);
  // It follows the plan as it's changed, and undo
  await load(page, square());
  await makeSpace(page, 3);
  await room(page, 20, 10, 26, 20);
  expect(await overall(page)).toEqual(["16'"]);
  await undo(page);
  expect(await overall(page)).toEqual([]);
  expect(seen.errors).toEqual([]);
});

test('exported pictures with dimensions have the whole width and depth, and those without have none', async ({ page }) => {
  await openEditor(page);
  await load(page, CLOSETS);
  const exported = async (id) => {
    const download = page.waitForEvent('download');
    await page.locator(id).evaluate((el) => el.click());
    return readFile(await (await download).path());
  };
  expect(String(await exported('#export-svg-btn'))).not.toContain('dimension-');
  await page.locator('#export-include-dimensions').evaluate((el) => { el.checked = true; });
  const svg = String(await exported('#export-svg-btn'));
  expect(svg).toContain(">40'<");
  expect(svg).toContain(">28'<");
  const png = await exported('#export-png-btn');
  if (process.env.SHOTS) await writeFile(`${process.env.SHOTS}/overall-export.png`, png);
  const ink = await inkBounds(page, `data:image/png;base64,${png.toString('base64')}`);
  for (const side of ['left', 'top', 'right', 'bottom']) expect(ink[side], side).toBeGreaterThan(20);
});

/** Lengths over a door's swing, furniture or a label. */
const lengthsOverThings = (page) => page.evaluate(() => {
  const things = [...document.querySelectorAll('.door-swing, .freeform-opening line, .furniture-element, .room-label')].map((el) => el.getBoundingClientRect());
  return [...document.querySelectorAll('#dimensions-layer text')].filter((t) => {
    const a = t.getBoundingClientRect(), trim = t.hasAttribute('transform') ? 0 : a.height * 0.2;
    return things.some((b) => a.left < b.right - 1 && a.right > b.left + 1 && a.top + trim < b.bottom - 1 && a.bottom - trim > b.top + 1);
  }).map((t) => t.textContent);
});
/** CLOSETS with a door in the middle of every wall, and furniture against some of them. */
const CROWDED = {
  ...CLOSETS,
  walls: CLOSETS.walls.map((w) => ({ ...w, openings: [{ id: `d${w.id}`, type: 'door', position: 0.5, width: 100 }] })),
  furniture: [
    { id: 'f', typeId: 'sofa', name: 'Sofa', x: 100, y: 430, width: 350, height: 150, rotation: 0 }, { id: 'g', typeId: 'sofa', name: 'Sofa', x: 1300, y: 780, width: 350, height: 150, rotation: 20 },
    { id: 'h', typeId: 'armchair', name: 'Armchair', x: 300, y: 1450, width: 150, height: 150, rotation: 0 },
  ],
  labels: [{ id: 'l', x: 1500, y: 580, text: 'Exposed beam here' }],
};

test('wall lengths keep off doors, furniture and labels, and move when those do', async ({ page }) => {
  const seen = await openEditor(page);
  await load(page, CROWDED);
  for (const percent of [25, 50, 100, 200]) {
    await zoomTo(page, percent);
    expect(await lengthsOverThings(page), `${percent}%`).toEqual([]);
    expect(await badLengths(page), `${percent}%`).toEqual([]);
  }
  expect(await lengthsShown(page), 'all of them, up close').toHaveLength(CLOSETS.walls.length);
  await page.locator('#zoom-fit-btn').click();
  expect((await lengthsShown(page)).length).toBeGreaterThan(CLOSETS.walls.length / 2);
  await shot(page, 'crowded');

  // A chair dragged onto a length pushes it aside, there and then, and it comes back
  await load(page, { ...square(), furniture: [{ id: 'c', typeId: 'armchair', name: 'Armchair', x: 700, y: 700, width: 150, height: 150, rotation: 0 }] });
  await makeSpace(page, 2);
  const places = () => page.locator('#dimensions-layer text').evaluateAll((all) => all.map((t) => `${Math.round(t.getAttribute('x'))} ${Math.round(t.getAttribute('y'))}`));
  const before = await places();
  await page.mouse.move(...await at(page, 15.5, 15.5));
  await page.mouse.down();
  await page.mouse.move(...await at(page, 15, 21.5), { steps: 8 });
  await expect.poll(places).not.toEqual(before);
  await expect.poll(() => lengthsOverThings(page)).toEqual([]);
  await page.mouse.up();
  expect(await lengthsShown(page)).toHaveLength(4);
  await undo(page);
  await expect.poll(places).toEqual(before);
  expect(seen.errors).toEqual([]);
});

test('exported pictures keep wall lengths off rooms’ sizes, doors, furniture and each other', async ({ page }) => {
  await openEditor(page);
  await load(page, CROWDED);
  await page.locator('#export-include-dimensions').evaluate((el) => { el.checked = true; });
  const file = async (id) => {
    const download = page.waitForEvent('download');
    await page.locator(id).evaluate((el) => el.click());
    return readFile(await (await download).path());
  };
  const svg = String(await file('#export-svg-btn'));
  if (process.env.SHOTS) await writeFile(`${process.env.SHOTS}/crowded-export.png`, await file('#export-png-btn'));
  const { count, over } = await page.evaluate((text) => {
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;left:0;top:0;z-index:99999;background:#fff';
    box.innerHTML = text;
    document.body.append(box);
    const rect = (el) => { const b = el.getBoundingClientRect(), trim = el.tagName === 'text' && !el.hasAttribute('transform') ? b.height * 0.2 : 0; return { name: el.textContent || el.getAttribute('class'), left: b.left, right: b.right, top: b.top + trim, bottom: b.bottom - trim }; };
    const lengths = [...box.querySelectorAll('.dimension-text')].map(rect), rest = [...box.querySelectorAll('.room-area-label, .room-label, .door-swing, .furniture-element')].map(rect);
    const hit = (a, b) => a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
    const found = lengths.flatMap((a, i) => [...lengths.slice(i + 1), ...rest].filter((b) => hit(a, b)).map((b) => `${a.name} over ${b.name}`));
    box.remove();
    return { count: lengths.length, over: found };
  }, svg);
  expect(over).toEqual([]);
  // With the two for the whole building; the closets' few smallest walls have a door on every side
  expect(count).toBeGreaterThanOrEqual(CLOSETS.walls.length + 2 - 3);
  await load(page, CLOSETS);
  expect(String(await file('#export-svg-btn')).match(/class="dimension-text/g), 'every one, with nothing in the way').toHaveLength(CLOSETS.walls.length + 2);
});

/** Room names and sizes over a door's swing, furniture, a label, a wall's length or outside their room. */
const roomTextOver = (page, inside = '#layout-canvas-wrapper') => page.evaluate((where) => {
  const root = document.querySelector(where), box = (el) => el.getBoundingClientRect();
  // A bar is as thick as its line, which its box leaves out
  const bar = (el) => (el.matches('.freeform-opening line') ? parseFloat(getComputedStyle(el).strokeWidth) * el.getScreenCTM().a / 2 : 0);
  const things = [...root.querySelectorAll('.door-swing, .freeform-opening line, .furniture-element:not([data-furniture-id="r"]), .room-label, .dimension-text')]; // r is a rug: fine to write on
  return [...root.querySelectorAll('.room-name-label, .room-area-label')].flatMap((t) => {
    const a = box(t), room = box(root.querySelector(`polygon[data-room-key="${t.dataset.roomKey}"]`));
    if (a.left < room.left || a.right > room.right || a.top < room.top - 2 || a.bottom > room.bottom + 2) return [`${t.textContent} is outside its room`];
    return things.filter((el) => { const b = box(el), trim = el.matches('.dimension-text') ? b.height * 0.2 : -Math.abs(bar(el)); return a.left < b.right - 1 && a.right > b.left + 1 && a.top + 1 < b.bottom - 1 - trim && a.bottom - 1 > b.top + 1 + trim; })
      .map((el) => `${t.textContent} is over ${el.textContent || el.getAttribute('class')}`);
  });
}, inside);
/** HOME with a big table in the middle of one room, and a door opening into the middle of the other. */
const FURNISHED = {
  ...HOME, roomNames: undefined,
  furniture: [{ id: 't', typeId: 'dining-table', name: 'Dining Table', x: 700, y: 750, width: 400, height: 200, rotation: 0 }, { id: 'r', typeId: 'area-rug', name: 'Area Rug', x: 1450, y: 550, width: 500, height: 420, rotation: 0 }],
  freeformOpenings: [{ id: 'free', type: 'door', start: { x: 1650, y: 850 }, end: { x: 1800, y: 850 } }],
};
const nameRoom = async (page, x, y, name) => { page.once('dialog', (d) => d.accept(name)); await page.mouse.dblclick(...await at(page, x, y)); };

test('room names and sizes keep off doors and furniture, and move when those do', async ({ page }) => {
  const seen = await openEditor(page);
  await load(page, FURNISHED);
  await nameRoom(page, 12, 12, 'Dining room');
  await nameRoom(page, 30, 22, 'Guest bedroom');
  await expect(page.locator('.room-name-label')).toHaveText(['Dining room', 'Guest bedroom']);
  await shot(page, 'room-names');
  for (const percent of [40, 60, 100, 160]) {
    await zoomTo(page, percent);
    expect(await roomTextOver(page), `${percent}%`).toEqual([]);
    expect(await badLengths(page), `${percent}%`).toEqual([]);
  }
  await page.locator('#zoom-fit-btn').click();
  const place = async () => { const b = await page.locator('.room-name-label', { hasText: 'Dining' }).boundingBox(); return [Math.round(b.x), Math.round(b.y)]; };
  const before = await place(), saved = await state(page);
  // The table moved away: back to the middle of the room
  await drag(page, 18, 17, 18, 21.5);
  await expect.poll(place).not.toEqual(before);
  await expect.poll(() => roomTextOver(page)).toEqual([]);
  await undo(page);
  await expect.poll(place).toEqual(before);
  expect((await state(page)).roomNames).toEqual(saved.roomNames);
  // Panning doesn't move it in its room
  const [cx] = await at(page, 10, 10), [px] = await place();
  await page.mouse.wheel(60, 0);
  await expect.poll(async () => (await at(page, 10, 10))[0]).not.toBe(cx);
  expect(Math.abs((await place())[0] - px - ((await at(page, 10, 10))[0] - cx))).toBeLessThanOrEqual(1);
  expect(seen.errors).toEqual([]);
});

test('room names keep off doors and furniture in exported pictures and in the PDF', async ({ page }) => {
  await openEditor(page);
  await load(page, FURNISHED);
  await nameRoom(page, 12, 12, 'Dining room');
  await nameRoom(page, 30, 22, 'Guest bedroom');
  await page.locator('#export-include-dimensions').evaluate((el) => { el.checked = true; });
  const download = page.waitForEvent('download');
  await page.locator('#export-svg-btn').evaluate((el) => el.click());
  const svg = await readFile(await (await download).path(), 'utf8');
  await page.evaluate((text) => { const box = Object.assign(document.createElement('div'), { id: 'exported', innerHTML: text }); box.style.cssText = 'position:fixed;left:0;top:0;z-index:99999;background:#fff'; document.body.append(box); }, svg);
  expect(await roomTextOver(page, '#exported')).toEqual([]);
  await page.evaluate(() => document.getElementById('exported').remove());
  // On paper, the name isn't where it would be with nothing in the way
  const where = async () => { const { pages: [sheet] } = await exportPdf(page); return ['Dining room', 'Guest bedroom'].map((name) => sheet.spots.find((spot) => spot.text === name)); };
  const [dining, guest] = await where();
  await load(page, { ...await state(page), furniture: [], freeformOpenings: [] });
  const [diningAlone, guestAlone] = await where();
  for (const [a, b] of [[dining, diningAlone], [guest, guestAlone]]) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(8);
});

/** Words on a plan that's only to look at that are over doors, furniture, walls or each other, or cut off. */
const wordsOver = (page, where) => page.evaluate((sel) => {
  const svg = document.querySelector(sel), box = (el) => { const b = el.getBoundingClientRect(); return { name: el.textContent || el.getAttribute('class'), left: b.left, right: b.right, top: b.top, bottom: b.bottom }; };
  const area = box(svg), ink = (el) => { const b = box(el), trim = el.hasAttribute('transform') ? 0 : (b.bottom - b.top) * 0.15; return { ...b, top: b.top + trim, bottom: b.bottom - trim }; };
  const texts = [...svg.querySelectorAll('text')].map(ink), things = [...svg.querySelectorAll('.p-arc, .p-door, image:not([href*="rug"])')].map(box);
  const hit = (a, b) => a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
  return texts.flatMap((a, i) => [
    ...(a.left < area.left || a.right > area.right || a.top < area.top || a.bottom > area.bottom ? [`${a.name} is cut off`] : []),
    ...[...texts.slice(i + 1), ...things].filter((b) => hit(a, b)).map((b) => `${a.name} is over ${b.name}`),
  ]);
}, where);

test('a shared plan has its room names clear of doors and furniture, and the home’s whole width and depth', async ({ page }) => {
  const plan = { ...FURNISHED, roomNames: {}, labels: [{ id: 'l1', x: 640, y: 560, text: 'Dining room' }, { id: 'l2', x: 1500, y: 1120, text: 'Guest bedroom' }] };
  const seen = await visit(page, publicPlan(plan));
  const drawing = '#v-drawing svg', sizes = () => page.locator('#v-drawing svg > g > text[font-size]').evaluateAll((all) => all.filter((t) => !t.closest('.p-words')).map((t) => t.textContent));
  for (const [width, height] of [[1440, 900], [900, 700], [375, 740], [844, 390]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(300); // it's drawn again at its new size
    await shot(page, `share-${width}`);
    expect(await wordsOver(page, drawing), `${width} wide`).toEqual([]);
    expect(await sizes()).toEqual(["30'"]); // one wall says the depth
    const text = await page.locator('.p-words text').first().evaluate((t) => 14 * t.getScreenCTM().a);
    expect(text).toBeGreaterThanOrEqual(8.9);
  }
  expect(seen.errors).toEqual([]);
});

test('a shared plan gives both the width and the depth when no wall does, in its own units, and a simple room neither', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await visit(page, publicPlan({ ...CLOSETS, unit: 'm' }));
  const lengths = page.locator('#v-drawing .p-length'), text = page.locator('#v-drawing svg > g:not(.p-words) > text');
  await expect(text).toHaveText(['12.19m', '8.53m']);
  await expect(lengths).toHaveCount(6);
  // Narrow rooms give only what there's space for, and all of it again with more
  expect(await wordsOver(page, '#v-drawing svg')).toEqual([]);
  const hall = page.locator('.p-words', { hasText: '3.3 sq m' }).locator('text');
  await expect(hall).toHaveText(['3.3 sq m']);
  await shot(page, 'share-closets');
  await page.setViewportSize({ width: 3000, height: 1900 });
  await expect(hall).toHaveText(['0.91m × 3.66m', '3.3 sq m']);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(hall).toHaveText(['3.3 sq m']);
  await page.unrouteAll();
  await visit(page, publicPlan(square()));
  await expect(page.locator('.p-room')).toHaveCount(1);
  await expect(lengths).toHaveCount(0);
});

test('a shared plan is downloaded as the same PDF its owner gets, to scale, with no account', async ({ page, context }) => {
  const plan = { ...HOUSE, roomNames: {}, labels: [{ id: 'l1', x: 900, y: 1000, text: 'Lounge' }] };
  await page.setViewportSize({ width: 1440, height: 900 });
  const seen = await visit(page, publicPlan(plan), { name: 'Our house / 2026' });
  const button = page.getByRole('button', { name: 'Download PDF' });
  const get = async () => { const download = page.waitForEvent('download'); await button.click(); return readPdf(await download, 'our-house-2026.pdf'); };
  const theirs = await get();
  await expect(page.locator('#v-pdf-note')).toBeHidden();
  await expect(button).toBeEnabled();
  await expect(page.locator('body > svg')).toHaveCount(0);
  await shot(page, 'share-pdf');
  expect(seen.calls).toEqual(['/api/shared-plans/AbCdEfGhJkLm']);

  // The owner's, from the editor
  const editor = await context.newPage();
  await openEditor(editor);
  await load(editor, plan);
  const ours = await exportPdf(editor);
  expect(theirs.pages.map((p) => [p.width, p.height])).toEqual(ours.pages.map((p) => [p.width, p.height]));
  // Rooms with no name are given what the page calls them
  const said = (sheet, not) => sheet.words.filter((w) => !not.includes(w)).sort();
  const names = await page.evaluate(async (state) => { const d = await import('/src/planDrawing.js'); return d.readPlan(state).floors.flatMap((f) => [...f.names.values()]); }, publicPlan(plan));
  const skip = [...names, 'Our house / 2026', 'Untitled layout', 'Floor plan'];
  theirs.pages.forEach((sheet, i) => expect(said(sheet, skip), `page ${i + 1}`).toEqual(said(ours.pages[i], skip)));
  expect(theirs.pages[0].words).toEqual(expect.arrayContaining(['Lounge', 'Our house / 2026', "30'"]));
  // The walls are as long on paper
  const walls = (pdf) => [...pdf.text.matchAll(/ ([\d.]+) w[^\n]*\n([\d.]+) ([\d.]+) m\n([\d.]+) ([\d.]+) l\nS/g)].filter((m) => +m[1] > 2).map((m) => Math.round(Math.hypot(m[4] - m[2], m[5] - m[3]))).sort((a, b) => b - a);
  expect(walls(theirs).length).toBeGreaterThan(5);
  expect(walls(theirs)).toEqual(walls(ours));
  expect(seen.errors).toEqual([]);
});

test('a shared plan’s PDF is on A4 in meters, goes on without a furniture drawing, and says when it can’t be made', async ({ page }) => {
  await page.route('**/furniture/sofa.svg', (r) => r.fulfill({ status: 404, body: '' }));
  const seen = await visit(page, publicPlan({ ...HOME, unit: 'm' }), { name: '***' });
  const button = page.getByRole('button', { name: 'Download PDF' });
  const download = page.waitForEvent('download');
  await button.click();
  const { pages: [sheet] } = await readPdf(await download, 'floor-plan.pdf');
  expect([sheet.width, sheet.height].map(Math.round).sort((a, b) => a - b)).toEqual([595, 842]);
  expect(sheet.words).toContain('9.14m');
  await page.evaluate(() => { URL.createObjectURL = () => { throw new Error('no'); }; });
  await button.click();
  await expect(page.locator('#v-pdf-note')).toHaveText('The PDF couldn’t be made. Please try again.');
  await expect(button).toBeEnabled();
  expect(seen.errors).toEqual([]);
  await page.unrouteAll();
  await visit(page, publicPlan({ corners: [], walls: [] }));
  await expect(page.locator('#v-3d-message')).toContainText('no rooms');
  await expect(button).toBeHidden(); // nothing to print
});

test('stairs on a shared plan have their steps, an arrow, and UP or DN the right way up, on the page and on paper', async ({ page }) => {
  const stairs = (id, x, y, more) => ({ id, typeId: 'stairs', name: 'Stairs', x, y, width: 300, height: 150, rotation: 0, ...more });
  const flights = [stairs('a', 560, 560), stairs('b', 560, 900, { rotation: 180, direction: 'down' }), stairs('c', 1500, 700, { rotation: 90 }), stairs('d', 1080, 560, { width: 150, height: 500, direction: 'down' })];
  const seen = await visit(page, publicPlan({ ...HOME, furniture: flights }));
  await page.setViewportSize({ width: 1440, height: 900 });
  const said = page.locator('.p-way');
  await expect(said).toHaveText(['UP', 'DN', 'UP', 'DN']);
  await expect(page.locator('.p-arrow')).toHaveCount(4);
  // Level, whichever way they're turned, and inside the stairs
  for (let i = 0; i < 4; i++) {
    const [turn, text, box] = await said.nth(i).evaluate((t) => { const m = t.getScreenCTM(), r = (el) => { const b = el.getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom]; }; return [Math.atan2(m.b, m.a), r(t), r(t.parentNode.querySelector('rect'))]; });
    expect(Math.abs(turn)).toBeLessThan(0.001);
    expect(text[0] > box[0] - 2 && text[1] > box[1] - 2 && text[2] < box[2] + 2 && text[3] < box[3] + 2, `flight ${i + 1}: ${text} in ${box}`).toBe(true);
  }
  // The arrows go right, left, down and up the page
  const ways = await page.locator('.p-arrow').evaluateAll((all) => all.map((p) => { const m = p.getScreenCTM(), a = p.getPointAtLength(0), b = p.getPointAtLength(60), dx = b.x - a.x, dy = b.y - a.y, x = m.a * dx + m.c * dy, y = m.b * dx + m.d * dy; return Math.abs(x) > Math.abs(y) ? (x > 0 ? 'right' : 'left') : (y > 0 ? 'down' : 'up'); }));
  expect(ways).toEqual(['right', 'left', 'down', 'up']);
  expect(await wordsOver(page, '#v-drawing svg')).toEqual([]);
  await shot(page, 'share-stairs');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download PDF' }).click();
  const { pages: [sheet] } = await readPdf(await download, 'our-house.pdf');
  expect(sheet.words.filter((w) => w === 'UP' || w === 'DN').sort()).toEqual(['DN', 'DN', 'UP', 'UP']);
  expect(seen.errors).toEqual([]);
});

test('stairs in the editor go up or down, with a label that stays level and clear, and 3D shows the difference', async ({ page }) => {
  const seen = await openEditor(page);
  const stairs = (id, x, y, more) => ({ id, typeId: 'stairs', name: 'Stairs', x, y, width: 300, height: 150, rotation: 0, ...more });
  await load(page, { ...HOME, furniture: [stairs('a', 600, 600), stairs('b', 600, 950, { rotation: 180, direction: 'down' }), { id: 's', typeId: 'sofa', name: 'Sofa', x: 1500, y: 1000, width: 350, height: 150, rotation: 0 }] });
  const word = (id) => page.locator(`[data-furniture-id="${id}"] text`), goes = page.getByLabel('Goes:'), one = async (id) => (await state(page)).furniture.find((f) => f.id === id);
  /** How far the word is from level, and whether the patch behind it covers it. */
  const look = (id) => word(id).evaluate((t) => {
    const m = t.getScreenCTM(), a = t.getBoundingClientRect(), b = t.previousElementSibling.getBoundingClientRect();
    return { turn: Math.abs(Math.atan2(m.b, m.a)) < 0.001, covered: b.left <= a.left + 1 && b.right >= a.right - 1 };
  });
  await expect(word('a')).toHaveText('UP');
  await expect(word('b')).toHaveText('DN');
  for (const id of ['a', 'b']) expect(await look(id), id).toEqual({ turn: true, covered: true });

  await click(page, 33.5, 21.5); // the sofa
  await expect(page.locator('#prop-rotation')).toBeVisible();
  await expect(goes).toBeHidden();
  await click(page, 15, 13.5);
  await expect(goes).toHaveValue('up');
  await goes.selectOption('Down');
  await expect(word('a')).toHaveText('DN');
  expect((await one('a')).direction).toBe('down');
  await expect(goes).toHaveValue('down'); // still selected
  await undo(page);
  await expect(word('a')).toHaveText('UP');
  expect((await one('a')).direction ?? 'up').toBe('up');

  // Turned, the word stays level
  await click(page, 15, 13.5);
  await goes.selectOption('Down');
  await page.locator('#rotate-right-btn').click();
  expect((await one('a')).rotation).toBe(90);
  expect(await look('a')).toEqual({ turn: true, covered: true });
  await expect(word('a')).toHaveText('DN');
  await shot(page, 'editor-stairs');
  const { pages: [sheet] } = await exportPdf(page);
  expect(sheet.words.filter((w) => w === 'UP' || w === 'DN')).toEqual(['DN', 'DN']);

  // In 3D stairs going up rise from this floor and open the one above; those going down have a railing and go below it
  const built = await page.evaluate(async () => {
    const { buildFloor, stairwells, roomBrief } = await import('/src/room3d/scene.js'), { Box3 } = await import('/node_modules/.vite/deps/three.js');
    const points = [[0, 0], [20, 0], [20, 20], [0, 20]].map(([x, y]) => ({ x, y })), room = { id: 'r', key: 'r', name: 'Hall', points };
    return ['up', 'down'].map((direction) => {
      const plan = { rooms: [room], walls: [], unit: 'ft', ceiling: 9, furniture: [{ typeId: 'stairs', cx: 10, cy: 10, w: 10, h: 3, rotation: 0, ...(direction === 'down' && { direction }) }] };
      const { root, dispose } = buildFloor(plan, { open: true });
      let top = 0, below = false;
      root.traverse((o) => { if (o.userData.piece) { const box = new Box3().setFromObject(o); top = Math.max(top, box.max.y); below ||= box.min.y < -8; } });
      dispose();
      return { top: Math.round(top), below, wells: stairwells(plan).length, said: /going down/.test(roomBrief(plan, room, { label: 'From the door' })) };
    });
  });
  expect(built).toEqual([{ top: 9, below: false, wells: 1, said: false }, { top: 3, below: true, wells: 0, said: true }]);
  expect(seen.errors ?? []).toEqual([]);
});

test('the outline and the turning dot follow a turned piece, one of each, and go round everything in a group', async ({ page }) => {
  await openEditor(page);
  const piece = (id, typeId, x, y, width, height, rotation = 0) => ({ id, typeId, name: typeId, x, y, width, height, rotation });
  await load(page, { ...HOME, furniture: [piece('st', 'stairs', 650, 750, 300, 150), piece('so', 'sofa', 1500, 850, 350, 150, 90)] });
  const one = async (id) => (await state(page)).furniture.find((f) => f.id === id);
  const dots = page.locator('.rotation-handle circle, .selection-rotation-handle circle'), outlines = page.locator('.piece-outline, .scale-bbox');
  /** What's drawn, in plan units: the outline's box, and the dot's middle. */
  const drawn = async () => {
    await expect(dots).toHaveCount(1);
    await expect(outlines).toHaveCount(1);
    return page.evaluate(() => {
      const plan = document.getElementById('floor-plan-group').getScreenCTM().inverse(), all = (q, points) => { const el = document.querySelector(q), m = plan.multiply(el.getScreenCTM()); return points(el.getBBox()).map(([x, y]) => new DOMPoint(x, y).matrixTransform(m)); };
      const corners = all('.piece-outline, .scale-bbox', (b) => [[b.x, b.y], [b.x + b.width, b.y], [b.x + b.width, b.y + b.height], [b.x, b.y + b.height]]), [dot] = all('.rotation-handle circle, .selection-rotation-handle circle', (b) => [[b.x + b.width / 2, b.y + b.height / 2]]);
      const xs = corners.map((c) => c.x), ys = corners.map((c) => c.y);
      return { box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map(Math.round), dot: [dot.x, dot.y].map(Math.round) };
    });
  };
  // Lying down, and then stood up by the button, by typing and by undo: the middle stays at 800, 825
  await click(page, 16, 16.5);
  const flat = { box: [644, 744, 956, 906], dot: [800, 725] }, stood = { box: [719, 669, 881, 981], dot: [900, 825] };
  expect(await drawn()).toEqual(flat);
  await page.locator('#rotate-right-btn').click();
  expect(await drawn()).toEqual(stood);
  await page.locator('#prop-stairs-way').selectOption('Down');
  expect(await drawn(), 'after a change in the panel').toEqual(stood);
  await shot(page, 'outline-stairs');
  await page.locator('#prop-rotation').fill('0');
  await page.locator('#prop-rotation').press('Enter');
  expect(await drawn(), 'typed').toEqual(flat);

  // Stairs turned by their dot keep it all the way round, and it can be used again
  for (const [to, turn] of [[[21, 16.5], 90], [[16, 21.5], 180]]) {
    const dot = await dots.boundingBox(), end = await at(page, ...to);
    await page.mouse.move(dot.x + dot.width / 2, dot.y + dot.height / 2);
    await page.mouse.down();
    await page.mouse.move(...end, { steps: 8 });
    await expect(dots).toHaveCount(1);
    await page.mouse.up();
    expect((await one('st')).rotation, `to ${turn}`).toBeCloseTo(turn, 0);
    expect((await drawn()).box).toEqual(turn === 90 ? stood.box : flat.box);
  }
  // A selected piece is still dragged by its middle
  await drag(page, 16, 16.5, 17, 16.5);
  expect((await one('st')).x).toBeGreaterThan(680);
  expect((await drawn()).box[0]).toBe(Math.round((await one('st')).x) - 6);

  // Two pieces have one outline round all of both, however they're turned
  await click(page, 33.5, 18.5);
  await expect(outlines).toHaveCount(1);
  const start = await at(page, 17, 16.5);
  await page.keyboard.down('Shift');
  await page.mouse.click(...start);
  await page.keyboard.up('Shift');
  const { box } = await drawn(), st = await one('st');
  expect(box).toEqual([Math.round(st.x) - 6, 744, 1756, 1106]);
  await shot(page, 'outline-group');
});

test('dragging a box picks turned furniture where it is, and shift-clicking picks no words', async ({ page }) => {
  await openEditor(page);
  const piece = (id, typeId, x, y, width, height, rotation = 0) => ({ id, typeId, name: typeId, x, y, width, height, rotation });
  // The sofa stands on end, from 15.5 to 18.5 ft across and 13 to 20 ft down
  await load(page, { ...HOME, furniture: [piece('so', 'sofa', 675, 750, 350, 150, 90), piece('st', 'stairs', 1500, 950, 300, 150)] });
  const picked = () => page.evaluate(() => [...document.querySelectorAll('.furniture-element.selected')].map((el) => el.dataset.furnitureId));
  await drag(page, 13.8, 15.8, 15.2, 17.2); // where its end would be, lying down
  expect(await picked()).toEqual([]);
  await drag(page, 16.2, 12.4, 17.8, 13.8);
  expect(await picked()).toEqual(['so']);
  await expect(page.locator('#property-item-name')).toHaveText('sofa');
  await drag(page, 14, 12, 37, 23); // both, and the wall between
  expect((await picked()).sort()).toEqual(['so', 'st']);

  // The browser would pick the words from the last click to this one: a wall's length, and the stairs' own
  await load(page, { ...HOME, furniture: [{ ...piece('st', 'stairs', 700, 750, 300, 150, 180), direction: 'down' }, piece('so', 'sofa', 1500, 850, 350, 150, 90)] });
  await click(page, 33.5, 18.5);
  await page.keyboard.down('Shift');
  await page.mouse.click(...await at(page, 17, 16.5));
  await page.keyboard.up('Shift');
  expect((await picked()).sort()).toEqual(['so', 'st']);
  expect(await page.evaluate(() => [getSelection().type === 'Range', String(getSelection())])).toEqual([false, '']);
  await shot(page, 'pick-words');
});

test('stairs drawn over the flight from the floor below go down it, and elsewhere they go up', async ({ page }) => {
  await openEditor(page);
  await load(page, HOUSE); // its stairs are 21 to 27 ft across and 20.2 to 23.2 ft down, going right
  const flights = async (name) => { const s = await state(page), of = name ? s.floors.find((f) => f.name === name)?.plan || s : s; return of.furniture.filter((f) => f.typeId === 'stairs').map(({ x, y, width, height, rotation, direction }) => ({ x, y, width, height, rotation, direction })); };
  await goTo(page, '2nd floor');
  await tool(page, 'stairs');
  await drag(page, 21, 20, 27, 23);
  expect(await flights('2nd floor')).toEqual([{ x: 1050, y: 1010, width: 300, height: 150, rotation: 180, direction: 'down' }]);
  await expect(page.locator('.furniture-element text')).toHaveText('DN');
  await expect(page.locator('#prop-stairs-way')).toHaveValue('down');
  await expect(page.locator('.toast', { hasText: 'These go down to 1st floor, matching the stairs there.' })).toBeVisible();
  await shot(page, 'stairs-matched');

  // Its top is there now, so another in the same place carries on up
  await tool(page, 'stairs');
  await drag(page, 21, 20, 27, 23);
  expect((await flights('2nd floor')).map((f) => f.direction)).toEqual(['down', 'up']);
  await undo(page);
  expect((await flights('2nd floor')).map((f) => f.direction)).toEqual(['down']);
  await undo(page); // drawing and matching are one step
  expect(await flights('2nd floor')).toEqual([]);

  // Somewhere else, or on the lowest floor, nothing's different
  await tool(page, 'stairs');
  await drag(page, 30, 17, 36, 20);
  expect((await flights('2nd floor')).map((f) => [f.direction, f.rotation])).toEqual([['up', 0]]);
  await goTo(page, '1st floor');
  await tool(page, 'stairs');
  await drag(page, 30, 17, 36, 20);
  expect((await flights('1st floor')).at(-1).direction).toBe('up');
});

test('the plan check follows stairs from floor to floor, until they meet', async ({ page }) => {
  await openEditor(page);
  // Clear of the doors and of the bed upstairs, and with no top yet
  await load(page, { ...HOUSE, furniture: HOUSE.furniture.map((f) => (f.typeId === 'stairs' ? { ...f, x: 900, y: 750 } : f)).filter((f) => ['stairs', 'queen-bed'].includes(f.typeId)) });
  await checkBtn(page).click();
  await expect(problems(page)).toHaveCount(1);
  expect(await problemTitles(page)).toEqual(['The stairs up have no top on 2nd floor']);
  await expect(page.locator('.plan-check-floor')).toHaveText('1st floor');
  await problems(page).click();
  await expect(page.locator('.furniture-element.selected text')).toHaveText('UP');
  await page.waitForTimeout(300);
  await shot(page, 'check-stairs');

  await page.getByRole('button', { name: 'Close the plan check' }).click();
  await goTo(page, '2nd floor');
  await tool(page, 'stairs');
  await drag(page, 18, 15, 24, 18); // as it says to
  await checkBtn(page).click();
  await expect(page.locator('.plan-check-said')).toHaveText('No problems found.');
  // Moved off, and turned round
  for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowRight');
  await expect(problems(page)).toHaveCount(1);
  expect(await problemTitles(page)).toEqual(['The stairs down don’t line up with 1st floor']);
  await expect(problems(page)).toContainText("about 4'");
  for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowLeft');
  await expect(page.locator('.plan-check-said')).toHaveText('No problems found.');
  await page.locator('#prop-rotation').fill('0');
  await page.locator('#prop-rotation').press('Enter');
  await expect(problems(page)).toHaveCount(1);
  expect(await problemTitles(page)).toEqual(['The stairs down point the wrong way']);
});

test('upstairs, furnishing and new pieces keep off the opening for the stairs', async ({ page }) => {
  await openEditor(page, { subscribed: true });
  // The stairs come up in the middle of the bigger room, where a sofa or a table would go
  const stairs = { id: 'st', typeId: 'stairs', name: 'Stairs', x: 800, y: 775, width: 300, height: 150, rotation: 0 }, [first, second] = HOUSE.floors;
  await load(page, { ...HOME, furniture: [stairs], floors: [first, { ...second, plan: { ...HOME, furniture: [] } }] });
  await goTo(page, '2nd floor');
  const box = furnitureBox({ ...stairs, x: stairs.x + 2, y: stairs.y + 2, width: stairs.width - 4, height: stairs.height - 4 });
  const look = async () => {
    const s = await state(page), pieces = (s.floors.find((f) => f.name === '2nd floor').plan || s).furniture;
    return { pieces, over: pieces.filter((f) => f.typeId !== 'chandelier' && pieceInBox(f, box, 50)).map((f) => f.name) };
  };
  await furnishAllBtn(page).click();
  let now = await look();
  expect(now.pieces.length).toBeGreaterThan(4);
  expect(now.over).toEqual([]);
  await shot(page, 'furnish-stairs');
  await undo(page);

  await click(page, 13, 21); // the bigger room
  await page.locator('.category-btn[data-category="dining"]').click();
  await page.locator('.furniture-item[data-furniture-type="dining-table"]').click();
  now = await look();
  expect(now.pieces).toHaveLength(1);
  expect(now.over).toEqual([]);
});

test('a furniture search looks in every room, and picking a room ends it', async ({ page }) => {
  await openEditor(page);
  const search = page.locator('#furniture-search'), btn = (name) => page.locator(`.category-btn[data-category="${name}"]`), color = (name) => btn(name).evaluate((b) => getComputedStyle(b).backgroundColor);
  const types = () => page.locator('.furniture-item').evaluateAll((els) => els.map((e) => e.dataset.furnitureType));
  await expect.poll(types).toContain('sofa');
  const living = await types(), [picked, not] = [await color('living'), await color('dining')];
  expect(picked).not.toBe(not);
  // Living is picked, and tables are in four rooms
  await search.fill('table');
  await expect.poll(types).toEqual(expect.arrayContaining(['coffee-table', 'dining-table', 'pool-table', 'conference-table']));
  await expect.poll(() => color('living')).toBe(not);
  await page.mouse.move(700, 450);
  await shot(page, 'search-all');
  // Cleared, it's as it was
  await search.fill('');
  await expect.poll(types).toEqual(living);
  await expect.poll(() => color('living')).toBe(picked);
  // Spaces aren't a search
  await search.fill('  ');
  await expect.poll(types).toEqual(living);

  await search.fill('sofa');
  await btn('dining').click();
  await expect(search).toHaveValue('');
  const dining = await types();
  expect(dining).toContain('dining-table');
  expect(dining).not.toContain('sofa');
  await expect(page.locator('.category-btn.active')).toHaveCount(1);
  // The room that was picked already stays picked
  await search.fill('sofa');
  await btn('dining').click();
  await expect.poll(types).toEqual(dining);
  await btn('living').click(); // and with no search they add up, as ever
  await expect.poll(async () => (await types()).filter((t) => ['sofa', 'dining-table'].includes(t)).length).toBe(2);
});

test('furniture is found by its other names', async ({ page }) => {
  await openEditor(page);
  const types = () => page.locator('.furniture-item').evaluateAll((els) => els.map((e) => e.dataset.furnitureType));
  await page.locator('#furniture-search').fill('couch');
  await expect.poll(types).toEqual(['sofa', 'loveseat', 'sectional', 'set-seating', 'set-tv']);
  await shot(page, 'search-couch');
  await page.locator('.furniture-item[data-furniture-type="sofa"]').click();
  expect((await state(page)).furniture.map((f) => f.name)).toEqual(['Sofa']); // by its own name on the plan
  await page.locator('#furniture-search').fill('Fridge');
  await expect.poll(types).toEqual(['fridge', 'set-kitchen']);
});

test('curved walls have their length around the curve, on the plan, in its panel, exports and the PDF', async ({ page }) => {
  const seen = await openEditor(page);
  const said = () => page.locator('.dimension-text:not(.dimension-text--overall)').evaluateAll((els) => els.map((e) => e.textContent).sort());
  await load(page, square([{}, { control: { x: 1200, y: 750 } }, {}, { control: { x: 700, y: 750 } }]));
  await page.locator('#zoom-fit-btn').click();
  await expect.poll(said).toEqual(["10'", "10'", "11'", "11'"]);
  await shot(page, 'curve-lengths');
  // None of them is on a wall
  const over = await page.evaluate(() => [...document.querySelectorAll('.dimension-text')].filter((text) => {
    const box = text.getBoundingClientRect();
    return [...document.querySelectorAll('#layout-svg path')].filter((p) => / Q /.test(p.getAttribute('d'))).some((path) => {
      const m = path.getScreenCTM(), long = path.getTotalLength();
      for (let i = 0; i <= 100; i++) { const { x, y } = path.getPointAtLength(long * i / 100).matrixTransform(m); if (x > box.left && x < box.right && y > box.top && y < box.bottom) return true; }
      return false;
    });
  }).map((t) => t.textContent));
  expect(over).toEqual([]);
  // The panel says it too, to read; a straight wall's is still for typing in
  const field = page.locator('#prop-length');
  await page.mouse.click(...await at(page, 22, 15));
  await expect(page.locator('#property-item-name')).toHaveText('Curved wall');
  await expect(field).toHaveValue(`10' 11.8"`);
  await expect(field).toHaveJSProperty('readOnly', true);
  await page.mouse.click(...await at(page, 13, 10));
  await expect(field).toHaveValue("10'");
  await expect(field).toHaveJSProperty('readOnly', false);
  const { pages: [sheet] } = await exportPdf(page, 'letter');
  expect(sheet.words.filter((w) => /^11'/.test(w))).toHaveLength(2);
  await page.locator('#export-include-dimensions').evaluate((el) => { el.checked = true; });
  const download = page.waitForEvent('download');
  await page.locator('#export-svg-btn').evaluate((el) => el.click());
  expect((await readFile(await (await download).path(), 'utf8')).match(/>11'</g)).toHaveLength(2);
  await page.locator('#unit-select').selectOption('m');
  await expect.poll(async () => (await said()).filter((t) => /^3\.[34]/.test(t)).length).toBe(2);
  expect(seen.errors).toEqual([]);
});

/** A 10 ft room with a bay on its right, bowing out 3 ft. */
const BAY = () => square([{}, { control: { x: 1300, y: 750 } }]);

test('doors and windows stop at the ones beside them, dragged, typed or drawn', async ({ page }) => {
  await openEditor(page);
  await load(page, {
    corners: [[0, 0], [1000, 0], [1000, 600], [0, 600]].map(([x, y], i) => ({ id: `c${i}`, x, y })),
    walls: [[{ id: 'd', type: 'door', position: 0.2, width: 150 }, { id: 'w', type: 'window', position: 0.7, width: 200 }], [], [], []].map((openings, i) => ({ id: `r${i}`, startId: `c${i}`, endId: `c${(i + 1) % 4}`, openings })),
    labels: [], furniture: [],
  });
  await page.locator('#zoom-fit-btn').click();
  const on = async () => (await state(page)).walls[0].openings.map((o) => [o.position * 1000 - o.width / 2, o.position * 1000 + o.width / 2].map(Math.round));
  // Dragged over the window and beyond, the door stops at it, in one step to undo
  await drag(page, 4, 0, 17, 0);
  expect(await on()).toEqual([[450, 600], [600, 800]]);
  await shot(page, 'openings-stop');
  await undo(page);
  expect(await on()).toEqual([[125, 275], [600, 800]]);
  // Typed wider than there's room for
  await page.mouse.click(...await at(page, 4, 0));
  await page.locator('#prop-width').fill('30');
  await page.locator('#prop-width').press('Enter');
  expect(await on()).toEqual([[0, 600], [600, 800]]);
  await expect(page.locator('.toast')).toContainText('as wide as fits here');
  await expect(page.locator('#prop-width')).toHaveValue('12');
  await undo(page);
  // Two moved together stop together
  await page.mouse.click(...await at(page, 4, 0));
  await page.keyboard.down('Shift');
  await page.mouse.click(...await at(page, 14, 0));
  await page.keyboard.up('Shift');
  await drag(page, 4, 0, 19, 0);
  const [door, win] = await on();
  expect(win).toEqual([800, 1000]);
  expect(door[1]).toBeLessThanOrEqual(800);
  await undo(page);
  // A new one drawn from between them ends at the window
  await tool(page, 'window');
  await drag(page, 8, 0, 18, 0);
  const all = await on();
  expect(all).toHaveLength(3);
  expect(all[2][1]).toBe(600);
  expect(all[2][0]).toBeGreaterThan(380);
});

test('a wall made shorter keeps its doors and windows apart, and stops when they fill it', async ({ page }) => {
  await openEditor(page);
  await load(page, {
    corners: [[0, 0], [1000, 0], [1000, 600], [0, 600]].map(([x, y], i) => ({ id: `c${i}`, x, y })),
    walls: [[{ id: 'd', type: 'door', position: 0.2, width: 150 }, { id: 'w', type: 'window', position: 0.6, width: 200 }], [], [], []].map((openings, i) => ({ id: `r${i}`, startId: `c${i}`, endId: `c${(i + 1) % 4}`, openings })),
    labels: [], furniture: [],
  });
  await page.locator('#zoom-fit-btn').click();
  const before = await state(page);
  const right = async () => (await state(page)).corners.find((c) => c.id === 'c1');
  const on = async () => { const s = await state(page), [w] = s.walls, at = (id) => s.corners.find((c) => c.id === id), [a, b] = [at('c0'), at('c1')], long = Math.hypot(b.x - a.x, b.y - a.y); return [long, ...w.openings.map((o) => [o.position * long - o.width / 2, o.position * long + o.width / 2])]; };
  const apart = ([long, door, win]) => { expect(door[0]).toBeGreaterThan(-1); expect(win[0]).toBeGreaterThan(door[1] - 1); expect(win[1]).toBeLessThan(long + 1); };
  // The wall at the right is dragged in: first they keep the 225 between them
  await drag(page, 20, 6, 14, 6);
  let now = await on();
  expect(now[0]).toBeCloseTo(700, 0);
  expect(now[2][0] - now[1][1]).toBeCloseTo(225, 0);
  await undo(page);
  expect((await state(page)).walls).toEqual(before.walls);
  // Then it stops where they fill it, and says so
  await drag(page, 20, 6, 3, 6);
  now = await on();
  expect(now[0]).toBeCloseTo(350, 0);
  apart(now);
  await expect(page.locator('.toast')).toContainText('can’t get any shorter');
  await shot(page, 'wall-stopped');
  await undo(page);
  // Past there and back again in one go, it's under the pointer
  const [x, y] = await at(page, 20, 6), [ft] = [(await at(page, 21, 6))[0] - x];
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (const by of [-6, -12, -17, -17.5, -12, -8, -5]) await page.mouse.move(x + by * ft, y, { steps: 3 });
  await page.mouse.up();
  now = await on();
  expect(now[0]).toBeCloseTo(750, 0);
  expect(now[2][0] - now[1][1]).toBeCloseTo(225, 0);
  await undo(page);
  // Its corner stops too
  await page.mouse.click(...await at(page, 10, 6));
  await drag(page, 20, 0, 2, 0.5);
  now = await on();
  apart(now);
  expect(now[0]).toBeGreaterThan(348);
  expect((await right()).x).toBeLessThan(400);
  await undo(page);
  expect((await state(page)).walls).toEqual(before.walls);
  // As does everything made smaller together
  await page.keyboard.press('ControlOrMeta+a');
  const corner = await page.locator('.scale-handle').last().boundingBox(), handles = await page.locator('.scale-handle').evaluateAll((all) => all.map((h) => { const b = h.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; }));
  expect(corner).toBeTruthy();
  const [hx, hy] = handles.reduce((p, q) => (q[0] + q[1] > p[0] + p[1] ? q : p)), [tx, ty] = await at(page, 1, 1);
  await page.mouse.move(hx, hy);
  await page.mouse.down();
  await page.mouse.move((hx + tx) / 2, (hy + ty) / 2, { steps: 5 });
  await page.mouse.move(tx, ty, { steps: 5 });
  await page.mouse.up();
  now = await on();
  expect(now[0]).toBeCloseTo(350, 0);
  apart(now);
  await undo(page);
  // And a typed length pushes them together, from the end that moves
  await page.keyboard.press('Escape');
  await page.mouse.click(...await at(page, 7.5, 0));
  await page.locator('#prop-length').fill('8');
  await page.locator('#prop-length').press('Enter');
  now = await on();
  expect(now).toEqual([400, [50, 200], [200, 400]]);
});

test('doors and windows go on a curved wall, by clicking, dragging and typing, and are kept', async ({ page }) => {
  const seen = await openEditor(page);
  await load(page, BAY());
  await page.locator('#zoom-fit-btn').click();
  const held = async () => (await state(page)).walls.find((w) => w.id === 'w1').openings;
  await tool(page, 'window');
  await page.mouse.click(...await at(page, 23, 15));
  await tool(page, 'door');
  await page.mouse.click(...await at(page, 21.9, 18));
  const [win, door] = await held();
  expect([win.type, door.type]).toEqual(['window', 'door']);
  expect(win.position).toBeCloseTo(0.5, 2);
  expect(win.width).toBe(200);
  expect(door.width).toBe(150);
  await tool(page, 'select');
  // Each is on the curve, turned the way it goes there, and the wall is flat behind it
  const drawn = (sort) => page.locator(`.${sort}-element`).evaluate((g) => g.getAttribute('transform').match(/-?[\d.]+/g).map(Number));
  const [x, y, turn] = await drawn('window');
  expect(x / 50).toBeGreaterThan(22.4); expect(x / 50).toBeLessThan(23.05);
  expect(y).toBeCloseTo(750, 0);
  expect(turn).toBeCloseTo(90, 0);
  expect((await drawn('door'))[2]).toBeGreaterThan(105);
  await shot(page, 'curve-openings');
  // Dragged, it slides around the curve
  await drag(page, 22.9, 15, 21.8, 12);
  expect((await held())[0].position).toBeLessThan(0.35);
  expect((await drawn('window'))[2]).toBeLessThan(75);
  await undo(page);
  expect((await held())[0].position).toBeCloseTo(0.5, 2);
  // Typed, as wide as it says
  await page.mouse.click(...await at(page, 22.9, 15));
  await page.locator('#prop-width').fill('5');
  await page.locator('#prop-width').press('Enter');
  expect((await held())[0].width).toBe(250);
  // A click where there isn't room is told so; a drag sets the width
  await undo(page); await undo(page); await undo(page);
  expect(await held()).toHaveLength(0);
  await tool(page, 'window');
  await drag(page, 21.8, 12, 22.9, 15);
  const [wide] = await held();
  expect(wide.width / 50).toBeCloseTo(Math.hypot(1.1, 3), 0);
  // Saved and opened again
  const kept = await state(page);
  await load(page, kept);
  expect(await held()).toEqual([wide]);
  await expect(page.locator('.window-element')).toHaveCount(1);
  expect(seen.errors).toEqual([]);
});

test('a curved wall’s doors and windows are in 3D, the plan check, the PDF and on the shared page', async ({ page }) => {
  const seen = await openEditor(page);
  await load(page, BAY());
  await page.locator('#zoom-fit-btn').click();
  await expect(checkBtn(page)).toBeVisible();
  await page.locator('#plan-3d-btn').click();
  await expect(live(page)).toBeVisible();
  let before = '';
  await expect.poll(async () => { const last = before; before = await livePicture(page); return before === last; }).toBe(true);
  const plan = BAY();
  plan.walls[1].openings = [{ id: 'w', type: 'window', position: 0.5, width: 200 }, { id: 'd', type: 'door', position: 0.8, width: 150 }];
  await load(page, plan);
  await expect.poll(async () => (await livePicture(page)) !== before).toBe(true);
  await shot(page, 'curve-openings-3d');
  await page.locator('#plan-3d-btn').click();
  // The room can be got into
  await checkBtn(page).click();
  await expect(page.locator('.plan-check')).toBeVisible();
  await expect.poll(async () => (await problemTitles(page)).filter((t) => /no door/.test(t)).length).toBe(0);
  const { pages } = await exportPdf(page, 'letter');
  const words = pages.flatMap((p) => p.words);
  expect(words).toEqual(expect.arrayContaining(['W1', 'D1', "4'", "3'"]));
  await visit(page, publicPlan(plan));
  await expect(page.locator('.p-window')).toHaveCount(1);
  await expect(page.locator('.p-door').first()).toBeVisible();
  await shot(page, 'curve-openings-shared');
  expect(seen.errors).toEqual([]);
});

test('rounding a corner keeps the doors, windows and thickness of its walls', async ({ page }) => {
  const seen = await openEditor(page);
  const plan = square([{ thickness: 30, openings: [{ id: 'd', type: 'door', position: 0.25, width: 150 }, { id: 'n', type: 'window', position: 0.8, width: 100 }] }, { thickness: 30, openings: [{ id: 'g', type: 'window', position: 0.75, width: 150 }] }]);
  await load(page, plan);
  await page.locator('#zoom-fit-btn').click();
  const round = async () => { await tool(page, 'curve'); await page.mouse.click(...await at(page, 16.5, 10)); await page.mouse.click(...await at(page, 20, 13.5)); await tool(page, 'select'); };
  await round();
  const walls = async () => (await state(page)).walls;
  await expect.poll(async () => (await walls()).length).toBe(5);
  const [top, side, , , curve] = await walls();
  expect([top, side, curve].map((w) => [w.thickness, w.openings.map((o) => o.id)])).toEqual([[30, ['d']], [30, ['g']], [30, ['n']]]);
  expect(curve.control).toEqual({ x: 1000, y: 500 });
  await expect(page.locator('.door-element, .window-element')).toHaveCount(3);
  await expect(page.locator('.toast')).toHaveCount(0);
  await shot(page, 'rounded');
  await undo(page);
  expect((await walls()).map((w) => w.openings.length)).toEqual([2, 1, 0, 0]);
  // One with nowhere to go is told of, and undo has it back
  await load(page, square([{ openings: [{ id: 'd', type: 'garage', position: 0.5, width: 490 }] }]));
  await round();
  await expect(page.locator('.toast')).toContainText('The corner is rounded, but');
  await expect(page.locator('.toast')).toContainText('garage door');
  await undo(page);
  expect((await walls())[0].openings).toHaveLength(1);
  expect(seen.errors).toEqual([]);
});

test('a curved wall’s bend is changed by its handle or by typing its depth', async ({ page }) => {
  const seen = await openEditor(page);
  const plan = square([{}, { control: { x: 1300, y: 750 }, openings: [{ id: 'w', type: 'window', position: 0.5, width: 150 }] }]);
  await load(page, plan);
  await page.locator('#zoom-fit-btn').click();
  const bend = async () => (await state(page)).walls[1].control, depth = page.locator('#prop-depth'), handle = page.locator('.bend-handle'), name = page.locator('#property-item-name');
  await page.mouse.click(...await at(page, 21.9, 12));
  await expect(name).toHaveText('Curved wall');
  await expect(depth).toHaveValue("3'");
  await expect(handle).toHaveCount(1);
  await shot(page, 'bend-handle');
  // Dragged shallower, onto the grid, and even though the pointer wanders
  await drag(page, 23, 15, 21.55, 15.1);
  expect(await bend()).toEqual({ x: 1150, y: 750 });
  await expect(depth).toHaveValue("1' 6\"");
  await undo(page);
  expect(await bend()).toEqual({ x: 1300, y: 750 });
  // Inward, through straight, in one step
  await page.mouse.click(...await at(page, 21.9, 12));
  await drag(page, 23, 15, 19, 15);
  expect(await bend()).toEqual({ x: 900, y: 750 });
  await undo(page);
  // Typed, keeping its side; and what can't be says so
  await page.mouse.click(...await at(page, 21.9, 12));
  const type = async (text) => { await depth.fill(text); await depth.press('Enter'); };
  await type("2'");
  expect(await bend()).toEqual({ x: 1200, y: 750 });
  await expect(page.locator('#prop-length')).toHaveValue(/^1[01]' /);
  await type('deep');
  await expect(page.locator('.toast')).toContainText('Type a depth like');
  await expect(depth).toHaveValue("2'");
  await type('11');
  await expect(page.locator('.toast').last()).toContainText("as far as its ends are apart: 10'");
  expect(await bend()).toEqual({ x: 1200, y: 750 });
  await type('0');
  expect(await bend()).toBeNull();
  await expect(name).toHaveText('Wall');
  await expect(depth).toHaveValue("0'");
  await expect(page.locator('.window-element')).toHaveCount(1);
  await undo(page);
  expect(await bend()).toEqual({ x: 1200, y: 750 });
  // Not in what's exported
  await page.locator('#unit-select').selectOption('m');
  await page.mouse.click(...await at(page, 21.4, 12));
  await expect(depth).toHaveValue('0.61m');
  const download = page.waitForEvent('download');
  await page.locator('#export-svg-btn').evaluate((el) => el.click());
  expect(await readFile(await (await download).path(), 'utf8')).not.toContain('bend-handle');
  expect(seen.errors).toEqual([]);
});

test('turning or resizing a curved wall takes its bend along', async ({ page }) => {
  await openEditor(page);
  await load(page, {
    corners: [{ id: 'a', x: 500, y: 500 }, { id: 'b', x: 1000, y: 500 }],
    walls: [{ id: 'w', startId: 'a', endId: 'b', openings: [], control: { x: 750, y: 900 } }], labels: [], furniture: [],
  });
  const shape = async () => { const { corners: [a, b], walls: [{ control: c }] } = await state(page), across = Math.hypot(b.x - a.x, b.y - a.y); return { across, deep: Math.abs((c.x - a.x) * (b.y - a.y) - (c.y - a.y) * (b.x - a.x)) / across / 2 }; };
  await page.mouse.click(...await at(page, 15, 14));
  const box = async (sel) => { const b = await page.locator(sel).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
  const pull = async (sel, dx, dy) => { const [x, y] = await box(sel); await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx, y + dy, { steps: 6 }); await page.mouse.up(); };
  await pull('.selection-rotation-handle circle', 90, 60);
  const turned = await shape();
  expect(turned.across).toBeCloseTo(500, 0);
  expect(turned.deep).toBeCloseTo(200, 0);
  await undo(page);
  await page.mouse.click(...await at(page, 15, 14));
  await pull('.scale-handle[data-scale-corner="se"]', 60, 30);
  const larger = await shape();
  expect(larger.across).toBeGreaterThan(550);
  expect(larger.deep / larger.across).toBeCloseTo(0.4, 2);
});

test('a curved wall is bent with a finger', async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 375, height: 740 } });
  const page = await context.newPage();
  await openEditor(page);
  await load(page, square([{}, { control: { x: 1300, y: 750 } }]));
  await page.locator('#zoom-fit-btn').tap();
  await page.touchscreen.tap(...await at(page, 21.9, 12));
  const handle = page.locator('.bend-handle');
  await expect(handle).toHaveCount(1);
  expect((await handle.boundingBox()).width).toBeGreaterThan(24);
  const touch = await context.newCDPSession(page), send = (type, spot) => touch.send('Input.dispatchTouchEvent', { type, touchPoints: spot ? [{ x: spot[0], y: spot[1] }] : [] });
  await send('touchStart', await at(page, 23, 15));
  await page.waitForTimeout(300); // held long enough for the press to begin
  for (const x of [22.7, 22.4, 22.1, 22]) await send('touchMove', await at(page, x, 15));
  await send('touchEnd');
  await expect.poll(async () => (await state(page)).walls[1].control).toEqual({ x: 1200, y: 750 });
  await shot(page, 'bend-phone');
  await context.close();
});

test('a straight wall is bent by its dot, which leaves its middle free', async ({ page }) => {
  const seen = await openEditor(page);
  await load(page, square([{ openings: [{ id: 'd', type: 'door', position: 0.5, width: 150 }] }]));
  await page.locator('#zoom-fit-btn').click();
  const wall = async (i) => (await state(page)).walls[i], handle = page.locator('.bend-handle'), name = page.locator('#property-item-name');
  const dotAt = async () => { const b = await handle.boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
  const pull = async (dx, dy) => { const [x, y] = await dotAt(), [x0, y0] = await at(page, 0, 0), [x1, y1] = await at(page, dx, dy); await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + x1 - x0, y + y1 - y0, { steps: 6 }); await page.mouse.up(); };
  // On each side, the dot is off the wall and doesn't cover its length
  for (const [i, x, y] of [[0, 12, 10], [1, 20, 12], [2, 12, 20], [3, 10, 12]]) {
    await page.mouse.click(...await at(page, x, y));
    await expect(name).toHaveText('Wall');
    const dot = await handle.boundingBox();
    for (const text of await page.locator('.dimension-text').all()) {
      const b = await text.boundingBox();
      expect(dot.x + dot.width > b.x && dot.x < b.x + b.width && dot.y + dot.height > b.y && dot.y < b.y + b.height, `wall ${i}`).toBe(false);
    }
    await shot(page, `bend-straight-${i}`);
  }
  // Its door can still be picked
  await page.mouse.click(...await at(page, 12, 10));
  const [mx, my] = await at(page, 15, 10);
  expect(Math.hypot((await dotAt())[0] - mx, (await dotAt())[1] - my)).toBeGreaterThan(20);
  // Pulled up two feet, door and all, in one step
  await pull(0.1, -2);
  expect(await wall(0)).toMatchObject({ control: { x: 750, y: 300 }, openings: [{ id: 'd', position: 0.5, width: 150 }] });
  await expect(name).toHaveText('Curved wall');
  await expect(page.locator('#prop-depth')).toHaveValue("2'");
  // Clear of the Detach button over the curve, and bent on from there
  const dot = await handle.boundingBox(), over = await page.locator('#selection-actions').boundingBox();
  expect(dot.y).toBeGreaterThan(over.y + over.height);
  await shot(page, 'bend-straight-done');
  await pull(0, -1);
  expect((await wall(0)).control).toEqual({ x: 750, y: 200 });
  await undo(page);
  expect((await wall(0)).control).toEqual({ x: 750, y: 300 });
  await undo(page);
  expect((await wall(0)).control).toBeNull();
  // A click on the dot, or a wobble, does nothing
  await page.mouse.click(...await at(page, 12, 10));
  await pull(0.05, 0.05);
  expect((await wall(0)).control).toBeNull();
  // Dragging a wall by its middle still moves it
  await page.mouse.click(...await at(page, 20, 12));
  await drag(page, 20, 15, 22, 15);
  expect((await wall(1)).control).toBeNull();
  expect((await state(page)).corners.find((c) => c.id === 'c1').x).toBe(1100);
  expect(seen.errors).toEqual([]);
});

test('a typed depth bows a straight wall out of its room', async ({ page }) => {
  await openEditor(page);
  await load(page, square());
  await page.locator('#zoom-fit-btn').click();
  const depth = page.locator('#prop-depth'), type = async (text) => { await depth.fill(text); await depth.press('Enter'); };
  for (const [i, x, y, control] of [[0, 12, 10, { x: 750, y: 300 }], [1, 20, 12, { x: 1200, y: 750 }], [2, 12, 20, { x: 750, y: 1200 }], [3, 10, 12, { x: 300, y: 750 }]]) {
    await page.mouse.click(...await at(page, x, y));
    await expect(depth).toHaveValue("0'");
    await type('2');
    expect((await state(page)).walls[i].control).toEqual(control);
    await undo(page);
    expect((await state(page)).walls[i].control).toBeNull();
  }
  // 0 on a straight wall isn't a step to undo
  await page.mouse.click(...await at(page, 12, 10));
  await type('2');
  await type('0');
  await type('0.0');
  await undo(page);
  expect((await state(page)).walls[0].control).toEqual({ x: 750, y: 300 });
});

test('a straight wall is bent with a finger, and its dot keeps its size as the plan is zoomed', async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 375, height: 740 } });
  const page = await context.newPage();
  await openEditor(page);
  await load(page, square());
  await page.locator('#zoom-fit-btn').tap();
  await page.touchscreen.tap(...await at(page, 20, 12));
  const handle = page.locator('.bend-handle');
  const before = await handle.boundingBox();
  expect(before.width).toBeGreaterThan(24);
  await page.locator('#zoom-out-btn').tap();
  await expect(handle).toHaveCount(1);
  expect((await handle.boundingBox()).width).toBeCloseTo(before.width, 0);
  const b = await handle.boundingBox(), [x, y] = [b.x + b.width / 2, b.y + b.height / 2], foot = (await at(page, 1, 0))[0] - (await at(page, 0, 0))[0];
  const touch = await context.newCDPSession(page), send = (type, spot) => touch.send('Input.dispatchTouchEvent', { type, touchPoints: spot ? [{ x: spot[0], y: spot[1] }] : [] });
  await send('touchStart', [x, y]);
  await page.waitForTimeout(300); // held long enough for the press to begin
  for (const by of [0.5, 1, 1.5, 2]) await send('touchMove', [x + by * foot, y]);
  await send('touchEnd');
  await expect.poll(async () => (await state(page)).walls[1].control).toEqual({ x: 1200, y: 750 });
  await context.close();
});

test('rounding a corner where a third wall meets keeps it joined, and both rooms', async ({ page }) => {
  const seen = await openEditor(page);
  const spots = { a: [5, 10], b: [15, 10], c: [25, 10], d: [25, 20], e: [15, 20], f: [5, 20] };
  const corners = Object.entries(spots).map(([id, [x, y]]) => ({ id, x: x * 50, y: y * 50 }));
  const wall = (pair, openings = []) => ({ id: pair, startId: pair[0], endId: pair[1], openings });
  await load(page, { corners, walls: [wall('ab', [{ id: 'n', type: 'window', position: 0.85, width: 100 }]), wall('bc'), wall('cd'), wall('de'), wall('ef'), wall('fa'), wall('be')], labels: [], furniture: [] });
  await page.locator('#zoom-fit-btn').click();
  const pick = async (...points) => { await tool(page, 'curve'); for (const [x, y] of points) await page.mouse.click(...await at(page, x, y)); await tool(page, 'select'); };
  await pick([11, 10], [15, 14]);
  await expect.poll(async () => (await state(page)).walls.length).toBe(8);
  await shot(page, 'round-third');
  const { walls, corners: now } = await state(page), long = walls.find((w) => w.id === 'bc');
  expect([long.startId, long.endId].map((id) => now.find((c) => c.id === id)).map((c) => [Math.round(c.x / 10) * 10, c.y])).toEqual([[550, 500], [1250, 500]]);
  expect(long.openings.map((o) => o.id)).toEqual(['n']);
  expect(now.some((c) => c.id === 'b')).toBe(false);
  await expect(page.locator('.room-area-label')).toHaveCount(2);
  await undo(page);
  expect((await state(page)).walls.length).toBe(7);
  // Two in a line have no corner between them
  await pick([11, 10], [19, 10]);
  await expect(page.locator('.toast')).toContainText('in a straight line');
  expect((await state(page)).walls.length).toBe(7);
  expect(seen.errors).toEqual([]);
});

test('the small space behind a rounded crossroads is solid: no room, floor area or furniture', async ({ page }) => {
  const seen = await openEditor(page);
  const spots = [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => [5 + c * 12, 5 + r * 10]));
  const pairs = [[0, 1], [1, 2], [3, 4], [4, 5], [6, 7], [7, 8], [0, 3], [3, 6], [1, 4], [4, 7], [2, 5], [5, 8]];
  await load(page, { corners: spots.map(([x, y], i) => ({ id: `c${i}`, x: x * 50, y: y * 50 })), walls: pairs.map(([a, b]) => ({ id: `w${a}${b}`, startId: `c${a}`, endId: `c${b}`, openings: [] })), labels: [], furniture: [] });
  await page.locator('#zoom-fit-btn').click();
  await expect(page.locator('.wall-solid')).toHaveCount(0);
  await tool(page, 'curve');
  await page.mouse.click(...await at(page, 13, 15));
  await page.mouse.click(...await at(page, 17, 11));
  await tool(page, 'select');
  await expect(page.locator('.wall-solid')).toHaveCount(1);
  await expect(page.locator('.room-area-label')).toHaveCount(4);
  await expect(page.locator('.room-area-label', { hasText: /^3 sq ft$/ })).toHaveCount(0);
  await shot(page, 'solid-corner');
  // It's in exports, as dark as the walls, and the PDF gives four rooms
  const download = page.waitForEvent('download');
  await page.locator('#export-svg-btn').evaluate((el) => el.click());
  const svg = await readFile(await (await download).path(), 'utf8');
  expect(svg).toMatch(/<polygon[^>]*class="wall-solid"[^>]*fill="#/);
  const { pages } = await exportPdf(page);
  expect(JSON.stringify(pages)).toMatch(/120 sq ft/);
  expect(JSON.stringify(pages)).not.toMatch(/\D3 sq ft/);
  const saved = await state(page);
  await page.locator('#plan-3d-btn').click();
  await page.waitForTimeout(1500);
  await shot(page, 'solid-3d');
  await undo(page);
  await expect(page.locator('.wall-solid')).toHaveCount(0);
  expect(seen.errors).toEqual([]);
  // And on the page behind a share link
  await visit(page, publicPlan(saved));
  await expect(page.locator('.p-solid')).toHaveCount(1);
  await expect(page.locator('.p-room')).toHaveCount(4);
  await shot(page, 'solid-shared');
});

test('a bend that doors and windows stop says so, at the furthest that fits', async ({ page }) => {
  const seen = await openEditor(page);
  // On a flatter wall they'd be into each other
  const windows = (...list) => list.map(([position, width], i) => ({ id: `o${i}`, type: 'window', position, width }));
  await load(page, square([{}, { control: { x: 1400, y: 750 }, openings: windows([0.35, 180], [0.65, 180]) }]));
  await page.locator('#zoom-fit-btn').click();
  await page.mouse.click(...await at(page, 20.67, 10.44));
  const toast = page.locator('.toast.show'), handle = page.locator('.bend-handle'), deep = async () => { const { control } = (await state(page)).walls[1]; return control ? (control.x - 1000) / 100 : 0; };
  await expect(handle).toHaveCount(1);
  await page.mouse.move(...await at(page, 24, 15));
  await page.mouse.down();
  await page.mouse.move(...await at(page, 23.5, 15));
  await expect(page.locator('.toast')).toHaveCount(0);
  // In one jump, past what fits
  await page.mouse.move(...await at(page, 20, 15));
  await expect(toast).toHaveText(/can’t bend further that way: its doors and windows wouldn’t fit/);
  await expect(handle).toHaveClass(/is-stopped/);
  const least = await deep();
  expect(least).toBeGreaterThan(0);
  expect(least).toBeLessThan(3.5);
  await shot(page, 'bend-stopped');
  // Said once, however long it's held there
  await page.evaluate(() => { window.said = 0; new MutationObserver((list) => { window.said += list.flatMap((m) => [...m.addedNodes]).filter((n) => n.classList?.contains('toast')).length; }).observe(document.body, { childList: true }); });
  for (const x of [20.1, 20.2, 20]) await page.mouse.move(...await at(page, x, 15));
  expect(await page.evaluate(() => window.said)).toBe(0);
  expect(await deep()).toBe(least);
  // Back the other way it's free again, and the message goes
  await page.mouse.move(...await at(page, 24, 15));
  await expect(handle).not.toHaveClass(/is-stopped/);
  await expect(page.locator('.toast')).toHaveCount(0);
  // Let go while stopped: the dot is as it was, and it's one step to undo
  await page.mouse.move(...await at(page, 20, 15));
  await page.mouse.up();
  await expect(handle).toHaveCount(1);
  await expect(handle).not.toHaveClass(/is-stopped/);
  expect(await deep()).toBe(least);
  await undo(page);
  expect(await deep()).toBe(4);
  expect(seen.errors).toEqual([]);
});

test('a wall full of doors and windows can still be selected and bent', async ({ page }) => {
  const seen = await openEditor(page);
  const name = page.locator('#property-item-name'), handle = page.locator('.bend-handle'), windows = (...list) => list.map(([position, width], i) => ({ id: `o${i}`, type: 'window', position, width }));
  // Half a foot of wall between them, on a curve and on a straight wall
  await load(page, square([{ openings: windows([0.2, 180], [0.61, 180]) }, { control: { x: 1400, y: 750 }, openings: windows([0.17, 190], [0.5, 190], [0.83, 190]) }]));
  await page.locator('#zoom-fit-btn').click();
  for (const [x, y, kind] of [[23.28, 12.88, 'Curved wall'], [14.05, 10, 'Wall']]) {
    await page.mouse.click(...await at(page, x, y));
    await expect(name).toHaveText(kind);
    await expect(handle).toHaveCount(1);
  }
  await shot(page, 'crowded-wall');
  // And with the window beside it picked first
  await page.mouse.click(...await at(page, 23.4, 15.6));
  await expect(name).toHaveText('Window');
  await page.mouse.click(...await at(page, 23.28, 12.88));
  await expect(name).toHaveText('Curved wall');
  // A window still takes a click on it, by its very edge, and is dragged
  await page.mouse.click(...await at(page, 13.75, 10));
  await expect(name).toHaveText('Window');
  await page.mouse.click(...await at(page, 16.1, 10.5));
  await expect(name).toHaveText('Window');
  await drag(page, 16.1, 10, 17.1, 10);
  expect((await state(page)).walls[0].openings[1].position).toBeGreaterThan(0.65);
  // One that's all the way across: from its panel
  await load(page, square([{ openings: [{ id: 'g', type: 'garage', position: 0.5, width: 500 }] }]));
  await page.mouse.click(...await at(page, 13, 10));
  await expect(name).toHaveText('Garage');
  await shot(page, 'select-its-wall');
  await page.locator('#select-wall-btn').click();
  await expect(name).toHaveText('Wall');
  await expect(handle).toHaveCount(1);
  await expect(page.locator('#select-wall-btn')).toBeHidden();
  // One that isn't on a wall has none to select
  await load(page, { corners: [], walls: [], labels: [], furniture: [], freeformOpenings: [{ id: 'f', type: 'door', start: { x: 700, y: 700 }, end: { x: 850, y: 700 } }] });
  await page.mouse.click(...await at(page, 15.5, 14));
  await expect(name).not.toHaveText('Wall');
  await expect(page.locator('#property-row-door-kind')).toBeVisible();
  await expect(page.locator('#select-wall-btn')).toBeHidden();
  expect(seen.errors).toEqual([]);
});
