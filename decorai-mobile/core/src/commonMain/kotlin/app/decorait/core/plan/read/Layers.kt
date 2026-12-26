package app.decorait.core.plan.read

import app.decorait.core.plan.At
import app.decorait.core.plan.Pt
import app.decorait.core.plan.jsRound
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sign

/** What part of a drawing can be. [id] is the server's word for it. */
enum class PartKind(val id: String, /** As a name for many. */ val label: String, /** 0xAARRGGBB */ val color: Long) {
    WALL("wall", "Walls", 0xFF2F2B27), DOOR("door", "Doors", 0xFF1F9D55), WINDOW("window", "Windows", 0xFF2F6FE0), FURNITURE("furniture", "Furniture", 0xFFD97706),
    STAIRS("stairs", "Stairs", 0xFF7C3AED), DETAIL("detail", "Other detail", 0xFF8B8F97), TEXT("text", "Text", 0xFF6B7280), ANNOTATION("annotation", "Notes and dimensions", 0xFFB9BDC4);

    /** Getting it wrong moves walls. */
    val structural get() = this == WALL || this == DOOR || this == WINDOW || this == STAIRS

    internal val role get() = when (this) { WALL -> Role.WALL; DOOR -> Role.DOOR; WINDOW -> Role.WINDOW; FURNITURE -> Role.FURNITURE; STAIRS -> Role.STAIRS; ANNOTATION -> Role.IGNORE; else -> Role.OTHER }

    companion object { fun of(id: String?) = entries.find { it.id == id } }
}

/** Something in the drawing that can be said to be something else. */
internal sealed class Marked {
    var id = ""
    /** From its shape and its layer's name. */
    var first: PartKind? = null
    var ai: PartKind? = null
    /** They said so. */
    var chosen = false
    /** The catalog's piece, for furniture; [AS_DRAWN] stays lines. */
    var piece: String? = null
    var aiPiece: String? = null
    var pieceChosen = false
    abstract val parts: Parts
    protected fun marksOf(o: Marked) { id = o.id; first = o.first; ai = o.ai; chosen = o.chosen; piece = o.piece; aiPiece = o.aiPiece; pieceChosen = o.pieceChosen }
    companion object { const val AS_DRAWN = "none" }
}

/** A piece within a layer: a door, a sofa, or all the lines the walls were found from ([walls]). Its [kind] is its layer's when null. */
internal class Thing(override val parts: Parts, val box: Bounds, val w: Double, val h: Double, val walls: Boolean = false) : Marked() {
    var kind: PartKind? = null
    val longest get() = max(w, h)
    fun copy() = Thing(parts, box, w, h, walls).also { it.marksOf(this); it.kind = kind }
}

/** A CAD file's layer or block, or a PDF's lines in one style. */
internal class Layer(val of: Of, val name: String, override val parts: Parts, val texts: List<Int>, val feet: Double, /** How much of it the walls were found from. */ val share: Double, val layer: String? = null, val filled: Boolean = false, val color: String? = null, val lineWidth: Double = 0.0) : Marked() {
    enum class Of(val id: String) { BLOCK("block"), LAYER("layer"), STYLE("style"), TEXT("text"), STAIRS("detected"), HATCH("hatch") }
    var kind = PartKind.DETAIL
    var shown = true
    var things: List<Thing> = emptyList()
    var times = 0
    var size: Pair<Double, Double>? = null
    /** Its pieces of furniture, for one scale. */
    var pieces: Pair<Double, List<Thing>>? = null
    fun copy() = Layer(of, name, parts, texts, feet, share, layer, filled, color, lineWidth).also { it.marksOf(this); it.kind = kind; it.shown = shown; it.things = things.map(Thing::copy); it.times = times; it.size = size; it.pieces = pieces }
}

internal fun tenth(v: Double) = jsRound(v * 10) / 10
/** As JavaScript writes it: 2, not 2.0. */
internal fun plain(v: Double) = if (v == floor(v) && abs(v) < 1e15) v.toLong().toString() else v.toString()

