package app.decorait.core.area

import app.decorait.core.design.PixelSize
import app.decorait.core.image.Pixels
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/** What typed words want done with the area (the web app's src/prompts.js). */
internal object AreaWords {
    enum class Kind { CHANGE, KEEP, ERASE }

    private const val THIS = "(?:this|these|that|those|it|them|the (?:selected|marked|highlighted|painted) (?:area|item|thing|part)s?)"
    private const val REMOVE = "remove|delete|erase|get rid of|take (?:out|away)|clear (?:out|away)"
    private val removal = Regex("\\b($REMOVE)\\b", RegexOption.IGNORE_CASE)
    private val inverse = Regex(
        listOf(
            "\\b(?:everything|anything|all)\\s+(?:else|but|except|apart|other)\\b",
            "\\b(?:the\\s+)?rest of (?:the )?(?:room|photo|picture|image|space)\\b",
            "\\b(?:change|edit|remove|clear|empty|restyle|redo|paint)\\s+the rest\\b",
            "\\b(?:except|but not|other than|apart from|besides|aside from|excluding|save for)\\s+(?:for\\s+)?$THIS",
            "\\b(?:keep|leave|preserve|protect|save|retain)\\s+(?:only\\s+|just\\s+)?$THIS(?=\\s*(?:$|[,.;]|and\\b|but\\b|as (?:it )?is\\b|the same\\s*(?:$|[,.;]|and\\b)|unchanged\\b|untouched\\b|intact\\b|alone\\b|exactly\\b|where\\b|in place\\b))",
            "\\b(?:only|just)\\s+keep\\b",
            "\\b(?:don'?t|do not|never|without)\\s+(?:change|changing|touch|touching|edit|editing|alter|altering|move|moving|remove|removing)\\s+$THIS",
            "\\b(?:around|surrounding)\\s+$THIS",
        ).joinToString("|"),
        RegexOption.IGNORE_CASE,
    )
    private val pureRemoval = Regex("^(?:please\\s+)?(?:(?:$REMOVE)(?:\\s+$THIS)?|(?:take|get|clear)\\s+$THIS\\s+(?:out|away))(?:\\s+(?:from|out of) (?:the )?(?:room|photo|picture|image))?$", RegexOption.IGNORE_CASE)

    /** Phones type curly apostrophes. */
    private fun plain(text: String) = text.replace('’', '\'').trim().trimEnd { it == '.' || it == '!' || it.isWhitespace() }

    fun kind(text: String) = plain(text).let { if (inverse.containsMatchIn(it)) Kind.KEEP else if (pureRemoval.containsMatchIn(it)) Kind.ERASE else Kind.CHANGE }
    fun removes(text: String) = removal.containsMatchIn(plain(text))
}

/**
 * Showing a model which part of a picture is meant, and putting only that
 * part of its answer back: the web app's src/maskEditor.js, which explains
 * why each step is there.
 */
internal object AreaEdit {
    private const val WORK_SIZE = 384

    /** The picture with the area marked in magenta. [picture] is drawn on. */
    fun marked(picture: Pixels, area: Mask): Pixels {
        val mask = area.at(picture.width, picture.height)
        val ring = mask.grown(max(3, rounded(min(picture.width, picture.height) * 0.006)))
        for (i in mask.alpha.indices) {
            val inside = mask.alpha.u(i) / 255.0
            val line = ring.alpha.u(i) / 255.0 * (1 - inside)
            if (inside == 0.0 && line == 0.0) continue
            for (c in 0..2) {
                val ink = if (c == 1) 0 else 255
                val tinted = picture.rgba.u(i * 4 + c).let { it + (ink - it) * 0.4 * inside }
                picture.rgba[i * 4 + c] = rounded(tinted + (ink - tinted) * line).toByte()
            }
        }
        return picture
    }

    /** What the eraser takes out, white on black: a little more than was picked, so no rim is left. */
    fun eraseMask(area: Mask, w: Int, h: Int): Pixels {
        val grown = area.at(w, h).grown(max(3, rounded(min(w, h) * 0.012)))
        return Pixels(w, h, ByteArray(w * h * 4) { if (it and 3 == 3) -1 else grown.alpha[it shr 2] })
    }

    /** The part of the picture around the area, for asking what it is. null when nothing is picked. */
    fun closeUp(area: Mask): Box? {
        val scale = min(1.0, 256.0 / max(area.width, area.height))
        val small = area.at(max(1, rounded(area.width * scale)), max(1, rounded(area.height * scale)))
        val box = Segment("", "", BooleanArray(small.alpha.size) { small.alpha.u(it) > 127 }, small.width, small.height).box ?: return null
        // Generous: a stroke often covers only part of the thing.
        val pad = max((box.right - box.left) * area.width, (box.bottom - box.top) * area.height)
        val px = pad / area.width
        val py = pad / area.height
        return Box(max(0.0, box.left - px), max(0.0, box.top - py), min(1.0, box.right + px), min(1.0, box.bottom + py))
    }

