package app.decorait.core

import app.decorait.core.image.Pixels
import app.decorait.core.plan.*
import kotlinx.serialization.json.*
import kotlin.test.*

/** Floor plans get the web editor's own answers, as in [WebParityTest]. */
class PlanParityTest {
    private val web = Json.parseToJsonElement(WEB_VECTORS).jsonObject
    private fun rows(name: String) = web.getValue(name).jsonArray.map { it.jsonObject }.also { assertTrue(it.isNotEmpty()) }
    private fun JsonObject.str(k: String) = getValue(k).jsonPrimitive.contentOrNull
    private fun JsonObject.int(k: String) = getValue(k).jsonPrimitive.int
    private fun JsonElement.strings() = jsonArray.map { it.jsonPrimitive.content }
    private fun JsonObject.num(k: String) = getValue(k).jsonPrimitive.double
    private fun JsonObject.at(k: String) = (getValue(k) as? JsonObject)?.let { Pt(it.num("x"), it.num("y")) }
    private fun JsonObject.plan() = Plan().also { p ->
        val state = getValue("state").jsonObject
        assertTrue(p.restore(JsonObject(state - "free" + ("freeformOpenings" to (state["free"] ?: JsonArray(emptyList()))))))
    }
    private fun assertAt(want: Pt?, got: At?, what: Any) {
        if (want == null || got == null) return assertTrue(want == null && got == null, "$what: $want, not $got")
        assertEquals(want.x, got.x, 1e-6, "$what: $want, not $got")
        assertEquals(want.y, got.y, 1e-6, "$what: $want, not $got")
    }

    @Test fun plansHaveTheSameRooms() = rows("planRooms").forEach { row ->
        val plan = row.plan()
        assertEquals(row.int("enclosed"), plan.enclosed())
        val want = row.getValue("rooms").jsonArray.map { it.jsonObject }
        val got = plan.rooms()
        assertEquals(want.size, got.size, "$row")
        want.zip(got) { w, g -> assertAt(Pt(w.num("cx"), w.num("cy")), g.middle, row); assertEquals(w.num("area"), g.area, 1e-6) }
    }

    @Test fun planPointsAreHeldAlike() = rows("planSnaps").forEach { row ->
        val plan = row.plan()
        val snap = Snapping(plan)
        fun each(k: String, check: (JsonObject) -> Unit) = row.getValue(k).jsonArray.map { it.jsonObject }.also { assertTrue(it.isNotEmpty()) }.forEach(check)
        each("lines") { l -> assertAt(l.at("out"), snap.line(l.str("start")?.let { id -> plan.corners.first { it.id == id } } ?: l.at("from")!!, l.at("to")!!), l) }
        each("squares") { l -> assertAt(l.at("out"), snap.square(plan.corners.first { it.id == l.str("corner") }, l.at("to")!!), l) }
        each("drags") { l ->
            val wall = plan.walls.first { it.id == l.str("wall") }
            assertAt(Pt(l.num("x"), l.num("y")), snap.walls(listOf(wall.start, wall.end).associateWith { Pt(it.x, it.y) }, setOf(wall), l.num("dx"), l.num("dy")), l)
        }
        fun item(l: JsonObject, turn: Double) = Item("f", "sofa", "Sofa", l.num("x"), l.num("y"), l.num("width"), l.num("height"), turn)
        each("against") { l -> val f = item(l, l.num("rotation")); assertAt(l.at("out") ?: Pt(f.x, f.y), snap.furniture(f, Pt(f.x, f.y)), l) }
        each("turns") { l -> assertEquals(l.num("out"), snap.turn(item(l, 0.0), l.num("angle")), 1e-6, "$l") }
    }

