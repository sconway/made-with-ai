package app.decorait.core.plan.read

import app.decorait.core.plan.Pt
import app.decorait.core.plan.jsRound
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.sign
import kotlin.math.sin

/** Reads a DXF file: pairs of lines, a code and its value. Blocks are drawn where they're put. */
internal object Dxf {
    private class Part(val type: String) {
        var layer = ""
        var shown = true
        var onPaper = false
        var name = ""
        var text = ""
        /** By code; a point is under its x's code. */
        val numbers = HashMap<Int, Double>()
        val points = HashMap<Int, Pt>()
        var corners: MutableList<Vertex> = mutableListOf()
        var fits: MutableList<Pt> = mutableListOf()
        fun n(code: Int) = numbers[code]
        fun whole(code: Int) = numbers[code]?.toInt() ?: 0
    }
    private class Vertex(val x: Double, var y: Double = 0.0, var bulge: Double = 0.0) { val at get() = Pt(x, y) }
    private class Block(val name: String, val base: Pt, val parts: List<Part>) { var measured = false; var box: Bounds? = null }

    private class Pairs(text: String) {
        private val lines = text.lineSequence().iterator()
        var code = 0; private set
        var value = ""; private set
        init { next() }
        val done get() = code == END
        fun next() {
            if (code == END) return
            val c = if (lines.hasNext()) lines.next().trim() else null
            code = if (c == null || !lines.hasNext()) END else c.toIntOrNull() ?: throw UnreadablePlan(BAD)
            value = if (code == END) "" else lines.next().trim()
            if (code == 0 && value == "EOF") code = END
        }
        fun at(name: String) = code == 0 && value == name
        val number get() = value.toDoubleOrNull() ?: 0.0
    }

    fun read(text: String): Drawing {
        val p = Pairs(text.removePrefix("\uFEFF"))
        val hidden = HashSet<String>()
        val blocks = HashMap<String, Block>()
        var parts: List<Part> = emptyList()
        var units: Int? = null
        var sections = 0
        while (!p.done) {
            if (!p.at("SECTION")) { p.next(); continue }
            p.next()
            sections++
            val section = p.value
            p.next()
            when (section) {
                "HEADER" -> {
                    var name = ""
                    while (!p.done && !p.at("ENDSEC")) { if (p.code == 9) name = p.value else if (name == "\$INSUNITS") units = p.value.toIntOrNull(); p.next() }
                }
                "TABLES" -> layers(p, hidden)
                "BLOCKS" -> while (!p.done && !p.at("ENDSEC")) if (p.at("BLOCK")) block(p).let { if (it.name.isNotEmpty()) blocks[it.name] = it } else p.next()
                "ENTITIES" -> parts = parts(p, "ENDSEC")
            }
        }
        if (sections == 0) throw UnreadablePlan(BAD)
        val model = parts.filter { !it.onPaper }
        return Exploded(blocks, hidden).apply { walk(model.ifEmpty { parts }, Matrix(1.0, 0.0, 0.0, -1.0, 0.0, 0.0), null, 0, null, null) }
            .run { Drawing(strokes, arcs, emptyList(), texts, placements, FEET[units], pdf = false) }
    }

    private fun layers(p: Pairs, hidden: MutableSet<String>) {
        var table = ""
        while (!p.done && !p.at("ENDSEC")) {
            if (p.at("TABLE")) { p.next(); table = p.value; p.next(); continue }
            if (table != "LAYER" || !p.at("LAYER")) { p.next(); continue }
            p.next()
            var name = ""
            var off = false
            while (!p.done && p.code != 0) {
                when (p.code) { 2 -> name = p.value; 62 -> if (p.number < 0) off = true; 70 -> if (p.number.toInt() and 3 != 0) off = true }
                p.next()
            }
            if (off) hidden += name
        }
    }

    private fun block(p: Pairs): Block {
        p.next()
        var name = ""
        var x = 0.0
        var y = 0.0
        while (!p.done && p.code != 0) { when (p.code) { 2 -> name = p.value; 10 -> x = p.number; 20 -> y = p.number }; p.next() }
        return Block(name, Pt(x, y), parts(p, "ENDBLK"))
    }

