package app.decorait.core.plan.read

import app.decorait.core.plan.Pt
import app.decorait.core.plan.jsRound
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sign

/** Reads the lines, curves and words on a PDF's page: the one with the most lines, in the first ten. Units are points. */
internal object Pdf {
    fun read(data: ByteArray): Drawing {
        val f = PdfFile(data)
        val pages = f.pages
        var best: PdfPage? = null
        var on = 1
        var pictures = false
        pages.take(10).forEachIndexed { i, p ->
            val page = PdfPage(f, p).apply { run() }
            if (page.pictures) pictures = true
            if (best.let { it == null || page.strokes.size > it.strokes.size }) { best = page; on = i + 1 }
        }
        val page = best?.takeIf { it.strokes.size >= 30 }
            ?: throw UnreadablePlan(if (pictures) "This PDF contains a scanned image rather than drawn lines, so it can’t be converted yet. Try exporting a vector PDF or DXF from your CAD app." else "No floor plan lines were found in this PDF.")
        return Drawing(page.strokes, page.arcs, page.curves, page.texts, emptyList(), null, pdf = true, page = on, pages = pages.size)
    }
}

/** How a color is given. */
private sealed class Paint {
    /** From 0 to 1 each. */
    abstract fun rgb(v: List<Double>): List<Double>
    object Gray : Paint() { override fun rgb(v: List<Double>) = (v.firstOrNull() ?: 0.0).let { listOf(it, it, it) } }
    object Rgb : Paint() { override fun rgb(v: List<Double>) = if (v.size < 3) listOf(0.0, 0.0, 0.0) else v.take(3) }
    object Cmyk : Paint() {
        override fun rgb(v: List<Double>): List<Double> {
            if (v.size < 4) return listOf(0.0, 0.0, 0.0)
            val (c, m, y, k) = v.map { it.coerceIn(0.0, 1.0) }
            return listOf(
                255 + c * (-4.387332384609988 * c + 54.48615194189176 * m + 18.82290502165302 * y + 212.25662451639585 * k - 285.2331026137004) + m * (1.7149763477362134 * m - 5.6096736904047315 * y - 17.873870861415444 * k - 5.497006427196366) + y * (-2.5217340131683033 * y - 21.248923337353073 * k + 17.5119270841813) + k * (-21.86122147463605 * k - 189.48180835922747),
                255 + c * (8.841041422036149 * c + 60.118027045597366 * m + 6.871425592049007 * y + 31.159100130055922 * k - 79.2970844816548) + m * (-15.310361306967817 * m + 17.575251261109482 * y + 131.35250912493976 * k - 190.9453302588951) + y * (4.444339102852739 * y + 9.8632861493405 * k - 24.86741582555878) + k * (-20.737325471181034 * k - 187.80453709719578),
                255 + c * (0.8842522430003296 * c + 8.078677503112928 * m + 30.89978309703729 * y - 0.23883238689178934 * k - 14.183576799673286) + m * (10.49593273432072 * m + 63.02378494754052 * y + 50.606957656360734 * k - 112.23884253719248) + y * (0.03296041114873217 * y + 115.60384449646641 * k - 193.58209356861505) + k * (-22.33816807309886 * k - 180.12613974708367),
            ).map { it / 255 }
        }
    }
    class Listed(val of: Paint, val parts: Int, val table: ByteArray) : Paint() { override fun rgb(v: List<Double>): List<Double> { val i = max(0, (v.firstOrNull() ?: 0.0).toInt()) * parts; return of.rgb(List(parts) { ((table.getOrNull(i + it)?.toInt() ?: 0) and 255) / 255.0 }) } }
    class Ink(val of: Paint, val mix: (List<Double>) -> List<Double>?) : Paint() { override fun rgb(v: List<Double>) = mix(v)?.let(of::rgb) ?: (1 - (v.maxOrNull() ?: 0.0)).let { listOf(it, it, it) } }
    /** Tiles and shades, which leave the color as it was. */
    object Pattern : Paint() { override fun rgb(v: List<Double>) = listOf(0.0, 0.0, 0.0) }

    fun hex(v: List<Double>) = "#" + rgb(v).joinToString("") { jsRound(it.coerceIn(0.0, 1.0) * 255).toInt().toString(16).padStart(2, '0') }

