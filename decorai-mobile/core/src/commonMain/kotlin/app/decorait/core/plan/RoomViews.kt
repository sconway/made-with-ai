package app.decorait.core.plan

import kotlinx.serialization.json.JsonElement
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sign
import kotlin.math.sin

/** A plan in feet, for making a picture of a room: the web app's src/room3d/scene.js. */
internal class Floor(val rooms: List<Space>, val walls: List<Side>, val furniture: List<Piece>, /** The small spaces behind curves, as solid as the walls around them. */ val solids: List<List<Pt>> = emptyList(), /** How high it is. */ val ceiling: Double = USUAL_CEILING, /** The rooms as they were found, which is how the web lists them. */ val found: List<Space> = rooms) {
    class Space(val key: String, var name: String, val points: List<Pt>, val finish: Finish = Finish()) {
        /** Longer down the plan than across it, which is the way its planks run. */
        val long get() = points.maxOf { it.y } - points.minOf { it.y } > points.maxOf { it.x } - points.minOf { it.x }
    }
    class Hole(val type: String, val position: Double, val width: Double, val look: Look = Look()) {
        val door get() = if (type == "door") look.kind else null
        fun heights(ceiling: Double) = heights(type, look.saved, ceiling)
    }
    /** What 3D needs to know of a door or window besides where it is. It opens to the wall's other side if [out]. */
    class Look(val right: Boolean = false, val out: Boolean = false, /** Its heights, and what kind of door it is. */ val saved: Map<String, JsonElement> = emptyMap()) {
        val kind get() = DoorKind.of(saved)
        /** Seen from the wall's other end. */
        fun turned() = if (kind == DoorKind.SWING) this else Look(!right, !out, saved)
    }
    class Side(val a: Pt, val b: Pt, val thickness: Double, val holes: List<Hole>, /** Next to a door or window in a bent wall, it ends where that begins. */ val stopsAtA: Boolean = false, val stopsAtB: Boolean = false)
    class Piece(val type: String, val x: Double, val y: Double, val w: Double, val h: Double, val rotation: Double, /** Stairs to the floor below. */ val down: Boolean = false)

    companion object {
        fun of(plan: Plan, usualWall: Double): Floor {
            fun feet(p: At) = Pt(p.x / SCALE, p.y / SCALE)
            val spaces = plan.spaces()
            val floor = Floor(
                spaces.filter { !it.solid }.map { r -> Space(r.key, plan.roomNames[r.key].orEmpty(), r.points.map(::feet), Finish.of(plan.roomFinishes[r.key])) },
                // A bent wall is several short ones, each door and window on one its own size.
                placeFree(plan.walls.flatMap { w ->
                    val pieces = if (w.control == null) listOf(WallPiece(Pt(w.start.x, w.start.y), Pt(w.end.x, w.end.y), w.openings.map { WallPiece.Held(it, it.position, it.width) })) else w.pieces()
                    fun stops(i: Int, next: Int) = w.control != null && pieces[i].openings.isEmpty() && pieces.getOrNull(next)?.openings?.isNotEmpty() == true
                    pieces.mapIndexed { i, p -> Side(feet(p.a), feet(p.b), (w.thickness ?: usualWall) / SCALE, p.openings.map { Hole(it.of.type, it.position, it.width / SCALE, Look(it.of.swingRight, it.of.swingInvert, it.of.rest)) }, stops(i, i - 1), stops(i, i + 1)) }
                }, plan.free.map { FreeOpening(it.id, it.type, feet(it.start), feet(it.end), it.swingRight, it.swingInvert, it.rest) }, usualWall / SCALE),
                plan.furniture.map { Piece(it.typeId, it.middle.x / SCALE, it.middle.y / SCALE, it.width / SCALE, it.height / SCALE, it.rotation, it.typeId == Plan.STAIRS && it.direction == "down") },
                spaces.filter { it.solid }.map { it.points.map(::feet) }, plan.ceiling,
            )
            for (r in floor.rooms) if (r.name.isEmpty()) r.name = plan.labels.find { inside(feet(Pt(it.x, it.y)), r.points) }?.text ?: RoomViews.guessName(floor, r)
            return Floor(floor.rooms.sortedByDescending { abs(area(it.points)) }, floor.walls, floor.furniture, floor.solids, floor.ceiling, floor.rooms)
        }

        /** Shorter than this, in feet, isn't a door or a wall. */
        private const val SLIVER = 0.1

        /** Doors and windows on no wall of their own: one lying on a wall is a hole in it, and what isn't gets a piece of wall just its size. */
        internal fun placeFree(walls: List<Side>, free: List<FreeOpening>, thickness: Double): List<Side> {
            val holes = walls.map { it.holes.toMutableList() }
            val pieces = mutableListOf<Side>()
            for (o in free) {
                val length = distance(o.start, o.end)
                if (length <= SLIVER) continue
                val d = Pt((o.end.x - o.start.x) / length, (o.end.y - o.start.y) / length)
                fun point(t: Double) = Pt(o.start.x + d.x * t, o.start.y + d.y * t)
                val covered = mutableListOf<Pair<Double, Double>>()
                val look = Look(o.swingRight, o.swingInvert, o.rest)
                walls.forEachIndexed { i, w ->
                    val l = distance(w.a, w.b)
                    if (l == 0.0) return@forEachIndexed
                    val u = Pt((w.b.x - w.a.x) / l, (w.b.y - w.a.y) / l)
                    val ends = listOf(o.start, o.end)
                    if (ends.maxOf { abs((it.x - w.a.x) * u.y - (it.y - w.a.y) * u.x) } > w.thickness / 2 + 0.25) return@forEachIndexed
                    val along = ends.map { (it.x - w.a.x) * u.x + (it.y - w.a.y) * u.y }
                    val from = max(0.0, along.min())
                    val to = min(l, along.max())
                    if (to - from < SLIVER) return@forEachIndexed
                    // Drawn the other way along the wall, it opens to the wall's other side.
                    holes[i] += Hole(o.type, (from + to) / 2 / l, to - from, if (along[0] > along[1]) look.turned() else look)
                    val (a, b) = listOf(from, to).map { (w.a.x + u.x * it - o.start.x) * d.x + (w.a.y + u.y * it - o.start.y) * d.y }.sorted()
                    covered += a to b
                }
                var at = 0.0
                for ((from, to) in covered.sortedBy { it.first } + (length to length)) {
                    if (from - at > SLIVER) pieces += Side(point(at), point(from), thickness, listOf(Hole(o.type, 0.5, from - at, look)))
                    at = max(at, to)
                }
            }
            return walls.mapIndexed { i, w -> Side(w.a, w.b, w.thickness, holes[i], w.stopsAtA, w.stopsAtB) } + pieces
        }

        fun area(points: List<At>): Double {
            var a = 0.0
            var j = points.size - 1
            for (i in points.indices) { a += points[j].x * points[i].y - points[i].x * points[j].y; j = i }
            return a / 2
        }
    }
}

