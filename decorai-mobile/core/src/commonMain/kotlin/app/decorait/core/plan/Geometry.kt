package app.decorait.core.plan

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

// Measuring, as the web editor does it: the same sums in the same order, so both give the same plan.

internal fun jsRound(v: Double) = floor(v + 0.5)
internal fun distance(ax: Double, ay: Double, bx: Double, by: Double) = sqrt((ax - bx) * (ax - bx) + (ay - by) * (ay - by))
internal fun distance(a: At, b: At) = distance(a.x, a.y, b.x, b.y)
internal fun degrees(dy: Double, dx: Double) = atan2(dy, dx) * 180 / PI
internal fun turned(angle: Double) = ((angle % 360) + 360) % 360

internal fun rotated(p: At, about: At, degrees: Double): Pt {
    val a = degrees * PI / 180
    val x = p.x - about.x
    val y = p.y - about.y
    return Pt(about.x + x * cos(a) - y * sin(a), about.y + x * sin(a) + y * cos(a))
}

/** A place on a wall, and how far along it that is, from 0 to 1. */
internal class OnWall(override val x: Double, override val y: Double, val t: Double) : At

/** Straight across from [p], or null near the wall's ends: those are its corners'. */
internal fun onWall(wall: Wall, p: At): OnWall? {
    val dx = wall.end.x - wall.start.x
    val dy = wall.end.y - wall.start.y
    val square = dx * dx + dy * dy
    if (square == 0.0) return null
    val t = ((p.x - wall.start.x) * dx + (p.y - wall.start.y) * dy) / square
    return if (t <= 0.05 || t >= 0.95) null else OnWall(wall.start.x + t * dx, wall.start.y + t * dy, t)
}

/** The nearest place on the wall. */
internal fun nearestOnWall(wall: Wall, p: At): OnWall {
    val length = distance(wall.start, wall.end)
    if (length == 0.0) return OnWall(wall.start.x, wall.start.y, 0.0)
    val dx = (wall.end.x - wall.start.x) / length
    val dy = (wall.end.y - wall.start.y) / length
    val t = (((p.x - wall.start.x) * dx + (p.y - wall.start.y) * dy) / length).coerceIn(0.0, 1.0)
    return OnWall(wall.start.x + t * (wall.end.x - wall.start.x), wall.start.y + t * (wall.end.y - wall.start.y), t)
}

internal fun toLine(p: At, a: At, b: At): Double {
    val dx = b.x - a.x
    val dy = b.y - a.y
    val square = dx * dx + dy * dy
    val t = if (square == 0.0) 0.0 else (((p.x - a.x) * dx + (p.y - a.y) * dy) / square).coerceIn(0.0, 1.0)
    return distance(p.x, p.y, a.x + t * dx, a.y + t * dy)
}

/** Points along a wall: two, or many when it bends. */
internal fun Wall.path(steps: Int = 16): List<At> {
    val c = control ?: return listOf(start, end)
    return (0..steps).map { i ->
        val t = i.toDouble() / steps
        val u = 1 - t
        Pt(u * u * start.x + 2 * u * t * c.x + t * t * end.x, u * u * start.y + 2 * u * t * c.y + t * t * end.y)
    }
}

/** Its corners as turned. With [by] under 1, of what's drawn rather than the space it's drawn in. */
internal fun Item.cornersAround(by: Double = 1.0): List<Pt> {
    val a = rotation * PI / 180
    val c = cos(a)
    val s = sin(a)
    val cx = x + width / 2
    val cy = y + height / 2
    val w = width / 2 * by
    val h = height / 2 * by
    return listOf(-w to -h, w to -h, w to h, -w to h).map { (u, v) -> Pt(cx + u * c - v * s, cy + u * s + v * c) }
}

internal class Box(val x: Double, val y: Double, val width: Double, val height: Double) {
    val right get() = x + width
    val bottom get() = y + height
    val middle get() = Pt(x + width / 2, y + height / 2)
    operator fun contains(p: At) = p.x in x..right && p.y in y..bottom

