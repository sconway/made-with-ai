package app.decorait.core.plan

import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

// Which rooms the walls enclose, and whose name is whose: the web app's src/planGeometry.js, step for step.

internal class Room(val points: List<Pt>, /** In square units of the plan. */ val area: Double, /** The plan's corners around it. */ val cornerIds: List<String> = emptyList(), /** Too small for a room, behind a curve: filled in like the walls around it. */ val solid: Boolean = false) {
    /** What the web keeps its name under: the middle of its points. */
    val key = "room-${jsRound(points.sumOf { it.x } / points.size).toLong()}-${jsRound(points.sumOf { it.y } / points.size).toLong()}"
    /** A place inside it, for its name. */
    val middle by lazy { interior(points) }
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

/** Its centroid or, when an L or U shape has that outside, the middle of its widest part there. */
internal fun interior(points: List<Pt>): Pt {
    val area = Floor.area(points)
    var cx = 0.0
    var cy = 0.0
    val sides = points.indices.map { points[(it + points.size - 1) % points.size] to points[it] }
    for ((a, b) in sides) {
        val f = a.x * b.y - b.x * a.y
        cx += (a.x + b.x) * f
        cy += (a.y + b.y) * f
    }
    val center = Pt(cx / (6 * area), cy / (6 * area))
    if (inside(center, points)) return center
    val across = sides.filter { (b, a) -> (a.y > center.y) != (b.y > center.y) }.map { (b, a) -> (b.x - a.x) * (center.y - a.y) / (b.y - a.y) + a.x }.sorted()
    val widest = across.chunked(2).filter { it.size == 2 }.maxByOrNull { it[1] - it[0] } ?: return center
    return Pt((widest[0] + widest[1]) / 2, center.y)
}

private class Node(override val x: Double, override val y: Double) : At {
    val cornerIds = mutableListOf<String>()
    val next = LinkedHashSet<Node>()
}

private class Segment(val a: At, val b: At) {
    val cuts = mutableListOf(0.0, 1.0)
    val left = min(a.x, b.x) - TOUCH
    val right = max(a.x, b.x) + TOUCH
    val top = min(a.y, b.y) - TOUCH
    val bottom = max(a.y, b.y) + TOUCH
}

/**
 * The spaces with walls all round, of 2 square feet or more. It goes by where
 * the walls run, not by which corners they share: walls that cross, end on
 * each other or lie on top of each other make rooms too.
 */
internal fun Plan.rooms(): List<Room> = spaces().filter { !it.solid }

/** The rooms, and the small spaces behind curves that nothing opens into, as across the corner of a crossroads. */
internal fun Plan.spaces(): List<Room> {
    val bends = walls.any { it.control != null }
    val nodes = mutableListOf<Node>()
    val cells = HashMap<Pair<Long, Long>, MutableList<Node>>()
    fun nodeAt(p: At): Node {
        val gx = floor(p.x / TOUCH).toLong()
        val gy = floor(p.y / TOUCH).toLong()
        for (x in gx - 1..gx + 1) for (y in gy - 1..gy + 1) cells[x to y]?.find { distance(it, p) <= TOUCH }?.let { return it }
        return Node(p.x, p.y).also { nodes += it; cells.getOrPut(gx to gy) { mutableListOf() } += it }
    }

    val segments = mutableListOf<Segment>()
    for (w in walls) {
        for (c in listOf(w.start, w.end)) nodeAt(c).cornerIds.let { if (c.id !in it) it += c.id }
        w.path().zipWithNext { a, b -> segments += Segment(a, b) }
    }
    for (i in segments.indices) for (j in i + 1 until segments.size) {
        val s = segments[i]
        val o = segments[j]
        if (s.right < o.left || o.right < s.left || s.bottom < o.top || o.bottom < s.top) continue
        for (p in listOf(o.a, o.b)) along(p, s.a, s.b)?.let { s.cuts += it }
        for (p in listOf(s.a, s.b)) along(p, o.a, o.b)?.let { o.cuts += it }
        crossing(s.a, s.b, o.a, o.b)?.let { (t, u) -> s.cuts += t; o.cuts += u }
    }
    for (s in segments) {
        var last: Node? = null
        for (t in s.cuts.sorted()) {
            val node = nodeAt(Pt(s.a.x + t * (s.b.x - s.a.x), s.a.y + t * (s.b.y - s.a.y)))
            last?.let { if (it !== node) { it.next += node; node.next += it } }
            last = node
        }
    }

    // Walls that lead nowhere don't enclose anything.
    val ends = ArrayDeque(nodes.filter { it.next.size == 1 })
    while (ends.isNotEmpty()) {
        val n = ends.removeLast()
        for (m in n.next) { m.next -= n; if (m.next.size == 1) ends += m }
        n.next.clear()
    }

    // Along each side of each wall, always taking the tightest turn.
    val around = nodes.associateWith { n -> n.next.sortedBy { atan2(it.y - n.y, it.x - n.x) } }
    val walked = HashSet<Pair<Node, Node>>()
    val found = mutableListOf<Room>()
    for (from in nodes) for (to in from.next) {
        if (from to to in walked) continue
        val loop = mutableListOf<Node>()
        var u = from
        var v = to
        do {
            walked += u to v
            loop += u
            val out = around.getValue(v)
            val w = out[(out.indexOf(u) - 1 + out.size) % out.size]
            u = v
            v = w
        } while (u !== from || v !== to)
        val area = Floor.area(loop)
        // The outside of a group of walls is walked the other way round.
        if (area <= 0 || area < SMALLEST_ROOM && !bends) continue
        val points = loop.filterIndexed { i, p ->
            val a = loop[(i - 1 + loop.size) % loop.size]
            val b = loop[(i + 1) % loop.size]
            abs((p.x - a.x) * (b.y - p.y) - (p.y - a.y) * (b.x - p.x)) > 1e-6 * distance(p, a) * distance(b, p)
        }.map { Pt(it.x, it.y) }
        val solid = bends && isSolid(points, area)
        if (area < SMALLEST_ROOM && !solid) continue
        found += Room(points, area, loop.flatMap { it.cornerIds }, solid)
    }
    // An outline drawn around all the rooms, as imported plans have, isn't one of them.
    return found.filter { r -> found.sumOf { if (it !== r && it.area < r.area && inside(it.middle, r.points)) it.area else 0.0 } < r.area * 0.98 }
}

private const val SMALLEST_ROOM = SCALE * SCALE * 2

private fun Plan.isSolid(points: List<Pt>, area: Double): Boolean {
    if (area > SMALLEST_ROOM * 5) return false
    val off = TOUCH * 2
    fun within(x: Double, y: Double) = inside(Pt(x, y), points)
    // The side of a curve its corner was on.
    val behind = walls.any { w ->
        val c = w.control ?: return@any false
        val m = CurvedLine(w).at(0.5)
        val long = distance(c, m)
        long > off && within(m.x + (c.x - m.x) / long * off, m.y + (c.y - m.y) / long * off)
    }
    return behind && walls.none { w -> w.openings.any { o -> w.spot(o).let { within(it.middle.x - it.dy * off, it.middle.y + it.dx * off) || within(it.middle.x + it.dy * off, it.middle.y - it.dx * off) } } }
}

// ── Names ───────────────────────────────────────────────────────────────────

/**
 * Moves each name to its room's new key after the walls changed. A room is
 * known by its corners ([before] is how the rooms were), or by lying where the
 * named one was. A name with no room is kept, for when its wall is drawn again.
 */
internal fun <T> carryRoomNames(names: Map<String, T>, before: List<Room>, rooms: List<Room>): Map<String, T> {
    val current = rooms.map { it.key }.toSet()
    val (kept, lost) = names.entries.partition { it.key in current }
    val out = LinkedHashMap<String, T>()
    for ((key, name) in kept) out[key] = name
    val taken = kept.map { it.key }.toMutableSet()
    for ((key, name) in lost) {
        val old = before.find { it.key == key }
        val at = old?.middle ?: placeOf(key)
        val best = rooms.filter { it.key !in taken }.mapNotNull { room ->
            val shared = old?.cornerIds.orEmpty().toSet().count { it in room.cornerIds }
            val within = at != null && inside(at, room.points)
            // More than two: rooms next door share the two ends of a wall.
            if (within || shared >= 3) room to shared + (if (within) 1.5 else 0.0) else null
        }.maxByOrNull { it.second }?.first
        out[best?.key ?: key] = name
        best?.let { taken += it.key }
    }
    return out
}

/** The same for floor and wall finishes. A room split in two keeps its finish in both halves, unlike its name. */
internal fun <T> carryRoomFinishes(finishes: Map<String, T>, before: List<Room>, rooms: List<Room>): Map<String, T> {
    if (finishes.isEmpty()) return finishes
    val out = LinkedHashMap(carryRoomNames(finishes, before, rooms))
    val known = before.map { it.key }.toSet()
    for (room in rooms) {
        if (room.key in out || room.key in known) continue
        val from = before.find { it.key in finishes && inside(room.middle, it.points) } ?: continue
        // Not if it's another room that has grown into the finished one.
        if (before.none { r -> r !== from && r.cornerIds.toSet().count { it in room.cornerIds } > 2 }) out[room.key] = finishes.getValue(from.key)
    }
    return out
}

private val KEY = Regex("room-(-?\\d+)-(-?\\d+)")
private fun placeOf(key: String) = KEY.matchEntire(key)?.destructured?.let { (x, y) -> Pt(x.toDouble(), y.toDouble()) }

/** The walls may have changed: names and finishes go with their rooms. */
internal fun Plan.followRooms(rooms: List<Room>) {
    roomNames = carryRoomNames(roomNames, lastRooms, rooms)
    roomFinishes = carryRoomFinishes(roomFinishes, lastRooms, rooms)
    val shown = rooms.map { it.key }.toSet()
    // A named or finished room that isn't closed right now is remembered, for when it is again.
    lastRooms = rooms + lastRooms.filter { (it.key in roomNames || it.key in roomFinishes) && it.key !in shown }
}

/** After walls were deleted: a new room drawn there doesn't get the old one's name or finish. One with most of its corners left only lost a wall. */
internal fun Plan.dropLostNames() {
    val left = corners.map { it.id }.toSet()
    val gone = lastRooms.filter { r -> r.cornerIds.toSet().count { it in left } < 3 }.map { it.key }.toSet()
    roomNames = roomNames - gone
    roomFinishes = roomFinishes - gone
}

/** A blank name takes it away, along with any left from a room this one took in. */
internal fun Plan.nameRoom(room: Room, name: String) {
    if (name.isNotBlank()) { roomNames = roomNames + (room.key to name.trim()); return }
    val shown = rooms().map { it.key }.toSet()
    roomNames = roomNames.filterKeys { key -> key != room.key && (key in shown || placeOf(key)?.let { inside(it, room.points) } != true) }
}
