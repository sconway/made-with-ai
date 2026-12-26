package app.decorait.core.plan.read

import app.decorait.core.plan.PlanDrawing
import app.decorait.core.plan.PlanPath
import app.decorait.core.plan.PlanShape
import app.decorait.core.plan.PlanText
import app.decorait.core.plan.jsRound
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min

/** A picture for the server to look at, and whose tiles are on it. */
internal class Tiles(val drawing: PlanDrawing, val ids: List<String>)

/** What the server is asked about a drawing, in words and pictures, and what comes of its answer. As the web app does it. */
internal object Asking {
    private const val LONG = 2048
    private const val TILE = 512.0
    private const val RED = 0xFFE00000
    /** Pictures in one request, this many at most. */
    private const val PICTURES = 10

    // ── In words ────────────────────────────────────────────────────────────

    private fun JsonObjectBuilder.number(name: String, v: Double) { put(name, number(v)) }
    private fun number(v: Double) = if (v == floor(v)) JsonPrimitive(v.toLong()) else JsonPrimitive(v)
    private fun size(w: Double, h: Double) = JsonArray(listOf(number(w), number(h)))
    private fun words(l: List<String>) = JsonArray(l.map(::JsonPrimitive))

    fun layers(d: Drawing, layers: List<Layer>) = layers.filter { it.of != Layer.Of.HATCH }.map { g ->
        buildJsonObject {
            put("id", g.id); put("name", g.name); put("kind", g.of.id)
            put("lines", g.parts.strokes.size); put("arcs", g.parts.arcs.size); put("texts", g.texts.size); number("total_length_ft", g.feet)
            if (g.of == Layer.Of.STYLE) { put("filled", g.filled); number("line_weight_pt", g.lineWidth); put("color", g.color) }
            if (g.of == Layer.Of.BLOCK) { put("instances", g.times); put("block_size_ft", g.size?.let { buildJsonObject { number("w", it.first); number("h", it.second) } } ?: JsonNull) }
            if (g.texts.isNotEmpty()) put("sample_texts", words(g.texts.take(8).map { d.texts[it].text }))
            put("heuristic_guess", g.kind.id)
        }
    }

    fun things(d: Drawing, layers: List<Layer>, things: List<Thing>, k: Double): List<JsonObject> {
        val of = layers.flatMap { g -> g.things.map { it to g.id } }.toMap()
        return things.map { t ->
            val near = d.textsNear(t, k)
            buildJsonObject {
                put("id", t.id); put("layer", of[t]); put("kind", if (t.walls) "lines the wall finder paired as walls" else "connected piece")
                put("size_ft", size(t.w, t.h)); put("lines", t.parts.strokes.size); put("arcs", t.parts.arcs.size); put("curves", t.parts.curves.size)
                if (near.isNotEmpty()) put("nearby_text", words(near))
                put("heuristic_guess", t.first?.id ?: "same as layer")
            }
        }
    }

    /** All of it. @param picture makes a data URL of a drawing this wide and tall */
    fun of(r: Reading, picture: (PlanDrawing, Int, Int) -> String?): JsonObject? {
        val d = r.drawing
        val k = r.scale.feetPerUnit
        fun drawn(p: PlanDrawing) = picture(p, p.width.toInt(), p.height.toInt())
        fun shown(all: List<Tiles>) = all.map { t -> val image = drawn(t.drawing) ?: return@map null; buildJsonObject { put("image", image); put("ids", words(t.ids)) } }.let { l -> if (null in l) null else JsonArray(l.filterNotNull()) }
        val all = overview(d)
        val sheets = layerSheets(d, r.layers)
        val asked = r.things.toAsk()
        val close = thingSheets(d, asked, k, PICTURES - 1 - sheets.size)
        val seen = close.flatMap { it.ids }.toSet()
        return buildJsonObject {
            put("overview", drawn(all) ?: return null)
            put("sheets", shown(sheets) ?: return null)
            put("objectSheets", shown(close) ?: return null)
            put("objects", JsonArray(things(d, r.layers, asked.filter { it.id in seen }, k)))
            put("groups", JsonArray(layers(d, r.layers).take(120)))
            put("texts", buildJsonArray { d.texts.take(600).forEachIndexed { i, t -> add(buildJsonObject { put("id", "T$i"); put("text", t.text); t.layer?.ifEmpty { null }?.let { put("layer", it) } }) } })
            put("source", if (d.pdf) "pdf" else "dxf")
        }
    }

