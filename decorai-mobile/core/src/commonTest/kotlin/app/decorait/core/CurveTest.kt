package app.decorait.core

import app.decorait.core.plan.*
import kotlinx.serialization.json.*
import kotlin.math.abs
import kotlin.test.*

/** Doors and windows on curved walls, and the small spaces behind curves, are the web editor's own. */
class CurveTest {
    private val rows = Json.parseToJsonElement(CURVE_VECTORS).jsonArray.map { it.jsonObject }.also { assertTrue(it.size > 40) }
    private fun JsonElement.list() = jsonArray.toList()
    private fun JsonElement.numbers() = jsonArray.map { it.jsonPrimitive.double }
    private fun JsonElement.points() = jsonArray.flatMap { it.numbers() }
    private fun JsonObject.plan() = Plan().also { assertTrue(it.restore(getValue("state").jsonObject)) }
    private fun near(want: List<Double>, got: List<Double>, what: Any) {
        assertEquals(want.size, got.size, "$what")
        want.zip(got) { w, g -> assertEquals(w, g, 1e-6, "$what: $want, not $got") }
    }
    private fun List<At>.flat() = flatMap { listOf(it.x, it.y) }

    @Test fun doorsAndWindowsLieAlikeOnCurves() = rows.forEachIndexed { i, row ->
        val plan = row.plan()
        val spots = plan.walls.flatMap { w -> w.openings.map { w.spot(it) } }
        near(row.getValue("spots").points(), spots.flatMap { listOf(it.a.x, it.a.y, it.b.x, it.b.y, it.width, it.from, it.to) }, i)
        row.getValue("paths").list().zip(plan.walls) { want, wall -> near(want.points(), wall.path().flat(), "$i ${wall.id}") }
        listOf(Pt(50.0, 40.0), Pt(300.0, -100.0), Pt(580.0, 30.0)).zip(row.getValue("nearest").list()) { p, want ->
            want.list().map { it.numbers() }.zip(plan.walls) { w, wall -> near(w, nearestOnWall(wall, p).let { listOf(it.x, it.y, it.t) }, "$i ${wall.id} $p") }
        }
    }

    @Test fun cornersAreFilledInAlike() {
        for ((i, row) in rows.withIndex()) {
            val plan = row.plan()
            val rooms = row.getValue("rooms").list().map { it.jsonObject }
            assertEquals(rooms.map { it.getValue("key").jsonPrimitive.content }, plan.rooms().map { it.key }, "$i")
            near(rooms.map { it.getValue("area").jsonPrimitive.double }, plan.rooms().map { it.area }, i)
            near(row.getValue("solids").list().flatMap { it.points() }, plan.spaces().filter { it.solid }.flatMap { it.points.flat() }, i)
            val floor = Floor.of(plan, plan.wallThickness)
            val walls = row.getValue("walls").list().map { it.jsonObject }
            assertEquals(walls.size, floor.walls.size, "$i")
            walls.zip(floor.walls) { want, got ->
                near(want.getValue("from").numbers() + want.getValue("to").numbers(), listOf(got.a, got.b).flat(), i)
                val holes = want.getValue("holes").list().map { it.jsonArray }
                assertEquals(holes.map { it[0].jsonPrimitive.content }, got.holes.map { it.type }, "$i")
                near(holes.flatMap { listOf(it[1].jsonPrimitive.double, it[2].jsonPrimitive.double) }, got.holes.flatMap { listOf(it.position, it.width) }, i)
            }
            near(row.getValue("blocks").list().flatMap { it.points() }, floor.solids.flatMap { it.flat() }, i)
        }
        assertTrue(rows.count { it.getValue("solids").list().isNotEmpty() } >= 3 && rows.any { "door" in "${it["spots"]}${it["state"]}" && it.getValue("solids").list().isEmpty() })
    }

    @Test fun plansWithCurvesHaveTheSameFengShui() = rows.filter { "furniture" in it.getValue("state").jsonObject }.also { assertTrue(it.size >= 2) }.forEach { row ->
        val plan = row.plan()
        val want = row.getValue("feng").jsonObject
        val got = PlanFengShui(plan, plan.wallThickness).report()
        assertEquals(want.getValue("advice").list().map { a -> a.jsonArray.map { it.jsonPrimitive.content } }, got.advice.map { listOf(it.name, it.principle, it.text, it.priority) })
        assertEquals(want.getValue("score").jsonPrimitive.int, got.score)
    }

