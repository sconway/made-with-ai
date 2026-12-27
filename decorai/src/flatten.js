/**
 * Flattening a photo taken at an angle: from where the four corners of
 * something square-cornered are in the photo, to how it looks from straight
 * above. Plain numbers and pixels, tested in test/unit/flatten.test.mjs.
 *
 * Corners go around: top left, top right, bottom right, bottom left.
 */

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Whether four corners make a shape a rectangle can look like: they turn the same way all around, clockwise, and none is nearly flat. */
export function canFlatten(corners) {
    return corners.every((b, i) => {
        const a = corners[(i + 3) % 4], c = corners[(i + 1) % 4];
        const ux = b.x - a.x, uy = b.y - a.y, vx = c.x - b.x, vy = c.y - b.y;
        return ux * vy - uy * vx > 0.08 * Math.hypot(ux, uy) * Math.hypot(vx, vy) && Math.hypot(ux, uy) > 1;
    });
}

/**
 * How many times wider than tall the real thing is. The way its sides close in says how the camera was held
 * (Zhang & He, "Whiteboard scanning and image enhancement"). It takes the photo's middle for the lens's.
 */
export function trueRatio(corners, { width, height }) {
    const [m1, m2, m4, m3] = corners.map((p) => [p.x - width / 2, p.y - height / 2, 1]);
    const k2 = dot(cross(m1, m4), m3) / dot(cross(m2, m4), m3), k3 = dot(cross(m1, m4), m2) / dot(cross(m3, m4), m2);
    const n2 = m2.map((v, i) => k2 * v - m1[i]), n3 = m3.map((v, i) => k3 * v - m1[i]);
    const long = Math.max(width, height);
    // The lens, if two directions close in enough to tell; otherwise a phone's usual one
    let lens = -(n2[0] * n3[0] + n2[1] * n3[1]) / (n2[2] * n3[2]);
    const told = Math.abs(n2[2]) > 0.03 && Math.abs(n3[2]) > 0.03;
    if (!told || !(lens > (long * 0.45) ** 2 && lens < (long * 3) ** 2)) lens = (long * 0.8) ** 2;
    const size = (n) => Math.sqrt((n[0] ** 2 + n[1] ** 2) / lens + n[2] ** 2);
    return size(n2) / size(n3);
}

/** Takes a spot on the flat thing (0 to 1 across and down it, or beyond) to where it is in the photo; `w` is above 0 in front of the camera. */
export function intoPhoto([a, b, c, d]) {
    const dx1 = b.x - c.x, dx2 = d.x - c.x, dx3 = a.x - b.x + c.x - d.x;
    const dy1 = b.y - c.y, dy2 = d.y - c.y, dy3 = a.y - b.y + c.y - d.y;
    const under = dx1 * dy2 - dx2 * dy1, g = (dx3 * dy2 - dx2 * dy3) / under, h = (dx1 * dy3 - dx3 * dy1) / under;
    const across = [b.x - a.x + g * b.x, d.x - a.x + h * d.x, a.x], down = [b.y - a.y + g * b.y, d.y - a.y + h * d.y, a.y];
    return (u, v) => {
        const w = g * u + h * v + 1;
        return { x: (across[0] * u + across[1] * v + across[2]) / w, y: (down[0] * u + down[1] * v + down[2]) / w, w };
    };
}

/** How far to go past each side ({ left, top, right, bottom }, in widths and heights) to keep what's around the plan, such as its sizes. */
export function roomAround(corners, { width, height }, most = 0.2) {
    const at = intoPhoto(corners);
    const inside = (u, v) => { const p = at(u, v); return p.w > 0.2 && p.x >= 0 && p.x <= width && p.y >= 0 && p.y <= height; };
    const steps = 20, along = Array.from({ length: 11 }, (_, i) => i / 10);
    const reach = (spot) => {
        let n = 0;
        while (n < steps && along.some((t) => inside(...spot(t, (n + 1) / steps * most)))) n++;
        return n / steps * most;
    };
    return { left: reach((t, by) => [-by, t]), top: reach((t, by) => [t, -by]), right: reach((t, by) => [1 + by, t]), bottom: reach((t, by) => [t, 1 + by]) };
}

/**
 * The photo as seen from straight above, white where there was no photo.
 * @param {{ data: Uint8ClampedArray, width: number, height: number }} photo
 * @param {Array<{ x: number, y: number }>} corners in the photo's pixels
 * @param {{ data: Uint8ClampedArray, width: number, height: number }} into filled in
 * @param {{ left: number, top: number, right: number, bottom: number }} around see roomAround
 */
export function flattenPixels({ data, width, height }, corners, into, around) {
    const at = intoPhoto(corners), out = into.data;
    const wide = 1 + around.left + around.right, tall = 1 + around.top + around.bottom;
    out.fill(255);
    for (let y = 0, o = 0; y < into.height; y++) {
        const v = (y + 0.5) / into.height * tall - around.top;
        for (let x = 0; x < into.width; x++, o += 4) {
            const p = at((x + 0.5) / into.width * wide - around.left, v);
            const px = p.x - 0.5, py = p.y - 0.5;
            if (!(p.w > 0.05 && px > -0.5 && py > -0.5 && px < width - 0.5 && py < height - 0.5)) continue;
            // Blended from the four nearest
            const x0 = Math.max(0, Math.floor(px)), y0 = Math.max(0, Math.floor(py)), x1 = Math.min(width - 1, x0 + 1), y1 = Math.min(height - 1, y0 + 1);
            const fx = Math.max(0, px - x0), fy = Math.max(0, py - y0);
            const a = (y0 * width + x0) * 4, b = (y0 * width + x1) * 4, c = (y1 * width + x0) * 4, d = (y1 * width + x1) * 4;
            for (let i = 0; i < 3; i++) {
                const top = data[a + i] + (data[b + i] - data[a + i]) * fx, bottom = data[c + i] + (data[d + i] - data[c + i]) * fx;
                out[o + i] = top + (bottom - top) * fy;
            }
        }
    }
}
