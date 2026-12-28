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
