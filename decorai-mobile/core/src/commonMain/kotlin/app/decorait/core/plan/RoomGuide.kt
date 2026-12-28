package app.decorait.core.plan

import app.decorait.core.image.Pixels
import kotlin.math.PI
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sqrt
import kotlin.math.tan

/**
 * The room as plain blocks, seen from where the camera stands: what the image
 * model turns into a photo. The web app draws it with three.js
 * (renderGuide in src/room3d/scene.js); here the phone's own processor does,
 * with the same sizes, colors and lights.
 */
internal class RoomGuide(private val floor: Floor, private val room: Floor.Space, private val view: RoomView, private val width: Int = WIDTH, private val height: Int = HEIGHT) {
    /** Across the plan, down the plan, and up from the floor. */
    private class V(val x: Double, val y: Double, val z: Double) {
        operator fun minus(o: V) = V(x - o.x, y - o.y, z - o.z)
        fun dot(o: V) = x * o.x + y * o.y + z * o.z
        fun unit(): V { val l = sqrt(dot(this)); return if (l == 0.0) this else V(x / l, y / l, z / l) }
    }

    private class Paint(hex: Int, glow: Int? = null) {
        val color = linear(hex)
        val glow = glow?.let { linear(it).map { c -> c * 0.9 }.toDoubleArray() }
    }

    private val rgba = ByteArray(width * height * 4)
    private val near = FloatArray(width * height)
    private val eye = V(view.at.x, view.at.y, EYE)
    private val ahead = V(view.look.x - view.at.x, view.look.y - view.at.y, 0.0).unit()
    private val right = V(-ahead.y, ahead.x, 0.0)
    private val lens = width / 2.0 / tan(view.fov * PI / 360)
    private val lamp = RoomViews.centroid(room.points).let { V(it.x, it.y, CEILING - 1) }

    fun draw(): Pixels {
        for (i in 0 until width * height) { rgba[i * 4] = 0xDD.toByte(); rgba[i * 4 + 1] = 0xE6.toByte(); rgba[i * 4 + 2] = 0xEE.toByte(); rgba[i * 4 + 3] = -1 }
        floor.walls.forEach(::wall)
        for (points in floor.solids) points.indices.forEach { i ->
            val a = points[i]
            val b = points[(i + 1) % points.size]
            face(listOf(V(a.x, a.y, 0.0), V(b.x, b.y, 0.0), V(b.x, b.y, CEILING), V(a.x, a.y, CEILING)), V(b.y - a.y, a.x - b.x, 0.0).unit(), WALL)
        }
        for (r in floor.rooms) for ((a, b, c) in triangles(r.points)) {
            val ground = if (r === room) FLOOR else OTHER_FLOOR
            face(listOf(a, b, c).map { V(it.x, it.y, 0.0) }, V(0.0, 0.0, 1.0), ground)
            face(listOf(a, b, c).map { V(it.x, it.y, CEILING) }, V(0.0, 0.0, 1.0), CEILINGS)
        }
        floor.furniture.forEach(::furniture)
        return Pixels(width, height, rgba)
    }

    private fun wall(w: Floor.Side) {
        val length = distance(w.a, w.b)
        if (length < 0.05) return
        fun at(t: Double) = Pt(w.a.x + (w.b.x - w.a.x) / length * t, w.a.y + (w.b.y - w.a.y) / length * t)
        fun slab(from: Double, to: Double, low: Double, high: Double, thick: Double, paint: Paint) {
            if (to - from < 0.02 || high - low < 0.01) return
            val a = at(from)
            val b = at(to)
            box(Pt((a.x + b.x) / 2, (a.y + b.y) / 2), to - from, thick, degrees(w.b.y - w.a.y, w.b.x - w.a.x), low, high, paint)
        }
        val thick = max(0.25, w.thickness)
        var done = 0.0
        for ((h, s, e) in w.holes.map { Triple(it, max(0.0, it.position * length - it.width / 2), min(length, it.position * length + it.width / 2)) }.filter { it.third > it.second }.sortedBy { it.second }) {
            if (s > done) slab(done, s, 0.0, CEILING, thick, WALL)
            if (h.type == "window") {
                slab(s, e, 0.0, SILL, thick, WALL)
                slab(s, e, WINDOW_HEAD, CEILING, thick, WALL)
                slab(s, e, SILL, WINDOW_HEAD, 0.06, GLASS)
                // Without a bar and a sill it reads as a hole.
                slab((s + e) / 2 - 0.04, (s + e) / 2 + 0.04, SILL, WINDOW_HEAD, thick * 0.6, FRAME)
                slab(s, e, SILL - 0.08, SILL, thick + 0.15, FRAME)
            } else slab(s, e, DOOR_HEAD, CEILING, thick, WALL)
            done = max(done, e)
        }
        if (done < length) slab(done, length, 0.0, CEILING, thick, WALL)
    }

    private fun furniture(f: Floor.Piece) {
        val at = Pt(f.x, f.y)
        val paint = Paint(color(f.type))
        if (f.type != Plan.STAIRS) return box(at, max(f.w, 0.2), max(f.h, 0.2), f.rotation, 0.0, TALL[f.type] ?: 2.5, paint)
        val along = f.w >= f.h
        val run = max(f.w, f.h)
        val steps = max(4, jsRound(run / (11 / 12.0)).toInt())
        val deep = run / steps
        for (i in 0 until steps) {
            val off = -run / 2 + deep * (i + 0.5)
            val c = rotated(Pt(f.x + if (along) off else 0.0, f.y + if (along) 0.0 else off), at, f.rotation)
            box(c, if (along) deep else f.w, if (along) f.h else deep, f.rotation, 0.0, (i + 1.0) / steps * CEILING * 0.95, paint)
        }
    }

