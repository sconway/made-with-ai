package app.decorait.core.plan.read

import app.decorait.core.plan.jsRound
import app.decorait.core.plan.turned
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import app.decorait.core.plan.Pt

/** A run of steps, in feet along [u] (across it) and [n] (up it). [strokes] are all the lines in it. */
internal class Flight(val strokes: List<Int>, val u: Pt, val n: Pt, val a0: Double, val a1: Double, val o0: Double, val o1: Double) {
    class Placed(val x: Double, val y: Double, val w: Double, val h: Double, val rotation: Double, val direction: String)

    /** "UP" or "DN" is written where you start from. */
    fun item(texts: List<Lettering>, k: Double): Placed {
        var near = Double.POSITIVE_INFINITY
        var climbs = true
        var direction = "up"
        for (t in texts) {
            val s = t.text.trim().uppercase()
            if (s !in UP && s !in DOWN) continue
            val p = Pt(t.x * k, t.y * k)
            val a = u dot p
            val o = n dot p
            if (a < a0 - 2 || a > a1 + 2 || o < o0 - 3 || o > o1 + 3) continue
            val d = min(abs(o - o0), abs(o - o1))
            if (d < near) { near = d; climbs = abs(o - o0) < abs(o - o1); direction = if (s in UP) "up" else "down" }
        }
        val angle = jsRound(atan2(n.y, n.x) / DEG * 10) / 10 + if (climbs) 0 else 180
        val c = u * ((a0 + a1) / 2) + n * ((o0 + o1) / 2)
        return Placed(c.x, c.y, max(o1 - o0, 1.0), max(a1 - a0, 1.0), jsRound(turned(angle)), direction)
    }

    private companion object {
        val UP = setOf("UP", "UPSTAIRS", "올라감", "上")
        val DOWN = setOf("DN", "DOWN", "DOWNSTAIRS", "내려감", "下")
    }
}

/** Five or more lines side by side, evenly a step apart. Among [only] these lines, or all. */
internal fun Drawing.stairs(k: Double, only: List<Int>? = null): List<Flight> {
    class Line(val i: Int, p1: Pt, p2: Pt) : Frame(p1, p2)
    class Tread(val of: Line) { var from = of.a; var to = of.b; var length = of.length; val off = of.off }
    val lines = (only ?: strokes.indices.toList()).mapNotNull { i ->
        val s = strokes[i]
        if (s.filled || s.bent) null else Line(i, Pt(s.x1 * k, s.y1 * k), Pt(s.x2 * k, s.y2 * k)).takeIf { it.length >= 0.05 }
    }
    val out = mutableListOf<Flight>()
    val used = HashSet<Tread>()
    for (list in lines.filter { it.length in NARROWEST / 2..WIDEST }.groupBy { jsRound(it.theta / (2 * DEG)).toInt() % 90 }.values) {
        // A step drawn in two around an arrow is one.
        val treads = mutableListOf<Tread>()
        for (s in list.sortedWith(compareBy({ it.off }, { it.a }))) {
            val same = treads.firstOrNull { o -> abs(o.off - s.off) < 0.04 && between(o.of.theta, s.theta) < 2 * DEG && s.a <= o.to + 0.3 && s.b >= o.from - 0.3 }
            if (same == null) treads += Tread(s) else { same.from = min(same.from, s.a); same.to = max(same.to, s.b); same.length = same.to - same.from }
        }
        treads.sortBy { it.off }
        for (start in treads.indices) {
            val first = treads[start]
            if (first in used || first.length < NARROWEST || first.length > WIDEST) continue
            val chain = mutableListOf(first)
            var gap: Double? = null
            for (j in start + 1 until treads.size) {
                val c = treads[j]
                val d = c.off - chain.last().off
                if (d < 0.02) continue
                if (d > DEEPEST * 1.05) break
                if (c in used || between(c.of.theta, first.of.theta) > 2 * DEG || d < SHALLOWEST * 0.95) continue
                if (gap != null && abs(d - gap) > 0.15 * gap) continue
                if (min(c.to, first.to) - max(c.from, first.from) < 0.8 * min(c.length, first.length)) continue
                if (c.length / first.length !in 0.75..1.33) continue
                chain += c
                gap = if (gap == null) d else (gap * (chain.size - 2) + d) / (chain.size - 1)
            }
            if (chain.size < 5) continue
            val gaps = chain.zipWithNext { a, b -> b.off - a.off }
            val usual = gaps.median()
            if (gaps.any { abs(it - usual) > 0.18 * usual }) continue
            used += chain

            val u = first.of.u
            val n = first.of.n
            val a0 = chain.minOf { it.from }
            val a1 = chain.maxOf { it.to }
            val o0 = chain.first().off
            val o1 = chain.last().off
            fun inside(p: Pt) = (u dot p) in a0 - 0.3..a1 + 0.3 && (n dot p) in o0 - 0.3..o1 + 0.3
            val members = lines.filter { inside(it.p1) && inside(it.p2) }
            // Tiles have even lines the other way too.
            val across = members.filter { between(it.theta, first.of.theta) > 80 * DEG && it.length > 0.5 * (o1 - o0) }.map { u dot it.p1 }.sorted().zipWithNext { a, b -> b - a }.filter { it > 0.05 }
            if (across.size >= 3) { val m = across.median(); if (m < 2.5 && across.all { abs(it - m) < 0.15 * m }) continue }
            out += Flight(members.map { it.i }, u, n, a0, a1, o0, o1)
        }
    }
    return out
}