internal fun Drawing.layers(k: Double, walls: Collection<Int>, flights: List<Flight>): List<Layer> {
    class Making(val of: Layer.Of, val name: String, val layer: String?, val filled: Boolean = false, val color: String? = null, val lineWidth: Double = 0.0) {
        val strokes = mutableListOf<Int>(); val arcs = mutableListOf<Int>(); val curves = mutableListOf<Int>(); val texts = mutableListOf<Int>()
        var feet = 0.0; var walled = 0.0
    }
    val wall = walls.toSet()
    val steps = flights.flatMap { it.strokes }.toSet()
    val made = LinkedHashMap<String, Making>()
    fun of(layer: String?, block: String?, blockSize: Double?, filled: Boolean, color: String?, width: Double): Making {
        if (!pdf) {
            if (!block.isNullOrEmpty() && blockSize != null && blockSize * k < 12) return made.getOrPut("block:$block") { Making(Layer.Of.BLOCK, block, layer) }
            val name = layer?.ifEmpty { null } ?: "0"
            return made.getOrPut("layer:$name") { Making(Layer.Of.LAYER, name, name) }
        }
        val c = color?.takeIf { it.isNotEmpty() && it != "transparent" } ?: "#000000"
        val w = tenth(width)
        return made.getOrPut("style:$filled:$c:${if (filled) "" else plain(w)}") { Making(Layer.Of.STYLE, if (filled) "Filled shapes $c" else "Lines ${plain(w)}pt $c", null, filled, c, w) }
    }
    strokes.forEachIndexed { i, s ->
        val g = if (i in steps) made.getOrPut("steps") { Making(Layer.Of.STAIRS, "Stairs (detected) ×${flights.size}", null) }
        else if (s.hatch) made.getOrPut("hatch") { Making(Layer.Of.HATCH, "Wall fill (hatching)", null) }
        else of(s.layer, s.block, s.blockSize, s.filled, s.color, s.width)
        g.strokes += i
        val feet = s.length * k
        g.feet += feet
        if (i in wall) g.walled += feet
    }
    // An arc doesn't say how big its block is, so it goes with its layer.
    arcs.forEachIndexed { i, a -> of(a.layer, a.block, null, false, a.color, a.width).let { it.arcs += i; it.feet += a.r * k * 1.5 } }
    curves.forEachIndexed { i, c -> of(null, null, null, false, c.color, c.width).curves += i }
    texts.forEachIndexed { i, t ->
        val layer = if (pdf) "all" else t.layer?.ifEmpty { null } ?: "0"
        made.getOrPut("text:$layer") { Making(Layer.Of.TEXT, if (pdf) "Text" else "Text · $layer", layer) }.texts += i
    }
    val placed = placements.groupBy { it.name }
    return made.values.sortedWith(compareBy<Making> { it.of == Layer.Of.TEXT }.thenByDescending { it.feet }).mapIndexed { i, g ->
        Layer(g.of, g.name, Parts(g.strokes, g.arcs, g.curves), g.texts, tenth(g.feet), if (g.feet > 0) g.walled / tenth(g.feet) else 0.0, g.layer, g.filled, g.color, g.lineWidth).apply {
            id = "G${i + 1}"
            if (of == Layer.Of.BLOCK) placed[name]?.let { times = it.size; size = tenth(it[0].w * k) to tenth(it[0].h * k) }
            kind = guess()
            first = kind
            shown = kind != PartKind.ANNOTATION
        }
    }
}

private fun Layer.guess(): PartKind {
    val mostlyWalls = if (feet > 0 && share > 0.3) PartKind.WALL else PartKind.DETAIL
    return when (of) {
        Layer.Of.TEXT -> if (layer.orEmpty() has DIMENSION) PartKind.ANNOTATION else PartKind.TEXT
        Layer.Of.STAIRS -> PartKind.STAIRS
        Layer.Of.HATCH -> PartKind.WALL
        Layer.Of.BLOCK -> {
            val both = "$name ${layer.orEmpty()}"
            // "Réfrigérateur deux portes" is a fridge, not a door.
            if (furnitureNamed(name) != null) PartKind.FURNITURE
            else if (both has DOOR_BLOCK) PartKind.DOOR
            else if (name has WINDOW_BLOCK) PartKind.WINDOW
            else if (both has STAIR_BLOCK) PartKind.STAIRS
            else when (roleOf(layer)) { Role.DOOR -> PartKind.DOOR; Role.WINDOW -> PartKind.WINDOW; else -> PartKind.FURNITURE }
        }
        Layer.Of.LAYER -> when (roleOf(name)) {
            Role.WALL -> PartKind.WALL
            Role.DOOR -> PartKind.DOOR
            Role.WINDOW -> PartKind.WINDOW
            Role.FURNITURE -> PartKind.FURNITURE
            Role.IGNORE -> if (name has PATTERN) PartKind.DETAIL else PartKind.ANNOTATION
            else -> if (name has STAIR_LAYER) PartKind.STAIRS else mostlyWalls
        }
        Layer.Of.STYLE -> mostlyWalls
    }
}