    // ── Putting it back ─────────────────────────────────────────────────────

    /** @param changed how much of the area is different; @param marker how much of it still shows the magenta */
    class Result(val picture: Pixels, val changed: Double, val marker: Double)

    /** The size changes are looked for at: small, so the noise every model leaves averages away. */
    fun workSize(w: Int, h: Int): PixelSize {
        val s = min(1.0, WORK_SIZE.toDouble() / max(w, h))
        return PixelSize(max(8, rounded(w * s)), max(8, rounded(h * s)))
    }

    /**
     * What the model changed on the thing picked, in the picture it came from; everything else as it was.
     * @param edited stretched to the original's size: drawn on, and returned
     * @param smallOriginal and @param smallEdited: both at [workSize]
     */
    fun putBack(original: Pixels, edited: Pixels, smallOriginal: Pixels, smallEdited: Pixels, area: Mask): Result {
        val w = smallOriginal.width
        val h = smallOriginal.height
        val picked = area.at(w, h).alpha
        val o = softened(smallOriginal)
        val e = softened(smallEdited)
        val kept = keepMask(o, e, picked, w, h)
        val alpha = Mask(w, h, ByteArray(w * h) { if (kept.keep[it]) -1 else 0 })
            .feathered(max(2.0, rounded(min(original.width, original.height) * 0.006).toDouble()), original.width, original.height)
        blend(original, edited) { x, y -> alpha.at(x, y) }
        return Result(edited, kept.changed, markerLeft(o, e, picked, w, h))
    }

    /** "Keep this": the model's picture everywhere but the area. [edited] is drawn on. */
    fun putAreaBack(original: Pixels, edited: Pixels, area: Mask) {
        val soft = area.feathered(max(2.0, rounded(min(original.width, original.height) * 0.005).toDouble()), original.width, original.height)
        blend(original, edited) { x, y -> 1 - soft.at(x, y) }
    }

    private inline fun blend(original: Pixels, edited: Pixels, share: (Int, Int) -> Float) {
        for (y in 0 until original.height) for (x in 0 until original.width) {
            val a = share(x, y)
            val i = (y * original.width + x) * 4
            if (a >= 0.999f) continue
            for (c in i..i + 2) edited.rgba[c] = if (a <= 0.001f) original.rgba[c] else rounded(original.rgba.u(c) + (edited.rgba.u(c) - original.rgba.u(c)) * a.toDouble()).toByte()
        }
    }

    /** Three bytes' worth a pixel, blurred by one pixel. */
    private fun softened(p: Pixels): ByteArray {
        val out = p.rgba.copyOf()
        for (c in 0..2) {
            val soft = blurred(FloatArray(p.width * p.height) { p.rgba.u(it * 4 + c).toFloat() }, p.width, p.height, 1.0)
            for (i in soft.indices) out[i * 4 + c] = rounded(soft[i].toDouble()).coerceIn(0, 255).toByte()
        }
        return out
    }

    private fun isMarker(p: ByteArray, o: Int): Boolean {
        val r = p.u(o); val g = p.u(o + 1); val b = p.u(o + 2)
        val most = maxOf(r, g, b)
        val least = minOf(r, g, b)
        return most >= 90 && most - least >= 0.38 * most && g == least && r - g > 60 && b - g > 60 && abs(r - b) < 0.45 * most
    }

    /** The share of the area that shows the marker where the original doesn't. */
    fun markerLeft(orig: ByteArray, edit: ByteArray, picked: ByteArray, w: Int, h: Int): Double {
        val near = dilate(BooleanArray(w * h) { picked.u(it) > 127 }, w, h, 2)
        var area = 0
        var left = 0
        for (i in near.indices) if (near[i]) { area++; if (isMarker(edit, i * 4) && !isMarker(orig, i * 4)) left++ }
        return if (area == 0) 0.0 else left.toDouble() / area
    }

    /** Is anything set (or, [all]: everything) within [r] cells each way? */
    private fun window(m: BooleanArray, w: Int, h: Int, r: Int, value: Boolean): BooleanArray {
        val rows = BooleanArray(m.size)
        for (y in 0 until h) {
            var last = -r - 1
            var ahead = 0
            for (x in 0 until w) {
                while (ahead < min(w, x + r + 1)) { if (m[y * w + ahead] == value) last = ahead; ahead++ }
                rows[y * w + x] = last >= x - r
            }
        }
        val out = BooleanArray(m.size)
        for (x in 0 until w) {
            var last = -r - 1
            var ahead = 0
            for (y in 0 until h) {
                while (ahead < min(h, y + r + 1)) { if (rows[ahead * w + x]) last = ahead; ahead++ }
                out[y * w + x] = last >= y - r
            }
        }
        return out
    }

