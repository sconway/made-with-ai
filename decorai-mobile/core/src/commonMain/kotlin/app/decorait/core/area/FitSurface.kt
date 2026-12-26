package app.decorait.core.area

import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * A wall, floor or ceiling made to fit the photo, for painting: grown into
 * what the outline missed, its edges made straight lines and put on the
 * photo's own. The web app's src/refineMask.js, step for step: it explains
 * each one, and the core is tested to give the same mask.
 */
internal object FitSurface {
    private const val RADIUS_SHARE = 0.008
    private const val EPSILON = 4e-4
    private const val EDGE_VARIANCE = 1e-3
    private const val GROW_SHARE = 0.03
    private const val STEP_TOLERANCE = 8
    private const val COLOR_TOLERANCE = 24
    private const val STRAIGHTEN_SHARE = 0.008
    private const val VERTICAL_SLACK = 0.174
    private const val LINE_SHARE = 0.05
    private const val LINE_REACH = 0.6
    private const val LINE_TURN = 0.026
    private const val LINE_STEP = 0.02
    private const val LINE_AGREE = 0.8
    private const val LINE_FLAT = 0.3
    private const val LINE_SAME = 0.035
    private const val OPENING_SLACK = 1.35
    private const val RUN = 4

    private class Line(val a: Spot, val b: Spot, val aCorner: Boolean, val bCorner: Boolean)
    private fun distance(a: Double, b: Double) = sqrt(a * a + b * b)

    /**
     * @param alpha the outline, 128 and up inside
     * @param blocked where anything was outlined; @param furniture and @param objects: where furniture was, or any thing that isn't a wall, floor or ceiling
     */
    fun fit(rgba: ByteArray, alpha: ByteArray, blocked: BooleanArray, furniture: BooleanArray, objects: BooleanArray, w: Int, h: Int): ByteArray {
        val n = w * h
        val long = max(w, h)
        val hole = holes(alpha, w, h)
        val tol = max(1.5, long * STRAIGHTEN_SHARE)
        val reach = max(1.0, tol * LINE_REACH)
        val grown = grow(rgba, alpha, withFences(alpha, blocked, w, h, tol, reach), hole, w, h)
        val loops = loops(grown, w, h).map { fitLines(it, tol) }.filter { it.size >= 3 }
        val light = FloatArray(n) { val o = it * 4; ((0.2126 * rgba.u(o) + 0.7152 * rgba.u(o + 1) + 0.0722 * rgba.u(o + 2)) / 255).toFloat() }
        val hard = snapped(light, fill(loops, w, h), w, h, max(2, rounded(long * RADIUS_SHARE))) { (blocked[it] || hole[it]) && !grown[it] }
        // White trim on a white wall is often as bright, a shade warmer or cooler.
        val warm = FloatArray(n) { (rgba.u(it * 4) - rgba.u(it * 4 + 2)) / 255f }
        val lines = mutableListOf<Line>()
        val patches = mutableListOf<List<Spot>>()
        val exact = fill(loops.map { snapLines(it, arrayOf(light, warm), w, h, max(24.0, long * LINE_SHARE), reach, furniture, lines, patches) }, w, h)
        val zone = nearLines(lines, w, h, reach + 2)
        if (patches.isNotEmpty()) fill(patches, w, h).let { filled -> for (i in 0 until n) if (filled[i]) zone[i] = true }
        // Away from furniture every edge is a straight one; only beside it do the pixels decide.
        val nearFurniture = boxMean(FloatArray(n) { if (furniture[it]) 1f else 0f }, w, h, ceil(reach + 3).toInt())
        for (i in 0 until n) if (zone[i] || nearFurniture[i] < 1e-6f) hard[i] = exact[i]
        dropWedges(hard, w, h, tol / 2) { (objects[it] || hole[it]) && !grown[it] }
        dropSpecks(hard, w, h, rounded(2 * tol * tol))
        val soft = boxMean(FloatArray(n) { if (hard[it]) 1f else 0f }, w, h, 1)
        val out = ByteArray(n) { rounded(255.0 * soft[it]).toByte() }
        // Along the lines, each pixel as much in as the line leaves it.
        val dist = FloatArray(n) { Float.POSITIVE_INFINITY }
        for (l in lines) along(l.a, l.b, 1.0, w, h) { i, d, _ -> if (zone[i] && d < dist[i]) dist[i] = d.toFloat() }
        for (i in 0 until n) if (dist[i] < 1) out[i] = rounded(255.0 * (if (hard[i]) 0.5 + dist[i] else 0.5 - dist[i]).coerceIn(0.0, 1.0)).toByte()
        return out
    }