    private fun parts(p: Pairs, end: String): List<Part> {
        val out = mutableListOf<Part>()
        while (!p.done && !p.at(end)) {
            if (p.code != 0) { p.next(); continue }
            val type = p.value
            p.next()
            if (type !in KNOWN) continue
            val part = Part(type)
            while (!p.done && p.code != 0 && p.code != 101) { read(part, p); p.next() }
            while (!p.done && p.code != 0) p.next() // newer files repeat a note's settings after a 101
            if (type == "POLYLINE") {
                part.corners.clear()
                while (p.at("VERTEX")) {
                    p.next()
                    var x = 0.0; var y = 0.0; var bulge = 0.0
                    while (!p.done && p.code != 0) { when (p.code) { 10 -> x = p.number; 20 -> y = p.number; 42 -> bulge = p.number }; p.next() }
                    part.corners += Vertex(x, y, bulge)
                }
            }
            out += part
        }
        return out
    }

    private fun read(part: Part, p: Pairs) {
        val c = p.code
        when {
            c == 8 -> part.layer = p.value
            c == 60 -> part.shown = p.number == 0.0
            c == 67 -> part.onPaper = p.number != 0.0
            c == 2 -> part.name = p.value
            c == 1 -> part.text = if (part.type == "MTEXT") part.text + p.value else p.value
            c == 3 -> if (part.type == "MTEXT") part.text += p.value
            part.type == "LWPOLYLINE" && c == 10 -> part.corners += Vertex(p.number)
            part.type == "LWPOLYLINE" && c == 20 -> part.corners.lastOrNull()?.y = p.number
            part.type == "LWPOLYLINE" && c == 42 -> part.corners.lastOrNull()?.bulge = p.number
            part.type == "SPLINE" && c == 10 -> part.corners += Vertex(p.number)
            part.type == "SPLINE" && c == 20 -> part.corners.lastOrNull()?.y = p.number
            part.type == "SPLINE" && c == 11 -> part.fits += Pt(p.number, 0.0)
            part.type == "SPLINE" && c == 21 -> part.fits.removeLastOrNull()?.let { part.fits += Pt(it.x, p.number) }
            c in 10..13 -> part.points[c] = Pt(p.number, part.points[c]?.y ?: 0.0)
            c in 20..23 -> part.points[c - 10] = Pt(part.points[c - 10]?.x ?: 0.0, p.number)
            c in 38..79 -> part.numbers[c] = p.number
        }
    }

    private class Exploded(private val blocks: Map<String, Block>, private val hidden: Set<String>) {
        val strokes = mutableListOf<Stroke>()
        val arcs = mutableListOf<Arc>()
        val texts = mutableListOf<Lettering>()
        val placements = mutableListOf<Placement>()

