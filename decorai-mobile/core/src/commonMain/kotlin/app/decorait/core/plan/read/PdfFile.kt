package app.decorait.core.plan.read

import okio.Buffer
import okio.ByteString.Companion.toByteString
import okio.IOException
import okio.Inflater
import okio.InflaterSource
import kotlin.math.max
import kotlin.math.min

// What's inside a PDF file: numbers are Doubles, strings are ByteArrays, arrays are Lists.

internal class PdfName(val name: String)
internal data class PdfRef(val number: Int, val generation: Int)
internal class PdfDict(val entries: Map<String, Any?>)
internal class PdfStream(val dict: PdfDict, val raw: ByteArray, val ref: PdfRef?)
/** A word that isn't any of these: an operator, or "obj". */
internal class PdfWord(val word: String)

internal class PdfLexer(val data: ByteArray, var at: Int = 0, val end: Int = data.size) {
    private fun peek(by: Int = 0) = if (at + by < end) data[at + by].toInt() and 255 else -1

    fun skipBlank() {
        while (at < end) {
            val c = peek()
            if (c == '%'.code) while (at < end && peek() != 10 && peek() != 13) at++ else if (blank(c)) at++ else return
        }
    }

    /** [DONE] at the end. */
    fun next(refs: Boolean = true, depth: Int = 0): Any? {
        skipBlank()
        val c = peek()
        if (c < 0 || depth > 60) return DONE
        when (c.toChar()) {
            '/' -> { at++; return PdfName(name()) }
            '(' -> return string()
            '[' -> {
                at++
                val out = ArrayList<Any?>()
                while (true) { skipBlank(); if (peek() == ']'.code) { at++; break }; val v = next(refs, depth + 1); if (v === DONE) break; if (v is PdfWord && v.word == ">>") break; out += v }
                return out
            }
            '<' -> {
                if (peek(1) != '<'.code) return hex()
                at += 2
                val out = LinkedHashMap<String, Any?>()
                while (true) {
                    skipBlank()
                    if (peek() < 0) break
                    if (peek() == '>'.code) { at += if (peek(1) == '>'.code) 2 else 1; break }
                    val key = next(refs, depth + 1)
                    if (key === DONE) break
                    if (key !is PdfName) continue
                    skipBlank()
                    if (peek() == '>'.code) break
                    out[key.name] = next(refs, depth + 1)
                }
                return PdfDict(out)
            }
            '>' -> { at += if (peek(1) == '>'.code) 2 else 1; return PdfWord(">>") }
            ']', '{', '}', ')' -> { at++; return PdfWord(c.toChar().toString()) }
            else -> Unit
        }
        if (c in 48..57 || c == '+'.code || c == '-'.code || c == '.'.code) {
            number()?.let { n ->
                if (!refs || c !in 48..57) return n
                // "12 0 R"
                val back = at
                skipBlank()
                if (peek() in 48..57) {
                    val g = number()
                    skipBlank()
                    if (g != null && peek() == 'R'.code && peek(1).let { it < 0 || blank(it) || delimits(it) }) { at++; return PdfRef(n.toInt(), g.toInt()) }
                }
                at = back
                return n
            }
        }
        val from = at
        while (at < end && !blank(peek()) && !delimits(peek())) at++
        if (at == from) at++
        return when (val word = data.decodeToString(from, at)) { "true" -> true; "false" -> false; "null" -> null; else -> PdfWord(word) }
    }

    private fun number(): Double? {
        val from = at
        var sign = 1.0
        while (peek() == '+'.code || peek() == '-'.code) { if (peek() == '-'.code) sign = -1.0; at++ }
        var v = 0.0
        var digits = 0
        while (peek() in 48..57) { v = v * 10 + (peek() - 48); at++; digits++ }
        if (peek() == '.'.code) {
            at++
            var whole = v
            var by = 1.0
            while (peek() in 48..57 || peek() == '-'.code) { if (peek() == '-'.code) { at++; while (peek() in 48..57) at++; break }; if (by < 1e15) { whole = whole * 10 + (peek() - 48); by *= 10 }; at++; digits++ }
            v = whole / by
        }
        if (digits == 0) { if (at > from && (peek() < 0 || blank(peek()) || delimits(peek()))) return 0.0; at = from; return null }
        return sign * v
    }

