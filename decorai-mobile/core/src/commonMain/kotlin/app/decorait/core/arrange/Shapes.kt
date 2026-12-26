package app.decorait.core.arrange

import app.decorait.core.area.Box
import app.decorait.core.area.IntStack
import app.decorait.core.area.Segment
import app.decorait.core.area.Segments
import app.decorait.core.area.beside
import app.decorait.core.area.rounded
import app.decorait.core.area.u
import app.decorait.core.design.PixelSize
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * Rearranging, the arithmetic: the web app's src/arrangeMask.js, which
 * explains the rules. A mask is width × height, true inside.
 */

/** In pixels; [x1] and [y1] are just past it. */
internal class Bounds(val x0: Int, val y0: Int, val x1: Int, val y1: Int)

/** Where a piece stands: its middle and its foot (fractions of the picture), and how big it looks next to how it did. */
data class Place(val x: Double, val foot: Double, val scale: Double)

/** One RGB for each step × step pixels. */
internal class Cells(val data: FloatArray, val width: Int, val height: Int, val step: Int) {
    /** Between the cells, at a pixel. */
    fun at(x: Double, y: Double, out: DoubleArray) {
        val gx = (x / step - 0.5).coerceIn(0.0, width - 1.0)
        val gy = (y / step - 0.5).coerceIn(0.0, height - 1.0)
        val x0 = gx.toInt()
        val y0 = gy.toInt()
        val x1 = min(width - 1, x0 + 1)
        val y1 = min(height - 1, y0 + 1)
        val fx = gx - x0
        val fy = gy - y0
        for (k in 0..2) {
            val a = data[(y0 * width + x0) * 3 + k] * (1 - fx) + data[(y0 * width + x1) * 3 + k] * fx
            val b = data[(y1 * width + x0) * 3 + k] * (1 - fx) + data[(y1 * width + x1) * 3 + k] * fx
            out[k] = a * (1 - fy) + b * fy
        }
    }
}

internal class Planned(val id: String, val label: String, val members: List<String>)

internal object Shapes {
    /** One Apply changes at most this many: the server holds the same limit. */
    const val MAX_MOVES = 3
    const val MIN_SCALE = 0.45
    const val MAX_SCALE = 2.5
    private const val BUILT_IN = 0.42
    /** A pixel pair further apart than this isn't the same thing in slightly different color. */
    private const val SAME = 40

    private val movable = setOf("sofa", "chair", "table", "bed", "lamp", "plant", "cabinet", "ottoman", "stool", "bench")
    private val rides = setOf("pillow", "blanket")
    private val room = setOf("rug", "door", "window", "door frame", "window frame", "curtain")
    private val seats = setOf("sofa", "chair", "bed")
    private val ground = setOf("sofa", "chair", "bed", "cabinet", "ottoman", "stool", "bench", "table", "fireplace", "artwork", "mirror", "shelf", "countertop")
    private val inParts = setOf("sofa", "bed", "cabinet")
    private val solid = setOf("sofa", "bed")
    private val onFloor = setOf("sofa", "chair", "bed", "ottoman", "stool", "bench")

    // ── Masks ───────────────────────────────────────────────────────────────

    fun union(all: List<BooleanArray>, n: Int): BooleanArray {
        val out = BooleanArray(n)
        for (bits in all) for (i in 0 until n) if (bits[i]) out[i] = true
        return out
    }

