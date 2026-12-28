package app.decorait.core.plan

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sign
import kotlin.math.sin

internal class PlanAdvice(val item: String, val name: String, val principle: String, val text: String, val priority: String)
internal class PlanReport(val score: Int, val summary: String, val advice: List<PlanAdvice>)
internal class Placed(val id: String, val x: Double, val y: Double, val rotation: Double)

/**
 * Feng shui on a plan: the web editor's rules (analyzeFengShui and
 * generateAlternativeLayout in src/floorPlanEditor.js), worked out on the
 * phone. [furniture] is what to judge, where it is or where it might go.
 */
internal class PlanFengShui(private val plan: Plan, private val usualWall: Double, furniture: List<Item> = plan.furniture) {
    /** Not large rugs or ceiling lights, which block nothing. */
    private val items = furniture.filter { !isOutOfTheWay(it.typeId) }

    private class Door(val x: Double, val y: Double, val nx: Double, val ny: Double, val angle: Double)

    private val room = Box.around(plan.walls.flatMap { listOf(it.start, it.end) })
    private val doors = plan.walls.flatMap { w ->
        w.openings.filter { it.type == "door" }.map { o -> w.spot(o).let { Door(it.middle.x, it.middle.y, -it.dy, it.dx, atan2(it.dy, it.dx)) } }
    } + plan.free.filter { it.type == "door" }.map { o ->
        val x = (o.start.x + o.end.x) / 2
        val y = (o.start.y + o.end.y) / 2
        val angle = atan2(o.end.y - o.start.y, o.end.x - o.start.x)
        // It opens into the room, whichever way it was drawn.
        val inward = room?.middle?.let { (it.x - x) * -sin(angle) + (it.y - y) * cos(angle) } ?: 1.0
        val side = if (inward < 0) -1 else 1
        Door(x, y, -sin(angle) * side, cos(angle) * side, angle)
    }
    private val windows = plan.walls.flatMap { w -> w.openings.filter { it.type == "window" }.map { w.spot(it).middle } } +
        plan.free.filter { it.type == "window" }.map { Pt((it.start.x + it.end.x) / 2, (it.start.y + it.end.y) / 2) }
    /** Walls between their openings, and what stands on none. */
    private val solid = plan.walls.flatMap { w ->
        if (w.control != null) return@flatMap w.pieces().filter { it.openings.isEmpty() }.map { it.a to it.b }
        val length = distance(w.start, w.end)
        if (length == 0.0) return@flatMap emptyList()
        fun at(t: Double) = Pt(w.start.x + t * (w.end.x - w.start.x), w.start.y + t * (w.end.y - w.start.y))
        var last = 0.0
        val parts = mutableListOf<Pair<Pt, Pt>>()
        for (o in w.openings.sortedBy { it.position }) {
            val half = min(0.499, o.width / 2 / length)
            val from = max(0.0, o.position - half)
            if (from > last) parts += at(last) to at(from)
            last = max(last, min(1.0, o.position + half))
        }
        if (last < 1) parts += at(last) to at(1.0)
        parts
    } + plan.free.map { it.start to it.end }

    private fun side(p: At, b: Box): String {
        val top = p.y - b.y
        val bottom = b.bottom - p.y
        val left = p.x - b.x
        val right = b.right - p.x
        return when (minOf(top, bottom, left, right)) { top -> "top"; bottom -> "bottom"; left -> "left"; else -> "right" }
    }
    private fun opposite(side: String) = when (side) { "top" -> "bottom"; "left" -> "right"; "right" -> "left"; else -> "top" }
    private fun Item.around(by: Double = 1.0) = Box.around(cornersAround(by))!!

    private fun toWall(f: Item): Double {
        val c = f.cornersAround()
        val points = c + c.indices.map { Pt((c[it].x + c[(it + 1) % 4].x) / 2, (c[it].y + c[(it + 1) % 4].y) / 2) }
        return points.minOf { p -> plan.walls.minOfOrNull { toLine(p, it.start, it.end) } ?: Double.POSITIVE_INFINITY }
    }