    companion object {
        fun of(f: PdfFile, v: Any?, named: PdfDict?, depth: Int = 0): Paint {
            val x = f.value(v)
            if (depth > 6) return Gray
            if (x is PdfName) return when (x.name) {
                "DeviceGray", "G", "CalGray" -> Gray
                "DeviceRGB", "RGB", "CalRGB" -> Rgb
                "DeviceCMYK", "CMYK" -> Cmyk
                "Pattern" -> Pattern
                else -> named?.entries?.get(x.name)?.let { of(f, it, null, depth + 1) } ?: Gray
            }
            val l = x as? List<*> ?: return Gray
            fun at(i: Int) = l.getOrNull(i)
            return when (val kind = (f.value(at(0)) as? PdfName)?.name) {
                "ICCBased" -> when ((f.dict(at(1))?.let { f.of(it, "N") } as? Double)?.toInt()) { 1 -> Gray; 4 -> Cmyk; else -> Rgb }
                "Indexed", "I" -> { val base = of(f, at(1), named, depth + 1); Listed(base, if (base is Gray) 1 else if (base is Cmyk) 4 else 3, when (val t = f.value(at(3))) { is ByteArray -> t; is PdfStream -> PdfFilters.bytes(f, t); else -> ByteArray(0) }) }
                "Separation", "DeviceN" -> { val how = f.value(at(3)); Ink(of(f, at(2), named, depth + 1)) { mixed(f, how, it) } }
                "Lab" -> Gray
                else -> if (kind == null) Gray else of(f, PdfName(kind), named, depth + 1)
            }
        }

        /** A PDF function; null for the kinds that are programs. */
        private fun mixed(f: PdfFile, how: Any?, v: List<Double>, depth: Int = 0): List<Double>? {
            val d = f.dict(how) ?: return null
            if (depth > 6) return null
            fun n(k: String) = f.numbers(d.entries[k])
            val domain = n("Domain") ?: return null
            val x = v.mapIndexed { i, a -> if (domain.size > i * 2 + 1) a.coerceIn(min(domain[i * 2], domain[i * 2 + 1]), max(domain[i * 2], domain[i * 2 + 1])) else a }
            when ((f.of(d, "FunctionType") as? Double)?.toInt()) {
                2 -> { val from = n("C0") ?: listOf(0.0); val to = n("C1") ?: listOf(1.0); val by = x[0].pow((f.of(d, "N") as? Double) ?: 1.0); return from.indices.map { from[it] + by * ((to.getOrNull(it) ?: 0.0) - from[it]) } }
                3 -> {
                    val parts = f.list(d.entries["Functions"]) ?: return null
                    val bounds = n("Bounds") ?: return null
                    val encode = n("Encode") ?: return null
                    val i = bounds.count { x[0] >= it }.coerceAtMost(parts.size - 1)
                    val a = if (i == 0) domain[0] else bounds[i - 1]
                    val b = if (i < bounds.size) bounds[i] else domain[1]
                    if (encode.size < i * 2 + 2) return null
                    return mixed(f, parts[i], listOf(if (a == b) encode[i * 2] else encode[i * 2] + (x[0] - a) / (b - a) * (encode[i * 2 + 1] - encode[i * 2])), depth + 1)
                }
                0 -> {
                    // The nearest sample is near enough to tell colors apart.
                    val s = f.value(how) as? PdfStream ?: return null
                    val size = n("Size")?.map { it.toInt() } ?: return null
                    val range = n("Range") ?: return null
                    if ((f.of(d, "BitsPerSample") as? Double)?.toInt() != 8 || size.size > x.size) return null
                    val data = PdfFilters.bytes(f, s)
                    var at = 0
                    var step = 1
                    for (i in size.indices) { at += jsRound((x[i] - domain[i * 2]) / (domain[i * 2 + 1] - domain[i * 2]) * (size[i] - 1)).toInt() * step; step *= size[i] }
                    return List(range.size / 2) { range[it * 2] + ((data.getOrNull(at * (range.size / 2) + it)?.toInt() ?: 0) and 255) / 255.0 * (range[it * 2 + 1] - range[it * 2]) }
                }
            }
            return null
        }
    }
}

