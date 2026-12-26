package app.decorait.core.area

import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

internal data class Box(val left: Double, val top: Double, val right: Double, val bottom: Double)

/**
 * One outline from the server (POST /api/segment): a wall, a sofa. [bits] is
 * a small grid of it, [gw] by [gh], to look a tap up in.
 */
internal class Segment(
    val id: String,
    val label: String,
    val bits: BooleanArray,
    val gw: Int,
    val gh: Int,
    /** Its picture, white inside; null for one made of others. */
    val png: ByteArray? = null,
    val group: Boolean = false,
    val members: List<String> = emptyList(),
    /** Things in front of this wall, floor or ceiling, taken out of it. */
    val cut: List<String> = emptyList(),
) {
    /** Share of the picture it covers. */
    val area: Double
    val box: Box?
    internal val ring by lazy(LazyThreadSafetyMode.NONE) { Segments.ringOf(this) }
    internal var withOn: Segment? = null

    init {
        var n = 0
        var x0 = gw; var y0 = gh; var x1 = -1; var y1 = -1
        for (y in 0 until gh) for (x in 0 until gw) if (bits[y * gw + x]) {
            n++
            x0 = min(x0, x); x1 = max(x1, x); y0 = min(y0, y); y1 = max(y1, y)
        }
        area = n.toDouble() / (gw * gh)
        box = if (n == 0) null else Box(x0.toDouble() / gw, y0.toDouble() / gh, (x1 + 1.0) / gw, (y1 + 1.0) / gh)
    }

    fun with(bits: BooleanArray, cut: List<String>) = Segment(id, label, bits, gw, gh, png, group, members, cut)
    fun hit(x: Double, y: Double) = x >= 0 && x < 1 && y >= 0 && y < 1 && bits[floor(y * gh).toInt() * gw + floor(x * gw).toInt()]
    fun fits(other: Segment) = gw == other.gw && gh == other.gh
}

/** Which outline a tap picks: the web app's src/segments.js, which explains the rules. */
internal object Segments {
    private const val SAME_THING_IOU = 0.85
    private const val MIN_AREA = 0.0015
    private const val CUT_MAX_SHARE = 0.5
    private const val SURROUND_SHARE = 0.4
    private const val RING = 2
    private const val ON_IT_SHARE = 0.3
    private const val ON_IT_PASSES = 3
    private const val ON_IT_MARGIN = 0.15

    private val surfaces = setOf("wall", "floor", "ceiling")
    private val furniture = setOf("sofa", "chair", "table", "bed", "lamp", "plant", "pillow", "rug", "curtain", "cabinet")
    private val openings = setOf("window", "door", "door frame", "window frame")
    private val plurals = mapOf("shelf" to "shelves", "artwork" to "art", "countertop" to "countertops")
    fun isSurface(label: String) = label in surfaces
    fun isFurniture(label: String) = label in furniture
    fun isOpening(label: String) = label in openings

    /** "Sofa", "All sofas". */
    fun name(s: Segment) = if (s.group) "All ${plurals[s.label] ?: "${s.label}s"}" else s.label.replaceFirstChar { it.uppercaseChar() }

    /** The outlines as they came → what can be picked. */
    fun prepared(found: List<Segment>) = grouped(cutFromSurfaces(cleaned(found)))

    fun cleaned(found: List<Segment>): List<Segment> {
        val kept = mutableListOf<Segment>()
        for (s in found) if (s.area >= MIN_AREA && kept.none { it.fits(s) && overlap(it.bits, s.bits) >= SAME_THING_IOU }) kept += s
        return kept
    }

    private fun overlap(a: BooleanArray, b: BooleanArray): Double {
        var both = 0
        var either = 0
        for (i in a.indices) { if (a[i] && b[i]) both++; if (a[i] || b[i]) either++ }
        return if (either == 0) 0.0 else both.toDouble() / either
    }

    fun cutFromSurfaces(all: List<Segment>): List<Segment> {
        val things = all.filter { !it.group && !isSurface(it.label) }
        return all.map { s ->
            if (s.group || !isSurface(s.label)) return@map s
            val n = s.area * s.gw * s.gh
            val bits = s.bits.copyOf()
            val cut = mutableListOf<String>()
            for (t in things) {
                if (!t.fits(s)) continue
                val both = bits.indices.count { t.bits[it] && s.bits[it] }
                if (both == 0 || both / n > CUT_MAX_SHARE) continue
                for (i in bits.indices) if (t.bits[i]) bits[i] = false
                cut += t.id
            }
            if (cut.isEmpty()) s else s.with(bits, cut)
        }
    }

