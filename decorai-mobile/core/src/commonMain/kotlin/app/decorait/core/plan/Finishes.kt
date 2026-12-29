package app.decorait.core.plan

import app.decorait.core.image.Pixels
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/** A floor to pick for a room. [brief] is what the image model is told. */
class FloorFinish internal constructor(val id: String, val name: String, val color: String, internal val brief: String) {
    /** Three feet of it, to pick it by. */
    internal fun swatch(): Pixels = FloorPicture.corner(this, 96, 32.0)
}

/** A paint to pick for a room's walls: one of the app's, or a color of one's [own]. */
class WallPaint internal constructor(val id: String, val name: String, val color: String, val own: Boolean = false)

/** What a room's floor and walls are made of (src/room3d/finishes.js). One this version doesn't know counts as none. */
internal class Finish(val floor: FloorFinish? = null, val wall: WallPaint? = null) {
    /** For people: "Walnut floor, sage walls". Empty if nothing was picked. */
    val label get() = listOfNotNull(floor?.let { "${it.name} floor" }, wall?.let { "${if (it.own) it.name else it.name.lowercase()} walls" }).joinToString().replaceFirstChar(Char::uppercase)

    /** For the image model: what must be in the photo whatever the style says. */
    val brief get() = listOfNotNull(
        floor?.let { "the floor is ${it.brief}" },
        wall?.let { "the walls are painted ${if (it.own) "the exact color ${it.color}" else "${it.name.lowercase()} (${it.color})"}" },
    ).joinToString(" and ")

    companion object {
        private val HEX = Regex("#[0-9a-fA-F]{6}")

        fun of(saved: JsonElement?): Finish {
            fun said(key: String) = ((saved as? JsonObject)?.get(key) as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
            val wall = said("wall")
            return Finish(
                said("floor")?.let { id -> PlanCatalog.floors.find { it.id == id } },
                if (wall != null && HEX.matches(wall)) WallPaint(wall, wall.uppercase(), wall, own = true) else PlanCatalog.paints.find { it.id == wall },
            )
        }
    }
}

// ── Floor pictures ──────────────────────────────────────────────────────────

/** What a floor's picture is drawn on, in dots. */
internal interface Sheet {
    fun fill(color: Int, x: Double, y: Double, w: Double, h: Double, alpha: Double = 1.0)
    /** A vein through a tile whose corner is at ([x], [y]): a curve down it by way of [at], a start, two bends and an end. */
    fun vein(color: Int, x: Double, y: Double, side: Double, at: List<Double>, wide: Double, alpha: Double)
}

/** Drawn by the same steps as the web's. Each repeats without a seam every [wide] by [deep] feet. */
internal class FloorPattern(val wide: Double, val deep: Double, val paint: (Sheet, Double) -> Unit) {
    companion object {
        fun of(finish: FloorFinish): FloorPattern {
            val color = hex(finish.color)
            return when (finish.id) {
                "light-oak" -> planks(color, 0.05)
                "oak" -> planks(color, 0.07)
                "walnut" -> planks(color, 0.1)
                "gray-wood" -> planks(color, 0.06)
                "white-tile" -> tiles(color, 1.0, 0xB9B8B2)
                "checker" -> tiles(color, 1.0, 0x8C8A85, other = 0x2F2F30)
                "terracotta" -> tiles(color, 1.0, 0xD8B79F, vary = 0.09)
                "slate" -> tiles(color, 2.0, 0x3F4447, vary = 0.09)
                "marble" -> tiles(color, 2.0, 0xCFCDC8, veins = true)
                "concrete" -> speckle(color, 0.03)
                else -> speckle(color, 0.09)
            }
        }

        fun hex(color: String) = color.drop(1).toInt(16)

        /** The same numbers every time. */
        private fun dice(seed: Long): () -> Double { var n = seed; return { n = n * 16807 % 2147483647; n / 2147483647.0 } }

        /** Lighter (up to 1) or darker (down to -1). */
        private fun shade(color: Int, by: Double): Int {
            val to = if (by < 0) 0 else 255
            val amount = min(1.0, abs(by))
            return listOf(16, 8, 0).fold(0) { all, at -> (color shr at and 0xFF).let { c -> all shl 8 or jsRound(c + (to - c) * amount).toInt() } }
        }

        private fun planks(color: Int, grain: Double) = FloorPattern(8.0, 4.0) { on, px ->
            val roll = dice(7)
            val row = 0.5
            val seam = max(1.0, px * 0.02)
            for (r in 0 until 8) {
                val joint = roll() * 8
                // Two planks to a row, the second running over the edge and back in.
                for ((start, long, tone) in listOf(Triple(joint, 4.6, roll()), Triple(joint + 4.6, 3.4, roll()))) for (x in listOf(start, start - 8)) {
                    on.fill(shade(color, (tone - 0.5) * grain * 3), x * px, r * row * px, long * px, row * px)
                    on.fill(shade(color, -0.35), x * px, r * row * px, seam, row * px)
                }
                repeat(7) { on.fill(shade(color, -grain * (1 + roll())), 0.0, (r + roll()) * row * px, 8 * px, max(0.5, px * 0.008), 0.35) }
                on.fill(shade(color, -0.35), 0.0, r * row * px, 8 * px, seam)
            }
        }

        private fun tiles(color: Int, size: Double, grout: Int, other: Int? = null, vary: Double = 0.02, veins: Boolean = false) = FloorPattern(size * 4, size * 4) { on, px ->
            val roll = dice(11)
            val gap = max(1.0, px * 0.03)
            on.fill(grout, 0.0, 0.0, size * 4 * px, size * 4 * px)
            for (r in 0 until 4) for (c in 0 until 4) {
                val x = c * size * px + gap / 2
                val y = r * size * px + gap / 2
                val side = size * px - gap
                on.fill(shade(if (other != null && (r + c) % 2 == 1) other else color, (roll() - 0.5) * 2 * vary), x, y, side, side)
                if (veins) repeat(3) {
                    val alpha = 0.25 + roll() * 0.3
                    val wide = px * (0.01 + roll() * 0.03)
                    on.vein(0xA9AAAD, x, y, side, List(4) { x + roll() * side }, wide, alpha)
                }
            }
        }

        private fun speckle(color: Int, rough: Double) = FloorPattern(4.0, 4.0) { on, px ->
            val roll = dice(23)
            val dot = max(1.0, px / 24)
            on.fill(color, 0.0, 0.0, 4 * px, 4 * px)
            repeat(6000) { on.fill(shade(color, (roll() - 0.5) * 2 * rough), floor(roll() * 4 * px), floor(roll() * 4 * px), dot, dot) }
        }
    }
}

/** One repeat of a floor in light, not screen color, with smaller and smaller copies for what's far away. */
internal class FloorPicture(finish: FloorFinish, /** The planks run down the plan rather than across it. */ private val turned: Boolean, light: (Int) -> Double) {
    private class Size(val w: Int, val h: Int, val dots: FloatArray)