    private fun dilate(m: BooleanArray, w: Int, h: Int, r: Int) = window(m, w, h, r, true)
    private fun erode(m: BooleanArray, w: Int, h: Int, r: Int) = window(m, w, h, r, false).also { for (i in it.indices) it[i] = !it[i] }
    private fun open(m: BooleanArray, w: Int, h: Int, r: Int) = dilate(erode(m, w, h, r), w, h, r)
    private fun close(m: BooleanArray, w: Int, h: Int, r: Int) = erode(dilate(m, w, h, r), w, h, r)

    /** One joined-up change: whether it touches the area, and its mean change of color. */
    private class Change { var touches = false; var size = 0; val by = DoubleArray(3) }

    private fun sameKind(a: Change, b: DoubleArray): Boolean {
        val ma = sqrt(a.by.sumOf { it * it })
        val mb = sqrt(b.sumOf { it * it })
        if (ma == 0.0 || mb == 0.0) return false
        return (0..2).sumOf { a.by[it] * b[it] } / (ma * mb) > 0.85 && ma / mb > 0.5 && ma / mb < 2
    }

    class Kept(val keep: BooleanArray, val changed: Double)

    /** Which pixels of an edit to keep: the thing picked, however much of it was marked, and the light it cast. */
    fun keepMask(orig: ByteArray, edit: ByteArray, picked: ByteArray, w: Int, h: Int): Kept {
        val n = w * h
        val diff = IntArray(n) { i -> (0..2).maxOf { abs(orig.u(i * 4 + it) - edit.u(i * 4 + it)) } }
        val hist = IntArray(256)
        for (d in diff) hist[d]++
        var seen = 0
        val median = hist.indices.first { seen += hist[it]; seen >= n / 2.0 }
        val high = max(24, median * 3)
        val low = max(10, rounded(median * 1.6) + 4)
        val strong = close(open(BooleanArray(n) { diff[it] > high }, w, h, 1), w, h, 3)
        val weak = close(open(BooleanArray(n) { diff[it] > low }, w, h, 1), w, h, 2)
        val s = BooleanArray(n) { picked.u(it) > 127 }
        val near = dilate(s, w, h, 4)

        val labels = IntArray(n) { -1 }
        val changes = mutableListOf<Change>()
        val stack = IntStack()
        for (start in 0 until n) {
            if (!strong[start] || labels[start] != -1) continue
            val c = Change()
            labels[start] = changes.size
            stack.push(start)
            while (!stack.isEmpty) {
                val i = stack.pop()
                c.size++
                for (k in 0..2) c.by[k] += (edit.u(i * 4 + k) - orig.u(i * 4 + k)).toDouble()
                if (near[i]) c.touches = true
                beside(i, w, n) { if (labels[it] == -1 && strong[it]) { labels[it] = changes.size; stack.push(it) } }
            }
            for (k in 0..2) c.by[k] /= c.size.toDouble()
            changes += c
        }
        // The rest of the thing may not be joined to what was marked: a headboard past the duvet.
        val target = DoubleArray(3)
        val size = changes.filter { it.touches }.onEach { c -> for (k in 0..2) target[k] += c.by[k] * c.size }.sumOf { it.size }
        if (size > 0) for (k in 0..2) target[k] /= size.toDouble()
        val ours = changes.map { it.touches || (size > 0 && sameKind(it, target)) }
        val thing = BooleanArray(n) { labels[it] >= 0 && ours[labels[it]] }
        val others = BooleanArray(n) { labels[it] >= 0 && !ours[labels[it]] }
        val barrier = dilate(others, w, h, 3)

        // Out from the thing, through the weaker change joined to it.
        val grown = thing.copyOf()
        for (i in 0 until n) if (thing[i]) stack.push(i)
        while (!stack.isEmpty) beside(stack.pop(), w, n) { if (!grown[it] && weak[it] && !barrier[it]) { grown[it] = true; stack.push(it) } }
        val runaway = grown.count { it } > n * 0.5 && thing.count { it } < n * 0.3

        val margin = max(2, rounded(min(w, h) * 0.015))
        val keep = dilate(close(BooleanArray(n) { (if (runaway) thing[it] else grown[it]) || s[it] }, w, h, 2), w, h, margin)
        val fence = dilate(others, w, h, margin)
        for (i in 0 until n) if (fence[i] && !s[i]) keep[i] = false
        val marked = s.count { it }
        return Kept(keep, if (marked == 0) 0.0 else (0 until n).count { s[it] && diff[it] > high }.toDouble() / marked)
    }
}
