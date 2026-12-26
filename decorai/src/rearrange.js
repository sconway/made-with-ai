/**
 * Rearrange: drag the furniture on the photo itself. A piece is lifted out
 * of the picture as it is; it gets smaller as it goes further back, passes
 * behind what's nearer, and the place it leaves is cleared by the image
 * model in the background. One photo shows only one side of a piece, so to
 * turn it a 3D copy is made of it (src/pieceModel.js), and turned in its place.
 *
 * Apply has the model draw the pieces at their new places (lib/rearrange.js),
 * and only those pieces, and the cleared places, are taken from its picture.
 * Everything else stays the photo's own pixels.
 *
 * The arithmetic is in src/arrangeMask.js. This draws, and holds the state;
 * main.js has the toolbar and the requests.
 */

import { displayLabel, isSurface } from './segments.js';
import { imageContentRect } from './shopPieces.js';
import { editSize } from './editSize.js';
import {
    MAX_MOVES, planPieces, isLocked, completePiece, clearMask, clearedArea, drawnArea, colorDrift, driftAt,
    smoothFill, softEdge, bounds, horizonOf, floorTopOf, standsBelow, placeAt, targetBox, clipBox, boxOverlap, isChanged,
} from './arrangeMask.js';

export { MAX_MOVES };

/** Masks are worked out at this width; the photo keeps its own size. */
const WORK_WIDTH = 1000;
/** The guide's rectangles, in the order the server names them (blue, red, yellow). */
const GUIDE = ['#1e90ff', '#ff2d55', '#ffd60a'];
const ACCENT = '#1e6bff';
/** A piece just put down may be picked up again: wait this long before paying to clear its place. */
const CLEAR_DELAY = 700;
/** A turn this small (degrees) is back to how it was. */
const TURN_SNAP = 4;
/** A 3D copy made on one version is the same piece on the next if its place is this much the same. */
const SAME_PLACE = 0.5;

function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
}

function loadPicture(src) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('image load failed'));
        img.src = src;
    });
}

/** A picture's pixels at w × h. */
function pixels(img, w, h) {
    const c = makeCanvas(w, h);
    const x = c.getContext('2d', { willReadFrequently: true });
    x.imageSmoothingQuality = 'high';
    x.drawImage(img, 0, 0, w, h);
    return x.getImageData(0, 0, w, h).data;
}

/** An opacity map (0–255 per pixel) as a canvas of one color. */
function alphaCanvas(alpha, w, h, [r, g, b] = [0, 0, 0]) {
    const c = makeCanvas(w, h);
    const x = c.getContext('2d');
    const d = x.createImageData(w, h);
    for (let i = 0; i < alpha.length; i++) {
        d.data[i * 4] = r; d.data[i * 4 + 1] = g; d.data[i * 4 + 2] = b; d.data[i * 4 + 3] = alpha[i];
    }
    x.putImageData(d, 0, 0);
    return c;
}

/** Between -180 and 180. */
const wrap = (deg) => ((((deg + 180) % 360) + 360) % 360) - 180;

const union = (list, n) => {
    const out = new Uint8Array(n);
    for (const bits of list) for (let i = 0; i < n; i++) if (bits[i]) out[i] = 1;
    return out;
};

export class RoomRearranger {
    /**
     * @param {object} o
     * @param {HTMLElement} o.container  the photo's box (position: relative)
     * @param {HTMLImageElement} o.shown the picture on screen, for how it fits its box
     * @param {HTMLImageElement} o.photo the same picture, loaded for reading pixels
     * @param {Array<object>} o.segs     cleaned outlines (src/segments.js), each with `img`, its mask loaded
     * @param {(payload: object) => Promise<string>} o.clear  asks the model for the room without some pieces
     * @param {(payload: object) => Promise<{ picture: string, model: string }>} o.copy  asks for a piece's 3D copy
     * @param {object|null} [o.saved]    what an earlier visit to this version cleared and copied (kept())
     */
    constructor({ container, shown, photo, segs, clear, copy, saved = null }) {
        this.container = container;
        this.shown = shown;
        this.photo = photo;
        this.W = photo.naturalWidth;
        this.H = photo.naturalHeight;
        this.w = Math.min(WORK_WIDTH, this.W);
        this.h = Math.max(1, Math.round((this.w * this.H) / this.W));
        this._ask = clear;
        this._askCopy = copy;
        /** 3D copies made on this photo: { label, box, made: Promise<{ picture, model }> }. Outlives this editor. */
        this._copies = saved?.copies || [];
        /** The ring for turning the picked piece is out. */
        this.rotating = false;
        /** CSS px at the bottom of the box that the toolbar covers. */
        this.covered = 0;
        /** Called when the arrangement, the selection or the clearing changes. */
        this.onChange = null;
        /** Called with a sentence for the status line. */
        this.onAnnounce = null;

        this._photoPx = pixels(photo, this.w, this.h);
        this.segs = segs.filter((s) => !s.group && s.box).map((s) => {
            const d = pixels(s.img, this.w, this.h);
            const full = new Uint8Array(this.w * this.h);
            for (let i = 0; i < full.length; i++) full[i] = d[i * 4] > 127 ? 1 : 0;
            return { ...s, full };
        });
        this.pieces = planPieces(this.segs).map((p) => this._makePiece(p));
        const floors = this.segs.filter((s) => s.label === 'floor').map((s) => s.full);
        this.horizon = horizonOf({ floorTop: floors.length ? floorTopOf(union(floors, this.w * this.h), this.w, this.h) : null, pieces: this.pieces });
        this.pieces = this.pieces.filter((p) => standsBelow(p.box, this.horizon));
        this._nameTwins();

        this._history = [];
        this.selected = -1;
        this._hover = -1;
        this._drag = null;
        this.locked = false;

        /** Places the model has cleared, in order: { ids, mask, patch }. */
        this._layers = saved?.layers || [];
        this._clearing = null;
        this.clearFailed = null;

        this.canvas = document.createElement('canvas');
        this.canvas.className = 'rearrange-canvas';
        this.canvas.tabIndex = 0;
        this.canvas.setAttribute('role', 'application');
        this.canvas.setAttribute('aria-roledescription', 'photo with movable furniture');
        this.canvas.setAttribute('aria-label', `Your room. You can move: ${this.pieces.map((p) => p.name).join(', ')}. Drag a piece to move it. With the keyboard, Space picks the next piece and the arrow keys move it: up is further back. Once a piece can be turned, the [ and ] keys turn it.`);
        this.canvas.arranger = this; // for tests and tooling
        container.appendChild(this.canvas);
        this._bind();
        this._resize = new ResizeObserver(() => this._redraw());
        this._resize.observe(container);
        this._redraw();
    }