    /** "All walls", for each label found more than once. */
    fun grouped(all: List<Segment>): List<Segment> = all + all.filter { !it.group }.groupBy { it.label }.mapNotNull { (label, members) ->
        val first = members.first()
        if (members.size < 2 || members.any { !it.fits(first) }) null
        else Segment("all-$label", label, BooleanArray(first.bits.size) { i -> members.any { it.bits[i] } }, first.gw, first.gh, group = true, members = members.map { it.id })
    }

    /** Cells just outside an outline. */
    fun ringOf(s: Segment): IntArray {
        val box = s.box ?: return IntArray(0)
        val out = mutableListOf<Int>()
        for (y in max(0, floor(box.top * s.gh).toInt() - RING)..min(s.gh - 1, ceil(box.bottom * s.gh).toInt() + RING)) {
            for (x in max(0, floor(box.left * s.gw).toInt() - RING)..min(s.gw - 1, ceil(box.right * s.gw).toInt() + RING)) {
                if (s.bits[y * s.gw + x]) continue
                val near = (max(0, y - RING)..min(s.gh - 1, y + RING)).any { yy -> (max(0, x - RING)..min(s.gw - 1, x + RING)).any { xx -> s.bits[yy * s.gw + xx] } }
                if (near) out += y * s.gw + x
            }
        }
        return out.toIntArray()
    }

    fun surrounds(outer: Segment, inner: Segment, bits: BooleanArray = outer.bits, box: Box? = outer.box, share: Double = SURROUND_SHARE, margin: Double = 0.05): Boolean {
        if (outer === inner || outer.group || outer.area <= inner.area || !outer.fits(inner)) return false
        val b = box ?: return false
        val c = inner.box ?: return false
        if (c.left < b.left - margin || c.right > b.right + margin || c.top < b.top - margin || c.bottom > b.bottom + margin) return false
        val ring = inner.ring
        return ring.isNotEmpty() && ring.count { bits[it] }.toDouble() / ring.size >= share
    }

    /** A sofa and its pillows. */
    private fun withWhatsOnIt(outer: Segment, all: List<Segment>): Segment = outer.withOn ?: run {
        var whole = Segment("${outer.id}+on", outer.label, outer.bits.copyOf(), outer.gw, outer.gh, members = listOf(outer.id))
        val on = mutableListOf<Segment>()
        for (pass in 0 until ON_IT_PASSES) {
            val more = all.filter { !it.group && it !== outer && it !in on && !isSurface(it.label) && surrounds(outer, it, whole.bits, whole.box, ON_IT_SHARE, ON_IT_MARGIN) }
            if (more.isEmpty()) break
            on += more
            whole = Segment(whole.id, whole.label, BooleanArray(whole.bits.size) { i -> whole.bits[i] || more.any { it.bits[i] } }, whole.gw, whole.gh, members = listOf(outer.id) + on.map { it.id })
        }
        whole.also { outer.withOn = it }
    }

    /** Everything under a point, smallest first, then what surrounds the smallest of them. */
    fun under(all: List<Segment>, x: Double, y: Double): List<Segment> {
        val order = compareBy<Segment>({ it.area }, { it.group })
        val under = all.filter { it.hit(x, y) }.sortedWith(order)
        val smallest = under.firstOrNull() ?: return emptyList()
        val around = all.filter { !it.group && it !in under && surrounds(it, smallest) }.map { if (isSurface(it.label)) it else withWhatsOnIt(it, all) }
        return (under + around).sortedWith(order)
    }

    class Tap(val remove: Set<String>, val add: Segment?)

    /** The smallest thing first; tapped again, the next bigger; past the biggest, nothing. */
    fun tap(under: List<Segment>, selected: Set<String>): Tap {
        val top = under.indexOfLast { it.id in selected }
        return Tap(under.map { it.id }.filter { it in selected }.toSet(), under.getOrNull(top + 1))
    }

    /** "Sofa", "Sofa and wall", "5 things". */
    fun text(labels: List<String>): String {
        val names = labels.distinct()
        if (names.size > 3) return "${names.size} things"
        val said = names.mapIndexed { i, n -> if (i == 0) n else n.replaceFirstChar { it.lowercaseChar() } }
        return if (said.size < 2) said.joinToString("") else "${said.dropLast(1).joinToString(", ")} and ${said.last()}"
    }
}
