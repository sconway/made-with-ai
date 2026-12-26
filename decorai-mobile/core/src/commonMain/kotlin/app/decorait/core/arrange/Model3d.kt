package app.decorait.core.arrange

import app.decorait.core.area.Box
import app.decorait.core.area.rounded
import app.decorait.core.area.u
import app.decorait.core.design.PixelSize
import app.decorait.core.image.Pixels
import app.decorait.core.net.json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.round
import kotlin.math.sin
import kotlin.math.sqrt

/** The one mesh and picture in a TRELLIS model file (src/pieceModel.js readGlb). Not a general reader. */
internal class Glb(val position: FloatArray, val uv: FloatArray?, val index: IntArray, val image: ByteArray?) {
    companion object {
        /** null for anything else. */
        fun read(bytes: ByteArray): Glb? = try { parsed(bytes) } catch (_: IllegalArgumentException) { null } catch (_: IllegalStateException) { null } catch (_: IndexOutOfBoundsException) { null }

        private fun ByteArray.word(at: Int) = u(at) or (u(at + 1) shl 8) or (u(at + 2) shl 16) or (u(at + 3) shl 24)

        private fun parsed(b: ByteArray): Glb {
            require(b.size >= 20 && b.word(0) == 0x46546c67)
            val length = b.word(12)
            val top = json.parseToJsonElement(b.decodeToString(20, 20 + length)) as JsonObject
            val bin = 20 + length + 8
            fun JsonElement?.at(key: String) = (this as? JsonObject)?.get(key)
            fun JsonElement?.at(i: Int) = (this as? JsonArray)?.getOrNull(i)
            fun JsonElement?.int() = (this as? JsonPrimitive)?.intOrNull
            val views = top["bufferViews"]
            fun start(view: JsonElement?) = bin + (view.at("byteOffset").int() ?: 0)
            /** @return how many numbers, and each by its place */
            fun <T> numbers(id: Int?, parts: Map<String, Int>, read: (Int, (Int) -> Double) -> T): T {
                val a = checkNotNull(top["accessors"].at(checkNotNull(id)))
                val view = checkNotNull(views.at(checkNotNull(a.at("bufferView").int())))
                check(view.at("byteStride") == null)
                val from = start(view) + (a.at("byteOffset").int() ?: 0)
                val n = checkNotNull(a.at("count").int()) * parts.getValue((a.at("type") as? JsonPrimitive)?.contentOrNull ?: "")
                check(n in 1..(b.size - from))
                return when (a.at("componentType").int()) {
                    5121 -> read(n) { b.u(from + it).toDouble() }
                    5123 -> read(n) { (b.u(from + it * 2) or (b.u(from + it * 2 + 1) shl 8)).toDouble() }
                    5125 -> read(n) { b.word(from + it * 4).toDouble() }
                    5126 -> read(n) { Float.fromBits(b.word(from + it * 4)).toDouble() }
                    else -> error("unreadable")
                }
            }
            val mesh = checkNotNull(top["meshes"].at(0).at("primitives").at(0))
            fun floats(id: Int?, kind: String, parts: Int) = numbers(id, mapOf(kind to parts)) { n, at -> FloatArray(n) { at(it).toFloat() } }
            val position = floats(mesh.at("attributes").at("POSITION").int(), "VEC3", 3)
            val uv = mesh.at("attributes").at("TEXCOORD_0").int()?.let { floats(it, "VEC2", 2) }
            val index = mesh.at("indices").int()?.let { id -> numbers(id, mapOf("SCALAR" to 1)) { n, at -> IntArray(n) { at(it).toInt() } } } ?: IntArray(position.size / 3) { it }
            require(position.all { it.isFinite() } && index.size >= 3 && index.all { it in 0 until position.size / 3 } && (uv == null || uv.size / 2 == position.size / 3))
            val picture = top["images"].at(0).at("bufferView").int()?.let { views.at(it) }?.let { v -> start(v).let { b.copyOfRange(it, it + checkNotNull(v.at("byteLength").int())) } }
            return Glb(position, uv, index, picture)
        }
    }
}

/**
 * A piece's 3D copy in the photo, for turning it (src/pieceModel.js): finds
 * the way the piece faces and how big it is there, and draws it turned,
 * wherever it's been moved to. Drawn by the processor: a few thousand
 * triangles, the same on both phones, and nothing to set up.
 *
 * The camera is taken to be level, at the photo's eye level, with an ordinary
 * lens. Not safe to use from two threads at once.
 */
