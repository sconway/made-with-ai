package app.decorait.core.plan

import app.decorait.core.plan.Plan.Companion.num
import app.decorait.core.plan.Plan.Companion.yes
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/** The kinds of door the web editor has. [code] is what a plan calls it; a double one is marked another way. */
internal enum class DoorKind(val label: String, val code: String?) {
    SWING("Door", null), DOUBLE("Double door", null), SLIDING("Sliding door", "sliding"), POCKET("Pocket door", "pocket"), BIFOLD("Bifold door", "bifold"), OPEN("Opening", "open");

    companion object {
        /** One this app doesn't know is an ordinary door. */
        fun of(saved: Map<String, JsonElement>): DoorKind {
            if (JsonObject(saved).yes("double")) return DOUBLE
            val code = (saved["kind"] as? JsonPrimitive)?.contentOrNull ?: return SWING
            return entries.find { it.code == code } ?: SWING
        }
    }
}

internal val Opening.kind get() = DoorKind.of(rest)
internal val FreeOpening.kind get() = DoorKind.of(rest)

/**
 * What to draw for a door, along the x axis and centered on 0: its [lines], the [arc] its tips sweep, the [slot] in the
 * wall that it slides into, and how far [out] of the wall it comes, toward -y. [sides] is whether it matters which
 * side it's hinged on or slides to.
 */
internal class DoorShape(val lines: List<Pair<Pt, Pt>> = emptyList(), val arc: List<Double> = emptyList(), val slot: Pair<Double, Double>? = null, val out: Double = 0.0, val sides: Boolean = false)

/** Any wider, in feet, and it folds to both sides. */
private const val BIFOLD_PAIR = 3.5

internal fun doorShape(kind: DoorKind, right: Boolean, width: Double, thickness: Double): DoorShape {
    val half = width / 2
    val jamb = if (right) half else -half
    val way = if (right) -1 else 1
    return when (kind) {
        DoorKind.OPEN -> DoorShape()
        DoorKind.SLIDING -> {
            val y = thickness / 6
            val over = width * 0.03
            DoorShape(listOf(Pt(-half, -y) to Pt(over, -y), Pt(-over, y) to Pt(half, y)))
        }
        DoorKind.POCKET -> DoorShape(listOf(Pt(jamb - way * half, 0.0) to Pt(jamb + way * half, 0.0)), slot = (jamb - way * width).let { min(it, jamb) to max(it, jamb) }, sides = true)
        DoorKind.BIFOLD -> {
            val pair = width > BIFOLD_PAIR * SCALE
            val span = if (pair) half else width
            val out = sqrt(0.5 * 0.5 - 0.2 * 0.2) * span
            DoorShape((if (pair) listOf(-half to 1, half to -1) else listOf(jamb to way)).flatMap { (x, to) ->
                val fold = Pt(x + to * span * 0.2, -out)
                listOf(Pt(x, 0.0) to fold, fold to Pt(x + to * span * 0.4, 0.0))
            }, out = out, sides = !pair)
        }
        // Each leaf open, and the quarter circle it swings through; two meet in the middle.
        DoorKind.DOUBLE -> DoorShape(listOf(-half, half).map { Pt(it, 0.0) to Pt(it, -half) }, Sketch.arc(-half, 0.0, half, -PI / 2, PI / 2) + Sketch.arc(half, 0.0, half, PI, PI / 2), out = half)
        DoorKind.SWING -> DoorShape(listOf(Pt(jamb, 0.0) to Pt(jamb, -width)), Sketch.arc(jamb, 0.0, width, -PI / 2, if (right) -PI / 2 else PI / 2), out = width, sides = true)
    }
}

/** How far the wall goes either way of the middle of [o] before its end or another opening: a pocket is only as deep as there's wall for it. */
internal fun Wall.clearOf(o: Opening, usual: Double): Pair<Double, Double> {
    val line = CurvedLine(this)
    val long = if (control == null) distance(start, end) else line.long
    val at = o.position * long
    val others = openings.filter { it !== o }.map { spot(it, line) }
    val back = (others.map { it.to }.filter { it <= at } + 0.0).max() - at
    val on = (others.map { it.from }.filter { it >= at } + long).min() - at
    if (control == null) return back to on
    // A pocket is straight: only as far as the curve is still around it.
    val s = spot(o, line)
    fun reach(way: Int, most: Double): Double {
        var along = s.width / 2
        while (along < most && line.at((at + way * along) / long).let { p -> abs((p.x - s.middle.x) * s.dy - (p.y - s.middle.y) * s.dx) } < (thickness ?: usual) / 4) along += 2
        return min(along, max(most, s.width / 2))
    }
    return -reach(-1, -back) to reach(1, on)
}

/** How tall a door or window is and how far off the floor it starts, in feet. */
internal class Heights(val tall: Double, val sill: Double)

private const val LEAST_HEIGHT = 0.5

/** What's set on the web, or else what's usual, always under the [ceiling], in feet. */
internal fun heights(type: String, saved: Map<String, JsonElement>, ceiling: Double): Heights {
    fun set(key: String) = JsonObject(saved).num(key)?.let { it / SCALE }
    val sill = if (type == "door" || type == "garage") 0.0 else (set("sill") ?: 3.0).let { max(0.0, min(ceiling - LEAST_HEIGHT, it)) }
    val usual = when (type) { "door" -> 80 / 12.0; "garage" -> 7.0; else -> 4.0 }
    return Heights(max(LEAST_HEIGHT, min(ceiling - sill, set("height") ?: usual)), sill)
}

/** A floor's ceiling in feet: what's set on the web, within reason, or else the usual. */
internal fun ceilingOf(saved: Double?) = if (saved != null && saved > 0) (saved / SCALE).coerceIn(6.0, 20.0) else 8.5