    /** Each pixel in the box [by] pixels around a line: how far it is from it, and where along it (0 to 1, or beyond). */
    private inline fun along(a: Spot, b: Spot, by: Double, w: Int, h: Int, use: (i: Int, distance: Double, at: Double) -> Unit) {
        val ex = b.x - a.x
        val ey = b.y - a.y
        val ll = (ex * ex + ey * ey).let { if (it == 0.0) 1.0 else it }
        for (y in max(0, floor(min(a.y, b.y) - by).toInt())..min(h - 1, ceil(max(a.y, b.y) + by).toInt())) {
            for (x in max(0, floor(min(a.x, b.x) - by).toInt())..min(w - 1, ceil(max(a.x, b.x) + by).toInt())) {
                val px = x + 0.5 - a.x
                val py = y + 0.5 - a.y
                val at = (px * ex + py * ey) / ll
                val t = at.coerceIn(0.0, 1.0)
                use(y * w + x, distance(px - t * ex, py - t * ey), at)
            }
        }
    }

    /** Outside pixels walled in by inside ones. */
    private fun holes(alpha: ByteArray, w: Int, h: Int): BooleanArray {
        val n = w * h
        val open = BooleanArray(n)
        val stack = IntStack()
        fun seed(i: Int) { if (alpha.u(i) < 128 && !open[i]) { open[i] = true; stack.push(i) } }
        for (x in 0 until w) { seed(x); seed((h - 1) * w + x) }
        for (y in 0 until h) { seed(y * w); seed(y * w + w - 1) }
        while (!stack.isEmpty) beside(stack.pop(), w, n) { seed(it) }
        return BooleanArray(n) { alpha.u(it) < 128 && !open[it] }
    }

    /** Into the parts the outline missed, while the photo stays smooth and the wall's color. */
    private fun grow(rgba: ByteArray, alpha: ByteArray, blocked: BooleanArray, hole: BooleanArray, w: Int, h: Int): BooleanArray {
        val n = w * h
        val maxDist = max(2, rounded(max(w, h) * GROW_SHARE))
        val out = BooleanArray(n)
        val dist = ShortArray(n)
        val from = IntArray(n)
        val queue = IntArray(n)
        var head = 0
        var tail = 0
        for (i in 0 until n) if (alpha.u(i) >= 128) { out[i] = true; dist[i] = 1; from[i] = i; queue[tail++] = i }
        while (head < tail) {
            val p = queue[head++]
            val d = dist[p].toInt()
            if (d > maxDist) continue
            val po = p * 4
            val so = from[p] * 4
            beside(p, w, n) next@{ q ->
                if (dist[q].toInt() != 0 || hole[q] || blocked[q]) return@next
                val qo = q * 4
                var far = 0
                for (c in 0..2) {
                    val v = rgba.u(qo + c)
                    if (abs(v - rgba.u(po + c)) > STEP_TOLERANCE) return@next
                    val off = v - rgba.u(so + c)
                    far += off * off
                }
                if (far > COLOR_TOLERANCE * COLOR_TOLERANCE) return@next
                dist[q] = (d + 1).toShort()
                from[q] = from[p]
                out[q] = true
                queue[tail++] = q
            }
        }
        return out
    }

    /** What growth may not enter: other outlines, and just past each straight stretch of this one. */
    private fun withFences(alpha: ByteArray, blocked: BooleanArray, w: Int, h: Int, tol: Double, reach: Double): BooleanArray {
        val inside = BooleanArray(w * h) { alpha.u(it) >= 128 }
        val out = blocked.copyOf()
        val near = reach + 1
        val far = reach + 3
        val fence = IntStack()
        for (loop in loops(inside, w, h).map { fitLines(it, tol) }) for (k in loop.indices) {
            val a = loop[k]
            val b = loop[(k + 1) % loop.size]
            if ((b.x - a.x) * (b.x - a.x) + (b.y - a.y) * (b.y - a.y) < 9 * tol * tol) continue
            fence.clear()
            var outlined = 0
            var band = 0
            along(a, b, far, w, h) { i, d, _ ->
                if (!inside[i] && d <= far) {
                    band++
                    if (blocked[i]) outlined++
                    if (d >= near) fence.push(i)
                }
            }
            if (outlined <= 0.5 * band) for (i in 0 until fence.size) out[fence[i]] = true
        }
        return out
    }