    private val pattern = FloorPattern.of(finish)
    private val sizes: List<Size>

    init {
        val w = (pattern.wide * PX).toInt()
        val h = (pattern.deep * PX).toInt()
        val dots = FloatArray(w * h * 3)
        pattern.paint(Dots(w, h, dots), PX)
        val steps = FloatArray(256) { light(it).toFloat() }
        for (i in dots.indices) dots[i] = steps[(dots[i] + 0.5f).toInt().coerceIn(0, 255)]
        sizes = generateSequence(Size(w, h, dots)) { s -> if (min(s.w, s.h) < 2) null else Size(s.w / 2, s.h / 2, FloatArray(s.w / 2 * (s.h / 2) * 3) { i ->
            val x = i / 3 % (s.w / 2) * 2
            val y = i / 3 / (s.w / 2) * 2
            fun of(x: Int, y: Int) = s.dots[(y * s.w + x) * 3 + i % 3]
            (of(x, y) + of(x + 1, y) + of(x, y + 1) + of(x + 1, y + 1)) / 4
        }) }.toList()
    }

    /**
     * Its light at a place on the plan, into [out]. A dot of the room's picture covers a patch of floor
     * [across] by [away] feet, the second along ([ax], [ay]) and the first square to that.
     */
    fun at(x: Double, y: Double, across: Double, away: Double, ax: Double, ay: Double, out: DoubleArray) {
        val long = max(across, away)
        val short = max(min(across, away), long / MOST)
        val times = ceil(long / short - 1e-9).toInt()
        val (dx, dy) = if (away >= across) ax to ay else -ay to ax
        var size = 0
        var each = short * PX
        while (each > 1.42 && size < sizes.size - 1) { each /= 2; size += 1 }
        out.fill(0.0)
        for (i in 0 until times) {
            val by = ((i + 0.5) / times - 0.5) * long
            dot(sizes[size], x + dx * by, y + dy * by, 1.0 / times, out)
        }
    }

