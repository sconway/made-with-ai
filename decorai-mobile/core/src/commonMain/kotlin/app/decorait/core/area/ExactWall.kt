package app.decorait.core.area

import app.decorait.core.design.PaintColor
import app.decorait.core.design.Palettes
import app.decorait.core.design.PixelSize
import kotlin.math.abs
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/**
 * A wall found exactly, so any color can be painted on it. The image model
 * repaints the marked wall in a key color, and it is keyed out like a green
 * screen. The web app's src/paintOutline.js, which explains the method; the
 * core is tested to give the same pixels.
 */
internal class ExactWall private constructor(val width: Int, val height: Int, private val rgba: ByteArray, private val alpha: FloatArray, private val light: FloatArray) {
    /** Where the wall is. */
    val mask by lazy(LazyThreadSafetyMode.NONE) { Mask(width, height, ByteArray(alpha.size) { rounded(255.0 * alpha[it]).toByte() }) }

    /** The whole picture with the wall in a color, four bytes a pixel. */
    fun painted(hex: String): ByteArray? {
        val color = Palettes.normaliseHex(hex)?.drop(1)?.toInt(16) ?: return null
        val target = DoubleArray(3) { PaintColor.linear(color shr (16 - it * 8) and 255) }
        val out = rgba.copyOf()
        for (i in alpha.indices) {
            val a = alpha[i]
            if (a == 0f) continue
            for (c in 0..2) out[i * 4 + c] = byte(a * PaintColor.srgb(target[c] * light[i]) + (1.0 - a) * rgba.u(i * 4 + c))
        }
        return out
    }

