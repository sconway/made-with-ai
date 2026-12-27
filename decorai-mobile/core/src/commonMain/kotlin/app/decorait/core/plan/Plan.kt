package app.decorait.core.plan

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlin.math.abs
import kotlin.math.floor
import kotlin.random.Random

/** A plan's units to a foot, whatever it's shown in. */
internal const val SCALE = 50.0

/** 4.5 inches: a usual inside wall, of 2×4 studs and drywall. */
internal const val USUAL_WALL = 4.5 * SCALE / 12

internal interface At { val x: Double; val y: Double }
internal data class Pt(override val x: Double, override val y: Double) : At

internal class Corner(val id: String, override var x: Double, override var y: Double) : At {
    var walls: List<Wall> = emptyList()
}

internal class Opening(val id: String, val type: String, /** Its middle, from 0 to 1 along the wall. */ var position: Double, var width: Double, var swingRight: Boolean = false, var swingInvert: Boolean = false, val rest: Map<String, JsonElement> = emptyMap())

internal class Wall(val id: String, var start: Corner, var end: Corner, var openings: List<Opening> = emptyList(), /** Bends the wall. */ var control: Pt? = null, var thickness: Double? = null, val rest: Map<String, JsonElement> = emptyMap())

/** Furniture, or stairs. */
internal class Item(val id: String, val typeId: String, val name: String, var x: Double, var y: Double, var width: Double, var height: Double, var rotation: Double = 0.0, var direction: String? = null, val rest: Map<String, JsonElement> = emptyMap()) {
    val middle get() = Pt(x + width / 2, y + height / 2)
}

internal class Label(val id: String, var x: Double, var y: Double, var text: String, val rest: Map<String, JsonElement> = emptyMap())

/** A door or window on no wall. */
internal class FreeOpening(val id: String, val type: String, var start: Pt, var end: Pt, var swingRight: Boolean = false, var swingInvert: Boolean = false, val rest: Map<String, JsonElement> = emptyMap())

/** A picture to trace over. */
internal class RefImage(val id: String, val dataUrl: String, var x: Double, var y: Double, var width: Double, var height: Double, var opacity: Double, /** What's drawn on it, to snap to, once found. */ var snaps: Snaps? = null, val rest: Map<String, JsonElement> = emptyMap())

/**
 * One floor plan, kept just as the web app keeps it (saveState and
 * restoreState in src/floorPlanEditor.js), so a plan opens in either.
 * What this app doesn't know is kept and written back.
 */
internal class Plan {
    var corners: List<Corner> = emptyList()
    var walls: List<Wall> = emptyList()
    var furniture: List<Item> = emptyList()
    var labels: List<Label> = emptyList()
    var free: List<FreeOpening> = emptyList()
    var pictures: List<RefImage> = emptyList()
    var roomNames: Map<String, String> = emptyMap()
    /** How thick a wall without a thickness of its own is. */
    var wallThickness = USUAL_WALL
    var unit = PlanUnit.FEET
    /** The rooms as last shown, so names can follow them when walls move. */
    var lastRooms: List<Room> = emptyList()
    private var rest: Map<String, JsonElement> = emptyMap()

    val empty get() = corners.isEmpty() && walls.isEmpty() && furniture.isEmpty() && labels.isEmpty() && free.isEmpty() && pictures.isEmpty() && (rest["importedElementsHTML"] as? JsonArray).isNullOrEmpty()

