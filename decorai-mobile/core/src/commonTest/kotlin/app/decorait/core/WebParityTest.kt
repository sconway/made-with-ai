package app.decorait.core

import app.decorait.core.area.*
import app.decorait.core.arrange.*
import app.decorait.core.design.*
import app.decorait.core.image.*
import app.decorait.core.sell.*
import kotlinx.serialization.json.*
import okio.Buffer
import okio.ByteString.Companion.decodeBase64
import okio.ByteString.Companion.decodeHex
import okio.GzipSource
import okio.buffer
import kotlin.math.abs
import kotlin.test.*

/** The core gives the web app's own answers (tools/sync-from-web.mjs records them). */
class WebParityTest {
    private val web = Json.parseToJsonElement(WEB_VECTORS).jsonObject
    private fun rows(name: String) = web.getValue(name).jsonArray.map { it.jsonObject }.also { assertTrue(it.isNotEmpty()) }
    private fun JsonObject.str(k: String) = getValue(k).jsonPrimitive.contentOrNull
    private fun JsonObject.int(k: String) = getValue(k).jsonPrimitive.int
    private fun JsonElement.strings() = jsonArray.map { it.jsonPrimitive.content }

    @Test fun colorsAreReadAndNamedAlike() = rows("hexes").forEach {
        val hex = it.str("in")!!
        assertEquals(it.str("normal"), Palettes.normaliseHex(hex), hex)
        assertEquals(it.str("name"), Palettes.nameForHex(hex), hex)
        assertEquals(it.str("paint"), PaintColor.name(hex), hex)
    }

    @Test fun customPalettes() = rows("customPalettes").forEach {
        val picked = it.getValue("in").strings()
        val palette = Palettes.resolve(Palettes.CUSTOM_ID, picked)
        assertEquals((it.getValue("colors") as? JsonArray)?.strings(), palette?.colors?.map { c -> c.name })
        assertEquals(it.str("summary"), Palettes.summary(palette))
        assertEquals(it.str("next"), Palettes.nextCustomColor(picked))
    }

    @Test fun shapesForTheFreeModel() = rows("nanoSizes").forEach {
        val want = (it.getValue("out") as? JsonObject)?.let { o -> PixelSize(o.int("width"), o.int("height")) }
        assertEquals(want, Versions.nanoInputSize(it.int("w"), it.int("h")), "$it")
    }

    @Test fun roomsLookEmptyAlike() = rows("busyRooms").forEach {
        val sample = Pixels(it.int("w"), it.int("h"), it.str("rgba")!!.hexToByteArray())
        assertEquals(it.getValue("out").jsonPrimitive.double, EmptyRoom.edgeRatio(sample), 1e-6)
    }

    @Test fun resultsAreTrimmedAlike() = rows("shapes").forEach {
        val want = (it.getValue("out") as? JsonObject)?.let { o -> ShapePlan(o.int("sx"), o.int("sy"), o.int("sw"), o.int("sh"), o.int("width"), o.int("height")) }
        assertEquals(want, ResultShape.plan(PixelSize(it.int("w"), it.int("h")), PixelSize(it.int("fw"), it.int("fh"))), "$it")
    }

    private fun JsonElement.shop() = if (this is JsonNull) ShopConfig() else Json { ignoreUnknownKeys = true }.decodeFromJsonElement(ShopConfig.serializer(), this)
    private fun JsonElement.piece() = Json.decodeFromJsonElement(Piece.serializer(), this)
    private fun assertRows(want: JsonElement, got: ShopList) = assertEquals(
        want.jsonArray.map { r -> r.jsonObject.run { listOf(str("id"), str("label"), str("query")) + getValue("links").jsonArray.flatMap { l -> listOf(l.jsonObject.str("name"), l.jsonObject.str("url")) } } },
        got.rows.map { r -> listOf(r.id, r.label, r.query) + r.links.flatMap { listOf(it.store, it.url) } },
    )

