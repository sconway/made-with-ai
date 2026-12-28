package app.decorait.core

import app.decorait.core.plan.*
import kotlinx.serialization.json.*
import kotlin.random.Random
import kotlin.test.*

/** Doors and windows stop at the ones beside them. */
class PlacingTest {
    /** A room 1000 wide and 600 deep, with these on its top wall: from the left, each its middle and how wide it is. */
    private fun editor(vararg on: Pair<Double, Double>, bow: Double? = null) = PlanEditor().apply {
        setView(1200.0, 1000.0); snap.on = false
        val openings = on.withIndex().joinToString(",") { (i, o) -> """{"id":"${"abcdef"[i]}","type":"${if (i % 2 == 0) "door" else "window"}","position":${o.first / 1000},"width":${o.second}}""" }
        assertTrue(open(Json.parseToJsonElement(
            """{"corners":[{"id":"1","x":0,"y":0},{"id":"2","x":1000,"y":0},{"id":"3","x":1000,"y":600},{"id":"4","x":0,"y":600}],"walls":[
            {"id":"top","startId":"1","endId":"2",${bow?.let { """"control":{"x":500,"y":$it},""" } ?: ""}"openings":[$openings]},{"id":"r","startId":"2","endId":"3","openings":[]},
            {"id":"f","startId":"3","endId":"4","openings":[]},{"id":"l","startId":"4","endId":"1","openings":[]}]}""",
        ).jsonObject))
    }
    private val PlanEditor.top get() = plan.walls.first { it.id == "top" }
    private fun PlanEditor.at(id: String) = top.spot(top.openings.first { it.id == id })
    private fun PlanEditor.drag(id: String, by: Double, steps: Int = 20) {
        val m = at(id).middle
        val (x, y) = m.x * zoom + panX to m.y * zoom + panY
        press(x, y)
        for (i in 1..steps) moveTo(x + by * zoom * i / steps, y)
        lift(x + by * zoom, y)
    }
    private fun PlanEditor.clear() = top.openings.map { top.spot(it) }.sortedBy { it.from }.let { s -> s.first().from > -0.5 && s.last().to < CurvedLine(top).long + 0.5 && s.zipWithNext().all { (a, b) -> a.to <= b.from + 0.5 } }

    @Test fun aDoorStopsAtTheWindowBesideIt() {
        val e = editor(200.0 to 150.0, 600.0 to 200.0)
        val state = e.plan.save()
        e.drag("a", 300.0)
        assertEquals(500.0, e.at("a").to, 1e-6)
        e.undo(); assertEquals(state, e.plan.save(), "one step")
        // However fast the finger goes
        e.drag("a", 700.0, steps = 1)
        assertEquals(500.0, e.at("a").to, 1e-6)
        e.drag("a", -700.0); assertEquals(0.0, e.at("a").from, 1e-6)
        e.drag("b", -700.0); assertEquals(150.0, e.at("b").from, 1e-6)
        e.drag("b", 900.0); assertEquals(1000.0, e.at("b").to, 1e-6)
    }

    @Test fun widerGoesTheWayThereIsRoomAndNoFurther() {
        val e = editor(200.0 to 150.0, 600.0 to 200.0)
        e.pick("a")
        e.resize(8.0, null, null)
        assertEquals(listOf(0.0, 400.0), e.at("a").run { listOf(from, to) })
        e.resize(30.0, null, null)
        assertEquals(listOf(0.0, 500.0), e.at("a").run { listOf(from, to) })
        assertEquals(listOf(500.0, 700.0), e.at("b").run { listOf(from, to) })
        e.resize(3.0, null, null)
        assertEquals(150.0, e.at("a").width)
        // With the others gone it's as wide as the wall
        e.top.openings = e.top.openings.filter { it.id == "a" }
        e.resize(30.0, null, null); assertEquals(1000.0, e.at("a").width)
    }

    @Test fun onesMovedTogetherKeepTheirSpaceAndStopTogether() {
        val e = editor(150.0 to 100.0, 260.0 to 100.0, 800.0 to 100.0)
        // A box over the edge of the two, short of the middle of the wall
        val (x, y) = 50 * e.zoom + e.panX to -90 * e.zoom + e.panY
        e.press(x, y); e.moveTo(x + 150 * e.zoom, y + 50); e.moveTo(x + 300 * e.zoom, y + 86 * e.zoom); e.lift(x + 300 * e.zoom, y + 86 * e.zoom)
        assertEquals(listOf("a", "b"), e.picked.map { it.id })
        repeat(30) { e.move(10.0, 0.0) }
        assertEquals(listOf(450.0, 560.0), listOf("a", "b").map { e.at(it).middle.x })
        repeat(40) { e.move(10.0, 0.0) }
        assertEquals(750.0, e.at("b").to, 1e-6)
        assertTrue(e.clear())
        repeat(90) { e.move(-10.0, 0.0) }
        assertEquals(0.0, e.at("a").from, 1e-6)
        assertTrue(e.clear())
    }

