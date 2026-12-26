package app.decorait.core

import app.decorait.core.wood.*
import kotlinx.serialization.json.*
import kotlin.math.abs
import kotlin.test.*

/** Woodworking gets the web editor's own answers, as in [WebParityTest]. Then what a finger does. */
class WoodParityTest {
    private val web = Json.parseToJsonElement(WEB_VECTORS).jsonObject
    private fun rows(name: String) = web.getValue(name).jsonArray.map { it.jsonObject }.also { assertTrue(it.isNotEmpty()) }
    private fun JsonObject.str(k: String) = getValue(k).jsonPrimitive.content
    private fun JsonObject.num(k: String) = getValue(k).jsonPrimitive.double
    private fun JsonObject.maybe(k: String) = get(k)?.jsonPrimitive?.double
    private fun JsonObject.ids(k: String) = getValue(k).jsonArray.map { it.jsonPrimitive.int }.toSet()
    private fun JsonObject.boards(k: String = "boards") = BoardFile.read(JsonObject(mapOf("boards" to getValue(k))))!!
    private fun JsonObject.axis() = WoodAxis.valueOf(str("axis").uppercase())
    private fun opened(boards: List<Board>) = WoodEditor().apply { assertTrue(open(BoardFile.write(boards))); snaps = true }

    private fun assertSame(want: V3, got: V3, what: Any) = assertTrue((want - got).length < 1e-6, "$what: $want, not $got")
    /** The same turn can be written as other angles. */
    private fun assertSame(want: List<Board>, got: List<Board>, what: Any) {
        assertEquals(want.map { listOf(it.id, it.length, it.width, it.thickness, it.color, it.standing) }, got.map { listOf(it.id, it.length, it.width, it.thickness, it.color, it.standing) }, "$what")
        want.zip(got) { w, g -> assertSame(w.at, g.at, what); w.turn.axes.zip(g.turn.axes) { a, b -> assertSame(a, b, what) } }
    }

    @Test fun boardsStartWhereTheWebPutsThem() = rows("woodAdds").forEach { row ->
        var all = emptyList<Board>()
        for (a in row.getValue("adds").jsonArray.map { it.jsonObject }) all = all + BoardFile.board(all, a.maybe("length") ?: 24.0, a.maybe("width") ?: 6.0, a.maybe("thickness") ?: 0.75, a["color"]?.jsonPrimitive?.content)
        assertSame(row.boards(), all, row)
    }

    @Test fun boardsAreArrangedAlike() {
        val before = rows("woodTurns").first().boards()
        rows("woodEdits").forEach { row ->
            val e = opened(before)
            e.pick(row.ids("picked"))
            when (row.str("how")) {
                "align" -> e.align(row.axis(), AlignTo.valueOf(row.str("mode").uppercase()))
                "spread" -> e.spread(row.axis())
                "repeat" -> e.repeat(row.num("count").toInt(), row.num("spacing"), row.axis())
                "paste" -> { e.copy(); e.paste() }
                "shape" -> e.shape(row.num("length"), row.num("width"), row.num("thickness"), Standing.entries.first { it.id == row.str("orientation") })
            }
            assertSame(row.boards(), e.boards, row)
            assertEquals(row.ids("selected"), e.picked, "$row")
            assertEquals(row.boards() != before, e.unsaved, "$row")
            e.undo()
            assertSame(before, e.boards, "undone $row")
        }
    }

    @Test fun boardsSnapToEachOtherAlike() = rows("woodSnaps").forEach { row ->
        val boards = row.boards()
        val b = boards.last()
        assertSame(V3(row.num("x"), row.num("y"), row.num("z")), b.at + WoodEditor.snap(b, boards), row)
    }

    @Test fun boardsTurnTogetherAlike() = rows("woodTurns").forEach { row ->
        val e = opened(row.boards())
        e.pick(row.ids("picked"))
        e.turn(row.num("by"), row.axis())
        assertSame(row.boards("out"), e.boards, row)
    }

