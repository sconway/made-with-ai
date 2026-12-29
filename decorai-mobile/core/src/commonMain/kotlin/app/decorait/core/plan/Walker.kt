package app.decorait.core.plan

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.sign
import kotlin.math.sin

/** Someone walking through a floor: where, which way they look (clockwise from right on the plan), and how far up. */
internal data class Person(val at: Pt, val turn: Double, val tilt: Double = -0.12)

/** What's in the way on a floor, and where a step ends up: the web app's src/room3d/walk.js. All in feet. */
internal class Walker(private val floor: Floor) {
    /** Something that can't be walked through: its middle, which way it runs, and half its length and depth. */
    class Block(val x: Double, val y: Double, val cos: Double, val sin: Double, val w: Double, val h: Double)

    private val walls: List<Block> = floor.walls.flatMap { wall ->
        val dx = wall.b.x - wall.a.x
        val dy = wall.b.y - wall.a.y
        val long = hypot(dx, dy)
        if (long == 0.0) return@flatMap emptyList()
        val spans = mutableListOf<Pair<Double, Double>>()
        var from = 0.0
        for ((start, end) in wall.holes.filter { it.type != "window" }.map { it.position * long - it.width / 2 to it.position * long + it.width / 2 }.sortedBy { it.first }) {
            if (start > from) spans += from to start
            from = max(from, end)
        }
        if (from < long) spans += from to long
        spans.map { (start, end) -> ((start + end) / 2 / long).let { Block(wall.a.x + dx * it, wall.a.y + dy * it, dx / long, dy / long, (end - start) / 2, wall.thickness / 2) } }
    }

    val blocks: List<Block> = walls + floor.furniture.filter { !isOutOfTheWay(it.type) && it.type != "floor-mat" }.flatMap { f ->
        val turn = f.rotation * PI / 180
        footprint(f.type, f.w, f.h).map { r -> rotated(Pt(f.x + r.middle.x, f.y + r.middle.y), Pt(f.x, f.y), f.rotation).let { Block(it.x, it.y, cos(turn), sin(turn), r.width / 2, r.height / 2) } }
    }

    /** How far to move to be clear of a block, out by its nearest side; null if it's clear already. */
    private fun Block.push(p: Pt): Pt? {
        val dx = p.x - x
        val dy = p.y - y
        val along = dx * cos + dy * sin
        val across = -dx * sin + dy * cos
        val a = w + REACH - abs(along)
        val b = h + REACH - abs(across)
        if (a <= 1e-6 || b <= 1e-6) return null
        fun way(v: Double) = sign(v).let { if (it == 0.0) 1.0 else it }
        val u = if (a < b) a * way(along) else 0.0
        val v = if (a < b) 0.0 else b * way(across)
        return Pt(u * cos - v * sin, u * sin + v * cos)
    }

    /** On the floor, or just outside a door. */
    private fun onFloor(p: Pt) = floor.rooms.any { r ->
        inside(p, r.points) || r.points.indices.any { i ->
            val a = r.points[i]
            val b = r.points[(i + 1) % r.points.size]
            val dx = b.x - a.x
            val dy = b.y - a.y
            val long = dx * dx + dy * dy
            val t = if (long == 0.0) 0.0 else (((p.x - a.x) * dx + (p.y - a.y) * dy) / long).coerceIn(0.0, 1.0)
            hypot(a.x + dx * t - p.x, a.y + dy * t - p.y) <= OUTSIDE
        }
    }

    /** The nearest place to [p] where someone can stand, or null if there's none close by. */
    fun stand(p: Pt, among: List<Block> = blocks): Pt? {
        var at = p
        repeat(6) {
            val move = among.firstNotNullOfOrNull { it.push(at) } ?: return at.takeIf(::onFloor)
            at = Pt(at.x + move.x, at.y + move.y)
        }
        return null
    }

    /** Where walking that far gets to: along whatever is in the way, never through it. */
    fun walk(from: Pt, dx: Double, dy: Double): Pt {
        // Something put down on top of someone doesn't hold them there.
        val ahead = blocks.filter { it.push(from) == null }
        val steps = max(1, ceil(hypot(dx, dy) / 0.2).toInt())
        var at = from
        repeat(steps) {
            val next = stand(Pt(at.x + dx / steps, at.y + dy / steps), ahead)
            if (next == null || distance(next, at) > 0.5) return at
            at = next
        }
        return at
    }

    /** The room someone is in, or null in a doorway or outside. */
    fun roomAt(p: Pt) = floor.rooms.find { inside(p, it.points) }

    /** Where to stand first in a room, and which way to look. */
    fun wayIn(room: Floor.Space): Person {
        for (v in RoomViews.views(floor, room)) {
            // Into the room from its doorway, so it's this room and not the one next door.
            val long = distance(v.at, v.look).let { if (it == 0.0) 1.0 else it }
            val spot = walk(v.at, (v.look.x - v.at.x) / long, (v.look.y - v.at.y) / long)
            if (roomAt(spot) === room && stand(spot) != null) return Person(spot, atan2(v.look.y - v.at.y, v.look.x - v.at.x))
        }
        val middle = middleOf(room.points)
        return Person(stand(middle)?.takeIf { roomAt(it) === room } ?: middle, -PI / 2)
    }

