package app.decorait.core.plan

import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.max

/** What a plan's sizes are shown in. The plan itself is always in feet. */
enum class PlanUnit(val label: String, /** What the web calls it. */ internal val code: String) { FEET("Feet", "ft"), METRES("Metres", "m") }

internal object Measure {
    private const val METRES_IN_A_FOOT = 0.3048

    fun fromFeet(feet: Double, unit: PlanUnit) = if (unit == PlanUnit.METRES) feet * METRES_IN_A_FOOT else feet
    fun toFeet(value: Double, unit: PlanUnit) = if (unit == PlanUnit.METRES) value / METRES_IN_A_FOOT else value

    /** What everything snaps to, in the plan's units: 3 inches, or 10 cm. */
    fun gridStep(unit: PlanUnit) = (if (unit == PlanUnit.METRES) toFeet(0.1, unit) else 0.25) * SCALE

    /** 12' 6", or 3.81m. */
    fun length(feet: Double, unit: PlanUnit): String {
        if (unit == PlanUnit.METRES) return fixed(fromFeet(feet, unit), 2) + "m"
        val inches = jsRound(abs(feet) * 12).toLong()
        return (if (feet < 0 && inches > 0) "-" else "") + "${inches / 12}'" + if (inches % 12 > 0) " ${inches % 12}\"" else ""
    }

    /** A size to type over: as many as two decimals. */
    fun size(units: Double, unit: PlanUnit) = fixed(fromFeet(units / SCALE, unit), 2).trimEnd('0').trimEnd('.')

    fun area(units: Double, unit: PlanUnit) = areaOfFeet(units / (SCALE * SCALE), unit)
    fun areaOfFeet(square: Double, unit: PlanUnit) = if (unit == PlanUnit.FEET) "${jsRound(square).toLong()} sq ft" else "${fixed(square * METRES_IN_A_FOOT * METRES_IN_A_FOOT, 1)} sq m"

    /** As JavaScript's toFixed: 2.05 is a hair under 2.05, so it's 2.0, though ten times it comes out as 20.5. */
    fun fixed(v: Double, places: Int): String {
        var ten = 1L
        repeat(places) { ten *= 10 }
        val size = abs(v)
        val whole = floor(size * ten)
        // In two halves, each multiplied without rounding.
        val high = Double.fromBits(size.toBits() and (-1L shl 27))
        val past = (high * ten - whole) + (size - high) * ten
        val n = whole.toLong() + if (past >= 0.5) 1 else 0
        val sign = if (v < 0 && n > 0) "-" else ""
        return if (places == 0) "$sign$n" else "$sign${n / ten}.${(n % ten).toString().padStart(places, '0')}"
    }
}

/** Everything drawn, with room around it. */
internal fun Plan.bounds(): Box {
    val box = Box.around(
        pictures.flatMap { listOf(Pt(it.x, it.y), Pt(it.x + it.width, it.y + it.height)) } + walls.flatMap { it.path() } + free.flatMap { listOf(it.start, it.end) } +
            furniture.flatMap { listOf(Pt(it.x, it.y), Pt(it.x + it.width, it.y + it.height)) } + labels.flatMap { listOf(Pt(it.x - 30, it.y - 15), Pt(it.x + 30, it.y + 15)) },
    ) ?: return Box(0.0, 0.0, 400.0, 300.0)
    return Box(box.x - 40, box.y - 40, max(100.0, box.width + 80), max(100.0, box.height + 80))
}

/** The part of the plan a wall's opening covers, with room for a finger. */
internal fun Wall.around(o: Opening, usual: Double): Box? {
    val length = distance(start, end)
    if (length < 1e-6) return null
    val thick = thickness ?: usual
    val pad = max(8.0, thick)
    return tilted(Pt(start.x + o.position * (end.x - start.x), start.y + o.position * (end.y - start.y)), (end.x - start.x) / length, (end.y - start.y) / length, o.width / 2 + pad, -thick / 2 - pad, thick / 2 + pad)
}

internal fun FreeOpening.around(usual: Double): Box? {
    val length = distance(start, end)
    if (length < 1e-6) return null
    val pad = max(8.0, usual)
    return tilted(Pt((start.x + end.x) / 2, (start.y + end.y) / 2), (end.x - start.x) / length, (end.y - start.y) / length, length / 2 + pad, (if (type == "door") -length else -usual / 2) - pad, usual / 2 + pad)
}

private fun tilted(middle: Pt, ux: Double, uy: Double, half: Double, top: Double, bottom: Double) =
    Box.around(listOf(-half to top, half to top, half to bottom, -half to bottom).map { (x, y) -> Pt(middle.x + x * ux - y * uy, middle.y + x * uy + y * ux) })
