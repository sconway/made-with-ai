package app.decorait.core.plan

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

// Where new doors and windows go on a wall.

/** Where a new one goes on a wall: its middle, from 0 to 1 along it, and its width. */
internal class NewOpening(val position: Double, val width: Double)

/** How wide one placed with a tap is, in feet. */
internal fun standardFeet(type: String, unit: PlanUnit): Double {
    val (feet, metres) = when (type) { "door" -> 3.0 to 0.9; "garage" -> 9.0 to 2.4; else -> 4.0 to 1.2 }
    return if (unit == PlanUnit.METRES) Measure.toFeet(metres, unit) else feet
}

/** The usual size of door or window around a place on a wall (standardOpening in the web editor), or null if there's no room: it's clear of the others, and of the walls at each end. */
internal fun Plan.standardOpening(wall: Wall, t: Double, type: String): NewOpening? {
    val line = CurvedLine(wall)
    fun clear(c: Corner) = c.walls.filter { it !== wall }.maxOfOrNull { (it.thickness ?: wallThickness) / 2 } ?: 0.0
    val width = standardFeet(type, unit) * SCALE
    val across = wall.spot(Opening("", type, t, width), line)
    // A little more than its width, around a curve.
    val (center, fits) = space(clear(wall.start), line.long - clear(wall.end), wall.openings.map { o -> wall.spot(o, line).let { it.from to it.to } }, t * line.long, across.to - across.from) ?: return null
    val wide = distance(line.at((center - fits / 2) / line.long), line.at((center + fits / 2) / line.long))
    return NewOpening(center / line.long, if (abs(wide - width) < width * 0.02) width else wide)
}

/** One dragged out from one place on a wall to another. It stops at the next door or window; null if there's less than a foot. */
internal fun openingBetween(wall: Wall, from: Double, to: Double, type: String): NewOpening? {
    val line = CurvedLine(wall)
    val long = line.long
    val taken = wall.openings.map { o -> wall.spot(o, line).let { it.from to it.to } }
    val at = from * long
    if (taken.any { at > it.first && at < it.second }) return null
    val low = taken.filter { it.second <= at }.maxOfOrNull { it.second } ?: 0.0
    val high = taken.filter { it.first >= at }.minOfOrNull { it.first } ?: long
    val end = (to * long).coerceIn(min(low, at), max(high, at))
    val width = max(SCALE, distance(line.at(at / long), line.at(end / long)))
    val spot = wall.spot(Opening("", type, (at + end) / 2 / long, width), line)
    val half = (spot.to - spot.from) / 2
    if (half * 2 > high - low + 0.5 || spot.width < SCALE - 0.5) return null
    return NewOpening(((at + end) / 2).coerceIn(min(low + half, high - half), max(low + half, high - half)) / long, width)
}

/** The middle and width of the space nearest [at] that isn't [taken], as wide as wanted or at least two thirds of that. */
internal fun space(from: Double, to: Double, taken: List<Pair<Double, Double>>, at: Double, width: Double): Pair<Double, Double>? {
    val near = max(from, min(to, at))
    if (taken.any { near > it.first && near < it.second }) return null
    val low = max(from, taken.filter { it.second <= near }.maxOfOrNull { it.second } ?: from)
    val high = min(to, taken.filter { it.first >= near }.minOfOrNull { it.first } ?: to)
    val fits = min(width, high - low)
    return if (fits < width * 2 / 3) null else max(low + fits / 2, min(high - fits / 2, near)) to fits
}

/** Where the middle of one can be, for all of it to be on the wall. */
private fun onWall(wall: Wall, o: Opening, t: Double, line: CurvedLine): Double {
    val long = line.long
    if (long < 1e-6) return t
    if (wall.control != null) return wall.spot(Opening(o.id, o.type, t, o.width), line).let { (it.from + it.to) / 2 / long }
    val half = o.width / 2 / long
    return if (half >= 0.5) 0.5 else t.coerceIn(half, 1 - half)
}

/** The wall there is for one, from the door or window before it to the one after. */
private fun roomFor(wall: Wall, o: Opening, line: CurvedLine): Pair<Double, Double> {
    val own = wall.spot(o, line).let { it.from + it.to }
    val (before, after) = wall.openings.filter { it !== o }.map { wall.spot(it, line) }.partition { it.from + it.to <= own }
    return max(0.0, before.maxOfOrNull { it.to } ?: 0.0) to min(line.long, after.minOfOrNull { it.from } ?: line.long)
}

/** Whether it's in the space it has. */
private fun Pair<Double, Double>.holds(s: Spot) = s.from > first - 0.5 && s.to < second + 0.5

/** The position nearest [t] an opening can be slid to: on the wall, and not past or over the next door or window. One in a space too small for it already goes anywhere, to be got out. */
internal fun slid(wall: Wall, o: Opening, t: Double, line: CurvedLine = CurvedLine(wall)): Double {
    val at = onWall(wall, o, t, line)
    if (wall.openings.size < 2 || line.long < 1e-6) return at
    val room = roomFor(wall, o, line)
    val (low, high) = room
    var position = at
    // Around a curve it's a little longer or shorter in another place, so it's done again there.
    repeat(if (wall.control == null) 1 else 4) {
        val spot = wall.spot(Opening(o.id, o.type, position, o.width), line)
        val half = (spot.to - spot.from) / 2
        if (half * 2 > high - low + 0.5) return if (room.holds(wall.spot(o, line))) o.position else at
        position = ((spot.from + spot.to) / 2).coerceIn(min(low + half, high - half), max(low + half, high - half)) / line.long
    }
    return position
}

/** An opening made [wanted] wide, moved along if it has to be, and no wider than the space it's in. */
internal fun widened(wall: Wall, o: Opening, wanted: Double): NewOpening {
    val line = CurvedLine(wall)
    // Straight across a curve, never wider than fits on it.
    val whole = if (wall.control == null) max(SCALE, min(line.long, wanted))
    else wall.spot(Opening(o.id, o.type, o.position, wanted), line).width.let { if (it < wanted - 1) it else wanted }
    val room = roomFor(wall, o, line)
    val (low, high) = room
    val most = if (wall.openings.size < 2 || line.long < 1e-6) whole else distance(line.at(low / line.long), line.at(high / line.long)).let { if (high > low) it else 0.0 }
    // In a space that was too small already it isn't made any narrower than it is, or was asked to be.
    val width = if (whole <= most) whole else max(max(SCALE, most), min(o.width, whole))
    val now = Opening(o.id, o.type, o.position, width)
    now.position = slid(Wall(wall.id, wall.start, wall.end, wall.openings.map { if (it === o) now else it }, wall.control, wall.thickness), now, o.position, line)
    // Where a curve is tighter it takes up more of it: then it fills the space.
    if (wall.control != null && room.holds(wall.spot(o, line)) && !room.holds(wall.spot(now, line))) return NewOpening((low + high) / 2 / line.long, min(width, most))
    return NewOpening(now.position, width)
}
