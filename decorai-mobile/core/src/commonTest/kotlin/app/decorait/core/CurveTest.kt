package app.decorait.core

import app.decorait.core.plan.*
import kotlinx.serialization.json.*
import kotlin.math.abs
import kotlin.test.*

/** Doors and windows on curved walls, and the small spaces behind curves, are the web editor's own. */
class CurveTest {
    private val web = Json.parseToJsonElement(CURVE_VECTORS).jsonObject
    private val rows = web.getValue("curved").jsonArray.map { it.jsonObject }.also { assertTrue(it.size > 40) }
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

    @Test fun doorsAndWindowsStopAtTheNextAlike() = rows.forEachIndexed { i, row ->
        val on = row.plan().walls.flatMap { w -> w.openings.map { w to it } }
        near(row.getValue("slid").points(), on.flatMap { (w, o) -> listOf(0.0, 0.2, 0.9, 1.0).map { slid(w, o, it) } }, "$i slid")
        near(row.getValue("widened").list().flatMap { it.points() }, on.flatMap { (w, o) -> listOf(0.5, 2.0, 5.0, 9.0, 40.0).flatMap { feet -> widened(w, o, maxOf(1.0, feet) * SCALE).let { listOf(it.position, it.width) } } }, "$i widened")
        val drags = listOf(0.0 to 0.3, 0.35 to 0.9, 0.8 to 0.1, 0.5 to 0.505, 1.0 to 0.6)
        near(row.getValue("between").points(), row.plan().walls.flatMap { w -> drags.flatMap { (a, b) -> openingBetween(w, a, b, "door")?.let { listOf(it.position, it.width) }.orEmpty() } }, "$i between")
    }