    /** The outlines of a mask as closed loops of pixel corners, inside on the right. */
    private fun loops(inside: BooleanArray, w: Int, h: Int): List<List<Spot>> {
        fun at(x: Int, y: Int) = x in 0 until w && y in 0 until h && inside[y * w + x]
        val w1 = w + 1
        val next = LinkedHashMap<Int, MutableList<Int>>()
        fun add(x0: Int, y0: Int, x1: Int, y1: Int) { next.getOrPut(y0 * w1 + x0) { ArrayList(1) }.add(y1 * w1 + x1) }
        for (y in 0 until h) for (x in 0 until w) if (inside[y * w + x]) {
            if (!at(x, y - 1)) add(x, y, x + 1, y)
            if (!at(x + 1, y)) add(x + 1, y, x + 1, y + 1)
            if (!at(x, y + 1)) add(x + 1, y + 1, x, y + 1)
            if (!at(x - 1, y)) add(x, y + 1, x, y)
        }
        fun spot(v: Int) = Spot((v % w1).toDouble(), (v / w1).toDouble())
        val loops = mutableListOf<List<Spot>>()
        for ((start, ends) in next) while (ends.isNotEmpty()) {
            var from = start
            var to = ends.removeAt(ends.lastIndex)
            val loop = arrayListOf(spot(from))
            while (to != start) {
                loop += spot(to)
                val options = next[to]
                if (options.isNullOrEmpty()) break
                // Where two loops touch at a corner, turn right: that keeps them apart.
                val pick = if (options.size == 1) 0 else {
                    val dx = to % w1 - from % w1
                    val dy = to / w1 - from / w1
                    options.indexOfFirst { v -> dx * (v / w1 - to / w1) - dy * (v % w1 - to % w1) > 0 }.coerceAtLeast(0)
                }
                from = to
                to = options.removeAt(pick)
            }
            if (loop.size >= 4) loops += loop
        }
        return loops
    }

    /** Closed shapes filled in; a loop inside another is a hole. */
    private fun fill(loops: List<List<Spot>>, w: Int, h: Int): BooleanArray {
        class Edge(val x0: Double, val y0: Double, val x1: Double, val y1: Double)
        val out = BooleanArray(w * h)
        val edges = loops.flatMap { l ->
            l.indices.mapNotNull { i ->
                val a = l[i]
                val b = l[(i + 1) % l.size]
                if (a.y == b.y) null else if (a.y < b.y) Edge(a.x, a.y, b.x, b.y) else Edge(b.x, b.y, a.x, a.y)
            }
        }.sortedBy { it.y0 }
        var xs = DoubleArray(16)
        var first = 0
        for (y in 0 until h) {
            val cy = y + 0.5
            while (first < edges.size && edges[first].y1 <= cy && edges[first].y0 <= cy) first++
            var count = 0
            for (i in first until edges.size) {
                val e = edges[i]
                if (e.y0 > cy) break
                if (e.y1 <= cy) continue
                if (count == xs.size) xs = xs.copyOf(count * 2)
                xs[count++] = e.x0 + (cy - e.y0) * (e.x1 - e.x0) / (e.y1 - e.y0)
            }
            xs.sort(0, count)
            for (i in 0 until count - 1 step 2) for (x in max(0, ceil(xs[i] - 0.5).toInt())..min(w - 1, floor(xs[i + 1] - 0.5).toInt())) out[y * w + x] = true
        }
        return out
    }

    /** A line through points: its middle, its direction, and how far off it they are (mean square). */
    private class Fit(val cx: Double, val cy: Double, var dx: Double, var dy: Double, val err: Double)

