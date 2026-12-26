package app.decorait.core

import app.decorait.core.plan.read.*
import kotlinx.serialization.json.*
import kotlin.io.encoding.Base64
import kotlin.math.abs
import kotlin.test.*

/** Reading DXF and PDF files finds what the web app finds in them, as in [WebParityTest]. The files are made by tools/make-plan-files.mjs, or are the web's own samples. */
class PlanFileParityTest {
    private val web = Json.parseToJsonElement(WEB_VECTORS).jsonObject
    private val files = web.getValue("planFiles").jsonArray.map { it.jsonObject }.also { assertTrue(it.size >= 18) }
    private val words = web.getValue("planWords").jsonArray[0].jsonObject
    private val JsonObject.name get() = str("name")
    private fun JsonObject.str(k: String) = getValue(k).jsonPrimitive.content
    private fun JsonObject.maybe(k: String) = getValue(k).jsonPrimitive.contentOrNull
    private fun JsonObject.obj(k: String) = getValue(k).jsonObject
    private fun JsonObject.rows(k: String) = getValue(k).jsonArray
    private fun JsonObject.yes(k: String) = getValue(k).jsonPrimitive.boolean

    /** Numbers may differ by [by]; everything else has to be the same. */
    private fun assertAlike(want: JsonElement, got: Any?, what: String, by: Double = 0.0025) {
        when {
            want is JsonArray -> {
                val l = got as? List<*> ?: fail("$what: $want, not $got")
                if (want.size != l.size) fail("$what: ${want.size}, not ${l.size}\n  web:  ${want.toString().take(900)}\n  here: ${l.toString().take(900)}")
                want.forEachIndexed { i, w -> assertAlike(w, l[i], "$what $i", by) }
            }
            want is JsonNull -> assertNull(got, what)
            got is Number -> { val w = want.jsonPrimitive.double; if (abs(w - got.toDouble()) > by) fail("$what: $w, not $got") }
            else -> assertEquals(want.jsonPrimitive.content, got.toString(), what)
        }
    }

    private fun read(file: JsonObject): Drawing {
        val data = Base64.decode(file.str("data"))
        return if (file.name.endsWith(".dxf")) Dxf.read(data.decodeToString()) else Pdf.read(data)
    }

    private fun check(what: String, each: (JsonObject) -> Unit) {
        val wrong = files.mapNotNull { f -> try { each(f); null } catch (e: Throwable) { "${f.name}: ${e.message ?: e.stackTraceToString().take(700)}" } }
        if (wrong.isNotEmpty()) fail("$what: ${wrong.size} of ${files.size}\n" + wrong.joinToString("\n"))
    }

    @Test fun filesAreReadAlike() = check("read") { file ->
        val d = read(file)
        val want = file.obj("read")
        assertAlike(want.rows("strokes"), d.strokes.map { listOf(it.x1, it.y1, it.x2, it.y2, it.layer, it.width, it.filled, it.color, it.block, it.blockSize, it.bent) }, "strokes")
        assertAlike(want.rows("arcs"), d.arcs.map { listOf(it.cx, it.cy, it.r, it.sx, it.sy, it.ex, it.ey, it.mx, it.my, it.layer, it.block, it.circle, it.color, it.width) }, "arcs")
        assertAlike(want.rows("curves"), d.curves.map { listOf(it.x0, it.y0, it.x1, it.y1, it.x2, it.y2, it.x3, it.y3, it.color, it.width) }, "curves")
        assertAlike(want.rows("texts"), d.texts.map { listOf(it.x, it.y, it.text, it.height, it.layer, it.rotation) }, "texts", 0.02)
        assertAlike(want.rows("placements"), d.placements.map { listOf(it.name, it.layer, it.cx, it.cy, it.w, it.h, it.rotation) }, "placements")
        assertAlike(want.getValue("feetPerUnit"), d.feetPerUnit, "units", 1e-6)
        assertEquals(want.str("page") + want.str("pages"), "${d.page}${d.pages}")
    }

