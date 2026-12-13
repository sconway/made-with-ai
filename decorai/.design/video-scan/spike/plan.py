"""From a 3D reconstruction of one room (MapAnything's per-frame output) to a floor plan.

    python3 plan.py runs/<name>.<model> [truth.json]

Writes plan.json (layout, in feet, the /api/import-floor-plan shape), plan.png (top-down
picture) and, with a truth file, a score. Only numpy: this could run next to the model.

Steps
  1. Points: confident points of every frame, with the frame (camera) that saw them.
  2. Up, floor, ceiling: start from the cameras' up, fit the floor and ceiling planes.
  3. Wall band: the 8-45 cm under the ceiling. Furniture rarely gets that high; walls,
     door heads and window heads all do, so the band shows the room's outline unbroken.
  4. Square to the room: the turn that makes the band's points line up best on x and y.
  5. Outline: fill from the cameras out to the band's walls, trace the edge, remove
     small jogs, and snap each wall to where its points actually are.
  6. Openings: for each wall, where the cameras saw *through* it (points behind it,
     crossing the wall's plane) rather than onto it. Through from the floor up is a
     door; through above a solid sill is a window.
"""
import base64, glob, json, os, struct, sys, zlib
import numpy as np

FT = 0.3048
SCALE_FIX = 1.0
CELL = 0.05


def arr(v):
    return np.frombuffer(base64.b64decode(v['data']), dtype=v['dtype']).reshape(v['shape'])


def quat_xyzw(q):
    x, y, z, w = q
    return np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                     [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                     [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])


def frame_data(d):
    """Points, confidence, mask and camera-to-world pose (OpenCV axes) of one frame,
    from MapAnything's or VGGT's output."""
    if 'pts3d' in d:  # MapAnything
        mask = arr(d['mask']).astype(bool)
        if 'non_ambiguous_mask' in d:
            mask &= arr(d['non_ambiguous_mask']).astype(bool)
        return arr(d['pts3d']), arr(d['conf']), mask, arr(d['camera_poses'])
    # VGGT: pose_enc = translation (3), quaternion xyzw (4), fov (2); world-to-camera.
    pe = arr(d['pose_enc']).astype(np.float64)
    Rw = quat_xyzw(pe[3:7]); t = pe[:3]
    pose = np.eye(4); pose[:3, :3] = Rw.T; pose[:3, 3] = -Rw.T @ t
    conf = arr(d['world_points_conf'])
    return arr(d['world_points']), conf, np.isfinite(conf) & (conf > 0), pose


def load(run, keep_pct=30, stride=2):
    pts, frame, cams, ups = [], [], [], []
    for i, f in enumerate(sorted(glob.glob(os.path.join(run, 'data-*.json')))):
        d = json.load(open(f))
        p, conf, mask, pose = frame_data(d)
        if mask.any():
            mask &= conf >= np.percentile(conf[mask], keep_pct)
        q = p[mask][::stride]
        pts.append(q)
        frame.append(np.full(len(q), i, np.int32))
        cams.append(pose[:3, 3])
        ups.append(-pose[:3, 1])
    return np.concatenate(pts).astype(np.float64), np.concatenate(frame), np.array(cams, np.float64), np.array(ups, np.float64)


def unit(v):
    return v / np.linalg.norm(v)


def fit_plane(p):
    c = p.mean(0)
    n = np.linalg.svd(p - c, full_matrices=False)[2][-1]
    return unit(n), c


def floor_and_ceiling(pts, up):
    """Refine up from the floor and ceiling planes. Returns up, floor height, ceiling height (along up).
    The floor is the biggest flat layer near the bottom. The ceiling is often barely in view
    (people film looking a little down), so it is the densest layer just under the top of all points."""
    def layers(h):
        lo, top = np.percentile(h, [0.2, 99.9])
        bins = np.arange(lo - 0.05, top + 0.05, 0.01)
        hist, _ = np.histogram(h, bins)
        span = top - lo
        low = bins[:-1] < lo + 0.25 * span
        f = bins[:-1][low][np.argmax(hist[low])] + 0.005
        high = bins[:-1] > top - 0.2
        c = bins[:-1][high][np.argmax(hist[high])] + 0.005
        return f, c
    for _ in range(3):
        h = pts @ up
        f, c = layers(h)
        nf, _ = fit_plane(pts[np.abs(h - f) < 0.03])
        nc, _ = fit_plane(pts[np.abs(h - c) < 0.03])
        nf = nf if nf @ up > 0 else -nf
        nc = nc if nc @ up > 0 else -nc
        # The floor has far more points: trust it more.
        up = unit(3 * nf + nc)
    h = pts @ up
    f, c = layers(h)
    f = np.median(h[np.abs(h - f) < 0.03])
    c = np.median(h[np.abs(h - c) < 0.03])
    return up, f, c


