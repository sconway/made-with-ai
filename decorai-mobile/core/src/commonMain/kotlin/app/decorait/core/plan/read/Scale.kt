package app.decorait.core.plan.read

import app.decorait.core.plan.Pt
import app.decorait.core.plan.jsRound
import kotlin.math.abs
import kotlin.math.asin
import kotlin.math.hypot
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min

internal enum class Sure { HIGH, MEDIUM, LOW, NONE }

/** How big a drawing is, and how that was found. [measuring] are the lines that measurements are written on. */
internal class PlanScale(val feetPerUnit: Double, val source: String, val sure: Sure, val measuring: Set<Int>? = null)

/** From the file's units, the measurements written on it, a scale note, its doors, or a guess. */
internal fun Drawing.scale(): PlanScale {
    val known = arcs.filter { roleOf(it.layer) == Role.DOOR || it.block.orEmpty() has DOOR_BLOCK }.swings()
    val all = arcs.filter { roleOf(it.layer) != Role.IGNORE }.swings()
    val largest = all.maxOrNull() ?: 0.0
    // Tiny ones are rounded corners, not doors.
    val quarters = all.filter { it >= 0.3 * largest }
    val knownDoor = if (known.isEmpty()) null else known.median()
    val door = knownDoor ?: if (quarters.isEmpty()) null else quarters.median()
    fun fits(k: Double) = knownDoor == null || knownDoor * k > 1.4 && knownDoor * k < 5

    if (feetPerUnit != null) {
        if (fits(feetPerUnit)) return PlanScale(feetPerUnit, "file units", Sure.HIGH)
        // Files often say the wrong unit.
        for ((name, k) in listOf("inches" to 1.0 / 12, "millimeters" to 1 / 304.8, "feet" to 1.0, "meters" to 3.28084, "centimeters" to 1 / 30.48)) {
            if (fits(k)) return PlanScale(k, "door sizes (file said otherwise; using $name)", Sure.MEDIUM)
        }
    }
    fun doorsAgree(k: Double) = quarters.size < 2 || (quarters.median() * k).let { it > 1.2 && it < 5 }

    val measured = texts.mapNotNull { t -> feetIn(t.text)?.takeIf { it in 1.0..400.0 }?.let { Measured(t, it) } }
    if (measured.size >= 2 && strokes.isNotEmpty()) {
        val lines = measuringLines(measured)
        val mode = lines.map { it.ratio }.mode()
        if (mode != null && (if (mode.votes >= 3) mode.share >= 0.15 else mode.votes >= 2 && mode.share >= 0.5) && doorsAgree(mode.value)) {
            return PlanScale(mode.value, "dimension labels", if (mode.votes >= 4) Sure.HIGH else Sure.MEDIUM, lines.filter { abs(it.ratio / mode.value - 1) < 0.03 }.flatMap { it.strokes }.toSet())
        }
        // Older drawings: any line near a measurement.
        class Near(val stroke: Int, val text: Measured, val far: Double, val ratio: Double)
        val near = mutableListOf<Near>()
        for (t in measured) {
            val h = max(t.text.height, 1e-6)
            val p = Pt(t.text.x, t.text.y)
            strokes.forEachIndexed { i, s ->
                if (s.filled || s.length < h * 2) return@forEachIndexed
                val a = Pt(s.x1, s.y1)
                val ab = Pt(s.x2, s.y2) - a
                val at = (((p - a) dot ab) / (ab dot ab)).coerceIn(0.0, 1.0)
                val far = (p - (a + ab * at)).length
                if (far <= h * 4 && at in 0.2..0.8) near += Near(i, t, far, t.feet / s.length)
            }
        }
        val common = near.map { it.ratio }.mode()
        if (common != null && common.votes >= 3 && common.share >= 0.15 && doorsAgree(common.value)) {
            val nearest = near.filter { abs(it.ratio / common.value - 1) < 0.03 }.groupBy { it.text }.values.map { list -> list.minBy { it.far }.stroke }.toSet()
            return PlanScale(common.value, "dimension labels", if (common.votes >= 6) Sure.HIGH else Sure.MEDIUM, nearest)
        }
    }
    if (pdf) for (t in texts) {
        val s = t.text.plainQuotes()
        INCHES_TO_FOOT.find(s)?.let { m -> return PlanScale((1.0 / 72) / (m.groupValues[1].toDouble() / m.groupValues[2].toDouble()), "scale note ${m.value}", Sure.MEDIUM) }
        ONE_TO.find(s)?.let { m -> val n = m.groupValues[1].toInt(); return PlanScale(n / 864.0, "scale note 1:$n", Sure.MEDIUM) }
    }
    if (door != null) return PlanScale(2.75 / door, if (knownDoor != null) "door sizes" else "arc sizes (assumed doors)", Sure.LOW)
    val box = Around().also { b -> for (s in strokes) { b.add(s.x1, s.y1); b.add(s.x2, s.y2) } }.box()
    return PlanScale(if (box != null && box.longest > 0) 40 / box.longest else 1.0, "guessed from drawing size", Sure.NONE)
}

