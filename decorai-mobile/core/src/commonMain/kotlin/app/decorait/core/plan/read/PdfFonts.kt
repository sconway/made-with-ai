package app.decorait.core.plan.read

import kotlin.math.ceil

/** Turns a font's codes into letters and widths. */
internal class PdfFont private constructor(val name: String, /** Its own units to a size of 1. */ val scale: Double, private val composite: Boolean, private val words: Map<Int, String>, private val fallback: Map<Int, String>, private val widths: Map<Int, Double>, private val usual: Double, private val codes: PdfCodes?, private val unknown: Boolean = false) {
    class Letter(val code: Int, val text: String, val width: Double, /** The one-byte space, which gets the space between words. */ val space: Boolean)

    private val known = HashMap<Int, Letter>()

    fun letters(s: ByteArray): List<Letter> {
        if (unknown) return emptyList()
        val out = ArrayList<Letter>(s.size)
        var i = 0
        while (i < s.size) {
            var code = s[i].toInt() and 255
            var n = 1
            if (composite) {
                val c = codes
                if (c == null || c.lengths.isEmpty()) { if (i + 1 < s.size) { code = code shl 8 or (s[i + 1].toInt() and 255); n = 2 } }
                else { val (found, size) = c.next(s, i); code = found; n = size }
            }
            i += n
            // Four bytes at most, and never as many as letters.
            out += known.getOrPut(code * 8 + n) { Letter(code, words[code] ?: fallback[code] ?: if (code in 1..0xFFFF) code.toChar().toString() else "", widths[codes?.ids?.get(code) ?: code] ?: usual, n == 1 && code == 32) }
        }
        return out
    }