/** Where the camera stands and looks; [fov] is how wide it sees, in degrees. */
internal class RoomView(
    val id: String, val at: Pt, val look: Pt, val fov: Double, val label: String,
    /** How far up from the floor. */ high: Double = RoomGuide.EYE,
    /** How far up it looks. */ val tilt: Double = 0.0,
    /** Where someone walking through the floor stands: all they see is in it, a door beside them too. */ val own: Boolean = false,
) {
    val eye = V(at.x, at.y, high)
    /** Along the floor. */
    val along = V(look.x - at.x, look.y - at.y, 0.0).let { if (it.dot(it) == 0.0) it else it.unit() }
    val ahead = V(along.x * cos(tilt), along.y * cos(tilt), sin(tilt))
    val right = V(-along.y, along.x, 0.0)
    val up = V(-along.x * sin(tilt), -along.y * sin(tilt), cos(tilt))
    /** What's closer isn't in the picture. Walking, it's as close as on the screen. */
    val near = if (own) 0.125 else 0.05

    /** The inside of something they're standing in, such as a closed door. */
    fun within(shape: List<V>, facing: V) = own && facing.dot(eye - shape[0]).let { it < 0 && it > -0.2 }

    companion object {
        /** What someone walking sees through a lens that's this wide across: the tangent of half its angle. */
        fun of(p: Person, high: Double, wide: Double) =
            RoomView("own", p.at, Pt(p.at.x + cos(p.turn) * 10, p.at.y + sin(p.turn) * 10), 2 * atan(wide) * 180 / PI, "Your view", high, p.tilt, true)
    }
}

internal class RoomFacts(val width: Double, val depth: Double, val area: Double, /** What's on the other side of each doorway. */ val doors: List<Door>, val windows: List<Door>, val furniture: Map<String, Int>) {
    class Door(val hole: Floor.Hole, val wall: Double, val center: Pt, val ux: Double, val uy: Double, val beyond: Floor.Space?)
}

