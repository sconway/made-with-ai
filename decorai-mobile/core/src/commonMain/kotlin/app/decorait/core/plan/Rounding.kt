package app.decorait.core.plan

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/** The doors and windows with less space than they need after a corner is rounded, and those with nowhere to go. */
internal class Rounded(val narrowed: List<Opening>, val lost: List<Opening>)

/** Closer than this to where a wall joins the curve is at it. */
private const val NEAR = 10.0

private val Wall.across get() = distance(start, end)

/**
 * Rounds the corner [shared] by two straight walls, from [a] on one to [b] on
 * the other: roundCorner in the web app's src/planGeometry.js, step for step.
 * The walls stay, cut short, with a curved one between them as thick as they
 * are (the thicker, if they differ). Doors and windows stay where they are, or
 * go around the curve with the part of the wall they were on. Any other wall
 * at the corner stays joined: cut short or carried on in its own line to the
 * curve or an end of it, else with a short wall between.
 */
internal fun Plan.round(wallA: Wall, a: Pt, wallB: Wall, b: Pt, shared: Corner): Rounded {
    /** A door or window, and how far it is from the end of its wall that stays. */
    class Held(val o: Opening, val at: Double)
    /** A wall whose end at the corner moved. [from]: it runs to the corner. */
    class Cut(val wall: Wall, val from: Boolean, val end: Corner, val long: Double, val held: List<Held>) { val cut = wall.across }
    fun moveEnd(wall: Wall, to: Corner): Cut {
        val from = wall.end === shared
        val long = wall.across
        val held = wall.openings.map { Held(it, if (from) it.position * long else (1 - it.position) * long) }
        wall.openings = emptyList()
        if (from) wall.end = to else wall.start = to
        shared.walls -= wall
        to.walls += wall
        return Cut(wall, from, to, long, held)
    }
    fun add(from: Corner, to: Corner, thickness: Double?, control: Pt? = null) = addWall(from, to, control).also { it.thickness = thickness }

    val thicker = if ((wallB.thickness ?: wallThickness) > (wallA.thickness ?: wallThickness)) wallB else wallA
    val sides = listOf(wallA to a, wallB to b).map { (wall, at) -> moveEnd(wall, addCorner(at)) }

    // The curve, from the corner: (1 - t)² of the way to one end, and t² of the way to the other.
    val c = Pt(shared.x, shared.y)
    val toA = Pt(a.x - c.x, a.y - c.y)
    val toB = Pt(b.x - c.x, b.y - c.y)
    fun pointAt(t: Double) = Pt(c.x + (1 - t) * (1 - t) * toA.x + t * t * toB.x, c.y + (1 - t) * (1 - t) * toA.y + t * t * toB.y)
    val joints = mutableListOf(0.0 to sides[0].end, 1.0 to sides[1].end)
    fun jointAt(t: Double, made: Corner? = null): Corner {
        val p = pointAt(t)
        joints.find { (_, at) -> distance(at, p) < NEAR }?.let { return it.second }
        return (made ?: addCorner(p)).also { joints += t to it }
    }
    /** Where a line from the corner in the direction [d], one long, meets the curve, and how far that is. */
    fun meets(d: Pt): Pair<Double, Double>? {
        fun cross(p: Pt, q: Pt) = p.x * q.y - p.y * q.x
        val det = cross(toA, toB)
        val longA = distance(a, c)
        val longB = distance(b, c)
        if (abs(det) < 0.01 * longA * longB) return null
        // Within a couple of degrees of one of the walls is along it.
        val u = cross(d, toB) / det
        val v = cross(toA, d) / det
        if (u * longA < -0.035 || v * longB < -0.035) return null
        val ra = sqrt(max(0.0, u))
        val rb = sqrt(max(0.0, v))
        val t = rb / (ra + rb)
        return t to distance(pointAt(t), c)
    }

    class Kept(val wall: Wall, val on: Pair<Double, Double>?)
    val shortened = mutableListOf<Cut>()
    /** Straight walls from an end of the curve back past the corner. */
    val through = mutableListOf<Wall>()
    val kept = mutableListOf<Kept>()
    var joined = false
    /** The walls that go on close off the space behind the curve. */
    var behind = false
    for (wall in shared.walls) {
        val far = if (wall.end === shared) wall.start else wall.end
        val long = wall.across
        val straight = wall.control == null && long > 0
        val d = Pt((far.x - c.x) / long, (far.y - c.y) / long)
        val inside = if (straight) meets(d) else null
        if (inside != null && long > inside.second + NEAR) { shortened += moveEnd(wall, jointAt(inside.first)); continue }
        kept += Kept(wall, if (inside == null && straight) meets(Pt(-d.x, -d.y)) else null)
        if (inside == null) continue
        // It ends before the curve does: carried on to it.
        val joint = jointAt(inside.first, far.takeIf { inside.second - long < NEAR })
        if (joint !== far) add(far, joint, wall.thickness)
        joined = true
    }
    val alone = kept.singleOrNull()?.takeIf { it.on != null }
    if (alone != null) {
        val moved = moveEnd(alone.wall, jointAt(alone.on!!.first))
        for (h in moved.held) h.o.position = if (moved.from) h.at / moved.cut else 1 - h.at / moved.cut
        alone.wall.openings = moved.held.map { it.o }
        through += alone.wall
    } else {
        for (k in kept) {
            val joint = jointAt((k.on ?: continue).first)
            if (shared.walls.none { it.start === joint || it.end === joint }) through += add(shared, joint, (sides.find { it.end === joint }?.wall ?: k.wall).thickness)
            behind = true
            joined = true
        }
        if (kept.isNotEmpty() && !joined) add(shared, jointAt(0.5), kept[0].wall.thickness)
    }
    if (shared.walls.isEmpty()) corners -= shared

    val curves = joints.sortedBy { it.first }.zipWithNext { (t1, from), (t2, to) ->
        val u = (1 - t1) * (1 - t2)
        val v = t1 * t2
        add(from, to, thicker.thickness, Pt(c.x + u * toA.x + v * toB.x, c.y + u * toA.y + v * toB.y))
    }

    /** Somewhere an opening could go. [turned]: that wall runs the other way. */
    class Place(val wall: Wall, val share: Double, val turned: Boolean)
    val longs = curves.map { CurvedLine(it).long }
    val whole = longs.sum()
    /** That share of the way around the whole curve, on the piece that's there, then on the others, nearest first. */
    fun onCurve(share: Double, turned: Boolean): List<Place> {
        var start = 0.0
        return curves.mapIndexed { i, wall ->
            val at = (share * whole - start) / longs[i]
            start += longs[i]
            max(0.0, max(-at, at - 1)) * longs[i] to Place(wall, at.coerceIn(0.0, 1.0), turned)
        }.sortedBy { it.first }.map { it.second }
    }

    /** Puts one on a wall near a place, its own width or [narrower]. */
    fun put(o: Opening, place: Place, narrower: Boolean): Boolean {
        val wall = place.wall
        val line = CurvedLine(wall)
        val taken = wall.openings.map { wall.spot(it, line) }.map { it.from to it.to }
        val at = place.share * line.long
        fun needs(center: Double): Double {
            val s = wall.spot(Opening("", o.type, center / line.long, o.width), line)
            return (s.to - s.from) * o.width / (if (s.width == 0.0) 1.0 else s.width)
        }
        class Found(val center: Double, val width: Double, val whole: Boolean)
        fun near(p: Double): Found? {
            var want = needs(p)
            var spot: Pair<Double, Double>? = null
            // How much of a curve it takes depends on where it ends up.
            for (i in 0 until 6) {
                spot = space(line.long, taken, p, want) ?: return null
                if (abs(needs(spot.first) - want) < 0.01) break
                want = needs(spot.first)
            }
            return spot?.let { (center, width) -> Found(center, width, width > want * 0.999) }
        }
        val best = (listOf(at) + taken.flatMap { listOf(it.first, it.second) }).mapNotNull(::near).filter { narrower || it.whole }
            .sortedWith(compareByDescending<Found> { if (narrower) it.width else 0.0 }.thenBy { abs(it.center - at) }).firstOrNull() ?: return false
        o.position = best.center / line.long
        if (!best.whole) o.width = distance(line.at((best.center - best.width / 2) / line.long), line.at((best.center + best.width / 2) / line.long))
        // Its wall ran the other way: hinged and opening as it was.
        if (place.turned && o.type == "door") { o.swingRight = !o.swingRight; o.swingInvert = !o.swingInvert }
        wall.openings += o
        return true
    }

    class Waiting(val o: Opening, val moves: Double, val places: List<Place>)
    val waiting = mutableListOf<Waiting>()
    fun back(s: Cut, at: Double) = Place(s.wall, if (s.from) min(1.0, at / s.cut) else 1 - min(1.0, at / s.cut), false)
    sides.forEachIndexed { i, s ->
        val gone = (s.long - s.cut).let { if (it == 0.0) 1.0 else it }
        // Where another wall carries on in this one's place, its doors and windows stay in it.
        val on = through.find { it.start === s.end || it.end === s.end }
        for (h in s.held) {
            val places = mutableListOf<Place>()
            if (on != null) {
                val away = (h.at - s.cut) / on.across
                val along = (on.end.x - on.start.x) * (c.x - s.end.x) / gone + (on.end.y - on.start.y) * (c.y - s.end.y) / gone > 0
                places += Place(on, (if (on.start === s.end) away else 1 - away).coerceIn(0.0, 1.0), along != s.from)
            }
            val share = max(0.0, h.at - s.cut) / gone / 2
            places += onCurve(if (i == 1) 1 - share else share, if (i == 1) s.from else !s.from)
            // Nothing should open into the space behind the curve, if there's room elsewhere.
            places.add(if (h.at <= s.cut || on != null && behind) 0 else places.size, back(s, h.at))
            // One that doesn't have to move goes before any that do.
            val stays = h.at + h.o.width / 2 <= s.cut || on != null && !behind && h.at - h.o.width / 2 >= s.cut
            waiting += Waiting(h.o, if (stays) 0.0 else abs(h.at - s.cut), places)
        }
    }
    for (s in shortened) for (h in s.held) waiting += Waiting(h.o, max(0.0, h.at + h.o.width / 2 - s.cut), listOf(back(s, h.at)))
    val narrowed = mutableListOf<Opening>()
    val lost = mutableListOf<Opening>()
    for (w in waiting.sortedBy { it.moves }) {
        if (w.places.any { put(w.o, it, false) }) continue
        (if (w.places.any { put(w.o, it, true) }) narrowed else lost) += w.o
    }
    return Rounded(narrowed, lost)
}

/** The middle and width of the space nearest [at] that isn't [taken], as wide as wanted or at least two thirds of that. */
private fun space(long: Double, taken: List<Pair<Double, Double>>, at: Double, width: Double): Pair<Double, Double>? {
    val near = max(0.0, min(long, at))
    if (taken.any { near > it.first && near < it.second }) return null
    val low = max(0.0, taken.filter { it.second <= near }.maxOfOrNull { it.second } ?: 0.0)
    val high = min(long, taken.filter { it.first >= near }.minOfOrNull { it.first } ?: long)
    val fits = min(width, high - low)
    return if (fits < width * 2 / 3) null else max(low + fits / 2, min(high - fits / 2, near)) to fits
}