    /** What this visit cleared and copied, to give back to the next one on the same version. */
    kept() { return { layers: this._layers, copies: this._copies }; }

    // ── Pieces ──────────────────────────────────────────────────────────

    _makePiece({ id, label, members }) {
        const own = union(this.segs.filter((s) => members.includes(s.id)).map((s) => s.full), this.w * this.h);
        const { x0, y0, x1, y1 } = bounds(own, this.w, this.h) || { x0: 0, y0: 0, x1: 1, y1: 1 };
        const box = { left: x0 / this.w, top: y0 / this.h, right: x1 / this.w, bottom: y1 / this.h };
        const e = 0.008;
        return {
            id, label, members, own, box,
            name: displayLabel({ label }),
            loaded: members.length > 1,
            // Runs off the photo: the model has to make up the rest of it.
            cut: box.left < e || box.right > 1 - e || box.bottom > 1 - e,
            from: { x: (box.left + box.right) / 2, foot: box.bottom, scale: 1 },
            at: { x: (box.left + box.right) / 2, foot: box.bottom, scale: 1 },
            /** Degrees from how it stood in the photo; 0 is the photo's own picture of it. */
            turn: 0,
            /** Its 3D copy: null, or { state: 'making'|'ready'|'failed', model, picture }. */
            copy: null,
        };
    }

    /** Two chairs are "Chair 1" and "Chair 2", left to right. */
    _nameTwins() {
        const by = new Map();
        for (const p of this.pieces) by.set(p.name, [...(by.get(p.name) || []), p]);
        for (const [name, list] of by) {
            if (list.length > 1) list.sort((a, b) => a.from.x - b.from.x).forEach((p, i) => { p.name = `${name} ${i + 1}`; });
        }
    }

    /** The piece's finished mask and its cut-out, made when first needed. */
    _shape(p) {
        if (p.mask) return p;
        const others = union(this.segs.filter((s) => !p.members.includes(s.id)).map((s) => s.full), this.w * this.h);
        p.mask = completePiece(p.own, others, this.w, this.h, p.label);
        p.cutout = makeCanvas(this.W, this.H);
        const x = p.cutout.getContext('2d');
        x.imageSmoothingQuality = 'high';
        x.drawImage(alphaCanvas(softEdge(p.mask, this.w, this.h, 1), this.w, this.h), 0, 0, this.W, this.H);
        x.globalCompositeOperation = 'source-in';
        x.drawImage(this.photo, 0, 0, this.W, this.H);
        return p;
    }

    changed(p) { return isChanged(p.box, p.at, p.turn); }
    changedPieces() { return this.pieces.filter((p) => this.changed(p)); }
    hasMoves() { return this.pieces.some((p) => this.changed(p)); }
    canUndo() { return this._history.length > 0; }
    get selectedPiece() { return this.pieces[this.selected] || null; }

    _snapshot() { return this.pieces.map((p) => ({ at: { ...p.at }, turn: p.turn })); }
    _remember(shot = this._snapshot()) { this._history.push(shot); if (this._history.length > 50) this._history.shift(); }
    _changed() {
        this._room = null;
        this._redraw();
        this._scheduleClear();
        this.onChange?.();
    }

    undo() {
        const last = this._history.pop();
        if (!last || this.locked) return;
        last.forEach((s, i) => { this.pieces[i].at = { ...s.at }; this.pieces[i].turn = s.turn; });
        this._changed();
    }

    reset() {
        if (!this.hasMoves() || this.locked) return;
        this._remember();
        for (const p of this.pieces) { p.at = { ...p.from }; p.turn = 0; }
        this._changed();
    }

    // ── Turning ─────────────────────────────────────────────────────────

    get canTurn() { return this.selectedPiece?.copy?.state === 'ready'; }