    @Test fun partsAreTakenForTheSame() = check("guessed") { file ->
        val r = Reading.of(file.name, read(file))
        val want = file.obj("guessed")
        assertAlike(want.rows("scale"), listOf(r.scale.feetPerUnit, r.scale.source, r.scale.sure.name.lowercase()), "scale", 1e-5)
        assertAlike(want.rows("names"), r.names.map { it.text }, "names")
        assertAlike(want.rows("warnings"), r.warnings.filterNot { it.startsWith("Imported page") }, "warnings")
        val layers = want.rows("layers").map { it.jsonObject }
        assertEquals(layers.map { "${it.str("id")} ${it.name} ${it.str("kind")} ${it.str("category")} ${it.str("shown")}" }, r.layers.map { "${it.id} ${it.name} ${it.of.id} ${it.kind.id} ${it.shown}" }, "layers")
        layers.zip(r.layers) { w, g -> assertAlike(w.rows("parts"), listOf(g.parts.strokes.size, g.parts.arcs.size, g.parts.curves.size, g.texts.size), "parts of ${g.name}"); assertAlike(w.getValue("feet"), g.feet, "feet of ${g.name}", 0.11) }
        val things = want.rows("things").map { it.jsonObject }
        assertEquals(things.map { "${it.str("id")} ${it.str("of")} ${it.str("structure")} ${it.str("category")} ${it.rows("parts")}" }, r.layers.flatMap { g -> g.things.map { "${it.id} ${g.id} ${it.walls} ${it.kind?.id} [${it.parts.strokes.size},${it.parts.arcs.size},${it.parts.curves.size}]" } }, "things")
        things.zip(r.things) { w, t -> assertAlike(w.rows("size"), listOf(t.w, t.h), "size of ${t.id}", 0.11) }
    }

    /** The AI is told the same. */
    @Test fun theSameIsAsked() = check("asked") { file ->
        val r = Reading.of(file.name, read(file))
        fun alike(want: JsonElement, got: JsonElement, what: String): Unit = when (want) {
            is JsonObject -> { assertEquals(want.keys, (got as JsonObject).keys, what); want.forEach { (k, v) -> alike(v, got.getValue(k), "$what $k") } }
            is JsonArray -> { assertEquals(want.size, (got as JsonArray).size, what); want.forEachIndexed { i, v -> alike(v, got[i], "$what $i") } }
            is JsonNull -> assertEquals(want, got, what)
            is JsonPrimitive -> if (want.isString || want.doubleOrNull == null) assertEquals(want, got, what) else assertEquals(want.double, got.jsonPrimitive.double, 0.11, what)
        }
        val asked = file.obj("guessed").obj("asked")
        alike(asked.getValue("layers"), JsonArray(Asking.layers(r.drawing, r.layers)), "layers")
        alike(asked.getValue("things"), JsonArray(Asking.things(r.drawing, r.layers, r.things.toAsk(), r.scale.feetPerUnit)), "things")
        for (t in Asking.thingSheets(r.drawing, r.things.toAsk(), r.scale.feetPerUnit, 6)) for (s in t.drawing.shapes) if (s is app.decorait.core.plan.PlanPath) assertTrue(s.steps.all { it in -0.01..2048.01 }, "within the tiles")
    }

