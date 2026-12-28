/**
 * View-only links to a saved floor plan, at /p/:id.
 *
 * Rules this module enforces:
 *   - Only the plan's owner, with a subscription (as for saving), can make a
 *     link. A plan has one at most, and it can be turned off at any time.
 *   - A visitor gets what publicPlan() copies out and nothing else. A saved
 *     plan can hold traced photos of the owner's papers and imported drawings
 *     as raw markup. The first is private, and the second, made by a stranger,
 *     could run code on this site. So it's a list of what goes out, never of
 *     what stays in: a field nobody has thought about yet isn't shared.
 *
 * Dependencies are injected so test/unit/planShares.test.mjs can run every
 * branch against an in-memory fake.
 */
import { escapeHtml, isShareId, newShareId } from './shares.js';

const TABLE = 'shared_plans';
const LAYOUTS = 'user_saved_layouts';

// ── What a visitor gets ─────────────────────────────────────────────────────
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1e6 ? v : undefined);
const text = (v, most) => (typeof v === 'string' ? v.slice(0, most) : undefined);
const slug = (v) => (typeof v === 'string' && /^[a-z0-9-]{1,40}$/i.test(v) ? v : undefined);
const point = (p) => (isRecord(p) && num(p.x) !== undefined && num(p.y) !== undefined ? { x: p.x, y: p.y } : undefined);
const list = (v, most, one) => (Array.isArray(v) ? v.slice(0, most).filter(isRecord).map(one).filter(Boolean) : []);
/** Without the fields that turned out not to be there. */
const kept = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
const byRoom = (v, one) => (isRecord(v) ? Object.fromEntries(Object.entries(v).slice(0, 500)
  .filter(([key]) => /^room-[-\d]{1,30}$/.test(key)).map(([key, value]) => [key, one(value)]).filter(([, value]) => value)) : {});

const OPENINGS = ['door', 'window', 'garage'];
const opening = (o) => (OPENINGS.includes(o.type) ? kept({
  type: o.type, kind: slug(o.kind), double: o.double === true || undefined, swingRight: o.swingRight === true || undefined, swingInvert: o.swingInvert === true || undefined,
  height: num(o.height), sill: num(o.sill),
}) : null);