    /** A loop redrawn as straight lines, its corners where they meet. */
    private fun fitLines(loop: List<Spot>, tol: Double): List<Spot> {
        val n = loop.size
        if (n < 8) return loop
        // Running sums, twice round, for any run's best line at once.
        val sx = DoubleArray(2 * n + 1); val sy = DoubleArray(2 * n + 1)
        val sxx = DoubleArray(2 * n + 1); val syy = DoubleArray(2 * n + 1); val sxy = DoubleArray(2 * n + 1)
        for (i in 0 until 2 * n) {
            val p = loop[i % n]
            sx[i + 1] = sx[i] + p.x; sy[i + 1] = sy[i] + p.y
            sxx[i + 1] = sxx[i] + p.x * p.x; syy[i + 1] = syy[i] + p.y * p.y; sxy[i + 1] = sxy[i] + p.x * p.y
        }
        fun fit(a: Int, b: Int): Fit {
            val m = b - a + 1
            val cx = (sx[b + 1] - sx[a]) / m
            val cy = (sy[b + 1] - sy[a]) / m
            val xx = (sxx[b + 1] - sxx[a]) / m - cx * cx
            val yy = (syy[b + 1] - syy[a]) / m - cy * cy
            val xy = (sxy[b + 1] - sxy[a]) / m - cx * cy
            val tr = xx + yy
            val small = tr / 2 - sqrt(max(0.0, tr * tr / 4 - (xx * yy - xy * xy)))
            val big = tr - small
            var dx = xy
            var dy = big - xx
            if (abs(dx) + abs(dy) < 1e-9) { dx = big - yy; dy = xy }
            if (abs(dx) + abs(dy) < 1e-9) { dx = 1.0; dy = 0.0 }
            val len = distance(dx, dy)
            return Fit(cx, cy, dx / len, dy / len, max(0.0, small))
        }
        class Run(val a: Int, val b: Int)
        val runs = ArrayList<Run>()
        for (i in 0 until n step RUN) runs += Run(i, min(n - 1, i + RUN - 1))
        val limit = (tol / 2) * (tol / 2)
        fun cost(one: Run, two: Run): Double {
            val a = one.a
            val b = if (two.b < one.a) two.b + n else two.b
            val l = fit(a, b)
            if (l.err > limit) return Double.POSITIVE_INFINITY
            var worst = 0.0
            for (i in a..b) { val p = loop[i % n]; worst = max(worst, abs((p.x - l.cx) * l.dy - (p.y - l.cy) * l.dx)) }
            return worst
        }
        val costs = ArrayList<Double>()
        for (i in runs.indices) costs += cost(runs[i], runs[(i + 1) % runs.size])
        while (runs.size > 3) {
            var best = -1
            var cheapest = tol
            for (i in costs.indices) if (costs[i] <= cheapest) { cheapest = costs[i]; best = i }
            if (best < 0) break
            val j = (best + 1) % runs.size
            val merged = Run(runs[best].a, runs[j].b)
            if (j == 0) {
                runs[0] = merged
                runs.removeAt(runs.lastIndex); costs.removeAt(costs.lastIndex)
                val last = runs.lastIndex
                costs[last] = cost(runs[last], runs[0])
                costs[0] = cost(runs[0], runs[1 % runs.size])
            } else {
                runs[best] = merged
                runs.removeAt(j); costs.removeAt(best)
                val prev = (best - 1 + runs.size) % runs.size
                costs[best] = cost(runs[best], runs[(best + 1) % runs.size])
                costs[prev] = cost(runs[prev], runs[best])
            }
        }
        // Rooms are photographed upright: nearly vertical is vertical.
        val lines = runs.map { r -> fit(r.a, if (r.b < r.a) r.b + n else r.b).also { if (abs(it.dx) < VERTICAL_SLACK) { it.dx = 0.0; it.dy = if (it.dy < 0) -1.0 else 1.0 } } }
        return lines.indices.map { i ->
            val one = lines[i]
            val two = lines[(i + 1) % lines.size]
            val end = loop[runs[i].b]
            val cross = one.dx * two.dy - one.dy * two.dx
            if (abs(cross) > 0.17) {
                val t = ((two.cx - one.cx) * two.dy - (two.cy - one.cy) * two.dx) / cross
                val meet = Spot(one.cx + t * one.dx, one.cy + t * one.dy)
                if (distance(meet.x - end.x, meet.y - end.y) <= 3 * tol) meet else end
            } else {
                val t = (end.x - one.cx) * one.dx + (end.y - one.cy) * one.dy
                Spot(one.cx + t * one.dx, one.cy + t * one.dy)
            }
        }
    }

