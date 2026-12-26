package app.decorait.core.area

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/** A point in the picture, 0 to 1 each way. */
class Spot(val x: Double, val y: Double)

/** A drag of the brush. [size]: how wide it is, as a share of the picture's width. */
class Stroke(val erase: Boolean, val size: Double, val points: List<Spot>)

internal fun ByteArray.u(i: Int) = this[i].toInt() and 255
internal fun rounded(v: Double) = floor(v + 0.5).toInt()

/** How selected each pixel is, 0 to 255, row by row. */
internal class Mask(val width: Int, val height: Int, val alpha: ByteArray = ByteArray(width * height)) {
    /** Erased away again, a selection is none. */
    val isEmpty get() = alpha.none { it.toInt() and 255 >= 128 }

    /** At another size. Grown, its edge stays a pixel wide: scaled up as it is, it would be soft. */
    fun at(w: Int, h: Int): Mask {
        if (w == width && h == height) return this
        val out = Mask(w, h)
        val sx = width.toDouble() / w
        val sy = height.toDouble() / h
        if (sx >= 1.5 || sy >= 1.5) {
            for (y in 0 until h) {
                val y0 = floor(y * sy).toInt()
                val y1 = max(y0 + 1, min(height, floor((y + 1) * sy).toInt()))
                for (x in 0 until w) {
                    val x0 = floor(x * sx).toInt()
                    val x1 = max(x0 + 1, min(width, floor((x + 1) * sx).toInt()))
                    var sum = 0
                    for (yy in y0 until y1) for (xx in x0 until x1) sum += alpha.u(yy * width + xx)
                    out.alpha[y * w + x] = (sum / ((y1 - y0) * (x1 - x0))).toByte()
                }
            }
            return out
        }
        val firm = max(1.0, 1 / sx)
        val row = Between(width, w)
        val col = Between(height, h)
        for (y in 0 until h) {
            val a = col.from[y] * width
            val b = min(height - 1, col.from[y] + 1) * width
            val fy = col.part[y]
            for (x in 0 until w) {
                val l = row.from[x]
                val r = min(width - 1, l + 1)
                val fx = row.part[x]
                val top = alpha.u(a + l) * (1 - fx) + alpha.u(a + r) * fx
                val bottom = alpha.u(b + l) * (1 - fx) + alpha.u(b + r) * fx
                val v = top * (1 - fy) + bottom * fy
                out.alpha[y * w + x] = rounded(((v - 127.5) * firm + 127.5).coerceIn(0.0, 255.0)).toByte()
            }
        }
        return out
    }

    /** Laid over what's here. */
    fun add(other: Mask) {
        for (i in alpha.indices) {
            val b = other.alpha.u(i)
            if (b == 0) continue
            val a = alpha.u(i)
            alpha[i] = (if (b == 255 || a == 0) max(a, b) else b + (a * (255 - b) + 127) / 255).toByte()
        }
    }

    fun take(other: Mask) {
        for (i in alpha.indices) {
            val b = other.alpha.u(i)
            if (b != 0) alpha[i] = ((alpha.u(i) * (255 - b) + 127) / 255).toByte()
        }
    }