    companion object {
        fun around(points: Iterable<At>): Box? {
            var x1 = Double.POSITIVE_INFINITY; var y1 = x1
            var x2 = Double.NEGATIVE_INFINITY; var y2 = x2
            for (p in points) { x1 = min(x1, p.x); y1 = min(y1, p.y); x2 = max(x2, p.x); y2 = max(y2, p.y) }
            return if (x1.isInfinite()) null else Box(x1, y1, x2 - x1, y2 - y1)
        }
    }
}

/** Whether the line from [a] to [b] is in or across the box. */
internal fun Box.touches(a: At, b: At): Boolean {
    if (a in this || b in this) return true
    val c = listOf(Pt(x, y), Pt(right, y), Pt(right, bottom), Pt(x, bottom))
    return c.indices.any { cross(a, b, c[it], c[(it + 1) % 4]) }
}

private fun cross(a: At, b: At, c: At, d: At): Boolean {
    fun side(p: At, q: At, r: At) = (r.x - p.x) * (q.y - p.y) - (q.x - p.x) * (r.y - p.y)
    fun on(p: At, q: At, r: At) = r.x in min(p.x, q.x)..max(p.x, q.x) && r.y in min(p.y, q.y)..max(p.y, q.y)
    val d1 = side(c, d, a)
    val d2 = side(c, d, b)
    val d3 = side(a, b, c)
    val d4 = side(a, b, d)
    if (d1 * d2 < 0 && d3 * d4 < 0) return true
    return d1 == 0.0 && on(c, d, a) || d2 == 0.0 && on(c, d, b) || d3 == 0.0 && on(a, b, c) || d4 == 0.0 && on(a, b, d)
}

/** The web's snapping. Everything here is in the plan's units. */
internal class Snapping(private val plan: Plan) {
    var on = true
    /** The "Snap threshold" they set, from 8 to 50. */
    var threshold = 30.0
        set(v) { field = v; release = min(60.0, max(v + 15, 40.0)); axis = max(14.0, jsRound(v * 0.9)) }
    private var release = 45.0
    private var axis = 25.0
    /** What a finger covers. A screen this small is seldom zoomed in enough for the web's distances. */
    var finger = 0.0
    var usualWall = 8.0

    val reach get() = max(threshold, finger)
    private val releaseNow get() = max(release, finger * 1.4)
    private val axisNow get() = max(axis, finger * 0.7)

    /** Lines to show from corners the point is level with. Upright if [upright]. */
    class Guide(val corner: Corner, val upright: Boolean)
    var guides: List<Guide> = emptyList()

    class Held(override val x: Double, override val y: Double, val corner: Corner? = null, val wall: Wall? = null) : At
    var held: Held? = null

    fun corner(p: At, except: Corner? = null) = plan.corners.find { it !== except && distance(it, p) < reach }

    fun wall(p: At, /** Not the walls that meet here. */ except: Corner? = null): Pair<Wall, OnWall>? {
        var best: Pair<Wall, OnWall>? = null
        var near = reach
        for (wall in plan.walls) {
            if (wall.control != null || distance(wall.start, p) < reach || distance(wall.end, p) < reach) continue
            if (except != null && (wall.start === except || wall.end === except)) continue
            val at = onWall(wall, p) ?: continue
            val d = distance(at, p)
            if (d < near) { near = d; best = wall to at }
        }
        return best
    }

    /** A corner or line on a picture they're tracing. */
    fun onPicture(p: At) = Snaps.nearest(plan.pictures, p, reach)

    /** Where [p] is held while a wall is drawn from [from], or null. Holds until it's well away. */
    fun magnet(p: At, from: Corner?): Held? {
        held?.let { h ->
            if (h.wall != null) {
                if (toLine(p, h.wall.start, h.wall.end) < releaseNow) {
                    val at = nearestOnWall(h.wall, p)
                    return Held(at.x, at.y, wall = h.wall).also { held = it }
                }
            } else if (distance(p, h) < releaseNow) return h
        }
        val corner = corner(p)
        held = if (corner != null && corner !== from) Held(corner.x, corner.y, corner)
        else wall(p, from)?.let { (wall, at) -> Held(at.x, at.y, wall = wall) } ?: onPicture(p)?.let { Held(it.x, it.y) }
        return held
    }

