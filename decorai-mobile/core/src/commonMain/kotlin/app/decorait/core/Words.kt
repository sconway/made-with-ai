package app.decorait.core

import app.decorait.core.design.Catalog
import app.decorait.core.net.SavedDesign
import app.decorait.core.net.SavedDesigns
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlin.time.ExperimentalTime
import kotlin.time.Instant

/** What only the phone knows: its time zone, its language's dates, and its letters. */
internal interface PhoneText {
    /** [parts] as in Unicode date skeletons: "MMMd", "jm". [english]: whatever the phone speaks. */
    fun date(ms: Long, parts: String, english: Boolean = false): String
    /** Lower case, with no accents: "Café" → "cafe". */
    fun fold(text: String): String
}

private val MONTHS = listOf("January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December")

internal class Words(private val phone: PhoneText, private val now: () -> Long) {
    fun fold(text: String) = phone.fold(text)

    /** "Dec 4", in English: a room's name is the same on every device. */
    fun today() = phone.date(now(), "MMMd", english = true)

    /** "December 4, 2026", in English, and "2026-12-04". */
    @OptIn(ExperimentalTime::class)
    fun fullDay() = phone.date(now(), "yMMMMd", english = true) to Instant.fromEpochMilliseconds(now()).toString().take(10)

    /** "1 December": when this month's designs start again. */
    fun nextMonth() = "1 ${MONTHS[phone.date(now(), "MM", english = true).toInt() % 12]}"

    /** "2026-12-25", where the phone is. */
    fun fileDay() = listOf("y", "MM", "dd").joinToString("-") { phone.date(now(), it, english = true) }

    /** "12/4/2026", as the phone writes dates. */
    @OptIn(ExperimentalTime::class)
    fun shortDay(iso: String?): String? = iso?.let(Instant::parseOrNull)?.let { phone.date(it.toEpochMilliseconds(), "yMd") }

    /** The time if it was today, and the year only if it was another. */
    @OptIn(ExperimentalTime::class)
    fun day(iso: String?): String? {
        val at = iso?.let(Instant::parseOrNull)?.toEpochMilliseconds() ?: return null
        fun same(parts: String) = phone.date(at, parts, true) == phone.date(now(), parts, true)
        return phone.date(at, if (same("yMMdd")) "jm" else if (same("y")) "MMMd" else "yMMMd")
    }
}

/** One line about a design. */
data class DetailRow(val label: String, val value: String)

/** What the library calls things (the web app's src/library.js and main.js). */
internal object LibraryText {
    private val sources = mapOf("room-design" to "Room design", "quick-edit" to "Quick edit", "feng-shui" to "Feng shui", "room3d" to "3D room render")
    private val roomTypes = mapOf("empty" to "Empty room", "furnished" to "Furnished room")

    private val flows = mapOf("room-design" to "Design Wizard", "quick-edit" to "Quick Edit", "feng-shui" to "Feng Shui Analysis", "room3d" to "3D Room Render")
    private val models = mapOf("openai" to "Premium (GPT Image)", "proplabs-staging" to "PropLabs Virtual Staging", "img2img" to "SD 3.5 Large", "nano-banana" to "Nano Banana", "bria-eraser" to "Bria Eraser")
    /** What a job calls them, and the web app. */
    private val modelIds = mapOf("proplabs/virtual-staging" to "proplabs-staging", "stability-ai/stable-diffusion-3.5-large" to "img2img", "google/nano-banana" to "nano-banana", "bria/eraser" to "bria-eraser")

    fun modelId(model: String?) = model?.let { modelIds[it.substringBefore(':')] ?: it }

    fun string(metadata: JsonObject?, key: String) = (metadata?.get(key) as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull?.trim()?.ifEmpty { null }

    private fun title(d: SavedDesign) = string(d.metadata, "styleName") ?: string(d.metadata, "style") ?: sources[d.sourceType] ?: "Generated design"

    fun designName(d: SavedDesign) = d.roomName ?: title(d)

    /** @param day when it was saved, as "12/4/2026" */
    fun details(d: SavedDesign, day: String?): List<DetailRow> {
        val style = string(d.metadata, "style")?.let { Catalog.styleNames[it] ?: it } ?: string(d.metadata, "stylePrompt")
        val model = modelId(d.model)
        return listOf(
            "Edit flow" to (flows[d.sourceType] ?: "Generated design"),
            "Date" to (day ?: "—"),
            "Model" to (models[model] ?: model),
            "Room type" to string(d.metadata, "roomType")?.let { roomTypes[it] ?: it },
            "Style" to style,
            "Colors" to string(d.metadata?.get("palette") as? JsonObject, "name"),
        ).mapNotNull { (label, value) -> value?.ifEmpty { null }?.let { DetailRow(label, it) } }
    }

    /** Versions of one room share its name, so the style tells them apart. */
    fun designLine(d: SavedDesign, day: String?) = listOfNotNull(if (d.roomName != null) string(d.metadata, "styleName") else null, day).joinToString(" · ")

    fun searchable(d: SavedDesign) = listOfNotNull(d.roomName, title(d), d.prompt, sources[d.sourceType] ?: "Generated design", roomTypes[string(d.metadata, "roomType")]).joinToString(" ")

    /** How many are kept, and what happens when the library is full. */
    fun designsStatus(page: SavedDesigns): String? {
        val n = maxOf(0, page.total)
        val max = maxOf(1, page.limit)
        return when {
            n == 0 -> null
            page.subscriber && n >= max -> "$n saved. Your plan keeps up to $max, so each new design replaces the oldest."
            page.subscriber -> "$n saved ${if (n == 1) "design" else "designs"}. Your plan keeps up to $max."
            n > max -> "$n saved from your plan. Free accounts keep $max, so new designs aren't saved until you have fewer than $max. Nothing here is deleted."
            n == max -> "Your library is full: $max of $max. Each new design replaces the oldest."
            else -> "$n of $max kept. Free accounts keep the latest $max designs."
        }
    }
}
