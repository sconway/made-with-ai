/**
 * "Share a link" for a floor plan: a view-only page at /p/<id> that shows the
 * latest saved version (lib/planShares.js). main.js owns the account and saving;
 * what this needs from it arrives through initPlanShare().
 */
let deps = null;
/** Counts openings, so an answer that comes late isn't shown for another plan. */
let turn = 0;
let link = null, before = null;

const $ = (id) => document.getElementById(id);

async function api(path, options = {}) {
    const res = await fetch(`${deps.apiBase}${path}`, {
        ...options,
        headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), Authorization: `Bearer ${deps.getAccessToken()}` },
    });
    const data = res.status === 204 ? {} : await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong. Please try again.'), { code: data.code, status: res.status });
    return data;
}

/** The account's live plan links by the plan they show. */
export async function planLinks() {
    if (!deps?.enabled() || !deps.getAccessToken()) return new Map();
    const { shares = [] } = await api('/api/plan-shares');
    return new Map(shares.map((share) => [share.layoutId, share]));
}

export async function stopPlanLink(id) {
    try {
        await api(`/api/plan-shares/${encodeURIComponent(id)}`, { method: 'DELETE' });
    } catch (err) {
        if (err.status !== 404) throw err; // off already
    }
    deps.toast('Sharing stopped. The link no longer opens.', 'success');
}

function render({ busy = false, error = '' } = {}) {
    const { id, saved } = deps.currentPlan();
    $('plan-share-create').hidden = !!link;
    $('plan-share-ready').hidden = !link;
    $('plan-share-create-btn').disabled = $('plan-share-stop-btn').disabled = busy;
    $('plan-share-create-btn').textContent = busy ? 'Working…' : id && saved ? 'Create a link' : 'Save and create a link';
    if (link) $('plan-share-url').value = link.url;
    $('plan-share-unsaved').hidden = !link || saved;
    $('plan-share-error').textContent = error;
    $('plan-share-error').classList.toggle('hidden', !error);
}

export async function openPlanShare() {
    const mine = ++turn, modal = $('plan-share-modal');
    link = null;
    before = document.activeElement;
    modal.classList.remove('hidden');
    modal.classList.add('show');
    const { id } = deps.currentPlan();
    render({ busy: !!id });
    $('plan-share-close-btn').focus();
    if (!id) return;
    let error = '';
    try {
        const found = (await planLinks()).get(id) || null;
        if (mine === turn) link = found;
    } catch (err) { error = err.message; }
    if (mine === turn) render({ error });
}

export function closePlanShare() {
    const modal = $('plan-share-modal');
    if (!modal?.classList.contains('show')) return;
    turn++;
    modal.classList.remove('show');
    modal.classList.add('hidden');
    before?.focus?.();
}

async function create() {
    const mine = turn;
    render({ busy: true });
    let error = '';
    try {
        const plan = deps.currentPlan();
        if (!plan.id || !plan.saved) {
            const saved = await deps.save();
            if (mine !== turn) return;
            if (!saved) { render(); return; } // it said why, or they chose not to
        }
        const made = await api('/api/plan-shares', { method: 'POST', body: JSON.stringify({ layoutId: deps.currentPlan().id }) });
        if (mine !== turn) return;
        link = made;
        deps.track('plan_link_created');
    } catch (err) {
        if (mine !== turn) return;
        if (err.code === 'SUBSCRIPTION_REQUIRED') { closePlanShare(); deps.upgrade(); return; }
        error = err.message;
    }
    render({ error });
    if (link) $('plan-share-copy-btn').focus();
}

async function stop() {
    const mine = turn;
    render({ busy: true });
    let error = '';
    try {
        await stopPlanLink(link.id);
        if (mine === turn) link = null;
    } catch (err) { error = err.message; }
    if (mine !== turn) return;
    render({ error });
    if (!link) $('plan-share-create-btn').focus();
}

async function copy() {
    const input = $('plan-share-url'), button = $('plan-share-copy-btn');
    try {
        await navigator.clipboard.writeText(input.value);
    } catch (_) {
        // Not allowed here: selected, so one keystroke copies it
        input.focus();
        input.select();
        if (!document.execCommand('copy')) return;
    }
    button.textContent = 'Copied';
    setTimeout(() => { button.textContent = 'Copy'; }, 1800);
}

/**
 * @param {object} d
 * @param {string} d.apiBase
 * @param {() => string|null} d.getAccessToken
 * @param {() => boolean} d.enabled                  whether the server offers plan links
 * @param {() => { id: string|null, saved: boolean }} d.currentPlan  the plan on screen
 * @param {() => Promise<boolean>} d.save             save it; false if it wasn't
 * @param {() => void} d.upgrade
 * @param {(message: string, type?: string) => void} d.toast
 * @param {(name: string) => void} d.track
 */
export function initPlanShare(d) {
    deps = d;
    const modal = $('plan-share-modal');
    $('plan-share-close-btn').addEventListener('click', closePlanShare);
    modal.addEventListener('click', (e) => { if (e.target === modal) closePlanShare(); });
    modal.addEventListener('keydown', (e) => {
        e.stopPropagation(); // the editor has its own use for keys
        if (e.key === 'Escape') closePlanShare();
        if (e.key !== 'Tab') return;
        const stops = [...modal.querySelectorAll('button, input')].filter((el) => !el.disabled && el.offsetParent), last = stops.at(-1);
        if (e.shiftKey ? document.activeElement === stops[0] : document.activeElement === last) { e.preventDefault(); (e.shiftKey ? last : stops[0]).focus(); }
    });
    $('plan-share-create-btn').addEventListener('click', create);
    $('plan-share-stop-btn').addEventListener('click', stop);
    $('plan-share-copy-btn').addEventListener('click', copy);
    $('plan-share-url').addEventListener('focus', (e) => e.target.select());
}