internal object RoomViews {
    private const val CLEAR = 0.6
    private val NAMES = mapOf(
        "tv-stand" to "TV stand", "buffet" to "sideboard", "fridge" to "refrigerator", "sink-kitchen" to "kitchen sink", "sink-bath" to "bathroom sink", "towel-holder" to "towel rail",
        "floor-mat" to "rug", "light-fixture" to "lamp", "office-chair" to "desk chair", "stairs" to "staircase", "sectional" to "corner sectional sofa", "ottoman" to "footstool",
        "side-table" to "round side table", "area-rug" to "large rug", "full-bed" to "double bed", "vanity" to "dressing table", "bench" to "bedroom bench seat", "floor-mirror" to "full-length mirror",
        "round-table" to "round dining table", "dining-set" to "dining table with six chairs", "wall-oven" to "tall built-in oven", "pantry" to "tall pantry cabinet", "washer" to "washing machine", "dryer" to "tumble dryer",
        "double-vanity" to "double bathroom sink", "freestanding-tub" to "freestanding bathtub", "walk-in-shower" to "walk-in shower",
    )

    fun furnitureName(f: Floor.Piece) = if (f.down) "stairwell going down" else NAMES[f.type] ?: f.type.replace('-', ' ')

    fun facts(floor: Floor, room: Floor.Space): RoomFacts {
        val box = Box.around(room.points)!!
        val doors = mutableListOf<RoomFacts.Door>()
        val windows = mutableListOf<RoomFacts.Door>()
        for (w in floor.walls) {
            val dx = w.b.x - w.a.x
            val dy = w.b.y - w.a.y
            val length = distance(w.a, w.b).let { if (it == 0.0) 1.0 else it }
            for (h in w.holes) {
                val c = Pt(w.a.x + dx * h.position, w.a.y + dy * h.position)
                if (room.points.indices.none { toLine(c, room.points[it], room.points[(it + 1) % room.points.size]) <= w.thickness / 2 + 0.4 }) continue
                val ux = dx / length
                val uy = dy / length
                if (h.type == "window") { windows += RoomFacts.Door(h, w.thickness, c, ux, uy, null); continue }
                val out = listOf(1, -1).map { Pt(c.x - uy * it * 2, c.y + ux * it * 2) }.find { !inside(it, room.points) }
                doors += RoomFacts.Door(h, w.thickness, c, ux, uy, out?.let { p -> floor.rooms.find { it !== room && inside(p, it.points) } })
            }
        }
        val furniture = LinkedHashMap<String, Int>()
        for (f in floor.furniture) if (inside(Pt(f.x, f.y), room.points)) furnitureName(f).let { furniture[it] = (furniture[it] ?: 0) + 1 }
        return RoomFacts(box.width, box.height, abs(Floor.area(room.points)), doors, windows, furniture)
    }

    /** Up to six places to take it from: the doorways, then the corners, farthest first. */
    fun views(floor: Floor, room: Floor.Space): List<RoomView> {
        val views = mutableListOf<RoomView>()
        /** Along the way in until it isn't standing in furniture, up to 3 feet more. */
        fun clear(from: Pt, way: Pt, back: Double): Pt? {
            var d = back
            while (d <= back + 3) {
                val p = Pt(from.x + way.x * d, from.y + way.y * d)
                if (!inside(p, room.points)) return null
                if (!inFurniture(floor, p)) return p
                d += 0.25
            }
            return null
        }
        for (d in facts(floor, room).doors) {
            if (views.size >= 3) break
            val s = if (inside(Pt(d.center.x - d.uy * 1.5, d.center.y + d.ux * 1.5), room.points)) 1 else -1
            val way = Pt(-d.uy * s, d.ux * s)
            val at = clear(d.center, way, 0.05) ?: continue
            // The two leaves of a double door are one doorway.
            if (views.any { distance(it.at, at) < 4 }) continue
            val label = d.beyond?.let { if (it.name.isNotEmpty()) "From the ${it.name} doorway" else "From the doorway" } ?: "From the entrance"
            if (views.any { it.label == label }) continue
            views += framed("door-${views.size}", room, at, way, label)
        }
        val c = centroid(room.points)
        val n = room.points.size
        val turn = sign(Floor.area(room.points))
        val corners = mutableListOf<Pair<RoomView, Double>>()
        for (i in 0 until n) {
            val p = room.points[i]
            val before = room.points[(i - 1 + n) % n]
            val next = room.points[(i + 1) % n]
            if (sign((p.x - before.x) * (next.y - p.y) - (p.y - before.y) * (next.x - p.x)) != turn) continue
            fun unit(q: Pt): Pt { val l = distance(q, p).let { if (it == 0.0) 1.0 else it }; return Pt((q.x - p.x) / l, (q.y - p.y) / l) }
            val a = unit(before)
            val b = unit(next)
            val l = distance(a.x + b.x, a.y + b.y, 0.0, 0.0)
            if (l < 0.35) continue // over 160°: a point along a bent wall, not a corner
            val way = Pt((a.x + b.x) / l, (a.y + b.y) / l)
            val half = abs(a.x * way.y - a.y * way.x).let { if (it == 0.0) 1.0 else it }
            val wall = floor.walls.minByOrNull { toLine(p, it.a, it.b) }?.let { (if (it.thickness > 0) it.thickness else 0.5) / 2 } ?: 0.25
            val at = clear(p, way, min((wall + CLEAR) / half, 4.0)) ?: continue
            corners += framed("corner-$i", room, at, way, "From the ${if (p.y < c.y) "north" else "south"}-${if (p.x < c.x) "west" else "east"} corner") to distance(c, p)
        }
        for ((v) in corners.sortedByDescending { it.second }) if (views.none { it.label == v.label }) views += v
        return views.take(6)
    }

