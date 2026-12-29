// The live 3D view beside the floor plan: one floor from above, or all of them
// stacked, turned with the mouse, a finger or the arrow keys. Walls between the camera and the rooms
// are cut down, so the inside always shows. It can also be walked through, at eye level.
// Draws only when something changes.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GUIDE_H, GUIDE_W, buildFloor, depthDown, openingsDown, pointInPolygon, releaseFloors, stairwells, storeyFt } from './scene.js';
import { footOf, namedRooms, offStairs, placeToStand, roomAt, solids, walk, walled, wayIn } from './walk.js';
import { ceilingHeight } from '../planGeometry.js';

const START = new THREE.Vector3(0.45, 1.05, 0.9).normalize(); // from the front, a little to the right
const START_STACKED = new THREE.Vector3(0.5, 0.5, 0.9).normalize(); // lower, to see in under each floor
const TURN = Math.PI / 18, ZOOM = 1.15;
const STAIRS_NEAR_FT = 6; // how close Enter takes them from
const EYE_FT = 5.25, WALK_FT_PER_S = 6, TURN_PER_S = Math.PI / 2, MOST_TILT = 1.2;
const FROM_ABOVE = '3D view of the floor plan. Arrow keys turn it, plus and minus zoom.';
const FROM_INSIDE = 'Walking through the floor plan. Up and down arrows walk, left and right turn, A and D step sideways, Enter takes stairs that are close, Escape leaves.';

const isStairs = (piece) => piece.typeId === 'stairs';

/**
 * @param {HTMLElement} host filled by the view
 * @param {() => object[]} getPlans the floors to show now, lowest first (see scene.js)
 * @param {{ onContent?: (hasAny: boolean) => void, onWalk?: (at: { x: number, y: number, turn: number, room: string|null, rooms: Array<{ key: string, name: string }>, hint: string } | null) => void, onStairs?: (down: boolean) => (() => boolean)|null }} [options]
 *   onWalk: where someone walking is now (feet, on the plan), with how to get about; or null when they've left
 *   onStairs: someone takes stairs up or down. Returns what shows that floor (false if it can't by then), or null if it can't be walked on, having said why
 * @returns {{ refresh: () => void, reset: () => void, walkIn: (roomKey?: string|null, at?: { x: number, y: number, turn: number }|null) => void, stand: (at: { x: number, y: number, turn: number }) => void, leave: () => void, ownView: () => object|null, destroy: () => void }} throws if the browser can't draw 3D
 */