    private fun sample(v: FloatArray, w: Int, h: Int, atX: Double, atY: Double): Double {
        val x = min(w - 1.001, max(0.0, atX - 0.5))
        val y = min(h - 1.001, max(0.0, atY - 0.5))
        val x0 = x.toInt()
        val y0 = y.toInt()
        val fx = x - x0
        val fy = y - y0
        val i = y0 * w + x0
        return (v[i] * (1 - fx) + v[i + 1] * fx) * (1 - fy) + (v[i + w] * (1 - fx) + v[i + w + 1] * fx) * fy
    }

    private class Side(var cx: Double, var cy: Double, var dx: Double, var dy: Double, val len: Double, var long: Boolean, var aCorner: Boolean = false, var bCorner: Boolean = false)

    /** Long straight edges put exactly on the photo's. Adds to [lines] where they are now, and to [patches] the corners squared off. */
    private fun snapLines(poly: List<Spot>, channels: Array<FloatArray>, w: Int, h: Int, minLen: Double, reach: Double, furniture: BooleanArray, lines: MutableList<Line>, patches: MutableList<List<Spot>>): List<Spot> {
        val n = poly.size
        val sides = poly.indices.map { i ->
            val a = poly[i]
            val b = poly[(i + 1) % n]
            val len = distance(b.x - a.x, b.y - a.y)
            val by = if (len == 0.0) 1.0 else len
            Side((a.x + b.x) / 2, (a.y + b.y) / 2, (b.x - a.x) / by, (b.y - a.y) / by, len, len >= minLen)
        }
        fun step(c: FloatArray, px: Double, py: Double, nx: Double, ny: Double) =
            sample(c, w, h, px + 0.75 * nx, py + 0.75 * ny) - sample(c, w, h, px - 0.75 * nx, py - 0.75 * ny)

        fun besideFurniture(e: Side): Boolean {
            var hit = 0
            var m = 0
            val off = reach + 3
            var t = -0.4 * e.len
            while (t <= 0.4 * e.len) {
                for (side in -1..1 step 2) {
                    val x = rounded(e.cx + t * e.dx - side * off * e.dy)
                    val y = rounded(e.cy + t * e.dy + side * off * e.dx)
                    if (x in 0 until w && y in 0 until h && furniture[y * w + x]) hit++
                }
                m++
                t += 2
            }
            return hit > 0.15 * m
        }

        /** The share of an edge with some edge in the photo across it. */
        fun edgesAcross(e: Side): Double {
            var hit = 0
            var m = 0
            var t = -0.35 * e.len
            while (t <= 0.35 * e.len) {
                var found = false
                var o = -reach
                while (o <= reach + 1e-9 && !found) {
                    found = channels.any { abs(step(it, e.cx + t * e.dx - o * e.dy, e.cy + t * e.dy + o * e.dx, -e.dy, e.dx)) >= LINE_STEP }
                    o += 0.5
                }
                if (found) hit++
                m++
                t += 1
            }
            return hit.toDouble() / max(1, m)
        }

        for (e in sides) {
            if (!e.long) continue
            if (besideFurniture(e)) { e.long = false; continue }
            val upright = abs(e.dx) < 1e-9
            var bestScore = -1.0
            var bdx = 0.0; var bdy = 0.0; var bcx = 0.0; var bcy = 0.0
            var turn = if (upright) 0.0 else -LINE_TURN
            while (turn <= (if (upright) 0.0 else LINE_TURN) + 1e-9) {
                val c = cos(turn)
                val s = sin(turn)
                val dx = e.dx * c - e.dy * s
                val dy = e.dx * s + e.dy * c
                var o = -reach
                while (o <= reach + 1e-9) {
                    for (channel in channels) {
                        var sum = 0.0
                        var m = 0; var up = 0; var down = 0
                        var t = -0.35 * e.len
                        while (t <= 0.35 * e.len) {
                            val d = step(channel, e.cx + t * dx - o * dy, e.cy + t * dy + o * dx, -dy, dx)
                            sum += d
                            m++
                            if (d > 0.004) up++ else if (d < -0.004) down++
                            t += 1
                        }
                        val size = abs(sum / max(1, m))
                        val score = size * (1 - 0.25 * abs(o) / reach)
                        if (size >= LINE_STEP && max(up, down).toDouble() / max(1, m) >= LINE_AGREE && score > bestScore) {
                            bestScore = score
                            bdx = dx; bdy = dy; bcx = e.cx - o * dy; bcy = e.cy + o * dx
                        }
                    }
                    o += 0.5
                }
                turn += LINE_TURN / 6
            }
            if (bestScore >= 0) { e.dx = bdx; e.dy = bdy; e.cx = bcx; e.cy = bcy }
            // Edges there, but no line: left to the pixels. None at all: straight is the best there is.
            else if (edgesAcross(e) >= LINE_FLAT) e.long = false
        }
        // Neighbours running the same way are one edge, split at a bump.
        repeat(2) {
            for (i in 0 until n) {
                val one = sides[i]
                val two = sides[(i + 1) % n]
                if (!one.long || !two.long || one === two) continue
                if (abs(one.dx * two.dy - one.dy * two.dx) > LINE_SAME || one.dx * two.dx + one.dy * two.dy < 0) continue
                val from = if (one.len >= two.len) one else two
                val to = if (one.len >= two.len) two else one
                val off = (to.cx - from.cx) * -from.dy + (to.cy - from.cy) * from.dx
                if (abs(off) > 2 * reach) continue
                to.cx += off * from.dy
                to.cy -= off * from.dx
                to.dx = from.dx
                to.dy = from.dy
            }
        }
        fun meet(one: Side, two: Side): Spot? {
            val cross = one.dx * two.dy - one.dy * two.dx
            if (abs(cross) <= 0.17) return null
            val t = ((two.cx - one.cx) * two.dy - (two.cy - one.cy) * two.dx) / cross
            return Spot(one.cx + t * one.dx, one.cy + t * one.dy)
        }
        // A short cut across a corner that isn't an edge in the photo goes: the lines meet.
        val corners = mutableMapOf<Int, Spot>()
        val longs = sides.indices.filter { sides[it].long }
        if (longs.size > 1) for (k in longs.indices) {
            val i = longs[k]
            val j = longs[(k + 1) % longs.size]
            val gap = (j - i - 1 + n) % n
            if (gap !in 1..3 || (1..gap).sumOf { sides[(i + it) % n].len } > minLen) continue
            val q = meet(sides[i], sides[j]) ?: continue
            val cut = (1..gap + 1).map { (i + it) % n }
            if (cut.any { distance(q.x - poly[it].x, q.y - poly[it].y) > minLen }) continue
            val patch = cut.map { poly[it] } + q
            // Not where furniture is what cuts the corner off.
            var hit = 0
            var m = 0
            for (y in floor(patch.minOf { it.y }).toInt()..ceil(patch.maxOf { it.y }).toInt()) for (x in floor(patch.minOf { it.x }).toInt()..ceil(patch.maxOf { it.x }).toInt()) {
                if (x !in 0 until w || y !in 0 until h) continue
                m++
                if (furniture[y * w + x]) hit++
            }
            if (hit > 0.05 * m) continue
            cut.forEach { corners[it] = q }
            patches += patch
            sides[i].bCorner = true
            sides[j].aCorner = true
        }
        fun onto(e: Side, p: Spot): Spot { val t = (p.x - e.cx) * e.dx + (p.y - e.cy) * e.dy; return Spot(e.cx + t * e.dx, e.cy + t * e.dy) }
        val out = poly.indices.map { i ->
            val one = sides[(i - 1 + n) % n]
            val two = sides[i]
            val p = poly[i]
            corners[i] ?: when {
                !one.long && !two.long -> p
                !one.long || !two.long -> onto(if (one.long) one else two, p)
                else -> meet(one, two)?.takeIf { distance(it.x - p.x, it.y - p.y) <= 2 * reach + 2 } ?: onto(if (one.len >= two.len) one else two, p)
            }
        }
        for (i in 0 until n) if (sides[i].long) {
            lines += Line(out[i], out[(i + 1) % n], sides[i].aCorner || sides[(i - 1 + n) % n].long, sides[i].bCorner || sides[(i + 1) % n].long)
        }
        return out
    }