    /** Make the picked piece's 3D copy, unless there is one. A minute or so; other pieces can be moved meanwhile. */
    async makeCopy(p = this.selectedPiece) {
        if (!p || this.locked || p.copy?.state === 'making' || p.copy?.state === 'ready' || !this._mayChange(p)) return;
        p.copy = { state: 'making' };
        this.onChange?.();
        let entry = this._copies.find((c) => c.label === p.label && boxOverlap(c.box, p.box) > SAME_PLACE);
        try {
            if (!entry) {
                entry = {
                    label: p.label,
                    box: p.box,
                    made: this._askCopy({ piece: { label: p.label, loaded: p.loaded, cut: p.cut }, close: this._closeUp(p, { square: true }), cutout: this._closeUp(p, { alone: true }) })
                        .then(async ({ picture, model }) => ({ model, picture: await this._asJpeg(picture) })),
                };
                this._copies.push(entry);
            }
            const [{ PieceModel, MIN_MATCH }, made] = await Promise.all([import('./pieceModel.js'), entry.made]);
            if (this._destroyed) return;
            const model = await PieceModel.load(made.model);
            const others = union(this.segs.filter((s) => !p.members.includes(s.id)).map((s) => s.full), this.w * this.h);
            const match = await model.fit({
                cutout: this._shape(p).cutout, box: p.box, horizon: this.horizon,
                hidden: alphaCanvas(others.map((v) => v * 255), this.w, this.h),
            });
            if (match < MIN_MATCH) throw new Error(`the copy doesn't match the piece (${match.toFixed(2)})`);
            p.copy = { state: 'ready', model, picture: made.picture };
        } catch (err) {
            console.warn('[rearrange] 3D copy:', err?.message || err);
            this._copies.splice(0, this._copies.length, ...this._copies.filter((c) => c !== entry));
            p.copy = { state: 'failed', status: err?.status };
        }
        if (this._destroyed) return;
        this._redraw();
        this.onChange?.();
        if (p.copy.state === 'ready' && p !== this.selectedPiece) this.onAnnounce?.(`${p.name} is ready to turn. Tap it.`);
    }

    /** Turn the picked piece to this many degrees from how it stood in the photo. */
    turnTo(deg, { remember = true } = {}) {
        const p = this.selectedPiece;
        if (!this.canTurn || this.locked || !this._mayChange(p)) return false;
        const turn = wrap(deg);
        if (remember) this._remember();
        p.turn = Math.abs(turn) < TURN_SNAP ? 0 : turn;
        if (remember) this._changed();
        return true;
    }

    /** Show or put away the ring. `covered`: CSS px of the box under the toolbar. */
    setRotating(on, covered = 0) {
        if (on === this.rotating && covered === this.covered) return;
        this.rotating = on;
        this.covered = covered;
        this._redraw();
    }

    /** The ring round the picked piece's foot, in CSS px of the box. Its knob is where the front of the piece points. */
    _ring() {
        const p = this.selectedPiece;
        if (!this.rotating || !this.canTurn || this.locked) return null;
        const v = this._view();
        // By its size in the photo, so the ring keeps still while the piece turns.
        const wide = Math.max((p.box.right - p.box.left) * v.width, (p.box.bottom - p.box.top) * v.height) * p.at.scale;
        const rx = Math.min(v.cw / 2 - 20, Math.max(58, Math.min(150, wide * 0.6))), ry = rx * 0.42;
        const inside = (n, lo, hi) => Math.max(lo, Math.min(Math.max(lo, hi), n));
        const cx = inside(v.left + p.at.x * v.width, rx + 18, v.cw - rx - 18);
        const cy = inside(v.top + p.at.foot * v.height - ry * 0.5, ry + 18, v.ch - this.covered - ry - 18);
        const a = (p.copy.model.facing(p.turn) * Math.PI) / 180;
        return { cx, cy, rx, ry, kx: cx + rx * Math.sin(a), ky: cy + ry * Math.cos(a) };
    }

    _drawRing(ctx) {
        const r = this._ring();
        if (!r) return;
        ctx.save();
        ctx.beginPath();
        ctx.ellipse(r.cx, r.cy, r.rx, r.ry, 0, 0, Math.PI * 2);
        ctx.lineWidth = 7; ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.stroke();
        ctx.lineWidth = 3; ctx.strokeStyle = ACCENT; ctx.stroke();
        ctx.beginPath();
        ctx.arc(r.kx, r.ky, 14, 0, Math.PI * 2);
        ctx.fillStyle = ACCENT; ctx.fill();
        ctx.lineWidth = 3; ctx.strokeStyle = '#fff'; ctx.stroke();
        // Two small arrowheads: it goes both ways.
        ctx.fillStyle = '#fff';
        for (const d of [-1, 1]) { ctx.beginPath(); ctx.moveTo(r.kx + d * 9, r.ky); ctx.lineTo(r.kx + d * 3, r.ky - 5); ctx.lineTo(r.kx + d * 3, r.ky + 5); ctx.fill(); }
        ctx.restore();
    }

    /** Where the ring's knob is on the page, for tests and tooling. */
    knobPoint() {
        const r = this._ring(), b = this.canvas.getBoundingClientRect();
        return r && { x: b.left + r.kx, y: b.top + r.ky, cx: b.left + r.cx, cy: b.top + r.cy, rx: r.rx, ry: r.ry };
    }

    /** Which pixels a turned piece covers, small, and its box (fractions). */
    _turned(p) {
        const key = [p.at.x, p.at.foot, p.turn].join();
        if (p.outline?.key === key) return p.outline;
        const w = Math.round(this.w / 2), h = Math.round(this.h / 2);
        const d = pixels(p.copy.model.draw(w, h, p.at, p.turn), w, h);
        const bits = Uint8Array.from({ length: w * h }, (_, i) => (d[i * 4 + 3] > 127 ? 1 : 0));
        const b = bounds(bits, w, h) || { x0: 0, y0: 0, x1: 1, y1: 1 };
        p.outline = { key, bits, w, h, box: { left: b.x0 / w, top: b.y0 / h, right: b.x1 / w, bottom: b.y1 / h } };
        return p.outline;
    }

    /** The box a piece takes up now (fractions of the photo). */
    _placed(p) { return p.turn ? this._turned(p).box : targetBox(p.box, p.at); }

