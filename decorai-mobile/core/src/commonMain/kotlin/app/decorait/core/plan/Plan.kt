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

/** A door, window or garage door. */
internal interface Hole {
    val type: String
    /** What else is saved about it: a door's kind, and heights. */
    var rest: Map<String, JsonElement>
}

internal class Opening(val id: String, override val type: String, /** Its middle, from 0 to 1 along the wall. */ var position: Double, var width: Double, var swingRight: Boolean = false, var swingInvert: Boolean = false, override var rest: Map<String, JsonElement> = emptyMap()) : Hole

internal class Wall(val id: String, var start: Corner, var end: Corner, var openings: List<Opening> = emptyList(), /** Bends the wall. */ var control: Pt? = null, var thickness: Double? = null, val rest: Map<String, JsonElement> = emptyMap())

/** Furniture, or stairs. */
internal class Item(val id: String, val typeId: String, val name: String, var x: Double, var y: Double, var width: Double, var height: Double, var rotation: Double = 0.0, var direction: String? = null, val rest: Map<String, JsonElement> = emptyMap()) {
    val middle get() = Pt(x + width / 2, y + height / 2)
}

internal class Label(val id: String, var x: Double, var y: Double, var text: String, val rest: Map<String, JsonElement> = emptyMap())

/** A door or window on no wall. */
internal class FreeOpening(val id: String, override val type: String, var start: Pt, var end: Pt, var swingRight: Boolean = false, var swingInvert: Boolean = false, override var rest: Map<String, JsonElement> = emptyMap()) : Hole

/** A picture to trace over. */
internal class RefImage(val id: String, val dataUrl: String, var x: Double, var y: Double, var width: Double, var height: Double, var opacity: Double, /** What's drawn on it, to snap to, once found. */ var snaps: Snaps? = null, val rest: Map<String, JsonElement> = emptyMap())

