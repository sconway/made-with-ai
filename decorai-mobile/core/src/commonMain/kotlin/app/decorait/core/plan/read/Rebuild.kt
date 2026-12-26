package app.decorait.core.plan.read

import app.decorait.core.plan.At
import app.decorait.core.plan.Corner
import app.decorait.core.plan.Item
import app.decorait.core.plan.Label
import app.decorait.core.plan.Opening
import app.decorait.core.plan.Plan
import app.decorait.core.plan.Pt
import app.decorait.core.plan.SCALE
import app.decorait.core.plan.Wall
import app.decorait.core.plan.jsRound
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sign

/** What was made of a drawing, ready to go on a plan. */
internal class Layout(val corners: List<Corner>, val walls: List<Wall>, val labels: List<Label>, val furniture: MutableList<Item>, val report: Report)

internal class Report(
    val scale: PlanScale, val warnings: List<String>, val doors: Int = 0, val windows: Int = 0, var furniture: Int = 0, val stairs: Int = 0,
    /** In feet, rounded. */ val width: Double = 0.0, val height: Double = 0.0,
    /** Where the drawing's own zero is on the plan, in feet. */ val shift: Pt? = null, /** Of the walls, in the drawing's feet. */ val box: Bounds? = null,
    /** The lines that are sides of walls. */ val wallStrokes: List<Int> = emptyList(), /** Words that could be names of rooms. */ val names: List<Int> = emptyList(),
)

/** What each part of the drawing was said to be. */
internal class Said(val strokes: List<Role>, val arcs: List<Role>, /** They said so themselves. */ val sure: List<Boolean>)
internal class RoomName(val text: Int, val name: String)

private const val THINNEST = 0.2
private const val THICKEST = 1.6

