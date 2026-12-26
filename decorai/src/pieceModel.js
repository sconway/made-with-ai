/**
 * A piece's 3D copy in the photo (Rearrange's Rotate, src/rearrange.js):
 * reads the model file, finds the way the piece faces in the photo and how
 * big it is there, and draws it turned, wherever it's been moved to.
 *
 * Loaded only when someone rotates something: it brings three.js with it.
 *
 * The camera is taken to be level, at the photo's eye level, with an
 * ordinary lens: near enough for a preview, and for the image model, which
 * draws the real piece over it.
 */

import * as THREE from 'three';

/** Focal length, in photo widths (about 58° across). */
const FOCAL = 0.9;
/** The camera's height. Any unit: the piece is sized to match. */
const EYE = 1.3;
/** A worse match than this between the copy and the photo isn't the same piece. 0 to 1, how much of their outlines agree. */
export const MIN_MATCH = 0.45;
/** How much the shading counts for, beside the outline, in finding the way a piece faces. */
const SHADING = 0.5;

const COMPONENT = { 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const PARTS = { SCALAR: 1, VEC2: 2, VEC3: 3 };

/**
 * The one mesh and picture in a TRELLIS model file. Not a general reader:
 * three's own loads the picture in a way the site's security policy blocks.
 * @param {ArrayBuffer} buffer
 */
export function readGlb(buffer) {
    const view = new DataView(buffer);
    if (view.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67) throw new Error('not a model');
    const jsonLength = view.getUint32(12, true);
    const json = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, jsonLength)));
    const bin = 20 + jsonLength + 8;
    const read = (id) => {
        const a = json.accessors?.[id];
        const Type = COMPONENT[a?.componentType];
        const bv = json.bufferViews?.[a?.bufferView];
        if (!Type || !bv || !PARTS[a.type] || bv.byteStride) throw new Error('unreadable model');
        const from = bin + (bv.byteOffset || 0) + (a.byteOffset || 0);
        return new Type(buffer.slice(from, from + a.count * PARTS[a.type] * Type.BYTES_PER_ELEMENT));
    };
    const prim = json.meshes?.[0]?.primitives?.[0];
    if (!prim) throw new Error('empty model');
    const image = json.images?.[0];
    const iv = image && json.bufferViews[image.bufferView];
    return {
        position: read(prim.attributes.POSITION),
        uv: prim.attributes.TEXCOORD_0 == null ? null : read(prim.attributes.TEXCOORD_0),
        index: prim.indices == null ? null : read(prim.indices),
        image: iv ? { type: image.mimeType, bytes: new Uint8Array(buffer, bin + (iv.byteOffset || 0), iv.byteLength) } : null,
    };
}

/**
 * The copy's colors come out darker than the photo's. A curve (256 values)
 * that gives `from` the same spread of light and dark as `to`.
 */
export function matchCurve(from, to) {
    const a = Float32Array.from(from).sort(), b = Float32Array.from(to).sort();
    const curve = new Uint8ClampedArray(256);
    if (a.length < 50) return curve.map((_, i) => i);
    const knots = [[0, 0]];
    for (const q of [0.05, 0.25, 0.5, 0.75, 0.95]) {
        const x = a[Math.floor(q * (a.length - 1))], y = b[Math.floor(q * (b.length - 1))];
        const [lx, ly] = knots[knots.length - 1];
        if (x > lx + 1) knots.push([x, Math.max(ly, y)]);
    }
    const [lx, ly] = knots[knots.length - 1];
    knots.push([255 + 1e-3, Math.max(ly, Math.min(255, ly + (255 - lx)))]);
    let k = 0;
    for (let i = 0; i < 256; i++) {
        while (i > knots[k + 1][0]) k++;
        const [x0, y0] = knots[k], [x1, y1] = knots[k + 1];
        curve[i] = y0 + ((i - x0) / (x1 - x0)) * (y1 - y0);
    }
    return curve;
}

/** Between -180 and 180. */
export const wrapAngle = (deg) => ((((deg + 180) % 360) + 360) % 360) - 180;

/** One for all the pieces: browsers allow only a few. */
let renderer = null;
function getRenderer() {
    renderer ||= new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    return renderer;
}

function toBase64(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(s);
}

const range = (a, b, step) => { const out = []; for (let v = a; v <= b + 1e-9; v += step) out.push(v); return out; };