    private fun box(at: Pt, w: Double, d: Double, turned: Double, low: Double, high: Double, paint: Paint) {
        val c = listOf(-w to -d, w to -d, w to d, -w to d).map { (x, y) -> rotated(Pt(at.x + x / 2, at.y + y / 2), at, turned) }
        for (i in 0..3) {
            val a = c[i]
            val b = c[(i + 1) % 4]
            face(listOf(V(a.x, a.y, low), V(b.x, b.y, low), V(b.x, b.y, high), V(a.x, a.y, high)), V(b.y - a.y, a.x - b.x, 0.0).unit(), paint)
        }
        face(c.map { V(it.x, it.y, high) }, V(0.0, 0.0, 1.0), paint)
        if (low > 0) face(c.map { V(it.x, it.y, low) }, V(0.0, 0.0, -1.0), paint)
    }

    /** One flat shape, cut off just in front of the camera. */
    private fun face(shape: List<V>, facing: V, paint: Paint) {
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
            val z = 1 / inverse
            val sx = (px - width / 2) / lens * z
            val lx = lamp.x - (eye.x + ahead.x * z + right.x * sx)
            val ly = lamp.y - (eye.y + ahead.y * z + right.y * sx)
            val lz = lamp.z - (eye.z + (height / 2 - py) / lens * z)
            val far = max(0.1, lx * lx + ly * ly + lz * lz)
            val lit = max(0.0, (n.x * lx + n.y * ly + n.z * lz) / sqrt(far)) * 2.2 / far.pow(0.6)
            for (k in 0..2) rgba[i * 4 + k] = shown(paint.color[k] * (even[k] + lit * LAMP[k]) / PI + (paint.glow?.get(k) ?: 0.0))
        }
    }

    companion object {
        const val WIDTH = 1152
        const val HEIGHT = 768
        private const val CEILING = 8.5
        private const val DOOR_HEAD = 6.8
        private const val SILL = 2.8
        private const val WINDOW_HEAD = 7.0
        private const val EYE = 4.75
        private const val CLOSE = 0.05

        private fun linear(hex: Int) = DoubleArray(3) { val c = (hex shr (16 - it * 8) and 0xFF) / 255.0; if (c <= 0.04045) c / 12.92 else ((c + 0.055) / 1.055).pow(2.4) }
        private val SCREEN = ByteArray(4097) { val c = it / 4096.0; ((if (c <= 0.0031308) c * 12.92 else 1.055 * c.pow(1 / 2.4) - 0.055) * 255 + 0.5).toInt().toByte() }
        private fun shown(light: Double) = SCREEN[(light.coerceIn(0.0, 1.0) * 4096).toInt()]

        private val WALL = Paint(0xECE7DD)
        private val GLASS = Paint(0xF4F8FB, 0xE9F1F7)
        private val FRAME = Paint(0xFFFFFF)
        private val FLOOR = Paint(0xB89576)
        private val OTHER_FLOOR = Paint(0xC4A888)
        private val CEILINGS = Paint(0xF5F3EF)
        private val GROUND_LIGHT = linear(0xB7B2A8)
        private val SUN = V(40.0, -30.0, 60.0).unit()
        private val SUN_COLOR = linear(0xFFF4E2)
        private val LAMP = linear(0xFFF2E0)

        private val TALL = mapOf(
            "wardrobe" to 6.0, "fridge" to 5.8, "bookshelf" to 6.0, "tv-stand" to 1.8, "dresser" to 3.0, "filing-cabinet" to 4.0, "coffee-table" to 1.4, "floor-mat" to 0.05, "floor-plant" to 4.0, "bathtub" to 1.8, "shower" to 6.5,
            "queen-bed" to 2.0, "king-bed" to 2.0, "twin-bed" to 2.0, "nightstand" to 2.0, "sofa" to 2.6, "armchair" to 2.6, "dining-chair" to 3.0, "office-chair" to 3.0, "counter" to 3.0, "stove" to 3.0, "sink-kitchen" to 3.0,
            "dishwasher" to 3.0, "buffet" to 3.0, "sink-bath" to 2.8, "light-fixture" to 5.0, "towel-holder" to 3.0,
        )

        private fun color(type: String) = when (type) {
            "queen-bed", "king-bed", "twin-bed" -> 0xD8CDBF
            "sofa", "armchair", "dining-chair", "office-chair" -> 0x8A94A6
            "coffee-table", "dining-table", "desk", "counter", "buffet", "nightstand", "tv-stand" -> 0x9C7A55
            "wardrobe", "dresser", "bookshelf", "fridge", "filing-cabinet", "dishwasher" -> 0x6F7480
            "toilet", "bathtub", "shower", "sink-bath", "sink-kitchen", "stove" -> 0xE8EAED
            "floor-plant" -> 0x5F7D52
            Plan.STAIRS -> 0xC9B9A3
            else -> 0xA7ADB8
        }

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