/** Turns a drawing's lines into walls, doors, windows, rooms' names and furniture. Everything here is in feet until the end. */
internal class Rebuild(
    private val drawing: Drawing,
    private val said: Said? = null,
    private val stairs: Set<Int> = emptySet(),
    /** Doors and windows were pointed out, so they needn't be guessed from gaps. */
    private val pointedOut: Boolean = false,
    private val names: List<RoomName>? = null,
    /** The catalog's piece for a block; "" to go by its name, null to leave it as it's drawn. */
    private val piece: (String) -> String? = { "" },
    scale: PlanScale? = null,
) {
    private class Seg(val i: Int, p1: Pt, p2: Pt, var role: Role, val bent: Boolean, val width: Double, val filled: Boolean, val hatch: Boolean, val block: Double?) : Frame(p1, p2) {
        var free = listOf(a to b)
        /** How much of it is a side of a wall. */
        var used = 0.0
    }
    private class Swing(val c: Pt, val r: Double, val s: Pt, val e: Pt, val m: Pt, val role: Role, val sure: Boolean) {
        val quarter get() = sweep((e - s).length, r).let { it > 60 * DEG && it < 100 * DEG }
        val doorSize get() = r in 1.2..5.0
        /** Walls are never quarter circles. Only their own word that it's furniture or stairs counts against a door. */
        val maybeDoor get() = when (role) { Role.DOOR, Role.WALL, Role.NONE, Role.OTHER -> true; Role.STAIRS, Role.FURNITURE -> !sure && r >= 1.8; else -> false }
    }
    private class Hole(val type: String, val c: Pt, val w: Double, val hinge: Pt? = null, val swing: Pt? = null)
    private class Piece(p1: Pt, p2: Pt, val t: Double, val sides: List<Pair<Seg, Double>> = emptyList(), val holes: List<Hole> = emptyList()) : Frame(p1, p2) { val mid = (p1 + p2) * 0.5 }
    private class Run(var p1: Pt, var p2: Pt, val t: Double, val holes: MutableList<Hole>) {
        var frame = Frame(p1, p2)
        var way = Pt(1.0, 0.0)
        val splits = mutableListOf<Pt>()
        fun settle() { frame = Frame(p1, p2); way = (p2 - p1) * (1 / (frame.length.takeIf { it != 0.0 } ?: 1.0)) }
    }
    private class Spot(override val x: Double, override val y: Double) : At
    private class Edge(val a: Spot, val b: Spot, val t: Double, val run: Run) { val length get() = (b - a).length }

    private val warnings = mutableListOf<String>()
    private val scale = scale ?: drawing.scale()
    private val k = this.scale.feetPerUnit

    fun layout(): Layout {
        if (scale.sure == Sure.NONE) warnings += "Could not find the drawing scale; sizes are a guess."
        else if (scale.sure == Sure.LOW) warnings += "Scale was estimated from door sizes; check a known dimension."
        val measuring = scale.measuring ?: if (said == null) drawing.measuringAt(k) else emptySet()
        val segs = drawing.strokes.mapIndexed { i, s ->
            val role = if (i in stairs) Role.STAIRS else said?.strokes?.get(i) ?: if (i in measuring) Role.IGNORE else roleOf(s.layer)
            Seg(i, Pt(s.x1 * k, s.y1 * k), Pt(s.x2 * k, s.y2 * k), role, s.bent, s.width * k, s.filled, s.hatch, s.blockSize?.let { it * k })
        }.filter { it.length > 0.03 }
        val swings = drawing.arcs.mapIndexedNotNull { i, a ->
            val role = said?.arcs?.get(i) ?: roleOf(a.layer)
            if (role == Role.IGNORE || a.circle) null else Swing(Pt(a.cx * k, a.cy * k), a.r * k, Pt(a.sx * k, a.sy * k), Pt(a.ex * k, a.ey * k), Pt(a.mx * k, a.my * k), role, said?.sure?.get(i) == true)
        }
        openDoors(segs, swings)

        // ── Lines that may be sides of walls ──
        val byLayer = segs.sumOf { if (it.role == Role.WALL && !it.hatch) it.length else 0.0 } >= 20
        fun small(s: Seg) = s.block != null && s.block < 10 && s.role != Role.WALL
        fun plain(s: Seg) = s.role == Role.NONE || s.role == Role.OTHER || s.role == Role.WALL
        var maybe = segs.filter { s -> !s.bent && !s.hatch && if (byLayer) s.role == Role.WALL else plain(s) && !small(s) }
        // Where the lines that fill a wall end is its side, and nothing says so more clearly.
        var fills = false
        val hatch = segs.filter { it.hatch && (it.role == Role.WALL || it.role == Role.NONE) }
        if (hatch.size >= 40) {
            val edges = hatchEdges(hatch, maybe.filter { !it.filled })
            if (edges.size >= 8 && edges.sumOf { it.length } >= 40) { maybe = edges; fills = true }
        }
        // Many files fill walls in and only outline furniture.
        val filled = if (fills) emptyList() else maybe.filter { it.filled }
        if (filled.isNotEmpty()) {
            val outline = outline(filled)
            if (outline.size >= 8 && outline.sumOf { it.length } >= 40 && (!byLayer || pointedOut && drawing.pdf)) { maybe = outline; fills = true }
            else if (byLayer) maybe = maybe.filter { !it.filled } + outline
        }
        val pieces = mutableListOf<Piece>()
        val solid = maybe.filter { it.width >= THINNEST && it.width <= THICKEST * 1.5 && !it.filled && it.length >= 0.5 }.toSet()
        for (s in solid) { pieces += Piece(s.p1, s.p2, s.width); s.used = s.length }
        maybe = maybe.filter { it !in solid && it.length >= 0.25 }
        val (paired, peaks) = pair(maybe, null)
        pieces += paired
        if (fills && peaks.isNotEmpty()) outlinedRuns(segs.filter { !it.filled && !it.hatch && it.length >= 0.25 && !small(it) && if (pointedOut) it.role == Role.WALL else plain(it) }, pieces, peaks)
        if (pieces.isEmpty()) return Layout(emptyList(), emptyList(), emptyList(), mutableListOf(), Report(scale, warnings + "No walls found. The file may be a scanned image or use an unusual drawing style."))

        // ── A thin one inside a thicker one is glass ──
        pieces.sortByDescending { it.length }
        class Glass(val host: Piece, val a: Double, val b: Double)
        val glass = mutableListOf<Glass>()
        val kept = mutableListOf<Piece>()
        for (p in pieces) {
            val host = kept.firstOrNull { big ->
                if (between(big.theta, p.theta) > 2 * DEG || big.t <= p.t * 1.05 || abs((big.n dot p.mid) - big.off) > big.t / 2 + 0.02) return@firstOrNull false
                val (a, b) = p.along(big)
                min(b, big.b) - max(a, big.a) >= 0.8 * (b - a)
            }
            if (host == null) kept += p else p.along(host).let { (a, b) -> glass += Glass(host, a, b) }
        }
        stack(kept)
        if (byLayer && pointedOut) partitions(maybe, kept)

        val doors = doorways(kept, swings)
        kept += doors.values
        val seen = segs.filter { !it.hatch && it.role != Role.IGNORE && it.role != Role.STAIRS && it.role != Role.LEAF }
        fun mayBeGlass(s: Seg) = s.role == Role.WALL || s.role == Role.WINDOW || s.role == Role.OTHER || s.role == Role.NONE
        val runs = join(kept, swings.filter { it !in doors }, seen, seen.filter(::mayBeGlass), max(0.75, 1.5 * max(peaks.maxOrNull() ?: 0.5, 0.5)))
        if (pointedOut) openings(runs, segs, swings, doors.keys)

        // ── Windows within a wall that goes on past them ──
        for (w in runs) {
            val f = Frame(w.p1, w.p2)
            val spans = mutableListOf<Pair<Double, Double>>()
            for (g in glass) {
                if (between(g.host.theta, f.theta) > 2 * DEG || abs((f.n dot g.host.mid) - f.off) > w.t) continue
                val a = f.u dot (g.host.u * g.a + g.host.n * g.host.off)
                val b = f.u dot (g.host.u * g.b + g.host.n * g.host.off)
                spans += min(a, b) to max(a, b)
            }
            // Well inside it: fixtures against a wall hug its side.
            val inner = w.t / 2 - max(0.03, 0.15 * w.t)
            for (s in seen) {
                if (s.used > 0.5 * s.length || s.length < 1 || pointedOut && !mayBeGlass(s) || between(s.theta, f.theta) > 2 * DEG) continue
                if (abs((f.n dot s.p1) - f.off) >= inner || abs((f.n dot s.p2) - f.off) >= inner) continue
                val (a, b) = s.along(f)
                if (a >= f.a - 0.1 && b <= f.b + 0.1) spans += a to b
            }
            for ((a, b) in merged(spans)) {
                if (b - a < 1 || w.holes.any { abs((f.u dot it.c) - (a + b) / 2) < (it.w + (b - a)) / 2 }) continue
                w.holes += Hole("window", f.u * ((a + b) / 2) + f.n * f.off, b - a)
            }
        }
        val edges = stubless(mainOnly(connect(runs)))
        return finish(runs, edges, segs)
    }

    private fun Frame.along(f: Frame): Pair<Double, Double> { val a = f.u dot p1; val b = f.u dot p2; return min(a, b) to max(a, b) }
    private fun merged(spans: List<Pair<Double, Double>>): List<Pair<Double, Double>> {
        val out = mutableListOf<Pair<Double, Double>>()
        for (s in spans.filter { it.second > it.first }.sortedBy { it.first }) {
            val last = out.lastOrNull()
            if (last != null && s.first <= last.second + 0.1) out[out.size - 1] = last.first to max(last.second, s.second) else out += s
        }
        return out
    }
    private fun List<Pair<Double, Double>>.within(s: Double, e: Double) = map { (a, b) -> max(a, s) to min(b, e) }.filter { it.second > it.first }
    private fun List<Pair<Double, Double>>.without(s: Double, e: Double) = flatMap { (a, b) ->
        if (e <= a || s >= b) listOf(a to b) else listOfNotNull(if (s > a) a to s else null, if (e < b) e to b else null)
    }
    private val List<Pair<Double, Double>>.total get() = sumOf { it.second - it.first }

    /** The line of a door left open, or shut: neither glass nor wall. */
    private fun openDoors(segs: List<Seg>, swings: List<Swing>) {
        for (a in swings) {
            if (!a.doorSize || !a.maybeDoor || sweep((a.e - a.s).length, a.r).let { it < 60 * DEG || it > 100 * DEG }) continue
            for (end in listOf(a.s, a.e)) {
                val f = Frame(a.c, end)
                for (s in segs) {
                    if (s.filled || s.length > a.r + 0.3 || s.role != Role.WALL && s.role != Role.NONE && s.role != Role.OTHER) continue
                    if (listOf(s.p1, s.p2).all { abs((f.n dot it) - f.off) <= 0.25 && (f.u dot it) in f.a - 0.25..f.b + 0.25 }) s.role = Role.LEAF
                }
            }
        }
    }

    /** Edges that only one filled shape has: fills made of triangles share the ones inside. */
    private fun outline(filled: List<Seg>): List<Seg> {
        fun key(p: Pt) = "${jsRound(p.x * 100).toLong()},${jsRound(p.y * 100).toLong()}"
        fun key(s: Seg): String { val a = key(s.p1); val b = key(s.p2); return if (a < b) "$a|$b" else "$b|$a" }
        val times = filled.groupingBy(::key).eachCount()
        return filled.filter { times[key(it)] == 1 }
    }

    private fun hatchEdges(hatch: List<Seg>, lines: List<Seg>): List<Seg> {
        val grid = HashMap<Long, MutableList<Seg>>()
        for (s in lines) {
            if (s.length < 0.2) continue
            val xs = floor(min(s.p1.x, s.p2.x)).toInt()..floor(max(s.p1.x, s.p2.x)).toInt()
            val ys = floor(min(s.p1.y, s.p2.y)).toInt()..floor(max(s.p1.y, s.p2.y)).toInt()
            if ((xs.last - xs.first + 1L) * (ys.last - ys.first + 1L) > 4000) continue
            for (x in xs) for (y in ys) grid.getOrPut(cell(x, y)) { mutableListOf() } += s
        }
        val hits = LinkedHashMap<Seg, Int>()
        for (h in hatch) for (p in listOf(h.p1, h.p2)) for (s in grid[cell(floor(p.x).toInt(), floor(p.y).toInt())].orEmpty()) {
            // Not at its ends: what fills a corner touches the next line's too.
            val t = ((p - s.p1) dot s.u) * sign((s.p2 - s.p1) dot s.u)
            if (t >= 0.06 && t <= s.length - 0.06 && toSegment(p, s.p1, s.p2) <= 0.04) hits[s] = (hits[s] ?: 0) + 1
        }
        return hits.filter { it.value >= 3 }.keys.toList()
    }

    /** Lines side by side, as far apart as walls are thick, and those thicknesses. */
    private fun pair(lines: List<Seg>, known: List<Double>?): Pair<List<Piece>, List<Double>> {
        class Two(val s: Seg, val t: Seg, val d: Double, val side: Double, val from: Double, val to: Double)
        fun key(s: Seg) = jsRound(s.theta / DEG).toInt() % 180
        val buckets = lines.groupBy(::key)
        val pairs = mutableListOf<Two>()
        for (s in lines) for (by in -1..1) for (t in buckets[(key(s) + by + 180) % 180].orEmpty()) {
            if (t.i <= s.i || between(s.theta, t.theta) > 0.75 * DEG) continue
            val ta = s.u dot t.p1
            val tb = s.u dot t.p2
            val from = max(s.a, min(ta, tb))
            val to = min(s.b, max(ta, tb))
            if (to - from < 0.4) continue
            val o1 = (s.n dot t.p1) - s.off
            val o2 = (s.n dot t.p2) - s.off
            fun at(x: Double) = o1 + (o2 - o1) * ((x - ta) / ((tb - ta).takeIf { it != 0.0 } ?: 1e-9))
            val d = abs((at(from) + at(to)) / 2)
            if (d < THINNEST || d > THICKEST || abs(at(from) - at(to)) > max(0.03, 0.15 * d) || to - from < min(1.0, d)) continue
            pairs += Two(s, t, d, sign((at(from) + at(to)) / 2), from, to)
        }
        val peaks = known ?: usualThicknesses(pairs.map { it.d to it.to - it.from })
        val out = mutableListOf<Piece>()
        for (p in pairs.filter { p -> peaks.any { abs(p.d - it) <= max(0.04, 0.1 * it) } }.sortedByDescending { it.to - it.from }) {
            val s = p.s
            val t = p.t
            val free = t.free.map { (a, b) -> val x = s.u dot (t.u * a + t.n * t.off); val y = s.u dot (t.u * b + t.n * t.off); min(x, y) to max(x, y) }
            for ((a, b) in s.free.within(p.from, p.to).flatMap { (a, b) -> free.within(a, b) }) {
                if (b - a < max(0.4, 0.8 * p.d)) continue
                val middle = s.n * (s.off + p.side * p.d / 2)
                out += Piece(s.u * a + middle, s.u * b + middle, p.d, listOf(s to b - a, t to b - a))
                s.free = s.free.without(a, b)
                s.used += b - a
                val x = t.u dot (s.u * a + s.n * s.off)
                val y = t.u dot (s.u * b + s.n * s.off)
                t.free = t.free.without(min(x, y), max(x, y))
                t.used += b - a
            }
        }
        return out to peaks
    }

    private fun usualThicknesses(pairs: List<Pair<Double, Double>>): List<Double> {
        val bin = 0.02
        val h = DoubleArray(ceil((THICKEST - THINNEST) / bin).toInt() + 1)
        for ((d, long) in pairs) h[jsRound((d - THINNEST) / bin).toInt()] += long
        val smooth = DoubleArray(h.size) { (h.getOrNull(it - 1) ?: 0.0) + 2 * h[it] + (h.getOrNull(it + 1) ?: 0.0) }
        val most = smooth.max()
        if (most <= 0) return emptyList()
        return h.indices.filter { smooth[it] >= 0.12 * most && smooth[it] >= (smooth.getOrNull(it - 1) ?: 0.0) && smooth[it] > (smooth.getOrNull(it + 1) ?: 0.0) }.map { THINNEST + it * bin }
    }

    /** Among walls filled in, some are only outlined: as thick as the others, and from one of them to another. */
    private fun outlinedRuns(lines: List<Seg>, pieces: MutableList<Piece>, peaks: List<Double>) {
        val base = pieces.toList()
        for (p in pair(lines, peaks).first) {
            val again = base.any { b ->
                if (between(b.theta, p.theta) >= 2 * DEG || abs((b.n dot p.mid) - b.off) >= b.t / 2) return@any false
                val (from, to) = p.along(b)
                min(b.b, to) - max(b.a, from) > 0.5 * p.length
            }
            fun meets(at: Pt) = base.any { b -> b.length >= 3 && between(b.theta, p.theta) > 25 * DEG && toSegment(at, b.p1, b.p2) <= b.t / 2 + p.t / 2 + 0.3 }
            if (!again && meets(p.p1) && meets(p.p2)) pieces += p else for ((s, much) in p.sides) s.used -= much
        }
    }

    /** Two strips face to face are one wall. */
    private fun stack(list: MutableList<Piece>) {
        while (true) {
            var found = false
            search@ for (i in list.indices) for (j in i + 1 until list.size) {
                val a = list[i]
                val b = list[j]
                if (between(a.theta, b.theta) > DEG) continue
                val off = a.n dot b.mid
                if (abs(abs(off - a.off) - (a.t + b.t) / 2) > 0.05) continue
                val (from, to) = b.along(a)
                val shared = min(a.b, to) - max(a.a, from)
                if (shared < 0.8 * a.length || shared < 0.8 * b.length) continue
                val near = min(a.off - a.t / 2, off - b.t / 2)
                val far = max(a.off + a.t / 2, off + b.t / 2)
                val middle = a.n * ((near + far) / 2)
                list[i] = Piece(a.u * min(a.a, from) + middle, a.u * max(a.b, to) + middle, far - near)
                list.removeAt(j)
                found = true
                break@search
            }
            if (!found) return
        }
    }

    /** A long line on its own between two walls, among lines said to be walls, is a thin one. */
    private fun partitions(lines: List<Seg>, kept: MutableList<Piece>) {
        val thin = 4.0 / 12
        for (s in lines) {
            if (s.filled || s.length < 1.5 || s.used > 0.3 * s.length) continue
            val known = kept.any { p ->
                if (between(p.theta, s.theta) < 5 * DEG && abs((p.n dot (s.p1 + s.p2) * 0.5) - p.off) <= p.t / 2 + 0.15) { val (a, b) = s.along(p); if (min(p.b, b) - max(p.a, a) > 0.5 * s.length) return@any true }
                p.t > thin * 1.2 && between(p.theta, s.theta) < 3 * DEG && abs((p.n dot s.p1) - p.off) < p.t / 2 && abs((p.n dot s.p2) - p.off) < p.t / 2
            }
            fun held(at: Pt) = kept.any { p -> abs((p.n dot at) - p.off) <= p.t / 2 + 0.3 && (p.u dot at) in p.a - 0.3..p.b + 0.3 }
            if (known || !held(s.p1) || !held(s.p2)) continue
            kept += Piece(s.p1, s.p2, thin)
            s.used = s.length
        }
    }

    /** A door's swing says just where its opening is: a wall goes through each that has walls on both sides. */
    private fun doorways(kept: List<Piece>, all: List<Swing>): Map<Swing, Piece> {
        val out = LinkedHashMap<Swing, Piece>()
        val swings = all.filter { it.doorSize && it.quarter && it.maybeDoor }
        for (a in swings) {
            if (out.keys.any { (it.c - a.c).length < 0.3 }) continue // drawn twice
            class Fit(val score: Double, val to: Pt, val host: Piece?, val t: Double)
            var best: Fit? = null
            val jamb = max(0.4, 0.2 * a.r)
            ends@ for (p in listOf(a.s, a.e)) {
                val f = Frame(a.c, p)
                val low = if ((f.u dot a.c) < (f.u dot p)) a.c else p
                val high = if (low === a.c) p else a.c
                var host: Piece? = null
                var hostFar = Double.POSITIVE_INFINITY
                var thick = Double.POSITIVE_INFINITY
                var atLow = false
                var atHigh = false
                for (w in kept) {
                    val angle = between(w.theta, f.theta)
                    if (angle < 3 * DEG) {
                        val far = abs((w.n dot a.c) - w.off)
                        if (far > w.t / 2 + 0.2) continue
                        val (from, to) = w.along(f)
                        // A wall is there already: this end is the open door.
                        if (min(to, f.b) - max(from, f.a) > 0.25 * (f.b - f.a)) continue@ends
                        val low1 = f.a - to > -0.3 && f.a - to < jamb
                        val high1 = from - f.b > -0.3 && from - f.b < jamb
                        if (low1) atLow = true
                        if (high1) atHigh = true
                        if ((low1 || high1) && far < hostFar) { hostFar = far; host = w }
                    } else if (angle > 60 * DEG) {
                        fun meets(q: Pt) = abs((w.n dot q) - w.off) <= w.t / 2 + jamb && (w.u dot q) in w.a - 0.3..w.b + 0.3
                        if (meets(low)) { atLow = true; thick = min(thick, w.t) }
                        if (meets(high)) { atHigh = true; thick = min(thick, w.t) }
                    }
                }
                // Double doors shut against each other.
                fun other(q: Pt, beyond: (Double) -> Boolean) = q !== a.c && swings.any { b -> b !== a && abs((f.n dot b.c) - f.off) < 0.3 && beyond(f.u dot b.c) && ((b.s - q).length < 0.35 || (b.e - q).length < 0.35) }
                if (!atLow) atLow = other(low) { it < f.a }
                if (!atHigh) atHigh = other(high) { it > f.b }
                if (!atLow || !atHigh || host == null && thick.isInfinite()) continue
                val score = (if (host != null) 0 else 1) + hostFar
                if (best == null || score < best.score) best = Fit(score, p, host, host?.t ?: thick)
            }
            val fit = best ?: continue
            fun on(p: Pt) = fit.host?.let { p - it.n * ((it.n dot p) - it.off) } ?: p
            val hinge = on(a.c)
            val to = on(fit.to)
            out[a] = Piece(hinge, to, fit.t, holes = listOf(Hole("door", (hinge + to) * 0.5, (to - hinge).length, hinge, a.m)))
        }
        return out
    }

    /** Pieces in a line are one wall; what's between them is a door or window, when something shows that it is. */
    private fun join(kept: List<Piece>, swings: List<Swing>, seen: List<Seg>, glassy: List<Seg>, widest: Double): List<Run> {
        class Line(val f: Piece) { val items = mutableListOf<Piece>() }
        val lines = mutableListOf<Line>()
        for (p in kept) {
            val line = lines.firstOrNull { l -> between(l.f.theta, p.theta) < 1.5 * DEG && abs((l.f.n dot p.mid) - l.f.off) <= max(0.06, 0.25 * l.f.t) && p.t / l.f.t > 0.7 && p.t / l.f.t < 1.43 } ?: Line(p).also { lines += it }
            line.items += p
        }
        val out = mutableListOf<Run>()
        for (line in lines) {
            val f = line.f
            var a = 0.0; var b = 0.0; var weight = 0.0; var covered = 0.0
            var holes = mutableListOf<Hole>()
            fun end() { if (b - a >= 0.3) out += Run(f.u * a + f.n * f.off, f.u * b + f.n * f.off, weight / max(covered, 1e-6), holes) }
            line.items.map { it to it.along(f) }.sortedBy { it.second.first }.forEachIndexed { i, (p, span) ->
                val (from, to) = span
                fun start() { a = from; b = to; weight = p.t * (to - from); covered = to - from; holes = p.holes.toMutableList() }
                if (i == 0) return@forEachIndexed start()
                if (from - b <= 0.12) {
                    holes += p.holes
                    val more = max(0.0, to - max(from, b))
                    weight += p.t * more; covered += more; b = max(b, to)
                    return@forEachIndexed
                }
                val pointed = pointedOut && pointedAt(f, b, from, seen, swings)
                val found = if (pointed) emptyList() else if (pointedOut) gap(f, b, from, emptyList(), glassy) else gap(f, b, from, swings, seen)
                if (pointed || found.isNotEmpty() || from - b <= widest) {
                    holes += found; holes += p.holes
                    weight += p.t * (to - from); covered += to - from; b = max(b, to)
                } else { end(); start() }
            }
            end()
        }
        return out
    }

    /** What's in a gap between two walls in a line; nothing, when it isn't clear. */
    private fun gap(f: Piece, from: Double, to: Double, swings: List<Swing>, segs: List<Seg>): List<Hole> {
        val w = to - from
        if (w < 1.2 || w > 24) return emptyList()
        fun at(t: Double) = f.u * t + f.n * f.off
        class Door(val hingeAt: Double, var a: Double, var b: Double, val swing: Pt)
        val near = max(0.5, 0.2 * min(w, 4.0))
        val doors = mutableListOf<Door>()
        for (s in swings) {
            if (!s.doorSize || abs((f.n dot s.c) - f.off) > f.t / 2 + 0.4) continue
            val t = f.u dot s.c
            if (t < from - near || t > to + near || doors.any { abs(it.hingeAt - t) < 0.3 }) continue
            doors += if (to - t >= t - from) Door(t, t, t + s.r, s.m) else Door(t, t - s.r, t, s.m)
        }
        doors.sortBy { it.a }
        for (d in doors) {
            if (abs(d.a - from) < near) d.a = from
            if (abs(d.b - to) < near) d.b = to
            d.a = max(d.a, from)
            d.b = min(d.b, to)
        }
        for ((x, y) in doors.zipWithNext()) if (y.a < x.b) { val m = (y.a + x.b) / 2; x.b = m; y.a = m }
        val out = doors.filter { it.b - it.a >= 1 }.map { Hole("door", at((it.a + it.b) / 2), it.b - it.a, at(it.hingeAt), it.swing) }.toMutableList()
        var free = listOf(from to to)
        for (o in out) (f.u dot o.c).let { free = free.without(it - o.w / 2, it + o.w / 2) }
        var explained = out.sumOf { it.w }
        for ((a, b) in free) {
            if (b - a < 1) { explained += b - a; continue }
            val cover = mutableListOf<Pair<Double, Double>>()
            var role: Role? = null
            for (s in segs) {
                val (x, y) = s.along(f)
                val lo = max(a, x)
                val hi = min(b, y)
                if (abs((f.n dot s.p1) - f.off) > f.t / 2 + 0.05 || abs((f.n dot s.p2) - f.off) > f.t / 2 + 0.05) continue
                if (hi - lo > -0.05 && (s.role == Role.WINDOW || s.role == Role.DOOR)) role = role ?: s.role
                if (between(s.theta, f.theta) <= 2 * DEG && hi - lo > 0.05) cover += lo to hi
            }
            val type = if (merged(cover).total >= 0.6 * (b - a) || role == Role.WINDOW) "window" else if (role == Role.DOOR && b - a <= 8) "door" else continue
            out += Hole(type, at((a + b) / 2), b - a)
            explained += b - a
        }
        return if (explained >= 0.7 * w) out else emptyList()
    }

    /** Something they said is a door or window fills the gap. */
    private fun pointedAt(f: Piece, from: Double, to: Double, segs: List<Seg>, swings: List<Swing>): Boolean {
        val w = to - from
        if (w < 0.8 || w > 30) return false
        fun near(p: Pt) = abs((f.n dot p) - f.off) <= f.t / 2 + 0.5
        val cover = mutableListOf<Pair<Double, Double>>()
        for (s in segs) if ((s.role == Role.WINDOW || s.role == Role.DOOR) && (near(s.p1) || near(s.p2))) { val (a, b) = s.along(f); if (min(to, b) > max(from, a)) cover += max(from, a) to min(to, b) }
        for (s in swings) if ((s.role == Role.DOOR || s.role == Role.WINDOW) && near(s.c)) { val t = f.u dot s.c; if (t > from - 0.6 && t < to + 0.6) cover += max(from, t - s.r) to min(to, t + s.r) }
        return merged(cover).total >= 0.5 * w
    }

    /** Doors and windows from what they said are doors and windows. */
    private fun openings(runs: List<Run>, segs: List<Seg>, swings: List<Swing>, placed: Set<Swing>) {
        class On(val w: Run) { val f = Frame(w.p1, w.p2) }
        val all = runs.map(::On)
        fun host(p: Pt, slack: Double): On? = all.filter { h -> abs((h.f.n dot p) - h.f.off) <= h.w.t / 2 + slack && (h.f.u dot p) in h.f.a - 0.5..h.f.b + 0.5 }.minByOrNull { h -> abs((h.f.n dot p) - h.f.off) }
        fun add(h: On, type: String, x: Double, y: Double, hinge: Pt? = null, swing: Pt? = null) {
            val a = max(h.f.a, min(x, y))
            val b = min(h.f.b, max(x, y))
            if (b - a < 0.8 || h.w.holes.any { abs((h.f.u dot it.c) - (a + b) / 2) < (it.w + (b - a)) / 2 - 0.05 }) return
            h.w.holes += Hole(type, h.f.u * ((a + b) / 2) + h.f.n * h.f.off, b - a, hinge, swing)
        }
        val hinges = mutableListOf<Pt>()
        for (a in swings) {
            if (a.role != Role.DOOR || !a.doorSize || hinges.any { (it - a.c).length < 0.3 }) continue
            if (a in placed) { hinges += a.c; continue }
            val h = host(a.c, 0.8) ?: continue
            hinges += a.c
            // The end by the wall is where it shuts.
            val shut = if (abs((h.f.n dot a.s) - h.f.off) < abs((h.f.n dot a.e) - h.f.off)) a.s else a.e
            add(h, "door", h.f.u dot a.c, h.f.u dot shut, a.c, a.m)
        }
        for (role in listOf(Role.WINDOW, Role.DOOR)) for (list in clusters(segs.filter { it.role == role && it.length > 0.05 }, 0.25)) {
            val points = list.flatMap { listOf(it.p1, it.p2) }
            val middle = points.reduce { a, b -> a + b } * (1.0 / points.size)
            val h = host(middle, 0.5) ?: continue
            if (role == Role.DOOR && hinges.any { abs((h.f.u dot it) - (h.f.u dot middle)) < 4 && abs((h.f.n dot it) - h.f.off) < h.w.t }) continue
            // A tub against the wall sticks out of it.
            if (points.maxOf { abs((h.f.n dot it) - h.f.off) } > h.w.t / 2 + 1) continue
            val from = points.minOf { h.f.u dot it }
            val to = points.maxOf { h.f.u dot it }
            if (to - from > 12) continue
            val glazed = list.any { between(it.theta, h.f.theta) < 3 * DEG && it.length >= 0.7 * (to - from) }
            add(h, if (role == Role.WINDOW || glazed) "window" else "door", from, to)
        }
    }

    private fun clusters(list: List<Seg>, within: Double): List<List<Seg>> {
        val joined = Joined(list.size)
        for (i in list.indices) for (j in i + 1 until list.size) {
            val a = list[i]
            val b = list[j]
            if (min(b.p1.x, b.p2.x) - max(a.p1.x, a.p2.x) > within || min(a.p1.x, a.p2.x) - max(b.p1.x, b.p2.x) > within) continue
            if (joined.find(i) != joined.find(j) && (toSegment(a.p1, b.p1, b.p2) < within || toSegment(a.p2, b.p1, b.p2) < within || toSegment(b.p1, a.p1, a.p2) < within || toSegment(b.p2, a.p1, a.p2) < within)) joined.join(i, j)
        }
        return list.indices.groupBy(joined::find).values.map { it.map(list::get) }
    }

    /** Ends that nearly meet another wall do meet it, and walls are cut where others join or cross them. */
    private fun connect(runs: List<Run>): List<Edge> {
        for (w in runs) w.settle()
        val thickest = runs.maxOfOrNull { it.t } ?: 0.0
        for (w in runs) for (end in 0..1) {
            val e = if (end == 0) w.p1 else w.p2
            val out = if (end == 0) w.way * -1.0 else w.way
            class Meet(val score: Double, val at: Pt, val x: Run, val t: Double, val length: Double)
            var best: Meet? = null
            for (x in runs) {
                if (x === w || between(x.frame.theta, w.frame.theta) < 25 * DEG) continue
                val at = crossing(w.p1, w.way, x.p1, x.way) ?: continue
                val d = (at - e) dot out
                if (d < -(x.t / 2 + 0.25) || d > x.t / 2 + min(0.6, thickest)) continue
                val length = (x.p2 - x.p1).length
                val t = (at - x.p1) dot x.way
                val slack = w.t / 2 + 0.4
                if (t < -slack || t > length + slack) continue
                val score = abs(d) + if (t < 0) -t else if (t > length) t - length else 0.0
                if (best == null || score < best.score) best = Meet(score, at, x, t, length)
            }
            val m = best ?: continue
            if (end == 0) w.p1 = m.at else w.p2 = m.at
            if (m.t > 0.25 && m.t < m.length - 0.25) m.x.splits += m.at else if (m.t <= 0.25) m.x.p1 = m.at else m.x.p2 = m.at
        }
        for (w in runs) w.settle()
        for (i in runs.indices) for (j in i + 1 until runs.size) {
            val a = runs[i]
            val b = runs[j]
            if (between(a.frame.theta, b.frame.theta) < 25 * DEG) continue
            val at = crossing(a.p1, a.way, b.p1, b.way) ?: continue
            if (((at - a.p1) dot a.way).let { it > 0.25 && it < a.frame.length - 0.25 } && ((at - b.p1) dot b.way).let { it > 0.25 && it < b.frame.length - 0.25 }) { a.splits += at; b.splits += at }
        }
        val spots = mutableListOf<Spot>()
        fun spot(p: Pt) = spots.firstOrNull { (it - p).length < 0.12 } ?: Spot(p.x, p.y).also { spots += it }
        val edges = mutableListOf<Edge>()
        for (w in runs) {
            if (w.frame.length < 0.3) continue
            (listOf(w.p1) + w.splits + w.p2).sortedBy { (it - w.p1) dot w.way }.map(::spot).zipWithNext().forEach { (a, b) ->
                if (a !== b && edges.none { it.a === a && it.b === b || it.a === b && it.b === a }) edges += Edge(a, b, w.t, w)
            }
        }
        return edges
    }

    private fun crossing(p: Pt, r: Pt, q: Pt, s: Pt): Pt? {
        val den = r.x * s.y - r.y * s.x
        if (abs(den) < 1e-9) return null
        return p + r * (((q.x - p.x) * s.y - (q.y - p.y) * s.x) / den)
    }

    /** Without fixtures, and other drawings on the same sheet. */
    private fun mainOnly(edges: List<Edge>): List<Edge> {
        if (edges.isEmpty()) return edges
        val place = HashMap<Spot, Int>()
        for (e in edges) for (s in listOf(e.a, e.b)) if (s !in place) place[s] = place.size
        val joined = Joined(place.size)
        for (e in edges) joined.join(place.getValue(e.a), place.getValue(e.b))
        class Part { var length = 0.0; val around = Around(); var skipped = false }
        val parts = LinkedHashMap<Int, Part>()
        fun of(e: Edge) = joined.find(place.getValue(e.a))
        for (e in edges) parts.getOrPut(of(e)) { Part() }.let { it.length += e.length; it.around.add(e.a); it.around.add(e.b) }
        val main = parts.values.maxBy { it.length }
        val box = main.around.box()!!
        val near = Bounds(box.minX - 30, box.minY - 30, box.maxX + 30, box.maxY + 30)
        val kept = edges.filter { e ->
            val p = parts.getValue(of(e))
            if (p === main) return@filter true
            val b = p.around.box()!!
            if (b.longest < 6 || p.length < 0.05 * main.length) return@filter false
            near.meets(b).also { if (!it) p.skipped = true }
        }
        val others = parts.values.count { it.skipped && it.length >= 0.2 * main.length }
        if (others > 0) warnings += "This file has ${others + 1} separate drawings; imported the largest one."
        return kept
    }

    private fun stubless(from: List<Edge>): List<Edge> {
        var edges = from
        while (true) {
            val times = HashMap<Spot, Int>()
            for (e in edges) for (s in listOf(e.a, e.b)) times[s] = (times[s] ?: 0) + 1
            val next = edges.filter { !((times[it.a] == 1 || times[it.b] == 1) && it.length < max(0.6, 1.2 * it.t)) }
            if (next.size == edges.size) return edges
            edges = next
        }
    }

    // ── Onto the plan ───────────────────────────────────────────────────────

    private fun finish(runs: List<Run>, edges: List<Edge>, segs: List<Seg>): Layout {
        var doors = 0
        var windows = 0
        val openings = HashMap<Edge, MutableList<Opening>>()
        val byRun = edges.groupBy { it.run }
        for (w in runs) for (o in w.holes) {
            val e = byRun[w].orEmpty().filter { e -> val d = e.b - e.a; (((o.c - e.a) dot d) / (d dot d)) in 0.0..1.0 }.minByOrNull { e -> val d = e.b - e.a; abs((o.c - e.a) dot Pt(-d.y / d.length, d.x / d.length)) } ?: continue
            val long = e.length
            val u = (e.b - e.a) * (1 / long)
            val width = min(o.w, long - 0.05)
            if (width < 0.8) continue
            val at = max(width / 2, min(long - width / 2, (o.c - e.a) dot u)) / long
            val door = o.type == "door"
            if (door) doors++ else windows++
            openings.getOrPut(e) { mutableListOf() } += Opening(
                Plan.newId(o.type), o.type, at, width * SCALE,
                swingRight = door && o.hinge != null && ((o.hinge - o.c) dot u) > 0, swingInvert = door && o.swing != null && ((o.swing - o.c) dot Pt(u.y, -u.x)) < 0,
            )
        }
        val spots = LinkedHashSet<Spot>().apply { for (e in edges) { add(e.a); add(e.b) } }
        val box = Around().apply { spots.forEach(::add) }.box() ?: return Layout(emptyList(), emptyList(), emptyList(), mutableListOf(), Report(scale, warnings + "No walls found. The file may be a scanned image or use an unusual drawing style."))
        fun inside(x: Double, y: Double, by: Double = 0.0) = x >= box.minX - by && x <= box.maxX + by && y >= box.minY - by && y <= box.maxY + by

        val texts = drawing.texts
        val maybeNames = texts.indices.filter { i -> val t = texts[i]; !(t.layer.orEmpty() has DIMENSION) && namesRoom(t.text) && inside(t.x * k, t.y * k, 0.5) }
        val labels = names?.mapNotNull { r -> texts.getOrNull(r.text)?.let { Triple(it.x * k, it.y * k, r.name.ifEmpty { it.text }) } } ?: together(maybeNames.map(texts::get))

        class Thing(val type: String, val x: Double, val y: Double, val w: Double, val h: Double, val rotation: Double, val direction: String? = null)
        val things = mutableListOf<Thing>()
        for (b in drawing.placements) {
            val type = (piece(b.name) ?: continue).ifEmpty { furnitureNamed(b.name) ?: continue }
            val w = b.w * k
            val h = b.h * k
            if (inside(b.cx * k, b.cy * k) && w in 0.3..15.0 && h in 0.3..15.0) things += Thing(type, b.cx * k, b.cy * k, w, h, b.rotation)
        }
        val steps = segs.filter { it.role == Role.STAIRS }
        if (steps.isNotEmpty()) {
            val found = drawing.stairs(k, steps.map { it.i })
            for (s in found) s.item(drawing.texts, k).let { if (inside(it.x, it.y, 2.0)) things += Thing(Plan.STAIRS, it.x, it.y, it.w, it.h, it.rotation, it.direction) }
            // Curved or sketchy ones: as big as they're drawn.
            val known = found.flatMap { it.strokes }.toSet()
            for (list in clusters(steps.filter { it.i !in known }, 0.3)) {
                val b = Around().apply { list.forEach { add(it.p1); add(it.p2) } }.box()!!
                val x = (b.minX + b.maxX) / 2
                val y = (b.minY + b.maxY) / 2
                if (min(b.width, b.height) < 2 || b.longest > 30 || !inside(x, y, 2.0)) continue
                things += Thing(Plan.STAIRS, x, y, b.longest, min(b.width, b.height), if (b.width >= b.height) 0.0 else 90.0, "up")
            }
        }

        val shift = Pt(MARGIN - box.minX, MARGIN - box.minY)
        fun x(v: Double) = jsRound((v + shift.x) * SCALE * 100) / 100
        fun y(v: Double) = jsRound((v + shift.y) * SCALE * 100) / 100
        val corners = spots.associateWith { Corner(Plan.newId("corner"), x(it.x), y(it.y)) }
        val walls = edges.map { e ->
            val a = corners.getValue(e.a)
            val b = corners.getValue(e.b)
            Wall(Plan.newId("wall"), a, b, openings[e].orEmpty(), thickness = jsRound(e.t * SCALE * 10) / 10).also { a.walls += it; b.walls += it }
        }
        val furniture = things.map { t -> Item(Plan.newId("furniture"), t.type, if (t.type == Plan.STAIRS) "Stairs" else furnitureTitle(t.type), x(t.x - t.w / 2), y(t.y - t.h / 2), t.w * SCALE, t.h * SCALE, jsRound(t.rotation), t.direction) }
        return Layout(
            corners.values.toList(), walls, labels.map { (lx, ly, text) -> Label(Plan.newId("label"), x(lx), y(ly), text) }, furniture.toMutableList(),
            Report(
                scale, warnings, doors, windows, things.count { it.type != Plan.STAIRS }, things.count { it.type == Plan.STAIRS }, jsRound(box.width * 10) / 10, jsRound(box.height * 10) / 10, shift, box,
                segs.filter { it.used > 0.3 * it.length }.map { it.i }, maybeNames,
            ),
        )
    }

    /** "MASTER" over "BEDROOM" is one name. */
    private fun together(texts: List<Lettering>): List<Triple<Double, Double, String>> {
        val sorted = texts.sortedBy { it.y * k }
        val used = BooleanArray(sorted.size)
        return sorted.indices.mapNotNull { i ->
            if (used[i]) return@mapNotNull null
            used[i] = true
            var last = sorted[i]
            var words = last.text.trim()
            var y = last.y * k
            sorted.forEachIndexed { j, u ->
                if (used[j]) return@forEachIndexed
                val h = max(max(last.height, u.height) * k, 0.3)
                if (u.y > last.y && (u.y - last.y) * k < 1.8 * h && abs(u.x - last.x) * k < 3 * h) { used[j] = true; words += " " + u.text.trim(); y = (y + u.y * k) / 2; last = u }
            }
            Triple(sorted[i].x * k, y, words.replace(Regex("\\s+"), " "))
        }
    }

    private companion object { const val MARGIN = 2.0 }
}
