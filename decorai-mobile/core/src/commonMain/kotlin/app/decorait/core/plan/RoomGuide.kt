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
internal class RoomGuide(floor: Floor, private val room: Floor.Space, private val view: RoomView, private val width: Int = WIDTH, private val height: Int = HEIGHT) : FloorBlocks(floor, stand = if (view.own) null else view.at) {
    /** A flat shape in the room, facing out of what it's on, its color, and the piece of furniture it's part of. */
    class Face(val shape: List<V>, val facing: V, val color: Int, val piece: Floor.Piece?)

    private val rgba = ByteArray(width * height * 4)
    /** Whose each dot is, when only what's there matters. */
    private var whose: Array<Floor.Piece?>? = null
    private var piece: Floor.Piece? = null
    private val faces = mutableListOf<Face>()
    private val near = FloatArray(width * height)
    private val eye = view.eye
    private val ahead = view.ahead
    private val right = view.right
    private val up = view.up
    private val lens = width / 2.0 / tan(view.fov * PI / 360)
    private val lamp = RoomViews.centroid(room.points).let { V(it.x, it.y, ceiling - 1) }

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
        floor.walls.forEach { wall(it) }
        floor.solids.forEach { sides(it, 0.0, ceiling, WALL) }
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

    /** One flat shape, cut off just in front of the camera. */
    override fun face(shape: List<V>, facing: V, paint: Paint) {
        if (view.within(shape, facing)) return
        if (whose != null) faces += Face(shape, facing, paint.hex, piece)
        if (paint.clear && facing.dot(eye - shape[0]) < 0) return
        val seen = shape.map { p -> val d = p - eye; V(d.dot(right), d.dot(up), d.dot(ahead)) }
        val cut = ArrayList<V>(seen.size + 1)
        for (i in seen.indices) {
            val a = seen[i]
            val b = seen[(i + 1) % seen.size]
            if (a.z >= view.near) cut += a
            if ((a.z >= view.near) != (b.z >= view.near)) { val t = (view.near - a.z) / (b.z - a.z); cut += V(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, view.near) }
        }
        if (cut.size < 3) return
        val n = if (facing.dot(eye - shape[0]) >= 0) facing else V(-facing.x, -facing.y, -facing.z)
        // Everything but the lamp lights all of a flat shape alike.
        val above = 0.5 * n.z + 0.5
        val sun = max(0.0, n.dot(SUN)) * 0.55
        val even = DoubleArray(3) { (GROUND_LIGHT[it] + (1 - GROUND_LIGHT[it]) * above) * 1.35 + 0.35 + sun * SUN_COLOR[it] }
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
            val sy = (height / 2 - py) / lens * z
            val lx = lamp.x - (eye.x + ahead.x * z + right.x * sx + up.x * sy)
            val ly = lamp.y - (eye.y + ahead.y * z + right.y * sx + up.y * sy)
            val lz = lamp.z - (eye.z + ahead.z * z + up.z * sy)
            val far = max(0.1, lx * lx + ly * ly + lz * lz)
            val lit = max(0.0, (n.x * lx + n.y * ly + n.z * lz) / sqrt(far)) * 2.2 / far.pow(0.6)
            // Farther off, a dot covers more floor, and more still away from the camera.
            paint.picture?.at(lamp.x - lx, lamp.y - ly, z / lens, z * z / (lens * eye.z), view.along.x, view.along.y, spot)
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
        /** How much of glass is seen. */
        private const val CLEAR = 0.35

        private val SCREEN = ByteArray(4097) { val c = it / 4096.0; ((if (c <= 0.0031308) c * 12.92 else 1.055 * c.pow(1 / 2.4) - 0.055) * 255 + 0.5).toInt().toByte() }
        private fun shown(light: Double) = SCREEN[(light.coerceIn(0.0, 1.0) * 4096).toInt()]

        private val FLOOR = Paint(0xB89576)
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