    private fun nearLines(lines: List<Line>, w: Int, h: Int, d: Double): BooleanArray {
        val out = BooleanArray(w * h)
        for (l in lines) {
            val ll = (l.b.x - l.a.x) * (l.b.x - l.a.x) + (l.b.y - l.a.y) * (l.b.y - l.a.y)
            val len = if (ll == 0.0) 1.0 else sqrt(ll)
            // An end that meets a curve is left out: the curve is the pixels' to fit.
            val from = if (l.aCorner) 0.0 else (d + 2) / len
            val to = if (l.bCorner) 1.0 else 1 - (d + 2) / len
            if (from >= to) continue
            along(l.a, l.b, d, w, h) { i, distance, at -> if (distance <= d && (l.aCorner || at >= from) && (l.bCorner || at <= to)) out[i] = true }
        }
        return out
    }

    /** Its edges moved to the photo's, where the photo has one to move to (a guided filter). */
    private inline fun snapped(light: FloatArray, inside: BooleanArray, w: Int, h: Int, r: Int, keepOut: (Int) -> Boolean): BooleanArray {
        val n = w * h
        val p = FloatArray(n) { if (inside[it]) 1f else 0f }
        val mI = boxMean(light, w, h, r)
        val mII = boxMean(FloatArray(n) { light[it] * light[it] }, w, h, r)
        var a = boxMean(FloatArray(n) { light[it] * p[it] }, w, h, r)
        var b = boxMean(p, w, h, r)
        for (i in 0 until n) {
            val slope = (a[i].toDouble() - mI[i].toDouble() * b[i]) / (mII[i].toDouble() - mI[i].toDouble() * mI[i] + EPSILON)
            a[i] = slope.toFloat()
            b[i] = (b[i] - a[i].toDouble() * mI[i]).toFloat()
        }
        a = boxMean(a, w, h, r)
        b = boxMean(b, w, h, r)
        return BooleanArray(n) {
            val v = max(0.0, mII[it].toDouble() - mI[it].toDouble() * mI[it])
            val snap = v / (v + EDGE_VARIANCE)
            val q = (a[it].toDouble() * light[it] + b[it]).toFloat()
            snap * q + (1 - snap) * p[it] >= 0.5 && !keepOut(it)
        }
    }