// ── The pieces within a layer ───────────────────────────────────────────────

private const val TOUCH = 0.15
private const val MOST = 12_000

private class Bit(val type: Int, val i: Int, val at: List<Pt>) { val middle = Pt(at.sumOf { it.x } / at.size, at.sumOf { it.y } / at.size) }

/** Splits the layers that hold all sorts, so each door or sofa can be named on its own. */
internal fun Drawing.split(layers: List<Layer>, k: Double, walls: Collection<Int>): List<Thing> {
    val wall = walls.toSet()
    val all = mutableListOf<Thing>()
    for (g in layers) {
        val mixed = g.of == Layer.Of.STYLE && !g.filled || g.of == Layer.Of.LAYER && roleOf(g.name).let { it == Role.NONE || it == Role.OTHER }
        if (!mixed || g.parts.count > MOST) continue
        val sides = g.parts.strokes.filter { it in wall }.toMutableList()
        val faces = sides.map { feet(it, k) }
        val rest = mutableListOf<Int>()
        for (i in g.parts.strokes) {
            if (i in wall) continue
            val (a, b) = feet(i, k)
            // What's left of a wall's fill, and a sill in line with the wall, would join what's on either side of it.
            fun on(p: Pt) = faces.any { (c, d) -> toSegment(p, c, d) <= 0.06 }
            if ((b - a).length < TOUCH && on(a) && on(b) || faces.any { carriesOn(a, b, it) }) sides += i else rest += i
        }
        val found = near(pieces(bits(Parts(rest, g.parts.arcs, g.parts.curves), k), faces).map { thing(it, k) }, k)
        val things = (if (sides.isEmpty()) emptyList() else listOf(thing(Parts(sides), k, true))) + found
        if (things.size < 2) continue
        g.things = things.filter { it.walls || it.longest >= 0.4 || it.parts.count >= 3 }
        for (t in g.things) {
            t.id = "O${all.size + 1}"
            t.first = if (t.walls) PartKind.WALL else guess(t, k)
            t.kind = t.first
            all += t
        }
    }
    return all
}

/** The separate pieces of a layer that's all furniture. */
internal fun Drawing.piecesOf(parts: Parts, k: Double): List<Thing> = if (parts.count == 0 || parts.count > MOST) emptyList() else near(pieces(bits(parts, k), emptyList()).map { thing(it, k) }, k)

private fun Drawing.feet(i: Int, k: Double) = strokes[i].let { Pt(it.x1 * k, it.y1 * k) to Pt(it.x2 * k, it.y2 * k) }

private fun Drawing.bits(p: Parts, k: Double) =
    p.strokes.map { i -> val (a, b) = feet(i, k); Bit(0, i, listOf(a, b)) } +
        p.arcs.map { i -> val a = arcs[i]; Bit(1, i, listOf(Pt(a.sx * k, a.sy * k), Pt(a.ex * k, a.ey * k), Pt(a.mx * k, a.my * k))) } +
        p.curves.map { i -> val c = curves[i]; Bit(2, i, listOf(Pt(c.x0 * k, c.y0 * k), Pt(c.x3 * k, c.y3 * k))) }

private fun carriesOn(a: Pt, b: Pt, face: Pair<Pt, Pt>): Boolean {
    val long = (face.second - face.first).length
    if (long < 0.5 || (b - a).length < 0.5) return false
    val u = (face.second - face.first) * (1 / long)
    fun off(p: Pt) = abs((p.x - face.first.x) * u.y - (p.y - face.first.y) * u.x)
    if (off(a) > 0.03 || off(b) > 0.03) return false
    val s = (a - face.first) dot u
    val t = (b - face.first) dot u
    return max(s, t) >= -0.1 && min(s, t) <= long + 0.1
}