    fun save() = JsonObject(rest + mapOf(
        "corners" to JsonArray(corners.map { c -> JsonObject(mapOf("id" to JsonPrimitive(c.id), "x" to num(c.x), "y" to num(c.y), "wallIds" to JsonArray(c.walls.map { JsonPrimitive(it.id) }))) }),
        "walls" to JsonArray(walls.map { w ->
            JsonObject(w.rest + buildMap {
                put("id", JsonPrimitive(w.id)); put("startId", JsonPrimitive(w.start.id)); put("endId", JsonPrimitive(w.end.id))
                put("openings", JsonArray(w.openings.map { o -> JsonObject(o.rest + mapOf("id" to JsonPrimitive(o.id), "type" to JsonPrimitive(o.type), "position" to num(o.position), "width" to num(o.width)) + swings(o.swingRight, o.swingInvert)) }))
                put("control", w.control?.let(::at) ?: JsonNull)
                w.thickness?.let { put("thickness", num(it)) }
            })
        }),
        "furniture" to JsonArray(furniture.map { f ->
            JsonObject(f.rest + mapOf("id" to JsonPrimitive(f.id), "typeId" to JsonPrimitive(f.typeId), "name" to JsonPrimitive(f.name), "x" to num(f.x), "y" to num(f.y), "width" to num(f.width), "height" to num(f.height), "rotation" to num(f.rotation)) + listOfNotNull(f.direction?.let { "direction" to JsonPrimitive(it) }))
        }),
        "labels" to JsonArray(labels.map { l -> JsonObject(l.rest + mapOf("id" to JsonPrimitive(l.id), "x" to num(l.x), "y" to num(l.y), "text" to JsonPrimitive(l.text))) }),
        "freeformOpenings" to JsonArray(free.map { o -> JsonObject(o.rest + mapOf("id" to JsonPrimitive(o.id), "type" to JsonPrimitive(o.type), "start" to at(o.start), "end" to at(o.end)) + swings(o.swingRight, o.swingInvert)) }),
        "referenceImages" to JsonArray(pictures.map { r ->
            JsonObject(r.rest + mapOf("id" to JsonPrimitive(r.id), "dataUrl" to JsonPrimitive(r.dataUrl), "x" to num(r.x), "y" to num(r.y), "width" to num(r.width), "height" to num(r.height), "opacity" to num(r.opacity)) + listOfNotNull(r.snaps?.let { "snapData" to it.write() }))
        }),
        "roomNames" to JsonObject(roomNames.mapValues { JsonPrimitive(it.value) }),
        "unit" to JsonPrimitive(unit.code), "wallThickness" to num(wallThickness),
    ))

    /** Plans from before they kept their unit and wall thickness leave those as they are. @return false, and nothing changed, when it isn't a plan. */
    fun restore(state: JsonObject): Boolean {
        val cornersIn = state["corners"] as? JsonArray ?: return false
        val wallsIn = state["walls"] as? JsonArray ?: return false
        corners = cornersIn.things().mapNotNull { c -> Corner(c.str("id") ?: return@mapNotNull null, c.num("x") ?: return@mapNotNull null, c.num("y") ?: return@mapNotNull null) }
        val byId = corners.associateBy { it.id }
        walls = wallsIn.things().mapNotNull { w ->
            val wall = Wall(
                w.str("id") ?: newId("wall"), byId[w.str("startId")] ?: return@mapNotNull null, byId[w.str("endId")] ?: return@mapNotNull null,
                w.list("openings").mapNotNull { o -> Opening(o.str("id") ?: newId("opening"), o.str("type") ?: return@mapNotNull null, o.num("position") ?: return@mapNotNull null, o.num("width") ?: return@mapNotNull null, o.yes("swingRight"), o.yes("swingInvert"), o) },
                w.point("control"), w.num("thickness")?.takeIf { it > 0 }, w - "thickness",
            )
            wall.start.walls += wall
            wall.end.walls += wall
            wall
        }
        furniture = state.list("furniture").mapNotNull { f -> Item(f.str("id") ?: newId("furniture"), f.str("typeId") ?: "", f.str("name") ?: "", f.num("x") ?: return@mapNotNull null, f.num("y") ?: return@mapNotNull null, f.num("width") ?: return@mapNotNull null, f.num("height") ?: return@mapNotNull null, f.num("rotation") ?: 0.0, f.str("direction"), f) }
        labels = state.list("labels").mapNotNull { l -> Label(l.str("id") ?: newId("label"), l.num("x") ?: return@mapNotNull null, l.num("y") ?: return@mapNotNull null, l.str("text") ?: "", l) }
        free = state.list("freeformOpenings").mapNotNull { o -> FreeOpening(o.str("id") ?: newId("opening"), o.str("type") ?: return@mapNotNull null, o.point("start") ?: return@mapNotNull null, o.point("end") ?: return@mapNotNull null, o.yes("swingRight"), o.yes("swingInvert"), o) }
        pictures = state.list("referenceImages").mapNotNull { r ->
            RefImage(r.str("id") ?: newId("ref-image"), r.str("dataUrl") ?: "", r.num("x") ?: 0.0, r.num("y") ?: 0.0, r.num("width") ?: return@mapNotNull null, r.num("height") ?: return@mapNotNull null, r.num("opacity") ?: 0.5, Snaps.read(r["snapData"]), r)
        }
        roomNames = (state["roomNames"] as? JsonObject).orEmpty().mapNotNull { (k, v) -> (v as? JsonPrimitive)?.contentOrNull?.let { k to it } }.toMap()
        state.str("unit")?.let { code -> unit = PlanUnit.entries.find { it.code == code } ?: PlanUnit.FEET }
        state.num("wallThickness")?.takeIf { it > 0 }?.let { wallThickness = it }
        lastRooms = emptyList()
        rest = state.filterKeys { it !in KNOWN }
        return true
    }