    private fun name(): String {
        val out = Buffer()
        while (at < end && !blank(peek()) && !delimits(peek())) {
            val a = digit(peek(1))
            val b = digit(peek(2))
            if (peek() == '#'.code && a >= 0 && b >= 0) { out.writeByte(a * 16 + b); at += 3 } else { out.writeByte(peek()); at++ }
        }
        return out.readUtf8()
    }

    private fun string(): ByteArray {
        val out = Buffer()
        var open = 1
        at++
        while (at < end) {
            var c = peek()
            at++
            when (c) {
                '('.code -> open++
                ')'.code -> if (--open == 0) return out.readByteArray()
                '\\'.code -> {
                    c = peek()
                    at++
                    when (c.toChar()) {
                        'n' -> c = 10; 'r' -> c = 13; 't' -> c = 9; 'b' -> c = 8; 'f' -> c = 12
                        '\r' -> { if (peek() == 10) at++; continue }
                        '\n' -> continue
                        in '0'..'7' -> { c -= 48; repeat(2) { if (peek() in 48..55) { c = c * 8 + peek() - 48; at++ } }; c = c and 255 }
                        else -> if (c < 0) return out.readByteArray()
                    }
                }
                13 -> { if (peek() == 10) at++; c = 10 }
            }
            out.writeByte(c)
        }
        return out.readByteArray()
    }

    private fun hex(): ByteArray {
        val out = Buffer()
        var first = -1
        at++
        while (at < end) {
            val c = peek()
            at++
            if (c == '>'.code) break
            val d = digit(c)
            if (d < 0) continue
            if (first < 0) first = d else { out.writeByte(first * 16 + d); first = -1 }
        }
        if (first >= 0) out.writeByte(first * 16)
        return out.readByteArray()
    }

    companion object {
        val DONE = PdfWord("")
        fun blank(c: Int) = c == 32 || c == 10 || c == 13 || c == 9 || c == 0 || c == 12
        fun delimits(c: Int) = c == '('.code || c == ')'.code || c == '<'.code || c == '>'.code || c == '['.code || c == ']'.code || c == '{'.code || c == '}'.code || c == '/'.code || c == '%'.code
        fun digit(c: Int) = when (c) { in 48..57 -> c - 48; in 65..70 -> c - 55; in 97..102 -> c - 87; else -> -1 }
    }
}

internal class PdfFile(private val data: ByteArray) {
    private class Place(val at: Int, val within: Int, val index: Int)
    private val places = HashMap<Int, Place>()
    private val known = HashMap<Int, Any?>()
    private val packed = HashMap<Int, Map<Int, Any?>>()
    private val reading = HashSet<Int>()
    private var trailer: PdfDict
    private var lock: PdfLock? = null

    init {
        var found = try { fromTables() } catch (_: UnreadablePlan) { null }
        // What says where things are is often wrong. Looking through the whole file finds them.
        if (found == null || dict(dict(found["Root"])?.get("Pages")) == null) found = bySearching()
        trailer = found
        dict(found["Encrypt"])?.let { e -> known.clear(); packed.clear(); lock = PdfLock.of(e, this, (value(found["ID"]) as? List<*>)?.firstOrNull() as? ByteArray ?: ByteArray(0)) ?: throw UnreadablePlan(LOCKED) }
    }

    // ── Looking things up ───────────────────────────────────────────────────

    fun value(v: Any?): Any? { var x = v; var hops = 0; while (x is PdfRef && hops++ < 20) x = load(x.number); return if (x is PdfRef) null else x }
    fun dict(v: Any?): PdfDict? = when (val x = value(v)) { is PdfDict -> x; is PdfStream -> x.dict; else -> null }
    operator fun PdfDict.get(key: String): Any? = value(entries[key])
    fun list(v: Any?): List<Any?>? = value(v) as? List<Any?>
    fun numbers(v: Any?): List<Double>? = list(v)?.map { value(it) as? Double ?: return null }
    fun of(d: PdfDict, key: String): Any? = value(d.entries[key])

