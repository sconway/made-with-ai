package app.decorait.core.wood

import app.decorait.core.plan.Measure
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.put
import kotlin.math.abs

/** Which side of a board is up. It never changes which board to buy. */
enum class Standing(internal val id: String, val label: String) { FLAT("flat", "Flat"), EDGE("edge", "On edge"), END("end", "On end (leg)") }

/** One board, in inches; [at] is its middle and [angles] are in radians. */
internal data class Board(val id: Int, val length: Double, val width: Double, val thickness: Double, val color: String, val standing: Standing, val at: V3, val angles: V3 = V3.ZERO) {
    /** From its middle to its sides, before it's turned. */
    val half: V3 get() = when (standing) {
        Standing.FLAT -> V3(length, thickness, width)
        Standing.EDGE -> V3(length, width, thickness)
        Standing.END -> V3(width, length, thickness)
    } * 0.5

    /** How high its middle is when it lies on the floor. */
    val rest get() = half.y
    val turn: Turn by lazy { Turn.of(angles) }

    val bounds: Bounds by lazy {
        val (a, b, c) = turn.axes
        val h = half
        val reach = V3(abs(a.x) * h.x + abs(b.x) * h.y + abs(c.x) * h.z, abs(a.y) * h.x + abs(b.y) * h.y + abs(c.y) * h.z, abs(a.z) * h.x + abs(b.z) * h.y + abs(c.z) * h.z)
        Bounds(at - reach, at + reach)
    }

    fun moved(by: V3) = copy(at = at + by)
    val feet get() = length * width * thickness / 144
}

/** The boards of a project, as the web editor saves them (getState in src/woodworking/editor.js). */
internal object BoardFile {
    val COLORS = listOf("#c69c6d", "#a87544", "#8b5a2b", "#d4a574", "#deb887", "#cd853f")

    fun write(boards: List<Board>): JsonObject = buildJsonObject {
        put("version", 4)
        put("boards", JsonArray(boards.map { b ->
            buildJsonObject {
                put("id", b.id); put("length", b.length); put("width", b.width); put("thickness", b.thickness)
                put("color", b.color); put("orientation", b.standing.id)
                put("x", b.at.x); put("y", b.at.y); put("z", b.at.z)
                put("rotationX", b.angles.x); put("rotationY", b.angles.y); put("rotationZ", b.angles.z)
            }
        }))
        put("selectedIds", JsonArray(emptyList()))
    }

    /** null if it isn't a project. */
    fun read(state: JsonObject?): List<Board>? {
        val rows = state?.get("boards") as? JsonArray ?: return null
        val made = mutableListOf<Board>()
        for (row in rows) {
            if (row !is JsonObject) return null
            fun number(k: String) = (row[k] as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull?.takeIf { it.isFinite() }
            fun size(k: String, usual: Double) = number(k)?.takeIf { it > 0 } ?: usual
            val id = number("id")?.toInt()?.takeIf { n -> made.none { it.id == n } } ?: ((made.maxOfOrNull { it.id } ?: 0) + 1)
            made += board(
                made, size("length", LENGTH), size("width", WIDTH), size("thickness", THICKNESS), (row["color"] as? JsonPrimitive)?.contentOrNull?.takeIf { COLOR.matches(it) },
                Standing.entries.find { it.id == (row["orientation"] as? JsonPrimitive)?.contentOrNull } ?: Standing.FLAT, id, number("x"), number("y"), number("z"), V3(number("rotationX") ?: 0.0, number("rotationY") ?: 0.0, number("rotationZ") ?: 0.0),
            )
        }
        return made
    }

    /** A new one lies on the floor, or a little higher than those before it. */
    fun board(before: List<Board>, length: Double = LENGTH, width: Double = WIDTH, thickness: Double = THICKNESS, color: String? = null, standing: Standing = Standing.FLAT, id: Int = (before.maxOfOrNull { it.id } ?: 0) + 1, x: Double? = null, y: Double? = null, z: Double? = null, angles: V3 = V3.ZERO): Board {
        val b = Board(id, length, width, thickness, color ?: COLORS[before.size % COLORS.size], standing, V3.ZERO, angles)
        val up = if (x == null && z == null) before.size * (thickness + 0.1) else 0.0
        return b.copy(at = V3(x ?: 0.0, (y ?: b.rest) + up, z ?: 0.0))
    }

    const val LENGTH = 24.0
    const val WIDTH = 6.0
    const val THICKNESS = 0.75
    private val COLOR = Regex("#[0-9a-fA-F]{6}")
}

/** "96", "5.50", "0.75" */
internal fun inches(n: Double) = if (n == kotlin.math.floor(n) && abs(n) < 1e9) n.toLong().toString() else Measure.fixed(n, 2)

/** What someone typed: "5.5", "5,5", "5 1/2" or "3/4". */
internal fun typedInches(text: String): Double? {
    val t = text.trim().trimEnd('"', '″').trim().replace(',', '.')
    val m = Regex("(-)?(?:(\\d+)[ -]+)?(\\d+)\\s*/\\s*(\\d+)").matchEntire(t) ?: return t.toDoubleOrNull()?.takeIf { it.isFinite() }
    val (minus, whole, over, under) = m.destructured
    if (under.toDouble() == 0.0) return null
    return ((whole.ifEmpty { "0" }).toDouble() + over.toDouble() / under.toDouble()) * if (minus.isEmpty()) 1 else -1
}