    /** A piece as the rectangles it covers: itself, or the two arms of an L. */
    private val parts = items.associateWith { f ->
        val shape = footprint(f.typeId, f.width, f.height, SCALE)
        if (shape.size == 1) listOf(f) else shape.map { r ->
            val at = rotated(Pt(f.middle.x + r.middle.x, f.middle.y + r.middle.y), f.middle, f.rotation)
            Item(f.id, f.typeId, f.name, at.x - r.width / 2, at.y - r.height / 2, r.width, r.height, f.rotation)
        }
    }

    private fun gap(p: Item, q: Item): Double {
        val a = p.around()
        val b = q.around()
        val x = max(a.x - b.right, b.x - a.right)
        val y = max(a.y - b.bottom, b.y - a.bottom)
        return if (x > 0 && y > 0) distance(x, y, 0.0, 0.0) else max(x, y)
    }

    private fun overlap(a: Item, b: Item): Boolean {
        val ca = a.cornersAround(DRAWN)
        val cb = b.cornersAround(DRAWN)
        val ba = Box.around(ca)!!
        val bb = Box.around(cb)!!
        if (ba.x >= bb.right || ba.right <= bb.x || ba.y >= bb.bottom || ba.bottom <= bb.y) return false
        if (ca.any { within(it, cb) } || cb.any { within(it, ca) }) return true
        for (i in 0..3) for (j in 0..3) {
            val a1 = ca[i]; val a2 = ca[(i + 1) % 4]; val b1 = cb[j]; val b2 = cb[(j + 1) % 4]
            val d = (a2.x - a1.x) * (b2.y - b1.y) - (a2.y - a1.y) * (b2.x - b1.x)
            if (abs(d) < 1e-9) continue
            if (((b1.x - a1.x) * (b2.y - b1.y) - (b1.y - a1.y) * (b2.x - b1.x)) / d in 0.0..1.0 && ((a2.x - a1.x) * (b1.y - a1.y) - (a2.y - a1.y) * (b1.x - a1.x)) / d in 0.0..1.0) return true
        }
        return false
    }

