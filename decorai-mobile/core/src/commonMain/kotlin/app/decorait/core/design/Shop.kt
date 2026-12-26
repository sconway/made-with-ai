package app.decorait.core.design

import app.decorait.core.area.Spot
import app.decorait.core.area.Stroke
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min

/** A store the server lists, with what makes its links earn a commission, if anything does. */
@Serializable
data class Retailer(val id: String, val amazonTag: String? = null, val linkTemplate: String? = null)

@Serializable
data class ShopConfig(val enabled: Boolean = true, val retailers: List<Retailer> = emptyList())

/** [search]: the store's own search page, with the words to go on the end. */
data class Store(val id: String, val name: String, val search: String)

/** What shoppers search for when they mean one of Catalog.roomItems. */
data class ShopItem(val id: String, val label: String, val query: String)

data class ShopLink(val store: String, val url: String, /** For a screen reader. */ val label: String)
data class ShopRow(val id: String, val label: String, val query: String, val links: List<ShopLink>)

/** [fromPicture]: the rows are numbered, like the markers on the picture. */
data class ShopList(val rows: List<ShopRow>, val hint: String, val fromPicture: Boolean) {
    val count get() = "${rows.size} ${if (rows.size == 1) "piece" else "pieces"}"
}

/** Something in a picture. Places are 0 to 1 across and down it; [box] is left, top, right, bottom. */
@Serializable
data class Piece(val type: String, val description: String, val x: Double, val y: Double, val box: List<Double>? = null) {
    val name get() = Shop.titled(description)
}

/** Where a piece's number goes, in the units of the space it's drawn in. */
data class Marker(val number: Int, val piece: Piece, val x: Double, val y: Double)

/** "Shop this look": the web app's src/shop.js and src/shopPieces.js. Store searches, never "this exact sofa". */
object Shop {
    const val DISCLOSURE = "DecorAIt may earn a commission when you buy through these links. It doesn’t change what you pay."
    private const val PIECES_HINT = "What’s in this picture. These are store searches for similar pieces, not the exact ones."
    private const val HONEST = "These are store searches, not the exact pieces in the picture."

    /** "Cream sofa", from "cream sofa". */
    fun titled(text: String) = text.replaceFirstChar { it.uppercaseChar() }

    /** As in a web address: JavaScript's encodeURIComponent. */
    internal fun encoded(text: String) = buildString {
        for (b in text.encodeToByteArray()) {
            val c = (b.toInt() and 255).toChar()
            if (c in 'a'..'z' || c in 'A'..'Z' || c in '0'..'9' || c in "-_.!~*'()") append(c)
            else append('%').append((b.toInt() and 255).toString(16).uppercase().padStart(2, '0'))
        }
    }

    internal fun link(retailer: Retailer, query: String): ShopLink? {
        val store = Catalog.stores.find { it.id == retailer.id } ?: return null
        var url = store.search + encoded(query)
        if (retailer.amazonTag != null && store.id == "amazon") url += "&tag=${encoded(retailer.amazonTag)}"
        if (retailer.linkTemplate != null) url = retailer.linkTemplate.replaceFirst("{url}", encoded(url))
        return ShopLink(store.name, url, "Search ${store.name} for $query")
    }

    /** Has to be said when there are any. */
    fun hasAffiliateLinks(config: ShopConfig) = config.retailers.any { !it.amazonTag.isNullOrEmpty() || !it.linkTemplate.isNullOrEmpty() }

    private fun links(config: ShopConfig, query: String) = config.retailers.ifEmpty { Catalog.defaultStores.map { Retailer(it) } }.mapNotNull { link(it, query) }

