package app.decorait.core.wood

import app.decorait.core.plan.Measure
import app.decorait.core.plan.jsRound
import kotlin.math.abs
import kotlin.math.max

/** Boards of one size: how many, "24 × 6 × 0.75", and their board feet together. */
data class CutRow(val count: Int, val size: String, val feet: String)

/** Part of a length of lumber: a [piece] to keep, or the leftover. [share] of the whole length, from 0 to 1. The saw's cuts are the gaps. */
data class CutPart(val piece: Boolean, val inches: String, val share: Double, /** Before it, for the saw. */ val gap: Double)

/** Lumber of one profile to buy, and how to cut each length. */
class CutGroup internal constructor(val name: String, /** "2 × 96″ stock" */ val line: String, val lengths: List<List<CutPart>>) {
    /** For a screen reader, one for each length. */
    val said get() = lengths.map { l -> l.filter { it.piece }.joinToString(", ") { it.inches } + (l.find { !it.piece }?.let { "; ${it.inches} left over" } ?: "; nothing left over") }
}

class CutPlan internal constructor(val pieces: Int, val waste: String, val warnings: List<String>, val groups: List<CutGroup>)

/** The cut list and what to buy for it, worked out as on the web. */
internal object Cuts {
    private class Size(val board: Board, var count: Int = 1)

    private fun hundredths(n: Double) = jsRound(n * 100).toLong()

    private fun sizes(boards: List<Board>): List<Size> {
        val found = LinkedHashMap<List<Long>, Size>()
        for (b in boards) {
            val key = listOf(hundredths(b.length), hundredths(b.width), hundredths(b.thickness))
            found[key]?.let { it.count++ } ?: run { found[key] = Size(b) }
        }
        return found.values.toList()
    }

    fun list(boards: List<Board>) = sizes(boards).map { s -> CutRow(s.count, s.board.run { "${inches(length)} × ${inches(width)} × ${inches(thickness)}" }, Measure.fixed(s.board.feet * s.count, 2)) }

    fun feet(boards: List<Board>) = Measure.fixed(sizes(boards).sumOf { it.board.feet * it.count }, 2)

    private fun type(width: Double, thickness: Double) = WoodCatalog.lumber.find { abs(it.width - width) < 0.01 && abs(it.thickness - thickness) < 0.01 }
    fun profile(width: Double, thickness: Double) = type(width, thickness)?.name ?: "${inches(thickness)}″ × ${inches(width)}″"

    /** Longest first, each into the first length it fits. [kerf] is lost between two pieces. */
    fun pack(lengths: List<Double>, stock: Double, kerf: Double): List<List<Double>> {
        class Bin(val pieces: MutableList<Double>, var used: Double)
        val bins = mutableListOf<Bin>()
        for (l in lengths.sortedDescending()) {
            val bin = bins.find { it.used + kerf + l <= stock + 1e-6 }
            if (bin == null) bins += Bin(mutableListOf(l), l) else { bin.pieces += l; bin.used += kerf + l }
        }
        return bins.map { it.pieces }
    }

    /** @param stock how long lumber is when it's no size a store keeps */
    fun plan(boards: List<Board>, kerf: Double, stock: Double): CutPlan {
        val groups = LinkedHashMap<List<Long>, MutableList<Board>>()
        for (b in boards) { val key = listOf(hundredths(b.width), hundredths(b.thickness)); (groups[key] ?: mutableListOf<Board>().also { groups[key] = it }) += b }
        val warnings = mutableListOf<String>()
        var pieces = 0
        var bought = 0.0
        val made = groups.values.map { all ->
            val first = all.first()
            val name = profile(first.width, first.thickness)
            val whole = type(first.width, first.thickness)?.length ?: stock
            val long = all.count { it.length > whole + 1e-6 }
            if (long > 0) warnings += "$name: $long ${if (long == 1) "piece is" else "pieces are"} longer than the ${inches(whole)}″ stock. Buy longer stock or split the cut."
            val bins = pack(all.map { it.length }, whole, kerf)
            pieces += bins.size
            bought += bins.size * whole
            CutGroup(name, "${bins.size} × ${inches(whole)}″ stock", bins.map { bin ->
                // One longer than the stock fills it.
                val scale = max(whole, bin.sum() + kerf * (bin.size - 1))
                val left = whole - bin.sum() - kerf * (bin.size - 1)
                bin.mapIndexed { i, l -> CutPart(true, "${inches(l)}″", l / scale, if (i == 0) 0.0 else kerf / scale) } + if (left > 0.01) listOf(CutPart(false, "${inches(left)}″", left / scale, 0.0)) else emptyList()
            })
        }
        return CutPlan(pieces, Measure.fixed(if (bought > 0) (1 - boards.sumOf { it.length } / bought) * 100 else 0.0, 1) + "%", warnings, made)
    }

    fun csv(boards: List<Board>): String {
        fun cell(s: String) = if (s.any { it in ",\"\n" }) "\"${s.replace("\"", "\"\"")}\"" else s
        val rows = listOf(listOf("Qty", "Length (in)", "Width (in)", "Thickness (in)", "Profile", "Board feet")) +
            sizes(boards).map { s -> s.board.run { listOf("${s.count}", inches(length), inches(width), inches(thickness), profile(width, thickness), Measure.fixed(feet * s.count, 2)) } } +
            listOf(emptyList(), listOf("", "", "", "", "Total board feet", feet(boards)))
        return rows.joinToString("\r\n") { it.joinToString(",", transform = ::cell) }
    }
}