    @Test fun cutsAreWorkedOutAlike() = rows("woodCuts").forEach { row ->
        val boards = row.boards()
        assertEquals(row.str("csv"), Cuts.csv(boards))
        val plan = Cuts.plan(boards, row.num("kerf"), row.num("stock"))
        val want = row.getValue("profiles").jsonArray.map { it.jsonObject }
        assertEquals(want.map { it.str("name") }, plan.groups.map { it.name })
        want.zip(plan.groups) { w, g ->
            val bins = w.getValue("bins").jsonArray.map { b -> b.jsonArray.map { "${inches(it.jsonPrimitive.double)}″" } }
            assertEquals(bins, g.lengths.map { l -> l.filter { it.piece }.map { it.inches } })
            assertEquals("${bins.size} × ${inches(w.num("stock"))}″ stock", g.line)
            g.lengths.forEach { l -> assertTrue(l.sumOf { it.share + it.gap } <= 1 + 1e-9) }
        }
        assertEquals(want.sumOf { it.getValue("bins").jsonArray.size }, plan.pieces)
    }

    @Test fun projectsAreReadAsTheWebSavesThem() {
        val boards = rows("woodTurns").first().boards()
        assertSame(boards, BoardFile.read(BoardFile.write(boards))!!, "saved")
        assertNull(BoardFile.read(buildJsonObject { put("version", 4) }))
        assertNull(BoardFile.read(Json.parseToJsonElement("""{"boards":[7]}""").jsonObject))
        // Bad numbers and doubled ids don't stop a project from opening.
        val odd = BoardFile.read(Json.parseToJsonElement("""{"boards":[{"id":3,"length":-4,"x":1,"color":"red"},{"id":3,"width":"9","orientation":"sideways","x":0}]}""").jsonObject)!!
        assertEquals(listOf(listOf<Any>(3, 24.0, 6.0, "#c69c6d"), listOf<Any>(4, 24.0, 6.0, "#a87544")), odd.map { listOf(it.id, it.length, it.width, it.color) })
    }

    @Test fun typedSizesAreRead() {
        assertEquals(listOf(5.5, 5.5, 5.5, 0.75, -0.25, 12.0, null, null, null), listOf("5.5", "5,5", "5 1/2", "3/4", "-1/4", "12\"", "wide", "1/0", "").map(::typedInches))
    }

    // ── A finger, on a view of 400 by 600 points ────────────────────────────

    private fun bench(vararg boards: Board) = WoodEditor().apply { size(400.0, 600.0); open(BoardFile.write(boards.toList())) }
    private fun flat(id: Int, x: Double, z: Double) = Board(id, 24.0, 6.0, 0.75, "#c69c6d", Standing.FLAT, V3(x, 0.375, z))
    private fun WoodEditor.seen(p: V3) = camera.see(p)!!
    private fun WoodEditor.drag(from: Pair<Double, Double>, to: Pair<Double, Double>) {
        press(from.first, from.second)
        for (i in 1..10) moveTo(from.first + (to.first - from.first) * i / 10, from.second + (to.second - from.second) * i / 10)
        lift(to.first, to.second)
    }
    private fun WoodEditor.tap(p: V3) { val (x, y) = seen(p); press(x, y); lift(x, y) }

    @Test fun aPointOnTheScreenIsTheSamePlaceBothWays() {
        val e = bench(flat(1, 0.0, 0.0), flat(2, 90.0, -70.0))
        for (p in listOf(V3(10.0, 0.0, 5.0), V3(80.0, 0.0, -60.0))) {
            val (x, y) = e.seen(p)
            assertSame(p, e.camera.ray(x, y).meets(V3.ZERO, WoodAxis.Y.way)!!, p)
            // The graphics chip puts it there too.
            val m = e.camera.matrix()
            fun row(i: Int) = m[i] * p.x + m[4 + i] * p.y + m[8 + i] * p.z + m[12 + i]
            assertEquals(x, (row(0) / row(3) + 1) * 200, 1e-2)
            assertEquals(y, (1 - row(1) / row(3)) * 300, 1e-2)
            assertTrue(row(2) / row(3) in -1.0..1.0)
        }
        // All of both boards is on the screen at first.
        for (b in e.boards) for (p in listOf(b.bounds.min, b.bounds.max)) e.seen(p).let { (x, y) -> assertTrue(x in 0.0..400.0 && y in 0.0..600.0, "$x, $y") }
    }