    // ── Stairs ──────────────────────────────────────────────────────────────
    // Up or down, a flight is taken the way its arrow on the plan points.

    val hasStairs = floor.furniture.any { it.type == Plan.STAIRS }

    /** The flight that something seen [at] a place is part of, and not what's beside or over it. */
    fun flightAt(at: V): Floor.Piece? = floor.furniture.find { f ->
        if (f.type != Plan.STAIRS) return@find false
        val p = rotated(Pt(at.x, at.y), Pt(f.x, f.y), -f.rotation).let { Pt(it.x - f.x, it.y - f.y) }
        Solids.of(f, floor.ceiling, open = true).any { s -> abs(p.x - s.x) <= s.w / 2 + 0.03 && abs(p.y - s.y) <= s.d / 2 + 0.03 && at.z <= s.high + 0.03 }
    }

    /** Where someone stands to take a flight, or null if there's no room to. */
    fun foot(f: Floor.Piece) = beside(f, -1)?.at

    /** Off a flight from the floor above or below: past its end or, with a wall there, to one side. Looking away from it. */
    fun off(f: Floor.Piece): Person? {
        beside(f, 1)?.let { return it }
        val room = roomAt(alongFlight(f).let { (way, run) -> Pt(f.x + way.x * (run / 2 - 0.5), f.y + way.y * (run / 2 - 0.5)) }) ?: biggest
        return room?.let(::wayIn)
    }

    /** Which way it goes, and how long it is. */
    private fun alongFlight(f: Floor.Piece) = rotated(if (f.w >= f.h) Pt(1.0, 0.0) else Pt(0.0, -1.0), Pt(0.0, 0.0), f.rotation) to max(f.w, f.h)

    /** At its start (-1) or its end (1). */
    private fun beside(f: Floor.Piece, end: Int): Person? {
        val (way, run) = alongFlight(f)
        val out = Pt(way.x * end, way.y * end)
        val wide = minOf(f.w, f.h)
        // The middle of its last step.
        val step = Pt(f.x + out.x * (run / 2 - 0.5), f.y + out.y * (run / 2 - 0.5))
        val across = Pt(-out.y, out.x)
        val ways = listOf(1.2, 0.8, 2.0).map { out to 0.5 + it } + listOf(1.0, -1.0).map { Pt(across.x * it, across.y * it) to wide / 2 + 0.8 }
        return ways.firstNotNullOfOrNull { (to, far) ->
            val wants = Pt(step.x + to.x * far, step.y + to.y * far)
            val at = stand(wants)?.takeIf { distance(it, wants) <= 0.6 && roomAt(it) != null && !walled(step, it) } ?: return@firstNotNullOfOrNull null
            Person(at, atan2(to.y, to.x))
        }
    }

    /** There's a wall between two places. */
    private fun walled(a: Pt, b: Pt): Boolean {
        val looks = max(1, ceil(distance(a, b) / 0.1).toInt())
        return (0..looks).any { i ->
            val x = a.x + (b.x - a.x) * i / looks
            val y = a.y + (b.y - a.y) * i / looks
            walls.any { w -> abs((x - w.x) * w.cos + (y - w.y) * w.sin) < w.w && abs(-(x - w.x) * w.sin + (y - w.y) * w.cos) < w.h }
        }
    }

    /** The one to start in. */
    val biggest get() = floor.rooms.maxByOrNull { r -> Box.around(r.points)!!.let { it.width * it.height } }

    fun room(key: String?) = floor.rooms.find { it.key == key }

    /** Every room's key and a name for it: its own, what's in it, or a number. */
    val rooms: List<Pair<String, String>> = floor.found.map { it.name.ifEmpty { "Room" } }.let { names ->
        val used = mutableMapOf<String, Int>()
        floor.found.mapIndexed { i, r ->
            val n = (used[names[i]] ?: 0) + 1
            used[names[i]] = n
            r.key to if (names.count { it == names[i] } > 1) "${names[i]} $n" else names[i]
        }
    }

    companion object {
        /** How close a person gets to walls and furniture. */
        private const val REACH = 0.4
        /** How far past the last room someone can go: just out of the front door. */
        private const val OUTSIDE = 1.0

        /** A place in a shape near its middle, whatever way it bends. */
        fun middleOf(points: List<Pt>): Pt {
            val c = RoomViews.centroid(points)
            if (inside(c, points)) return c
            val across = points.indices.mapNotNull { i ->
                val a = points[i]
                val b = points[(i + points.size - 1) % points.size]
                if ((a.y > c.y) != (b.y > c.y)) (b.x - a.x) * (c.y - a.y) / (b.y - a.y) + a.x else null
            }.sorted()
            return across.chunked(2).filter { it.size == 2 }.maxByOrNull { it[1] - it[0] }?.let { Pt((it[0] + it[1]) / 2, c.y) } ?: c
        }
    }
}
