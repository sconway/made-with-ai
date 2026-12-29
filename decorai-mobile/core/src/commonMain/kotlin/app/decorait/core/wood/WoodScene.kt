package app.decorait.core.wood

import app.decorait.core.image.Pixels
import app.decorait.core.plan.FloorFinish
import app.decorait.core.plan.FloorPicture
import app.decorait.core.plan.PlanShape
import app.decorait.core.plan.Pt
import app.decorait.core.plan.Sketch
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt

/**
 * The boards for the graphics chip: triangles, each corner with [STRIDE] numbers:
 * x y z, red green blue as shown, then where it is on its side of the board and
 * how large that side is, in inches, to draw the dark edges.
 *
 * First come the [solid] ones, to draw as they are. Then those that wear a picture, in [covers]. Those from [glass] on
 * are to draw last and see through.
 */
class BoardMesh internal constructor(val corners: FloatArray, solid: Int? = null, val covers: List<Cover> = emptyList(), /** null where nothing casts a shadow. */ val sun: Sun? = null) {
    val count get() = corners.size / STRIDE
    val solid = solid ?: count
    val glass get() = covers.lastOrNull()?.let { it.from + it.count } ?: solid

    /**
     * [count] corners from [from] on that wear a floor's picture. In place of a color they have the light on them, which
     * multiplies the picture's own light, and in place of the side of a board how many pictures across and down they are.
     */
    class Cover internal constructor(private val finish: FloorFinish, val from: Int, val count: Int) {
        /** Whose picture it is: the same one always has the same picture. */
        val id get() = finish.id
        /** One picture, which repeats without a seam. Drawn anew each time. Its sides are powers of two. */
        fun picture(): Pixels = FloorPicture.whole(finish)
    }

    /**
     * What it takes for shadows. The colors (or light) in the corners are those in the sun. The chip first draws how far
     * from the sun what's nearest to it is, on a square [SIDE] across: the corners from [from] up to [solid], each put
     * by [matrix], column by column, at 0 to 1 across, up and away from the sun.
     * @param corners for each corner [STRIDE] numbers: its color out of the sun, then where to look on that square, a
     * hair nearer to the sun so nothing shades itself
     */
    class Sun internal constructor(val corners: FloatArray, val matrix: FloatArray, val from: Int) {
        companion object {
            const val STRIDE = 6
            const val SIDE = 2048
        }
    }

    companion object {
        const val STRIDE = 10
        /** How much of glass is seen. */
        const val CLEAR = 0.35f
    }
}

/** How the workshop looks: the colors and lights of the web's three.js scene. */
internal object WoodScene {
    private fun linear(hex: String) = hex.removePrefix("#").toInt(16).let { h -> DoubleArray(3) { val c = (h shr (16 - it * 8) and 0xFF) / 255.0; if (c <= 0.04045) c / 12.92 else ((c + 0.055) / 1.055).pow(2.4) } }
    private fun shown(light: Double) = light.coerceIn(0.0, 1.0).let { if (it <= 0.0031308) it * 12.92 else 1.055 * it.pow(1 / 2.4) - 0.055 }
    private val SUN = V3(80.0, 120.0, 60.0).unit()
    private val PICKED = linear("#4f46e5").map { it * 0.35 }

    /** One side of a board: a corner, and the two edges from it. */
    private class Side(val corner: V3, val u: V3, val v: V3, val facing: V3, val color: DoubleArray)

    private fun sides(b: Board, picked: Boolean): List<Side> {
        val (x, y, z) = b.turn.axes
        val h = b.half
        val a = x * h.x
        val c = y * h.y
        val d = z * h.z
        val paint = linear(b.color)
        return listOf(Triple(a, c, d), Triple(c, d, a), Triple(d, a, c)).flatMap { (n, u, v) ->
            listOf(1.0, -1.0).map { s ->
                val facing = (n * s).unit()
                val light = (0.55 + 0.85 * max(0.0, facing.dot(SUN))) * 0.95 / PI
                Side(b.at + n * s - u - v * s, u * 2.0, v * (2 * s), facing, DoubleArray(3) { shown(paint[it] * light + if (picked) PICKED[it] else 0.0) })
            }
        }
    }

    fun mesh(boards: List<Board>, picked: Set<Int>): BoardMesh {
        val out = FloatArray(boards.size * 36 * BoardMesh.STRIDE)
        var i = 0
        for (b in boards) for (s in sides(b, b.id in picked)) {
            val w = s.u.length
            val h = s.v.length
            for ((u, v) in CORNERS) {
                val p = s.corner + s.u * u + s.v * v
                for (n in doubleArrayOf(p.x, p.y, p.z, s.color[0], s.color[1], s.color[2], u * w, v * h, w, h)) out[i++] = n.toFloat()
            }
        }
        return BoardMesh(out)
    }
    private val CORNERS = listOf(0.0 to 0.0, 1.0 to 0.0, 1.0 to 1.0, 0.0 to 0.0, 1.0 to 1.0, 0.0 to 1.0)

