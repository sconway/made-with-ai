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

/** Straight across from [p], or null off the end of the wall. */
internal fun onWall(wall: Wall, p: At): OnWall? {
    val dx = wall.end.x - wall.start.x
    val dy = wall.end.y - wall.start.y
    val square = dx * dx + dy * dy
    if (square == 0.0) return null
    val t = ((p.x - wall.start.x) * dx + (p.y - wall.start.y) * dy) / square
    return if (t <= 0 || t >= 1) null else OnWall(wall.start.x + t * dx, wall.start.y + t * dy, t)
}

/** The nearest place on the wall, around the curve if it bends. */
internal fun nearestOnWall(wall: Wall, p: At): OnWall = if (wall.control == null) nearestStraight(wall, p) else CurvedLine(wall).nearest(p)

/** The nearest place on the straight line between the wall's ends. */
private fun nearestStraight(wall: Wall, p: At): OnWall {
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

/** Closer than this, a quarter of an inch, is the same point. */
internal const val TOUCH = 1.0

/** How far along [a] to [b] [p] is, from 0 to 1, or null when it isn't on that line. */
internal fun along(p: At, a: At, b: At): Double? {
    val dx = b.x - a.x
    val dy = b.y - a.y
    val square = dx * dx + dy * dy
    if (square == 0.0) return null
    val t = (((p.x - a.x) * dx + (p.y - a.y) * dy) / square).coerceIn(0.0, 1.0)
    return if (distance(p.x, p.y, a.x + t * dx, a.y + t * dy) <= TOUCH) t else null
}

/** How far along each of two lines they cross, or null. Parallel ones never do. */
internal fun crossing(a: At, b: At, c: At, d: At): Pair<Double, Double>? {
    val rx = b.x - a.x
    val ry = b.y - a.y
    val sx = d.x - c.x
    val sy = d.y - c.y
    val den = rx * sy - ry * sx
    if (den == 0.0 || abs(den) < 1e-9 * distance(a, b) * distance(c, d)) return null
    val t = ((c.x - a.x) * sy - (c.y - a.y) * sx) / den
    val u = ((c.x - a.x) * ry - (c.y - a.y) * rx) / den
    return if (t in 0.0..1.0 && u in 0.0..1.0) t to u else null
}

private const val CURVE_STEPS = 16

/** The wall's line as points: two, or many when it bends. Where a door or window is, it's flat. */
internal fun Wall.path(): List<At> = if (control == null || openings.isEmpty()) curve(CURVE_STEPS) else pieces().let { p -> listOf(p[0].a) + p.map { it.b } }

private fun Wall.curve(steps: Int): List<At> {
    val c = control ?: return listOf(start, end)
    return (0..steps).map { i ->
        val t = i.toDouble() / steps
        val u = 1 - t
        Pt(u * u * start.x + 2 * u * t * c.x + t * t * end.x, u * u * start.y + 2 * u * t * c.y + t * t * end.y)
    }
}

/** A wall measured along its line, around the curve if it has one. */
internal class CurvedLine(wall: Wall) {
    val points = wall.curve(CURVE_STEPS * 4)
    /** How far along each of [points] is. */
    val ends = DoubleArray(points.size).also { for (i in 1 until points.size) it[i] = it[i - 1] + distance(points[i - 1], points[i]) }
    val long get() = ends.last()

    /** The place that share of the way along it, from 0 to 1. */
    fun at(share: Double): Pt {
        // Rounding can put the very end a hair past it.
        val i = ends.indexOfFirst { it > 0 && it >= share * long }.let { if (it < 0) points.size - 1 else it }
        val a = points[i - 1]
        val b = points[i]
        val piece = (ends[i] - ends[i - 1]).let { if (it == 0.0) 1.0 else it }
        val on = share * long - ends[i - 1]
        return Pt(a.x + (b.x - a.x) / piece * on, a.y + (b.y - a.y) / piece * on)
    }

    fun nearest(p: At): OnWall {
        var best = OnWall(points[0].x, points[0].y, 0.0)
        var near = Double.POSITIVE_INFINITY
        for (i in 1 until points.size) {
            val a = points[i - 1]
            val b = points[i]
            val dx = b.x - a.x
            val dy = b.y - a.y
            val square = dx * dx + dy * dy
            val t = if (square == 0.0) 0.0 else (((p.x - a.x) * dx + (p.y - a.y) * dy) / square).coerceIn(0.0, 1.0)
            val away = distance(p.x, p.y, a.x + dx * t, a.y + dy * t)
            if (away < near) { near = away; best = OnWall(a.x + dx * t, a.y + dy * t, if (long > 0) (ends[i - 1] + (ends[i] - ends[i - 1]) * t) / long else 0.0) }
        }
        return best
    }
}

/** Where a wall's door or window is: its two ends, the way it runs ([dx], [dy], one long), how wide it is, and what it takes up along the wall. */
internal class Spot(val a: Pt, val b: Pt, val middle: Pt, val dx: Double, val dy: Double, val width: Double, val from: Double, val to: Double)

/** On a curved wall it's flat, straight from one place on the curve to another, and stays within the wall's ends. */
internal fun Wall.spot(o: Opening, line: CurvedLine? = null): Spot {
    if (control == null) {
        val long = distance(start, end)
        val dx = if (long > 0) (end.x - start.x) / long else 0.0
        val dy = if (long > 0) (end.y - start.y) / long else 0.0
        val m = Pt(start.x + o.position * (end.x - start.x), start.y + o.position * (end.y - start.y))
        val half = o.width / 2
        return Spot(Pt(m.x - dx * half, m.y - dy * half), Pt(m.x + dx * half, m.y + dy * half), m, dx, dy, o.width, o.position * long - half, o.position * long + half)
    }
    val on = line ?: CurvedLine(this)
    val long = on.long
    // Around the curve it's a little further than straight across.
    var half = min(o.width, long) / 2
    var middle = 0.0
    var a = Pt(start.x, start.y)
    var b = a
    var wide = 0.0
    for (i in 0 until 24) {
        middle = max(half, min(long - half, o.position * long))
        a = on.at((middle - half) / long)
        b = on.at((middle + half) / long)
        wide = distance(a, b)
        if (i == 23 || abs(wide - o.width) < 1e-4 * o.width || wide == 0.0 || wide.isNaN() || half >= long / 2 && wide < o.width) break
        half = min(long / 2, half * o.width / wide)
    }
    val by = if (wide == 0.0) 1.0 else wide
    return Spot(a, b, Pt((a.x + b.x) / 2, (a.y + b.y) / 2), (b.x - a.x) / by, (b.y - a.y) / by, wide, middle - half, middle + half)
}

/** A short straight piece of a curved wall, and the doors and windows on it: where in it, from 0 to 1, and how wide. */
internal class WallPiece(val a: Pt, val b: Pt, val openings: List<Held>) { class Held(val of: Opening, val position: Double, val width: Double) }

/** The whole of a curved wall, each door and window on a piece its own size. */
internal fun Wall.pieces(): List<WallPiece> {
    class Flat(val a: Pt, val b: Pt, val from: Double, val to: Double, val openings: List<Opening>)
    class Mark(val at: Double, val p: Pt, val openings: List<Opening> = emptyList())
    val line = CurvedLine(this)
    val flat = mutableListOf<Flat>()
    for (f in openings.map { o -> spot(o, line).let { Flat(it.a, it.b, it.from, it.to, listOf(o)) } }.sortedBy { it.from }) {
        // Two that overlap share a piece.
        val last = flat.lastOrNull()?.takeIf { f.from < it.to - 0.01 }
        if (last == null) { flat += f; continue }
        val further = if (f.to > last.to) f else last
        flat[flat.size - 1] = Flat(last.a, further.b, last.from, further.to, last.openings + f.openings)
    }
    // The curve between them, with no slivers beside them.
    val marks = mutableListOf<Mark>()
    val near = line.long / CURVE_STEPS / 4
    for (i in line.points.indices step 4) {
        val at = line.ends[i]
        val room = if (i == 0 || i == line.points.size - 1) 0.01 else near
        if (flat.all { at < it.from - room || at > it.to + room }) marks += Mark(at, Pt(line.points[i].x, line.points[i].y))
    }
    for (f in flat) { marks += Mark(f.from, f.a, f.openings); marks += Mark(f.to, f.b) }
    marks.sortBy { it.at }
    return marks.zipWithNext { a, b ->
        val across = distance(a.p, b.p).let { if (it == 0.0) 1.0 else it }
        WallPiece(a.p, b.p, a.openings.map { o ->
            if (a.openings.size == 1) return@map WallPiece.Held(o, 0.5, across)
            val s = spot(o, line)
            WallPiece.Held(o, ((s.middle.x - a.p.x) * (b.p.x - a.p.x) + (s.middle.y - a.p.y) * (b.p.y - a.p.y)) / (across * across), s.width)
        })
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
    /** How near a finger has to come to snap, in points on the screen: zooming in makes it finer. */
    var threshold = 14.0
    var zoom = 1.0

    /** The same on the plan. It doesn't grow past two feet, however far out it's zoomed. */
    val reach get() = min(threshold / zoom, FURTHEST)
    /** How far to go to be let go again. */
    private val release get() = reach * 1.5
    private val axis get() = reach * 0.9

    /** Lines to show from corners the point is level with. Upright if [upright]. */
    class Guide(val corner: At, val upright: Boolean)
    var guides: List<Guide> = emptyList()

    class Held(override val x: Double, override val y: Double, val corner: Corner? = null, val wall: Wall? = null) : At
    var held: Held? = null
    /** Corners of the floor drawn faintly underneath, to line up with too. */
    var beneath: List<At> = emptyList()

    fun corner(p: At, except: At? = null) = plan.corners.filter { it !== except }.minByOrNull { distance(it, p) }?.takeIf { distance(it, p) < reach }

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
    fun magnet(p: At, from: At?): Held? {
        held?.let { h ->
            if (h.wall != null) {
                if (toLine(p, h.wall.start, h.wall.end) < release) {
                    val at = alongWall(h.wall, nearestOnWall(h.wall, p), from)
                    return Held(at.x, at.y, wall = h.wall).also { held = it }
                }
            } else if (distance(p, h) < release) return h
        }
        val corner = corner(p)
        held = if (corner != null && corner !== from) Held(corner.x, corner.y, corner)
        else wall(p, from as? Corner)?.let { (wall, on) -> alongWall(wall, on, from).let { Held(it.x, it.y, wall = wall) } } ?: (beneath.minByOrNull { distance(it, p) }?.takeIf { distance(it, p) < reach } ?: onPicture(p))?.let { Held(it.x, it.y) }
        return held
    }

    /** On a level or upright wall: straight across from where the wall being drawn starts, or on the grid. */
    private fun alongWall(wall: Wall, at: At, from: At?): Pt {
        fun on(v: Double, start: Double?, a: Double, b: Double) = (if (start != null && abs(start - v) <= axis) start else onGrid(v)).coerceIn(min(a, b), max(a, b))
        return when {
            abs(wall.end.y - wall.start.y) < 1 -> Pt(on(at.x, from?.x, wall.start.x, wall.end.x), at.y)
            abs(wall.end.x - wall.start.x) < 1 -> Pt(at.x, on(at.y, from?.y, wall.start.y, wall.end.y))
            else -> Pt(at.x, at.y)
        }
    }

    /** Level or upright from [from], in line with other corners, square to a wall that ends there, or on the grid. */
    fun line(from: At, to: At): Pt {
        var x = to.x
        var y = to.y
        val dx = x - from.x
        val dy = y - from.y
        if (abs(dy) <= axis && abs(dx) > abs(dy)) y = from.y else if (abs(dx) <= axis && abs(dy) > abs(dx)) x = from.x
        val level = align(Pt(x, y), from)
        x = level.x
        y = level.y
        val wall = (from as? Corner)?.walls?.firstOrNull() ?: return unlessHeld(level, from)
        val other = if (wall.start === from) wall.end else wall.start
        val base = atan2(other.y - from.y, other.x - from.x)
        val length = distance(x, y, from.x, from.y)
        if (length < 2) return unlessHeld(level, from)
        var angle = atan2(y - from.y, x - from.x) - base
        while (angle > PI) angle -= 2 * PI
        while (angle < -PI) angle += 2 * PI
        val best = listOf(0.0, PI / 2, PI, -PI / 2).map { it to abs(angle - it).let { d -> if (d > PI) 2 * PI - d else d } }.filter { it.second <= SQUARE * PI / 180 }.minByOrNull { it.second }
            ?.takeIf { it.second > 1e-6 } ?: return unlessHeld(level, from)
        // In line with a slanted wall, or square to it: the angle is kept, and the length goes in steps.
        val step = Measure.gridStep(plan.unit)
        val stepped = max(step, jsRound(length / step) * step)
        return Pt(from.x + stepped * cos(base + best.first), from.y + stepped * sin(base + best.first))
    }

    /** A corner of a rectangle being dragged out from [from]: in line with other corners, or on the grid. */
    fun rectangle(to: At, from: At?): Pt {
        guides = emptyList()
        return if (on) unlessHeld(align(to, from), from) else Pt(to.x, to.y)
    }

    /** Each way goes on the grid, unless it's level with the start or another corner. */
    private fun unlessHeld(p: Pt, from: At?) = Pt(
        if (p.x == from?.x || guides.any { it.upright }) p.x else onGrid(p.x),
        if (p.y == from?.y || guides.any { !it.upright }) p.y else onGrid(p.y),
    )

    /** In line with the nearest corner across and down. */
    fun align(to: At, from: At?): Pt {
        var x = to.x
        var y = to.y
        val others = plan.corners.filter { it !== from } + beneath
        val across = level(others, x) { it.x }
        val down = level(others, y) { it.y }
        if (across != null && (from == null || x != from.x)) x = across.x
        if (down != null && (from == null || y != from.y)) y = down.y
        guides = listOfNotNull(across?.takeIf { it.x == x }?.let { Guide(it, true) }, down?.takeIf { it.y == y }?.let { Guide(it, false) })
        return Pt(x, y)
    }

    private fun level(corners: List<At>, v: Double, of: (At) -> Double) = corners.minByOrNull { abs(v - of(it)) }?.takeIf { abs(v - of(it)) <= axis }

    /** Where a corner being dragged goes: another corner, a wall, a square or straight angle, or the grid. */
    fun drag(corner: Corner, to: At): Pt {
        corner(to, corner)?.let { return Pt(it.x, it.y) }
        wall(to, corner)?.let { (_, at) -> return Pt(at.x, at.y) }
        return square(corner, to) ?: grid(to)
    }

    internal fun square(corner: Corner, to: At): Pt? {
        val others = corner.walls.map { if (it.start === corner) it.end else it.start }
        var best: Pt? = null
        var near = reach * 0.8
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
            // A wall joined to one being dragged stretches with it: held to that, it couldn't move.
            for (w in plan.walls) if (w !in moving && w.start !in from && w.end !in from && w.control == null && distance(w.start, w.end) > 0) consider(at, nearestOnWall(w, at))
        }
        pull?.let { x += it.x; y += it.y }
        val still = plan.corners.filter { it !in from }
        val across = from.values.mapNotNull { p -> level(still, p.x + x) { it.x }?.let { it to it.x - (p.x + x) } }.minByOrNull { abs(it.second) }
        val down = from.values.mapNotNull { p -> level(still, p.y + y) { it.y }?.let { it to it.y - (p.y + y) } }.minByOrNull { abs(it.second) }
        across?.let { x += it.second }
        down?.let { y += it.second }
        guides = listOfNotNull(across?.let { Guide(it.first, true) }, down?.let { Guide(it.first, false) })
        val first = from.values.firstOrNull()
        if (first != null && pull == null) {
            // Barely dragged one way, it stays put that way: a wall off the grid doesn't jump sideways.
            val step = Measure.gridStep(plan.unit)
            if (across == null) x = if (abs(dx) < step) 0.0 else onGrid(first.x + x) - first.x
            if (down == null) y = if (abs(dy) < step) 0.0 else onGrid(first.y + y) - first.y
        }
        return Pt(x, y)
    }

    /** An end of a door or window on a wall near [p]: at a corner, on [begun]'s wall if it's one of those that meet there. */
    fun opening(p: At, begun: Wall? = null): Pair<Wall, OnWall>? {
        fun nearest(walls: List<Wall>) = walls.map { it to nearestOnWall(it, p) }.minByOrNull { distance(it.second, p) }
        corner(p)?.let { c -> (begun?.takeIf { it in c.walls } ?: nearest(c.walls)?.first)?.let { return it to nearestOnWall(it, c) } }
        return nearest(plan.walls)?.takeIf { distance(it.second, p) < reach }
    }

    /** An end of one that's on no wall. */
    fun freeOpening(p: At): Pt = corner(p)?.let { Pt(it.x, it.y) } ?: grid(p)

    private fun onGrid(v: Double) = Measure.gridStep(plan.unit).let { jsRound(v / it) * it }
    fun grid(p: At) = if (on) Pt(onGrid(p.x), onGrid(p.y)) else Pt(p.x, p.y)

    /** Furniture goes on the grid, and flat against the face of a wall that's near. */
    fun furniture(item: Item, to: At): Pt {
        val at = grid(to)
        val moved = Item(item.id, item.typeId, item.name, at.x, at.y, item.width, item.height, item.rotation)
        var near = Double.POSITIVE_INFINITY
        var best: Pair<Pt, OnWall>? = null
        var half = 0.0
        for (wall in plan.walls) for (c in moved.cornersAround()) {
            // As the web has it, a curved wall holds furniture as if it were straight.
            val on = nearestStraight(wall, c)
            val d = distance(on, c)
            if (d < near) { near = d; best = c to on; half = (wall.thickness ?: plan.wallThickness) / 2 }
        }
        val (corner, wall) = best ?: return at
        if (near - half >= reach || near < 1e-9) return at
        val shift = (half - near) / near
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
        private const val FURTHEST = 100.0
    }
}