    // ── Making and joining walls ────────────────────────────────────────────

    fun addCorner(at: At) = Corner(newId("corner"), at.x, at.y).also { corners += it }

    fun addWall(from: Corner, to: Corner, control: Pt? = null) = Wall(newId("wall"), from, to, control = control).also { walls += it; from.walls += it; to.walls += it }

    /** Cuts a straight [wall] in two at one of the plan's corners; doors and windows stay where they are. null, and nothing changed, if one is in the way. */
    fun split(wall: Wall, corner: Corner): Wall? {
        val length = distance(wall.start, wall.end)
        val at = distance(corner, wall.start)
        if (wall.openings.any { abs(it.position * length - at) < it.width / 2 - TOUCH }) return null
        val end = wall.end
        val second = Wall(newId("wall"), corner, end, thickness = wall.thickness, rest = wall.rest)
        val (moving, staying) = wall.openings.partition { it.position * length > at }
        for (o in moving) o.position = (o.position * length - at) / (length - at)
        for (o in staying) o.position = o.position * length / at
        wall.openings = staying
        second.openings = moving
        wall.end = corner
        end.walls = end.walls - wall + second
        corner.walls = corner.walls + wall + second
        walls += second
        return second
    }

    /**
     * Joins walls just drawn to the rest (joinWalls in src/planGeometry.js): a
     * wall that touches or crosses another splits there, and one drawn on top
     * of another becomes one wall. So rooms side by side share a wall.
     */
    fun join(added: List<Wall>) {
        for (c in added.flatMap { listOf(it.start, it.end) }.distinct()) corners.find { it !== c && distance(it, c) <= TOUCH }?.let { move(c, it) }
        val todo = ArrayDeque(added)
        while (todo.isNotEmpty()) {
            val wall = todo.removeLast()
            if (wall.control != null || wall !in walls) continue
            fun on(c: Corner, w: Wall) = c !== w.start && c !== w.end && along(c, w.start, w.end) != null
            for (other in walls) {
                if (other === wall || other.control != null) continue
                // Each time one is cut, both halves are looked at again.
                for (c in listOf(wall.start, wall.end)) if (on(c, other) && split(other, c) != null) todo += wall
                val rest = listOf(other.start, other.end).find { on(it, wall) }?.let { split(wall, it) }
                if (rest != null) { todo += wall; todo += rest; break }
                val (t) = crossing(wall.start, wall.end, other.start, other.end) ?: continue
                val at = Pt(wall.start.x + t * (wall.end.x - wall.start.x), wall.start.y + t * (wall.end.y - wall.start.y))
                if (listOf(wall.start, wall.end, other.start, other.end).any { distance(it, at) <= TOUCH }) continue
                val corner = Corner(newId("corner"), at.x, at.y)
                val otherRest = split(other, corner)
                val wallRest = split(wall, corner)
                if (wallRest != null || otherRest != null) corners += corner
                if (wallRest != null) { todo += wall; todo += wallRest; break }
            }
        }
        mergeDuplicates()
    }

    /** One wall between two corners: the first drawn stays, and takes the other's doors and windows. */
    private fun mergeDuplicates() {
        val kept = LinkedHashMap<Any, Wall>()
        for (w in walls) {
            val first = kept.getOrPut(if (w.control != null) w else setOf(w.start, w.end)) { w }
            if (first === w) continue
            if (first.start !== w.start) for (o in w.openings) o.position = 1 - o.position
            first.openings += w.openings
        }
        walls = kept.values.filter { it.start !== it.end }
        val left = walls.toSet()
        for (c in corners) c.walls = c.walls.filter { it in left }
    }

