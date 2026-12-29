package app.decorait.core

import app.decorait.core.image.Pixels
import app.decorait.core.plan.*
import kotlinx.serialization.json.*
import kotlin.test.*

/** The furniture is the web app's: its shapes in 3D, what feng shui makes of it, and what's said of a room. */
class PieceTest {
    private val web = Json.parseToJsonElement(PIECE_VECTORS).jsonObject
    private fun JsonElement.list() = jsonArray.toList()
    private fun JsonObject.num(k: String) = getValue(k).jsonPrimitive.double
    private fun JsonObject.str(k: String) = getValue(k).jsonPrimitive.content
    private val rooms = web.getValue("rooms").list().map { it.jsonObject }
    private fun JsonObject.plan() = Plan().also { assertTrue(it.restore(getValue("state").jsonObject)) }

    @Test fun everyPieceHasTheSameShape() {
        val rows = web.getValue("shapes").list().map { it.jsonObject }
        assertTrue(rows.map { it.str("typeId") }.toSet().containsAll(PlanCatalog.furniture.map { it.id }))
        for (row in rows) {
            val f = Floor.Piece(row.str("typeId"), row.num("cx"), row.num("cy"), row.num("w"), row.num("h"), row.num("rotation"), row["direction"]?.jsonPrimitive?.content == "down")
            if (!f.down) assertEquals(row.str("name"), RoomViews.furnitureName(f))
            for ((key, open) in listOf("solids" to false, "open" to true)) {
                val want = row.getValue(key).list().map { it.jsonArray }
                val got = Solids.of(f, open = open)
                assertEquals(want.size, got.size, f.type)
                want.zip(got) { w, g ->
                    val at = rotated(Pt(f.x + g.x, f.y + g.y), Pt(f.x, f.y), f.rotation)
                    listOf(at.x, at.y, g.w, g.d, (g.low + g.high) / 2, g.high - g.low, g.color.toDouble()).forEachIndexed { i, v -> assertEquals(w[i].jsonPrimitive.double, v, 1e-5, "${f.type} $w") }
                    assertEquals(w[7].jsonPrimitive.boolean to w[8].jsonPrimitive.boolean, g.round to g.clear, f.type)
                    assertEquals(w.size > 9, g.ball, f.type)
                }
            }
        }
    }

    @Test fun roomsOfAnyFurnitureHaveTheSameFengShui() = rooms.forEachIndexed { i, row ->
        val plan = row.plan()
        val rules = PlanFengShui(plan, plan.wallThickness)
        val got = rules.report()
        assertEquals(row.getValue("advice").list().map { a -> a.jsonArray.map { it.jsonPrimitive.content } }, got.advice.map { listOf(it.name, it.principle, it.text, it.priority) }, "$i")
        assertEquals(row.num("score").toInt(), got.score, "$i")
        sameBetter(row.getValue("better"), rules.better(), "$i")
    }

    @Test fun rugsGoWithWhatStandsOnThem() {
        var moved = 0
        for (row in rooms) {
            val plan = row.plan()
            val better = PlanFengShui(plan, plan.wallThickness).better() ?: continue
            for (rug in plan.furniture.filter { it.typeId == "area-rug" || it.typeId == "round-rug" }) if (better.places.first { it.id == rug.id }.let { it.x != rug.x || it.y != rug.y }) moved++
        }
        assertTrue(moved >= 20, "$moved")
    }

    @Test fun aSuggestionIsTheSameWhereverThePlanIs() = rooms.forEachIndexed { i, row ->
        fun at(dx: Double, dy: Double) = row.plan().let { plan ->
            for (c in plan.corners) { c.x += dx; c.y += dy }
            for (f in plan.furniture) { f.x += dx; f.y += dy }
            PlanFengShui(plan, plan.wallThickness).better()?.places.orEmpty().flatMap { listOf(it.x - dx, it.y - dy, it.rotation) }
        }
        val here = at(0.0, 0.0)
        for ((dx, dy) in listOf(37.3 to -12.9, 1003.7 to 411.7)) at(dx, dy).let { there -> assertEquals(here.size, there.size, "$i"); here.zip(there) { a, b -> assertEquals(a, b, 1e-6, "$i") } }
    }

    @Test fun onlyWhatIsInThePictureIsSaid() {
        var said = 0
        rooms.forEachIndexed { i, row ->
            val shown = row.getValue("shown").list().map { it.jsonPrimitive.content }
            val plan = row.plan().apply { furniture = furniture.filter { it.id in shown } }
            val floor = Floor.of(plan, plan.wallThickness)
            val got = floor.rooms.flatMap { r -> RoomViews.views(floor, r).map { "${it.label}: ${RoomViews.brief(floor, r, it)}" } }
            assertEquals(row.getValue("views").list().map { it.jsonPrimitive.content }.sorted().joinToString("\n"), got.sorted().joinToString("\n"), "$i")
            said += got.size
        }
        assertTrue(said > 200)
    }

    private fun item(type: String, x: Double, y: Double, w: Double, h: Double) = """{"id":"$type","typeId":"$type","name":"$type","x":$x,"y":$y,"width":$w,"height":$h,"rotation":0}"""
    private fun room(vararg furniture: String) = """{"corners":[{"id":"a","x":0,"y":0},{"id":"b","x":600,"y":0},{"id":"c","x":600,"y":500},{"id":"d","x":0,"y":500}],"walls":[{"id":"t","startId":"a","endId":"b","openings":[]},{"id":"r","startId":"b","endId":"c","openings":[]},{"id":"f","startId":"c","endId":"d","openings":[]},{"id":"l","startId":"d","endId":"a","openings":[]}],"furniture":[${furniture.joinToString()}]}"""

    @Test fun rugsLieUnderTheRest() {
        val e = PlanEditor().apply { setView(700.0, 600.0); open(Json.parseToJsonElement(room(item("sofa", 200.0, 200.0, 200.0, 100.0), item("area-rug", 100.0, 100.0, 400.0, 300.0))).jsonObject) }
        fun tap(x: Double, y: Double) { val a = x * e.zoom + e.panX; val b = y * e.zoom + e.panY; e.press(a, b); e.lift(a, b) }
        tap(300.0, 250.0)
        assertTrue(e.isPicked("sofa") && !e.isPicked("area-rug"))
        tap(120.0, 120.0)
        assertTrue(e.isPicked("area-rug"))
        assertEquals(listOf("area-rug", "sofa"), e.plan.furniture.layered().map { it.id })
    }

    @Test fun glassIsSeenThrough() {
        fun guide(vararg items: String): Pixels {
            val plan = Plan().also { it.restore(Json.parseToJsonElement(room(*items)).jsonObject) }
            val floor = Floor.of(plan, plan.wallThickness)
            return RoomGuide(floor, floor.rooms.single(), RoomView("v", Pt(6.0, 9.0), Pt(6.0, 0.0), 80.0, "From here"), 90, 60).draw()
        }
        // Low and left of the middle, through the glass to what's behind it.
        fun Pixels.at(x: Int, y: Int) = List(3) { rgba[(y * width + x) * 4 + it].toInt() and 0xFF }
        val none = guide().at(38, 20)
        val glass = guide(item("walk-in-shower", 100.0, 50.0, 300.0, 150.0)).at(38, 20)
        val solid = guide(item("wall-oven", 100.0, 50.0, 300.0, 150.0)).at(38, 20)
        assertTrue(glass != none && glass != solid, "$none $glass $solid")
        assertTrue(none.zip(glass) { a, b -> kotlin.math.abs(a - b) }.max() < 60, "$none $glass")
    }
}
