package app.decorait.core.plan

import app.decorait.core.image.Pixels
import kotlin.math.PI
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.math.tan

/** Across the plan, down the plan, and up from the floor. */
internal class V(val x: Double, val y: Double, val z: Double) {
    operator fun plus(o: V) = V(x + o.x, y + o.y, z + o.z)
    operator fun minus(o: V) = V(x - o.x, y - o.y, z - o.z)
    operator fun times(by: Double) = V(x * by, y * by, z * by)
    fun dot(o: V) = x * o.x + y * o.y + z * o.z
    fun unit(): V { val l = sqrt(dot(this)); return if (l == 0.0) this else V(x / l, y / l, z / l) }
}

/**
 * The room as plain blocks, seen from where the camera stands: what the image
 * model turns into a photo. The web app draws it with three.js
 * (renderGuide in src/room3d/scene.js); here the phone's own processor does,
 * with the same sizes, colors and lights.
 */
internal class RoomGuide(private val floor: Floor, private val room: Floor.Space, private val view: RoomView, private val width: Int = WIDTH, private val height: Int = HEIGHT) {
    /** A color, with a [glow] of its own, or [clear] as glass is, or a [picture] of a floor. */
    private class Paint(val hex: Int, glow: Int? = null, val clear: Boolean = false, val picture: FloorPicture? = null) {
        val color = linear(hex)
        val glow = glow?.let { linear(it).map { c -> c * 0.9 }.toDoubleArray() }
    }

    /** A flat shape in the room, facing out of what it's on, its color, and the piece of furniture it's part of. */
    class Face(val shape: List<V>, val facing: V, val color: Int, val piece: Floor.Piece?)

    private val ceiling = floor.ceiling
    private val rgba = ByteArray(width * height * 4)
    /** Whose each dot is, when only what's there matters. */
    private var whose: Array<Floor.Piece?>? = null
    private var piece: Floor.Piece? = null
    private val faces = mutableListOf<Face>()
    private val near = FloatArray(width * height)
    private val eye = V(view.at.x, view.at.y, EYE)
    private val ahead = V(view.look.x - view.at.x, view.look.y - view.at.y, 0.0).unit()
    private val right = V(-ahead.y, ahead.x, 0.0)
    private val lens = width / 2.0 / tan(view.fov * PI / 360)
    private val lamp = RoomViews.centroid(room.points).let { V(it.x, it.y, ceiling - 1) }

    private val painted = floor.rooms.mapNotNull { r -> r.finish.wall?.let { r.points to Paint(FloorPattern.hex(it.color)) } }
    /** Where on the floor a dot is, and its color there. */
    private val spot = DoubleArray(3)

    fun draw(): Pixels {
        for (i in 0 until width * height) { rgba[i * 4] = 0xDD.toByte(); rgba[i * 4 + 1] = 0xE6.toByte(); rgba[i * 4 + 2] = 0xEE.toByte(); rgba[i * 4 + 3] = -1 }
        build()
        return Pixels(width, height, rgba)
    }

    /** Whose each dot of the picture is, and all there is in the room. */
    fun look(): Pair<Array<Floor.Piece?>, List<Face>> {
        val found = arrayOfNulls<Floor.Piece>(width * height)
        whose = found
        build()
        return found to faces
    }

    private fun build() {
        floor.walls.forEach(::wall)
        for (points in floor.solids) points.indices.forEach { i ->
            val a = points[i]
            val b = points[(i + 1) % points.size]
            face(listOf(V(a.x, a.y, 0.0), V(b.x, b.y, 0.0), V(b.x, b.y, ceiling), V(a.x, a.y, ceiling)), V(b.y - a.y, a.x - b.x, 0.0).unit(), WALL)
        }
        val pictures = mutableMapOf<Pair<String, Boolean>, Paint>()
        for (r in floor.rooms) {
            val ground = r.finish.floor?.takeIf { whose == null }?.let { f -> r.long.let { pictures.getOrPut(f.id to it) { Paint(0xFFFFFF, picture = FloorPicture(f, it, ::linearOf)) } } } ?: if (r === room) FLOOR else OTHER_FLOOR
            for ((a, b, c) in triangles(r.points)) {
                face(listOf(a, b, c).map { V(it.x, it.y, 0.0) }, V(0.0, 0.0, 1.0), ground)
                face(listOf(a, b, c).map { V(it.x, it.y, ceiling) }, V(0.0, 0.0, 1.0), CEILINGS)
            }
        }
        val glass = mutableListOf<() -> Unit>()
        for (f in floor.furniture) for (s in Solids.of(f, ceiling)) {
            val put = { piece = f; solid(f, s) }
            // What's behind glass is there first.
            if (s.clear && whose == null) glass += put else put()
        }
        glass.forEach { it() }
    }

