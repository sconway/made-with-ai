package app.decorait.core.plan.read

import app.decorait.core.design.Shop
import app.decorait.core.plan.Corner
import app.decorait.core.plan.PlanPath
import app.decorait.core.plan.PlanShape
import app.decorait.core.plan.PlanText
import app.decorait.core.plan.SCALE
import app.decorait.core.plan.jsRound
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.asin
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.math.tan

/** A file that's been read, and what each part of it is taken for so far. */
internal class Reading(
    val file: String, val drawing: Drawing, val layers: List<Layer>, val things: List<Thing>, var names: List<RoomName>,
    var scale: PlanScale, /** In feet. */ var size: Pair<Double, Double>?, val warnings: List<String>,
) {
    /** Words that say nothing about the rooms; null: the plain numbers. */
    var unneeded: Set<Int>? = null

    /** To work from while they change this one. */
    fun copy(): Reading {
        val copied = layers.map(Layer::copy)
        return Reading(file, drawing, copied, copied.flatMap { it.things }, names, scale, size, warnings).also { it.unneeded = unneeded }
    }

    /** The plan is [feet] across, or down. */
    fun resize(across: Boolean, feet: Double) {
        val now = size ?: return
        val was = if (across) now.first else now.second
        if (was <= 0 || feet <= 0) return
        val by = feet / was
        scale = PlanScale(scale.feetPerUnit * by, "size you entered", Sure.HIGH)
        size = tenth(now.first * by) to tenth(now.second * by)
    }

    companion object {
        /** @param name the file's */
        fun of(name: String, d: Drawing): Reading {
            val rough = d.scale()
            d.markHatching(rough.feetPerUnit)
            val flights = d.stairs(rough.feetPerUnit)
            val report = Rebuild(d, stairs = flights.flatMap { it.strokes }.toSet(), scale = rough).layout().report
            val k = report.scale.feetPerUnit
            val layers = d.layers(k, report.wallStrokes, flights)
            val things = d.split(layers, k, report.wallStrokes)
            return Reading(
                name, d, layers, things, report.names.map { RoomName(it, d.texts[it].text) }, report.scale, measure(d, report),
                report.warnings + if (d.pages > 1) listOf("Imported page ${d.page} of ${d.pages}.") else emptyList(),
            )
        }

        /** To the outsides of the walls, or of everything. */
        private fun measure(d: Drawing, report: Report): Pair<Double, Double>? {
            val k = report.scale.feetPerUnit
            val near = report.box?.let { Bounds(it.minX - 1.5, it.minY - 1.5, it.maxX + 1.5, it.maxY + 1.5) }
            val sides = report.wallStrokes.map(d.strokes::get).filter { near != null && near.contains(it.x1 * k, it.y1 * k) && near.contains(it.x2 * k, it.y2 * k) }
            val b = Around().apply { for (s in if (sides.size >= 4) sides else d.strokes) { add(s.x1, s.y1); add(s.x2, s.y2) } }.box() ?: return null
            return tenth(b.width * k) to tenth(b.height * k)
        }
    }

    /** What's kept of the drawing, under the plan. */
    class Under(val svg: String, val x: Double, val y: Double, val width: Double, val height: Double) { val dataUrl get() = UNDERLAY + Shop.encoded(svg) }
    class Built(val layout: Layout, val under: Under?)

    /** The plan as it now stands. @param drawn false: only to count what's in it */
    fun build(drawn: Boolean = true): Built {
        val d = drawing
        val strokeRole = arrayOfNulls<Role>(d.strokes.size); val strokeKind = arrayOfNulls<PartKind>(d.strokes.size); val strokeOf = arrayOfNulls<Layer>(d.strokes.size)
        val arcRole = arrayOfNulls<Role>(d.arcs.size); val arcKind = arrayOfNulls<PartKind>(d.arcs.size); val arcOf = arrayOfNulls<Layer>(d.arcs.size)
        val curveKind = arrayOfNulls<PartKind>(d.curves.size); val curveOf = arrayOfNulls<Layer>(d.curves.size)
        val textOf = arrayOfNulls<Layer>(d.texts.size)
        val sure = BooleanArray(d.arcs.size)
        for (g in layers) {
            fun mark(p: Parts, kind: PartKind, chosen: Boolean) {
                val role = if (g.shown) kind.role else Role.IGNORE
                for (i in p.strokes) { strokeRole[i] = role; strokeKind[i] = kind; strokeOf[i] = g }
                for (i in p.arcs) { arcRole[i] = role; arcKind[i] = kind; arcOf[i] = g; sure[i] = chosen }
                for (i in p.curves) { curveKind[i] = kind; curveOf[i] = g }
            }
            mark(g.parts, g.kind, g.chosen)
            for (i in g.texts) textOf[i] = g
            for (t in g.things) t.kind?.let { mark(t.parts, it, t.chosen) }
        }
        fun any(kind: PartKind) = strokeKind.indices.any { strokeKind[it] == kind && strokeOf[it]!!.shown } || arcKind.indices.any { arcKind[it] == kind && arcOf[it]!!.shown }

        val converted = HashSet<Layer>()
        val pieces = HashMap<String, String?>()
        for (g in layers) {
            if (g.of != Layer.Of.BLOCK) continue
            val furniture = g.shown && g.kind == PartKind.FURNITURE && g.piece != Marked.AS_DRAWN
            pieces[g.name] = if (furniture) g.piece.orEmpty() else null
            if (furniture && (g.piece != null || furnitureNamed(g.name) != null)) converted += g
        }
        val layout = Rebuild(
            d, Said(strokeRole.map { it ?: Role.IGNORE }, arcRole.map { it ?: Role.IGNORE }, sure.asList()),
            pointedOut = any(PartKind.DOOR) || any(PartKind.WINDOW), names = names, piece = { if (it in pieces) pieces[it] else "" },
            // Found once, on the whole drawing.
            scale = PlanScale(scale.feetPerUnit, "file units", Sure.HIGH),
        ).layout()
        val made = Furnish.from(d, layers, scale.feetPerUnit, layout)
        layout.furniture += made.items
        layout.report.furniture += made.items.size
        if (!drawn) return Built(layout, null)

        val stairs = layout.report.stairs > 0
        fun kept(g: Layer?, kind: PartKind?) = g != null && g.shown && g !in converted && kind != PartKind.ANNOTATION && !(stairs && kind == PartKind.STAIRS)
        val named = names.map { it.text }.toSet()
        val dull = unneeded ?: d.texts.indices.filter { justNumbers(d.texts[it].text) }.toSet()
        return Built(layout, under(
            layout,
            d.strokes.filterIndexed { i, _ -> i !in made.strokes && kept(strokeOf[i], strokeKind[i]) }, d.arcs.filterIndexed { i, _ -> i !in made.arcs && kept(arcOf[i], arcKind[i]) },
            d.curves.filterIndexed { i, _ -> i !in made.curves && kept(curveOf[i], curveKind[i]) }, d.texts.filterIndexed { i, _ -> kept(textOf[i], textOf[i]?.kind) && i !in named && i !in dull },
        ))
    }

    private fun under(layout: Layout, strokes: List<Stroke>, arcs: List<Arc>, curves: List<Curve>, texts: List<Lettering>): Under? {
        val k = scale.feetPerUnit
        val shift = layout.report.shift
        fun x(v: Double) = (v * k + (shift?.x ?: 0.0)) * SCALE
        fun y(v: Double) = (v * k + (shift?.y ?: 0.0)) * SCALE
        fun n(v: Double) = plain(tenth(v)).let { if (it == "-0") "0" else it }
        // Other drawings on the sheet stay out.
        val crop = Around().apply { layout.corners.forEach(::add) }.box()?.let { Bounds(it.minX - 600, it.minY - 600, it.maxX + 600, it.maxY + 600) }
        fun inside(x: Double, y: Double) = crop == null || crop.contains(x, y)
        val all = Around()
        val lines = StringBuilder(); val fills = StringBuilder(); val words = StringBuilder()
        for (s in strokes) {
            val x1 = x(s.x1); val y1 = y(s.y1); val x2 = x(s.x2); val y2 = y(s.y2)
            if (!inside(x1, y1) && !inside(x2, y2)) continue
            (if (s.filled) fills else lines).append("M${n(x1)} ${n(y1)}L${n(x2)} ${n(y2)}")
            all.add(x1, y1); all.add(x2, y2)
        }
        for (a in arcs) {
            val sx = x(a.sx); val sy = y(a.sy); val ex = x(a.ex); val ey = y(a.ey); val mx = x(a.mx); val my = y(a.my)
            if (!inside(sx, sy) && !inside(ex, ey) || hypot(ex - sx, ey - sy) < 0.01) continue
            val r = abs(x(a.cx + a.r) - x(a.cx))
            val large = if (hypot(mx - (sx + ex) / 2, my - (sy + ey) / 2) > r) 1 else 0
            val sweep = if ((mx - sx) * (ey - sy) - (my - sy) * (ex - sx) > 0) 1 else 0
            lines.append("M${n(sx)} ${n(sy)}A${n(r)} ${n(r)} 0 $large $sweep ${n(ex)} ${n(ey)}")
            all.add(sx, sy); all.add(ex, ey); all.add(mx, my)
        }
        for (c in curves) {
            val x0 = x(c.x0); val y0 = y(c.y0); val x3 = x(c.x3); val y3 = y(c.y3)
            if (!inside(x0, y0)) continue
            lines.append("M${n(x0)} ${n(y0)}C${n(x(c.x1))} ${n(y(c.y1))} ${n(x(c.x2))} ${n(y(c.y2))} ${n(x3)} ${n(y3)}")
            all.add(x0, y0); all.add(x3, y3)
        }
        for (t in texts) {
            val tx = x(t.x); val ty = y(t.y)
            if (!inside(tx, ty)) continue
            val turn = if (t.rotation != 0.0) " transform=\"rotate(${plain(t.rotation)} ${n(tx)} ${n(ty)})\"" else ""
            words.append("<text x=\"${n(tx)}\" y=\"${n(ty)}\" font-size=\"${n(max(4.0, abs(y(t.y + t.height) - ty)))}\"$turn>${escaped(t.text)}</text>")
            all.add(tx, ty)
        }
        val b = all.box()?.let { Bounds(it.minX - 10, it.minY - 10, it.maxX + 10, it.maxY + 10) } ?: return null
        val w = n(b.width); val h = n(b.height)
        return Under(buildString {
            append("<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"${n(b.minX)} ${n(b.minY)} $w $h\" width=\"$w\" height=\"$h\">")
            if (fills.isNotEmpty()) append("<path d=\"$fills\" fill=\"none\" stroke=\"#8a8f98\" stroke-width=\"1.2\" stroke-linecap=\"round\"/>")
            if (lines.isNotEmpty()) append("<path d=\"$lines\" fill=\"none\" stroke=\"#4b5058\" stroke-width=\"1.2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/>")
            if (words.isNotEmpty()) append("<g font-family=\"sans-serif\" fill=\"#4b5058\" text-anchor=\"middle\" dominant-baseline=\"middle\">$words</g>")
            append("</svg>")
        }, b.minX, b.minY, b.width, b.height)
    }

    private fun escaped(s: String) = s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;").replace("'", "&apos;")
}