private const val SHALLOWEST = 7.0 / 12
private const val DEEPEST = 16.0 / 12
private const val NARROWEST = 1.5
private const val WIDEST = 8.0

// ── What fills walls ────────────────────────────────────────────────────────

/** Marks rows of short slanted lines, close together: they fill walls in, and aren't walls. */
internal fun Drawing.markHatching(k: Double) {
    if (k <= 0 || strokes.size < MANY) return
    class Line(val s: Stroke) { val theta = atan2(s.y2 - s.y1, s.x2 - s.x1).let { if (it < 0) it + PI else it }.let { if (it >= PI) it - PI else it }; val feet = s.length * k }
    val lines = strokes.map(::Line)
    // The way most long lines go.
    val ways = DoubleArray(90)
    for (l in lines) if (l.feet >= 2) ways[jsRound(l.theta * 180 / PI).toInt() % 90] += l.feet
    var axis = 0
    for (d in 1 until 90) if (ways[d] > ways[axis]) axis = d
    fun slant(theta: Double): Double { val d = abs((theta * 180 / PI - axis) % 90); return min(d, 90 - d) }
    val styles = lines.filter { !it.s.filled && it.feet <= 3 && it.feet >= 0.01 && slant(it.theta) >= 15 }.groupBy { Triple(it.s.layer.orEmpty(), it.s.color.orEmpty(), jsRound(it.s.width * 100)) }
    for (style in styles.values) {
        if (style.size < MANY) continue
        val list = style.sortedBy { it.theta }
        var start = 0
        for (j in 1..list.size) {
            if (j < list.size && list[j].theta - list[j - 1].theta <= DEG) continue
            if (j - start >= MANY) {
                val family = list.subList(start, j)
                val theta = family.sumOf { it.theta } / family.size
                val u = Pt(cos(theta), sin(theta))
                class Row(val s: Stroke) {
                    val off = (-u.y * s.x1 + u.x * s.y1) * k
                    private val p = (u.x * s.x1 + u.y * s.y1) * k
                    private val q = (u.x * s.x2 + u.y * s.y2) * k
                    val a = min(p, q)
                    val b = max(p, q)
                    var beside = 0
                }
                val rows = family.map { Row(it.s) }.sortedBy { it.off }
                for (x in rows.indices) for (y in x + 1 until rows.size) {
                    val p = rows[x]
                    val q = rows[y]
                    val d = q.off - p.off
                    if (d > 0.6) break
                    if (d < 0.002 || min(p.b, q.b) - max(p.a, q.a) < -0.05) continue
                    p.beside++; q.beside++
                }
                rows.filter { it.beside >= 3 }.let { hits -> if (hits.size >= MANY) hits.forEach { it.s.hatch = true } }
            }
            start = j
        }
    }
}

private const val MANY = 40