    // ── Over the picture ────────────────────────────────────────────────────

    /** The arrows or rings on what's picked, in points. */
    fun handles(e: WoodEditor): List<PlanShape> {
        if (e.picked.isEmpty() || e.handles == Handles.NONE) return emptyList()
        val draw = Sketch()
        val p = e.pivot()
        val c = e.camera
        val at = c.see(p) ?: return emptyList()
        for (axis in WoodAxis.entries) {
            val color = when (axis) { WoodAxis.X -> 0xFFD32F2F; WoodAxis.Y -> 0xFF2E7D32; WoodAxis.Z -> 0xFF1565C0 }
            val wide = if (e.held == axis) 6.0 else 3.5
            if (e.handles == Handles.MOVE) {
                if (!e.canPull(axis)) continue
                val tip = c.see(p + axis.way * e.handleSize()) ?: continue
                val l = kotlin.math.hypot(tip.first - at.first, tip.second - at.second)
                val ux = (tip.first - at.first) / l
                val uy = (tip.second - at.second) / l
                draw.line(at.first, at.second, tip.first, tip.second, color, wide, round = true)
                draw.shape(listOf(Pt(tip.first + ux * 14, tip.second + uy * 14), Pt(tip.first - uy * 9, tip.second + ux * 9), Pt(tip.first + uy * 9, tip.second - ux * 9)), color)
                draw.text(axis.name, tip.first + ux * 25, tip.second + uy * 25, 14.0, color, true, behind = 0xFFFFFFFF)
            } else {
                val line = e.ring(axis).map { c.see(it) ?: return emptyList() }
                draw.path(line.flatMapIndexed { i, q -> listOf(if (i == 0) 0.0 else 1.0, q.first, q.second) }, null, color, wide, round = true)
                line[line.size / 2].let { (x, y) -> draw.circle(x, y, 7.0, color, 0xFFFFFFFF, 2.0) }
            }
        }
        draw.circle(at.first, at.second, 4.0, 0xFFFFFFFF, 0xFF2A2118, 1.5)
        e.turning?.let { (axis, by) -> draw.text("${axis.name} ${degrees(by).roundToInt()}°", at.first, at.second - WoodEditor.HANDLE - 26, 18.0, 0xFF2A2118, true, behind = 0xFFFFFFFF) }
        return draw.shapes
    }

    // ── A picture to keep ───────────────────────────────────────────────────

    /**
     * The view as a picture, drawn by the phone's own processor, with nothing picked.
     * Twice as large each way and then averaged, a strip at a time: whole, it would be too much memory for some phones.
     */
    fun picture(boards: List<Board>, view: Camera, width: Int, height: Int): Pixels {
        val out = ByteArray(width * height * 4)
        val w = width * 2
        val cam = view.copy(width = w.toDouble(), height = height * 2.0)
        val sides = boards.flatMap { sides(it, false) }.mapNotNull { Facing(it, cam).takeIf { f -> f.front < 0 && !f.outside } }
        val strip = min(STRIP, height)
        val rgb = FloatArray(w * strip * 2 * 3)
        val near = FloatArray(w * strip * 2)
        for (top in 0 until height step strip) {
            val rows = min(strip, height - top)
            floor(cam, top * 2, rows * 2, w, rgb, near)
            for (s in sides) s.draw(top * 2, rows * 2, w, rgb, near)
            for (y in 0 until rows) for (x in 0 until width) {
                val i = (y * 2 * w + x * 2) * 3
                val o = ((top + y) * width + x) * 4
                for (k in 0..2) out[o + k] = ((rgb[i + k] + rgb[i + 3 + k] + rgb[i + w * 3 + k] + rgb[i + w * 3 + 3 + k]) * 63.75f + 0.5f).toInt().coerceIn(0, 255).toByte()
                out[o + 3] = -1
            }
        }
        return Pixels(width, height, out)
    }

    /** From the eye through the top left point; each point across and down adds to it. */
    private fun Camera.corner() = ahead * (height / 2 / Camera.TAN) - right * (width / 2 - 0.5) + up * (height / 2 - 0.5)

