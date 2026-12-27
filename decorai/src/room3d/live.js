// The live 3D view beside the floor plan: the whole floor from above, turned with
// the mouse, a finger or the arrow keys. Walls between the camera and the rooms
// are cut down, so the inside always shows. Draws only when something changes.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { buildFloor, pointInPolygon, releaseFloors } from './scene.js';

const START = new THREE.Vector3(0.45, 1.05, 0.9).normalize(); // from the front, a little to the right
const TURN = Math.PI / 18, ZOOM = 1.15;

/**
 * @param {HTMLElement} host filled by the view
 * @param {() => object} getPlan the plan now (see scene.js)
 * @param {{ onContent?: (hasAny: boolean) => void }} [options]
 * @returns {{ refresh: () => void, reset: () => void, destroy: () => void }} throws if the browser can't draw 3D
 */
export function openLiveView(host, getPlan, { onContent } = {}) {
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    const canvas = renderer.domElement;
    canvas.tabIndex = 0;
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', '3D view of the floor plan. Arrow keys turn it, plus and minus zoom.');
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

    let floor = null, key = '', moved = false, frame = 0;

    function draw() {
        frame ||= requestAnimationFrame(() => {
            frame = 0;
            for (const w of floor?.cut || []) {
                const hidden = (camera.position.x - w.x) * w.out.x + (camera.position.z - w.z) * w.out.z > 0;
                w.full.visible = !hidden;
                w.low.visible = hidden;
            }
            renderer.render(scene, camera);
        });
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

    /** Bring the whole floor into view, keeping the direction it's seen from unless `turn`. */
    function fit(turn) {
        if (!floor || floor.box.isEmpty()) return;
        const ball = floor.box.getBoundingSphere(new THREE.Sphere());
        const from = turn ? START.clone() : camera.position.clone().sub(controls.target).normalize();
        controls.target.copy(ball.center).setY(Math.min(2, ball.center.y));
        // Far enough back that every corner of the home is inside the picture
        const right = new THREE.Vector3(0, 1, 0).cross(from).normalize(), up = from.clone().cross(right);
        const tall = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * 0.92, wide = tall * camera.aspect;
        const { min, max } = floor.box;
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
        const plan = getPlan();
        const now = JSON.stringify([plan.rooms.map((r) => [r.points, r.finish]), plan.walls, plan.furniture]);
        if (now === key) return;
        const first = !floor || floor.box.isEmpty();
        key = now;
        if (floor) { scene.remove(floor.root); floor.dispose(); }
        floor = buildFloor(plan, { open: true });
        // Plan y runs down the page: toward the viewer here, so left and right match the plan
        floor.root.scale.z = -1;
        floor.root.traverse((o) => { if (o.isMesh) { o.castShadow = !o.material.transparent; o.receiveShadow = true; } });
        scene.add(floor.root);
        floor.cut = outsideWalls(floor, plan.rooms);
        floor.root.updateMatrixWorld(true);
        floor.box = new THREE.Box3().setFromObject(floor.root);
        onContent?.(!floor.box.isEmpty());
        const ball = floor.box.getBoundingSphere(new THREE.Sphere());
        const r = Math.max(ball.radius, 5);
        sun.target.position.copy(ball.center);
        sun.position.copy(ball.center).add(new THREE.Vector3(-0.55, 1.5, 0.5).multiplyScalar(r));
        Object.assign(sun.shadow.camera, { left: -r, right: r, top: r, bottom: -r, near: 0.1, far: r * 4 });
        sun.shadow.camera.updateProjectionMatrix();
        // Follow a growing plan until someone takes hold of the view
        if (first || !moved) fit(first);
        else draw();
    }

    function resize() {
        const { clientWidth: w, clientHeight: h } = host;
        if (!w || !h) return;
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        if (moved) draw();
        else fit(false);
    }

    function onKey(e) {
        if (e.metaKey || e.ctrlKey || e.altKey) return;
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
    canvas.addEventListener('webglcontextrestored', draw);
    camera.position.copy(START);
    const sizes = new ResizeObserver(resize);
    sizes.observe(host);
    resize();
    refresh();

    return {
        refresh,
        reset() { moved = false; fit(true); },
        destroy() {
            cancelAnimationFrame(frame);
            sizes.disconnect();
            controls.dispose();
            floor?.dispose();
            releaseFloors();
            renderer.dispose();
            renderer.forceContextLoss();
            canvas.remove();
        },
    };
}