    fun draw(stroke: Stroke) {
        val r = stroke.size * width / 2
        val pts = stroke.points.map { Spot(it.x * width, it.y * height) }
        if (pts.isEmpty() || r <= 0) return
        val x0 = max(0, floor(pts.minOf { it.x } - r - 1).toInt())
        val x1 = min(width - 1, floor(pts.maxOf { it.x } + r + 1).toInt())
        val y0 = max(0, floor(pts.minOf { it.y } - r - 1).toInt())
        val y1 = min(height - 1, floor(pts.maxOf { it.y } + r + 1).toInt())
        if (x0 > x1 || y0 > y1) return
        val w = x1 - x0 + 1
        // One stroke over itself isn't darker, so it's drawn whole first.
        val ink = ByteArray(w * (y1 - y0 + 1))
        for (k in 0 until max(1, pts.size - 1)) {
            val a = pts[k]
            val b = pts.getOrElse(k + 1) { a }
            val ex = b.x - a.x
            val ey = b.y - a.y
            val ll = ex * ex + ey * ey
            for (y in max(y0, floor(min(a.y, b.y) - r - 1).toInt())..min(y1, floor(max(a.y, b.y) + r + 1).toInt())) {
                for (x in max(x0, floor(min(a.x, b.x) - r - 1).toInt())..min(x1, floor(max(a.x, b.x) + r + 1).toInt())) {
                    val px = x + 0.5 - a.x
                    val py = y + 0.5 - a.y
                    val t = if (ll == 0.0) 0.0 else ((px * ex + py * ey) / ll).coerceIn(0.0, 1.0)
                    val dx = px - t * ex
                    val dy = py - t * ey
                    val cover = (r + 0.5 - sqrt(dx * dx + dy * dy)).coerceIn(0.0, 1.0)
                    val at = (y - y0) * w + x - x0
                    val v = rounded(255 * cover)
                    if (v > ink.u(at)) ink[at] = v.toByte()
                }
            }
        }
        for (y in y0..y1) for (x in x0..x1) {
            val b = ink.u((y - y0) * w + x - x0)
            if (b == 0) continue
            val i = y * width + x
            val a = alpha.u(i)
            alpha[i] = ((if (stroke.erase) a * (255 - b) + 127 else b * 255 + a * (255 - b) + 127) / 255).toByte()
        }
    }

    /** [by] pixels bigger all round: stamped in a circle, as the web app does. */
    fun grown(by: Int): Mask {
        val out = Mask(width, height, alpha.copyOf())
        val spots = (0 until 16).map { a -> val t = a / 16.0 * PI * 2; rounded(cos(t) * by) to rounded(sin(t) * by) }.toSet()
        for ((dx, dy) in spots) for (y in max(0, -dy) until min(height, height - dy)) {
            for (x in max(0, -dx) until min(width, width - dx)) {
                val v = alpha[y * width + x]
                val to = (y + dy) * width + x + dx
                if (v.toInt() and 255 > out.alpha.u(to)) out.alpha[to] = v
            }
        }
        return out
    }

    /**
     * Its edge blurred by [sigma] pixels, but not where it meets the edge of
     * the picture (src/maskEditor.js featherMask): there it carries on past
     * the frame, as a sofa does. Worked out small, since it is smooth.
     */
    fun feathered(sigma: Double, w: Int, h: Int): Feather {
        val shrink = max(1.0, sigma / 2)
        val small = at(max(1, rounded(w / shrink)), max(1, rounded(h / shrink)))
        val soft = FloatArray(small.alpha.size) { small.alpha.u(it) / 255f }
        return Feather(blurred(soft, small.width, small.height, sigma * small.width / w), small.width, small.height, w, h)
    }

    /** As kept in a file: mostly runs of the same value. */
    fun encoded(): ByteArray {
        val out = ByteArray(16 + alpha.size * 2 + 8)
        var n = 0
        fun number(v: Int) { var left = v; while (left > 127) { out[n++] = (left and 127 or 128).toByte(); left = left ushr 7 }; out[n++] = left.toByte() }
        number(width)
        number(height)
        var i = 0
        while (i < alpha.size) {
            var end = i + 1
            while (end < alpha.size && alpha[end] == alpha[i]) end++
            out[n++] = alpha[i]
            number(end - i)
            i = end
        }
        return out.copyOf(n)
    }

    companion object {
        fun decoded(bytes: ByteArray): Mask? = try {
            var n = 0
            fun number(): Int { var v = 0; var shift = 0; while (true) { val b = bytes.u(n++); v = v or (b and 127 shl shift); if (b < 128) return v; shift += 7 } }
            val w = number()
            val h = number()
            if (w !in 1..MAX_EDGE || h !in 1..MAX_EDGE) null else {
                val alpha = ByteArray(w * h)
                var i = 0
                while (i < alpha.size) { val v = bytes[n++]; val end = i + number(); alpha.fill(v, i, end); i = end }
                Mask(w, h, alpha)
            }
        } catch (_: IndexOutOfBoundsException) { null } catch (_: IllegalArgumentException) { null }

        private const val MAX_EDGE = 8192
    }
}