    /** Aimed at the middle of the walls it can see, and wide enough for all of them if a lens can be. */
    private fun framed(id: String, room: Floor.Space, at: Pt, way: Pt, label: String): RoomView {
        val base = atan2(way.y, way.x)
        val limit = 85 * PI / 180
        var low = Double.POSITIVE_INFINITY
        var high = Double.NEGATIVE_INFINITY
        for (i in room.points.indices) {
            val a = room.points[i]
            val b = room.points[(i + 1) % room.points.size]
            val steps = max(1, ceil(distance(a, b) / 0.5).toInt())
            for (k in 0..steps) {
                val x = a.x + (b.x - a.x) * k / steps
                val y = a.y + (b.y - a.y) * k / steps
                if (distance(x, y, at.x, at.y) < 4) continue
                val off = (atan2(y - at.y, x - at.x) - base).let { atan2(sin(it), cos(it)) }
                if (abs(off) > limit) continue
                low = min(low, off)
                high = max(high, off)
            }
        }
        if (low.isInfinite()) return RoomView(id, at, Pt(at.x + way.x * 10, at.y + way.y * 10), 100.0, label)
        val aim = base + (low + high) / 2
        return RoomView(id, at, Pt(at.x + cos(aim) * 10, at.y + sin(aim) * 10), jsRound(((high - low) * 180 / PI + 6).coerceIn(75.0, 100.0)), label)
    }

    fun centroid(points: List<Pt>): Pt {
        var a = 0.0
        var cx = 0.0
        var cy = 0.0
        var j = points.size - 1
        for (i in points.indices) {
            val f = points[j].x * points[i].y - points[i].x * points[j].y
            a += f
            cx += (points[j].x + points[i].x) * f
            cy += (points[j].y + points[i].y) * f
            j = i
        }
        return if (abs(a) < 1e-6) Pt(points.sumOf { it.x } / points.size, points.sumOf { it.y } / points.size) else Pt(cx / (3 * a), cy / (3 * a))
    }

    private fun inFurniture(floor: Floor, p: Pt) = floor.furniture.any { f ->
        if (f.type == "floor-mat" || isOutOfTheWay(f.type)) return@any false
        val at = rotated(p, Pt(f.x, f.y), -f.rotation)
        footprint(f.type, f.w, f.h).any { abs(at.x - f.x - it.middle.x) <= it.width / 2 + 0.3 && abs(at.y - f.y - it.middle.y) <= it.height / 2 + 0.3 }
    }

    /** Where a piece is in the picture, in words. */
    private fun place(it: RoomSight.Seen): String {
        val across = if (it.x < 0.2) "at the far left" else if (it.x < 0.4) "left of center" else if (it.x <= 0.6) "in the center" else if (it.x <= 0.8) "right of center" else "at the far right"
        val f = it.piece
        val angled = max(f.w, f.h) > min(f.w, f.h) * 1.2 && (f.rotation % 90 + 90) % 90 > 10 && (f.rotation % 90 + 90) % 90 < 80
        return listOfNotNull(across, if (it.back < 0.35) "in the foreground" else if (it.back > 0.7) "at the back" else null, if (angled) "set at an angle" else null, if (it.cut) "partly out of frame" else null).joinToString()
    }

    /** How each kind of door is put, for one and for more. One that swings goes without saying. */
    private val DOORS = mapOf(
        DoorKind.DOUBLE to ("with double doors" to "with double doors"), DoorKind.SLIDING to ("with a sliding door" to "with sliding doors"), DoorKind.POCKET to ("with a pocket door" to "with pocket doors"),
        DoorKind.BIFOLD to ("with a bifold door" to "with bifold doors"), DoorKind.OPEN to ("an opening with no door" to "openings with no door"),
    )