        fun walk(parts: List<Part>, m: Matrix, within: String?, depth: Int, size: Double?, block: String?) {
            if (depth > 12) return
            for (e in parts) {
                if (!e.shown) continue
                val layer = e.layer.ifEmpty { "0" }.let { if (it == "0" && within != null) within else it }
                if (layer in hidden) continue
                if (strokes.size + arcs.size > MOST) throw UnreadablePlan("This drawing has too much in it to open on a phone. In your CAD app, save only the floor plan as its own DXF file, or import it on the website.")
                fun line(a: Pt, b: Pt, width: Double = 0.0, filled: Boolean = false, bent: Boolean = false) {
                    val p = m(a)
                    val q = m(b)
                    strokes += Stroke(p.x, p.y, q.x, q.y, layer, width, filled, block = if (size != null) block else null, blockSize = size, bent = bent)
                }
                fun arc(c: Pt, r: Double, from: Double, to: Double, circle: Boolean = false) {
                    var sweep = to - from
                    while (sweep <= 0) sweep += PI * 2
                    fun on(angle: Double) = m(c.x + r * cos(angle), c.y + r * sin(angle))
                    val at = m(c)
                    val s = on(from)
                    val end = on(from + sweep)
                    val mid = on(from + sweep / 2)
                    arcs += Arc(at.x, at.y, r * m.scale, s.x, s.y, end.x, end.y, mid.x, mid.y, layer, block, circle)
                }
                when (e.type) {
                    "LINE" -> { val a = e.points[10]; val b = e.points[11]; if (a != null && b != null) line(a, b) }
                    "LWPOLYLINE", "POLYLINE" -> {
                        val v = e.corners
                        val flags = e.whole(70)
                        if (e.type == "POLYLINE" && flags and (16 or 64) != 0) continue
                        val width = if (e.type == "LWPOLYLINE") (e.n(43) ?: 0.0) * m.scale else 0.0
                        for (i in 0 until if (flags and 1 != 0) v.size else v.size - 1) {
                            val p = v[i]
                            val q = v[(i + 1) % v.size]
                            if (p.bulge == 0.0) line(p.at, q.at, width) else bulge(p.at, q.at, p.bulge)?.let { (c, r, a) -> arc(c, r, a.first, a.second) }
                        }
                    }
                    "SOLID" -> {
                        val at = (10..13).mapNotNull { e.points[it] }
                        val order = if (at.size == 4) listOf(at[0], at[1], at[3], at[2]) else at
                        for (i in order.indices) line(order[i], order[(i + 1) % order.size], filled = true)
                    }
                    "ARC" -> { val c = e.points[10]; val r = e.n(40); if (c != null && r != null) arc(c, r, (e.n(50) ?: 0.0) * DEG, (e.n(51) ?: 0.0) * DEG) }
                    "CIRCLE" -> { val c = e.points[10]; val r = e.n(40) ?: 0.0; if (c != null && r > 0) { arc(c, r, 0.0, PI, true); arc(c, r, PI, PI * 2, true) } }
                    "SPLINE", "ELLIPSE" -> for ((a, b) in curve(e).zipWithNext()) line(a, b, bent = true)
                    "TEXT" -> {
                        val aligned = e.whole(72) != 0 || e.whole(73) != 0
                        val at = (if (aligned) e.points[11] else null) ?: e.points[10]
                        if (at == null || e.text.isEmpty()) continue
                        val tall = e.n(40)?.takeIf { it != 0.0 } ?: 1.0
                        val words = tidy(e.text)
                        val a = (e.n(50) ?: 0.0) * DEG
                        val across = words.length * tall * 0.3
                        val middle = if (aligned) at else Pt(at.x + cos(a) * across - sin(a) * tall / 2, at.y + sin(a) * across + cos(a) * tall / 2)
                        m(middle).let { texts += Lettering(it.x, it.y, words, tall * m.scale, layer, turn(m, e.n(50) ?: 0.0)) }
                    }
                    "MTEXT" -> {
                        val at = e.points[10]
                        if (at == null || e.text.isEmpty()) continue
                        val tall = (e.n(40)?.takeIf { it != 0.0 } ?: 1.0) * m.scale
                        val words = tidy(e.text)
                        // From the corner or side it hangs from to its middle.
                        val hung = (e.whole(71).takeIf { it != 0 } ?: 1) - 1
                        val half = words.length * tall * 0.3
                        val p = m(at)
                        texts += Lettering(p.x + when (hung % 3) { 0 -> half; 2 -> -half; else -> 0.0 }, p.y + when (hung / 3) { 0 -> tall / 2; 2 -> -tall / 2; else -> 0.0 }, words, tall, layer, turn(m, e.n(50) ?: 0.0))
                    }
                    "INSERT" -> {
                        val b = blocks[e.name] ?: continue
                        val at = e.points[10] ?: Pt(0.0, 0.0)
                        for (col in 0 until max(1, e.whole(70))) for (row in 0 until max(1, e.whole(71))) {
                            val im = m * placed(e, b, Pt(at.x + col * (e.n(44) ?: 0.0), at.y + row * (e.n(45) ?: 0.0)))
                            val box = measure(b)
                            if (box != null && depth == 0) {
                                val c = im((box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2)
                                placements += Placement(e.name, layer, c.x, c.y, box.width * abs(e.n(41) ?: 1.0) * m.scale, box.height * abs(e.n(42) ?: 1.0) * m.scale, -(e.n(50) ?: 0.0))
                            }
                            walk(b.parts, im, layer, depth + 1, size ?: box?.let { it.longest * im.scale }, block ?: e.name)
                        }
                    }
                }
            }
        }

        private fun placed(e: Part, b: Block, at: Pt): Matrix {
            val a = (e.n(50) ?: 0.0) * DEG
            return Matrix(1.0, 0.0, 0.0, 1.0, at.x, at.y) * Matrix(cos(a), sin(a), -sin(a), cos(a), 0.0, 0.0) * Matrix(e.n(41) ?: 1.0, 0.0, 0.0, e.n(42) ?: 1.0, 0.0, 0.0) * Matrix(1.0, 0.0, 0.0, 1.0, -b.base.x, -b.base.y)
        }

        private fun measure(b: Block, depth: Int = 0): Bounds? {
            if (b.measured) return b.box
            val all = Around()
            for (e in b.parts) when (e.type) {
                "LINE" -> { val p = e.points[10]; val q = e.points[11]; p?.let(all::add); q?.let(all::add) }
                "LWPOLYLINE", "POLYLINE" -> e.corners.forEach { all.add(it.x, it.y) }
                "ARC", "CIRCLE" -> e.points[10]?.let { c -> val r = e.n(40) ?: 0.0; all.add(c.x - r, c.y - r); all.add(c.x + r, c.y + r) }
                "SOLID" -> (10..13).forEach { i -> e.points[i]?.let(all::add) }
                "INSERT" -> if (depth < 6) blocks[e.name]?.let { inner ->
                    val box = measure(inner, depth + 1) ?: return@let
                    val m = placed(e, inner, e.points[10] ?: Pt(0.0, 0.0))
                    for (x in listOf(box.minX, box.maxX)) for (y in listOf(box.minY, box.maxY)) all.add(m(x, y))
                }
            }
            b.measured = true
            b.box = all.box()
            return b.box
        }
    }