    companion object {
        private val glyphs by lazy { table(PdfTables.glyphs) { it.toInt(16) } }
        private val dingbats by lazy { table(PdfTables.dingbats) { it.toInt(16) } }
        private val same by lazy { table(PdfTables.SAME_FONTS) { it } }
        private val serifs by lazy { PdfTables.SERIFS.split(';').toSet() }
        private fun <T> table(s: String, value: (String) -> T): Map<String, T> = s.split(';').associate { val at = it.lastIndexOf(' '); it.substring(0, at) to value(it.substring(at + 1)) }

        fun of(f: PdfFile, font: PdfDict): PdfFont {
            fun name(d: PdfDict, k: String) = (f.of(d, k) as? PdfName)?.name
            val composite = name(font, "Subtype") == "Type0"
            val d = if (composite) f.dict(f.list(font.entries["DescendantFonts"])?.firstOrNull()) ?: PdfDict(emptyMap()) else font
            val about = f.dict(d.entries["FontDescriptor"])
            val base = (name(d, "BaseFont") ?: name(font, "BaseFont") ?: "").replace(Regex("[,_]"), "-").replace(Regex("\\s"), "")
            val written = (f.of(d, "ToUnicode") ?: f.of(font, "ToUnicode")).let { if (it is PdfStream) PdfCodes.read(PdfFilters.bytes(f, it)).texts else null }

            if (composite) {
                val encoding = f.of(font, "Encoding")
                // Only big tables of Chinese, Japanese and Korean, which neither app has, say what these are.
                val order = f.dict(d.entries["CIDSystemInfo"])?.let { f.of(it, "Ordering") as? ByteArray }?.decodeToString()
                val unknown = written.isNullOrEmpty() && order in listOf("GB1", "CNS1", "Japan1", "Korea1") || encoding is PdfName && !encoding.name.startsWith("Identity")
                val codes = (encoding as? PdfStream)?.let { PdfCodes.read(PdfFilters.bytes(f, it)) }
                val widths = HashMap<Int, Double>()
                val w = f.list(d.entries["W"]).orEmpty().map(f::value)
                var i = 0
                while (i + 1 < w.size) {
                    val from = (w[i] as? Double)?.toInt() ?: break
                    val next = w[i + 1]
                    if (next is List<*>) { next.forEachIndexed { j, v -> (f.value(v) as? Double)?.let { widths[from + j] = it } }; i += 2 }
                    else { val to = (next as? Double)?.toInt() ?: break; val v = w.getOrNull(i + 2) as? Double ?: break; for (c in from..minOf(to, from + 65535)) widths[c] = v; i += 3 }
                }
                return PdfFont(base, 0.001, true, written.orEmpty(), emptyMap(), widths, (f.of(d, "DW") as? Double)?.let(::ceil) ?: 1000.0, codes, unknown)
            }

            val type = name(font, "Subtype")
            val flags = (about?.let { f.of(it, "Flags") } as? Double)?.toInt()
            val inside = about != null && listOf("FontFile", "FontFile2", "FontFile3").any { it in about.entries }
            val encoding = f.of(font, "Encoding")
            val changes = HashMap<Int, String>()
            var set = (encoding as? PdfName)?.name
            if (encoding is PdfDict) {
                set = name(encoding, "BaseEncoding")
                var at = 0
                for (v in f.list(encoding.entries["Differences"]).orEmpty()) when (val x = f.value(v)) { is Double -> at = x.toInt(); is PdfName -> changes[at++] = x.name }
            }
            val symbols = base.startsWith("Symbol") || base.startsWith("Wingdings") || base.startsWith("ZapfDingbats") || base.startsWith("Dingbats")
            val plain = (flags ?: if (symbols) 4 else 32) and 32 != 0
            val symbolic = (flags ?: if (symbols) 4 else 32) and 4 != 0 && !(type == "TrueType" && plain && changes.isNotEmpty())
            if (symbols && !inside) set = null
            val names = when {
                set == "WinAnsiEncoding" -> PdfTables.WIN_ANSI
                set == "MacRomanEncoding" -> PdfTables.MAC_ROMAN
                symbolic || symbols -> if (inside) PdfTables.MAC_ROMAN else if ("Symbol" in base) PdfTables.SYMBOL else if ("Dingbats" in base) PdfTables.ZAPF_DINGBATS else if ("Wingdings" in base) PdfTables.WIN_ANSI else PdfTables.MAC_ROMAN
                type == "TrueType" && !plain -> PdfTables.WIN_ANSI
                else -> PdfTables.STANDARD
            }.split(' ').toMutableList()
            val before = names.toList()
            for ((c, n) in changes) if (c in 0..255) { while (names.size <= c) names += ""; names[c] = n }
            val byName = HashMap<Int, String>()
            names.forEachIndexed { c, n -> letter(n, c)?.let { byName[c] = it } }

            val widths = HashMap<Int, Double>()
            var usual = 0.0
            val given = f.list(font.entries["Widths"])
            if (given != null) {
                val first = (f.of(font, "FirstChar") as? Double)?.toInt() ?: 0
                given.forEachIndexed { i, v -> (f.value(v) as? Double)?.let { widths[first + i] = it } }
                usual = (about?.let { f.of(it, "MissingWidth") } as? Double) ?: 0.0
            } else {
                val bare = base.substringAfter('+')
                val standard = same[base] ?: base
                if (standard.startsWith("Courier")) usual = 600.0
                else (PdfTables.widths[standard] ?: PdfTables.widths.getValue(if (bare.substringBefore('-').let { it in serifs || it.contains("serif", true) }) "Times-Roman" else "Helvetica")).let { row -> val by = table(row) { it.toDouble() }; names.forEachIndexed { c, n -> (by[n] ?: by[before.getOrNull(c)])?.let { widths[c] = it } } }
            }
            val matrix = if (type == "Type3") f.numbers(font.entries["FontMatrix"])?.firstOrNull() else null
            return PdfFont(base, matrix ?: 0.001, false, written ?: byName, byName, widths, usual, null)
        }

        private fun letter(name: String, code: Int): String? {
            if (name.isEmpty() || name == ".notdef") return null
            (glyphs[name] ?: dingbats[name])?.let { return text(it) }
            fun hex(from: Int, size: Int) = name.takeIf { it.length == size }?.substring(from)?.toIntOrNull(16)
            val c = when (name[0]) {
                'G' -> hex(1, 3)
                'g' -> hex(1, 5)
                'C', 'c' -> if (name.length in 3..4) name.substring(1).let { it.toIntOrNull() ?: it.toIntOrNull(16) } else null
                'u' -> if (name.startsWith("uni")) name.takeIf { it.length >= 7 }?.substring(3, 7)?.toIntOrNull(16) else name.takeIf { it.length in 5..7 }?.substring(1)?.toIntOrNull(16)
                else -> name.takeIf { '.' in it }?.let { return letter(it.substringBefore('.'), code) }
            }
            return c?.takeIf { it in 1..0x10FFFF }?.let(::text)
        }

        fun text(c: Int) = if (c < 0x10000) c.toChar().toString() else charArrayOf((0xD800 + ((c - 0x10000) shr 10)).toChar(), (0xDC00 + ((c - 0x10000) and 0x3FF)).toChar()).concatToString()
    }
}