    /** Squared distance from every pixel to the nearest one that is [inside] (Felzenszwalb & Huttenlocher). */
    fun distance2(bits: BooleanArray, w: Int, h: Int, inside: Boolean = true): DoubleArray {
        val d = DoubleArray(w * h) { if (bits[it] == inside) 0.0 else 1e12 }
        val n = max(w, h)
        val f = DoubleArray(n)
        val v = IntArray(n)
        val z = DoubleArray(n + 1)
        fun line(start: Int, step: Int, len: Int) {
            for (i in 0 until len) f[i] = d[start + i * step]
            var k = 0
            v[0] = 0; z[0] = Double.NEGATIVE_INFINITY; z[1] = Double.POSITIVE_INFINITY
            for (q in 1 until len) {
                var s: Double
                while (true) {
                    val p = v[k]
                    s = (f[q] + q.toDouble() * q - (f[p] + p.toDouble() * p)) / (2 * q - 2 * p)
                    if (s > z[k] || --k < 0) break
                }
                k++
                v[k] = q; z[k] = s; z[k + 1] = Double.POSITIVE_INFINITY
            }
            k = 0
            for (q in 0 until len) {
                while (z[k + 1] < q) k++
                d[start + q * step] = (q - v[k]).toDouble() * (q - v[k]) + f[v[k]]
            }
        }
        for (x in 0 until w) line(x, w, h)
        for (y in 0 until h) line(y * w, 1, w)
        return d
    }

    fun grow(bits: BooleanArray, w: Int, h: Int, r: Double): BooleanArray = distance2(bits, w, h).let { d -> BooleanArray(d.size) { d[it] <= r * r } }
    fun shrink(bits: BooleanArray, w: Int, h: Int, r: Double): BooleanArray = distance2(bits, w, h, inside = false).let { d -> BooleanArray(d.size) { d[it] > r * r } }

    /** @param within where the picture's edge doesn't count as outside */
    fun fillHoles(bits: BooleanArray, w: Int, h: Int, within: BooleanArray? = null): BooleanArray {
        val out = BooleanArray(w * h)
        val stack = IntStack()
        fun push(i: Int) { if (!bits[i] && !out[i]) { out[i] = true; stack.push(i) } }
        fun edge(i: Int) { if (within?.get(i) != true) push(i) }
        for (x in 0 until w) { edge(x); edge((h - 1) * w + x) }
        for (y in 0 until h) { edge(y * w); edge(y * w + w - 1) }
        while (!stack.isEmpty) beside(stack.pop(), w, bits.size) { push(it) }
        return BooleanArray(out.size) { !out[it] }
    }

    /** The joined-up parts for which [keep] holds. Its list is only good during the call. */
    fun keepParts(bits: BooleanArray, w: Int, h: Int, keep: (IntStack) -> Boolean): BooleanArray {
        val seen = BooleanArray(w * h)
        val out = BooleanArray(w * h)
        val part = IntStack()
        for (s in bits.indices) {
            if (!bits[s] || seen[s]) continue
            part.clear()
            part.push(s)
            seen[s] = true
            var k = 0
            while (k < part.size) beside(part[k++], w, bits.size) { if (bits[it] && !seen[it]) { seen[it] = true; part.push(it) } }
            if (keep(part)) for (i in 0 until part.size) out[part[i]] = true
        }
        return out
    }

    private inline fun IntStack.any(test: (Int) -> Boolean): Boolean { for (i in 0 until size) if (test(this[i])) return true; return false }

    fun bounds(bits: BooleanArray, w: Int, h: Int): Bounds? {
        var x0 = w; var y0 = h; var x1 = -1; var y1 = -1
        for (y in 0 until h) for (x in 0 until w) if (bits[y * w + x]) { x0 = min(x0, x); x1 = max(x1, x); y0 = min(y0, y); y1 = max(y1, y) }
        return if (x1 < 0) null else Bounds(x0, y0, x1 + 1, y1 + 1)
    }

    /** True where more than [share] of the (2r+1)² around a pixel is inside. */
    private fun majority(bits: BooleanArray, w: Int, h: Int, r: Int, share: Double): BooleanArray {
        val sat = IntArray((w + 1) * (h + 1))
        for (y in 0 until h) {
            var row = 0
            for (x in 0 until w) { if (bits[y * w + x]) row++; sat[(y + 1) * (w + 1) + x + 1] = sat[y * (w + 1) + x + 1] + row }
        }
        return BooleanArray(w * h) { i ->
            val x = i % w
            val y = i / w
            val x0 = max(0, x - r); val x1 = min(w, x + r + 1)
            val y0 = max(0, y - r) * (w + 1); val y1 = min(h, y + r + 1) * (w + 1)
            sat[y1 + x1] - sat[y0 + x1] - sat[y1 + x0] + sat[y0 + x0] > share * (x1 - x0) * ((y1 - y0) / (w + 1))
        }
    }

