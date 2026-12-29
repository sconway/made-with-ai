// The page behind a floor plan's share link: the plan, and its 3D view to turn
// and walk through. The plan comes from someone else, so all of it is put on the
// page as text and numbers, never as markup.
import './planDrawing.css';
import { FOOT, drawFloor, fitWords, make, readPlan } from './planDrawing.js';
import { storeyFt } from './room3d/scene.js';

const $ = (id) => document.getElementById(id);
const id = location.pathname.match(/^\/p\/([A-Za-z0-9]{12})\/?$/)?.[1];

let floors = []; // lowest first: { id, name, walls, …, in3D, el }
let unit = 'ft', shown = null, live = null, walkingAt = null, startedAt = null;

function showFloor(floor) {
    shown = floor;
    floor.el ||= drawFloor(floor, unit, { onRoom: walkTo, overall: true });
    $('v-drawing').replaceChildren(floor.el);
    fitWords(floor.el);
    for (const button of $('v-floors').children) button.setAttribute('aria-pressed', String(button.dataset.floor === floor.id));
    live?.refresh();
    showWalkButton();
}

// ── In 3D ───────────────────────────────────────────────────────────────────
let inside = false;
/** Every floor stacked, or walking, the one that's on the plan. */
function plans() {
    if (!inside) return floors.map((f) => f.in3D);
    const at = floors.indexOf(shown), main = floors.findIndex((f) => f.main);
    const up = floors.slice(Math.min(at, main), Math.max(at, main)).reduce((sum, f) => sum + storeyFt(f.in3D), 0);
    return [{ ...shown.in3D, up: at < main ? -up : up, below: floors[at - 1]?.in3D }];
}

function showWalkButton() { $('v-walk').hidden = !live || !shown.in3D.rooms.length; }

function walkTo(key) {
    if (!live) return;
    inside = true;
    live.walkIn(key);
    $('v-stage').querySelector('canvas').focus({ preventScroll: true });
}

function onWalk(at) {
    const began = at && !walkingAt, rooms = $('v-room'), hint = $('v-hint');
    walkingAt = at;
    inside = !!at;
    rooms.hidden = !at;
    $('v-walk').textContent = at ? 'View from above' : 'Walk through';
    if (began) {
        startedAt = at;
        hint.textContent = at.hint;
    }
    hint.hidden = !at || at.x !== startedAt.x || at.y !== startedAt.y;
    document.querySelector('.p-you')?.remove();
    if (!at) return;
    const list = JSON.stringify(at.rooms);
    if (rooms.dataset.rooms !== list) {
        rooms.dataset.rooms = list;
        rooms.replaceChildren(...at.rooms.map(({ key, name }) => new Option(name, key)));
    }
    if (at.room) rooms.value = at.room;
    const you = make(shown.el, 'g', { class: 'p-you', transform: `translate(${at.x * FOOT} ${at.y * FOOT}) rotate(${at.turn * 180 / Math.PI})` });
    make(you, 'path', { d: 'M 0 0 L 130 -75 A 150 150 0 0 1 130 75 Z' });
    make(you, 'circle', { r: 16 });
}

/** Someone walking takes the stairs: what shows the floor they go to, or null if there's no walking there, which it says. */
function onStairs(down) {
    const from = shown, to = floors[floors.indexOf(from) + (down ? -1 : 1)], where = down ? 'below' : 'above', hint = $('v-hint');
    if (to?.in3D.rooms.length) return () => {
        if (shown !== from) return false; // another floor was picked on the way
        showFloor(to);
        return true;
    };
    hint.textContent = to ? `The floor ${where} has no rooms to walk through.` : `There’s no floor ${where} these stairs.`;
    hint.hidden = false;
    startedAt = walkingAt; // until they walk on
    return null;
}

async function open3D() {
    const say = (text) => { $('v-3d-message').textContent = text; $('v-3d-message').hidden = !text; };
    say('Opening the 3D view…');
    try {
        const { openLiveView } = await import('./room3d/live.js');
        live = openLiveView($('v-stage'), plans, { onContent: (any) => say(any ? '' : 'There are no rooms to show in 3D.'), onWalk, onStairs });
        showWalkButton();
    } catch (err) {
        console.error('The 3D view did not open:', err);
        say('The 3D view didn’t open. Your browser may not allow 3D graphics.');
    }
}

// ── On paper ────────────────────────────────────────────────────────────────
async function download() {
    const button = $('v-pdf'), note = $('v-pdf-note'), name = $('v-name').textContent;
    button.disabled = true;
    note.textContent = 'Making the PDF…';
    note.hidden = false;
    try {
        const { sharedPlanPdf } = await import('./sharedPlanPdf.js');
        const pdf = await sharedPlanPdf({ name, unit, floors });
        const url = URL.createObjectURL(new Blob([pdf], { type: 'application/pdf' }));
        const file = name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 60);
        Object.assign(document.createElement('a'), { href: url, download: `${file || 'floor-plan'}.pdf` }).click();
        setTimeout(() => URL.revokeObjectURL(url), 60000); // some browsers read it only after asking where to save it
        note.hidden = true;
    } catch (err) {
        console.error('The PDF was not made:', err);
        note.textContent = 'The PDF couldn’t be made. Please try again.';
    } finally {
        button.disabled = false;
    }
}

// ── Opening it ──────────────────────────────────────────────────────────────
function show({ name, state }) {
    ({ unit, floors } = readPlan(state));
    document.title = `${name} - DecorAIt`;
    $('v-name').textContent = name;
    $('v-floors').hidden = floors.length < 2;
    $('v-floors').replaceChildren(...[...floors].reverse().map((floor) => {
        const button = Object.assign(document.createElement('button'), { type: 'button', textContent: floor.name });
        button.dataset.floor = floor.id;
        button.addEventListener('click', () => showFloor(floor));
        return button;
    }));
    $('v-message').hidden = true;
    $('v-plan').hidden = false;
    $('v-pdf').hidden = !floors.some((f) => f.walls.length || f.furniture.length || f.freeformOpenings.length || f.labels.length);
    showFloor(floors.find((f) => f.main));
    open3D();
}

async function load() {
    const message = $('v-message');
    $('v-retry').hidden = true;
    message.textContent = 'Opening the plan…';
    message.hidden = false;
    try {
        const res = id ? await fetch(`/api/shared-plans/${id}`) : { status: 404 };
        if (res.status === 404) { message.hidden = true; $('v-gone').hidden = false; return; }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        show(await res.json());
    } catch (err) {
        console.error('The plan did not open:', err);
        $('v-plan').hidden = true;
        message.hidden = false;
        message.textContent = 'The plan didn’t open. Check your connection and try again.';
        $('v-retry').hidden = false;
    }
}

new ResizeObserver(() => shown && fitWords(shown.el)).observe($('v-drawing'));
$('v-retry').addEventListener('click', load);
$('v-pdf').addEventListener('click', download);
$('v-walk').addEventListener('click', () => { if (walkingAt) live.leave(); else walkTo(); });
$('v-room').addEventListener('change', (e) => live.walkIn(e.target.value));
load();