    async _asJpeg(url) {
        const img = await loadPicture(url);
        const c = makeCanvas(img.naturalWidth, img.naturalHeight);
        c.getContext('2d').drawImage(img, 0, 0);
        return c.toDataURL('image/jpeg', 0.93);
    }

    /** One Apply changes at most MAX_MOVES pieces. */
    _mayChange(p) {
        if (this.changed(p) || this.changedPieces().length < MAX_MOVES) return true;
        this.onAnnounce?.(`Up to ${MAX_MOVES} pieces at a time. Apply these first, then move more.`);
        return false;
    }

    _select(i) {
        if (i === this.selected) return;
        this.selected = i;
        this._redraw();
        this.onChange?.();
    }

    /** Nothing can be changed while Apply is running. */
    setLocked(on) {
        this.locked = on;
        this._drag = null;
        this.canvas.style.cursor = on ? 'progress' : 'default';
        this._redraw();
    }

    // ── The cleared room ────────────────────────────────────────────────

    _isCleared(p) { return this._layers.some((l) => l.ids.includes(p.id)); }
    _toClear() { return this.changedPieces().filter((p) => !this._isCleared(p)); }
    /** Is some moved piece's old place still waiting to be cleared? */
    clearingPieces() { return this._toClear(); }

    /** What must not be touched while these pieces are cleared. */
    _lockedFor(pieces) {
        const mine = new Set(pieces.flatMap((p) => p.members));
        const gone = new Set(this.pieces.filter((p) => this._isCleared(p) && this.changed(p)).flatMap((p) => p.members));
        return union(this.segs.filter((s) => !mine.has(s.id) && !gone.has(s.id) && isLocked(s.label)).map((s) => s.full), this.w * this.h);
    }

    _scheduleClear() {
        clearTimeout(this._clearTimer);
        if (!this._toClear().length || this._clearing) return;
        this._clearTimer = setTimeout(() => this._clearNow().catch(() => {}), CLEAR_DELAY);
    }

    /** Clear every place that needs it. One request at a time; what moved meanwhile goes in the next. */
    async _clearNow() {
        clearTimeout(this._clearTimer);
        if (this._clearing) return this._clearing;
        const pieces = this._toClear();
        if (!pieces.length || this._destroyed) return undefined;
        this.clearFailed = null;
        this._clearing = (async () => {
            const { w, h } = this;
            const locked = this._lockedFor(pieces);
            const before = this._layers.length ? union(this._layers.map((l) => l.mask), w * h) : null;
            const asked = union(pieces.map((p) => clearMask(this._shape(p).mask, locked, w, h, before)), w * h);
            // The room as it is now, without what's been cleared already.
            const room = this._base(new Set(this.changedPieces().map((p) => p.id)));
            const size = editSize(this.W, this.H);
            const [mw, mh] = size.split('x').map(Number);
            const photo = makeCanvas(mw, mh);
            const px = photo.getContext('2d');
            px.imageSmoothingQuality = 'high';
            px.drawImage(room, 0, 0, mw, mh);
            const marked = makeCanvas(mw, mh);
            const mx = marked.getContext('2d');
            mx.drawImage(photo, 0, 0);
            mx.drawImage(alphaCanvas(Uint8ClampedArray.from(asked, (v) => (v ? 130 : 0)), w, h, [255, 0, 60]), 0, 0, mw, mh);
            const url = await this._ask({
                size,
                photo: photo.toDataURL('image/jpeg', 0.95),
                marked: marked.toDataURL('image/jpeg', 0.95),
                pieces: pieces.map((p) => ({ label: p.label, loaded: p.loaded })),
            });
            const made = await loadPicture(url);
            const madePx = pixels(made, w, h), roomPx = pixels(room, w, h);
            const mask = clearedArea(roomPx, madePx, asked, locked, w, h);
            const patch = makeCanvas(this.W, this.H);
            this._blend(patch, made, mask, colorDrift(roomPx, madePx, mask, w, h), 2);
            this._layers.push({ ids: pieces.map((p) => p.id), mask, patch });
            this._room = null;
        })();
        this.onChange?.();
        try {
            await this._clearing;
        } catch (err) {
            this.clearFailed = err;
            throw err;
        } finally {
            this._clearing = null;
            if (!this._destroyed) {
                this._redraw();
                this.onChange?.();
                if (!this.clearFailed) this._scheduleClear();
            }
        }
        return undefined;
    }

    /** Resolves once every moved piece's old place is clear. Rejects if it can't be. */
    async whenCleared() {
        while (this._toClear().length && !this._destroyed) await this._clearNow();
    }

    /**
     * Put part of the model's picture, its colors matched to the photo's, on
     * a canvas of the photo's size.
     */
    _blend(canvas, made, mask, drift, feather) {
        const { w, h, W, H } = this;
        const b = bounds(mask, w, h);
        if (!b) return;
        const alpha = softEdge(mask, w, h, feather);
        const k = W / w, ky = H / h;
        const X0 = Math.floor(b.x0 * k), Y0 = Math.floor(b.y0 * ky), bw = Math.min(W, Math.ceil(b.x1 * k)) - X0, bh = Math.min(H, Math.ceil(b.y1 * ky)) - Y0;
        const c = makeCanvas(bw, bh);
        const x = c.getContext('2d', { willReadFrequently: true });
        x.imageSmoothingQuality = 'high';
        x.drawImage(made, -X0, -Y0, W, H);
        const px = x.getImageData(0, 0, bw, bh);
        const d = [0, 0, 0];
        for (let j = 0; j < bh; j++) {
            const wy = Math.min(h - 1, Math.max(0, (Y0 + j + 0.5) / ky - 0.5)), y0 = wy | 0, y1 = Math.min(h - 1, y0 + 1), fy = wy - y0;
            for (let i = 0; i < bw; i++) {
                const wx = Math.min(w - 1, Math.max(0, (X0 + i + 0.5) / k - 0.5)), x0 = wx | 0, x1 = Math.min(w - 1, x0 + 1), fx = wx - x0;
                const a = (alpha[y0 * w + x0] * (1 - fx) + alpha[y0 * w + x1] * fx) * (1 - fy) + (alpha[y1 * w + x0] * (1 - fx) + alpha[y1 * w + x1] * fx) * fy;
                const o = (j * bw + i) * 4;
                if (a < 0.5) { px.data[o + 3] = 0; continue; }
                driftAt(drift, wx, wy, d);
                px.data[o] += d[0]; px.data[o + 1] += d[1]; px.data[o + 2] += d[2];
                px.data[o + 3] = a;
            }
        }
        x.putImageData(px, 0, 0);
        canvas.getContext('2d').drawImage(c, X0, Y0);
    }

