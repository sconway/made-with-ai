package app.decorait.core.plan.read

import app.decorait.core.plan.Item
import app.decorait.core.plan.Plan
import app.decorait.core.plan.PlanCatalog
import app.decorait.core.plan.SCALE
import app.decorait.core.plan.jsRound
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min

/** Makes furniture of what's drawn: the catalog's piece where the drawing has it, its back to the nearest wall. */
internal object Furnish {
    /** How wide and deep a piece can be and still be this one, in feet. [anyWay]: it has no back. */
    private class Fits(val w: Double, val h: Double, val wide: ClosedFloatingPointRange<Double>, val deep: ClosedFloatingPointRange<Double>, val anyWay: Boolean = false)

    private val sizes = mapOf(
        "sofa" to Fits(7.0, 3.0, 4.5..10.0, 2.2..3.8), "armchair" to Fits(3.0, 3.0, 2.0..4.0, 2.0..4.0), "coffee-table" to Fits(4.0, 2.0, 2.0..6.0, 1.3..4.0, true),
        "floor-plant" to Fits(1.5, 1.5, 0.6..3.0, 0.6..3.0, true), "tv-stand" to Fits(5.0, 1.5, 3.0..9.0, 1.0..2.2), "bookshelf" to Fits(4.0, 1.0, 2.0..10.0, 0.7..2.0),
        "queen-bed" to Fits(5.0, 6.5, 4.2..5.6, 6.0..7.4), "king-bed" to Fits(6.5, 6.5, 5.6..7.2, 6.0..7.4), "twin-bed" to Fits(3.5, 6.5, 2.8..4.2, 6.0..7.4),
        "nightstand" to Fits(2.0, 2.0, 1.2..3.0, 1.2..2.5), "dresser" to Fits(5.0, 2.0, 2.5..7.0, 1.3..2.5), "wardrobe" to Fits(4.0, 2.0, 2.5..8.0, 1.5..2.8),
        "dining-table" to Fits(6.0, 3.5, 3.0..10.0, 2.5..5.0, true), "dining-chair" to Fits(1.5, 1.5, 1.1..2.2, 1.1..2.2), "buffet" to Fits(5.0, 1.5, 3.0..8.0, 1.0..2.2),
        "fridge" to Fits(3.0, 3.0, 2.2..3.6, 2.2..3.4), "stove" to Fits(2.5, 2.5, 1.8..3.2, 1.8..2.8), "sink-kitchen" to Fits(3.0, 2.0, 1.8..4.0, 1.3..2.6),
        "dishwasher" to Fits(2.0, 2.0, 1.6..2.4, 1.6..2.6), "counter" to Fits(4.0, 2.0, 1.5..16.0, 1.5..3.0), "toilet" to Fits(1.5, 2.5, 1.1..2.2, 1.7..3.0),
        "bathtub" to Fits(2.5, 5.0, 2.0..3.6, 4.0..6.5), "shower" to Fits(3.0, 3.0, 2.3..6.0, 2.3..6.0), "sink-bath" to Fits(2.0, 1.5, 1.2..6.0, 1.1..2.5),
        "towel-holder" to Fits(1.5, 0.5, 0.8..3.0, 0.1..0.8), "floor-mat" to Fits(2.0, 3.0, 1.5..4.0, 2.0..5.0, true), "light-fixture" to Fits(1.0, 1.0, 0.4..3.0, 0.4..3.0, true),
        "desk" to Fits(5.0, 2.5, 3.0..8.0, 1.8..3.5), "office-chair" to Fits(2.0, 2.0, 1.4..3.0, 1.4..3.0), "filing-cabinet" to Fits(1.5, 2.0, 1.1..3.0, 1.4..3.0),
    )

    /** To pick from. */
    val rooms = listOf(
        "Living room" to listOf("sofa", "armchair", "coffee-table", "tv-stand", "bookshelf", "floor-plant", "floor-mat", "light-fixture"),
        "Bedroom" to listOf("queen-bed", "king-bed", "twin-bed", "nightstand", "dresser", "wardrobe"),
        "Dining" to listOf("dining-table", "dining-chair", "buffet"),
        "Kitchen" to listOf("fridge", "stove", "sink-kitchen", "dishwasher", "counter"),
        "Bathroom" to listOf("toilet", "bathtub", "shower", "sink-bath", "towel-holder"),
        "Office" to listOf("desk", "office-chair", "filing-cabinet"),
    )

    fun knows(id: String?) = id in sizes

    /** Lines of walls on the plan, and how thick. */
    class Side(val x1: Double, val y1: Double, val x2: Double, val y2: Double, val t: Double)
    class Spot(val x: Double, val y: Double, val width: Double, val height: Double, val rotation: Double)