internal class PdfPage(private val f: PdfFile, private val page: PdfFile.Page) {
    val strokes = ArrayList<Stroke>()
    val arcs = ArrayList<Arc>()
    val curves = ArrayList<Curve>()
    val texts = ArrayList<Lettering>()
    var pictures = false; private set

    private class State(
        var ctm: Matrix, var width: Double = 1.0, var line: String = "#000000", var fill: String = "#000000", var lineIn: Paint = Paint.Gray, var fillIn: Paint = Paint.Gray, /** In use since a color was last named. */ var lineNamed: Boolean = false, var fillNamed: Boolean = false,
        var font: PdfFont? = null, var fontName: String? = null, var size: Double = 0.0, var rise: Double = 0.0, var stretch: Double = 1.0, var leading: Double = 0.0, var letterGap: Double = 0.0, var wordGap: Double = 0.0, var text: Matrix = Matrix.SAME, var row: Matrix = Matrix.SAME,
    ) {
        fun copy() = State(ctm, width, line, fill, lineIn, fillIn, lineNamed, fillNamed, font, fontName, size, rise, stretch, leading, letterGap, wordGap, text, row)
    }

    private val fonts = HashMap<Any, PdfFont?>()
    /** From the page's own space to one that starts at the top left, y going down. */
    private val view: Matrix = page.view.let { (x1, y1, x2, y2) ->
        val s = page.unit
        when (page.turn) {
            90 -> Matrix(0.0, s, s, 0.0, -y1 * s, -x1 * s)
            180 -> Matrix(-s, 0.0, 0.0, s, x2 * s, -y1 * s)
            270 -> Matrix(0.0, -s, -s, 0.0, y2 * s, x2 * s)
            else -> Matrix(s, 0.0, 0.0, -s, -x1 * s, y2 * s)
        }
    }

    fun run() = run(f.content(page), page.resources, State(Matrix.SAME), 0)