private fun crosses(a: At, b: At, c: At, d: At): Boolean {
    fun side(p: At, q: At, r: At) = (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x)
    return side(c, d, a) * side(c, d, b) < 0 && side(a, b, c) * side(a, b, d) < 0
}

/** What touches is one piece, unless a side of a wall is between: a window and the bed under it. */
private fun pieces(bits: List<Bit>, faces: List<Pair<Pt, Pt>>): List<Parts> {
    val joined = Joined(bits.size)
    val boxes = faces.map { (a, b) -> Bounds(min(a.x, b.x) - TOUCH, min(a.y, b.y) - TOUCH, max(a.x, b.x) + TOUCH, max(a.y, b.y) + TOUCH) }
    fun side(f: Pair<Pt, Pt>, p: Pt): Double {
        val (a, b) = f
        val d = ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / ((b - a).length.takeIf { it != 0.0 } ?: 1.0)
        return if (abs(d) < 0.03) 0.0 else sign(d)
    }
    fun apart(i: Int, j: Int, at: Pt): Boolean {
        val a = bits[i].middle
        val b = bits[j].middle
        val box = Around().apply { add(a); add(b); add(at) }.box()!!
        return faces.indices.any { f ->
            if (!boxes[f].meets(box)) return@any false
            val face = faces[f]
            val s = side(face, a)
            val t = side(face, b)
            s != 0.0 && t != 0.0 && s != t && (toSegment(at, face.first, face.second) <= TOUCH || crosses(a, b, face.first, face.second))
        }
    }
    val ends = HashMap<Long, MutableList<Pair<Int, Pt>>>()
    val size = TOUCH * 2
    bits.forEachIndexed { i, bit ->
        for (p in bit.at) {
            val x = floor(p.x / size).toInt()
            val y = floor(p.y / size).toInt()
            for (dx in -1..1) for (dy in -1..1) for ((j, q) in ends[cell(x + dx, y + dy)].orEmpty()) {
                if (joined.find(j) != joined.find(i) && hypot(q.x - p.x, q.y - p.y) <= TOUCH && !apart(i, j, p)) joined.join(i, j)
            }
            ends.getOrPut(cell(x, y)) { mutableListOf() } += i to p
        }
    }
    val grid = HashMap<Long, MutableList<Int>>()
    bits.forEachIndexed { i, bit ->
        if (bit.type != 0) return@forEachIndexed
        val (a, b) = bit.at
        val xs = floor(min(a.x, b.x) - TOUCH).toInt()..floor(max(a.x, b.x) + TOUCH).toInt()
        val ys = floor(min(a.y, b.y) - TOUCH).toInt()..floor(max(a.y, b.y) + TOUCH).toInt()
        if ((xs.last - xs.first + 1L) * (ys.last - ys.first + 1L) > 2000) return@forEachIndexed
        for (x in xs) for (y in ys) grid.getOrPut(cell(x, y)) { mutableListOf() } += i
    }
    bits.forEachIndexed { i, bit ->
        for (p in bit.at) for (j in grid[cell(floor(p.x).toInt(), floor(p.y).toInt())].orEmpty()) {
            if (j == i || joined.find(j) == joined.find(i)) continue
            if (toSegment(p, bits[j].at[0], bits[j].at[1]) <= TOUCH && !apart(i, j, p)) joined.join(i, j)
        }
    }
    return bits.indices.groupBy(joined::find).values.map { list -> list.map(bits::get).groupBy({ it.type }, { it.i }).let { Parts(it[0].orEmpty(), it[1].orEmpty(), it[2].orEmpty()) } }
}

