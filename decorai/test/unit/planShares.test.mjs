// View-only floor plan links: what a visitor gets, who can make a link, and who can turn it off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPlanShares, planPage, publicPlan } from '../../lib/planShares.js';
import { planIn3D, savedFloors } from '../../src/planGeometry.js';
import { captureConsole, tick } from './helpers.mjs';

const ALICE = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', BOB = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const HOME = '11111111-1111-4111-8111-111111111111', CABIN = '22222222-2222-4222-8222-222222222222', BOBS = '33333333-3333-4333-8333-333333333333';

const SQUARE = {
  corners: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 500, y: 0 }, { id: 'c', x: 500, y: 500 }, { id: 'd', x: 0, y: 500 }],
  walls: [['a', 'b'], ['b', 'c'], ['c', 'd'], ['d', 'a']].map(([startId, endId], i) => ({
    id: `w${i}`, startId, endId, openings: i ? [] : [{ id: 'o', type: 'door', kind: 'sliding', position: 0.5, width: 150, height: 340 }],
  })),
  freeformOpenings: [], furniture: [{ id: 'f', typeId: 'queen-bed', name: 'Bed', x: 50, y: 50, width: 250, height: 333, rotation: 90 }],
  labels: [], roomNames: { 'room-250-250': 'Den' }, roomFinishes: { 'room-250-250': { floor: 'walnut', wall: '#aabbcc' } }, ceiling: 450, unit: 'ft', wallThickness: 20,
};

/** In-memory Supabase for the calls lib/planShares.js makes. One link to a plan, as the table has it. */
function backend({ broken = null, loseRace = false } = {}) {
  const tables = {
    shared_plans: [],
    user_saved_layouts: [
      { id: HOME, user_id: ALICE, name: 'Home', state: SQUARE }, { id: CABIN, user_id: ALICE, name: 'Cabin', state: SQUARE }, { id: BOBS, user_id: BOB, name: 'Bob’s', state: SQUARE },
    ],
  };
  const from = (table) => {
    const q = { op: 'select', filters: [], limit: Infinity, columns: '' };
    const run = () => {
      if (broken === table) return { data: null, count: null, error: { message: `${table} is missing` } };
      const rows = tables[table], found = rows.filter((r) => q.filters.every(([k, v]) => r[k] === v));
      if (q.op === 'insert') {
        if (loseRace) rows.push({ id: 'OtherTabLink', user_id: q.row.user_id, layout_id: q.row.layout_id });
        if (rows.some((r) => r.layout_id === q.row.layout_id)) return { data: null, error: { message: 'duplicate key' } };
        rows.push({ created_at: `2026-01-0${rows.length + 1}`, view_count: 0, ...q.row });
        return { data: null, error: null };
      }
      if (q.op === 'delete') { for (const r of found) rows.splice(rows.indexOf(r), 1); return { data: found, error: null }; }
      const only = (r) => Object.fromEntries(q.columns.split(', ').map((c) => [c, r[c]]));
      return { data: found.slice(0, q.limit).map(only), count: found.length, error: null };
    };
    const b = {
      select(columns, opts) { assert.ok(!opts?.head, 'a HEAD hides errors'); q.columns = columns; return b; },
      insert(row) { q.op = 'insert'; q.row = row; return b; }, delete() { q.op = 'delete'; return b; },
      eq(k, v) { q.filters.push([k, v]); return b; }, order() { return b; }, limit(n) { q.limit = n; return b; },
      async maybeSingle() { const r = run(); return { data: r.data?.[0] || null, error: r.error }; },
      then(resolve, reject) { return Promise.resolve(run()).then(resolve, reject); },
    };
    return b;
  };
  const rpc = async (name, { p_id }) => { assert.equal(name, 'record_plan_view'); tables.shared_plans.find((r) => r.id === p_id).view_count++; return { error: null }; };
  return { supabase: { from, rpc }, tables };
}
function make({ limit = 5, subscriber = true, ...options } = {}) {
  const { supabase, tables } = backend(options), account = { subscriber };
  return { tables, account, shares: createPlanShares({ supabase, limit, getActiveSubscription: async () => (account.subscriber ? {} : null) }) };
}