    /** Level or upright from [from], in line with other corners, and square to a wall that ends there. */
    fun line(from: At, to: At): Pt {
        var x = to.x
        var y = to.y
        val dx = x - from.x
        val dy = y - from.y
        if (abs(dy) <= axisNow && abs(dx) > abs(dy)) y = from.y else if (abs(dx) <= axisNow && abs(dy) > abs(dx)) x = from.x
        val level = align(Pt(x, y), from)
        x = level.x
        y = level.y
        val wall = (from as? Corner)?.walls?.firstOrNull() ?: return level
        val other = if (wall.start === from) wall.end else wall.start
        val base = atan2(other.y - from.y, other.x - from.x)
        val length = distance(x, y, from.x, from.y)
        if (length < 2) return level
        var angle = atan2(y - from.y, x - from.x) - base
        while (angle > PI) angle -= 2 * PI
        while (angle < -PI) angle += 2 * PI
        val best = listOf(0.0, PI / 2, PI, -PI / 2).map { it to abs(angle - it).let { d -> if (d > PI) 2 * PI - d else d } }.filter { it.second <= SQUARE * PI / 180 }.minByOrNull { it.second }
            ?: return level
        return Pt(from.x + length * cos(base + best.first), from.y + length * sin(base + best.first))
    }

    /** In line with the nearest corner across and down. */
    fun align(to: At, from: At?): Pt {
        var x = to.x
        var y = to.y
        val across = level(plan.corners.filter { it !== from }, x) { it.x }
        val down = level(plan.corners.filter { it !== from }, y) { it.y }
        if (across != null && (from == null || x != from.x)) x = across.x
        if (down != null && (from == null || y != from.y)) y = down.y
        guides = listOfNotNull(across?.takeIf { it.x == x }?.let { Guide(it, true) }, down?.takeIf { it.y == y }?.let { Guide(it, false) })
        return Pt(x, y)
    }

    private fun level(corners: List<Corner>, v: Double, of: (Corner) -> Double) = corners.minByOrNull { abs(v - of(it)) }?.takeIf { abs(v - of(it)) <= axisNow }

    /** Where a corner being dragged goes: another corner, a wall, or a square or straight angle. */
    fun drag(corner: Corner, to: At): Pt {
        corner(to, corner)?.let { return Pt(it.x, it.y) }
        wall(to, corner)?.let { (_, at) -> return Pt(at.x, at.y) }
        return square(corner, to) ?: Pt(to.x, to.y)
    }

    internal fun square(corner: Corner, to: At): Pt? {
        val others = corner.walls.map { if (it.start === corner) it.end else it.start }
        var best: Pt? = null
        var near = max(CORNER_ANGLE, finger * 0.7)
        fun consider(x: Double, y: Double) { val d = distance(to.x, to.y, x, y); if (d < near) { near = d; best = Pt(x, y) } }
        for (i in others.indices) for (j in i + 1 until others.size) {
            val a = others[i]
            val b = others[j]
            val dx = b.x - a.x
            val dy = b.y - a.y
            val middle = Pt((a.x + b.x) / 2, (a.y + b.y) / 2)
            val r = sqrt(dx * dx + dy * dy) / 2
            if (r >= 1) {
                val length = distance(to, middle).let { if (it == 0.0) 1.0 else it }
                consider(middle.x + r * ((to.x - middle.x) / length), middle.y + r * ((to.y - middle.y) / length))
            }
            val square = dx * dx + dy * dy
            if (square >= 1) {
                val t = ((to.x - a.x) * dx + (to.y - a.y) * dy) / square
                consider(a.x + t * dx, a.y + t * dy)
            }
        }
        return best
    }

