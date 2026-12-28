// What's wrong with a plan, if anything: furniture in a wall, in other furniture or
// in the way of a door, stairs that don't meet the floor above or below, ways through that are too narrow, rooms with no way in, bedrooms with no
// window. All in feet. It says less rather than more: what might well be meant,
// like a chair pushed under a table, isn't a problem.
import { DOOR_KINDS, formatLength, pointInPolygon } from './planGeometry.js';
import { describeRoom, furnitureLabel } from './room3d/scene.js';
import { CLOSET, INTO_WALL, ON_WALL, areaOf, common, cornersOf, depth, doorTrouble, doorsOf, flightsBetween, middleOf, overlaps, piecesOf, solids, tightSpots } from './planShapes.js';
import { namedRooms } from './room3d/walk.js';

// ── All of it ───────────────────────────────────────────────────────────────
const listed = (names) => (names.length < 3 ? names.join(' and ') : `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`);

/**
 * @param {Array} floors from readPlan (planDrawing.js), lowest first
 * @returns {Array<{ floorId: string, kind: string, title: string, detail: string, x: number, y: number, pieceId?: string, doorId?: string }>}
 *   floor by floor, `x` and `y` in feet
 */
export function checkPlan({ floors, unit }) {
    const long = (feet) => formatLength(feet, unit);
    const piecesOn = floors.map((floor) => piecesOf(floor, furnitureLabel));
    return floors.flatMap((floor, level) => {
        const { in3D } = floor, pieces = piecesOn[level], doors = doorsOf(floor), issues = [];
        const walls = solids({ walls: in3D.walls, furniture: [] }), names = new Map(namedRooms(in3D).map((r) => [r.key, r.name]));
        const add = (kind, title, detail, at, more) => issues.push({ floorId: floor.id, kind, title: title[0].toUpperCase() + title.slice(1), detail, x: at.x, y: at.y, ...more });

        const inWall = new Set();
        for (const p of pieces) {
            if (ON_WALL.has(p.typeId)) continue;
            let worst = null;
            for (const b of p.boxes) for (const w of walls) { const d = depth(b, w); if (d > INTO_WALL && (!worst || d > worst.d)) worst = { d, at: common(cornersOf(b), cornersOf(w)) }; }
            if (!worst) continue;
            inWall.add(p);
            add('wall', `${p.name} ${p.typeId === 'stairs' ? 'run' : 'runs'} into a wall`, 'Move it clear of the wall, or move the wall.', worst.at.length ? middleOf(worst.at) : p, { pieceId: p.id });
        }

        for (const { piece, others, at } of overlaps(pieces)) {
            const all = others.map((p) => p.name.toLowerCase()), same = all.length === 1 && all[0] === piece.name.toLowerCase();
            const names = [...new Set(all)].map((name) => { const n = all.filter((x) => x === name).length; return n > 1 ? `${n} ${name}s` : name; });
            add('overlap', `${piece.name} ${piece.typeId === 'stairs' ? 'overlap' : 'overlaps'} ${same ? `another ${names[0]}` : `the ${listed(names)}`}`, same ? 'Move one of them, or delete it if it’s there twice.' : 'They can’t both stand there. Move one of them.', at, { pieceId: piece.id });
        }

        const roomAt = (door, side) => { const p = door.at(0, side * (door.half + 0.5)); return in3D.rooms.find((r) => pointInPolygon(p.x, p.y, r.points)); };
        const roomsBy = (door) => [1, -1].map((side) => roomAt(door, side)).filter(Boolean);
        const stuck = new Set();
        for (const door of doors) {
            const trouble = doorTrouble(door, pieces, (side) => { const room = roomAt(door, side); return room && areaOf(room.points) < CLOSET; });
            if (!trouble) continue;
            const beside = [...new Set(roomsBy(door).map((r) => names.get(r.key)))], what = DOOR_KINDS[door.kind].name.toLowerCase();
            const title = beside.length > 1 ? `The ${what} between ${beside.join(' and ')}` : beside.length ? `A ${what} in ${beside[0]}` : `A ${what}`;
            const by = listed((trouble.blocked || trouble.hits).map((p) => p.name.toLowerCase())), more = door.free ? {} : { doorId: door.id };
            if (trouble.blocked) stuck.add(door);
            add('door', `${title} ${trouble.blocked ? 'is blocked' : 'can’t open all the way'}`, trouble.blocked ? `There’s too little room to get through because of the ${by}.` : `It hits the ${by}. Move that, or have the door open the other way.`, door.at(0, trouble.side * (door.half + 0.5)), more);
        }

        const free = pieces.filter((p) => !inWall.has(p));
        for (const room of in3D.rooms) {
            const name = names.get(room.key), own = doors.filter((d) => roomsBy(d).includes(room));
            for (const spot of tightSpots(room, name, own.filter((d) => !stuck.has(d)), free, walls)) {
                add('tight', spot.none ? `No clear way through ${name}` : `A narrow way through ${name}`, `${spot.none ? 'There’s no room to get' : `Only about ${long(spot.width)} to get`} to the ${listed(spot.to)}. Aim for ${long(3)} or more.`, spot, spot.piece ? { pieceId: spot.piece.id } : {});
            }
            const { windows, doors: ways } = describeRoom(in3D, room), middle = middleOf(room.points);
            const has = (kind) => in3D.furniture.some((f) => kind.test(f.typeId) && pointInPolygon(f.cx, f.cy, room.points));
            if (doors.length && !ways.length && !has(/^stairs$/)) add('door', `${name} has no door`, 'Add a door or an opening, so there’s a way in.', middle);
            if ((has(/-bed$|^crib$/) || /\bbedroom\b/i.test(name)) && !windows.length) add('window', `${name} has no window`, 'Building codes usually ask for one in a bedroom, big enough to get out of in a fire.', middle);
        }

        // Each thing about a flight is said once, on the floor where it's put right
        const above = floors[level + 1], below = floors[level - 1], pick = (p) => [p, { pieceId: p.id }];
        if (above) for (const p of flightsBetween(pieces, piecesOn[level + 1]).noTop) add('stairs', `The stairs up have no top on ${above.name}`, `On ${above.name}, draw stairs over these. They’ll be matched to them.`, ...pick(p));
        if (below) {
            const { noBottom, apart, sameWay, over } = flightsBetween(piecesOn[level - 1], pieces);
            for (const p of noBottom) add('stairs', `The stairs down have nothing below them on ${below.name}`, `Draw the flight on ${below.name}, or have these go up.`, ...pick(p));
            for (const { down, by } of apart) add('stairs', `The stairs down don’t line up with ${below.name}`, `They’re about ${long(by)} from the flight there, from middle to middle. Move one over the other.`, ...pick(down));
            for (const p of sameWay) add('stairs', 'The stairs down point the wrong way', `They go the same way as the flight up from ${below.name}. Turn these by 180°, to go back down it.`, ...pick(p));
            for (const { piece, at } of over) add('stairs', `${piece.name} is over the stairs`, `The floor is open there, for the stairs up from ${below.name}. Move it clear.`, at, { pieceId: piece.id });
        }
        return issues;
    });
}