    @Test fun wallsAreCutAndJoinedAlike() = rows("planEdits").forEach { e ->
        val plan = e.plan()
        fun wall(k: String) = plan.walls.first { it.id == e.str(k) }
        fun corner(k: String) = plan.corners.first { it.id == e.str(k) }
        when (e.str("how")) {
            "split" -> plan.split(wall("wall"), Pt(e.num("x"), e.num("y")))
            "merge" -> plan.merge(corner("a"), corner("b"))
            "round" -> plan.round(wall("wall"), Pt(e.num("ax"), e.num("ay")), wall("other"), Pt(e.num("bx"), e.num("by")), plan.shared(wall("wall"), wall("other"))!!)
            else -> plan.addRoom(Pt(e.num("ax"), e.num("ay")), Pt(e.num("bx"), e.num("by")), 30.0)
        }
        fun said(from: List<Double>, to: List<Double>, bend: List<Double>?, openings: List<String>) = "${from.map(::jsRound)} ${to.map(::jsRound)} ${bend?.map(::jsRound)} $openings"
        fun JsonElement.pair() = (this as? JsonArray)?.map { it.jsonPrimitive.double }
        fun rounded(v: Double) = Measure.fixed(v, 6)
        val want = e.getValue("out").jsonArray.map { it.jsonObject }.map { w -> said(w.getValue("from").pair()!!, w.getValue("to").pair()!!, w.getValue("bend").pair(), w.getValue("openings").jsonArray.map { o -> "${o.jsonArray[0].jsonPrimitive.content} ${rounded(o.jsonArray[1].jsonPrimitive.double)} ${o.jsonArray[2].jsonPrimitive.double}" }) }
        assertEquals(want, plan.walls.map { w -> said(listOf(w.start.x, w.start.y), listOf(w.end.x, w.end.y), w.control?.let { listOf(it.x, it.y) }, w.openings.map { "${it.type} ${rounded(it.position)} ${it.width}" }) }, "${e.str("how")} ${e.str("wall".takeIf { "wall" in e } ?: "how")}")
        for (w in plan.walls) assertTrue(w in w.start.walls && w in w.end.walls)
    }

    @Test fun plansHaveTheSameFengShui() = rows("planFeng").forEach { row ->
        val plan = row.plan()
        val rules = PlanFengShui(plan, 8.0)
        val got = rules.report()
        val about = plan.furniture.joinToString { it.name }
        assertEquals(row.getValue("advice").jsonArray.map { it.strings() }, got.advice.map { listOf(it.name, it.principle, it.text, it.priority) }, about)
        assertEquals(row.int("score") to row.str("summary"), got.score to got.summary, about)
        for (m in row.getValue("moved").jsonArray.map { it.jsonObject }) {
            val want = (m.getValue("out") as? JsonArray)?.map { it.jsonArray }?.sortedBy { it[0].jsonPrimitive.content }
            val places = rules.rearranged(m.int("n"))?.sortedBy { it.id }
            assertEquals(want?.map { it[0].jsonPrimitive.content }, places?.map { it.id }, about)
            want?.zip(places!!) { w, p -> listOf(p.x, p.y, p.rotation).forEachIndexed { i, v -> assertEquals(w[i + 1].jsonPrimitive.double, v, 1e-6, "$about: ${p.id}") } }
        }
    }

    @Test fun plansAreMeasuredAlike() = rows("planSizes").forEach {
        assertEquals(it.str("ft"), Measure.length(it.num("v"), PlanUnit.FEET))
        assertEquals(it.str("m"), Measure.length(it.num("v"), PlanUnit.METRES))
    }

    @Test fun linesAreFoundOnPicturesAlike() = rows("planTrace").forEach { row ->
        val found = Snaps.find(Pixels(row.int("w"), row.int("h"), row.str("rgba")!!.hexToByteArray()), row.int("w"), row.int("h")).write()
        val want = row.getValue("out").jsonObject
        assertTrue(want.getValue("hLines").jsonArray.isNotEmpty() && want.getValue("vLines").jsonArray.isNotEmpty())
        for (k in listOf("hLines", "vLines", "corners")) assertEquals(want.getValue(k), found.getValue(k), k)
    }

    @Test fun roomsAreSeenFromTheSamePlaces() = rows("roomViews").forEach { row ->
        val floor = Floor.of(row.plan(), 8.0)
        val want = row.getValue("rooms").jsonArray.map { it.jsonObject }
        assertEquals(want.map { it.str("name") }.sortedBy { it }, floor.rooms.map { it.name }.sorted())
        val views = floor.rooms.flatMap { r -> RoomViews.views(floor, r).map { v -> "${RoomViews.brief(floor, r, v)} ${v.label} ${listOf(v.at.x, v.at.y, v.look.x, v.look.y, v.fov).map { Measure.fixed(it, 4) }}" } }
        assertEquals(want.flatMap { r -> r.getValue("views").jsonArray.map { it.jsonObject }.map { v -> "${v.str("brief")} ${v.str("label")} ${listOf("x", "y", "lx", "ly", "fov").map { Measure.fixed(v.num(it), 4) }}" } }.sorted(), views.sorted())
    }
}