    companion object {
        val KEYS = mapOf("green" to intArrayOf(0, 255, 0), "blue" to intArrayOf(0, 71, 255))
        private val MODEL_SIZES = listOf(PixelSize(1024, 1024), PixelSize(1536, 1024), PixelSize(1024, 1536))
        private const val CHANGED = 30
        private const val KEY_ANGLE = 0.9
        private const val KEY_ANGLE_LIT = 0.7
        private const val KEY_STRENGTH = 0.35
        private const val SPECKLE_SHARE = 0.0002
        private const val ANCHOR_SHARE = 0.05
        private const val MIN_COVERED = 0.3
        private const val EDGE_BAND = 2
        private const val LOCAL = 6
        private const val THIRD_COLOR = 24
        private const val NEAR = EDGE_BAND + 2
        private const val BLEND = 3

        private fun byte(v: Double) = rounded(v.coerceIn(0.0, 255.0)).toByte()

        /** The shape the model answers in that is nearest the picture's. */
        fun modelSize(w: Int, h: Int) = MODEL_SIZES.minBy { abs(ln(it.width.toDouble() / it.height) - ln(w.toDouble() / h)) }

        /** Which way a color points, and how strongly. */
        private class Key(rgb: IntArray) {
            private val mean = rgb.sum() / 3.0
            val c = DoubleArray(3) { rgb[it] - mean }
            val norm = sqrt(c.sumOf { it * it })
            val unit = DoubleArray(3) { c[it] / norm }
            fun matches(p: ByteArray, o: Int, strength: Double = KEY_STRENGTH, angle: Double = KEY_ANGLE): Boolean {
                val r = p.u(o); val g = p.u(o + 1); val b = p.u(o + 2)
                val m = (r + g + b) / 3.0
                val x = r - m; val y = g - m; val z = b - m
                val size = sqrt(x * x + y * y + z * z)
                return size >= strength * norm && (x * c[0] + y * c[1] + z * c[2]) / (size * norm) > angle
            }
            fun along(r: Double, g: Double, b: Double): Double { val m = (r + g + b) / 3; return (r - m) * unit[0] + (g - m) * unit[1] + (b - m) * unit[2] }
        }

        /** The key color the photo has least of. */
        fun chooseKey(rgba: ByteArray): String = KEYS.entries.minBy { (_, rgb) ->
            val key = Key(rgb)
            (0 until rgba.size / 4 step 3).count { key.matches(rgba, it * 4, 0.15) }
        }.key

        private fun keyMask(orig: ByteArray, edit: ByteArray, key: Key, w: Int): BooleanArray {
            val n = orig.size / 4
            val out = BooleanArray(n)
            val maybe = BooleanArray(n)
            val stack = IntStack()
            for (i in 0 until n) {
                val o = i * 4
                if ((0..2).none { abs(orig.u(o + it) - edit.u(o + it)) > CHANGED }) continue
                if (key.matches(edit, o)) { out[i] = true; stack.push(i) } else if (key.matches(edit, o, angle = KEY_ANGLE_LIT)) maybe[i] = true
            }
            // Paint in colored light counts where it joins the rest.
            while (!stack.isEmpty) beside(stack.pop(), w, n) { if (maybe[it]) { maybe[it] = false; out[it] = true; stack.push(it) } }
            return out
        }

        private class Parts(val label: IntArray, val sizes: List<Int>, val border: List<Boolean>)

        private fun parts(mask: BooleanArray, w: Int, value: Boolean): Parts {
            val n = mask.size
            val label = IntArray(n) { -1 }
            val sizes = mutableListOf<Int>()
            val border = mutableListOf<Boolean>()
            val stack = IntStack()
            for (s in 0 until n) {
                if (label[s] != -1 || mask[s] != value) continue
                val id = sizes.size
                var size = 0
                var edge = false
                label[s] = id
                stack.push(s)
                while (!stack.isEmpty) {
                    val i = stack.pop()
                    size++
                    val x = i % w
                    if (x == 0 || x == w - 1 || i < w || i >= n - w) edge = true
                    beside(i, w, n) { if (label[it] == -1 && mask[it] == value) { label[it] = id; stack.push(it) } }
                }
                sizes += size
                border += edge
            }
            return Parts(label, sizes, border)
        }

        /** null when the model didn't paint what was selected. */
        private fun wallInside(orig: ByteArray, base: ByteArray, sel: ByteArray, w: Int, key: Key): BooleanArray? {
            val n = sel.size
            val inside = BooleanArray(n)
            var selected = 0
            var covered = 0
            parts(keyMask(orig, base, key, w), w, true).let { found ->
                val overlap = IntArray(found.sizes.size)
                for (i in 0 until n) if (sel.u(i) >= 128) { selected++; if (found.label[i] >= 0) overlap[found.label[i]]++ }
                val keep = BooleanArray(overlap.size) { overlap[it] >= max(16.0, ANCHOR_SHARE * found.sizes[it]) }
                for (i in 0 until n) if (found.label[i] >= 0 && keep[found.label[i]]) { inside[i] = true; if (sel.u(i) >= 128) covered++ }
            }
            if (selected == 0 || covered < MIN_COVERED * selected) return null
            val gaps = parts(inside, w, false)
            val speckle = max(4.0, SPECKLE_SHARE * n)
            for (i in 0 until n) { val g = gaps.label[i]; if (g >= 0 && !gaps.border[g] && gaps.sizes[g] < speckle) inside[i] = true }
            return inside
        }

        /**
         * @param orig the photo; @param repaint what the model made, stretched to it (used up)
         * @param sel how selected each pixel was
         */
        fun find(orig: ByteArray, repaint: ByteArray, sel: ByteArray, w: Int, h: Int, keyName: String): ExactWall? {
            val key = Key(KEYS.getValue(keyName))
            val base = keyedBase(orig, repaint, sel, w, h, key) ?: return null
            return split(orig, base, sel, w, h, key)
        }

        /** The photo, with the repaint put in around the wall only. */
        private fun keyedBase(orig: ByteArray, raw: ByteArray, sel: ByteArray, w: Int, h: Int, key: Key): ByteArray? {
            val inside = wallInside(orig, raw, sel, w, key) ?: return null
            val near = boxMean(FloatArray(sel.size) { if (inside[it]) 1f else 0f }, w, h, NEAR)
            for (i in near.indices) near[i] = if (near[i] > 0) 1f else 0f
            val soft = boxMean(near, w, h, BLEND)
            for (i in near.indices) {
                val a = if (near[i] > 0) 1.0 else soft[i].toDouble()
                for (o in i * 4..i * 4 + 2) raw[o] = if (a == 0.0) orig[o] else byte(a * raw.u(o) + (1 - a) * orig.u(o))
                raw[i * 4 + 3] = -1
            }
            return raw
        }

        private fun split(orig: ByteArray, base: ByteArray, sel: ByteArray, w: Int, h: Int, key: Key): ExactWall? {
            val n = w * h
            val inside = wallInside(orig, base, sel, w, key) ?: return null
            val near = boxMean(FloatArray(n) { if (inside[it]) 1f else 0f }, w, h, EDGE_BAND)
            fun core(i: Int) = near[i] > 0.999f
            fun outside(i: Int) = near[i] < 0.001f
            val ref = PaintColor.reference(base, ByteArray(n) { if (core(it)) -1 else 0 }) ?: return null
            val alpha = FloatArray(n)
            val light = FloatArray(n)
            val fg = base.copyOf()
            fun lit(r: Int, g: Int, b: Int) = (PaintColor.luma(PaintColor.linear(r), PaintColor.linear(g), PaintColor.linear(b)) / ref.y).toFloat()
            val k = DoubleArray(3)
            val b = DoubleArray(3)
            /** The average color near [i] of the pixels [where] says; false if there are none. */
            fun mean(i: Int, into: DoubleArray, where: (Int) -> Boolean): Boolean {
                into.fill(0.0)
                var count = 0
                val x = i % w
                val y = i / w
                for (yy in max(0, y - LOCAL)..min(h - 1, y + LOCAL)) for (xx in max(0, x - LOCAL)..min(w - 1, x + LOCAL)) {
                    val j = yy * w + xx
                    if (!where(j)) continue
                    count++
                    for (c in 0..2) into[c] += base.u(j * 4 + c).toDouble()
                }
                if (count > 0) for (c in 0..2) into[c] /= count.toDouble()
                return count > 0
            }
            for (i in 0 until n) {
                val o = i * 4
                if (core(i)) { alpha[i] = 1f; light[i] = lit(base.u(o), base.u(o + 1), base.u(o + 2)); continue }
                if (outside(i) || !mean(i, k, ::core)) continue
                light[i] = lit(rounded(k[0]), rounded(k[1]), rounded(k[2]))
                val whole = if (inside[i]) 1f else 0f
                if (!mean(i, b, ::outside)) { alpha[i] = whole; continue }
                val d = DoubleArray(3) { k[it] - b[it] }
                val dd = d.sumOf { it * it }
                if (dd < 100) { alpha[i] = whole; continue }
                val v = DoubleArray(3) { base.u(o + it) - b[it] }
                var a = ((v[0] * d[0] + v[1] * d[1] + v[2] * d[2]) / dd).coerceIn(0.0, 1.0)
                // A third color, such as a thin black frame: go by how much key color is in it.
                val off = sqrt((0..2).sumOf { (v[it] - a * d[it]) * (v[it] - a * d[it]) })
                val third = ((off - THIRD_COLOR) / THIRD_COLOR).coerceIn(0.0, 1.0)
                if (third > 0) {
                    val m = d.sum() / 3
                    val q = DoubleArray(3) { d[it] - m }
                    val qq = q.sumOf { it * it }
                    if (qq >= 100) a += third * (((v[0] * q[0] + v[1] * q[1] + v[2] * q[2]) / qq).coerceIn(0.0, 1.0) - a)
                }
                alpha[i] = a.toFloat()
                // What's under the paint: the key's share taken out, leaning on what's beside the wall where little is left.
                val lean = (1 - third) * ((a - 0.3) / 0.4).coerceIn(0.0, 1.0)
                val g = DoubleArray(3) { c -> (1 - lean) * (if (a < 0.999) (base.u(o + c) - a * k[c]) / (1 - a) else b[c]) + lean * b[c] }
                val short = key.along(b[0], b[1], b[2]) - key.along(g[0], g[1], g[2])
                if (short > 0) { val u = key.unit.sum() / 3; for (c in 0..2) g[c] += short * (key.unit[c] - u) }
                for (c in 0..2) fg[o + c] = byte(g[c])
            }
            despill(fg, orig, alpha, key)
            return ExactWall(w, h, fg, alpha, light)
        }

        /** Takes back the key color the model let glow onto what's beside the wall. */
        private fun despill(fg: ByteArray, orig: ByteArray, alpha: FloatArray, key: Key) {
            for (i in alpha.indices) {
                if (alpha[i] > 0.5f) continue
                val o = i * 4
                val r = fg.u(o).toDouble(); val g = fg.u(o + 1).toDouble(); val b = fg.u(o + 2).toDouble()
                val spill = key.along(r, g, b) - key.along(orig.u(o).toDouble(), orig.u(o + 1).toDouble(), orig.u(o + 2).toDouble())
                if (spill <= 4) continue
                val nr = r - spill * key.unit[0]; val ng = g - spill * key.unit[1]; val nb = b - spill * key.unit[2]
                val dy = 0.299 * (r - nr) + 0.587 * (g - ng) + 0.114 * (b - nb)
                fg[o] = byte(nr + dy); fg[o + 1] = byte(ng + dy); fg[o + 2] = byte(nb + dy)
            }
        }
    }
}