/**
 * One plan: the floor on screen, with its other [levels]. Kept just as the web app keeps it (saveState and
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
    /** By room, like the names: see [Finish]. */
    var roomFinishes: Map<String, JsonElement> = emptyMap()
    /** How thick a wall without a thickness of its own is. */
    var wallThickness = USUAL_WALL
    var unit = PlanUnit.FEET
    /** The rooms as last shown, so names and finishes can follow them when walls move. */
    var lastRooms: List<Room> = emptyList()
    private var rest: Map<String, JsonElement> = emptyMap()
    /** What's the whole plan's rather than a floor's, and this app doesn't know. */
    private var settings: Map<String, JsonElement> = emptyMap()

    /** Every floor, lowest first. */
    var levels = listOf(ONLY); private set
    /** The one on screen. */
    var shown = ONLY.id; private set
    /** Saved where a plan with one floor has it, so an app that shows one floor shows this one. */
    /** The floor on the ground. */
    var main = ONLY.id; private set
    val several get() = levels.size > 1
    val level get() = levels.first { it.id == shown }
    /** How high this floor's ceiling is, in feet. */
    val ceiling get() = ceilingOf(JsonObject(rest).num(CEILING))
    /** It's set, rather than the usual. */
    val hasCeiling get() = (JsonObject(rest).num(CEILING) ?: 0.0) > 0

    /** In feet; null is the usual. */
    fun raiseCeiling(feet: Double?) { rest = rest - CEILING + listOfNotNull(feet?.let { CEILING to num(it * SCALE) }) }

    val below get() = levels.getOrNull(levels.indexOf(level) - 1)

    /** Nothing on any floor. */
    val blank get() = empty && !several
    /** Nothing on this floor. */
    val empty get() = corners.isEmpty() && walls.isEmpty() && furniture.isEmpty() && labels.isEmpty() && free.isEmpty() && pictures.isEmpty() && (rest["importedElementsHTML"] as? JsonArray).isNullOrEmpty()

    /** The whole plan. With one floor it's that floor and the settings, as it was before there were more. */
    fun save(): JsonObject {
        if (!several) return saveShown()
        fun of(level: Level) = level.state ?: saveFloor()
        return JsonObject(of(levels.first { it.id == main }) + common() + ("floors" to JsonArray(levels.map { l ->
            JsonObject(mapOf("id" to JsonPrimitive(l.id), "name" to JsonPrimitive(l.name)) + if (l.id == main) emptyMap() else mapOf("plan" to of(l)))
        })))
    }

    /** The floor on screen as a plan of its own. */
    fun saveShown() = JsonObject(saveFloor() + common())

    private fun common() = settings + mapOf("unit" to JsonPrimitive(unit.code), "wallThickness" to num(wallThickness))

    private fun saveFloor() = JsonObject(rest + mapOf(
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
    ) + if (roomFinishes.isEmpty()) emptyMap() else mapOf("roomFinishes" to JsonObject(roomFinishes)))

    /** Plans from before they kept their unit and wall thickness leave those as they are. @return false, and nothing changed, when it isn't a plan. */
    fun restore(state: JsonObject, /** The floor to show, if it has it, or else its main one. */ show: String? = null): Boolean {
        if (!isPlan(state)) return false
        fun JsonObject.isMain() = this["plan"].let { it == null || it is JsonNull }
        val saved = state.list("floors").filter { !it.str("id").isNullOrEmpty() }
        val mine = saved.find { it.isMain() }
        val own = JsonObject(state - SETTINGS)
        val all = saved.filter { it === mine || isPlan(it["plan"]) }.map { Level(it.str("id")!!, it.str("name")?.ifEmpty { null } ?: "Floor", if (it === mine) own else it["plan"] as JsonObject) }
        levels = (if (mine == null) listOf(Level(ONLY.id, ONLY.name, own)) else emptyList()) + all
        if (!several) levels = levels.map { Level(it.id, ONLY.name, it.state) }
        main = mine?.str("id") ?: ONLY.id
        state.str("unit")?.let { code -> unit = PlanUnit.entries.find { it.code == code } ?: PlanUnit.FEET }
        state.num("wallThickness")?.takeIf { it > 0 }?.let { wallThickness = it }
        settings = state.filterKeys { it in SETTINGS && it != "floors" }
        put(levels.find { it.id == show } ?: levels.first { it.id == main })
        return true
    }

    /** On screen, out of the ones waiting. */
    private fun put(level: Level) {
        shown = level.id
        levels = levels.map { if (it.id == level.id) Level(it.id, it.name) else it }
        load(level.state!!)
    }

    // ── Floors ──────────────────────────────────────────────────────────────

    fun show(id: String) {
        val next = levels.find { it.id == id } ?: return
        if (id == shown) return
        val was = saveFloor()
        levels = levels.map { if (it.id == shown) Level(it.id, it.name, was) else it }
        put(next)
    }

    /** What's on this floor instead. The others stay, and so do the plan's settings. */
    fun replaceShown(state: JsonObject) = load(JsonObject(state - SETTINGS))

    /** This floor with nothing on it: its ceiling stays. */
    fun clearShown() = load(JsonObject(rest.filterKeys { it == CEILING } + EMPTY))

    /** A floor on top of the rest, or under them, and on screen: with the [outside] walls of the one it's next to, or with none. */
    fun addLevel(above: Boolean, outside: Boolean) {
        show((if (above) levels.last() else levels.first()).id)
        val walls = if (outside) outerWalls() else emptyList()
        val made = walls.flatMap { listOf(it.start, it.end) }.distinct().associateWith { newId("corner") }
        val state = JsonObject(rest.filterKeys { it == CEILING } + mapOf(
            "corners" to JsonArray(made.map { (c, id) -> JsonObject(mapOf("id" to JsonPrimitive(id), "x" to num(c.x), "y" to num(c.y))) }),
            "walls" to JsonArray(walls.map { w ->
                JsonObject(mapOf("id" to JsonPrimitive(newId("wall")), "startId" to JsonPrimitive(made.getValue(w.start)), "endId" to JsonPrimitive(made.getValue(w.end)), "openings" to JsonArray(emptyList()), "control" to (w.control?.let(::at) ?: JsonNull)) + listOfNotNull(w.thickness?.let { "thickness" to num(it) }))
            }),
        ))
        val level = Level(newId("floor"), nextName(levels, above), state)
        levels = if (above) levels + level else listOf(level) + levels
        show(level.id)
    }

    fun nameLevel(name: String) { levels = levels.map { if (it.id == shown) Level(it.id, name, it.state) else it } }

    /** Takes away the floor on screen, and shows the one below it, or else above. */
    fun dropLevel() {
        if (!several) return
        val gone = shown
        show((below ?: levels[1]).id)
        levels = levels.filter { it.id != gone }
        if (gone == main) main = levels.first().id
        if (!several) nameLevel(ONLY.name)
    }

    private fun load(state: JsonObject) {
        val cornersIn = state["corners"] as? JsonArray ?: return
        val wallsIn = state["walls"] as? JsonArray ?: return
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
        roomFinishes = (state["roomFinishes"] as? JsonObject).orEmpty()
        lastRooms = emptyList()
        rest = state.filterKeys { it !in KNOWN }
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
        private val KNOWN = setOf("corners", "walls", "furniture", "labels", "freeformOpenings", "referenceImages", "roomNames", "roomFinishes")
        private val SETTINGS = setOf("unit", "wallThickness", "homeStyle", "materials", "floors")
        private const val CEILING = "ceiling"
        private val ONLY = Level("floor-1", "1st floor")
        val EMPTY = JsonObject(mapOf("corners" to JsonArray(emptyList()), "walls" to JsonArray(emptyList())))
        private fun isPlan(state: JsonElement?) = state is JsonObject && state["corners"] is JsonArray && state["walls"] is JsonArray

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