    @Test fun shopLists() {
        val shop = web.getValue("shop").jsonObject
        for (e in shop.getValue("lists").jsonArray.map { it.jsonObject }) {
            val config = e.getValue("config").shop()
            val got = Shop.list(buildJsonObject { put("shop", e.getValue("picks")) }, null, config)!!
            assertRows(e.getValue("rows"), got)
            assertEquals(e.str("hint"), got.hint)
            assertEquals(e.getValue("paid").jsonPrimitive.boolean, Shop.hasAffiliateLinks(config))
        }
        val seen = Shop.pieces(shop.getValue("seen"))
        assertEquals(shop.getValue("cleaned").jsonArray.map { it.piece() }, seen)
        for (e in shop.getValue("rows").jsonArray.map { it.jsonObject }) Shop.list(null, seen, e.getValue("config").shop())!!.let { assertRows(e.getValue("rows"), it); assertEquals(shop.str("piecesHint"), it.hint) }
    }

    @Test fun piecesAreMarkedAndChangedAlike() {
        val shop = web.getValue("shop").jsonObject
        fun close(want: Double, got: Double) = assertEquals(want, got, 1e-6)
        for (e in shop.getValue("spreads").jsonArray.map { it.jsonObject }) {
            fun points(k: String) = e.getValue(k).jsonArray.map { it.jsonObject.run { num("x") to num("y") } }
            points("out").zip(Shop.spread(points("in"), 32.0, 340.0, 250.0)).forEach { (a, b) -> close(a.first, b.first); close(a.second, b.second) }
        }
        for (e in shop.getValue("places").jsonArray.map { it.jsonObject }) {
            val p = e.getValue("p").jsonObject
            val got = Shop.markers(listOf(Piece("x", "x", p.num("x"), p.num("y"))), e.num("w"), e.num("h"), e.num("W"), e.num("H"), 0.0).singleOrNull()
            val want = e.getValue("out") as? JsonObject
            assertEquals(want == null, got == null, "$e")
            if (want != null) { close(want.num("x"), got!!.x); close(want.num("y"), got.y) }
        }
        for (e in shop.getValue("edits").jsonArray.map { it.jsonObject }) {
            val piece = e.getValue("piece").piece()
            val box = Shop.editBox(piece, e.num("aspect"))
            e.getValue("box").jsonArray.zip(box).forEach { (a, b) -> close(a.jsonPrimitive.double, b) }
            val strokes = Shop.strokes(box, e.num("aspect"))
            val want = e.getValue("strokes").jsonArray.map { it.jsonObject }
            assertEquals(want.size, strokes.size)
            want.zip(strokes).forEach { (a, b) -> close(a.num("size"), b.size); a.getValue("points").jsonArray.zip(b.points).forEach { (p, q) -> close(p.jsonObject.num("x"), q.x); close(p.jsonObject.num("y"), q.y) } }
            assertEquals(e.getValue("ideas").strings(), Shop.swapIdeas(piece))
            assertEquals(e.str("said"), Shop.swapInstruction(piece, " a green one!. "))
        }
    }

    @Test fun photoColors() {
        for (e in rows("photoColors")) {
            val rgba = e.str("rgba")!!.chunked(2).map { it.toInt(16).toByte() }.toByteArray()
            assertEquals(e.getValue("out").strings(), StylePhoto.colors(Pixels(rgba.size / 4, 1, rgba)))
        }
    }