    @Test fun aSmallerViewShowsTheBoardsAsLarge() {
        val e = bench(flat(1, 0.0, 0.0))
        val was = e.camera.inches(V3.ZERO)
        e.size(400.0, 350.0)
        assertEquals(was, e.camera.inches(V3.ZERO), 1e-9)
        e.seen(V3.ZERO).let { (x, y) -> assertEquals(200.0, x, 1e-9); assertEquals(175.0, y, 1e-9) }
        e.size(400.0, 600.0)
        assertEquals(was, e.camera.inches(V3.ZERO), 1e-9)
    }

    @Test fun aPickedBoardStaysInSight() {
        val e = bench(flat(1, 0.0, 0.0), flat(2, 25.0, 30.0))
        e.pick(setOf(2))
        e.pinch(1.0, 0.0, 500 - e.seen(e.pivot()).second)
        assertTrue(e.seen(e.pivot()).second > 450)
        e.size(400.0, 350.0)
        assertTrue(e.seen(e.pivot()).second in 200.0..270.0, "${e.seen(e.pivot())}")
    }

    @Test fun aBoardFollowsTheFinger() {
        val e = bench(flat(1, 0.0, 0.0), flat(2, 60.0, 50.0))
        val top = V3(4.0, 0.75, 1.0)
        e.tap(top)
        assertEquals(setOf(1), e.picked)
        assertFalse(e.canUndo)
        e.drag(e.seen(top), e.seen(top + V3(-20.0, 0.0, 12.0)))
        assertSame(V3(-20.0, 0.375, 12.0), e.boards[0].at, "dragged")
        // Close to the other one it lies against it.
        e.drag(e.seen(V3(-20.0, 0.75, 12.0)), e.seen(V3(35.0, 0.75, 49.5)))
        assertSame(V3(36.0, 0.375, 50.0), e.boards[0].at, "against")
        e.undo(); e.undo()
        assertSame(V3(0.0, 0.375, 0.0), e.boards[0].at, "undone")
        assertFalse(e.canUndo)
        e.redo()
        assertSame(V3(-20.0, 0.375, 12.0), e.boards[0].at, "redone")
        // Off the boards: a tap lets go, a drag looks around, and a second finger takes that back.
        val was = e.camera
        e.press(20.0, 580.0); e.moveTo(120.0, 540.0)
        assertNotEquals(was, e.camera)
        e.takeBack()
        assertEquals(was, e.camera)
        e.press(20.0, 580.0); e.lift(20.0, 580.0)
        assertTrue(e.picked.isEmpty())
    }

    @Test fun aNewBoardIsAllOnTheScreen() {
        val e = bench()
        val was = e.camera
        e.add(null)
        assertEquals(was, e.camera)
        e.add(WoodCatalog.lumber.first { it.id == "2x4" })
        for (p in e.boards.last().bounds.let { listOf(it.min, it.max) }) e.seen(p).let { (x, y) -> assertTrue(x in 0.0..400.0 && y in 0.0..600.0, "$x, $y") }
    }

    @Test fun severalMoveTogether() {
        val e = bench(flat(1, 0.0, 0.0), flat(2, 30.0, 20.0), flat(3, -30.0, -20.0))
        e.several = true
        e.tap(V3(0.0, 0.75, 0.0)); e.tap(V3(30.0, 0.75, 20.0))
        assertEquals(setOf(1, 2), e.picked)
        e.several = false
        e.drag(e.seen(V3(0.0, 0.75, 0.0)), e.seen(V3(5.0, 0.75, 1.0)))
        assertSame(V3(5.0, 0.375, 1.0), e.boards[0].at, "first")
        assertSame(V3(35.0, 0.375, 21.0), e.boards[1].at, "second")
        // Taken back whole, with nothing to undo.
        e.undo()
        val (x, y) = e.seen(V3(0.0, 0.75, 0.0))
        e.press(x, y); e.moveTo(x + 60, y); e.takeBack()
        assertSame(V3(0.0, 0.375, 0.0), e.boards[0].at, "taken back")
        assertFalse(e.canUndo)
    }