    // ── In pictures ─────────────────────────────────────────────────────────

    /** From the drawing to a box. */
    private class Fit(b: Bounds, w: Double, h: Double, pad: Double, private val left: Double = 0.0, private val top: Double = 0.0) {
        val by = min((w - pad * 2) / b.width.orOne(), (h - pad * 2) / b.height.orOne())
        private val dx = (w - b.width.orOne() * by) / 2 - b.minX * by + left
        private val dy = (h - b.height.orOne() * by) / 2 - b.minY * by + top
        fun x(v: Double) = v * by + dx
        fun y(v: Double) = v * by + dy
        private fun Double.orOne() = if (this == 0.0) 1.0 else this
    }

    private fun Drawing.box(): Bounds = Around().also { b ->
        for (s in strokes) { b.add(s.x1, s.y1); b.add(s.x2, s.y2) }
        for (a in arcs) { b.add(a.cx - a.r, a.cy - a.r); b.add(a.cx + a.r, a.cy + a.r) }
    }.box() ?: Bounds(0.0, 0.0, 1.0, 1.0)

    private fun Drawing.all() = Parts(strokes.indices.toList(), arcs.indices.toList(), curves.indices.toList())
    private fun ink(steps: List<Double>, color: Long, width: Double) = PlanPath(steps.toDoubleArray(), null, color, width, emptyList(), false)

    /** @param within what's outside is cut off, or it'd be on the next tile */
    private fun Drawing.lines(p: Parts, f: Fit, color: Long, width: Double, within: Bounds? = null): PlanPath {
        val out = ArrayList<Double>(p.count * 6)
        fun move(x: Double, y: Double) { out += 0.0; out += x; out += y }
        fun line(x: Double, y: Double) { out += 1.0; out += x; out += y }
        fun cut(x1: Double, y1: Double, x2: Double, y2: Double) {
            if (within == null) { move(x1, y1); return line(x2, y2) }
            var a = 0.0
            var b = 1.0
            for ((by, room) in arrayOf(x1 - x2 to x1 - within.minX, x2 - x1 to within.maxX - x1, y1 - y2 to y1 - within.minY, y2 - y1 to within.maxY - y1)) {
                if (by == 0.0) { if (room < 0) return } else if (by < 0) a = max(a, room / by) else b = min(b, room / by)
            }
            if (a < b) { move(x1 + (x2 - x1) * a, y1 + (y2 - y1) * a); line(x1 + (x2 - x1) * b, y1 + (y2 - y1) * b) }
        }
        fun bent(at: (Double) -> Pair<Double, Double>) { var (x, y) = at(0.0); for (i in 1..BENDS) { val (u, v) = at(i / BENDS.toDouble()); cut(x, y, u, v); x = u; y = v } }
        for (i in p.strokes) { val s = strokes[i]; cut(f.x(s.x1), f.y(s.y1), f.x(s.x2), f.y(s.y2)) }
        for (i in p.arcs) {
            val a = arcs[i]
            val cx = 2 * a.mx - (a.sx + a.ex) / 2
            val cy = 2 * a.my - (a.sy + a.ey) / 2
            if (within == null) { move(f.x(a.sx), f.y(a.sy)); out += 2.0; out += f.x(cx); out += f.y(cy); out += f.x(a.ex); out += f.y(a.ey) }
            else bent { t -> val u = 1 - t; f.x(u * u * a.sx + 2 * u * t * cx + t * t * a.ex) to f.y(u * u * a.sy + 2 * u * t * cy + t * t * a.ey) }
        }
        for (i in p.curves) {
            val c = curves[i]
            if (within == null) { move(f.x(c.x0), f.y(c.y0)); out += 3.0; for ((x, y) in listOf(c.x1 to c.y1, c.x2 to c.y2, c.x3 to c.y3)) { out += f.x(x); out += f.y(y) } }
            else bent { t -> val u = 1 - t; f.x(u * u * u * c.x0 + 3 * u * u * t * c.x1 + 3 * u * t * t * c.x2 + t * t * t * c.x3) to f.y(u * u * u * c.y0 + 3 * u * u * t * c.y1 + 3 * u * t * t * c.y2 + t * t * t * c.y3) }
        }
        return ink(out, color, width)
    }