    @Test fun fengShuiReports() {
        val full = Json { encodeDefaults = true; explicitNulls = true }
        /** As the web keeps it: "applied" is only there when it's true. */
        fun asWeb(r: FengShuiReport): JsonElement {
            val o = full.encodeToJsonElement(FengShuiReport.serializer(), r).jsonObject
            return JsonObject(o + ("suggestions" to JsonArray(o.getValue("suggestions").jsonArray.map { s -> JsonObject(s.jsonObject.filterNot { (k, v) -> k == "applied" && !v.jsonPrimitive.boolean }) })))
        }
        /** 0 and 0.0 are one number. */
        fun same(e: JsonElement): JsonElement = when (e) {
            is JsonObject -> JsonObject(e.mapValues { same(it.value) })
            is JsonArray -> JsonArray(e.map(::same))
            is JsonPrimitive -> if (!e.isString && e.doubleOrNull != null) JsonPrimitive(e.double) else e
        }
        for (e in rows("fengShui")) {
            val got = FengShui.report(e["raw"])
            assertEquals(same(e.getValue("report")), same(got?.let(::asWeb) ?: JsonNull), "${e["raw"]}")
            if (got == null) continue
            assertEquals(got, FengShui.report(asWeb(got)), "cleaned twice is the same")
            assertEquals(e.str("band"), got.band.name.lowercase())
            assertEquals(e.getValue("showable").strings(), FengShui.showable(got).map { it.id })
            assertEquals(same(e.getValue("marked")), same(asWeb(got.applied("s1"))))
            e.getValue("plans").jsonArray.zip(got.suggestions).forEach { (p, s) ->
                val plan = p as? JsonObject
                assertEquals(plan != null, s.canApply)
                if (plan != null) { assertEquals(plan.str("kind") == "area", s.isArea); assertEquals(plan.str("instruction"), s.words) }
            }
        }
    }

    @Test fun designSheets() {
        val sheet = web.getValue("sheet").jsonObject
        for (e in sheet.getValue("contents").jsonArray.map { it.jsonObject }) {
            val got = DesignSheet.content(e.getValue("metadata") as? JsonObject, Catalog.styles.find { it.id == e.str("style") }, null)
            assertEquals(e.str("name"), got.styleName)
            assertEquals(e.str("title"), got.colorsTitle)
            assertEquals(e.getValue("colors").jsonArray.map { it.jsonObject.run { NamedColor(str("name")!!, str("hex")!!) } }, got.colors)
        }
        for (e in sheet.getValue("pdfs").jsonArray.map { it.jsonObject }) {
            val links = e.getValue("links").jsonArray.map { it.jsonObject.run { SheetLink(num("x"), num("y"), num("w"), num("h"), str("url")!!) } }
            assertEquals(e.str("out")!!.decodeBase64()!!.utf8(), DesignSheet.pdf(byteArrayOf(-1, -40, 0, 10, -1, -39), 2200, 1700, links, e.str("title")!!).decodeToString())
        }
    }

    @Test fun foldedVersions() = rows("folds").forEach {
        val got = Versions.folded(List(it.int("n")) { i -> "v$i" }, it.str("active"))
        assertEquals(it.getValue("folded").strings().toSet(), got, "$it")
    }

    @Test fun roomNamesAndCards() {
        rows("roomNames").forEach {
            val got = RoomNames.suggest(it.getValue("in").strings(), "Dec 4")
            assertEquals(RoomNames.Suggestion(it.str("name")!!, it.getValue("guessed").jsonPrimitive.boolean), got)
        }
        rows("cards").forEach {
            assertEquals(it.str("out"), RoomNames.cardLine(it.int("versionCount"), it["feng"]?.jsonPrimitive?.intOrNull, it["updatedAt"]?.let { "Dec 4" }))
        }
        assertEquals(web.getValue("hdMinLongSide").jsonPrimitive.int, Versions.HD_MIN_LONG_SIDE)
    }

    @Test fun paintedPixels() = rows("paint").forEach {
        val rgba = it.str("rgba")!!.decodeHex().toByteArray()
        val before = rgba.copyOf()
        val got = PaintColor.paint(rgba, it.str("alpha")!!.decodeHex().toByteArray(), it.str("hex")!!)!!
        val want = it.str("out")!!.decodeHex().toByteArray()
        // One step in 255 allowed: platforms round the last bit of pow() differently.
        want.indices.forEach { i -> assertTrue(abs((want[i].toInt() and 255) - (got[i].toInt() and 255)) <= 1, "${it.str("hex")} byte $i") }
        assertContentEquals(before, rgba)
    }