    @Test fun arrowsAndRingsKeepToTheirAxis() {
        val e = bench(flat(1, 0.0, 0.0))
        e.pick(setOf(1))
        e.handles = Handles.MOVE
        for (axis in WoodAxis.entries) {
            val from = e.pivot() + axis.way * (e.handleSize() * 0.8)
            e.drag(e.seen(from), e.seen(from + axis.way * 7.1))
            assertSame(V3(0.0, 0.375, 0.0) + axis.way * 7.0, e.boards[0].at, axis)
            e.undo()
        }
        e.handles = Handles.TURN
        for (axis in WoodAxis.entries) for (want in listOf(30.0, -45.0)) {
            val ring = e.ring(axis)
            val from = ring[16]
            val to = e.pivot() + Turn.about(axis.way, radians(want + 3)).apply(from - e.pivot())
            e.press(e.seen(from).first, e.seen(from).second)
            for (i in 1..12) { val p = e.seen(e.pivot() + Turn.about(axis.way, radians((want + 3) * i / 12)).apply(from - e.pivot())); e.moveTo(p.first, p.second) }
            assertEquals(axis, e.turning!!.first)
            e.lift(e.seen(to).first, e.seen(to).second)
            Turn.about(axis.way, radians(want)).axes.zip(e.boards[0].turn.axes) { a, b -> assertSame(a, b, "$axis $want") }
            e.undo()
        }
    }

    @Test fun thePictureShowsWhatTheEditorDoes() {
        val e = bench(flat(1, 0.0, 0.0), Board(2, 30.0, 3.5, 3.5, "#8b5a2b", Standing.END, V3(16.0, 15.0, 0.0)))
        val p = WoodScene.picture(e.boards, e.camera, 400, 600)
        fun at(v: V3) = e.seen(v).let { (x, y) -> (0..2).map { p.rgba[(y.toInt() * 400 + x.toInt()) * 4 + it].toInt() and 0xFF } }
        fun near(want: List<Int>, got: List<Int>) = assertTrue(want.zip(got).all { (a, b) -> abs(a - b) <= 3 }, "$want, not $got")
        val mesh = WoodScene.mesh(e.boards, emptySet()).corners
        assertEquals(2 * 36 * BoardMesh.STRIDE, mesh.size)
        // The top of the first board in the color its mesh has there; the ground beside it; and the leg in front of what's behind it.
        fun corner(i: Int) = V3(mesh[i * BoardMesh.STRIDE].toDouble(), mesh[i * BoardMesh.STRIDE + 1].toDouble(), mesh[i * BoardMesh.STRIDE + 2].toDouble())
        fun color(board: Int, way: V3): List<Int> {
            val i = (board * 36 until board * 36 + 36 step 6).first { (corner(it + 1) - corner(it)).cross(corner(it + 2) - corner(it)).unit().dot(way) > 0.99 }
            return (3..5).map { (mesh[i * BoardMesh.STRIDE + it] * 255).toInt() }
        }
        near(color(0, WoodAxis.Y.way), at(V3(-6.0, 0.75, 0.3)))
        near(color(1, WoodAxis.Z.way), at(V3(16.0, 20.0, 1.75)))
        assertTrue(at(V3(-6.5, 0.0, 12.5)).let { it.max() - it.min() < 20 })
        assertEquals(400 * 600 * 4, p.rgba.size)
        // Looking up from low down, the top of the picture is the sky.
        assertEquals(listOf(0xEE, 0xF2, 0xF7), WoodScene.picture(e.boards, e.camera.orbit(0.0, -300.0), 40, 60).rgba.take(3).map { it.toInt() and 0xFF })
    }
}
