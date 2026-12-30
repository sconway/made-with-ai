/**
 * What a model read in a picture of a floor plan (lib/planReader.js), put
 * together with the walls found in its pixels (findWalls.js). The model says
 * what's written and roughly where; the walls say exactly where.
 * Plain numbers in and out, tested in test/unit/planDetails.test.mjs.
 */

// The most the model looks at without shrinking the picture first, which would shift every position it gives
const LONGEST = 2576, PATCH = 28, PATCHES = 4784;

/** Whether the model sees a picture this size as it is. */
export function fitsModel(width, height) {
    const across = Math.ceil(width / PATCH), down = Math.ceil(height / PATCH);
    return across * PATCH <= LONGEST && down * PATCH <= LONGEST && across * down <= PATCHES;
}

/** How long the longer side of a picture this shape can be for the model to see it as it is. */
export function longestSide(width, height) {
    const by = 1 / Math.max(width, height);
    let longest = LONGEST;
    // A pixel to spare each way, for rounding
    while (longest > PATCH && !fitsModel(Math.ceil(width * by * longest) + 1, Math.ceil(height * by * longest) + 1)) longest -= 4;
    return longest;
}

const isLevel = (w) => Math.abs(w.x2 - w.x1) > Math.abs(w.y2 - w.y1);

/** Walls that cross a way along the picture: where each is, how thick, and from where to where it runs. */
const crossing = (walls, along) => walls.filter(w => isLevel(w) !== (along === 'x')).map((w) => {
    const over = along === 'x' ? 'y' : 'x';
    return { at: (w[`${along}1`] + w[`${along}2`]) / 2, half: (w.thickness || 0) / 2, from: Math.min(w[`${over}1`], w[`${over}2`]), to: Math.max(w[`${over}1`], w[`${over}2`]) };
});

/** How far it is between the walls around a spot, { across, down }, or null if there aren't walls on all sides. */
function roomAt(spot, walls) {
    const between = (along, over) => {
        const near = crossing(walls, along).filter(w => spot[over] >= w.from - w.half && spot[over] <= w.to + w.half);
        const before = near.filter(w => w.at < spot[along]).map(w => w.at + w.half), after = near.filter(w => w.at > spot[along]).map(w => w.at - w.half);
        return before.length && after.length ? Math.min(...after) - Math.max(...before) : 0;
    };
    const across = between('x', 'y'), down = between('y', 'x');
    return across > 0 && down > 0 ? { across, down } : null;
}

const alike = (p, q, by) => Math.abs(p / q - 1) <= by;

/**
 * How many feet a pixel of the picture is, going by the sizes written in it, or null if there are none or they don't agree.
 * @param {{ dimensions: Array<object>, rooms: Array<object> }} details positions as shares of the picture
 * @param {Array<object>} walls as findWalls gives them
 * @param {{ width: number, height: number }} picture the one the walls were found in
 */
export function feetPerPixel({ dimensions = [], rooms = [] }, walls, { width, height }) {
    const size = Math.max(width, height), sizes = [];
    const add = (feet, pixels) => sizes.push({ by: feet / pixels, pixels });

    for (const d of dimensions) {
        const [a, b] = [{ x: d.x1 * width, y: d.y1 * height }, { x: d.x2 * width, y: d.y2 * height }];
        const wide = Math.abs(a.x - b.x), high = Math.abs(a.y - b.y), along = wide > high ? 'x' : 'y';
        if (!(d.feet > 0) || Math.min(wide, high) > Math.max(wide, high) * 0.1) continue;
        // Its ends are at walls: on one side of them, or in the middle
        const marks = crossing(walls, along).flatMap(w => [w.at - w.half, w.at, w.at + w.half]);
        const [from, to] = [a[along], b[along]].map((end) => {
            const near = marks.reduce((best, m) => (Math.abs(m - end) < Math.abs(best - end) ? m : best), Infinity);
            return Math.abs(near - end) <= size * 0.015 ? near : end;
        });
        if (Math.abs(to - from) > size * 0.03) add(d.feet, Math.abs(to - from));
    }
    for (const r of rooms) {
        if (!(r.across > 0 && r.down > 0)) continue;
        const room = roomAt({ x: r.x * width, y: r.y * height }, walls);
        if (!room) continue;
        // "12 x 10" doesn't say which is which
        const [across, down] = [[r.across, r.down], [r.down, r.across]].find(([p, q]) => alike(p / room.across, q / room.down, 0.08)) || [];
        if (across) { add(across, room.across); add(down, room.down); }
    }

    // What most of them say, longer ones counting for more
    const total = sizes.reduce((n, s) => n + s.pixels, 0);
    let most = null;
    for (const { by } of sizes) {
        const like = sizes.filter(s => alike(s.by, by, 0.04)), pixels = like.reduce((n, s) => n + s.pixels, 0);
        if (!most || pixels > most.pixels) most = { like, pixels };
    }
    if (!most || most.pixels < total / 2 || (most.like.length < 2 && most.pixels < size * 0.25)) return null;
    return most.like.reduce((n, s) => n + s.by * s.pixels, 0) / most.pixels;
}