    private fun run(data: ByteArray, resources: PdfDict, start: State, depth: Int) {
        val x = PdfLexer(data)
        val given = ArrayList<Any?>()
        val stack = ArrayList<State>()
        var s = start
        val path = ArrayList<DoubleArray>()
        var at = Pt(0.0, 0.0)
        val words = Words()
        fun within(kind: String) = f.dict(resources.entries[kind])
        fun point(i: Int) = Pt(given[i] as? Double ?: 0.0, given[i + 1] as? Double ?: 0.0)
        fun font(key: Any, of: () -> PdfDict?) = fonts.getOrPut(key) { of()?.let { PdfFont.of(f, it) } }
        fun use(font: PdfFont?, name: String?, size: Double) { s.font = font; s.fontName = name; s.size = size }
        fun nextRow(tx: Double, ty: Double) { s.row = s.row * Matrix(1.0, 0.0, 0.0, 1.0, tx, ty); s.text = s.row }

        while (true) {
            val v = x.next(false)
            if (v === PdfLexer.DONE) break
            if (v !is PdfWord) { given += v; if (given.size > 1000) given.clear(); continue }
            fun n(i: Int) = given.getOrNull(i) as? Double ?: 0.0
            val numbers = given.all { it is Double }
            val need = NEEDS[v.word]
            // Extra ones at the start are left over from something broken.
            if (need != null) { while (given.size > need) given.removeAt(0); if (given.size < need) { given.clear(); continue } }
            if (strokes.size + curves.size > MOST) throw UnreadablePlan("This PDF has too much in it to open on a phone. Save only the page with the floor plan, or import it on the website.")
            when (v.word) {
                "q" -> stack += s.copy()
                "Q" -> stack.removeLastOrNull()?.let { s = it }
                "cm" -> s.ctm = s.ctm * Matrix(n(0), n(1), n(2), n(3), n(4), n(5))
                "w" -> s.width = n(0)
                "g" -> { s.fillIn = Paint.Gray; s.fillNamed = true; s.fill = s.fillIn.hex(given.doubles()) }
                "G" -> { s.lineIn = Paint.Gray; s.lineNamed = true; s.line = s.lineIn.hex(given.doubles()) }
                "rg" -> { s.fillIn = Paint.Rgb; s.fillNamed = true; s.fill = s.fillIn.hex(given.doubles()) }
                "RG" -> { s.lineIn = Paint.Rgb; s.lineNamed = true; s.line = s.lineIn.hex(given.doubles()) }
                "k" -> { s.fillIn = Paint.Cmyk; s.fillNamed = true; s.fill = s.fillIn.hex(given.doubles()) }
                "K" -> { s.lineIn = Paint.Cmyk; s.lineNamed = true; s.line = s.lineIn.hex(given.doubles()) }
                "cs" -> { s.fillIn = Paint.of(f, given[0], within("ColorSpace")); s.fillNamed = true }
                "CS" -> { s.lineIn = Paint.of(f, given[0], within("ColorSpace")); s.lineNamed = true }
                "sc", "scn" -> if (numbers) { if (s.fillIn !is Paint.Pattern) s.fill = s.fillIn.hex(given.doubles()) } else if (!s.fillNamed) s.fill = "transparent"
                "SC", "SCN" -> if (numbers) { if (s.lineIn !is Paint.Pattern) s.line = s.lineIn.hex(given.doubles()) } else if (!s.lineNamed) s.line = "transparent"

                "m" -> { at = point(0); path += doubleArrayOf(0.0, at.x, at.y) }
                "l" -> { at = point(0); path += doubleArrayOf(1.0, at.x, at.y) }
                "c", "v", "y" -> {
                    val a = if (v.word == "v") at else point(0)
                    val b = point(if (v.word == "c") 2 else if (v.word == "v") 0 else 2)
                    val c = point(if (v.word == "c") 4 else 2)
                    path += doubleArrayOf(3.0, a.x, a.y, b.x, b.y, c.x, c.y)
                    at = c
                }
                "h" -> path += doubleArrayOf(4.0)
                "re" -> {
                    val w = n(2)
                    val h = n(3)
                    at = point(0)
                    path += doubleArrayOf(0.0, at.x, at.y)
                    if (w == 0.0 || h == 0.0) path += doubleArrayOf(1.0, at.x + w, at.y + h)
                    else { path += doubleArrayOf(1.0, at.x + w, at.y); path += doubleArrayOf(1.0, at.x + w, at.y + h); path += doubleArrayOf(1.0, at.x, at.y + h) }
                    path += doubleArrayOf(4.0)
                }
                "S", "s", "f", "F", "f*", "B", "B*", "b", "b*", "n" -> {
                    if (v.word == "s" || v.word == "b" || v.word == "b*") path += doubleArrayOf(4.0)
                    if (v.word != "n") put(path, s, line = v.word[0] in "SsBb", fill = v.word[0] in "fFBb")
                    path.clear()
                }

                "BT" -> { s.text = Matrix.SAME; s.row = Matrix.SAME }
                "Tf" -> {
                    val name = (given[0] as? PdfName)?.name
                    if (s.font == null || name != s.fontName || n(1) != s.size) use(within("Font")?.entries?.get(name).let { d -> font(d as? PdfRef ?: "$depth $name") { f.dict(d) } }, name, n(1))
                }
                "Ts" -> s.rise = n(0)
                "Tz" -> s.stretch = n(0) / 100
                "TL" -> s.leading = n(0)
                "Tc" -> s.letterGap = n(0)
                "Tw" -> s.wordGap = n(0)
                "Td" -> nextRow(n(0), n(1))
                "TD" -> { s.leading = -n(1); nextRow(n(0), n(1)) }
                "T*" -> nextRow(0.0, -s.leading)
                "Tm" -> { s.text = Matrix(n(0), n(1), n(2), n(3), n(4), n(5)); s.row = s.text; words.rescale(s) }
                "Tj" -> (given[0] as? ByteArray)?.let { words.show(s, it, 0.0) }
                "'" -> { nextRow(0.0, -s.leading); (given[0] as? ByteArray)?.let { words.show(s, it, 0.0) } }
                "\"" -> { s.wordGap = n(0); s.letterGap = n(1); nextRow(0.0, -s.leading); (given[2] as? ByteArray)?.let { words.show(s, it, 0.0) } }
                "TJ" -> {
                    var held = ByteArray(0)
                    for (item in given[0] as? List<*> ?: emptyList<Any?>()) if (item is ByteArray) held += item else if (item is Double && item != 0.0) { words.show(s, held, -item * s.size / 1000); held = ByteArray(0) }
                    if (held.isNotEmpty()) words.show(s, held, 0.0)
                }

                "gs" -> within("ExtGState")?.entries?.get((given[0] as? PdfName)?.name)?.let(f::dict)?.let { g -> f.list(g.entries["Font"]) }?.let { (font, size) -> words.end(); use(font(font as? PdfRef ?: "gs $depth") { f.dict(font) }, null, f.value(size) as? Double ?: 0.0) }
                "BMC", "BDC", "EMC" -> words.end()
                "BI" -> { pictures = true; skipPicture(x, data) }
                "Do" -> {
                    words.end()
                    val o = f.value(within("XObject")?.entries?.get((given[0] as? PdfName)?.name)) as? PdfStream
                    val kind = o?.let { f.of(it.dict, "Subtype") as? PdfName }?.name
                    if (kind == "Image") pictures = true
                    else if (kind == "Form" && depth < 12) {
                        val inner = s.copy()
                        f.numbers(o.dict.entries["Matrix"])?.takeIf { it.size >= 6 }?.let { inner.ctm = inner.ctm * Matrix(it[0], it[1], it[2], it[3], it[4], it[5]) }
                        run(PdfFilters.bytes(f, o), f.dict(o.dict.entries["Resources"]) ?: resources, inner, depth + 1)
                    }
                }
            }
            given.clear()
        }
        words.end()
    }