    /** As opacity (0 to 255), softened inward over [feather] pixels. Solid at the picture's own edges. */
    fun softEdge(mask: BooleanArray, w: Int, h: Int, feather: Double): ByteArray =
        distance2(mask, w, h, inside = false).let { d -> ByteArray(d.size) { (min(1.0, sqrt(d[it]) / (feather + 1)) * 255).roundToInt().toByte() } }

    // ── Pieces ──────────────────────────────────────────────────────────────

    private fun overlapOf(a: Box, b: Box): Double {
        val w = min(a.right, b.right) - max(a.left, b.left)
        val h = min(a.bottom, b.bottom) - max(a.top, b.top)
        return if (w > 0 && h > 0) w * h / ((b.right - b.left) * (b.bottom - b.top)) else 0.0
    }

    /** Whether [t] stands on a piece (a vase on the table) rather than behind it. */
    private fun standsOn(t: Segment, bits: BooleanArray, box: Box): Boolean {
        val own = t.box ?: return false
        if (own.bottom >= box.bottom - 0.01) return false
        val last = min(t.gh, rounded(own.bottom * t.gh)) - 1
        var rows = 0
        var on = 0
        for (y in max(0, last - 2)..last) {
            val row = y * t.gw
            val x0 = (0 until t.gw).firstOrNull { t.bits[row + it] } ?: continue
            val x1 = (t.gw - 1 downTo 0).first { t.bits[row + it] }
            rows++
            if ((1..4).any { d -> (x0 - d >= 0 && bits[row + x0 - d]) || (x1 + d < t.gw && bits[row + x1 + d]) }) on++
        }
        return rows > 0 && on.toDouble() / rows >= 0.6
    }

    /** The furniture that can be moved, biggest first, each with what travels on it. [found]: cleaned outlines. */
    fun planPieces(found: List<Segment>): List<Planned> {
        class Piece(val s: Segment) { val members = mutableListOf(s); fun bits() = union(members.map { it.bits }, s.bits.size) }
        val things = found.filter { !it.group && it.box != null && !Segments.isSurface(it.label) }
        val taken = mutableSetOf<String>()
        val pieces = mutableListOf<Piece>()
        for (s in things.filter { it.label in movable && !(it.label == "cabinet" && it.box!!.bottom - it.box.top > BUILT_IN) }.sortedByDescending { it.area }) {
            if (!taken.add(s.id)) continue
            val piece = Piece(s)
            for (pass in 0 until 3) {
                val whole = Segment(s.id, s.label, piece.bits(), s.gw, s.gh)
                val box = whole.box!!
                val more = things.filter { t ->
                    val own = t.box!!
                    t.id !in taken && t.label !in room && t.fits(s) && (
                        (s.label in inParts && t.label == s.label && overlapOf(box, own) >= 0.7) ||
                            (own.bottom < box.bottom - 0.01 && Segments.surrounds(whole, t, share = 0.3, margin = 0.1) && (t.label in rides || (s.label !in seats && t.label !in ground))) ||
                            (t.label !in ground && t.label !in rides && s.label !in seats && standsOn(t, whole.bits, box))
                        )
                }
                if (more.isEmpty()) break
                taken += more.map { it.id }
                piece.members += more
            }
            pieces += piece
        }
        // A pillow or throw on nothing yet goes with the piece it touches most.
        val reach = if (pieces.isEmpty()) 0.0 else max(2.0, pieces[0].s.gw * 0.012)
        repeat(2) {
            val near = pieces.map { distance2(it.bits(), it.s.gw, it.s.gh) }
            for (t in things) {
                if (t.label !in rides || t.id in taken) continue
                val touching = pieces.indices.map { k -> if (pieces[k].s.fits(t)) t.bits.indices.count { t.bits[it] && near[k][it] <= reach * reach } else 0 }
                val most = touching.maxOrNull() ?: 0
                if (most > 0) { taken += t.id; pieces[touching.indexOf(most)].members += t }
            }
        }
        return pieces.map { p -> Planned(p.s.id, p.s.label, p.members.map { it.id }) }
    }

