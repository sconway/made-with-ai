package app.decorait.core.design

import app.decorait.core.LibraryText
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/** One way a version isn't the same room: "the window on the left wall", "is gone". */
@Serializable
data class RoomChange(val part: String, val change: String)

/** What the server said about a version. [kept]: they looked, and it's fine. */
@Serializable
data class RoomAnswer(val changes: List<RoomChange> = emptyList(), val kept: Boolean = false)

/** Walls, windows and doors should stay where they are (the web app's src/roomStructure.js). */
internal object RoomCheck {
    private const val MAX_CHANGES = 3
    private const val MAX_TEXT = 80
    private val unwanted = Regex("[\\u0000-\\u001f\"`<>{}\\[\\]\\\\]")
    /** What JavaScript's \s is; Kotlin's differs by platform. */
    private val spaces = Regex("[ \\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]+")

    private fun tidy(text: String?) = text.orEmpty().replace(unwanted, " ").replace(spaces, " ").trim(' ').trimEnd('.', ',', ';', ':').take(MAX_TEXT)

    /** From an answer: what the owner would notice, three at most. */
    fun changes(answer: JsonElement?): List<RoomChange> = ((answer as? JsonObject)?.get("changes") as? JsonArray).orEmpty()
        .map { it as? JsonObject }.filter { LibraryText.string(it, "severity") != "minor" }
        .map { RoomChange(tidy(LibraryText.string(it, "part")), tidy(LibraryText.string(it, "change"))) }
        .filter { it.part.isNotEmpty() && it.change.isNotEmpty() }.take(MAX_CHANGES)

    /** "The window on the left wall is gone. The ceiling is lower." */
    fun note(changes: List<RoomChange>) = changes.joinToString(" ") { val part = tidy(it.part); "${part.take(1).uppercase()}${part.drop(1)} ${tidy(it.change)}." }
}