    private fun load(n: Int): Any? {
        if (n in known) return known[n]
        val p = places[n] ?: return null
        if (!reading.add(n)) return null
        try {
            val v = if (p.within >= 0) unpack(p.within)[n] else at(p.at, n)
            known[n] = v
            return v
        } finally { reading -= n }
    }

    /** "7 0 obj …" */
    private fun at(place: Int, wanted: Int?): Any? {
        val x = PdfLexer(data, place)
        val n = x.next(false) as? Double
        val g = x.next(false) as? Double
        if (n == null || g == null || (x.next(false) as? PdfWord)?.word?.startsWith("obj") != true || wanted != null && n.toInt() != wanted) return null
        val ref = PdfRef(n.toInt(), g.toInt())
        val v = x.next()
        if (v is PdfDict) {
            x.skipBlank()
            if (starts(x.at, "stream")) {
                var from = x.at + 6
                if (from < data.size && data[from].toInt() == 13) from++
                if (from < data.size && data[from].toInt() == 10) from++
                val long = (value(v.entries["Length"]) as? Double)?.toInt()
                var to = if (long != null && long >= 0 && from + long <= data.size) from + long else -1
                if (to >= 0) { val after = PdfLexer(data, to).also { it.skipBlank() }.at; if (!starts(after, "endstream") && !starts(after, "endobj")) to = -1 }
                if (to < 0) {
                    to = find("endstream", from).let { if (it < 0) find("endobj", from) else it }.let { if (it < 0) data.size else it }
                    if (to > from && data[to - 1].toInt() == 10) to--
                    if (to > from && data[to - 1].toInt() == 13) to--
                }
                val raw = data.copyOfRange(from, to)
                val l = lock
                val open = if (l == null || (value(v.entries["Type"]) as? PdfName)?.name == "XRef") raw else l.open(raw, ref, true)
                return PdfStream(if (l == null) v else opened(v, ref, l) as PdfDict, open, ref)
            }
        }
        return lock?.let { opened(v, ref, it) } ?: v
    }

    private fun opened(v: Any?, ref: PdfRef, l: PdfLock): Any? = when (v) { is ByteArray -> l.open(v, ref, false); is List<*> -> v.map { opened(it, ref, l) }; is PdfDict -> PdfDict(v.entries.mapValues { opened(it.value, ref, l) }); else -> v }

    private fun unpack(n: Int): Map<Int, Any?> = packed.getOrPut(n) {
        val s = load(n) as? PdfStream ?: return@getOrPut emptyMap()
        val bytes = PdfFilters.bytes(this, s)
        val count = (s.dict["N"] as? Double)?.toInt() ?: 0
        val first = (s.dict["First"] as? Double)?.toInt() ?: 0
        val head = PdfLexer(bytes)
        val at = List(count) { (head.next(false) as? Double ?: return@getOrPut emptyMap()).toInt() to (head.next(false) as? Double ?: return@getOrPut emptyMap()).toInt() }
        at.associate { (number, place) -> number to PdfLexer(bytes, min(bytes.size, first + place)).next() }
    }

    // ── Where things are ────────────────────────────────────────────────────