    private fun Drawing.words(which: List<Int>, f: Fit, color: Long) = which.map { texts[it] }.map { PlanText(it.text, f.x(it.x), f.y(it.y), (it.height * f.by).coerceIn(7.0, 40.0), color, false, 0.5, it.rotation, null) }

    private fun tile(x: Double, y: Double, id: String) = listOf(
        ink(listOf(0.0, x + 0.5, y + 0.5, 1.0, x + TILE - 0.5, y + 0.5, 1.0, x + TILE - 0.5, y + TILE - 0.5, 1.0, x + 0.5, y + TILE - 0.5, 4.0), 0xFF999999, 1.0),
        PlanText(id, x + 8, y + 23, 30.0, RED, true, 0.0, 0.0, null),
    )

    fun overview(d: Drawing): PlanDrawing {
        val b = d.box()
        val shape = (if (b.width == 0.0) 1.0 else b.width) / (if (b.height == 0.0) 1.0 else b.height)
        val w = if (shape >= 1) LONG.toDouble() else jsRound(LONG * shape).coerceAtLeast(1.0)
        val h = if (shape >= 1) jsRound(LONG / shape).coerceAtLeast(1.0) else LONG.toDouble()
        val f = Fit(b, w, h, 24.0)
        return PlanDrawing(listOf(d.lines(d.all(), f, 0xFF000000, 1.0)) + d.words(d.texts.indices.toList(), f, 0xFF000000), 0.0, 0.0, w, h)
    }

    /** Every layer in red on the whole plan, 12 to a picture. */
    fun layerSheets(d: Drawing, layers: List<Layer>): List<Tiles> {
        val b = d.box()
        return layers.filter { it.of != Layer.Of.TEXT && it.of != Layer.Of.HATCH }.chunked(12).take(3).map { batch ->
            Tiles(PlanDrawing(batch.flatMapIndexed { i, g ->
                val x = i % 4 * TILE
                val y = i / 4 * TILE
                val f = Fit(b, TILE, TILE, 14.0, x, y)
                listOf<PlanShape>(d.lines(d.all(), f, 0xFFCFCFCF, 0.6), d.lines(g.parts, f, RED, 1.6)) + tile(x, y, g.id)
            }, 0.0, 0.0, TILE * 4, TILE * 3), batch.map { it.id })
        }
    }

    /** Every thing in red from close by, 16 to a picture. */
    fun thingSheets(d: Drawing, things: List<Thing>, k: Double, most: Int): List<Tiles> = things.chunked(16).take(most).map { batch ->
        Tiles(PlanDrawing(batch.flatMapIndexed { i, t ->
            val x = i % 4 * TILE
            val y = i / 4 * TILE
            val half = t.box.longest / 2 + max(t.box.longest * 0.45, 3 / k)
            val cx = (t.box.minX + t.box.maxX) / 2
            val cy = (t.box.minY + t.box.maxY) / 2
            val seen = Bounds(cx - half, cy - half, cx + half, cy + half)
            val f = Fit(seen, TILE, TILE, 4.0, x, y)
            val within = Bounds(x, y, x + TILE, y + TILE)
            val near = Parts(
                d.strokes.indices.filter { val s = d.strokes[it]; seen.meets(Bounds(min(s.x1, s.x2), min(s.y1, s.y2), max(s.x1, s.x2), max(s.y1, s.y2))) },
                d.arcs.indices.filter { val a = d.arcs[it]; seen.meets(Bounds(minOf(a.sx, a.ex, a.mx), minOf(a.sy, a.ey, a.my), maxOf(a.sx, a.ex, a.mx), maxOf(a.sy, a.ey, a.my))) },
                d.curves.indices.filter { val c = d.curves[it]; seen.meets(Bounds(min(c.x0, c.x3), min(c.y0, c.y3), max(c.x0, c.x3), max(c.y0, c.y3))) },
            )
            listOf<PlanShape>(d.lines(near, f, 0xFFBDBDBD, 1.0, within)) + d.words(d.texts.indices.filter { seen.contains(d.texts[it].x, d.texts[it].y) }, f, 0xFFBDBDBD) + d.lines(t.parts, f, RED, 2.2, within) +
                tile(x, y, t.id) + PlanText("${plain(t.w)} × ${plain(t.h)} ft", x + 8, y + TILE - 16, 20.0, 0xFF555555, false, 0.0, 0.0, null)
        }, 0.0, 0.0, TILE * 4, TILE * 4), batch.map { it.id })
    }

