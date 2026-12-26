package app.decorait.core.plan

import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

internal class Room(val points: List<Pt>, /** In square units of the plan. */ val area: Double) {
    val middle = Pt(points.sumOf { it.x } / points.size, points.sumOf { it.y } / points.size)
    /** What the web keeps its name under. */
    val key = "room-${jsRound(middle.x).toLong()}-${jsRound(middle.y).toLong()}"
}

internal fun inside(p: At, points: List<At>): Boolean {
    var inside = false
    var j = points.size - 1
    for (i in points.indices) {
        val a = points[i]
        val b = points[j]
        if ((a.y > p.y) != (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) inside = !inside
        j = i
    }
    return inside
}

/** Spaces with walls all round, of 2 square feet or more: walks each wall's left side until it's back. */
internal fun Plan.rooms(): List<Room> {
    if (walls.size < 3 || corners.size < 3) return emptyList()
    class Way(val to: Corner, val angle: Double)
    val ways = LinkedHashMap<Corner, MutableList<Way>>()
    for (w in walls) {
        ways.getOrPut(w.start) { mutableListOf() } += Way(w.end, atan2(w.end.y - w.start.y, w.end.x - w.start.x))
        ways.getOrPut(w.end) { mutableListOf() } += Way(w.start, atan2(w.start.y - w.end.y, w.start.x - w.end.x))
    }
    for (list in ways.values) list.sortBy { it.angle }
    val seen = HashSet<Pair<Corner, Corner>>()
    val found = LinkedHashMap<String, Room>()
    for ((from, list) in ways) for (way in list) {
        if (from to way.to in seen) continue
        val points = mutableListOf<Pt>()
        var u = from
        var v = way.to
        var steps = 0
        while (steps++ < walls.size * 4) {
            seen += u to v
            points += Pt(u.x, u.y)
            val out = ways.getValue(v)
            val back = out.indexOfFirst { it.to === u }
            u = v
            v = out[(back - 1 + out.size) % out.size].to
            if (u === from && v === way.to) break
        }
        if (points.size < 3) continue
        val area = points.indices.sumOf { i -> val a = points[i]; val b = points[(i + 1) % points.size]; a.x * b.y - b.x * a.y } / 2
        if (area < SCALE * SCALE * 2) continue
        val room = Room(points, area)
        val key = "${jsRound(room.middle.x / 10)},${jsRound(room.middle.y / 10)},${jsRound(area / 100)}"
        if (key !in found) found[key] = room
    }
    val rooms = found.values.toList()
    if (rooms.size < 2) return rooms
    val sorted = rooms.sortedByDescending { it.area }
    // The outline of all the rooms together isn't one of them.
    val rest = sorted.drop(1).sumOf { it.area }
    return if (sorted[0].area in rest * 0.98..rest * 1.02) sorted.drop(1) else sorted
}

/** How many spaces the walls close off, of any size. */
internal fun Plan.enclosed(): Int {
    if (walls.isEmpty()) return 0
    val left = walls.flatMapTo(LinkedHashSet()) { listOf(it.start, it.end) }
    val all = left.size
    var parts = 0
    while (left.isNotEmpty()) {
        parts += 1
        val next = ArrayDeque(listOf(left.first()))
        while (next.isNotEmpty()) {
            val c = next.removeLast()
            if (!left.remove(c)) continue
            for (w in c.walls) { next += w.start; next += w.end }
        }
    }
    return max(0, walls.size - all + parts)
}

/** What a plan is measured in. */
enum class PlanUnit(val label: String) { FEET("Feet"), METRES("Metres") }

internal object Measure {
    /** 12' 6", or 3.81m. */
    fun length(value: Double, unit: PlanUnit): String {
        if (unit == PlanUnit.METRES) return fixed(value, 2) + "m"
        val feet = floor(value).toLong()
        val inches = jsRound((value - feet) * 12).toInt()
        return if (inches == 12) "${feet + 1}'" else "$feet'" + if (inches > 0) " $inches\"" else ""
    }

    fun area(units: Double, unit: PlanUnit) = (units / (SCALE * SCALE)).let { if (unit == PlanUnit.FEET) "${jsRound(it).toLong()} sq ft" else "${fixed(it, 1)} sq m" }

    fun fixed(v: Double, places: Int): String {
        var ten = 1L
        repeat(places) { ten *= 10 }
        val n = floor(abs(v) * ten + 0.5).toLong()
        val sign = if (v < 0 && n > 0) "-" else ""
        return if (places == 0) "$sign$n" else "$sign${n / ten}.${(n % ten).toString().padStart(places, '0')}"
    }
}

/** Everything drawn, with room around it (getAllContentBounds). */
internal fun Plan.bounds(): Box {
    val box = Box.around(
        pictures.flatMap { listOf(Pt(it.x, it.y), Pt(it.x + it.width, it.y + it.height)) } + walls.flatMap { listOf(it.start, it.end) } + free.flatMap { listOf(it.start, it.end) } +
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
    return tilted(Pt((start.x + end.x) / 2, (start.y + end.y) / 2), (end.x - start.x) / length, (end.y - start.y) / length, length / 2 + pad, (if (type == "door") -length * 0.9 else -usual / 2) - pad, usual / 2 + pad)
}

private fun tilted(middle: Pt, ux: Double, uy: Double, half: Double, top: Double, bottom: Double) =
    Box.around(listOf(-half to top, half to top, half to bottom, -half to bottom).map { (x, y) -> Pt(middle.x + x * ux - y * uy, middle.y + x * uy + y * ux) })