    /** [from]'s walls go to [to], and it's gone. */
    private fun move(from: Corner, to: Corner) {
        for (w in from.walls) {
            if (w.start === from) w.start = to
            if (w.end === from) w.end = to
            if (w !in to.walls) to.walls += w
        }
        corners -= from
    }

    fun merge(moving: Corner, target: Corner) { move(moving, target); mergeDuplicates() }

    /** A corner dropped on another joins it; on a wall, joins that. */
    fun settle(corner: Corner) {
        corners.find { it !== corner && distance(it, corner) < TOUCH }?.let { return merge(corner, it) }
        val wall = walls.find { w -> w.start !== corner && w.end !== corner && w.control == null && onWall(w, corner)?.let { distance(it, corner) < TOUCH } == true } ?: return
        split(wall, corner)
        mergeDuplicates()
    }

    /** Rounds the corner [shared] by two walls, from [a] on one to [b] on the other. */
    fun round(wallA: Wall, a: Pt, wallB: Wall, b: Pt, shared: Corner) {
        val farA = if (wallA.start === shared) wallA.end else wallA.start
        val farB = if (wallB.start === shared) wallB.end else wallB.start
        val old = setOf(wallA, wallB)
        walls -= old
        for (c in listOf(shared, farA, farB)) c.walls -= old
        val from = addCorner(a)
        val to = addCorner(b)
        addWall(farA, from)
        addWall(farB, to)
        addWall(from, to, Pt(shared.x, shared.y))
        if (shared.walls.isEmpty()) corners -= shared
    }

    fun shared(a: Wall, b: Wall) = if (a.start === b.start || a.start === b.end) a.start else if (a.end === b.start || a.end === b.end) a.end else null

    /** Walls around a box, joined to those already there. */
    fun addRoom(from: At, to: At): Boolean {
        val (x1, x2) = listOf(from.x, to.x).sorted()
        val (y1, y2) = listOf(from.y, to.y).sorted()
        if (x2 - x1 < SMALLEST || y2 - y1 < SMALLEST) return false
        val (tl, tr, br, bl) = listOf(Pt(x1, y1), Pt(x2, y1), Pt(x2, y2), Pt(x1, y2)).map(::addCorner)
        join(listOf(addWall(tl, tr), addWall(tr, br), addWall(br, bl), addWall(bl, tl)))
        return true
    }

    fun addStairs(from: At, to: At): Item? {
        val x = minOf(from.x, to.x)
        val y = minOf(from.y, to.y)
        val w = maxOf(from.x, to.x) - x
        val h = maxOf(from.y, to.y) - y
        if (w < SMALLEST || h < SMALLEST) return null
        return Item(newId("furniture"), STAIRS, "Stairs", x, y, w, h, direction = "up").also { furniture += it }
    }

    companion object {
        const val STAIRS = "stairs"
        private const val SMALLEST = 20
        private val KNOWN = setOf("corners", "walls", "furniture", "labels", "freeformOpenings", "referenceImages", "roomNames", "unit", "wallThickness")

        fun newId(kind: String) = "$kind-${Random.nextLong().toULong().toString(36)}"

        fun point(from: JsonElement?): Pt? { val p = from as? JsonObject ?: return null; return Pt(p.num("x") ?: return null, p.num("y") ?: return null) }
        private fun swings(right: Boolean, invert: Boolean) = mapOf("swingRight" to JsonPrimitive(right), "swingInvert" to JsonPrimitive(invert))
        fun at(p: Pt) = JsonObject(mapOf("x" to num(p.x), "y" to num(p.y)))
        /** Whole numbers are written as the web writes them. */
        fun num(v: Double): JsonElement = if (!v.isFinite()) JsonNull else if (v == floor(v) && v in -1e15..1e15) JsonPrimitive(v.toLong()) else JsonPrimitive(v)

        private fun JsonArray.things() = mapNotNull { it as? JsonObject }
        fun JsonObject.list(key: String) = (this[key] as? JsonArray)?.things().orEmpty()
        private fun JsonObject.str(key: String) = (this[key] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.contentOrNull
        fun JsonObject.num(key: String) = (this[key] as? JsonPrimitive)?.doubleOrNull?.takeIf { it.isFinite() }
        fun JsonObject.yes(key: String) = (this[key] as? JsonPrimitive)?.booleanOrNull == true
        private fun JsonObject.point(key: String) = point(this[key])
    }
}
