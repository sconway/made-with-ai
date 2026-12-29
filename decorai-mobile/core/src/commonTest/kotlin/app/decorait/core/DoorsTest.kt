package app.decorait.core

import app.decorait.core.plan.*
import kotlinx.serialization.json.*
import kotlin.test.*

/** Every kind of door looks and measures as it does in the web editor. */
class DoorsTest {
    private val web = Json.parseToJsonElement(CURVE_VECTORS).jsonObject.getValue("doors").jsonObject
    private fun rows(of: String) = web.getValue(of).jsonArray.map { it.jsonObject }.also { assertTrue(it.size > 40) }
    private fun JsonElement.numbers() = jsonArray.map { it.jsonPrimitive.double }
    private fun near(want: List<Double>, got: List<Double>, what: Any) {
        assertEquals(want.size, got.size, "$what")
        want.zip(got) { w, g -> assertEquals(w, g, 1e-6, "$what: $want, not $got") }
    }

    @Test fun everyKindLooksAlike() = rows("shapes").forEach { row ->
        val shape = doorShape(DoorKind.of(row.getValue("door").jsonObject), row.getValue("swingRight").jsonPrimitive.boolean, row.getValue("width").jsonPrimitive.double, 18.75)
        near(row.getValue("lines").numbers(), shape.lines.flatMap { (a, b) -> listOf(a.x, a.y, b.x, b.y) }, row)
        near(row.getValue("arc").numbers(), shape.arc.takeLast(2), row)
        near(row.getValue("slot").numbers(), shape.slot?.toList().orEmpty(), row)
        assertEquals(row.getValue("out").jsonPrimitive.double, shape.out, 1e-6, "$row")
        assertEquals(row.getValue("sides").jsonPrimitive.boolean, shape.sides, "$row")
    }

    @Test fun pocketsGoAsDeepAsTheWallAllowsAlike() = rows("clear").forEachIndexed { i, row ->
        val plan = Plan().also { assertTrue(it.restore(row.getValue("state").jsonObject)) }
        near(row.getValue("out").jsonArray.flatMap { it.numbers() }, plan.walls.flatMap { w -> w.openings.flatMap { w.clearOf(it, USUAL_WALL).toList() } }, i)
    }

    @Test fun heightsAreAlike() = rows("heights").forEach { row ->
        val at = heights(row.getValue("type").jsonPrimitive.content, row.getValue("set").jsonObject, ceilingOf(row.getValue("ceiling").jsonPrimitive.doubleOrNull))
        near(row.getValue("out").numbers(), listOf(at.tall, at.sill), row)
    }

    @Test fun aDoorBecomesAnotherKindAlike() = rows("turned").forEachIndexed { i, row ->
        val state = row.getValue("state").jsonObject
        val kind = DoorKind.entries.first { it.name.equals(row.getValue("kind").jsonPrimitive.content, true) }
        fun plan() = Plan().also { it.restore(state); it.unit = PlanUnit.entries.first { u -> u.code == row.getValue("unit").jsonPrimitive.content } }
        val got = plan().walls.flatMapIndexed { w, wall -> wall.openings.indices.map { o ->
            // One at a time, the rest as they were.
            val p = plan()
            p.walls[w].let { p.turnInto(kind, it, it.openings[o]); it.openings[o] }
        } }
        val want = row.getValue("out").jsonArray.map { it.jsonArray }
        near(want.flatMap { listOf(it[0].jsonPrimitive.double, it[1].jsonPrimitive.double) }, got.flatMap { listOf(it.position, it.width) }, "$i $kind")
        assertEquals(want.map { it[2].jsonPrimitive.content }, got.map { it.kind.name.lowercase() })
    }

    @Test fun aTypedCeilingIsSetAlike() = rows("ceilings").forEach { row ->
        val was = row.getValue("was").jsonPrimitive.doubleOrNull
        val e = PlanEditor().apply {
            setView(500.0, 500.0)
            open(JsonObject(web.getValue("holes").jsonObject + listOfNotNull(was?.let { "ceiling" to JsonPrimitive(it) }, "unit" to row.getValue("unit"))))
            raiseCeiling(row.getValue("text").jsonPrimitive.content)
        }
        assertEquals(row.getValue("said").jsonPrimitive.content, e.toSay().orEmpty(), "$row")
        val set = row.getValue("set").jsonPrimitive.doubleOrNull
        val kept = e.plan.save()["ceiling"]?.jsonPrimitive?.double
        if (set == null) assertNull(kept, "$row") else assertEquals(set, kept!!, 1e-6, "$row")
    }

    @Test fun typedHeightsAreReadAlike() = rows("typed").forEach { row ->
        val got = Measure.typedHeight(row.getValue("text").jsonPrimitive.content, PlanUnit.entries.first { it.code == row.getValue("unit").jsonPrimitive.content })
        val want = row.getValue("out").jsonPrimitive.doubleOrNull
        if (want == null) assertNull(got, "$row") else assertEquals(want, got!!, 1e-9, "$row")
    }

    private fun opening(more: String) = Json.parseToJsonElement("""{"corners":[{"id":"a","x":0,"y":0},{"id":"b","x":1000,"y":0}],"walls":[{"id":"w","startId":"a","endId":"b","openings":[{"id":"d","type":"door","position":0.5,"width":200$more}]}]}""").jsonObject

    @Test fun aKindIsKeptWhateverIsDoneToIt() {
        for (more in listOf(""","kind":"pocket","height":360""", ""","double":true""", ""","kind":"open"""")) {
            val e = PlanEditor().apply { setView(500.0, 500.0); open(opening(more)) }
            val had = e.plan.walls[0].openings[0].kind
            e.pick("d"); e.resize(3.0, null, null); e.reverseDoor(); e.invertDoor()
            val again = Plan().also { it.restore(e.plan.save()) }.walls[0].openings[0]
            assertEquals(had to 150.0, again.kind to again.width)
            assertEquals("360".takeIf { "height" in more }, again.rest["height"]?.jsonPrimitive?.content)
        }
    }

    @Test fun eachKindIsDrawnItsOwnWay() {
        fun drawn(more: String) = Plan().also { it.restore(opening(more)) }.let { PlanDrawer(it, USUAL_WALL, PlanUnit.FEET).plan().filterIsInstance<PlanPath>().map { p -> p.steps.toList() to p.dash } }
        val all = listOf("", ""","double":true""", ""","kind":"sliding"""", ""","kind":"pocket"""", ""","kind":"bifold"""", ""","kind":"open"""").map(::drawn)
        assertEquals(6, all.toSet().size)
        // One from a newer web app is an ordinary door.
        assertEquals(all[0], drawn(""","kind":"from-the-future""""))
    }
}
