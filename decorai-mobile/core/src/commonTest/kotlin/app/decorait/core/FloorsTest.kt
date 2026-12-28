package app.decorait.core

import app.decorait.core.plan.*
import kotlinx.serialization.json.*
import kotlin.test.*

/** A plan of several floors, as the web editor keeps them. */
class FloorsTest {
    private fun room(w: Int, h: Int, more: String = "") = """"corners":[{"id":"a","x":0,"y":0},{"id":"b","x":$w,"y":0},{"id":"c","x":$w,"y":$h},{"id":"d","x":0,"y":$h}],
        "walls":[{"id":"w1","startId":"a","endId":"b","openings":[]},{"id":"w2","startId":"b","endId":"c","openings":[]},{"id":"w3","startId":"c","endId":"d","openings":[]},{"id":"w4","startId":"d","endId":"a","openings":[]}]$more"""
    /** Ground floor saved first, then upstairs, with a cellar underneath. */
    private val house = Json.parseToJsonElement("""{${room(600, 500, ""","ceiling":9,"roomFinishes":{"room-300-250":{"floor":"oak"}}""")},"unit":"m","wallThickness":25,"homeStyle":"coastal","materials":{"prices":{"oak":4}},
        "floors":[{"id":"f0","name":"Cellar","plan":{${room(300, 300)}}},{"id":"f1","name":"1st floor"},{"id":"f2","name":"2nd floor","plan":{${room(600, 400, ""","ceiling":8""")}}}]}""").jsonObject
    private fun JsonObject.floors() = getValue("floors").jsonArray.map { it.jsonObject }
    private fun JsonObject.walls() = getValue("walls").jsonArray.size
    private fun open(state: JsonObject = house) = PlanEditor().apply { setView(500.0, 500.0); assertTrue(open(state)) }

    @Test fun clearingOneFloorLeavesTheRest() {
        val e = open()
        e.replace()
        val saved = e.plan.save()
        assertEquals(0, saved.walls())
        assertEquals(listOf("f0", "f1", "f2"), saved["floors"]?.jsonArray?.map { it.jsonObject.getValue("id").jsonPrimitive.content })
        assertEquals(4, saved.floors()[2].getValue("plan").jsonObject.walls())
    }

    // ── As the web has it ───────────────────────────────────────────────────

    private val web = Json.parseToJsonElement(CURVE_VECTORS).jsonObject.getValue("floors").jsonObject
    private fun rows(of: String) = web.getValue(of).jsonArray.map { it.jsonObject }
    private fun JsonObject.plan() = Plan().also { assertTrue(it.restore(this)) }
    private fun JsonElement.words() = jsonArray.map { it.jsonPrimitive.content }
    /** What a number is, and not how it's written; nothing, null and an empty list are the same. A corner's walls are said by the walls. */
    private fun plain(e: JsonElement): Any? = when (e) {
        is JsonNull -> null
        is JsonObject -> (e - "wallIds").mapValues { plain(it.value) }.filterValues { it != null && it != emptyList<Any>() && it != emptyMap<String, Any>() }
        is JsonArray -> e.map(::plain)
        is JsonPrimitive -> if (e.isString) e.content else e.doubleOrNull ?: e.content
    }

    @Test fun everyFloorIsSavedBackAsTheWebHasIt() = rows("saved").forEach { state ->
        for (floor in listOf(null, "f0", "f1", "f2")) {
            val plan = Plan().also { assertTrue(it.restore(state, floor)) }
            assertEquals(plain(state), plain(plan.save()), "$floor")
            // Looking at the others and coming back changes nothing.
            listOf("f2", "f0", "f1").forEach { plan.show(it); assertEquals(it, plan.shown) }
            assertEquals(plain(state), plain(plan.save()), "$floor")
        }
    }

    @Test fun theOutsideOfABuildingIsAlike() = rows("outer").forEachIndexed { i, row ->
        assertEquals(row.getValue("out").words(), row.getValue("state").jsonObject.plan().outerWalls().map { it.id }, "$i")
    }