internal const val UNDERLAY = "data:image/svg+xml;charset=utf-8,"

/** Reads back a drawing kept by [Reading.build], from here or the web. Other SVG files are pictures this can't draw: null. */
internal object Underlay {
    /** In a box of its own: [x], [y], [width] and [height] are the part of it that's shown. */
    class Kept(val shapes: List<PlanShape>, val x: Double, val y: Double, val width: Double, val height: Double) { /** As it was last placed. */ var last: Pair<List<Double>, List<PlanShape>>? = null }

    private val HEAD = Regex("^<svg xmlns=\"http://www\\.w3\\.org/2000/svg\" viewBox=\"([-\\d.]+) ([-\\d.]+) ([-\\d.]+) ([-\\d.]+)\" width=\"[\\d.]+\" height=\"[\\d.]+\">")
    private val PATH = Regex("<path d=\"([^\"]*)\" fill=\"none\" stroke=\"#([0-9a-f]{6})\" stroke-width=\"([\\d.]+)\"[^>]*/>")
    private val TEXT = Regex("<text x=\"([-\\d.]+)\" y=\"([-\\d.]+)\" font-size=\"([\\d.]+)\"(?: transform=\"rotate\\(([-\\d.]+) [^)]*\\)\")?>([^<]*)</text>")
    private const val INK = 0xFF4B5058