    /** The plan that comes of it, however its parts are named. */
    @Test fun plansComeOutAlike() = check("built") { file ->
        val fresh = Reading.of(file.name, read(file))
        file.rows("reviews").map { it.jsonObject }.forEachIndexed { turn, want ->
            val r = fresh.copy()
            for (s in want.rows("said").map { it.jsonObject }) {
                val m = (r.layers + r.things).first { it.id == s.str("id") }
                val kind = PartKind.of(s.str("category"))!!
                if (m is Layer) { m.kind = kind; m.shown = s.yes("shown") } else (m as Thing).kind = kind
                m.chosen = s.yes("chosen"); m.piece = s.maybe("piece"); m.pieceChosen = s.yes("pieceChosen")
            }
            if (want.yes("named")) r.names = r.names.drop(1).map { RoomName(it.text, "${it.name} 2") }
            if (want.yes("hidden")) r.unneeded = setOf(0)
            val b = r.build()
            val l = b.layout
            fun what(s: String) = "review $turn, $s"
            assertAlike(want.rows("warnings"), l.report.warnings, what("warnings"))
            // Walls of one length may come in either order, for a last digit's difference.
            val corners = want.rows("corners").map { c -> c.jsonArray.map { it.jsonPrimitive.double } }
            assertEquals(corners.size, l.corners.size, what("corners"))
            val at = l.corners.associateWith { c -> corners.indexOfFirst { abs(it[0] - c.x) < 0.011 && abs(it[1] - c.y) < 0.011 } }
            assertEquals(corners.indices.toList(), at.values.sorted(), what("corners: $corners, not ${l.corners.map { it.x to it.y }}"))
            assertAlike(JsonArray(want.rows("walls").sortedBy { w -> w.jsonArray[0].jsonPrimitive.int * 1000 + w.jsonArray[1].jsonPrimitive.int }), l.walls.sortedBy { at.getValue(it.start) * 1000 + at.getValue(it.end) }.map { w -> listOf(at[w.start], at[w.end], w.thickness, w.openings.map { listOf(it.type, it.position, it.width, it.swingRight, it.swingInvert) }) }, what("walls"), 0.11)
            assertAlike(want.rows("counts"), listOf(l.report.doors, l.report.windows, l.report.furniture, l.report.stairs), what("counts"))
            assertAlike(want.rows("size"), listOf(l.report.width, l.report.height), what("size"), 0.11)
            assertAlike(want.rows("labels"), l.labels.map { listOf(it.text, it.x, it.y) }, what("labels"), 0.15)
            assertAlike(want.rows("furniture"), l.furniture.map { listOf(it.typeId, it.name, it.x, it.y, it.width, it.height, it.rotation, it.direction) }, what("furniture"), 0.02)
            val under = want.getValue("under") as? JsonObject ?: return@forEachIndexed
            val mine = assertNotNull(b.under, what("drawing"))
            val number = Regex("-?\\d+(\\.\\d+)?")
            assertEquals(under.str("svg").replace(number, "0"), mine.svg.replace(number, "0"), what("drawing"))
            number.findAll(under.str("svg")).zip(number.findAll(mine.svg)).forEach { (a, c) -> assertTrue(abs(a.value.toDouble() - c.value.toDouble()) <= 0.31, what("drawing: ${a.value}, not ${c.value}")) }
            assertAlike(under.rows("at"), listOf(mine.x, mine.y, mine.width, mine.height), what("drawing's place"), 0.02)
            // What the web keeps can be drawn here.
            under.maybe("url")?.let { url ->
                val kept = assertNotNull(Underlay.read(url), what("web's drawing"))
                assertEquals(Regex("<path").findAll(mine.svg).count() + Regex("<text").findAll(mine.svg).count(), kept.shapes.size)
            }
            assertNotNull(Underlay.read(mine.dataUrl), what("own drawing"))
        }
    }

    @Test fun namesMeanTheSame() {
        for (w in words.rows("layers").map { it.jsonObject }) assertEquals(w.str("out"), roleOf(w.str("in")).name.lowercase(), w.str("in"))
        for (w in words.rows("furniture").map { it.jsonObject }) assertEquals(w.maybe("out"), furnitureNamed(w.str("in")), w.str("in"))
        for (w in words.rows("fits").map { it.jsonObject }) assertEquals(w.yes("out"), Furnish.fits(w.str("id"), w.str("w").toDouble(), w.str("h").toDouble()), "$w")
        for (w in words.rows("names").map { it.jsonObject }) assertEquals(w.str("out"), furnitureTitle(w.str("in")))
        assertEquals(words.rows("rooms").map { r -> r.jsonArray[0].jsonPrimitive.content to r.jsonArray[1].jsonArray.map { it.jsonPrimitive.content } }, Furnish.rooms)
    }
}