function publicFloor(plan) {
  return kept({
    corners: list(plan.corners, 5000, (c) => (text(c.id, 80) && point(c) ? { id: text(c.id, 80), ...point(c) } : null)),
    walls: list(plan.walls, 5000, (w) => (text(w.startId, 80) && text(w.endId, 80) ? kept({
      startId: text(w.startId, 80), endId: text(w.endId, 80), thickness: num(w.thickness), control: point(w.control),
      openings: list(w.openings, 100, (o) => opening(o) && num(o.position) !== undefined && num(o.width) !== undefined && { ...opening(o), position: o.position, width: o.width }),
    }) : null)),
    freeformOpenings: list(plan.freeformOpenings, 1000, (o) => opening(o) && point(o.start) && point(o.end) && { ...opening(o), start: point(o.start), end: point(o.end) }),
    furniture: list(plan.furniture, 3000, (f) => (slug(f.typeId) && point(f) && num(f.width) > 0 && num(f.height) > 0
      ? kept({ typeId: f.typeId, ...point(f), width: f.width, height: f.height, rotation: num(f.rotation) ?? 0, direction: f.typeId === 'stairs' && f.direction === 'down' ? 'down' : undefined }) : null)),
    labels: list(plan.labels, 1000, (l) => (point(l) && text(l.text, 120) ? { ...point(l), text: text(l.text, 120) } : null)),
    roomNames: byRoom(plan.roomNames, (name) => text(name, 80)),
    roomFinishes: byRoom(plan.roomFinishes, (f) => (isRecord(f) ? kept({ floor: slug(f.floor), wall: /^#[0-9a-f]{6}$/i.test(f.wall) ? f.wall : slug(f.wall) }) : null)),
    ceiling: num(plan.ceiling),
  });
}

/** What a saved plan shows to someone with its link: shapes, sizes, names and finishes. Null if it isn't a plan. */
export function publicPlan(state) {
  const isPlan = (p) => isRecord(p) && Array.isArray(p.corners) && Array.isArray(p.walls);
  if (!isPlan(state)) return null;
  const floors = list(state.floors, 20, (f) => {
    const id = text(f.id, 80);
    if (!id || (f.plan && !isPlan(f.plan))) return null;
    return { id, name: text(f.name, 40) || 'Floor', ...(f.plan ? { plan: publicFloor(f.plan) } : {}) };
  });
  return kept({
    ...publicFloor(state),
    unit: state.unit === 'm' ? 'm' : 'ft',
    wallThickness: num(state.wallThickness),
    floors: floors.length > 1 ? floors : undefined,
  });
}

// ── The page ────────────────────────────────────────────────────────────────
/** The built view page with this plan's name on it, for the tab and for link previews. */
export function planPage(template, { id, name, baseUrl }) {
  const title = escapeHtml(name || 'A floor plan'), about = 'Look around this floor plan and walk through it in 3D.';
  // A function, so a "$&" in someone's plan name is only text
  return template.replace(/<title>[^<]*<\/title>/, () => `<title>${title} — DecorAIt</title>
<meta property="og:type" content="website">
<meta property="og:site_name" content="DecorAIt">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${about}">
<meta property="og:url" content="${escapeHtml(`${baseUrl}/p/${id}`)}">
<meta property="og:image" content="${escapeHtml(baseUrl)}/icon-512.png">
<meta name="twitter:card" content="summary">`);
}

/**
 * @param {object} deps
 * @param {object|null} deps.supabase  service-role client, or null
 * @param {number} deps.limit          live links per account
 * @param {(userId: string) => Promise<object|null>} deps.getActiveSubscription
 */
export function createPlanShares({ supabase, limit, getActiveSubscription }) {
  const unavailable = { ok: false, status: 503, error: 'Sharing is not available right now.' };

  /** Is the shared_plans table there? A GET, not a HEAD: see probe in shares.js. */
  async function probe() {
    if (!supabase) return false;
    const { error } = await supabase.from(TABLE).select('id').limit(1);
    return !error;
  }

  const linkOf = (userId, layoutId) => supabase.from(TABLE).select('id').eq('user_id', userId).eq('layout_id', layoutId).maybeSingle();

  /**
   * The link to one of the account's saved plans, made if it has none.
   * @returns {Promise<{ ok: true, id: string } | { ok: false, status: number, error: string, code?: string }>}
   */
  async function createShare(userId, layoutId) {
    if (!supabase) return unavailable;
    const notFound = { ok: false, status: 404, error: 'Save the plan first, then share it.' };
    if (typeof layoutId !== 'string' || !/^[0-9a-f-]{36}$/i.test(layoutId)) return notFound;
    const { data: layout, error } = await supabase.from(LAYOUTS).select('id').eq('id', layoutId).eq('user_id', userId).maybeSingle();
    if (error) { console.error('[plan-share] layout lookup failed:', error); return unavailable; }
    if (!layout) return notFound;

    const had = await linkOf(userId, layoutId);
    if (had.error) { console.error('[plan-share] lookup failed:', had.error); return unavailable; }
    if (had.data) return { ok: true, id: had.data.id };

    if (!(await getActiveSubscription(userId))) return { ok: false, status: 403, code: 'SUBSCRIPTION_REQUIRED', error: 'Subscribe to share floor plans.' };
    const { count, error: countError } = await supabase.from(TABLE).select('id', { count: 'exact' }).eq('user_id', userId).limit(1);
    if (countError || typeof count !== 'number') { console.error('[plan-share] count failed:', countError); return unavailable; }
    if (count >= limit) {
      return { ok: false, status: 409, code: 'SHARE_LIMIT', error: `You have ${limit} shared plans, which is the most an account can have. Stop sharing one in My layouts to share another.` };
    }

    const id = newShareId();
    const { error: insertError } = await supabase.from(TABLE).insert({ id, user_id: userId, layout_id: layoutId });
    if (insertError) {
      // Two clicks at once: the other one made it
      const other = await linkOf(userId, layoutId);
      if (other.data) return { ok: true, id: other.data.id };
      console.error('[plan-share] insert failed:', insertError);
      return unavailable;
    }
    return { ok: true, id };
  }

  /** A shared plan as a visitor gets it, `{ name, state }`, or null if the link is off or never was. Throws if the database can't say. */
  async function getSharedPlan(id, { nameOnly = false } = {}) {
    if (!supabase || !isShareId(id)) return null;
    const { data: share, error } = await supabase.from(TABLE).select('id, user_id, layout_id').eq('id', id).maybeSingle();
    if (error) throw new Error(`shared plan lookup failed: ${error.message}`);
    if (!share) return null;
    const { data: layout, error: layoutError } = await supabase.from(LAYOUTS).select(nameOnly ? 'name' : 'name, state')
      .eq('id', share.layout_id).eq('user_id', share.user_id).maybeSingle();
    if (layoutError) throw new Error(`shared plan load failed: ${layoutError.message}`);
    if (!layout) return null;
    const name = text(layout.name, 80) || 'Floor plan';
    if (nameOnly) return { name };
    const state = publicPlan(layout.state);
    return state && { name, state };
  }

  async function listShares(userId) {
    if (!supabase) return [];
    const { data, error } = await supabase.from(TABLE).select('id, layout_id, created_at, view_count').eq('user_id', userId).order('created_at', { ascending: false });
    if (error) throw new Error(`shared plans list failed: ${error.message}`);
    return data || [];
  }

  /** Stop sharing. Only the owner's own link is touched. @returns {Promise<boolean>} whether there was one */
  async function revokeShare(userId, id) {
    if (!supabase || !isShareId(id)) return false;
    const { data, error } = await supabase.from(TABLE).delete().eq('id', id).eq('user_id', userId).select('id');
    if (error) throw new Error(`stop sharing failed: ${error.message}`);
    return !!data?.length;
  }

  /** Count a visit. Best-effort: never awaited by the page. */
  function recordView(id) {
    if (!supabase || !isShareId(id)) return;
    supabase.rpc('record_plan_view', { p_id: id })
      .then(({ error }) => { if (error) console.warn('[plan-share] visit not counted:', error.message); })
      .catch(() => {});
  }

  return { probe, createShare, getSharedPlan, listShares, revokeShare, recordView };
}