    // ── The answer ──────────────────────────────────────────────────────────

    /** What they've chosen themselves stays. */
    fun answered(r: Reading, answer: JsonObject) {
        fun list(name: String) = (answer[name] as? JsonArray)
        fun JsonElement.word(name: String) = ((this as? JsonObject)?.get(name) as? JsonPrimitive)?.contentOrNull
        val layers = r.layers.associateBy { it.id }
        val things = r.things.associateBy { it.id }
        fun Marked.told(e: JsonElement): PartKind? {
            val kind = PartKind.of(e.word("category")) ?: return null
            ai = kind
            aiPiece = e.word("furniture_type")?.takeIf { it != Marked.AS_DRAWN && Furnish.knows(it) }
            if (!pieceChosen) piece = aiPiece
            return kind.takeIf { !chosen }
        }
        for (e in list("groups").orEmpty()) layers[e.word("id")]?.let { g -> g.told(e)?.let { g.kind = it; g.shown = it != PartKind.ANNOTATION } }
        for (e in list("objects").orEmpty()) things[e.word("id")]?.let { t -> t.told(e)?.let { t.kind = it } }
        fun text(id: String?) = id?.drop(1)?.toIntOrNull()?.takeIf { it in r.drawing.texts.indices }
        list("room_labels")?.let { l -> r.names = l.mapNotNull { e -> text(e.word("id"))?.let { RoomName(it, e.word("name") ?: return@mapNotNull null) } }.distinctBy { it.text } }
        r.unneeded = list("hidden_texts").orEmpty().mapNotNull { text((it as? JsonPrimitive)?.contentOrNull) }.toSet()
    }

    private const val BENDS = 12
}

/** The others that are taken for the same as [t] and are about as big. */
internal fun Reading.similar(t: Thing): List<Thing> {
    fun Thing.sides() = min(w, h) to max(w, h)
    val (a, b) = t.sides()
    fun near(v: Double, by: Double) = kotlin.math.abs(v - by) <= max(0.3, v * 0.1)
    val of = layers.flatMap { g -> g.things.map { it to g } }.toMap()
    fun kind(x: Thing) = x.kind ?: of.getValue(x).kind
    val same = kind(t)
    return things.filter { x -> x !== t && !x.chosen && kind(x) == same && x.first == t.first && x.sides().let { near(it.first, a) && near(it.second, b) } }
}

/** How far a point is from the nearest line of [p]. */
internal fun Drawing.away(p: Parts, x: Double, y: Double): Double {
    var near = Double.POSITIVE_INFINITY
    for (i in p.strokes) { val s = strokes[i]; near = min(near, toSegment(x, y, s.x1, s.y1, s.x2, s.y2)) }
    for (i in p.arcs) { val a = arcs[i]; near = min(near, if (a.circle) kotlin.math.abs(hypot(x - a.cx, y - a.cy) - a.r) else min(toSegment(x, y, a.sx, a.sy, a.mx, a.my), toSegment(x, y, a.mx, a.my, a.ex, a.ey))) }
    for (i in p.curves) { val c = curves[i]; near = min(near, min(toSegment(x, y, c.x0, c.y0, (c.x1 + c.x2) / 2, (c.y1 + c.y2) / 2), toSegment(x, y, (c.x1 + c.x2) / 2, (c.y1 + c.y2) / 2, c.x3, c.y3))) }
    return near
}