    @Test fun namesAndTheLibrarysLine() {
        rows("names").forEach { assertEquals(it.str("tidy") to it.str("file"), RoomNames.tidy(it.str("in")!!) to RoomNames.fileName(it.str("in"), "jpg", "plain.jpg")) }
        rows("libraries").forEach {
            fun n(k: String) = it.getValue(k).jsonPrimitive.int
            assertEquals(it.str("out"), LibraryText.designsStatus(app.decorait.core.net.SavedDesigns(total = n("total"), limit = n("limit"), subscriber = it.str("subscriber") == "true")))
        }
    }

    @Test fun aSavedDesignIsDescribedAlike() {
        rows("savedDesigns").forEach {
            val design = app.decorait.core.net.json.decodeFromJsonElement<app.decorait.core.net.SavedDesign>(JsonObject(it.getValue("in").jsonObject + ("id" to JsonPrimitive("d"))))
            assertEquals(it.str("name"), LibraryText.designName(design))
            assertEquals(it.getValue("rows").jsonArray.map { r -> r.jsonObject.str("label") to r.jsonObject.str("value") }, LibraryText.details(design, design.createdAt?.let { "12/4/2026" }).map { r -> r.label to r.value })
        }
        rows("jobModels").forEach { assertEquals(it.str("out"), LibraryText.modelId(it.str("in"))) }
    }

    @Test fun theReasonsToBuyAreGivenAlike() = rows("gates").forEach {
        val subscriber = it.getValue("isSubscriber").jsonPrimitive.boolean
        val words = GateWords.of(Gate.entries.first { g -> g.id == it.str("gate") }, "39¢", "$24.99", 80, 12, 300, subscriber, it.getValue("month").jsonPrimitive.content)
        assertEquals(it.str("title"), words.title)
        assertEquals(it.getValue("blocked").jsonPrimitive.contentOrNull, words.blocked)
        assertEquals(it.str("cost"), words.cost)
        assertEquals(it.getValue("points").jsonArray.map { p -> p.jsonPrimitive.content }, words.planPoints)
        fun flag(name: String) = it.getValue(name).jsonPrimitive.boolean
        assertEquals(listOf(flag("tokensFirst"), flag("showTokens"), flag("showPlan")), listOf(words.tokensFirst, words.showTokens, words.showPlan))
    }

    @Test fun aChangedRoomIsDescribedAlike() = rows("roomAnswers").forEach {
        val changes = RoomCheck.changes(it.getValue("in"))
        assertEquals(it.getValue("changes").jsonArray.map { c -> c.jsonObject.str("part") to c.jsonObject.str("change") }, changes.map { c -> c.part to c.change })
        assertEquals(it.str("note"), RoomCheck.note(changes))
    }

    @Test fun nothingToPaint() {
        assertNull(PaintColor.paint(ByteArray(8), ByteArray(2) { -1 }, "sage"))
        assertNull(PaintColor.paint(ByteArray(8), ByteArray(2), "#fff"))
    }

    @Test fun catalogIsWhole() {
        assertEquals(Catalog.styles.size, Catalog.styles.map { it.id }.toSet().size)
        assertTrue(Catalog.styles.all { s -> Catalog.styleGroups.any { it.id == s.group } && s.swatches.size == 4 })
        assertEquals("From the style", Palettes.summary(Palettes.resolve(Palettes.STYLE_ID)))
        assertEquals("Sage & cream", Palettes.summary(Palettes.resolve("sage-cream")))
    }

    // ── One area ────────────────────────────────────────────────────────────

    private fun JsonObject.bytes(k: String) = GzipSource(Buffer().write(str(k)!!.decodeBase64()!!)).buffer().readByteArray()
    private fun JsonObject.flags(k: String) = bytes(k).let { b -> BooleanArray(b.size) { b[it] != 0.toByte() } }
    private fun BooleanArray.asBytes() = ByteArray(size) { if (this[it]) 1 else 0 }

