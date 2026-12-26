package app.decorait.core.design

import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow

/**
 * Exact paint colors, on the phone and without a model: the web app's
 * src/paintColor.js, which explains the method. Tested to give the same pixels.
 */
object PaintColor {
    private const val REFERENCE_PERCENTILE = 0.6
    private const val TINT_MIN = 0.85
    private const val TINT_MAX = 1.18
    private const val OUT_STEPS = 4096
    private const val BINS = 1024

    private val toLinear = FloatArray(256) { i ->
        val c = i / 255.0
        (if (c <= 0.04045) c / 12.92 else ((c + 0.055) / 1.055).pow(2.4)).toFloat()
    }
    private val toSrgb = IntArray(OUT_STEPS + 1) { i ->
        val c = i / OUT_STEPS.toDouble()
        round(255 * (if (c <= 0.0031308) c * 12.92 else 1.055 * c.pow(1 / 2.4) - 0.055)).coerceIn(0, 255)
    }

    private fun round(v: Double) = floor(v + 0.5).toInt()
    internal fun linear(v: Int) = toLinear[v].toDouble()
    internal fun srgb(lin: Double) = toSrgb[round(lin.coerceIn(0.0, 1.0) * OUT_STEPS)]
    internal fun luma(r: Double, g: Double, b: Double) = 0.2126 * r + 0.7152 * g + 0.0722 * b

    /** A swatch's name, the code itself for a color typed in, or "" if it isn't one. */
    fun name(hex: String): String {
        val code = Palettes.normaliseHex(hex)?.uppercase() ?: return ""
        return Catalog.paintSwatches.find { it.hex.uppercase() == code }?.name ?: code
    }

    internal class Reference(val y: Double, val rgb: DoubleArray)

    /** The selected area's typical lit color, in linear light. */
    internal fun reference(rgba: ByteArray, alpha: ByteArray): Reference? {
        fun lin(at: Int) = toLinear[rgba[at].toInt() and 255].toDouble()
        val hist = IntArray(BINS)
        var count = 0
        for (i in alpha.indices) {
            if (alpha[i].toInt() and 255 < 128) continue
            val o = i * 4
            hist[min(BINS - 1, floor(luma(lin(o), lin(o + 1), lin(o + 2)) * BINS).toInt())]++
            count++
        }
        if (count == 0) return null
        val want = count * REFERENCE_PERCENTILE
        var seen = 0
        var bin = 0
        while (bin < BINS) { seen += hist[bin]; if (seen >= want) break; bin++ }
        val y = (bin + 0.5) / BINS
        val sum = DoubleArray(3)
        var m = 0
        for (i in alpha.indices) {
            if (alpha[i].toInt() and 255 < 128) continue
            val o = i * 4
            val r = lin(o); val g = lin(o + 1); val b = lin(o + 2)
            if (abs(luma(r, g, b) - y) > y * 0.1 + 1e-4) continue
            sum[0] += r; sum[1] += g; sum[2] += b; m++
        }
        val rgb = if (m > 0) DoubleArray(3) { sum[it] / m } else doubleArrayOf(y, y, y)
        val lit = luma(rgb[0], rgb[1], rgb[2])
        return Reference(if (lit != 0.0) lit else y, rgb)
    }

    /**
     * The picture with the selected pixels painted; the input is untouched.
     * @param rgba 4 bytes a pixel, not premultiplied
     * @param alpha 1 byte a pixel: how selected it is
     * @return null for a bad color or an empty selection
     */
    fun paint(rgba: ByteArray, alpha: ByteArray, hex: String): ByteArray? {
        require(rgba.size == alpha.size * 4) { "alpha must have one byte per pixel" }
        val color = Palettes.normaliseHex(hex)?.drop(1)?.toInt(16) ?: return null
        val ref = reference(rgba, alpha) ?: return null
        val target = DoubleArray(3) { toLinear[(color shr (16 - it * 8)) and 255].toDouble() }
        val out = rgba.copyOf()
        val lin = DoubleArray(3)
        for (i in alpha.indices) {
            val a = alpha[i].toInt() and 255
            if (a == 0) continue
            val o = i * 4
            for (c in 0..2) lin[c] = toLinear[rgba[o + c].toInt() and 255].toDouble()
            val s = luma(lin[0], lin[1], lin[2]) / ref.y
            for (c in 0..2) {
                val tint = if (s > 1e-4 && ref.rgb[c] > 0.01) min(TINT_MAX, max(TINT_MIN, lin[c] / ref.rgb[c] / s)) else 1.0
                val painted = srgb(target[c] * s * tint)
                val from = rgba[o + c].toInt() and 255
                out[o + c] = (if (a == 255) painted else round(from + (painted - from) * a / 255.0)).toByte()
            }
        }
        return out
    }
}