test('a visitor gets the plan and nothing private: no photos, imported markup or fields nobody listed', () => {
  const state = {
    ...SQUARE, zoom: 2, materials: { prices: { 'floor:oak': { price: 'SECRET', unit: 'ft' } } }, email: 'me@example.com', svgImports: '<svg onload="x()">', referenceImages: [{ href: 'data:image/png;base64,SECRET' }],
    importedElements: [{ html: '<script>SECRET</script>' }],
    floors: [{ id: 'floor-1', name: '1st floor' }, { id: 'floor-2', name: 'Up', secret: 'SECRET', plan: { ...SQUARE, referenceImages: ['SECRET'] } }],
    furniture: [...SQUARE.furniture, { typeId: '../../etc', x: 0, y: 0, width: 1, height: 1 }, { typeId: 'bed" onload="', x: 0, y: 0, width: 1, height: 1 }],
  };
  const shown = publicPlan(state), all = JSON.stringify(shown);
  assert.doesNotMatch(all, /SECRET|onload|script|example\.com|etc|zoom/);
  assert.equal(shown.furniture.length, 1);
  assert.deepEqual(shown.floors.map((f) => f.name), ['1st floor', 'Up']);
  assert.equal(shown.floors[1].plan.walls.length, 4);
  assert.deepEqual(shown.walls[0].openings, [{ type: 'door', kind: 'sliding', height: 340, position: 0.5, width: 150 }]);
});

test('what a visitor gets draws the same rooms, sizes, names, finishes and doors as the plan itself', () => {
  const options = { perFoot: 50, unit: 'ft', thickness: 20 };
  const own = planIn3D(savedFloors(SQUARE)[0], options), shared = planIn3D(savedFloors(publicPlan(JSON.parse(JSON.stringify(SQUARE))))[0], options);
  assert.deepEqual(shared, own);
  assert.equal(own.rooms[0].name, 'Den');
  assert.equal(own.ceiling, 9);
});

test('something that isn’t a plan, or is broken inside, never gets through as one', () => {
  for (const bad of [null, 'x', [], {}, { corners: [] }, { corners: 'a', walls: [] }]) assert.equal(publicPlan(bad), null);
  const odd = publicPlan({ corners: [null, { id: 'a', x: NaN, y: 1 }, { id: 'b', x: '1', y: 1 }], walls: [{ startId: 'a' }, 7], furniture: 'no', labels: [{ x: 1, y: 1, text: { a: 1 } }], roomNames: { __proto__x: 'n', 'room-1-1': 'Ok' }, floors: [1, { id: 'x', plan: 3 }] });
  assert.deepEqual([odd.corners, odd.walls, odd.furniture, odd.labels, odd.roomNames, odd.floors], [[], [], [], [], { 'room-1-1': 'Ok' }, undefined]);
});

test('a plan has one link, for its owner only, and it shows the latest saved version', async () => {
  const { shares, tables } = make();
  const made = await shares.createShare(ALICE, HOME);
  assert.match(made.id, /^[A-Za-z0-9]{12}$/);
  assert.deepEqual(await shares.createShare(ALICE, HOME), made);
  for (const id of [BOBS, 'nope', undefined, '44444444-4444-4444-8444-444444444444']) assert.equal((await shares.createShare(ALICE, id)).status, 404);
  assert.equal(tables.shared_plans.length, 1);
  assert.equal((await shares.getSharedPlan(made.id)).name, 'Home');
  tables.user_saved_layouts[0].state = { ...SQUARE, roomNames: { 'room-250-250': 'Office' } };
  assert.equal((await shares.getSharedPlan(made.id)).state.roomNames['room-250-250'], 'Office');
  assert.deepEqual(await shares.getSharedPlan(made.id, { nameOnly: true }), { name: 'Home' });
});