    /** " (2 high on the wall)": how many of [all] each is true of, without the number when it's all of them. */
    private fun said(all: Int, some: List<Pair<Int, String>>) = some.filter { it.first > 0 }.joinToString { (n, what) -> if (n == all) what else "$n $what" }.let { if (it.isEmpty()) "" else " ($it)" }

    private fun one(what: String) = "${if (what.first().lowercaseChar() in "aeiou") "an" else "a"} $what"

    /** What the image model is told about the room. Only what's in the picture: told of a piece that isn't, it finds somewhere to put it. */
    fun brief(floor: Floor, room: Floor.Space, view: RoomView): String {
        val f = facts(floor, room)
        val seen = RoomSight(floor, room, view).seen(f)
        fun round(v: Double) = jsRound(v).toLong()
        fun s(n: Int) = if (n == 1) "" else "s"
        val high = Measure.fixed(jsRound(floor.ceiling * 10) / 10, 1).removeSuffix(".0")
        val parts = mutableListOf("${if (room.name.isNotEmpty()) "${room.name}, " else ""}about ${round(f.area)} sq ft (${round(f.width)} ft by ${round(f.depth)} ft) with ${if (Regex("^(8|11|18)").containsMatchIn(high)) "an" else "a"} $high ft ceiling")
        // Only heights that make a difference to how the room looks.
        val heights = seen.windows.map { it.hole.heights(floor.ceiling) }
        val windows = said(heights.size, listOf(heights.count { it.sill <= 0.5 && it.sill + it.tall >= floor.ceiling - 1.5 } to "floor to ceiling", heights.count { it.sill >= 4.5 } to "high on the wall"))
        val doors = said(seen.doors.size, DOORS.map { (kind, said) -> seen.doors.count { it.hole.door == kind }.let { it to if (it == 1) said.first else said.second } })
        if (seen.windows.isNotEmpty()) parts += "${seen.windows.size} window${s(seen.windows.size)} in view$windows" else if (f.windows.isNotEmpty()) parts += "no windows in view"
        val beyond = seen.doors.mapNotNull { d -> d.beyond?.name?.takeIf { it.isNotEmpty() } }.distinct()
        if (seen.doors.isNotEmpty()) parts += "${seen.doors.size} doorway${s(seen.doors.size)} in view$doors" + if (beyond.isEmpty()) "" else " leading to the ${beyond.joinToString(", the ")}"
        var only = ""
        if (seen.pieces.isNotEmpty()) {
            // A few have their places given, and more than that, like dining chairs, are counted.
            val kinds = seen.pieces.sortedBy { it.x }.groupBy { furnitureName(it.piece) }
            parts += "the furniture in view: " + kinds.flatMap { (name, all) -> if (all.size > 3) listOf("${all.size} ${name}s") else all.map { "${one(name)} (${place(it)})" } }.joinToString("; ")
            only = " That is all the furniture in the picture: do not add, swap or leave out any. Small decor such as cushions, art and plants in pots is fine."
        } else if (f.furniture.isNotEmpty()) only = " None of the room’s furniture is in this picture, so add none."
        return "${parts.joinToString("; ")}.$only The photo is taken ${if (view.own) "from inside the room at eye level" + (if (view.tilt < -0.35) ", looking down" else if (view.tilt > 0.35) ", looking up" else "") else view.label.lowercase()}."
    }

    fun guessName(floor: Floor, room: Floor.Space): String {
        val has = floor.furniture.filter { inside(Pt(it.x, it.y), room.points) }.map { it.type }.toSet()
        fun any(vararg types: String) = types.any { it in has }
        return when {
            any("toilet", "bathtub", "shower", "sink-bath", "double-vanity", "freestanding-tub", "walk-in-shower", "bidet") -> "Bathroom"
            any("stove", "fridge", "sink-kitchen", "dishwasher", "kitchen-island", "wall-oven") -> "Kitchen"
            any("queen-bed", "king-bed", "twin-bed", "full-bed", "bunk-bed", "crib") -> "Bedroom"
            any("dining-table", "round-table", "dining-set") -> "Dining room"
            any("sofa", "armchair", "tv-stand", "coffee-table", "sectional", "loveseat", "recliner") -> "Living room"
            any("desk", "office-chair", "filing-cabinet", "corner-desk", "conference-table") -> "Office"
            any("washer", "dryer") -> "Laundry room"
            any("stairs") -> "Stair hall"
            else -> ""
        }
    }
}