    /** How many bytes are further than [by] apart. */
    private fun off(want: ByteArray, got: ByteArray, by: Int): Int { assertEquals(want.size, got.size); return want.indices.count { abs((want[it].toInt() and 255) - (got[it].toInt() and 255)) > by } }

    @Test fun tapsPickTheSameThings() = rows("segments").forEach { row ->
        val found = row.getValue("from").jsonArray.mapIndexed { i, r ->
            val (x0, y0, x1, y1) = r.jsonArray.drop(1).map { it.jsonPrimitive.int }
            val label = r.jsonArray[0].jsonPrimitive.content
            Segment("$label-$i", label, BooleanArray(1200) { it % 40 in x0 until x1 && it / 40 in y0 until y1 }, 40, 30)
        }
        val all = Segments.prepared(found)
        val want = row.getValue("all").jsonArray.map { it.jsonObject }
        assertEquals(want.map { it.str("id") }, all.map { it.id })
        want.zip(all).forEach { (w, s) ->
            assertEquals(w.str("name"), Segments.name(s))
            assertEquals(w.getValue("area").jsonPrimitive.double, s.area, 1e-9)
            assertEquals(w.getValue("cut").strings(), s.cut)
            assertEquals(w.getValue("members").strings(), s.members)
        }
        row.getValue("taps").jsonArray.map { it.jsonObject }.forEach { tap ->
            var selected = emptyList<String>()
            val picked = List(4) {
                val t = Segments.tap(Segments.under(all, tap.getValue("x").jsonPrimitive.double, tap.getValue("y").jsonPrimitive.double), selected.toSet())
                selected = selected - t.remove + listOfNotNull(t.add?.id)
                selected.joinToString("+")
            }
            assertEquals(tap.getValue("picked").strings(), picked, "$tap in ${row["from"]}")
        }
    }

    @Test fun wordsAboutAnAreaMeanTheSame() {
        rows("said").forEach { assertEquals(it.str("kind") to it.getValue("removes").jsonPrimitive.boolean, AreaWords.kind(it.str("in")!!).name.lowercase() to AreaWords.removes(it.str("in")!!), "$it") }
        rows("selections").forEach { assertEquals(it.str("out"), Segments.text(it.getValue("in").strings())) }
        rows("modelSizes").forEach { assertEquals(it.str("out"), ExactWall.modelSize(it.int("w"), it.int("h")).run { "${width}x$height" }) }
        assertEquals(AreaWords.Kind.KEEP, AreaWords.kind("don’t touch this"), "curly, as phones type it")
    }

    @Test fun wallsAreFittedToThePhotoAlike() = rows("surfaces").forEach {
        val w = it.int("w"); val h = it.int("h")
        val shape = FitSurface.squareOpening(it.flags("window"), w, h)
        assertEquals(it.str("shape") == null, shape == null)
        shape?.let { s -> assertContentEquals(it.bytes("shape"), s.asBytes()) }
        val got = FitSurface.fit(it.bytes("rgba"), it.bytes("own"), it.flags("blocked"), it.flags("sofa"), it.flags("objects"), w, h)
        assertEquals(0, off(it.bytes("out"), got, 1), "pixels that differ")
    }

    @Test fun wallsAreKeyedOutAlike() = rows("walls").forEach {
        val w = it.int("w"); val h = it.int("h")
        val photo = it.bytes("rgba")
        assertEquals(it.str("key"), ExactWall.chooseKey(photo))
        val wall = assertNotNull(ExactWall.find(photo, it.bytes("raw"), it.bytes("sel"), w, h, it.str("key")!!))
        assertEquals(0, off(it.bytes("alpha"), wall.mask.alpha, 3), "edge pixels that differ")
        assertEquals(0, off(it.bytes("out"), wall.painted(it.str("hex")!!)!!, 3), "colors that differ")
    }