    /** Whether something this big can be [id]. */
    fun fits(id: String, w: Double, h: Double) = place(id, Bounds(0.0, 0.0, w, h), emptyList(), 1.0) != null

    /** By words on it, or a bed by its size. */
    fun guess(b: Bounds, strokes: List<Int>, d: Drawing, k: Double): String? {
        for (t in d.texts) if (b.contains(t.x, t.y)) furnitureNamed(t.text)?.takeIf(::knows)?.let { return it }
        val w = b.width * k
        val h = b.height * k
        fun side(across: Boolean) = strokes.maxOfOrNull { i -> val s = d.strokes[i]; val dx = abs(s.x2 - s.x1) * k; val dy = abs(s.y2 - s.y1) * k; if (across) { if (dy < dx * 0.05) dx else 0.0 } else if (dx < dy * 0.05) dy else 0.0 } ?: 0.0
        // A table with its chairs can be as big, but its sides are shorter.
        val long = listOf(w, h).firstOrNull { it in 6.1..7.4 && side(it == w) >= it * 0.85 } ?: return null
        val other = if (w == long) h else w
        return if (other in 5.6..7.2) "king-bed" else if (other in 4.2..5.6 || other > 7.2 && other <= 12 && min(w, h) >= 6.1) "queen-bed" else null
    }

    private class Fit(val size: Double, val cost: Double, val trimmed: Boolean)
    private fun fit(long: Double, usual: Double, range: ClosedFloatingPointRange<Double>) =
        if (long in range) Fit(long, abs(ln(long / usual)) * 0.3, false)
        else if (long > range.endInclusive) Fit(usual, 0.25 + 0.15 * ln(long / range.endInclusive), true)
        else Fit(max(long, 0.3), 0.6 + 2 * ln(range.start / max(long, 0.05)), false)

    /** null: nothing like it. [box] and [walls] have [scale] units to a foot. */
    fun place(id: String, box: Bounds, walls: List<Side>, scale: Double): Spot? {
        val c = sizes[id] ?: return null
        val w = box.width / scale
        val h = box.height / scale
        val upright = fit(w, c.w, c.wide) to fit(h, c.h, c.deep)
        val sideways = fit(w, c.h, c.deep) to fit(h, c.w, c.wide)
        fun cost(o: Pair<Fit, Fit>) = o.first.cost + o.second.cost
        val turned = cost(sideways) < cost(upright) - 0.01
        val best = if (turned) sideways else upright
        if (cost(best) > 1.2) return null
        val sx = best.first.size * scale
        val sy = best.second.size * scale
        val cx = (box.minX + box.maxX) / 2
        val cy = (box.minY + box.maxY) / 2
        var rotation = if (turned) 90 else 0
        if (!c.anyWay) {
            var near = Double.POSITIVE_INFINITY
            for (r in if (turned) listOf(90, 270) else listOf(0, 180)) {
                val d = when (r) { 0 -> far(cx, cy - sy / 2, walls); 180 -> far(cx, cy + sy / 2, walls); 90 -> far(cx + sx / 2, cy, walls); else -> far(cx - sx / 2, cy, walls) }
                if (d < near - 0.5) { near = d; rotation = r }
            }
        }
        val x = if (best.first.trimmed && rotation == 90) box.maxX - sx else if (best.first.trimmed && rotation == 270) box.minX else cx - sx / 2
        val y = if (best.second.trimmed && rotation == 0) box.minY else if (best.second.trimmed && rotation == 180) box.maxY - sy else cy - sy / 2
        val onSide = rotation == 90 || rotation == 270
        val iw = if (onSide) sy else sx
        val ih = if (onSide) sx else sy
        return Spot(x + sx / 2 - iw / 2, y + sy / 2 - ih / 2, iw, ih, rotation.toDouble())
    }

    private fun far(x: Double, y: Double, walls: List<Side>) = walls.minOfOrNull { toSegment(x, y, it.x1, it.y1, it.x2, it.y2) - it.t / 2 } ?: Double.POSITIVE_INFINITY

    private class Drawn(var piece: String?, val box: Bounds, parts: Parts) {
        val strokes = parts.strokes.toMutableList(); val arcs = parts.arcs.toMutableList(); val curves = parts.curves.toMutableList()
        val area = max(1e-9, box.area)
    }

    /** The furniture, and the lines it's made of. */
    class Made { val items = mutableListOf<Item>(); val strokes = HashSet<Int>(); val arcs = HashSet<Int>(); val curves = HashSet<Int>() }