    private fun List<Any?>.doubles() = filterIsInstance<Double>()

    /** Past a picture written among the drawing, to its "EI". */
    private fun skipPicture(x: PdfLexer, data: ByteArray) {
        while (true) { val v = x.next(false); if (v === PdfLexer.DONE) return; if (v is PdfWord && v.word == "ID") break }
        var i = x.at + 1
        while (i + 2 < data.size) {
            if (data[i].toInt() == 'E'.code && data[i + 1].toInt() == 'I'.code && PdfLexer.blank(data[i - 1].toInt()) && PdfLexer.blank(data[i + 2].toInt()) && (i + 3 until min(data.size, i + 13)).all { data[it] in 9..126 }) { x.at = i + 2; return }
            i++
        }
        x.at = data.size
    }

    // ── Lines ───────────────────────────────────────────────────────────────

    private fun put(path: List<DoubleArray>, s: State, line: Boolean, fill: Boolean) {
        val m = view * s.ctm
        val width = if (line) max(s.width, 0.0) * m.scale else 0.0
        val color = if (fill) s.fill else s.line
        var cur: Pt? = null
        var start: Pt? = null
        fun line(a: Pt, b: Pt) { if (hypot(b.x - a.x, b.y - a.y) >= 1e-6) strokes += Stroke(a.x, a.y, b.x, b.y, null, width, fill, color) }
        for (p in path) when (p[0].toInt()) {
            0 -> { cur = m(p[1], p[2]); start = cur }
            1 -> { val to = m(p[1], p[2]); cur?.let { line(it, to) }; cur = to }
            3 -> {
                val b = m(p[1], p[2])
                val c = m(p[3], p[4])
                val d = m(p[5], p[6])
                cur?.let { a ->
                    val arc = round(a, b, c, d)
                    if (arc != null) arcs += Arc(arc.first.x, arc.first.y, arc.second, a.x, a.y, d.x, d.y, arc.third.x, arc.third.y, color = if (line) s.line else s.fill, width = width)
                    else if (line) curves += Curve(a.x, a.y, b.x, b.y, c.x, c.y, d.x, d.y, s.line, width)
                }
                cur = d
            }
            else -> { val a = cur; val b = start; if (a != null && b != null) line(a, b); cur = start }
        }
    }