    private fun fromTables(): PdfDict? {
        var from = data.size - 9
        while (from >= max(0, data.size - 4096) && !starts(from, "startxref")) from--
        if (!starts(from, "startxref")) return null
        var next: Int? = (PdfLexer(data, from + 9).next(false) as? Double)?.toInt()
        val seen = HashSet<Int>()
        var top: PdfDict? = null
        while (next != null && next in data.indices && seen.add(next)) {
            val x = PdfLexer(data, next)
            x.skipBlank()
            val t: PdfDict
            if (starts(x.at, "xref")) {
                x.at += 4
                while (true) {
                    x.skipBlank()
                    if (starts(x.at, "trailer")) { x.at += 7; break }
                    val first = (x.next(false) as? Double ?: return null).toInt()
                    val count = (x.next(false) as? Double ?: return null).toInt()
                    for (i in 0 until count) {
                        val place = (x.next(false) as? Double ?: return null).toInt()
                        x.next(false)
                        val kind = (x.next(false) as? PdfWord)?.word ?: return null
                        if (kind == "n" && first + i !in places) places[first + i] = Place(place, -1, 0)
                    }
                }
                t = x.next() as? PdfDict ?: return null
                (t.entries["XRefStm"] as? Double)?.toInt()?.let { if (it in data.indices && seen.add(it)) (at(it, null) as? PdfStream)?.let(::table) }
            } else {
                val s = at(x.at, null) as? PdfStream ?: return null
                table(s)
                t = s.dict
            }
            if (top == null) top = t
            next = (t.entries["Prev"] as? Double)?.toInt()
        }
        return top
    }

    private fun table(s: PdfStream) {
        val w = (s.dict.entries["W"] as? List<*>)?.map { (it as? Double)?.toInt() ?: 0 } ?: return
        if (w.size < 3 || w.any { it !in 0..8 }) return
        val bytes = PdfFilters.bytes(this, s)
        val index = (s.dict.entries["Index"] as? List<*>)?.map { (it as? Double)?.toInt() ?: 0 } ?: listOf(0, (s.dict.entries["Size"] as? Double)?.toInt() ?: 0)
        var at = 0
        fun field(size: Int, usual: Int): Int { if (size == 0) return usual; var v = 0; repeat(size) { v = v shl 8 or (bytes[at++].toInt() and 255) }; return v }
        for ((first, count) in index.chunked(2).filter { it.size == 2 }) for (i in 0 until count) {
            if (at + w.sum() > bytes.size) return
            val kind = field(w[0], 1)
            val a = field(w[1], 0)
            val b = field(w[2], 0)
            if (first + i in places) continue
            if (kind == 1) places[first + i] = Place(a, -1, 0) else if (kind == 2) places[first + i] = Place(0, a, b)
        }
    }

    private fun bySearching(): PdfDict {
        places.clear(); known.clear(); packed.clear()
        val top = LinkedHashMap<String, Any?>()
        var i = 0
        while (i < data.size) {
            val c = data[i].toInt()
            val fresh = i == 0 || PdfLexer.blank(data[i - 1].toInt()) || i >= 6 && starts(i - 6, "endobj")
            if (fresh && c in 48..57) {
                val x = PdfLexer(data, i, min(data.size, i + 40))
                val n = x.next(false) as? Double
                val g = if (n != null) x.next(false) as? Double else null
                x.skipBlank()
                if (g != null && starts(x.at, "obj")) { places[n!!.toInt()] = Place(i, -1, 0); i = x.at + 3; continue }
                while (i < data.size && data[i] in 48..57) i++
                continue
            }
            if (fresh && c == 't'.code && starts(i, "trailer")) (PdfLexer(data, i + 7).next() as? PdfDict)?.let { d -> for ((k, v) in d.entries) top[k] = v }
            i++
        }
        if (places.isEmpty()) throw UnreadablePlan(BAD)
        for (n in places.keys.toList()) {
            val v = load(n)
            val type = (dict(v)?.entries?.get("Type") as? PdfName)?.name
            if (type == "ObjStm" && v is PdfStream) for (inner in unpack(n).keys) if (inner !in places) places[inner] = Place(0, n, 0)
            if (type == "XRef" && v is PdfStream) for (k in listOf("Root", "Encrypt", "ID")) v.dict.entries[k]?.let { top[k] = it }
        }
        if (dict(dict(top["Root"])?.get("Pages")) == null) places.keys.lastOrNull { (dict(PdfRef(it, 0))?.entries?.get("Type") as? PdfName)?.name == "Catalog" }?.let { top["Root"] = PdfRef(it, 0) }
        known.clear()
        packed.clear()
        return PdfDict(top)
    }

