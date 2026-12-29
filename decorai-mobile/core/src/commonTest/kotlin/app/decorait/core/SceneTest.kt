package app.decorait.core

import app.decorait.core.plan.*
import app.decorait.core.wood.BoardMesh
import app.decorait.core.wood.Camera
import app.decorait.core.wood.V3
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

    @Test fun nothingThereIsNoTrouble() {
        val scene = FloorScene(Plan().let { Floor.of(it, it.wallThickness) })
        assertTrue(scene.empty)
        assertEquals(0, scene.seen(scene.fit(0.0, 0.0)).mesh.count)
    }
}