def basis(up):
    a = np.array([1.0, 0, 0]) if abs(up[0]) < 0.9 else np.array([0, 1.0, 0])
    x = unit(np.cross(up, a))
    y = np.cross(up, x)
    return x, y


def square_turn(xy):
    """The turn (degrees, 0-90) that lines the points up best on both axes."""
    best, best_a = -1, 0
    for a in np.arange(0, 90, 0.25):
        t = np.radians(a)
        r = xy @ np.array([[np.cos(t), -np.sin(t)], [np.sin(t), np.cos(t)]])
        s = 0
        for k in (0, 1):
            hist, _ = np.histogram(r[:, k], np.arange(r[:, k].min(), r[:, k].max() + 0.02, 0.02))
            s += float((hist.astype(np.float64) ** 2).sum())
        if s > best:
            best, best_a = s, a
    return best_a


def rot2(a):
    t = np.radians(a)
    return np.array([[np.cos(t), -np.sin(t)], [np.sin(t), np.cos(t)]])


def dilate(m, n=1):
    for _ in range(n):
        o = m.copy()
        o[1:] |= m[:-1]; o[:-1] |= m[1:]; o[:, 1:] |= m[:, :-1]; o[:, :-1] |= m[:, 1:]
        m = o
    return m


def flood(free, seeds):
    filled = np.zeros_like(free)
    for (i, j) in seeds:
        if 0 <= i < free.shape[0] and 0 <= j < free.shape[1] and free[i, j]:
            filled[i, j] = True
    while True:
        grown = dilate(filled) & free
        if (grown == filled).all():
            return filled
        filled = grown


def trace(mask):
    """Outline of the largest region as a list of grid corners (counter-clockwise), interior on the left."""
    H, W = mask.shape
    m = np.zeros((H + 2, W + 2), bool)
    m[1:-1, 1:-1] = mask
    nxt = {}
    for i in range(1, H + 1):
        for j in range(1, W + 1):
            if not m[i, j]:
                continue
            # corners of cell (i, j): (i-1, j-1) top-left in grid-corner coords (row, col)
            if not m[i - 1, j]: nxt[(i - 1, j)] = (i - 1, j - 1)      # top edge, going left
            if not m[i + 1, j]: nxt[(i, j - 1)] = (i, j)              # bottom edge, going right
            if not m[i, j - 1]: nxt[(i - 1, j - 1)] = (i, j - 1)      # left edge, going down
            if not m[i, j + 1]: nxt[(i, j)] = (i - 1, j)              # right edge, going up
    loops, seen = [], set()
    for s in list(nxt):
        if s in seen:
            continue
        loop, p = [], s
        while p not in seen and p in nxt:
            seen.add(p); loop.append(p); p = nxt[p]
        loops.append(loop)
    return max(loops, key=len)


def corners_only(loop):
    out = []
    n = len(loop)
    for k in range(n):
        a, b, c = loop[k - 1], loop[k], loop[(k + 1) % n]
        if (b[0] - a[0], b[1] - a[1]) != (c[0] - b[0], c[1] - b[1]):
            out.append(b)
    return out