    /** How far walls being dragged really go. [from] is where their corners were. */
    fun walls(from: Map<Corner, Pt>, moving: Set<Wall>, dx: Double, dy: Double): Pt {
        var x = dx
        var y = dy
        var near = reach
        var pull: Pt? = null
        fun consider(at: Pt, to: At) { val d = distance(to, at); if (d < near) { near = d; pull = Pt(to.x - at.x, to.y - at.y) } }
        for (was in from.values) {
            val at = Pt(was.x + dx, was.y + dy)
            for (c in plan.corners) if (c !in from) consider(at, c)
            for (w in plan.walls) if (w !in moving && w.control == null && distance(w.start, w.end) > 0) consider(at, nearestOnWall(w, at))
        }
        pull?.let { x += it.x; y += it.y }
        val still = plan.corners.filter { it !in from }
        val across = from.values.mapNotNull { p -> level(still, p.x + x) { it.x }?.let { it to it.x - (p.x + x) } }.minByOrNull { abs(it.second) }
        val down = from.values.mapNotNull { p -> level(still, p.y + y) { it.y }?.let { it to it.y - (p.y + y) } }.minByOrNull { abs(it.second) }
        across?.let { x += it.second }
        down?.let { y += it.second }
        guides = listOfNotNull(across?.let { Guide(it.first, true) }, down?.let { Guide(it.first, false) })
        return Pt(x, y)
    }

    /** An end of a door or window on a wall near [p]. */
    fun opening(p: At): Pair<Wall, OnWall>? {
        corner(p)?.let { c -> c.walls.filter { it.control == null }.minByOrNull { toLine(p, it.start, it.end) }?.let { return it to nearestOnWall(it, c) } }
        wall(p)?.let { (wall, at) -> return wall to nearestOnWall(wall, at) }
        return plan.walls.filter { it.control == null && toLine(p, it.start, it.end) < reach }.minByOrNull { toLine(p, it.start, it.end) }?.let { it to nearestOnWall(it, p) }
    }

    /** An end of one that's on no wall. */
    fun freeOpening(p: At): Pt = corner(p)?.let { Pt(it.x, it.y) } ?: if (on) grid(p, SCALE) else Pt(p.x, p.y)

    fun grid(p: At, step: Double) = if (on) Pt(jsRound(p.x / step) * step, jsRound(p.y / step) * step) else Pt(p.x, p.y)

    /** Furniture goes by quarter feet, and flat against a wall that's near. */
    fun furniture(item: Item, to: At): Pt {
        val at = grid(to, SCALE / 4)
        val moved = Item(item.id, item.typeId, item.name, at.x, at.y, item.width, item.height, item.rotation)
        var near = FURNITURE_WALL
        var best: Pair<Pt, OnWall>? = null
        for (wall in plan.walls) for (c in moved.cornersAround()) {
            val on = nearestOnWall(wall, c)
            val d = distance(on, c)
            if (d < near) { near = d; best = c to on }
        }
        val (corner, wall) = best ?: return at
        if (near < 1e-9) return at
        val shift = (usualWall / 2 - near) / near
        return Pt(at.x + (corner.x - wall.x) * shift, at.y + (corner.y - wall.y) * shift)
    }

    /** Square to the nearest wall, or to the page. */
    fun turn(item: Item, angle: Double): Double {
        val wall = plan.walls.minByOrNull { toLine(item.middle, it.start, it.end) }?.takeIf { toLine(item.middle, it.start, it.end) < 100 }
        val along = wall?.let { turned(degrees(it.end.y - it.start.y, it.end.x - it.start.x)) }
        val to = (if (along == null) emptyList() else listOf(along + 90, along - 90, along, along + 180).map(::turned)) + listOf(0.0, 90.0, 180.0, 270.0)
        return to.find { a -> abs(angle - a).let { if (it > 180) 360 - it else it } < 15 } ?: angle
    }

    companion object {
        private const val SQUARE = 2.5
        private const val CORNER_ANGLE = 25.0
        private const val FURNITURE_WALL = 25.0
    }
}