    private fun wall(w: Floor.Side) {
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
        var done = 0.0
        for ((h, s, e) in w.holes.map { Triple(it, max(0.0, it.position * length - it.width / 2), min(length, it.position * length + it.width / 2)) }.filter { it.third > it.second }.sortedBy { it.second }) {
            if (s > done) slab(done, s, 0.0, ceiling, thick, WALL)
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
        if (done < length) slab(done, length, 0.0, ceiling, thick, WALL)
    }

    /** A door that swings is an open doorway, and a pocket door is in its wall. The rest show their leaves, unless the camera stands right there. */
    private fun leaves(kind: DoorKind, look: Floor.Look, middle: Pt, u: Pt, wide: Double, thick: Double, top: Double) {
        if (kind == DoorKind.SWING || kind == DoorKind.POCKET || kind == DoorKind.OPEN || distance(view.at, middle) < wide * 0.75 + 1) return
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

    private fun solid(f: Floor.Piece, s: Solid) {
        val at = rotated(Pt(f.x + s.x, f.y + s.y), Pt(f.x, f.y), f.rotation)
        val paint = Paint(s.color, clear = s.clear)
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
        for (i in c.indices) {
            val a = c[i]
            val b = c[(i + 1) % c.size]
            face(listOf(V(a.x, a.y, low), V(b.x, b.y, low), V(b.x, b.y, high), V(a.x, a.y, high)), V(b.y - a.y, a.x - b.x, 0.0).unit(), sides?.get(i) ?: paint)
        }
        face(c.map { V(it.x, it.y, high) }, V(0.0, 0.0, 1.0), paint)
        if (low > 0) face(c.map { V(it.x, it.y, low) }, V(0.0, 0.0, -1.0), paint)
    }

    /** One flat shape, cut off just in front of the camera. */
    private fun face(shape: List<V>, facing: V, paint: Paint) {
        if (whose != null) faces += Face(shape, facing, paint.hex, piece)
        if (paint.clear && facing.dot(eye - shape[0]) < 0) return
        val seen = shape.map { p -> val d = p - eye; V(d.dot(right), d.z, d.dot(ahead)) }
        val cut = ArrayList<V>(seen.size + 1)
        for (i in seen.indices) {
            val a = seen[i]
            val b = seen[(i + 1) % seen.size]
            if (a.z >= CLOSE) cut += a
            if ((a.z >= CLOSE) != (b.z >= CLOSE)) { val t = (CLOSE - a.z) / (b.z - a.z); cut += V(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, CLOSE) }
        }
        if (cut.size < 3) return
        val n = if (facing.dot(eye - shape[0]) >= 0) facing else V(-facing.x, -facing.y, -facing.z)
        // Everything but the lamp lights all of a flat shape alike.
        val up = 0.5 * n.z + 0.5
        val sun = max(0.0, n.dot(SUN)) * 0.55
        val even = DoubleArray(3) { (GROUND_LIGHT[it] + (1 - GROUND_LIGHT[it]) * up) * 1.35 + 0.35 + sun * SUN_COLOR[it] }
        for (i in 1 until cut.size - 1) triangle(cut[0], cut[i], cut[i + 1], n, even, paint)
    }

    private fun triangle(a: V, b: V, c: V, n: V, even: DoubleArray, paint: Paint) {
        val ax = width / 2 + a.x / a.z * lens; val ay = height / 2 - a.y / a.z * lens
        val bx = width / 2 + b.x / b.z * lens; val by = height / 2 - b.y / b.z * lens
        val cx = width / 2 + c.x / c.z * lens; val cy = height / 2 - c.y / c.z * lens
        val area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
        if (area == 0.0 || !area.isFinite()) return
        for (y in max(0, ceil(min(ay, min(by, cy)) - 0.5).toInt())..min(height - 1.0, max(ay, max(by, cy))).toInt()) for (x in max(0, ceil(min(ax, min(bx, cx)) - 0.5).toInt())..min(width - 1.0, max(ax, max(bx, cx))).toInt()) {
            val px = x + 0.5
            val py = y + 0.5
            val u = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area
            val v = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area
            val w = 1 - u - v
            if (u < 0 || v < 0 || w < 0) continue
            val inverse = u / a.z + v / b.z + w / c.z
            val i = y * width + x
            if (inverse <= near[i]) continue
            near[i] = inverse.toFloat()
            whose?.let { it[i] = piece; continue }
            val z = 1 / inverse
            val sx = (px - width / 2) / lens * z
            val lx = lamp.x - (eye.x + ahead.x * z + right.x * sx)
            val ly = lamp.y - (eye.y + ahead.y * z + right.y * sx)
            val lz = lamp.z - (eye.z + (height / 2 - py) / lens * z)
            val far = max(0.1, lx * lx + ly * ly + lz * lz)
            val lit = max(0.0, (n.x * lx + n.y * ly + n.z * lz) / sqrt(far)) * 2.2 / far.pow(0.6)
            // Farther off, a dot covers more floor, and more still away from the camera.
            paint.picture?.at(lamp.x - lx, lamp.y - ly, z / lens, z * z / (lens * EYE), ahead.x, ahead.y, spot)
            val own = if (paint.picture == null) paint.color else spot
            for (k in 0..2) {
                val color = shown(own[k] * (even[k] + lit * LAMP[k]) / PI + (paint.glow?.get(k) ?: 0.0))
                rgba[i * 4 + k] = if (paint.clear) (CLEAR * (color.toInt() and 0xFF) + (1 - CLEAR) * (rgba[i * 4 + k].toInt() and 0xFF) + 0.5).toInt().toByte() else color
            }
        }
    }

    /** Longer down the plan than across it: planks run the long way. */
    private val Floor.Space.long get() = points.maxOf { it.y } - points.minOf { it.y } > points.maxOf { it.x } - points.minOf { it.x }

    companion object {
        const val WIDTH = 1152
        const val HEIGHT = 768
        const val EYE = 4.75
        /** Sides to what's round. */
        private const val ROUND = 20
        /** How much of glass is seen. */
        private const val CLEAR = 0.35
        private const val CLOSE = 0.05

        private fun linearOf(level: Int) = (level / 255.0).let { c -> if (c <= 0.04045) c / 12.92 else ((c + 0.055) / 1.055).pow(2.4) }
        private fun linear(hex: Int) = DoubleArray(3) { linearOf(hex shr (16 - it * 8) and 0xFF) }
        private val SCREEN = ByteArray(4097) { val c = it / 4096.0; ((if (c <= 0.0031308) c * 12.92 else 1.055 * c.pow(1 / 2.4) - 0.055) * 255 + 0.5).toInt().toByte() }
        private fun shown(light: Double) = SCREEN[(light.coerceIn(0.0, 1.0) * 4096).toInt()]

        private val WALL = Paint(0xECE7DD)
        private val GLASS = Paint(0xF4F8FB, 0xE9F1F7)
        private val FRAME = Paint(0xFFFFFF)
        private val LEAF = Paint(0xC8B08A)
        private val FLOOR = Paint(0xB89576)
        private val OTHER_FLOOR = Paint(0xC4A888)
        private val CEILINGS = Paint(0xF5F3EF)
        private val GROUND_LIGHT = linear(0xB7B2A8)
        private val SUN = V(40.0, -30.0, 60.0).unit()
        private val SUN_COLOR = linear(0xFFF4E2)
        private val LAMP = linear(0xFFF2E0)

        /** Cuts a shape with no crossing sides into triangles, one ear at a time. */
        fun triangles(shape: List<Pt>): List<Triple<Pt, Pt, Pt>> {
            val left = (if (Floor.area(shape) < 0) shape.reversed() else shape).toMutableList()
            val found = mutableListOf<Triple<Pt, Pt, Pt>>()
            fun turn(a: Pt, b: Pt, c: Pt) = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
            while (left.size > 3) {
                val n = left.size
                val i = left.indices.find { i ->
                    val a = left[(i - 1 + n) % n]
                    val b = left[i]
                    val c = left[(i + 1) % n]
                    turn(a, b, c) > 0 && left.none { p -> p != a && p != b && p != c && turn(a, b, p) >= 0 && turn(b, c, p) >= 0 && turn(c, a, p) >= 0 }
                } ?: left.indices.minBy { val a = left[(it - 1 + n) % n]; kotlin.math.abs(turn(a, left[it], left[(it + 1) % n])) } // a point on a straight side
                found += Triple(left[(i - 1 + n) % n], left[i], left[(i + 1) % n])
                left.removeAt(i)
            }
            if (left.size == 3) found += Triple(left[0], left[1], left[2])
            return found
        }
    }
}