    /** Held in place while its neighbor is cleared. */
    fun isLocked(label: String) = !Segments.isSurface(label) && label !in room && label !in rides

    /** A piece's outlines with the gaps in them filled, but not where something else was found. */
    fun completePiece(own: BooleanArray, others: BooleanArray, w: Int, h: Int, label: String): BooleanArray {
        val r = max(2, rounded(w * if (label in solid) 0.022 else 0.006)).toDouble()
        val filled = fillHoles(shrink(grow(own, w, h, r), w, h, r), w, h)
        val hull = if (label in solid) hull(own, w, h) else null
        return BooleanArray(own.size) { own[it] || ((filled[it] || hull?.get(it) == true) && !others[it]) }
    }

    /** The convex silhouette of a mask, filled. */
    private fun hull(bits: BooleanArray, w: Int, h: Int): BooleanArray {
        val rows = (0 until h).mapNotNull { y ->
            val a = (0 until w).firstOrNull { bits[y * w + it] } ?: return@mapNotNull null
            intArrayOf(y, a, (w - 1 downTo 0).first { bits[y * w + it] })
        }
        val out = BooleanArray(w * h)
        fun side(k: Int, sign: Int): DoubleArray {
            val hull = mutableListOf<IntArray>()
            for (p in rows) {
                while (hull.size > 1) {
                    val (y1, x1) = hull[hull.size - 2]
                    val (y2, x2) = hull.last()
                    if (sign * ((x2 - x1).toLong() * (p[0] - y1) - (p[k] - x1).toLong() * (y2 - y1)) < 0) hull.removeAt(hull.lastIndex) else break
                }
                hull += intArrayOf(p[0], p[k])
            }
            val at = DoubleArray(h)
            hull.singleOrNull()?.let { at[it[0]] = it[1].toDouble() }
            for (i in 0 until hull.size - 1) {
                val (y1, x1) = hull[i]
                val (y2, x2) = hull[i + 1]
                for (y in y1..y2) at[y] = x1 + (x2 - x1).toDouble() * (y - y1) / (y2 - y1)
            }
            return at
        }
        if (rows.isEmpty()) return out
        val left = side(1, -1)
        val right = side(2, 1)
        for (y in rows.first()[0]..rows.last()[0]) out.fill(true, y * w + rounded(left[y]), min((y + 1) * w, y * w + rounded(right[y]) + 1))
        return out
    }

    /**
     * What to clear when a piece leaves: all of it, a little over its edge,
     * and the shadow at its foot; never the things beside it.
     * @param before places cleared earlier: ones this touches are done again with it
     */
    fun clearMask(piece: BooleanArray, locked: BooleanArray?, w: Int, h: Int, before: BooleanArray? = null): BooleanArray {
        val edge = max(3.0, w * 0.009)
        val out = grow(piece, w, h, edge)
        val b = bounds(piece, w, h) ?: return out
        val cx = (b.x0 + b.x1) / 2.0
        val cy = b.y1 - h * 0.006
        val rx = (b.x1 - b.x0) * 0.56
        val ry = h * 0.024
        for (y in max(0, floor(cy - ry).toInt())..min(h - 1, floor(cy + ry).toInt())) {
            for (x in max(0, floor(cx - rx).toInt())..min(w - 1, floor(cx + rx).toInt())) {
                if ((x - cx) / rx * ((x - cx) / rx) + (y - cy) / ry * ((y - cy) / ry) <= 1) out[y * w + x] = true
            }
        }
        val closed = fillHoles(out, w, h)
        for (i in out.indices) if (closed[i]) out[i] = true
        if (before != null) {
            val near = distance2(out, w, h)
            val joined = keepParts(before, w, h) { part -> part.any { near[it] <= edge * edge } }
            for (i in out.indices) if (joined[i]) out[i] = true
        }
        if (locked == null) return out
        val seam = grow(piece, w, h, max(1.5, w * 0.003))
        for (i in out.indices) if (locked[i] && !seam[i]) out[i] = false
        return out
    }