    private fun dot(s: Size, x: Double, y: Double, share: Double, out: DoubleArray) {
        val u = (if (turned) y else x) / pattern.wide * s.w - 0.5
        val v = (if (turned) x else -y) / pattern.deep * s.h - 0.5
        val left = floor(u)
        val top = floor(v)
        val fx = u - left
        val fy = v - top
        val x0 = left.toInt().mod(s.w)
        val y0 = top.toInt().mod(s.h)
        val x1 = (x0 + 1) % s.w
        val y1 = (y0 + 1) % s.h
        for (k in 0..2) {
            fun of(x: Int, y: Int) = s.dots[(y * s.w + x) * 3 + k]
            out[k] += share * ((of(x0, y0) * (1 - fx) + of(x1, y0) * fx) * (1 - fy) + (of(x0, y1) * (1 - fx) + of(x1, y1) * fx) * fy)
        }
    }

    /** A dot that's half covered takes half the color. */
    private class Dots(val w: Int, val h: Int, val dots: FloatArray) : Sheet {
        private fun mix(x: Int, y: Int, color: Int, share: Double) {
            for (k in 0..2) { val i = (y * w + x) * 3 + k; dots[i] += (((color shr (16 - k * 8) and 0xFF) - dots[i]) * share).toFloat() }
        }

        private fun covered(at: Int, from: Double, to: Double) = min(at + 1.0, to) - max(at.toDouble(), from)

        override fun fill(color: Int, x: Double, y: Double, w: Double, h: Double, alpha: Double) {
            for (row in max(0, floor(y).toInt()) until min(this.h, ceil(y + h).toInt())) for (col in max(0, floor(x).toInt()) until min(this.w, ceil(x + w).toInt()))
                mix(col, row, color, alpha * covered(row, y, y + h) * covered(col, x, x + w))
        }

        override fun vein(color: Int, x: Double, y: Double, side: Double, at: List<Double>, wide: Double, alpha: Double) {
            fun along(a: Double, b: Double, c: Double, d: Double, t: Double) = (1 - t).let { a * it * it * it + 3 * b * it * it * t + 3 * c * it * t * t + d * t * t * t }
            var t = 0.0
            for (row in floor(y).toInt() until min(h, ceil(y + side).toInt())) {
                val middle = min(side, row + 0.5 - y)
                while (t < 1 && along(0.0, side * 0.3, side * 0.7, side, t) < middle) t += 0.25 / side
                fun across(t: Double) = along(at[0], at[1], at[2], at[3], t)
                // Where it slants, it covers more of a row.
                val slant = (across(t + 0.01) - across(t - 0.01)) / (along(0.0, side * 0.3, side * 0.7, side, t + 0.01) - along(0.0, side * 0.3, side * 0.7, side, t - 0.01))
                val half = wide / 2 * sqrt(1 + slant * slant)
                val from = max(x, across(t) - half)
                val to = min(x + side, across(t) + half)
                for (col in max(0, floor(from).toInt()) until min(w, ceil(to).toInt())) mix(col, row, color, alpha * covered(col, from, to) * covered(row, y, y + side))
            }
        }
    }

    companion object {
        /** The corner of a floor's picture, [side] dots across, with [px] of them to a foot. */
        fun corner(finish: FloorFinish, side: Int, px: Double) = drawn(FloorPattern.of(finish), side, side, px)

        /** One repeat of it. */
        fun whole(finish: FloorFinish) = FloorPattern.of(finish).let { drawn(it, (it.wide * PX).toInt(), (it.deep * PX).toInt(), PX) }

        private fun drawn(pattern: FloorPattern, w: Int, h: Int, px: Double): Pixels {
            val dots = FloatArray(w * h * 3)
            pattern.paint(Dots(w, h, dots), px)
            return Pixels(w, h, ByteArray(w * h * 4) { i -> if (i % 4 == 3) -1 else (dots[i / 4 * 3 + i % 4] + 0.5f).toInt().coerceIn(0, 255).toByte() })
        }

        /** Dots to a foot, as on the web. */
        private const val PX = 64.0
        /** Looks at up to this many places for one dot, for a floor seen nearly edge on. */
        private const val MOST = 8
    }
}