def drop_jogs(poly, min_len):
    """Remove short steps (noise) from a rectilinear outline. poly: list of (x, y) in metres."""
    changed = True
    while changed and len(poly) > 4:
        changed = False
        n = len(poly)
        lens = [np.hypot(*(np.subtract(poly[(k + 1) % n], poly[k]))) for k in range(n)]
        k = int(np.argmin(lens))
        if lens[k] >= min_len:
            break
        # Edge k runs poly[k] -> poly[k+1]. Its neighbours are parallel to each other; move the shorter one onto the longer one's line.
        a, b = (k - 1) % n, (k + 1) % n
        horizontal = abs(poly[k][1] - poly[b][1]) < 1e-9  # edge k horizontal -> neighbours vertical (x const)
        ax = 0 if horizontal else 1
        keep_prev = lens[a] >= lens[b]
        val = poly[k][ax] if keep_prev else poly[b][ax]
        P = [list(p) for p in poly]
        if keep_prev:
            P[b][ax] = val; P[(b + 1) % n][ax] = val
        else:
            P[k][ax] = val; P[a][ax] = val
        # remove duplicate and collinear points
        Q = []
        for p in P:
            if not Q or np.hypot(p[0] - Q[-1][0], p[1] - Q[-1][1]) > 1e-9:
                Q.append(p)
        if np.hypot(Q[0][0] - Q[-1][0], Q[0][1] - Q[-1][1]) < 1e-9:
            Q.pop()
        R = []
        m = len(Q)
        for i in range(m):
            p0, p1, p2 = Q[i - 1], Q[i], Q[(i + 1) % m]
            if abs((p1[0] - p0[0]) * (p2[1] - p1[1]) - (p1[1] - p0[1]) * (p2[0] - p1[0])) > 1e-12:
                R.append(p1)
        poly = [tuple(p) for p in R]
        changed = True
    return poly


def snap_walls(poly, band_xy, reach=0.15):
    """Move each wall to where its band points are: the median offset of points near it."""
    P = [list(p) for p in poly]
    n = len(P)
    for k in range(n):
        p, q = P[k], P[(k + 1) % n]
        if abs(p[1] - q[1]) < 1e-9:  # horizontal wall, y const
            lo, hi = sorted((p[0], q[0]))
            sel = (band_xy[:, 0] > lo + 0.1) & (band_xy[:, 0] < hi - 0.1) & (np.abs(band_xy[:, 1] - p[1]) < reach)
            if sel.sum() > 50:
                v = float(np.median(band_xy[sel, 1])); p[1] = v; q[1] = v
        else:
            lo, hi = sorted((p[1], q[1]))
            sel = (band_xy[:, 1] > lo + 0.1) & (band_xy[:, 1] < hi - 0.1) & (np.abs(band_xy[:, 0] - p[0]) < reach)
            if sel.sum() > 50:
                v = float(np.median(band_xy[sel, 0])); p[0] = v; q[0] = v
    return [tuple(p) for p in P]


def find_openings(poly, P2, H, cams2, camh, frame, ceil):
    """For each wall: along it, where cameras saw through it. Returns list of openings."""
    out = []
    n = len(poly)
    cx, cy = np.mean(poly, 0)
    for k in range(n):
        a, b = np.array(poly[k]), np.array(poly[(k + 1) % n])
        L = np.linalg.norm(b - a)
        if L < 0.6:
            continue
        d = (b - a) / L
        nrm = np.array([-d[1], d[0]])
        if nrm @ (np.array([cx, cy]) - a) < 0:
            nrm = -nrm  # points into the room
        off = (P2 - a) @ nrm          # >0 inside, <0 behind the wall
        on = np.abs(off) < 0.08
        behind = (off < -0.2) & (off > -6)
        # Where each 'behind' point's sight line crossed the wall.
        c = cams2[frame[behind]]
        ch = camh[frame[behind]]
        coff = (c - a) @ nrm
        t = coff / (coff - off[behind])
        ok = (coff > 0.1) & (t > 0) & (t < 1)
        cross = c[ok] + (P2[behind][ok] - c[ok]) * t[ok, None]
        ch = ch[ok] + (H[behind][ok] - ch[ok]) * t[ok]
        s_on, h_on = (P2[on] - a) @ d, H[on]
        s_th, h_th = (cross - a) @ d, ch
        ns, nh = int(np.ceil(L / CELL)), int(np.ceil(ceil / CELL))
        g_on = np.zeros((ns, nh)); g_th = np.zeros((ns, nh))
        for s, h, g in ((s_on, h_on, g_on), (s_th, h_th, g_th)):
            si = (s / CELL).astype(int); hi = (h / CELL).astype(int)
            m = (si >= 0) & (si < ns) & (hi >= 0) & (hi < nh)
            np.add.at(g, (si[m], hi[m]), 1)
        # In front of the wall (between it and the room): furniture hiding it, not a hole.
        front = (off > 0.08) & (off < 0.8)
        g_fr = np.zeros((ns, nh))
        si = (((P2[front] - a) @ d) / CELL).astype(int); hi = (H[front] / CELL).astype(int)
        m = (si >= 0) & (si < ns) & (hi >= 0) & (hi < nh)
        np.add.at(g_fr, (si[m], hi[m]), 1)
        solid = (g_on >= 2) & (g_on >= g_th)
        # A hole: seen through, or nothing on it and nothing in front of it. Sky and far
        # trees through a window often come back as no points at all.
        hole = ((g_th >= 1) & (g_th >= g_on)) | ((g_on < 1) & (g_fr < 2))
        low = slice(int(0.15 / CELL), int(0.6 / CELL))
        mid = slice(int(1.05 / CELL), int(1.7 / CELL))
        head = slice(max(0, int((ceil - 0.3) / CELL)), max(1, int((ceil - 0.08) / CELL)))
        frac = lambda g, sl: g[:, sl].mean(1)
        headed = frac(solid, head) > 0.3
        seen_through = (g_th[:, int(0.15 / CELL):int(1.7 / CELL)] >= 1).mean(1)
        door_col = headed & (frac(hole, low) > 0.6) & (frac(hole, mid) > 0.6) & (seen_through > 0.15)
        win_col = headed & (frac(solid, low) > 0.5) & (frac(hole, mid) > 0.6)
        open_ = hole
        for kind, col in (('door', door_col), ('window', win_col)):
            # runs of columns, bridging 1-cell gaps
            col = col.copy()
            col[1:-1] |= col[:-2] & col[2:]
            i = 0
            while i < ns:
                if not col[i]:
                    i += 1; continue
                j = i
                while j < ns and col[j]:
                    j += 1
                w = (j - i) * CELL
                if w >= 0.45:
                    rows = open_[i:j].mean(0) > 0.4
                    hs = np.nonzero(rows)[0]
                    o = {'wall': k, 'type': kind, 'start_m': i * CELL, 'width_m': w,
                         'top_m': (hs.max() + 1) * CELL if len(hs) else None,
                         'sill_m': hs.min() * CELL if (len(hs) and kind == 'window') else 0.0}
                    out.append(o)
                i = j
    return out