internal class Model3d(glb: Glb, skin: Pixels?) {
    class Pose(val yaw: Double, val x: Double, val size: Double, val foot: Double, val score: Double = 0.0, /** How much of the two outlines agree. */ val outline: Double = 0.0)

    private val points = glb.position.copyOf()
    private val uv = glb.uv
    private val index = glb.index
    private var skins = if (uv == null || skin == null) emptyList() else mips(skin)
    private val halfX: Double
    private val halfZ: Double
    private var horizon = 0.5
    private var box = Box(0.0, 0.0, 1.0, 1.0)
    var pose = Pose(0.0, 0.5, 1.0, 1.0)
        private set

    init {
        // Stood on the floor, turning about its middle.
        val lo = FloatArray(3) { Float.MAX_VALUE }
        val hi = FloatArray(3) { -Float.MAX_VALUE }
        for (i in points.indices) { lo[i % 3] = min(lo[i % 3], points[i]); hi[i % 3] = max(hi[i % 3], points[i]) }
        val from = floatArrayOf((lo[0] + hi[0]) / 2, lo[1], (lo[2] + hi[2]) / 2)
        for (i in points.indices) points[i] -= from[i % 3]
        halfX = (hi[0] - lo[0]) / 2.0
        halfZ = (hi[2] - lo[2]) / 2.0
    }

    // ── Drawing ─────────────────────────────────────────────────────────────

    /** A picture and its halves, to draw small without specks. */
    private fun mips(skin: Pixels) = generateSequence(skin) { if (it.width < 8 || it.height < 8) null else it.resized(it.width / 2, it.height / 2) }.toList()

    private val n = points.size / 3
    private val sx = FloatArray(n)
    private val sy = FloatArray(n)
    private val near = FloatArray(n) // one over how far away it is
    private var depth = FloatArray(0)
    private var paint = ByteArray(0)

    /** What was drawn last: [paint] holds it, from [x0], [y0]. */
    private var x0 = 0
    private var y0 = 0
    private var across = 0
    private var down = 0

    /** Where a point of the model lands: exposed for the test against the web's own camera. */
    internal fun project(w: Int, h: Int, x: Double, foot: Double, yaw: Double, size: Double, baseYaw: Double, horizon: Double = this.horizon): Pair<FloatArray, FloatArray> {
        val f = FOCAL * w
        val base = baseYaw * PI / 180
        // `foot` is its nearest corner as it stood in the photo. The middle stays put as it turns.
        val away = EYE * f / (max(0.02, foot - horizon) * h) + size * (abs(halfX * sin(base)) + abs(halfZ * cos(base)))
        val c = cos(yaw * PI / 180) * size
        val s = sin(yaw * PI / 180) * size
        val middle = (x - 0.5) * w * away / f
        for (i in 0 until n) {
            val px = points[i * 3]
            val pz = points[i * 3 + 2]
            val z = away - (pz * c - px * s)
            if (z < 0.05) { near[i] = 0f; continue }
            near[i] = (1 / z).toFloat()
            sx[i] = (w / 2.0 + f * (middle + px * c + pz * s) / z).toFloat()
            sy[i] = (horizon * h + f * (EYE - points[i * 3 + 1] * size) / z).toFloat()
        }
        return sx to sy
    }

    /** @param smooth between the skin's pixels, for the screen; or the nearest, for comparing */
    private fun render(w: Int, h: Int, x: Double, foot: Double, yaw: Double, size: Double, baseYaw: Double, smooth: Boolean) {
        project(w, h, x, foot, yaw, size, baseYaw)
        var l = Float.MAX_VALUE; var t = Float.MAX_VALUE; var r = -Float.MAX_VALUE; var b = -Float.MAX_VALUE
        for (i in 0 until n) if (near[i] > 0) { l = min(l, sx[i]); r = max(r, sx[i]); t = min(t, sy[i]); b = max(b, sy[i]) }
        x0 = floor(l.coerceIn(0f, w.toFloat())).toInt()
        y0 = floor(t.coerceIn(0f, h.toFloat())).toInt()
        across = max(0, ceil(r.coerceIn(0f, w.toFloat())).toInt() - x0)
        down = max(0, ceil(b.coerceIn(0f, h.toFloat())).toInt() - y0)
        val area = across * down
        if (depth.size < area) { depth = FloatArray(area); paint = ByteArray(area * 4) } else { depth.fill(0f, 0, area); paint.fill(0, 0, area * 4) }
        if (area == 0) return
        for (k in 0 until index.size / 3) triangle(index[k * 3], index[k * 3 + 1], index[k * 3 + 2], smooth)
    }