    fun read(dataUrl: String): Kept? {
        if (!dataUrl.startsWith(UNDERLAY)) return null
        val svg = decoded(dataUrl.substring(UNDERLAY.length))
        val head = HEAD.find(svg)?.groupValues?.drop(1)?.map { it.toDoubleOrNull() ?: return null } ?: return null
        val shapes = mutableListOf<PlanShape>()
        for (m in PATH.findAll(svg)) shapes += PlanPath(steps(m.groupValues[1]) ?: return null, null, 0xFF000000 or m.groupValues[2].toLong(16), m.groupValues[3].toDoubleOrNull() ?: 1.2, emptyList(), true)
        for (m in TEXT.findAll(svg)) {
            val (x, y, size, turn, words) = m.destructured
            shapes += PlanText(words.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&"), x.toDoubleOrNull() ?: continue, y.toDoubleOrNull() ?: continue, size.toDoubleOrNull() ?: continue, INK, false, 0.5, turn.toDoubleOrNull() ?: 0.0, null)
        }
        return Kept(shapes, head[0], head[1], head[2], head[3]).takeIf { shapes.isNotEmpty() && it.width > 0 && it.height > 0 }
    }

    /** [Kept] moved and stretched to where it is on the plan. */
    fun placed(k: Kept, x: Double, y: Double, width: Double, height: Double, opacity: Double): List<PlanShape> {
        val where = listOf(x, y, width, height, opacity)
        k.last?.takeIf { it.first == where }?.let { return it.second }
        val sx = width / k.width
        val sy = height / k.height
        val dx = x - k.x * sx
        val dy = y - k.y * sy
        fun faded(c: Long) = (c and 0xFFFFFF) or (jsRound(255 * opacity.coerceIn(0.0, 1.0)).toLong() shl 24)
        return k.shapes.map { s ->
            when (s) {
                is PlanPath -> {
                    val out = s.steps.copyOf()
                    var i = 0
                    while (i < out.size) {
                        val points = when (out[i].toInt()) { 0, 1 -> 1; 2 -> 2; 3 -> 3; else -> 0 }
                        for (p in 0 until points) { out[i + 1 + p * 2] = out[i + 1 + p * 2] * sx + dx; out[i + 2 + p * 2] = out[i + 2 + p * 2] * sy + dy }
                        i += 1 + points * 2
                    }
                    PlanPath(out, null, faded(s.stroke!!), s.width * min(sx, sy), s.dash, s.round)
                }
                is PlanText -> PlanText(s.text, s.x * sx + dx, s.y * sy + dy, s.size * min(sx, sy), faded(s.color), s.bold, s.align, s.turn, s.behind)
                else -> s
            }
        }.also { k.last = where to it }
    }

    private fun decoded(s: String): String {
        val out = ByteArray(s.length * 3)
        var n = 0
        var i = 0
        while (i < s.length) {
            val code = if (s[i] == '%' && i + 2 < s.length) s.substring(i + 1, i + 3).toIntOrNull(16) else null
            if (code != null) { out[n++] = code.toByte(); i += 3 } else { for (b in s[i].toString().encodeToByteArray()) out[n++] = b; i++ }
        }
        return out.decodeToString(0, n)
    }

    /** M, L, C and A, which is all there is. */
    private fun steps(d: String): DoubleArray? {
        val out = ArrayList<Double>()
        var i = 0
        var x = 0.0
        var y = 0.0
        val n = DoubleArray(7)
        while (i < d.length) {
            val c = d[i++]
            val many = when (c) { 'M', 'L' -> 2; 'C' -> 6; 'A' -> 7; else -> return null }
            for (j in 0 until many) {
                while (i < d.length && d[i] == ' ') i++
                val from = i
                while (i < d.length && (d[i] in '0'..'9' || d[i] == '.' || d[i] == '-')) i++
                n[j] = d.substring(from, i).toDoubleOrNull() ?: return null
            }
            when (c) {
                'M' -> { out += 0.0; out += n[0]; out += n[1] }
                'L' -> { out += 1.0; out += n[0]; out += n[1] }
                'C' -> { out += 3.0; for (j in 0..5) out += n[j] }
                else -> arc(out, x, y, n[0], n[3] != 0.0, n[4] != 0.0, n[5], n[6])
            }
            x = n[many - 2]
            y = n[many - 1]
        }
        return out.toDoubleArray()
    }

    /** A circle's arc between two points, as curves. */
    internal fun arc(out: MutableList<Double>, x1: Double, y1: Double, radius: Double, large: Boolean, clockwise: Boolean, x2: Double, y2: Double) {
        val dx = (x2 - x1) / 2
        val dy = (y2 - y1) / 2
        val half = hypot(dx, dy)
        if (half < 1e-9) return
        val r = max(radius, half)
        val h = sqrt(max(0.0, r * r - half * half)) * if (large == clockwise) -1 else 1
        val cx = x1 + dx - dy / half * h
        val cy = y1 + dy + dx / half * h
        val from = atan2(y1 - cy, x1 - cx)
        val short = 2 * asin((half / r).coerceAtMost(1.0))
        val sweep = if (large) 2 * PI - short else short
        val turn = if (clockwise) sweep else -sweep
        val parts = max(1, ceil(abs(turn) / (PI / 2) - 1e-9).toInt())
        val by = turn / parts
        val k = 4.0 / 3 * tan(by / 4) * r
        for (i in 0 until parts) {
            val a = from + i * by
            val b = a + by
            out += 3.0
            out += cx + r * cos(a) - k * sin(a); out += cy + r * sin(a) + k * cos(a)
            out += cx + r * cos(b) + k * sin(b); out += cy + r * sin(b) - k * cos(b)
            if (i == parts - 1) { out += x2; out += y2 } else { out += cx + r * cos(b); out += cy + r * sin(b) }
        }
    }
}