    /** Where the arc's middle is, how big it is, and from which angle to which. */
    private fun bulge(p: Pt, q: Pt, bulge: Double): Triple<Pt, Double, Pair<Double, Double>>? {
        val theta = 4 * atan(bulge)
        val chord = hypot(q.x - p.x, q.y - p.y)
        if (chord < 1e-9) return null
        val r = abs(chord / (2 * sin(theta / 2)))
        val h = r * cos(theta / 2) * sign(bulge)
        val c = Pt((p.x + q.x) / 2 - (q.y - p.y) / chord * h, (p.y + q.y) / 2 + (q.x - p.x) / chord * h)
        val a = atan2(p.y - c.y, p.x - c.x)
        val b = atan2(q.y - c.y, q.x - c.x)
        return Triple(c, r, if (bulge < 0) b to a else a to b)
    }

    private fun curve(e: Part): List<Pt> {
        if (e.type == "SPLINE") return if (e.fits.size > 1) e.fits else e.corners.map { it.at }
        val c = e.points[10] ?: return emptyList()
        val a = e.points[11] ?: return emptyList()
        val flat = e.n(40)?.takeIf { it != 0.0 } ?: 1.0
        val from = e.n(41) ?: 0.0
        var to = e.n(42) ?: (PI * 2)
        while (to <= from) to += PI * 2
        val n = max(8, ceil((to - from) / (PI * 2) * 48).toInt())
        return (0..n).map { val t = from + (to - from) * it / n; Pt(c.x + a.x * cos(t) - a.y * flat * sin(t), c.y + a.y * cos(t) + a.x * flat * sin(t)) }
    }

    /** Degrees clockwise on the page. */
    private fun turn(m: Matrix, degrees: Double): Double {
        val a = degrees * DEG
        return jsRound(atan2(m.b * cos(a) + m.d * sin(a), m.a * cos(a) + m.c * sin(a)) * 180 / PI * 10) / 10
    }

    /** Without the marks for fonts, colors and new lines. */
    private fun tidy(s: String) = s.replace("\\P", " ").replace(Regex("\\\\[A-Za-z][^;\\\\\\{\\}]*;"), "").replace(Regex("\\\\[~LlOoKk]"), "").replace(Regex("[\\{\\}]"), "")
        .replace(Regex("%%[cdp]", RegexOption.IGNORE_CASE), "").replace(Regex("\\s+"), " ").trim()

    private const val END = Int.MIN_VALUE
    private const val MOST = 400_000
    const val BAD = "Could not read this DXF file."
    private val KNOWN = setOf("LINE", "LWPOLYLINE", "POLYLINE", "SOLID", "ARC", "CIRCLE", "SPLINE", "ELLIPSE", "TEXT", "MTEXT", "INSERT")
    /** Inches, feet, millimetres, centimetres, metres, yards. */
    private val FEET = mapOf<Int?, Double>(1 to 1.0 / 12, 2 to 1.0, 4 to 1 / 304.8, 5 to 1 / 30.48, 6 to 3.28084, 10 to 3.0)
}