/** Small pieces close by are one thing: a table and its chairs. Not doors or windows. */
private fun Drawing.near(things: List<Thing>, k: Double): List<Thing> {
    val close = 0.35 / k
    val most = 12 / k
    val alone = things.map { guess(it, k).let { g -> g == PartKind.DOOR || g == PartKind.WINDOW } }
    val order = things.indices.sortedBy { things[it].box.minX }
    val joined = Joined(things.size)
    val box = things.map { it.box }.toMutableList()
    for (x in order.indices) {
        val i = order[x]
        val a = things[i].box
        if (a.longest >= most || alone[i]) continue
        for (y in x + 1 until order.size) {
            val j = order[y]
            val b = things[j].box
            if (b.minX - a.maxX > close) break
            if (alone[j] || b.longest >= most || max(a.minY - b.maxY, b.minY - a.maxY) > close) continue
            val r = joined.find(i)
            val s = joined.find(j)
            if (r == s) continue
            val both = Bounds(min(box[r].minX, box[s].minX), min(box[r].minY, box[s].minY), max(box[r].maxX, box[s].maxX), max(box[r].maxY, box[s].maxY))
            if (both.longest >= most) continue
            joined.join(r, s)
            box[joined.find(r)] = both
        }
    }
    return things.indices.groupBy(joined::find).values.map { list -> val p = list.map { things[it].parts }; thing(Parts(p.flatMap { it.strokes }, p.flatMap { it.arcs }, p.flatMap { it.curves }), k) }
}

private fun Drawing.thing(p: Parts, k: Double, walls: Boolean = false): Thing {
    val b = Around()
    for (i in p.strokes) strokes[i].let { b.add(it.x1, it.y1); b.add(it.x2, it.y2) }
    for (i in p.arcs) arcs[i].let { b.add(it.sx, it.sy); b.add(it.ex, it.ey); b.add(it.mx, it.my) }
    for (i in p.curves) curves[i].let { b.add(it.x0, it.y0); b.add(it.x3, it.y3) }
    val box = b.box()!!
    return Thing(p, box, tenth(box.width * k), tenth(box.height * k), walls)
}

private fun Drawing.guess(t: Thing, k: Double): PartKind? {
    val long = t.longest
    val thin = min(t.w, t.h)
    val swings = t.parts.arcs.map(arcs::get).mapNotNull { a -> val r = a.r * k; val chord = hypot(a.ex - a.sx, a.ey - a.sy) * k; r.takeIf { r > 0 && chord / r > 1.2 && chord / r < 1.6 && r >= 1.5 && r <= 4.2 } }
    if (swings.isNotEmpty() && long <= swings.max() * 2.3 * swings.size + 1) return PartKind.DOOR
    // Before measurements: they're often written beside a window.
    if (glassy(t, k, long, thin)) return PartKind.WINDOW
    if (long >= 2 && thin <= 0.8 && textsNear(t, k).any { words -> words.any { it in '0'..'9' } }) return PartKind.ANNOTATION
    return null
}

private fun Drawing.glassy(t: Thing, k: Double, long: Double, thin: Double): Boolean {
    if (t.parts.arcs.isNotEmpty() || t.parts.curves.isNotEmpty() || long < 1.5 || long > 16 || thin > 1.2 || t.parts.strokes.size !in 2..16) return false
    var panes = 0
    for (i in t.parts.strokes) {
        val s = strokes[i]
        val dx = abs(s.x2 - s.x1) * k
        val dy = abs(s.y2 - s.y1) * k
        val along = if (t.w >= t.h) dx else dy
        val across = if (t.w >= t.h) dy else dx
        if (hypot(dx, dy) < 0.15) continue
        if (across > 0.02 * along + 0.02 && along > 0.02) return false
        if (along >= 0.6 * long) panes++ else if (along > thin + 0.2) return false
    }
    return panes >= 2
}

internal fun Drawing.textsNear(t: Thing, k: Double): List<String> {
    val by = 1.5 / k
    val b = Bounds(t.box.minX - by, t.box.minY - by, t.box.maxX + by, t.box.maxY + by)
    return texts.asSequence().filter { b.contains(it.x, it.y) }.map { it.text.take(24) }.take(4).toList()
}

/** The ones worth asking about, the most telling first. */
internal fun List<Thing>.toAsk() = filter { it.walls || it.parts.count >= 2 || it.longest >= 1 }.sortedWith(compareByDescending<Thing> { it.walls }.thenByDescending { it.parts.count * it.longest }).take(96)
