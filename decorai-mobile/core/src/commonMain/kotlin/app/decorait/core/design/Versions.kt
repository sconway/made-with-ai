package app.decorait.core.design

import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.ln
import kotlin.math.max

data class PixelSize(val width: Int, val height: Int)

/** Rules about a room's versions that don't need the server. */
object Versions {
    /** Long side, in pixels, from which a version counts as HD already. */
    const val HD_MIN_LONG_SIDE = 2000
    private const val GRID_CELLS = 6

    fun isHd(upscaled: Boolean, size: PixelSize?) =
        upscaled || (size != null && max(size.width, size.height) >= HD_MIN_LONG_SIDE)

    /**
     * On a tablet the versions are two rows of three: which ones go behind
     * "+N more" (src/historyFold.js). [ids]: the original first, then oldest first.
     */
    fun folded(ids: List<String>, activeId: String?): Set<String> {
        if (ids.size <= GRID_CELLS) return emptySet()
        val shown = mutableSetOf(ids.first())
        if (activeId != null && activeId in ids) shown += activeId
        for (id in ids.drop(1).asReversed()) { if (shown.size >= GRID_CELLS - 1) break; shown += id }
        return ids.filterNot { it in shown }.toSet()
    }

    private val NANO_SIZES = listOf(
        1024 to 1024, 1248 to 832, 832 to 1248, 1184 to 864, 864 to 1184,
        1152 to 896, 896 to 1152, 1344 to 768, 768 to 1344, 1536 to 672,
    )

    /**
     * The size to stretch a photo to before an area edit on the free model, so
     * the result fits back exactly (src/nanoShape.js). null: send it as it is.
     */
    fun nanoInputSize(width: Int, height: Int): PixelSize? {
        if (width <= 0 || height <= 0) return null
        val ratio = width.toDouble() / height
        val (w, h) = NANO_SIZES.minBy { (w, h) -> abs(ln(w.toDouble() / h / ratio)) }
        val target = w.toDouble() / h
        val size = if (target > ratio) PixelSize(floor(height * target + 0.5).toInt(), height)
        else PixelSize(width, floor(width / target + 0.5).toInt())
        return size.takeUnless { it.width == width && it.height == height }
    }
}

/** What a room is called before anyone names it, and its line in the library (src/rooms.js). */
object RoomNames {
    private val kinds = listOf(
        Regex("\\b(crib|changing table)\\b") to "Nursery",
        Regex("\\bbed\\b|\\bbed frame\\b|\\bheadboard\\b|\\bnightstand\\b") to "Bedroom",
        Regex("\\bdining (table|chairs?)\\b") to "Dining room",
        Regex("\\bdesk\\b|\\boffice chair\\b") to "Office",
        Regex("\\b(kitchen island|bar stools?)\\b") to "Kitchen",
        Regex("\\b(vanity|bathtub|bath mat)\\b") to "Bathroom",
        Regex("\\b(sofa|couch|sectional|armchair|coffee table|tv stand|media console)\\b") to "Living room",
    )

    data class Suggestion(val name: String, val guessed: Boolean)

    /** @param pieces what's in the room; @param day today, as "Dec 4" */
    fun suggest(pieces: List<String>, day: String): Suggestion {
        val text = pieces.joinToString(" | ").lowercase()
        return kinds.firstOrNull { it.first.containsMatchIn(text) }?.let { Suggestion(it.second, true) }
            ?: Suggestion("Room, $day", false)
    }

    /** One line of 60 characters at most, as the server keeps it. */
    fun tidy(name: String): String =
        name.replace(Regex("[\\u0000-\\u001f\\u007f<>]"), " ").replace(Regex("\\s+"), " ").trim().take(60).trim()

    /** What a saved file is called, without what a file name can't hold. */
    fun fileName(name: String?, extension: String, fallback: String): String {
        val base = tidy(name.orEmpty()).replace(Regex("[\\\\/:*?\"|]"), " ").replace(Regex("\\s+"), " ").trim('.', ' ')
        return if (base.isEmpty()) fallback else "$base.$extension"
    }

    fun cardLine(versionCount: Int, fengShuiScore: Int?, updated: String?): String {
        val n = max(0, versionCount)
        return listOfNotNull(
            "$n ${if (n == 1) "version" else "versions"}",
            fengShuiScore?.takeIf { it >= 1 }?.let { "Feng shui ${it.coerceAtMost(10)}/10" },
            updated,
        ).joinToString(" · ")
    }
}