    private fun starts(at: Int, word: String): Boolean { if (at < 0 || at + word.length > data.size) return false; for (i in word.indices) if (data[at + i].toInt() != word[i].code) return false; return true }
    private fun find(word: String, from: Int): Int { for (i in from..data.size - word.length) if (data[i].toInt() == word[0].code && starts(i, word)) return i; return -1 }

    // ── Pages ───────────────────────────────────────────────────────────────

    class Page(val dict: PdfDict, val resources: PdfDict, /** Left, bottom, right, top. */ val view: List<Double>, val turn: Int, val unit: Double)

    val pages: List<Page> by lazy {
        val out = mutableListOf<Page>()
        val seen = HashSet<Any>()
        fun walk(v: Any?, from: Map<String, Any?>) {
            if (v is PdfRef && !seen.add(v) || out.size >= 5000) return
            val d = dict(v) ?: return
            val here = from + INHERITED.mapNotNull { k -> d.entries[k]?.let { k to it } }
            val kids = list(d.entries["Kids"])
            if (kids != null && (d["Type"] as? PdfName)?.name != "Page") return kids.forEach { walk(it, here) }
            fun box(k: String) = numbers(here[k])?.takeIf { it.size >= 4 }?.let { (a, b, c, e) -> listOf(min(a, c), min(b, e), max(a, c), max(b, e)) }?.takeIf { it[2] > it[0] && it[3] > it[1] }
            val media = box("MediaBox") ?: listOf(0.0, 0.0, 612.0, 792.0)
            val crop = box("CropBox")?.let { c -> listOf(max(c[0], media[0]), max(c[1], media[1]), min(c[2], media[2]), min(c[3], media[3])) }?.takeIf { it[2] > it[0] && it[3] > it[1] } ?: media
            val turn = (value(here["Rotate"]) as? Double)?.toInt() ?: 0
            out += Page(d, dict(here["Resources"]) ?: PdfDict(emptyMap()), crop, if (turn % 90 != 0) 0 else (turn % 360 + 360) % 360, (d["UserUnit"] as? Double)?.takeIf { it > 0 } ?: 1.0)
        }
        walk(dict(trailer["Root"])?.entries?.get("Pages"), emptyMap())
        out
    }

    fun content(p: Page): ByteArray {
        val c = value(p.dict.entries["Contents"])
        val parts = (c as? List<*> ?: listOf(c)).mapNotNull { value(it) as? PdfStream }
        return Buffer().apply { for (s in parts) { write(PdfFilters.bytes(this@PdfFile, s)); writeByte(10) } }.readByteArray()
    }

    companion object {
        const val BAD = "Could not read this PDF file. It may be damaged."
        const val LOCKED = "This PDF is protected, so it can’t be read here. Save a copy without protection and import that."
        private val INHERITED = listOf("Resources", "MediaBox", "CropBox", "Rotate")
    }
}

internal object PdfFilters {
    /** What's packed in it. Pictures stay as they are: null. */
    fun unpacked(f: PdfFile, s: PdfStream): ByteArray? {
        fun list(vararg keys: String) = keys.firstNotNullOfOrNull { f.of(s.dict, it) }.let { if (it is List<*>) it.map(f::value) else listOfNotNull(it) }
        val names = list("Filter", "F").map { (it as? PdfName)?.name }
        val settings = list("DecodeParms", "DP")
        var data = s.raw
        names.forEachIndexed { i, name ->
            val with = settings.getOrNull(i) as? PdfDict
            fun n(k: String, usual: Int) = with?.let { f.of(it, k) as? Double }?.toInt() ?: usual
            data = when (name) {
                "FlateDecode", "Fl" -> predicted(inflate(data), ::n)
                "LZWDecode", "LZW" -> predicted(lzw(data, n("EarlyChange", 1)), ::n)
                "ASCIIHexDecode", "AHx" -> { val x = Buffer().writeByte('<'.code).write(data).writeByte('>'.code).readByteArray(); PdfLexer(x).next() as? ByteArray ?: data }
                "ASCII85Decode", "A85" -> ascii85(data)
                "RunLengthDecode", "RL" -> runs(data)
                "Crypt" -> data
                else -> return null
            }
        }
        return data
    }
    fun bytes(f: PdfFile, s: PdfStream) = unpacked(f, s) ?: ByteArray(0)