    // ── Moving the furniture ────────────────────────────────────────────────

    private fun JsonObject.num(k: String) = getValue(k).jsonPrimitive.double
    private fun JsonObject.obj(k: String) = getValue(k) as? JsonObject
    private fun JsonObject.box() = Box(num("left"), num("top"), num("right"), num("bottom"))
    private fun near(want: Box, got: Box, why: String) = listOf(want.left - got.left, want.top - got.top, want.right - got.right, want.bottom - got.bottom).forEach { assertEquals(0.0, it, 1e-9, why) }
    private fun floatsOff(want: ByteArray, got: FloatArray, by: Float): Int { val b = Buffer().write(want); assertEquals(want.size, got.size * 4); return got.count { abs(Float.fromBits(b.readIntLe()) - it) > by } }

    @Test fun furnitureTravelsTogetherAlike() = rows("plans").forEach { row ->
        val found = row.getValue("from").jsonArray.mapIndexed { i, r ->
            val (x0, y0, x1, y1) = r.jsonArray.drop(1).map { it.jsonPrimitive.int }
            val label = r.jsonArray[0].jsonPrimitive.content
            Segment("$label-$i", label, BooleanArray(1200) { it % 40 in x0 until x1 && it / 40 in y0 until y1 }, 40, 30)
        }
        assertEquals(row.getValue("pieces").jsonArray.map { p -> p.jsonObject.run { Triple(str("id"), str("label"), getValue("members").strings()) } }, Shapes.planPieces(Segments.cleaned(found)).map { Triple(it.id, it.label, it.members) }, "${row["from"]}")
    }

    @Test fun furnitureStandsAlike() = rows("places").forEach { row ->
        val box = row.obj("box")!!.box()
        val horizon = Shapes.horizon(row.getValue("floorTop").jsonPrimitive.doubleOrNull, row.getValue("feet").jsonArray.map { it.jsonObject.run { str("label")!! to num("bottom") } })
        assertEquals(row.num("horizon"), horizon, 1e-9)
        assertEquals(row.str("stands") == "true", Shapes.standsBelow(box, horizon))
        val want = row.obj("at") ?: return@forEach
        val at = Shapes.place(box, row.obj("to")!!.num("x"), row.obj("to")!!.num("foot"), horizon)
        assertTrue(abs(want.num("x") - at.x) < 1e-9 && abs(want.num("foot") - at.foot) < 1e-9 && abs(want.num("scale") - at.scale) < 1e-9, "$row")
        val target = Shapes.targetBox(box, at)
        near(row.obj("target")!!.box(), target, "$row")
        near(row.obj("clip")!!.box(), Shapes.clipped(target), "$row")
        assertEquals(row.num("share"), Shapes.overlap(box, target), 1e-9)
        assertEquals(row.str("changed") == "true", Shapes.isChanged(box, at, 0.0))
    }

    @Test fun placesAreClearedAndFilledAlike() = rows("moves").forEach { row ->
        val w = row.int("w"); val h = row.int("h")
        val others = row.flags("others")
        val piece = Shapes.completePiece(row.flags("own"), others, w, h, row.str("label")!!)
        assertContentEquals(row.bytes("piece"), piece.asBytes(), "the piece")
        val clear = Shapes.clearMask(piece, others, w, h, row.str("before")?.let { row.flags("before") })
        assertContentEquals(row.bytes("clear"), clear.asBytes(), "what to clear")
        assertEquals(row.num("floorTop"), Shapes.floorTop(row.flags("floor"), w, h)!!, 1e-9)
        assertEquals(0, off(row.bytes("soft"), Shapes.softEdge(clear, w, h, 3.0), 1))
        val photo = row.bytes("photo"); val made = row.bytes("made")
        val drift = Shapes.colorDrift(photo, made, clear, w, h)
        assertEquals(0, floatsOff(row.bytes("drift"), drift.data, .01f), "the drift")
        assertEquals(0, floatsOff(row.bytes("fill"), Shapes.smoothFill(photo, clear, w, h).data, .01f), "the fill")
        val got = DoubleArray(3)
        row.getValue("at").jsonArray.map { it.jsonObject }.forEach { p -> drift.at(p.num("x"), p.num("y"), got); p.getValue("out").jsonArray.forEachIndexed { k, v -> assertEquals(v.jsonPrimitive.double, got[k], .01) } }
        assertContentEquals(row.bytes("cleared"), Shapes.clearedArea(photo, made, clear, others, w, h).asBytes(), "what was cleared")
        val b = row.obj("box")!!.run { Bounds(int("x0"), int("y0"), int("x1"), int("y1")) }
        val shape = if (row.str("hasShape") == "true") BooleanArray(w * h) { it % w in 22 until 62 && it / w in 60 until 90 } else null
        val drawn = Shapes.drawnArea(made, row.bytes("drawn"), b, w, h, shape)
        assertContentEquals(row.bytes("drawnMask"), drawn.mask.asBytes(), "what was drawn")
        assertEquals(row.num("share"), drawn.share, 1e-9)
    }