    private fun triangle(a: Int, b: Int, c: Int, smooth: Boolean) {
        val na = near[a]; val nb = near[b]; val nc = near[c]
        if (na == 0f || nb == 0f || nc == 0f) return
        val ax = sx[a] - x0; val ay = sy[a] - y0
        val bx = sx[b] - x0; val by = sy[b] - y0
        val cx = sx[c] - x0; val cy = sy[c] - y0
        val area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
        if (abs(area) < 1e-6f) return
        // Pixels are inside when their middle is.
        val left = max(0, ceil(min(ax, min(bx, cx)) - 0.5f).toInt())
        val right = min(across - 1, floor(max(ax, max(bx, cx)) - 0.5f).toInt())
        val top = max(0, ceil(min(ay, min(by, cy)) - 0.5f).toInt())
        val bottom = min(down - 1, floor(max(ay, max(by, cy)) - 0.5f).toInt())
        if (left > right || top > bottom) return
        val uv = uv
        var skin: Pixels? = null
        var ua = 0f; var va = 0f; var ub = 0f; var vb = 0f; var uc = 0f; var vc = 0f
        if (uv != null && skins.isNotEmpty()) {
            ua = uv[a * 2]; va = uv[a * 2 + 1]; ub = uv[b * 2]; vb = uv[b * 2 + 1]; uc = uv[c * 2]; vc = uv[c * 2 + 1]
            // The size of the skin that has about one pixel for each of these.
            var ratio = abs((ub - ua) * (vc - va) - (vb - va) * (uc - ua)) * skins[0].width * skins[0].height / abs(area)
            var level = 0
            while (ratio > 2f && level < skins.size - 1) { ratio /= 4; level++ }
            skin = skins[level]
            ua *= na; va *= na; ub *= nb; vb *= nb; uc *= nc; vc *= nc
        }
        val stepB = (cy - ay) / area
        val stepC = -(by - ay) / area
        for (y in top..bottom) {
            val py = y + 0.5f - ay
            for (x in left..right) {
                val px = x + 0.5f - ax
                val wb = px * stepB - py * (cx - ax) / area
                val wc = px * stepC + py * (bx - ax) / area
                val wa = 1 - wb - wc
                if (wa < -EDGE || wb < -EDGE || wc < -EDGE) continue
                val z = wa * na + wb * nb + wc * nc
                val at = y * across + x
                if (z <= depth[at]) continue
                depth[at] = z
                val o = at * 4
                if (skin == null) { paint[o] = -1; paint[o + 1] = -1; paint[o + 2] = -1 } else {
                    val u = (wa * ua + wb * ub + wc * uc) / z * skin.width
                    val v = (wa * va + wb * vb + wc * vc) / z * skin.height
                    if (smooth) between(skin, u - 0.5f, v - 0.5f, o) else {
                        val i = (v.toInt().coerceIn(0, skin.height - 1) * skin.width + u.toInt().coerceIn(0, skin.width - 1)) * 4
                        paint[o] = skin.rgba[i]; paint[o + 1] = skin.rgba[i + 1]; paint[o + 2] = skin.rgba[i + 2]
                    }
                }
                paint[o + 3] = -1
            }
        }
    }

    private fun between(skin: Pixels, u: Float, v: Float, o: Int) {
        val gx = u.coerceIn(0f, skin.width - 1f)
        val gy = v.coerceIn(0f, skin.height - 1f)
        val fx = gx - gx.toInt()
        val fy = gy - gy.toInt()
        val a = (gy.toInt() * skin.width + gx.toInt()) * 4
        val b = if (gx.toInt() < skin.width - 1) a + 4 else a
        val c = if (gy.toInt() < skin.height - 1) a + skin.width * 4 else a
        val d = c + b - a
        val s = skin.rgba
        for (k in 0..2) paint[o + k] = ((s.u(a + k) * (1 - fx) + s.u(b + k) * fx) * (1 - fy) + (s.u(c + k) * (1 - fx) + s.u(d + k) * fx) * fy + 0.5f).toInt().toByte()
    }