    /** Takes out each patch of the mask that is where it may not be, and at least [thick] deep. */
    private inline fun dropWedges(mask: BooleanArray, w: Int, h: Int, thick: Double, keepOut: (Int) -> Boolean) {
        val n = w * h
        val m = BooleanArray(n) { mask[it] && keepOut(it) }
        val d = FloatArray(n) { if (m[it]) Float.POSITIVE_INFINITY else 0f }
        for (y in 0 until h) for (x in 0 until w) {
            val i = y * w + x
            if (!m[i]) continue
            d[i] = min(min(d[i], (if (x > 0) d[i - 1] else 0f) + 1f), min((if (y > 0) d[i - w] else 0f) + 1f,
                min((if (x > 0 && y > 0) d[i - w - 1] else 0f) + 1.4f, (if (x < w - 1 && y > 0) d[i - w + 1] else 0f) + 1.4f)))
        }
        for (y in h - 1 downTo 0) for (x in w - 1 downTo 0) {
            val i = y * w + x
            if (!m[i]) continue
            d[i] = min(min(d[i], (if (x < w - 1) d[i + 1] else 0f) + 1f), min((if (y < h - 1) d[i + w] else 0f) + 1f,
                min((if (x < w - 1 && y < h - 1) d[i + w + 1] else 0f) + 1.4f, (if (x > 0 && y < h - 1) d[i + w - 1] else 0f) + 1.4f)))
        }
        val stack = IntStack()
        for (s in 0 until n) {
            if (!m[s] || d[s] < thick) continue
            m[s] = false
            stack.push(s)
            while (!stack.isEmpty) {
                val i = stack.pop()
                mask[i] = false
                beside(i, w, n) { if (m[it]) { m[it] = false; stack.push(it) } }
            }
        }
    }

    /** Patches, and gaps not reaching the border, too small to paint or to paint around. */
    private fun dropSpecks(mask: BooleanArray, w: Int, h: Int, minArea: Int) {
        val n = w * h
        val seen = BooleanArray(n)
        val patch = IntArray(n)
        for (s in 0 until n) {
            if (seen[s]) continue
            val v = mask[s]
            var border = false
            var head = 0
            var tail = 0
            patch[tail++] = s
            seen[s] = true
            while (head < tail) {
                val i = patch[head++]
                val x = i % w
                if (x == 0 || x == w - 1 || i < w || i >= n - w) border = true
                beside(i, w, n) { if (!seen[it] && mask[it] == v) { seen[it] = true; patch[tail++] = it } }
            }
            if (tail >= minArea || (!v && border)) continue
            for (k in 0 until tail) mask[patch[k]] = !v
        }
    }