def boxed_openings(run, frames_dir, poly, to_room, ceil):
    """Doors and windows Claude boxed in some frames, placed with that frame's own points.
    A box's left and right edges give where it is along a wall; its top edge the head;
    a window's bottom edge the sill. Edges cut off by the picture's border are not used."""
    path = os.path.join(frames_dir, 'openings.json')
    if not os.path.exists(path):
        return []
    O = json.load(open(path))
    W0, H0 = O['size']['width'], O['size']['height']
    files = sorted(glob.glob(os.path.join(run, 'data-*.json')))
    n = len(poly)
    found = []
    for fr in O['frames']:
        if not fr['items'] or fr['frame'] >= len(files):
            continue
        d = json.load(open(files[fr['frame']]))
        P, _, ok, _ = frame_data(d)
        P = P.astype(np.float64) * SCALE_FIX
        gh, gw = ok.shape
        sx, sy = gw / W0, gh / H0
        for it in fr['items']:
            b = it['box']
            L, T, Rr, B = int(b['left'] * sx), int(b['top'] * sy), int(b['right'] * sx), int(b['bottom'] * sy)
            L, Rr = max(0, min(gw - 1, L)), max(0, min(gw - 1, Rr)); T, B = max(0, min(gh - 1, T)), max(0, min(gh - 1, B))
            if Rr - L < 4 or B - T < 4:
                continue
            band = 3
            def edge(ys, xs):
                yy, xx = np.meshgrid(np.arange(*ys), np.arange(*xs), indexing='ij')
                m = ok[yy, xx]
                if m.sum() < 5:
                    return None
                return to_room(P[yy[m], xx[m]])
            mx = max(2, (B - T) // 6)
            # An edge within 2% of the picture's border may be the picture cutting it off: not used.
            cx_, cy_ = 0.02 * W0, 0.02 * H0
            edges = {
                'left': None if b['left'] <= cx_ else edge((T + mx, B - mx), (max(0, L - band), L + band)),
                'right': None if b['right'] >= W0 - cx_ else edge((T + mx, B - mx), (Rr - band, min(gw, Rr + band))),
                'top': None if b['top'] <= cy_ else edge((max(0, T - band), T + band), (L + 2, Rr - 2)),
                'bottom': None if b['bottom'] >= H0 - cy_ else edge((B - band, min(gh, B + band)), (L + 2, Rr - 2)),
            }
            pts2 = [e[0] for e in edges.values() if e is not None]
            if not pts2:
                continue
            allp = np.concatenate(pts2)
            # The wall it sits on: the one most of its edge points are close to.
            best, best_k = 0, None
            for k in range(n):
                a, c = np.array(poly[k]), np.array(poly[(k + 1) % n])
                Lw = np.linalg.norm(c - a); dd = (c - a) / Lw
                nrm = np.array([-dd[1], dd[0]])
                sp = (allp - a) @ dd
                near = (np.abs((allp - a) @ nrm) < 0.3) & (sp > -0.2) & (sp < Lw + 0.2)
                if near.sum() > best:
                    best, best_k = near.sum(), k
            if best_k is None or best < 0.3 * len(allp):
                continue
            a, c = np.array(poly[best_k]), np.array(poly[(best_k + 1) % n])
            dd = (c - a) / np.linalg.norm(c - a)
            nrm = np.array([-dd[1], dd[0]])
            # Only edge points on the wall itself: the rest were seen through the opening.
            def on_wall(e):
                if e is None:
                    return None
                m = np.abs((e[0] - a) @ nrm) < 0.12
                return (e[0][m], e[1][m]) if m.sum() >= 5 else None
            edges = {k2: on_wall(e) for k2, e in edges.items()}
            along = lambda e: None if e is None else float(np.median((e[0] - a) @ dd))
            height = lambda e: None if e is None else float(np.median(e[1]))
            kind = 'window' if it['type'] == 'window' else 'door'
            sL, sR = along(edges['left']), along(edges['right'])
            ss = [v for v in (sL, sR) if v is not None]
            if not ss:
                continue
            found.append({'wall': best_k, 'type': kind, 'frame': fr['frame'], 'L': sL, 'R': sR, 'ss': ss,
                          'top': height(edges['top']), 'bottom': height(edges['bottom']) if kind == 'window' else 0.0})
    # Merge sightings of the same opening: same wall and type, overlapping or close.
    merged = []
    for f in sorted(found, key=lambda f: (f['wall'], f['type'], min(f['ss']))):
        g = merged[-1] if merged else None
        if g and g['wall'] == f['wall'] and g['type'] == f['type'] and min(f['ss']) <= max(g['ss']) + 0.3:
            g['items'].append(f); g['ss'] += f['ss']
        else:
            merged.append({'wall': f['wall'], 'type': f['type'], 'items': [f], 'ss': list(f['ss'])})
    out = []
    for g in merged:
        it = g['items']
        lefts = [f['L'] for f in it if f['L'] is not None]
        rights = [f['R'] for f in it if f['R'] is not None]
        if lefts and rights:
            a_, b_ = sorted([float(np.median(lefts)), float(np.median(rights))])
        else:
            a_, b_ = min(g['ss']), max(g['ss'])
        tops = [f['top'] for f in it if f['top'] is not None]
        bottoms = [f['bottom'] for f in it if f['bottom'] is not None]
        out.append({'wall': g['wall'], 'type': g['type'], 'start_m': a_, 'width_m': b_ - a_,
                    'top_m': float(np.median(tops)) if tops else None,
                    'sill_m': float(np.median(bottoms)) if (bottoms and g['type'] == 'window') else 0.0,
                    'sightings': len(it), 'source': 'claude'})
    return out


def png(path, rgb):
    h, w, _ = rgb.shape
    raw = b''.join(b'\x00' + rgb[y].tobytes() for y in range(h))
    def chunk(t, d):
        c = struct.pack('>I', len(d)) + t + d
        return c + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    with open(path, 'wb') as f:
        f.write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw, 6)) + chunk(b'IEND', b''))