    private fun room(openings: String, thickness: String = "") = Json.parseToJsonElement(
        """{"corners":[{"id":"a","x":0,"y":0},{"id":"b","x":700,"y":0},{"id":"c","x":700,"y":600},{"id":"d","x":0,"y":600}],"walls":[
        {"id":"bow","startId":"a","endId":"b","control":{"x":350,"y":-300},"openings":[$openings]$thickness},{"id":"r","startId":"b","endId":"c","openings":[]},
        {"id":"f","startId":"c","endId":"d","openings":[]},{"id":"l","startId":"d","endId":"a","openings":[]}]}""",
    ).jsonObject
    private val window = """{"id":"o","type":"window","position":0.5,"width":200}"""
    private fun editor(state: JsonObject) = PlanEditor().apply { setView(1000.0, 1000.0); assertTrue(open(state)); snap.on = false }
    private fun PlanEditor.on(p: At) = p.x * zoom + panX to p.y * zoom + panY
    private fun PlanEditor.drag(from: At, to: At) {
        val (x, y) = on(from)
        val (x2, y2) = on(to)
        press(x, y)
        for (i in 1..20) moveTo(x + (x2 - x) * i / 20, y + (y2 - y) * i / 20)
        lift(x2, y2)
    }

    @Test fun aWindowOnACurveIsPickedSlidAndResized() {
        val e = editor(room(window))
        val wall = e.plan.walls.first()
        val o = wall.openings.single()
        val before = wall.spot(o)
        e.on(before.middle).let { (x, y) -> e.press(x, y); e.lift(x, y) }
        assertEquals(listOf("o"), e.picked.map { it.id })
        val state = e.plan.save()

        e.drag(before.middle, CurvedLine(wall).at(0.75))
        assertTrue(o.position in 0.7..0.8, "${o.position}")
        e.drag(wall.spot(o).middle, Pt(1200.0, 300.0))
        assertEquals(CurvedLine(wall).long, wall.spot(o).to, 0.01)
        assertEquals(200.0, wall.spot(o).width, 0.1)
        e.undo(); e.undo()
        assertEquals(state, e.plan.save())

        val again = e.plan.walls.first()
        e.pick("o")
        e.resize(6.0, null, null)
        assertEquals(300.0, again.openings.single().width)
        // Straight across, all of this curve is as wide as its ends are apart.
        e.resize(40.0, null, null)
        assertEquals(700.0, again.openings.single().width, 1.0)
        e.delete()
        assertTrue(e.plan.walls.first().openings.isEmpty())
    }

    @Test fun theRestOfTheCurveIsStillAWall() {
        val e = editor(room(window))
        val at = CurvedLine(e.plan.walls.first()).at(0.15)
        e.on(at).let { (x, y) -> e.press(x, y); e.lift(x, y) }
        assertEquals(listOf("bow"), e.picked.map { it.id })
        // The frame goes around the bow, not only its ends.
        assertTrue(e.box()!!.y < -100)
    }

    @Test fun aCurveKeepsItsShapeWhenResized() {
        val e = editor(room(window))
        e.pick("bow")
        val wall = e.plan.walls.first()
        val was = wall.control!!
        val corner = e.frame()!!.corners[2]
        val from = e.box()!!
        e.drag(corner, Pt(corner.x + from.width / 2, corner.y + from.height / 2))
        val by = (wall.end.x - wall.start.x) / 700
        assertTrue(by > 1.3, "$by")
        assertEquals(was.x - 0.0, (wall.control!!.x - wall.start.x) / by, 1e-6)
        assertEquals(was.y - 0.0, (wall.control!!.y - wall.start.y) / by, 1e-6)
    }

    @Test fun curvedPlansAreDrawnWithTheirOpeningsAndCorners() {
        fun paths(state: JsonObject) = Plan().let { it.restore(state); PlanDrawer(it, 8.0, PlanUnit.FEET).plan(finished = true).filterIsInstance<PlanPath>() }
        val plain = paths(room(""))
        assertTrue(plain.any { 2.0 in it.steps.toList() && it.stroke == PlanDrawer.INK })
        val drawn = paths(room(window))
        assertEquals(1, drawn.count { it.fill == PlanDrawer.WINDOW })
        val glass = drawn.single { it.fill == PlanDrawer.WINDOW }.steps
        // Level, at the top of the bow.
        assertEquals(glass[2], glass[5], 0.01)
        assertTrue(abs(abs(glass[4] - glass[1]) - 200) < 0.1 && glass[2] in -160.0..-120.0, "${glass.toList()}")
        val filled = rows.first { it.getValue("solids").list().isNotEmpty() }
        assertEquals(1, paths(filled.getValue("state").jsonObject).count { it.fill == PlanDrawer.INK })
        assertEquals(1, filled.plan().rooms().size)
    }
}