    @Test fun wallsMadeShorterKeepTheirDoorsAndWindowsApartAlike() = rows.forEachIndexed { i, row ->
        val got = row.plan().walls.filter { it.openings.isNotEmpty() }.flatMap { w ->
            listOf(0.9, 0.7, 0.45, 0.1, 1.4).flatMap { to ->
                val end = Pt(w.end.x, w.end.y)
                val dx = end.x - w.start.x
                val dy = end.y - w.start.y
                val were = w.openings.map { it.position }
                val share = moveWithin(listOf(HeldOpenings(w))) { t -> w.end.x = end.x + (dx * (to - 1) - dy * 0.05) * t; w.end.y = end.y + (dy * (to - 1) + dx * 0.05) * t }
                (listOf(share) + w.openings.map { it.position }).also { w.end.x = end.x; w.end.y = end.y; w.openings.zip(were) { o, p -> o.position = p } }
            }
        }
        near(row.getValue("shortened").points(), got, "$i")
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
                want["stops"]?.let { assertEquals(it.list().map { s -> s.jsonPrimitive.boolean }, listOf(got.stopsAtA, got.stopsAtB), "$i") }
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

    @Test fun cornersAreRoundedAlike() {
        val all = web.getValue("roundings").jsonArray.map { it.jsonObject }
        assertTrue(all.size > 100 && all.any { it.getValue("lost").list().isNotEmpty() } && all.any { it.getValue("narrowed").list().isNotEmpty() })
        for ((i, row) in all.withIndex()) {
            val plan = row.plan()
            fun at(k: String) = row.getValue(k).jsonObject.let { Pt(it.getValue("x").jsonPrimitive.double, it.getValue("y").jsonPrimitive.double) }
            val made = plan.round(plan.walls[0], at("a"), plan.walls[1], at("b"), plan.corners[0])
            fun ids(k: String) = row.getValue(k).list().map { it.jsonPrimitive.content }
            assertEquals(ids("lost") to ids("narrowed"), made.lost.map { it.id } to made.narrowed.map { it.id }, "$i")
            near(row.getValue("corners").points(), plan.corners.flat(), i)
            val want = row.getValue("out").list().map { it.jsonObject }
            assertEquals(want.size, plan.walls.size, "$i")
            want.zip(plan.walls) { w, g ->
                near(w.getValue("line").numbers() + w.getValue("bend").numbers(), listOfNotNull(g.start, g.end, g.control).flat(), "$i ${g.id}")
                assertEquals(w.getValue("thickness").jsonPrimitive.double, g.thickness ?: 0.0)
                val openings = w.getValue("openings").list().map { it.jsonObject }
                fun yes(o: JsonObject, k: String) = o.getValue(k).jsonPrimitive.boolean
                assertEquals(openings.map { Triple(it.getValue("id").jsonPrimitive.content, yes(it, "right"), yes(it, "out")) }, g.openings.map { Triple(it.id, it.swingRight, it.swingInvert) }, "$i ${g.id}")
                near(openings.flatMap { it.getValue("at").numbers() }, g.openings.flatMap { listOf(it.position, it.width) }, "$i ${g.id}")
            }
            for (w in plan.walls) assertTrue(w in w.start.walls && w in w.end.walls && w.start in plan.corners && w.end in plan.corners)
            for (c in plan.corners) assertTrue(c.walls.isNotEmpty() && c.walls.all { it in plan.walls && (it.start === c || it.end === c) })
        }
    }

    private fun PlanEditor.tap(p: At) { val (x, y) = on(p); press(x, y); lift(x, y) }

    @Test fun doorsAndWindowsArePutOnCurves() {
        for ((tool, type) in listOf(PlanTool.DOOR to "door", PlanTool.WINDOW to "window", PlanTool.GARAGE to "garage")) for (backwards in listOf(false, true)) {
            val e = editor(room("")).apply { snap.on = true }
            val wall = e.plan.walls.first()
            val line = CurvedLine(wall)
            val ends = listOf(0.3, 0.55).map(line::at)
            e.use(tool)
            // A finger isn't quite on the line.
            (if (backwards) ends.reversed() else ends).map { Pt(it.x, it.y + 6) }.let { (from, to) -> e.drag(from, to) }
            val o = wall.openings.single()
            val s = wall.spot(o)
            assertEquals(type, o.type)
            assertTrue(e.plan.free.isEmpty() && !e.drawing)
            assertTrue(distance(s.a, ends[0]) < 8 && distance(s.b, ends[1]) < 8, "$type ${s.a} ${s.b}, not $ends")
            assertEquals(1, e.plan.rooms().size)
            e.undo()
            assertTrue(e.plan.walls.first().openings.isEmpty())
        }
    }

    @Test fun anOpeningCanBeDraggedOutOnACurveAndEndAtItsCorner() {
        val e = editor(room("")).apply { snap.on = true }
        val wall = e.plan.walls.first()
        val from = CurvedLine(wall).at(0.8)
        e.use(PlanTool.WINDOW)
        e.drag(from, Pt(702.0, 3.0))
        val s = wall.spot(wall.openings.single())
        assertTrue(distance(s.a, from) < 5 && distance(s.b, wall.end) < 5, "${s.a} ${s.b}")
        assertTrue(e.plan.walls.drop(1).all { it.openings.isEmpty() } && e.plan.free.isEmpty())
        // Hardly dragged at all, it's the narrowest there is, and all of it is on the wall.
        e.use(PlanTool.DOOR)
        e.drag(Pt(0.0, 0.0), CurvedLine(wall).at(0.03))
        val door = wall.openings.single { it.type == "door" }
        wall.spot(door).let { assertEquals(SCALE, it.width, 0.1); assertTrue(it.from > -0.01, "${it.from}") }
    }

    @Test fun aStraightWallNearACurveStillGetsItsOwnDoors() {
        val e = editor(room("")).apply { snap.on = true }
        e.use(PlanTool.DOOR)
        e.drag(Pt(700.0, 200.0), Pt(704.0, 350.0))
        val o = e.plan.walls.single { it.id == "r" }.openings.single()
        assertEquals(150.0, o.width, 0.01)
        assertEquals(275.0 / 600, o.position, 1e-6)
    }

    @Test fun aTapPutsTheUsualSizeWhereTheWebDoes() = rows.forEachIndexed { i, row ->
        val plan = row.plan()
        row.getValue("standard").list().zip(listOf(PlanUnit.FEET, PlanUnit.METRES)) { want, unit ->
            plan.unit = unit
            val got = plan.walls.flatMap { w -> listOf("door", "window", "garage").flatMap { type -> listOf(0.0, 0.2, 0.5, 0.83, 1.0).map { plan.standardOpening(w, it, type) } } }
            want.list().map { it.numbers() }.zip(got) { w, g -> near(w, if (g == null) emptyList() else listOf(g.position, g.width), "$i $unit") }
            assertEquals(want.list().size, got.size)
        }
        for (want in row.getValue("doors").list().map { it.jsonObject }) {
            val kind = DoorKind.of(want.getValue("saved").jsonObject)
            assertEquals(want.getValue("saved"), JsonObject(kind.into(emptyMap())))
            plan.unit = PlanUnit.entries.first { it.code == want.getValue("unit").jsonPrimitive.content }
            val got = plan.walls.flatMap { w -> listOf(0.2, 0.83).map { plan.standardOpening(w, it, "door", kind) } }
            want.getValue("at").list().map { it.numbers() }.zip(got) { w, g -> near(w, if (g == null) emptyList() else listOf(g.position, g.width), "$i $kind") }
        }
    }

    @Test fun theDoorToolPlacesTheKindPicked() {
        for (kind in DoorKind.entries) {
            val e = editor(room("")).apply { snap.on = true }
            val wall = e.plan.walls.single { it.id == "r" }
            e.use(PlanTool.DOOR); e.doorToPlace = kind
            assertTrue("place ${kind.one} ·" in e.hint, e.hint)
            e.tap(Pt(700.0, 300.0))
            wall.openings.single().let { assertEquals(kind to kind.feet * SCALE, it.kind to it.width) }
            e.tap(Pt(700.0, 300.0)); assertEquals("No room for ${kind.one} here.", e.toSay())
            // Dragged, on no wall, and still the next time the tool's used. A window isn't one.
            e.drag(Pt(0.0, 100.0), Pt(0.0, 300.0)); assertEquals(kind to 200.0, e.plan.walls.single { it.id == "l" }.openings.single().let { it.kind to it.width })
            e.use(PlanTool.WINDOW); e.drag(Pt(200.0, 600.0), Pt(400.0, 600.0)); assertTrue(e.plan.walls.flatMap { it.openings }.single { it.type == "window" }.rest.isEmpty())
            e.use(PlanTool.DOOR); e.tap(Pt(200.0, 300.0)); e.tap(Pt(400.0, 300.0)); assertEquals(kind, e.plan.free.single().kind)
            val again = Plan().also { it.restore(e.plan.save()) }
            assertEquals(List(3) { kind }, (again.walls.flatMap { it.openings }.filter { it.type == "door" } + again.free).map { it.kind })
        }
    }

    @Test fun oneTapIsADoorAndTwoNeverShareAPlace() {
        val e = editor(room("")).apply { snap.on = true }
        val wall = e.plan.walls.single { it.id == "r" }
        fun spans() = wall.openings.map { wall.spot(it) }.sortedBy { it.from }
        e.use(PlanTool.DOOR)
        // It's shown while the finger's down.
        val (x, y) = e.on(Pt(700.0, 300.0))
        e.press(x, y)
        val shown = e.preview().line!!
        assertEquals(150.0, distance(shown.first, shown.second), 0.01)
        e.lift(x, y)
        assertEquals(150.0 to 0.5, wall.openings.single().let { it.width to it.position })
        assertFalse(e.drawing)
        e.tap(Pt(700.0, 310.0))
        assertEquals("No room for a door here.", e.toSay())
        assertEquals(1, wall.openings.size)
        // The next goes beside it, and one dragged at it stops there.
        e.tap(Pt(700.0, 385.0))
        e.use(PlanTool.WINDOW)
        e.drag(Pt(700.0, 60.0), Pt(700.0, 560.0))
        assertEquals(listOf("window", "door", "door"), wall.openings.sortedBy { it.position }.map { it.type })
        spans().let { s -> s.zipWithNext { a, b -> assertTrue(a.to <= b.from + 0.01, "${a.to} ${b.from}") }; assertEquals(s[1].from, s[0].to, 0.01) }
        e.use(PlanTool.GARAGE)
        e.tap(Pt(700.0, 580.0))
        assertEquals("No room for a garage door here.", e.toSay())
        // Dragged either way, its width is shown by the finger.
        for (to in listOf(100.0, 500.0)) {
            val from = e.on(Pt(0.0, 300.0))
            val end = e.on(Pt(0.0, to))
            e.press(from.first, from.second); e.moveTo(end.first, end.second)
            assertEquals(to, e.preview().line!!.second.y, 0.01)
            e.takeBack()
        }
        // A second finger takes it back, and an undo takes one away.
        e.use(PlanTool.DOOR)
        e.press(e.on(Pt(0.0, 300.0)).first, e.on(Pt(0.0, 300.0)).second); e.takeBack()
        assertTrue(!e.drawing && e.plan.walls.single { it.id == "l" }.openings.isEmpty())
        e.undo()
        assertEquals(2, e.plan.walls.single { it.id == "r" }.openings.size)
    }

    @Test fun offTheWallsADoorStillTakesTwoPoints() {
        val e = editor(room("")).apply { snap.on = true }
        e.use(PlanTool.DOOR)
        e.tap(Pt(300.0, 300.0))
        assertTrue(e.drawing)
        e.tap(Pt(450.0, 300.0))
        assertEquals(150.0, e.plan.free.single().let { distance(it.start, it.end) }, 0.01)
    }

    @Test fun roundingByTouchKeepsADoorAndWhatTheWebKnowsOfIt() {
        fun state(width: Int) = JsonObject(room("").let { s ->
            s + ("walls" to JsonArray(s.getValue("walls").list().map { it.jsonObject }.map { w ->
                when (w.getValue("id").jsonPrimitive.content) {
                    "r" -> JsonObject(w + ("thickness" to JsonPrimitive(30)) + ("openings" to Json.parseToJsonElement("""[{"id":"d","type":"door","position":0.7,"width":$width,"kind":"pocket","height":350}]""")))
                    else -> w
                }
            }))
        })
        val e = editor(state(150))
        val before = e.plan.save()
        e.use(PlanTool.CURVE)
        e.tap(Pt(700.0, 400.0))
        e.tap(Pt(450.0, 600.0))
        assertNull(e.toSay())
        val curve = e.plan.walls.last()
        assertEquals(30.0, curve.thickness)
        assertEquals(listOf("bow", "r", "f", "l"), e.plan.walls.take(4).map { it.id })
        val door = e.plan.save().getValue("walls").list().flatMap { it.jsonObject.getValue("openings").list() }.single().jsonObject
        assertEquals(listOf("d", "pocket", "350", "150"), listOf("id", "kind", "height", "width").map { door.getValue(it).jsonPrimitive.content })
        e.undo()
        assertEquals(before, e.plan.save())

        val tight = editor(state(590))
        tight.use(PlanTool.CURVE)
        tight.tap(Pt(700.0, 300.0))
        tight.tap(Pt(400.0, 600.0))
        assertEquals("The corner is rounded, but the door had to be made narrower. Undo puts it back.", tight.toSay())
        assertNull(tight.toSay())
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