    /** As much as can be had: files are often cut short, or their sums are wrong. */
    fun inflate(data: ByteArray): ByteArray = tried(data, false).let { if (it.isEmpty() && data.size > 2) tried(data.copyOfRange(2, data.size), true) else it }
    private fun tried(data: ByteArray, bare: Boolean): ByteArray {
        val out = Buffer()
        val inflater = Inflater(bare)
        val source = InflaterSource(Buffer().write(data), inflater)
        try { while (out.size < LARGEST && source.read(out, 65536) != -1L) { } } catch (_: IOException) { } finally { try { source.close() } catch (_: IOException) { } }
        if (out.size >= LARGEST) throw UnreadablePlan("This PDF has too much in it to open on a phone. Save only the page with the floor plan, or import it on the website.")
        return out.readByteArray()
    }

    private fun predicted(data: ByteArray, n: (String, Int) -> Int): ByteArray {
        val kind = n("Predictor", 1)
        if (kind <= 1) return data
        val colors = n("Colors", 1).coerceIn(1, 32)
        val bits = n("BitsPerComponent", 8).coerceIn(1, 16)
        val pixel = max(1, colors * bits / 8)
        val row = (n("Columns", 1).coerceIn(1, 1_000_000) * colors * bits + 7) / 8
        if (kind == 2) {
            if (bits == 8) for (start in data.indices step row) for (i in start + pixel until min(data.size, start + row)) data[i] = (data[i] + data[i - pixel]).toByte()
            return data
        }
        val rows = (data.size + row) / (row + 1)
        val out = ByteArray(rows * row)
        for (y in 0 until rows) {
            val from = y * (row + 1)
            val how = data[from].toInt()
            val to = y * row
            for (x in 0 until row) {
                if (from + 1 + x >= data.size) return out.copyOf(to + x)
                val a = if (x >= pixel) out[to + x - pixel].toInt() and 255 else 0
                val b = if (y > 0) out[to + x - row].toInt() and 255 else 0
                val c = if (x >= pixel && y > 0) out[to + x - row - pixel].toInt() and 255 else 0
                val add = when (how) {
                    1 -> a; 2 -> b; 3 -> (a + b) / 2
                    4 -> { val p = a + b - c; val pa = kotlin.math.abs(p - a); val pb = kotlin.math.abs(p - b); val pc = kotlin.math.abs(p - c); if (pa <= pb && pa <= pc) a else if (pb <= pc) b else c }
                    else -> 0
                }
                out[to + x] = (data[from + 1 + x] + add).toByte()
            }
        }
        return out
    }

    private fun lzw(data: ByteArray, early: Int): ByteArray {
        val out = Buffer()
        val table = ArrayList<ByteArray>(4096)
        fun clear() { table.clear(); for (i in 0..255) table += byteArrayOf(i.toByte()); table += ByteArray(0); table += ByteArray(0) }
        clear()
        var bits = 0; var have = 0; var size = 9
        var last: ByteArray? = null
        for (b in data) {
            bits = bits shl 8 or (b.toInt() and 255)
            have += 8
            if (have < size) continue
            val code = bits ushr (have - size) and ((1 shl size) - 1)
            have -= size
            bits = bits and ((1 shl have) - 1)
            if (code == 256) { clear(); size = 9; last = null; continue }
            if (code == 257) break
            val before = last
            val word = if (code < table.size) table[code] else if (before != null) before + before[0] else break
            out.write(word)
            if (before != null && table.size < 4096) table += before + word[0]
            last = word
            size = when { table.size + early >= 2048 -> 12; table.size + early >= 1024 -> 11; table.size + early >= 512 -> 10; else -> 9 }
        }
        return out.readByteArray()
    }

