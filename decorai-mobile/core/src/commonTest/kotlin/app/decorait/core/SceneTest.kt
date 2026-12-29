package app.decorait.core

import app.decorait.core.plan.*
import app.decorait.core.wood.BoardMesh
import app.decorait.core.wood.Camera
import app.decorait.core.wood.V3
import kotlin.math.abs
import kotlinx.serialization.json.*
import kotlin.math.PI
import kotlin.test.*

/** A floor in 3D, as it's turned. What it's built of is checked against the web in PieceTest and DoorsTest. */
class SceneTest {
    /** 24 by 20 feet, with a wall down the middle. */
    private fun floor(furniture: String = "", finishes: String = "{}") = Plan().also {
        assertTrue(it.restore(Json.parseToJsonElement("""{"corners":[{"id":"a","x":0,"y":0},{"id":"m","x":600,"y":0},{"id":"b","x":1200,"y":0},{"id":"c","x":1200,"y":1000},{"id":"n","x":600,"y":1000},{"id":"d","x":0,"y":1000}],
            "walls":[{"id":"1","startId":"a","endId":"m","openings":[]},{"id":"2","startId":"m","endId":"b","openings":[]},{"id":"3","startId":"b","endId":"c","openings":[]},{"id":"4","startId":"c","endId":"n","openings":[]},{"id":"5","startId":"n","endId":"d","openings":[]},{"id":"6","startId":"d","endId":"a","openings":[]},{"id":"7","startId":"m","endId":"n","openings":[]}],
            "furniture":[$furniture],"roomFinishes":$finishes}""").jsonObject))
    }.let { Floor.of(it, it.wallThickness) }
    private fun item(type: String) = """{"id":"$type","typeId":"$type","name":"$type","x":100,"y":100,"width":150,"height":150,"rotation":0}"""

    private fun BoardMesh.points(from: Int = 0, to: Int = count) = (from until to).map { i -> List(BoardMesh.STRIDE) { corners[i * BoardMesh.STRIDE + it] } }
    /** How high it is along a line across the floor, in feet. */
    private fun BoardMesh.tall(x: ClosedFloatingPointRange<Double>, z: ClosedFloatingPointRange<Double>) = points().filter { it[0] / 4.0 in x && it[2] / 4.0 in z }.maxOf { it[1] } / 4.0

    @Test fun wallsInTheWayAreCutDown() {
        val scene = FloorScene(floor())
        val front = scene.fit(400.0, 600.0)
        val a = scene.seen(front).mesh
        // The front and right walls are low, but not the back and left ones or the one between the rooms.
        val right = 11.5..12.5
        val left = -12.5..-11.5
        val near = 9.5..10.5
        val back = -10.5..-9.5
        assertEquals(0.4, a.tall(right, near), 0.01)
        assertTrue(a.tall(left, back) > 8)
        assertTrue(a.tall(-0.5..0.5, near) > 8)
        // Only another wall in the way makes for other triangles.
        assertSame(a, scene.seen(front.orbit(3.0, 0.0)).mesh)
        assertSame(a, scene.seen(front.zoom(1.3)).mesh)
        val b = scene.seen(front.copy(round = front.round + PI)).mesh
        assertNotSame(a, b)
        assertTrue(b.tall(right, near) > 8)
        assertEquals(0.4, b.tall(left, back), 0.01)
    }

    @Test fun allOfItIsInThePicture() {
        val scene = FloorScene(floor())
        for ((w, h) in listOf(400.0 to 600.0, 900.0 to 400.0, 300.0 to 300.0)) for (round in listOf(null, 0.0, 2.0, 4.0)) {
            val c = scene.fit(w, h, round?.let { Camera(round = it, down = 0.5) })
            val at = scene.seen(c).mesh.points().map { c.see(V3(it[0].toDouble(), it[1].toDouble(), it[2].toDouble()))!! }
            assertTrue(at.all { it.first in 0.0..w && it.second in 0.0..h }, "$w $h $round")
            // And no farther off than it takes.
            assertTrue(maxOf((at.maxOf { it.first } - at.minOf { it.first }) / w, (at.maxOf { it.second } - at.minOf { it.second }) / h) > 0.6, "$w $h $round")
        }
    }

    @Test fun glassIsDrawnLast() {
        val none = FloorScene(floor()).let { it.seen(it.fit(400.0, 400.0)).mesh }
        assertEquals(none.count, none.solid)
        val scene = FloorScene(floor(item("shower")))
        val mesh = scene.seen(scene.fit(400.0, 400.0)).mesh
        assertEquals(2 * 36, mesh.count - mesh.solid) // two sheets of it
        // Not on the workshop's floor, and with no lines around each triangle.
        assertFalse(scene.seen(scene.fit(400.0, 400.0)).ground)
        assertTrue(mesh.points().all { it.subList(6, 10) == listOf(1f, 1f, 2f, 2f) && it.subList(3, 6).all { c -> c in 0f..1f } })
    }

    @Test fun roomsWearTheirFinishes() {
        val plan = floor()
        val key = plan.rooms.first().key
        fun colors(f: Floor) = FloorScene(f).let { it.seen(it.fit(400.0, 400.0)).mesh }.points().map { it.subList(3, 6) }.toSet()
        val plain = colors(plan)
        val dressed = colors(floor(finishes = """{"$key":{"floor":"walnut","wall":"navy"}}"""))
        assertTrue((dressed - plain).size >= 3, "${dressed - plain}")
    }

