package app.decorait.core.plan

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

/** Across the plan, down the plan, and up from the floor. */
internal class V(val x: Double, val y: Double, val z: Double) {
    operator fun plus(o: V) = V(x + o.x, y + o.y, z + o.z)
    operator fun minus(o: V) = V(x - o.x, y - o.y, z - o.z)
    operator fun times(by: Double) = V(x * by, y * by, z * by)
    fun dot(o: V) = x * o.x + y * o.y + z * o.z
    fun unit(): V { val l = sqrt(dot(this)); return if (l == 0.0) this else V(x / l, y / l, z / l) }
}

/**
 * What a floor is built of, as flat shapes: buildFloor in the web app's src/room3d/scene.js. The pictures of a room
 * (RoomGuide) and the view of a whole floor (FloorScene) each draw them their own way.
 * @param stand where someone looks from: a double door's leaves right there would be in the way
 */
internal abstract class FloorBlocks(protected val floor: Floor, private val stand: Pt? = null) {
    /** A color, with a [glow] of its own, or [clear] as glass is, or a [picture] of a floor. */
    internal class Paint(val hex: Int, glow: Int? = null, val clear: Boolean = false, val picture: FloorPicture? = null) {
        val color = linear(hex)
        val glow = glow?.let { linear(it).map { c -> c * 0.9 }.toDoubleArray() }
    }

    protected val ceiling = floor.ceiling
    private val painted = floor.rooms.mapNotNull { r -> r.finish.wall?.let { r.points to Paint(FloorPattern.hex(it.color)) } }

    protected abstract fun face(shape: List<V>, facing: V, paint: Paint)

    /** The upright sides of a shape whose corners go round clockwise on the plan. */
    protected fun sides(c: List<Pt>, low: Double, high: Double, paint: Paint, each: List<Paint>? = null) {
        for (i in c.indices) {
            val a = c[i]
            val b = c[(i + 1) % c.size]
            face(listOf(V(a.x, a.y, low), V(b.x, b.y, low), V(b.x, b.y, high), V(a.x, a.y, high)), V(b.y - a.y, a.x - b.x, 0.0).unit(), each?.get(i) ?: paint)
        }
    }

    /** A wall with its doors and windows. Seen from above, [low] is given what's left of it while it's cut away. */
    protected fun wall(w: Floor.Side, low: ((() -> Unit) -> Unit)? = null) {
        val length = distance(w.a, w.b)
        if (length < 0.05) return
        fun at(t: Double) = Pt(w.a.x + (w.b.x - w.a.x) / length * t, w.a.y + (w.b.y - w.a.y) / length * t)
        fun slab(from: Double, to: Double, low: Double, high: Double, thick: Double, paint: Paint) {
            if (to - from < 0.02 || high - low < 0.01) return
            val a = at(from)
            val b = at(to)
            val middle = Pt((a.x + b.x) / 2, (a.y + b.y) / 2)
            // Each long side of a wall wears the paint of the room it's in.
            val off = (thick / 2 + 0.2) / length
            fun side(way: Int) = Pt(middle.x + (w.b.y - w.a.y) * off * way, middle.y - (w.b.x - w.a.x) * off * way).let { p -> painted.find { inside(p, it.first) }?.second } ?: paint
            val sides = if (paint === WALL && painted.isNotEmpty()) listOf(side(1), paint, side(-1), paint) else null
            box(middle, to - from, thick, degrees(w.b.y - w.a.y, w.b.x - w.a.x), low, high, paint, sides)
        }
        val thick = max(0.25, w.thickness)
        // From outside, corners show: each wall runs on to the far face of the next.
        val reach = if (low == null) 0.0 else thick / 2
        val first = if (w.stopsAtA) 0.0 else -reach
        val last = length + if (w.stopsAtB) 0.0 else reach
        fun solid(from: Double, to: Double) {
            slab(from, to, 0.0, ceiling, thick, WALL)
            low?.invoke { slab(from, to, 0.0, LOW, thick, CAP) }
        }
        var done = first
        for ((h, s, e) in w.holes.map { Triple(it, max(0.0, it.position * length - it.width / 2), min(length, it.position * length + it.width / 2)) }.filter { it.third > it.second }.sortedBy { it.second }) {
            if (s > done) solid(done, s)
            val (sill, head) = h.heights(ceiling).let { it.sill to it.sill + it.tall }
            slab(s, e, head, ceiling, thick, WALL)
            if (h.type == "window") {
                slab(s, e, 0.0, sill, thick, WALL)
                slab(s, e, sill, head, 0.06, GLASS)
                // Without a bar and a sill it reads as a hole.
                slab((s + e) / 2 - 0.04, (s + e) / 2 + 0.04, sill, head, thick * 0.6, FRAME)
                slab(s, e, max(0.0, sill - 0.08), max(0.05, sill), thick + 0.15, FRAME)
            } else h.door?.let { leaves(it, h.look, at((s + e) / 2), Pt((w.b.x - w.a.x) / length, (w.b.y - w.a.y) / length), e - s, thick, head - 0.05) }
            done = max(done, e)
        }
        if (done < last) solid(done, last)
        if (low != null) slab(first, last, ceiling, ceiling + TOP, thick, CAP)
    }