    // ── Where it goes ───────────────────────────────────────────────────────

    /** Where the floor ends, as a fraction of the height. */
    fun floorTop(floor: BooleanArray, w: Int, h: Int): Double? =
        (0 until h).firstOrNull { y -> (0 until w).count { floor[y * w + it] } >= w * 0.04 }?.let { it.toDouble() / h }

    /** Eye level, as a fraction of the height: things shrink toward it. [feet]: each piece's label and where it ends. */
    fun horizon(floorTop: Double?, feet: List<Pair<String, Double>>): Double {
        val guess = if (floorTop == null) 0.5 else (floorTop - 0.14).coerceIn(0.25, 0.55)
        val low = feet.filter { (label, bottom) -> label in onFloor && (floorTop == null || bottom >= floorTop) }.minOfOrNull { it.second - 0.1 } ?: guess
        return max(0.1, min(guess, low))
    }

    /** Can it be slid along the floor? */
    fun standsBelow(box: Box, horizon: Double) = box.bottom - horizon >= 0.06

    /** Where a piece ends up for a drag: on the floor, at a size that makes sense, at least a third of it in the picture. */
    fun place(box: Box, x: Double, foot: Double, horizon: Double): Place {
        val from = box.bottom
        val to = foot.coerceIn(horizon + MIN_SCALE * (from - horizon), min(max(1.0, from), horizon + MAX_SCALE * (from - horizon)))
        val scale = (to - horizon) / (from - horizon)
        val w = (box.right - box.left) * scale
        return Place(x.coerceIn(-w / 6, 1 + w / 6), to, scale)
    }

    fun targetBox(box: Box, at: Place): Box {
        val w = (box.right - box.left) * at.scale
        return Box(at.x - w / 2, at.foot - (box.bottom - box.top) * at.scale, at.x + w / 2, at.foot)
    }

    /** How much two boxes share: 1 the same, 0 apart. */
    fun overlap(a: Box, b: Box): Double {
        val w = min(a.right, b.right) - max(a.left, b.left)
        val h = min(a.bottom, b.bottom) - max(a.top, b.top)
        if (w <= 0 || h <= 0) return 0.0
        fun area(q: Box) = (q.right - q.left) * (q.bottom - q.top)
        return w * h / (area(a) + area(b) - w * h)
    }

    fun clipped(b: Box) = Box(b.left.coerceIn(0.0, 1.0), b.top.coerceIn(0.0, 1.0), b.right.coerceIn(0.0, 1.0), b.bottom.coerceIn(0.0, 1.0))

    fun isChanged(box: Box, at: Place, turn: Double) = turn != 0.0 || abs(at.x - (box.left + box.right) / 2) > 0.008 || abs(at.foot - box.bottom) > 0.008

    // ── The model's picture, put back ───────────────────────────────────────

    private fun spread(cells: FloatArray, known: BooleanArray, gw: Int, gh: Int, loose: Int = 0): FloatArray {
        var data = cells
        var next = FloatArray(cells.size)
        for (pass in 0 until 120) {
            data.copyInto(next)
            for (y in 0 until gh) for (x in 0 until gw) {
                val c = y * gw + x
                if (known[c] && pass >= loose) continue
                val l = (y * gw + max(0, x - 1)) * 3
                val r = (y * gw + min(gw - 1, x + 1)) * 3
                val u = (max(0, y - 1) * gw + x) * 3
                val d = (min(gh - 1, y + 1) * gw + x) * 3
                for (k in 0..2) next[c * 3 + k] = ((data[l + k].toDouble() + data[r + k] + data[u + k] + data[d + k]) / 4).toFloat()
            }
            data = next.also { next = data }
        }
        return data
    }