    // ── Finding it in the photo ─────────────────────────────────────────────

    /** The piece as the photo shows it, small. */
    class Seen(val width: Int, val height: Int, val rgba: ByteArray, /** It's here. */ val piece: BooleanArray, /** Other things may be in front of it here. */ val hidden: BooleanArray)

    /**
     * The way it faces, its size and its place, by comparing with its
     * cut-out; then its colors.
     * @param at the piece at a width
     * @param breathe called often: a phone takes seconds over this
     * @return how well it matches, up to 1
     */
    suspend fun fit(at: (Int) -> Seen, box: Box, horizon: Double, breathe: suspend () -> Unit): Double {
        this.box = box
        this.horizon = horizon
        val mid = (box.left + box.right) / 2
        val wide = box.right - box.left
        fun judge(seen: Seen): (Pose) -> Pose {
            val whole = seen.piece.count { it }
            return { p -> compared(seen, whole, p) }
        }
        val coarse = judge(at(200))
        val ways = (0 until 24).map { turn ->
            breathe()
            val poses = (-3..3).flatMap { x -> listOf(0.5, 0.65, 0.8, 1.0, 1.25, 1.5, 1.8).map { Pose(turn * 15.0, mid + x * 0.15 * wide, it, box.bottom) } }
            poses.map(coarse).best()
        }
        // The likeliest ways round are each looked at closely.
        val middle = judge(at(300))
        val best = ways.sortedByDescending { it.score }.take(5).map { way -> breathe(); around(way, 7.0, 0.06 * wide, 0.1, 0.015).map(middle).best() }.best()
        breathe()
        val sharp = at(400)
        pose = around(best, 3.0, 0.02 * wide, 0.04, 0.005).map(judge(sharp)).best()
        matchColors(sharp)
        return pose.outline
    }

    /** The first of the best, as the web keeps it. */
    private fun List<Pose>.best() = reduce { a, b -> if (b.score > a.score) b else a }

    private fun around(p: Pose, yaw: Double, x: Double, size: Double, foot: Double): List<Pose> {
        val near = listOf(0, -1, 1)
        return near.flatMap { a -> near.flatMap { b -> near.flatMap { c -> near.map { d -> Pose(p.yaw + a * yaw, p.x + b * x, p.size * (1 + c * size), p.foot + d * foot) } } } }
    }

    private fun light(p: ByteArray, i: Int) = p.u(i) * 0.3 + p.u(i + 1) * 0.59 + p.u(i + 2) * 0.11

    private fun compared(seen: Seen, whole: Int, p: Pose): Pose {
        render(seen.width, seen.height, p.x, p.foot, p.yaw, p.size, p.yaw, smooth = false)
        var both = 0
        var either = whole
        var sa = 0.0; var sb = 0.0; var saa = 0.0; var sbb = 0.0; var sab = 0.0
        for (y in 0 until down) for (x in 0 until across) {
            val o = (y * across + x) * 4
            if (paint[o + 3].toInt() == 0) continue
            val i = (y + y0) * seen.width + x + x0
            if (!seen.piece[i]) { if (!seen.hidden[i]) either++; continue }
            val u = light(paint, o)
            val v = light(seen.rgba, i * 4)
            both++; sa += u; sb += v; saa += u * u; sbb += v * v; sab += u * v
        }
        if (both == 0) return Pose(p.yaw, p.x, p.size, p.foot)
        // Where it's lighter and darker, whatever its overall shade. A dark
        // chair has much the same outline from the front as from the back.
        val spread = sqrt(max(0.0, saa * both - sa * sa) * max(0.0, sbb * both - sb * sb))
        val shading = if (spread > 0) max(0.0, (sab * both - sa * sb) / spread) else 0.0
        val outline = both.toDouble() / either
        return Pose(p.yaw, p.x, p.size, p.foot, outline * (1 - SHADING + SHADING * shading), outline)
    }

