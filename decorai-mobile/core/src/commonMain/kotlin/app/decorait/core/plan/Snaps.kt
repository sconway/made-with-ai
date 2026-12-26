package app.decorait.core.plan

import app.decorait.core.image.Pixels
import app.decorait.core.plan.Plan.Companion.list
import app.decorait.core.plan.Plan.Companion.num
import app.decorait.core.plan.Plan.Companion.yes
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/** A straight line on a picture: [at] is its height if it goes across, or how far across it is. */
internal class Run(val at: Double, val from: Double, val to: Double)

/** The lines and corners on a drawing being traced, in its own pixels. Found on the phone, as the web editor finds them. */
internal class Snaps(val on: Boolean, val width: Double, val height: Double, val across: List<Run>, val down: List<Run>, val corners: List<Pt>) {
    fun turned(on: Boolean) = Snaps(on, width, height, across, down, corners)

    fun write() = JsonObject(mapOf(
        "enabled" to JsonPrimitive(on), "naturalWidth" to num(width), "naturalHeight" to num(height),
        "hLines" to JsonArray(across.map { JsonObject(mapOf("y" to num(it.at), "x1" to num(it.from), "x2" to num(it.to))) }),
        "vLines" to JsonArray(down.map { JsonObject(mapOf("x" to num(it.at), "y1" to num(it.from), "y2" to num(it.to))) }),
        "corners" to JsonArray(corners.map(Plan::at)),
    ))

    companion object {
        private const val LONGEST = 1600
        private const val DARK = 110
        private const val SHORTEST = 20
        private const val GAP = 6
        private const val SAME = 10
        private const val SLOP = 4

        private fun num(v: Double) = Plan.num(v)

        fun read(from: JsonElement?): Snaps? {
            val o = from as? JsonObject ?: return null
            fun runs(key: String, at: String, a: String, b: String) = o.list(key).mapNotNull { Run(it.num(at) ?: return@mapNotNull null, it.num(a) ?: return@mapNotNull null, it.num(b) ?: return@mapNotNull null) }
            return Snaps(o.yes("enabled"), o.num("naturalWidth")?.takeIf { it > 0 } ?: return null, o.num("naturalHeight")?.takeIf { it > 0 } ?: return null, runs("hLines", "y", "x1", "x2"), runs("vLines", "x", "y1", "y2"), o.list("corners").mapNotNull(Plan::point))
        }

        /** How wide to read a picture [width] by [height]. */
        fun widthFor(width: Int, height: Int) = max(1, jsRound(width * min(1.0, LONGEST.toDouble() / max(width, height))).toInt())

        /** @param width of the picture itself; [pixels] may be smaller */
        fun find(pixels: Pixels, width: Int, height: Int): Snaps {
            val w = pixels.width
            val h = pixels.height
            val rgba = pixels.rgba
            val dark = BooleanArray(w * h) { i ->
                fun c(n: Int) = rgba[i * 4 + n].toInt() and 0xFF
                0.299 * c(0) + 0.587 * c(1) + 0.114 * c(2) < DARK
            }
            val across = cluster((0 until h).flatMap { y -> runs(w) { dark[y * w + it] }.map { Run(y.toDouble(), it.first.toDouble(), it.second.toDouble()) } })
            val down = cluster((0 until w).flatMap { x -> runs(h) { dark[it * w + x] }.map { Run(x.toDouble(), it.first.toDouble(), it.second.toDouble()) } })
            val corners = mutableListOf<Pt>()
            fun add(x: Double, y: Double) { if (corners.none { abs(it.x - x) < 5 && abs(it.y - y) < 5 }) corners += Pt(x, y) }
            for (a in across) for (d in down) if (d.at >= a.from - SLOP && d.at <= a.to + SLOP && a.at >= d.from - SLOP && a.at <= d.to + SLOP) add(d.at, a.at)
            for (a in across) { add(a.from, a.at); add(a.to, a.at) }
            for (d in down) { add(d.at, d.from); add(d.at, d.to) }
            val up = 1 / min(1.0, LONGEST.toDouble() / max(width, height))
            fun List<Run>.back() = map { Run(it.at * up, it.from * up, it.to * up) }
            return Snaps(true, width.toDouble(), height.toDouble(), across.back(), down.back(), corners.map { Pt(it.x * up, it.y * up) })
        }

        /** Dark stretches of a row or column; small breaks don't end one. */
        private inline fun runs(length: Int, dark: (Int) -> Boolean): List<Pair<Int, Int>> {
            val found = mutableListOf<Pair<Int, Int>>()
            var start = -1
            var gap = 0
            for (i in 0 until length) {
                if (dark(i)) { if (start == -1) start = i; gap = 0 } else if (start != -1 && ++gap > GAP) {
                    if (i - gap - start >= SHORTEST) found += start to i - gap
                    start = -1
                    gap = 0
                }
            }
            if (start != -1 && length - start >= SHORTEST) found += start to length - 1
            return found
        }

        /** The many rows of one thick line, or the two sides of a wall, are one line. */
        private fun cluster(runs: List<Run>): List<Run> {
            class Line(var at: Double, var from: Double, var to: Double) { val all = mutableListOf(at) }
            val lines = mutableListOf<Line>()
            for (r in runs) {
                val line = lines.find { abs(it.at - r.at) <= SAME && r.from <= it.to + SAME && r.to >= it.from - SAME }
                if (line == null) { lines += Line(r.at, r.from, r.to); continue }
                line.from = min(line.from, r.from)
                line.to = max(line.to, r.to)
                line.all += r.at
                line.at = line.all[line.all.size / 2]
            }
            return lines.map { Run(it.at, it.from, it.to) }
        }

        /** The corner, or else the line, nearest [p] on any picture that has this on. */
        fun nearest(pictures: List<RefImage>, p: At, reach: Double): Pt? {
            val on = pictures.mapNotNull { r -> r.snaps?.takeIf { it.on }?.let { r to it } }
            on.flatMap { (r, s) -> s.corners.map { Pt(r.x + it.x * r.width / s.width, r.y + it.y * r.height / s.height) } }.minByOrNull { distance(it, p) }?.takeIf { distance(it, p) < reach }?.let { return it }
            var near = reach
            var best: Pt? = null
            for ((r, s) in on) {
                val sx = r.width / s.width
                val sy = r.height / s.height
                for (l in s.across) {
                    val y = r.y + l.at * sy
                    val x1 = r.x + l.from * sx
                    val x2 = r.x + l.to * sx
                    if (p.x >= x1 - reach && p.x <= x2 + reach && abs(p.y - y) < near) { near = abs(p.y - y); best = Pt(max(x1, min(x2, p.x)), y) }
                }
                for (l in s.down) {
                    val x = r.x + l.at * sx
                    val y1 = r.y + l.from * sy
                    val y2 = r.y + l.to * sy
                    if (p.y >= y1 - reach && p.y <= y2 + reach && abs(p.x - x) < near) { near = abs(p.x - x); best = Pt(x, max(y1, min(y2, p.y))) }
                }
            }
            return best
        }
    }
}