    @Test fun pictureSizesForMovedFurniture() {
        rows("editSizes").forEach { assertEquals(it.str("out"), Shapes.editSize(it.int("w"), it.int("h")).run { "${width}x$height" }, "$it") }
        web.getValue("arrangeNumbers").jsonObject.let { assertEquals(it.int("maxMoves") to it.num("minMatch"), Shapes.MAX_MOVES to Model3d.MIN_MATCH) }
    }

    @Test fun a3dCopyStandsWhereTheWebPutsIt() = rows("cameras").forEach { row ->
        val model = Model3d(assertNotNull(Glb.read(row.str("glb")!!.decodeBase64()!!.toByteArray())), null)
        val (x, y) = model.project(row.int("W"), row.int("H"), row.num("x"), row.num("foot"), row.num("yaw"), row.num("size"), row.num("baseYaw"), row.num("horizon"))
        row.getValue("at").jsonArray.map { it.jsonPrimitive.double }.chunked(2).forEachIndexed { i, (wx, wy) -> assertTrue(abs(wx - x[i]) < .02 && abs(wy - y[i]) < .02, "corner $i: $wx,$wy but ${x[i]},${y[i]}") }
    }

    @Test fun a3dCopysColorsAreMatchedAlike() = rows("curves").forEach {
        fun ints(k: String) = it.getValue(k).jsonArray.map { v -> v.jsonPrimitive.int }.toIntArray()
        assertContentEquals(ints("out"), Model3d.matchCurve(ints("from"), ints("to")).map { b -> b.toInt() and 255 }.toIntArray())
    }

