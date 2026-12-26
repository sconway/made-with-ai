package app.decorait.core.design

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlin.math.floor

/** The color a score is shown in. */
enum class ScoreBand { GOOD, FAIR, POOR }

/** One of the report's five measures. [score]: 1 to 10 */
data class FengMeasure(val label: String, val score: Int, val band: ScoreBand)

@Serializable
data class FengElement(val level: String, val score: Int, val summary: String = "", val present: List<String> = emptyList(), val add: List<String> = emptyList()) {
    val levelLabel get() = when (level) { "low" -> "Low"; "strong" -> "Strong"; else -> "Balanced" }
    val presentText get() = present.joinToString(", ")
    val addText get() = add.joinToString("; ")
}

/** [id]: wood, fire, earth, metal or water */
data class FengElementRow(val id: String, val label: String, /** 0xAARRGGBB */ val color: Long, val background: Long, val element: FengElement)

/**
 * [change]: "area" when one thing is changed ([box] is around it, as parts of
 * the picture), "room" for something added or moved, "advice" for what a
 * picture can't show.
 */
@Serializable
data class FengSuggestion(
    val id: String,
    val title: String,
    val principle: String = "",
    val why: String = "",
    val priority: String = "medium",
    val change: String = "advice",
    val instruction: String = "",
    val target: String = "",
    val box: List<Double>? = null,
    val applied: Boolean = false,
) {
    val priorityLabel get() = when (priority) { "high" -> "High"; "low" -> "Low"; else -> "Medium" }
    /** As the web colors them: what matters most is red. */
    val priorityBand get() = when (priority) { "high" -> ScoreBand.POOR; "low" -> ScoreBand.GOOD; else -> ScoreBand.FAIR }
    val isArea get() = instruction.isNotEmpty() && change == FengShui.AREA && box != null
    val canApply get() = isArea || (instruction.isNotEmpty() && change == FengShui.ROOM)
    val where get() = if (isArea) "Changes one spot" else if (canApply) "Changes the room" else "A habit to keep: nothing to change in the picture"
    val applyLabel get() = if (applied) "Apply again" else "Apply"
    /** What the image model is told. */
    internal val words get() = if (isArea) "$instruction. Match the room's lighting and perspective." else "$instruction."
}

/** What the server says about a room's feng shui, kept with the picture it's about. */
@Serializable
data class FengShuiReport(
    val score: Int,
    val scores: Map<String, Int> = emptyMap(),
    val summary: String = "",
    val strengths: List<String> = emptyList(),
    val elementsSummary: String = "",
    val elements: Map<String, FengElement> = emptyMap(),
    val suggestions: List<FengSuggestion> = emptyList(),
) {
    val band get() = FengShui.band(score)
    val summaryText get() = summary.ifEmpty { "Analysis complete." }
    val measures get() = Catalog.fengMeasures.mapNotNull { (key, label) -> scores[key]?.let { FengMeasure(label, it, FengShui.band(it)) } }
    val elementRows get() = FengShui.ELEMENTS.mapNotNull { row -> elements[row.id]?.let { row.copy(element = it) } }
    val elementsText get() = elementsSummary.ifEmpty { FengShui.balance(elementRows) }
    /** Said when there's nothing to suggest. */
    val praise get() = if (suggestions.isEmpty() && score >= 8) "Your room has good feng shui! No major changes suggested." else null

    internal fun applied(id: String) = copy(suggestions = suggestions.map { if (it.id == id) it.copy(applied = true) else it })
}

/** The web app's src/fengShuiReport.js. */
object FengShui {
    internal const val AREA = "area"
    internal const val ROOM = "room"
    private const val ADVICE = "advice"
    private const val MAX_LIST = 3

    private val NONE = FengElement("balanced", 6)
    internal val ELEMENTS = listOf(
        FengElementRow("wood", "Wood", 0xFF16A34A, 0xFFDCFCE7, NONE),
        FengElementRow("fire", "Fire", 0xFFEA580C, 0xFFFFEDD5, NONE),
        FengElementRow("earth", "Earth", 0xFFA16207, 0xFFFEF9C3, NONE),
        FengElementRow("metal", "Metal", 0xFF64748B, 0xFFF1F5F9, NONE),
        FengElementRow("water", "Water", 0xFF2563EB, 0xFFDBEAFE, NONE),
    )

    fun band(score: Int) = if (score >= 7) ScoreBand.GOOD else if (score >= 4) ScoreBand.FAIR else ScoreBand.POOR

    // ── Cleaning ────────────────────────────────────────────────────────────

    private fun number(e: JsonElement?): Double? {
        if (e == null) return null
        val p = e as? JsonPrimitive ?: return null
        // As JavaScript's Number() has it.
        return when {
            p is JsonNull -> 0.0
            !p.isString && p.booleanOrNull != null -> if (p.booleanOrNull == true) 1.0 else 0.0
            p.content.isBlank() -> 0.0
            else -> p.content.trim().toDoubleOrNull()?.takeIf { it.isFinite() }
        }
    }

    /** A whole score from 1 to 10, or null. */
    private fun score(e: JsonElement?): Int? = number(e)?.let { floor(it + 0.5) }?.takeIf { it >= 1 }?.coerceAtMost(10.0)?.toInt()

    private val UNSAFE = "\"`<>{}[]\\".toSet()

