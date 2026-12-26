package app.decorait.core.image

import app.decorait.core.LibraryText
import app.decorait.core.design.Catalog
import app.decorait.core.design.DesignStyle
import app.decorait.core.design.NamedColor
import app.decorait.core.design.Palettes
import app.decorait.core.design.PixelSize
import app.decorait.core.design.Shop
import app.decorait.core.design.ShopList
import app.decorait.core.design.ShopRow
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import okio.Buffer
import kotlin.math.abs
import kotlin.math.floor

/** What a design sheet says. */
internal data class SheetContent(val styleName: String?, val colorsTitle: String?, val colors: List<NamedColor>, val shopping: List<ShopRow>) {
    val title get() = if (styleName != null) "DecorAIt design: $styleName" else "DecorAIt design"
}

/** A part of the page that opens [url]. */
internal class SheetLink(val x: Double, val y: Double, val width: Double, val height: Double, val url: String)

/**
 * One page to keep, print or pass on: the web app's src/designSheet.js and
 * src/designSheetCanvas.js, measure for measure. Made on the phone.
 */
internal object DesignSheet {
    const val WIDTH = 2200
    const val HEIGHT = 1700
    private const val PAGE_WIDTH = 792
    private const val PAGE_HEIGHT = 612

    private const val M = 90.0
    private const val RIGHT = WIDTH - M
    private const val PANELS_TOP = 240.0
    private const val PANEL_HEIGHT = 720.0
    private const val GAP = 40.0
    private const val TOP = 1030.0
    private const val ROW = 56.0
    private const val STYLE_X = M
    private const val STYLE_WIDTH = 560.0
    private const val COLORS_X = STYLE_X + STYLE_WIDTH + 60
    private const val COLORS_WIDTH = 520.0
    private const val SHOP_X = COLORS_X + COLORS_WIDTH + 60
    private const val SHOP_WIDTH = RIGHT - SHOP_X

    private const val INK = 0xFF201E1A
    private const val MUTED = 0xFF6B6355
    private const val RULE = 0xFFE6E1D8
    private const val LINK = 0xFF4338CA
    private const val RIM = 0x24201E1AL

    private val HEX = Regex("^#[0-9a-f]{6}$", RegexOption.IGNORE_CASE)

    fun content(metadata: JsonObject?, style: DesignStyle?, list: ShopList?): SheetContent {
        fun colors(from: Any?) = (from as? JsonArray).orEmpty().mapNotNull { c ->
            val hex = LibraryText.string(c as? JsonObject, "hex")?.takeIf(HEX::matches) ?: return@mapNotNull null
            LibraryText.string(c as? JsonObject, "name") to hex
        }
        val palette = metadata?.get("palette") as? JsonObject
        val asked = (palette?.get("colors") as? JsonArray).orEmpty().isNotEmpty()
        val own = if (asked) colors(palette?.get("colors")).map { (name, hex) -> NamedColor(name ?: Palettes.nameForHex(hex) ?: hex, hex.lowercase()) }
        else style?.swatches.orEmpty().map { NamedColor(Palettes.nameForHex(it) ?: it, it.lowercase()) }
        // Paint comes first: it's what there is to buy, by its code.
        val paints = colors(metadata?.get("paints")).map { (name, hex) ->
            NamedColor(if (name != null && !name.equals(hex, ignoreCase = true)) "$name ${hex.uppercase()}" else hex.uppercase(), hex.lowercase())
        }
        val title = when {
            paints.isNotEmpty() -> if (own.isEmpty()) "Paint" else "Paint and colors"
            asked -> LibraryText.string(palette, "name") ?: "Your colors"
            own.isNotEmpty() -> "From the style"
            else -> null
        }
        return SheetContent(
            LibraryText.string(metadata, "styleName") ?: style?.name, title,
            (paints + own.filter { c -> paints.none { it.hex == c.hex } }).take(4), list?.rows.orEmpty().take(Catalog.MAX_SHOP_ITEMS),
        )
    }