export class PieceModel {
    /** @param {string} dataUrl  the GLB (lib/pieceModel.js) */
    static async load(dataUrl) {
        const raw = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
        const glb = readGlb(Uint8Array.from(raw, (c) => c.charCodeAt(0)).buffer);
        const m = new PieceModel();
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(glb.position, 3));
        if (glb.uv) geometry.setAttribute('uv', new THREE.BufferAttribute(glb.uv, 2));
        if (glb.index) geometry.setIndex(new THREE.BufferAttribute(glb.index, 1));
        // Stood on the floor, turning about its middle.
        geometry.computeBoundingBox();
        const b = geometry.boundingBox, mid = b.getCenter(new THREE.Vector3());
        geometry.translate(-mid.x, -b.min.y, -mid.z);
        m.half = { x: (b.max.x - b.min.x) / 2, z: (b.max.z - b.min.z) / 2 };
        m.material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
        if (glb.image && glb.uv) {
            const img = new Image();
            img.src = `data:${glb.image.type};base64,${toBase64(glb.image.bytes)}`;
            await img.decode();
            m.skin = document.createElement('canvas');
            m.skin.width = img.naturalWidth;
            m.skin.height = img.naturalHeight;
            m.skin.getContext('2d', { willReadFrequently: true }).drawImage(img, 0, 0);
            m.material.map = new THREE.CanvasTexture(m.skin);
            m.material.map.flipY = false;
            m.material.map.colorSpace = THREE.SRGBColorSpace;
        }
        m.mesh = new THREE.Mesh(geometry, m.material);
        m.scene = new THREE.Scene();
        m.scene.add(m.mesh);
        return m;
    }

    /** Draw at W × H. x: its middle, foot: where it stands (fractions); yaw: degrees, 0 facing the camera, 90 facing right. */
    _render(W, H, { x, foot, yaw, size, baseYaw }) {
        const R = getRenderer();
        R.setSize(W, H, false);
        const f = FOCAL * W;
        const cam = new THREE.PerspectiveCamera((2 * Math.atan(H / 2 / f) * 180) / Math.PI, W / H, 0.05, 200);
        cam.setViewOffset(W, H, 0, (0.5 - this.horizon) * H, W, H);
        cam.position.set(0, EYE, 0);
        const base = (baseYaw * Math.PI) / 180;
        // `foot` is its nearest corner as it stood in the photo. The middle stays put as it turns.
        const depth = (EYE * f) / (Math.max(0.02, foot - this.horizon) * H)
            + size * (Math.abs(this.half.x * Math.sin(base)) + Math.abs(this.half.z * Math.cos(base)));
        this.mesh.scale.setScalar(size);
        this.mesh.rotation.y = (yaw * Math.PI) / 180;
        this.mesh.position.set(((x - 0.5) * W * depth) / f, 0, -depth);
        R.render(this.scene, cam);
        return R.domElement;
    }

    /**
     * Find it in the photo: the way it faces, its size and its place, by
     * comparing with its cut-out. Then match its colors.
     * @param {object} o
     * @param {HTMLCanvasElement} o.cutout  the piece alone, at the photo's shape
     * @param {HTMLCanvasElement} o.hidden  opaque where other things may be in front of it
     * @param {{ left: number, top: number, right: number, bottom: number }} o.box
     * @returns {Promise<number>} how well it matches, up to 1
     */
    async fit({ cutout, hidden, box, horizon }) {
        this.horizon = horizon;
        this.box = box;
        const read = (src, W, H) => {
            const c = document.createElement('canvas');
            c.width = W; c.height = H;
            const x = c.getContext('2d', { willReadFrequently: true });
            x.drawImage(src, 0, 0, W, H);
            return x.getImageData(0, 0, W, H).data;
        };
        const mid = (box.left + box.right) / 2, wide = box.right - box.left;
        let since = performance.now();
        /** @returns {(pose: object) => object} the pose with its score: how well outline and shading agree with the photo's */
        const judge = (W) => {
            const H = Math.round((W * cutout.height) / cutout.width);
            const want = read(cutout, W, H), skip = read(hidden, W, H);
            const c = document.createElement('canvas');
            c.width = W; c.height = H;
            const ctx = c.getContext('2d', { willReadFrequently: true });
            const light = (d, i) => d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11;
            return (pose) => {
                ctx.clearRect(0, 0, W, H);
                ctx.drawImage(this._render(W, H, { ...pose, baseYaw: pose.yaw }), 0, 0);
                const got = ctx.getImageData(0, 0, W, H).data;
                let n = 0, either = 0, sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
                for (let i = 0; i < got.length; i += 4) {
                    const a = got[i + 3] > 127, b = want[i + 3] > 127;
                    if (a && b) { const u = light(got, i), v = light(want, i); n++; sa += u; sb += v; saa += u * u; sbb += v * v; sab += u * v; }
                    if (b || (a && skip[i + 3] < 128)) either++;
                }
                if (!n) return { ...pose, score: 0, outline: 0 };
                // Where it's lighter and darker, whatever the copy's overall shade. A dark
                // chair has much the same outline from the front as from the back.
                const spread = Math.sqrt(Math.max(0, saa * n - sa * sa) * Math.max(0, sbb * n - sb * sb));
                const shading = spread > 0 ? Math.max(0, (sab * n - sa * sb) / spread) : 0;
                return { ...pose, score: (n / either) * (1 - SHADING + SHADING * shading), outline: n / either, shading };
            };
        };
        // Let the page breathe: a phone takes seconds over this.
        const breathe = async () => { if (performance.now() - since > 40) { await new Promise((r) => setTimeout(r)); since = performance.now(); } };
        const better = (a, b) => (!a || b.score > a.score ? b : a);
        const coarse = judge(200), ways = [];
        for (const yaw of range(0, 345, 15)) {
            let best = null;
            for (const x of range(mid - wide * 0.45, mid + wide * 0.45, wide * 0.15)) for (const size of [0.5, 0.65, 0.8, 1, 1.25, 1.5, 1.8]) {
                best = better(best, coarse({ yaw, x, size, foot: box.bottom }));
                await breathe();
            }
            ways.push(best);
        }
        // The likeliest ways round are each looked at closely.
        ways.sort((a, b) => b.score - a.score);
        const middle = judge(300);
        let best = null;
        for (const way of ways.slice(0, 5)) {
            const at = way;
            for (const a of [0, -1, 1]) for (const b of [0, -1, 1]) for (const c of [0, -1, 1]) for (const d of [0, -1, 1]) {
                best = better(best, middle({ yaw: at.yaw + a * 7, x: at.x + b * 0.06 * wide, size: at.size * (1 + c * 0.1), foot: at.foot + d * 0.015 }));
                await breathe();
            }
        }
        const fine = judge(400), at = best;
        best = null;
        for (const a of [0, -1, 1]) for (const b of [0, -1, 1]) for (const c of [0, -1, 1]) for (const d of [0, -1, 1]) {
            best = better(best, fine({ yaw: at.yaw + a * 3, x: at.x + b * 0.02 * wide, size: at.size * (1 + c * 0.04), foot: at.foot + d * 0.005 }));
            await breathe();
        }
        this.pose = best;
        this._matchColors(cutout, read);
        return best.outline;
    }

    _matchColors(cutout, read) {
        if (!this.skin) return;
        const W = 400, H = Math.round((W * cutout.height) / cutout.width);
        const want = read(cutout, W, H), got = read(this._render(W, H, { ...this.pose, baseYaw: this.pose.yaw }), W, H);
        const from = [[], [], []], to = [[], [], []];
        for (let i = 0; i < got.length; i += 4) {
            if (got[i + 3] < 250 || want[i + 3] < 250) continue;
            for (let k = 0; k < 3; k++) { from[k].push(got[i + k]); to[k].push(want[i + k]); }
        }
        const curves = from.map((f, k) => matchCurve(f, to[k]));
        const x = this.skin.getContext('2d');
        const d = x.getImageData(0, 0, this.skin.width, this.skin.height);
        for (let i = 0; i < d.data.length; i += 4) for (let k = 0; k < 3; k++) d.data[i + k] = curves[k][d.data[i + k]];
        x.putImageData(d, 0, 0);
        this.material.map.needsUpdate = true;
    }

    /** The way it faces after a turn, in degrees: 0 toward the camera, 90 to the right. */
    facing(turn) { return this.pose.yaw + turn; }

    /**
     * Drawn at W × H as it is after being moved and turned. The canvas is
     * shared: use it before the next draw.
     * @param {{ x: number, foot: number, scale: number }} at
     */
    draw(W, H, at, turn) {
        const { pose, box } = this;
        return this._render(Math.round(W), Math.round(H), {
            x: at.x + (pose.x - (box.left + box.right) / 2) * at.scale,
            foot: at.foot + (pose.foot - box.bottom) * at.scale,
            yaw: pose.yaw + turn, size: pose.size, baseYaw: pose.yaw,
        });
    }
}
