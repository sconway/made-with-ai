package app.decorait.core.design

import kotlin.math.cbrt
import kotlin.math.pow

data class StyleGroup(val id: String, val name: String)

/** [swatches]: four colors that read as the style. The prompt it stands for stays on the server. */
data class DesignStyle(val id: String, val name: String, val group: String, val popular: Boolean, val swatches: List<String>)

data class RoomItem(val id: String, val name: String, val category: String)
data class LightingPreset(val key: String, val label: String, val hint: String)
data class NamedColor(val name: String, val hex: String)
data class Palette(val id: String, val name: String, val colors: List<NamedColor>)

/** One choice under Colors. */
data class PaletteTile(val id: String, val name: String, val swatches: List<String>)

/** Colors for a design: the web app's src/palettes.js. */
object Palettes {
    /** "From the style": nothing added. */
    const val STYLE_ID = "style"
    const val CUSTOM_ID = "custom"
    internal const val FROM_PHOTO = "From your photo"

    /** "Your colors" before any are picked, and "From the style" before there's a style (src/main.js). */
    private val anyColors = listOf("#e86a5e", "#f2c14e", "#3ba6a0", "#5b6ee1")
    private val noStyle = listOf("#e8e4dc", "#c9c2b6", "#8f877b", "#4a453f")

    private val HEX = Regex("^#?([0-9a-f]{3}|[0-9a-f]{6})$", RegexOption.IGNORE_CASE)
    private val named by lazy { Catalog.namedColors.map { it.name to lab(it.hex) } }

    /** "#abc", "ABCDEF" → "#aabbcc", or null if it isn't a color. */
    fun normaliseHex(value: String?): String? {
        val m = HEX.find(value.orEmpty().trim())?.groupValues?.get(1) ?: return null
        val h = if (m.length == 3) m.map { "$it$it" }.joinToString("") else m
        return "#${h.lowercase()}"
    }

    /** The nearest interior color word: "#9cb08a" → "sage green". */
    fun nameForHex(value: String?): String? {
        val (l, a, b) = lab(normaliseHex(value) ?: return null)
        return named.minBy { (_, c) -> (l - c[0]).pow(2) + (a - c[1]).pow(2) + (b - c[2]).pow(2) }.first
    }

    /** @param photo the colors in the photo whose look is matched, when that's the style */
    fun tiles(style: DesignStyle?, customHexes: List<String>, photo: List<String>? = null): List<PaletteTile> =
        listOf(if (photo != null) PaletteTile(STYLE_ID, FROM_PHOTO, photo.ifEmpty { noStyle }) else PaletteTile(STYLE_ID, "From the style", style?.swatches ?: noStyle)) +
            Catalog.palettes.map { PaletteTile(it.id, it.name, it.colors.map { c -> c.hex }) } +
            PaletteTile(CUSTOM_ID, "Your colors", customHexes.ifEmpty { anyColors })

    /** The palette a choice stands for, or null for "From the style". */
    fun resolve(id: String, customHexes: List<String> = emptyList()): Palette? {
        if (id != CUSTOM_ID) return Catalog.palettes.find { it.id == id }
        val colors = customHexes.mapNotNull(::normaliseHex).distinct().take(Catalog.MAX_CUSTOM_COLORS)
            .map { NamedColor(nameForHex(it)!!, it) }
        return if (colors.isEmpty()) null else Palette(CUSTOM_ID, "Your colors", colors)
    }

    fun summary(palette: Palette?): String = when {
        palette == null || palette.colors.isEmpty() -> "From the style"
        palette.id == CUSTOM_ID -> palette.colors.joinToString(", ") { it.name }
        else -> palette.name
    }

    /** What a newly added color starts as: the first default not already picked. */
    fun nextCustomColor(picked: List<String> = emptyList()): String {
        val have = picked.map(::normaliseHex).toSet()
        return Catalog.defaultCustomColors.firstOrNull { it !in have } ?: Catalog.defaultCustomColors.first()
    }

    private fun lab(hex: String): DoubleArray {
        val n = hex.drop(1).toInt(16)
        fun lin(v: Int): Double = (v / 255.0).let { if (it <= 0.04045) it / 12.92 else ((it + 0.055) / 1.055).pow(2.4) }
        val r = lin((n shr 16) and 255)
        val g = lin((n shr 8) and 255)
        val b = lin(n and 255)
        fun f(t: Double) = if (t > 0.008856) cbrt(t) else 7.787 * t + 16.0 / 116
        val x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047)
        val y = f(0.2126 * r + 0.7152 * g + 0.0722 * b)
        val z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883)
        return doubleArrayOf(116 * y - 16, 500 * (x - y), 200 * (y - z))
    }
}