    /** A door that swings is an open doorway, and a pocket door is in its wall. The rest show their leaves, unless someone would [stand] right there. */
    private fun leaves(kind: DoorKind, look: Floor.Look, middle: Pt, u: Pt, wide: Double, thick: Double, top: Double) {
        if (kind == DoorKind.SWING || kind == DoorKind.POCKET || kind == DoorKind.OPEN || stand != null && distance(stand, middle) < wide * 0.75 + 1) return
        val turn = if (look.out) -1 else 1
        fun point(p: Pt) = Pt(middle.x + u.x * p.x - u.y * p.y * turn, middle.y + u.y * p.x + u.x * p.y * turn)
        // One to the outside is a patio door.
        val glass = kind == DoorKind.SLIDING && listOf(1, -1).any { s -> point(Pt(0.0, s * (thick / 2 + 0.5))).let { p -> floor.rooms.none { inside(p, it.points) } } }
        for ((a, b) in doorShape(kind, look.right, wide - 0.16, thick, 1.0).lines) leaf(point(a), point(b), glass, top)
    }

    /** One leaf: solid, or glass in a frame. */
    private fun leaf(p: Pt, q: Pt, glass: Boolean, top: Double) {
        val length = distance(p, q)
        fun part(from: Double, to: Double, low: Double, high: Double, deep: Double, paint: Paint) {
            if (to - from < 0.02 || high - low < 0.01) return
            val middle = (from + to) / 2 / length
            box(Pt(p.x + (q.x - p.x) * middle, p.y + (q.y - p.y) * middle), to - from, deep, degrees(q.y - p.y, q.x - p.x), low, high, paint)
        }
        if (!glass) return part(0.0, length, 0.03, top, 0.14, LEAF)
        val rail = 0.2
        part(0.0, length, 0.03 + rail, top - rail, 0.05, GLASS)
        part(0.0, length, 0.03, 0.03 + rail, 0.12, FRAME)
        part(0.0, length, top - rail, top, 0.12, FRAME)
        for (d in listOf(0.0, length - rail)) part(d, d + rail, 0.03, top, 0.12, FRAME)
    }

    protected fun solid(f: Floor.Piece, s: Solid) {
        val at = rotated(Pt(f.x + s.x, f.y + s.y), Pt(f.x, f.y), f.rotation)
        val paint = Paint(s.color, clear = s.clear)
        if (s.ball) return ball(f, s, at, paint)
        if (!s.round) return box(at, s.w, s.d, f.rotation, s.low, s.high, paint)
        val c = List(ROUND) { i -> (i * 2 * PI / ROUND).let { rotated(Pt(at.x + sin(it) * s.w / 2, at.y - cos(it) * s.d / 2), at, f.rotation) } }
        block(c, s.low, s.high, paint)
    }

    private fun box(at: Pt, w: Double, d: Double, turned: Double, low: Double, high: Double, paint: Paint, sides: List<Paint>? = null) {
        val c = listOf(-w to -d, w to -d, w to d, -w to d).map { (x, y) -> rotated(Pt(at.x + x / 2, at.y + y / 2), at, turned) }
        block(c, low, high, paint, sides)
    }

    /** Straight up from what it stands on, whose corners go round clockwise on the plan. */
    private fun block(c: List<Pt>, low: Double, high: Double, paint: Paint, sides: List<Paint>? = null) {
        sides(c, low, high, paint, sides)
        face(c.map { V(it.x, it.y, high) }, V(0.0, 0.0, 1.0), paint)
        if (low > 0) face(c.map { V(it.x, it.y, low) }, V(0.0, 0.0, -1.0), paint)
    }

    /** As round as it's drawn on the web: 14 across, 10 up. */
    private fun ball(f: Floor.Piece, s: Solid, at: Pt, paint: Paint) {
        val tall = s.high - s.low
        fun point(i: Int, j: Int): V {
            val round = i * 2 * PI / 14
            val down = j * PI / 10
            val p = rotated(Pt(at.x + sin(down) * cos(round) * s.w / 2, at.y + sin(down) * sin(round) * s.d / 2), at, f.rotation)
            return V(p.x, p.y, s.low + tall / 2 + cos(down) * tall / 2)
        }
        val middle = V(at.x, at.y, s.low + tall / 2)
        for (j in 0 until 10) for (i in 0 until 14) {
            val c = listOfNotNull(point(i, j), if (j > 0) point(i + 1, j) else null, point(i + 1, j + 1), if (j < 9) point(i, j + 1) else null)
            face(c, (c.reduce(V::plus) * (1.0 / c.size) - middle).unit(), paint)
        }
    }

    internal companion object {
        /** Sides to what's round. */
        const val ROUND = 20
        /** What a wall shows of itself while it's cut away, so the room still has an edge. */
        const val LOW = 0.4
        /** The dark top of a wall seen from above. */
        const val TOP = 0.04

        fun linearOf(level: Int) = (level / 255.0).let { c -> if (c <= 0.04045) c / 12.92 else ((c + 0.055) / 1.055).pow(2.4) }
        fun linear(hex: Int) = DoubleArray(3) { linearOf(hex shr (16 - it * 8) and 0xFF) }

        val WALL = Paint(0xECE7DD)
        val GLASS = Paint(0xF4F8FB, 0xE9F1F7)
        val FRAME = Paint(0xFFFFFF)
        val LEAF = Paint(0xC8B08A)
        val CAP = Paint(0x5D564C)
        val CEILINGS = Paint(0xF5F3EF)
        val OTHER_FLOOR = Paint(0xC4A888)
    }
}