    /** Until the picture has been read, or if it can't be: what the style and the items picked say. */
    fun fromPicks(style: String?, items: List<String>, config: ShopConfig): ShopList {
        val name = style?.trim()?.ifEmpty { null }
        val known = Catalog.shopItems.associateBy { it.id }
        val picked = items.filter { it in known }.distinct()
        val rows = picked.ifEmpty { Catalog.styleStaples }.take(Catalog.MAX_SHOP_ITEMS).map { id ->
            val item = known.getValue(id)
            val query = listOfNotNull(name, item.query).joinToString(" ").lowercase()
            ShopRow(id, item.label, query, links(config, query))
        }
        val hint = when {
            picked.isNotEmpty() && name != null -> "The pieces you picked, in a $name style. $HONEST"
            picked.isNotEmpty() -> "The pieces you picked. $HONEST"
            name != null -> "Pieces that carry the $name look. $HONEST"
            else -> "A few pieces to start from. $HONEST"
        }
        return ShopList(rows, hint, fromPicture = false)
    }

    fun fromPicture(pieces: List<Piece>, config: ShopConfig) =
        ShopList(pieces.take(Catalog.MAX_SHOP_ITEMS).mapIndexed { i, p -> ShopRow("piece-${i + 1}", p.name, p.description, links(config, p.description)) }, PIECES_HINT, fromPicture = true)