    @Test fun floorsAreStackedAsOnTheWeb() {
        val rows = Json.parseToJsonElement(CURVE_VECTORS).jsonObject.getValue("floors").jsonObject.getValue("stacks").jsonArray.map { it.jsonObject }
        var open = 0
        for ((i, row) in rows.withIndex()) {
            val floors = row.getValue("states").jsonArray.map { s -> Plan().also { assertTrue(it.restore(s.jsonObject)) }.let { Floor.of(it, it.wallThickness) } }
            val scene = FloorScene(floors)
            // From one side and then the other, each outside wall is seen whole and cut down.
            val at = scene.fit(500.0, 500.0)
            val meshes = listOf(0.0, PI / 2, PI, -PI / 2).map { scene.seen(at.copy(round = at.round + it)).mesh }
            fun BoardMesh.places() = points().map { Triple(it[0] / 4.0 + scene.origin.x, it[2] / 4.0 + scene.origin.y, it[1] / 4.0) }
            val got = meshes.flatMap { it.places() }.map { (x, y, z) -> listOf(x * 100, y * 100, z * 100) }.distinct()
            val want = row.getValue("points").jsonPrimitive.content.split(",").map { p -> p.split(" ").map { it.toDouble() } }
            fun close(a: List<Double>, b: List<Double>) = a.indices.all { abs(a[it] - b[it]) < 1.1 }
            want.forEach { p -> assertTrue(got.any { close(p, it) }, "$i: the web has a corner at $p") }
            got.forEach { p -> assertTrue(want.any { close(p, it) }, "$i: the web has no corner at $p") }
            // The upper floor is all there but for where stairs come up.
            val up = floors[0].ceiling + 1
            val rooms = floors[1].rooms.sumOf { abs(Floor.area(it.points)) }
            val holes = FloorScene.run { floors[1].wells(floors[0]) }.filter { w -> floors[1].rooms.any { r -> w.all { inside(it, r.points) } } }
            val wells = holes.sumOf { abs(Floor.area(it)) }
            // The top step is as high as the floor it comes up to, but not its color.
            val laid = meshes[0].places().chunked(3).zip(meshes[0].points().chunked(3)).filter { (t, _) -> t.all { abs(it.third - up) < 0.001 } }.groupBy({ (_, p) -> p[0].subList(3, 6) }, { (t, _) -> t })
                .values.map { it.sumOf { (a, b, c) -> abs((b.first - a.first) * (c.second - a.second) - (b.second - a.second) * (c.first - a.first)) / 2 } }
            if (wells > 0) open++
            assertEquals(rooms - wells, laid.max(), 0.05, "$i")
        }
        assertTrue(open > 6, "$open")
    }

    @Test fun holesAreCutOutOfAnyShape() {
        val random = kotlin.random.Random(7)
        fun area(t: List<Triple<Pt, Pt, Pt>>) = t.sumOf { (a, b, c) -> abs(Floor.area(listOf(a, b, c))) }
        fun box(x: Double, y: Double, w: Double, h: Double, turned: Double) = listOf(Pt(x, y), Pt(x + w, y), Pt(x + w, y + h), Pt(x, y + h)).map { rotated(it, Pt(x + w / 2, y + h / 2), turned) }
        val shapes = listOf(
            box(0.0, 0.0, 40.0, 30.0, 0.0),
            listOf(Pt(0.0, 0.0), Pt(40.0, 0.0), Pt(40.0, 12.0), Pt(24.0, 12.0), Pt(24.0, 30.0), Pt(0.0, 30.0)),
            List(24) { i -> (i * PI / 12).let { Pt(20 + 20 * kotlin.math.cos(it), 15 + 15 * kotlin.math.sin(it)) } },
        )
        repeat(300) { n ->
            val shape = shapes[n % 3].let { if (n % 2 == 0) it else it.reversed() }
            val holes = listOf(box(5.0 + random.nextInt(4), 8.0 + random.nextInt(3), 3.0, 7.0, random.nextInt(4) * 45.0), box(15.0 + random.nextInt(3), 8.0, 4.0, 3.0, random.nextInt(8) * 22.5), box(15.0, 14.0 + random.nextInt(2), 5.0, 4.0, 0.0)).take(1 + n % 3)
            val cut = RoomGuide.triangles(FloorScene.opened(shape, holes))
            assertEquals(abs(Floor.area(shape)) - holes.sumOf { abs(Floor.area(it)) }, area(cut), 1e-6, "$n")
            // None of it is over a hole.
            for ((a, b, c) in cut) if (abs(Floor.area(listOf(a, b, c))) > 1e-6) Pt((a.x + b.x + c.x) / 3, (a.y + b.y + c.y) / 3).let { p -> assertTrue(holes.none { inside(p, it) }, "$n") }
        }
    }

    @Test fun aHouseIsInThePictureFromLowerDown() {
        val one = floor()
        val single = FloorScene(one).fit(400.0, 600.0)
        val house = FloorScene(listOf(one, one, one))
        val c = house.fit(400.0, 600.0)
        assertTrue(c.down > single.down && c.away > single.away)
        assertTrue(house.seen(c).mesh.points().map { c.see(V3(it[0].toDouble(), it[1].toDouble(), it[2].toDouble()))!! }.all { it.first in 0.0..400.0 && it.second in 0.0..600.0 })
    }

    @Test fun nothingThereIsNoTrouble() {
        val scene = FloorScene(Plan().let { Floor.of(it, it.wallThickness) })
        assertTrue(scene.empty)
        assertEquals(0, scene.seen(scene.fit(0.0, 0.0)).mesh.count)
    }
}