    /** Drawn turned, moved and in a photo of its own, it's found again: which way it faces, and its colors. */
    @Test fun a3dCopyIsFoundInThePhoto() = kotlinx.coroutines.test.runTest {
        // A block, each side its own color, dark as copies come out.
        fun colors(k: Int) = listOf(listOf(200, 60, 40), listOf(170, 200, 240), listOf(230, 210, 60), listOf(60, 170, 80), listOf(150, 70, 170), listOf(230, 230, 230)).map { c -> c.map { it * k / 10 } }
        fun block(k: Int): Model3d {
            val p = mutableListOf<Float>(); val uv = mutableListOf<Float>(); val index = mutableListOf<Int>()
            fun side(n: Int, a: List<Float>, b: List<Float>, c: List<Float>, d: List<Float>) { val at = p.size / 3; listOf(a, b, c, d).forEach { p += it; uv += (n + .5f) / 6; uv += .5f }; index += listOf(at, at + 1, at + 2, at, at + 2, at + 3) }
            val x = 1f; val y = .8f; val z = .45f
            side(0, listOf(-x, 0f, z), listOf(x, 0f, z), listOf(x, y, z), listOf(-x, y, z)); side(1, listOf(-x, 0f, -z), listOf(x, 0f, -z), listOf(x, y, -z), listOf(-x, y, -z))
            side(2, listOf(-x, 0f, -z), listOf(-x, 0f, z), listOf(-x, y, z), listOf(-x, y, -z)); side(3, listOf(x, 0f, -z), listOf(x, 0f, z), listOf(x, y, z), listOf(x, y, -z))
            side(4, listOf(-x, y, -z), listOf(x, y, -z), listOf(x, y, z), listOf(-x, y, z)); side(5, listOf(-x, 0f, -z), listOf(x, 0f, -z), listOf(x, 0f, z), listOf(-x, 0f, z))
            return Model3d(Glb(p.toFloatArray(), uv.toFloatArray(), index.toIntArray(), null), Pixels(60, 10, ByteArray(2400) { i -> if (i % 4 == 3) -1 else colors(k)[i / 4 % 60 / 10][i % 4].toByte() }))
        }
        val size = PixelSize(400, 300)
        for (yaw in listOf(0.0, 38.0, 200.0)) {
            val real = block(10).apply { place(Model3d.Pose(yaw, .45, 1.0, .85), Box(0.0, 0.0, 1.0, 1.0), .42) }.drawPose(size)
            val b = Shapes.bounds(BooleanArray(size.width * size.height) { i -> real.inside(i % size.width, i / size.width) }, size.width, size.height)!!
            val box = Box(b.x0 / 400.0, b.y0 / 300.0, b.x1 / 400.0, b.y1 / 300.0)
            val photo = Pixels(400, 300, ByteArray(480000) { 120 }).also { it.over(real) }
            val copy = block(5)
            val match = copy.fit({ w -> val h = w * 3 / 4; Model3d.Seen(w, h, photo.resized(w, h).rgba, BooleanArray(w * h) { real.inside(it % w * 400 / w, it / w * 300 / h) }, BooleanArray(w * h)) }, box, .42) { }
            assertTrue(match > .93, "$yaw: $match")
            assertTrue(abs(Model3d.wrapped(copy.facing(0.0) - yaw)) < 6, "$yaw: found at ${copy.facing(0.0)}")
            val again = copy.draw(size, Place((box.left + box.right) / 2, box.bottom, 1.0), 0.0, fine = true)
            val x = (b.x0 + b.x1) / 2; val y = b.y0 + (b.y1 - b.y0) * 2 / 3
            fun Part.color(k: Int) = pixels.rgba[((y - this.y) * pixels.width + x - this.x) * 4 + k].toInt() and 255
            (0..2).forEach { k -> assertTrue(abs(real.color(k) - again.color(k)) < 26, "$yaw: ${real.color(k)} was drawn ${again.color(k)}") }
        }
    }

    private fun Part.inside(px: Int, py: Int) = px - x in 0 until pixels.width && py - y in 0 until pixels.height && pixels.rgba[((py - y) * pixels.width + px - x) * 4 + 3] < 0

    @Test fun whatIsNotAModelIsRefused() {
        assertNull(Glb.read("<html>".encodeToByteArray()))
        val glb = rows("cameras")[0].str("glb")!!.decodeBase64()!!.toByteArray()
        for (n in listOf(0, 20, 100, glb.size - 60)) assertNull(Glb.read(glb.copyOf(n)), "$n bytes")
    }

    @Test fun editsArePutBackAlike() = rows("edits").forEach {
        val w = it.int("w"); val h = it.int("h")
        val kept = AreaEdit.keepMask(it.bytes("orig"), it.bytes("edit"), it.bytes("stroke"), w, h)
        assertContentEquals(it.bytes("keep"), kept.keep.asBytes())
        assertEquals(it.getValue("changed").jsonPrimitive.double, kept.changed, 1e-9)
        assertEquals(it.getValue("marker").jsonPrimitive.double, AreaEdit.markerLeft(it.bytes("orig"), it.bytes("edit"), it.bytes("stroke"), w, h), 1e-9)
    }
}