    /** The copy's colors come out darker than the photo's. */
    private fun matchColors(seen: Seen) {
        val skin = skins.firstOrNull() ?: return
        render(seen.width, seen.height, pose.x, pose.foot, pose.yaw, pose.size, pose.yaw, smooth = true)
        val same = (0 until across * down).filter { paint[it * 4 + 3].toInt() != 0 && seen.piece[(it / across + y0) * seen.width + it % across + x0] }
        val curves = (0..2).map { k -> matchCurve(IntArray(same.size) { paint.u(same[it] * 4 + k) }, IntArray(same.size) { j -> seen.rgba.u(((same[j] / across + y0) * seen.width + same[j] % across + x0) * 4 + k) }) }
        skins = mips(Pixels(skin.width, skin.height, ByteArray(skin.rgba.size) { if (it % 4 == 3) -1 else curves[it % 4][skin.rgba.u(it)] }))
    }

    // ── In use ──────────────────────────────────────────────────────────────

    /** Where it is, for the tests. */
    internal fun place(pose: Pose, box: Box, horizon: Double) { this.pose = pose; this.box = box; this.horizon = horizon }
    internal fun drawPose(size: PixelSize) = draw(size, Place((box.left + box.right) / 2, box.bottom, 1.0), 0.0, fine = false)

    /** The way it faces after a turn, in degrees: 0 toward the camera, 90 to the right. */
    fun facing(turn: Double) = pose.yaw + turn

    /** As it is after being moved and turned, in a picture this size. [fine]: with smooth edges. */
    fun draw(size: PixelSize, at: Place, turn: Double, fine: Boolean): Part {
        val k = if (fine) 2 else 1
        val x = at.x + (pose.x - (box.left + box.right) / 2) * at.scale
        render(size.width * k, size.height * k, x, at.foot + (pose.foot - box.bottom) * at.scale, pose.yaw + turn, pose.size, pose.yaw, smooth = true)
        if (!fine) return Part(x0, y0, Pixels(max(1, across), max(1, down), paint.copyOf(max(1, across) * max(1, down) * 4)))
        val left = x0 / 2
        val top = y0 / 2
        val w = max(1, (x0 + across + 1) / 2 - left)
        val h = max(1, (y0 + down + 1) / 2 - top)
        val out = ByteArray(w * h * 4)
        val sum = IntArray(4)
        for (y in 0 until h) for (px in 0 until w) {
            sum.fill(0)
            for (dy in 0..1) for (dx in 0..1) {
                val ix = (left + px) * 2 + dx - x0
                val iy = (top + y) * 2 + dy - y0
                if (ix in 0 until across && iy in 0 until down) for (c in 0..3) sum[c] += paint.u((iy * across + ix) * 4 + c)
            }
            for (c in 0..3) out[(y * w + px) * 4 + c] = ((sum[c] + 2) / 4).toByte()
        }
        return Part(left, top, Pixels(w, h, out))
    }

    companion object {
        /** Focal length, in photo widths (about 58° across). */
        private const val FOCAL = 0.9
        /** The camera's height. Any unit: the piece is sized to match. */
        private const val EYE = 1.3
        private const val SHADING = 0.5
        private const val EDGE = 1e-5f
        /** A worse match than this between the copy and the photo isn't the same piece. */
        const val MIN_MATCH = 0.45

        /** A curve of 256 values that gives [from] the same spread of light and dark as [to]. */
        fun matchCurve(from: IntArray, to: IntArray): ByteArray {
            if (from.size < 50) return ByteArray(256) { it.toByte() }
            val a = from.sortedArray()
            val b = to.sortedArray()
            val knots = mutableListOf(0.0 to 0.0)
            for (q in listOf(0.05, 0.25, 0.5, 0.75, 0.95)) {
                val x = a[floor(q * (a.size - 1)).toInt()].toDouble()
                val y = b[floor(q * (b.size - 1)).toInt()].toDouble()
                if (x > knots.last().first + 1) knots += x to max(knots.last().second, y)
            }
            val (lx, ly) = knots.last()
            knots += 255.001 to max(ly, min(255.0, ly + (255 - lx)))
            var k = 0
            return ByteArray(256) { i ->
                while (i > knots[k + 1].first) k++
                val (x0, y0) = knots[k]
                val (x1, y1) = knots[k + 1]
                (y0 + (i - x0) / (x1 - x0) * (y1 - y0)).coerceIn(0.0, 255.0).let(::round).toInt().toByte()
            }
        }

        /** Between -180 and 180. */
        fun wrapped(deg: Double) = ((deg + 180) % 360 + 360) % 360 - 180
    }
}