export function openLiveView(host, getPlans, { onContent, onWalk, onStairs } = {}) {
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    const canvas = renderer.domElement;
    canvas.tabIndex = 0;
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', FROM_ABOVE);
    host.appendChild(canvas);

    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xffffff, 0xcfc6b8, 1.7));
    const sun = new THREE.DirectionalLight(0xfff1dc, 2);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.05;
    scene.add(sun, sun.target);

    const camera = new THREE.PerspectiveCamera(38, 1, 0.5, 4000);
    const controls = new OrbitControls(camera, canvas);
    controls.maxPolarAngle = Math.PI / 2 - 0.06; // never under the floor
    controls.minDistance = 4;

    let levels = [], moved = false, frame = 0; // the floors, as built
    const box = new THREE.Box3(); // around all of them
    /** Someone walking: where, which way and how far up they look, and the floor as they meet it. Null from above. */
    let person = null;
    const ground = new THREE.Mesh(undefined, new THREE.MeshLambertMaterial({ color: 0xc9cfc0, side: THREE.DoubleSide }));
    ground.visible = false;
    // Under a ceiling the sky does little: light from all around, and a little from one side so walls differ
    const indoors = new THREE.Group(), side = new THREE.DirectionalLight(0xffffff, 0.7);
    side.position.set(-0.5, 0.6, 1);
    indoors.add(new THREE.AmbientLight(0xffffff, 1.3), side);
    indoors.visible = false;
    scene.add(ground, indoors);

    function draw() {
        frame ||= requestAnimationFrame(() => {
            frame = 0;
            if (person) look();
            for (const w of levels.flatMap((l) => l.cut)) {
                const hidden = (camera.position.x - w.x) * w.out.x + (camera.position.z - w.z) * w.out.z > 0;
                w.full.visible = !hidden;
                w.low.visible = hidden;
            }
            renderer.render(scene, camera);
        });
    }

    /** From inside, no wall is cut away. */
    function wholeWalls({ walls }) {
        for (const { low } of walls) low.visible = false;
        return [];
    }

    /** Which walls have a room on one side only, and which way is out. */
    function outsideWalls({ walls }, rooms) {
        const cut = [];
        for (const { wall, full, low } of walls) {
            low.visible = false;
            const x = (wall.a.x + wall.b.x) / 2, y = (wall.a.y + wall.b.y) / 2;
            const length = Math.hypot(wall.b.x - wall.a.x, wall.b.y - wall.a.y);
            const nx = -(wall.b.y - wall.a.y) / length, ny = (wall.b.x - wall.a.x) / length, step = wall.thickness / 2 + 0.2;
            const [here, there] = [1, -1].map((s) => rooms.some((r) => pointInPolygon(x + nx * step * s, y + ny * step * s, r.points)));
            if (here !== there) cut.push({ full, low, x, z: y, out: here ? { x: -nx, z: -ny } : { x: nx, z: ny } });
        }
        return cut;
    }

    const eyeOf = ({ plan }) => Math.min(EYE_FT, ceilingHeight(plan.ceiling) - 0.75);

    /** What the person walking sees, as a view to render (see renderGuide), and the key of the room it's of. */
    function ownView() {
        if (!person) return null;
        const { x, y, turn, tilt, plan, boxes, wanted } = person, cos = Math.cos(turn), sin = Math.sin(turn);
        // In a doorway it's the room ahead that's seen
        const room = roomAt(plan, walk(plan, boxes, person, cos * 1.5, sin * 1.5)) || roomAt(plan, person) || roomAt(plan, walk(plan, boxes, person, -cos * 1.5, -sin * 1.5));
        // The picture has its own shape: all that's in the panel is in it, and more to the sides or above and below
        const wide = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * Math.max(camera.aspect, GUIDE_W / GUIDE_H);
        return {
            roomKey: room?.key ?? wanted,
            view: { id: 'own', kind: 'own', own: true, label: 'Your view', pos: { x, y }, look: { x: x + cos * 10, y: y + sin * 10 }, fov: THREE.MathUtils.radToDeg(2 * Math.atan(wide)), eye: eyeOf(person), tilt },
        };
    }

    /** Put the camera where the person walking is. */
    function look() {
        const { x, y, turn, tilt } = person, eye = eyeOf(person);
        camera.position.set(x, eye, y);
        camera.lookAt(x + Math.cos(turn) * Math.cos(tilt), eye + Math.sin(tilt), y + Math.sin(turn) * Math.cos(tilt));
    }

    /** They've moved or turned. */
    function went() {
        const { x, y, turn, plan, rooms } = person, touch = matchMedia('(pointer: coarse)').matches, stairs = onStairs && plan.furniture.some(isStairs);
        const hint = `Drag to look around. ${touch ? `Tap the floor${stairs ? ' or the stairs to go' : ' to walk'} there.` : stairs ? 'Click the floor or the stairs, or use the arrow keys and Enter.' : 'Click the floor or use the arrow keys to walk.'}`;
        onWalk?.({ x, y, turn, room: roomAt(plan, person)?.key ?? null, rooms, hint });
        draw();
    }

    /** The lens: natural at eye level, and wide enough in a narrow panel. */
    function setLens() {
        const across = Math.tan(THREE.MathUtils.degToRad(35));
        camera.fov = person ? THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(2 * Math.atan(across / camera.aspect)), 55, 80) : 38;
        camera.near = person ? 0.08 : 0.5;
        camera.updateProjectionMatrix();
    }

    /** Stand in a room, by its key, or else in the biggest one; at a place in it if there is one, or else in its doorway. */
    function walkIn(key, at = null) {
        stop();
        person ||= {};
        controls.enabled = false;
        canvas.setAttribute('aria-label', FROM_INSIDE);
        canvas.classList.add('is-walking');
        person.wanted = key;
        person.from = at;
        person.starting = true;
        setLens();
        refresh();
    }

    function leave() {
        if (!person) return;
        stop();
        person = null;
        controls.enabled = true;
        canvas.setAttribute('aria-label', FROM_ABOVE);
        canvas.classList.remove('is-walking');
        ground.visible = indoors.visible = moved = false;
        setLens();
        onWalk?.(null);
        refresh();
        fit(true);
    }

    /** The ground outside, with the stairs down going through it. */
    function layGround(plan) {
        const holes = ground.position.y > -depthDown(plan) ? openingsDown(plan).map((o) => o.outline) : [], key = JSON.stringify(holes);
        if (ground.userData.key === key) return;
        const at = (p) => new THREE.Vector2(p.x, p.y), shape = new THREE.Shape([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => new THREE.Vector2(x * 1000, y * 1000)));
        shape.holes = holes.map((hole) => new THREE.Path(hole.map(at)));
        ground.geometry.dispose();
        ground.geometry = new THREE.ShapeGeometry(shape).rotateX(Math.PI / 2); // plan y toward the viewer, like the rooms
        ground.userData.key = key;
    }

    /** The floor changed around the person, or they're only now on it. */
    function settle(plan) {
        if (!plan.rooms.length) { leave(); return; }
        const boxes = solids(plan), size = (r) => { const b = new THREE.Box2().setFromPoints(r.points.map((p) => new THREE.Vector2(p.x, p.y))).getSize(new THREE.Vector2()); return b.x * b.y; };
        const biggest = () => plan.rooms.reduce((a, b) => (size(b) > size(a) ? b : a));
        // Just off the stairs, just put down, or where they were
        const fresh = person.starting || person.took;
        const from = person.took ? offStairs(plan, boxes, person.took) : person.starting ? person.from : person, stay = from && placeToStand(plan, boxes, from);
        if (person.took) person.wanted = null;
        Object.assign(person, stay ? { x: stay.x, y: stay.y } : wayIn(plan, boxes, plan.rooms.find((r) => r.key === person.wanted) || biggest()));
        if (stay && fresh) person.turn = from.turn;
        if (!stay || fresh) person.tilt = (stay && from.tilt) ?? -0.12;
        Object.assign(person, { plan, boxes, rooms: namedRooms(plan), starting: false, took: null });
        indoors.visible = true;
        ground.visible = !(plan.up < 0); // a basement has none to see
        ground.position.y = -0.3 - (plan.up || 0);
        layGround(plan);
        went();
    }

    // Walking: keys held down, or on the way to where the floor was tapped
    const held = new Set();
    let going = null, walking = 0, last = 0;
    function stop() { held.clear(); going = null; cancelAnimationFrame(walking); walking = 0; }
    function keepWalking() {
        walking ||= requestAnimationFrame((now) => { last = now; walking = requestAnimationFrame(stride); });
    }
    function stride(now) {
        walking = 0;
        const seconds = Math.min(0.1, (now - last) / 1000);
        last = now;
        if (going) {
            going.done = Math.min(1, going.done + seconds / going.takes);
            const t = going.done * going.done * (3 - 2 * going.done);
            person.x = going.from.x + (going.to.x - going.from.x) * t;
            person.y = going.from.y + (going.to.y - going.from.y) * t;
            if (going.done === 1) { const { then } = going; going = null; went(); then?.(); } else went();
        } else { step(seconds); went(); }
        if (person && (going || held.size)) walking = requestAnimationFrame(stride);
    }
    /** As far as the held keys take someone in this long. */
    function step(seconds) {
        const by = (more, less) => (held.has(more) ? 1 : 0) - (held.has(less) ? 1 : 0);
        person.turn += by('right', 'left') * TURN_PER_S * seconds;
        advance(by('forward', 'back') * WALK_FT_PER_S * seconds, by('sideRight', 'sideLeft') * WALK_FT_PER_S * seconds);
    }
    function advance(ahead, side) {
        if (!ahead && !side) return;
        const cos = Math.cos(person.turn), sin = Math.sin(person.turn);
        Object.assign(person, walk(person.plan, person.boxes, person, cos * ahead - sin * side, sin * ahead + cos * side));
    }

    /** Be put down somewhere else on this floor, where there's space to stand. */
    function stand({ x, y, turn }) {
        if (!person) return;
        stop();
        Object.assign(person, { x, y, turn });
        went();
    }

    /** Go to the floor or the stairs at this point of the picture, if that's what is there. */
    function goTo(clientX, clientY) {
        const r = canvas.getBoundingClientRect(), ray = new THREE.Raycaster();
        look();
        camera.updateMatrixWorld();
        ray.setFromCamera(new THREE.Vector2((clientX - r.left) / r.width * 2 - 1, 1 - (clientY - r.top) / r.height * 2), camera);
        const shown = (o) => !o || (o.visible && shown(o.parent));
        const hit = ray.intersectObjects(levels.map((l) => l.root), true).find((h) => shown(h.object));
        for (let o = hit?.object; o; o = o.parent) if (onStairs && o.userData.piece && isStairs(o.userData.piece)) { take(o.userData.piece); return; }
        // Past the steps and down the opening, it's still the stairs that are meant
        const floorAt = onStairs && hit?.point.y < -0.35 && ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0)), new THREE.Vector3());
        const down = floorAt && openingsDown(person.plan).find((o) => pointInPolygon(floorAt.x, floorAt.z, o.outline));
        if (down) { take(down.piece); return; }
        const to = hit && Math.abs(hit.point.y) < 0.35 && placeToStand(person.plan, person.boxes, { x: hit.point.x, y: hit.point.z });
        if (to && Math.hypot(to.x - hit.point.x, to.y - hit.point.z) <= 2) glideTo(to);
    }

    /** To the foot of the stairs, and off them on the next floor. */
    function take(flight) {
        stop();
        const showNext = onStairs(flight.direction === 'down');
        if (!showNext) return;
        const go = () => { person.took = flight; if (showNext()) refresh(); else person.took = null; };
        const foot = footOf(person.plan, person.boxes, flight);
        if (foot) glideTo(foot, go);
        else go();
    }
    /** The stairs someone is close to, with no wall between. */
    function stairsNear() {
        const { plan, boxes } = person, far = (f) => { const p = footOf(plan, boxes, f); return p && !walled(boxes, person, p) ? Math.hypot(p.x - person.x, p.y - person.y) : Infinity; };
        const [nearest] = plan.furniture.filter(isStairs).map((f) => ({ f, away: far(f) })).sort((a, b) => a.away - b.away);
        return nearest?.away <= STAIRS_NEAR_FT ? nearest.f : null;
    }

    function glideTo(to, then) {
        stop();
        const from = { x: person.x, y: person.y }, far = Math.hypot(to.x - from.x, to.y - from.y);
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { Object.assign(person, { x: to.x, y: to.y }); went(); then?.(); return; }
        going = { from, to, then, done: 0, takes: Math.min(1.6, 0.35 + far / 12) };
        keepWalking();
    }

    // Dragging looks around; a tap walks
    let press = null;
    function onDown(e) {
        if (!person || press || e.button) return;
        press = { id: e.pointerId, x: e.clientX, y: e.clientY, far: 0 };
        canvas.setPointerCapture(e.pointerId);
    }
    function onMove(e) {
        if (!person || press?.id !== e.pointerId) return;
        const dx = e.clientX - press.x, dy = e.clientY - press.y;
        press.far += Math.hypot(dx, dy);
        Object.assign(press, { x: e.clientX, y: e.clientY });
        if (press.far < 6) return;
        const each = THREE.MathUtils.degToRad(camera.fov) / Math.max(1, host.clientHeight);
        person.turn -= dx * each;
        person.tilt = THREE.MathUtils.clamp(person.tilt + dy * each, -MOST_TILT, MOST_TILT);
        went();
    }
    function onUp(e) {
        if (press?.id !== e.pointerId) return;
        const tapped = press.far < 6 && e.type === 'pointerup';
        press = null;
        if (person && tapped) goTo(e.clientX, e.clientY);
    }
    function onWheel(e) {
        if (!person) return;
        e.preventDefault();
        going = null;
        advance(THREE.MathUtils.clamp(-e.deltaY / 60, -1, 1), 0);
        went();
    }

    const WALK_KEYS = { ArrowUp: 'forward', w: 'forward', ArrowDown: 'back', s: 'back', ArrowLeft: 'left', ArrowRight: 'right', a: 'sideLeft', d: 'sideRight' };
    const walkKey = (e) => WALK_KEYS[e.key.length === 1 ? e.key.toLowerCase() : e.key];
    function onWalkKey(e) {
        if (e.key === 'Enter' && onStairs) {
            e.preventDefault();
            e.stopPropagation();
            const near = !e.repeat && stairsNear();
            if (near) take(near);
            return;
        }
        const key = walkKey(e);
        if (!key && e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        if (!key) { leave(); return; }
        if (held.has(key)) return;
        going = null;
        held.add(key);
        step(0.08); // a quick press still gets somewhere
        went();
        keepWalking();
    }

    /** Bring it all into view, keeping the direction it's seen from unless `turn`. */
    function fit(turn) {
        if (person || box.isEmpty()) return;
        const stacked = levels.length > 1, ball = box.getBoundingSphere(new THREE.Sphere());
        const from = turn ? (stacked ? START_STACKED : START).clone() : camera.position.clone().sub(controls.target).normalize();
        controls.target.copy(ball.center);
        if (!stacked) controls.target.y = Math.min(2, ball.center.y);
        // Far enough back that every corner of the home is inside the picture
        const right = new THREE.Vector3(0, 1, 0).cross(from).normalize(), up = from.clone().cross(right);
        const tall = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * 0.92, wide = tall * camera.aspect;
        const { min, max } = box;
        let away = controls.minDistance;
        for (const x of [min.x, max.x]) for (const y of [min.y, max.y]) for (const z of [min.z, max.z]) {
            const corner = new THREE.Vector3(x, y, z).sub(controls.target);
            away = Math.max(away, corner.dot(from) + Math.max(Math.abs(corner.dot(right)) / wide, Math.abs(corner.dot(up)) / tall));
        }
        controls.maxDistance = Math.max(60, away * 3);
        camera.position.copy(controls.target).addScaledVector(from, away);
        controls.update();
        draw();
    }

    function refresh() {
        const plans = getPlans().map((plan, i, all) => (i ? { ...plan, below: { ceiling: all[i - 1].ceiling } } : plan)); // how far its stairs go down
        const wells = plans.map((_, i) => (i ? stairwells(plans[i - 1]) : null));
        const through = plans.map((_, i) => (plans[i + 1] ? openingsDown(plans[i + 1]).map((o) => o.outline) : null));
        const looks = (plan) => plan && [plan.rooms?.map((r) => [r.points, r.finish]), plan.walls, plan.furniture, plan.ceiling];
        const keys = plans.map((plan, i) => JSON.stringify([looks(plan), openingsDown(plan).length ? looks(plan.below) : null, wells[i], through[i], i < plans.length - 1, !!person]));
        if (keys.length === levels.length && keys.every((key, i) => key === levels[i].key)) {
            if (person) settle(plans[0]); // names may have changed
            return;
        }
        const before = levels, first = box.isEmpty(), turned = before.length > 0 && (before.length > 1) !== (plans.length > 1);
        // Only what changed is built again: a drag on one floor leaves the others
        levels = plans.map((plan, i) => {
            const same = before[i]?.key === keys[i] ? before[i] : null;
            if (same) return same;
            const level = buildFloor(plan, { open: true, under: i < plans.length - 1, wells: wells[i], seenThrough: through[i], inside: !!person });
            // Plan y runs down the page: toward the viewer here, so left and right match the plan
            level.root.scale.z = -1;
            // From inside, light comes in at the windows
            level.root.traverse((o) => { if (o.isMesh) { o.castShadow = !o.material.transparent && !(person && o.material.emissiveIntensity < 1); o.receiveShadow = true; } });
            scene.add(level.root);
            return Object.assign(level, { key: keys[i], cut: person ? wholeWalls(level) : outsideWalls(level, [...plan.rooms, ...plan.solids.map((points) => ({ points }))]) });
        });
        // Each stands on the ones below, whose ceilings may have moved
        let up = 0;
        plans.forEach((plan, i) => { levels[i].root.position.y = up; up += storeyFt(plan); });
        for (const level of before) if (!levels.includes(level)) { scene.remove(level.root); level.dispose(); }
        scene.updateMatrixWorld(true);
        box.makeEmpty();
        for (const level of levels) box.expandByObject(level.root);
        box.min.y = Math.max(box.min.y, 0); // stairs down don't make it any taller
        onContent?.(!box.isEmpty());
        const ball = box.getBoundingSphere(new THREE.Sphere());
        const r = Math.max(ball.radius, 5);
        sun.target.position.copy(ball.center);
        sun.position.copy(ball.center).add(new THREE.Vector3(-0.55, 1.5, 0.5).multiplyScalar(r));
        Object.assign(sun.shadow.camera, { left: -r, right: r, top: r, bottom: -r, near: 0.1, far: r * 4 });
        sun.shadow.camera.updateProjectionMatrix();
        if (person) { settle(plans[0]); return; }
        // Follow a growing plan until someone takes hold of the view
        if (turned) moved = false; // one floor and a stack are looked at from different heights
        if (first || !moved) fit(first || turned);
        else draw();
    }

    function resize() {
        const { clientWidth: w, clientHeight: h } = host;
        if (!w || !h) return;
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        setLens();
        if (moved || person) draw();
        else fit(false);
    }

    function onKey(e) {
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        if (person) { onWalkKey(e); return; }
        const offset = camera.position.clone().sub(controls.target);
        const at = new THREE.Spherical().setFromVector3(offset);
        if (e.key === 'ArrowLeft') at.theta -= TURN;
        else if (e.key === 'ArrowRight') at.theta += TURN;
        else if (e.key === 'ArrowUp') at.phi -= TURN / 2;
        else if (e.key === 'ArrowDown') at.phi += TURN / 2;
        else if (e.key === '+' || e.key === '=') at.radius /= ZOOM;
        else if (e.key === '-') at.radius *= ZOOM;
        else return;
        // The plan has its own use for these keys
        e.preventDefault();
        e.stopPropagation();
        moved = true;
        at.phi = THREE.MathUtils.clamp(at.phi, 0.01, controls.maxPolarAngle);
        at.radius = THREE.MathUtils.clamp(at.radius, controls.minDistance, controls.maxDistance);
        camera.position.copy(controls.target).add(offset.setFromSpherical(at));
        controls.update();
        draw();
    }

    controls.addEventListener('change', draw);
    controls.addEventListener('start', () => { moved = true; });
    canvas.addEventListener('keydown', onKey);
    canvas.addEventListener('keyup', (e) => held.delete(walkKey(e)));
    canvas.addEventListener('blur', () => held.clear());
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('webglcontextrestored', draw);
    camera.position.copy(START);
    const sizes = new ResizeObserver(resize);
    sizes.observe(host);
    resize();
    refresh();

    return {
        refresh,
        walkIn, stand, leave, ownView,
        /** Back to the start: of the room someone's in, or to seeing it all. */
        reset() {
            if (person) { stop(); walkIn(roomAt(person.plan, person)?.key ?? person.wanted); return; }
            moved = false;
            fit(true);
        },
        destroy() {
            stop();
            if (person) onWalk?.(null);
            person = null;
            ground.geometry.dispose();
            ground.material.dispose();
            cancelAnimationFrame(frame);
            sizes.disconnect();
            controls.dispose();
            for (const level of levels) level.dispose();
            releaseFloors();
            renderer.dispose();
            renderer.forceContextLoss();
            canvas.remove();
        },
    };
}