    private fun ascii85(data: ByteArray): ByteArray {
        val out = Buffer()
        var v = 0L
        var n = 0
        for (b in data) {
            val c = b.toInt() and 255
            if (c == '~'.code) break
            if (PdfLexer.blank(c)) continue
            if (c == 'z'.code && n == 0) { out.writeInt(0); continue }
            if (c !in 33..117) continue
            v = v * 85 + (c - 33)
            if (++n == 5) { out.writeInt(v.toInt()); v = 0; n = 0 }
        }
        if (n > 1) { for (i in n until 5) v = v * 85 + 84; for (i in 0 until n - 1) out.writeByte((v shr (24 - i * 8)).toInt() and 255) }
        return out.readByteArray()
    }

    private fun runs(data: ByteArray): ByteArray {
        val out = Buffer()
        var i = 0
        while (i < data.size) {
            val n = data[i++].toInt() and 255
            if (n == 128) break
            if (n < 128) { val to = min(data.size, i + n + 1); out.write(data, i, to - i); i = to } else if (i < data.size) { val b = data[i++].toInt(); repeat(257 - n) { out.writeByte(b) } }
        }
        return out.readByteArray()
    }

    private const val LARGEST = 200L shl 20
}

/** Many PDFs are scrambled only against changes, and open without a password. */
internal class PdfLock private constructor(private val key: ByteArray, private val streams: How, private val strings: How) {
    private enum class How { PLAIN, RC4, AES }

    fun open(data: ByteArray, ref: PdfRef, stream: Boolean): ByteArray {
        val how = if (stream) streams else strings
        if (how == How.PLAIN) return data
        val mix = Buffer().write(key).writeByte(ref.number).writeByte(ref.number shr 8).writeByte(ref.number shr 16).writeByte(ref.generation).writeByte(ref.generation shr 8)
        if (how == How.AES) mix.writeUtf8("sAlT")
        val k = mix.readByteString().md5().toByteArray().copyOf(min(16, key.size + 5))
        return if (how == How.RC4) rc4(k, data) else Aes(k).open(data)
    }

    companion object {
        private val PAD = intArrayOf(0x28, 0xBF, 0x4E, 0x5E, 0x4E, 0x75, 0x8A, 0x41, 0x64, 0x00, 0x4E, 0x56, 0xFF, 0xFA, 0x01, 0x08, 0x2E, 0x2E, 0x00, 0xB6, 0xD0, 0x68, 0x3E, 0x80, 0x2F, 0x0C, 0xA9, 0xFE, 0x64, 0x53, 0x69, 0x7A).map { it.toByte() }.toByteArray()

        /** null: it takes a password, or a newer kind of lock. */
        fun of(e: PdfDict, f: PdfFile, id: ByteArray): PdfLock? {
            fun n(k: String) = (f.of(e, k) as? Double)
            val v = n("V")?.toInt() ?: 0
            val r = n("R")?.toInt() ?: return null
            val owner = (f.of(e, "O") as? ByteArray)?.takeIf { it.size >= 32 } ?: return null
            val user = f.of(e, "U") as? ByteArray ?: return null
            if ((f.of(e, "Filter") as? PdfName)?.name != "Standard" || v !in listOf(1, 2, 4) || r > 4) return null
            val size = if (v == 1) 5 else if (v == 4) 16 else ((n("Length") ?: 40.0) / 8).toInt().coerceIn(5, 16)
            val mix = Buffer().write(PAD).write(owner, 0, 32).writeIntLe((n("P") ?: 0.0).toLong().toInt()).write(id)
            if (r >= 4 && f.of(e, "EncryptMetadata") == false) mix.writeInt(-1)
            var key = mix.readByteString().md5().toByteArray()
            if (r >= 3) repeat(50) { key = key.copyOf(size).toByteString().md5().toByteArray() }
            key = key.copyOf(size)
            // The empty password has to give what the file says it gives.
            val made = if (r == 2) rc4(key, PAD) else {
                var x = rc4(key, Buffer().write(PAD).write(id).readByteString().md5().toByteArray())
                for (i in 1..19) x = rc4(ByteArray(size) { (key[it].toInt() xor i).toByte() }, x)
                x
            }
            if (user.size < made.size || made.indices.any { made[it] != user[it] }) return null
            fun how(k: String): How {
                if (v != 4) return How.RC4
                val name = (f.of(e, k) as? PdfName)?.name ?: "Identity"
                val filter = f.dict(f.dict(f.of(e, "CF"))?.entries?.get(name)) ?: return How.PLAIN
                return when ((f.of(filter, "CFM") as? PdfName)?.name) { "V2" -> How.RC4; "AESV2" -> How.AES; else -> How.PLAIN }
            }
            return PdfLock(key, how("StmF"), how("StrF"))
        }

        fun rc4(key: ByteArray, data: ByteArray): ByteArray {
            val s = IntArray(256) { it }
            var j = 0
            for (i in 0..255) { j = (j + s[i] + (key[i % key.size].toInt() and 255)) and 255; val t = s[i]; s[i] = s[j]; s[j] = t }
            var a = 0
            var b = 0
            return ByteArray(data.size) { i -> a = (a + 1) and 255; b = (b + s[a]) and 255; val t = s[a]; s[a] = s[b]; s[b] = t; (data[i].toInt() xor s[(s[a] + s[b]) and 255]).toByte() }
        }
    }