    // ── Windows and doors ───────────────────────────────────────────────────

    /**
     * A window, door or frame as the four-sided shape it is: upright sides, a
     * straight top and bottom. null when it's too small, or isn't one.
     */
    fun squareOpening(mask: BooleanArray, w: Int, h: Int): BooleanArray? {
        val top = IntArray(w) { -1 }
        val bottom = IntArray(w)
        val count = IntArray(w)
        for (y in 0 until h) for (x in 0 until w) if (mask[y * w + x]) { if (top[x] < 0) top[x] = y; bottom[x] = y + 1; count[x]++ }
        val cols = (0 until w).filter { count[it] > 0 }
        if (cols.size < 6) return null
        val tall = cols.map { count[it] }.sorted()[cols.size / 2] * 0.25
        val solid = cols.filter { count[it] >= tall }
        val x0 = solid.first()
        val x1 = solid.last() + 1
        if (x1 - x0 < 6) return null
        val trim = max(1, rounded((x1 - x0) * 0.03))
        val inner = solid.filter { it >= x0 + trim && it < x1 - trim }
        val use = if (inner.size >= 3) inner else solid
        val half = max(2, rounded((x1 - x0) * 0.04))
        fun smooth(v: IntArray) = use.mapIndexed { i, x ->
            val near = use.subList(max(0, i - half), min(use.size, i + half + 1)).map { v[it] }.sorted()
            Spot(x + 0.5, near[near.size / 2].toDouble())
        }
        val (ta, tb) = cover(smooth(top), above = true)
        val (ba, bb) = cover(smooth(bottom), above = false)
        val left = x0.toDouble()
        val right = x1.toDouble()
        val shape = fill(listOf(listOf(Spot(left, ta + tb * left), Spot(right, ta + tb * right), Spot(right, ba + bb * right), Spot(left, ba + bb * left))), w, h)
        return shape.takeIf { it.count { p -> p } <= OPENING_SLACK * hullArea(cols, top, bottom) }
    }

    private fun turn(o: Spot, a: Spot, b: Spot) = (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)

    private fun hullArea(cols: List<Int>, top: IntArray, bottom: IntArray): Double {
        val spots = cols.flatMap { x -> listOf(top[x], bottom[x]).flatMap { y -> listOf(Spot(x.toDouble(), y.toDouble()), Spot(x + 1.0, y.toDouble())) } }.sortedWith(compareBy({ it.x }, { it.y }))
        fun half(list: List<Spot>): List<Spot> {
            val hull = ArrayList<Spot>()
            for (p in list) { while (hull.size >= 2 && turn(hull[hull.size - 2], hull.last(), p) <= 0) hull.removeAt(hull.lastIndex); hull += p }
            return hull.dropLast(1)
        }
        val hull = half(spots) + half(spots.asReversed())
        return abs(hull.indices.sumOf { i -> val q = hull[(i + 1) % hull.size]; hull[i].x * q.y - q.x * hull[i].y }) / 2
    }

    /** The line, [above] all the points or below them, that most of them sit on: y = a + b x. */
    private fun cover(spots: List<Spot>, above: Boolean): Pair<Double, Double> {
        val hull = ArrayList<Spot>()
        for (p in spots) {
            while (hull.size >= 2 && turn(hull[hull.size - 2], hull.last(), p).let { if (above) it <= 0 else it >= 0 }) hull.removeAt(hull.lastIndex)
            hull += p
        }
        var best: Pair<Double, Double>? = null
        var bestOn = 0
        var bestCost = 0.0
        for (i in 0 until hull.size - 1) {
            val p = hull[i]
            val q = hull[i + 1]
            val b = (q.y - p.y) / (q.x - p.x).let { if (it == 0.0) 1.0 else it }
            val a = p.y - b * p.x
            val off = spots.map { abs(it.y - (a + b * it.x)) }
            val on = off.count { it <= 1 }
            val cost = off.sum()
            if (best == null || on > bestOn || (on == bestOn && cost < bestCost)) { best = a to b; bestOn = on; bestCost = cost }
        }
        return best ?: ((if (above) spots.minOf { it.y } else spots.maxOf { it.y }) to 0.0)
    }
}