    @Test fun stairsMatchThoseBelowAlike() {
        fun items(e: JsonElement) = JsonObject(Plan.EMPTY + ("furniture" to e)).plan().furniture
        val rows = rows("stairs")
        assertTrue(rows.count { it["out"] is JsonArray } in 40..160)
        rows.forEachIndexed { i, row ->
            val drawn = items(JsonArray(listOf(row.getValue("drawn")))).single()
            val found = drawn.matchStairs(items(row.getValue("below")), items(row.getValue("here")))
            val want = row["out"] as? JsonArray
            assertEquals(want != null, found, "$i")
            if (want != null) want.map { it.jsonPrimitive.double }.zip(listOf(drawn.x, drawn.y, drawn.width, drawn.height, drawn.rotation)) { w, g -> assertEquals(w, g, 1e-9, "$i") }
        }
    }

    @Test fun newFloorsAreCalledAlike() = rows("names").forEach { row ->
        val levels = row.getValue("list").words().mapIndexed { i, name -> Level("$i", name) }
        assertEquals(row.getValue("out").words(), listOf(nextName(levels, true), nextName(levels, false)))
    }

    // ── In the editor ───────────────────────────────────────────────────────

    private val PlanEditor.names get() = plan.levels.map { it.name }
    private fun PlanEditor.at(x: Double, y: Double) = Pt(x * zoom + panX, y * zoom + panY)
    private fun PlanEditor.drag(x1: Double, y1: Double, x2: Double, y2: Double) {
        val a = at(x1, y1); val b = at(x2, y2)
        press(a.x, a.y); moveTo((a.x + b.x) / 2, (a.y + b.y) / 2); moveTo(b.x, b.y); lift(b.x, b.y)
    }

    @Test fun lookingAtAnotherFloorChangesNothing() {
        val e = open()
        assertEquals("f1", e.plan.shown)
        e.showFloor("f0")
        assertEquals(listOf(0.0, 300.0, 300.0, 0.0), e.plan.corners.map { it.x })
        assertFalse(e.unsaved); assertFalse(e.canUndo)
        assertEquals(plain(open().plan.save()), plain(e.plan.save()))
    }

    @Test fun aFloorIsAddedOnTopOrUnderneath() {
        val e = open(JsonObject(house - "floors"))
        e.plan.walls.first().thickness = 30.0
        assertFalse(e.plan.several); assertNull(e.under)
        e.addFloor(above = true, outside = true)
        assertEquals(listOf("1st floor", "2nd floor"), e.names)
        assertEquals("2nd floor", e.plan.level.name)
        assertEquals(4 to 30.0, e.plan.walls.size to e.plan.walls.first().thickness)
        assertEquals(1, e.plan.rooms().size)
        assertEquals("9", e.plan.save().floors()[1].getValue("plan").jsonObject.getValue("ceiling").jsonPrimitive.content)
        e.addFloor(above = false, outside = false)
        assertEquals(listOf("Basement", "1st floor", "2nd floor"), e.names)
        assertTrue(e.plan.empty); assertFalse(e.plan.blank)
        // The ground floor is still the one saved where an older app looks.
        assertEquals(4, e.plan.save().walls())
        e.undo(); assertEquals(listOf("1st floor", "2nd floor"), e.names)
        e.undo(); assertEquals(listOf("1st floor"), e.names); assertFalse("floors" in e.plan.save())
        e.redo(); e.redo(); assertEquals(3, e.names.size)
    }