    /**
     * @param before the room's photo, if there is one; the pictures are drawn in the order before, after, style
     * @param widthOf how wide the phone draws some words: text, size, weight
     */
    fun plan(content: SheetContent, before: PixelSize?, after: PixelSize, style: PixelSize?, date: String, site: String, widthOf: (String, Double, Int) -> Double): Pair<CardPlan, List<SheetLink>> {
        val texts = mutableListOf<CardText>()
        val rects = mutableListOf<CardRect>()
        val dots = mutableListOf<CardDot>()
        val links = mutableListOf<SheetLink>()
        fun write(text: String, x: Double, y: Double, size: Double, color: Long, weight: Int = 400, serif: Boolean = false, fromRight: Boolean = false, spacing: Double = 0.0, onLine: Boolean = true) {
            texts += CardText(text, x, y, size, serif, color, fromRight = fromRight, weight = weight, spacing = spacing, onLine = onLine)
        }
        fun fit(text: String, size: Double, weight: Int, width: Double): String {
            if (widthOf(text, size, weight) <= width) return text
            var t = text
            while (t.length > 1 && widthOf("$t…", size, weight) > width) t = t.dropLast(1)
            return "${t.trimEnd()}…"
        }
        fun label(text: String, x: Double) = write(text.uppercase(), x, TOP, 24.0, MUTED, 600, spacing = 3.0)

        write("DecorAIt", M, 160.0, 76.0, INK, serif = true)
        write("Design sheet · $date", RIGHT, 150.0, 30.0, MUTED, fromRight = true)
        rects += CardRect(M, 196.0, RIGHT - M, 2.0, RULE)

        val panels = mutableListOf<CardPanel>()
        val half = (RIGHT - M - GAP) / 2
        if (before != null) panels += ShareCard.panel(0, before, M, PANELS_TOP, half, PANEL_HEIGHT, "BEFORE")
        panels += if (before != null) ShareCard.panel(1, after, M + half + GAP, PANELS_TOP, half, PANEL_HEIGHT, "AFTER") else ShareCard.panel(0, after, M, PANELS_TOP, RIGHT - M, PANEL_HEIGHT, null)

        label("Style", STYLE_X)
        write(fit(content.styleName ?: "Your own changes", 58.0, SERIF, STYLE_WIDTH), STYLE_X, TOP + 72, 58.0, INK, serif = true)
        if (style != null) panels += ShareCard.panel(panels.size, style, STYLE_X, TOP + 110, STYLE_WIDTH, floor(STYLE_WIDTH * 2 / 3 + 0.5), null)

        label("Colors", COLORS_X)
        if (content.colors.isEmpty()) write(fit("The colors come from your photo.", 28.0, 400, COLORS_WIDTH), COLORS_X, TOP + 62, 28.0, MUTED)
        else {
            write(fit(content.colorsTitle.orEmpty(), 32.0, 600, COLORS_WIDTH), COLORS_X, TOP + 62, 32.0, INK, 600)
            content.colors.forEachIndexed { i, c ->
                val y = TOP + 140 + i * 100
                dots += CardDot(COLORS_X + 36, y, 36.0, 0xFF000000 or c.hex.drop(1).toLong(16), RIM)
                write(fit(c.name, 30.0, 500, COLORS_WIDTH - 100), COLORS_X + 96, y - 4, 30.0, INK, 500)
                write(c.hex.uppercase(), COLORS_X + 96, y + 30, 24.0, MUTED)
            }
        }

        label("Shopping list", SHOP_X)
        if (content.shopping.isEmpty()) write("No shopping list for this version.", SHOP_X, TOP + 62, 28.0, MUTED)
        content.shopping.forEachIndexed { i, row ->
            val top = TOP + 26 + i * ROW
            val middle = top + ROW / 2
            // The stores from the right; the piece gets what's left.
            var x = SHOP_X + SHOP_WIDTH
            for (link in row.links.asReversed()) {
                val w = widthOf(link.store, 26.0, 600)
                x -= w
                write(link.store, x, middle, 26.0, LINK, 600, onLine = false)
                rects += CardRect(x, middle + 17, w, 2.0, LINK)
                links += SheetLink(x - 6, top + 6, w + 12, ROW - 12, link.url)
                x -= 28
            }
            write(fit(row.label, 30.0, 400, x - SHOP_X - 20), SHOP_X, middle, 30.0, INK, onLine = false)
            if (i < content.shopping.lastIndex) rects += CardRect(SHOP_X, top + ROW, SHOP_WIDTH, 2.0, RULE)
        }
        if (content.shopping.isNotEmpty()) write(
            fit("Store searches for pieces like these, not the exact items in the picture.", 22.0, 400, SHOP_WIDTH), SHOP_X, TOP + 26 + content.shopping.size * ROW + 44, 22.0, MUTED,
        )

        val host = site.substringAfter("://").trimEnd('/')
        val lead = "Made with DecorAIt. Redesign your own room at "
        val at = M + widthOf(lead, 26.0, 400)
        rects += CardRect(M, HEIGHT - 120.0, RIGHT - M, 2.0, RULE)
        write(lead.trimEnd(), M, HEIGHT - 64.0, 26.0, MUTED)
        write(host, at, HEIGHT - 64.0, 26.0, LINK, 600)
        links += SheetLink(at - 6, HEIGHT - 100.0, widthOf(host, 26.0, 600) + 12, 52.0, site)
        return CardPlan(WIDTH, HEIGHT, panels, texts, 88, rects, dots) to links
    }