/** Where each of [to] pixels falls between [from] others: the one before it, and how far on to the next. */
internal class Between(from: Int, to: Int) {
    val from = IntArray(to)
    val part = FloatArray(to)
    init {
        for (i in 0 until to) {
            val at = ((i + 0.5) * from / to - 0.5).coerceIn(0.0, from - 1.0)
            this.from[i] = at.toInt()
            part[i] = (at - at.toInt()).toFloat()
        }
    }
}

/** A soft mask, looked up a pixel at a time at w × h: 0 to 1. */
internal class Feather(private val soft: FloatArray, private val sw: Int, private val sh: Int, w: Int, h: Int) {
    private val col = Between(sw, w)
    private val row = Between(sh, h)
    fun at(x: Int, y: Int): Float {
        val l = col.from[x]
        val r = min(sw - 1, l + 1)
        val a = row.from[y] * sw
        val b = min(sh - 1, row.from[y] + 1) * sw
        val fx = col.part[x]
        val fy = row.part[y]
        return (soft[a + l] * (1 - fx) + soft[a + r] * fx) * (1 - fy) + (soft[b + l] * (1 - fx) + soft[b + r] * fx) * fy
    }
}

/** A Gaussian blur; the outermost pixels carry on past the edge. */
internal fun blurred(src: FloatArray, w: Int, h: Int, sigma: Double): FloatArray {
    if (sigma <= 0.01) return src
    val r = max(1, floor(sigma * 3 + 0.5).toInt())
    val weights = FloatArray(r * 2 + 1) { exp(-((it - r) * (it - r)) / (2 * sigma * sigma)).toFloat() }
    val total = weights.sum()
    for (i in weights.indices) weights[i] /= total
    val across = FloatArray(src.size)
    for (y in 0 until h) for (x in 0 until w) {
        var sum = 0f
        for (k in -r..r) sum += weights[k + r] * src[y * w + (x + k).coerceIn(0, w - 1)]
        across[y * w + x] = sum
    }
    val out = FloatArray(src.size)
    for (y in 0 until h) for (k in -r..r) {
        val from = (y + k).coerceIn(0, h - 1) * w
        val weight = weights[k + r]
        for (x in 0 until w) out[y * w + x] += weight * across[from + x]
    }
    return out
}

/** Mean of each pixel's (2r+1)² window, clipped at the borders. Whole numbers in give exact sums. */
internal fun boxMean(src: FloatArray, w: Int, h: Int, r: Int): FloatArray {
    val out = FloatArray(w * h)
    val cols = DoubleArray(w)
    var top = 0
    var bottom = 0
    for (y in 0 until h) {
        val y0 = max(0, y - r)
        val y1 = min(h, y + r + 1)
        while (bottom < y1) { val o = bottom * w; for (x in 0 until w) cols[x] += src[o + x].toDouble(); bottom++ }
        while (top < y0) { val o = top * w; for (x in 0 until w) cols[x] -= src[o + x].toDouble(); top++ }
        var sum = 0.0
        var left = 0
        var right = 0
        for (x in 0 until w) {
            val x0 = max(0, x - r)
            val x1 = min(w, x + r + 1)
            while (right < x1) sum += cols[right++]
            while (left < x0) sum -= cols[left++]
            out[y * w + x] = (sum / ((y1 - y0) * (x1 - x0))).toFloat()
        }
    }
    return out
}

/** A list of ints that grows, for filling outwards from a pixel. */
internal class IntStack(start: Int = 1024) {
    private var items = IntArray(start)
    var size = 0
        private set
    fun push(v: Int) { if (size == items.size) items = items.copyOf(size * 2); items[size++] = v }
    fun pop() = items[--size]
    fun clear() { size = 0 }
    operator fun get(i: Int) = items[i]
    val isEmpty get() = size == 0
}

/** The four pixels beside [i] that are in the picture. */
internal inline fun beside(i: Int, w: Int, n: Int, use: (Int) -> Unit) {
    val x = i % w
    if (x > 0) use(i - 1)
    if (x < w - 1) use(i + 1)
    if (i >= w) use(i - w)
    if (i + w < n) use(i + w)
}