    fun from(d: Drawing, layers: List<Layer>, k: Double, layout: Layout): Made {
        val out = Made()
        val shift = layout.report.shift ?: return out
        if (layout.corners.isEmpty()) return out
        val drawn = mutableListOf<Drawn>()
        val from = LinkedHashSet<Layer>()
        for (g in layers) {
            if (!g.shown || g.of != Layer.Of.LAYER && g.of != Layer.Of.STYLE) continue
            if (g.things.isNotEmpty()) for (t in g.things) {
                if (t.walls || (t.kind ?: g.kind) != PartKind.FURNITURE) continue
                drawn += Drawn(if (t.pieceChosen) t.piece else g.piece.takeIf { g.pieceChosen } ?: t.piece ?: if (t.kind != null) null else g.piece, t.box, t.parts)
                from += g
            } else if (g.kind == PartKind.FURNITURE) {
                val pieces = g.pieces?.takeIf { it.first == k }?.second ?: d.piecesOf(g.parts, k).also { g.pieces = k to it }
                for (t in pieces) drawn += Drawn(g.piece, t.box, t.parts)
                from += g
            }
        }
        if (drawn.isEmpty()) return out
        fun x(v: Double) = (v * k + shift.x) * SCALE
        fun y(v: Double) = (v * k + shift.y) * SCALE
        val walls = layout.walls.map { Side(it.start.x, it.start.y, it.end.x, it.end.y, it.thickness ?: 0.0) }
        val plan = Around().apply { layout.corners.forEach(::add) }.box()!!.let { val m = 2 * SCALE; Bounds(it.minX - m, it.minY - m, it.maxX + m, it.maxY + m) }
        val replaced = mutableListOf<Bounds>()
        for (p in once(drawn)) {
            val feet = p.box.longest * k
            val box = Bounds(x(p.box.minX), y(p.box.minY), x(p.box.maxX), y(p.box.maxY))
            if (feet < 0.4 || feet > 16 || !plan.contains((box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2) || p.piece == Marked.AS_DRAWN) continue
            val id = p.piece ?: guess(p.box, p.strokes, d, k) ?: continue
            val at = place(id, box, walls, SCALE) ?: continue
            fun round(v: Double) = jsRound(v * 100) / 100
            out.items += Item(Plan.newId("furniture"), id, furnitureTitle(id), round(at.x), round(at.y), round(at.width), round(at.height), at.rotation)
            out.strokes += p.strokes; out.arcs += p.arcs; out.curves += p.curves
            replaced += p.box
        }
        // Specks too small to be anything go with what they're on.
        if (replaced.isNotEmpty()) {
            fun on(x: Double, y: Double) = replaced.any { it.contains(x, y) }
            val small = 0.4 / k
            for (g in from + layers.filter { it.of == Layer.Of.HATCH }) {
                val sides = g.things.filter { it.walls }.flatMap { it.parts.strokes }.toSet()
                for (i in g.parts.strokes) { val s = d.strokes[i]; if (i !in sides && s.length < small && on(s.x1, s.y1) && on(s.x2, s.y2)) out.strokes += i }
                for (i in g.parts.arcs) { val a = d.arcs[i]; if (a.r < small && on(a.cx, a.cy)) out.arcs += i }
                for (i in g.parts.curves) { val c = d.curves[i]; if (hypot(c.x3 - c.x0, c.y3 - c.y0) < small && on(c.x0, c.y0) && on(c.x3, c.y3)) out.curves += i }
            }
        }
        return out
    }

    /** Pieces drawn twice, filled and outlined, are one. */
    private fun once(list: List<Drawn>): List<Drawn> {
        val out = mutableListOf<Drawn>()
        for (p in list.sortedByDescending { it.area }) {
            val host = out.firstOrNull { q ->
                val x = min(p.box.maxX, q.box.maxX) - max(p.box.minX, q.box.minX)
                val y = min(p.box.maxY, q.box.maxY) - max(p.box.minY, q.box.minY)
                x > 0 && y > 0 && x * y / p.area > 0.6 && (q.area <= p.area * 2.5 || q.piece != null && q.piece == p.piece)
            }
            if (host == null) { out += p; continue }
            host.strokes += p.strokes; host.arcs += p.arcs; host.curves += p.curves
            host.piece = host.piece ?: p.piece
        }
        return out
    }
}

/** "queen-bed" → "Queen Bed" */
internal fun furnitureTitle(id: String) = PlanCatalog.furniture.find { it.id == id }?.name ?: id.split('-').joinToString(" ") { it.replaceFirstChar(Char::uppercase) }