    /** For [plan]'s widthOf: the serif face, which has one weight. */
    const val SERIF = 0

    // ── A one-page PDF around a JPEG ────────────────────────────────────────

    private fun text(s: String) = buildString {
        append('(')
        for (c in s) when (c) { '\\', '(', ')' -> append('\\').append(c); in ' '..'~' -> append(c); else -> append(Shop.encoded(c.toString())) }
        append(')')
    }

    /** Two decimals at most, as JavaScript writes them. */
    private fun pt(v: Double): String {
        val n = floor(abs(v) * 100 + 0.5).toLong()
        val part = (n % 100).toString().padStart(2, '0').trimEnd('0')
        return (if (v < 0 && n > 0) "-" else "") + n / 100 + if (part.isEmpty()) "" else ".$part"
    }

    fun pdf(jpeg: ByteArray, width: Int, height: Int, links: List<SheetLink>, title: String): ByteArray {
        val sx = PAGE_WIDTH.toDouble() / width
        val sy = PAGE_HEIGHT.toDouble() / height
        val safe = links.filter { it.url.startsWith("https://", ignoreCase = true) || it.url.startsWith("http://", ignoreCase = true) }
        val notes = if (safe.isEmpty()) "" else " /Annots [${safe.indices.joinToString(" ") { "${7 + it} 0 R" }}]"
        val content = "q $PAGE_WIDTH 0 0 $PAGE_HEIGHT 0 0 cm /Im0 Do Q"
        val out = Buffer()
        out.writeUtf8("%PDF-1.4\n%").write(byteArrayOf(0xe2.toByte(), 0xe3.toByte(), 0xcf.toByte(), 0xd3.toByte(), 10))
        val offsets = mutableListOf<Long>()
        fun part(body: String, bytes: ByteArray? = null) {
            offsets += out.size
            out.writeUtf8("${offsets.size} 0 obj\n$body\n")
            if (bytes != null) out.writeUtf8("stream\n").write(bytes).writeUtf8("\nendstream\n")
            out.writeUtf8("endobj\n")
        }
        part("<< /Type /Catalog /Pages 2 0 R >>")
        part("<< /Type /Pages /Kids [3 0 R] /Count 1 >>")
        part("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 $PAGE_WIDTH $PAGE_HEIGHT] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R$notes >>")
        part("<< /Type /XObject /Subtype /Image /Width $width /Height $height /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.size} >>", jpeg)
        part("<< /Length ${content.length} >>\nstream\n$content\nendstream")
        part("<< /Title ${text(title)} /Producer (DecorAIt) >>")
        // A PDF is measured from the bottom.
        for (l in safe) part("<< /Type /Annot /Subtype /Link /Rect [${pt(l.x * sx)} ${pt(PAGE_HEIGHT - (l.y + l.height) * sy)} ${pt((l.x + l.width) * sx)} ${pt(PAGE_HEIGHT - l.y * sy)}] /Border [0 0 0] /A << /S /URI /URI ${text(l.url)} >> >>")
        val index = out.size
        out.writeUtf8("xref\n0 ${offsets.size + 1}\n0000000000 65535 f \n")
        for (o in offsets) out.writeUtf8("${o.toString().padStart(10, '0')} 00000 n \n")
        out.writeUtf8("trailer\n<< /Size ${offsets.size + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n$index\n%%EOF\n")
        return out.readByteArray()
    }
}