    private const val STEP = 8

    /** The colors around a place, blurred across it: what stands in while the model clears it. */
    fun smoothFill(photo: ByteArray, mask: BooleanArray, w: Int, h: Int): Cells {
        val gw = (w + STEP - 1) / STEP
        val gh = (h + STEP - 1) / STEP
        val sum = FloatArray(gw * gh * 3)
        val n = IntArray(gw * gh)
        val all = DoubleArray(3)
        var total = 0
        for (i in mask.indices) {
            if (mask[i]) continue
            val c = i / w / STEP * gw + i % w / STEP
            for (k in 0..2) { sum[c * 3 + k] += photo.u(i * 4 + k); all[k] += photo.u(i * 4 + k).toDouble() }
            n[c]++; total++
        }
        val known = BooleanArray(n.size) { n[it] >= 6 }
        for (c in n.indices) for (k in 0..2) sum[c * 3 + k] = if (known[c]) sum[c * 3 + k] / n[c] else if (total > 0) (all[k] / total).toFloat() else 128f
        return Cells(spread(sum, known, gw, gh), gw, gh, STEP)
    }

    /** How far the model's colors are from the photo's, just outside [mask] and spread smoothly across it. Added to [made]. */
    fun colorDrift(base: ByteArray, made: ByteArray, mask: BooleanArray, w: Int, h: Int): Cells {
        val gw = (w + STEP - 1) / STEP
        val gh = (h + STEP - 1) / STEP
        val ring = distance2(mask, w, h)
        val reach = max(10.0, w * 0.025).let { it * it }
        val sum = FloatArray(gw * gh * 3)
        val n = IntArray(gw * gh)
        val all = DoubleArray(3)
        var total = 0
        for (y in 0 until h) for (x in 0 until w) {
            val i = y * w + x
            if (mask[i] || ring[i] > reach) continue
            val r = base.u(i * 4) - made.u(i * 4)
            val g = base.u(i * 4 + 1) - made.u(i * 4 + 1)
            val b = base.u(i * 4 + 2) - made.u(i * 4 + 2)
            if (max(abs(r), max(abs(g), abs(b))) > SAME) continue
            val c = y / STEP * gw + x / STEP
            sum[c * 3] += r; sum[c * 3 + 1] += g; sum[c * 3 + 2] += b
            all[0] += r.toDouble(); all[1] += g.toDouble(); all[2] += b.toDouble()
            n[c]++; total++
        }
        val known = BooleanArray(n.size) { n[it] >= 6 }
        val data = FloatArray(sum.size) { val c = it / 3; if (known[c]) sum[it] / n[c] else if (total > 0) (all[it % 3] / total).toFloat() else 0f }
        return Cells(spread(data, known, gw, gh, loose = 2), gw, gh, STEP)
    }

    class Drawn(val mask: BooleanArray, /** How much of the box it fills. */ val share: Double)

    /** How different a pixel is, once the drift is allowed for. */
    private fun apart(a: ByteArray, b: ByteArray, i: Int, c: DoubleArray) =
        abs(a.u(i) - b.u(i) - c[0]) + abs(a.u(i + 1) - b.u(i + 1) - c[1]) + abs(a.u(i + 2) - b.u(i + 2) - c[2])