    @Test fun floorsAreRenamedAndDeleted() {
        val e = open()
        e.nameFloor("  Ground "); assertEquals("Ground", e.plan.level.name)
        e.nameFloor(" "); assertEquals("Ground", e.plan.level.name)
        // The one saved first goes: another takes its place, and nothing else is lost.
        e.deleteFloor()
        assertEquals("f0" to listOf("Cellar", "2nd floor"), e.plan.shown to e.names)
        val saved = e.plan.save()
        assertFalse("plan" in saved.floors()[0]); assertEquals(4, saved.floors()[1].getValue("plan").jsonObject.walls())
        e.undo(); assertEquals("f1" to listOf("Cellar", "Ground", "2nd floor"), e.plan.shown to e.names)
        e.redo(); e.deleteFloor()
        assertEquals(listOf("1st floor"), e.names)
        e.deleteFloor(); assertEquals(1, e.names.size)
    }

    @Test fun undoShowsTheFloorItChanged() {
        val e = open()
        e.showFloor("f2")
        e.pick("w1"); e.delete(); assertEquals(3, e.plan.walls.size)
        e.showFloor("f0")
        e.undo(); assertEquals("f2" to 4, e.plan.shown to e.plan.walls.size)
        e.showFloor("f0")
        e.redo(); assertEquals("f2" to 3, e.plan.shown to e.plan.walls.size)
    }

    @Test fun clearingAndImportingKeepTheSavedPlanWithSeveralFloors() {
        val e = PlanEditor().apply { setView(500.0, 500.0); open(house, PlanEditor.Kept("p1", "House")) }
        e.replace(); assertEquals("p1", e.kept.id)
        assertEquals("9", e.plan.save().getValue("ceiling").jsonPrimitive.content)
        e.replace(Json.parseToJsonElement("{${room(200, 200)}}").jsonObject)
        assertEquals(listOf("coastal", "m"), listOf("homeStyle", "unit").map { e.plan.save().getValue(it).jsonPrimitive.content })
        assertEquals(3, e.names.size)
        val one = PlanEditor().apply { setView(500.0, 500.0); open(JsonObject(house - "floors"), PlanEditor.Kept("p1", "House")) }
        one.replace(); assertNull(one.kept.id)
    }

    @Test fun theFloorBelowIsLinedUpWith() {
        val e = open(); e.replace()
        // Only the cellar's corner, at 300, 300, is anywhere near.
        assertEquals(listOf(300.0 to 300.0), listOf(e.snap.magnet(Pt(304.0, 297.0), null)!!).map { it.x to it.y })
        e.snap.held = null; e.showsUnder = false
        assertNull(e.snap.magnet(Pt(304.0, 297.0), null)); assertNull(e.under)
        e.showsUnder = true
        assertEquals(300.0, e.under!!.corners.maxOf { it.x })
        // Under the lowest there's nothing, so it's the one above.
        val low = open(); low.showFloor("f0"); assertEquals(600.0, low.under!!.corners.maxOf { it.x })
    }

    @Test fun stairsDrawnOverStairsComeUpInTheSamePlace() {
        val e = open()
        e.use(PlanTool.STAIRS); e.drag(100.0, 100.0, 250.0, 400.0)
        assertEquals("up", e.plan.furniture.single().direction)
        val at = e.plan.furniture.single().let { listOf(it.x, it.y, it.width, it.height) }
        e.showFloor("f2")
        e.use(PlanTool.STAIRS); e.drag(112.0, 112.0, 262.0, 388.0)
        val top = e.plan.furniture.single()
        assertEquals("down" to 180.0, top.direction to top.rotation)
        assertEquals(at, listOf(top.x, top.y, top.width, top.height))
        assertEquals("These go down to 1st floor, matching the stairs there.", e.toSay())
        e.undo(); assertEquals(0, e.plan.furniture.size)
    }

    @Test fun brokenFloorsAreLeftOut() {
        val odd = Json.parseToJsonElement("""{${room(600, 500)},"floors":[{"id":"x","plan":{}},{"id":"y","name":"","plan":{${room(100, 100)}}},"what",{"name":"No id"}]}""").jsonObject
        assertEquals(listOf("1st floor", "Floor"), open(odd).names)
        assertFalse(Plan().restore(JsonObject(emptyMap())))
    }
}