private val INCHES_TO_FOOT = Regex("(\\d+)\\s*/\\s*(\\d+)\\s*\"\\s*=\\s*1\\s*'")
private val ONE_TO = Regex("(?:^|\\s|scale:?\\s*)1\\s*:\\s*(\\d{2,4})\\b", RegexOption.IGNORE_CASE)

private class Measured(val text: Lettering, val feet: Double)

/** How wide the doors that these are the swings of would be: about a quarter circle each. */
private fun List<Arc>.swings() = filter { a -> a.r > 0 && sweep(hypot(a.ex - a.sx, a.ey - a.sy), a.r).let { it > 60 * DEG && it < 100 * DEG } }.map { it.r }
internal fun sweep(chord: Double, r: Double) = 2 * asin(min(1.0, chord / (2 * r)))

private class Mode(val value: Double, val votes: Int, val share: Double)

/** The value most of them are near. */
private fun List<Double>.mode(): Mode? {
    if (isEmpty()) return null
    val step = ln(1.02)
    val bins = LinkedHashMap<Int, Int>()
    for (v in this) if (v > 0 && v.isFinite()) jsRound(ln(v) / step).toInt().let { bins[it] = (bins[it] ?: 0) + 1 }
    var best: Int? = null
    var most = 0
    for (k in bins.keys) { val score = (bins[k - 1] ?: 0) + bins.getValue(k) * 2 + (bins[k + 1] ?: 0); if (score > most) { most = score; best = k } }
    val at = best ?: return null
    val near = filter { abs(ln(it) / step - at) <= 1.5 }
    return Mode(near.median(), near.size, near.size.toDouble() / size)
}

private class Measuring(val ratio: Double, val strokes: List<Int>)