test('only the owner can turn a link off, and then it’s gone; a new one is different', async () => {
  const { shares, tables } = make();
  const { id } = await shares.createShare(ALICE, HOME);
  assert.equal(await shares.revokeShare(BOB, id), false);
  assert.ok(await shares.getSharedPlan(id));
  assert.equal(await shares.revokeShare(ALICE, id), true);
  assert.equal(await shares.getSharedPlan(id), null);
  assert.equal(await shares.revokeShare(ALICE, id), false);
  assert.notEqual((await shares.createShare(ALICE, HOME)).id, id);
  tables.user_saved_layouts.shift();
  assert.equal(await shares.getSharedPlan(tables.shared_plans[0].id), null);
});

test('links need a subscription and stop at the limit, but one that’s there can still be found', async () => {
  const { shares, account } = make({ limit: 1 });
  const { id } = await shares.createShare(ALICE, HOME);
  assert.equal((await shares.createShare(ALICE, CABIN)).code, 'SHARE_LIMIT');
  assert.ok((await shares.createShare(BOB, BOBS)).ok);
  account.subscriber = false;
  assert.equal((await shares.createShare(ALICE, CABIN)).code, 'SUBSCRIPTION_REQUIRED');
  assert.equal((await shares.createShare(ALICE, HOME)).id, id);
});

test('two clicks at once end with the same link', async () => {
  const { shares } = make({ loseRace: true });
  assert.deepEqual(await shares.createShare(ALICE, HOME), { ok: true, id: 'OtherTabLink' });
});

test('before the script is run, or with the database down, it says so instead of “not found”', async () => {
  await captureConsole(async () => {
    const { shares } = make({ broken: 'shared_plans' });
    assert.equal(await shares.probe(), false);
    assert.equal((await shares.createShare(ALICE, HOME)).status, 503);
    await assert.rejects(shares.getSharedPlan('AbCdEfGhJkLm'));
    await assert.rejects(shares.listShares(ALICE));
    await assert.rejects(shares.revokeShare(ALICE, 'AbCdEfGhJkLm'));
  });
  assert.equal(await make().shares.probe(), true);
  assert.equal(await createPlanShares({ supabase: null }).getSharedPlan('AbCdEfGhJkLm'), null);
});

test('visits are counted, and listed for the owner only', async () => {
  const { shares } = make();
  const { id } = await shares.createShare(ALICE, HOME);
  shares.recordView(id); shares.recordView('bad id');
  await tick();
  assert.deepEqual((await shares.listShares(ALICE)).map((s) => [s.id, s.layout_id, s.view_count]), [[id, HOME, 1]]);
  assert.deepEqual(await shares.listShares(BOB), []);
});

test('a plan’s name goes on the page as text, whatever is in it', () => {
  const page = planPage('<head><title>Floor plan</title></head>', { id: 'AbCdEfGhJkLm', name: '</title><script>x</script> $& "q"', baseUrl: 'https://x.app' });
  assert.doesNotMatch(page, /<script>/);
  assert.match(page, /&lt;script&gt;x&lt;\/script&gt; \$&amp; &quot;q&quot;/);
  assert.match(page, /og:url" content="https:\/\/x\.app\/p\/AbCdEfGhJkLm"/);
});

test('a link says which way stairs go, and only for stairs', () => {
  const piece = (more) => ({ x: 0, y: 0, width: 300, height: 150, rotation: 0, ...more });
  const { furniture } = publicPlan({ ...SQUARE, furniture: [piece({ typeId: 'stairs', direction: 'down' }), piece({ typeId: 'stairs', direction: 'up' }), piece({ typeId: 'stairs', direction: '<b>' }), piece({ typeId: 'sofa', direction: 'down' })] });
  assert.deepEqual(furniture.map((f) => f.direction), ['down', undefined, undefined, undefined]);
});