    /**
     * The photo with the places of the pieces in `gone` cleared (as far as
     * they have been), at the photo's size. A piece cleared earlier but back
     * where it was is the photo's own pixels again.
     */
    _base(gone) {
        const { w, h, W, H } = this;
        const out = makeCanvas(W, H);
        const x = out.getContext('2d');
        x.drawImage(this.photo, 0, 0, W, H);
        const used = this._layers.filter((l) => l.ids.some((id) => gone.has(id)));
        for (const l of used) x.drawImage(l.patch, 0, 0);
        const back = this.pieces.filter((p) => !gone.has(p.id) && used.some((l) => l.ids.includes(p.id)));
        if (!back.length) return out;
        const left = this.pieces.filter((p) => gone.has(p.id));
        const nothing = new Uint8Array(w * h);
        const places = union(left.map((p) => clearMask(this._shape(p).mask, nothing, w, h)), w * h);
        const own = union(back.map((p) => this._shape(p).mask), w * h);
        const keep = union(back.map((p) => clearMask(this._shape(p).mask, nothing, w, h)).concat(used.map((l) => l.mask)), w * h);
        for (let i = 0; i < keep.length; i++) if (places[i] && !own[i]) keep[i] = 0;
        const orig = makeCanvas(W, H);
        const o = orig.getContext('2d');
        o.drawImage(alphaCanvas(softEdge(keep, w, h, 1), w, h), 0, 0, W, H);
        o.globalCompositeOperation = 'source-in';
        o.drawImage(this.photo, 0, 0, W, H);
        x.drawImage(orig, 0, 0);
        return out;
    }

    /** The room under the pieces being moved: cleared, or a blur of what's around where it isn't yet. */
    _roomCanvas() {
        const key = this.changedPieces().map((p) => p.id).join();
        if (this._room && this._roomKey === key) return this._room;
        const gone = new Set(this.changedPieces().map((p) => p.id));
        const room = this._base(gone);
        const waiting = this._toClear();
        if (waiting.length) {
            const { w, h } = this;
            const mask = union(waiting.map((p) => clearMask(this._shape(p).mask, this._lockedFor(waiting), w, h)), w * h);
            const fill = smoothFill(pixels(room, w, h), mask, w, h);
            const small = makeCanvas(fill.w, fill.h);
            const s = small.getContext('2d');
            const d = s.createImageData(fill.w, fill.h);
            for (let c = 0; c < fill.w * fill.h; c++) { for (let k = 0; k < 3; k++) d.data[c * 4 + k] = fill.data[c * 3 + k]; d.data[c * 4 + 3] = 255; }
            s.putImageData(d, 0, 0);
            const blur = makeCanvas(w, h);
            const b = blur.getContext('2d');
            b.drawImage(alphaCanvas(softEdge(mask, w, h, 4), w, h), 0, 0);
            b.globalCompositeOperation = 'source-in';
            b.imageSmoothingQuality = 'high';
            b.drawImage(small, 0, 0, fill.w * fill.step, fill.h * fill.step);
            room.getContext('2d').drawImage(blur, 0, 0, this.W, this.H);
        }
        this._room = room;
        this._roomKey = key;
        return room;
    }

    // ── On screen ───────────────────────────────────────────────────────

    /** Where the picture is in its box, in CSS px. */
    _view() {
        const cw = this.container.clientWidth, ch = this.container.clientHeight;
        return { cw, ch, ...imageContentRect(cw, ch, this.W, this.H, getComputedStyle(this.shown).objectFit) };
    }

    /** Draw a piece's cut-out where it is now, in a space where the picture is vw × vh. */
    _drawAt(ctx, p, vw, vh, alpha = 1) {
        this._shape(p);
        const { at, box } = p;
        const s = at.scale;
        ctx.globalAlpha = alpha;
        if (p.turn) {
            // As sharp as the canvas it's going on.
            const k = Math.abs(ctx.getTransform().a) || 1;
            ctx.drawImage(p.copy.model.draw(vw * k, vh * k, at, p.turn), 0, 0, vw, vh);
            ctx.globalAlpha = 1;
            return;
        }
        ctx.drawImage(p.cutout, (at.x - ((box.left + box.right) / 2) * s) * vw, (at.foot - box.bottom * s) * vh, vw * s, vh * s);
        ctx.globalAlpha = 1;
    }

