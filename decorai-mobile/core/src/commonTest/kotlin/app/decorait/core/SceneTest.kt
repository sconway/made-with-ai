package app.decorait.core

import app.decorait.core.plan.*
import app.decorait.core.wood.BoardMesh
import app.decorait.core.wood.Camera
import app.decorait.core.wood.V3
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin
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

    @Test fun floorsShowTheirPattern() {
        val bare = floor()
        val (a, b) = bare.rooms.map { it.key }
        // Both rooms are 12 by 20 feet, so their planks run down the plan.
        assertTrue(bare.rooms.all { it.long })
        fun seen(finishes: String, inside: Double? = null) = FloorScene(floor(item("shower"), finishes), inside = inside).let { it to it.seen(it.fit(400.0, 400.0)).mesh }
        assertEquals(emptyList(), seen("{}").second.covers.map { it.id })

        val (scene, mesh) = seen("""{"$a":{"floor":"walnut"},"$b":{"floor":"slate"}}""")
        assertEquals(setOf("walnut", "slate"), mesh.covers.map { it.id }.toSet())
        // One after the other between what's solid and the glass, which is still last.
        assertEquals(mesh.solid, mesh.covers[0].from)
        assertEquals(mesh.covers[1].from, mesh.covers[0].from + mesh.covers[0].count)
        assertEquals(2 * 36, mesh.count - mesh.glass)
        for (c in mesh.covers) {
            val (wide, deep) = if (c.id == "walnut") 8.0 to 4.0 else 8.0 to 8.0
            val at = mesh.points(c.from, c.from + c.count)
            for (p in at) {
                assertEquals(0f, p[1])
                assertEquals((p[2] / 4 + scene.origin.y) / wide, p[6].toDouble(), 1e-4)
                assertEquals((p[0] / 4 + scene.origin.x) / deep, p[7].toDouble(), 1e-4)
            }
            // All of the room, once.
            val area = at.chunked(3).sumOf { (p, q, r) -> abs((q[0] - p[0]) * (r[2] - p[2]) - (q[2] - p[2]) * (r[0] - p[0])) / 32.0 }
            assertEquals(Floor.area(bare.rooms[if (c.id == "walnut") 0 else 1].points).let(::abs), area, 0.01)
        }
        // Two rooms with the same floor share its picture.
        assertEquals(listOf("oak"), seen("""{"$a":{"floor":"oak"},"$b":{"floor":"oak"}}""", inside = 0.0).second.covers.map { it.id })
    }

    private fun BoardMesh.Sun.see(p: List<Float>) = List(3) { r -> matrix[r] * p[0] + matrix[4 + r] * p[1] + matrix[8 + r] * p[2] + matrix[12 + r] }
    private fun BoardMesh.Sun.at(i: Int) = List(BoardMesh.Sun.STRIDE) { corners[i * BoardMesh.Sun.STRIDE + it] }

    /** How much of the sun reaches a corner, with straight lines instead of a picture. */
    private fun BoardMesh.reached(i: Int, dx: Float = 0f, dy: Float = 0f): Boolean {
        val sun = sun!!
        val (x, y, far) = sun.at(i).subList(3, 6).let { (x, y, z) -> listOf(x + dx, y + dy, z) }
        return (sun.from until solid step 3).none { t ->
            val (a, b, c) = List(3) { sun.see(points(t + it, t + it + 1)[0]) }
            fun side(p: List<Float>, q: List<Float>) = (q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0])
            val (u, v, w) = listOf(side(b, c), side(c, a), side(a, b))
            val all = u + v + w
            abs(all) > 1e-9 && u / all >= 0 && v / all >= 0 && w / all >= 0 && (u * a[2] + v * b[2] + w * c[2]) / all < far
        }
    }

    @Test fun theSunSeesAllThatCastsAShadow() {
        val dressed = floor(item("shower") + "," + item("dining-table").replace("\"x\":100", "\"x\":-300"), """{"${floor().rooms[0].key}":{"floor":"oak"}}""")
        for (scene in listOf(FloorScene(dressed), FloorScene(listOf(dressed, dressed)), FloorScene(dressed, inside = 0.0))) {
            val mesh = scene.seen(scene.fit(400.0, 400.0)).mesh
            val sun = mesh.sun!!
            assertEquals(mesh.count * BoardMesh.Sun.STRIDE, sun.corners.size)
            val at = mesh.points()
            for (i in sun.from until mesh.count) {
                val seen = sun.see(at[i])
                assertTrue(seen.all { it in 0f..1f }, "$i $seen")
                // Never lighter out of the sun.
                assertTrue((0..2).all { sun.at(i)[it] <= at[i][3 + it] + 1e-6 })
                // What the sun can shine on looks from a hair nearer to it, and no farther off than that.
                if ((0..2).all { sun.at(i)[it] > at[i][3 + it] - 1e-6 }) continue
                val look = sun.at(i).subList(3, 6)
                assertTrue(look[2] < seen[2] && seen[2] - look[2] < 0.02 && abs(look[0] - seen[0]) < 0.01 && abs(look[1] - seen[1]) < 0.01, "$i $seen $look")
            }
        }
    }

    @Test fun thingsStandInTheirOwnShadow() {
        // One room with a table in the middle and nothing else in the way.
        val scene = FloorScene(floor(item("dining-table").replace("\"x\":100,\"y\":100", "\"x\":200,\"y\":400"), """{"${floor().rooms[0].key}":{"floor":"oak"}}"""))
        val mesh = scene.seen(scene.fit(400.0, 400.0)).mesh
        val at = mesh.points()
        // The top of the table is in the sun, and under it, on the floor, the feet of its legs are not.
        val table = (mesh.sun!!.from until mesh.solid).filter { i -> (at[i][0] / 4 + scene.origin.x) in 3.9..7.1 && (at[i][2] / 4 + scene.origin.y) in 7.9..11.1 }
        val high = table.maxOf { at[it][1] }
        assertTrue(high / 4 in 2.0..3.0)
        val top = table.filter { i -> at[i][1] == high && mesh.sun!!.at(i)[0] < at[i][3] - 0.05 }
        assertTrue(top.isNotEmpty() && top.all { mesh.reached(it) })
    }

    @Test fun theSunComesInAtTheWindows() {
        val plan = Plan().also { assertTrue(it.restore(Json.parseToJsonElement("""{"corners":[{"id":"a","x":0,"y":0},{"id":"b","x":600,"y":0},{"id":"c","x":600,"y":600},{"id":"d","x":0,"y":600}],
            "walls":[{"id":"1","startId":"a","endId":"b","openings":[]},{"id":"2","startId":"b","endId":"c","openings":[]},{"id":"3","startId":"c","endId":"d","openings":[]},{"id":"4","startId":"d","endId":"a","openings":[{"id":"o","type":"window","position":0.5,"width":200}]}],"furniture":[]}""").jsonObject)) }.let { Floor.of(it, it.wallThickness) }
        val inside = FloorScene(plan, inside = 0.0).let { it.seen(it.fit(400.0, 400.0)).mesh }
        val above = FloorScene(plan).let { it.seen(it.fit(400.0, 400.0)).mesh }
        // Its pane lets the sun through from inside only: the ground's six corners and the pane come before what casts a shadow.
        assertEquals(6 + 36, inside.sun!!.from)
        assertEquals(0, above.sun!!.from)
        // Under the ceiling, all of the floor's corners are in the shade.
        val low = (inside.sun!!.from until inside.solid).filter { i -> inside.points(i, i + 1)[0].let { p -> p[1] == 0f && abs(p[0]) == 24f && abs(p[2]) == 24f && inside.sun!!.at(i)[0] < p[3] - 0.01 } }
        assertTrue(low.isNotEmpty() && low.none { inside.reached(it) })
        // Nor does any leak in along the ceiling, where a blurred shadow looks a little to every side.
        val sun = inside.sun!!
        val seen = List(inside.count) { inside.points(it, it + 1)[0] }
        val high = (sun.from until inside.solid).filter { i -> seen[i][1] == plan.ceiling.toFloat() * 4 && abs(seen[i][0]) < 24f && abs(seen[i][2]) < 24f && sun.at(i)[0] < seen[i][3] - 0.01 }
        assertTrue(high.isNotEmpty())
        val by = 4f / BoardMesh.Sun.SIDE
        for (i in high) for (dx in listOf(-by, 0f, by)) for (dy in listOf(-by, 0f, by)) assertTrue(inside.reached(i, dx, dy).not(), "$i $dx $dy ${seen[i]}")
    }

    /** A room 20 feet square, or two with a wall across at 10 feet down, and stairs 3 by 8 in it. */
    private fun landing(x: Double, y: Double, turned: Double = 0.0, down: Boolean = false, wall: Boolean = false, more: List<Floor.Piece> = emptyList()): Pair<Walker, Floor.Piece> {
        fun box(top: Double, bottom: Double) = listOf(Pt(0.0, top), Pt(20.0, top), Pt(20.0, bottom), Pt(0.0, bottom))
        fun side(a: Pt, b: Pt) = Floor.Side(a, b, 0.5, emptyList())
        val rooms = if (wall) listOf(box(0.0, 10.0), box(10.0, 20.0)) else listOf(box(0.0, 20.0))
        val flight = Floor.Piece(Plan.STAIRS, x, y, 3.0, 8.0, turned, down)
        val around = box(0.0, 20.0).let { c -> c.indices.map { side(c[it], c[(it + 1) % 4]) } }
        return Walker(Floor(rooms.mapIndexed { i, r -> Floor.Space("$i", "", r) }, around + if (wall) listOf(side(Pt(0.0, 10.0), Pt(20.0, 10.0))) else emptyList(), listOf(flight) + more)) to flight
    }

    @Test fun stairsAreTakenTheWayTheyPoint() {
        for (turned in listOf(0.0, 90.0, 180.0, 270.0)) for (down in listOf(false, true)) {
            val (w, f) = landing(10.0, 10.0, turned, down)
            // Unturned they go up the plan.
            val way = rotated(Pt(0.0, -1.0), Pt(0.0, 0.0), turned)
            val off = w.off(f)!!
            val foot = w.foot(f)!!
            assertEquals(5.2, (off.at.x - 10) * way.x + (off.at.y - 10) * way.y, 1e-6, "$turned $down")
            assertEquals(-5.2, (foot.x - 10) * way.x + (foot.y - 10) * way.y, 1e-6, "$turned $down")
            assertEquals(1.0, cos(off.turn) * way.x + sin(off.turn) * way.y, 1e-9)
        }
    }

    @Test fun stairsThatEndAtAWallAreLeftToOneSide() {
        // Against the wall at the top of the plan, and then with a wall between them and the next room.
        for (wall in listOf(false, true)) {
            val (w, f) = landing(10.0, if (wall) 14.3 else 4.3, wall = wall)
            val off = w.off(f)!!
            assertEquals(2.3, abs(off.at.x - 10), 1e-6)
            assertEquals(1.0, abs(cos(off.turn)), 1e-9)
            assertEquals(if (wall) "1" else "0", w.roomAt(off.at)!!.key)
            assertEquals(off.at, w.stand(off.at))
        }
        // In a corner there's one side left.
        val (corner, f) = landing(1.8, 4.3)
        assertTrue(corner.off(f)!!.at.x > 3.3)
        // Shut in on every side, they still get to the room it's in.
        val (shut, g) = landing(1.8, 4.3, more = listOf(Floor.Piece("wardrobe", 5.5, 4.0, 4.0, 8.0, 0.0)))
        assertEquals("0", shut.roomAt(shut.off(g)!!.at)!!.key)
    }

    /** A room 24 by 20 feet, with stairs down 3 by 8 in the middle of it. */
    private fun cellar(turned: Double = 0.0, finish: String? = null, x: Double = 12.0, more: List<Floor.Piece> = emptyList()): Floor {
        val room = listOf(Pt(0.0, 0.0), Pt(24.0, 0.0), Pt(24.0, 20.0), Pt(0.0, 20.0))
        return Floor(listOf(Floor.Space("r", "", room, Finish(PlanCatalog.floors.find { it.id == finish }))), room.indices.map { Floor.Side(room[it], room[(it + 1) % 4], 0.5, emptyList()) }, listOf(Floor.Piece(Plan.STAIRS, x, 10.0, 3.0, 8.0, turned, down = true)) + more)
    }

    @Test fun stairsDownGoThroughTheFloor() {
        for (finish in listOf(null, "oak")) for (turned in listOf(0.0, 90.0, 180.0, 30.0)) for (inside in listOf(null, 0.0, 9.0)) {
            val scene = FloorScene(cellar(turned, finish), inside = inside, depth = 10.0)
            // Straight down on it from a little under the ceiling.
            val way = rotated(Pt(0.0, -1.0), Pt(0.0, 0.0), turned)
            fun seen(along: Double, across: Double = 0.0): V {
                val at = Pt(12 + way.x * along - way.y * across, 10 + way.y * along + way.x * across)
                val eye = V3((at.x - scene.origin.x) * 4, 28.0, (at.y - scene.origin.y) * 4)
                return scene.hit(Camera.from(eye, 0.3, -PI / 2 + 0.001, 100.0, 100.0, 0.5), 50.0, 50.0)!!
            }
            // From level with the floor at its start, a step at a time, nearly to the floor below.
            val steps = List(9) { seen(-3.5 + 7.0 * it / 8) .z }
            assertEquals(0.0, steps.first(), 1e-3, "$finish $turned $inside")
            assertTrue(steps.zipWithNext().all { (a, b) -> b < a - 0.5 }, "$steps")
            assertEquals(-10.0 * 8 / 9, steps.last(), 1e-3)
            // And the floor is whole all around it.
            for ((along, across) in listOf(-4.2 to 0.0, 4.2 to 0.0, 0.0 to 1.7, 0.0 to -1.7)) assertEquals(0.0, seen(along, across).z, 1e-3)
            // A tap on any of them is one on the stairs.
            val walker = Walker(cellar(turned, finish))
            for (d in listOf(-3.0, 0.0, 3.5)) assertNotNull(walker.flightAt(seen(d)))
        }
    }

    @Test fun nothingUnderTheFloorShowsPastItsEdge() {
        // The stairs are by the front wall, seen from low down in front, where they'd hang in the air under the house.
        val floor = cellar(turned = 90.0).let { f -> Floor(f.rooms, f.walls, listOf(Floor.Piece(Plan.STAIRS, 12.0, 18.2, 3.0, 8.0, 90.0, down = true))) }
        val scene = FloorScene(floor)
        for (down in listOf(0.4, 0.9, 1.3, 1.5)) for (round in listOf(0.0, 0.6, -0.6, 2.0, PI)) {
            val camera = scene.fit(400.0, 600.0).copy(down = down, round = round)
            val mesh = scene.seen(camera).mesh
            val at = mesh.points()
            // Each triangle as a corner and the two sides from it, in plain numbers: there are millions of looks at them.
            val sides = DoubleArray(mesh.count / 3 * 9)
            for (i in 0 until mesh.count) for (k in 0..2) sides[i * 3 + k] = at[i][k].toDouble() - if (i % 3 == 0) 0.0 else at[i - i % 3][k].toDouble()
            var under = 0
            for (x in 5 until 400 step 12) for (y in 5 until 600 step 12) {
                val ray = camera.ray(x.toDouble(), y.toDouble())
                val (fx, fy, fz) = ray.from.let { Triple(it.x, it.y, it.z) }
                val (wx, wy, wz) = ray.way.let { Triple(it.x, it.y, it.z) }
                var near = Double.POSITIVE_INFINITY
                var first = -1
                for (i in sides.indices step 9) {
                    val ux = sides[i + 3]; val uy = sides[i + 4]; val uz = sides[i + 5]
                    val vx = sides[i + 6]; val vy = sides[i + 7]; val vz = sides[i + 8]
                    val nx = wy * vz - wz * vy; val ny = wz * vx - wx * vz; val nz = wx * vy - wy * vx
                    val d = ux * nx + uy * ny + uz * nz
                    if (abs(d) < 1e-12) continue
                    val tx = fx - sides[i]; val ty = fy - sides[i + 1]; val tz = fz - sides[i + 2]
                    val s = (tx * nx + ty * ny + tz * nz) / d
                    if (s < 0 || s > 1) continue
                    val mx = ty * uz - tz * uy; val my = tz * ux - tx * uz; val mz = tx * uy - ty * ux
                    val t = (wx * mx + wy * my + wz * mz) / d
                    val far = (vx * mx + vy * my + vz * mz) / d
                    if (t >= 0 && s + t <= 1 && far > 0 && far < near) { near = far; first = i / 3 }
                }
                if (first < 0 || ray.at(near).y > -0.01) continue
                // What's seen under the floor is seen through the opening, or is the color of the page.
                val through = ray.at(-ray.from.y / ray.way.y).let { Pt(it.x / 4 + scene.origin.x, it.z / 4 + scene.origin.y) }
                val open = abs(through.x - 12) < 4.02 && abs(through.y - 18.2) < 1.52
                val page = at[first].subList(3, 6).zip(listOf(0xEE, 0xF2, 0xF7)).all { (c, p) -> abs(c - p / 255f) < 1e-6 }
                assertTrue(open || page, "$down $round $x $y")
                if (open && !page) under += 1
            }
            if (down < 1) assertTrue(under > 0, "$down $round")
        }
    }

    @Test fun stairsDownWithNoRoomToOpenStayAPatch() {
        // Half out of the room, or across another flight, the floor stays shut there.
        FloorScene.run {
            assertEquals(1, cellar().openings().size)
            assertEquals(0, cellar(x = 0.5).openings().size)
            assertEquals(1, cellar(more = listOf(Floor.Piece(Plan.STAIRS, 13.0, 10.0, 3.0, 8.0, 0.0, down = true))).openings().size)
            // Those up don't open the floor they start on.
            assertEquals(0, landing(10.0, 10.0).let { (_, f) -> Floor(cellar().rooms, emptyList(), listOf(f)).openings().size })
        }
        val scene = FloorScene(cellar(x = 0.5))
        assertTrue(scene.seen(scene.fit(400.0, 400.0)).mesh.points().all { it[1] >= 0f })
    }

    @Test fun aTapOnTheStairsIsNotOneBesideThem() {
        val (w, f) = landing(10.0, 10.0)
        assertSame(f, w.flightAt(V(10.0, 13.5, 0.5)))
        assertSame(f, w.flightAt(V(8.5, 7.0, 3.0)))
        for (at in listOf(V(10.0, 13.9, 6.0), V(8.0, 10.0, 0.0), V(10.0, 15.0, 0.0), V(10.0, 10.0, 8.5))) assertNull(w.flightAt(at), "${at.x} ${at.y} ${at.z}")
        // Those down are a dark opening in the floor.
        val (low, g) = landing(10.0, 10.0, down = true)
        assertSame(g, low.flightAt(V(10.0, 10.0, 0.03)))
        assertNull(low.flightAt(V(10.0, 10.0, 1.0)))
        assertFalse(Walker(floor()).hasStairs)
    }

    @Test fun floorPicturesSuitTheChip() {
        for (f in PlanCatalog.floors) {
            val p = BoardMesh.Cover(f, 0, 3).picture()
            for (side in listOf(p.width, p.height)) assertTrue(side in 64..1024 && side and (side - 1) == 0, "${f.id} $side")
            assertEquals(p.width * p.height * 4, p.rgba.size)
            // Not one flat color.
            assertTrue((0 until p.width * p.height).map { p.rgba[it * 4] }.toSet().size > 2, f.id)
        }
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
            // Stairs down from the lowest floor are a dark patch there, and steps through the floor here.
            val down = FloorScene.run { floors[0].openings() }
            fun steps(p: List<Double>) = p[2] < 3.1 && down.any { f -> rotated(Pt(p[0] / 100, p[1] / 100), Pt(f.x, f.y), -f.rotation).let { abs(it.x - f.x) < f.w / 2 + 0.06 && abs(it.y - f.y) < f.h / 2 + 0.06 } }
            want.filterNot(::steps).forEach { p -> assertTrue(got.any { close(p, it) }, "$i: the web has a corner at $p") }
            got.filterNot(::steps).forEach { p -> assertTrue(want.any { close(p, it) }, "$i: the web has no corner at $p") }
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

    @Test fun walkingIsAsOnTheWeb() {
        val rows = Json.parseToJsonElement(CURVE_VECTORS).jsonObject.getValue("floors").jsonObject.getValue("walks").jsonArray.map { it.jsonObject }
        assertTrue(rows.size > 14)
        var all = 0
        var same = 0
        for ((i, row) in rows.withIndex()) {
            val floor = Plan().also { assertTrue(it.restore(row.getValue("state").jsonObject)) }.let { Floor.of(it, it.wallThickness) }
            val walker = Walker(floor)
            assertEquals(row.getValue("boxes").jsonPrimitive.int, walker.blocks.size, "$i")
            assertEquals(row.getValue("names").jsonArray.map { n -> n.jsonArray.map { it.jsonPrimitive.content }.let { it[0] to it[1] } }.toSet(), walker.rooms.toSet(), "$i")
            for (p in row.getValue("places").jsonArray.map { it.jsonObject }) {
                val key = p.getValue("key").jsonPrimitive.content
                val (x, y, turn) = p.getValue("in").jsonArray.map { it.jsonPrimitive.double }
                val got = walker.wayIn(walker.room(key)!!)
                all++
                if (abs(got.at.x - x) < 0.001 && abs(got.at.y - y) < 0.001 && kotlin.math.cos(got.turn - turn) > 0.999999) { same++; continue }
                // The corners of a square room are as far from its middle as each other, so either will do.
                val points = walker.room(key)!!.points
                val middle = Walker.middleOf(points)
                fun corner(p: Pt) = points.minBy { distance(it, p) }
                assertTrue(corner(got.at) != corner(Pt(x, y)), "$i $key: $got, not $x $y $turn")
                assertEquals(distance(corner(Pt(x, y)), middle), distance(corner(got.at), middle), 1e-6, "$i $key: $got, not $x $y $turn")
            }
            for (s in row.getValue("steps").jsonArray.map { it.jsonArray }) {
                fun n(k: Int) = s[k].jsonPrimitive.double
                val to = walker.walk(Pt(n(0), n(1)), n(2), n(3))
                assertTrue(distance(to, Pt(n(4), n(5))) < 0.001, "$i: $to, not ${s[4]} ${s[5]}")
                assertEquals(s[6].jsonPrimitive.content, walker.roomAt(to)?.key ?: "", "$i")
                val stands = walker.stand(Pt(n(7), n(8)))
                assertEquals(s.size > 9, stands != null, "$i: $s")
                if (stands != null) assertTrue(distance(stands, Pt(n(9), n(10))) < 0.001, "$i: $stands")
            }
        }
        assertTrue(same >= all * 0.7, "$same of $all")
    }

    @Test fun someonesOwnViewIsToldAsOnTheWeb() {
        val rows = Json.parseToJsonElement(CURVE_VECTORS).jsonObject.getValue("floors").jsonObject.getValue("walks").jsonArray.map { it.jsonObject }
        for ((i, row) in rows.withIndex()) {
            val floor = Plan().also { assertTrue(it.restore(row.getValue("state").jsonObject)) }.let { Floor.of(it, it.wallThickness) }
            for (o in row.getValue("own").jsonArray.map { it.jsonObject }) {
                val (x, y, turn, tilt, eye) = o.getValue("at").jsonArray.map { it.jsonPrimitive.double }
                val fov = o.getValue("at").jsonArray[5].jsonPrimitive.double
                val room = floor.rooms.single { it.key == o.getValue("room").jsonPrimitive.content }
                assertEquals(o.getValue("said").jsonPrimitive.content, RoomViews.brief(floor, room, RoomView.of(Person(Pt(x, y), turn, tilt), eye, kotlin.math.tan(fov * PI / 360))), "$i ${o.getValue("at")}")
            }
        }
    }

    /** The picture sent for a render is of what's on screen: every point is where the walk has it. */
    @Test fun aRenderSeesWhatTheWalkDoes() {
        val floor = floor(item("sofa"))
        val scene = FloorScene(floor, inside = 0.0)
        for ((k, p) in listOf(Person(Pt(6.0, 15.0), -PI / 2, 0.0), Person(Pt(3.0, 12.0), -0.9, -0.4), Person(Pt(9.0, 6.0), 2.2, 0.5), Person(Pt(9.0, 16.0), 3.5, -0.8)).withIndex()) {
            val camera = scene.from(p, 1152.0, 768.0)
            val view = RoomView.of(p, scene.eyeLevel, camera.lensTan * 1.5)
            var seen = 0
            for (x in 0..12 step 3) for (y in 0..20 step 4) for (z in listOf(0.0, 3.0, 8.0)) {
                val on = camera.see(V3((x - scene.origin.x) * 4, z * 4, (y - scene.origin.y) * 4)) ?: continue
                val d = V(x.toDouble(), y.toDouble(), z) - view.eye
                val deep = d.dot(view.ahead)
                if (deep < 0.2) continue
                val lens = 576 / kotlin.math.tan(view.fov * PI / 360)
                assertEquals(on.first, 576 + d.dot(view.right) / deep * lens, 1e-6, "$k $x $y $z")
                assertEquals(on.second, 384 - d.dot(view.up) / deep * lens, 1e-6, "$k $x $y $z")
                seen++
            }
            assertTrue(seen > 5, "$k")
        }
    }

    @Test fun fromInside() {
        val floor = floor(item("sofa"))
        val scene = FloorScene(floor, inside = 0.0)
        val eye = scene.from(Person(Pt(6.0, 15.0), -PI / 2, 0.0), 400.0, 600.0)
        assertEquals(5.25, eye.eye.y / FloorScene.FOOT, 1e-6)
        // Straight ahead is up the plan, with right to the right.
        val ahead = eye.see(V3((6 - scene.origin.x) * 4, eye.eye.y, (2 - scene.origin.y) * 4))!!
        assertTrue(abs(ahead.first - 200) < 1e-6 && abs(ahead.second - 300) < 1e-6)
        assertTrue(eye.see(V3((9 - scene.origin.x) * 4, eye.eye.y, (2 - scene.origin.y) * 4))!!.first > 200)
        // The wall opposite, the floor in front, the ceiling, and a sofa in the way.
        val wall = scene.hit(eye, 200.0, 300.0)!!
        assertTrue(wall.y in 0.0..0.5 && abs(wall.x - 6) < 0.01 && abs(wall.z - 5.25) < 0.01, "$wall")
        val down = scene.from(Person(Pt(6.0, 15.0), -PI / 2, -0.8), 400.0, 600.0)
        assertEquals(0.0, scene.hit(down, 200.0, 300.0)!!.z, 0.01)
        assertEquals(floor.ceiling, scene.hit(scene.from(Person(Pt(6.0, 15.0), -PI / 2, 1.2), 400.0, 600.0), 200.0, 300.0)!!.z, 0.01)
        assertTrue(scene.hit(scene.from(Person(Pt(3.5, 9.0), -PI / 2, -0.7), 400.0, 600.0), 200.0, 300.0)!!.z > 0.2)
        // Nothing is cut down, whichever way they look, and the ground outside isn't somewhere to go.
        assertEquals(scene.seen(eye).mesh.count, scene.seen(scene.from(Person(Pt(6.0, 15.0), 1.0), 400.0, 600.0)).mesh.count)
        assertNull(scene.hit(scene.from(Person(Pt(6.0, 30.0), PI / 2, -0.5), 400.0, 600.0), 200.0, 300.0))
        // A door they're standing in isn't drawn, so it isn't what they tap.
        val doorway = Plan().also { assertTrue(it.restore(Json.parseToJsonElement("""{"corners":[{"id":"a","x":0,"y":0},{"id":"b","x":600,"y":0},{"id":"c","x":600,"y":500},{"id":"d","x":0,"y":500}],
            "walls":[{"id":"1","startId":"a","endId":"b","openings":[]},{"id":"2","startId":"b","endId":"c","openings":[]},{"id":"3","startId":"c","endId":"d","openings":[{"id":"o","type":"door","position":0.5,"width":300,"kind":"sliding"}]},{"id":"4","startId":"d","endId":"a","openings":[]}],"furniture":[]}""").jsonObject)) }.let { Floor.of(it, it.wallThickness) }
        val inDoor = FloorScene(doorway, inside = 0.0)
        val seen = inDoor.hit(inDoor.from(Person(Pt(6.0, 9.9), -PI / 2, -0.7), 400.0, 600.0), 200.0, 300.0)!!
        assertTrue(seen.z < 0.01 && seen.y < 5, "${seen.x} ${seen.y} ${seen.z}")
        // From further in the glass is there, and stops a tap.
        assertTrue(inDoor.hit(inDoor.from(Person(Pt(6.0, 8.0), PI / 2, 0.0), 400.0, 600.0), 200.0, 300.0)!!.z > 5)
        // The ground is as far down as the floor is up, and a basement has none to see.
        fun lowest(inside: Double) = FloorScene(floor, inside = inside).let { s -> s.seen(s.from(Person(Pt(6.0, 15.0), 0.0), 400.0, 600.0)).mesh.points().minOf { it[1] } / 4.0 }
        assertEquals(listOf(-0.3, -9.3), listOf(0.0, 9.0).map { (lowest(it) * 10).let { n -> kotlin.math.round(n) / 10 } })
        assertTrue(lowest(-9.0) > -0.2)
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
