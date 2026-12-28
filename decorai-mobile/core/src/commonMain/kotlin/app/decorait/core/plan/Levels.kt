package app.decorait.core.plan

import kotlinx.serialization.json.JsonObject
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

/** One floor of a plan. The one on screen is in the [Plan] itself; the others wait here as they were saved, in [state]. */
internal class Level(val id: String, val name: String, val state: JsonObject? = null)

/** "3rd floor" on top of the 2nd; "Basement", then "Basement 2", underneath. */
internal fun nextName(levels: List<Level>, above: Boolean): String {
    val taken = levels.map { it.name }.toSet()
    fun ordinal(n: Int) = "$n${if (n % 100 in 11..13) "th" else when (n % 10) { 1 -> "st"; 2 -> "nd"; 3 -> "rd"; else -> "th" }} floor"
    val from = if (above) (Regex("^(\\d+)(st|nd|rd|th) floor$").find(levels.last().name)?.groupValues?.get(1)?.toIntOrNull()?.takeIf { it > 0 } ?: levels.size) + 1 else 1
    return generateSequence(from) { it + 1 }.map { if (above) ordinal(it) else if (it > 1) "Basement $it" else "Basement" }.first { it !in taken }
}

/** The walls with a room on one side only: the outside of the building. */
internal fun Plan.outerWalls(): List<Wall> {
    val rooms = spaces()
    return walls.filter { wall ->
        val points = wall.path()
        val i = points.size / 2
        val a = points[i - 1]
        val b = points[i]
        val length = distance(a, b)
        if (length == 0.0) return@filter false
        val off = TOUCH * 4 / length
        fun inside(side: Int) = Pt((a.x + b.x) / 2 - (b.y - a.y) * off * side, (a.y + b.y) / 2 + (b.x - a.x) * off * side).let { p -> rooms.any { inside(p, it.points) } }
        inside(1) != inside(-1)
    }
}

internal val Item.goesDown get() = typeId == Plan.STAIRS && direction == "down"

private fun shared(p: Box, q: Box) = max(0.0, min(p.right, q.right) - max(p.x, q.x)) * max(0.0, min(p.bottom, q.bottom) - max(p.y, q.y))
private val Box.area get() = width * height

/**
 * Stairs drawn over a flight that comes up from the floor below are the top of that flight: they go down, the
 * opposite way. Drawn at about its size they're put right on it, or else they keep the size they were drawn.
 * @param here the furniture on this floor: a flight that already has its top here isn't given another
 * @return whether there's such a flight
 */
internal fun Item.matchStairs(below: List<Item>, here: List<Item>): Boolean {
    fun box(f: Item) = Box.around(f.cornersAround())!!
    fun over(p: Box, q: Box) = shared(p, q) / min(p.area, q.area)
    val box = box(this)
    val tops = here.filter { it.goesDown }.map(::box)
    val flight = below.filter { it.typeId == Plan.STAIRS && !it.goesDown }.filter { f -> box(f).let { at -> over(at, box) > 0.51 && tops.none { over(at, it) >= 0.5 } } }.maxByOrNull { shared(box(it), box) } ?: return false
    val at = box(flight)
    val both = shared(at, box)
    if (both / (at.area + box.area - both) >= 0.5) {
        x = flight.x; y = flight.y; width = flight.width; height = flight.height
        rotation = (flight.rotation + 180) % 360
    } else {
        fun way(f: Item, turned: Double) = ((turned - if (f.width >= f.height) 0 else 90) * PI / 180).let { Pt(cos(it), sin(it)) }
        val a = way(this, 0.0)
        val b = way(flight, flight.rotation)
        rotation = if (a.x * b.x + a.y * b.y > 0.01) 180.0 else 0.0
    }
    direction = "down"
    return true
}