    @Test fun onesThatOverlapAlreadyCanBePulledApart() {
        val e = editor(500.0 to 200.0, 560.0 to 200.0)
        e.drag("a", -150.0); assertTrue(e.clear())
        // Nowhere to go between two others: it can still be got out
        val stuck = editor(300.0 to 200.0, 450.0 to 200.0, 600.0 to 200.0)
        stuck.pick("b"); stuck.resize(6.0, null, null); assertEquals(200.0, stuck.at("b").width)
        stuck.resize(2.0, null, null); assertEquals(100.0, stuck.at("b").width)
        val out = editor(300.0 to 200.0, 450.0 to 200.0, 600.0 to 200.0)
        out.drag("b", 420.0); assertTrue(out.clear(), out.top.openings.joinToString { "${out.top.spot(it).from}" })
    }

    @Test fun nothingOverlapsHoweverItsMoved() {
        val some = Random(4)
        for (bow in listOf(null, -300.0, 250.0, -900.0)) repeat(40) { n ->
            val e = editor(120.0 to 150.0, 400.0 to 200.0, 850.0 to 100.0, bow = bow)
            repeat(12) { k ->
                val id = "abc"[some.nextInt(3)].toString()
                if (some.nextInt(3) == 0) { e.pick(id); e.resize(some.nextDouble(1.0, 14.0), null, null) } else e.drag(id, some.nextDouble(-900.0, 900.0), 1 + some.nextInt(12))
                assertTrue(e.clear(), "$bow $n $k: ${e.top.openings.map { o -> e.top.spot(o).let { it.from to it.to } }}")
                assertEquals("abc", e.top.openings.sortedBy { it.position }.joinToString("") { it.id }, "$bow $n $k")
            }
        }
    }

    /** A finger from one place on the plan to others, in feet. */
    private fun PlanEditor.finger(vararg at: Pair<Double, Double>) {
        val on = at.map { (x, y) -> x * 50 * zoom + panX to y * 50 * zoom + panY }
        on.first().let { press(it.first, it.second) }
        on.zipWithNext { a, b -> for (i in 1..5) moveTo(a.first + (b.first - a.first) * i / 5, a.second + (b.second - a.second) * i / 5) }
        on.last().let { lift(it.first, it.second) }
    }
    private fun PlanEditor.long() = distance(top.start, top.end)
    private fun PlanEditor.between() = at("b").from - at("a").to

    @Test fun aWallMadeShorterKeepsItsDoorsAndWindowsApart() {
        val e = editor(200.0 to 150.0, 600.0 to 200.0)
        val state = e.plan.save()
        // The wall at the right, dragged in
        e.finger(20.0 to 6.0, 14.0 to 6.0)
        assertEquals(700.0, e.long(), 0.01); assertEquals(225.0, e.between(), 0.01); assertNull(e.toSay())
        e.undo(); assertEquals(state, e.plan.save())
        e.finger(20.0 to 6.0, 3.0 to 6.0)
        assertEquals(350.0, e.long(), 1.0); assertTrue(e.clear())
        assertEquals("The wall can’t get any shorter: its doors and windows wouldn’t fit.", e.toSay())
        e.undo()
        // Past there and back, it's under the finger again
        e.finger(20.0 to 6.0, 2.0 to 6.0, 15.0 to 6.0)
        assertEquals(750.0, e.long(), 0.01); assertEquals(225.0, e.between(), 0.01)
        e.undo(); assertEquals(state, e.plan.save(), "one step")
        // By its corner
        e.letGo()
        e.finger(20.0 to 0.0, 2.0 to 0.5)
        assertTrue(e.clear() && e.long() in 349.0..352.0, "${e.long()}")
        e.undo()
        // All of it made smaller, by the frame's corner
        e.selectAll()
        val corner = e.frame()!!.corners.maxBy { it.x + it.y }
        e.finger(corner.x / 50 to corner.y / 50, 1.0 to 1.0)
        assertTrue(e.clear() && e.long() in 349.0..352.0, "${e.long()}")
        e.undo(); assertEquals(state, e.plan.save())
    }

    @Test fun turningAWallStopsWhereTheNextIsTooShort() {
        val e = editor(200.0 to 150.0, 600.0 to 200.0)
        for (degrees in listOf(30.0, 60.0, 90.0, -90.0, 180.0)) {
            e.pick("r"); e.turnBy(degrees)
            assertTrue(e.clear(), "$degrees")
            e.undo()
        }
    }

    @Test fun onesInTheWayBeforeDoNotStopAWall() {
        val e = editor(300.0 to 200.0, 400.0 to 200.0)
        e.finger(20.0 to 6.0, 4.0 to 6.0)
        assertEquals(200.0, e.long(), 0.01); assertNull(e.toSay())
    }
}
