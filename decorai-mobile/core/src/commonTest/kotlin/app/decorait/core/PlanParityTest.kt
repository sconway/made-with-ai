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
        val want = row.getValue("rooms").jsonArray.map { it.jsonObject }
        val got = plan.rooms()
        assertEquals(listOf(want.size, want.size), listOf(got.size, row.int("enclosed")), "$row")
        want.zip(got) { w, g ->
            assertAt(w.at("at"), g.middle, row); assertEquals(w.num("area"), g.area, 1e-6)
            assertEquals(listOf(w.str("key"), w.int("points"), w.getValue("corners").strings()), listOf(g.key, g.points.size, g.cornerIds))
        }
    }

    @Test fun planPointsAreHeldAlike() = rows("planSnaps").forEach { row ->
        val plan = row.plan()
        val snap = Snapping(plan).apply { threshold = 10.0 }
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
            "split" -> plan.split(wall("wall"), plan.addCorner(Pt(e.num("x"), e.num("y"))))
            "wall" -> plan.join(listOf(plan.addWall(plan.addCorner(Pt(e.num("ax"), e.num("ay"))), plan.addCorner(Pt(e.num("bx"), e.num("by"))))))
            "merge" -> plan.merge(corner("a"), corner("b"))
            "round" -> plan.round(wall("wall"), Pt(e.num("ax"), e.num("ay")), wall("other"), Pt(e.num("bx"), e.num("by")), plan.shared(wall("wall"), wall("other"))!!)
            else -> plan.addRoom(Pt(e.num("ax"), e.num("ay")), Pt(e.num("bx"), e.num("by")))
        }
        fun said(from: List<Double>, to: List<Double>, bend: List<Double>?, openings: List<String>) = "${from.map(::jsRound)} ${to.map(::jsRound)} ${bend?.map(::jsRound)} $openings"
        fun JsonElement.pair() = (this as? JsonArray)?.map { it.jsonPrimitive.double }
        fun rounded(v: Double) = Measure.fixed(v, 6)
        val want = e.getValue("out").jsonArray.map { it.jsonObject }.map { w -> said(w.getValue("from").pair()!!, w.getValue("to").pair()!!, w.getValue("bend").pair(), w.getValue("openings").jsonArray.map { o -> "${o.jsonArray[0].jsonPrimitive.content} ${rounded(o.jsonArray[1].jsonPrimitive.double)} ${o.jsonArray[2].jsonPrimitive.double}" }) }
        assertEquals(want, plan.walls.map { w -> said(listOf(w.start.x, w.start.y), listOf(w.end.x, w.end.y), w.control?.let { listOf(it.x, it.y) }, w.openings.map { "${it.type} ${rounded(it.position)} ${it.width}" }) }, "${e.str("how")} ${e.str("wall".takeIf { "wall" in e } ?: "how")}")
        for (w in plan.walls) assertTrue(w in w.start.walls && w in w.end.walls && w.start in plan.corners && w.end in plan.corners)
        for (c in plan.corners) assertTrue(c.walls.all { it in plan.walls })
    }

    @Test fun plansHaveTheSameFengShui() = rows("planFeng").forEach { row ->
        val plan = row.plan()
        val rules = PlanFengShui(plan, plan.wallThickness)
        val got = rules.report()
        val about = plan.furniture.joinToString { it.name }
        assertEquals(row.getValue("advice").jsonArray.map { it.strings() }, got.advice.map { listOf(it.name, it.principle, it.text, it.priority) }, about)
        assertEquals(row.int("score") to row.str("summary"), got.score to got.summary, about)
        sameBetter(row.getValue("better"), rules.better(), about)
    }

    @Test fun numbersAreRoundedAlike() = rows("planFixed").forEach { row ->
        assertEquals(row.getValue("out").strings(), (0..3).map { Measure.fixed(row.num("v"), it) }, row.str("v"))
    }

    @Test fun plansAreMeasuredAlike() = rows("planSizes").forEach {
        for (unit in PlanUnit.entries) assertEquals(it.getValue(unit.code).strings(), listOf(Measure.length(it.num("v"), unit), Measure.areaOfFeet(kotlin.math.abs(it.num("v")), unit)))
    }

    @Test fun wallsAndRoomsStartAndEndAlike() = rows("planPoints").forEach { row ->
        val plan = row.plan().also { p -> p.unit = PlanUnit.entries.first { it.code == row.str("unit") } }
        val snap = Snapping(plan).apply { threshold = 10.0; zoom = row.num("zoom") }
        for (l in row.getValue("points").jsonArray.map { it.jsonObject }) {
            val p = l.at("p")!!
            val from: At? = l.at("start") ?: l.str("start".takeIf { l["start"] is JsonPrimitive } ?: "corner")?.takeIf { l["start"] is JsonPrimitive }?.let { id -> plan.corners.first { it.id == id } }
            snap.held = null
            snap.guides = emptyList()
            val held = snap.magnet(p, from)
            assertAt(l.at("wall"), held ?: if (from == null) snap.grid(p) else snap.line(from, p), l)
            assertEquals(l.str("corner"), held?.corner?.id, "$l")
            assertAt(l.at("rect"), snap.rectangle(p, from as? Pt), l)
        }
    }

    @Test fun namesFollowTheirRooms() = rows("planNames").forEach { row ->
        val plan = row.plan()
        plan.roomNames = row.getValue("given").jsonObject.mapValues { it.value.jsonPrimitive.content }
        plan.roomFinishes = row.getValue("given").jsonObject.mapValues { JsonObject(mapOf("wall" to it.value)) }
        if (row.getValue("known").jsonPrimitive.boolean) plan.lastRooms = plan.rooms()
        row["after"]?.let { after -> Plan().also { it.restore(after.jsonObject) }.let { plan.corners = it.corners; plan.walls = it.walls } }
        for ((id, at) in row.getValue("move").jsonObject) plan.corners.first { it.id == id }.let { it.x = at.jsonArray[0].jsonPrimitive.double; it.y = at.jsonArray[1].jsonPrimitive.double }
        val gone = row.getValue("drop").strings()
        if (gone.isNotEmpty()) {
            plan.walls = plan.walls.filter { it.id !in gone }
            for (c in plan.corners) c.walls = c.walls.filter { it in plan.walls }
            plan.corners = plan.corners.filter { it.walls.isNotEmpty() }
            plan.dropLostNames()
        }
        plan.followRooms(plan.rooms())
        assertEquals(row.getValue("out").jsonObject.mapValues { it.value.jsonPrimitive.content }, plan.roomNames, "$row")
        assertEquals(row.getValue("finished"), JsonObject(plan.roomFinishes), "$row")
    }

    @Test fun doorsSwingAlike() = rows("planDoors").forEach { row ->
        val plan = Plan().apply { free = listOf(FreeOpening("d", "door", Pt(-75.0, 0.0), Pt(75.0, 0.0), swingRight = row.getValue("right").jsonPrimitive.boolean)) }
        val arc = PlanDrawer(plan, 8.0, PlanUnit.FEET).plan().filterIsInstance<PlanPath>().single { it.dash.isNotEmpty() }.steps
        assertAt(Pt(row.num("hinge"), row.num("leafEnd")), Pt(arc[1], arc[2]), row)
        assertAt(row.getValue("end").jsonArray.let { Pt(it[0].jsonPrimitive.double, it[1].jsonPrimitive.double) }, Pt(arc[arc.size - 2], arc.last()), row)
    }

    /** What the web saves, saved again here, is the same: nothing is lost or changed on the way. */
    @Test fun plansComeBackWhole() = rows("planStates").forEach { state ->
        val plan = Plan()
        assertTrue(plan.restore(state))
        fun plain(e: JsonElement): Any? = when (e) {
            is JsonObject -> e.filterValues { it !is JsonNull }.mapValues { plain(it.value) }
            is JsonArray -> e.map(::plain)
            is JsonPrimitive -> if (e.isString) e.content else e.doubleOrNull ?: e.content
        }
        assertEquals(plain(state), plain(plan.save()))
        val more = JsonObject(state + ("later" to JsonPrimitive("kept")))
        assertEquals("kept", Plan().apply { restore(more) }.save().str("later"))
    }

    @Test fun linesAreFoundOnPicturesAlike() = rows("planTrace").forEach { row ->
        val found = Snaps.find(Pixels(row.int("w"), row.int("h"), row.str("rgba")!!.hexToByteArray()), row.int("w"), row.int("h")).write()
        val want = row.getValue("out").jsonObject
        assertTrue(want.getValue("hLines").jsonArray.isNotEmpty() && want.getValue("vLines").jsonArray.isNotEmpty())
        for (k in listOf("hLines", "vLines", "corners")) assertEquals(want.getValue(k), found.getValue(k), k)
    }

    @Test fun roomsAreSeenFromTheSamePlaces() = rows("roomViews").forEach { row ->
        val plan = row.plan()
        val floor = Floor.of(plan, plan.wallThickness)
        fun side(from: List<Double>, to: List<Double>, thick: Double, holes: List<String>) = "${(from + to + thick).map { Measure.fixed(it, 5) }} $holes"
        assertEquals(
            row.getValue("walls").jsonArray.map { it.jsonObject }.map { w -> side(w.getValue("from").jsonArray.map { it.jsonPrimitive.double }, w.getValue("to").jsonArray.map { it.jsonPrimitive.double }, w.num("thickness"), w.getValue("holes").jsonArray.map { h -> "${h.jsonArray[0].jsonPrimitive.content} ${Measure.fixed(h.jsonArray[1].jsonPrimitive.double, 5)} ${Measure.fixed(h.jsonArray[2].jsonPrimitive.double, 5)}" }) },
            floor.walls.map { w -> side(listOf(w.a.x, w.a.y), listOf(w.b.x, w.b.y), w.thickness, w.holes.map { "${it.type} ${Measure.fixed(it.position, 5)} ${Measure.fixed(it.width, 5)}" }) },
        )
        val want = row.getValue("rooms").jsonArray.map { it.jsonObject }
        assertEquals(want.map { it.str("name") }.sortedBy { it }, floor.rooms.map { it.name }.sorted())
        val views = floor.rooms.flatMap { r -> RoomViews.views(floor, r).map { v -> "${RoomViews.brief(floor, r, v)} ${v.label} ${listOf(v.at.x, v.at.y, v.look.x, v.look.y, v.fov).map { Measure.fixed(it, 4) }}" } }
        assertEquals(want.flatMap { r -> r.getValue("views").jsonArray.map { it.jsonObject }.map { v -> "${v.str("brief")} ${v.str("label")} ${listOf("x", "y", "lx", "ly", "fov").map { Measure.fixed(v.num(it), 4) }}" } }.sorted(), views.sorted())
    }
}

/** The same furniture in the same places with the same score, or neither has a better way. */
internal fun sameBetter(want: JsonElement, got: BetterPlan?, about: String) {
    if (want is JsonNull) return assertNull(got, about)
    assertEquals(want.jsonObject.getValue("score").jsonPrimitive.int, got?.score, about)
    assertEquals(want.jsonObject.getValue("places").jsonArray.size, got!!.places.size, about)
    want.jsonObject.getValue("places").jsonArray.map { it.jsonArray }.zip(got.places) { w, p ->
        assertEquals(w[0].jsonPrimitive.content, p.id, about)
        listOf(p.x, p.y, p.rotation).forEachIndexed { i, v -> assertEquals(w[i + 1].jsonPrimitive.double, v, 1e-5, "$about: ${p.id}") }
    }
}