    /**
     * What the model drew: what differs from the cleared room in and around
     * the box it was asked to fill, with its shadow.
     * @param shape the piece's own outline there: a part the color of what's behind it doesn't look changed
     */
    fun drawnArea(plate: ByteArray, made: ByteArray, box: Bounds, w: Int, h: Int, shape: BooleanArray? = null): Drawn {
        val bw = box.x1 - box.x0
        val bh = box.y1 - box.y0
        val target = BooleanArray(w * h)
        for (y in max(0, box.y0) until min(h, box.y1)) for (x in max(0, box.x0) until min(w, box.x1)) target[y * w + x] = true
        val drift = colorDrift(plate, made, target, w, h)
        val diff = BooleanArray(w * h)
        val c = DoubleArray(3)
        for (y in max(0, floor(box.y0 - bh * 0.3 - h * 0.01).toInt()) until min(h, ceil(box.y1 + bh * 0.25 + h * 0.01).toInt())) {
            for (x in max(0, floor(box.x0 - bw * 0.35 - w * 0.01).toInt()) until min(w, ceil(box.x1 + bw * 0.35 + w * 0.01).toInt())) {
                drift.at(x.toDouble(), y.toDouble(), c)
                if (apart(plate, made, (y * w + x) * 4, c) > 42) diff[y * w + x] = true
            }
        }
        // Texture redrawn a hair off isn't something new: most of the neighborhood has to have changed.
        val r = max(2, rounded(w * 0.004))
        val joined = shrink(grow(majority(diff, w, h, r, 0.5), w, h, r * 2.0), w, h, r * 2.0)
        val smallest = max(20.0, bw.toDouble() * bh * 0.03)
        val kept = keepParts(joined, w, h) { part ->
            var inside = 0
            for (i in 0 until part.size) if (target[part[i]]) inside++
            part.size >= smallest && inside.toDouble() / part.size > 0.35
        }
        var whole = kept
        if (shape != null) {
            val n = shape.count { it }
            if (n > 0 && shape.indices.count { shape[it] && kept[it] }.toDouble() / n > 0.6) {
                // Its edge may be a little off: the outline only vouches for the middle.
                val core = shrink(shape, w, h, max(3.0, w * 0.012))
                whole = BooleanArray(kept.size) { kept[it] || core[it] }
            }
        }
        val mask = grow(fillHoles(whole, w, h, grow(target, w, h, w * 0.015)), w, h, max(3.0, w * 0.007))
        val n = target.count { it }
        return Drawn(mask, if (n > 0) target.indices.count { target[it] && kept[it] }.toDouble() / n else 0.0)
    }

    /** What to take from the model's picture without a piece: the place asked for, and what else went right beside it. Never a thing that stays. */
    fun clearedArea(photo: ByteArray, made: ByteArray, asked: BooleanArray, locked: BooleanArray, w: Int, h: Int): BooleanArray {
        val drift = colorDrift(photo, made, asked, w, h)
        val near = distance2(asked, w, h)
        val reach = w * 0.09 * (w * 0.09)
        val c = DoubleArray(3)
        val diff = BooleanArray(w * h) { i ->
            if (asked[i]) return@BooleanArray true
            if (locked[i] || near[i] > reach) return@BooleanArray false
            drift.at((i % w).toDouble(), (i / w).toDouble(), c)
            apart(photo, made, i * 4, c) > 60
        }
        val r = max(2, rounded(w * 0.004))
        val solid = majority(diff, w, h, r, 0.6)
        for (i in solid.indices) if (asked[i]) solid[i] = true
        val out = grow(keepParts(solid, w, h) { part -> part.any { asked[it] } }, w, h, r + 1.0)
        for (i in out.indices) if (locked[i] && !asked[i]) out[i] = false
        return out
    }

    // ── What the premium model is asked for (src/editSize.js) ───────────────

    fun editSize(width: Int, height: Int): PixelSize {
        if (width <= 0 || height <= 0) return PixelSize(1024, 1024)
        val ratio = (width.toDouble() / height).coerceIn(1.0 / 3, 3.0)
        val most = 1536 * 1024
        var best: PixelSize? = null
        var bestOff = 0
        var w = 16
        while (w * w <= most * 3) {
            val h = rounded(w / ratio / 16) * 16
            if (w * h in 1_200_000..most && max(w.toDouble() / h, h.toDouble() / w) <= 3) {
                val off = rounded(abs(ln(w.toDouble() / h / ratio)) * 1000)
                if (best == null || off < bestOff || (off == bestOff && w * h > best.width * best.height)) { best = PixelSize(w, h); bestOff = off }
            }
            w += 16
        }
        return best ?: PixelSize(1024, 1024)
    }
}