/** The whole line each measurement is written on, out to its arrows, even when the words break it in two. */
private fun Drawing.measuringLines(measured: List<Measured>): List<Measuring> {
    class Line(val i: Int, val filled: Boolean, p1: Pt, p2: Pt) : Frame(p1, p2)
    val lines = strokes.mapIndexed { i, s -> Line(i, s.filled, Pt(s.x1, s.y1), Pt(s.x2, s.y2)) }.filter { it.length > 0 }
    val drawn = lines.filter { !it.filled }
    val out = mutableListOf<Measuring>()
    for (t in measured) {
        val h = max(t.text.height, 1e-6)
        val c = Pt(t.text.x, t.text.y)
        val wide = max(h, 0.65 * h * t.text.text.length)
        class Found(val far: Double, val on: Line, val from: Double, val to: Double, val used: List<Line>)
        var best: Found? = null
        for (f in drawn) {
            if (f.length < h * 0.5) continue
            val far = abs((f.n dot c) - f.off)
            if (far > h * 1.5) continue
            val at = f.u dot c
            if (at < f.a - wide || at > f.b + wide) continue
            fun from(g: Line) = min(f.u dot g.p1, f.u dot g.p2)
            fun to(g: Line) = max(f.u dot g.p1, f.u dot g.p2)
            val along = drawn.filter { g -> between(g.theta, f.theta) < DEG && abs((f.n dot g.p1) - f.off) < 0.15 * h && abs((f.n dot g.p2) - f.off) < 0.15 * h }
            val under = along.filter { from(it) <= at && at <= to(it) }
            val used = if (under.isNotEmpty()) listOf(under.reduce { x, y -> if (to(x) - from(x) <= to(y) - from(y)) x else y }) else {
                val left = along.filter { to(it) <= at }.maxByOrNull { to(it) }
                val right = along.filter { from(it) >= at }.minByOrNull { from(it) }
                if (left == null || right == null || from(right) - to(left) > wide + 2 * h) continue
                listOf(left, right)
            }
            val a = from(used.first())
            val b = to(used.last())
            if (at < a + 0.1 * (b - a) || at > b - 0.1 * (b - a)) continue
            if (best == null || far < best.far) best = Found(far, f, a, b, used)
        }
        val found = best ?: continue
        val f = found.on
        fun extend(from: Double, way: Int): Double {
            var end = from
            for (pass in 0 until 4) {
                var next = end
                for (g in lines) {
                    if (found.used.any { it === g }) continue
                    if (abs((f.n dot g.p1) - f.off) > 0.6 * h || abs((f.n dot g.p2) - f.off) > 0.6 * h) continue
                    val angle = between(g.theta, f.theta)
                    // The next measurement's line, or a tick across this one's end.
                    if (angle < 2 * DEG && abs((f.n dot g.p1) - f.off) < 0.1 * h || !g.filled && angle > 35 * DEG) continue
                    val at = f.u * end + f.n * f.off
                    if ((g.p1 - at).length >= 0.35 * h && (g.p2 - at).length >= 0.35 * h) continue
                    for (p in listOf(g.p1, g.p2)) { val s = f.u dot p; if ((s - next) * way > 0) next = s }
                }
                if ((next - end) * way <= 1e-9 || abs(next - from) > 1.5 * h) break
                end = next
            }
            for (g in drawn) {
                if (between(g.theta, f.theta) < 60 * DEG) continue
                val s = f.u dot g.p1
                if (abs(s - end) > 0.4 * h) continue
                val o1 = (f.n dot g.p1) - f.off
                val o2 = (f.n dot g.p2) - f.off
                if (min(o1, o2) <= 0.6 * h && max(o1, o2) >= -0.6 * h) return s
            }
            return end
        }
        val a = extend(found.from, -1)
        val b = extend(found.to, 1)
        if (b - a >= h) out += Measuring(t.feet / (b - a), found.used.map { it.i })
    }
    return out
}

/** Lines as long as the measurement beside them says, at [k] feet to a unit. */
internal fun Drawing.measuringAt(k: Double): Set<Int> = texts.mapNotNull { t ->
    val feet = feetIn(t.text)?.takeIf { it != 0.0 } ?: return@mapNotNull null
    val p = Pt(t.x, t.y)
    var best: Int? = null
    var near = Double.POSITIVE_INFINITY
    strokes.forEachIndexed { i, s ->
        if (abs(s.length * k / feet - 1) > 0.03) return@forEachIndexed
        val a = Pt(s.x1, s.y1)
        val ab = Pt(s.x2, s.y2) - a
        val at = ((p - a) dot ab) / (ab dot ab)
        if (at !in 0.2..0.8) return@forEachIndexed
        val d = (p - (a + ab * at)).length
        if (d <= max(t.height, 1e-6) * 4 && d < near) { near = d; best = i }
    }
    best
}.toSet()