def line(img, p, q, color, scale, origin, width=2):
    n = int(max(abs(q[0] - p[0]), abs(q[1] - p[1])) / (0.5 / scale)) + 2
    for t in np.linspace(0, 1, n):
        x = int((p[0] + (q[0] - p[0]) * t - origin[0]) * scale)
        y = int((origin[1] - (p[1] + (q[1] - p[1]) * t)) * scale)
        img[max(0, y - width):y + width + 1, max(0, x - width):x + width + 1] = color


def main(run, truth_path=None):
    pts, frame, cams, ups = load(run)
    up, f, c = floor_and_ceiling(pts, unit(ups.mean(0)))
    ceil = c - f
    # Models without real-world scale (VGGT): assume an 8 ft ceiling, so the metre-based steps fit.
    assumed = os.environ.get('ASSUME_CEILING_FT')
    if assumed:
        k = float(assumed) * FT / ceil
        pts = pts * k; cams = cams * k; f *= k; c *= k; ceil = c - f
        global SCALE_FIX
        SCALE_FIX = k
    ex, ey = basis(up)
    H = pts @ up - f
    xy = np.stack([pts @ ex, pts @ ey], 1)
    cxy = np.stack([cams @ ex, cams @ ey], 1)
    camh = cams @ up - f

    band = (H > ceil - 0.45) & (H < ceil - 0.08)
    turn = square_turn(xy[band][::4])
    R = rot2(turn)
    xy = xy @ R; cxy = cxy @ R
    band_xy = xy[band]

    # Grid over the band (dropping stray far points).
    lo = np.percentile(band_xy, 0.5, 0) - 0.5
    hi = np.percentile(band_xy, 99.5, 0) + 0.5
    shape = (int((hi[1] - lo[1]) / CELL) + 1, int((hi[0] - lo[0]) / CELL) + 1)
    ij = lambda p: (((hi[1] - p[:, 1]) / CELL).astype(int), ((p[:, 0] - lo[0]) / CELL).astype(int))
    occ = np.zeros(shape)
    r, cc = ij(band_xy)
    m = (r >= 0) & (r < shape[0]) & (cc >= 0) & (cc < shape[1])
    np.add.at(occ, (r[m], cc[m]), 1)
    walls = dilate(occ >= 3, 1)
    cr, ccol = ij(cxy)
    inside = flood(~walls, list(zip(cr, ccol)))
    leaked = inside[0].any() or inside[-1].any() or inside[:, 0].any() or inside[:, -1].any()
    inside = dilate(inside, 1) & ~dilate(walls & ~dilate(inside, 1), 0) | inside  # grow back over the 1-cell dilation

    loop = corners_only(trace(inside))
    poly = [(lo[0] + j * CELL, hi[1] - i * CELL) for (i, j) in loop]
    poly = drop_jogs(poly, 0.35)
    poly = snap_walls(poly, band_xy)
    geo_openings = find_openings(poly, xy, H, cxy, camh, frame, ceil)
    to_room = lambda P: (np.stack([P @ ex, P @ ey], 1) @ R, P @ up - f)
    frames_dir = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(run))), 'frames', os.path.basename(run).split('.')[0])
    boxed = boxed_openings(run, frames_dir, poly, to_room, ceil)
    for o in geo_openings:
        o['source'] = 'points'
    # Claude's boxes when there are any; a doorway seen through in the points but not boxed is kept too.
    openings = boxed + [o for o in geo_openings if not any(b['wall'] == o['wall'] and abs((b['start_m'] + b['width_m'] / 2) - (o['start_m'] + o['width_m'] / 2)) < 0.8 for b in boxed)] if boxed else geo_openings

    n = len(poly)
    lengths = [float(np.hypot(*np.subtract(poly[(k + 1) % n], poly[k]))) for k in range(n)]
    xs, ys = [p[0] for p in poly], [p[1] for p in poly]
    origin = (min(xs), max(ys))
    layout = {
        'width_ft': round((max(xs) - min(xs)) / FT, 2), 'height_ft': round((max(ys) - min(ys)) / FT, 2),
        'ceiling_ft': round(ceil / FT, 2),
        # Inside faces of the walls (what a tape measure gives), origin top-left, y down.
        'walls': [{'x1': round((poly[k][0] - origin[0]) / FT, 2), 'y1': round((origin[1] - poly[k][1]) / FT, 2),
                   'x2': round((poly[(k + 1) % n][0] - origin[0]) / FT, 2), 'y2': round((origin[1] - poly[(k + 1) % n][1]) / FT, 2)} for k in range(n)],
        'openings': [{'wall_index': o['wall'], 'type': o['type'], 'center_ft': round((o['start_m'] + o['width_m'] / 2) / FT, 2),
                      'length_ft': round(o['width_m'] / FT, 2), 'top_ft': o['top_m'] and round(o['top_m'] / FT, 2),
                      'sill_ft': round(o['sill_m'] / FT, 2), 'source': o.get('source')} for o in openings],
        'notes': {'leaked': bool(leaked), 'turn_deg': turn, 'points': int(len(pts)), 'frames': int(len(cams))},
    }
    json.dump(layout, open(os.path.join(run, 'plan.json'), 'w'), indent=1)

    # Top-down picture: all points grey, band dark, cameras orange, walls red, doors blue, windows green.
    scale = 120
    W = int((max(xs) - min(xs) + 3) * scale); Hh = int((max(ys) - min(ys) + 3) * scale)
    o2 = (min(xs) - 1.5, max(ys) + 1.5)
    img = np.full((Hh, W, 3), 255, np.uint8)
    def splat(p, color, every=1):
        x = ((p[::every, 0] - o2[0]) * scale).astype(int); y = ((o2[1] - p[::every, 1]) * scale).astype(int)
        k = (x >= 0) & (x < W) & (y >= 0) & (y < Hh)
        img[y[k], x[k]] = color
    splat(xy[(H > 0.1) & (H < ceil - 0.1)], (200, 200, 200), 3)
    splat(band_xy, (90, 90, 90), 2)
    for k in range(n):
        line(img, poly[k], poly[(k + 1) % n], (220, 40, 40), scale, o2, 2)
    for o in openings:
        a, b = np.array(poly[o['wall']]), np.array(poly[(o['wall'] + 1) % n])
        d = (b - a) / np.linalg.norm(b - a)
        line(img, a + d * o['start_m'], a + d * (o['start_m'] + o['width_m']), (40, 90, 230) if o['type'] == 'door' else (30, 170, 60), scale, o2, 4)
    for p in cxy:
        x, y = int((p[0] - o2[0]) * scale), int((o2[1] - p[1]) * scale)
        img[max(0, y - 3):y + 4, max(0, x - 3):x + 4] = (255, 140, 0)
    png(os.path.join(run, 'plan.png'), img)

    print(f"ceiling {ceil / FT:.2f} ft · turn {turn}° · {len(pts):,} points · leaked {leaked}")
    print('walls (ft):', ', '.join(f'{l / FT:.2f}' for l in lengths))
    for o in layout['openings']:
        print(f"  {o['type']} on wall {o['wall_index']}: {o['length_ft']} ft wide, top {o['top_ft']} ft, sill {o['sill_ft']} ft ({o['source']})")

    if truth_path:
        T = json.load(open(truth_path))
        got = [l / FT for l in lengths]
        tw = T['walls_ft']
        def align(vals):
            """Errors (%) under the best cyclic, either-direction match of walls to the truth."""
            if len(vals) != len(tw):
                return None
            best = None
            for seq in (vals, vals[::-1]):
                for sh in range(len(seq)):
                    e = [(seq[(i + sh) % len(seq)] - t) / t * 100 for i, t in enumerate(tw)]
                    if best is None or sum(map(abs, e)) < sum(map(abs, best)):
                        best = e
            return best
        errs = align(got) or []
        # As if the person typed the true length of the longest wall in the review.
        fixed = align([g * max(tw) / max(got) for g in got]) if got else None
        score = {
            'walls_found': f"{len(got)} (truth {len(T['walls_ft'])})",
            'wall_error_pct': [round(e, 1) for e in errs],
            'within_5pct': sum(1 for e in errs if abs(e) <= 5),
            'after_one_wall_typed_pct': fixed and [round(e, 1) for e in fixed],
            'ceiling_error_pct': round((ceil / FT - T['ceiling_ft']) / T['ceiling_ft'] * 100, 1),
            'openings': {kind: f"{sum(1 for o in layout['openings'] if o['type'] == kind)} found / {sum(1 for o in T['openings'] if o['type'] == kind)}" for kind in ('door', 'window')},
            'opening_widths_ft': {'found': [(o['type'], o['length_ft']) for o in layout['openings']], 'truth': [(o['type'], o['width_ft']) for o in T['openings']]},
            'openings_after_one_wall_typed_ft': [{'type': o['type'], 'width': round(o['length_ft'] * max(tw) / max(got), 2),
                                                  'top': o['top_ft'] and round(o['top_ft'] * max(tw) / max(got), 2),
                                                  'sill': round(o['sill_ft'] * max(tw) / max(got), 2)} for o in layout['openings']] if got else None,
        }
        json.dump(score, open(os.path.join(run, 'score.json'), 'w'), indent=1)
        print('score:', json.dumps(score))


if __name__ == '__main__':
    main(*sys.argv[1:])