    _redraw() {
        if (this._destroyed) return;
        const v = this._view();
        if (!v.cw || !v.ch) return;
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const cv = this.canvas;
        if (cv.width !== Math.round(v.cw * dpr) || cv.height !== Math.round(v.ch * dpr)) {
            cv.width = Math.round(v.cw * dpr);
            cv.height = Math.round(v.ch * dpr);
        }
        const ctx = cv.getContext('2d');
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, v.cw, v.ch);
        ctx.save();
        ctx.beginPath();
        ctx.rect(v.left, v.top, v.width, v.height);
        ctx.clip();
        ctx.translate(v.left, v.top);
        ctx.imageSmoothingQuality = 'high';
        const moved = this.changedPieces();
        ctx.drawImage(this._roomCanvas(), 0, 0, v.width, v.height);

        // Back to front. A piece that hasn't moved is in the room already: it's
        // only drawn again over something moved behind it.
        const farthest = Math.min(...moved.map((p) => p.at.foot));
        const order = this.pieces.filter((p) => moved.includes(p) || (moved.length && p.at.foot > farthest)).sort((a, b) => a.at.foot - b.at.foot);
        for (const p of order) {
            if (moved.includes(p)) this._shadow(ctx, p, v);
            this._drawAt(ctx, p, v.width, v.height);
        }
        const hover = this.pieces[this._hover];
        if (hover && hover !== this.selectedPiece && !this.locked) this._outline(ctx, hover, v, 'rgba(255,255,255,0.9)', 2);
        if (this.selectedPiece && !this.locked) this._outline(ctx, this.selectedPiece, v, ACCENT, 2.5);
        if (this.locked) { ctx.fillStyle = 'rgba(255,255,255,0.28)'; ctx.fillRect(0, 0, v.width, v.height); }
        ctx.restore();
        this._drawRing(ctx);
    }

    _shadow(ctx, p, v) {
        const b = this._placed(p), w = (b.right - b.left) * v.width;
        const cy = b.bottom * v.height - 2, rx = w * 0.5, ry = Math.max(3, w * 0.045);
        ctx.save();
        ctx.translate(((b.left + b.right) / 2) * v.width, cy);
        ctx.scale(1, ry / rx);
        const g = ctx.createRadialGradient(0, 0, rx * 0.3, 0, 0, rx);
        g.addColorStop(0, 'rgba(0,0,0,0.32)');
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(0, 0, rx, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
    }

    /** A line around the piece's own shape. */
    _outline(ctx, p, v, color, width) {
        this._shape(p);
        if (p.turn) { this._outlineTurned(ctx, p, v, color, width); return; }
        if (!p.glow || p.glowColor !== color) {
            const c = makeCanvas(this.w, this.h);
            const x = c.getContext('2d');
            x.drawImage(p.cutout, 0, 0, this.w, this.h);
            x.globalCompositeOperation = 'source-in';
            x.fillStyle = color;
            x.fillRect(0, 0, this.w, this.h);
            p.glow = c;
            p.glowColor = color;
        }
        const line = makeCanvas(v.width, v.height);
        const x = line.getContext('2d');
        const { at, box } = p, s = at.scale;
        const left = (at.x - ((box.left + box.right) / 2) * s) * v.width, top = (at.foot - box.bottom * s) * v.height;
        for (let k = 0; k < 16; k++) {
            const t = (k / 16) * Math.PI * 2;
            x.drawImage(p.glow, left + Math.cos(t) * width, top + Math.sin(t) * width, v.width * s, v.height * s);
        }
        x.globalCompositeOperation = 'destination-out';
        x.drawImage(p.glow, left, top, v.width * s, v.height * s);
        ctx.drawImage(line, 0, 0);
    }

    _outlineTurned(ctx, p, v, color, width) {
        const solid = makeCanvas(v.width, v.height);
        const s = solid.getContext('2d');
        s.drawImage(p.copy.model.draw(v.width, v.height, p.at, p.turn), 0, 0, solid.width, solid.height);
        s.globalCompositeOperation = 'source-in';
        s.fillStyle = color;
        s.fillRect(0, 0, solid.width, solid.height);
        const line = makeCanvas(v.width, v.height);
        const x = line.getContext('2d');
        for (let k = 0; k < 16; k++) x.drawImage(solid, Math.cos((k / 8) * Math.PI) * width, Math.sin((k / 8) * Math.PI) * width);
        x.globalCompositeOperation = 'destination-out';
        x.drawImage(solid, 0, 0);
        ctx.drawImage(line, 0, 0);
    }

    // ── Moving things ───────────────────────────────────────────────────

    /** A pointer's place on the picture, in fractions of it. */
    _point(e) {
        const r = this.canvas.getBoundingClientRect();
        const v = this._view();
        const k = r.width / v.cw || 1;
        return { x: ((e.clientX - r.left) / k - v.left) / v.width, y: ((e.clientY - r.top) / k - v.top) / v.height };
    }

    /** The piece under a point, the nearest to the camera first; or, just missing (between thin legs), the one beside it. */
    _hit(pt) {
        const order = this.pieces.map((p, i) => i).sort((a, b) => this.pieces[b].at.foot - this.pieces[a].at.foot);
        const on = (p, x, y) => x >= 0 && y >= 0 && x < 1 && y < 1 && !!(p.mask || p.own)[Math.floor(y * this.h) * this.w + Math.floor(x * this.w)];
        const v = this._view();
        for (const reach of [0, 8, 16]) {
            for (const i of order) {
                const p = this.pieces[i];
                const { at, box } = p;
                for (let k = 0; k < (reach ? 12 : 1); k++) {
                    const t = (k / 12) * Math.PI * 2;
                    if (p.turn) {
                        const o = this._turned(p), px = Math.floor((pt.x + (Math.cos(t) * reach) / v.width) * o.w), py = Math.floor((pt.y + (Math.sin(t) * reach) / v.height) * o.h);
                        if (px >= 0 && py >= 0 && px < o.w && py < o.h && o.bits[py * o.w + px]) return i;
                        continue;
                    }
                    // Back to where it was in the photo.
                    const x = (pt.x + (Math.cos(t) * reach) / v.width - at.x) / at.scale + (box.left + box.right) / 2;
                    const y = (pt.y + (Math.sin(t) * reach) / v.height - at.foot) / at.scale + box.bottom;
                    if (on(p, x, y)) return i;
                }
            }
        }
        return -1;
    }

    /** Where a piece is on the page, for tests and tooling. */
    screenPoint(name) {
        const p = this.pieces.find((q) => q.name === name);
        if (!p) return null;
        const r = this.canvas.getBoundingClientRect(), v = this._view();
        const h = (p.box.bottom - p.box.top) * p.at.scale;
        return { x: r.left + v.left + p.at.x * v.width, y: r.top + v.top + (p.at.foot - h * 0.55) * v.height, width: v.width, height: v.height };
    }

    /** Is the pointer on the ring's knob (or the ring itself)? */
    _grabRing(e) {
        const r = this._ring();
        if (!r) return null;
        const b = this.canvas.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top;
        const near = Math.abs(Math.hypot((x - r.cx) / r.rx, (y - r.cy) / r.ry) - 1) * r.ry < 9;
        if (Math.hypot(x - r.kx, y - r.ky) > 28 && !near) return null;
        // Turning moves the ring a little: the angle is always taken from where it was grabbed.
        return { ...r, angle: this._ringAngle(e, r) };
    }

    _ringAngle(e, r) {
        const b = this.canvas.getBoundingClientRect();
        return (Math.atan2((e.clientX - b.left - r.cx) / r.rx, (e.clientY - b.top - r.cy) / r.ry) * 180) / Math.PI;
    }

    _soon() {
        if (!this._frame) this._frame = requestAnimationFrame(() => { this._frame = 0; this._redraw(); });
    }

    _bind() {
        const cv = this.canvas;
        cv.addEventListener('pointerdown', (e) => {
            if (e.button !== 0 || this.locked) return;
            e.preventDefault();
            e.stopPropagation();
            cv.focus({ preventScroll: true });
            const turning = this._grabRing(e);
            if (turning) {
                this._drag = { id: e.pointerId, before: this._snapshot(), turning, from: this.selectedPiece.turn, moved: false };
                cv.style.cursor = 'grabbing';
                cv.setPointerCapture?.(e.pointerId);
                return;
            }
            const pt = this._point(e);
            const i = this._hit(pt);
            this._select(i);
            if (i < 0) return;
            const p = this.pieces[i];
            this._drag = { id: e.pointerId, before: this._snapshot(), cx: e.clientX, cy: e.clientY, dx: pt.x - p.at.x, dy: pt.y - p.at.foot, moved: false };
            cv.setPointerCapture?.(e.pointerId);
        });
        cv.addEventListener('pointermove', (e) => {
            if (this.locked) return;
            const d = this._drag;
            if (!d || d.id !== e.pointerId) {
                const over = this._grabRing(e) ? -1 : this._hit(this._point(e));
                cv.style.cursor = over >= 0 || this._grabRing(e) ? 'grab' : 'default';
                if (over !== this._hover) { this._hover = over; this._redraw(); }
                return;
            }
            if (d.turning) {
                if (!this.turnTo(d.from + this._ringAngle(e, d.turning) - d.turning.angle, { remember: false })) { this._drag = null; return; }
                d.moved = true;
                this.onTurn?.(this.selectedPiece.turn);
                this._soon();
                return;
            }
            const p = this.selectedPiece;
            if (!d.moved) {
                if (Math.hypot(e.clientX - d.cx, e.clientY - d.cy) < 5) return;
                if (!this._mayChange(p)) { this._drag = null; return; }
                d.moved = true;
                cv.style.cursor = 'grabbing';
            }
            const pt = this._point(e);
            p.at = placeAt(p.box, { x: pt.x - d.dx, foot: pt.y - d.dy }, this.horizon);
            this._soon();
        });
        const end = (e) => {
            const d = this._drag;
            if (!d || d.id !== e.pointerId) return;
            this._drag = null;
            cv.style.cursor = 'grab';
            if (!d.moved) return;
            this._remember(d.before);
            this._changed();
        };
        cv.addEventListener('pointerup', end);
        cv.addEventListener('pointercancel', end);
        cv.addEventListener('pointerleave', () => { if (this._hover >= 0 && !this._drag) { this._hover = -1; this._redraw(); } });
        // The photo under it is a compare slider and a tap-to-select editor.
        cv.addEventListener('click', (e) => e.stopPropagation());
        cv.addEventListener('keydown', (e) => {
            if (this.locked) return;
            if (e.key === ' ' || e.key === 'Enter') {
                e.preventDefault();
                if (!this.pieces.length) return;
                this._select((this.selected + 1) % this.pieces.length);
                return;
            }
            if ((e.key === '[' || e.key === ']') && this.canTurn) {
                e.preventDefault();
                this.turnTo(this.selectedPiece.turn + (e.key === ']' ? 15 : -15));
                return;
            }
            const step = e.shiftKey ? 0.05 : 0.01;
            const move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
            const p = this.selectedPiece;
            if (!move || !p) return;
            e.preventDefault();
            if (!this._mayChange(p)) return;
            this._remember();
            p.at = placeAt(p.box, { x: p.at.x + move[0], foot: p.at.foot + move[1] }, this.horizon);
            this._changed();
        });
    }

    // ── Apply ───────────────────────────────────────────────────────────

    /**
     * What to send, once whenCleared() has resolved, and how to put a
     * picture that comes back into the photo.
     * @returns {{ payload: object, names: string[], copies: object[], finish: (url: string) => Promise<{ url: string, share: number }> }}
     *   share: how much of the emptiest target the model filled (0: a piece is missing)
     */
    job() {
        const { w, h, W, H } = this;
        const pieces = this.changedPieces();
        const room = this._base(new Set(pieces.map((p) => p.id)));
        const size = editSize(W, H);
        const [mw, mh] = size.split('x').map(Number);
        const clean = makeCanvas(mw, mh);
        const c = clean.getContext('2d');
        c.imageSmoothingQuality = 'high';
        c.drawImage(room, 0, 0, mw, mh);
        const guide = makeCanvas(mw, mh);
        const g = guide.getContext('2d');
        g.imageSmoothingQuality = 'high';
        g.drawImage(clean, 0, 0);
        // Back to front, what hasn't moved over what's behind it: a 3D copy is solid, and would hide it.
        const farthest = Math.min(...pieces.map((p) => p.at.foot));
        for (const p of this.pieces.filter((q) => pieces.includes(q) || q.at.foot > farthest).sort((a, b) => a.at.foot - b.at.foot)) {
            this._drawAt(g, p, mw, mh, pieces.includes(p) && !p.turn ? 0.65 : 1);
        }
        const line = Math.max(3, Math.round(mw * 0.0033));
        const targets = pieces.map((p, i) => {
            const b = clipBox(this._placed(p));
            // A 3D copy shows its place by itself.
            if (!p.turn) {
                g.strokeStyle = GUIDE[i];
                g.lineWidth = line;
                const x0 = Math.max(line, b.left * mw), y0 = Math.max(line, b.top * mh);
                g.strokeRect(x0, y0, Math.min(mw - line, b.right * mw) - x0, Math.min(mh - line, b.bottom * mh) - y0);
            }
            const s = makeCanvas(w, h);
            this._drawAt(s.getContext('2d'), p, w, h);
            const d = s.getContext('2d').getImageData(0, 0, w, h).data;
            const shape = Uint8Array.from({ length: w * h }, (_, k) => (d[k * 4 + 3] > 127 ? 1 : 0));
            return { box: { x0: Math.round(b.left * w), y0: Math.round(b.top * h), x1: Math.round(b.right * w), y1: Math.round(b.bottom * h) }, shape };
        });
        const payload = {
            size,
            room: clean.toDataURL('image/jpeg', 0.95),
            guide: guide.toDataURL('image/jpeg', 0.92),
            pieces: pieces.map((p) => ({ label: p.label, loaded: p.loaded, cut: p.cut, turned: !!p.turn, close: this._closeUp(p), ...(p.turn ? { whole: p.copy.picture } : {}) })),
        };
        const finish = async (url) => {
            const made = await loadPicture(url);
            const roomPx = pixels(room, w, h), madePx = pixels(made, w, h);
            const drawn = targets.map((t) => drawnArea(roomPx, madePx, t.box, w, h, t.shape));
            const mask = union(drawn.map((d) => d.mask), w * h);
            const out = makeCanvas(W, H);
            out.getContext('2d').drawImage(room, 0, 0);
            this._blend(out, made, mask, colorDrift(roomPx, madePx, mask, w, h), 3);
            return { url: out.toDataURL('image/png'), share: Math.min(...drawn.map((d) => d.share)) };
        };
        // The same pieces, on the versions this makes: their 3D copies still serve.
        const copies = this._copies.map((c) => {
            const p = this.pieces.find((q) => q.label === c.label && boxOverlap(c.box, q.box) > SAME_PLACE);
            return p ? { ...c, box: clipBox(this._placed(p)) } : c;
        });
        return { payload, copies, names: pieces.map((p) => p.name.toLowerCase()), finish };
    }

    /**
     * The piece as the photo shows it, close up, with a little of the room around it.
     * @param {{ square?: boolean, alone?: boolean }} [o]  in a square; or just the piece, in the same square
     */
    _closeUp(p, { square = false, alone = false } = {}) {
        const { W, H } = this;
        const pad = W * 0.014;
        let x0 = p.box.left * W - pad, y0 = p.box.top * H - pad, x1 = p.box.right * W + pad, y1 = p.box.bottom * H + pad;
        if (square || alone) {
            const s = Math.max(x1 - x0, y1 - y0) / 2, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
            [x0, y0, x1, y1] = [cx - s, cy - s, cx + s, cy + s];
        } else [x0, y0, x1, y1] = [Math.max(0, x0), Math.max(0, y0), Math.min(W, x1), Math.min(H, y1)];
        const k = 1024 / Math.max(x1 - x0, y1 - y0);
        const c = makeCanvas((x1 - x0) * k, (y1 - y0) * k);
        const x = c.getContext('2d');
        x.fillStyle = '#fff';
        x.fillRect(0, 0, c.width, c.height);
        x.imageSmoothingQuality = 'high';
        x.drawImage(alone ? this._shape(p).cutout : this.photo, -x0 * k, -y0 * k, W * k, H * k);
        return c.toDataURL('image/jpeg', 0.95);
    }

    destroy() {
        this._destroyed = true;
        clearTimeout(this._clearTimer);
        cancelAnimationFrame(this._frame);
        this._resize?.disconnect();
        this.canvas.remove();
    }
}

/** Is there anything to move? (Before building the editor.) */
export const hasPieces = (segs) => planPieces(segs.filter((s) => !isSurface(s.label))).length > 0;