/** A "CMap": what codes mean, as letters or as the font's own numbers. */
internal class PdfCodes private constructor(val texts: Map<Int, String>, val ids: Map<Int, Int>, /** How many bytes, and from which code to which. */ val lengths: List<Triple<Int, Int, Int>>) {
    fun next(s: ByteArray, at: Int): Pair<Int, Int> {
        var code = 0
        for (n in 1..4) {
            if (at + n > s.size) break
            code = code shl 8 or (s[at + n - 1].toInt() and 255)
            if (lengths.any { it.first == n && inside(code, it) }) return code to n
        }
        return (s[at].toInt() and 255) to 1
    }
    /** Each byte within its own bounds. */
    private fun inside(code: Int, l: Triple<Int, Int, Int>) = (0 until l.first).all { b -> (code ushr (b * 8) and 255) in (l.second ushr (b * 8) and 255)..(l.third ushr (b * 8) and 255) }

    companion object {
        private fun number(b: ByteArray) = b.fold(0) { n, x -> n shl 8 or (x.toInt() and 255) }
        private fun utf16(b: ByteArray, plus: Int = 0): String {
            val even = if (b.size % 2 == 1) byteArrayOf(0) + b else b
            val chars = CharArray(even.size / 2) { ((even[it * 2].toInt() and 255) shl 8 or (even[it * 2 + 1].toInt() and 255)).toChar() }
            if (plus > 0 && chars.isNotEmpty()) chars[chars.size - 1] = chars.last() + plus
            return chars.concatToString()
        }

        fun read(data: ByteArray): PdfCodes {
            val texts = HashMap<Int, String>()
            val ids = HashMap<Int, Int>()
            val lengths = mutableListOf<Triple<Int, Int, Int>>()
            val x = PdfLexer(data)
            fun many(end: String, each: () -> Boolean) { while (true) { val back = x.at; val v = x.next(false); if (v === PdfLexer.DONE || v is PdfWord && v.word == end) return; x.at = back; if (!each()) return } }
            fun bytes() = x.next(false) as? ByteArray
            while (true) {
                val v = x.next(false)
                if (v === PdfLexer.DONE) break
                when ((v as? PdfWord)?.word) {
                    "begincodespacerange" -> many("endcodespacerange") { val a = bytes(); val b = bytes(); if (a == null || b == null) false else { lengths += Triple(a.size, number(a), number(b)); true } }
                    "beginbfchar" -> many("endbfchar") { val a = bytes(); val b = x.next(false); if (a == null) false else { if (b is ByteArray) texts[number(a)] = utf16(b); true } }
                    "beginbfrange" -> many("endbfrange") {
                        val a = bytes()?.let(::number)
                        val b = bytes()?.let(::number)
                        val to = x.next(false)
                        if (a == null || b == null) return@many false
                        for (c in a..minOf(b, a + 65535)) when (to) { is ByteArray -> texts[c] = utf16(to, c - a); is List<*> -> (to.getOrNull(c - a) as? ByteArray)?.let { texts[c] = utf16(it) } }
                        true
                    }
                    "begincidchar" -> many("endcidchar") { val a = bytes(); val b = x.next(false) as? Double; if (a == null || b == null) false else { ids[number(a)] = b.toInt(); true } }
                    "begincidrange" -> many("endcidrange") {
                        val a = bytes()?.let(::number)
                        val b = bytes()?.let(::number)
                        val to = x.next(false) as? Double
                        if (a == null || b == null || to == null) return@many false
                        for (c in a..minOf(b, a + 65535)) ids[c] = to.toInt() + c - a
                        true
                    }
                }
            }
            return PdfCodes(texts, ids, lengths)
        }
    }
}