    private fun within(p: Pt, c: List<Pt>): Boolean {
        val mx = c.sumOf { it.x } / c.size
        val my = c.sumOf { it.y } / c.size
        return c.indices.none { i ->
            val a = c[i]
            val b = c[(i + 1) % c.size]
            val of = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)
            val middle = (b.x - a.x) * (my - a.y) - (b.y - a.y) * (mx - a.x)
            (of > 0) != (middle > 0) && of != 0.0 && middle != 0.0
        }
    }

    /** Whether it's in a wall. [strict]: at all; otherwise only when it's on both sides of one. */
    private fun inWall(f: Item, strict: Boolean): Boolean {
        val corners = f.cornersAround(if (strict) 1.0 else DRAWN)
        val half = if (strict) usualWall else usualWall / 2 + 2
        for ((a, b) in solid) {
            val length = distance(a, b)
            if (length == 0.0) continue
            val nx = -(b.y - a.y) / length
            val ny = (b.x - a.x) / length
            val wall = Box.around(listOf(Pt(a.x + nx * half, a.y + ny * half), Pt(b.x + nx * half, b.y + ny * half), Pt(b.x - nx * half, b.y - ny * half), Pt(a.x - nx * half, a.y - ny * half)))!!
            if (corners.none { it in wall } && corners.indices.none { crosses(corners[it], corners[(it + 1) % 4], wall) }) continue
            if (strict) return true
            val mx = (a.x + b.x) / 2
            val my = (a.y + b.y) / 2
            val sides = corners.map { sign((it.x - mx) * ny - (it.y - my) * nx) }
            if (sides.any { it > 0 } && sides.any { it < 0 }) return true
        }
        return false
    }

    private fun crosses(a: Pt, b: Pt, r: Box): Boolean {
        fun way(p: Pt, q: Pt, c: Pt): Int { val v = (q.x - p.x) * (c.y - q.y) - (q.y - p.y) * (c.x - q.x); return if (abs(v) < 1e-9) 0 else if (v > 0) 1 else -1 }
        val c = listOf(Pt(r.x, r.y), Pt(r.right, r.y), Pt(r.right, r.bottom), Pt(r.x, r.bottom))
        return c.indices.any { i ->
            val p = c[i]
            val q = c[(i + 1) % 4]
            val o1 = way(a, b, p)
            val o2 = way(a, b, q)
            o1 != o2 && way(p, q, a) != way(p, q, b) ||
                o1 == 0 && o2 == 0 && max(a.x, b.x) >= min(p.x, q.x) && min(a.x, b.x) <= max(p.x, q.x) && max(a.y, b.y) >= min(p.y, q.y) && min(a.y, b.y) <= max(p.y, q.y)
        }
    }

    fun report(): PlanReport {
        val room = room ?: return PlanReport(5, "Unable to determine room bounds.", emptyList())
        class Issue(var weight: Double = 0.0, val advice: MutableList<PlanAdvice> = mutableListOf())
        val issues = LinkedHashMap<String, Issue>()
        fun add(f: Item, weight: Double, principle: String, text: String, priority: String) {
            val issue = issues.getOrPut(f.id) { Issue() }
            issue.weight += weight
            issue.advice += PlanAdvice(f.id, f.name, principle, text, priority)
        }
        fun feet(v: Double) = Measure.fixed(v / SCALE, 1)
        fun size(f: Item) = f.width * f.height

        val gaps = items.associateWith(::toWall)
        for (i in items.indices) for (j in i + 1 until items.size) {
            val a = items[i]
            val b = items[j]
            if (gaps.getValue(a) < SCALE && gaps.getValue(b) < SCALE || parts.getValue(a).none { p -> parts.getValue(b).any { overlap(p, it) } }) continue
            val (small, large) = if (size(a) <= size(b)) a to b else b to a
            add(small, 3.0, "Overlapping furniture", "${small.name} overlaps with ${large.name}. Overlapping items block energy flow.", "high")
        }
        for (f in items) if (inWall(f, false)) add(f, 3.0, "Wall obstruction", "${f.name} is clipping through a wall. Move it fully inside the room.", "high")
        for (f in items) f.around().let { if (it.x < room.x || it.right > room.right || it.y < room.y || it.bottom > room.bottom) add(f, 3.0, "Outside room", "${f.name} is outside the room boundaries.", "high") }
        for (f in items) {
            val c = f.cornersAround()
            val near = doors.map { d -> c.indices.minOf { toLine(Pt(d.x, d.y), c[it], c[(it + 1) % 4]) } }.find { it / SCALE < 3 } ?: continue
            add(f, 2.5, "Door clearance", "${f.name} is ${feet(near)} ft from a door (clearance). Keep at least 3 ft clear for chi to enter.", "high")
        }
        for (f in items) if (f.typeId in ANCHORED && gaps.getValue(f) > 1.5 * SCALE)
            add(f, 2.0, "Wall anchoring", "${f.name} is floating ${feet(gaps.getValue(f))} ft from the nearest wall. Large furniture should be placed against a wall for grounding and stability.", "medium")
        for (f in items) {
            if (f.typeId !in BEDS) continue
            val near = min(room.width, room.height) * 0.2
            if (doors.any { d -> if (abs(cos(d.angle)) > 0.7) abs(f.middle.x - d.x) < near else abs(f.middle.y - d.y) < near })
                add(f, 2.5, "Coffin position", "${f.name} is directly in line with a door — the \"coffin position\" in feng shui. Move to a side wall where you can see the door diagonally.", "high")
        }
        for (f in items) if (f.typeId in BEDS && windows.any { distance(headboard(f), it) < 2 * SCALE })
            add(f, 1.5, "Bed near window", "${f.name} is too close to a window. Place the headboard against a solid wall for restful sleep.", "medium")
        for (f in items) {
            if (f.typeId !in SOFAS && f.typeId != "desk") continue
            val door = doors.minByOrNull { distance(f.middle, Pt(it.x, it.y)) } ?: break
            val (x, y) = facing(f)
            val depth = min(f.width, f.height) / 2
            if (side(Pt(f.middle.x - x * depth, f.middle.y - y * depth), room) == side(Pt(door.x, door.y), room))
                add(f, 1.5, "Command position", "${f.name} has its back facing the door. In feng shui, you should be able to see the entrance — reposition to the opposite wall.", "medium")
        }
        val crowded = HashSet<String>()
        for (i in items.indices) for (j in i + 1 until items.size) {
            val gap = parts.getValue(items[i]).minOf { p -> parts.getValue(items[j]).minOf { gap(p, it) } }
            if (gap < 0 || gap >= SCALE * 0.5) continue
            val small = if (size(items[i]) <= size(items[j])) items[i] else items[j]
            if (crowded.add(small.id)) add(small, 0.75, "Crowding", "${small.name} is too close to adjacent furniture (${feet(gap)} ft gap). Allow at least 1.5–2 ft between pieces for chi to circulate.", "low")
        }
        if (items.size >= 3) {
            fun balance(sides: Pair<List<Item>, List<Item>>, names: Pair<String, String>, onlyNew: Boolean, text: (String, Item, String) -> String) {
                val first = sides.first.sumOf(::size)
                val second = sides.second.sumOf(::size)
                val even = min(first, second) / max(1.0, max(first, second))
                if (even >= 0.25) return
                val heavy = if (first > second) names.first else names.second
                val f = (if (first > second) sides.first else sides.second).maxByOrNull(::size) ?: return
                if (!onlyNew || f.id !in issues) add(f, if (even < 0.1) 2.5 else 1.5, "Room balance", text(heavy, f, opposite(heavy)), "medium")
            }
            balance(items.partition { it.middle.x < room.middle.x }, "left" to "right", false) { heavy, f, light -> "Furniture is heavily concentrated on the $heavy side. Move ${f.name} toward the $light to create visual and energetic balance." }
            balance(items.partition { it.middle.y < room.middle.y }, "top" to "bottom", true) { heavy, f, light -> "Furniture is concentrated toward the $heavy. Move ${f.name} toward the $light for better balance." }
        }
        val center = Box(room.x + room.width * 0.3, room.y + room.height * 0.3, room.width * 0.4, room.height * 0.4)
        val central = items.mapNotNull { f ->
            val b = f.around()
            val x = max(0.0, min(b.right, center.right) - max(b.x, center.x))
            val y = max(0.0, min(b.bottom, center.bottom) - max(b.y, center.y))
            if (x > 0 && y > 0) f to x * y else null
        }.sortedByDescending { it.second }
        val full = central.sumOf { it.second } / (center.width * center.height)
        if (full > 0.1) for ((f) in central.take(3))
            add(f, if (full > 0.4) 2.0 else if (full > 0.2) 1.5 else 0.75, "Open center (tai chi)", "${f.name} is in the center of the room. In feng shui, the center (\"tai chi\") should remain open to allow energy to gather and circulate.", if (full > 0.2) "high" else "medium")
        for (d in doors) {
            val length = max(room.width, room.height) * 0.6
            val path = if (abs(cos(d.angle)) > 0.7) Box(d.x - SCALE, min(d.y, d.y + d.ny * length), 2 * SCALE, abs(d.ny * length)) else Box(min(d.x, d.x + d.nx * length), d.y - SCALE, abs(d.nx * length), 2 * SCALE)
            for (f in items) f.around().let { if (it.x < path.right && it.right > path.x && it.y < path.bottom && it.bottom > path.y) add(f, 1.5, "Pathway blocked", "${f.name} is blocking the pathway from a door. Keep a clear 2 ft path from every entrance so chi can flow freely into the room.", "high") }
        }
        for (f in items) {
            if (f.typeId != "desk" && f.typeId !in SOFAS || gaps.getValue(f) > 1.5 * SCALE || doors.isEmpty()) continue
            val (x, y) = facing(f)
            val faces = if (y < -0.3) "top" else if (y > 0.3) "bottom" else if (x < -0.3) "left" else if (x > 0.3) "right" else null
            if (side(f.middle, room) == faces) add(f, 1.5, "Facing wall", "${f.name} faces the wall. Rotate so it faces into the room for better awareness and energy flow.", "medium")
        }
        for (f in items) if (f.typeId == "nightstand" && items.none { it.typeId in BEDS && distance(f.middle, it.middle) < 4 * SCALE })
            add(f, 1.0, "Nightstand placement", "${f.name} is far from any bed. Place nightstands adjacent to the bed for balanced energy on both sides.", "low")
        for (f in items) {
            if (f.typeId !in BEDS || f.id in issues) continue
            val head = side(headboard(f), room)
            if (doors.any { side(Pt(it.x, it.y), room) == head }) add(f, 1.5, "Bed command position", "${f.name} is on the same wall as the door. Ideally place the bed on a wall diagonal to the door for the command position.", "medium")
        }

        val weight = issues.values.sumOf { it.weight }
        val score = jsRound(10 - weight / max(items.size * 1.5, 4.0) * 9).coerceIn(1.0, 10.0).toInt()
        // One for each piece. The web's order: what's of medium priority first.
        val advice = issues.values.map { i -> i.advice.minBy { if (it.priority == "medium") 1 else 2 } }
        val summary = when {
            score >= 8 && advice.isEmpty() -> "Excellent feng shui! Furniture is well-placed with balanced energy flow."
            score >= 7 -> "Good layout with minor feng shui improvements possible."
            score >= 4 -> "Several feng shui issues found — applying the suggestions will improve energy flow and harmony."
            else -> "Major feng shui problems detected. The furniture arrangement significantly blocks energy flow."
        }
        return PlanReport(score, summary, advice)
    }

    private fun headboard(f: Item): Pt {
        val a = f.rotation * PI / 180
        val half = max(f.width, f.height) / 2
        return Pt(f.middle.x + half * sin(a), f.middle.y + half * -cos(a))
    }
    private fun facing(f: Item) = (f.rotation * PI / 180).let { cos(it) to sin(it) }

    /** One other way to stand the furniture; [attempt] from 0 gives different ones. */
    fun rearranged(attempt: Int): List<Placed>? {
        val room = room ?: return null
        val margin = usualWall + 12
        val order = ALIGNS[attempt % ALIGNS.size]
        val placed = mutableListOf<Item>()
        fun fits(x: Double, y: Double, f: Item, rotation: Double): Boolean {
            val there = Item(f.id, f.typeId, f.name, x, y, f.width, f.height, rotation)
            val b = there.around()
            val edge = margin - HAIR
            if (b.x < room.x + edge || b.right > room.right - edge || b.y < room.y + edge || b.bottom > room.bottom - edge) return false
            if (inWall(there, true)) return false
            if (placed.any { p -> p.around().let { b.x < it.right + GAP && b.right > it.x - GAP && b.y < it.bottom + GAP && b.bottom > it.y - GAP } }) return false
            return doors.none { distance(x + f.width / 2, y + f.height / 2, it.x, it.y) < 3 * SCALE - HAIR }
        }
        fun spot(f: Item, rotation: Double, wall: String, align: Double): Pt? {
            val b = Item(f.id, f.typeId, f.name, 0.0, 0.0, f.width, f.height, rotation).around()
            val aligns = listOf(align) + order.filter { abs(it - align) > 0.05 }
            for (side in listOf(wall) + SIDES.filter { it != wall }) for (a in aligns) {
                val across = room.x + margin + a * (room.width - b.width - 2 * margin) - b.x
                val down = room.y + margin + a * (room.height - b.height - 2 * margin) - b.y
                val at = when (side) {
                    "top" -> Pt(across, room.y + margin - b.y)
                    "bottom" -> Pt(across, room.bottom - margin - b.bottom)
                    "left" -> Pt(room.x + margin - b.x, down)
                    else -> Pt(room.right - margin - b.right, down)
                }
                if (fits(at.x, at.y, f, rotation)) return at
            }
            var y = room.y + margin - b.y
            while (y <= room.bottom - margin - b.bottom + HAIR) {
                var x = room.x + margin - b.x
                while (x <= room.right - margin - b.right + HAIR) { if (fits(x, y, f, rotation)) return Pt(x, y); x += SCALE * 0.5 }
                y += SCALE * 0.5
            }
            return null
        }
        val doorSides = doors.map { side(Pt(it.x, it.y), room) }
        val avoid = doorSides + windows.map { side(it, room) }
        val bedWall = SIDES.find { s -> s !in avoid && opposite(s) !in doorSides } ?: SIDES.find { it !in doorSides } ?: "top"
        val seatWall = doorSides.firstOrNull()?.let(::opposite) ?: "bottom"
        fun facing(wall: String) = when (wall) { "bottom" -> 180.0; "left" -> 90.0; "right" -> 270.0; else -> 0.0 }

        for (f in items.sortedWith(compareBy<Item> { if (it.typeId in BEDS) 0 else 1 }.thenByDescending { it.width * it.height })) {
            fun put(x: Double, y: Double, rotation: Double) { placed += Item(f.id, f.typeId, f.name, x, y, f.width, f.height, rotation) }
            var wall = "right"
            var align = 0.5
            var rotation = f.rotation
            when (f.typeId) {
                in BEDS -> { wall = bedWall; rotation = facing(wall) }
                in SOFAS, "desk" -> { wall = seatWall; rotation = facing(wall) }
                "nightstand" -> {
                    val beside = placed.find { it.typeId in BEDS }?.let { bed -> listOf(bed.x - f.width - 4, bed.x + bed.width + 4).map { Pt(it, bed.y) }.find { fits(it.x, it.y, f, f.rotation) } }
                    if (beside != null) { put(beside.x, beside.y, f.rotation); continue }
                    wall = "left"
                    align = 0.3
                }
                "tv-stand" -> placed.find { it.typeId in SOFAS }.let { sofa -> wall = sofa?.let { opposite(side(it.middle, room)) } ?: "top"; if (sofa != null) align = (sofa.middle.x - room.x) / room.width }
                "dresser", "wardrobe", "bookshelf" -> { doorSides.firstOrNull()?.let { wall = opposite(it) }; align = 0.7 }
            }
            val at = spot(f, rotation, wall, align)
            if (at != null) put(at.x, at.y, rotation) else put(f.x, f.y, f.rotation)
        }
        return placed.map { Placed(it.id, it.x, it.y, it.rotation) }
    }

    companion object {
        /** Drawings have space around them: what counts is this much of the box. */
        const val DRAWN = 0.85
        /** What just fits does, however its numbers round. */
        private const val HAIR = 0.001
        private const val GAP = 2 - HAIR
        private val SIDES = listOf("top", "bottom", "left", "right")
        private val BEDS = setOf("queen-bed", "king-bed", "twin-bed", "full-bed", "bunk-bed")
        private val SOFAS = setOf("sofa", "loveseat", "sectional")
        private val ANCHORED = BEDS + SOFAS + setOf("desk", "dresser", "wardrobe", "bookshelf", "tv-stand", "buffet", "dining-table", "corner-desk", "china-cabinet", "piano")
        private val ALIGNS = listOf(
            listOf(0.5, 0.3, 0.7, 0.2, 0.8, 0.15, 0.85, 0.1, 0.9), listOf(0.3, 0.7, 0.5, 0.2, 0.8, 0.4, 0.6, 0.1, 0.9),
            listOf(0.7, 0.3, 0.5, 0.8, 0.2, 0.6, 0.4, 0.9, 0.1), listOf(0.2, 0.8, 0.5, 0.4, 0.6, 0.3, 0.7, 0.15, 0.85),
            listOf(0.8, 0.2, 0.5, 0.6, 0.4, 0.7, 0.3, 0.85, 0.15), listOf(0.4, 0.6, 0.5, 0.25, 0.75, 0.1, 0.9, 0.35, 0.65),
            listOf(0.6, 0.4, 0.5, 0.75, 0.25, 0.9, 0.1, 0.65, 0.35), listOf(0.25, 0.75, 0.5, 0.35, 0.65, 0.2, 0.8, 0.4, 0.6),
        )
        const val ATTEMPTS = 16

        fun with(furniture: List<Item>, placed: List<Placed>) = placed.associateBy { it.id }.let { to -> furniture.map { f -> to[f.id]?.let { Item(f.id, f.typeId, f.name, it.x, it.y, f.width, f.height, it.rotation) } ?: f } }
    }
}