    private fun floor(cam: Camera, top: Int, rows: Int, w: Int, rgb: FloatArray, near: FloatArray) {
        val first = cam.corner()
        val r = cam.right
        val u = cam.up
        val eye = cam.eye
        for (row in 0 until rows) for (x in 0 until w) {
            val y = top + row
            val i = row * w + x
            val dx = first.x + r.x * x - u.x * y
            val dy = first.y + r.y * x - u.y * y
            val dz = first.z + r.z * x - u.z * y
            near[i] = 0f
            var thin = 0.0
            var thick = 0.0
            var ground = false
            if (dy < -1e-9 && eye.y > 0) {
                val t = -eye.y / dy
                val px = dx * t
                val pz = dz * t
                if (abs(eye.x + px) < GROUND && abs(eye.z + pz) < GROUND) {
                    ground = true
                    near[i] = (1 / t).toFloat()
                    val ta = -eye.y / min(dy + r.y, -1e-9)
                    val tb = -eye.y / min(dy - u.y, -1e-9)
                    val sx = abs((dx + r.x) * ta - px) + abs((dx - u.x) * tb - px)
                    val sz = abs((dz + r.z) * ta - pz) + abs((dz - u.z) * tb - pz)
                    thin = max(line(eye.x + px, sx), line(eye.z + pz, sz)) * 0.18
                    thick = max(line((eye.x + px) / 12, sx / 12), line((eye.z + pz) / 12, sz / 12)) * 0.42
                }
            }
            for (k in 0..2) rgb[i * 3 + k] = (if (ground) mix(mix(FLOOR[k], THIN[k], thin), THICK[k], thick) else SKY[k]).toFloat()
        }
    }

    /** A side of a board as a camera sees it. */
    private class Facing(private val s: Side, cam: Camera) {
        private val to = s.corner - cam.eye
        /** Below zero when it faces the eye. */
        val front = to.dot(s.facing)
        private val wide = s.u.length
        private val tall = s.v.length
        private val u = s.u * (1 / wide)
        private val v = s.v * (1 / tall)
        private val first = cam.corner()
        private val lens = cam.height / 2 / Camera.TAN
        private val seen = listOf(V3.ZERO, s.u, s.v, s.u + s.v).map { cam.see(s.corner + it) }
        private val whole = seen.any { it == null }
        private fun edge(pick: (Pair<Double, Double>) -> Double, usual: Double, best: (Double, Double) -> Double) = if (whole) usual else seen.map { pick(it!!) }.reduce(best)
        private val left = edge({ it.first }, 0.0, ::min)
        private val right = edge({ it.first }, cam.width, ::max)
        private val high = edge({ it.second }, 0.0, ::min)
        private val low = edge({ it.second }, cam.height, ::max)
        val outside = right < 0 || low < 0 || left > cam.width || high > cam.height
        private fun parts(d: V3) = doubleArrayOf(d.dot(s.facing), d.dot(u), d.dot(v))
        private val at = parts(first)
        private val across = parts(cam.right)
        private val down = parts(cam.up * -1.0)
        private val fromU = to.dot(u)
        private val fromV = to.dot(v)

        fun draw(top: Int, rows: Int, w: Int, rgb: FloatArray, near: FloatArray) {
            for (y in max(top, high.toInt())..min(top + rows - 1.0, low).toInt()) for (x in max(0, left.toInt())..min(w - 1.0, right).toInt()) {
                val slope = at[0] + across[0] * x + down[0] * y
                if (slope >= -1e-9) continue
                val t = front / slope
                val depth = (1 / t).toFloat()
                val i = (y - top) * w + x
                if (t * lens < 0.5 || depth <= near[i]) continue
                val du = at[1] + across[1] * x + down[1] * y
                val dv = at[2] + across[2] * x + down[2] * y
                val a = du * t - fromU
                val b = dv * t - fromV
                if (a < 0 || b < 0 || a > wide || b > tall) continue
                near[i] = depth
                // Edges two points wide, however the side leans.
                val ta = front / min(slope + across[0], -1e-9)
                val tb = front / min(slope + down[0], -1e-9)
                val su = abs((du + across[1]) * ta - du * t) + abs((du + down[1]) * tb - du * t)
                val sv = abs((dv + across[2]) * ta - dv * t) + abs((dv + down[2]) * tb - dv * t)
                val edge = 1 - (min(min(a, wide - a) / max(1e-9, su), min(b, tall - b) / max(1e-9, sv)) - 1).coerceIn(0.0, 1.0)
                for (k in 0..2) rgb[i * 3 + k] = mix(s.color[k], EDGE[k], edge).toFloat()
            }
        }
    }

    /** How much of a grid line is at [v], in squares of the grid. Lines closer than the picture can show fade out. */
    private fun line(v: Double, step: Double) = max(1e-9, step).let { s -> (1 - abs(v - floor(v + 0.5)) / s).coerceIn(0.0, 1.0) * (1.5 - s * 3).coerceIn(0.0, 1.0) }

    private fun mix(a: Double, b: Double, t: Double) = a + (b - a) * t

    private fun color(hex: Int) = DoubleArray(3) { (hex shr (16 - it * 8) and 0xFF) / 255.0 }
    private val SKY = color(0xEEF2F7)
    private val FLOOR = color(0xBFC3C7)
    private val THIN = color(0x3C4655)
    private val THICK = color(0x283241)
    private val EDGE = color(0x2A2118)
    private const val GROUND = 5000.0
    private const val STRIP = 128
}