    /** The list for a version, from what's known of it; null when there's nothing to go on. [metadata]: the web app's meta.metadata */
    internal fun list(metadata: JsonObject?, pieces: List<Piece>?, config: ShopConfig): ShopList? {
        if (!config.enabled) return null
        if (!pieces.isNullOrEmpty()) return fromPicture(pieces, config)
        val shop = metadata?.get("shop") as? JsonObject ?: return null
        fun text(e: JsonElement?) = (e as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
        return fromPicks(text(shop["style"]), (shop["items"] as? JsonArray).orEmpty().mapNotNull(::text), config)
    }

    // ── What's in the picture ───────────────────────────────────────────────

    private val UNSAFE = Regex("[\\r\\n\\t\"`<>{}\\[\\]\\\\]")
    private val SPACES = Regex("\\s+")

    private fun clean(e: JsonElement?, max: Int) = (e as? JsonPrimitive)?.contentOrNull.orEmpty().replace(UNSAFE, " ").replace(SPACES, " ").trim().take(max)
    private fun unit(e: JsonElement?) = (e as? JsonPrimitive)?.doubleOrNull?.takeIf { it.isFinite() }?.coerceIn(0.0, 1.0)
    private fun round3(v: Double) = floor(v * 1000 + 0.5) / 1000

    private fun box(raw: JsonElement?, x: Double, y: Double): List<Double>? {
        val b = (raw as? JsonArray)?.takeIf { it.size == 4 }?.mapNotNull(::unit)?.takeIf { it.size == 4 } ?: return null
        val (l, t, r, d) = b
        if (r - l < 0.01 || d - t < 0.01) return null
        // A box that isn't around the piece is a box for something else.
        val slack = 0.05
        if (x < l - slack || x > r + slack || y < t - slack || y > d + slack) return null
        return b.map(::round3)
    }

    /** The server's list, or one kept with a room, made safe and small. */
    internal fun pieces(raw: JsonElement?): List<Piece> {
        val out = mutableListOf<Piece>()
        for (e in (raw as? JsonArray).orEmpty()) {
            val p = e as? JsonObject ?: continue
            val type = clean(p["type"], 30).lowercase()
            val x = unit(p["x"])
            val y = unit(p["y"])
            if (type.isEmpty() || x == null || y == null) continue
            var description = clean(p["description"], 80).lowercase().ifEmpty { type }
            if (type.substringAfterLast(' ') !in description) description = "$description $type"
            if (out.any { it.description == description }) continue
            out += Piece(type, description, round3(x), round3(y), box(p["box"], x, y))
            if (out.size >= Catalog.MAX_SHOP_ITEMS) break
        }
        return out
    }

    /**
     * Where the numbers go on a picture that fills a space, its edges cropped
     * to fit. A piece that's cropped off has none, and numbers that would
     * overlap are nudged apart.
     * @param gap the closest two may be, center to center
     */
    fun markers(pieces: List<Piece>, width: Double, height: Double, pictureWidth: Double, pictureHeight: Double, gap: Double): List<Marker> {
        if (width <= 0 || height <= 0 || pictureWidth <= 0 || pictureHeight <= 0) return emptyList()
        val scale = max(width / pictureWidth, height / pictureHeight)
        val w = pictureWidth * scale
        val h = pictureHeight * scale
        val at = pieces.mapIndexed { i, p -> Marker(i + 1, p, (width - w) / 2 + p.x * w, (height - h) / 2 + p.y * h) }.filter { it.x in 0.0..width && it.y in 0.0..height }
        val apart = spread(at.map { it.x to it.y }, gap, width, height)
        return at.mapIndexed { i, m -> m.copy(x = apart[i].first, y = apart[i].second) }
    }

    internal fun spread(points: List<Pair<Double, Double>>, gap: Double, width: Double, height: Double): List<Pair<Double, Double>> {
        val x = DoubleArray(points.size) { points[it].first }
        val y = DoubleArray(points.size) { points[it].second }
        for (pass in 0 until 20) {
            var moved = false
            for (i in x.indices) for (j in i + 1 until x.size) {
                var dx = x[j] - x[i]
                var dy = y[j] - y[i]
                val dist = hypot(dx, dy)
                if (dist >= gap - 0.01) continue
                // Exactly on top of each other: move the later one down.
                val over = dist < 0.01
                if (over) { dx = 0.0; dy = 1.0 }
                val ux = dx / if (over) 1.0 else dist
                val uy = dy / if (over) 1.0 else dist
                val push = (gap - dist) / 2
                x[i] -= ux * push; y[i] -= uy * push
                x[j] += ux * push; y[j] += uy * push
                moved = true
            }
            for (i in x.indices) {
                x[i] = min(width - gap / 2, max(gap / 2, x[i]))
                y[i] = min(height - gap / 2, max(gap / 2, y[i]))
            }
            if (!moved) break
        }
        return x.indices.map { x[it] to y[it] }
    }

    // ── Changing a piece ────────────────────────────────────────────────────

    /** The area to edit: its box grown a little, or some of the picture around its middle. [aspect]: width / height */
    internal fun editBox(piece: Piece, aspect: Double): List<Double> {
        val half = 0.1
        val (l, t, r, b) = piece.box ?: listOf(piece.x - half, piece.y - half * aspect, piece.x + half, piece.y + half * aspect)
        val padX = max(0.015, (r - l) * 0.08)
        val padY = max(0.015, (b - t) * 0.08)
        return listOf(l - padX, t - padY, r + padX, b + padY).map { round3(it.coerceIn(0.0, 1.0)) }
    }

    /** That area as the brush would paint it: six strokes along its long side. */
    internal fun strokes(box: List<Double>, aspect: Double): List<Stroke> {
        val (l, t, r, b) = box
        val w = r - l
        val h = (b - t) / aspect
        val bands = 6
        val size = min(w, h) / bands
        val half = size / 2
        return List(bands) { i ->
            val mid = (i + 0.5) * size
            if (w >= h) {
                val y = t + mid * aspect
                Stroke(false, size, listOf(Spot(l + half, y), Spot(max(l + half, r - half), y)))
            } else {
                val x = l + mid
                Stroke(false, size, listOf(Spot(x, t + half * aspect), Spot(x, max(t + half * aspect, b - half * aspect))))
            }
        }
    }

    private val PLURAL = Regex("[^s]s$")
    private fun one(type: String) = if (PLURAL.containsMatchIn(type)) type else "${if (type.firstOrNull() in setOf('a', 'e', 'i', 'o', 'u')) "an" else "a"} $type"

    /** One-tap ideas for a swap. */
    fun swapIdeas(piece: Piece) = listOf("more modern", "more vintage", "bolder-colored", "lighter-colored").map { one("$it ${piece.type}") }

    private val ENDING = Regex("[.!\\s]+$")
    internal fun swapInstruction(piece: Piece, replacement: String) =
        "Replace the ${piece.description} with ${replacement.trim().replace(ENDING, "")}. Keep it in the same place, at a similar size, in the room's lighting."
}