    /** AES-128 in blocks that depend on the one before, the first 16 bytes being the start. */
    private class Aes(key: ByteArray) {
        private val round = IntArray(176)
        init {
            for (i in 0..15) round[i] = key[i].toInt() and 255
            var mix = 1
            for (i in 16 until 176 step 4) {
                var t = intArrayOf(round[i - 4], round[i - 3], round[i - 2], round[i - 1])
                if (i % 16 == 0) { t = intArrayOf(BOX[t[1]] xor mix, BOX[t[2]], BOX[t[3]], BOX[t[0]]); mix = twice(mix) }
                for (k in 0..3) round[i + k] = round[i - 16 + k] xor t[k]
            }
        }

        fun open(data: ByteArray): ByteArray {
            if (data.size < 32) return ByteArray(0)
            val out = ByteArray((data.size - 16) / 16 * 16)
            val s = IntArray(16)
            val t = IntArray(16)
            for (at in out.indices step 16) {
                for (i in 0..15) s[i] = (data[at + 16 + i].toInt() and 255) xor round[160 + i]
                for (r in 9 downTo 0) {
                    for (c in 0..3) for (w in 0..3) t[(c + w) % 4 * 4 + w] = UNBOX[s[c * 4 + w]]
                    for (i in 0..15) t[i] = t[i] xor round[r * 16 + i]
                    if (r == 0) { t.copyInto(s); break }
                    for (c in 0..3) for (w in 0..3) s[c * 4 + w] = times(t[c * 4 + w], 14) xor times(t[c * 4 + (w + 1) % 4], 11) xor times(t[c * 4 + (w + 2) % 4], 13) xor times(t[c * 4 + (w + 3) % 4], 9)
                }
                for (i in 0..15) out[at + i] = (s[i] xor (data[at + i].toInt() and 255)).toByte()
            }
            val pad = out.last().toInt()
            return if (pad in 1..16) out.copyOf(out.size - pad) else out
        }

        private companion object {
            fun twice(v: Int) = (v shl 1) xor (if (v and 128 != 0) 0x11B else 0)
            fun times(a: Int, b: Int): Int { var x = a; var y = b; var out = 0; while (y != 0) { if (y and 1 != 0) out = out xor x; x = twice(x); y = y shr 1 }; return out }
            val BOX = IntArray(256).also { box ->
                var p = 1
                var q = 1
                do {
                    p = p xor twice(p) and 255
                    q = q xor (q shl 1); q = q xor (q shl 2); q = q xor (q shl 4); q = q and 255
                    if (q and 128 != 0) q = q xor 9
                    fun turned(n: Int) = (q shl n or (q shr (8 - n))) and 255
                    box[p] = q xor turned(1) xor turned(2) xor turned(3) xor turned(4) xor 0x63
                } while (p != 1)
                box[0] = 0x63
            }
            val UNBOX = IntArray(256).also { for (i in 0..255) it[BOX[i]] = i }
        }
    }
}