    /** One line of plain text. */
    private fun clean(e: JsonElement?, max: Int): String {
        val text = (e as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull ?: return ""
        val line = StringBuilder()
        for (c in text) {
            if (c.isWhitespace() || c == '\uFEFF' || c < ' ' || c == '\u007F' || c in UNSAFE) { if (line.isNotEmpty() && line.last() != ' ') line.append(' ') } else line.append(c)
        }
        return line.toString().trim().take(max).trim()
    }

    private fun lines(e: JsonElement?, max: Int, length: Int) = (e as? JsonArray).orEmpty().map { clean(it, length) }.filter { it.isNotEmpty() }.take(max)

    private fun round3(v: Double) = floor(v * 1000 + 0.5) / 1000

    private fun box(e: JsonElement?): List<Double>? {
        val raw = (e as? JsonArray)?.takeIf { it.size == 4 }?.map { (number(it) ?: return null).coerceIn(0.0, 1.0) } ?: return null
        // Corners given the wrong way round are still the same box.
        val l = minOf(raw[0], raw[2])
        val r = maxOf(raw[0], raw[2])
        val t = minOf(raw[1], raw[3])
        val b = maxOf(raw[1], raw[3])
        // Too small to be a thing, or the whole photo.
        if (r - l < 0.02 || b - t < 0.02 || (r - l) * (b - t) > 0.8) return null
        return listOf(l, t, r, b).map(::round3)
    }

    private fun element(e: JsonElement?): FengElement? {
        val raw = e as? JsonObject ?: return null
        val level = clean(raw["level"], 20).takeIf { it in setOf("low", "balanced", "strong") } ?: "balanced"
        return FengElement(level, score(raw["score"]) ?: when (level) { "low" -> 3; "strong" -> 9; else -> 6 }, clean(raw["summary"], 160), lines(raw["present"], MAX_LIST, 60), lines(raw["add"], MAX_LIST, 80))
    }

    private fun title(e: JsonElement?) = clean(e, 70).trimEnd('.', '!')

    private fun suggestion(e: JsonElement, index: Int): FengSuggestion? {
        val raw = e as? JsonObject ?: return null
        val why = clean(raw["why"]?.takeIf { it !is JsonNull } ?: raw["description"], 320)
        val name = title(raw["title"]).ifEmpty { title(raw["principle"]) }
        if (name.isEmpty() && why.isEmpty()) return null
        val instruction = clean(raw["instruction"], 300).trimEnd { it == '.' || it == '!' || it.isWhitespace() }
        val box = box(raw["box"])
        var change = clean(raw["change"], 20).takeIf { it in setOf(AREA, ROOM, ADVICE) } ?: ADVICE
        // An area needs a spot; without one it's shown on the whole picture. Either needs something to say.
        if (change == AREA && box == null) change = ROOM
        if (instruction.isEmpty()) change = ADVICE
        return FengSuggestion(
            id = clean(raw["id"], 12).ifEmpty { "s${index + 1}" },
            title = name.ifEmpty { why.split('.', '!', '?').first().take(70) },
            principle = clean(raw["principle"], 80), why = why,
            priority = clean(raw["priority"], 20).takeIf { it in setOf("high", "medium", "low") } ?: "medium",
            change = change, instruction = if (change == ADVICE) "" else instruction,
            target = if (change == AREA) clean(raw["target"], 80) else "", box = box.takeIf { change == AREA },
            applied = (raw["applied"] as? JsonPrimitive)?.let { !it.isString && it.booleanOrNull == true } == true,
        )
    }

    /** The server's answer, or a report kept with a room, made safe and small; null when it has no score. */
    internal fun report(e: JsonElement?): FengShuiReport? {
        val raw = e as? JsonObject ?: return null
        val score = score(raw["score"]?.takeIf { it !is JsonNull } ?: raw["overallScore"]) ?: return null
        val suggestions = mutableListOf<FengSuggestion>()
        for (s in (raw["suggestions"] as? JsonArray).orEmpty()) {
            val clean = suggestion(s, suggestions.size) ?: continue
            if (suggestions.any { it.id == clean.id }) continue
            suggestions += clean
            if (suggestions.size >= Catalog.MAX_FENG_SUGGESTIONS) break
        }
        return FengShuiReport(
            score, Catalog.fengMeasures.mapNotNull { (key, _) -> score((raw["scores"] as? JsonObject)?.get(key))?.let { key to it } }.toMap(),
            clean(raw["summary"], 400), lines(raw["strengths"], MAX_LIST, 160), clean(raw["elementsSummary"], 200),
            ELEMENTS.mapNotNull { row -> element((raw["elements"] as? JsonObject)?.get(row.id))?.let { row.id to it } }.toMap(), suggestions,
        )
    }

    // ── Saying ──────────────────────────────────────────────────────────────

    /** What "Apply all" makes: everything a picture can show, most important first. */
    internal fun showable(report: FengShuiReport) =
        report.suggestions.filter { it.change != ADVICE && (it.instruction.isNotEmpty() || it.why.isNotEmpty()) }.sortedBy { listOf("high", "medium", "low").indexOf(it.priority) }

    internal fun said(report: FengShuiReport) = "Feng shui applied: ${showable(report).take(3).joinToString("; ") { it.title }}."

    /** For a report that doesn't say it itself. */
    internal fun balance(rows: List<FengElementRow>): String {
        fun names(level: String) = rows.filter { it.element.level == level }.map { it.label }
        fun list(l: List<String>) = if (l.size < 3) l.joinToString(" and ") else "${l.dropLast(1).joinToString(", ")}, and ${l.last()}"
        val low = names("low")
        val strong = names("strong")
        val parts = listOfNotNull(
            if (low.isEmpty()) null else "${list(low)} could use more support",
            if (strong.isEmpty()) null else "${list(strong)} ${if (strong.size == 1) "is" else "are"} well represented",
        )
        return if (parts.isEmpty()) "The five elements appear reasonably balanced in this room." else "${parts.joinToString("; ")}."
    }
}