    /** The middle, size and halfway point of a curve that's part of a circle. */
    private fun round(a: Pt, b: Pt, c: Pt, d: Pt): Triple<Pt, Double, Pt>? {
        val from = b - a
        val to = d - c
        if (from.length < 1e-6 || to.length < 1e-6) return null
        val n0 = Pt(-from.y, from.x)
        val n3 = Pt(-to.y, to.x)
        val den = n0.x * n3.y - n0.y * n3.x
        if (abs(den) < 1e-9) return null
        val o = a + n0 * (((d.x - a.x) * n3.y - (d.y - a.y) * n3.x) / den)
        val r0 = (a - o).length
        val r3 = (d - o).length
        val mid = a * 0.125 + b * 0.375 + c * 0.375 + d * 0.125
        val r = (r0 + r3) / 2
        return if (r > 0 && abs(r0 - r3) <= 0.04 * r && abs((mid - o).length - r) <= 0.04 * r) Triple(o, r, mid) else null
    }

    // ── Words ───────────────────────────────────────────────────────────────

    /** Puts letters together again, by how close they are: a PDF may place each on its own. As pdf.js does it. */
    private inner class Words {
        private val said = StringBuilder()
        private var begun: Matrix? = null
        private var width = 0.0
        private var total = 0.0
        private var tall = 0.0
        private var last: Matrix? = null
        private var lastRise = 0.0
        private var advance = 0.0
        private var unit = 0.0
        private val two = charArrayOf(' ', ' ')
        private var turn = 0
        private var name: String? = null
        private var inFont: PdfFont? = null
        private var size = Double.NaN

        /** True when a space is due before it. */
        private fun remember(c: Char): Boolean { val next = (turn + 1) % 2; val due = two[turn] != ' ' && two[next] == ' '; two[turn] = c; turn = next; return due }
        private fun forget() { two[0] = ' '; two[1] = ' '; turn = 0 }
        private fun place(s: State) = s.ctm * (s.text * Matrix(s.size * s.stretch, 0.0, 0.0, s.size, 0.0, s.rise))
        private fun scale(s: State) = hypot(s.ctm.a, s.ctm.b) * hypot(s.row.a, s.row.b)

        fun rescale(s: State) { if (begun == null) return; val now = scale(s); if (now != advance) { total += width * advance; width = 0.0; advance = now } }

        fun end() {
            val m = begun ?: return
            total += width * advance
            begun = null
            val words = said.toString().map { SAME[it] ?: it.toString() }.joinToString("").trim()
            said.clear()
            if (words.isEmpty()) return
            val along = hypot(m.a, m.b).takeIf { it != 0.0 } ?: 1.0
            val h = hypot(m.c, m.d)
            val up = h.takeIf { it != 0.0 } ?: 1.0
            val high = h.takeIf { it != 0.0 } ?: tall.takeIf { it != 0.0 } ?: 1.0
            val w = abs(total).takeIf { it != 0.0 } ?: (words.length * high * 0.5)
            val c = view(m.e + m.a / along * w / 2 + m.c / up * high * 0.35, m.f + m.b / along * w / 2 + m.d / up * high * 0.35)
            texts += Lettering(c.x, c.y, words, high * view.scale)
        }

        fun show(s: State, chars: ByteArray, extra: Double) {
            val font = s.font ?: return
            if (size.isNaN()) { size = s.size; name = s.fontName; inFont = font }
            if (size != s.size || name != s.fontName && inFont?.name != font.name) { end(); size = s.size; name = s.fontName; inFont = font }
            fun move(by: Double) { s.text = s.text * Matrix(1.0, 0.0, 0.0, 1.0, by * s.stretch, 0.0) }
            if (chars.isEmpty()) { if (s.letterGap + extra != 0.0) move(s.letterGap + extra); return }
            val letters = font.letters(chars)
            letters.forEachIndexed { i, l ->
                val c = l.text.firstOrNull() ?: '\u0000'
                val kind = c.category
                if (kind == CharCategory.FORMAT && l.text.length == 1) return@forEachIndexed
                var gap = s.letterGap + if (i == letters.size - 1) extra else 0.0
                var wide = l.width * font.scale * s.size
                if (l.code == 32) gap += s.wordGap
                if (blank(c)) { move(gap + wide); remember(' '); return@forEachIndexed }
                val mark = kind == CharCategory.NON_SPACING_MARK && l.text.length == 1
                if (!mark && !follows(s, wide)) { move(wide); return@forEachIndexed }
                if (begun == null) {
                    val m = place(s)
                    begun = m
                    width = 0.0; total = 0.0
                    tall = hypot(m.c, m.d)
                    advance = scale(s)
                    unit = s.size
                }
                if (mark) wide = 0.0
                s.text = s.text * Matrix(1.0, 0.0, 0.0, 1.0, wide * s.stretch, 0.0)
                width += wide * s.stretch
                if (wide * s.stretch != 0.0) { last = place(s); lastRise = s.rise }
                if (remember(if (l.text.length == 1) c else 'x')) said.append(' ')
                said.append(l.text)
                if (gap != 0.0) move(gap)
            }
        }

        private fun blank(c: Char) = c in '\t'..'\r' || c == ' ' || c == '\u00A0' || c == '\u1680' || c in '\u2000'..'\u200A' || c == '\u2028' || c == '\u2029' || c == '\u202F' || c == '\u205F' || c == '\u3000' || c == '\uFEFF'

        /** Goes on from the last letter, or begins anew. False: it's off the page. */
        private fun follows(s: State, wide: Double): Boolean {
            val m = place(s)
            val v = page.view
            if (m.e + wide < v[0] || m.e > v[2] || m.f < v[1] || m.f > v[3]) return false
            val l = last ?: return true
            if (l.e == m.e && l.f == m.f) return true
            var x = m.e; var y = m.f; var lx = l.e; var ly = l.f
            if (m.a != 0.0 && m.b == 0.0 && m.c == 0.0) { if (m.a < 0) { x = -x; y = -y; lx = -lx; ly = -ly } }
            else if (m.b != 0.0 && m.a == 0.0 && m.d == 0.0) { if (m.b > 0) { x = m.f; y = m.e; lx = l.f; ly = l.e } else { x = -m.f; y = -m.e; lx = -l.f; ly = -l.e } }
            else {
                fun back(p: Matrix, by: Matrix): Pt { val k = hypot(by.a, by.b); return Pt((by.a * p.e + by.b * p.f) / k, (by.c * p.e + by.d * p.f) / k) }
                back(m, m).let { x = it.x; y = it.y }
                back(l, l).let { lx = it.x; ly = it.y }
            }
            val on = (x - lx) / advance
            val across = y - ly
            val way = sign(if (width != 0.0) width else total)
            if (on < way * unit * -0.2) { if (abs(across) > 0.5 * tall) newLine() else { forget(); end() }; return true }
            val rise = s.rise - lastRise
            if (abs(if (rise == 0.0) across else across - m.d / s.size * rise) > tall) { newLine(); return true }
            if (on <= way * unit * 0.03) forget()
            if (on <= way * unit * 0.102) { if (two[turn] != ' ' && two[(turn + 1) % 2] == ' ') { forget(); end() } else width += on }
            else if (way * unit * 0.102 <= on && on <= way * unit * 0.6) {
                if (begun != null) { forget(); said.append(' ') }
                if (said.isEmpty()) forget() else width += on
            } else { end(); forget() }
            if (abs(across) > tall * 0.25) end()
            return true
        }

        private fun newLine() { forget(); end() }
    }

    private companion object {
        const val MOST = 400_000
        val NEEDS = mapOf("cm" to 6, "w" to 1, "g" to 1, "G" to 1, "rg" to 3, "RG" to 3, "k" to 4, "K" to 4, "cs" to 1, "CS" to 1, "m" to 2, "l" to 2, "c" to 6, "v" to 4, "y" to 4, "re" to 4, "Tf" to 2, "Ts" to 1, "Tz" to 1, "TL" to 1, "Tc" to 1, "Tw" to 1, "Td" to 2, "TD" to 2, "Tm" to 6, "Tj" to 1, "'" to 1, "\"" to 3, "TJ" to 1, "gs" to 1, "Do" to 1)
        val SAME = mapOf('\uFB00' to "ff", '\uFB01' to "fi", '\uFB02' to "fl", '\uFB03' to "ffi", '\uFB04' to "ffl", '\uFB05' to "ſt", '\uFB06' to "st", '\u00B5' to "\u03BC", '\u2126' to "\u03A9")
    }
}
